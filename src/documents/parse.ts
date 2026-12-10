import { extractText, getDocumentProxy } from "unpdf";

export interface ParsedPage {
  page: number; // 1-based, as a reader sees it in a PDF viewer
  text: string;
}

export interface ParsedPdf {
  pageCount: number;
  pages: ParsedPage[];
  /** True when the file has almost no text layer, i.e. it is probably a scan. */
  needsOcr: boolean;
}

const MIN_CHARS_PER_PAGE = 40;

export async function parsePdfPages(data: ArrayBuffer | Uint8Array): Promise<ParsedPdf> {
  // PDF.js takes ownership of the buffer, so hand it a copy.
  const bytes = data instanceof Uint8Array ? data.slice() : new Uint8Array(data.slice(0));
  const pdf = await getDocumentProxy(bytes, { verbosity: 0 });
  try {
    const { totalPages, text } = await extractText(pdf);
    const pages = text.map((pageText, index) => ({ page: index + 1, text: pageText }));
    const chars = pages.reduce((sum, page) => sum + page.text.trim().length, 0);
    return {
      pageCount: totalPages,
      pages,
      needsOcr: totalPages > 0 && chars / totalPages < MIN_CHARS_PER_PAGE,
    };
  } finally {
    await pdf.loadingTask.destroy();
  }
}
