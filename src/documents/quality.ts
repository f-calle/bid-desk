import type { ParsedPage, ParsedPdf } from "./parse";

export type PageIssue = "empty" | "garbled";

export interface PageQuality {
  page: number;
  chars: number;
  issue: PageIssue | null;
  /** Why the page was flagged, for a person reading the report. */
  reason: string | null;
}

export interface PdfQualityReport {
  pageCount: number;
  needsOcr: boolean;
  emptyPages: number[];
  garbledPages: number[];
  pages: PageQuality[];
}

// A page under this many characters has no usable text layer (a scan, a cover image, a blank).
const MIN_CHARS = 40;
// Below this many words the garbled checks are too noisy to trust.
const MIN_WORDS = 30;

// Words that show up on nearly every page of Spanish prose. A page of real text that has
// none of them was probably extracted through a broken font map.
const COMMON_WORDS = new Set([
  "de", "la", "el", "en", "y", "los", "del", "las", "que", "a", "para", "por", "con", "se", "no", "al", "o",
]);

/**
 * Heuristic check of one page's extracted text. "garbled" means the text is there but a
 * reader could not use it: replacement or private-use characters, letter-spaced words, or
 * text with no Spanish function words. It is a flag for review, not a verdict.
 */
export function assessPage(page: ParsedPage): PageQuality {
  const text = page.text.trim();
  const chars = text.length;
  const flag = (issue: PageIssue, reason: string): PageQuality => ({ page: page.page, chars, issue, reason });

  if (chars < MIN_CHARS) return flag("empty", `${chars} characters`);

  const visible = text.replace(/\s/g, "");
  const broken = (visible.match(/[�-\u0000-\u001F\u007F-\u009F]/g) ?? []).length;
  if (broken / visible.length > 0.02) {
    return flag("garbled", `${Math.round((broken / visible.length) * 100)}% replacement or private-use characters`);
  }

  const readable = (visible.match(/[\p{L}\p{N}.,;:()%$°ºª/"'¿?¡!\-–—_#&@+*=<>[\]|•·]/gu) ?? []).length;
  if (readable / visible.length < 0.85) {
    return flag("garbled", `${Math.round((1 - readable / visible.length) * 100)}% unexpected symbols`);
  }

  const words = text.toLowerCase().split(/\s+/).filter((word) => /\p{L}/u.test(word));
  if (words.length >= MIN_WORDS) {
    const single = words.filter((word) => word.length === 1).length;
    if (single / words.length > 0.5) return flag("garbled", "letter-spaced text (most words are one letter)");

    const common = words.filter((word) => COMMON_WORDS.has(word.replace(/[^\p{L}]/gu, ""))).length;
    if (common / words.length < 0.02) return flag("garbled", "no common Spanish words");
  }

  return { page: page.page, chars, issue: null, reason: null };
}

export function assessPdf(parsed: ParsedPdf): PdfQualityReport {
  const pages = parsed.pages.map(assessPage);
  return {
    pageCount: parsed.pageCount,
    needsOcr: parsed.needsOcr,
    emptyPages: pages.filter((p) => p.issue === "empty").map((p) => p.page),
    garbledPages: pages.filter((p) => p.issue === "garbled").map((p) => p.page),
    pages,
  };
}
