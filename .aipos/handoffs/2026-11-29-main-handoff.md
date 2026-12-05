# NUSA main handoff — breadth staged-look review fixes (2026-11-29)

## Staged fetch boundary follow-up

- A delayed stage previously requested candles up to the fetch time, including dates after that stage's final held day. Each fetch now requires `LOOK` (`L30`, `L60`, `L90`, or `L183`), checks that stage's opening time, and uses the next UTC midnight after its final held day as the API cursor. The workflow supplies `LOOK`; direct calls without a valid open stage fail closed.
- Upstream responses and supplied data containing a later candle are rejected, as are future fetch timestamps. Upbit's exclusive `to` boundary is an assumption that has not been verified against the real endpoint. No real breadth fetch or look was run.
- Synthetic and workflow-authority tests passed 46/46; repository preflight, workflow authority, action pins and inputs passed. Scoped lint reported two existing unused-variable warnings, with no errors. Exact-head CI and independent non-author review remain necessary after this change.

## Current work

- Work order: `WO-RESEARCH-20261128-CODEX-BREADTH-LOOK-WORKFLOWS`
- Existing Draft PR: [#3359](https://github.com/cinamoncandy/NUSA/pull/3359)
- Branch: `codex/breadth-look-workflows-20261128`
- Review-fix code head: `4683163f5e4bbbf39a128c96ffce8e965c070afa`; all six exact-head workflows succeeded (CI 46257420492, Actual PAPER Public-Market Runtime Evidence 46257420498, Read-only Broker Credential Integration 46257420494, Restricted LIVE Capability Surface Guard 46257420462, Restricted LIVE Activation Rehearsal 46257420469, and Restricted LIVE Transport Credential Readiness 46257420484). The AIPOS evidence-only reconciliation commit will require its own exact-head checks.
- OWNER asked Codex to resolve the latest independent review findings on the existing PR.

## Review fixes

1. Placebo switch count now includes the initial cash-to-invested entry. This aligns the fixed switch count with `equityCurve`, which charges that entry. The deterministic synthetic L90 fixture now returns `DEFENSIVE_ONLY_PASS` with 9,819 placebo wins (previously it failed condition 5 under the mismatched switch count).
2. HTTP 404 for a fixed market now fails the fetch rather than producing an empty market history that could silently alter the registered universe.
3. HTTP 200 with an empty candle array for a fixed market now fails with `UPBIT_EMPTY_MARKET_HISTORY`, rather than saving an empty file that silently shrinks the registered universe.
4. AIPOS now distinguishes the failed first CI attempt from the corrected code head and records the successful exact-head CI results.

## Scope and safety

- Changes stay within the existing breadth research script, synthetic tests, and the work order/state/handoff records.
- No pre-registration, thresholds, seed, dates, costs, host, app, order path, or authority changes.
- `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY` remain unchanged.
- No real Upbit fetch/look or historical candle values were read. API-path tests use mocked responses only.

## Validation and next step

- `node --test tests/alpha-lab-breadth-look.test.js`: PASS, 22/22; synthetic candles and mocked Upbit responses only.
- `node --check`, `git diff --check`, workflow authority validation (54 workflows), and `CI=true XDG_DATA_HOME=/tmp/nusa-pnpm-data pnpm run preflight`: PASS. The initial unconfigured pnpm attempts hit sandbox data-directory/TTY restrictions; the configured preflight passed. `validate:full` was not run.
- The first exact-head CI attempt failed repository portability validation because the AIPOS notes contained a sandbox-specific absolute home path. The path was removed before code head `9d0f7c5`. Code head `4683163f5e4bbbf39a128c96ffce8e965c070afa` then passed all six exact-head workflows: CI 46257420492, Actual PAPER Public-Market Runtime Evidence 46257420498, Read-only Broker Credential Integration 46257420494, Restricted LIVE Capability Surface Guard 46257420462, Restricted LIVE Activation Rehearsal 46257420469, and Restricted LIVE Transport Credential Readiness 46257420484.
- Keep PR #3359 Draft until fresh non-author review; no merge, release, or host action.
