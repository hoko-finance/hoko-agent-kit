import type { Json, JsonObject } from './client.js';

/**
 * Follow `nextCursor` across pages, up to a cap.
 *
 * The cap exists because the consumer is usually a language model: a year of
 * fills pulled in one go would fill its context before any analysis starts.
 * When the cap stops us early, the result keeps `nextCursor`, so the caller
 * can continue deliberately (`--cursor`) instead of silently getting a
 * partial set that looks complete.
 */

export const DEFAULT_MAX_PAGES = 10;

export interface CollectOptions {
  /** Stop after this many pages (≥ 1) */
  maxPages?: number;
  /** Start from this cursor instead of the first page */
  cursor?: string;
}

export interface CollectedPages extends JsonObject {
  /** Number of pages fetched in this call */
  pagesFetched: number;
  /**
   * True when more pages exist but `maxPages` stopped us; `nextCursor` is
   * then set. False means the full result (from the starting cursor) is here.
   */
  truncated: boolean;
}

/**
 * Merge rule, kept generic so a new endpoint works without a code change:
 * every top-level **array** field is concatenated across pages (`rows`,
 * `orders` + `conditionals`, `fills`, …); every other field is taken from the
 * first page (e.g. `stats`, which the server sends only on page one), except
 * `nextCursor`, which comes from the last page fetched.
 */
export async function collectPages(
  fetchPage: (cursor: string | undefined) => Promise<JsonObject>,
  options: CollectOptions = {},
): Promise<CollectedPages> {
  const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES;
  if (!Number.isInteger(maxPages) || maxPages < 1) {
    throw new RangeError('maxPages must be a positive integer');
  }

  let cursor = options.cursor;
  let merged: JsonObject | undefined;
  let pages = 0;
  const seen = new Set<string>();

  while (true) {
    const page = await fetchPage(cursor);
    pages++;
    merged = merged === undefined ? { ...page } : mergePage(merged, page);

    const next = page.nextCursor;
    // A page with an `error` is the server's "can't read this" state; don't
    // keep paging past it.
    if (typeof next !== 'string' || next === '' || page.error !== undefined) {
      delete merged.nextCursor;
      return { ...merged, pagesFetched: pages, truncated: false };
    }
    // A server bug returning the same cursor would otherwise loop to the cap
    if (seen.has(next)) {
      throw new Error('Pagination did not advance (repeated cursor)');
    }
    seen.add(next);
    if (pages >= maxPages) {
      return {
        ...merged,
        nextCursor: next,
        pagesFetched: pages,
        truncated: true,
      };
    }
    cursor = next;
  }
}

function mergePage(acc: JsonObject, page: JsonObject): JsonObject {
  const out: JsonObject = { ...acc };
  for (const [key, value] of Object.entries(page)) {
    if (!Array.isArray(value)) continue;
    const prev = out[key];
    out[key] = Array.isArray(prev) ? [...prev, ...value] : (value as Json[]);
  }
  return out;
}
