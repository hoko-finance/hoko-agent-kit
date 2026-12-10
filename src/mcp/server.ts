import { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import {
  type HokoClient,
  HokoError,
  type JsonObject,
  type ListQuery,
  parseTime,
  type RangeQuery,
  redact,
  VERSION,
} from '../client/index.js';

/**
 * The Hoko MCP server: one read-only tool per `/agent/v1` endpoint.
 *
 * Rules every tool follows, so a model sees one behaviour:
 * - **One call = one request = one page.** Responses are passed through as
 *   the API returned them, `nextCursor` included; the model decides whether
 *   to fetch the next page. Pulling everything in one call (as the CLI's
 *   `--max-pages` does) would fill the model's context before any analysis.
 * - **Each tool accepts exactly the filters its endpoint takes** (strict
 *   schemas). The API ignores a query parameter it doesn't know, so a
 *   `symbol` sent to an endpoint without that filter would come back as
 *   unfiltered data the model believes is filtered.
 * - **Failures are tool results, not protocol errors**: `isError: true`
 *   with `{"error": {code, message, hint?}}` — `HokoError#toJSON()`, the same
 *   body the CLI prints — so the model can relay the hint (where to make a
 *   new key, which permission to tick) instead of seeing a bare failure.
 * - **Every text that leaves goes through `redact`**, the last line of
 *   defence against echoing the key (see `../client/redact.ts`).
 *
 * Descriptions follow the API's own route descriptions (`/agent/v1`, written
 * in English for this purpose) and carry the data caveats from the skill:
 * an MCP client may load the tools without the skill.
 */

export interface HokoMcpOptions {
  client: HokoClient;
  /** Only used to redact output; the client holds its own copy */
  apiKey?: string;
  /** Clock for relative times (`30d`); injected by tests */
  now?: () => number;
}

const SERVER_INSTRUCTIONS = [
  "Read-only access to the user's Hoko trading records (crypto perpetuals",
  'and options across OKX, Bitget, Deribit, …) through their Hoko API Key.',
  'Start with get_me (live vs paper deployment, scopes, bound accounts).',
  'Lists are paged: pass a response\'s nextCursor back as "cursor" to',
  'continue; no nextCursor means last page. Narrow by from/to/symbol instead',
  'of paging through everything. Unknown funding is not zero; fill',
  'statistics must state their attribution; trade notes and playbooks are',
  'private — read them only when the user asks. Amounts are decimal strings,',
  'timestamps epoch ms (UTC). Every record carries exchange, marketType,',
  'symbol (Hoko unified), rawSymbol (exchange-native, for its public API)',
  'and accountId / accountName.',
].join(' ');

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

const PAGED =
  ' Paged: pass nextCursor back as cursor; no nextCursor = last page.';

// —— Argument schemas ——

const exchange = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,31}$/, 'lowercase exchange id, e.g. okx')
  .describe(
    'Exchange id: okx, bitget, deribit, binance, bybit, hyperliquid ' +
      '(omit = all exchanges)',
  );

const page = {
  limit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .describe('Rows per page (server default 50, max 200)'),
  cursor: z
    .string()
    .min(1)
    .max(128)
    .optional()
    .describe("Opaque cursor: a previous response's nextCursor, as is"),
  exchange: exchange.optional(),
};

const marketType = z
  .enum(['perp', 'option', 'spot'])
  .optional()
  .describe('Only one market type (omit = perps and options)');

const symbol = z
  .string()
  .min(1)
  .max(64)
  .optional()
  .describe(
    'Only one instrument, as a Hoko unified symbol: BTC-USDT-PERP ' +
      '(perpetual), BTC-27MAR26-70000-C (option)',
  );

const TIME_HELP =
  'Relative (30d, 12h, 2w = that long ago), ISO date / date-time ' +
  '(2026-11-01 = UTC midnight, 2026-11-01T08:00:00+08:00) or epoch ms.';

// A number is accepted too: models often send epoch ms unquoted
const time = z.union([z.string().min(1).max(40), z.number().int().min(0)]);

const range = (what: string) => ({
  from: time.optional().describe(`${what} from, inclusive. ${TIME_HELP}`),
  to: time.optional().describe(`${what} to, exclusive. ${TIME_HELP}`),
});

type ListArgs = {
  limit?: number | undefined;
  cursor?: string | undefined;
  exchange?: string | undefined;
  marketType?: 'perp' | 'option' | 'spot' | undefined;
  symbol?: string | undefined;
};
type RangeArgs = {
  from?: string | number | undefined;
  to?: string | number | undefined;
};

/** Bad arguments that the schema can't see (unparseable time, from ≥ to) */
class ArgumentError extends Error {}

// —— Server ——

export function createHokoMcpServer(options: HokoMcpOptions): McpServer {
  const { client, apiKey } = options;
  const now = options.now ?? Date.now;

  const server = new McpServer(
    { name: 'hoko', version: VERSION },
    { instructions: SERVER_INSTRUCTIONS },
  );

  /** Runs one client call and shapes the result / error for the model */
  async function respond(call: () => Promise<JsonObject>) {
    try {
      const body = await call();
      return { content: [{ type: 'text' as const, text: out(body) }] };
    } catch (err) {
      return {
        isError: true,
        content: [
          { type: 'text' as const, text: out({ error: errorOf(err) }) },
        ],
      };
    }
  }

  function out(value: unknown): string {
    return redact(JSON.stringify(value), apiKey);
  }

  function toRange(args: RangeArgs): RangeQuery {
    const q: RangeQuery = {};
    try {
      if (args.from !== undefined) {
        q.fromTs = parseTime(String(args.from), now());
      }
      if (args.to !== undefined) q.toTs = parseTime(String(args.to), now());
    } catch (err) {
      throw new ArgumentError((err as Error).message);
    }
    if (q.fromTs !== undefined && q.toTs !== undefined && q.fromTs >= q.toTs) {
      throw new ArgumentError('"from" must be earlier than "to"');
    }
    return q;
  }

  // —— Account ——

  server.registerTool(
    'get_me',
    {
      title: 'This key, deployment and bound accounts',
      description:
        'The Hoko API Key making the request (name, prefix, scopes — read, ' +
        'read:notes — and expiry; never the key itself), the deployment ' +
        '("live" = real trading, "paper" = the paper-trading deployment; ' +
        'keys of one never work on the other), and every bound exchange ' +
        'account (accountId, accountName, exchange, simulated, status). ' +
        '"unbound" accounts still appear in history lists. Call first.',
      inputSchema: z.strictObject({}),
      annotations: READ_ONLY,
    },
    () => respond(() => client.me()),
  );

  server.registerTool(
    'get_account_summary',
    {
      title: 'Open positions and portfolio totals',
      description:
        'Open positions (perps and options) with derived risk — notional, ' +
        'margin, effective leverage, distance to liquidation, unrealised ' +
        'PnL — and portfolio totals. Not paginated. From snapshots refreshed ' +
        'about every 20 s (syncedAt per account). USD fields omitted = ' +
        'cannot be converted, never 0. With `exchange`, rows and totals ' +
        'cover that exchange only and equityUsd / grossLeverage are ' +
        'omitted. Unrealised PnL is separate: never add it to realised ' +
        'results from list_closed_positions.',
      inputSchema: z.strictObject({ exchange: exchange.optional() }),
      annotations: READ_ONLY,
    },
    (args) => respond(() => client.positions(args)),
  );

  // —— History ——

  server.registerTool(
    'list_closed_positions',
    {
      title: 'Closed positions (trade review)',
      description:
        'One row per fully closed position (perps and options), last close ' +
        'first, close orders nested in `closes` — the unit of a trade ' +
        'review. realizedPnlUsd = closing PnL + fees + funding. If ' +
        'fundingIncluded is false (fundingSource "unknown") the PnL EXCLUDES ' +
        'funding: unknown, never 0. pnlBasis "unknown" omits the PnL: ' +
        'exclude those rows from win rate and averages and say how many. ' +
        '`stats` (first page only) spans the whole filtered range of live ' +
        '(non-simulated) positions. Report perps and options separately. ' +
        'Rows may carry `notes` (private: use only if the user asked).' +
        PAGED,
      inputSchema: z.strictObject({
        ...page,
        marketType,
        symbol,
        ...range('Last close time'),
      }),
      annotations: READ_ONLY,
    },
    (args) =>
      respond(async () =>
        client.positionHistory({ ...list(args), ...toRange(args) }),
      ),
  );

  server.registerTool(
    'list_open_orders',
    {
      title: 'Open orders',
      description:
        'Resting orders (perps and options) of active accounts, newest ' +
        "first. orderId is the exchange's id (empty while hasExchangeId is " +
        "false), localOrderId is Hoko's. Exchange-side plan / trigger " +
        'orders and Hoko-monitored TP/SL legs are not in this list.' +
        PAGED,
      inputSchema: z.strictObject({ ...page, marketType, symbol }),
      annotations: READ_ONLY,
    },
    (args) => respond(() => client.openOrders(list(args))),
  );

  server.registerTool(
    'list_order_history',
    {
      title: 'Order history',
      description:
        'Terminal orders (filled / canceled / rejected / expired), newest ' +
        'first, across all accounts including unbound ones; kept beyond the ' +
        "exchanges' own 7-day window. origin: user = placed in Hoko, engine " +
        "= placed by Hoko's engine (TP/SL, triggers), exchange = generated " +
        'by the exchange. includeConditionals adds terminated conditional ' +
        'orders as `conditionals` on the same page.' +
        PAGED,
      inputSchema: z.strictObject({
        ...page,
        marketType,
        symbol,
        ...range('Creation time'),
        includeConditionals: z
          .boolean()
          .optional()
          .describe('Also return terminated conditional orders'),
      }),
      annotations: READ_ONLY,
    },
    (args) =>
      respond(async () =>
        client.orderHistory({
          ...list(args),
          ...toRange(args),
          ...(args.includeConditionals ? { includeConditionals: true } : {}),
        }),
      ),
  );

  server.registerTool(
    'list_fills',
    {
      title: 'Fills (executions)',
      description:
        'Fills (perps and options), newest first: price, quantity, fee (in ' +
        'feeCurrency), maker/taker, source. `attribution` is required and ' +
        'decides which fills count — the DENOMINATOR of any statistic built ' +
        'on them: "hoko" = only fills of orders placed through Hoko; "all" ' +
        '= also orders placed elsewhere (exchange app / API, source ' +
        '"external"). State which one you used; the response echoes it. ' +
        "realizedPnl on closing fills is the exchange's own figure, not " +
        "Hoko's review basis." +
        PAGED,
      inputSchema: z.strictObject({
        ...page,
        marketType,
        symbol,
        ...range('Fill time'),
        attribution: z
          .enum(['hoko', 'all'])
          .describe(
            '"hoko" = orders placed through Hoko only; "all" = also other ' +
              'clients',
          ),
      }),
      annotations: READ_ONLY,
    },
    (args) =>
      respond(async () =>
        client.fills({
          ...list(args),
          ...toRange(args),
          attribution: args.attribution,
        }),
      ),
  );

  server.registerTool(
    'list_option_settlements',
    {
      title: 'Option expiry settlements',
      description:
        'Option delivery / exercise records at expiry as booked by the ' +
        'exchange (pnl signed, in pnlCurrency; coin-margined options book ' +
        'in the coin), newest first. Expired positions are also closed in ' +
        'list_closed_positions (closeKind "settlement"). No symbol or ' +
        'market-type filter.' +
        PAGED,
      inputSchema: z.strictObject({ ...page, ...range('Settlement time') }),
      annotations: READ_ONLY,
    },
    (args) =>
      respond(async () =>
        client.optionSettlements({ ...list(args), ...toRange(args) }),
      ),
  );

  server.registerTool(
    'list_funding_payments',
    {
      title: 'Perp funding payments',
      description:
        'Perp funding settlements as booked by the exchange (amount signed: ' +
        'negative = paid, positive = received), newest first; no position ' +
        'side. Synced from a 7-day exchange window: a period with no rows ' +
        'may be a gap in coverage, NOT zero funding — per-position funding ' +
        'and whether it is known are in list_closed_positions. currency "" ' +
        '= the exchange did not say (the amount is still real).' +
        PAGED,
      inputSchema: z.strictObject({
        ...page,
        symbol,
        ...range('Settlement time'),
      }),
      annotations: READ_ONLY,
    },
    (args) =>
      respond(async () =>
        client.fundingPayments({ ...list(args), ...toRange(args) }),
      ),
  );

  // —— The user's own writing (read:notes) ——

  const PRIVATE =
    ' Private writing: call only when the user asks for it to be used, and ' +
    'quote only what the answer needs. Needs a key with the trade-notes ' +
    'permission (read:notes); without it the result is an ' +
    'insufficient_scope error whose hint says how to get one.';

  server.registerTool(
    'list_trade_notes',
    {
      title: 'Trade notes (private)',
      description:
        "The user's trade-reason notes, newest written first, each with what " +
        'it is written on: anchor "order" (orderId = an order\'s ' +
        'localOrderId), "plan" (planRequestId) or "position" (anchorLotId = ' +
        'the id of the list_closed_positions row). `text` is plain text, ' +
        "`doc` the rich text. Filters match the anchor's instrument." +
        PRIVATE +
        PAGED,
      inputSchema: z.strictObject({
        ...page,
        marketType,
        symbol,
        ...range('Note creation time'),
      }),
      annotations: READ_ONLY,
    },
    (args) =>
      respond(async () =>
        client.tradeNotes({ ...list(args), ...toRange(args) }),
      ),
  );

  server.registerTool(
    'list_trade_playbooks',
    {
      title: 'Trade playbooks (private)',
      description:
        "The user's trade playbooks (own rules / checklists): id, title, " +
        'updatedAt, newest edit first, without bodies. Read one with ' +
        'get_trade_playbook. Playbooks are not linked to positions; ' +
        'grouping trades by playbook needs the user to say which applies.' +
        PRIVATE,
      inputSchema: z.strictObject({}),
      annotations: READ_ONLY,
    },
    () => respond(() => client.tradePlaybooks()),
  );

  server.registerTool(
    'get_trade_playbook',
    {
      title: 'One trade playbook (private)',
      description:
        'One playbook in full: `text` (plain text, tasks prefixed ☑ / ☐) ' +
        'and `body` (rich text as written).' +
        PRIVATE,
      inputSchema: z.strictObject({
        id: z.uuid().describe('Playbook id from list_trade_playbooks'),
      }),
      annotations: READ_ONLY,
    },
    (args) => respond(() => client.tradePlaybook(args.id)),
  );

  // —— Public market-data directory (no key needed) ——

  server.registerTool(
    'list_data_sources',
    {
      title: "Exchanges' public market-data endpoints",
      description:
        "Catalog of an exchange's public market-data API, for data Hoko " +
        'does not store (candles, funding-rate history, open interest, mark ' +
        '/ index price, option chain, IV / greeks, delivery history …): ' +
        'base URLs, endpoints per category with parameters and key response ' +
        'fields, pagination, rate limits and symbol rules. Each of the 13 ' +
        'categories is either provided (rest[] endpoints, ws[] channels) or ' +
        'not (with the reason). Pass `exchange`: the catalog of every ' +
        'exchange together is large (~70 KB). No API key needed. Then call ' +
        'the exchange directly; never send the Hoko key to an exchange.',
      inputSchema: z.strictObject({ exchange: exchange.optional() }),
      annotations: READ_ONLY,
    },
    (args) => respond(() => client.dataSources(args.exchange)),
  );

  server.registerTool(
    'resolve_instrument',
    {
      title: 'Resolve a Hoko symbol on an exchange',
      description:
        "Hoko unified symbol → the exchange's own instrument id " +
        '(nativeId, nativeParams) plus ready-to-call public URLs (links[]: ' +
        'category, endpointId, url, adjustableParams such as the time ' +
        'window). Does not check that the instrument exists. Records already ' +
        'carry rawSymbol; use this for the URLs. No API key needed.',
      inputSchema: z.strictObject({
        exchange,
        symbol: z
          .string()
          .min(1)
          .max(64)
          .describe('Hoko unified symbol, e.g. BTC-USDT-PERP'),
      }),
      annotations: READ_ONLY,
    },
    (args) => respond(() => client.resolveInstrument(args)),
  );

  return server;
}

/** Only the keys that were given: absent ≠ empty for the API */
function list(args: ListArgs): ListQuery {
  const q: ListQuery = {};
  if (args.limit !== undefined) q.limit = args.limit;
  if (args.cursor !== undefined) q.cursor = args.cursor;
  if (args.exchange !== undefined) q.exchange = args.exchange;
  if (args.marketType !== undefined) q.marketType = args.marketType;
  if (args.symbol !== undefined) q.symbol = args.symbol;
  return q;
}

function errorOf(err: unknown): Record<string, unknown> {
  if (err instanceof HokoError) return err.toJSON();
  if (err instanceof ArgumentError) {
    return { code: 'invalid_argument', message: err.message };
  }
  return {
    code: 'error',
    message: err instanceof Error ? err.message : String(err),
  };
}
