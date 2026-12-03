# Stage-only release skips persistent-state backup

Work order: WO-OPS-20261203-STAGE-ONLY-WITHOUT-BACKUP (merged docs-only PR #3421).
Implementation branch: WO-OPS-20261203-STAGE-ONLY-WITHOUT-BACKUP.
Base at implementation start: 0fcc707af0c16e9c8bbc1f6dd098e6087d69af25.

## Implementation

Only .github/workflows/oracle-paper-release.yml and tests/oracle-paper-release-workflow.test.js are changed by the implementation. The backup job is skipped only when toJSON(inputs.stage_only) is exactly the string true; missing, false, empty, or string-valued ambiguous inputs keep the backup. The release job proceeds after an intentionally skipped backup only when preparation succeeded, while all other runs still require a successful backup. Helper and controller activation retain their existing stage_only=false conditions. The final verdict maps only the intentional stage-only backup skip to a neutral successful prerequisite, and continues to evaluate the release receipt independently. The job summary identifies that backup as not required for stage-only.

Exact-main checks, exact-source CI checks, stale-run checks, helper proof, and staging are retained. No helper, host, secret, permission, authority, activation policy, or other workflow was changed. No host command, release, or workflow dispatch was run.

## Local validation

- node --test tests/oracle-paper-release-workflow.test.js tests/release-verdict.test.js: 46/46 passed.
- node scripts/validate-workflow-authority-map.js: passed (55 workflows).
- node scripts/validate-workflow-action-pins.js, node scripts/validate-platform-independent-tests.js, node scripts/validate-workflow-action-inputs.js, node scripts/check-runtime.js, node scripts/validate-repository-portability.js, and node scripts/validate-android-release-contract.js: passed.
- node scripts/validate-aipos-yaml.js: passed (878 files, strict parsing) with NODE_PATH pointing at the existing pnpm store copy of js-yaml.
- git diff --check: passed.
- The canonical pnpm run preflight wrapper was attempted but could not initialize pnpm's configured store (ENOENT under /home/agent/.local/share/pnpm); the workspace overlay was full. No dependency install or cleanup was attempted. The preflight component scripts were run directly as listed above.

Exact-head GitHub CI and independent non-author review are pending. The implementation PR must remain Draft until owner instruction; the author must not approve or merge it.
