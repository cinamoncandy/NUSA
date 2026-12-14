# ADR-OPS-20261208: GitHub-native WIP/Lease candidate

**Status:** OWNER-APPROVED IMPLEMENTATION CANDIDATE, 2026-12-08. The limited recovery on PR #3492 is assigned to Codex as sole implementer by OWNER comment #7671046542, superseding the earlier Claude assignment. Scope and expiry remain those of approval #7670629270 (through 2026-12-14T10:33:21Z). This does not authorize activation, shadow use, cutover, merge, release, deployment, or branch-protection changes.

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
- A random request ID and locally prepared issue time are encrypted with the request. The trusted GitHub API clock accepts issue times no more than five minutes in the future or seven days old; stale envelopes fail closed. Reusing the same envelope is idempotent during that validity window. Receipts remain retained for at least the full validity window plus allowed future skew before compaction is permitted.
- A missing state ref is not treated as empty state for mutation. `status` may report an uninitialized ref, but mutations fail with `STATE_REF_MISSING` unless this is the initial `claim` and the owner has temporarily set `NUSA_GITHUB_WIP_LEASE_BOOTSTRAP=true`. That claim also creates the `nusa-wip-lease-bootstrap` marker ref. If the state ref is later deleted while the marker exists, every read fails `STATE_REF_MISSING_AFTER_BOOTSTRAP` instead of reopening bootstrap; if the state ref exists without the marker, reads fail `STATE_BOOTSTRAP_MARKER_MISSING`. A failed marker write rolls the newly created state ref back. Both coordination refs must be protected against deletion and force-push.
- Duplicate work item, branch, conflict key, or capacity exhaustion refuses admission.
- Read, claim, renew, and release require the repository owner and the default `main` ref. Mutations also require an explicit repository variable.
- No scheduler, automatic task selection, code execution, PR creation, merge, release, deployment, or trading permission.

## Receipt capacity and recovery

- Status exposes the receipt count and an early warning beginning at 7,000 of 8,192 records.
- Claims stop at 7,680 receipts, reserving up to 512 slots for renew and release. When capacity is needed, mutations may compact only receipts older than the seven-day request-validity window plus five-minute clock skew. Compaction is safe because the corresponding encrypted request is then expired and is rejected before receipt lookup or operation execution. Active leases do not make an expired request valid again.
- Receipts still within the request-validity window are never evicted. If no expired receipt can be reclaimed, the mutation fails closed with `RECEIPT_CAPACITY_REACHED`.
- Status reports receipt count, capacity, and the cumulative `compactedReceipts` count.
- Recovery must not delete or reset the state ref. With the old key available, a rotation migration must disable mutation, capture the exact ref SHA, decrypt and validate state, retain still-active leases, re-encrypt under a new key, and update by non-force compare-and-swap. If the key is lost, use only the separately reviewed key-loss procedure in `ADR-OPS-20261214-WIP-LEASE-KEY-LOSS-RECOVERY.md`; it requires proof that every possible lease expired, starts a fresh encrypted epoch, invalidates old requests with a new key, preserves the old ciphertext in Git history, and leaves mutation disabled. Replacing the secret by itself is never recovery.

## Activation preflight

- `scripts/github-wip-lease-preflight.js` is read-only and run by the owner before activation. It verifies an active branch ruleset covering both coordination refs with `deletion` and `non_fast_forward` rules, an environment with at least one non-owner user or team reviewer, `prevent_self_review=true`, `can_admins_bypass=false`, and a custom deployment allowlist containing exactly the `main` branch, the environment key secret name, the absence of a leftover bootstrap variable, the workflow on `main`, and state/marker refs only when each read returns a valid matching ref plus SHA (present) or explicit 404 (absent). API errors, malformed identities, and one-sided refs fail closed.
- It runs locally with a repository-admin read token supplied in `GITHUB_TOKEN`. That token is more privileged than the workflow token and must never be committed, logged, or echoed. The workflow token cannot read rulesets or environment secrets, which is why the check is owner-run rather than an in-workflow step.
- Mutation additionally requires `NUSA_GITHUB_WIP_LEASE_PREFLIGHT=true`, set only after the preflight returns PASS. A missing or false value fails closed with `ACTIVATION_PREFLIGHT_REQUIRED`.
- Because a workflow that references a missing environment makes GitHub create it implicitly without protection, no dispatch, not even `status`, may occur before the protected environment exists and the preflight passes.
- The preflight never reads or prints a secret value and performs no writes.

## Key lifecycle and confidentiality

- Before any later rehearsal or activation, the owner must generate a random 32-byte key locally, keep a protected backup, create an active branch ruleset covering both coordination refs with deletion and non-fast-forward rules, create the nusa-wip-lease-state environment with a non-triggering user/team reviewer, `prevent_self_review=true`, `can_admins_bypass=false`, and a custom deployment allowlist containing only `main`, configure the environment secret, run the activation preflight to PASS, then set NUSA_GITHUB_WIP_LEASE_PREFLIGHT=true. None of these setup actions occur in this implementation candidate.
- Required environment reviewers who are not the triggering actor are mandatory, and GitHub forbids the actor that started a run from approving its own deployment. With only one maintainer identity, activation cannot complete; a second trusted maintainer identity is required both for the non-author review and for environment approval. Admin bypass must stay disabled, or that identity check is meaningless.
- Never put the key or plaintext lease details in source control, PR text, issues, workflow inputs, or public logs. Prepare and decrypt envelopes locally with the CLI helper; only the ciphertext crosses the GitHub Actions interface.
- Key loss makes existing state unreadable. Normal key rotation requires a separately reviewed owner-controlled decrypt/re-encrypt migration; key-loss recovery requires the distinct separately reviewed procedure in `ADR-OPS-20261214-WIP-LEASE-KEY-LOSS-RECOVERY.md`. Replacing the secret in place is not a recovery procedure.
- Encryption protects confidentiality and integrity of stored/request/response contents, but does not provide availability against a repository writer or conceal public activity metadata.

## Boundaries

This is not a Cloudflare retirement or WIP caller migration. Existing Worker/Coordinator paths remain unchanged until separate equivalence evidence and owner-authorized shadow/cutover stages are complete. The current candidate is not evidence that the existing coordinator has been replaced.

The repository-scoped `GITHUB_TOKEN` is not branch-scoped. Therefore the candidate stays disabled until the owner verifies protection for `main`, workflow files, and the state ref. This ADR does not assume branch-protection settings or grant authority to change them.

Safety remains `PAPER_ONLY / liveAuthority=NONE / productionMutationAllowed=false / aiAuthority=ZERO_AUTHORITY`.
