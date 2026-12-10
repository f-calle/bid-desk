import type { DgcpClient, DgcpItem } from "../dgcp/client";
import { documentIdFromUrl, toText } from "../dgcp/normalize";
import type { Env } from "../env";
import { guessDocumentRole, type DocumentRole } from "./classify";
import { parsePdfPages, type ParsedPdf } from "./parse";

// Download links point at the transactional portal. Each file is fetched once, kept in R2,
// and never fetched again: a row with a storage_key is done.

/** The only host a document may be downloaded from. URLs come from API data, so they are checked. */
const PORTAL_HOST = "comunidad.comprasdominicana.gob.do";
/** A Worker has 128 MB of memory and the file is held whole while it is hashed and parsed. */
const MAX_BYTES = 40 * 1024 * 1024;
/** Same spacing as the API client: one portal request every 2 seconds. */
const MIN_INTERVAL_MS = 2000;

export type ParseStatus = "pending" | "parsed" | "needs_ocr" | "unsupported" | "failed";

export interface DocumentRow {
  id: number;
  codigo_proceso: string;
  dgcp_document_id: number | null;
  nombre_documento: string | null;
  url_documento: string | null;
  role: DocumentRole | null;
  storage_key: string | null;
}

export interface StoredDocument {
  id: number;
  nombre: string | null;
  storageKey: string;
  pagesKey: string | null;
  sha256: string;
  bytes: number;
  pageCount: number | null;
  needsOcr: boolean;
  parseStatus: ParseStatus;
}

export interface DownloadResult {
  listed: number;
  stored: StoredDocument[];
  skipped: number; // already in R2
  failed: { id: number; nombre: string | null; error: string }[];
}

export interface DownloadOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  minIntervalMs?: number;
  /** Only download these roles. Default: every document of the process. */
  roles?: DocumentRole[];
  /** Stop after this many downloads in one call. */
  maxDocuments?: number;
}

/** The per-page text stored beside the original file. */
export interface StoredPages extends ParsedPdf {
  documentId: number;
  sha256: string;
  /** Where the text came from. Missing means the PDF's own text layer. */
  textSource?: "pdf" | "ocr";
  ocrProcessor?: string;
}

/**
 * Reads the document list of one process from the API and records each file in D1.
 * Files already recorded keep their download state. Returns how many the API listed.
 */
export async function listProcessDocuments(env: Env, client: DgcpClient, codigoProceso: string): Promise<number> {
  const items: DgcpItem[] = [];
  for await (const page of client.paginate("/procesos/documentos", { proceso: codigoProceso, limit: 1000 })) {
    items.push(...page.items);
  }

  const statements: D1PreparedStatement[] = [];
  for (const item of items) {
    const url = toText(item.url_documento);
    const documentId = documentIdFromUrl(url);
    // Without a DocumentId there is no stable identity, so the file could not be fetched just once.
    if (documentId === null) continue;
    const nombre = toText(item.nombre_documento);
    const tipo = toText(item.tipo_documento);
    statements.push(
      env.DB.prepare(
        `INSERT INTO process_documents (
           codigo_proceso, dgcp_document_id, nombre_documento, tipo_documento, fecha_carga_archivo,
           url_documento, role
         ) VALUES (?,?,?,?,?,?,?)
         ON CONFLICT (codigo_proceso, dgcp_document_id) DO UPDATE SET
           nombre_documento = excluded.nombre_documento,
           tipo_documento = excluded.tipo_documento,
           fecha_carga_archivo = excluded.fecha_carga_archivo,
           url_documento = excluded.url_documento,
           role = excluded.role`,
      ).bind(
        codigoProceso,
        documentId,
        nombre,
        tipo,
        toText(item.fecha_carga_archivo),
        url,
        guessDocumentRole(nombre, tipo),
      ),
    );
  }
  for (let i = 0; i < statements.length; i += 40) await env.DB.batch(statements.slice(i, i + 40));
  return items.length;
}

function portalUrl(raw: string | null): URL {
  if (!raw) throw new Error("document has no download URL");
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.hostname !== PORTAL_HOST) {
    throw new Error(`refusing to download from ${url.hostname}`);
  }
  return url;
}

function extension(nombre: string | null, bytes: Uint8Array): string {
  if (isPdf(bytes)) return "pdf";
  const match = /\.([a-z0-9]{1,5})$/i.exec(nombre?.trim() ?? "");
  return match ? match[1]!.toLowerCase() : "bin";
}

function isPdf(bytes: Uint8Array): boolean {
  // "%PDF", allowing the few junk bytes some generators put first.
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  return head.includes("%PDF-");
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Downloads one recorded document into R2 and, for a PDF, stores its per-page text beside it.
 * Throws if the download itself fails, so the row stays pending and can be retried.
 * A file that downloads but cannot be parsed is kept, with parse_status "failed".
 */
export async function storeDocument(env: Env, row: DocumentRow, fetchFn: typeof fetch = fetch): Promise<StoredDocument> {
  const url = portalUrl(row.url_documento);
  const response = await fetchFn(url.toString(), { redirect: "follow" });
  if (!response.ok) throw new Error(`portal answered HTTP ${response.status}`);
  if (Number(response.headers.get("content-length") ?? 0) > MAX_BYTES) throw new Error("file is over the size limit");

  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength === 0) throw new Error("portal returned an empty file");
  if (bytes.byteLength > MAX_BYTES) throw new Error("file is over the size limit");

  const sha256 = await sha256Hex(bytes);
  const pdf = isPdf(bytes);
  const folder = `processes/${row.codigo_proceso}/${row.dgcp_document_id ?? `row-${row.id}`}`;
  const storageKey = `${folder}/original.${extension(row.nombre_documento, bytes)}`;

  await env.FILES.put(storageKey, bytes, {
    httpMetadata: { contentType: pdf ? "application/pdf" : (response.headers.get("content-type") ?? undefined) },
    customMetadata: { sha256, source: "dgcp" },
  });

  let pagesKey: string | null = null;
  let pageCount: number | null = null;
  let needsOcr = false;
  let parseStatus: ParseStatus = "unsupported"; // .docx and the rest are not read yet

  if (pdf) {
    try {
      const parsed = await parsePdfPages(bytes);
      const stored: StoredPages = { documentId: row.id, sha256, ...parsed };
      pagesKey = `${folder}/pages.json`;
      await env.FILES.put(pagesKey, JSON.stringify(stored), { httpMetadata: { contentType: "application/json" } });
      pageCount = parsed.pageCount;
      needsOcr = parsed.needsOcr;
      parseStatus = parsed.needsOcr ? "needs_ocr" : "parsed";
    } catch {
      parseStatus = "failed";
    }
  }

  await env.DB.prepare(
    `UPDATE process_documents
     SET storage_key = ?, sha256 = ?, page_count = ?, needs_ocr = ?, pages_key = ?, parse_status = ?
     WHERE id = ?`,
  )
    .bind(storageKey, sha256, pageCount, needsOcr ? 1 : 0, pagesKey, parseStatus, row.id)
    .run();

  return {
    id: row.id,
    nombre: row.nombre_documento,
    storageKey,
    pagesKey,
    sha256,
    bytes: bytes.byteLength,
    pageCount,
    needsOcr,
    parseStatus,
  };
}

/**
 * Lists the documents of one process and downloads the ones not yet in R2, one at a time
 * and spaced out. Safe to run again: stored files are skipped, failed ones are retried.
 */
export async function downloadProcessDocuments(
  env: Env,
  client: DgcpClient,
  codigoProceso: string,
  options: DownloadOptions = {},
): Promise<DownloadResult> {
  const fetchFn = options.fetch ?? ((input, init) => fetch(input, init));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const minIntervalMs = options.minIntervalMs ?? MIN_INTERVAL_MS;

  const listed = await listProcessDocuments(env, client, codigoProceso);
  const rows = await env.DB.prepare(
    `SELECT id, codigo_proceso, dgcp_document_id, nombre_documento, url_documento, role, storage_key
     FROM process_documents
     WHERE codigo_proceso = ? AND source = 'dgcp'
     ORDER BY id`,
  )
    .bind(codigoProceso)
    .all<DocumentRow>();

  const wanted = rows.results.filter((row) => !options.roles || (row.role !== null && options.roles.includes(row.role)));
  const result: DownloadResult = {
    listed,
    stored: [],
    skipped: wanted.filter((row) => row.storage_key !== null).length,
    failed: [],
  };

  let attempts = 0;
  for (const row of wanted) {
    if (row.storage_key !== null) continue;
    if (options.maxDocuments !== undefined && attempts >= options.maxDocuments) break;
    if (attempts > 0) await sleep(minIntervalMs);
    attempts++;
    try {
      result.stored.push(await storeDocument(env, row, fetchFn));
    } catch (error) {
      result.failed.push({
        id: row.id,
        nombre: row.nombre_documento,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return result;
}

/** Per-page text of a stored document, or null if it has none (not a PDF, or not downloaded). */
export async function loadDocumentPages(env: Env, documentId: number): Promise<StoredPages | null> {
  const row = await env.DB.prepare("SELECT pages_key FROM process_documents WHERE id = ?")
    .bind(documentId)
    .first<{ pages_key: string | null }>();
  if (!row?.pages_key) return null;
  const object = await env.FILES.get(row.pages_key);
  return object ? await object.json<StoredPages>() : null;
}
