# Alpha Gauntlet look reservation before search (2026-12-08)

## Result

Implemented the pre-search look reservation for PR #3456 at local commit
`97cdbebc43b4c107bf490623bd78510c1417f724`, whose parent is exact review head
`1e5804026f47ba2d001b5af5f9b8147051687a41`.

This addresses Claude's advisory P2-1: a search must be durably counted before
candidate evaluation starts. It is not a profitability result or a completed
Alpha Gauntlet.

## Changes

- Both persisted CLI paths append a hash-chained `LOOK_RESERVATION` after
  request/grid validation and before the first `BacktestEngine` call.
- Schema v2 validates every market child request before reserving once for the
  family; it does not reserve separately per child.
- A completed result row is `RUN_RESULT` and binds its reservation sequence and
  hash. It is not counted again.
- If the process exits during search, the reservation remains counted without a
  result row. A later result-append failure likewise cannot erase the reserved
  count.
- Invalid or unsearched requests are retained as `UNRESERVED_RESULT` with zero
  counted looks. Legacy row accounting is retained.
- The research contract explains conservative, non-refundable reservation
  semantics.

## Validation

- Seven focused synthetic suites: 44/44 pass on Node 24.22.3.
- `node --check` on all changed JavaScript files: pass.
- Scoped ESLint: zero errors; one existing unused-variable warning at
  `scripts/lib/parameter-robustness-runner.js:174`.
- `git diff --check`: pass.
- Full TypeScript compilation remains blocked in this checkout by missing
  React and `@react-native-async-storage/async-storage` modules/types in
  `apps/mobile`; no TypeScript source changed. The `pnpm run preflight` wrapper was attempted and failed before script
  execution because pnpm could not create `the configured pnpm user-home directory`
  (`ENOENT`); its direct preflight components passed. Repository/AIPOS direct validators are being
  rerun after this handoff and state entry.

## Review findings and scope

- Claude's P2-1 is addressed locally; publication and exact-head CI remain
  pending.
- Claude's P2-2 concerns the shared BacktestEngine buy-and-hold liquidation
  correction and its existing consumers. This look-ledger change does not
  modify it. Its separate work-order disposition remains pending; this handoff
  does not treat it as resolved.
- The other review P3 observations remain open except invalid-request look
  inflation, which is now excluded from counted looks. The incomplete portions
  of Claude's review remain limitations; this implementation is not a substitute
  for that review or for independent review of the successor HEAD.

## PR and safety state

At recovery, PR #3456 was OPEN / Draft / unmerged, exact head
`1e5804026f47ba2d001b5af5f9b8147051687a41`; the remote feature branch matched
that head. Main has advanced since the PR's recorded base, but GitHub reported
the PR mergeable. Preserve the existing branch; do not refresh its base merely
for main churn.

PAPER_ONLY, ZERO_AUTHORITY, FAIL_CLOSED, Risk, and canonical TradePermission
boundaries are unchanged. Only synthetic fixtures were used. No market,
sealed/blind outcome, order-book, or Actual PAPER artifacts/logs were accessed.
No experiment or profitability claim was made. Keep the PR Draft; no official
review, Ready transition, merge, release authorization, host action, or deploy
was performed.

## Next permitted action

Recheck that PR #3456 is still OPEN / Draft and the branch head is still
`1e5804026f47ba2d001b5af5f9b8147051687a41`; then publish the validated commits
as a fast-forward. Verify all required workflows against the resulting exact
head and leave the PR Draft for independent review. Do not update the PR body
until exact-head CI is final. Do not merge or deploy.


## Published-head CI diagnosis (2026-12-08)

The first published head `63d96b0805e80d109ce773eeeeed761c09a89895` failed
CI run `47998582353` in Preflight: repository portability rejected the local
pnpm-home absolute path recorded in the AIPOS text. The failure was in the
validator step, before source tests; the exact CI job log was checked. No CI
artifact, Actual PAPER artifact, or protected research data was opened. The
path reference was replaced with a generic user-home initialization failure
statement in the handoff, state, and work-order record. Local repository
portability, strict AIPOS YAML (924 files), AIPOS drift, work-order provenance,
and `git diff --check` now pass. Publication of the repair and a fresh exact-head
CI run remain pending; verify all workflows on that successor head before
requesting independent review.


## Windows process-interruption test diagnosis (2026-12-08)

The next exact head `5ea4198120cc877ebb26bf17b7cd34560e6eb310` passed the
repository-portability preflight but CI run `47999184229` failed the new
Parameter Robustness process-interruption regression on Windows. The child
process received a module path with backslashes, which the preload hook's
POSIX-only suffix check did not match; it completed normally and returned 0, so
the test did not actually simulate interruption. Validation and multiple
coverage shards reported this same assertion. The Walk-Forward and Parameter
Robustness test hooks now normalize backslashes before matching the module.
Production reservation behavior did not change. The seven focused synthetic
suites pass 44/44 on Node 24.22.3/Linux after the fix. A fresh exact-head CI is
pending; no approval, Ready, merge, or deployment.
