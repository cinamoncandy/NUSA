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

## Next

Verify exact-head CI for this AIPOS-only evidence update, then keep the existing PR #3787 Draft while the requested independent non-author review is pending. After a fresh review, route through the formal Validator/Audit/Release gates. Do not merge, deploy, or activate.
