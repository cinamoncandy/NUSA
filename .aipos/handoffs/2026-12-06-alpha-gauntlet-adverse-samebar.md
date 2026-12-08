# Alpha Gauntlet adverse same-bar OHLC contract

Updated the pure `resolveSameBarStopTarget()` helper to implement the explicitly specified adverse fill rules:

- A gap through a long/short stop fills at the bar open; a non-gap stop touch fills at the stop price.
- A target fills at the target price even when the bar opens through it favorably.
- When both stop and target are touched in one candle, the stop wins.
- Malformed OHLC open/close bounds are rejected.

On consolidated local code HEAD `231b0dd512f6415c606236d05b132107468ef82d`, the integrated synthetic Gauntlet, worker-budget, and terminal-readiness suites pass 40/40. Backtest analytics/net-R tests also pass 10/10 using Node 24's experimental TypeScript transform and a temporary resolver shim; this is not a static TypeScript build. Runtime, repository portability, platform-independent test, Android release contract, JavaScript syntax, `git diff --check`, and PyYAML parsing of the four changed AIPOS YAML files passed.

This is only the deterministic resolution contract. It is **not integrated into backtest execution**: the current research adapter strips candles to close-only `BacktestPoint`s, `StrategySignal` does not carry stop/target levels, and no approved level provider or risk-distance policy exists. I did not invent levels, modify PaperBroker, change eligibility, access real/sealed candles, or run an experiment. The `CLOSE_ONLY_BACKTEST` blocker remains, and P1 stays `IN_PROGRESS`.

Safety remains `PAPER_ONLY / liveAuthority=NONE / productionMutationAllowed=false / aiAuthority=ZERO_AUTHORITY / FAIL_CLOSED`.

The shared overlay initially had 545 MB free; two unused temporary pnpm caches were removed, leaving about 2.8 GB free after validation. A frozen-lockfile install using the retained store reused 538 packages and passed supply-chain policy for all 990 lockfile entries. `pnpm run preflight`, `pnpm run typecheck` (desktop and mobile), `pnpm run build`, `pnpm run validate:full`, and `pnpm run lint` passed; lint reported 0 errors and 64 warnings. The build's changed-test fast gate skipped outside primary PR CI as designed. AIPOS validation passed for 922 YAML files. The integrated Gauntlet/worker/readiness suite passed 40/40; `node -r ./tests/register-dist.cjs --test tests/backtest-analytics.test.js` passed 10/10. The full `pnpm test` command passed preflight and build and ran isolated tests until `tests/alpha-lab-cohort1.test.js` required `docs/RESEARCH_PREREG_2026-11-28_ALPHA_LAB_COHORT1.md`, which is intentionally absent from this sparse checkout; the missing file was not fetched or read, and no sealed data or experiment was accessed. Therefore the full suite remains incomplete. Exact-head independent review also remains pending.
