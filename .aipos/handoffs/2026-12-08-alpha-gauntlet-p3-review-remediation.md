# Alpha Gauntlet P3 review remediation — 2026-12-08

## Scope and provenance

Work order: `WO-RESEARCH-20261208-ALPHA-GAUNTLET-P3-REVIEW-REMEDIATION`.

The owner supplied a review report for candidate
`9e76da78ee638d3a95915e8b79686435009e7eb5` (base
`22f1efbb740fc55e5270dac43a5e64f5e6aa8dc4`, patch SHA-256
`dfbde7d2663a3b9877ef5bfdcdca80f27a3621b82193bf77acaec11629112848`) with verdict
`ACCEPT WITH P3`. The report is recorded as owner-supplied evidence. This session did
not establish the report author's GitHub identity or an official GitHub review record.

Per the owner's separate authorization, the candidate patch was applied on branch
`codex/wo-research-20261208-alpha-gauntlet-p3-review-remediation`. Main advanced from
`94553ac686e5afd20909f5683b97729290e9ffd2` to `bf48fd86681ee803d0e5985ac7ed367f74c2ad84`
and then to `60f7d93c72c41d05040a5a3f459d89cbca0c2501`; both updates were limited to
non-overlapping mobile lattice-sphere UI/tests. The branch includes current main `60f7d93c`,
and the focused 70-test suite was rerun at validation head `cb7aa3fc40a612aeb53b758fc3eaa854699b205e`.
PR #3456 remains a separate Draft and its lifetime look ledger is not duplicated here.

## Follow-up exact-tree review

A read-only technical review of the prior branch head `8dce3bfebf69012c7d45918ebe7c1e62d62c023c`
reported no P0/P1/P2 and one remaining P3: the parameter-robustness CLI and the shared
output helper opened the final pathname before writing, so a crash could leave a partial
visible file despite the documented atomicity. It also observed that the walk-forward
CLI reads and parses the complete request JSON before worker-side OOS sanitization, and
that terminal readiness is metadata-only. This report was not an official GitHub review
and does not authorize approval or release.

Commit `85ef5db96c7ad98ae7b59f63a700051392db32d3` fixes the output publication issue by
writing and syncing a unique sibling temporary file, creating the final name with an
atomic hard link that cannot replace an existing result, syncing the parent directory
where supported, and cleaning the temporary name on success or failure. Both result
CLIs use the shared publisher. The contract now states that callers must not pass
protected/sealed OOS values through the CLI because its parent process parses the full
JSON before worker sanitization; the readiness helper neither authenticates custody nor
authorizes or consumes a holdout. A final exact-head review of the new head remains
required.

## Implemented remediation

- Kept the fixed CPU limit and clarified that `process.cpuUsage()` is process-wide and
  includes parent work, worker execution, and GC/helper threads. The synthetic heap
  exhaustion test uses a bounded heap fixture and longer CPU allowance while still
  requiring `WORKER_FAILED/MEMORY_HEAP`.
- Documented that candidate `declaredLookCount` correction is request-scoped, not a
  programme-wide alpha budget. The evaluator remains `P1_CORE_INCOMPLETE` and
  `NOT_ELIGIBLE` unless an independently verified lifetime ledger is integrated.
- Added verifier-side input guards and synthetic tests for unsafe bootstrap counts,
  unsafe candidate weights, non-array grids, and malformed requests. Invalid inputs
  fail before candidate/backtest execution.
- Documented manual stale-lock/checkpoint recovery, full-ledger hashing cost, status-
  dependent net-R interpretation, and that sanitized request hashes do not bind the
  untouched OOS tail's identity or contents.
- Made CLI result publication atomic and exclusive: write/fsync a sibling temporary
  file, publish via no-replace hard link, sync the parent directory where supported,
  and remove the temporary name. Added partial-write cleanup, race/no-overwrite, and
  directory-sync failure tests. The risk resolver receives frozen copies of order and
  signal context rather than live mutable objects.

No resource cap, correction rule, OOS boundary, eligibility state, trading behavior,
Risk, TradePermission, order/capital path, workflow, or release authority was changed.

## Validation

- Supported runtime: Node `v24.22.3`.
- Validation head for the output-publication fix: `85ef5db96c7ad98ae7b59f63a700051392db32d3`,
  based on current main `60f7d93c72c41d05040a5a3f459d89cbca0c2501`.
- Eight affected synthetic suites: **78/78 PASS** on Node `v24.22.3`, including heap
  exhaustion, partial-write cleanup, CLI routing, race/no-overwrite, directory-sync
  failure, malformed work-estimate inputs, and frozen risk-resolver snapshots.
- Targeted strict TypeScript compilation of
  `apps/desktop/src/strategy/backtestEngine.ts`: PASS.
- Runtime, repository portability, platform-independent tests, research architecture,
  safety architecture, AI zero-authority, architecture surfaces, AIPOS drift, strict
  AIPOS YAML, and `git diff --check`: PASS.
- Full `tsc -p tsconfig.json`: PASS using the repository's existing lockfile-matched
  dependencies. The sparse worktree temporarily linked root and mobile `node_modules`
  to the sibling validation checkout; package manifests and the root lockfile matched.
  Those temporary symlinks were removed. No package installation occurred.
- `pnpm run validate:full`: stopped before validators because pnpm refused to operate on
  this worktree's `node_modules` symlink to another worktree. No package install occurred;
  the symlink was then removed. Full build/validate:full is not claimed as passing.
- The owner-reported earlier `66/67` on Node 22 was not used as this branch's result;
  focused suites were run on supported Node 24.
- `pnpm run build` and `pnpm run validate:full` remain unverified: pnpm refused to run
  with the temporary external dependency symlink, and no install was attempted. Direct
  TypeScript compilation and the listed validators are not a claim that those pnpm
  orchestration commands passed.

## Safety and remaining gates

Only synthetic fixtures were used. No market, Cohort1, registry, sealed holdout, or
protected evidence was opened; no research experiment or parameter/strategy selection
was run. The evaluator remains `P1_CORE_INCOMPLETE` / `NOT_ELIGIBLE`. No performance or
profitability claim is made. `PAPER_ONLY`, `ZERO_AUTHORITY`, and `FAIL_CLOSED` remain.

The implementation and its test suite were committed as
`1fa8eebfaa1f689765b3e6b58fe49f7f173f73b5`, based on current main
`bf48fd86681ee803d0e5985ac7ed367f74c2ad84`. The exact validation tree
`cb7aa3fc40a612aeb53b758fc3eaa854699b205e` merges later current main
`60f7d93c72c41d05040a5a3f459d89cbca0c2501`; changes since the implementation commit were
non-overlapping mobile UI/tests and a merge commit. The focused suite passed at the
validation tree. This handoff/state-only update does not change runtime code. Independent
exact-head review remains pending.
No PR, review submission, approval, Ready transition, merge, release, or deployment is
authorized by this work order.
