# Alpha Gauntlet equal-weight multi-market contract — 2026-12-06

## Owner-approved scope

The owner approved this as the second of five separately scoped Alpha Gauntlet
evaluator contracts. The candidate and baseline must use the same declared market set
and common evaluation timestamps. Initial cash is split equally; holdings are never
rebalanced. Missing or misaligned required data fails closed. No data is requested or
substituted.

Work order: `WO-RESEARCH-20261206-ALPHA-GAUNTLET-EQUAL-WEIGHT`.

## Implementation

- Top-level `market`/`candles` remains the primary panel. A Gauntlet request may add
  sorted `marketPanels`; total set size is capped at 12 including the primary.
- Every panel must have the same count and exact interval/open/close time sequence in
  the evaluated prefix. Each panel is independently validated as contiguous and
  complete. A bad or missing panel stops before any candidate/backtest call.
- Training, validation, and test candidates run separately through the existing
  `runBacktest` on every market, with equal initial-cash shares and common parameters,
  fee, spread, slippage, order quantity, and market risk settings. The quote-currency
  `maxRealizedLoss` is split across market subaccounts to preserve the request-level
  total ceiling. Per-order and per-market quantity limits are unchanged.
- Portfolio candidate equity is the sum of per-market equity at each common timestamp.
  The basket baseline buys and holds each declared market with the same initial cash
  share and entry costs, then marks at the common test end; it does not rebalance.
  For multi-market runs, the paired `BUY_AND_HOLD` and `equalWeightBasket` comparison
  uses this same basket. Primary-market-only buy-and-hold is diagnostic metadata.
- Request and dataset hashes bind the evaluated market panels. OOS candle fields remain
  unread; only array lengths and the reserve boundary are used for the tail.
- Candidate/look counts and alpha correction remain unchanged. The report adds a
  separate market-level backtest execution count. Results remain `P1_CORE_INCOMPLETE`
  and `NOT_ELIGIBLE` while other blockers remain.

## Validation and limits

- Synthetic tests only: `tests/walk-forward-gauntlet.test.js` — 18/18 passed.
- `node --check` for changed JavaScript and `git diff --check` passed.
- Full repository validation was not run. Exact-head independent review remains
  pending. No TypeScript source changed.
- No Alpha Lab data, market values, registry/checkpoint, Cohort 1, sealed holdout,
  order-book data, external data request, or experiment was accessed or run.
- This implementation does not demonstrate improved performance or discover alpha.
  Net-R source, adverse same-bar OHLC execution, compute isolation, and frozen-finalist
  terminal audit remain unresolved in the parent P1 work order.

Branch: `codex/alpha-gauntlet-p1-equal-weight-20261206`, based on local candidate
`cd1d0a269205d6f5721b6a64c979ca2a765ce18a`. This branch remains local and unreviewed.
Implementation commit: `675be015b2135fde6eb7d0b53161b42243758b0f`. The implementation
is committed; exact-head independent review and full repository validation remain
pending.

Safety remains `PAPER_ONLY`, `liveAuthority=NONE`,
`productionMutationAllowed=false`, `realOrderAuthority=false`,
`realTransferAuthority=false`, and `aiAuthority=ZERO_AUTHORITY`.
