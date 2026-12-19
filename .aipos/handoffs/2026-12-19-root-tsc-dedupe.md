# Handoff: P2 root TypeScript check deduplication

## Scope and current state

- Work order: `WO-OPS-20261219-ROOT-TSC-DEDUPE` (related to Issue #2118).
- Branch: `codex/wo-ops-20261219-root-tsc-dedupe`; current main `9e2cafeb2ce0af9d56c771b61da1f78256f256a4` is integrated at branch sync commit `0253d5f0cb39c940319b7537fa6594db93747c78`.
- Implementation commit `abfbc26265c374e436cdd530bcecdfa49476773c` contains the package/CI/test diff. It is on the local branch and descends from the existing remote claim commit `b4c614f7b6fc6e2be7957eea6d6adb56cfcfa2e7`; it has not been pushed yet.
- Issue #2118 remains OPEN with HOLD. The owner's follow-up explicitly authorizes only this P2 duplicate-check slice; the issue and its label remain unchanged.
- No WIP/Lease state, trading runtime, order path, risk rule, authority, or production service was changed.

## Implemented diff

- Added `typecheck:mobile` and composed the existing full `typecheck` from root no-emit plus mobile no-emit checks.
- CI now runs mobile no-emit typecheck before the existing build. The build remains the single root emitted TypeScript compile and retains the changed-test gate.
- Local `release:check` now uses preflight, mobile typecheck, the existing build, and release readiness without repeating root `tsc --noEmit`.
- `tests/ci-efficiency.test.js` pins the composition and unchanged safety/coverage requirements.

## Evidence

- Baseline exact-main CI run `50452126718` on `11657a7e7d978695d8cac51f7e119591e17f5412`: validation job 165s; preflight 2s; Typecheck 23s; Build 22s. The Typecheck step did root and mobile checks; Build compiled the root again. This is one baseline sample.
- Latest-main comparison and sync: current main is `9e2cafeb2ce0af9d56c771b61da1f78256f256a4`; its four commits since baseline do not touch the three implementation files. A merge commit brought it into the task branch without rewriting the claim commit.
- Focused test `node --test tests/ci-efficiency.test.js`: 4/4 PASS on implementation commit `abfbc26265c374e436cdd530bcecdfa49476773c`.
- Direct equivalents of the full local gates passed on that source commit: mobile TypeScript no-emit, preflight, runtime, portability, platform-independent tests, Android release contract, AIPOS YAML and repository truth, architecture/research/surfaces, AI and safety architecture, AIPOS drift/conformance, safety invariants/inputs, and `git diff --check`.
- `NUSA_CHANGED_TEST_BASE=origin/main node scripts/run-changed-tests-fast.js` passed on the committed source diff: 1 changed test file, 4/4 tests.
- The predecessor NEXUS run `root-tsc-dedupe-20261219` remains immutable with `verify FAILED:2`; no attempt was reset. The owner-authorized successor `root-tsc-dedupe-continuation-20261219` recorded a failed `pnpm run` attempt caused by automatic workspace setup targeting the unavailable global pnpm data directory, then passed the direct-equivalent validation on implementation commit `abfbc26265`.
- Local mobile TypeScript check passed using `node_modules/.bin/tsc` directly. `pnpm run typecheck:mobile` attempted an automatic workspace install and failed at the unavailable global pnpm data directory; no install or lockfile changes occurred.
- No dependency installation, lockfile change, or emitted root build is claimed locally. Canonical CI Build must prove the emitted root compile and changed-test gate. The workspace had about 135 MiB and 4,060 free inodes at the last measurement.
- Exact-head CI has not started; independent validation and after-change CI timing are pending.

## NEXUS and next action

NEXUS run `root-tsc-dedupe-20261219` records baseline and implementation as DONE and `verify` as FAILED after two attempts. It remains unchanged. Owner-authorized successor `root-tsc-dedupe-continuation-20261219` cites it; its first verify attempt recorded pnpm's auto-install refusal and its second passed the equivalent direct checks on `abfbc26265c374e436cdd530bcecdfa49476773c`. Updating AIPOS evidence changes HEAD, so the successor must rebase and verify that resulting HEAD before publication.

Commit the validation record, rebase and rerun NEXUS verification on that exact HEAD, then push and open a Draft PR. Obtain exact-head CI and fresh non-author review. Capture after-change timing from exact-head CI before claiming a productivity gain. Keep the PR in draft until the independent validator has reviewed it; do not approve or merge it.

Safety remains `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`.
