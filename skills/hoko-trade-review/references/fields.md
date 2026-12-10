# Field reference

What the fields used by the review mean. The API is the source of truth (its
OpenAPI descriptions say the same); this page lists only what matters for
analysis. Every record also carries its `exchange`, `marketType` (`perp` /
`option`), the account it belongs to (`accountId` and the account name) and
the exchange-native symbol `rawSymbol`, next to the unified `symbol`.

Conventions: amounts are decimal **strings**; timestamps are epoch **ms**;
fields ending in `Usd` are US dollars; an **omitted** amount means "cannot be
computed", never 0.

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

## `positions` (open positions)

`positions[]` with `position` (exchange data), `risk` (`notionalUsd`,
`marginUsedUsd`, `effectiveLeverage`, `liquidationDistancePct`,
`unrealizedPnlUsd`, `usdMeasurable`) and `totals` for the portfolio.
Unrealised — keep it out of realised statistics.

## Lists in general

`nextCursor` present = more pages; `syncedAt` = last successful sync with the
exchange; `error` set = the data could not be read (the list is then empty —
not "no trades").
