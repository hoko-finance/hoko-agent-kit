import { describe, expect, test } from 'bun:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { HokoClient } from '../src/client/index.js';
import { createHokoMcpServer } from '../src/mcp/server.js';
import { fakeSleep, mockFetch, TEST_KEY } from './helpers.js';

const BASE = 'https://api.example.test/api';
const NOW = Date.UTC(2026, 11, 10);

const TOOLS = [
  'get_me',
  'get_account_summary',
  'list_closed_positions',
  'list_open_orders',
  'list_order_history',
  'list_fills',
  'list_option_settlements',
  'list_funding_payments',
  'list_trade_notes',
  'list_trade_playbooks',
  'get_trade_playbook',
  'list_data_sources',
  'resolve_instrument',
];

/** A real MCP client ↔ our server over an in-memory transport */
async function connect(
  replies: Parameters<typeof mockFetch>[0],
  opts: { apiKey?: string } = { apiKey: TEST_KEY },
) {
  const f = mockFetch(replies);
  const hoko = new HokoClient({
    baseUrl: BASE,
    ...(opts.apiKey === undefined ? {} : { apiKey: opts.apiKey }),
    fetch: f.fetch,
    sleep: fakeSleep().sleep,
  });
  const server = createHokoMcpServer({
    client: hoko,
    ...(opts.apiKey === undefined ? {} : { apiKey: opts.apiKey }),
    now: () => NOW,
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
  return { client, ...f };
}

type CallResult = Awaited<ReturnType<Client['callTool']>>;

function text(result: CallResult): string {
  const content = result.content as { type: string; text?: string }[];
  expect(content).toHaveLength(1);
  expect(content[0]?.type).toBe('text');
  return content[0]?.text ?? '';
}

function json(result: CallResult): Record<string, unknown> {
  return JSON.parse(text(result)) as Record<string, unknown>;
}

describe('tool list', () => {
  test('exposes exactly the read-only tools, each with a description', async () => {
    const { client } = await connect([]);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOLS].sort());
    for (const t of tools) {
      expect(t.annotations?.readOnlyHint).toBe(true);
      expect(t.annotations?.destructiveHint).toBe(false);
      expect((t.description ?? '').length).toBeGreaterThan(40);
      expect(t.inputSchema.type).toBe('object');
    }
  });

  test('fills require attribution in the advertised schema', async () => {
    const { client } = await connect([]);
    const { tools } = await client.listTools();
    const fills = tools.find((t) => t.name === 'list_fills');
    expect(fills?.inputSchema.required).toContain('attribution');
    const resolve = tools.find((t) => t.name === 'resolve_instrument');
    expect(resolve?.inputSchema.required?.sort()).toEqual([
      'exchange',
      'symbol',
    ]);
  });

  test('descriptions carry the data caveats', async () => {
    const { client } = await connect([]);
    const { tools } = await client.listTools();
    const d = (name: string) =>
      tools.find((t) => t.name === name)?.description ?? '';
    expect(d('list_closed_positions')).toContain('never 0');
    expect(d('list_funding_payments')).toContain('NOT zero');
    expect(d('list_fills')).toContain('DENOMINATOR');
    expect(d('list_trade_notes')).toContain('Private');
    expect(d('get_trade_playbook')).toContain('read:notes');
  });
});

describe('calls map to one request each', () => {
  const cases: [
    string,
    Record<string, unknown>,
    string,
    Record<string, string>,
  ][] = [
    ['get_me', {}, '/agent/v1/me', {}],
    ['get_account_summary', { exchange: 'okx' }, '/agent/v1/positions', {}],
    [
      'list_closed_positions',
      { from: '30d', symbol: 'BTC-USDT-PERP', limit: 200 },
      '/agent/v1/positions/history',
      {
        fromTs: String(NOW - 30 * 86_400_000),
        symbol: 'BTC-USDT-PERP',
        limit: '200',
      },
    ],
    [
      'list_open_orders',
      { marketType: 'option' },
      '/agent/v1/orders',
      { marketType: 'option' },
    ],
    [
      'list_order_history',
      { includeConditionals: true, to: '2026-12-01' },
      '/agent/v1/orders/history',
      { includeConditionals: 'true', toTs: String(Date.UTC(2026, 11, 1)) },
    ],
    [
      'list_option_settlements',
      { from: 1764547200000 },
      '/agent/v1/option-settlements',
      { fromTs: '1764547200000' },
    ],
    [
      'list_fills',
      { attribution: 'all', cursor: 'c2' },
      '/agent/v1/fills',
      { attribution: 'all', cursor: 'c2' },
    ],
    ['list_option_settlements', {}, '/agent/v1/option-settlements', {}],
    [
      'list_funding_payments',
      { exchange: 'bitget' },
      '/agent/v1/funding-payments',
      { exchange: 'bitget' },
    ],
    ['list_trade_notes', {}, '/agent/v1/trade-notes', {}],
    ['list_trade_playbooks', {}, '/agent/v1/trade-playbooks', {}],
    [
      'get_trade_playbook',
      { id: '0b5c3a52-6f1e-4c39-9a51-0d8f6a1c2e44' },
      '/agent/v1/trade-playbooks/0b5c3a52-6f1e-4c39-9a51-0d8f6a1c2e44',
      {},
    ],
    ['list_data_sources', {}, '/agent/v1/data-sources', {}],
    [
      'list_data_sources',
      { exchange: 'deribit' },
      '/agent/v1/data-sources/deribit',
      {},
    ],
    [
      'resolve_instrument',
      { exchange: 'okx', symbol: 'BTC-USDT-PERP' },
      '/agent/v1/instruments/resolve',
      { exchange: 'okx', symbol: 'BTC-USDT-PERP' },
    ],
  ];

  for (const [tool, args, path, query] of cases) {
    test(`${tool} ${JSON.stringify(args)}`, async () => {
      const body = { rows: [{ id: 1 }], nextCursor: 'next' };
      const { client, calls } = await connect([{ body }]);
      const result = await client.callTool({ name: tool, arguments: args });
      expect(result.isError).toBeFalsy();
      // Passed through as-is: nextCursor is the model's to follow
      expect(json(result)).toEqual(body);
      expect(calls).toHaveLength(1);
      const url = calls[0]?.url;
      expect(url?.pathname).toBe(`/api${path}`);
      for (const [k, v] of Object.entries(query)) {
        expect(url?.searchParams.get(k)).toBe(v);
      }
    });
  }

  test('does not follow nextCursor on its own', async () => {
    const { client, remaining } = await connect([
      { body: { rows: [], nextCursor: 'a' } },
      { body: { rows: [] } },
    ]);
    await client.callTool({ name: 'list_open_orders', arguments: {} });
    expect(remaining()).toBe(1);
  });
});

describe('input validation', () => {
  const bad: [string, Record<string, unknown>][] = [
    ['list_fills', {}],
    ['list_fills', { attribution: 'mine' }],
    ['list_closed_positions', { limit: 0 }],
    ['list_closed_positions', { limit: 201 }],
    ['list_closed_positions', { limit: 1.5 }],
    ['list_closed_positions', { marketType: 'future' }],
    ['list_closed_positions', { fromTs: 1 }],
    ['list_closed_positions', { from: -1 }],
    ['resolve_instrument', { exchange: 'okx' }],
    ['resolve_instrument', { exchange: 'OKX', symbol: 'BTC-USDT-PERP' }],
    ['get_me', { extra: true }],
    // Filters the endpoint doesn't take: the API would ignore them and
    // return unfiltered rows that look filtered
    ['list_option_settlements', { symbol: 'BTC-27MAR26-70000-C' }],
    ['list_option_settlements', { marketType: 'option' }],
    ['list_funding_payments', { marketType: 'perp' }],
    ['list_open_orders', { from: '30d' }],
    ['list_trade_playbooks', { limit: 10 }],
    ['get_trade_playbook', { id: 'not-a-uuid' }],
    ['list_closed_positions', { cursor: 'x'.repeat(129) }],
  ];
  for (const [tool, args] of bad) {
    test(`${tool} rejects ${JSON.stringify(args)} without a request`, async () => {
      const { client, calls } = await connect([]);
      const result = await client.callTool({ name: tool, arguments: args });
      // The SDK validates against the zod schema and answers with a tool
      // error the model can read and correct, before our handler runs
      expect(result.isError).toBe(true);
      expect(text(result)).toContain('Input validation error');
      expect(calls).toHaveLength(0);
    });
  }

  test('unparseable time and inverted range are argument errors', async () => {
    const { client, calls } = await connect([]);
    const r1 = await client.callTool({
      name: 'list_closed_positions',
      arguments: { from: 'last tuesday' },
    });
    expect(r1.isError).toBe(true);
    expect(json(r1)).toMatchObject({ error: { code: 'invalid_argument' } });
    const r2 = await client.callTool({
      name: 'list_fills',
      arguments: { attribution: 'hoko', from: '2026-12-02', to: '2026-12-01' },
    });
    expect(json(r2)).toMatchObject({
      error: {
        code: 'invalid_argument',
        message: expect.stringContaining('earlier'),
      },
    });
    expect(calls).toHaveLength(0);
  });
});

describe('errors pass through as HokoError#toJSON', () => {
  test('401 api_key_revoked keeps code and hint', async () => {
    const { client } = await connect([
      { status: 401, body: { error: 'api_key_revoked' } },
    ]);
    const result = await client.callTool({ name: 'get_me', arguments: {} });
    expect(result.isError).toBe(true);
    const { error } = json(result) as { error: Record<string, unknown> };
    expect(error.code).toBe('api_key_revoked');
    expect(error.status).toBe(401);
    expect(String(error.hint)).toContain('Hoko API Key');
  });

  test('403 insufficient_scope on notes points at the permission', async () => {
    const { client } = await connect([
      {
        status: 403,
        body: { error: 'insufficient_scope', required: 'read:notes' },
      },
    ]);
    const result = await client.callTool({
      name: 'list_trade_notes',
      arguments: {},
    });
    const { error } = json(result) as { error: Record<string, unknown> };
    expect(error.code).toBe('insufficient_scope');
    expect(String(error.hint)).toContain('read:notes');
  });

  test('429 after retries is rate_limited', async () => {
    const limited = { status: 429, headers: { 'retry-after': '1' } };
    const { client } = await connect([limited, limited, limited, limited]);
    const result = await client.callTool({ name: 'get_me', arguments: {} });
    expect(json(result)).toMatchObject({ error: { code: 'rate_limited' } });
  });

  test('missing key: account tools explain, public tools still work', async () => {
    const { client, calls } = await connect([{ body: { exchanges: [] } }], {});
    const me = await client.callTool({ name: 'get_me', arguments: {} });
    expect(json(me)).toMatchObject({ error: { code: 'missing_api_key' } });
    const sources = await client.callTool({
      name: 'list_data_sources',
      arguments: {},
    });
    expect(sources.isError).toBeFalsy();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers.get('authorization')).toBeNull();
  });

  test('unknown exchange names the supported ones', async () => {
    const { client } = await connect([
      {
        status: 404,
        body: {
          error: 'unknown_exchange',
          message: 'no public-data catalog for exchange "kraken"',
          supported: ['okx', 'bitget', 'deribit'],
        },
      },
    ]);
    const result = await client.callTool({
      name: 'resolve_instrument',
      arguments: { exchange: 'kraken', symbol: 'BTC-USDT-PERP' },
    });
    const { error } = json(result) as { error: Record<string, unknown> };
    expect(error.code).toBe('unknown_exchange');
    expect(String(error.hint)).toContain('okx, bitget, deribit');
  });

  test('invalid symbol is a bad_request with a format hint', async () => {
    const { client } = await connect([
      { status: 422, body: { error: 'invalid_symbol', message: 'x' } },
    ]);
    const result = await client.callTool({
      name: 'resolve_instrument',
      arguments: { exchange: 'okx', symbol: 'BTCUSDT' },
    });
    expect(json(result)).toMatchObject({
      error: { code: 'bad_request', serverCode: 'invalid_symbol' },
    });
  });
});

describe('the key never reaches the model', () => {
  test('a response echoing the key is redacted', async () => {
    const { client } = await connect([
      { body: { echo: `Bearer ${TEST_KEY}`, other: 'hk_SomeOtherKey123456' } },
    ]);
    const result = await client.callTool({ name: 'get_me', arguments: {} });
    const out = text(result);
    expect(out).not.toContain(TEST_KEY);
    expect(out).not.toContain('hk_SomeOtherKey123456');
    expect(out).toContain('[REDACTED]');
  });

  test('a network error quoting the key is redacted', async () => {
    const { client } = await connect([
      new Error(`connect failed for Authorization: Bearer ${TEST_KEY}`),
    ]);
    const result = await client.callTool({ name: 'get_me', arguments: {} });
    expect(result.isError).toBe(true);
    expect(text(result)).not.toContain(TEST_KEY);
    expect(json(result)).toMatchObject({ error: { code: 'network_error' } });
  });

  test('tool list and server info never mention it', async () => {
    const { client } = await connect([]);
    const listed = JSON.stringify(await client.listTools());
    expect(listed).not.toContain(TEST_KEY);
    expect(JSON.stringify(client.getServerVersion())).not.toContain(TEST_KEY);
  });
});
