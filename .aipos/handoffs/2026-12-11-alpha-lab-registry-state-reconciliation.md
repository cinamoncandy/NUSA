# Alpha Lab registry-state reconciliation — 2026-12-11

Draft PR: https://github.com/cinamoncandy/NUSA/pull/3516
Base SHA: `f771fb1b6d345051809f1aa60b3380401cf7836f`
Head when opened: `6c63f2f5b48d90d5fd43e6cf945224fd31da97dc` (AIPOS PR-reference sync creates a new head; exact-head CI must be checked on that final head).

## Result

The current main is `f771fb1b6d345051809f1aa60b3380401cf7836f`. GitHub confirms PRs #3355, #3447, #3358, and #3461 are merged. Each PR's exact head has six successful workflow runs. The formal review-submission list is empty for all four PRs.

## Changes

This follow-up updates stale AIPOS status references for E1, E4, strict-reader integration, and registry anchor initialization. It records the exact PR heads, merge commits, CI status, and the remaining review gate. The existing #3454 branch and the original dirty owner worktree are preserved.

## Verification

Local verification passed: Node runtime, repository portability, platform-independent test policy, Android release contract, AIPOS YAML (977 files, no duplicate keys), work-order provenance, AIPOS drift, cross-AI conformance, generated current truth, and `git diff --check`. `pnpm run preflight` could not run through the package-manager wrapper: pnpm 11.25 attempted the pinned install and refused the external `node_modules` symlink; no installation or deletion occurred. All five preflight components passed when run directly. The GitHub evidence check used PR metadata, exact-head workflow run metadata, and formal review-submission metadata. It did not open workflow artifacts/logs, production registry or checkpoint content, Actual PAPER artifact contents, sealed/protected data, or research outcomes. No experiment or implementation code was run or changed.

## Blockers

No qualified formal non-author review is recorded for the four merged PRs. Merge and CI do not prove independent acceptance. The Alpha comparison also remains blocked on the owner-approved preregistration, Coordinator WIP/lease, frozen approved data and CPU runtime, and independently accepted E1/E4 admission. No strategy improvement or experiment eligibility is claimed.

## Next action

A qualified non-author reviewer must assess the exact PR heads against the relevant contracts. Until that review and the remaining preregistration/runtime/data gates are recorded, keep research admission fail-closed and do not run the comparison.
