# Walk-Forward Validation Contract (WO-0027)

## Purpose

Answers one question only: does an SMA short/long parameter chosen on a training (and
optional validation) window keep working on the very next, unseen test window? It is
deterministic research infrastructure. It is not a profitability guarantee, not a
Live Trading approval, and not a production parameter change.

## Scope decision (read this first)

The originating work order asked for a brand-new `MarketCandle` contract, a
`HistoricalDatasetDescriptor` with separate source/normalized SHA-256 hashes, and a
purpose-built candle-native Backtest Engine (WO-0023 through WO-0026). None of that
exists in this repository -- verified directly (`grep -rl "WO-002[3-6]"` across the
whole tree returns nothing, and no `MarketCandle`/`HistoricalDatasetDescriptor` type
exists anywhere) before this work began. Rather than inventing an untested parallel
contract stack, `scripts/lib/walk-forward-runner.js` reuses the real, already tested,
deterministic production modules that exist today:

- `apps/desktop/src/researchDataset.ts` -- candle validation (`validateResearchCandles`)
  and a single canonical content hash (`calculateCandleSha256`), not a source/normalized
  pair.
- `apps/desktop/src/backtestEngine.ts` -- `runBacktest()`, the real engine already used
  by the pre-existing `walkForwardEngine.ts`/`researchDataset.ts` research lineage. It
  constructs a real `PaperBroker` and `StrategyEngine` per candidate; this module never
  bypasses `PaperBroker` and never reimplements a mini broker.
- `apps/desktop/src/strategyEngine.ts` -- `SmaCrossoverStrategy(shortPeriod, longPeriod)`,
  already configurable; production default (5, 20) is used only as the `FIXED_PARAMETER_5_20`
  benchmark and is never changed by this work.

Consequences of that reuse, disclosed rather than hidden:

- **Next-observation close fill, not same-candle or next-open.** `runBacktest()` forms
  a signal from completed observation `t` and attempts it when the next observation
  arrives, at that observation's close adjusted by spread/slippage. The reused
  `BacktestPoint` contains closes only, so this is not a next-open fill and does not
  model queue position or observed market depth. `execution.latencyCandles` must be `0`
  because the engine's one-observation delay is fixed; extra delay values are unsupported.
- **Single dataset hash.** `dataset.datasetContentSha256` is the only dataset integrity
  hash. There is no separate "source" vs. "normalized" hash pair.
- **Rolling windows only.** Anchored (expanding) windows are out of scope, matching the
  work order's own "초기 구현은 rolling window 하나만 지원" guidance.
- **One selection metric.** Only `RETURN_OVER_DRAWDOWN` is implemented.
- **Prior-only strategy warm-up.** Training starts without external warm-up and
  initializes from its own scored interval. Validation receives only scored training
  points as warm-up; test and fixed-parameter test receive only scored training and
  validation points. Each run uses at most the strategy's `longWindow` latest points.
  Purge and embargo candles are excluded. Warm-up initializes strategy state only; it
  does not create broker, order, cost, benchmark, or PnL state. The final reserved OOS
  tail is removed before points or warm-up history are built, and the policy is recorded
  and included in the independently verified window-plan hash.

For schema version 1, each training, validation, and test `tradeMetrics` summary,
and the pooled aggregate, reports `netRMultiple` as
`{status: "UNAVAILABLE", value: null, reason: "INITIAL_RISK_UNIT_NOT_DECLARED"}`.
The evaluator has no approved per-trade initial-risk input and does not infer one
from drawdown, order size, or realized loss. The independent verifier enforces this
status at both window and aggregate levels.

## Multi-market portfolio request (schemaVersion 2)

Schema version 2 accepts at least two market datasets sorted by unique market ID.
Every dataset must have the same candle count, interval, open times, and close times;
each candle's market metadata must match its declared market. The runner invokes the
existing schema-version-1 Walk-Forward path independently for each market, allocating
`execution.initialCash / marketCount` to each at the start of every OOS window. Market
selection remains independent per market; the result's top-level search adjustment is
the authoritative adjustment over all `marketCount × parameterGrid.length` candidates,
while nested market-level adjustments are diagnostics only.

Every market request must declare the same uppercase `quoteCurrency`. This is caller-
supplied metadata and is recorded in the request and result hashes; the evaluator does
not independently authenticate the market's quote currency and performs no FX
conversion. Equal initial capital means equal starting cash per market, not equal
position quantity, notional exposure, or risk exposure: each market's strategy retains
its own order quantities. Cross-market returns are aggregated only after the caller has
declared a common quote currency, and the result documents that quantity normalization
is not performed.

The `EQUAL_WEIGHT_BUY_AND_HOLD_WINDOW_V2` baseline allocates equal initial cash to
each market at the first OOS observation and marks the open holdings to the final
observation, matching the strategy's terminal mark-to-market convention. Entry fees,
half-spread, and slippage are charged; no terminal sell is modeled or charged. Each
next non-overlapping OOS window restarts at equal weights. Portfolio return is the
equal-initial-capital average; portfolio
drawdown uses the timestamp-aligned sum of per-market equity curves, not an average
of individual drawdowns. Sharpe, Sortino, and the HAC interval use the same fixed-length
portfolio-window returns described below. This schema remains research-only and does
not create a new execution engine or promotion path.

The single-market OOS summary also reports a Newey-West/Bartlett HAC t-statistic
(mean return divided by the same HAC standard error) when at least eight fixed-length
PASS test windows have positive long-run variance. It is descriptive only: the runner
does not derive a p-value or use this statistic for selection, significance, or promotion.

### Account-return interpretation and external cash flows

The schema-v2 portfolio return is a **simulated research-account return** over
covered, non-overlapping OOS windows. For each candle close, portfolio NAV is the
time-aligned sum of the existing per-market marked-to-market net equity curves.
Each window starts with equal allocated initial capital; its return is ending NAV
divided by that window's starting capital, less one. The aggregate compounds those
covered-window returns geometrically. Fees, spread and slippage are already reflected
by the existing BacktestEngine/PaperBroker path.
Open positions at the final observation remain marked to market: no terminal sell,
liquidation fee, or additional exit slippage is modeled, so ending NAV is not net
liquidation value.

Schema version 2 rejects request-level or market-level `externalCashFlows` and
`cashFlows` fields. Deposits and withdrawals are therefore never silently treated as
investment return; a flow-bearing account is unsupported and must remain unavailable
until a separately reviewed consumer defines and verifies flow-adjusted returns. The
runner and independent verifier bind this refusal, the valid-close observation rule,
and inference limits into the hashed return contract. A valid candle with no trade is
still an observation and its return comes from marked-to-market NAV (which may be
zero for unchanged cash-only NAV); a missing or duplicate candle is invalid and cannot
be imputed as zero.
This is not an actual user or PAPER account return, and it must not be applied to X3b
summary records that lack an aligned account-NAV series. Such records remain
`UNAVAILABLE` for account-return inference until an approved, timestamped signal-to-NAV
consumer contract exists.

Net R-multiple is reported at each portfolio-window and aggregate level as
`{status: "UNAVAILABLE", value: null, reason: "INITIAL_RISK_UNIT_NOT_DECLARED"}`.
Schema v2 has no approved per-trade initial risk-unit input, so the evaluator does not
infer one from drawdown, order size, or realized loss. A future version must bind a
validated initial-risk amount to each trade before this metric can become available.

## Window definitions

`windows.labelHorizonCandles` declares the maximum number of forward candles used
to determine any sample label. The runner purges that many candles after training
and validation, so the last label in either segment must end before the next
segment begins. `windows.embargoCandles` adds a separately recorded separation
after each boundary. The legacy `windows.boundaryGapCandles` remains an alias for
`embargoCandles`; if both are supplied they must match. A request can set
`windows.requireLabelHorizon: true` to fail closed when no positive label horizon
is declared. When a label horizon or embargo is declared, `stepCandles` must also
be at least `testCandles + labelHorizonCandles + embargoCandles`, preventing
adjacent test windows' label intervals from overlapping or reaching across the
declared embargo.

The horizon is a caller-supplied conservative maximum, not inferred from price
data. A research design must derive it from the actual label definition. This
contract validates the declared temporal separation; it does not validate that
the caller's label definition or horizon is truthful. The recorded warm-up policy
uses only scored training/validation points and never reuses purge/embargo candles;
it initializes indicators without widening the scored segment.
`windows.untouchedOosTailCandles`
reserves the final N candles outside every train, validation, and test window;
the input remains in the dataset hash for lineage, while candidate selection,
backtests, and reported outcome metrics receive only the prefix before that
reserve. `requireUntouchedOosTail: true` fails closed unless a positive reserve
is declared. The evaluator does not score or release the reserved tail. Legacy
requests that omit the horizon or tail retain their previous behavior and must
not be described as purged or as having an untouched holdout.

Every run is explicitly marked `researchConclusion: EXPLORATION_ONLY` and
`promotionEligible: false`. `status: PASS` means the deterministic computation
completed; it is not a statistical pass, a strategy-survival decision, or
permission to promote a candidate.

### Parameter Robustness OOS windows

Parameter Robustness requests use the same label-horizon purge and embargo rules in
`evaluation.oosWindows`. The runner records and hashes the complete train/test
boundary plan. For each test window, only that window's training segment is passed
as strategy warm-up; its purge and embargo gap is excluded. If a positive
`untouchedOosTailCandles` reserve is declared, only
`WALK_FORWARD_OOS_WINDOWS` mode is allowed. `FULL_SAMPLE` and `BOTH` fail
closed because they would score the reserved data. The final tail is excluded from
the evaluation points, candidate summaries, and selection inputs while remaining
in the dataset hash for provenance. The independent verifier rebuilds every window
and checks the recorded plan hash and candidate window counts.

Parameter Robustness also labels every result `EXPLORATION_ONLY` and sets
`promotionEligible: false`; its `status: PASS` reports only that the declared
computation and checks completed. It never means the strategy passed a
profitability or promotion gate.

Every window is `[training][validation?][test]`, in strictly increasing candle index
order, moving forward by `stepCandles` each iteration. `stepCandles` must be `>=
testCandles` (test windows across iterations must never overlap). An incomplete final
test window is excluded, never padded, and never selected after seeing partial data.
Training, validation, and test never overlap by construction; the independent verifier
re-derives every boundary from scratch and checks this directly.

## Execution cost floor

The Alpha Gauntlet P1 cost contract requires at least **15 bps per side** for every
walk-forward request and every parameter-robustness condition. The input-level basis is
`feeRate * 10,000 + spreadBps / 2 + slippageBps`: the Backtest Engine applies half of
the quoted full spread and the configured slippage adversely on each side, plus fees.
The runners record this component breakdown and hash it; their independent verifiers
recompute it from the raw request and reject a below-floor request even when the runner
returns a request-validation failure. BASE, MODERATE, and SEVERE retain their existing
monotonic cost ordering.

### Declared fill constraints

The walk-forward and parameter-robustness runners pass `execution.riskPolicy.minOrderNotional`
into the existing PaperBroker, which checks the actual capped fill notional per order
and rejects an undersized order. `execution.fillModel.maxFillRatio` optionally caps each
requested quantity through the same PaperBroker in every declared cost condition. A
result records both declarations in `executionFillContract`, hashes that contract, and
the independent verifier recomputes it from the request. A capped order is recorded as
`PARTIALLY_FILLED`; its remaining quantity is explicitly canceled with no queue or retry.
Actual fees, spread, slippage, turnover, and fill counts use the quantity that filled.
Spread and slippage are charged only through the declared cost inputs; the accepted
`fillModel` schema excludes a second spread/slippage charge.

`maxFillRatio` is a deterministic research cap, not an estimate from candle volume,
queue position, or observed liquidity. The minimum notional is caller-declared and is
not inferred from an exchange or market. An omitted minimum is recorded as not configured.
These controls make the simulation contract explicit; they do not establish realistic
fills or profitability.

## Parameter selection

1. Every parameter-grid candidate runs on the training window only, through the real
   `runBacktest()`.
2. A candidate is eligible only if its training closed-trade count is `>= minimumTrades`.
3. `RETURN_OVER_DRAWDOWN` score: `totalReturn / abs(maxDrawdown)`, except when
   `maxDrawdown === 0`, in which case the score is `totalReturn` directly (this avoids
   the division-by-zero policy gap the work order flagged; it never produces `NaN` or
   `Infinity`).
4. If a validation window is configured, the top 3 training-ranked eligible candidates
   are re-evaluated on the validation window and the best validation score wins; a fixed,
   documented tie-break order (lower max drawdown, higher profit factor, lower turnover,
   longer `longWindow`, ascending `shortWindow`, ascending `longWindow`) resolves ties in
   every case.
5. Test data is never used in selection. The selected candidate is applied to the test
   window exactly once.
6. If validation is not configured, selection uses training score alone; this raises
   overfitting risk and is exactly why the aggregate degradation section exists.

## Benchmarks

Every window's test result is compared against `CASH` (always flat), `BUY_AND_HOLD`
(compounded from the real per-window benchmark field the Backtest Engine already
computes, with entry and final-liquidation fees, half-spread, and slippage on each
side), and `FIXED_PARAMETER_5_20` (the production default 5/20 re-run, unselected,
on the exact same test windows). All three share the identical dataset, cost
assumptions, and window boundaries as the Walk-Forward-selected run.

## Aggregate Out-of-Sample metrics

Out-of-Sample compounding uses an equity multiplier, `∏(1 + windowReturn)`, never a
plain sum. Aggregate max drawdown is computed from a single sequential equity curve
built by rescaling each window's own equity curve onto a running base (never averaging
independent per-window drawdowns). Parameter stability records the most-selected
parameter, switch count, unique-parameter count, and longest consecutive repeat.
Degradation is recorded per window as absolute return deltas (training→validation,
validation→test, training→test), plus two overfitting-adjacent counts: how often a
positive training return was followed by a negative test return, and how often the
validation and test directions disagreed.

The risk-metric contract uses one net, mark-to-market total return per fixed-length,
non-overlapping PASS test window. Sharpe is the arithmetic mean divided by the sample
standard deviation of those window returns; Sortino uses a zero per-window target and
downside deviation over all PASS windows. Both are unannualized with a zero risk-free
return, so comparisons require the same test-window length and candle interval. A
95% mean-return interval uses a Newey-West/Bartlett HAC estimator with bandwidth
`floor(4 * (n/100)^(2/9))`; it is unavailable below eight test windows or when the
estimated long-run variance is non-positive. The interval is descriptive evidence,
not a selection or promotion gate. MDE, power, and futility decisions are
`UNAVAILABLE` unless a preregistration justifies both time-series and cross-market
dependence; this evaluator does not infer those assumptions or emit those decisions.

`aggregateMaxDrawdown` is the peak-to-trough fraction of the running peak on a single
equity curve made by rebasing each PASS test-window curve onto the prior window's
ending marked equity. Open positions remain marked to market in each window. The
independent verifier recomputes this drawdown and the risk-metric arithmetic from the
recorded PASS-window summaries and curves; it does not rerun BacktestEngine or rebuild
fills from raw trades.

### Predeclared regime split

An optional `regimeSplit.classifierConfig` reuses the existing trailing OHLCV market
regime classifier. For each window, regime attribution is taken at the last scored
close strictly before that window's test segment: `validationEndIndex` when validation
is configured, otherwise `trainingEndIndex`. The classifier receives only the candle
prefix through that index; the independently implemented verifier derives trend,
realized volatility, and volume-ratio liquidity from the same prefix and checks the
reported timestamp is no later than the test start. The configuration hash and fixed
policy id are included in the window-plan hash. A required split without a valid
configuration fails closed.

Regime groups include `UNKNOWN` dimensions rather than dropping them. Liquidity is a
volume-ratio proxy, not observed order-book depth. Regime summaries are descriptive
only and do not select a strategy or imply regime-specific profitability.

The future-mutation check follows the failure-detection pattern in Freqtrade's
[Lookahead Analysis](https://www.freqtrade.io/en/stable/lookahead-analysis/) and
[Recursive Analysis](https://www.freqtrade.io/en/stable/recursive-analysis/): a synthetic
test changes candles from the test boundary onward and requires that pre-test regime
context to remain identical. The walk-forward verifier also re-derives the label from
the allowed prefix instead of trusting the runner's stored label. No Freqtrade code or
runtime dependency is imported.

### Evaluation look accounting

The result records a conservative upper bound over planned windows: every parameter
candidate in training, up to the top three eligible candidates in validation, one
selected candidate test run, and one fixed 5/20 benchmark run per window. The verifier
recomputes the declared upper bound and observed run counts from the request and result.
This records model backtest runs; cash and buy-and-hold are reference baselines, not
searched parameter candidates. The search-adjustment record includes a one-sided exact
sign-test statistic and a caller-selected-snapshot Bonferroni threshold per declared candidate;
this is exploratory and does not establish lifetime family-wise accounting.
That statistic is conditional on independent OOS window signs, an assumption that is
not verified here; any would-be statistical signal is therefore blocked. A circular
moving-block bootstrap reports a maximum tail fraction across predeclared block lengths
as a noninferential sensitivity diagnostic only. Its short-sample and local-stationarity
limitations mean it does not validate the sign-test assumption or provide a confirmatory
p-value. The evaluator also reports CSCV PBO as descriptive evidence. All results remain
exploration-only and cannot nominate a statistical pass.

When the block-bootstrap sensitivity marks a candidate return series
`NOT_ESTIMABLE_DEGENERATE_SERIES`, that candidate's sign-test p-value is also null and
its candidate status is not estimable. This prevents a constant-positive series from
showing a numeric p-value or a below-threshold flag.

## Hash-chained result ledger

Persisted runs through `scripts/run-walk-forward.js` and
`scripts/run-parameter-robustness.js` require the existing Alpha Lab
`trial-controls` ledger, an explicit UTC record time, and the current externally
retained `{ trials, tip }` anchor. Both preflight and the locked append reject a
stale anchor. After request and grid validation, each CLI first appends an
immutable `LOOK_RESERVATION` row binding the request hash, candidate-grid hash,
experiment kind, and request-derived look count. This happens before the first
backtest. A crash or later append failure therefore leaves the reserved family
count visible to cumulative alpha spending; the reservation is conservative and
is never released. A completed run appends a `RUN_RESULT` row that references
the reservation and binds the result, verifier output, dataset, and window plan
by SHA-256. Invalid requests still receive an `UNRESERVED_RESULT` record with a
zero counted look budget. Every row uses `kept: false` because these results are
exploration-only and cannot promote a strategy.

The family-wise candidate count is derived from the request's declared parameter grid
or candidate neighborhood; a result-reported count is retained only as an audit field
and never controls subsequent alpha-spending ordinals. Legacy rows without the request-derived source marker are handled
conservatively: rows with an explicitly non-PASS result or verification status stop
cumulative accounting pending reconciliation; rows missing either status use
declaredLookCount; rows with both statuses PASS retain the recorded family-wise count
(or declaredLookCount if that field is absent), because those rows were independently
verified. For Walk-Forward, declaredLookCount may overcount model evaluations as
candidate looks. The search-adjustment output labels a prior count as
CALLER_SELECTED_HASH_CHAIN_CONSISTENT_SNAPSHOT only when the caller passes an opaque context
returned by countVerifiedFamilywiseLooks() after that function validates the
caller-supplied ledger path and { trials, tip } anchor. This proves that the
selected file is internally hash-chain consistent and matched the selected anchor
at verification time. It does not authenticate a canonical ledger identity, the
operator's complete search history, or that the CLI was the only caller. Therefore
the prior count and its look ordinals are scoped to that caller-selected snapshot;
they do not establish lifetime family-wise accounting across all searches. The
output source label states this limit, and statistical signals remain blocked.
Direct library calls without the opaque context identify the count as
CALLER_SUPPLIED_PRIOR_LOOK_COUNT. A trusted canonical identity and initial
anchor require a separate governed contract; none is inferred here.

The CLIs append the reservation and completed result to the ledger before writing
the result file. If reservation append fails, no search runs. If writing the
result file fails after a successful append, the reservation and result remain in
the ledger and the CLI exits non-zero. If the process stops during search, the
reservation remains without a result row and is still counted. The external
anchor detects removal or replacement relative to the supplied checkpoint; the
caller-supplied time is not trusted-clock evidence. For Walk-Forward rows, the ledger binds the conservative declared evaluation upper bound and observed model-run count; Parameter Robustness rows retain declared candidate count. Candidate order and cumulative alpha spending are recorded, but a confirmatory family-wise claim remains unavailable because the sign-test independence assumption is unverified, pre-ledger search history is not censused, and the block-bootstrap output is descriptive only. Connection to DSR/PBO evidence remains incomplete.


## Determinism and hashing

`PaperBroker` order IDs are derived from the candle's own timestamp
(`new Date(point.timestamp)`), not wall-clock time, so the whole pipeline is
deterministic given a fixed candle array and request. `scripts/lib/canonical-hash.js`
provides a shared canonical-JSON + SHA-256 helper (a serialization utility only); the
runner records `requestSha256`, `datasetContentSha256`, `windowPlanSha256`,
`candidateGridSha256`, `aggregateResultSha256`, and a per-window training/validation/test
result hash.

## Independent verification

`scripts/lib/walk-forward-verifier.js` never calls the runner's window-plan, aggregate,
or selection functions. It re-derives window boundaries from the raw request with its
own loop, recomputes OOS compounding and benchmark parity from each window's recorded
test return, confirms every selected parameter is a genuine member of the declared grid,
confirms no eligible candidate scored higher than the one selected (when no validation
window was used), and recomputes every hash from the result's own recorded fields.
Both Walk-Forward and Parameter Robustness verifier results expose
`verificationScope: "RECORDED_SUMMARIES_ONLY; DOES_NOT_RERUN_BACKTEST"`: they check
recorded summaries and internal consistency, not raw-candle backtest or fill replay.

## Known limitations (do not overstate results)

- Walk-Forward validation does not eliminate overfitting; a favorable result is a
  screening signal, not proof.
- The parameter grid itself is a researcher choice; a different grid can produce a
  different "most robust" parameter.
- Optional pre-test regime reporting is descriptive and depends on the declared trailing OHLCV classifier configuration; it does not select strategies or establish regime-specific profitability.
- Dataset quality PASS does not imply the dataset is representative of future markets.
- The reused Backtest Engine applies configured `spreadBps`/`slippageBps` constants and
  optional caller-declared minimum-notional/maximum-fill-ratio constraints, but does not
  model queue position, order-book depth, or observed liquidity. Its fixed
  next-observation close price and deterministic fill cap are simplified proxies.
- This is not Live Trading evidence, not a profitability claim, and not a production
  parameter change; the SMA production default remains untouched.
