# Alpha Lab X2 interval alignment — 2026-12-21

## Work

- Work order: `WO-RESEARCH-20261130-CODEX-ALPHA-LAB-P1-P3`, step X2.
- Existing PR: [#3507](https://github.com/cinamoncandy/NUSA/pull/3507).
- Parent: `6f996cd4563539815a13a003b7573ef7c2515995`.
- Local branch: `codex/wo-research-20261130-alpha-lab-x2-candle-detectors`.

## Finding and change

The exact parent accepted a closed 5-minute candle with `openTimeMs=1` and
returned `READY`. The shared closed-candle normalizer now requires each candle
start to be aligned to its declared interval. Synthetic regressions cover the
5-minute pattern path and both the 5-minute and 1-hour CRT paths.

## Verification and limits

- `node tests/alpha-lab-price-action-detectors.test.js`: 17/17 passed.
- JavaScript syntax and `git diff --check`: passed.
- `pnpm run aipos:truth` could not start because pnpm failed opening its SQLite
  store and could not reach the registry.
- No remote branch update, CI dispatch, Ready transition, merge, market-data
  access, or holdout access occurred.
- Exact-head CI and independent review are pending publication of a successor.
- This is a synthetic input-integrity fix, not profitability evidence.

## Next permitted action

Keep the PR Draft. Publish the local successor only after official WIP/Lease
transition approval permits branch updates, then obtain exact-head CI and a
fresh non-author review.

Safety remains `PAPER_ONLY`, `ZERO_AUTHORITY`, and `FAIL_CLOSED`.
