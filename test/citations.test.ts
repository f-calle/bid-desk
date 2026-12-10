import { describe, expect, it } from "vitest";
import { checkAudit, normalizeForMatch, type PagesByDocument } from "../src/agents/citations";
import { AuditResult } from "../src/agents/schemas";

const pages: PagesByDocument = new Map([
  [
    1,
    [
      { page: 1, text: "El oferente deberá estar al día con la DGII y la TSS al momento de ofertar." },
      { page: 2, text: "Se requiere experiencia mínima de cinco (5) años en contratos similares." },
    ],
  ],
]);

const base = {
  fit_score: 40,
  summary_es: "Resumen.",
  legal_regime: "Ley 47-25" as const,
  fixable_gaps: [],
  key_dates: [],
  guarantees: [],
  not_found: [],
};

const blocker = (page: number, quote: string) => ({
  title: "Experiencia",
  category: "experiencia" as const,
  requirement: "Cinco años de experiencia",
  why_blocking: "La empresa tiene dos",
  subsanable: false as const,
  vault_evidence: null,
  citation: { document_id: 1, page_number: page, verbatim_quote: quote },
});

describe("normalizeForMatch", () => {
  it("ignores accents, case, spacing and line-break hyphens", () => {
    expect(normalizeForMatch("Garantía  de\nSERIEDAD equiva-\nlente")).toBe("garantia de seriedad equivalente");
  });

  // Seen on a real pliego: "artículo 68 de la ley 47-" at the end of a line, "25." on the next.
  it("keeps the hyphen of a number broken across lines", () => {
    expect(normalizeForMatch("artículo 68 de la ley 47-\n25.")).toBe("articulo 68 de la ley 47-25.");
    expect(normalizeForMatch("STGO-DAF-CM-2026- \n 0138")).toBe("stgo-daf-cm-2026-0138");
    expect(normalizeForMatch("ley 47–\n25")).toBe("ley 47-25");
  });

  it("does not join numbers that are only next to each other", () => {
    expect(normalizeForMatch("ley 47\n25 de enero")).toBe("ley 47 25 de enero");
    expect(normalizeForMatch("del 10 - 20 de mayo")).toBe("del 10 - 20 de mayo");
  });
});

describe("checkAudit", () => {
  it("forces NO_GO when a cited hard blocker survives", () => {
    const audit = AuditResult.parse({
      ...base,
      verdict: "GO",
      hard_blockers: [blocker(2, "experiencia mínima de cinco (5) años")],
    });
    const checked = checkAudit(audit, pages);
    expect(checked.result.verdict).toBe("NO_GO");
    expect(checked.citationsFailed).toBe(0);
    expect(checked.needsReview).toBe(false);
  });

  it("drops a finding whose quote is not on the cited page and flags the audit", () => {
    const audit = AuditResult.parse({
      ...base,
      verdict: "NO_GO",
      hard_blockers: [blocker(1, "experiencia mínima de diez (10) años")],
    });
    const checked = checkAudit(audit, pages);
    expect(checked.result.hard_blockers).toHaveLength(0);
    expect(checked.result.verdict).toBe("CONDITIONAL_GO");
    expect(checked.citationsFailed).toBe(1);
    expect(checked.needsReview).toBe(true);
  });

  it("rejects findings without a citation at the schema level", () => {
    const { citation: _omit, ...noCitation } = blocker(2, "experiencia mínima de cinco (5) años");
    const parsed = AuditResult.safeParse({ ...base, verdict: "NO_GO", hard_blockers: [noCitation] });
    expect(parsed.success).toBe(false);
  });
});
