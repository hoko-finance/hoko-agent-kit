/**
 * Public entry of the client, shared by the `hoko` CLI (src/cli) and the MCP
 * server. Everything a consumer needs is re-exported here; import from this
 * file, not from the modules behind it.
 */
export {
  type FillAttribution,
  type FillsQuery,
  HokoClient,
  type HokoClientOptions,
  type Json,
  type JsonObject,
  type ListQuery,
  type MarketType,
  type OrderHistoryQuery,
  type PageQuery,
  parseRetryAfter,
  type RangeQuery,
} from './client.js';
export {
  configFromEnv,
  DEFAULT_API_URL,
  type HokoConfig,
  PAPER_API_URL,
} from './config.js';
export { HokoError, type HokoErrorCode } from './errors.js';
export {
  type CollectedPages,
  type CollectOptions,
  collectPages,
  DEFAULT_MAX_PAGES,
} from './paginate.js';
export { redact } from './redact.js';
export { parseTime } from './time.js';
export { VERSION } from './version.js';
