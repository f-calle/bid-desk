import { PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { verifyCitation } from "../src/agents/citations";
import { parsePdfPages } from "../src/documents/parse";

// Builds a small text PDF and reads it back inside the Workers runtime.
// A synthetic file proves the mechanism; real pliegos still need their own check.
async function buildPdf(pages: string[][]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const lines of pages) {
    const page = doc.addPage([612, 792]);
    lines.forEach((line, index) => page.drawText(line, { x: 50, y: 740 - index * 18, size: 11, font }));
  }
  return doc.save();
}

const PAGES = [
  ["PLIEGO DE CONDICIONES ESPECÍFICAS", "Adquisición de equipos informáticos para la institución."],
  [
    "2.14 Garantía de seriedad de la oferta",
    "El oferente deberá presentar una garantía de seriedad equiva-",
    "lente al uno por ciento (1%) del monto total de su oferta.",
  ],
  ["3.1 Documentación legal", "Certificación de la DGII vigente a la fecha de recepción de ofertas."],
];

describe("PDF page text in the Workers runtime", () => {
  it("returns one text block per page, numbered from 1", async () => {
    const parsed = await parsePdfPages(await buildPdf(PAGES));
    expect(parsed.pageCount).toBe(3);
    expect(parsed.pages.map((p) => p.page)).toEqual([1, 2, 3]);
    expect(parsed.pages[0]!.text).toContain("PLIEGO DE CONDICIONES ESPECÍFICAS");
    expect(parsed.pages[2]!.text).toContain("Certificación de la DGII");
    expect(parsed.needsOcr).toBe(false);
  });

  it("verifies a quote on the right page and rejects it on the wrong one", async () => {
    const parsed = await parsePdfPages(await buildPdf(PAGES));
    const pages = new Map([[7, parsed.pages]]);
    // The quote spans a line break with a hyphenated word, as real pliegos do.
    const quote = "garantía de seriedad equivalente al uno por ciento (1%) del monto total";
    expect(verifyCitation(pages, { document_id: 7, page_number: 2, verbatim_quote: quote })).toBe(true);
    expect(verifyCitation(pages, { document_id: 7, page_number: 3, verbatim_quote: quote })).toBe(false);
    expect(verifyCitation(pages, { document_id: 8, page_number: 2, verbatim_quote: quote })).toBe(false);
  });

  it("flags a PDF with no text layer as needing OCR", async () => {
    const parsed = await parsePdfPages(await buildPdf([[], []]));
    expect(parsed.pageCount).toBe(2);
    expect(parsed.needsOcr).toBe(true);
  });
});
