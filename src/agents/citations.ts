import type { ParsedPage } from "../documents/parse";
import type { AuditResult, Citation } from "./schemas";

/**
 * Makes text comparable: joins words hyphenated across a line break, strips
 * accents, lowercases, unifies quote and dash characters, collapses whitespace.
 * A number broken across lines after its hyphen ("ley 47-" / "25") keeps the
 * hyphen and loses only the break, because there the hyphen is part of the number.
 */
export function normalizeForMatch(text: string): string {
  return text
    .replace(/(\p{L})-\s*\n\s*(\p{L})/gu, "$1$2")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[‘’‚´`]/g, "'")
    .replace(/[“”„«»]/g, '"')
    .replace(/[‐-―]/g, "-")
    .replace(/(\d)-[ \t]*\n\s*(\d)/g, "$1-$2")
    .replace(/\s+/g, " ")
    .trim();
}

export type PagesByDocument = Map<number, ParsedPage[]>;

/** True only if the quote appears on the cited page of the cited document. */
export function verifyCitation(pagesByDocument: PagesByDocument, citation: Citation): boolean {
  const page = pagesByDocument.get(citation.document_id)?.find((p) => p.page === citation.page_number);
  if (!page) return false;
  const quote = normalizeForMatch(citation.verbatim_quote);
  return quote.length >= 12 && normalizeForMatch(page.text).includes(quote);
}

export interface CheckedAudit {
  result: AuditResult;
  citationsTotal: number;
  citationsFailed: number;
  needsReview: boolean;
}

const MAX_FAILED_SHARE = 0.2;

/**
 * Drops findings whose quote is not on the cited page, then makes the verdict
 * consistent: any hard blocker that survives forces NO_GO.
 */
export function checkAudit(audit: AuditResult, pagesByDocument: PagesByDocument): CheckedAudit {
  let total = 0;
  let failed = 0;
  const keep = <T extends { citation: Citation }>(findings: T[]): T[] =>
    findings.filter((finding) => {
      total++;
      const ok = verifyCitation(pagesByDocument, finding.citation);
      if (!ok) failed++;
      return ok;
    });

  const result: AuditResult = {
    ...audit,
    hard_blockers: keep(audit.hard_blockers),
    fixable_gaps: keep(audit.fixable_gaps),
    key_dates: keep(audit.key_dates),
    guarantees: keep(audit.guarantees),
  };
  if (result.hard_blockers.length > 0) {
    result.verdict = "NO_GO";
  } else if (result.verdict === "NO_GO") {
    // The blockers that justified NO_GO did not survive the quote check.
    result.verdict = "CONDITIONAL_GO";
  }

  return {
    result,
    citationsTotal: total,
    citationsFailed: failed,
    needsReview: total > 0 && failed / total > MAX_FAILED_SHARE,
  };
}
