#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { configFromEnv, HokoClient, redact, VERSION } from '../client/index.js';
import { createHokoMcpServer } from './server.js';

/**
 * `hoko-mcp`: the stdio entry point. stdout belongs to the protocol, so
 * everything human-readable goes to stderr (clients show it in their MCP
 * logs).
 *
 * A missing key is not fatal: the public-data tools work without one, and
 * the others answer with `missing_api_key` and a hint the model can relay —
 * more useful than a server that never starts and shows up as "failed".
 */

const env = withoutUnexpandedPlaceholders(process.env);

let config: ReturnType<typeof configFromEnv>;
try {
  config = configFromEnv(env);
} catch (err) {
  process.stderr.write(`hoko-mcp: ${(err as Error).message}\n`);
  process.exit(1);
}

const client = new HokoClient(config);
const server = createHokoMcpServer({
  client,
  ...(config.apiKey === undefined ? {} : { apiKey: config.apiKey }),
});

await server.connect(new StdioServerTransport());
process.stderr.write(
  redact(
    `hoko-mcp ${VERSION} ready: ${config.baseUrl}, HOKO_API_KEY ` +
      `${config.apiKey === undefined ? 'not set (public tools only)' : 'set'}\n`,
    config.apiKey,
  ),
);

/**
 * Claude Code leaves `${VAR}` as literal text when VAR is unset and has no
 * default (https://code.claude.com/docs/en/mcp, "Environment variable
 * expansion"). Our own config uses `${VAR:-}`, but a hand-written one may
 * not — and sending the literal "${HOKO_API_KEY}" as a key would surface as
 * a confusing invalid_api_key. Treat such values as unset.
 */
function withoutUnexpandedPlaceholders(
  source: NodeJS.ProcessEnv,
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const name of ['HOKO_API_KEY', 'HOKO_API_URL'] as const) {
    const value = source[name];
    out[name] =
      value !== undefined && /^\$\{[^}]*\}$/.test(value.trim())
        ? undefined
        : value;
  }
  return out;
}
