# Handoff — Windows stable publish impact filter (2026-12-02)

## Current status (updated 2026-12-03)

- PR #3413 remains OPEN / Draft. The branch is synchronized with current `main` at `ae2c18172c99e3566abca32b0796a02dd911b47e` by merge commit `9847c9825799635259d04a6f10c131693e1d26ff`; the implementation and review findings were unchanged by the sync.
- After synchronization, the four focused Windows test files pass 45/45, including the mutation suite. `npm run preflight`, workflow authority-map validation, action-pin validation, platform-independent-test validation, and `git diff --check` also pass.
- These are local results before this AIPOS reconciliation commit. Exact-head CI for the eventual PR head and fresh non-author review remain pending. Keep Draft. Do not dispatch a release workflow.

## Historical review and implementation record

The entries below describe the earlier `d68b8ac3` review snapshot; the current branch/base state is listed above.

## Historical work snapshot

- Work order: `WO-OPS-20261202-WINDOWS-STABLE-PUBLISH-ON-APP-CHANGE`, supplied in Draft PR [#3412](https://github.com/cinamoncandy/NUSA/pull/3412). The source work order has since merged.
- Implementation branch: `codex/WO-OPS-20261202-WINDOWS-STABLE-PUBLISH-ON-APP-CHANGE`.
- Implementation base: `1728911d4a728badbbd20f699af4685dc187e61d`.
- Latest main SHA observed during this reconciliation: `69cccfa8970e8c5511410a2344310920361a8cca`. Earlier follow-up observed `8997cad08abfaf552dd9132b2a7473272d96f379`. This record does not claim the PR branch is synchronized to latest main; check the live PR/base comparison before a Ready decision.
- Initial implementation commit: `b32a204c27e415848e27794745ac5c7f2c75b6bb`.
- CRLF normalization regression commit: `6313f5d01` (followed the earlier workflow line-ending test commit `600b277a7201e9ab4a6f754202ba823492376195`).
- Draft implementation PR: [#3413](https://github.com/cinamoncandy/NUSA/pull/3413). Do not mark Ready, merge, or dispatch a release without owner direction.

## Implemented contract

- Only fresh successful `workflow_run` events that pass existing exact-main checks reach automatic path classification. The stale-run skip remains before checkout and classification.
- The resolver reads the `nusa-windows` release `targetCommitish`, compares it with the exact source SHA via GitHub's paginated compare endpoint, then calls `scripts/windows-release-impact.js`.
- GitHub documents changed files as limited to comparison page 1 and at most 300 files for a comparison. The classifier checks compare-page metadata and publishes if the file list reaches the cap. Source: https://docs.github.com/en/rest/commits/commits#compare-two-commits
- A skip requires a nonempty complete file list where every changed path and rename source is positively classified non-app: `docs/**`, `research/**`, `.aipos/**`, root `*.md`, `scripts/alpha-lab/**`, and `tests/**` (the package build excludes tests). `apps/cloud/**` and `apps/mobile/**` remain app-affecting.
- Unknown/app paths, malformed or empty lists, missing/invalid release baseline, API errors, compare states that do not prove ancestry, unexpected later-page file lists, and potentially truncated lists select publish.
- `workflow_dispatch` bypasses path classification and always publishes. Existing `source_sha`, exact-main, exact-commit CI evidence checks, permissions, concurrency, action pins, build, signing/secret handling, and publication steps remain in place.
- Resolve is read-only. A skip is a successful resolver result with a fixed reason in the job summary.

## Historical CI failures (fixed)

These failures belong to their listed SHAs and are retained as history. They are not current blockers for the later reviewed head `d68b8ac3f4450f1edf9f9eb910e670c543d1d329`.

- Run `46895060626`, head `90f9a34bebf5b189e404cfe10e56b430f5a2ac5`: Windows workflow-text assertions assumed LF while Windows supplied CRLF. The workflow/release behavior was not implicated; the test was corrected.
- Run `46909111236`, head `7b9e336531def83706788ec2787936e67428f025`: repository portability validation found an absolute sandbox path in AIPOS records. Those path strings were removed.
- Run `46910268781`, head `c762268581afbc41d8e02294b1e8ada09010ed04`: the mutation fixture assumed LF on Windows. It now normalizes line endings.

## Latest exact-head validation

- The supplied non-author review covers head `d68b8ac3f4450f1edf9f9eb910e670c543d1d329` and reports `ACCEPT WITH CONDITIONS`, with 0 P0, 0 P1, and one P2 about distinguishing historical AIPOS records from current status. The review says the CRLF finding is resolved and the workflow safeguards remain intact.
- The reviewer reports exact-head GitHub CI 6/6 PASS for `d68b8ac3`: CI `46920878729`; Actual PAPER `46920878641`; Read-only Broker `46920878619`; LIVE Capability `46920878856`; LIVE Activation `46920878867`; LIVE Transport `46920878625`.
- The implementation author reported focused Windows tests 45/45, the CRLF-removal negative control failing as intended, `npm run preflight` with `NODE_PATH` resolving locked js-yaml 4.3.2 passing all five components, strict YAML parsing of 873 files, and authority-map (55), action-pin, platform-independent, portability, AIPOS drift, and conformance checks passing.
- The reviewer did not independently rerun local tests, mutation tests, or preflight. Direct pnpm commands were blocked because the configured user-data directory could not be created; no dependencies were installed. The documented `node scripts/generate-aipos-current-truth.js --stdout` fallback passed.
- This handoff and the AIPOS state distinguish author-reported local results from the reviewer's exact-head GitHub CI observation and retain earlier CI failures under their original SHAs.

## Limits and safety

- The GitHub workflow itself was not dispatched; no live release target or publish was triggered, and no release/tag or installer was modified.
- The classifier has no network or filesystem writes. API uncertainty selects publish only after exact-main authorization is verified; failure of exact-main verification still blocks release.
- The compare endpoint's actual behavior was not independently exercised; count and pagination cases were fixture-tested.
- No host deployment, service, order path, risk/capital policy, secret/signing path, or authority boundary changed. Safety remains `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`.

## Next permitted action

The latest supplied review on `d68b8ac3` returned `ACCEPT WITH CONDITIONS`. Its P2 is addressed here by recording the three earlier CI failures under their original SHAs and separating author-reported local checks from the reviewer's exact-head CI and unrerun local tests. This AIPOS-only reconciliation changes the PR head; verify CI on the resulting exact head and obtain a fresh non-author review before any Ready decision. Keep Draft. Do not merge or dispatch a release.
