# Upbit limit-buy FOK handoff — 2027-01-02

## Scope and safety

- Work order: `WO-CORE-20270102-UPBIT-LIMIT-BUY-FOK`.
- Base: `main` at `5befcf3125d6a140483bd937f4c632198aaac3d9`.
- The work covers request mapping in the existing dormant Upbit adapter and the core/storage terminal-cancel transition, with synthetic tests.
- `main` at task start was `5befcf3125d6a140483bd937f4c632198aaac3d9`; PR #3787 currently targets `main` at `0887d23a09c4e93a2bf47ca8bc52c796a941d79c`.
- Preserve `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`, and fail-closed defaults.
- No live credentials, exchange endpoint, actual order/cancel/transfer, production server/database, protected holdout, merge, or deployment.

## Evidence and bounded choice

- Issue #3772 item 7 reports that a partial limit BUY could leave a residual below Upbit's minimum sellable amount and notes the adapter already has a `time_in_force` field.
- No numeric threshold for “small entries” is specified. The scoped choice is FOK for every LIMIT BUY in this dormant adapter; LIMIT SELL and MARKET behavior remain unchanged.
- The normal production/default adapter remains mutation-disabled. Any test transport uses only a synthetic fake endpoint and fake credentials.

## Progress

- Branch claimed from current `main` at `5befcf3125d6a140483bd937f4c632198aaac3d9`.
- PR #3787 implementation head `e03f28562ae0f633205f273482c54135fa32e77b` already mapped every dormant-adapter LIMIT BUY to `time_in_force=fok`; LIMIT SELL and MARKET mapping remained unchanged. Its exact-head CI and all five companion workflows passed before this follow-up, and `sitinurjannah-bot` is requested as the independent reviewer.
- OWNER's #3772 item 36 follow-up states that Upbit may return terminal `cancel` after an accepted FOK order or a market buy with fills. Before this change, the synthetic FOK case made `replayRecovery()` return stale `ACCEPTED`: the transition error was swallowed, leaving the order active.
- Commit `aa47aaa5605b4ee1e01c8f2e8e531f7c0d7fea98` adds `ACCEPTED -> CANCELED` to the canonical execution table and its SQLite mirror. It leaves request shape, retry behavior, and fill processing unchanged. The storage mirror test now compares exact rows.
- After the change, six targeted execution/Upbit test files passed 42/42, including in-memory and SQLite recovery for FOK limit buy cancel, external limit sell cancel, market sell cancel, and a market buy canceled after a fill. Returned fill quantity and fill rows are preserved. Strict changed-source typecheck passed using TypeScript 5.9.3.
- Full root `tsc -p tsconfig.json` could not finish locally because this workspace lacks React and AsyncStorage packages/types for mobile sources. The focused strict compile passed. A temporary untracked symlink to existing sibling modules was used; no dependency install or package change occurred.
- Local diff check passed. The source follow-up is published on existing Draft PR #3787 at `0cfcccf5a6a6829f43701c0f21df5c81b11b7893`. Exact-head CI run `53292620958` and all five companion workflows passed. The initial CI attempt had one unrelated existing candle-retention performance-threshold failure (78.9804 ms against a 30 ms bound on Windows); the local test passed 7/7 and one rerun of that failed shard passed. No source changes were made in response to the transient performance failure.
- The requested independent reviewer `sitinurjannah-bot` has not submitted a review; the PR remains Draft. No order, credential, exchange call, fund movement, server/DB change, merge, or deployment occurred.
- Latest `main` is `54b6a798e4537cbd8006766c87025570739c4774`. The PR's changed paths do not overlap the paths changed on `main`, so this evidence-only update does not rebase or replace the existing source commit.

## Owner follow-up #3772 comment 49

- Owner reported synthetic findings (no real response or credentials): 408/418/other 4xx could be misclassified as definite rejection, ambiguous 429/5xx could leave a symbol blocked, a stalled order lookup could hold serial recovery, and a 418 venue-wide pause policy is needed.
- Commit `6544b17c5a107fba4a827b8d975c353aee941019` is a follow-up on the existing #3787 branch. It narrows definite submit rejection to 400/401/403/404 (excluding identifier conflicts), so 408/418/429/5xx and unrecognized statuses stay `UNKNOWN` and are never resubmitted from the adapter.
- The read-only REST client now aborts requests after a 30-second default or an explicitly validated positive override. A synthetic 5 ms stalled lookup test proves `getOrder` aborts and does not resolve the execution as rejected.
- `getOrder` maps only HTTP 404 with Upbit error name `order_not_found` to `ExchangeOrderNotFoundError`. `ExecutionService` closes `SUBMITTING` or `SUBMISSION_UNKNOWN` only when an explicit optional delay has elapsed and no exchange order id or fill has been observed. Default delay is null; no production threshold was selected because the official order-visibility interval is not established. Synthetic tests cover default, too-early, wrong status/code, prior id/fill, and SQLite restart.
- `closeNeverSent` closes only states proven to be before submission and refuses any execution that crossed into submission.
- Red/green evidence: before the fix a synthetic 408 returned `REJECTED`; after the fix the 408/418 cases return `UNKNOWN` and each makes one transport attempt. Six focused execution/Upbit suites pass 46/46; strict changed-source TypeScript no-emit passes. No live endpoint or credential was used.
- Direct unchanged preflight, AIPOS, architecture, restricted-LIVE, safety, provenance, and portability validators pass. Full root TypeScript check remains blocked by missing React and AsyncStorage types in mobile sources; no dependency was installed.
- The 418 venue-wide pause/resume contract is not solved by a process-local cooldown. No durable gate or guessed cooldown was added. This remains a live-activation blocker until a persistent pause and reviewed resume rule are defined and tested.
- At this checkpoint PR #3787 is still Draft, reviewer `sitinurjannah-bot` has no submitted review, and the new source head has not been pushed or CI-verified. The latest checked `main` is `54b6a798e4537cbd8006766c87025570739c4774`.

## Current next

Push the locally validated follow-up only to the existing #3787 branch. Verify new exact-head CI and leave Draft pending the independent review. Do not merge, deploy, activate, or choose a live never-arrived delay. Resolve the durable 418 pause/resume policy and the official order-visibility window before any live readiness claim.
