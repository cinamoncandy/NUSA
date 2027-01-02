# LIVE notional exact-cent validation handoff — 2027-01-02

## Safety and baseline

- Base/main at task start: `5befcf3125d6a140483bd937f4c632198aaac3d9`.
- Work order: `WO-CORE-20270102-LIVE-USD-CENT-VALIDATION`.
- Change is request-input validation only. Preserve `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `realOrderAuthority=false`, `realTransferAuthority=false`, `aiAuthority=ZERO_AUTHORITY`, and fail-closed defaults.
- No credentials, exchange calls, actual orders, funds, server, database, deployment, protected holdout, PR approval, or merge were used.

## Implemented and verified

- Issue #3772 documented that `Number.isSafeInteger(amount * 100)` rejects valid cent amounts due to binary floating-point multiplication. Reproduced 9,175 rejected values in the 100,000-cent range from USD 0.01 through USD 1000.00, including 0.29, 1.10, 1.15, and 4.35.
- `apps/cloud/src/liveBrokerTransportAdapter.ts` now rounds to integer cents, requires a safe positive integer, and round-trips cents to the exact original number. No request fields or policy changed.
- `apps/cloud/src/liveBrokerTransportAdapter.test.ts` covers the full 100,000 amount grid, fractional cents, non-finite/non-positive values, unsafe amounts, and the unchanged fail-closed adapter behavior.
- Implementation commit: `9fdc7d604e9db300fbcaa8f7b08bec3327e399a9`.
- Draft PR: #3783, head at the failing exact-head run `0d50993b5883aeeabe49a5817e9a20405b38d715`, base `5befcf3125d6a140483bd937f4c632198aaac3d9`.
- Focused tests: 5/5 pass (TypeScript 5.9.3 transpilation, Node 24 test runner); targeted strict TypeScript no-emit passes.
- Direct runtime, portability, platform-independent test, Android contract, AIPOS YAML/drift/cross-AI/provenance, safety architecture, AI zero-authority, restricted LIVE, and `git diff --check` validations pass.
- Exact-head CI run `53264858085` failed in Preflight: repository portability validation found the absolute Unix home path in this handoff's local pnpm failure note. The path has been replaced with portable wording, and `node scripts/validate-repository-portability.js` now passes locally. CI for the post-fix PR head is pending and must be checked separately.
- CI failure was in repository portability validation, not the cent validator or focused tests. No review is submitted or assigned yet; Draft remains required.
- The aggregate `pnpm run preflight` command could not start locally: root dependencies were absent, and pnpm auto-install failed while creating its user data directory. No install was attempted. Its component validation commands were run directly and passed.

## Open work and ownership

- #3772 item 1 (canonical Upbit request shape) remains unresolved and is outside this fix. This patch does not claim to make the request executable or solve multi-strategy orchestration.
- #3779 remains Claude Code-owned and unmerged; do not duplicate its SHADOW planner/ledger work. #3759 and #3763 remain open Drafts pending independent non-author reviews. #3725 remains blocked by exact-source requalification and #3738 depends on it.
- The external reviewer/validator for this new PR must be assigned through the repository's per-PR process. The author must not approve or merge this change.

## Next permitted action

Check exact-head CI for PR #3783 after the portability wording fix and obtain an independent non-author validator assignment through the per-PR owner process. Keep the PR Draft until review passes; preserve all safety and human-environment gates.
