# NUSA main handoff — breadth staged-look review fixes (2026-11-29)

## Current work

- Work order: `WO-RESEARCH-20261128-CODEX-BREADTH-LOOK-WORKFLOWS`
- Existing Draft PR: [#3359](https://github.com/cinamoncandy/NUSA/pull/3359)
- Branch: `codex/breadth-look-workflows-20261128`
- Prior PR head: `c1d2ca109489c6e74f36c14e93217e838840715c`; its CI passed, but it does not validate the follow-up changes.
- OWNER asked Codex to resolve the latest independent review findings on the existing PR.

## Review fixes

1. Placebo switch count now includes the initial cash-to-invested entry. This aligns the fixed switch count with `equityCurve`, which charges that entry. The deterministic synthetic L90 fixture now returns `DEFENSIVE_ONLY_PASS` with 9,819 placebo wins (previously it failed condition 5 under the mismatched switch count).
2. HTTP 404 for a fixed market now fails the fetch rather than producing an empty market history that could silently alter the registered universe.
3. The AIPOS state now distinguishes the prior successful head from the pending review-fix head, correcting the stale CI status.

## Scope and safety

- Changes stay within the existing breadth research script, synthetic tests, and the work order/state/handoff records.
- No pre-registration, thresholds, seed, dates, costs, host, app, order path, or authority changes.
- `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY` remain unchanged.
- No real Upbit fetch/look or historical candle values were read. API-path tests use mocked responses only.

## Validation and next step

- `node --test tests/alpha-lab-breadth-look.test.js`: PASS, 21/21; synthetic candles and mocked Upbit responses only.
- `node --check`, `git diff --check`, all five direct `preflight` component scripts, workflow authority/action-pin, AIPOS YAML/provenance/drift/conformance, and architecture-truth validators: PASS.
- `pnpm run preflight` and `pnpm run aipos:*` could not initialize because the sandbox denied creation of its pnpm user-data directory; equivalent Node scripts passed directly. `validate:full` was not run.
- The first exact-head CI attempt failed repository portability validation because the AIPOS notes contained a sandbox-specific absolute home path. That path has been removed; the corrected follow-up head needs fresh exact-head CI.
- Keep PR #3359 Draft until fresh non-author review; no merge, release, or host action.
