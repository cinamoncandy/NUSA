# Handoff — combined release authorization and cross-spawn unblock

## Decision and objective

- Combined work order: WO-OPS-20261205-RELEASE-UNBLOCK-INTEGRATION.
- Owner authorized on 2026-12-05: combine PR #3452's cross-spawn patch with PR #3261's bounded authorization-status reread in the existing #3261 branch.
- Owner also authorized the protected-path owner procedure only after all validation and review gates pass. The AI does not approve or merge; no branch-protection change has been made.
- Base main at start: 10bda0338d23141ea78e368977e179d853ac7d41.
- Existing branch: claude/audit-authz-reread-retry; PR #3261 is kept Draft during integration.

## Why the fixes are combined

- PR #3452 head 359b62348ecda4dfd94dbb4834aad260731543e4 had 8/8 exact-head checks pass, but its canonical Audit/Release run 47479497689 failed at Publish exact-head release authorization; merge was skipped.
- PR #3261 head fc93556daa9e755a46fdf099f9c85ade58e8a7a0 carried the bounded same-status-id reread, but its exact-head CI failed because the current main security gate found high advisory 1251581 in cross-spawn 7.1.0.
- This candidate includes the cross-spawn 7.1.2 range pin and exact-resolution test alongside the bounded status reread. It does not change the security gate, advisory exceptions, or release authorization criteria.
- The read-after-write explanation remains an inference, not a proven GitHub behavior.

## Local integration evidence

- Source commits merged without conflicts: audit retry candidate fc93556... and cross-spawn candidate 359b623...; integration merge commit d6574dae7c204a68e4241ac8a8119b2efb8011eb.
- Combined source had no merge conflicts. Focused release/security tests passed 30/30; Windows packaging and Oracle release-contract tests passed 43/43.
- Node 24 runtime check, repository portability, platform-independent test, Android release contract, strict AIPOS YAML, provenance, drift, cross-AI conformance, work-order index, architecture, repository truth, zero-authority, and safety-architecture validators passed.
- pnpm run preflight could not start because pnpm's configured store location is unavailable in this environment. The component validators above passed directly; no dependencies were installed.
- Combined candidate HEAD `ce9cf1cdfbc22401df78f808593ce11e3d7914e9` was pushed to PR #3261 while Draft. Its exact-head CI run `47486570696` failed at `validate-repository-portability` because these three AIPOS files contained a forbidden Unix home absolute path: this handoff, the combined state record, and the combined work order. No artifacts were opened. The path was removed in local correction commit `67b5ad04010a9d46db8258f234aa3b4a35733f20`; portability, strict YAML, AIPOS drift/conformance/provenance/index, architecture, repository-truth, zero-authority, safety-architecture, and `git diff --check` validations pass locally. Exact-head CI for the correction is pending. No CI requirement was waived.

## Protected path and release

- The PR modifies .github/workflows/autopilot-deterministic-audit-release.yml, which the S3a path rule treats as owner-only and NO_ACTION for the release bot.
- Owner authorized temporary branch-protection relaxation and owner manual merge after exact-head CI and fresh exact-head review pass, with immediate restoration of the prior protection rule.
- The assistant has not changed branch protection, approved, merged, or deployed.
- This dependency/release-workflow change is not an Oracle runtime deployment. Run post-merge exact-main checks; do not start host work.

## Next permitted steps

1. Push correction commit `67b5ad04010a9d46db8258f234aa3b4a35733f20` to the existing PR #3261 branch while keeping it Draft; update the PR body with the new exact head and CI status.
2. Confirm all applicable workflows pass on the final combined exact head; inspect failure logs only when needed and do not open artifacts.
3. Obtain a fresh read-only review of that exact combined head. Do not mark Ready or approve from the author session.
4. After the gates pass, the owner performs the authorized protected-path branch-protection step and manual merge, then restores the prior rule. Do not bypass CI or the S3a rule.
5. Once merged, mark #3452 superseded/close it only after verifying the combined merge contains its exact dependency patch; run post-merge main checks.

## Safety

PAPER_ONLY, liveAuthority=NONE, productionMutationAllowed=false, aiAuthority=ZERO_AUTHORITY, and fail-closed security/release checks remain unchanged. No host, secret, order, capital, or risk-limit action occurred.
