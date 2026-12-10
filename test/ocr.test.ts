import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { verifyCitation } from "../src/agents/citations";
import { loadDocumentPages } from "../src/documents/download";
import { ocrDocument, ocrPdfPages, ocrPendingDocuments, serviceAccountToken } from "../src/documents/ocr";
import quotesJson from "./fixtures/ocr-quotes.json";
import recordedJson from "./fixtures/santiago-docai-pages.json";

// The page text served by the fake Document AI is what the real service returned for the
// Santiago scan on 2026-12-10 (test/fixtures/santiago-docai-pages.json). The response envelope
// around it is rebuilt here in the shape the API uses: one text, and per page the offsets into it.

const PROCESSOR = "projects/1/locations/us/processors/abc";
const SCANNED = "AYUNTAMIENTO STGO-DAF-CM-2026-0138";
const FIXTURE = "AYUNTAMIENTO-STGO-DAF-CM-2026-0138-pliego.pdf";
const recorded = recordedJson as { page: number; text: string }[];

interface Call {
  url: string;
  authorization: string | null;
  pages: number[];
  bytes: number;
}

function fakeDocumentAi(options: { failOnCall?: number; dropPage?: number } = {}) {
  const calls: Call[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as {
      rawDocument: { content: string; mimeType: string };
      processOptions: { individualPageSelector: { pages: number[] } };
    };
    const wanted = body.processOptions.individualPageSelector.pages;
    calls.push({
      url: String(input),
      authorization: new Headers(init?.headers).get("authorization"),
      pages: wanted,
      bytes: atob(body.rawDocument.content).length,
    });
    if (options.failOnCall === calls.length) return Response.json({ error: { message: "quota" } }, { status: 429 });

    let text = "";
    const pages = [];
    for (const pageNumber of wanted) {
      if (pageNumber === options.dropPage) continue;
      const pageText = recorded.find((page) => page.page === pageNumber)?.text ?? "";
      // The API leaves startIndex out when it is 0, and sends the offsets as strings.
      const segment: Record<string, string> = { endIndex: String(text.length + pageText.length) };
      if (text.length > 0) segment.startIndex = String(text.length);
      text += pageText;
      pages.push({ pageNumber, layout: { textAnchor: { textSegments: pageText ? [segment] : [] } } });
    }
    return Response.json({ document: { text, pages } });
  }) as typeof fetch;
  return { fetchFn, calls };
}

const config = (ai: ReturnType<typeof fakeDocumentAi>) => ({
  processor: PROCESSOR,
  getAccessToken: async () => "test-token",
  fetch: ai.fetchFn,
});

async function scanBytes(): Promise<Uint8Array> {
  const response = await env.TEST_FIXTURES.fetch(`http://fixtures/file/${encodeURIComponent(FIXTURE)}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function documentRow(id: number) {
  return env.DB.prepare("SELECT parse_status, needs_ocr, pages_key, page_count FROM process_documents WHERE id = ?")
    .bind(id)
    .first<{ parse_status: string; needs_ocr: number; pages_key: string | null; page_count: number | null }>();
}

describe("OCR of scanned documents", () => {
  let scanId = 0;
  let digitalId = 0;
  let bytes: Uint8Array;

  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    bytes = await scanBytes();
    await env.DB.prepare("INSERT INTO processes (codigo_proceso, raw, synced_at) VALUES (?, '{}', '2026-12-10T00:00:00Z')")
      .bind(SCANNED)
      .run();
    // The state the download step leaves a scan in: file in R2, empty page text, waiting for OCR.
    const key = `processes/${SCANNED}/14289411/original.pdf`;
    await env.FILES.put(key, bytes);
    const insert = (documentId: number, storageKey: string | null, status: string, needsOcr: number) =>
      env.DB.prepare(
        `INSERT INTO process_documents (codigo_proceso, dgcp_document_id, nombre_documento, storage_key, sha256, page_count, parse_status, needs_ocr)
         VALUES (?,?,?,?,?,?,?,?) RETURNING id`,
      )
        .bind(SCANNED, documentId, "PLIEGO DE CONDICIONES.pdf", storageKey, "abc123", 20, status, needsOcr)
        .first<{ id: number }>();
    scanId = (await insert(14289411, key, "needs_ocr", 1))!.id;
    digitalId = (await insert(14289412, key, "parsed", 0))!.id;
  });

  it("reads every page, at most 10 pages per request, sending the whole file each time", async () => {
    const ai = fakeDocumentAi();
    const pages = await ocrPdfPages(bytes, 20, config(ai));

    expect(ai.calls.map((call) => call.pages)).toEqual([
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
      [11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
    ]);
    for (const call of ai.calls) {
      expect(call.url).toBe(`https://us-documentai.googleapis.com/v1/${PROCESSOR}:process`);
      expect(call.authorization).toBe("Bearer test-token");
      expect(call.bytes).toBe(bytes.byteLength);
    }
    expect(pages.map((page) => page.page)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
    expect(pages[0]!.text).toBe(recorded[0]!.text);
    expect(pages[14]!.text).toBe(recorded[14]!.text);
  });

  it("fails rather than store a document with a page missing", async () => {
    await expect(ocrPdfPages(bytes, 20, config(fakeDocumentAi({ dropPage: 13 })))).rejects.toThrow("no text returned for page 13");
  });

  it("leaves the document waiting when a request fails part way", async () => {
    const result = await ocrPendingDocuments(env, config(fakeDocumentAi({ failOnCall: 2 })));
    expect(result.done).toEqual([]);
    expect(result.failed).toEqual([{ id: scanId, error: "Document AI answered HTTP 429: quota" }]);
    expect(await documentRow(scanId)).toMatchObject({ parse_status: "needs_ocr", pages_key: null });
  });

  it("stores the OCR text so the hand-read quotes pass the citation check", async () => {
    const ai = fakeDocumentAi();
    const result = await ocrPendingDocuments(env, config(ai));
    expect(result.failed).toEqual([]);
    expect(result.done).toEqual([{ id: scanId, pageCount: 20, emptyPages: [] }]);

    // needs_ocr stays set: it records that the file is a scan, so its text came from OCR.
    expect(await documentRow(scanId)).toEqual({
      parse_status: "parsed",
      needs_ocr: 1,
      pages_key: `processes/${SCANNED}/14289411/pages.json`,
      page_count: 20,
    });

    const stored = await loadDocumentPages(env, scanId);
    expect(stored).toMatchObject({ documentId: scanId, sha256: "abc123", pageCount: 20, needsOcr: false, textSource: "ocr" });

    const byDocument = new Map([[scanId, stored!.pages]]);
    const failed = quotesJson.quotes.filter(
      (quote) => !verifyCitation(byDocument, { document_id: scanId, page_number: quote.page, verbatim_quote: quote.quote }),
    );
    expect(failed).toEqual([]);
    // The check still depends on the page: a quote from page 15 is not on page 14.
    const last = quotesJson.quotes.at(-1)!;
    expect(verifyCitation(byDocument, { document_id: scanId, page_number: 14, verbatim_quote: last.quote })).toBe(false);
  });

  it("does not OCR a document twice, or one that is not waiting for OCR", async () => {
    const ai = fakeDocumentAi();
    const result = await ocrPendingDocuments(env, config(ai));
    expect(result).toEqual({ done: [], failed: [] });
    await expect(ocrDocument(env, digitalId, config(ai))).rejects.toThrow("is not waiting for OCR");
    await expect(ocrDocument(env, scanId, config(ai))).rejects.toThrow("is not waiting for OCR");
    expect(ai.calls).toEqual([]);
  });
});

describe("Google service account token", () => {
  it("signs a request with the account key and reuses the token until it is close to expiring", async () => {
    const pair = (await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const pkcs8 = new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer);
    const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...pkcs8)).replace(/(.{64})/g, "$1\n")}\n-----END PRIVATE KEY-----\n`;
    const account = JSON.stringify({
      client_email: "ocr@example.iam.gserviceaccount.com",
      private_key: pem,
      token_uri: "https://oauth2.googleapis.com/token",
    });

    const unbase64url = (value: string) =>
      Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));
    let requests = 0;
    let now = 1_000_000;
    const tokenFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests++;
      expect(String(input)).toBe("https://oauth2.googleapis.com/token");
      const form = new URLSearchParams(String(init?.body));
      expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
      const [header, claims, signature] = form.get("assertion")!.split(".") as [string, string, string];
      const valid = await crypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        pair.publicKey,
        unbase64url(signature),
        new TextEncoder().encode(`${header}.${claims}`),
      );
      expect(valid).toBe(true);
      expect(JSON.parse(new TextDecoder().decode(unbase64url(header)))).toEqual({ alg: "RS256", typ: "JWT" });
      expect(JSON.parse(new TextDecoder().decode(unbase64url(claims)))).toMatchObject({
        iss: "ocr@example.iam.gserviceaccount.com",
        aud: "https://oauth2.googleapis.com/token",
        scope: "https://www.googleapis.com/auth/cloud-platform",
        iat: Math.floor(now / 1000),
        exp: Math.floor(now / 1000) + 3600,
      });
      return Response.json({ access_token: `token-${requests}`, expires_in: 3600 });
    }) as typeof fetch;

    const getToken = serviceAccountToken(account, { fetch: tokenFetch, now: () => now });
    expect(await getToken()).toBe("token-1");
    now += 3000 * 1000;
    expect(await getToken()).toBe("token-1");
    now += 400 * 1000; // under five minutes left
    expect(await getToken()).toBe("token-2");
  });

  it("says what is missing when the secret is not a service account key", () => {
    expect(() => serviceAccountToken("{}")).toThrow("GOOGLE_SERVICE_ACCOUNT_JSON is not a service account key");
  });
});
