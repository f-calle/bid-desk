import { BudgetExhaustedError, type DgcpClient, type DgcpItem } from "../dgcp/client";
import { regimenLegal, siNo, toInt, toNumber, toText, unspsc } from "../dgcp/normalize";
import type { Env } from "../env";

const BATCH_SIZE = 40;

export interface SyncResult {
  processesUpserted: number;
  processesWithItems: number;
  itemsWritten: number;
  requestsUsed: number;
  status: "ok" | "partial" | "failed";
  error?: string;
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

async function runBatches(db: D1Database, statements: D1PreparedStatement[]): Promise<void> {
  for (let i = 0; i < statements.length; i += BATCH_SIZE) {
    await db.batch(statements.slice(i, i + BATCH_SIZE));
  }
}

function processStatement(db: D1Database, item: DgcpItem, now: string): D1PreparedStatement | null {
  const codigo = toText(item.codigo_proceso);
  if (!codigo) return null;
  const fechaPublicacion = toText(item.fecha_publicacion);
  return db
    .prepare(
      `INSERT INTO processes (
         codigo_proceso, codigo_unidad_compra, unidad_compra, modalidad, tipo_excepcion, titulo,
         descripcion, estado_proceso, objeto_proceso, subobjeto_proceso, divisa, monto_estimado,
         fecha_publicacion, fecha_enmienda, fecha_fin_recepcion_ofertas, fecha_apertura_ofertas,
         fecha_estimada_adjudicacion, dirigido_mipymes, dirigido_mipymes_mujeres, proceso_lotificado,
         url, regimen_legal, raw, synced_at
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT (codigo_proceso) DO UPDATE SET
         codigo_unidad_compra = excluded.codigo_unidad_compra,
         unidad_compra = excluded.unidad_compra,
         modalidad = excluded.modalidad,
         tipo_excepcion = excluded.tipo_excepcion,
         titulo = excluded.titulo,
         descripcion = excluded.descripcion,
         estado_proceso = excluded.estado_proceso,
         objeto_proceso = excluded.objeto_proceso,
         subobjeto_proceso = excluded.subobjeto_proceso,
         divisa = excluded.divisa,
         monto_estimado = excluded.monto_estimado,
         fecha_publicacion = excluded.fecha_publicacion,
         fecha_fin_recepcion_ofertas = excluded.fecha_fin_recepcion_ofertas,
         fecha_apertura_ofertas = excluded.fecha_apertura_ofertas,
         fecha_estimada_adjudicacion = excluded.fecha_estimada_adjudicacion,
         dirigido_mipymes = excluded.dirigido_mipymes,
         dirigido_mipymes_mujeres = excluded.dirigido_mipymes_mujeres,
         proceso_lotificado = excluded.proceso_lotificado,
         url = excluded.url,
         regimen_legal = excluded.regimen_legal,
         raw = excluded.raw,
         synced_at = excluded.synced_at,
         -- an amendment can change the line items, so fetch them again
         items_synced_at = CASE
           WHEN processes.fecha_enmienda IS excluded.fecha_enmienda THEN processes.items_synced_at
           ELSE NULL
         END,
         fecha_enmienda = excluded.fecha_enmienda`,
    )
    .bind(
      codigo,
      toInt(item.codigo_unidad_compra),
      toText(item.unidad_compra),
      toText(item.modalidad),
      toText(item.tipo_excepcion),
      toText(item.titulo),
      toText(item.descripcion),
      toText(item.estado_proceso),
      toText(item.objeto_proceso),
      toText(item.subobjeto_proceso),
      toText(item.divisa),
      toNumber(item.monto_estimado),
      fechaPublicacion,
      toText(item.fecha_enmienda),
      toText(item.fecha_fin_recepcion_ofertas),
      toText(item.fecha_apertura_ofertas),
      toText(item.fecha_estimada_adjudicacion),
      siNo(item.dirigido_mipymes),
      siNo(item.dirigido_mipymes_mujeres),
      siNo(item.proceso_lotificado),
      toText(item.url),
      regimenLegal(fechaPublicacion),
      JSON.stringify(item),
      now,
    );
}

function itemStatement(db: D1Database, codigo: string, item: DgcpItem): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO process_items (
         codigo_proceso, familia_unspsc, clase_unspsc, subclase_unspsc, descripcion_articulo,
         descripcion_usuario, cantidad, unidad_medida, precio_unitario_estimado,
         precio_total_estimado, raw
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .bind(
      codigo,
      unspsc(item.familia_unspsc),
      unspsc(item.clase_unspsc),
      unspsc(item.subclase_unspsc),
      toText(item.descripcion_articulo),
      toText(item.descripcion_usuario),
      toNumber(item.cantidad),
      toText(item.unidad_medida),
      toNumber(item.precio_unitario_estimado),
      toNumber(item.precio_total_estimado),
      JSON.stringify(item),
    );
}

/**
 * One scheduled run:
 *  1. pull processes published in the last `windowDays` days and upsert them
 *  2. pull line items for processes that do not have them yet, newest first
 * If the request budget runs out, the run ends as "partial" and the next run continues.
 */
export async function runSync(
  env: Env,
  client: DgcpClient,
  options: { now?: Date; windowDays?: number } = {},
): Promise<SyncResult> {
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const windowDays = options.windowDays ?? 3;
  const start = new Date(now.getTime() - windowDays * 86_400_000);
  const params = { startdate: isoDate(start), enddate: isoDate(now), limit: 1000 };

  const run = await env.DB.prepare(
    "INSERT INTO sync_runs (endpoint, params, status) VALUES (?, ?, 'running') RETURNING id",
  )
    .bind("/procesos", JSON.stringify(params))
    .first<{ id: number }>();

  const result: SyncResult = {
    processesUpserted: 0,
    processesWithItems: 0,
    itemsWritten: 0,
    requestsUsed: 0,
    status: "ok",
  };

  try {
    for await (const page of client.paginate("/procesos", params)) {
      const statements = page.items
        .map((item) => processStatement(env.DB, item, nowIso))
        .filter((statement): statement is D1PreparedStatement => statement !== null);
      await runBatches(env.DB, statements);
      result.processesUpserted += statements.length;
    }

    const pending = await env.DB.prepare(
      `SELECT codigo_proceso FROM processes
       WHERE items_synced_at IS NULL
       ORDER BY fecha_publicacion DESC
       LIMIT ?`,
    )
      .bind(Math.max(0, client.budgetLeft))
      .all<{ codigo_proceso: string }>();

    for (const row of pending.results) {
      const items: DgcpItem[] = [];
      for await (const page of client.paginate("/procesos/articulos", { proceso: row.codigo_proceso, limit: 1000 })) {
        items.push(...page.items);
      }
      await runBatches(env.DB, [
        env.DB.prepare("DELETE FROM process_items WHERE codigo_proceso = ?").bind(row.codigo_proceso),
        ...items.map((item) => itemStatement(env.DB, row.codigo_proceso, item)),
      ]);
      await env.DB.prepare("UPDATE processes SET items_synced_at = ? WHERE codigo_proceso = ?")
        .bind(nowIso, row.codigo_proceso)
        .run();
      result.processesWithItems++;
      result.itemsWritten += items.length;
    }

    const left = await env.DB.prepare(
      "SELECT count(*) AS n FROM processes WHERE items_synced_at IS NULL",
    ).first<{ n: number }>();
    if ((left?.n ?? 0) > 0) result.status = "partial";
  } catch (error) {
    if (error instanceof BudgetExhaustedError) {
      result.status = "partial";
    } else {
      result.status = "failed";
      result.error = error instanceof Error ? error.message : String(error);
    }
  }

  result.requestsUsed = client.requestsUsed;
  if (run) {
    await env.DB.prepare(
      `UPDATE sync_runs
       SET status = ?, error = ?, requests_used = ?, rows_upserted = ?,
           finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ?`,
    )
      .bind(
        result.status,
        result.error ?? null,
        result.requestsUsed,
        result.processesUpserted + result.itemsWritten,
        run.id,
      )
      .run();
  }
  return result;
}
