# Handoff: P2 root TypeScript check deduplication

## Scope and current state

- Work order: `WO-OPS-20261219-ROOT-TSC-DEDUPE` (related to Issue #2118).
- Branch: `codex/wo-ops-20261219-root-tsc-dedupe`; current main `9e2cafeb2ce0af9d56c771b61da1f78256f256a4` is integrated at branch sync commit `0253d5f0cb39c940319b7537fa6594db93747c78`.
- The package/CI/test diff is present in the working tree and is not committed or opened as a PR.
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
- Focused test `node --test tests/ci-efficiency.test.js`: 4/4 PASS on the implemented working diff.
- Direct preflight, architecture, AIPOS, safety, Android contract, repository portability, and `git diff --check`: PASS.
- `NUSA_CHANGED_TEST_BASE=origin/main node scripts/run-changed-tests-fast.js` ran before the source diff was committed, so it found no committed changed tests; do not count it as a passing changed-test result.
- The predecessor NEXUS run `root-tsc-dedupe-20261219` remains immutable with `verify FAILED:2`; no attempt was reset. The mobile workspace dependency link is present, and task-local Corepack pnpm 11.7.0 now works with `NODE_USE_ENV_PROXY=1`.
- Local typecheck and `validate:full` have not yet been rerun. Exact-head CI has not started. Local emitted build is not a separate pre-PR command in this work order; canonical CI Build must prove it. Workspace capacity remains 135 MiB and about 4,060 free inodes.

## NEXUS and next action

NEXUS run `root-tsc-dedupe-20261219` records baseline and implementation as DONE and `verify` as FAILED after two attempts. It remains unchanged. After the package-manager repair and latest-main integration, the owner explicitly instructed resolution of the blockers; successor run `root-tsc-dedupe-continuation-20261219` is recorded in the work order and must cite the predecessor. The successor records changed setup and base; it does not edit the predecessor's retry history.

Run guarded mobile typecheck, `validate:full`, focused regression tests, and `git diff --check`. If they pass, commit/push the current code, open a Draft PR, and obtain exact-head CI plus a fresh non-author Validator. Capture after-change timing from exact-head CI before claiming a productivity gain.

Safety remains `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`.
