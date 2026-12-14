# Handoff — GitHub WIP/Lease key-loss migration candidate (2026-12-14)

## Verified starting state

- Current `main`: `0fc7e0d1af8336d34f25d8901729922a3baa76be`.
- PR #3492 is merged; do not reopen or push to its old branch.
- `nusa-wip-lease-state` and `nusa-wip-lease-bootstrap` both pointed to `65bc289200a66196018dc772ad7817c7e74a9753` when read.
- State commit time: `2026-12-13T23:57:01Z`.
- The observed workflow failure was `ENCRYPTED_PAYLOAD_INVALID`, consistent with the state not authenticating under the currently configured key.
- No GitHub state-ref or secret write was performed by this implementation.
- PR #3565 is open from `codex/wip-key-loss-recovery-20261214`, based on the verified `main` SHA above. Resolve the latest SHA and runs from GitHub before review or integration.
- Exact-head CI and a fresh non-author review are required for the current head.

## Work in progress

Owner approved a separate key-loss migration implementation on 2026-12-14. The original key is not in this session. A new local candidate tool requires a fresh preflight, exact SHA, marker ancestry, a 65-minute trusted age floor, mutation-disable verification, non-force CAS, schema v3 recovery provenance, and exact encrypted read-back. It does not decrypt or print old state. The old ciphertext remains in Git history. Old request receipts are discarded only in the new epoch, with a fresh key required to invalidate all prior envelopes.

## Validation recorded

Focused migration, lease, and preflight tests passed 68/68, including a retry guard for bootstrap-marker ancestry. Changed-file ESLint reported 0 errors and 0 warnings. AIPOS YAML, work-order provenance, cross-AI conformance, architecture/AIPOS drift, safety invariant, architecture, evidence integrity, runtime, portability, platform-independent tests, Android contract, and diff checks passed. The `pnpm run preflight` wrapper could not initialize in this environment; all five underlying preflight commands were run directly and passed. The latest PR-head CI failed repository portability validation because three AIPOS files contained this environment's home path; those references have been removed in the current revision. CI and review must be checked again against the new exact head.

## Next permitted action

Keep the migration unapplied. Obtain a fresh non-author review for the updated code and verify exact-head CI before any integration. Do not run `--apply`, change the environment secret, re-enable mutation, bootstrap, or create a claim in this work order.

Safety remains `PAPER_ONLY / liveAuthority=NONE / productionMutationAllowed=false / aiAuthority=ZERO_AUTHORITY`.
