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
