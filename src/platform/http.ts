/**
 * Product REST access with retry. The Forge adapter lives in `forge-http.ts`; tests inject a fake
 * `Transport`. Paths are built with `path` below, which percent-encodes every interpolated value,
 * so no caller can splice a raw id into a URL.
 *
 * Retry policy (developer.atlassian.com/cloud/jira/platform/rate-limiting/, read 19 Nov 2026):
 * 429 and 503 are retried; `Retry-After` is the minimum delay; otherwise exponential backoff from
 * `baseDelayMs`, doubled per attempt, capped at `maxDelayMs`, with jitter in [0.7, 1.3]. Non-GET
 * requests are retried only when the server sent `Retry-After` (the request was not processed).
 * A total wait budget keeps us inside the Forge invocation time limit.
 */

export type Product = 'jira' | 'confluence';
export type Principal = 'user' | 'app';

export interface HttpRequest {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
}

export interface HttpResponse {
  status: number;
  header(name: string): string | null;
  text(): Promise<string>;
}

export type Transport = (product: Product, as: Principal, path: string, req: HttpRequest) => Promise<HttpResponse>;

export interface RetryOptions {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /** Total time the client may spend sleeping across retries of one request. */
  budgetMs: number;
  sleep: (ms: number) => Promise<void>;
  random: () => number;
}

export const DEFAULT_RETRY: RetryOptions = {
  maxAttempts: 4,
  baseDelayMs: 2000,
  maxDelayMs: 30000,
  budgetMs: 12000,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  random: Math.random,
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly product: Product,
    readonly method: string,
    /** Path template only (ids removed) so logs never carry identifiers or customer text. */
    readonly route: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
  get notFound(): boolean {
    return this.status === 404;
  }
  get forbidden(): boolean {
    return this.status === 401 || this.status === 403;
  }
  get rateLimited(): boolean {
    return this.status === 429;
  }
}

/** Tagged template that percent-encodes interpolated values: path`/rest/api/3/issue/${key}`. */
export function path(strings: TemplateStringsArray, ...values: Array<string | number>): string {
  let out = strings[0] ?? '';
  values.forEach((v, i) => {
    out += encodeURIComponent(String(v)) + (strings[i + 1] ?? '');
  });
  return out;
}

/** Build a query string from defined values. */
export function query(params: Record<string, string | number | boolean | undefined | null>): string {
  const parts = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return parts.length ? `?${parts.join('&')}` : '';
}

/** Replace path segments that look like ids or keys so the route can be logged safely. */
export function routeTemplate(p: string): string {
  return p
    .split('?')[0]!
    .split('/')
    .map((seg) => (/^\d+$/.test(seg) || /^[A-Z][A-Z0-9_]+-\d+$/.test(seg) || seg.length > 24 ? ':id' : seg))
    .join('/');
}

export function retryDelay(attempt: number, retryAfter: string | null, o: RetryOptions): number {
  const jitter = 0.7 + o.random() * 0.6;
  const backoff = Math.min(o.maxDelayMs, o.baseDelayMs * 2 ** (attempt - 1)) * jitter;
  const ra = retryAfter === null ? NaN : Number(retryAfter);
  if (Number.isFinite(ra) && ra >= 0) return Math.max(ra * 1000, backoff);
  return backoff;
}

export class Http {
  constructor(
    private readonly transport: Transport,
    private readonly retry: RetryOptions = DEFAULT_RETRY,
  ) {}

  async raw(product: Product, as: Principal, p: string, req: HttpRequest = {}): Promise<HttpResponse> {
    const method = req.method ?? 'GET';
    let waited = 0;
    for (let attempt = 1; ; attempt++) {
      const res = await this.transport(product, as, p, req);
      const retryable = res.status === 429 || res.status === 503;
      if (!retryable || attempt >= this.retry.maxAttempts) return res;
      const retryAfter = res.header('Retry-After');
      if (method !== 'GET' && retryAfter === null) return res;
      const delay = retryDelay(attempt, retryAfter, this.retry);
      if (waited + delay > this.retry.budgetMs) return res;
      waited += delay;
      await this.retry.sleep(delay);
    }
  }

  async json<T>(product: Product, as: Principal, p: string, req: HttpRequest = {}): Promise<T> {
    const res = await this.raw(product, as, p, req);
    const text = await res.text();
    if (res.status < 200 || res.status >= 300) {
      // Error bodies from Atlassian APIs carry messages, not content; still truncate defensively.
      throw new ApiError(res.status, product, req.method ?? 'GET', routeTemplate(p), `${req.method ?? 'GET'} ${routeTemplate(p)} -> ${res.status}`);
    }
    return (text ? JSON.parse(text) : {}) as T;
  }
}
