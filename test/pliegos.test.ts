import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { verifyCitation } from "../src/agents/citations";
import { parsePdfPages } from "../src/documents/parse";
import { assessPdf } from "../src/documents/quality";
import expectedJson from "./fixtures/expected.json";

// Real pliegos from test/fixtures/, parsed inside the Workers runtime. The files are read
// through the TEST_FIXTURES service binding because the runtime has no disk access.
// See test/fixtures/README.md for how to add one.

interface Expected {
  pageCount: number;
  needsOcr: boolean;
  emptyPages: number[];
  garbledPages: number[];
  quotes?: { page: number; quote: string }[];
}

const expected = expectedJson as Record<string, Expected>;

const listResponse = await env.TEST_FIXTURES.fetch("http://fixtures/list");
const files = (await listResponse.json()) as string[];

async function load(name: string) {
  const response = await env.TEST_FIXTURES.fetch(`http://fixtures/file/${encodeURIComponent(name)}`);
  expect(response.status).toBe(200);
  const parsed = await parsePdfPages(await response.arrayBuffer());
  return { parsed, report: assessPdf(parsed) };
}

describe("real pliegos", () => {
  it.skipIf(files.length > 0)("has no fixtures yet: add PDFs to test/fixtures/", () => {});

  it.each(files)("%s parses and matches its confirmed baseline", async (name) => {
    const { parsed, report } = await load(name);

    console.log(
      `[pliego] ${name}: pages=${report.pageCount} needsOcr=${report.needsOcr} ` +
        `empty=${JSON.stringify(report.emptyPages)} garbled=${JSON.stringify(report.garbledPages)}`,
    );
    for (const page of report.pages.filter((p) => p.issue)) {
      console.log(`[pliego]   page ${page.page}: ${page.issue} (${page.reason})`);
    }

    expect(parsed.pageCount).toBeGreaterThan(0);
    expect(parsed.pages.map((p) => p.page)).toEqual(Array.from({ length: parsed.pageCount }, (_, i) => i + 1));

    const baseline = expected[name];
    expect(baseline, `${name} has no entry in test/fixtures/expected.json`).toBeDefined();
    expect(report.pageCount).toBe(baseline!.pageCount);
    expect(report.needsOcr).toBe(baseline!.needsOcr);
    expect(report.emptyPages).toEqual(baseline!.emptyPages);
    expect(report.garbledPages).toEqual(baseline!.garbledPages);

    const pages = new Map([[1, parsed.pages]]);
    for (const { page, quote } of baseline!.quotes ?? []) {
      expect(
        verifyCitation(pages, { document_id: 1, page_number: page, verbatim_quote: quote }),
        `quote not found on page ${page}: "${quote}"`,
      ).toBe(true);
    }
  }, 120_000);
});
