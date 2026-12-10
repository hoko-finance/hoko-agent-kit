# Field reference

What the fields used by the review mean. The API is the source of truth (its
OpenAPI descriptions say the same); this page lists only what matters for
analysis. Every record also carries its `exchange`, `marketType` (`perp` /
`option`), the account it belongs to (`accountId`, `accountName`) and the
exchange-native symbol `rawSymbol` (omitted when Hoko has no mapping for
that exchange / market — never guessed), next to the unified `symbol`.

Conventions: amounts are decimal **strings**; timestamps are epoch **ms**;
fields ending in `Usd` are US dollars; an **omitted** amount means "cannot be
computed", never 0.

## `me`

`key` (`id`, `name`, `prefix` = first 12 characters, `scopes`, `createdAt`,
`expiresAt` — null = never), `deployment` (`live` / `paper`), `accounts[]`
(`accountId`, `accountName`, `exchange`, `simulated`, `status`: `active`,
`invalid` = the exchange rejects its key, `unbound` = removed by the user;
its history still appears in history lists).

## `history` → `rows[]` (one fully closed position)

| Field | Meaning |
| --- | --- |
| `id` | Stable row id (first lot) |
| `exchange`, `marketType`, `symbol`, `side` (`long`/`short`), `marginMode` | What was traded |
| `simulated` | Exchange demo account — exclude from performance by default |
| `qty` | Total opened (= closed) quantity, base units |
| `entryPrice`, `closePrice` | Volume-weighted; omitted when any part's price is unknown |
| `openedAt`, `closedAt`, `holdingMs` | First open, last close, duration |
| `pnlBasis` | `attributed` or `unknown` (any close unattributable) — `unknown` rows have no PnL and stay out of win rate |
| `realizedPnlUsd` | Net = closing PnL + fees + funding (**without funding when `fundingIncluded` is false**) |
| `pnlParts` | `{closingPnl, fee, funding?}` signed USD (negative = paid); present iff `realizedPnlUsd` is; `funding` absent for options and when unknown |
| `fundingIncluded` | `false` only for perps whose funding is unknown |
| `fundingSource` (perps) | `exchange` (exchange's own per-position total), `ledger` (summed from funding payments), `unknown` |
| `realizedPnlCcy`, `pnlCcy`, `pnlUsdRate` | Coin-margined options: native PnL and the USD rate (index at close) used to convert |
| `source` | Worst lot origin: `hoko` (placed via Hoko), `external` (other client), `genesis` (origin unknown) |
| `templateId` | TP/SL strategy template, when every lot shares one |
| `openOrderId` | Opening order, when a single order opened every lot |
| `closes[]` | One entry per close action: `qty`, `entryPrice`, `closePrice`, `realizedPnlUsd`, `feeUsd`, `closeKind` (`fill` / `settlement` = option expiry / `reconcile` = forced netting, price unknown), `pnlBasis` |
| `notes[]` | Trade notes attached to the position — private, read only on request |

## `history` → `stats` (page 1 only, whole requested range, non-simulated only)

`attributed`, `unattributed`, `wins`, `losses`, `winRatePct` (wins /
attributed; omitted when attributed = 0), `realizedPnlUsd` (cumulative,
including attributed closes of otherwise unattributable positions and known
funding), `avgWinUsd`, `avgLossUsd` (absolute), `payoffRatio`,
`fundingUnknown` (perp positions whose PnL excludes funding).

## `fills` → `fills[]`

`side` (`buy`/`sell`), `price`, `quantity`, `fee` + `feeCurrency` (in the
fee currency, not USD), `liquidity` (`maker`/`taker`), `ts`, `source`
(`hoko`/`external`), `kind` (liquidation, ADL, delivery, trigger… — omitted
when the exchange did not say), `effect` (open/close), `realizedPnl` +
`realizedPnlCurrency` (the **exchange's** basis, close fills only — differs
from Hoko's lot-based PnL), `indexPrice` (underlying index at the fill).
The response echoes the `attribution` applied.

## `orders` / `orders --history` → `orders[]` (+ `conditionals[]`)

Order rows with status, type, price, quantity and fills so far. With
`--include-conditionals`, terminated conditional orders (rejected at trigger,
expired, cancelled) come in `conditionals`, in the same page order.

## `settlements` → `settlements[]`

Option expiry records: `exchange`, `symbol`, `side`, `quantity`,
`settlementPrice`, `pnl` + `pnlCurrency` (as booked by the exchange, signed),
`settledTs`.

## `funding` → `payments[]`

`id`, `amount` (signed as booked: negative = paid, positive = received; no
position side), `currency` (empty string = the exchange didn't say; the
amount is still real), `simulated`, `settledTs`. A period without rows may
be a sync gap, not zero funding.

## `notes` → `notes[]` (private; needs `read:notes`)

`anchor` says what the note is written on: `order` (`orderId` = the order's
`localOrderId`, `orderSide`), `plan` (`planRequestId`, a perp plan order) or
`position` (`anchorLotId` = the `id` of the `history` row, `side`). `text`
is plain text (list items prefixed `• ` / `1. `), `doc` the rich text;
`createdAt`, `updatedAt`.

## `playbooks` (private; needs `read:notes`)

List: `playbooks[]` with `id`, `title`, `updatedAt` (no bodies). One
playbook: also `text` (plain text; tasks prefixed `☑ ` / `☐ `), `body` (rich
text), `createdAt`.

## `positions` (open positions)

`positions[]` with `position` (exchange data), `risk` (`notionalUsd`,
`marginUsedUsd`, `effectiveLeverage`, `liquidationDistancePct`,
`unrealizedPnlUsd`, `usdMeasurable`) and `totals` for the portfolio.
Unrealised — keep it out of realised statistics.

## Lists in general

`nextCursor` present = more pages; `syncedAt` = last successful sync with the
exchange; `error` set = the data could not be read (the list is then empty —
not "no trades").

## `sources` / `resolve` (public market data, no key)

`sources <exchange>`: `rest.production` (+ `rest.demo`), `ws`, `rateLimits`,
`marketTypes`, `symbolRules[]` (unified ↔ native format with examples) and
`categories` — 13 keys (`instruments`, `ticker`, `orderbook`, `candles`,
`recentTrades`, `fundingRate`, `fundingRateHistory`, `openInterest`,
`markPrice`, `indexPrice`, `optionChain`, `ivGreeks`,
`deliveryExerciseHistory`), each either `provided: true` with `rest[]`
(`id`, `path`, `params`, `example`, `responseFields`, `pagination`,
`rateLimit`, `docsUrl`) and `ws[]`, or `provided: false` with a `reason`.

`resolve`: `nativeId`, `nativeParams` (the query parameters that identify
the instrument) and `links[]` (`category`, `endpointId`, `url` with working
defaults, `adjustableParams` you are expected to change). It does not check
that the instrument exists.
