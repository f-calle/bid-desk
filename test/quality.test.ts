import { describe, expect, it } from "vitest";
import { assessPage, assessPdf } from "../src/documents/quality";

const PROSE =
  "El oferente deberá presentar una garantía de seriedad de la oferta equivalente al uno por ciento (1%) " +
  "del monto total de su oferta, en la forma y por el plazo que se indican en el presente pliego de " +
  "condiciones específicas, a favor de la entidad contratante y con la vigencia requerida.";

describe("page text quality", () => {
  it("passes ordinary Spanish prose", () => {
    expect(assessPage({ page: 1, text: PROSE }).issue).toBeNull();
  });

  it("passes a price table with few function words", () => {
    const table = "Ítem Descripción Unidad Cantidad\n1 Laptop 14 pulgadas UD 25\n2 Monitor 24 pulgadas UD 40\n3 Teclado USB UD 40";
    expect(assessPage({ page: 1, text: table }).issue).toBeNull();
  });

  it("flags a page with almost no text as empty", () => {
    expect(assessPage({ page: 4, text: "  \n 12 \n" })).toMatchObject({ page: 4, issue: "empty" });
  });

  it("flags replacement and private-use characters as garbled", () => {
    const text = PROSE.replace(/[aeiou]/g, "�");
    expect(assessPage({ page: 1, text }).issue).toBe("garbled");
    expect(assessPage({ page: 1, text: PROSE.replace(/e/g, "") }).issue).toBe("garbled");
  });

  it("flags letter-spaced text as garbled", () => {
    const text = PROSE.replace(/\s+/g, "").split("").join(" ");
    expect(assessPage({ page: 1, text })).toMatchObject({ issue: "garbled", reason: expect.stringContaining("letter-spaced") });
  });

  it("flags text from a broken font map as garbled", () => {
    // Every letter shifted by one: still letters, but not Spanish.
    const text = PROSE.replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 96) % 26) + 97));
    expect(assessPage({ page: 1, text }).issue).toBe("garbled");
  });

  it("lists empty and garbled pages for a whole document", () => {
    const report = assessPdf({
      pageCount: 3,
      needsOcr: false,
      pages: [
        { page: 1, text: "" },
        { page: 2, text: PROSE },
        { page: 3, text: PROSE.replace(/[aeiou]/g, "�") },
      ],
    });
    expect(report).toMatchObject({ pageCount: 3, needsOcr: false, emptyPages: [1], garbledPages: [3] });
  });
});
