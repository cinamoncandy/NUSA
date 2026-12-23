# Core backtest fill timing contract handoff

## Scope

Work order: `WO-CORE-20261214-BACKTEST-FILL-TIMING-CONTRACT`  
Branch: `codex/wo-core-20261214-backtest-fill-timing-contract`  
PR: https://github.com/cinamoncandy/NUSA/pull/3566
Safety: PAPER-only, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`.

## Current state

- PR #3546 fail-closed Cloud evaluator safeguards merged at `4a4d170e52b472768f74a2f05f4d30c290168201`.
- Latest main is `7eec9fc43330720e949a0a102522dd1ce38e93f6`.
- PR branch head before this sync was `d2ab57014cd5e30fdf1cb6e4bd9e089a8fdc43b8` and was four commits behind main. The four intervening commits were mobile-only.
- Main merged cleanly into the branch at integration commit `87e1504ae67545d9c2506a243f536548398183a5`; the current branch also has an AIPOS status checkpoint describing this validation.
- WIP/Lease claim workflow run `49430047012` completed successfully for this work item.
- The GitHub PR still needs the integration commit pushed. Earlier approvals were dismissed after head changes; `gatinurshalisa-tech` must submit a fresh independent review after CI.

## Implemented behavior

- Core DSL report schema v2 identifies `NEXT_OBSERVATION_CLOSE_V1` in reports and optimizer run IDs.
- Close-derived entries and exits fill at the next supplied observation close with configured costs. Stop, target, and timeout decisions use completed candle data and execute on a later observation.
- A position opened at an observation close cannot use that candle's earlier OHLC to trigger an exit. A position closed at a close does not reopen on the same observation.
- Terminal signals remain `UNFILLED/NO_NEXT_OBSERVATION`; no terminal liquidation is fabricated.
- Serialized reports reject legacy or inconsistent timing metadata. Risk, promotion, PAPER activation, and authority boundaries remain unchanged.

## Validation at integration head `87e1504ae67545d9c2506a243f536548398183a5`

- Focused Core, optimizer, and Cloud evaluator tests: 31/31 PASS.
- TypeScript typecheck: PASS.
- `pnpm run validate:full`: PASS.
- `pnpm run security:gate`: PASS; zero secrets and zero unmitigated findings.
- `git diff --check`: PASS.
- The clean environment's incremental TypeScript cache omitted `dist` modules; tests passed after a non-incremental TypeScript compile. This was a local build-cache issue, not a test or source failure.
- GitHub exact-head CI has not yet run for the integration head.

## Next action and merge gate

Push the existing branch with the integration commit and AIPOS checkpoint, verify all required CI at the resulting exact SHA, and obtain fresh independent approval from `gatinurshalisa-tech`. Do not merge, deploy, activate PAPER orders, or change authority before those gates pass.

No deployment, order activation, production mutation, or protected-main merge was performed.
