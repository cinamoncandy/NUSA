# Alpha Gauntlet resource budget — 2026-12-06

## Owner-approved scope

The owner approved fixed, fail-closed compute limits as a separate Alpha Gauntlet
evaluator work order. The limits are code-owned and cannot be increased by request
data. No market data or experiment is in scope.

Work order: `WO-RESEARCH-20261206-ALPHA-GAUNTLET-RESOURCE-BUDGET`.

## Implementation

- Gauntlet CLI requests run in a Node worker with a 5-minute wall cap, 4-minute
  aggregate process CPU cap, 256 MiB old-generation and 32 MiB young-generation V8
  heap caps.
- Request/result size caps are 16 MiB/24 MiB; evaluated candles are capped at 50,000
  per market. A deterministic work estimator rejects over 100 million estimated work
  units before any candidate run.
- The parent persists and fsyncs each trial ledger record before acknowledging it to
  the worker. If a limit trips, the CLI writes a FAIL / NOT_ELIGIBLE artifact and
  appends a hash-chained resource-limit event. No partial candidate result passes.
- OOS suffix candle values are not cloned: only the evaluated prefix is copied, with
  null placeholders preserving the original count and reserve boundary.
- The independent verifier checks the work estimate and fixed limits. Main-thread
  API calls cannot claim the worker limits and keep a compute-budget blocker.

## Validation and limits

- Synthetic suites: `tests/walk-forward-gauntlet.test.js` and
  `tests/walk-forward-resource-budget.test.js` — 28/28 passed.
- Changed JavaScript syntax, platform-independent test scan, and `git diff --check`
  passed.
- Full repository preflight and TypeScript build were not run. The sparse worktree has
  no installed project dependencies or compiled `dist` bundle.
- Node worker heap limits do not cap total process RSS. The result retains
  `PROCESS_RSS_LIMIT_NOT_ENFORCED`; no system-specific cgroup or Windows Job Object
  policy was added.
- Direct in-process API use remains explicitly unisolated. The parent P1 remains
  incomplete while this limitation, net-R provider, OHLC stop/target execution, and
  terminal holdout audit remain open.
- No protected data or experiment was accessed or run; no performance improvement or
  alpha discovery is claimed.

Branch: `codex/alpha-gauntlet-p1-resource-isolation-20261206`, based on
`7da22d00cae0f0274adc8bf4a61d5ee8289f7631`; implementation commit
`a9a27fa6c04edb880776ae0d93775eb6691bcf0e`. Exact-head independent review is pending.

Safety remains `PAPER_ONLY`, `liveAuthority=NONE`,
`productionMutationAllowed=false`, `realOrderAuthority=false`,
`realTransferAuthority=false`, and `aiAuthority=ZERO_AUTHORITY`.

## 2026-12-08 owner-authorized P3 remediation

The owner supplied an `ACCEPT WITH P3` review report for candidate
`9e76da78ee638d3a95915e8b79686435009e7eb5`. This handoff records the supplied report as
owner-provided evidence only; the reviewer identity and any official GitHub review were
not independently verified in this session.

The owner separately authorized applying that exact candidate, addressing the report's
P3 observations on branch `codex/wo-research-20261208-alpha-gauntlet-p3-review-remediation`,
and pushing that branch. The branch was initially claimed from main
`94553ac686e5afd20909f5683b97729290e9ffd2`; main later advanced to
`bf48fd86681ee803d0e5985ac7ed367f74c2ad84` and then to
`60f7d93c72c41d05040a5a3f459d89cbca0c2501`, with non-overlapping mobile lattice-sphere
UI/test commits. The work branch includes the latest main, and the focused 70-test suite
passed at validation head `cb7aa3fc40a612aeb53b758fc3eaa854699b205e`. The authorization
does not permit a PR, Ready transition, review submission, approval, merge, release,
deployment, experiment, protected-data access, or trading authority. See
`WO-RESEARCH-20261208-ALPHA-GAUNTLET-P3-REVIEW-REMEDIATION` for scope and safety gates.

The later exact-tree review and atomic-output remediation are recorded in
`.aipos/handoffs/2026-12-08-alpha-gauntlet-p3-review-remediation.md`. In brief, a review
of prior head `8dce3bf` found one P3 because both result CLIs could expose partial output;
commit `85ef5db` writes and syncs a temporary sibling then publishes by no-replace hard
link. The updated follow-up validation is 78/78 affected synthetic tests and full
TypeScript compilation PASS. The CLI's parent still parses the complete request JSON
before worker sanitization, so protected/sealed OOS data must not be supplied through
that CLI. Fresh exact-head review is pending; `pnpm run build` and `validate:full` are
not claimed as passing.

## 2026-12-07 local review-fix follow-up

Read-only review of integrated candidate `9fbe0349114904c3885853029f99eacdb0263138`
found two resource-contract defects: the estimator counted only one candidate on each
test fold, and invalid OOS reserve metadata could cause the suffix to be validated and
copied before the request was rejected. A local-only follow-up branch,
`codex/alpha-gauntlet-review-fixes-20261207`, is based exactly on that candidate.

The estimator and independent verifier now count every candidate in outer-test folds.
The CLI input sanitizer and request validator reject invalid reserve counts or
mis-sized market panels using length metadata before candle fields are read or rows are
cloned. Synthetic tests reproduce both guards and verify that over-budget work is
rejected before any backtest. Six focused synthetic suites passed 62/62. Runtime,
portability, platform-independent, Android, strict AIPOS YAML/drift/conformance,
architecture, repository truth, AI zero-authority, and safety validators passed when
run directly. Full TypeScript compilation passed via the local `tsc` executable using
exact lockfile versions already present in the local pnpm virtual store. The normal
`pnpm run` orchestration was not completed because its automatic dependency check tried
to create the default user store outside the task's writable roots. Independent
exact-head review remains pending.

The follow-up also closes the reported walk-forward lookback mismatch without changing
purge or embargo policy. Request validation rejects a `parameterGrid` whose maximum
candidate `longWindow` exceeds `featureLookbackCandles`, before any backtest runs. A
synthetic regression test confirms both the rejection and that the caller's embargo
value is unchanged. This guard does not cover the separate
`parameter-robustness-runner.js` candidate-grid path, which was outside the resource
work order's allowed files. The updated focused suites pass 63/63.

The P1 result remains `P1_CORE_INCOMPLETE` / `NOT_ELIGIBLE`; no eligibility or
performance improvement is claimed. No protected data or experiment was accessed. No
external push, PR, review submission, approval, Ready transition, merge, or release was
performed.
