# Upbit limit-buy FOK handoff — 2027-01-02

## Scope and safety

- Work order: `WO-CORE-20270102-UPBIT-LIMIT-BUY-FOK`.
- Base: `main` at `5befcf3125d6a140483bd937f4c632198aaac3d9`.
- The work is limited to request mapping in the existing dormant Upbit adapter and synthetic tests.
- Preserve `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`, and fail-closed defaults.
- No live credentials, exchange endpoint, actual order/cancel/transfer, production server/database, protected holdout, merge, or deployment.

## Evidence and bounded choice

- Issue #3772 item 7 reports that a partial limit BUY could leave a residual below Upbit's minimum sellable amount and notes the adapter already has a `time_in_force` field.
- No numeric threshold for “small entries” is specified. The scoped choice is FOK for every LIMIT BUY in this dormant adapter; LIMIT SELL and MARKET behavior remain unchanged.
- The normal production/default adapter remains mutation-disabled. Any test transport uses only a synthetic fake endpoint and fake credentials.

## Progress

- Branch claimed from current `main` at `5befcf3125d6a140483bd937f4c632198aaac3d9`.
- Commit `c4aae624e8bb8d9389f83ddb9a8075f653b4c029` maps every dormant-adapter LIMIT BUY to `time_in_force=fok`; LIMIT SELL and MARKET mapping are unchanged.
- The synthetic regression failed before the code change because FOK was absent, then the focused Upbit execution-port and REST-branch tests passed 19/19. Strict changed-source TypeScript compilation passed on TypeScript 5.9.3.
- Direct runtime, portability, platform-independent-test, Android, restricted-LIVE, safety-architecture, AI-zero-authority, AIPOS YAML/drift/cross-AI/provenance, repository-truth, and diff validators passed.
- The repository `pnpm run preflight` scripts pass when pnpm's automatic dependency installation is disabled and existing workspace modules are supplied. No dependency files or package manifests were changed. The direct AIPOS YAML parser available in the preinstalled sibling workspace is 4.3.2 while the lockfile requests 4.3.3; exact-lockfile validation remains outstanding.
- The implementation and AIPOS evidence are published to the existing branch. Draft PR #3787 is open against `main` at 0887d23a09c4e93a2bf47ca8bc52c796a941d79c; GitHub reported it mergeable at the last metadata check. Its current head's workflows were queued. No reviewer has been requested or submitted a review.
- The related #3783 exact-head CI completed successfully, but its independent non-author review is still absent. That PR is separate and is not modified by this work.

## Next

Draft PR #3787 is open against `main` at 0887d23a09c4e93a2bf47ca8bc52c796a941d79c and was reported mergeable at the last check. The required repository preflight scripts passed with dependency auto-install disabled. Local Git remains inode constrained (1 free inode). Verify exact-head CI for the final PR head and obtain an owner-designated independent non-author review before any merge/release consideration.

## Other current core gates

- #3759 and #3763 are OPEN/Draft at their exact recorded heads; their required workflow sets pass. Both have a reviewer request pending, but #3759's submitted reviews are dismissed and #3763 has no submitted review. No author-side review or approval was attempted.
- #3725 remains OPEN/Draft and its exact-head CI failed; #3738 remains dependent on #3725 and has no pull-request workflow run. No source pin or qualification gate was changed.
- #3783 is OPEN/Draft at `53afd2ca1a14d5359f2e70002963cc921300b9c7`; its exact-head workflows pass and no review is requested/submitted. It is independent of this FOK branch.
