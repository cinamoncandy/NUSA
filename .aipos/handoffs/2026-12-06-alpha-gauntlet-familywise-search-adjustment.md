# Alpha Gauntlet cumulative search adjustment

## State

Work Order: `WO-RESEARCH-20261130-CODEX-ALPHA-LAB-P1-P3`  
PR: [#3456](https://github.com/cinamoncandy/NUSA/pull/3456)  
Branch: `codex/wo-research-20261130-alpha-lab-p1-p3`  
Code commit: `14c37b81ab1293cb0e9a7e50b4b51df36af7a8ff`  
Parent: `ca2ae49082f0746cfd258a81bc59f9f18494b14c`  
PR state at implementation start: OPEN / Draft; base `22f1efbb740fc55e5270dac43a5e64f5e6aa8dc4`. The implementation and handoff are now published by guarded fast-forward; current PR HEAD is `264fb987b332aba23648104f4ee65b95b762dcf7`; its exact-head workflows pass as recorded below.

The commit implements the family-wise/data-snooping P1 slice on the existing Walk-Forward and Parameter Robustness paths. It adds no engine, data source, product surface, selection rule, trade permission, or promotion path.

## Implementation

- Both research runners retain each declared candidate's net mark-to-market return for every fixed-length OOS test window. Walk-Forward evaluates the entire predeclared grid on those same test windows after its train/validation selection has already completed. The selected candidate's recorded OOS return must match the existing selected test summary.
- Results carry a canonical candidate-by-window matrix and its digest. The independent verifiers rebuild the matrix from per-window result fields, validate candidate and window completeness, recompute the sign-test p-values and cumulative thresholds, and recompute the PBO summary through the existing CSCV implementation.
- The existing hash-chained Alpha Lab result ledger stores a separate `familywiseLookCount`. Both persisted CLIs verify the anchored chain, total prior counts from Walk-Forward and Parameter Robustness rows, then pass that count into the run and verifier. Older rows fall back to `declaredLookCount` conservatively. Append still requires the externally supplied current anchor, so a concurrent ledger advance prevents persistence.
- Candidate diagnostics use an exact one-sided sign test of the median net OOS-window return, with zero returns counted as non-positive, and lifetime alpha spending `0.05 * 6 / (pi^2 * k^2)` at canonical candidate ordinal `k`. The existing CSCV PBO routine is separately applied to the complete candidate return matrix. Neither statistic changes candidate selection or promotion.

## Evidence

- Focused synthetic suites: **214/214 passed** across Walk-Forward, Parameter Robustness, search adjustment, and hash-chained trial-ledger paths.
- A 16-window synthetic Walk-Forward integration exercised the existing CSCV implementation and independent verifier.
- `pnpm exec tsc -p tsconfig.json`: passed.
- `pnpm run preflight`: passed; runtime, portability, platform-independent tests, Android release contract, 819 Work Orders, and 919 strict AIPOS YAML files.
- Scoped ESLint: zero errors; one existing unused-variable warning at `scripts/lib/parameter-robustness-runner.js:173`.
- `git diff --check`: passed.
- Exact-head workflows at published PR HEAD `264fb987b332aba23648104f4ee65b95b762dcf7` all passed: CI 47673150891; Actual PAPER 47673150897; Activation 47673150937; Transport 47673151089; Capability 47673150958; Broker 47673150935. CI validation, UI, core coverage shards, coverage aggregation, and test passed; two optional causal checks were skipped. The Actual PAPER artifact was not opened.

All execution fixtures used synthetic candles and temporary synthetic ledgers. No market, sealed/blind-window outcome, order-book, or Actual PAPER artifact data was opened. No profitability improvement is claimed.

## Limits

- The sign-test p-values assume independent OOS window signs. Non-overlap and purge/embargo do not prove independence; the assumption is explicitly included in the result. Treat these as exploratory diagnostics, never confirmatory evidence.
- The cumulative count covers only verified, hash-chained Walk-Forward and Parameter Robustness attempts. Searches predating this ledger are unknown, so the historical family-wise budget is not complete.
- PBO is a data-snooping diagnostic, not proof of profitability. It does not alter the selection rule or grant promotion eligibility.
- The existing single-market scope, missing declared risk-unit for net R-multiple, caller-supplied rather than label-derived purge horizon, and close-only same-bar limitation remain separate P1 items.

## Next

Exact-head CI passed at `264fb987b332aba23648104f4ee65b95b762dcf7`. Obtain independent non-author review and continue only non-conflicting P1 work; keep the PR Draft. Do not Ready, merge, deploy, activate, or grant authority from these diagnostics.
