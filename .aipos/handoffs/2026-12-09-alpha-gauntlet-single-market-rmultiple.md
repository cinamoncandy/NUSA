# Alpha Gauntlet single-market R-multiple handoff

Work order: `WO-RESEARCH-20261130-CODEX-ALPHA-LAB-P1-P3`  
Existing PR: #3456  
PR parent reviewed: `cd50bca3ef3db22703b7aa906313e56882ea064d`  
Local branch: `codex/wo-research-20261130-alpha-lab-p1-p3`

## Change

Closed the schema-v1 single-market reporting gap: training, validation, test,
and pooled aggregate trade metrics now expose
`netRMultiple: {status: "UNAVAILABLE", value: null, reason: "INITIAL_RISK_UNIT_NOT_DECLARED"}`.
The independent verifier checks each window summary and aggregate. It rejects
forged availability even if the caller reseals the summary or aggregate hash.
No initial-risk denominator is inferred. Schema-v2 multi-market reporting
remains compatible.

The regression failed before the change because the schema-v1 aggregate field
was undefined.

## Verification

- Focused synthetic suites: 69/69 PASS (Walk-Forward verifier 24, aggregate 11,
  multi-market 11, request 23).
- Scoped packages + desktop TypeScript: PASS.
- Scoped ESLint, JavaScript syntax checks, and `git diff --check`: PASS.
- Full repository TypeScript: blocked by missing React and React Native
  AsyncStorage module types under apps/mobile; no TypeScript source changed.
- Exact successor-head CI and independent non-author review: pending.

No market, sealed/blind outcomes, Actual PAPER artifacts, workflow logs, or
profitability outcomes were accessed. No profitability improvement is claimed.

## Next

Continue on the existing Draft PR only as a guarded fast-forward. Confirm the
remote PR head still equals the reviewed parent, then verify every required
workflow on the exact successor head and obtain an eligible non-author review.
Keep PR #3456 OPEN/Draft. PAPER_ONLY, ZERO_AUTHORITY, FAIL_CLOSED,
`liveAuthority=NONE`, and `productionMutationAllowed=false` remain unchanged.
The shared owner worktree and its WIP were not modified.
