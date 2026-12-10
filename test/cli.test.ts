import { describe, expect, test } from 'bun:test';
import { run } from '../src/cli/run.js';
import { parseTime } from '../src/client/index.js';
import { captureIo, fakeSleep, mockFetch, TEST_KEY } from './helpers.js';

const NOW = Date.parse('2026-12-10T00:00:00Z');
const ENV = { HOKO_API_KEY: TEST_KEY, HOKO_API_URL: 'http://localhost:3001' };

async function cli(
  argv: string[],
  replies: Parameters<typeof mockFetch>[0] = [],
  env: Record<string, string | undefined> = ENV,
) {
  const f = mockFetch(replies);
  const s = fakeSleep();
  const cap = captureIo();
  const code = await run(argv, env, cap.io, {
    client: { fetch: f.fetch, sleep: s.sleep },
    now: () => NOW,
  });
  return { code, calls: f.calls, out: cap.stdout(), err: cap.stderr() };
}

describe('commands map to endpoints', () => {
  const cases: [string[], string, Record<string, string>][] = [
    [['me'], '/agent/v1/me', {}],
    [
      ['positions', '--exchange', 'okx'],
      '/agent/v1/positions',
      { exchange: 'okx' },
    ],
    [
      [
        'history',
        '--from',
        '2026-11-01',
        '--to',
        '2026-12-01',
        '--symbol',
        'BTC-USDT-PERP',
        '--market-type',
        'perp',
        '--exchange',
        'bitget',
      ],
      '/agent/v1/positions/history',
      {
        fromTs: String(Date.parse('2026-11-01')),
        toTs: String(Date.parse('2026-12-01')),
        symbol: 'BTC-USDT-PERP',
        marketType: 'perp',
        exchange: 'bitget',
      },
    ],
    [['orders'], '/agent/v1/orders', {}],
    [
      ['orders', '--history', '--from', '7d', '--include-conditionals'],
      '/agent/v1/orders/history',
      { fromTs: String(NOW - 7 * 86_400_000), includeConditionals: 'true' },
    ],
    [
      ['fills', '--attribution', 'all', '--market-type', 'option'],
      '/agent/v1/fills',
      { attribution: 'all', marketType: 'option' },
    ],
    [
      ['settlements', '--limit', '200'],
      '/agent/v1/option-settlements',
      { limit: '200' },
    ],
    [
      ['funding', '--from', '30d'],
      '/agent/v1/funding-payments',
      { fromTs: String(NOW - 30 * 86_400_000) },
    ],
    [['notes'], '/agent/v1/trade-notes', {}],
    [['playbooks'], '/agent/v1/trade-playbooks', {}],
    [
      ['playbooks', '0b5c3a52-6f1e-4c39-9a51-0d8f6a1c2e44'],
      '/agent/v1/trade-playbooks/0b5c3a52-6f1e-4c39-9a51-0d8f6a1c2e44',
      {},
    ],
    [
      ['funding', '--symbol', 'BTC-USDT-PERP'],
      '/agent/v1/funding-payments',
      { symbol: 'BTC-USDT-PERP' },
    ],
    [['sources'], '/agent/v1/data-sources', {}],
    [['sources', 'deribit'], '/agent/v1/data-sources/deribit', {}],
    [
      ['resolve', '--exchange', 'okx', '--symbol', 'BTC-USDT-PERP'],
      '/agent/v1/instruments/resolve',
      { exchange: 'okx', symbol: 'BTC-USDT-PERP' },
    ],
  ];
  for (const [argv, path, query] of cases) {
    test(argv.join(' '), async () => {
      const r = await cli(argv, [{ body: { ok: true } }]);
      expect(r.err).toBe('');
      expect(r.code).toBe(0);
      expect(r.calls[0]?.url.pathname).toBe(path);
      expect(Object.fromEntries(r.calls[0]?.url.searchParams ?? [])).toEqual(
        query,
      );
    });
  }
});

describe('output', () => {
  test('compact JSON by default, indented with --pretty', async () => {
    const a = await cli(['me'], [{ body: { name: 'k', scopes: ['read'] } }]);
    expect(a.out).toBe('{"name":"k","scopes":["read"]}\n');
    const b = await cli(['me', '--pretty'], [{ body: { name: 'k' } }]);
    expect(b.out).toBe('{\n  "name": "k"\n}\n');
  });

  test('paginated lists merge pages and report truncation', async () => {
    const r = await cli(
      ['history', '--max-pages', '2'],
      [
        { body: { rows: [1], stats: { wins: 1 }, nextCursor: 'a' } },
        { body: { rows: [2], nextCursor: 'b' } },
      ],
    );
    expect(JSON.parse(r.out)).toEqual({
      rows: [1, 2],
      stats: { wins: 1 },
      nextCursor: 'b',
      pagesFetched: 2,
      truncated: true,
    });
    expect(r.calls[1]?.url.searchParams.get('cursor')).toBe('a');
  });

  test('--cursor continues where a truncated call stopped', async () => {
    const r = await cli(
      ['fills', '--attribution', 'hoko', '--cursor', 'b'],
      [{ body: { fills: [3], attribution: 'hoko' } }],
    );
    expect(r.calls[0]?.url.searchParams.get('cursor')).toBe('b');
    expect(JSON.parse(r.out).truncated).toBe(false);
  });
});

describe('usage errors (exit 2, JSON on stderr)', () => {
  const cases: [string[], string][] = [
    [['fills'], '--attribution hoko|all is required'],
    [['fills', '--attribution', 'mine'], '--attribution hoko|all is required'],
    [['history', '--market-type', 'future'], '--market-type'],
    [['history', '--from', 'yesterday'], 'Cannot parse time'],
    [['history', '--from', '1d', '--to', '2d'], 'earlier than --to'],
    [['orders', '--from', '1d'], 'need --history'],
    [['me', '--symbol', 'X'], 'not valid for "me"'],
    [['resolve', '--exchange', 'okx'], 'needs --exchange and --symbol'],
    [['history', '--limit', '500'], '--limit'],
    [['frobnicate'], 'Unknown command'],
    [['me', '--bogus'], 'bogus'],
    // Filters these endpoints don't take (the API would silently ignore them)
    [['settlements', '--symbol', 'X'], 'not valid for "settlements"'],
    [['settlements', '--market-type', 'option'], 'not valid for "settlements"'],
    [['funding', '--market-type', 'perp'], 'not valid for "funding"'],
    [['playbooks', 'a', 'b'], 'Unexpected argument: b'],
  ];
  for (const [argv, msg] of cases) {
    test(argv.join(' '), async () => {
      const r = await cli(argv);
      expect(r.code).toBe(2);
      expect(r.out).toBe('');
      const body = JSON.parse(r.err) as { error: { message: string } };
      expect(body.error.message).toContain(msg);
      expect(r.calls).toHaveLength(0);
    });
  }

  test('no command prints help and exits 2; --help exits 0', async () => {
    const a = await cli([]);
    expect(a.code).toBe(2);
    expect(a.out).toContain('Commands:');
    const b = await cli(['--help']);
    expect(b.code).toBe(0);
    const c = await cli(['fills', '--help']);
    expect(c.out).toContain('--attribution hoko|all');
  });
});

describe('API errors (exit 1) carry guidance and never the key', () => {
  test('missing key', async () => {
    const r = await cli(['me'], [], { HOKO_API_URL: 'http://localhost:3001' });
    expect(r.code).toBe(1);
    expect(JSON.parse(r.err).error.code).toBe('missing_api_key');
  });

  test('sources works without a key', async () => {
    const r = await cli(['sources'], [{ body: { exchanges: [] } }], {});
    expect(r.code).toBe(0);
    expect(r.calls[0]?.url.origin).toBe('https://app.hoko.finance');
  });

  test('insufficient_scope on notes', async () => {
    const r = await cli(
      ['notes'],
      [{ status: 403, body: { error: 'insufficient_scope' } }],
    );
    expect(r.code).toBe(1);
    const e = JSON.parse(r.err).error;
    expect(e.code).toBe('insufficient_scope');
    expect(e.hint).toContain('Hoko API Key');
  });

  test('a response echoing the key is redacted on stdout', async () => {
    const r = await cli(['me'], [{ body: { echoed: `Bearer ${TEST_KEY}` } }]);
    expect(r.out).not.toContain(TEST_KEY);
    expect(r.out).toContain('[REDACTED]');
  });

  test('no output path contains the key', async () => {
    const runs = await Promise.all([
      cli(['me'], [{ status: 401, body: { error: 'invalid_api_key' } }]),
      cli(['me'], [{ status: 401, body: { error: 'api_key_expired' } }]),
      cli(['me'], [{ status: 401, body: { error: 'api_key_revoked' } }]),
      cli(['me'], [{ status: 500, body: { error: TEST_KEY } }]),
      cli(['me'], [new Error(`socket hang up ${TEST_KEY}`)]),
      cli(
        ['me', '--pretty'],
        [{ status: 429, headers: { 'retry-after': '9999' } }],
      ),
      cli(['me'], [{ body: '<html>' }]),
    ]);
    for (const r of runs) {
      expect(r.code).toBe(1);
      expect(r.out + r.err).not.toContain(TEST_KEY);
      expect(r.out + r.err).not.toContain(TEST_KEY.slice(3));
    }
  });
});

describe('parseTime', () => {
  test('relative, ISO and epoch forms', () => {
    expect(parseTime('30d', NOW)).toBe(NOW - 30 * 86_400_000);
    expect(parseTime('12h', NOW)).toBe(NOW - 12 * 3_600_000);
    expect(parseTime('2w', NOW)).toBe(NOW - 14 * 86_400_000);
    expect(parseTime('2026-11-01', NOW)).toBe(Date.UTC(2026, 10, 1));
    expect(parseTime('2026-11-01T08:00:00+08:00', NOW)).toBe(
      Date.UTC(2026, 10, 1),
    );
    expect(parseTime('1764547200000', NOW)).toBe(1764547200000);
    expect(parseTime('1764547200', NOW)).toBe(1764547200000);
    expect(() => parseTime('last week', NOW)).toThrow();
  });
});
