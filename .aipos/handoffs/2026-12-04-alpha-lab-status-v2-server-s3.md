# Alpha Lab status v2 server route (S3)

Work order: `WO-OPS-20261202-ALPHA-LAB-STATUS-V2-SERVE-AND-PHONE`.
Branch: `WO-OPS-20261202-ALPHA-LAB-STATUS-V2-SERVE-AND-PHONE`.
Base: `f88470ea68e68b36d9932fd7f40b9aad168882b8`.
Implementation commit: `83befb3a7a946a78fb2a5e956f98c61c43ee5775`.
Draft PR: [#3448](https://github.com/cinamoncandy/NUSA/pull/3448), currently based on `f88470ea68e68b36d9932fd7f40b9aad168882b8`.

## Change

`GET /api/alpha-lab/status` continues to return v1 when `schema` is absent. Exactly one `schema=2` selects the separate v2 contract; unsupported or repeated `schema` parameters return 400 after the same GET/authentication checks. The v2 body is validated by `validateAlphaLabStatusSnapshotV2`; source or validation failures return only `503 {"error":"ALPHA_LAB_STATUS_UNAVAILABLE"}`.

The read-only source cache is pinned to the public `alpha-lab-status` branch and requests only its two publisher files. It checks canonical JSON, the publication schema, exact snapshot SHA-256, and published time; each response is bounded and times out. It refreshes every five minutes. A snapshot older than 36 hours is transformed to `recording.status=UNKNOWN`, published returns become `WITHHELD/RECORDING_STALE`, and review is removed. The host's outbound read is disabled by default and only starts if `NUSA_ALPHA_LAB_STATUS_V2_SOURCE_ENABLED=true`; no host setting or network allow-list was changed.

No market source, prices, registry, schedule, review ledger, recorder, publisher, workflow, deployment, host, phone, order path, permission, limit, capital, or authority setting was changed. Safety remains `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`.

## Validation

- Cloud handler/source synthetic tests: 13/13 pass using Node 24's TypeScript stripping with a temporary extension resolver.
- Focused TypeScript check of the changed server and its Cloud/contract dependencies: pass with temporary TypeScript 5.9.3 and Node 24 types in `/tmp`.
- Preflight component checks run directly: runtime, repository portability, platform-independent tests, Android release contract, and strict AIPOS YAML (894 files) all pass.
- `git diff --check`: pass.
- `pnpm run preflight` was not run. `pnpm exec` attempted workspace dependency auto-install and failed because its configured store path is unavailable in this workspace. No repository dependencies were installed.
- PR #3448 was opened Draft at `17bed7445e326ef7437d530f531c43c1b8bf46f4`; at that time, seven workflow runs were in progress and the PR was mergeable. The AIPOS reconciliation commit below will move HEAD, so those runs are not evidence for the resulting PR head.
- No real outbound source request, host test, workflow dispatch, CI artifact read, or deployment was performed.

## Remaining

The feature flag remains unset, so the production route returns the fixed 503 for v2 until the separately approved final source-read step. That later step must confirm the exact raw-content allow-list entry and then set the flag; neither is part of S3. After the AIPOS-only synchronization commit, fetch PR #3448's new exact head and confirm its own checks without opening artifacts, then request fresh independent review. Keep S4 phone rollout separate and do not mark Ready, merge, or deploy here.
