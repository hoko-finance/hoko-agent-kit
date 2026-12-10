import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { inspect } from 'node:util';
import {
  collectPages,
  configFromEnv,
  DEFAULT_API_URL,
  HokoClient,
  HokoError,
  parseRetryAfter,
  redact,
  VERSION,
} from '../src/client/index.js';
import { fakeSleep, mockFetch, TEST_KEY } from './helpers.js';

const BASE = 'https://api.example.test/api';

function client(
  replies: Parameters<typeof mockFetch>[0],
  extra: Partial<ConstructorParameters<typeof HokoClient>[0]> = {},
) {
  const f = mockFetch(replies);
  const s = fakeSleep();
  const c = new HokoClient({
    apiKey: TEST_KEY,
    baseUrl: BASE,
    fetch: f.fetch,
    sleep: s.sleep,
    ...extra,
  });
  return { c, ...f, waits: s.waits };
}

async function caught(p: Promise<unknown>): Promise<HokoError> {
  try {
    await p;
  } catch (err) {
    if (err instanceof HokoError) return err;
    throw err;
  }
  throw new Error('expected a HokoError');
}

describe('config', () => {
  test('defaults to the live API and trims a trailing slash', () => {
    expect(configFromEnv({})).toEqual({ baseUrl: DEFAULT_API_URL });
    expect(
      configFromEnv({
        HOKO_API_KEY: ` ${TEST_KEY} `,
        HOKO_API_URL: 'https://paper.hoko.finance/api/',
      }),
    ).toEqual({ apiKey: TEST_KEY, baseUrl: 'https://paper.hoko.finance/api' });
  });

  test('rejects credentials in the URL', () => {
    expect(() =>
      configFromEnv({ HOKO_API_URL: 'https://u:p@example.test/api' }),
    ).toThrow('must not contain credentials');
  });

  test('VERSION matches package.json', () => {
    const pkg = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version: string };
    expect(VERSION).toBe(pkg.version);
  });
});

describe('requests', () => {
  test('sends the key as a Bearer header, never in the URL', async () => {
    const { c, calls } = client([{ body: { name: 'k' } }]);
    await c.me();
    const call = calls[0];
    expect(call?.url.toString()).toBe(`${BASE}/agent/v1/me`);
    expect(call?.headers.get('authorization')).toBe(`Bearer ${TEST_KEY}`);
    expect(call?.url.toString()).not.toContain(TEST_KEY);
  });

  test('maps query parameters and drops empty ones', async () => {
    const { c, calls } = client([{ body: { fills: [] } }]);
    await c.fills({
      attribution: 'all',
      fromTs: 1,
      toTs: 2,
      marketType: 'option',
      exchange: 'deribit',
      symbol: '',
    });
    const q = calls[0]?.url.searchParams;
    expect(Object.fromEntries(q ?? [])).toEqual({
      attribution: 'all',
      fromTs: '1',
      toTs: '2',
      marketType: 'option',
      exchange: 'deribit',
    });
  });

  test('authenticated endpoints fail fast without a key', async () => {
    const { c, calls } = client([], { apiKey: undefined });
    const err = await caught(c.positionHistory());
    expect(err.code).toBe('missing_api_key');
    expect(err.hint).toContain('Hoko API Key');
    expect(calls).toHaveLength(0);
  });

  test('the public catalog works without a key and sends no auth header', async () => {
    const { c, calls } = client([{ body: { exchanges: [] } }], {
      apiKey: undefined,
    });
    await c.dataSources('okx');
    expect(calls[0]?.url.pathname).toBe('/api/agent/v1/data-sources/okx');
    expect(calls[0]?.headers.has('authorization')).toBe(false);
  });

  test('non-JSON 200 (wrong base URL) is an explicit error', async () => {
    const { c } = client([{ body: '<!doctype html><html></html>' }]);
    const err = await caught(c.me());
    expect(err.code).toBe('invalid_response');
    expect(err.hint).toContain('HOKO_API_URL');
  });
});

describe('429 handling', () => {
  test('honours Retry-After seconds, then succeeds', async () => {
    const { c, waits, calls } = client([
      { status: 429, headers: { 'retry-after': '2' } },
      { status: 429, headers: { 'retry-after': '1' } },
      { body: { ok: true } },
    ]);
    expect(await c.me()).toEqual({ ok: true });
    expect(waits).toEqual([2000, 1000]);
    expect(calls).toHaveLength(3);
  });

  test('falls back to exponential backoff without Retry-After', async () => {
    const { c, waits } = client([
      { status: 429 },
      { status: 429 },
      { body: {} },
    ]);
    await c.me();
    expect(waits).toEqual([1000, 2000]);
  });

  test('gives up after maxRetries', async () => {
    const { c, waits, calls } = client(
      [
        { status: 429, headers: { 'retry-after': '1' } },
        { status: 429, headers: { 'retry-after': '1' } },
        { status: 429, headers: { 'retry-after': '1' } },
      ],
      { maxRetries: 2 },
    );
    const err = await caught(c.me());
    expect(err.code).toBe('rate_limited');
    expect(err.status).toBe(429);
    expect(waits).toEqual([1000, 1000]);
    expect(calls).toHaveLength(3);
  });

  test('does not hang on a Retry-After longer than the cap', async () => {
    const { c, waits } = client(
      [{ status: 429, headers: { 'retry-after': '3600' } }],
      { maxRetryWaitMs: 60_000 },
    );
    const err = await caught(c.me());
    expect(err.code).toBe('rate_limited');
    expect(waits).toEqual([]);
  });

  test('parseRetryAfter reads seconds and HTTP dates', () => {
    const now = Date.parse('2026-12-10T00:00:00Z');
    expect(parseRetryAfter('5', now)).toBe(5000);
    expect(parseRetryAfter('Thu, 10 Dec 2026 00:00:03 GMT', now)).toBe(3000);
    expect(parseRetryAfter('Wed, 09 Dec 2026 00:00:00 GMT', now)).toBe(0);
    expect(parseRetryAfter('soon', now)).toBeUndefined();
    expect(parseRetryAfter(null, now)).toBeUndefined();
  });
});

describe('401 / 403 guidance', () => {
  const cases: [number, string, string, string][] = [
    [401, 'invalid_api_key', 'invalid_api_key', 'paper.hoko.finance'],
    [401, 'api_key_expired', 'api_key_expired', '设置 (Settings)'],
    [401, 'api_key_revoked', 'api_key_revoked', 'Create a new key'],
    [403, 'insufficient_scope', 'insufficient_scope', 'notes permission'],
    [401, 'something_else', 'unauthorized', 'HOKO_API_KEY'],
    [403, 'nope', 'forbidden', 'permissions'],
  ];
  for (const [status, server, code, hintPart] of cases) {
    test(`${status} ${server} → ${code}`, async () => {
      const { c } = client([{ status, body: { error: server } }]);
      const err = await caught(c.me());
      expect(err.code).toBe(code as HokoError['code']);
      expect(err.status).toBe(status);
      expect(err.serverCode).toBe(server);
      expect(err.hint).toContain(hintPart);
    });
  }

  test('server text that is not a code is not echoed', async () => {
    const { c } = client([
      {
        status: 401,
        body: { error: `Bad header: Authorization: Bearer ${TEST_KEY}` },
      },
    ]);
    const err = await caught(c.me());
    expect(err.code).toBe('unauthorized');
    expect(err.serverCode).toBeUndefined();
    expect(JSON.stringify(err.toJSON())).not.toContain(TEST_KEY);
  });

  test('404 points at HOKO_API_URL', async () => {
    const { c } = client([{ status: 404, body: '404 Not Found' }]);
    const err = await caught(c.me());
    expect(err.code).toBe('not_found');
    expect(err.hint).toContain('/api');
  });
});

describe('the key never leaks', () => {
  test('not via inspect, JSON or spread of the client', () => {
    const { c } = client([]);
    expect(inspect(c, { showHidden: true, depth: 5 })).not.toContain(TEST_KEY);
    expect(JSON.stringify(c)).not.toContain(TEST_KEY);
    expect(JSON.stringify({ ...c })).not.toContain(TEST_KEY);
    expect(Bun.inspect(c)).not.toContain(TEST_KEY);
  });

  test('not via a network error that quotes it', async () => {
    const { c } = client([
      new Error(`connect failed, header was Bearer ${TEST_KEY}`),
    ]);
    const err = await caught(c.me());
    expect(err.code).toBe('network_error');
    expect(err.message).not.toContain(TEST_KEY);
    expect(String(err.stack)).not.toContain(TEST_KEY);
  });

  test('redact masks the exact key and any hk_ token', () => {
    expect(redact(`a ${TEST_KEY} b`, TEST_KEY)).toBe('a [REDACTED] b');
    expect(redact('x hk_abcdefghijklmnop y')).toBe('x hk_[REDACTED] y');
    // The 12-character prefix /me returns stays readable
    expect(redact('"prefix":"hk_AbCdEfGhI"', TEST_KEY)).toBe(
      '"prefix":"hk_AbCdEfGhI"',
    );
  });
});

describe('collectPages', () => {
  const pages: Record<string, object> = {
    first: { rows: [1, 2], stats: { wins: 1 }, nextCursor: 'c2' },
    c2: { rows: [3], conditionals: ['a'], nextCursor: 'c3' },
    c3: { rows: [4], conditionals: ['b'] },
  };
  const fetchPage = async (cursor: string | undefined) =>
    structuredClone(pages[cursor ?? 'first']) as never;

  test('follows nextCursor to the end and merges arrays', async () => {
    const r = await collectPages(fetchPage, { maxPages: 10 });
    expect(r).toEqual({
      rows: [1, 2, 3, 4],
      conditionals: ['a', 'b'],
      stats: { wins: 1 },
      pagesFetched: 3,
      truncated: false,
    });
  });

  test('stops at maxPages and keeps the cursor to continue', async () => {
    const r = await collectPages(fetchPage, { maxPages: 2 });
    expect(r.rows).toEqual([1, 2, 3]);
    expect(r.truncated).toBe(true);
    expect(r.nextCursor).toBe('c3');
    const rest = await collectPages(fetchPage, { cursor: 'c3' });
    expect(rest.rows).toEqual([4]);
    expect(rest.truncated).toBe(false);
  });

  test('a repeated cursor is an error, not an endless loop', async () => {
    const loop = async () => ({ rows: [1], nextCursor: 'same' });
    await expect(collectPages(loop, { maxPages: 50 })).rejects.toThrow(
      'repeated cursor',
    );
  });

  test('stops on an error page', async () => {
    const r = await collectPages(async () => ({
      rows: [],
      error: 'no_account',
      nextCursor: 'x',
    }));
    expect(r.truncated).toBe(false);
    expect(r.nextCursor).toBeUndefined();
    expect(r.error).toBe('no_account');
  });

  test('works end-to-end through the client', async () => {
    const { c, calls } = client([
      { body: { rows: [1], nextCursor: 'n1' } },
      { body: { rows: [2] } },
    ]);
    const r = await collectPages((cursor) =>
      c.positionHistory(cursor ? { cursor, limit: 1 } : { limit: 1 }),
    );
    expect(r.rows).toEqual([1, 2]);
    expect(calls[1]?.url.searchParams.get('cursor')).toBe('n1');
  });
});
