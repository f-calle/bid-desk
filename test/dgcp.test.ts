import { describe, expect, it } from "vitest";
import { BudgetExhaustedError, DgcpApiError, DgcpClient } from "../src/dgcp/client";
import { documentIdFromUrl, regimenLegal, siNo, toInt, unspsc } from "../src/dgcp/normalize";
import { guessDocumentRole } from "../src/documents/classify";

const envelope = (content: unknown[], page = 1, pages = 1) =>
  Response.json({ code: 200, hasError: false, page, pages, limit: 2, totalResults: 3, payload: { content } });

function client(responses: Array<() => Response>, maxRequests = 10) {
  const calls: string[] = [];
  const dgcp = new DgcpClient({
    baseUrl: "https://example.test/api/",
    minIntervalMs: 0,
    maxRequests,
    sleep: async () => {},
    fetch: (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      const next = responses.shift();
      if (!next) throw new Error("unexpected request");
      return next();
    }) as typeof fetch,
  });
  return { dgcp, calls };
}

describe("DgcpClient", () => {
  it("walks every page and passes query parameters", async () => {
    const { dgcp, calls } = client([() => envelope([{ a: 1 }, { a: 2 }], 1, 2), () => envelope([{ a: 3 }], 2, 2)]);
    const items = [];
    for await (const page of dgcp.paginate("/procesos", { limit: 2, startdate: "2026-12-01" })) items.push(...page.items);
    expect(items).toHaveLength(3);
    expect(calls[0]).toBe("https://example.test/api/procesos?limit=2&startdate=2026-12-01&page=1");
    expect(calls[1]).toContain("page=2");
  });

  it("retries on 500 and 429, then succeeds", async () => {
    const { dgcp, calls } = client([
      () => new Response("boom", { status: 500 }),
      () => new Response("slow down", { status: 429, headers: { "retry-after": "1" } }),
      () => envelope([{ ok: true }]),
    ]);
    const page = await dgcp.get("/procesos");
    expect(page.items).toHaveLength(1);
    expect(calls).toHaveLength(3);
  });

  it("raises when DGCP reports an error inside a 200 response", async () => {
    const { dgcp } = client([
      () => Response.json({ code: 400, hasError: true, payload: { errors: ["parametro invalido"] } }),
    ]);
    await expect(dgcp.get("/procesos")).rejects.toThrow(DgcpApiError);
  });

  it("does not retry a 404", async () => {
    const { dgcp, calls } = client([() => new Response("nope", { status: 404 })]);
    await expect(dgcp.get("/missing")).rejects.toThrow(DgcpApiError);
    expect(calls).toHaveLength(1);
  });

  it("stops when the request budget is used up", async () => {
    const { dgcp } = client([() => envelope([{ a: 1 }], 1, 5), () => envelope([{ a: 2 }], 2, 5)], 2);
    const run = async () => {
      for await (const _page of dgcp.paginate("/procesos")) void _page;
    };
    await expect(run()).rejects.toThrow(BudgetExhaustedError);
  });
});

describe("normalize", () => {
  it("handles the type differences between endpoints", () => {
    expect(siNo("Si")).toBe(1);
    expect(siNo("No")).toBe(0);
    expect(siNo("N/A")).toBeNull();
    expect(toInt("62056")).toBe(62056);
    expect(toInt(625)).toBe(625);
    expect(unspsc(41104104)).toBe("41104104");
    expect(unspsc("N/A")).toBeNull();
    expect(regimenLegal("2026-01-27T23:00:00Z")).toBe("Ley 340-06");
    expect(regimenLegal("2026-12-01T23:00:02.8966667Z")).toBe("Ley 47-25");
    expect(
      documentIdFromUrl(
        "https://comunidad.comprasdominicana.gob.do/Public/Archive/RetrieveFile/Index?DocumentId=14213445&InCommunity=False",
      ),
    ).toBe(14213445);
  });
});

describe("guessDocumentRole", () => {
  it("sorts files by name", () => {
    expect(guessDocumentRole("SNCC_F034_Presentacion_de_Oferta.docx", "Otro")).toBe("formulario");
    expect(guessDocumentRole("Pliego de Condiciones Específicas.pdf", "Otro")).toBe("pliego");
    expect(guessDocumentRole("Enmienda No. 1.pdf", "Otro")).toBe("enmienda");
    expect(guessDocumentRole("anexo.pdf", "Especificaciones/Ficha Técnica")).toBe("ficha_tecnica");
    expect(guessDocumentRole("Acto administrativo.pdf", null)).toBe("otro");
  });
});
