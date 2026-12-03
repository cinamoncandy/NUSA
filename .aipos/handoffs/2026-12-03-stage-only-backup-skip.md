# Stage-only release skips persistent-state backup

Work order: WO-OPS-20261203-STAGE-ONLY-WITHOUT-BACKUP (merged docs-only PR #3421).
Implementation PR: #3422, Draft.
Implementation branch: WO-OPS-20261203-STAGE-ONLY-WITHOUT-BACKUP.
Base at implementation start: 0fcc707af0c16e9c8bbc1f6dd098e6087d69af25.

## Implementation

Only .github/workflows/oracle-paper-release.yml and tests/oracle-paper-release-workflow.test.js are changed by the implementation. The backup job is skipped only when toJSON(inputs.stage_only) is exactly the string true; missing, false, empty, or string-valued ambiguous inputs keep the backup. The release job proceeds after an intentionally skipped backup only when preparation succeeded, while all other runs still require a successful backup. Helper and controller activation retain their existing stage-only guards. The final verdict maps only the intentional stage-only backup skip to a neutral successful prerequisite, and continues to evaluate the release receipt independently. The job summary identifies that backup as not required for stage-only.

Exact-main checks, exact-source CI checks, stale-run checks, helper proof, and staging are retained. No helper, host, secret, permission, authority, activation policy, or other workflow was changed. No host command, release, or workflow dispatch was run.

## Independent review follow-up

The independent review found three validation defects across the prior PR heads: an absolute runner-home path in this handoff, a line-based test mutation fixture that assumed LF endings, and an unquoted workflow summary command that made the workflow invalid YAML. The absolute path has been removed. The workflow fixture is normalized from CRLF to LF before line-based checks. The summary command now uses a YAML block scalar. The workflow tests parse the actual workflow with js-yaml from both LF and CRLF text and assert the parsed backup, release, verdict, and activation guards. The state entry was checked for the absolute path and has none.

The current PR head is the live head of PR #3422; do not use the prior head 25a11a5912a7fc758bee062a38aa50ab46258084 for review or CI evidence.

## Local validation

- node --test tests/oracle-paper-release-workflow.test.js tests/release-verdict.test.js: 48/48 passed, including LF and CRLF YAML parsing and a temporary CRLF workflow checkout simulation.
- node --test tests/oracle-backup-helper-proof.test.js: 2/2 passed; the workflow now parses as YAML.
- node scripts/validate-repository-portability.js: passed.
- Workflow authority map (55 workflows), action pins, platform-independent test validation, workflow action input validation, runtime, repository portability, Android release contract, AIPOS work-order provenance/drift/conformance, strict AIPOS YAML (879 files), and git diff --check: passed.
- The canonical pnpm run preflight wrapper was attempted but could not initialize pnpm's configured store (ENOENT while creating the configured store directory); the workspace overlay was full. No dependency install or cleanup was attempted. The preflight component scripts were run directly as listed above.

Exact-head GitHub checks and independent non-author review are pending after this follow-up. The implementation PR remains Draft; the author must not approve, mark Ready, or merge without owner instruction.

actionlint is not installed in this environment. YAML parsing uses the repository-pinned js-yaml dependency instead.
