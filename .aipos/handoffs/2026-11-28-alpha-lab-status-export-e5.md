# AIPOS handoff — Alpha Lab E5 status export (2026-11-28)

## Current work

- Parent work order: `WO-RESEARCH-20261128-CODEX-ALPHA-LAB-ENGINE`, status `IN_PROGRESS`.
- Subtask: E5 display-only Lab status export.
- Branch: `codex/alpha-lab-status-export-20261128`.
- Base branch: E1 `codex/alpha-lab-registry-20261128` at `4b6588a7041c9afa0fc4bc7ca856e3d58475db57` (included through a merge commit).
- Review-fix implementation commit: `bf541a670d3abca7bb56e063eb0a026de1c0d1be`.
- Draft PR: [#3360](https://github.com/cinamoncandy/NUSA/pull/3360). It stacks on E1 so it can reuse the hash-chain-validating registry reader. Keep Draft; no merge or release.

## Implementation

`scripts/alpha-lab/status-export.js` reads the prospective registry through E1's validated reader and emits schema version 1 JSON to stdout. Each entry contains only `id`, `shortNameKo`, `state`, `nextLookDate`, and `lastVerdictCode`. It omits prices, returns, orders, evidence hashes, alpha values, and other numeric research metrics. A hypothesis without a verdict reports `lastVerdictCode: null` and no numeric per-hypothesis value. Terminal outcomes have no next look. The host and mobile app are not wired here; their integration is a separate CORE/UI task.

## Verification

- `node --check scripts/alpha-lab/status-export.js`: PASS.
- `node --test tests/alpha-lab-status-export.test.js`: PASS, 4/4 synthetic temporary-registry cases.
- CLI JSON-only empty export parsed from an injected temporary registry path; the test does not depend on repository default data and does not create a registry file: PASS.
- `XDG_DATA_HOME=/workspace/.local/share pnpm run preflight`: PASS.
- AIPOS YAML, work-order index, provenance, `git diff --check`: PASS.
- Focused tests (4/4), scoped ESLint, repository preflight, AIPOS validation/provenance, and diff checks pass locally. Exact-head CI for the updated branch is pending.

## Limits and safety

No live registry rows, market data, prices, returns, orders, host code, or app code were read or changed. Missing registry is rendered as an empty list through E1's reader; corrupt registry causes an error and no JSON export. Stdout is the boundary for a separate consumer to choose its destination.

PAPER_ONLY / liveAuthority=NONE / productionMutationAllowed=false / realOrderAuthority=false / realTransferAuthority=false / aiAuthority=ZERO_AUTHORITY / FAIL_CLOSED.

## Next permitted action

Read the live checks on PR #3360, verify they match the new head SHA, preserve Draft status, and await independent non-author review. No merge, release, host, or app action.
