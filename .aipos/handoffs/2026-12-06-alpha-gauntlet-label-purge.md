# Alpha Gauntlet label horizon purge handoff

## Result

Partial P1 progress in the existing evaluator. Draft PR #3456 is open at exact head `60edceb6e92f395e68dd2e6e962f288b7fc728f4`; implementation head `861764f3dd8bee897a7b2f91d007caad94ac0b45` and its filename-key repair both have passing exact-head checks. The repair was documentation/state-only. Local validation passed 83/83 synthetic Walk-Forward tests, 18/18 Portfolio Risk tests, TypeScript, preflight, scoped ESLint, and the state-directory check. Independent review and remaining P1 statistics/multi-market work are pending. No net-profit improvement is claimed.

## Change

- Supports caller-declared `labelHorizonCandles` and a separately recorded `embargoCandles`, while retaining the legacy `boundaryGapCandles` compatibility path.
- Strict requests can require a positive horizon. The runner separates adjacent test windows by the test length plus label horizon and embargo.
- The independent verifier reconstructs the windows and checks label/embargo separation and exploration-only classification.
- Every result is marked `EXPLORATION_ONLY` and `promotionEligible: false`.
- The buy-and-hold baseline charges adverse buy and final sell execution prices, plus entry and exit fees.
- Updated `docs/research/walk-forward-contract.md` and synthetic regression coverage.

## Verification

- `pnpm exec tsc -p tsconfig.json`: PASS.
- `node -r ./tests/register-dist.cjs --test tests/walk-forward-*.test.js tests/research-walk-forward-windows.test.js`: 86/86 PASS on synthetic fixtures.
- Scoped ESLint on changed JavaScript/test files: PASS.
- `pnpm run preflight`: PASS (runtime, repository portability, platform-independent tests, Android contract, 819 work-order status records, strict YAML validation).
- `git diff --check`: PASS.
- Buy-and-hold flat-price round-trip regression reproduced the missing liquidation costs before the fix and passes after it; the backtest engine file passes 7/7 and analytics file 5/5.
- Full validation reached `architecture:truth` and stopped because this shallow local checkout lacks historical base `f875980` even though GitHub compare confirms it is an ancestor of `main@22f1efb`; no state or validator bypass was made.
- No market, sealed, or outcome data accessed; no external model or market data downloaded.

## Limits and remaining P1 work

The label horizon remains caller-supplied: this evaluator does not derive or prove the bound from a label definition. The common evaluator is not complete. Untouched holdout reservation, realistic cost/fill constraints, baseline parity, required metric set and confidence intervals, predeclared regime splits, family-wise/data-snooping control, and append-only hash-chained results still need work. No performance improvement or profitable strategy is claimed. The reused engine executes at the next observation close; it still does not model queue position, order-book depth, minimum-notional constraints, or partial fills.

## Next permitted action

Verify CI against the current exact head of the existing Draft PR #3456. Keep the PR Draft and obtain non-author review. Continue only the remaining P1 controls under the active work order; MAPIE/model comparisons stay blocked until the evaluator and independent gates are ready.

## Safety

PAPER_ONLY; `liveAuthority=NONE`; `productionMutationAllowed=false`; `aiAuthority=ZERO_AUTHORITY`; FAIL_CLOSED. No orders, transfers, risk-limit changes, merge, or deployment.

## Publication checkpoint update

The implementation and handoff were pushed to the existing Draft PR with a guarded fast-forward from the previously observed remote head. The PR body now records the new scope and limitations. The first workflow/status lookup for the published checkpoint returned no CI runs yet, so exact-head CI is still pending. Check the current PR head before relying on any result.

## Exact-head CI checkpoint

PR #3456 remained open and Draft at exact head `475be5d17fbcff04fa5cec47b0e75c37f5b31194` on base `22f1efbb740fc55e5270dac43a5e64f5e6aa8dc4`. GitHub checks passed: CI run 47624925792, PAPER public-market E2E 47624925790, Restricted LIVE Activation Rehearsal 47624925915, Capability Surface Guard 47624925809, Transport Credential Readiness 47624925827, and Read-only Broker Credential Integration 47624925814. This is repository CI evidence only; it is not evidence of strategy performance or production deployment. Independent non-author review is still required. The remaining evaluator work listed above is not complete.

## Fill-contract correction awaiting publication

A source/test cross-check found the runner header and contract had incorrectly described same-candle fills. The reused `BacktestEngine` actually forms a signal from completed observation `t`, then attempts execution at the next observation close (`t+1`). Its `BacktestPoint` input has close prices only; there is no next-open, queue-position, order-book-depth, minimum-notional, or partial-fill model. The runner contract, request-validation error, and handoff were corrected without changing execution logic. Local validation: TypeScript PASS; `tests/backtest-engine.test.js` and `tests/walk-forward-request.test.js` PASS; scoped ESLint and `git diff --check` PASS. The follow-up was published to Draft PR #3456 at `dca7a9e75b182128f8cb600d80439b4a977aea58`; exact-head CI, PAPER E2E, and all safety companion workflows passed. The PR remains Draft and independent non-author review is pending. The previous remote PR head `475be5d17fbcff04fa5cec47b0e75c37f5b31194` had passed CI, PAPER E2E, and safety companion checks as recorded above.


Next permitted step: obtain the independent review and continue the remaining P1 requirements under the same work order. Do not claim performance improvement; MAPIE/model comparisons remain blocked until the common evaluator and separate gates are complete.

## Minimum cost floor checkpoint

The local follow-up is committed as `e1547dcd7cd90d21a7dbb839ebe00903c75d3648` on the existing Alpha Gauntlet branch. It requires a minimum modeled execution cost of 15 bps per side across walk-forward requests and every parameter-robustness condition. The recorded basis is fee + half the full quoted spread + slippage. Results include the component breakdown and hash; independent verifiers recompute the basis from the request and reject under-floor inputs even when the runner returns a request-level failure. The canonical synthetic real-market request now starts at 15 bps per side.

Verification on synthetic fixtures: TypeScript PASS; Alpha Gauntlet regression suite 139/139 PASS, including the research-only boundary guard; scoped ESLint 0 errors and 5 pre-existing warnings; `git diff --check` PASS. `pnpm run preflight` PASS (runtime, repository portability, platform-independent tests, Android release contract, 819 work-order records, strict YAML 913 files). No market, sealed, or outcome data was accessed. This does not add minimum-order, queue-position, liquidity, or partial-fill handling and is not a profitability result.

The cost-floor tree was published to the existing Draft PR #3456 as `53c6200e0a1c7631b8725a35f35da9dc8e9708a4`, parented to the rechecked remote head `dca7a9e75b182128f8cb600d80439b4a977aea58`. GitHub's tree SHA exactly matches the validated local tree (`e2e96d41612c62c8d0be047af555d7596430b396`). Main remains `22f1efbb740fc55e5270dac43a5e64f5e6aa8dc4`; the PR remains Draft. Exact-head workflows are 6/6 PASS at 53c6200e0a1c7631b8725a35f35da9dc8e9708a4: CI 47633923458; PAPER public-market evidence 47633923481; Restricted LIVE Activation Rehearsal 47633923504; Capability Surface Guard 47633923324; Transport Credential Readiness 47633923451; and Read-only Broker Credential Integration 47633923503. Independent non-author review remains pending. The ordinary `git push` path was unavailable because the workspace proxy refused the connection; the guarded GitHub ref update succeeded without changing main.

## Buy-and-hold liquidation-cost correction

A subsequent inspection of the required cost-net baselines found `computeBenchmarkReturn()` charged buy-side costs but valued the final benchmark holdings at the raw close, omitting sell-side spread/slippage and the exit fee. Added a flat-price synthetic hand-calculated regression; it failed against the prior implementation and passed after the fix. The benchmark now uses the adverse sell execution price and subtracts the sell fee at the final observation. Source commit: `c552a23c25a261779dec0a2b5c00406564a18109`.

Verification: TypeScript PASS; `tests/backtest-engine.test.js` 7/7; `tests/backtest-analytics.test.js` 5/5; the work-order's dist-loaded test command 2 files PASS; `git diff --check` PASS; repository preflight PASS (914 YAML files; child-process permission required sandbox review). No real market, sealed, or outcome data accessed. This fixes benchmark cost accounting only and is not a net-profit improvement result. The change is local; publish to the existing Draft PR #3456 from the newly rechecked remote head, then verify exact-head workflows. Keep Draft and require independent review. Remaining P1 controls still include minimum-order/partial-fill constraints, untouched holdout, complete metrics, regime reporting, multiple-testing/data-snooping controls, and an append-only result ledger.

## Exact-head benchmark follow-up

The benchmark correction was published to Draft PR #3456 at `92b201e9b4db0ea248182bcd8d951c269986bcdf`, parented to `9deaec81269f52ad672057d28af320c52eab5689`. Actual PAPER evidence and the four restricted companion workflows passed. CI run `47639712594` failed only in `coverage-core-2`: the existing parameter-robustness warm-up fixture still expected entry-only benchmark costs. Updated that fixture to use the hand-calculated round-trip expectation, `((1 - 0.004) * (1 - 0.01)) / ((1 + 0.004) * (1 + 0.01)) - 1`. The failure reproduced locally before this test-only correction; direct and prescribed dist-loaded runs and `pnpm run preflight` now pass, as does `git diff --check`. The corrected fixture and evidence were published in guarded follow-up commit `4ea8a2694c0a2e18ed3bce8933447065847016e9`, parented to `92b201e9b4db0ea248182bcd8d951c269986bcdf`. Exact-head workflows for the repair are now pending. The PR remains Draft; independent review remains pending. This is benchmark accounting accuracy, not measured strategy profitability.

## Untouched OOS tail reservation

Added an opt-in `windows.untouchedOosTailCandles` contract to the existing Walk-Forward runner. When declared, the runner builds the backtest point array from only the prefix before the final N candles and stops constructing all windows at that boundary. `requireUntouchedOosTail: true` requires a positive reserve. The full request remains included in provenance hashing; the reserved tail has no candidate-selection, backtest, or outcome metrics. The independent verifier reconstructs the prefix boundary, checks every test endpoint, validates the reserve metadata and window-plan hash, and fails if a result crosses into the reserved range.

Synthetic verification changes the OHLC values for every reserved candle while keeping the prefix unchanged; the dataset hash changes as expected, but selections, windows, and aggregate metrics remain identical. The dist-loaded request, verifier, windowing, and aggregate tests pass (4 files), and `git diff --check` passes. No real or sealed market data was used. This does not release or score the reserved tail and is not profitability evidence. Equal-weight baseline, minimum-order/partial-fill handling, regime splits, complete confidence intervals, multiplicity/data-snooping controls, and append-only ledger are still outstanding for P1.

## Gap alias and prior-history warm-up reconciliation

The concurrent exact-head PR follow-ups at `f06143572ef615b56af0e36b9365f07a0a09f38e` and `7d3e596f99500cf9927b0df7deb7d03cc45104de` repaired legacy `boundaryGapCandles` enforcement and then restricted warm-up to avoid purge/embargo gaps. Training uses no external warm-up; validation uses scored training points; test and fixed-parameter test use scored training plus validation points. The existing BacktestEngine warm-up path initializes strategy state before scored points; it does not create broker, order, cost, benchmark, or PnL state. The combined tree records the policy and includes it in the independently checked window-plan hash. Because the reserved final OOS tail is removed before points are built, it cannot enter warm-up history.

Exact-head CI run `47642739536` for `f06143572ef615b56af0e36b9365f07a0a09f38e` failed in three coverage builds and the validator build. The 7d3e follow-up excluded gap candles from warm-up; at its last check, CI run `47643751467` and PAPER run `47643751435` were still in progress and the four companion workflows had passed. Our combined tree also fixes the boundary fixture step, checks warm-up gap exclusion, reserves the final tail, and hashes the fixed warm-up policy. The five synthetic walk-forward test files, TypeScript compile, scoped ESLint, repository preflight (916 strict YAML files), and `git diff --check` pass locally. The combined tree is pending publication and new exact-head CI; prior-head receipts do not validate it. No market, sealed, or outcome data was accessed. No profitability improvement is claimed.

## Selection-isolation fixture follow-up

The next exact-head CI run `47643751467` at `7d3e596f99500cf9927b0df7deb7d03cc45104de` exposed an outdated mutation range in `tests/walk-forward-selection.test.js`. Its first fold is 150 training candles, 30 validation candles, and 60 test candles, so the actual first test interval is `[180, 240)`; the old `[120, 180)` range overlapped training and validation. Updated the synthetic fixture to mutate only the actual first test interval. No evaluator behavior changed in this fixture correction. The compiled walk-forward selection test passes locally; exact-head CI and PAPER evidence for the combined tree remain pending, and the PR stays Draft.

## Per-window trading metric reporting follow-up (2026-12-06)

Verified parent: `c65dd7400c37cdbe14869d0d250be3ec99e06a42`, whose six exact-head workflows passed (CI 47645099770; Actual PAPER 47645099761; Activation 47645099780; Transport 47645099776; Capability 47645099917; Broker 47645099775). This follow-up exposes existing BacktestEngine closed-trade results and execution diagnostics per training, validation, and test summary, and pools test values over PASS windows: closed-trade outcomes/rates, net expectancy/profit factor, average win/loss and payoff ratio, gross/net matched-trade PnL, fees/spread/slippage, turnover, exposure, fills, and rejections. It adds reporting and consistency checks only; strategy selection, execution, costs, and risk are unchanged.

Interpretation is explicit: `totalReturn` remains final-equity mark-to-market and can include an open position; `closedTradeNetProfit` covers matched closed trades only, so those values need not agree. Turnover is the engine's per-window turnover value, not an independently normalized portfolio statistic. The verifier checks summary arithmetic and rebuilds pooled values from recorded per-window summaries; it does not rerun BacktestEngine or recompute fills from raw trades/candles. No Sharpe/Sortino, R-multiple, annualization, confidence interval, regime rule, or profitability claim is inferred. Equal-weight baseline parity, realistic minimum-order/partial-fill constraints, family-wise/data-snooping control, and an append-only trial ledger remain incomplete.

Local validation: JavaScript syntax checks passed for the runner, verifier, and two modified test files; the synthetic windowing suite passed 14/14. The dist-loaded selection suite could not load because this isolated validation snapshot has no compiled `dist/apps/desktop/src/cloud/researchDataset.js`; this is an environment limitation, not a passing result. The focused aggregate/verifier tests require the same compiled modules. New exact-head checks for this candidate are pending publication. Only synthetic fixtures were used; no market, sealed, or outcome data was accessed. Keep PR #3456 Draft and independent review pending.

## Exact-head metric-reporting CI diagnosis (2026-12-06)

The reporting follow-up was published as `75ea531c0e54b7625015a60a713bc9167c9e1117`. Exact-head run `47648324945` failed in the CI build stage; the four restricted companion workflows passed and Actual PAPER run `47648324949` passed. The build log shows the new aggregate metric test file passed 9/9 in the changed-test gate. The later `tests/walk-forward-determinism.test.js` CLI wrapper tests failed because their child process exited 1; the assertion only included stderr, so the command's stdout and written verification errors were not surfaced. Root cause is not yet established. No artifact was opened. The next test-only diagnostic change includes stderr/stdout and any generated result/verifier errors in assertion output so an exact-head rerun can identify the failing condition. Keep Draft; do not claim the candidate is validated or profitable. Only synthetic input was involved.

## Profit-factor verification correction (2026-12-06)

CI run `47649428445` on `c1cfc07ff4cb8e4de472457d435171826813c199` surfaced a specific reporting contract omission: the verifier required per-window `tradeMetrics.profitFactor`, but the summary omitted that field while retaining only the legacy top-level `summary.profitFactor`. The command output confirmed `result.status=PASS` and verifier failures limited to this missing field across training, validation, and test summaries. Added the existing BacktestEngine profit factor to the per-window trade metrics and a synthetic assertion that ties it to net wins/net losses. No strategy, execution, cost, risk, or authority behavior changes. Exact-head CI for this correction is pending; keep Draft and do not claim a profitability improvement.

## Minimum-notional and partial-fill contract

This follow-up resolves the minimum-order and partial-fill gap listed in earlier P1 status notes. It remains a deterministic research fill constraint, not observed liquidity or profitability evidence.

This P1 slice reuses the existing `PaperBroker` in both Walk-Forward and Parameter Robustness. `execution.riskPolicy.minOrderNotional` now reaches PaperBroker, where the threshold is checked against the actual capped fill notional. A request may also declare `execution.fillModel.maxFillRatio`; BacktestEngine records a smaller fill as `PARTIALLY_FILLED` with its `cancelledRemainderQuantity`, and does not queue or retry that remainder. The same declared limit is passed to all BASE, MODERATE, and SEVERE parameter-robustness cost runs. Only `maxFillRatio` is accepted in this close-only contract so spread and slippage remain charged once through the existing cost inputs. Both runners record and hash the exact fill contract; their independent verifiers rebuild it from the raw request and check fill/cost summary invariants.

Verification on synthetic fixtures: 17/17 walk-forward/backtest/parameter-robustness suite files, 3/3 supplemental PaperBroker/analytics/research-boundary suites, and 8/8 determinism/CLI cases pass. TypeScript and repository preflight pass; scoped ESLint has zero errors with two pre-existing unused-variable warnings. The new state YAML was parsed separately. The contract explicitly says the fill ratio is a declared deterministic cap, not measured volume, liquidity, or queue position; the minimum notional is caller-supplied, not hardcoded. This is not observed fill realism or evidence of net-profit improvement. Exact-head CI and independent review are pending. Draft PR #3456 stays open and in Draft. P1 remains incomplete: equal-weight basket, full metric set/intervals, regime splits, multiple-testing controls, and append-only result ledger remain outstanding. No market, sealed, or blind-window data was accessed.

## Combined fill and metric integration

The Draft PR head advanced from `c65dd7400c37cdbe14869d0d250be3ec99e06a42` to `75ea531c0e54b7625015a60a713bc9167c9e1117`, then to `c1cfc07ff4cb8e4de472457d435171826813c199` with a test-only CLI diagnostic, and to `37751d4568b465b253fa399d62b0a8f4975b033d` with the per-window profit-factor correction. Preserved those changes and built the fill follow-up on top of `37751d4568b465b253fa399d62b0a8f4975b033d`. The c1cfc CI diagnosis identified a missing per-window `tradeMetrics.profitFactor`; the `37751d` head already adds the existing BacktestEngine definition and a synthetic assertion. This successor preserves that correction, representing no net losing closed trades as `null`.

Merged-tree validation: TypeScript PASS; 21/21 Alpha Gauntlet/backtest/Parameter Robustness/Walk-Forward suites PASS; determinism/CLI suites 8/8 PASS; repository preflight PASS (819 work-order status records; 917 strict AIPOS YAML files); diff and JavaScript syntax checks PASS. Synthetic data only. No market, sealed, or blind-window outcome data accessed. The code-bearing implementation head 185539d30721a4fdd0bb229f7f13301d58985e29 passed all six exact-head workflows (CI 47650807565; Actual PAPER 47650807646; Activation 47650807556; Transport 47650807677; Capability 47650807625; Broker 47650807549). The later follow-up 8768920171d0765192d5e7241743503875d99ff1 extends per-window and pooled trade metrics with partialFillCount and cancelledRemainderQuantity, and independently checks them against fill counts and top-level outcomes. Synthetic local validation on the follow-up passes 21/21 focused suites and 8/8 determinism/CLI cases; exact-head CI for that follow-up is pending. Independent review remains pending and PR #3456 remains Draft. No profitability improvement is claimed. P1 still needs equal-weight baseline parity, Sharpe/Sortino and dependence-aware OOS intervals, regime splits, family-wise/data-snooping control, and an append-only result ledger.

## Window-level Sharpe, Sortino, HAC interval, and MDD contract (2026-12-06)

The existing Alpha Gauntlet runner now reports Sharpe and Sortino over PASS fixed-length OOS test-window net mark-to-market returns. Both are explicitly unannualized, use a zero per-window risk-free return, and are valid for comparison only when the test length and candle interval match. A 95% Newey-West/Bartlett interval for mean test-window return reports its method, bandwidth, sample count, and standard error; it remains unavailable below eight PASS windows or with non-positive long-run variance. These are descriptive exploration metrics and are not a candidate pass gate.

`aggregateMaxDrawdown` is now explicitly the peak-to-trough fraction of the sequentially compounded PASS-window mark-to-market equity curve. The verifier independently recomputes the risk metrics and this MDD from recorded test-window summaries and curves. It does not rerun BacktestEngine or rebuild fills.

Synthetic verification: 150/150 tests across 15 walk-forward, backtest, and parameter-robustness files passed, including the determinism CLI suite (rerun with permission because the sandbox blocks child processes). Scoped ESLint, the five preflight components, strict AIPOS YAML, the new state YAML parse, and `git diff --check` passed. Exact-head CI for this follow-up is pending. In this isolated worktree, `pnpm run build` could not open the local SQLite store; direct `tsc -p tsconfig.json` emitted the required `dist` files but exited on missing mobile React dependencies. The new change is JavaScript-only; the parent exact-head CI was green. No market or sealed data accessed. This adds measurement contracts, not evidence of profit improvement. Equal-weight baseline parity, net R-multiple, regime splits, multiple-testing/data-snooping control, and the append-only ledger remain incomplete.


## Exact-head warm-up contract repair and CI checkpoint (2026-12-06)

The tests/parameter-robustness-oos-warmup-contract.test.js assertion still encoded the old warm-up slice. Updated it to assert that the shared OOS helper receives only each window's training segment, excludes purge/embargo gaps, is used by both SMA and generic-family OOS paths, and keeps the reserved tail outside evaluation points. This is a test-contract correction; it does not change strategy execution or metrics.

The exact source and updated test were copied to an isolated temporary directory. node --check passed for both, and the contract test passed 1/1. The local checkout did not contain the complete dist-loaded test environment, so no broader local-suite pass is claimed.

At PR head 6247bc4bb589685565894d57cd56047b4c72ce7c, exact-head workflows passed: CI 47656778401, Actual PAPER 47656778432, Activation 47656778419, Transport 47656778418, Capability 47656778399, Broker 47656778480. CI validation, UI, four core shards, and coverage aggregation succeeded; two optional causal checks were skipped. The PR remains OPEN Draft and independent review is pending. The Actual PAPER check status was read; its artifact was not opened.

No sealed/blind outcome or order-book data was accessed. No profitability improvement is claimed. Remaining P1 work includes a valid multi-market equal-weight baseline, regime reporting, net R-multiple only where a declared risk unit exists, family-wise/data-snooping control tied to a verifiable look count, and an append-only result ledger. The current backtest contract is a single-market, close-only evaluator; equal-weight basket parity cannot be claimed from it.

## Latest append-only result ledger checkpoint (2026-12-06)

At implementation HEAD `ba676a97a744e69f52c6627f66e936840e1e2646`, both persisted entry points now use the existing Alpha Lab `trial-controls` append-only hash chain:

- `scripts/run-walk-forward.js`
- `scripts/run-parameter-robustness.js`

Both require an explicit UTC record time and externally retained `{ trials, tip }` anchor. They verify the exact current anchor before evaluation and the append writer rechecks it under the single-writer lock. Each row binds request, result, verifier output, dataset, declared grid, and window plan hashes; records the declared candidate look count and result/verification status; and keeps `kept: false`. Invalid requests are recorded as failed attempts. Both CLIs append before writing the result file: an append failure leaves no result file; an output-write failure leaves the attempt recorded and exits non-zero.

Exact implementation-head GitHub checks at `ba676a97a744e69f52c6627f66e936840e1e2646` all completed:

- CI run 47662161488: validation, UI E2E, four core coverage shards, test, and coverage aggregation passed; two optional causal checks were skipped.
- Actual PAPER 47662161474, Activation 47662161539, Transport 47662161481, Capability 47662161509, and Broker 47662161511: all passed.
- This is repository/runtime check evidence, not strategy profitability evidence. The Actual PAPER artifact was not opened.
- The only local direct validation in this task workspace was an isolated synthetic adapter check (1/1). Full CLI suites were not independently rerun because the available workspace does not contain the exact PR checkout and compiled test environment.

The ledger records a declared candidate count per request, but cumulative family-wise correction and DSR/PBO/data-snooping evidence are not connected. Existing DSR/PBO helpers require aligned multi-candidate OOS return series; the current evaluator does not yet emit that contract. Remaining P1 work also includes a comparable equal-weight multi-market baseline, predeclared regime splits, net R-multiple with an explicit risk unit, and deriving or validating the label horizon against actual labels. Same-bar stop/target handling is unsupported by the close-only engine.

No profitability improvement is claimed. PAPER_ONLY, ZERO_AUTHORITY, and FAIL_CLOSED remain. The PR stays Draft; independent review is pending. No approval, Ready transition, merge, deployment, or host operation was performed.


## Regime, look-accounting, and risk-contract follow-up

The parent PR head for this follow-up is 65dfa00528ca46292bef13391eede9f5f5f90de5, a docs-only commit after implementation head ba676a97a744e69f52c6627f66e936840e1e2646. At the parent, exact-head workflows all passed: CI 47663524721, Actual PAPER 47663524644, Activation 47663524668, Transport 47663524717, Capability 47663524646, and Broker 47663524744. The PR remains open and Draft.

Since the sparse task-workspace check recorded above, the current merged candidate was independently rebuilt in the isolated working copy and its complete targeted synthetic suites were run: TypeScript build PASS; preflight PASS with 918 strict YAML files; scoped ESLint PASS; 83/83 dist-loaded Alpha Gauntlet tests PASS; and 18/18 compiled Portfolio Risk tests PASS. The additional tests cover regime Prefix Invariance and independent recomputation, look-count tampering, and signed Euler variance shares. This supersedes the earlier note that the full CLI suites were not rerun; it does not supersede the need for exact-head CI on the next PR commit.

The regime report reuses the existing market-regime classifier with only the last scored close before test start; the verifier derives trend, realized volatility, and volume-ratio liquidity from the same allowed prefix. A future mutation test adapted Freqtrade's Lookahead/Recursive analysis pattern without importing its code. The existing Alpha Lab hash-chain now records the conservative declared and observed walk-forward run counts; no FWER/DSR/PBO correction is claimed. GS Quant reconciliation corrected the contributionShare contract to signed Euler variance contribution, which can be negative or exceed one while valid components sum to one. Existing Sharpe and drawdown conventions were explicit and independently verified; no consumer mismatch was found for these fields.

All tests use synthetic fixtures. No real market, sealed, blind-window, or order-book data was accessed, and no profitability improvement is claimed. Equal-weight multi-market parity, a valid per-trade risk unit, a registered null statistic for family-wise correction, label-horizon derivation, and same-bar stop/target handling remain open. Keep the PR Draft pending exact-head CI and independent review; do not merge or deploy.

## Exact-head AIPOS state-key repair

Exact-head CI run 47665305415 at commit 861764f3dd8bee897a7b2f91d007caad94ac0b45 failed only in coverage-core-3. The failure came from the new state file .aipos/state.d/current_alpha_gauntlet_result_ledger_20261206.yaml having a different top-level key than its basename. Reproduced locally, changed the key to current_alpha_gauntlet_result_ledger_20261206, then reran the state-directory contract test (1/1 PASS) and repository preflight (AIPOS_YAML 918 files PASS). The other three coverage shards, validation, and UI E2E passed; Actual PAPER and all four safety companion workflows passed. The corrected state file is ready for a guarded follow-up from parent 861764f3dd8bee897a7b2f91d007caad94ac0b45. Keep Draft until the repair's exact-head CI passes; no merge, deployment, or profitability claim.

## Exact-head state-key repair verified (2026-12-06)

The state-key repair was published at `60edceb6e92f395e68dd2e6e962f288b7fc728f4`. All six exact-head workflows passed: CI 47666344129, Actual PAPER 47666344099, Activation 47666344113, Transport 47666344102, Capability 47666344143, and Broker 47666344103. The AIPOS state-directory test passed 1/1 and repository preflight passed with 918 strict YAML files. Actual PAPER artifact was not opened. The repair changes AIPOS evidence only; implementation behavior is unchanged. No market, sealed, blind-window outcome, or order-book data was accessed. No profitability improvement is claimed. PR #3456 remains Draft pending independent non-author review and remaining P1 completion; no merge or deployment.
