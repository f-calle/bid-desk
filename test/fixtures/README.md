# Fixtures: real pliegos

Real pliego PDFs from DGCP processes, used by `test/pliegos.test.ts` to check that `unpdf`
text extraction holds up on real files. At least one should be a scan.

## Adding a file

1. Copy the PDF here. Keep the name plain: process code plus a short label, for example
   `CAASD-CCC-CP-2026-0022-pliego.pdf`.
2. Run `npm run report:pliegos`. It prints a line per file (and fails until step 3 is done): page count, `needsOcr`, empty pages and
   garbled pages.
3. Add an entry to `expected.json` with what you confirmed by opening the PDF in a viewer:

```json
{
  "CAASD-CCC-CP-2026-0022-pliego.pdf": {
    "pageCount": 84,
    "needsOcr": false,
    "emptyPages": [1],
    "garbledPages": [],
    "quotes": [{ "page": 12, "quote": "text copied from page 12 in the viewer" }]
  }
}
```

`quotes` are copied by hand from the viewer, not from the parser output. They are checked with
`verifyCitation`, so they prove the page numbering and the text match what a reader sees.

A PDF with no entry in `expected.json` fails the test, so every fixture has a confirmed baseline.

## OCR files

- `ocr-quotes.json`: 12 quotes read by eye from the Santiago scan, the scorecard for any OCR engine.
- `santiago-docai-pages.json`: the per-page text Google Document AI returned for that scan on
  2026-12-10. `test/ocr.test.ts` replays it through a fake Document AI, so no test calls Google.
