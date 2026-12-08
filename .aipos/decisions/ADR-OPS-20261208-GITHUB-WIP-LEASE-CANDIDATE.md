# ADR-OPS-20261208: GitHub-native WIP/Lease candidate

**Status:** OWNER-APPROVED IMPLEMENTATION CANDIDATE, 2026-12-08. This does not authorize activation, shadow use, cutover, merge, release, deployment, or branch-protection changes.

## Decision

Implement the bounded WIP/Lease candidate described by `WO-OPS-20261208-GITHUB-WIP-LEASE-REPLACEMENT.yaml` using GitHub Actions and a dedicated Git state ref. The workflow is manual and owner-only. Its mutation path remains disabled until the owner separately verifies repository protections and explicitly enables it.

The state transition uses compare-and-swap against the exact observed ref SHA. A GitHub Actions concurrency group alone is not treated as the capacity lock. Conflicts retry a bounded number of times; unresolved conflicts fail closed.

## Contract

- Workflow dispatch accepts one AES-256-GCM encrypted request envelope; state and workflow receipts are encrypted before being sent to or stored by GitHub. The 32-byte key is supplied only as the nusa-wip-lease-state GitHub Environment secret NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY and is never stored in the repository.
- Authenticated encryption binds each envelope to its purpose and the fixed repository/ref/path context. Missing keys, malformed envelopes, wrong keys, wrong purposes, or authentication failures stop the operation.
- Public repository metadata remains visible: workflow actor and timing, state-ref update timing, commit count, and approximate ciphertext size. The encrypted payload does not hide that metadata.
- Both the original workflow actor and the actor who triggers or reruns a workflow must be the repository owner.

- A fixed maximum of two active repository-work claims.
- One-hour lease TTL, derived from GitHub's REST `Date` response; an absent or invalid clock refuses mutation.
- A random request ID is encrypted with the request; reusing the same envelope is idempotent across workflow reruns and repeat dispatches.
- A missing state ref is not treated as empty state for mutation. `status` may report an uninitialized ref, but mutations fail with `STATE_REF_MISSING` unless this is the initial `claim` and the owner has temporarily set `NUSA_GITHUB_WIP_LEASE_BOOTSTRAP=true`. After the first ref is created and verified, the owner removes that variable. State-ref protection must prevent deletion and force-push so a missing ref cannot silently reopen bootstrap.
- Duplicate work item, branch, conflict key, or capacity exhaustion refuses admission.
- Read, claim, renew, and release require the repository owner and the default `main` ref. Mutations also require an explicit repository variable.
- No scheduler, automatic task selection, code execution, PR creation, merge, release, deployment, or trading permission.

## Receipt capacity and recovery

- Status exposes the receipt count and an early warning beginning at 7,500 of 8,192 records. At 8,192, every new mutation, including renew and release, fails closed; prior receipts are never evicted.
- At the warning, stop starting new work and arrange the separately reviewed owner-controlled recovery migration before the hard cap. If the cap is reached, active claims expire within one hour but no new mutation can be recorded.
- Recovery must not delete or reset the state ref. A separately reviewed migration must disable mutation, capture the exact ref SHA, decrypt and validate state with the old key, retain still-active leases, create a new key, clear old receipts only as part of that key rotation, increment state generation, re-encrypt state, and update by non-force compare-and-swap. Verify the new state before replacing the environment secret; retire the old key so old request envelopes cannot be replayed. This candidate does not include or authorize that migration tool.

## Key lifecycle and confidentiality

- Before any later rehearsal or activation, the owner must generate a random 32-byte key locally, keep a protected backup, create the nusa-wip-lease-state environment, restrict its deployment branch to main, configure the environment secret, and verify its protection rules. None of these setup actions occur in this implementation candidate.
- Never put the key or plaintext lease details in source control, PR text, issues, workflow inputs, or public logs. Prepare and decrypt envelopes locally with the CLI helper; only the ciphertext crosses the GitHub Actions interface.
- Key loss makes existing state unreadable. Key rotation requires a separately reviewed owner-controlled decrypt/re-encrypt migration; replacing the secret in place is not a recovery procedure.
- Encryption protects confidentiality and integrity of stored/request/response contents, but does not provide availability against a repository writer or conceal public activity metadata.

## Boundaries

This is not a Cloudflare retirement or WIP caller migration. Existing Worker/Coordinator paths remain unchanged until separate equivalence evidence and owner-authorized shadow/cutover stages are complete. The current candidate is not evidence that the existing coordinator has been replaced.

The repository-scoped `GITHUB_TOKEN` is not branch-scoped. Therefore the candidate stays disabled until the owner verifies protection for `main`, workflow files, and the state ref. This ADR does not assume branch-protection settings or grant authority to change them.

Safety remains `PAPER_ONLY / liveAuthority=NONE / productionMutationAllowed=false / aiAuthority=ZERO_AUTHORITY`.
