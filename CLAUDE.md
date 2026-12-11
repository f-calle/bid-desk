# bid-desk

Engine that audits Dominican public tenders (DGCP) against a supplier's profile. It produces a
compliance audit with page citations, a price benchmark from past awards, and drafted clarification
questions. Read `docs/ARCHITECTURE.md` before changing anything: it lists what is built, what is not,
and what is unverified.

Owner: Fernando (FCT Dev). Decisions and their reasons are in Notion, under FCT Dev Decisions.

## Where this stands (2026-12-10)

- Back-office engine only. No product UI until a pilot is paid.
- Built: DGCP client, process and line-item sync, D1 schema, PDF page text, document download into R2,
  citation check, OCR for scans (Google Document AI), agent schemas.
- Cloudflare resources exist: D1 `bid-desk`, R2 `bid-desk-files`. Nothing is deployed and the remote
  database has no tables yet.
- Run by hand against the live API on 2026-12-10: `/procesos` and `/procesos/documentos` (9 requests), and
  four portal downloads. Three of those pliegos are the fixtures in `test/fixtures/`.
- `unpdf` reads digital pliegos cleanly and returns no text for scans, which are flagged `needs_ocr`.
- The download code has only run in tests, against a fake portal. Nothing has been written to the real R2 bucket.

## Next tasks, in order

Done: real pliegos as fixtures (`npm run report:pliegos`), document download into R2 with the
per-page text beside each file (`src/documents/download.ts`), and OCR of scans (`src/documents/ocr.ts`).

1. Company vault: `/proveedores` lookup by RNC and the expiry-date records.
2. The audit agent, then the clarification agent, both validated with `src/agents/schemas.ts` and
   passed through `checkAudit`.
3. Price benchmark query, then the contract history backfill (24 months, bulk CSV, GitHub Action).

Open on OCR: the service account `bid-desk-ocr@data-projects-412423.iam.gserviceaccount.com` exists (role
Document AI API User). Its key is on Fernando's laptop at `~/.config/bid-desk/google-ocr-key.json`, outside
the repo, and still has to be set with `wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON` at first deploy.
The OCR code read the Santiago scan through the real service from a laptop (12 of 12 quotes); it has not
run in a deployed Worker. The processor (`bid-desk-ocr-test`, location `us`) is in `wrangler.jsonc`.
`.docx` is deferred until a pilot tender needs one (stored as `unsupported`).

Catalog line matching comes only after a paid pilot. A tender feed UI is last, if ever.

## Rules

DGCP data:

- At most 30 requests a minute, through `DgcpClient` only. Never call the API from a loop that
  bypasses it. No continuous polling: sync runs four times a day, after the warehouse refreshes.
- Never proxy the DGCP API live for a user. Serve from D1 and R2.
- Field names come from live samples, not from a schema. Keep the `raw` column on every synced row,
  and put type fixes in `src/dgcp/normalize.ts` only.
- Fetch each portal document once and cache it. Do not scrape the transactional portal.
- Store no supplier contact data (names, phones, emails) from `/proveedores`.

Audit output:

- Every finding carries a citation: document, page, verbatim quote. No exceptions.
- Quotes are verified in code against the page text. Do not weaken `verifyCitation` to make a test pass.
- The model does no date or price arithmetic. That is done in code and SQL.
- Unit prices exclude ITBIS.
- Processes published before 2026-01-28 fall under Ley 340-06, later ones under Ley 47-25.
  Cite the right one.
- The tool never submits anything to the SECP. A person reviews and files.

Code:

- TypeScript on Cloudflare Workers. D1 for data, R2 for files, Zod for validation.
- Schema changes go in a new numbered file in `migrations/`. Never edit an applied migration.
- Tests run inside the Workers runtime (`npm test`). Run `npm run typecheck` and `npm test` before
  every commit.
- Model ids live in config, not in code.
- No secrets in the repo. Use `wrangler secret` and GitHub repository secrets.
- Use wrangler and the Cloudflare API for deploys and config, not the dashboard.
- Deploy is a manual GitHub Action. Do not deploy or apply remote migrations without Fernando's say-so.

## Commands

```sh
npm install
npm run typecheck
npm test
npm run db:migrate:local
npm run dev
```
