# Alpha Lab status v2 server route (S3)

Work order: `WO-OPS-20261202-ALPHA-LAB-STATUS-V2-SERVE-AND-PHONE`.
Original S3 PR #3448 was merged at `2b6a304b9186d29c53c001510019c7eac4e756ff` before the fresh review fixes were applied.
Follow-up branch: `fix/alpha-lab-status-v2-review-findings`.
Follow-up base: `2b6a304b9186d29c53c001510019c7eac4e756ff`.
Follow-up code/test commit: `c4e3df3a95504d2510faf354c42f02c861bdce9d`.
PR: [#3449](https://github.com/cinamoncandy/NUSA/pull/3449), currently Draft. The exact checks for code head `c4e3df3a` passed; this state-documentation update moves the PR HEAD and requires a fresh exact-head check before review/Ready.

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

## Exact-head CI failure and repair

- The pre-fix exact PR HEAD `5b568348af9b10cb90facdfbb356f170425968a7` had `coverage-core-0` fail in `tests/mobile-alpha-lab-status.test.js`. Its static assertion required `/api/alpha-lab/status` and `handleAlphaLabStatusHttp(dashboardRequest` on one line, while the current authenticated route parses `path` and then awaits the handler in a block.
- Updated the regression assertion to locate that path's route block, require the awaited authenticated handler, and require schema URL extraction in that same block. `node --test tests/mobile-alpha-lab-status.test.js` passes 2/2 locally. The production route was not changed.
- The route assertion repair was pushed in `456ee42cb0acef3b2171ae85601ec327ec0494e8`. GitHub reported 7/7 PR-event checks successful, and manual CI run `47238470108` also completed successfully on that SHA. Those checks do not cover the follow-up fixes described below.
- A fresh review of `456ee42` requested changes: two P1s (stale handling skipped schedule-unverified evaluations; future-dated PUBLISHED evaluation points were accepted) and four P2s (cold-start retry throttle, runtime feature-flag shutdown, canonical JSON/type validation, and stale AIPOS evidence). The follow-up implements these repairs and tests the 36-hour boundary, stream-size limit, request timeout, and timer shutdown.
- Exact code-head verification: PR CI run `47242852457` passed on `c4e3df3a95504d2510faf354c42f02c861bdce9d`; Actual PAPER (`47242852172`), Read-only Broker (`47242852299`), LIVE Capability (`47242852295`), LIVE Activation (`47242852301`), and LIVE Transport (`47242852090`) also passed on that SHA. CI's two causal-regression jobs were skipped by their conditions. The auxiliary Autopilot Event Bridge run `47242851594` ended `startup_failure` with no jobs; it was not among the PR status checks. No artifacts were opened.
- The original PR #3448 is merged, but that merge does not include the review repairs. The follow-up PR #3449 remains Draft pending a fresh check of the documentation-updated HEAD and a fresh non-author review before Ready. Merge remains through the established bot path only.
- The connected `nusa-paper-codex` host is offline; the connected `nusa-datascale` host's role as the production app host is unverified. The v2 source flag remains disabled. The work order forbids changing host configuration or the network allow-list; enabling the raw-content source remains a separate owner decision.

## Current gate and remaining

The feature flag remains unset, so the production route returns the fixed 503 for v2 until the separately approved final source-read step. That later step must confirm the exact raw-content allow-list entry and then set the flag; neither is part of S3. Verify the final #3449 head's checks without opening artifacts, then obtain a fresh independent review before Ready. Merge only through the established bot path. Deploy only after merge and a confirmed production host/allow-list decision; keep S4 phone rollout separate until S3 is deployed.
