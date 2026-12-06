# Alpha Gauntlet P1 progress handoff — 2026-12-05

## Current implementation

- Work order: `WO-RESEARCH-20261130-CODEX-ALPHA-LAB-P1-P3` (P1 only; X1–X3 wait for P1 review).
- Branch: `codex/alpha-gauntlet-p1-20261205`, based on `origin/main` `22f1efbb740fc55e5270dac43a5e64f5e6aa8dc4`.
- Latest code commit: `2ad99c8021dbf2849e6a457ff30039f18e9eaed9`.
- Work order remains `IN_PROGRESS`; this is not a completed or reviewed P1 evaluator.

The previous increment records every walk-forward Gauntlet candidate fit attempt in a sanitized hash chain tied to the request and evaluated-data hashes, stage, fold, candidate, and attempt number. Candidate execution exceptions produce a normalized `CANDIDATE_EXECUTION_FAILED` record without persisting the exception text. The command-line runner appends each attempt using the existing append-only ledger writer. A fit failure returns `FAIL` and `NOT_ELIGIBLE`; it cannot produce a PASS or promotion decision. The independent verifier checks the failure record, chain, input hashes, fold/candidate identifiers, trial counts, and untouched-tail boundary. A run with no eligible training candidates still produces and persists its fail-closed exploration assessment.

The latest increment adds the same sanitized attempt preservation to generic parameter-robustness Gauntlet runs. Each actual candidate/cost/fold execution is recorded in a hash chain; a thrown fit stops the run and returns a verified `FAIL` with no partial candidate assessment or eligibility. The new `scripts/run-parameter-robustness.js` CLI immediately appends each attempt through the existing bounded ledger writer and appends completed exploration summaries only after independent verification. Direct in-memory library calls keep a persistence-pending blocker unless their sink acknowledges every append. Success and failure paths are covered with temporary synthetic requests and ledgers.

The backtest contract note was corrected: signals from a completed observation execute at the next eligible observation's close. `BacktestPoint` still contains only timestamp and close, so this does not provide OHLC stop/target execution.

## Validation

- `node --test tests/walk-forward-gauntlet.test.js tests/walk-forward-gauntlet-parameter-robustness.test.js tests/walk-forward-gauntlet-boundary.test.js`: 20/20 PASS.
- `node --check` for changed JavaScript and `git diff --check`: PASS.
- Exact-head `node scripts/check-runtime.js`, `node scripts/validate-platform-independent-tests.js`, and `node scripts/validate-android-release-contract.js`: PASS (9 semantic markers across 238 production mobile source files).
- Exact-head AIPOS validation: 912 YAML files parse strictly; no duplicate keys. Changed-file portability rules: 11/11 files PASS.
- Full repository portability scan, `pnpm run preflight`, and TypeScript build remain incomplete. This worktree is sparse and has no `tsc` installation; the available filesystem also has limited free space, so dependencies were not installed.
- `tests/walk-forward-verifier.test.js` was attempted directly but requires compiled `dist/apps/desktop/src` output, which is absent. Its eight cases therefore could not run; this is an environment/build prerequisite, not a source-test result.

Only synthetic fixtures were used. No research manifests, prices, registry, checkpoint, Cohort 1 files, sealed holdout, order-book data, host, or live/production path was accessed. No experiment was run.

## Remaining P1 blockers

- **Net R multiple:** the reused `MatchedTrade`/`BacktestResult` contract does not retain initial per-trade risk. Cumulative `maxRealizedLoss` is not an R denominator.
- **Equal-weight baseline:** this runner takes one market; its basket baseline currently duplicates buy-and-hold. A paired multi-market portfolio contract is absent.
- **Adverse same-bar stop/target:** the production backtest input is close-only. Implementing intrabar fills here would require a separately scoped execution-contract change.
- **Hard compute caps:** candidate/fold counts are recorded, but CPU time, wall time, and peak memory cannot be enforced by this synchronous runner.
- **Terminal holdout:** the final tail is reserved and unaccessed; the frozen-finalist one-time audit protocol is not implemented.
- **Other evaluator contracts:** initial per-trade risk for net R, paired multi-market portfolio fills for equal-weight baselines, OHLC execution for adverse same-bar stop/target, and hard CPU/wall-time/memory isolation remain outside the reused contracts.
- **Independent review and full validation:** pending for the final P1 head. Reviewer is designated by the work order; no PR, push, Ready transition, or review submission was made.

These evaluator gaps must not be closed by changing production risk/execution behavior inside this work order. Obtain a separate owner-approved scope decision for any new per-trade risk, multi-market fill, OHLC execution, hard resource-isolation, or terminal-audit contract. Do not inspect sealed data or launch experiments to work around these blockers.

## Next action

The existing-runner failure/ledger gap is now implemented and covered by synthetic tests. Stop here at the remaining evaluator-contract blockers until a separate owner-approved scope exists. Keep the P1 work order `IN_PROGRESS`; run full local validation and obtain exact-head independent review before any Ready transition. This branch remains local and unreviewed.

Safety remains `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `realOrderAuthority=false`, `realTransferAuthority=false`, and `aiAuthority=ZERO_AUTHORITY`.

## 2026-12-06 owner-approved follow-up

The owner approved the first of five separate evaluator contracts: per-trade initial risk and net R provenance. It is tracked separately in `WO-RESEARCH-20261206-ALPHA-GAUNTLET-NET-R` on branch `codex/alpha-gauntlet-p1-net-r-20261206`, based on the existing P1 candidate head `9b5e6a42a5857c038e9f9b21721a4aa709de06e8`.

Repository inspection found no per-trade risk amount in the existing `PaperRiskPolicy`; cumulative `maxRealizedLoss` is not a valid substitute. The new contract may carry a positive amount from an explicitly supplied risk-layer resolver, but it does not define a risk model. Until a provider is connected, serialized Gauntlet results continue to report net R as unavailable and remain P1-ineligible. The other four evaluator contracts remain out of scope.

## 2026-12-06 owner-approved equal-weight follow-up

The owner approved the equal-weight multi-market baseline as the second separately
scoped evaluator contract. It is tracked in
`WO-RESEARCH-20261206-ALPHA-GAUNTLET-EQUAL-WEIGHT` on branch
`codex/alpha-gauntlet-p1-equal-weight-20261206`, based on local candidate
`cd1d0a269205d6f5721b6a64c979ca2a765ce18a`.

The implementation accepts a primary market plus sorted additional panels, rejects any
incomplete or misaligned evaluated panel before candidate execution, uses equal initial
cash shares and no rebalance, and binds all evaluated panel hashes. Multi-market
candidates run on every market under the same declared conditions; the paired buy-and-
hold baseline uses the same market set and common timestamps. Candidate/look alpha
counts are unchanged, and underlying market-level backtest executions are counted
separately. Synthetic testing and the independent verifier cover the contract. This
does not claim performance improvement or alpha discovery.

The parent P1 work order remains `IN_PROGRESS`: no per-trade risk provider is
configured; close-only input still cannot model adverse same-bar OHLC fills; synchronous
execution still has no hard CPU/wall/memory isolation; and no frozen-finalist terminal
holdout audit exists. Full repository validation and exact-head independent review are
pending. No protected data or experiments were used.

Implementation commit for this second increment: `675be015b2135fde6eb7d0b53161b42243758b0f`.
The code is committed locally; full repository validation and exact-head independent
review remain pending.

## 2026-12-06 owner-approved resource-budget follow-up

The Gauntlet CLI now runs the evaluator in a bounded Node worker under the separate
`WO-RESEARCH-20261206-ALPHA-GAUNTLET-RESOURCE-BUDGET` on branch
`codex/alpha-gauntlet-p1-resource-isolation-20261206`, based on
`7da22d00cae0f0274adc8bf4a61d5ee8289f7631`. Fixed request/result, candle, work,
wall-time, aggregate CPU, and worker V8 heap caps are recorded in the new work order.
Every trial ledger append is acknowledged only after the parent has fsynced it. A cap
breach is FAIL / NOT_ELIGIBLE and is recorded as a run-level ledger event.

The worker heap is bounded, but total process RSS is not controlled by a portable OS
limit. Direct in-process API calls remain explicitly unbounded. The runner therefore
keeps a `PROCESS_RSS_LIMIT_NOT_ENFORCED` blocker and retains the parent P1
`IN_PROGRESS` status. No data or experiment was accessed or run.

Resource-budget implementation commit: `a9a27fa6c04edb880776ae0d93775eb6691bcf0e`.
Exact-head independent review and full repository validation remain pending.
