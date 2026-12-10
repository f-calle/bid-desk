import type { Env } from "../env";
import type { StoredPages } from "./download";
import type { ParsedPage } from "./parse";
import { assessPage } from "./quality";

// Scans have no text layer, so the download step stores them with parse_status "needs_ocr".
// Here they are read with Google Document AI and the per-page text is stored in the same
// pages.json a digital PDF gets, so the citation check works the same way on both.

/** A synchronous Document AI request takes at most 15 pages. */
const PAGES_PER_REQUEST = 10;
const SCOPE = "https://www.googleapis.com/auth/cloud-platform";

export interface OcrConfig {
  /** Full processor name: projects/{project}/locations/{location}/processors/{id} */
  processor: string;
  getAccessToken: () => Promise<string>;
  fetch?: typeof fetch;
}

export interface OcrResult {
  done: { id: number; pageCount: number; emptyPages: number[] }[];
  failed: { id: number; error: string }[];
}

interface DocumentAiResponse {
  document?: {
    text?: string;
    pages?: {
      pageNumber?: number;
      layout?: { textAnchor?: { textSegments?: { startIndex?: string | number; endIndex?: string | number }[] } };
    }[];
  };
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function toBase64Url(input: Uint8Array | string): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  return toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function processUrl(processor: string): string {
  const match = /^projects\/[^/]+\/locations\/([a-z0-9-]+)\/processors\/[^/]+$/.exec(processor);
  if (!match) throw new Error("DOCAI_PROCESSOR is not a full processor name");
  return `https://${match[1]}-documentai.googleapis.com/v1/${processor}:process`;
}

/**
 * Reads the text of every page of a PDF with Document AI. The whole file goes in each request
 * and the pages are picked a few at a time. Throws if any page does not come back, so a
 * document is never stored with a hole in it. A blank page comes back with empty text.
 */
export async function ocrPdfPages(bytes: Uint8Array, pageCount: number, config: OcrConfig): Promise<ParsedPage[]> {
  const fetchFn = config.fetch ?? ((input, init) => fetch(input, init));
  const url = processUrl(config.processor);
  const content = toBase64(bytes);
  const pages: ParsedPage[] = [];

  for (let first = 1; first <= pageCount; first += PAGES_PER_REQUEST) {
    const wanted: number[] = [];
    for (let page = first; page < first + PAGES_PER_REQUEST && page <= pageCount; page++) wanted.push(page);

    const response = await fetchFn(url, {
      method: "POST",
      headers: { authorization: `Bearer ${await config.getAccessToken()}`, "content-type": "application/json" },
      body: JSON.stringify({
        rawDocument: { content, mimeType: "application/pdf" },
        processOptions: { individualPageSelector: { pages: wanted } },
        fieldMask: "text,pages.pageNumber,pages.layout",
      }),
    });
    if (!response.ok) {
      const detail = await response
        .json<{ error?: { message?: string } }>()
        .then((body) => body.error?.message)
        .catch(() => undefined);
      throw new Error(`Document AI answered HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
    }

    const { document } = await response.json<DocumentAiResponse>();
    const text = document?.text ?? "";
    const returned = document?.pages ?? [];
    // The response lists the picked pages in order. They are matched by position, because the
    // count is what is certain; a short answer names the first page that did not come back.
    if (returned.length !== wanted.length) {
      const got = new Set(returned.map((page) => page.pageNumber));
      throw new Error(`no text returned for page ${wanted.find((pageNumber) => !got.has(pageNumber)) ?? wanted[0]}`);
    }
    for (const [index, pageNumber] of wanted.entries()) {
      const page = returned[index]!;
      const segments = page.layout?.textAnchor?.textSegments ?? [];
      const pageText = segments.map((segment) => text.slice(Number(segment.startIndex ?? 0), Number(segment.endIndex ?? 0))).join("");
      pages.push({ page: pageNumber, text: pageText });
    }
  }
  return pages;
}

interface OcrRow {
  id: number;
  codigo_proceso: string;
  storage_key: string | null;
  sha256: string | null;
  page_count: number | null;
  parse_status: string;
}

/** OCRs one stored scan and saves its per-page text. Throws and leaves it waiting on any failure. */
export async function ocrDocument(env: Env, documentId: number, config: OcrConfig): Promise<OcrResult["done"][number]> {
  const row = await env.DB.prepare(
    "SELECT id, codigo_proceso, storage_key, sha256, page_count, parse_status FROM process_documents WHERE id = ?",
  )
    .bind(documentId)
    .first<OcrRow>();
  if (!row) throw new Error(`document ${documentId} does not exist`);
  if (row.parse_status !== "needs_ocr" || !row.storage_key || !row.page_count) {
    throw new Error(`document ${documentId} is not waiting for OCR`);
  }

  const object = await env.FILES.get(row.storage_key);
  if (!object) throw new Error(`document ${documentId} is missing from storage`);
  const bytes = new Uint8Array(await object.arrayBuffer());

  const pages = await ocrPdfPages(bytes, row.page_count, config);
  const stored: StoredPages = {
    documentId: row.id,
    sha256: row.sha256 ?? "",
    pageCount: row.page_count,
    pages,
    needsOcr: false,
    textSource: "ocr",
    ocrProcessor: config.processor,
  };
  const pagesKey = row.storage_key.replace(/\/[^/]+$/, "/pages.json");
  await env.FILES.put(pagesKey, JSON.stringify(stored), { httpMetadata: { contentType: "application/json" } });
  await env.DB.prepare("UPDATE process_documents SET pages_key = ?, parse_status = 'parsed' WHERE id = ?")
    .bind(pagesKey, row.id)
    .run();

  const emptyPages = pages.filter((page) => assessPage(page).issue === "empty").map((page) => page.page);
  return { id: row.id, pageCount: row.page_count, emptyPages };
}

/** OCRs the stored scans that are waiting, oldest first. A failed one stays waiting for the next run. */
export async function ocrPendingDocuments(
  env: Env,
  config: OcrConfig,
  options: { codigoProceso?: string; maxDocuments?: number } = {},
): Promise<OcrResult> {
  const rows = await env.DB.prepare(
    `SELECT id FROM process_documents
     WHERE parse_status = 'needs_ocr' AND storage_key IS NOT NULL AND (?1 IS NULL OR codigo_proceso = ?1)
     ORDER BY id LIMIT ?2`,
  )
    .bind(options.codigoProceso ?? null, options.maxDocuments ?? 5)
    .all<{ id: number }>();

  const result: OcrResult = { done: [], failed: [] };
  for (const { id } of rows.results) {
    try {
      result.done.push(await ocrDocument(env, id, config));
    } catch (error) {
      result.failed.push({ id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return result;
}

/**
 * Returns a function that gives a Google access token for a service account key (the JSON
 * file Google issues), asking for a new one only when the current one is close to expiring.
 */
export function serviceAccountToken(
  keyJson: string,
  options: { fetch?: typeof fetch; now?: () => number } = {},
): () => Promise<string> {
  const fetchFn = options.fetch ?? ((input, init) => fetch(input, init));
  const now = options.now ?? (() => Date.now());

  let account: { client_email?: string; private_key?: string; token_uri?: string };
  try {
    account = JSON.parse(keyJson);
  } catch {
    account = {};
  }
  const { client_email: email, private_key: privateKey } = account;
  if (!email || !privateKey) throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is not a service account key");
  const tokenUri = account.token_uri ?? "https://oauth2.googleapis.com/token";

  let cached: { token: string; expiresAt: number } | null = null;

  return async () => {
    if (cached && cached.expiresAt - now() > 5 * 60 * 1000) return cached.token;

    const der = Uint8Array.from(atob(privateKey.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "")), (char) => char.charCodeAt(0));
    const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
    const issuedAt = Math.floor(now() / 1000);
    const unsigned = `${toBase64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${toBase64Url(
      JSON.stringify({ iss: email, scope: SCOPE, aud: tokenUri, iat: issuedAt, exp: issuedAt + 3600 }),
    )}`;
    const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned)));

    const response = await fetchFn(tokenUri, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: `${unsigned}.${toBase64Url(signature)}`,
      }).toString(),
    });
    if (!response.ok) throw new Error(`Google token request answered HTTP ${response.status}`);
    const body = await response.json<{ access_token?: string; expires_in?: number }>();
    if (!body.access_token) throw new Error("Google token request returned no token");
    cached = { token: body.access_token, expiresAt: now() + (body.expires_in ?? 3600) * 1000 };
    return cached.token;
  };
}

/** The OCR settings of this Worker, or null when OCR is not configured. */
export function ocrConfigFromEnv(env: Env): OcrConfig | null {
  if (!env.DOCAI_PROCESSOR || !env.GOOGLE_SERVICE_ACCOUNT_JSON) return null;
  return { processor: env.DOCAI_PROCESSOR, getAccessToken: serviceAccountToken(env.GOOGLE_SERVICE_ACCOUNT_JSON) };
}
