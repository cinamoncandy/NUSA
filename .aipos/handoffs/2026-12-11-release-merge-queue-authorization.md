# Direct Release App authorization redesign — 2026-12-11

## Result

The owner asked to replace the queue-based design with a queue-free direct Release App merge. The isolated candidate now restores the existing canonical `repository_dispatch` Release path, keeps its `deterministic-release-main` serialization, and removes merge-group and queue-readiness behavior.

A successful `nusa/release-authorized` commit status is not the merge capability. The canonical Release job runs both deterministic gates, verifies exact PR/base/main state, requires repository Auto-merge disabled, validates all active canonical P0 issues against GitHub's complete `closingIssuesReferences` connection, and preflights complete review-thread state before publishing success. The same job's dedicated App token then rechecks those inputs and the exact latest status immediately before a SHA-pinned direct PR merge. The token has `pull-requests:write` and `statuses:write`, without `contents:write`. The merge result is checked for exact audited-base/head parents and main ancestry.

## Current hard blockers

- GitHub repository metadata currently reports `allow_auto_merge=true`. The redesigned Release path refuses to proceed until the owner disables Auto-merge and reads back `false`. No setting was changed.
- The active `main-app-only-updates` ruleset requires `nusa/release-authorized` and lists only the Release App as a pull-request bypass actor; GitHub reports `current_user_can_bypass=never`. The immutable-base path rule also classifies this PR's workflow/path-rule changes as owner-controlled bootstrap work. Repository ownership by itself does not authorize the current user to merge under these settings. The owner must choose the bootstrap access change; the path rule remains intact.

## Local evidence

- `node --check scripts/release-p0-blocker-closure.js`: PASS.
- Focused Node release-control/workflow suite: 99/99 PASS across P0 closure, path rule, canonical authorization order, workflow, App scope, HOLD, status readback, gate rehearsal, and authority map.
- Autopilot authorization and Release resolver TypeScript tests: 15/15 PASS via temporary `tsx` with TypeScript 5.9.3.
- All five `pnpm run preflight` component scripts passed when invoked directly. The `pnpm run preflight` wrapper attempted to install the full 912-package workspace and stopped with ENOSPC before running them.
- AIPOS strict YAML, work-order index and provenance checks passed. Safety architecture, AI zero-authority, architecture graph, research architecture, architecture-surface, AIPOS drift/conformance, safety invariant/input, and workflow YAML checks passed.
- All `validate:full` component scripts passed when invoked directly. The local shallow checkout lacks historical commit `f875980e4ff9111ab576f1e93294fae510d07167`; GitHub compare confirmed it is an ancestor of the recorded base (`ahead_by=8115`, `behind_by=0`), and repository-truth passed with that verified ancestry supplied. Build and full typecheck were not run.
- The `pnpm run preflight` and `pnpm run validate:full` wrappers could not launch because they tried to install the full 912-package workspace and hit ENOSPC; their component checks were run directly.
- Exact-head CI is pending; the redesigned candidate remains local and uncommitted. Prior merge-queue-head CI is not reused.

During local validation, the P0 helper's second diagnostic line on stdout was incompatible with workflow `jq` consumers. It now writes exactly one JSON value to stdout and sends its bounded diagnostic line to stderr; a CLI regression test covers the contract.

## Safety and state

PAPER_ONLY, `liveAuthority=NONE`, `productionMutationAllowed=false`, and `aiAuthority=ZERO_AUTHORITY` remain unchanged. No GitHub setting, status, queue entry, Release dispatch, merge, deployment, host action, or trading action was performed. PR #3517 remains Draft. No separate review was run per the owner's instruction; no self-approval or Ready transition occurred.
