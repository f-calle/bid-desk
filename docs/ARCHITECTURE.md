# Bid desk: architecture

Status: 2026-12-10. Back-office engine only. No product UI until a pilot is paid.

## What this is

An engine that takes a DGCP tender and a supplier's profile and produces three things a person
can check: a compliance audit with page citations, a price benchmark from past awards, and drafted
clarification questions. It is run by hand for pilots and delivered as a document.

## Stack

| Concern | Choice |
|---|---|
| Runtime | Cloudflare Workers, TypeScript |
| Database | D1 (SQLite). SQL migrations in `migrations/` |
| Files | R2: original documents and their per-page text |
| Schedules | Cron Triggers, four runs a day |
| Long jobs | Workflows for audits, Queues for document jobs (not built yet) |
| Validation | Zod |
| PDF text | `unpdf` (PDF.js) inside the Worker |
| Model | Claude through the Anthropic API. Model ids live in config |
| Access | Cloudflare Access in front of the Worker (not set up yet) |
| CI | GitHub Actions: typecheck and tests on every push. Deploy is manual |

## Data source rules

From the DGCP Swagger file, live samples read on 2026-12-10, and the API terms of use (2026-04-21):

- Response items have no documented schema. Field names in this repo come from live samples.
  Every row keeps the source item in a `raw` column.
- 60 requests a minute, no continuous polling, and commercial apps must serve from their own store.
  The client spaces calls 2 seconds apart and has a per-run request budget.
- The warehouse refreshes at 00:00, 07:00, 14:00 and 21:00 Dominican time. Sync runs 30 minutes after each.
- Only `/procesos` has date filters. Contract history is loaded from the bulk files under `/tablas`,
  outside the Worker.
- Types differ between endpoints (`rpe` is a number in one and a string in another, booleans come as
  `"Si"`/`"No"`). `src/dgcp/normalize.ts` is the single place that fixes this.
- `/procesos/documentos` returns around 20 files per process, mostly typed "Otro", in `.pdf` and
  `.docx`. Download links point to the transactional portal, so each file is fetched once and cached in R2.

## Layout

```
migrations/0001_initial.sql   schema
src/index.ts                  Worker entry: /health and the scheduled sync
src/dgcp/client.ts            API client: spacing, retries, pagination, request budget
src/dgcp/normalize.ts         type fixes and derived fields
src/ingestion/sync.ts         processes and line items into D1
src/documents/parse.ts        PDF to per-page text, scan detection
src/documents/quality.ts      per-page empty or garbled check
src/documents/download.ts     document list into D1, files and per-page text into R2
src/documents/classify.ts     first guess at which file is the pliego
src/documents/ocr.ts          scans to per-page text with Google Document AI
src/agents/schemas.ts         output contracts for the audit and the clarifications
src/agents/citations.ts       quote-on-page check and verdict rules
test/                         runs inside the Workers runtime with a local D1 and R2
test/fixtures/                three real pliegos (one scanned) and their confirmed baselines
```

## Rules enforced in code

1. Every finding needs a citation: document, page, verbatim quote. The schema rejects findings without one.
2. A quote must appear on the cited page after normalizing accents, case, spacing and line-break
   hyphens. A number broken after its hyphen ("ley 47-" / "25") keeps the hyphen. Findings that fail are dropped. Above 20% failures the audit is marked `needs_review`.
3. A surviving hard blocker forces `NO_GO`. A `NO_GO` whose blockers all failed the check becomes `CONDITIONAL_GO`.
4. Date and price arithmetic is done in code and SQL, never by the model.
5. Unit prices exclude ITBIS. Benchmarks group by UNSPSC subclass and unit of measure, and flag samples under 5.
6. The tool never submits anything to the SECP. A person reviews and files.

## Built

- DGCP client, normalization, process and line-item sync with resumable runs
- D1 schema for processes, documents, contracts, company vault, audits and sync log
- PDF page text and the citation check, tested on three real pliegos
- Document download: one fetch per file, original in R2 at `processes/{codigo}/{DocumentId}/original.{ext}`,
  per-page text beside it as `pages.json`. Only the portal host is accepted. Files over 40 MB are refused.
- OCR for scans (`src/documents/ocr.ts`): a stored file marked `needs_ocr` is sent to Google Document AI,
  10 pages per request, and its text is saved as the same `pages.json`, marked `textSource: "ocr"`. The
  row becomes `parsed` and keeps `needs_ocr = 1` as the record that it is a scan. Any failed request or
  missing page leaves the document waiting. The Worker signs in with a service account key held in the
  secret `GOOGLE_SERVICE_ACCOUNT_JSON`; the processor name is the var `DOCAI_PROCESSOR`.
- Agent output schemas

## Not built yet

- `.docx` conversion (files are stored, marked `unsupported`)
- A trigger for document download and for OCR. Both are functions called by hand; no route or queue calls them yet
- The OCR secret on the Worker. The service account exists; its key is not set with `wrangler secret` yet
- Contract history backfill (GitHub Action, bulk CSV into D1)
- Company vault endpoints and the `/proveedores` lookup
- The audit and clarification agents, and the price benchmark query
- Catalog line matching (after a paid pilot)

## Not verified

- PDF text extraction beyond three pliegos. Two digital files read cleanly on every page; a scan returned
  no text. Garbled-page detection is a heuristic and has not met a real garbled page.
- OCR beyond one scan. Measured on 2026-12-10 against the 12 hand-read quotes in
  `test/fixtures/ocr-quotes.json` (20-page Santiago scan):
  - Google Document AI, OCR processor `pretrained-ocr-v2.1-2024-08-07`: 11 of 12 pass. Text comes back per
    page. The one miss was a number broken across lines ("ley 47-" / "25"), which the citation
    check now handles: the text recorded from that run (`test/fixtures/santiago-docai-pages.json`)
    passes 12 of 12 in `test/ocr.test.ts`.
  - Tesseract through `ocrmypdf` (Spanish; deskew, cleaning, Sauvola thresholding or 400 dpi oversampling):
    7 to 8 of 12. Single-word misreads from scan speckle broke the long quotes.
  - Cloudflare has no fit (docs read 2026-12-10): Workers AI `toMarkdown` only extracts a PDF's existing
    text and describes images instead of transcribing them, and AI Search OCR feeds a search index, with
    no per-page text output and a 10 MiB limit.
- OCR inside the Worker. On 2026-12-10 `src/documents/ocr.ts` was run from a laptop against the real
  service with the service account key: the Santiago scan (20 pages) took about 11 seconds, every page
  matched the recorded text, and 12 of 12 quotes passed. It has not run in a deployed Worker, the key is
  not yet a Worker secret, and only this one scan has been read.
- Document download against the real portal and the real R2 bucket. Tests use a fake portal.
- `/proveedores/rubro` response fields.
- Sort order of `/contratos` and `/ofertas`.
- Whether the portal rate-limits or blocks downloads from Cloudflare IPs. Four downloads from a laptop
  on 2026-12-10 worked with a plain request.
