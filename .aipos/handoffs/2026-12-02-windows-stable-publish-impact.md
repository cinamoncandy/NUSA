# Handoff — Windows stable publish impact filter (2026-12-02)

## Current work

- Work order: `WO-OPS-20261202-WINDOWS-STABLE-PUBLISH-ON-APP-CHANGE`, supplied in open Draft PR [#3412](https://github.com/cinamoncandy/NUSA/pull/3412).
- Source work-order head at implementation start: `b329b26a984d3a137efb23e5ed393784b2a3cf7a`.
- Owner directed implementation of the work order while #3412 remains Draft; do not change #3412, mark this implementation Ready, or merge it.
- Implementation branch: `codex/WO-OPS-20261202-WINDOWS-STABLE-PUBLISH-ON-APP-CHANGE`.
- Base: `main` at `1728911d4a728badbbd20f699af4685dc187e61d`.
- Implementation commit: `b32a204c27e415848e27794745ac5c7f2c75b6bb`.
- Draft implementation PR: [#3413](https://github.com/cinamoncandy/NUSA/pull/3413). Check GitHub for the current exact head after this handoff commit.

## Implemented contract

- Only fresh, successful `workflow_run` events that pass the existing exact-main checks reach the automatic path classifier. The previous stale-run skip remains before checkout and classification.
- The resolver reads the `nusa-windows` release `targetCommitish`, compares that SHA with the exact source SHA via the paginated GitHub compare endpoint, then calls `scripts/windows-release-impact.js`.
- GitHub documents that changed files are only in comparison page 1 and at most 300 are returned for the comparison. Later pages are used to paginate compare results; the classifier reads page 1's file list, verifies page metadata, and publishes if the file list reaches 300. Source: https://docs.github.com/en/rest/commits/commits#compare-two-commits
- Skip requires a nonempty, complete list where every current path and rename source is positively known to be non-app: `docs/**`, `research/**`, `.aipos/**`, root `*.md`, `scripts/alpha-lab/**`, and `tests/**`. The package build configuration excludes tests. `apps/cloud/**` and `apps/mobile/**` remain app-affecting.
- Unknown/app paths, malformed or empty lists, missing/invalid release baseline, API errors, compare statuses that do not prove ancestry, unexpected later-page file lists, and possibly truncated lists choose publish.
- `workflow_dispatch` bypasses path classification and reports `manual_dispatch_always_publishes`; existing explicit `source_sha`, exact-main, and exact-commit CI evidence checks remain in the release job.
- Skip is a successful resolver result with a fixed reason in the job summary. Resolve remains read-only. The existing workflow permissions, concurrency, action pins, build, signing/secret handling, and publication steps were not widened or changed.

## Validation

- Focused tests: 32/32 passed, including `tests/windows-desktop-stable-release-workflow.test.js` and `tests/windows-desktop-auto-update.test.js`.
- Mutation checks: 25/25 targeted guard removals were detected by their corresponding tests.
- Mocked workflow-step checks: docs-only skipped; app change, release API failure, compare API failure, and malformed compare response selected publish.
- Workflow YAML parsed successfully.
- `validate-workflow-authority-map.js`: PASS, 55 workflows; `validate-workflow-action-pins.js`: PASS; `validate-platform-independent-tests.js`: PASS.
- AIPOS strict YAML (872 files), drift, cross-AI conformance, work-order provenance, repository portability, and zero-authority validators passed after these AIPOS records were added.
- `pnpm run preflight` was attempted but blocked because pnpm could not create its configured user data directory (`ENOENT`). No dependency-install retry was made.

## Limits and safety

- The GitHub workflow itself was not dispatched; no live release target or compare response was queried, and no release/tag or installer was modified. Exact-head PR CI is the next evidence source.
- The classifier has no network or filesystem writes; workflow/API failures are converted to publish where exact-main authorization remains verified. Failure of exact-main verification still fails the resolver and blocks release.
- No host deployment, service, order path, risk/capital policy, secret/signing path, or authority boundary changed. Safety remains `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`.

## Next permitted action

Verify GitHub checks for the current exact PR #3413 head and obtain a fresh independent non-author review. Keep the PR Draft unless the owner explicitly asks for Ready. Do not merge or dispatch a release.
