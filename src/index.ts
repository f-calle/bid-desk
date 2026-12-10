import { DgcpClient } from "./dgcp/client";
import type { Env } from "./env";
import { runSync } from "./ingestion/sync";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      const lastRun = await env.DB.prepare(
        "SELECT endpoint, status, rows_upserted, started_at, finished_at FROM sync_runs ORDER BY id DESC LIMIT 1",
      ).first();
      return Response.json({ ok: true, lastRun });
    }
    return new Response("Not found", { status: 404 });
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const client = new DgcpClient({ baseUrl: env.DGCP_BASE_URL });
    ctx.waitUntil(runSync(env, client).then((result) => console.log("dgcp sync", JSON.stringify(result))));
  },
} satisfies ExportedHandler<Env>;
