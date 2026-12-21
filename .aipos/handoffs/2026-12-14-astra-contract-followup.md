# Handoff — Astra research-contract follow-up

- Work order: `WO-RESEARCH-20261130-CODEX-ALPHA-LAB-P1-P3`.
- Clean implementation base: `ea1aaaa3496347d732c66c2a879a8231ba8f75a0`.
- Dirty shared root worktree remains untouched.

## Implemented

- Multi-market schema-v2 runner/verifier record a hashed account-return contract:
  time-aligned summed net-liquidation NAV, equal initial capital, geometric returns
  over covered non-overlapping OOS windows, no external flows, simulated research
  account only. The verifier rejects a changed contract. X3b summary-only outputs
  remain unavailable for account-return inference.
- Added `computeOrderbookFlowImbalance` to the existing orderbook feature module.
  It calculates full best-bid/ask event contributions including quote-price moves,
  records source and received time for each event, and rejects gaps, duplicates,
  source changes, timestamp regressions, and malformed books.
- Added `docs/research/orderflow-imbalance-contract.md`. Current Upbit orderbook
  snapshots have no source sequence or local received timestamp, so they are not
  eligible for event OFI. No data was fetched, aggregated, or studied.
- No Rust rewrite, duplicate order engine, or trading authority was added.

## Review corrections (2026-12-14)

- Corrected the schema-v2 return-basis label to marked-to-market net equity and
  explicitly records terminal liquidation and its extra sell costs as unmodeled.
- Added a descriptive Newey-West/Bartlett HAC t-statistic to the existing single- and
  multi-market mean-return interval; it has no p-value or promotion role, and the
  independent verifier recomputes it.
- Event OFI now rejects timestamps without an explicit UTC offset and fails closed if
  finite source quantities produce non-finite derived contributions or totals.

## Verification

- Targeted TypeScript compilation passed for the OFI module and evaluator dependencies.
- OFI: 4/4; multi-market evaluator/verifier: 12/12.
- Existing PAPER execution-loop: 21/21; PAPER fill replay: 5/5; paper orderbook
  execution/quote receipt: 2/2.
- Changed JavaScript syntax checks and `git diff --check` passed.
- Latest regression run: all 4 changed test files passed, including forged HAC
  statistic, terminal-liquidation contract, timezone-less timestamp and numeric overflow
  cases. Targeted TypeScript compile passed.
- Direct runtime, repository portability, platform-independent, Android contract,
  research architecture, safety architecture, and AI-zero-authority validators passed.
- Full project tsc reports missing React and AsyncStorage mobile types. One runtime
  reconciliation test could not load the unbuilt Cloud runtime from this isolated
  checkout; its other 10 tests passed. This is an environment/build-coverage limit,
  not a claimed pass for that subtest.

## Remaining gates

- Exact-head CI 49203849993 and Actual PAPER workflow metadata 49203850006 passed on `004cee3a1e509e56f82b7dd2b91810aa11ec205f`; all four companion workflows also passed. Actual PAPER artifacts/logs were not opened. No formal GitHub review is recorded.
- Advisory exact-head review confirmed the NAV, timezone-offset, and finite-arithmetic fixes, then found Date.parse normalizes impossible dates such as February 30. Added calendar and clock/offset range validation with synthetic regressions; targeted TypeScript compilation passed and the OFI suite passes 7/7. The correction is published in `004cee3a1e509e56f82b7dd2b91810aa11ec205f`. Advisory evidence is not formal GitHub approval.
- Required `pnpm run preflight` could not launch its validation script: pnpm failed
  opening its store SQLite database while attempting an automatic dependency install.
  The full preflight subsequently passed as
  `pnpm --config.verify-deps-before-run=warn run preflight`, using the existing
  dependency tree and reporting an out-of-sync override warning. CI preflight also
  passed on code HEAD `3a451e29220e7c63279bb761f9b85ea881b1a964`.
- The changes are published to existing Draft PR #3564. Exact-head CI after the
  AIPOS state follow-up and formal independent review remain pending; verify the
  current PR head before proceeding. No Ready, review approval, merge, deploy, or
  order activation was requested or performed.
- Real event OFI requires an approved source and UTC period, records with contiguous
  sequence plus event/received/availability timestamps, and a preregistered test plan.
- Actual account return cannot be inferred from X3b summaries without an approved,
  time-aligned account-NAV consumer. No X3b or actual market data was accessed.
- No profitability, PAPER readiness, or deployment claim.

Safety remains PAPER_ONLY, ZERO_AUTHORITY, FAIL_CLOSED,
`liveAuthority=NONE`, and `productionMutationAllowed=false`.

## 2026-12-15 account-return contract follow-up

- Schema v2 now explicitly rejects request-level and market-level
  `externalCashFlows`/`cashFlows`; the runner fails before look reservation and the
  independent verifier rejects the same request shape. This keeps deposits and
  withdrawals from being silently counted as investment return while flow-adjusted
  account returns remain unsupported.
- The hashed return contract states that valid no-trade candle closes are observations,
  missing/duplicate closes fail closed, HAC summaries are descriptive only, and
  MDE/power/futility remain unavailable without justified time-series and
  cross-market dependence.
- Regression for the runner and independent verifier refusal passes 1/1. JS syntax,
  diff checks, and all repository preflight components pass, including strict AIPOS
  YAML. The complete dist-based multi-market test file could not run because compiled
  `dist` modules are absent from this sparse checkout; the dependency installation
  attempt hit the environment inode limit and its temporary files were cleaned.
- Latest main changed paths do not overlap this PR's paths and `git merge-tree`
  reports no conflict. Preserve the validated base per repository PR-noise policy.
  PR #3564 remains Open/Draft. Exact-head CI and a fresh non-author review are
  required for the successor head. No X4 data/experiment, production authority,
  merge, or deployment.
- Exact head `a031f44895d0253fa4f638cb47101cd31a955e1d` passed CI run
  `49541921575`, Actual PAPER workflow metadata `49541921534`, and companion
  workflows `49541921632`, `49541921591`, `49541921565`, and `49541921667`.
  The prior `gatinurshalisa-tech` approval is stale; a fresh review request is
  registered. AIPOS records the completed run; its follow-up head must also receive
  exact-head checks before any readiness transition.
