/**
 * Time arguments (`--from` / `--to` in the CLI, `from` / `to` in the MCP
 * tools) → epoch milliseconds. Lives in the client so both front ends accept
 * exactly the same spellings.
 *
 * Accepted forms (an agent will try all of these):
 * - relative to now: `30d`, `12h`, `2w` (`--from 30d` = thirty days ago);
 * - ISO date or date-time: `2026-11-01` (UTC midnight, as JavaScript parses
 *   date-only strings), `2026-11-01T08:00:00+08:00`;
 * - epoch numbers: 13-digit milliseconds, or ≤ 11-digit seconds.
 */

const UNIT_MS: Record<string, number> = {
  h: 3_600_000,
  d: 86_400_000,
  w: 7 * 86_400_000,
};

export function parseTime(value: string, nowMs: number): number {
  const v = value.trim();
  const rel = /^(\d+)([hdw])$/.exec(v);
  if (rel) {
    const [, n, unit] = rel;
    return nowMs - Number(n) * (UNIT_MS[unit as string] as number);
  }
  if (/^\d+$/.test(v)) {
    const n = Number(v);
    // Seconds until the year 5138; anything longer is milliseconds
    return v.length <= 11 ? n * 1000 : n;
  }
  const ms = Date.parse(v);
  if (Number.isNaN(ms)) {
    throw new TypeError(
      `Cannot parse time ${JSON.stringify(value)}; use e.g. 30d, 2026-11-01, ` +
        '2026-11-01T08:00:00+08:00 or epoch milliseconds',
    );
  }
  return ms;
}
