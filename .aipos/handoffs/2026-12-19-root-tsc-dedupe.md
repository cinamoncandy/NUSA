# Handoff: P2 root TypeScript check deduplication

## Scope and current state

- Work order: `WO-OPS-20261219-ROOT-TSC-DEDUPE` (related to Issue #2118).
- Branch: `codex/wo-ops-20261219-root-tsc-dedupe`; current main `9e2cafeb2ce0af9d56c771b61da1f78256f256a4` is integrated at branch sync commit `0253d5f0cb39c940319b7537fa6594db93747c78`.
- Implementation commit `abfbc26265c374e436cdd530bcecdfa49476773c` contains the package/CI/test diff. Evidence commit `919c247496255dd5d685b7d18cab2d5764a03924` is pushed to the task branch and is the initial PR head.
- Draft PR [#3639](https://github.com/cinamoncandy/NUSA/pull/3639) targets `main` at `9e2cafeb2ce0af9d56c771b61da1f78256f256a4`. Its exact-head CI and required companion checks passed on `919c247496255dd5d685b7d18cab2d5764a03924`; no independent review, approval, or merge has occurred.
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
- Exact-head CI run [50468490788](https://github.com/cinamoncandy/NUSA/actions/runs/50468490788) passed on PR head `919c247496255dd5d685b7d18cab2d5764a03924`. Validation took 107s; Preflight 2s; Mobile typecheck 5s; Build 15s; test 3s. All four core coverage shards passed (4:14, 5:09, 5:06, 6:17), coverage aggregation 1:29, and UI/E2E coverage 1:57.
- Companion checks passed on the same head: Actual PAPER runtime 4:24, read-only broker verification 1:11, restricted capability guard 59s, readiness 52s, activation rehearsal 1:04, Android release configuration 2:02, and read-only CI bridge 9s. Two optional causal checks were skipped by their workflow conditions.
- One before/after sample only: the baseline validation job took 165s with Typecheck 23s and Build 22s (45s combined); the after run took 107s with mobile typecheck 5s and Build 15s (20s combined). The measured validation job was 58s shorter. This is not a p50/p95 or a population trend.
- Exact-head CI is complete for the initial PR head. The AIPOS evidence update will move the PR head and requires another exact-head CI run. Independent validation remains pending; the PR stays draft.

## NEXUS and next action

NEXUS run `root-tsc-dedupe-20261219` records baseline and implementation as DONE and `verify` as FAILED after two attempts. It remains unchanged. Owner-authorized successor `root-tsc-dedupe-continuation-20261219` cites it; local `verify` and exact-head CI passed at `919c247496255dd5d685b7d18cab2d5764a03924` (CI run 50468490788). The new evidence commit changes HEAD, so rebase the successor, rerun guarded verify and exact-head CI, then keep the independent-validator step pending until a fresh non-author session reviews PR #3639.

Keep PR #3639 in draft. The immediate next action is to commit and push this exact-head CI evidence, rebase and rerun NEXUS verify and exact-head CI on the resulting PR head, then arrange fresh non-author validation. Do not approve or merge it.

## Independent review follow-up

- A fresh read-only review of PR #3639 head `1d28b13fb81cf2a29911c70cd955d62732d43a46` found one P2 gap at `tests/ci-efficiency.test.js`: the test required mobile typecheck and Build but did not reject a standalone root `pnpm run typecheck` step in the CI validation job.
- Added a regression assertion that keeps `pnpm run typecheck:mobile` required and fails if the root no-emit command is reintroduced in that job. Focused `node --test tests/ci-efficiency.test.js` passes 4/4 and `git diff --check` passes on the local change.
- The repair is not yet committed or pushed. NEXUS run `root-tsc-dedupe-review-fix-20261219` records the finding, implementation and focused test. Next: commit/push the test and this evidence update, run exact-head CI, then request a fresh review of the corrected head. Keep #3639 Draft; no approval or merge.

Safety remains `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`.
