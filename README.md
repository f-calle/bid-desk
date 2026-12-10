# bid-desk

Engine for auditing Dominican public tenders (DGCP) against a supplier's profile.
See `docs/ARCHITECTURE.md`.

## Run locally

```sh
npm install
npm run typecheck
npm test                    # runs in the Workers runtime with a local D1
npm run db:migrate:local
npm run dev
```

## First deploy

1. The D1 database `bid-desk` and R2 bucket `bid-desk-files` exist (created 2026-12-10).
2. `npm run db:migrate:remote`, then `npm run deploy`.

The deploy workflow needs two repository secrets: `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
