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

- **Same-candle fill, not next-candle.** `runBacktest()` generates a signal from prices
  up to and including the current closed candle, then fills at that same candle's close
  price adjusted by spread/slippage. This is a real, deterministic, cost-adjusted
  execution convention, but it is not literally "next-candle open" execution. Because of
  this, `execution.latencyCandles` is accepted only as `0` and rejected otherwise --
  never silently ignored.
- **Single dataset hash.** `dataset.datasetContentSha256` is the only dataset integrity
  hash. There is no separate "source" vs. "normalized" hash pair.
- **Rolling windows only.** Anchored (expanding) windows are out of scope, matching the
  work order's own "초기 구현은 rolling window 하나만 지원" guidance.
- **One selection metric.** Only `RETURN_OVER_DRAWDOWN` is implemented.

## Window definitions

Every window is `[training][validation?][test]`, in strictly increasing candle index
order, moving forward by `stepCandles` each iteration. `stepCandles` must be `>=
testCandles` (test windows across iterations must never overlap). An incomplete final
test window is excluded, never padded, and never selected after seeing partial data.
Training, validation, and test never overlap by construction; the independent verifier
re-derives every boundary from scratch and checks this directly.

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

Non-Gauntlet requests compare each window against `CASH`, primary-market `BUY_AND_HOLD`,
and `FIXED_PARAMETER_5_20`. The Gauntlet does not add the uncorrected fixed-parameter
look; it compares against `CASH`, `BUY_AND_HOLD`, and `equalWeightBasket`.

### Gauntlet equal-weight market panel

A Gauntlet request may declare additional markets as `marketPanels`, each with a
`market` and its own `candles` array. The existing top-level `market` and `candles` are
the primary member. `marketPanels` must contain 1–11 additional, uniquely named markets
in ascending lexical order (12 markets maximum including the primary). Every panel must
have the same candle count, interval, and exact evaluated `openTime`/`closeTime` sequence
as the primary market. Any missing, invalid, or misaligned candle rejects the whole
request before a candidate run; no market is substituted and no data is fetched.

The candidate is evaluated independently on every declared market using equal initial
cash shares (`execution.initialCash / marketCount`) and the same strategy parameters,
fees, spread, slippage, order quantity, and market-level risk policy. Each subaccount
starts once and is never rebalanced or transferred. The quote-currency
`maxRealizedLoss` ceiling is divided evenly across subaccounts so the sum of the
per-market ceilings does not exceed the request's portfolio ceiling; per-order and
per-market position limits remain the supplied values.

`equalWeightBasket` buys and holds each declared market at the first test observation,
with the same equal cash split and configured entry fee/spread/slippage, then marks each
holding at the last test observation. It makes no interim trades or rebalances. The
candidate's basket return is calculated from synchronized per-market equity curves,
summed at every common timestamp. For multi-market requests, the paired
`BUY_AND_HOLD`/`equalWeightBasket` baseline is this same declared-market basket; the
primary-market-only buy-and-hold return is reported separately as diagnostic metadata
and is not used as a portfolio comparator. Single-market requests retain the prior
behavior and continue to report `SINGLE_MARKET_ONLY` as an evaluator blocker.

Only each market's evaluated prefix is validated and hashed. A malformed reserve or a
market panel whose length does not match the primary series is rejected before candle
fields are read or rows are cloned into the worker. For valid Gauntlet requests, the
reserved terminal OOS tail is used only through array lengths and the reserve boundary;
its candle fields are not read. Market hashes are included in the request and dataset
identity. The request and dataset hashes bind the evaluated prefixes, reserve count, and
boundary, but do not bind the reserved tail's identity or contents. A later terminal
audit must bind that tail separately; these hashes are not evidence about OOS values.
The CLI reads and parses the complete request JSON in its parent process before the
worker sanitizes the reserved tail. Therefore, the CLI is not a sealed-data boundary:
callers must not put protected or sealed OOS values in a request file. Worker-side
sanitization prevents the evaluator from receiving those values; it does not undo the
CLI process having parsed them. The separate terminal-readiness helper checks metadata
only, always reports `executionAuthorized: false` and `holdoutRead: false`, and does not
authenticate a custodian or enforce durable single-use claims. No terminal holdout
evaluation is authorized or performed by this candidate.
Candidate/look counts remain per strategy parameter and fold; the result also records
the number of underlying market-level backtest executions.

The declared-look correction in this candidate is scoped to one request. Its
`declaredLookCount` covers the candidate family declared in that request; the run and
trial ledgers do not reconcile counts across requests or establish a programme-wide
family. A new request ID does not make previously explored alternatives disappear. Do
not interpret this correction as cumulative alpha-budget enforcement. Until a separately
verified lifetime ledger is integrated and enforced, the evaluator remains
`P1_CORE_INCOMPLETE` and every candidate remains `NOT_ELIGIBLE`.

Net-R summaries include a `status`. `netRMultiple` may be numeric when status is
`INSUFFICIENT_SAMPLE`; that number is descriptive only. Consumers must require
`status === "AVAILABLE"` and `sampleFloorSatisfied === true` before treating a Net-R
value as usable. `UNAVAILABLE` results carry a null value and an explicit reason.

### Gauntlet resource limits

The Gauntlet CLI runs its evaluator and independent verifier in a Node worker. Fixed
code-owned limits are: 16 MiB request JSON, 24 MiB serialized result, 50,000 evaluated
candles per market, 100,000,000 estimated work units, five minutes wall time, four
minutes aggregate process CPU, 256 MiB V8 old-generation heap, and 32 MiB V8
young-generation heap. Request fields cannot increase these caps. Requests over the
deterministic candle/work ceilings fail before any candidate execution. A worker limit
failure writes a FAIL / NOT_ELIGIBLE result and a hash-chained run-level failure event.
Each candidate trial is acknowledged only after the parent has durably appended it to
the existing ledger.

The CPU watchdog uses `process.cpuUsage()` in the parent process. Its counter is
process-wide and includes the parent, worker threads, and runtime/GC helper activity;
it is not a worker-only CPU measurement. A CPU limit can therefore end a heap-stress
fixture before V8 emits a heap-exhaustion error. Either outcome still fails the run
closed; a CPU-time observation does not prove that the V8 heap limit fired.

Each append re-reads and re-hashes the bounded ledger and verifies its checkpoint more
than once. The 32 MiB ledger ceiling limits the input size, but deterministic work-unit
estimates do not include this repeated ledger I/O/hash cost; aggregate process CPU still
covers it. A process crash can leave a `.lock` file or a ledger/checkpoint mismatch.
Both cases intentionally block later appends. Recovery is manual: first establish that
no writer is active, preserve copies of the ledger, checkpoint, and lock, and verify
the pair read-only. Do not delete a lock while a writer may be active, truncate a ledger,
or synthesize a checkpoint. If the pair does not verify, leave the append path blocked
and obtain owner-controlled recovery. No automatic recovery is provided.

The result CLIs write to a unique sibling temporary file, sync its complete contents,
and publish it with an atomic hard link. The destination is never opened for partial
writing and an existing destination is never replaced (`EEXIST`). The temporary name
is removed after publication and on pre-publication failure. On POSIX filesystems that
support directory sync, the parent directory is synced after publication; Windows and
filesystems without that support retain atomic no-overwrite publication but cannot
claim directory-entry crash durability. If hard-link publication is unsupported, the
operation fails closed instead of falling back to a partial write or replace.
If a real directory-sync I/O error occurs after the hard link is created, the CLI
reports failure even though a complete result may already exist; inspect that result
before retrying rather than assuming a nonzero exit means no output was published.

The work estimate covers every candidate run in training and outer-test folds, the
three-candidate validation shortlist, and the declared bootstrap passes. It is a
deterministic preflight bound, while the worker wall/CPU/heap controls bound the actual
CLI execution. Main-thread programmatic calls to `runWalkForwardRequest`
are not isolated and retain an explicit compute-budget blocker. Node worker heap limits
do not cap total process RSS, so `PROCESS_RSS_LIMIT_NOT_ENFORCED` remains visible and
the P1 evaluator cannot be called fully resource-isolated.

For Gauntlet parameter grids, `featureLookbackCandles` must cover the maximum candidate
`longWindow`. An under-declared value rejects the request before candidate evaluation;
the runner does not silently enlarge the declared lookback, purge, or embargo.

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

## Known limitations (do not overstate results)

- Walk-Forward validation does not eliminate overfitting; a favorable result is a
  screening signal, not proof.
- The parameter grid itself is a researcher choice; a different grid can produce a
  different "most robust" parameter.
- No market-regime segmentation is performed here (that is a separate, later study).
- Dataset quality PASS does not imply the dataset is representative of future markets.
- The reused Backtest Engine has no spread/market-impact/partial-fill model beyond the
  configured `spreadBps`/`slippageBps` constants.
- This is not Live Trading evidence, not a profitability claim, and not a production
  parameter change; the SMA production default remains untouched.
