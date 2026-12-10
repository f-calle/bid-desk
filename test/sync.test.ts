import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { DgcpClient } from "../src/dgcp/client";
import { runSync } from "../src/ingestion/sync";

// Field names and values below mirror live DGCP responses read on 2026-12-10.
const proceso = (overrides: Record<string, unknown> = {}) => ({
  codigo_proceso: "CAASD-CCC-CP-2026-0022",
  codigo_unidad_compra: 625,
  unidad_compra: "Corporación del Acueducto y Alcantarillado de Santo Domingo",
  modalidad: "Comparación de Precios",
  titulo: "CONTRATACIÓN DE EJECUCIÓN DE OBRAS",
  estado_proceso: "Proceso publicado",
  divisa: "DOP",
  monto_estimado: 163684302.79,
  fecha_publicacion: "2026-12-01T23:00:02.8966667Z",
  fecha_enmienda: "2026-12-11T08:30:00Z",
  fecha_fin_recepcion_ofertas: "2026-12-15T12:00:00Z",
  dirigido_mipymes: "No",
  proceso_lotificado: "No",
  ...overrides,
});

const articulo = {
  codigo_proceso: "CAASD-CCC-CP-2026-0022",
  familia_unspsc: "30220000",
  clase_unspsc: "30222000",
  subclase_unspsc: "30222035",
  descripcion_articulo: "Acueductos y redes de distribución",
  cantidad: 1,
  unidad_medida: "Unidad",
  precio_unitario_estimado: 163684302.79,
  precio_total_estimado: 163684302.79,
};

function fakeDgcp(procesos: unknown[], maxRequests = 20) {
  return new DgcpClient({
    baseUrl: "https://dgcp.test",
    minIntervalMs: 0,
    maxRequests,
    sleep: async () => {},
    fetch: (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const content = url.pathname === "/procesos" ? procesos : [articulo];
      return Response.json({ code: 200, hasError: false, page: 1, pages: 1, payload: { content } });
    }) as typeof fetch,
  });
}

describe("runSync against D1", () => {
  beforeAll(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  });

  it("stores processes and their line items, normalized", async () => {
    const result = await runSync(env, fakeDgcp([proceso()]), { now: new Date("2026-12-10T12:00:00Z") });
    expect(result).toMatchObject({ status: "ok", processesUpserted: 1, processesWithItems: 1, itemsWritten: 1 });

    const row = await env.DB.prepare("SELECT * FROM processes").first<Record<string, unknown>>();
    expect(row).toMatchObject({
      codigo_proceso: "CAASD-CCC-CP-2026-0022",
      dirigido_mipymes: 0,
      regimen_legal: "Ley 47-25",
      monto_estimado: 163684302.79,
    });
    expect(row?.items_synced_at).not.toBeNull();
    const item = await env.DB.prepare("SELECT subclase_unspsc FROM process_items").first();
    expect(item).toEqual({ subclase_unspsc: "30222035" });
  });

  it("does not duplicate on a second run, and re-pulls items after an amendment", async () => {
    await runSync(env, fakeDgcp([proceso()]), { now: new Date("2026-12-10T19:00:00Z") });
    let counts = await env.DB.prepare(
      "SELECT (SELECT count(*) FROM processes) AS p, (SELECT count(*) FROM process_items) AS i",
    ).first();
    expect(counts).toEqual({ p: 1, i: 1 });

    const amended = await runSync(env, fakeDgcp([proceso({ fecha_enmienda: "2026-12-12T08:30:00Z" })]), {
      now: new Date("2026-12-12T12:00:00Z"),
    });
    expect(amended.processesWithItems).toBe(1);
    counts = await env.DB.prepare(
      "SELECT (SELECT count(*) FROM processes) AS p, (SELECT count(*) FROM process_items) AS i",
    ).first();
    expect(counts).toEqual({ p: 1, i: 1 });
  });

  it("ends as partial when the request budget runs out, and logs the run", async () => {
    const result = await runSync(env, fakeDgcp([proceso({ codigo_proceso: "X-2026-0001", fecha_enmienda: null })], 1), {
      now: new Date("2026-12-13T12:00:00Z"),
    });
    expect(result.status).toBe("partial");
    const last = await env.DB.prepare("SELECT status, requests_used FROM sync_runs ORDER BY id DESC LIMIT 1").first();
    expect(last).toEqual({ status: "partial", requests_used: 1 });
  });
});
