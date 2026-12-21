# Alpha Gauntlet OOS-window dependence guard

## State

Work Order: `WO-RESEARCH-20261130-CODEX-ALPHA-LAB-P1-P3`  
PR: [#3456](https://github.com/cinamoncandy/NUSA/pull/3456)  
Branch: `codex/wo-research-20261130-alpha-lab-p1-p3`  
Implementation parent: `d0ac049bfced5054f1449b6f5ea4321e546fb1e2`
Implementation commit: `a4ee020642bac930dbd3ddda84d090ef711ebbed`
PR state at start: OPEN / Draft; main base `22f1efbb740fc55e5270dac43a5e64f5e6aa8dc4`.

This follow-up addresses the explicit limitation that non-overlapping OOS windows do
not establish independent window signs. It remains within the existing Alpha Gauntlet
research evaluator and does not introduce a strategy, data source, selection rule,
trade permission, or promotion path.

Published to the existing Draft PR at HEAD
`6966c8e2ae63c2b29fcd8190b969ef9e37b742d4`. Exact-head workflows all passed:
CI `47683101337`, Actual PAPER `47683101217`, Activation `47683101226`, Transport
`47683101253`, Capability `47683101369`, and Broker `47683101262`. CI validation,
UI/E2E, core coverage shards and coverage aggregation passed; the two optional causal
checks were skipped. The Actual PAPER run used the existing public-market runtime check;
its evidence artifact was not opened. The PR remains OPEN / Draft.

## Change

- Retained the exact one-sided sign-test p-value and lifetime alpha-spending ordinal,
  but labeled the p-value as conditional on IID OOS-window signs.
- Blocked all `statisticalSignals` while window-sign independence remains unverified.
  The calculated conditional p-value and spend threshold remain visible for audit;
  neither can select or promote a candidate.
- Added a deterministic circular moving-block resampling diagnostic over the already
  recorded candidate OOS-window return series. It reports tail fractions across fixed
  block lengths `[1, 2, 4]`, with 5,000 resamples and a fixed base seed plus candidate
  look ordinal. A degenerate series is marked `NOT_ESTIMABLE_DEGENERATE_SERIES`.
- Labeled the block-bootstrap output noninferential. It does not validate IID, provide
  a calibrated p-value, or support a confirmatory family-wise claim; local stationarity
  and short-sample limitations remain.
- Updated the walk-forward research contract and independently reconstructed the
  output in the separate verifier implementation.

## Validation

- Nine focused synthetic suites: **88/88 tests passed**, including the search-adjustment
  verifier, Walk-Forward, Parameter Robustness, CLI determinism, and result ledger.
- TypeScript `--noEmit`: passed.
- Preflight components passed individually: runtime, repository portability,
  platform-independent tests, Android release contract, and strict AIPOS YAML (919 files).
- `pnpm run preflight` could not start its package-script wrapper in this isolated
  worktree because pnpm attempted a store install and SQLite returned
  `unable to open database file`; each underlying preflight validator then passed when
  run directly. The AIPOS YAML validator required subprocess permission for `git`.
- `git diff --check`: passed at the time of this handoff.

Local regression fixtures were synthetic. No sealed/blind-window outcome, order-book,
or Actual PAPER artifact data was opened. The public-market PAPER workflow passing is
runtime evidence only, not a profitability result. No profitability improvement is
claimed.

## Remaining limits and next action

The block-bootstrap sensitivity is not an inferential repair and does not support
candidate promotion. The lifetime look count covers verified ledgered attempts only;
pre-ledger search history remains unknown. Equal-weight multi-market parity, a valid
per-trade risk unit, label-horizon validation, and adverse same-bar modeling remain
separate P1 gaps.

All exact-head workflows passed for `6966c8e2ae63c2b29fcd8190b969ef9e37b742d4`.
Independent non-author review remains pending; PR #3456 stays Draft. No Ready transition,
merge, deployment, or authority change is permitted. PAPER_ONLY, ZERO_AUTHORITY, and
FAIL_CLOSED remain unchanged.
