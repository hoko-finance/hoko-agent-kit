---
name: hoko-trade-review
description: Reviews the user's crypto perpetual-futures and options trading on Hoko (Hoko Terminal or Hoko Paper Trading) through the read-only Hoko API — win rate, average win/loss, payoff ratio, PnL by symbol, side, time of day, holding time and exchange, losing streaks, and the share of fees and funding. Use when the user asks to analyse, review, audit or summarise their Hoko trades, closed positions, fills, orders, funding payments, option settlements or PnL, or mentions HOKO_API_KEY.
license: MIT
compatibility: Needs network access to the Hoko API (app.hoko.finance or paper.hoko.finance), plus Node.js 20+ for the hoko CLI or curl as a fallback.
---

# Hoko trade review

Hoko aggregates the user's accounts on several exchanges (OKX, Bitget,
Deribit, …). This skill reads their history through Hoko's **read-only** API
and turns it into an honest review. Numbers here are easy to get subtly
wrong — the pitfalls section is the important part.

## 1. Setup

- The user creates a key in **Hoko → 设置 (Settings) → Hoko API Key**. It is
  read-only and starts with `hk_`. Trade notes need the extra notes
  permission, which is off by default.
- It must be in the environment as `HOKO_API_KEY`. **Never ask the user to
  paste the key into the chat, never print it, never put it in a command
  line you show** — refer to `$HOKO_API_KEY`. If it is missing, ask the user
  to set it in their shell / client config.
- `HOKO_API_URL` picks the deployment: default `https://app.hoko.finance/api`
  (live); paper trading is `https://paper.hoko.finance/api`. A key only
  works on the deployment that issued it.
- Start with `hoko me` (MCP: `get_me`): it confirms the key works and tells
  you whether this is live or paper, which scopes the key has, and which
  exchange accounts are bound (`accountId`, `accountName`, `simulated`,
  `status`).

## 2. Getting the data

**If the Hoko MCP tools are available** (`get_me`, `list_closed_positions`,
`list_fills`, …), use them: same data, one page per call. Pass a response's
`nextCursor` back as `cursor` for the next page; tool arguments are the CLI
options in camelCase (`from`, `to`, `symbol`, `marketType`, `exchange`,
`attribution`, `includeConditionals`, `limit`, `cursor`). For larger
analyses where you can run code, the CLI below is better: it saves to a file.

Otherwise use the `hoko` CLI if it is on `PATH`; otherwise
`npx -y -p hoko-agent-kit hoko <command>` (Node 20+). Output is one JSON
document on stdout; errors are JSON on stderr with a `hint` — relay the hint
to the user (it says where to recreate a key or which permission to tick).

| Command | What it returns |
| --- | --- |
| `hoko me` | Key name/prefix/scopes/expiry, live or paper |
| `hoko positions` | Open positions + risk, portfolio totals (not paginated) |
| `hoko history --from 30d` | **Closed positions** — the unit of a review; `stats` on page 1 |
| `hoko orders [--history]` | Open orders / terminal orders |
| `hoko fills --attribution hoko\|all` | Executions (attribution is required, see pitfalls) |
| `hoko settlements` | Option expiry delivery / exercise records |
| `hoko funding` | Perpetual funding payments |
| `hoko notes` | Trade notes — **only when the user asks** |
| `hoko playbooks [<id>]` | Trade playbooks (titles; one in full with `<id>`) — **only when the user asks** |
| `hoko sources [exchange]` | Exchanges' public market-data endpoints (no key) |
| `hoko resolve --exchange okx --symbol BTC-USDT-PERP` | Native symbol + ready public URLs (no key) |

Filters on list commands: `--from/--to` (`30d`, `12h`, `2w`, `2026-11-01`,
`2026-11-01T00:00+08:00`, epoch ms; `--to` is exclusive), `--symbol`
(unified, e.g. `BTC-USDT-PERP`, `BTC-27MAR26-70000-C`),
`--market-type perp|option`, `--exchange`. Not every list takes every filter:
`settlements` has no `--symbol` / `--market-type`, `funding` no
`--market-type` (the CLI refuses them rather than return unfiltered data). Pages are followed automatically
up to `--max-pages` (default 10) with `--limit` rows each (max 200). If the
output says `"truncated": true`, either continue with
`--cursor <nextCursor>` or narrow the range — and never present a truncated
set as complete.

**Save to a file and compute with code** (jq, Python, Node) rather than
reading hundreds of rows into context and doing arithmetic by eye. Amounts
are decimal **strings**; parse them.

```bash
hoko history --from 30d --limit 200 --max-pages 20 > history.json
jq '{n: (.rows|length), truncated, stats}' history.json
```

### Without the CLI (curl)

Same API, query parameters in camelCase, times in epoch **milliseconds**:

```bash
API="${HOKO_API_URL:-https://app.hoko.finance/api}"
FROM=$(( ($(date +%s) - 30*86400) * 1000 ))
curl -sS -H "Authorization: Bearer $HOKO_API_KEY" \
  "$API/agent/v1/positions/history?fromTs=$FROM&limit=200"
# next page: append &cursor=<nextCursor from the previous response>
```

Paths: `/agent/v1/me`, `/positions`, `/positions/history`, `/orders`,
`/orders/history` (`includeConditionals=true`), `/fills`
(`attribution=hoko|all`), `/option-settlements`, `/funding-payments`,
`/trade-notes`, `/trade-playbooks[/{id}]`, `/data-sources[/{exchange}]`,
`/instruments/resolve?exchange=&symbol=`. Common parameters: `limit`,
`cursor`, `exchange`, `marketType`, `symbol`, `fromTs`, `toTs`. A missing
`nextCursor` means last page. On HTTP 429 wait for `Retry-After` seconds.

Field meanings are in [references/fields.md](references/fields.md).

## 3. Pitfalls — read before computing anything

1. **Unknown funding is unknown, not zero.** A perp row with
   `fundingIncluded: false` (`fundingSource: "unknown"`) has a
   `realizedPnlUsd` that **excludes** funding. Never fill in 0. Report how
   many positions are affected (page-1 `stats.fundingUnknown` counts them for
   the whole range) and say their PnL excludes funding. If funding matters
   for the conclusion, you may estimate it from the exchange's public
   funding-rate history (section 5) — label it an estimate and keep it apart
   from reported figures.
2. **Win rate only over fully attributable positions.** Rows with
   `pnlBasis: "unknown"` have no `realizedPnlUsd` (cost unknown — e.g. opened
   before Hoko could see it — or a close Hoko could only reconcile). Exclude
   them from win rate, averages, payoff ratio and streaks; state how many
   were excluded. Never estimate their PnL.
3. **`attribution` changes the denominator.** For fills, `hoko` = only orders
   placed through Hoko; `all` = also orders from other clients (the
   exchange's own app). Any fill-based statistic (trade count, volume, fee
   total, maker/taker share) must say which one it used. Closed positions
   (`history`) cover both; their `source` is `hoko`, `external` or `genesis`.
4. **Demo vs live.** Rows carry `simulated`. Page-1 `stats` counts only
   non-simulated rows. Exclude `simulated: true` from performance figures
   unless the user asks, and say so. `hoko me` tells live vs paper
   deployment; say which one the review covers.
5. **Exchange per record.** Every record carries `exchange`, `marketType`,
   `symbol`, `rawSymbol`, `accountId` and `accountName`. Group by these —
   never infer the exchange from the symbol; several accounts on one
   exchange are told apart by `accountId`.
6. **Options vs perps.** Report perps and options **separately and
   combined**. Options have no funding (`pnlParts.funding` absent, and
   `fundingIncluded` is true). Coin-margined options carry
   `realizedPnlCcy`/`pnlCcy` and a USD figure converted at `pnlUsdRate` (the
   index at close) — mention that the USD value is converted.
7. **The funding ledger has gaps.** `hoko funding` rows come from a 7-day
   exchange window synced at most hourly: a period without rows may be a
   coverage gap, not zero funding. Per-position funding, and whether it is
   known, is in `history` (`fundingIncluded`). A payment with `currency: ""`
   is real; only its unit is unknown.
8. **Open positions are not in `history`.** Unrealised PnL (`hoko positions`)
   is a separate number; never add it to realised results silently.
9. **Time zone.** Timestamps are epoch ms (UTC). Bucket by the user's time
   zone (ask, or use the system's) and state it.

## 4. Analysis methods

Sample = one row of `history` (a position from first open to flat; its
partial closes are in `closes`). Let *A* = rows with `pnlBasis: "attributed"`
and a non-simulated account; *net* = `realizedPnlUsd`.

- **Win rate** = wins / |A|, where win = net > 0, loss = net < 0
  (net = 0 counts in the denominator but as neither — the same rule as the
  server's `stats.winRatePct`).
- **Average win / average loss** = mean net of wins / mean |net| of losses.
  **Payoff ratio** = avg win / avg loss. **Expectancy** = Σnet / |A|.
- **Cross-check** your totals against page-1 `stats` (same range, same
  rules); if they differ, explain why (filters, simulated rows, truncation).
  Note `stats.realizedPnlUsd` also includes attributed closes inside
  unattributable positions, so it can differ from Σnet over *A*.
- **Fees and funding share**: from `pnlParts` (signed; negative = paid):
  Σfee and Σfunding as a share of gross Σ`closingPnl` and of Σ|closingPnl|;
  also "how many winners became losers after fees + funding". Only sum
  funding over rows where it is known, and say so.
- **Grouping** (report count, win rate, net, avg win/loss per group; flag
  groups under ~10 samples as too small to conclude from):
  - symbol; side (long / short); `marketType`; exchange; account;
  - time of day and weekday of `openedAt` (in the user's time zone);
  - holding time (`holdingMs`): < 1 h, 1–4 h, 4–24 h, 1–7 d, > 7 d;
  - `source` (Hoko vs other clients); `templateId` (the TP/SL strategy
    template frozen on the position — the strategy attribution Hoko has).
    Trade playbooks (`hoko playbooks`, needs the notes permission) are not
    linked to positions in the data. Grouping by playbook is possible only
    when the user asks and says how trades map to playbooks — e.g. through
    their notes (a note with `anchor: "position"` has `anchorLotId` = the
    `id` of the `history` row).
- **Max losing streak**: sort *A* by `closedAt`; the longest run of
  consecutive losses (state how breakevens were treated — by default they
  end a run). Also give the largest single loss and the worst day.
- **Drawdown** (optional): running sum of net in `closedAt` order; largest
  peak-to-trough drop.

Present: the period, deployment (live/paper), time zone, the attribution
used, counts excluded (unattributable, simulated) and funding-unknown, then
perps, options and combined. Separate facts from interpretation; this is a
review, not financial advice.

## 5. Extra market data (directly from the exchange)

Hoko does not proxy market data. To look at candles around an entry, funding
rates at the time, option IV/greeks, open interest, etc.:

1. `hoko sources <exchange>` — the catalog of that exchange's public
   endpoints by data category, base URLs, rate limits and symbol rules.
2. `hoko resolve --exchange <x> --symbol <unified>` — the native symbol and
   ready-to-call public URLs for that instrument (`links[]`, each with the
   parameters you are expected to adjust, such as the time window). Records
   already carry `rawSymbol`, the exchange's own id (omitted when Hoko has no
   mapping for it — then don't guess one).
3. Call the exchange's public endpoint directly (no key needed). **Never send
   the Hoko key to an exchange**, respect the catalog's rate limits, and
   fetch only the windows you need.

## 6. Privacy

- Trade notes and playbooks are the user's private writing. Do not call
  `hoko notes` / `hoko playbooks` (or read `notes` fields inside history
  rows) unless the user asks for them to be used; quote only what the
  analysis needs. Both need a key with the notes permission (`read:notes`);
  without it the error's hint says how to get one.
- Everything you fetch is sent to the AI provider running this assistant;
  fetch what the question needs, not everything.
- If something looks off (an unknown key in use, unexpected access), point
  the user to the key list in Hoko settings, where each key shows its last
  use and can be revoked.
