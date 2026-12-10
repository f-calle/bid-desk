import { z } from "zod";

// DGCP terms of use: 60 requests per minute, no continuous polling.
// This client spaces requests 2 seconds apart (30 per minute) and stops
// when the per-run budget is used up, so one cron run can never hammer the API.

const Envelope = z.looseObject({
  code: z.number().optional(),
  hasError: z.boolean().optional(),
  page: z.number().optional(),
  limit: z.number().optional(),
  pages: z.number().optional(),
  totalResults: z.number().optional(),
  payload: z
    .looseObject({
      content: z.unknown().optional(),
      errors: z.array(z.string()).nullish(),
      message: z.string().nullish(),
    })
    .nullish(),
});

export type DgcpItem = Record<string, unknown>;

export interface DgcpPage {
  items: DgcpItem[];
  page: number;
  pages: number;
  totalResults: number;
}

export class DgcpApiError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "DgcpApiError";
  }
}

export class BudgetExhaustedError extends Error {
  constructor() {
    super("DGCP request budget for this run is used up");
    this.name = "BudgetExhaustedError";
  }
}

export interface DgcpClientOptions {
  baseUrl: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  minIntervalMs?: number;
  maxRequests?: number;
  maxRetries?: number;
}

type Params = Record<string, string | number | boolean | undefined>;

export class DgcpClient {
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly minIntervalMs: number;
  private readonly maxRequests: number;
  private readonly maxRetries: number;
  private lastRequestAt = 0;
  requestsUsed = 0;

  constructor(options: DgcpClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.fetchFn = options.fetch ?? ((input, init) => fetch(input, init));
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.minIntervalMs = options.minIntervalMs ?? 2000;
    this.maxRequests = options.maxRequests ?? 250;
    this.maxRetries = options.maxRetries ?? 4;
  }

  get budgetLeft(): number {
    return this.maxRequests - this.requestsUsed;
  }

  async get(path: string, params: Params = {}): Promise<DgcpPage> {
    const url = new URL(this.baseUrl + path);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    for (let attempt = 0; ; attempt++) {
      if (this.requestsUsed >= this.maxRequests) throw new BudgetExhaustedError();
      await this.throttle();
      this.requestsUsed++;

      let response: Response;
      try {
        response = await this.fetchFn(url.toString(), { headers: { accept: "application/json" } });
      } catch (error) {
        if (attempt >= this.maxRetries) throw new DgcpApiError(`network error: ${String(error)}`);
        await this.sleep(this.backoff(attempt));
        continue;
      }

      if (response.status === 429 || response.status >= 500) {
        if (attempt >= this.maxRetries) {
          throw new DgcpApiError(`HTTP ${response.status} after ${attempt + 1} attempts`, response.status);
        }
        const retryAfter = Number(response.headers.get("retry-after"));
        await this.sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : this.backoff(attempt));
        continue;
      }
      if (!response.ok) throw new DgcpApiError(`HTTP ${response.status} for ${path}`, response.status);

      const envelope = Envelope.parse(await response.json());
      if (envelope.hasError) {
        const detail = envelope.payload?.errors?.join("; ") || envelope.payload?.message || "unknown error";
        throw new DgcpApiError(`DGCP reported an error for ${path}: ${detail}`, response.status);
      }
      const content = envelope.payload?.content;
      const items = Array.isArray(content) ? (content as DgcpItem[]) : [];
      return {
        items,
        page: envelope.page ?? 1,
        pages: envelope.pages ?? 1,
        totalResults: envelope.totalResults ?? items.length,
      };
    }
  }

  /** Yields pages until the last one. `maxPages` guards against a runaway backfill. */
  async *paginate(path: string, params: Params = {}, maxPages = 50): AsyncGenerator<DgcpPage> {
    for (let page = 1; page <= maxPages; page++) {
      const result = await this.get(path, { ...params, page });
      yield result;
      if (result.items.length === 0 || page >= result.pages) return;
    }
  }

  private async throttle(): Promise<void> {
    const wait = this.lastRequestAt + this.minIntervalMs - Date.now();
    if (wait > 0) await this.sleep(wait);
    this.lastRequestAt = Date.now();
  }

  private backoff(attempt: number): number {
    return Math.min(30_000, 1000 * 2 ** attempt) + Math.floor(Math.random() * 250);
  }
}
