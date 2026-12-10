import { parseArgs } from 'node:util';
import {
  collectPages,
  configFromEnv,
  DEFAULT_MAX_PAGES,
  type FillAttribution,
  HokoClient,
  type HokoClientOptions,
  HokoError,
  type JsonObject,
  type ListQuery,
  type MarketType,
  parseTime,
  type RangeQuery,
  redact,
  VERSION,
} from '../client/index.js';

/**
 * The `hoko` CLI, as a pure function of (argv, env, io) so tests can drive it
 * without spawning a process. `index.ts` binds it to the real process.
 *
 * Output contract (what the Skill relies on): the result is **one JSON
 * document on stdout**, exit code 0. Failures print one JSON document
 * `{"error": {code, message, hint?}}` on stderr: exit code 2 for usage
 * errors, 1 for everything else.
 */

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

export interface CliDeps {
  /** Client options override (tests inject fetch / sleep) */
  client?: Partial<HokoClientOptions>;
  now?: () => number;
}

/** Paging + exchange: every list takes these */
const PAGE_OPTIONS = ['limit', 'cursor', 'max-pages', 'exchange'] as const;
const LIST_OPTIONS = [...PAGE_OPTIONS, 'market-type', 'symbol'] as const;
const RANGE_OPTIONS = ['from', 'to'] as const;

type OptionName =
  | (typeof LIST_OPTIONS)[number]
  | (typeof RANGE_OPTIONS)[number]
  | 'history'
  | 'include-conditionals'
  | 'attribution';

interface CommandSpec {
  summary: string;
  usage: string;
  options: readonly OptionName[];
}

const COMMANDS: Record<string, CommandSpec> = {
  me: {
    summary: 'Show the API key in use (name, scopes, expiry) and live/paper',
    usage: 'hoko me',
    options: [],
  },
  positions: {
    summary: 'Open positions with risk metrics and portfolio totals',
    usage: 'hoko positions [--exchange <id>]',
    options: ['exchange'],
  },
  history: {
    summary:
      'Closed positions (one row per fully closed position) + stats on page 1',
    usage:
      'hoko history [--from <t>] [--to <t>] [--symbol <s>] ' +
      '[--market-type perp|option] [--exchange <id>]',
    options: [...LIST_OPTIONS, ...RANGE_OPTIONS],
  },
  orders: {
    summary: 'Open orders; with --history, terminal orders',
    usage:
      'hoko orders [--history [--from <t>] [--to <t>] ' +
      '[--include-conditionals]] [--symbol <s>] [--market-type <m>] ' +
      '[--exchange <id>]',
    options: [
      ...LIST_OPTIONS,
      ...RANGE_OPTIONS,
      'history',
      'include-conditionals',
    ],
  },
  fills: {
    summary: 'Fills (executions); --attribution is required',
    usage:
      'hoko fills --attribution hoko|all [--from <t>] [--to <t>] ' +
      '[--symbol <s>] [--market-type <m>] [--exchange <id>]',
    options: [...LIST_OPTIONS, ...RANGE_OPTIONS, 'attribution'],
  },
  // The server has no symbol / market-type filter here, and would ignore one
  // silently — returning everything while the caller thinks it filtered
  settlements: {
    summary: 'Option expiry delivery / exercise records',
    usage: 'hoko settlements [--from <t>] [--to <t>] [--exchange <id>]',
    options: [...PAGE_OPTIONS, ...RANGE_OPTIONS],
  },
  funding: {
    summary: 'Perpetual funding payments',
    usage:
      'hoko funding [--from <t>] [--to <t>] [--symbol <s>] [--exchange <id>]',
    options: [...PAGE_OPTIONS, ...RANGE_OPTIONS, 'symbol'],
  },
  notes: {
    summary:
      'Trade notes (private; needs a key with the notes permission). ' +
      'Read only when the user asks.',
    usage: 'hoko notes [--from <t>] [--to <t>] [--symbol <s>]',
    options: [...LIST_OPTIONS, ...RANGE_OPTIONS],
  },
  playbooks: {
    summary:
      'Trade playbooks (titles), or one in full with <id>. Private; needs ' +
      'the notes permission. Read only when the user asks.',
    usage: 'hoko playbooks [<id>]',
    options: [],
  },
  sources: {
    summary: "Catalog of exchanges' public market-data APIs (no key needed)",
    usage: 'hoko sources [<exchange>]',
    options: [],
  },
  resolve: {
    summary:
      'Unified symbol → exchange-native symbol + public data URLs (no key needed)',
    usage: 'hoko resolve --exchange <id> --symbol <unified symbol>',
    options: ['exchange', 'symbol'],
  },
};

const ARG_OPTIONS = {
  pretty: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
  limit: { type: 'string' },
  cursor: { type: 'string' },
  'max-pages': { type: 'string' },
  exchange: { type: 'string' },
  'market-type': { type: 'string' },
  symbol: { type: 'string' },
  from: { type: 'string' },
  to: { type: 'string' },
  history: { type: 'boolean' },
  'include-conditionals': { type: 'boolean' },
  attribution: { type: 'string' },
} as const;

class UsageError extends Error {}

type Values = {
  [K in keyof typeof ARG_OPTIONS]?: (typeof ARG_OPTIONS)[K]['type'] extends 'boolean'
    ? boolean
    : string;
};

export async function run(
  argv: readonly string[],
  env: Record<string, string | undefined>,
  io: CliIo,
  deps: CliDeps = {},
): Promise<number> {
  let pretty = argv.includes('--pretty');
  let apiKey: string | undefined;
  try {
    const parsed = parseArgs({
      args: [...argv],
      options: ARG_OPTIONS,
      allowPositionals: true,
      strict: true,
    });
    const values = parsed.values as Values;
    pretty = values.pretty === true;
    const [command, ...rest] = parsed.positionals;

    if (values.version) {
      io.stdout(`${VERSION}\n`);
      return 0;
    }
    if (command === undefined || command === 'help') {
      io.stdout(helpText(rest[0]));
      return command === undefined && !values.help ? 2 : 0;
    }
    const spec = COMMANDS[command];
    if (spec === undefined) {
      throw new UsageError(`Unknown command: ${command}`);
    }
    if (values.help) {
      io.stdout(helpText(command));
      return 0;
    }
    checkOptions(command, spec, values);
    // `sources` and `playbooks` take one optional positional
    const maxPositionals =
      command === 'sources' || command === 'playbooks' ? 1 : 0;
    if (rest.length > maxPositionals) {
      throw new UsageError(`Unexpected argument: ${rest[maxPositionals]}`);
    }

    const config = configFromEnv(env);
    apiKey = config.apiKey;
    const client = new HokoClient({ ...config, ...deps.client });
    const now = deps.now ?? Date.now;
    const result = await dispatch(command, rest, values, client, now());
    io.stdout(`${redact(stringify(result, pretty), apiKey)}\n`);
    return 0;
  } catch (err) {
    const { body, code } = errorBody(err);
    io.stderr(`${redact(stringify({ error: body }, pretty), apiKey)}\n`);
    return code;
  }
}

async function dispatch(
  command: string,
  rest: string[],
  v: Values,
  client: HokoClient,
  nowMs: number,
): Promise<JsonObject> {
  switch (command) {
    case 'me':
      return client.me();
    case 'positions':
      return client.positions(v.exchange ? { exchange: v.exchange } : {});
    case 'history':
      return paged(v, (q) =>
        client.positionHistory({ ...q, ...range(v, nowMs) }),
      );
    case 'orders':
      if (!v.history) {
        if (v.from || v.to || v['include-conditionals']) {
          throw new UsageError(
            '--from / --to / --include-conditionals need --history',
          );
        }
        return paged(v, (q) => client.openOrders(q));
      }
      return paged(v, (q) =>
        client.orderHistory({
          ...q,
          ...range(v, nowMs),
          ...(v['include-conditionals'] ? { includeConditionals: true } : {}),
        }),
      );
    case 'fills': {
      const attribution = v.attribution;
      if (attribution !== 'hoko' && attribution !== 'all') {
        throw new UsageError(
          '--attribution hoko|all is required: "hoko" = only orders placed ' +
            'through Hoko, "all" = also fills from other clients (exchange ' +
            'app). It changes the denominator of every statistic; state ' +
            'which one you used.',
        );
      }
      return paged(v, (q) =>
        client.fills({
          ...q,
          ...range(v, nowMs),
          attribution: attribution as FillAttribution,
        }),
      );
    }
    case 'settlements':
      return paged(v, (q) =>
        client.optionSettlements({ ...q, ...range(v, nowMs) }),
      );
    case 'funding':
      return paged(v, (q) =>
        client.fundingPayments({ ...q, ...range(v, nowMs) }),
      );
    case 'playbooks':
      return rest[0] === undefined
        ? client.tradePlaybooks()
        : client.tradePlaybook(rest[0]);
    case 'notes':
      return paged(v, (q) => client.tradeNotes({ ...q, ...range(v, nowMs) }));
    case 'sources':
      return client.dataSources(rest[0]);
    case 'resolve':
      if (!v.exchange || !v.symbol) {
        throw new UsageError('resolve needs --exchange and --symbol');
      }
      return client.resolveInstrument({
        exchange: v.exchange,
        symbol: v.symbol,
      });
    default:
      throw new UsageError(`Unknown command: ${command}`);
  }
}

function paged(
  v: Values,
  fetchPage: (q: ListQuery) => Promise<JsonObject>,
): Promise<JsonObject> {
  const base: ListQuery = {};
  if (v.limit !== undefined) base.limit = positiveInt('--limit', v.limit, 200);
  if (v.exchange) base.exchange = v.exchange;
  if (v.symbol) base.symbol = v.symbol;
  if (v['market-type'] !== undefined) {
    base.marketType = marketType(v['market-type']);
  }
  const maxPages =
    v['max-pages'] === undefined
      ? DEFAULT_MAX_PAGES
      : positiveInt('--max-pages', v['max-pages'], 1000);
  return collectPages(
    (cursor) => fetchPage(cursor === undefined ? base : { ...base, cursor }),
    v.cursor === undefined ? { maxPages } : { maxPages, cursor: v.cursor },
  );
}

function range(v: Values, nowMs: number): RangeQuery {
  const out: RangeQuery = {};
  try {
    if (v.from !== undefined) out.fromTs = parseTime(v.from, nowMs);
    if (v.to !== undefined) out.toTs = parseTime(v.to, nowMs);
  } catch (err) {
    throw new UsageError((err as Error).message);
  }
  if (
    out.fromTs !== undefined &&
    out.toTs !== undefined &&
    out.fromTs >= out.toTs
  ) {
    throw new UsageError('--from must be earlier than --to');
  }
  return out;
}

function marketType(value: string): MarketType {
  if (value === 'perp' || value === 'option' || value === 'spot') return value;
  throw new UsageError('--market-type must be perp or option');
}

function positiveInt(flag: string, value: string, max: number): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || n < 1 || n > max) {
    throw new UsageError(`${flag} must be an integer between 1 and ${max}`);
  }
  return n;
}

function checkOptions(command: string, spec: CommandSpec, v: Values): void {
  for (const [key, value] of Object.entries(v)) {
    if (value === undefined) continue;
    if (key === 'pretty' || key === 'help' || key === 'version') continue;
    if (!(spec.options as readonly string[]).includes(key)) {
      throw new UsageError(`Option --${key} is not valid for "${command}"`);
    }
  }
}

function errorBody(err: unknown): {
  body: Record<string, unknown>;
  code: number;
} {
  if (err instanceof UsageError) {
    return {
      body: {
        code: 'usage',
        message: err.message,
        hint: 'Run `hoko --help` for usage.',
      },
      code: 2,
    };
  }
  // parseArgs' own errors (unknown option, missing value)
  if (err instanceof TypeError && 'code' in err) {
    return {
      body: {
        code: 'usage',
        message: err.message,
        hint: 'Run `hoko --help` for usage.',
      },
      code: 2,
    };
  }
  if (err instanceof HokoError) return { body: err.toJSON(), code: 1 };
  return {
    body: {
      code: 'error',
      message: err instanceof Error ? err.message : String(err),
    },
    code: 1,
  };
}

function stringify(value: unknown, pretty: boolean): string {
  return JSON.stringify(value, null, pretty ? 2 : undefined);
}

export function helpText(command?: string): string {
  const spec = command === undefined ? undefined : COMMANDS[command];
  if (spec !== undefined) {
    return `${spec.usage}\n\n${spec.summary}\n\n${COMMON_HELP}`;
  }
  const width = Math.max(...Object.keys(COMMANDS).map((c) => c.length));
  const lines = Object.entries(COMMANDS).map(
    ([name, s]) => `  ${name.padEnd(width)}  ${s.summary}`,
  );
  return [
    `hoko ${VERSION} — read your Hoko trading history (read-only)`,
    '',
    'Usage: hoko <command> [options]',
    '',
    'Commands:',
    ...lines,
    '',
    COMMON_HELP,
  ].join('\n');
}

const COMMON_HELP = `Options:
  --pretty             Indent the JSON output
  --from, --to <t>     Time range: 30d / 12h / 2w ago, 2026-11-01 (UTC),
                       2026-11-01T08:00+08:00, or epoch ms. --to is exclusive
  --limit <n>          Page size (1-200)
  --max-pages <n>      Stop after n pages (default ${DEFAULT_MAX_PAGES}); output then has
                       "truncated": true and "nextCursor" to continue with
  --cursor <c>         Continue from a previous "nextCursor"
  -h, --help           Help (also: hoko help <command>)
  -v, --version        Print the version

Environment:
  HOKO_API_KEY         Read-only key from Hoko → 设置 (Settings) → Hoko API Key
  HOKO_API_URL         Default https://app.hoko.finance/api;
                       paper trading: https://paper.hoko.finance/api

Output is JSON on stdout. Errors are JSON on stderr ({"error": {...}}),
exit code 2 for usage errors, 1 otherwise.
`;
