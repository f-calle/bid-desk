import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { defineConfig } from "vitest/config";

const FIXTURES_DIR = "./test/fixtures";

// Serves test/fixtures/*.pdf to tests. It runs in Node, because the Workers runtime has no disk.
async function serveFixtures(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/list") {
    const names = (await readdir(FIXTURES_DIR)).filter((name) => name.toLowerCase().endsWith(".pdf")).sort();
    return Response.json(names);
  }
  if (pathname.startsWith("/file/")) {
    const name = basename(decodeURIComponent(pathname.slice("/file/".length)));
    if (!name.toLowerCase().endsWith(".pdf")) return new Response("not found", { status: 404 });
    try {
      return new Response(await readFile(join(FIXTURES_DIR, name)), { headers: { "content-type": "application/pdf" } });
    } catch {
      return new Response("not found", { status: 404 });
    }
  }
  return new Response("not found", { status: 404 });
}

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: { TEST_MIGRATIONS: migrations },
          serviceBindings: { TEST_FIXTURES: serveFixtures },
        },
      }),
    ],
    test: { include: ["test/**/*.test.ts"] },
  };
});
