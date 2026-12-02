# Handoff — Windows stable publish impact filter (2026-12-02)

## Current work

- Work order: `WO-OPS-20261202-WINDOWS-STABLE-PUBLISH-ON-APP-CHANGE`, supplied in open Draft PR [#3412](https://github.com/cinamoncandy/NUSA/pull/3412).
- Source work-order head at implementation start: `b329b26a984d3a137efb23e5ed393784b2a3cf7a`.
- Source work-order PR #3412 has since merged. Do not change that source PR, mark implementation PR #3413 Ready, or merge it without the owner's instruction.
- Implementation branch: `codex/WO-OPS-20261202-WINDOWS-STABLE-PUBLISH-ON-APP-CHANGE`.
- Base: `main` at `1728911d4a728badbbd20f699af4685dc187e61d`.
- Current `origin/main` at follow-up: `8997cad08abfaf552dd9132b2a7473272d96f379`. Compare reports main 28 commits ahead and this branch 8 commits ahead of the common base; GitHub reports the PR mergeable. The intervening main paths do not overlap the Windows workflow, classifier, or tests, so the branch was not churned just to synchronize.
- Initial implementation commit: `b32a204c27e415848e27794745ac5c7f2c75b6bb`.
- Windows line-ending regression test commit: `600b277a7201e9ab4a6f754202ba823492376195`.
- Independent review of head `2824ca38fca538d0f7721c5a57ebc05c644646fe` returned ACCEPT WITH P2, with no P0/P1. The three P2s were addressed and pushed to PR #3413. Query GitHub for the current exact head and CI because the AIPOS follow-up commit below changes the PR head.
- Draft implementation PR: [#3413](https://github.com/cinamoncandy/NUSA/pull/3413). Check GitHub for the current exact head after this handoff commit.

## Implemented contract

- Only fresh, successful `workflow_run` events that pass the existing exact-main checks reach the automatic path classifier. The previous stale-run skip remains before checkout and classification.
- The resolver reads the `nusa-windows` release `targetCommitish`, compares that SHA with the exact source SHA via the paginated GitHub compare endpoint, then calls `scripts/windows-release-impact.js`.
- GitHub documents that changed files are only in comparison page 1 and at most 300 are returned for the comparison. Later pages are used to paginate compare results; the classifier reads page 1's file list, verifies page metadata, and publishes if the file list reaches 300. Source: https://docs.github.com/en/rest/commits/commits#compare-two-commits
- The classifier also requires `ahead_by`, `behind_by`, and `total_commits` to be nonnegative safe integers, identical across compare pages, and consistent with `ahead`/`identical` status before a skip can be considered. Invalid or contradictory count evidence chooses publish.
- Skip requires a nonempty, complete list where every current path and rename source is positively known to be non-app: `docs/**`, `research/**`, `.aipos/**`, root `*.md`, `scripts/alpha-lab/**`, and `tests/**`. The package build configuration excludes tests. `apps/cloud/**` and `apps/mobile/**` remain app-affecting.
- Unknown/app paths, malformed or empty lists, missing/invalid release baseline, API errors, compare statuses that do not prove ancestry, unexpected later-page file lists, and possibly truncated lists choose publish.
- `workflow_dispatch` bypasses path classification and reports `manual_dispatch_always_publishes`; existing explicit `source_sha`, exact-main, and exact-commit CI evidence checks remain in the release job.
- Skip is a successful resolver result with a fixed reason in the job summary. Resolve remains read-only. The existing workflow permissions, concurrency, action pins, build, signing/secret handling, and publication steps were not widened or changed.

## Validation

- The first exact-head CI run (`46895060626`, head `90f9a34beb5f5b189e404cfe10e56b430f5a2ac5`) failed Windows validation and coverage jobs at `tests/windows-desktop-stable-release-workflow.test.js:59`: source-text assertions expected LF, but Windows checked out/read CRLF. This is a test portability issue; no workflow/release behavior failed. The five companion runtime/safety checks succeeded.
- Fixed the workflow test so every structural assertion runs against both the checked-out line endings and a forced CRLF round-trip; both variants are normalized before assertions. The targeted mutation test also normalizes the classifier source before matching guard text. Focused tests after this review's fixes: 44/44 passed across the classifier, targeted mutations, release workflow, and updater. `tests/aipos-current-truth.test.js`: 6/6 passed separately.
- Mutation checks are now reproducible in `tests/windows-release-impact-mutations.test.js`: 25/25 targeted guard removals were detected by running the classifier tests against each mutant. This includes malformed inputs, API failures, compare counts/page consistency, ancestry status, empty/truncated lists, rename handling, allowlisted paths, and unknown paths.
- Mocked workflow-step checks: docs-only skipped; app change, release API failure, compare API failure, and malformed compare response selected publish.
- Workflow YAML parsed successfully.
- `validate-workflow-authority-map.js`: PASS, 55 workflows; `validate-workflow-action-pins.js`: PASS; `validate-platform-independent-tests.js`: PASS.
- Workflow authority-map, action-pin, platform-independent-test, repository portability, Android release-contract, AIPOS drift, cross-AI conformance, work-order provenance, and zero-authority validators passed after this review's fixes. The changed state file parses with PyYAML. The strict AIPOS YAML validator is blocked because `js-yaml` is absent from the sandbox's existing `node_modules`.
- `pnpm run preflight` was attempted again but blocked because pnpm could not create its configured user-data directory outside the writable workspace (`ENOENT`). No dependency installation was attempted. `validate-aipos-yaml.js` could not run because `js-yaml` is absent from the existing `node_modules`; PyYAML parsed the changed state file.
- Exact-head CI for commit `7b9e336531def83706788ec2787936e67428f025` failed preflight because the portability validator found an absolute sandbox home path in this handoff and state record. Those path strings have been removed; new exact-head CI is required and has not yet completed.
- Exact-head CI run `46910268781` for `c762268581afbc41d8e02294b1e8ada09010ed04` passed preflight but failed the new mutation test on Windows because its source matcher assumed LF while checkout supplied CRLF. The mutation fixture now normalizes line endings before applying guard removals; another exact-head CI run is required.

## Limits and safety

- The GitHub workflow itself was not dispatched; no live release target or publish was triggered, and no release/tag or installer was modified. Exact-head CI must be checked on the latest pushed PR head; prior-head CI does not attest it.
- The classifier has no network or filesystem writes; workflow/API failures are converted to publish where exact-main authorization remains verified. Failure of exact-main verification still fails the resolver and blocks release.
- No host deployment, service, order path, risk/capital policy, secret/signing path, or authority boundary changed. Safety remains `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`.

## Next permitted action

The non-author review of PR #3413 head `0472d61a645e83ead71e471f7da031eab5d612b6` returned ACCEPT WITH P2, with no P0/P1. The compare-count metadata validation and 25/25 targeted mutation checks were accepted. The one remaining P2 was that the CRLF fixture was normalized before every structural assertion, so normalization could be removed without a direct counterexample.

The follow-up adds `assertWorkflowWithNormalizedLineEndings`, used by the shared structural-test helper, and a regression test that applies a multiline permissions assertion to forced-CRLF source: the assertion fails on raw CRLF and succeeds through the shared normalizer. A temporary mutation removing normalization makes this regression test fail with `ERR_ASSERTION`.

Local verification after this edit: the four focused Windows test files pass 45/45; the negative-control mutation fails as expected; `npm run preflight` with `NODE_PATH` pointing at the repository's locked js-yaml 4.3.2 package passes; workflow authority-map (55), action pins, platform-independent tests, repository portability, AIPOS drift/conformance, and CURRENT_TRUTH tests (6/6) pass. The strict AIPOS YAML validator passes using the locked js-yaml already in the pnpm store. The direct `pnpm run aipos:truth` attempt failed because pnpm could not create its configured user-data directory outside the writable workspace; the documented Node `--stdout` fallback succeeded.

Push this validated follow-up to the existing PR #3413 branch, then verify CI on the exact pushed head and obtain a fresh non-author review. Keep Draft. Do not merge, mark Ready, or dispatch a release.
