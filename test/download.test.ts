import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { verifyCitation } from "../src/agents/citations";
import { DgcpClient } from "../src/dgcp/client";
import { downloadProcessDocuments, loadDocumentPages } from "../src/documents/download";

// The document list mirrors live /procesos/documentos responses read on 2026-12-10.
// The files served by the fake portal are the real pliegos in test/fixtures/.

const PORTAL = "https://comunidad.comprasdominicana.gob.do/Public/Archive/RetrieveFile/Index";
const link = (id: number) => `${PORTAL}?DocumentId=${id}&InCommunity=False&InPaymentGateway=False&DocUniqueIdentifier=`;

const DIGITAL = "INAPA-CCC-CP-2026-0041";
const SCANNED = "AYUNTAMIENTO STGO-DAF-CM-2026-0138";

const documentos: Record<string, unknown[]> = {
  [DIGITAL]: [
    { nombre_documento: "Pliego CP-0041 .pdf", codigo_proceso: DIGITAL, tipo_documento: "Otro", url_documento: link(14289487) },
    {
      nombre_documento: "CONTRATO DE EJECUCIÓN DE SERVICIOS.docx",
      codigo_proceso: DIGITAL,
      tipo_documento: "Contrato",
      fecha_carga_archivo: "2026-12-09T20:25:29.2531723Z",
      url_documento: link(14289469),
    },
    { nombre_documento: "MAE.pdf", codigo_proceso: DIGITAL, tipo_documento: "Otro", url_documento: link(14289484) },
    { nombre_documento: "SIN ENLACE.pdf", codigo_proceso: DIGITAL, tipo_documento: "Otro", url_documento: null },
  ],
  [SCANNED]: [
    { nombre_documento: "PLIEGO DE CONDICIONES.pdf", codigo_proceso: SCANNED, tipo_documento: "Otro", url_documento: link(14289411) },
  ],
  "EVIL-2026-0001": [
    { nombre_documento: "pliego.pdf", codigo_proceso: "EVIL-2026-0001", tipo_documento: "Otro", url_documento: "https://example.com/x?DocumentId=1" },
  ],
};

const fixtureFor: Record<string, string> = {
  "14289487": "INAPA-CCC-CP-2026-0041-pliego.pdf",
  "14289411": "AYUNTAMIENTO-STGO-DAF-CM-2026-0138-pliego.pdf",
};

function fakeDgcp() {
  return new DgcpClient({
    baseUrl: "https://dgcp.test",
    minIntervalMs: 0,
    sleep: async () => {},
    fetch: (async (input: RequestInfo | URL) => {
      const content = documentos[new URL(String(input)).searchParams.get("proceso") ?? ""] ?? [];
      return Response.json({ code: 200, hasError: false, page: 1, pages: 1, payload: { content } });
    }) as typeof fetch,
  });
}

/** Stands in for the portal and counts how often each document is requested. */
function fakePortal(broken: string[] = []) {
  const requests: string[] = [];
  const portalFetch = (async (input: RequestInfo | URL) => {
    const id = new URL(String(input)).searchParams.get("DocumentId") ?? "";
    requests.push(id);
    if (broken.includes(id)) return new Response("error", { status: 500 });
    const fixture = fixtureFor[id];
    if (fixture) return env.TEST_FIXTURES.fetch(`http://fixtures/file/${encodeURIComponent(fixture)}`);
    if (id === "14289469") {
      // A .docx is a zip: it starts with "PK".
      return new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]), {
        headers: { "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
      });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { portalFetch, requests };
}

const options = (portal: ReturnType<typeof fakePortal>) => ({ fetch: portal.portalFetch, sleep: async () => {}, minIntervalMs: 0 });

describe("document download into R2", () => {
  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    for (const codigo of Object.keys(documentos)) {
      await env.DB.prepare("INSERT INTO processes (codigo_proceso, raw, synced_at) VALUES (?, '{}', '2026-12-10T00:00:00Z')")
        .bind(codigo)
        .run();
    }
  });

  it("stores a digital pliego with its per-page text, and leaves failed downloads pending", async () => {
    const portal = fakePortal(["14289484"]);
    const result = await downloadProcessDocuments(env, fakeDgcp(), DIGITAL, options(portal));

    expect(result.listed).toBe(4);
    expect(result.skipped).toBe(0);
    expect(result.failed).toEqual([{ id: expect.any(Number), nombre: "MAE.pdf", error: "portal answered HTTP 500" }]);

    const pliego = result.stored.find((doc) => doc.nombre === "Pliego CP-0041 .pdf")!;
    expect(pliego).toMatchObject({
      storageKey: `processes/${DIGITAL}/14289487/original.pdf`,
      pagesKey: `processes/${DIGITAL}/14289487/pages.json`,
      pageCount: 38,
      needsOcr: false,
      parseStatus: "parsed",
    });
    expect(pliego.sha256).toMatch(/^[0-9a-f]{64}$/);

    const original = await env.FILES.get(pliego.storageKey);
    expect(original?.size).toBe(pliego.bytes);
    expect(original?.httpMetadata?.contentType).toBe("application/pdf");

    // The stored text is what the citation check reads later.
    const pages = await loadDocumentPages(env, pliego.id);
    expect(pages).toMatchObject({ documentId: pliego.id, sha256: pliego.sha256, pageCount: 38 });
    const quote = "Las ofertas presentadas por los oferentes deben estar vigentes hasta el 12 de abril del 2027.";
    const byDocument = new Map([[pliego.id, pages!.pages]]);
    expect(verifyCitation(byDocument, { document_id: pliego.id, page_number: 13, verbatim_quote: quote })).toBe(true);
    expect(verifyCitation(byDocument, { document_id: pliego.id, page_number: 12, verbatim_quote: quote })).toBe(false);

    const rows = await env.DB.prepare(
      "SELECT nombre_documento, role, parse_status, storage_key IS NOT NULL AS stored FROM process_documents WHERE codigo_proceso = ? ORDER BY id",
    )
      .bind(DIGITAL)
      .all();
    // The entry without a DocumentId is not recorded.
    expect(rows.results).toEqual([
      { nombre_documento: "Pliego CP-0041 .pdf", role: "pliego", parse_status: "parsed", stored: 1 },
      { nombre_documento: "CONTRATO DE EJECUCIÓN DE SERVICIOS.docx", role: "otro", parse_status: "unsupported", stored: 1 },
      { nombre_documento: "MAE.pdf", role: "otro", parse_status: "pending", stored: 0 },
    ]);
  });

  it("keeps a .docx without page text until it can be converted", async () => {
    const row = await env.DB.prepare(
      "SELECT id, storage_key, pages_key, page_count FROM process_documents WHERE dgcp_document_id = 14289469",
    ).first<{ id: number; storage_key: string; pages_key: string | null; page_count: number | null }>();
    expect(row).toMatchObject({ storage_key: `processes/${DIGITAL}/14289469/original.docx`, pages_key: null, page_count: null });
    expect(await loadDocumentPages(env, row!.id)).toBeNull();
  });

  it("fetches each file once: a second run only retries what failed", async () => {
    const portal = fakePortal();
    const result = await downloadProcessDocuments(env, fakeDgcp(), DIGITAL, options(portal));
    expect(portal.requests).toEqual(["14289484"]);
    expect(result.skipped).toBe(2);
    expect(result.failed).toEqual([{ id: expect.any(Number), nombre: "MAE.pdf", error: "portal answered HTTP 404" }]);
    const count = await env.DB.prepare("SELECT count(*) AS n FROM process_documents WHERE codigo_proceso = ?").bind(DIGITAL).first();
    expect(count).toEqual({ n: 3 });
  });

  it("stores a scanned pliego and marks it for OCR", async () => {
    const result = await downloadProcessDocuments(env, fakeDgcp(), SCANNED, options(fakePortal()));
    expect(result.stored).toHaveLength(1);
    expect(result.stored[0]).toMatchObject({ pageCount: 20, needsOcr: true, parseStatus: "needs_ocr" });
    const row = await env.DB.prepare("SELECT needs_ocr, parse_status, page_count FROM process_documents WHERE codigo_proceso = ?")
      .bind(SCANNED)
      .first();
    expect(row).toEqual({ needs_ocr: 1, parse_status: "needs_ocr", page_count: 20 });
  });

  it("can be limited by role and by count", async () => {
    await env.DB.prepare("UPDATE process_documents SET storage_key = NULL, parse_status = 'pending' WHERE codigo_proceso = ?")
      .bind(DIGITAL)
      .run();
    const byRole = fakePortal();
    await downloadProcessDocuments(env, fakeDgcp(), DIGITAL, { ...options(byRole), roles: ["pliego"] });
    expect(byRole.requests).toEqual(["14289487"]);

    const byCount = fakePortal();
    await downloadProcessDocuments(env, fakeDgcp(), DIGITAL, { ...options(byCount), maxDocuments: 1 });
    expect(byCount.requests).toEqual(["14289469"]);
  });

  it("refuses a download link that is not on the portal", async () => {
    const portal = fakePortal();
    const result = await downloadProcessDocuments(env, fakeDgcp(), "EVIL-2026-0001", options(portal));
    expect(portal.requests).toEqual([]);
    expect(result.failed[0]?.error).toBe("refusing to download from example.com");
  });
});
