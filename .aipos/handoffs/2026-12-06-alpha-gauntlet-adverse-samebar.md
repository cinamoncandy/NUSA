# Alpha Gauntlet adverse same-bar OHLC contract

Updated the pure `resolveSameBarStopTarget()` helper to implement the explicitly specified adverse fill rules:

- A gap through a long/short stop fills at the bar open; a non-gap stop touch fills at the stop price.
- A target fills at the target price even when the bar opens through it favorably.
- When both stop and target are touched in one candle, the stop wins.
- Malformed OHLC open/close bounds are rejected.

On consolidated local code HEAD `231b0dd512f6415c606236d05b132107468ef82d`, the integrated synthetic Gauntlet, worker-budget, and terminal-readiness suites pass 40/40. Backtest analytics/net-R tests also pass 10/10 using Node 24's experimental TypeScript transform and a temporary resolver shim; this is not a static TypeScript build. Runtime, repository portability, platform-independent test, Android release contract, JavaScript syntax, `git diff --check`, and PyYAML parsing of the four changed AIPOS YAML files passed.

This is only the deterministic resolution contract. It is **not integrated into backtest execution**: the current research adapter strips candles to close-only `BacktestPoint`s, `StrategySignal` does not carry stop/target levels, and no approved level provider or risk-distance policy exists. I did not invent levels, modify PaperBroker, change eligibility, access real/sealed candles, or run an experiment. The `CLOSE_ONLY_BACKTEST` blocker remains, and P1 stays `IN_PROGRESS`.

Safety remains `PAPER_ONLY / liveAuthority=NONE / productionMutationAllowed=false / aiAuthority=ZERO_AUTHORITY / FAIL_CLOSED`.

`node scripts/validate-aipos-yaml.js` could not load missing `js-yaml`. The worktree has no `node_modules`, built `dist`, or `tsc`, so the static TypeScript build and full `pnpm` validation remain pending. Two initial direct source-test attempts stopped before assertions (extensionless TypeScript imports; then a parameter property unsupported by strip-only mode); the third attempt used Node's experimental TypeScript transform and passed all 10 assertions. Exact-head independent review remains pending. The shared overlay had 545 MB free; no dependency installation was attempted to preserve that space.
