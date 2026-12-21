# NUSA WIP/Lease keyless recovery — review draft

Status: design only; not an approved implementation or a migration authorization. This review update does not extend any expired code-work exception.

## Verified situation

- Latest checked `main`: `fe68fee628386dacac3866892a94334219fb7172`.
- WIP state ref: `d3460f1250d1ae0cef5b876e5e548a6529fd07ab`.
- Bootstrap marker: `65bc289200a66196018dc772ad7817c7e74a9753`.
- The current state commit is unsigned (`verified=false`, `reason=unsigned`, `verified_at=null`). The merged migration's trusted-time guard must not be weakened or rerun against it.
- Source-verified in `/workspace/NUSA-wip-latest-main`: schema v2 has the regular lease state. Recovery schema v3 has an exact top-level `recovery` object with only `kind`, `previousStateSha`, `migrationId`, and `migratedAt`; it has no workflow-run or checkpoint fields. Do not change this schema for a quarantine witness.
- The current migration implementation requires a valid signed state commit (`verification.verified=true`, `reason=valid`) and GitHub `verified_at` at least 3,900,000 ms old. It runs the existing PASS preflight, disables and verifies the mutation variable before a write, then writes a non-force child and verifies the exact encrypted read-back. The current unsigned state fails this migration's verification gate.
- Owner-provided PowerShell output shows no key in the current environment variable or `$key` variable. `prepare-request` stops with `ENCRYPTION_KEY_INVALID` before contacting GitHub. This does not reveal whether the write-only Actions secret matches the state.
- Owner record PR #3634 merged into `main` at `0c5b99057712587c4e8d0a2a034e58a3d7fe488f` after exact-head CI and a non-author approval. The merged owner record authorizes the existing recovery/claim path only when key/state concordance is established; it says an unrecoverable key requires a separately reviewed recovery design.
- Read-only PR #3643 (the key-concordance probe) merged at `c5e1cbea601da2c6cc7a7bd47672e3d03796da61`; exact-head CI and non-author security review passed. Its single hosted probe, run `50560251790`, returned `STATE_UNREADABLE` at `2026-12-20T01:19:35.8683279Z`. This result cannot distinguish a wrong/missing key from damaged ciphertext.
- Latest GitHub GETs still show state ref `d3460f1250d1ae0cef5b876e5e548a6529fd07ab` and marker ref `65bc289200a66196018dc772ad7817c7e74a9753`. No second probe or state mutation was performed. The GitHub App cannot read state-branch protection; branch protection and bypass controls remain unverified here.
- The one-time exception in the merged probe work order expired at `2026-12-20T00:00:00Z` and covered only the read-only probe. It does not authorize keyless recovery implementation or another state write.

## Proposed sequence

### 1. Completed read-only secret/state concordance probe

The separately reviewed owner-only probe is already merged and its one authorized dispatch is complete. Run `50560251790` returned `STATE_UNREADABLE`; it does not establish whether the configured key is wrong or the ciphertext is damaged. The local PowerShell session also lacks the key. Do not rerun the probe, create a claim, or infer concordance. A successful probe would not recover the key for the local machine.

### 2. If the Actions secret does not match the state

First distinguish this case using a separately reviewed owner-only runner diagnostic. The GitHub Actions secret is write-only; neither `gh secret list` nor repository APIs can recover its value. The existing local migration is not a way to retrieve it. If it does not decrypt the state, the current key-loss migration is still blocked by the unsigned-commit guard.

The following quarantine path is only a design candidate. It is not approved by the existing work order and must not be added as an alternate success condition to the current migration. A separate ADR/work order, security review, owner authorization, and exact-head validation would be required before implementation:

1. A separately authorized, reviewed, owner-controlled checkpoint workflow performs only GET reads. It drains or verifies the absence of queued/in-progress WIP Lease mutation runs, checks mutation is exactly false, validates canonical state-tree/envelope structure without decrypting, and captures the exact state and marker SHAs. The result is tied to an immutable GitHub Actions run ID and recorded in a reviewed owner-record commit on `main` after the observation. The record includes the checkpoint run ID, state SHA, marker SHA, main SHA, mutation-disabled result, and whether any mutating run was queued or active; it contains no ciphertext or lease payload. The GitHub-verified timestamp of that signed owner-record commit is the conservative checkpoint time because that commit is created after the workflow observation. A run `created_at` or `run_started_at` alone is not sufficient.
2. A later, separately authorized apply checks that at least 3,900,000 ms elapsed from the exact checkpoint record commit's GitHub `verification.verified_at`, and that this signed commit records the same checkpoint run and state/marker SHAs. It GETs both refs again and requires exact equality with the recorded SHAs, confirms the mutation variable is false, reruns the current PASS preflight, and verifies the state branch rules prohibit force-update/deletion and admin bypass. Any missing evidence, ref drift, branch-protection uncertainty, queued/in-progress mutating run, failed check, or insufficient age refuses without writes. The unchanged state SHA plus non-force/no-delete protection must prove no state write occurred during the whole wait; otherwise the design is invalid.
3. Only after all checks pass, append one recovery state as a non-force child of the exact observed SHA, using only a state shape already accepted by the current canonical validator. Preserve the previous ciphertext and keep the marker unchanged. Preserve the existing state provenance fields (`previousStateSha`, `migrationId`, and `migratedAt`) where required by the current schema; do not add a workflow run ID or other new property without an explicit schema revision and independent review. Verify the exact read-back with a newly generated 32-byte key.
4. Save that fresh key to a protected owner-controlled password manager before apply. Replace the Actions secret only after successful read-back. Keep mutation disabled until a fresh status response is decrypted locally; then issue only the already authorized research claim.

The 65-minute quarantine is a candidate recovery control, not an approved bypass or established equivalent to signed-commit verification. The signed checkpoint is a proposed new trusted-time witness; the existing migration guard must remain unchanged. An independent security reviewer must establish that the checkpoint record is cryptographically and temporally after the exact-ref observation, that the state ref cannot be force-updated/deleted or bypassed, and that no queued/in-flight owner workflow can write after the checkpoint. The reviewer must verify the 60-minute lease TTL from current code and account for the 5-minute margin, request replay, CAS behavior, and all branch-protection settings. If any assumption cannot be proven from the current system, recovery stays blocked. The old state remains in Git history.

## Required independent review and tests

- Review the timing witness, source of trusted timestamps, state-ref protection check, and exact-head concurrency handling.
- Synthetic tests cover missing/invalid run records, wrong actor/workflow/ref, age just below/at/above the threshold, changed state/marker refs, mutation enabled, failed preflight, unprotected/unknown ruleset, malformed tree/envelope, CAS conflict, idempotency, and key confidentiality.
- Verify the workflow never logs an encryption key, request envelope, plaintext state, or lease details; status is GET-only; apply is non-force and emits no claim.
- Preserve the existing migration tests and require fresh exact-head CI plus a non-author review before any apply.
- Resolve the PR validation-trigger conflict before updating a PR branch; do not suppress or weaken its checks as a shortcut.

## Separate validation blocker

PR #3643's owner authorization explicitly covered its existing public-market/PAPER validation trigger, and that exact head's checks passed. That scope does not automatically authorize the same trigger for a new keyless-recovery PR. Before publishing a new implementation head, the owner must explicitly approve its current required validation effects; required CI, safety gates, and independent review must stay intact. Do not suppress or weaken the workflow to avoid the trigger.

## Explicit non-actions

This is a design-only proposal. It does not authorize a checkpoint run, state migration, secret replacement, mutation enablement, claim, market-data research, PAPER operation, deployment, or trading. No market data was accessed while preparing it. Current-main metadata was read at `fe68fee628386dacac3866892a94334219fb7172`.
