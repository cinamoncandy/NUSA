# Alpha Gauntlet per-trade net R contract — 2026-12-06

## Scope and owner decision

The owner approved the first of five separate evaluator contracts: calculate per-trade net R only from a positive initial risk amount supplied by the risk layer at entry. Missing, invalid, or failed risk provenance remains unavailable. No risk denominator may be inferred from realized loss, drawdown, or PnL.

Work order: `WO-RESEARCH-20261206-ALPHA-GAUNTLET-NET-R`.

The current `PaperRiskPolicy` has order notional, position quantity, cumulative realized loss, market-step, tick, and minimum-notional controls. It has no per-trade stop-risk amount. Therefore this change does not invent a risk model or change those controls. An optional research resolver can carry an already-computed amount, but the current serialized Gauntlet request does not configure such a resolver; its R metric remains unavailable and P1-ineligible.

## Implemented contract

- Resolver is called only after a successful BUY fill and only to attach research metadata.
- It receives the filled order, originating signal, signal time, and execution time.
- The risk amount is the total quote-currency amount for that filled entry lot.
- FIFO partial exits receive risk in proportion to their matched quantity; each matched trade records the original amount, allocated amount, and `netPnL / allocatedRiskAmount`.
- Missing, invalid, non-finite, non-positive, or throwing sources return fixed `UNAVAILABLE` reasons. Resolver failure cannot undo or change the simulated fill.
- No aggregate candidate R statistic is introduced in this order.

## Validation and boundaries

Only synthetic backtest fixtures and code checks are permitted. No market or research data, registry/checkpoint, Cohort1, sealed holdout, order-book values, model run, or experiment was accessed or run. No PaperRiskPolicy, live order, production, release, capital, permission, or authority behavior is changed.

The scoped branch is `codex/alpha-gauntlet-p1-net-r-20261206`, based on the existing P1 candidate branch head `9b5e6a42a5857c038e9f9b21721a4aa709de06e8`.
Implementation commit: `1fbc51d2c6df03c4147db42e8e83eeb5108a6d2a`.

## Validation

- The existing backtest analytics suite: 10/10 passed against the edited TypeScript source. Because compiled `dist` and `tsc` are absent, the test file's imports were redirected in a temporary copy under `/tmp` to the TypeScript sources and executed with Node 24's experimental type transformation plus a temporary extension-resolution loader. This is a runtime test, not a TypeScript static typecheck.
- Existing walk-forward/parameter-robustness synthetic suites: 20/20 passed.
- Platform-independent test validator, changed JavaScript syntax checks, AIPOS status/YAML validation (820 work orders; 912 YAML files), and `git diff --check`: passed.
- TypeScript static build and `pnpm run preflight`: not run because this sparse worktree has no `tsc` or installed project dependencies. No dependency installation was attempted.

The scoped result contract is implemented locally, but this work order remains `IN_PROGRESS`: no actual per-trade risk provider is present, serialized Gauntlet results still mark R unavailable, aggregate candidate R is not defined here, and independent exact-head review is pending. The local branch is not pushed; no PR or review was submitted.
