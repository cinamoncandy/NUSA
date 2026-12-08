# ADR-OPS-20261208: GitHub-native WIP/Lease candidate

**Status:** OWNER-APPROVED IMPLEMENTATION CANDIDATE, 2026-12-08. This does not authorize activation, shadow use, cutover, merge, release, deployment, or branch-protection changes.

## Decision

Implement the bounded WIP/Lease candidate described by `WO-OPS-20261208-GITHUB-WIP-LEASE-REPLACEMENT.yaml` using GitHub Actions and a dedicated Git state ref. The workflow is manual and owner-only. Its mutation path remains disabled until the owner separately verifies repository protections and explicitly enables it.

The state transition uses compare-and-swap against the exact observed ref SHA. A GitHub Actions concurrency group alone is not treated as the capacity lock. Conflicts retry a bounded number of times; unresolved conflicts fail closed.

## Contract

- A fixed maximum of two active repository-work claims.
- One-hour lease TTL, derived from GitHub's REST `Date` response; an absent or invalid clock refuses mutation.
- Stable GitHub workflow run ID for idempotent retries.
- Duplicate work item, branch, conflict key, or capacity exhaustion refuses admission.
- Read, claim, renew, and release require the repository owner and the default `main` ref. Mutations also require an explicit repository variable.
- No scheduler, automatic task selection, code execution, PR creation, merge, release, deployment, or trading permission.

## Boundaries

This is not a Cloudflare retirement or WIP caller migration. Existing Worker/Coordinator paths remain unchanged until separate equivalence evidence and owner-authorized shadow/cutover stages are complete. The current candidate is not evidence that the existing coordinator has been replaced.

The repository-scoped `GITHUB_TOKEN` is not branch-scoped. Therefore the candidate stays disabled until the owner verifies protection for `main`, workflow files, and the state ref. This ADR does not assume branch-protection settings or grant authority to change them.

Safety remains `PAPER_ONLY / liveAuthority=NONE / productionMutationAllowed=false / aiAuthority=ZERO_AUTHORITY`.
