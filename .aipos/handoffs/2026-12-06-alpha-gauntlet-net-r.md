# Alpha Gauntlet per-trade net R contract — 2026-12-06

## Scope and owner decision

The owner approved the first of five separate evaluator contracts: calculate per-trade net R only from a positive initial risk amount supplied by the risk layer at entry. Missing, invalid, or failed risk provenance remains unavailable. No risk denominator may be inferred from realized loss, drawdown, or PnL.

The owner later approved a narrow candidate aggregation addendum on 2026-12-06: average per completed original entry lot, grouping partial exits by the originating BUY order ID; any missing/invalid lot risk or PnL makes the entire aggregate unavailable; an open position makes the fold and aggregate unavailable without zero-filling; and each candidate must have at least 30 completed entry lots in each outer test fold (or the larger preregistered power-analysis minimum). This floor is sample sufficiency only and is not a significance or eligibility result. The serialized provider remains `NONE`.

Work order: `WO-RESEARCH-20261206-ALPHA-GAUNTLET-NET-R`.

The current `PaperRiskPolicy` has order notional, position quantity, cumulative realized loss, market-step, tick, and minimum-notional controls. It has no per-trade stop-risk amount. Therefore this change does not invent a risk model or change those controls. An optional research resolver can carry an already-computed amount, but the current serialized Gauntlet request does not configure such a resolver; its R metric remains unavailable and P1-ineligible.

## Implemented contract

- Resolver is called only after a successful BUY fill and only to attach research metadata.
- It receives the filled order, originating signal, signal time, and execution time.
- The risk amount is the total quote-currency amount for that filled entry lot.
- FIFO partial exits receive risk in proportion to their matched quantity; each matched trade records the original amount, allocated amount, and `netPnL / allocatedRiskAmount`.
- Missing, invalid, non-finite, non-positive, or throwing sources return fixed `UNAVAILABLE` reasons. Resolver failure cannot undo or change the simulated fill.
- Candidate R aggregation uses the arithmetic mean of per-entry-lot net R. A closed lot's value is its sum of after-cost matched PnL divided once by the entry lot's initial risk; partial exits are not independent samples.
- Any invalid/missing closed-lot risk/PnL or any open position makes the fold/candidate aggregate unavailable. No rows are silently dropped and open PnL is not zero-filled.
- The per-fold sample floor is 30 completed entry lots per candidate, raised if preregistered power analysis requires more; it is not significance or eligibility.

## Initial per-trade implementation snapshot (historical)

Only synthetic backtest fixtures and code checks are permitted. No market or research data, registry/checkpoint, Cohort1, sealed holdout, order-book values, model run, or experiment was accessed or run. No PaperRiskPolicy, live order, production, release, capital, permission, or authority behavior is changed.

The initial per-trade implementation was developed on branch `codex/alpha-gauntlet-p1-net-r-20261206`, based on P1 candidate head `9b5e6a42a5857c038e9f9b21721a4aa709de06e8`.
Historical implementation commit: `1fbc51d2c6df03c4147db42e8e83eeb5108a6d2a`.

## Validation

- The existing backtest analytics suite: 10/10 passed against the edited TypeScript source. Because compiled `dist` and `tsc` are absent, the test file's imports were redirected in a temporary copy under `/tmp` to the TypeScript sources and executed with Node 24's experimental type transformation plus a temporary extension-resolution loader. This is a runtime test, not a TypeScript static typecheck.
- Existing walk-forward/parameter-robustness synthetic suites: 20/20 passed.
- Platform-independent test validator, changed JavaScript syntax checks, AIPOS status/YAML validation (820 work orders; 912 YAML files), and `git diff --check`: passed.
- TypeScript static build and `pnpm run preflight`: not run because this sparse worktree has no `tsc` or installed project dependencies. No dependency installation was attempted.

Those validation limitations describe only the historical initial per-trade snapshot above. The current consolidated candidate's validation is recorded below.

## Candidate aggregation addendum — owner approved 2026-12-06

The owner approved the arithmetic-mean entry-lot contract and a 30-completed-lots-per-fold sample floor. Implementation in the consolidated candidate now:

- carries the originating BUY order ID on matched exit rows so partial exits can be grouped without guessing from timestamps or prices;
- computes each completed lot once from summed after-cost PnL divided by its positive initial risk, checks allocation and per-trade R consistency, and averages by original lot across folds;
- fails closed if any closed lot has missing/invalid risk or PnL, if an entry-lot identity is missing, if risk allocations do not reconcile, or if any outer test fold ends with an open position;
- reports fold and market counts, and marks the sample floor separately from availability;
- keeps the serialized Gauntlet risk provider hard-coded to `NONE`, leaves candidate `netRMultiple` unavailable, and keeps every decision `NOT_ELIGIBLE_P1_CORE_INCOMPLETE`;
- independently recomputes the fold-weighted candidate evidence in `walk-forward-verifier.js` and rejects tampered candidate aggregates.

Code commit: `9d3b53a44684294463209d2f38c31c07ff9a577f` on local branch `codex/alpha-gauntlet-p1-consolidated-20261206` (base candidate `cae0d8db3d25c87f8e83d3ebd8d0b3a167048026`).

Focused synthetic validation: `node -r ./tests/register-dist.cjs --test tests/backtest-analytics.test.js tests/walk-forward-gauntlet.test.js` — 40/40 passed. Focused ESLint passed. `pnpm run build` passed; its changed-test fast gate skipped outside primary PR CI. `pnpm run validate:full` passed, including preflight, TypeScript/runtime repository checks, AIPOS YAML, architecture, AI zero-authority, and safety validation. Final `git diff --check` passed after the AIPOS evidence refresh. The full `pnpm test` suite was not run because this sparse checkout omits the protected Cohort1 preregistration file. Only synthetic fixtures were used; no market/research data, registry/checkpoint, Cohort1, sealed holdout, order-book values, or experiments were accessed.

The aggregate contract is implemented locally, but this work order remains `IN_PROGRESS`: no actual per-trade risk provider exists, serialized Gauntlet results still mark R unavailable, P1 eligibility remains blocked, and independent exact-head review is pending. The local branch is not pushed; no PR or official review was submitted.
