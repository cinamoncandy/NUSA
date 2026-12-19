# Handoff: P2 root TypeScript check deduplication

## Current result

- Work order `WO-OPS-20261219-ROOT-TSC-DEDUPE` is ready for owner review. Draft PR [#3639](https://github.com/cinamoncandy/NUSA/pull/3639) remains open; no approval or merge was made.
- Implementation head reviewed and validated: `a8e3c4aff176b7b670ef58a6a79592177d9c63d2`.
- Latest main is `a74e49529402d7c30c1e66d296747295af7b0806`. The PR is marked behind, but the five intervening main paths are the non-overlapping ship-release-freeze change; the task's package, CI workflow, and regression test are unchanged.
- Issue #2118 remains OPEN/HOLD. Owner authorization covers only this scoped P2 CI deduplication work.

## Change

- `typecheck:mobile` runs the existing mobile no-emit check.
- Full `typecheck` retains both root and mobile checks for direct callers.
- CI and `release:check` avoid a second root no-emit compile; the existing Build remains the root emitted compile and keeps its changed-test gate.
- `tests/ci-efficiency.test.js` now requires mobile typecheck in CI validation and rejects reintroduction of the standalone root `pnpm run typecheck` step.
- Focused regression suite: 4/4 PASS. Static AIPOS YAML and drift validation passed. The code diff passed `git diff --check`.

## Independent review and exact-head CI

- Fresh non-author review of code head `a8e3c4aff176b7b670ef58a6a79592177d9c63d2`: **PASS**. It confirmed the negative assertion catches root typecheck duplication and that Build, mobile typecheck, `release:check`, direct typecheck, safety and coverage gates remain.
- CI run [50478539286](https://github.com/cinamoncandy/NUSA/actions/runs/50478539286) passed on that exact code head. Validation, test gate, all four core coverage shards, coverage aggregation, and UI/E2E coverage passed; optional causal jobs were skipped by workflow conditions.
- The NEXUS run `root-tsc-dedupe-review-fix-20261219` has all six steps DONE and `verify` returned `ok: true` at the code head above. No GitHub formal review event was submitted.

## Measurements and limits

- Baseline exact-main run `50452126718`: validation 165s; Preflight 2s; root+mobile Typecheck 23s; Build 22s.
- Latest exact-code-head run `50478539286`: validation 162s; Preflight 2s; Mobile typecheck 8s; Build 20s. The relevant Typecheck+Build steps were 28s versus 45s in the baseline; total validation was 3s shorter.
- Earlier post-change run `50468490788` measured 107s for validation, so the job timing varies. These are individual samples and do not establish a p50/p95 or a population trend.
- The root local emit could not be completed because the workspace ran out of disk space (ENOSPC). Direct `node --test` against the co-located TypeScript tests also does not support the repository's extensionless TypeScript imports. Canonical exact-head CI passed. Generated ignored `dist` and partial cache files were removed; Git worktree is clean apart from this evidence edit.

## Safety and next step

- No lease state, key, runtime, order path, Risk rule, authority, or production service was changed. Safety remains `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`.
- Keep PR #3639 Draft for owner review. Do not approve or merge. WIP/Lease recovery and research-owned #3574 remain under their existing owner controls.
