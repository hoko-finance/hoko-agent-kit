import { type HokoConfig, normalizeBaseUrl } from './config.js';
import { errorFromResponse, HokoError, missingApiKeyError } from './errors.js';
import { redact } from './redact.js';
import { VERSION } from './version.js';

/**
 * Thin client for Hoko's read-only `/agent/v1` API.
 *
 * Responses are passed through as parsed JSON, not re-modelled: the server's
 * schemas (and their field docs) are the contract, and a second copy here
 * would drift the first time a field is added. Callers that need types can
 * narrow what they read.
 *
 * Shared by the `hoko` CLI and the MCP server, so behaviour that users see —
 * retries, error wording, never leaking the key — is defined once.
 */

export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

/** `perp` and `option` are what the review covers; `spot` exists upstream */
export type MarketType = 'perp' | 'option' | 'spot';
export type FillAttribution = 'hoko' | 'all';

/** Every list endpoint is cursor-paginated and filterable by exchange */
export interface PageQuery {
  /** Page size (server default 50, max 200) */
  limit?: number;
  /** Opaque cursor from a previous page's `nextCursor` */
  cursor?: string;
  /** Exchange id, e.g. `okx`, `bitget`, `deribit` */
  exchange?: string;
}

/**
 * The full filter set. Not every endpoint takes every filter (settlements
 * take no symbol / market type, funding no market type) — and the server
 * ignores a filter it doesn't know, which would return unfiltered data that
 * looks filtered. Each method's parameter type says what it accepts.
 */
export interface ListQuery extends PageQuery {
  marketType?: MarketType;
  /** Unified-format symbol, e.g. `BTC-USDT-PERP`, `BTC-27MAR26-70000-C` */
  symbol?: string;
}

/** Time range in epoch milliseconds: `fromTs` inclusive, `toTs` exclusive */
export interface RangeQuery {
  fromTs?: number;
  toTs?: number;
}

export interface FillsQuery extends ListQuery, RangeQuery {
  /**
   * Required on purpose: `hoko` counts only orders placed through Hoko,
   * `all` adds fills from other clients (the exchange's own app). Both are
   * valid, but they change every statistic's denominator, so the caller has
   * to choose. (The server defaults to `hoko`; this client never relies on
   * that default.)
   */
  attribution: FillAttribution;
}

export interface OrderHistoryQuery extends ListQuery, RangeQuery {
  /** Also return terminated conditional orders, in `conditionals` */
  includeConditionals?: boolean;
}

export interface HokoClientOptions extends HokoConfig {
  /** Injected for tests; defaults to the global `fetch` (Node ≥ 18) */
  fetch?: typeof fetch;
  /** Injected for tests; defaults to `setTimeout` */
  sleep?: (ms: number) => Promise<void>;
  /** Retries after a 429 before giving up (default 3) */
  maxRetries?: number;
  /**
   * Longest single wait honoured from `Retry-After` (default 60 s). A server
   * asking for longer gets an immediate `rate_limited` error instead of a
   * CLI that silently hangs.
   */
  maxRetryWaitMs?: number;
  /** Per-request timeout (default 30 s) */
  timeoutMs?: number;
}

type QueryValue = string | number | boolean | undefined;

export class HokoClient {
  readonly baseUrl: string;
  // #private, not a plain property: it must not show up in console.log,
  // util.inspect, JSON.stringify or a spread of the client.
  readonly #apiKey: string | undefined;
  readonly #fetch: typeof fetch;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #maxRetries: number;
  readonly #maxRetryWaitMs: number;
  readonly #timeoutMs: number;

  constructor(options: HokoClientOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.#apiKey = options.apiKey;
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#sleep =
      options.sleep ??
      ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#maxRetries = options.maxRetries ?? 3;
    this.#maxRetryWaitMs = options.maxRetryWaitMs ?? 60_000;
    this.#timeoutMs = options.timeoutMs ?? 30_000;
  }

  get hasApiKey(): boolean {
    return this.#apiKey !== undefined;
  }

  // —— Endpoints (one method per `/agent/v1` route) ——

  /** The key's own info (name, prefix, scopes, expiry) + live / paper */
  me(): Promise<JsonObject> {
    return this.get('/agent/v1/me');
  }

  /** Open positions with derived risk and portfolio totals (not paginated) */
  positions(query: { exchange?: string } = {}): Promise<JsonObject> {
    return this.get('/agent/v1/positions', { ...query });
  }

  /** Fully closed positions (review rows), last close first; `stats` on page 1 */
  positionHistory(query: ListQuery & RangeQuery = {}): Promise<JsonObject> {
    return this.get('/agent/v1/positions/history', { ...query });
  }

  /** Open (in-flight) orders */
  openOrders(query: ListQuery = {}): Promise<JsonObject> {
    return this.get('/agent/v1/orders', { ...query });
  }

  /** Terminal orders; with `includeConditionals`, also expired/rejected conditional orders */
  orderHistory(query: OrderHistoryQuery = {}): Promise<JsonObject> {
    return this.get('/agent/v1/orders/history', { ...query });
  }

  fills(query: FillsQuery): Promise<JsonObject> {
    return this.get('/agent/v1/fills', { ...query });
  }

  /** Option expiry delivery / exercise records (no symbol / market filter) */
  optionSettlements(query: PageQuery & RangeQuery = {}): Promise<JsonObject> {
    return this.get('/agent/v1/option-settlements', { ...query });
  }

  /** Perpetual funding payments ledger (no market-type filter) */
  fundingPayments(
    query: PageQuery & RangeQuery & { symbol?: string } = {},
  ): Promise<JsonObject> {
    return this.get('/agent/v1/funding-payments', { ...query });
  }

  /** Trade notes — needs the `read:notes` scope; private, read only on request */
  tradeNotes(query: ListQuery & RangeQuery = {}): Promise<JsonObject> {
    return this.get('/agent/v1/trade-notes', { ...query });
  }

  /**
   * The user's trade playbooks (title + updatedAt, no bodies). Needs
   * `read:notes`: playbooks are the user's own writing, like notes
   */
  tradePlaybooks(): Promise<JsonObject> {
    return this.get('/agent/v1/trade-playbooks');
  }

  /** One trade playbook in full (`text` + rich `body`); needs `read:notes` */
  tradePlaybook(id: string): Promise<JsonObject> {
    return this.get(`/agent/v1/trade-playbooks/${encodeURIComponent(id)}`);
  }

  /**
   * Catalog of exchanges' public market-data endpoints. Public information:
   * works without a key.
   */
  dataSources(exchange?: string): Promise<JsonObject> {
    const path =
      exchange === undefined
        ? '/agent/v1/data-sources'
        : `/agent/v1/data-sources/${encodeURIComponent(exchange)}`;
    return this.get(path, {}, { auth: 'optional' });
  }

  /**
   * Unified symbol → exchange-native symbol, plus ready-to-call public URLs
   * for that instrument.
   */
  resolveInstrument(query: {
    exchange: string;
    symbol: string;
  }): Promise<JsonObject> {
    return this.get(
      '/agent/v1/instruments/resolve',
      { ...query },
      {
        auth: 'optional',
      },
    );
  }

  // —— Transport ——

  /**
   * GET a path under the base URL. Public so a newer server endpoint can be
   * reached before this client grows a method for it.
   */
  async get(
    path: string,
    query: Record<string, QueryValue> = {},
    options: { auth?: 'required' | 'optional' } = {},
  ): Promise<JsonObject> {
    const auth = options.auth ?? 'required';
    if (auth === 'required' && this.#apiKey === undefined) {
      throw missingApiKeyError();
    }
    const url = this.#url(path, query);
    const headers: Record<string, string> = {
      accept: 'application/json',
      'user-agent': `hoko-agent-kit/${VERSION}`,
    };
    if (this.#apiKey !== undefined) {
      headers.authorization = `Bearer ${this.#apiKey}`;
    }

    for (let attempt = 0; ; attempt++) {
      const res = await this.#send(url, headers);
      if (res.status === 429) {
        const waitMs =
          parseRetryAfter(res.headers.get('retry-after'), Date.now()) ??
          backoffMs(attempt);
        await res.body?.cancel().catch(() => {});
        if (attempt >= this.#maxRetries || waitMs > this.#maxRetryWaitMs) {
          throw errorFromResponse(429, 'rate_limited', this.baseUrl);
        }
        await this.#sleep(waitMs);
        continue;
      }
      const text = await res.text();
      const body = parseJson(text);
      if (!res.ok) {
        throw errorFromResponse(
          res.status,
          errorCodeOf(body),
          this.baseUrl,
          supportedOf(body),
        );
      }
      if (body === undefined || !isObject(body)) {
        throw new HokoError(
          'invalid_response',
          'The server did not return a JSON object.',
          {
            status: res.status,
            hint:
              `Check HOKO_API_URL (now ${this.baseUrl}); it should point at ` +
              'the API (…/api), not the web app.',
          },
        );
      }
      return body;
    }
  }

  #url(path: string, query: Record<string, QueryValue>): string {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === '') continue;
      url.searchParams.set(k, String(v));
    }
    return url.toString();
  }

  async #send(url: string, headers: Record<string, string>): Promise<Response> {
    try {
      return await this.#fetch(url, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(this.#timeoutMs),
        redirect: 'error',
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const timedOut = err instanceof Error && err.name === 'TimeoutError';
      throw new HokoError(
        'network_error',
        timedOut
          ? `Request timed out after ${this.#timeoutMs} ms.`
          : `Could not reach ${this.baseUrl}: ${redact(reason, this.#apiKey)}`,
        { hint: 'Check the network and HOKO_API_URL.' },
      );
    }
  }
}

/**
 * `Retry-After` is either delay-seconds or an HTTP date (RFC 9110 §10.2.3).
 * Returns ms to wait, or undefined when absent / unparseable.
 */
export function parseRetryAfter(
  value: string | null,
  nowMs: number,
): number | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return undefined;
  return Math.max(0, at - nowMs);
}

/** Fallback when the server gives no Retry-After: 1 s, 2 s, 4 s … */
function backoffMs(attempt: number): number {
  return 1000 * 2 ** attempt;
}

function parseJson(text: string): Json | undefined {
  try {
    return JSON.parse(text) as Json;
  } catch {
    return undefined;
  }
}

function isObject(v: Json | undefined): v is JsonObject {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * The machine code of an error body (`{"error": "<code>"}`). Only a
 * code-shaped string is accepted, so arbitrary server text never flows into
 * our messages.
 */
function errorCodeOf(body: Json | undefined): string | undefined {
  if (!isObject(body)) return undefined;
  for (const key of ['error', 'code']) {
    const v = body[key];
    if (typeof v === 'string' && CODE_PATTERN.test(v)) return v;
  }
  return undefined;
}

const CODE_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * `supported` of an `unknown_exchange` body (the exchanges that do have a
 * public-data catalog). Same rule as the code: only id-shaped strings pass.
 */
function supportedOf(body: Json | undefined): string[] | undefined {
  if (!isObject(body) || !Array.isArray(body.supported)) return undefined;
  const ids = body.supported.filter(
    (v): v is string => typeof v === 'string' && CODE_PATTERN.test(v),
  );
  return ids.length > 0 ? ids.slice(0, 32) : undefined;
}
