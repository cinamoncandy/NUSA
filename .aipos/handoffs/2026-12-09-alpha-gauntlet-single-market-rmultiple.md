# Alpha Gauntlet single-market R-multiple handoff

Work order: `WO-RESEARCH-20261130-CODEX-ALPHA-LAB-P1-P3`
Existing PR: #3456
Implementation commit: `a173d036add0461b489bcdd33c996f813b366105`
PR base: `db34d078ee343406adbe748cdaf3e77b5eed419f`
Latest checked main: `ac8e78e05a53e2e68689840126015e4edfef955b`

## Change

Schema-v1 single-market Walk-Forward now reports
`tradeMetrics.netRMultiple` as
`{status: "UNAVAILABLE", value: null, reason: "INITIAL_RISK_UNIT_NOT_DECLARED"}`
for training, validation, test, and pooled aggregate metrics. The independent
verifier enforces the unavailable shape and rejects forged availability after
summary and aggregate hashes are resealed. No risk denominator is inferred.
The regression failed before the implementation because schema-v1 aggregate
`tradeMetrics.netRMultiple` was undefined.

## Verification

- Focused synthetic suites: 69/69 PASS (Walk-Forward verifier 24, aggregate
  11, multi-market 11, request 23).
- Scoped packages + desktop TypeScript PASS; full repository TypeScript was
  blocked by missing React and React Native AsyncStorage types under
  `apps/mobile`; no TypeScript source changed.
- Scoped ESLint, JavaScript syntax checks, and `git diff --check` PASS.
- Exact implementation-head workflows: all 6 required checks PASS — CI
  `48265613984`, Actual PAPER public-market runtime `48265613929`, Activation
  `48265614086`, Transport `48265613925`, Capability `48265613934`, Broker
  `48265613968`. CI validation, typecheck, build, UI/E2E, all four core
  coverage shards, coverage aggregation, and final test passed; two optional
  causal checks were skipped.
- The Actual PAPER artifact and workflow logs were not opened. Local research
  tests used synthetic fixtures only. No sealed/blind outcome or order-book
  data was accessed. No profitability improvement is claimed.

## Current state and limits

PR #3456 remains OPEN / Draft / unmerged and GitHub reports it mergeable. There
are no formal GitHub review submissions. The exact main SHA is
`ac8e78e05a53e2e68689840126015e4edfef955b`; its 32 changed paths since PR base
have no overlap with the PR's 70 changed paths, so no refresh is required only
because main advanced.

Other P1 gaps remain. In particular, label horizon is still caller-declared,
and same-bar stop/target handling is unsupported because the evaluator uses
close-only `BacktestPoint` values and has no approved stop/target execution
contract. The current change only makes the single-market risk metric honest;
it does not establish strategy profitability.

## Next permitted action

Keep PR #3456 OPEN/Draft. Obtain an eligible independent non-author review, then
continue only within a ready P1 work-order slice. Do not mark Ready, approve,
merge, release, or deploy until existing independent approval gates are met.
PAPER_ONLY, ZERO_AUTHORITY, FAIL_CLOSED, `liveAuthority=NONE`, and
`productionMutationAllowed=false` remain unchanged.
