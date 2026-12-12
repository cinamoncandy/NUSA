# GitHub-native WIP/Lease candidate handoff — 2026-12-08

## Result

Implemented a manual, owner-controlled GitHub Actions candidate on branch codex/github-wip-lease-replacement-20261208. PR #3492 is Draft. The branch was updated to current main `0b3ab1ac128fa81c9a8343c52f63a72a03e4c1cf`; remote review head before the current remediation was `d84444075f0db45ea5ec35916202525f6db23734`.

The local remediation code commit is `621efa434b5713ea507f6614af8ab259ee501003`. The following AIPOS evidence update is documentation-only; after pushing, resolve the actual PR head and its exact-head checks directly from GitHub.

This is a review candidate, not an activated replacement. The mutation gate remains disabled by default. The existing Cloudflare coordinator and its callers are unchanged. No live lease/state branch was created and no WIP claim was made.

## Contract implemented

- Workflow input, persisted state, and workflow receipt are AES-256-GCM encrypted. The only workflow input is request_envelope; the public state ref stores an authenticated ciphertext envelope; stdout contains only the encrypted receipt. The environment secret is named NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY and is not configured by this candidate.
- Encryption binds purpose and the fixed repository/ref/path context. Missing/wrong keys and tampered or misrouted envelopes fail closed. Public actor/timing/ref activity, commit count, and approximate ciphertext size remain visible.
- Local prepare-request and decrypt-response CLI commands encrypt/decrypt envelopes using the environment key; plaintext request JSON and decrypted receipts stay local. Key backup and owner-controlled rotation/recovery are separate setup/migration work.

- Manual `workflow_dispatch` with `status`, `claim`, `renew`, and `release` only; no schedule or autonomous dispatch.
- Canonical repository, original workflow actor, triggering/rerun actor, and `refs/heads/main` are required before state access. Mutations additionally require `NUSA_GITHUB_WIP_LEASE_ENABLED=true`.
- State is stored as canonical `state.json` on the dedicated orphan ref `nusa-wip-lease-state`; updates use non-force Git ref compare-and-swap with five bounded attempts.
- A missing state ref is not treated as empty for mutation. `status` reports the uninitialized state; only the initial claim may create the ref while the owner temporarily sets `NUSA_GITHUB_WIP_LEASE_BOOTSTRAP=true`, which must be removed immediately after verification. State-ref protection must block deletion and force-push.
- Fixed cap of two active claims, one-hour TTL, and GitHub REST `Date` as the only clock source.
- The encrypted request contains a random idempotency ID; reusing the exact envelope is idempotent across reruns and repeat dispatches. Status exposes receipt count and warns from 7,500 of 8,192. At capacity every new mutation, including renew and release, fails closed without eviction. Recovery is a separate reviewed key-rotation migration; state must never be deleted/reset. Serialized state is capped at 4 MiB.
- Duplicate work items, branches, and conflict keys are refused. There is no Cloudflare call, branch-protection change, main write, PAPER/production permission, or automatic coding/PR/merge behavior.

## Claude review and remediation

Fresh Claude read-only review of exact head `d84444075f0db45ea5ec35916202525f6db23734` found two P2 issues: a missing state ref silently acted as empty state, and the receipt cap blocked renew/release without an early warning or specific recovery procedure. The local remediation adds an explicit first-claim bootstrap gate, rejects stale-envelope replay when the state ref is missing and bootstrap is off, exposes a warning at 7,500 receipts, and documents that receipt migration requires a separate owner-controlled key rotation. The existing no-eviction behavior remains by contract.

## Validation

- The focused WIP/Lease suite passes 26/26 on Node 24.22.3 after remediation, including missing-ref refusal, explicit initial bootstrap, stale-envelope refusal after bootstrap is removed, warning threshold, and claim/renew/release refusal at receipt capacity.
- Node syntax checks and git diff --check passed.
- Workflow authority-map validator passed (58 workflows); action-pin validator passed.
- All five preflight constituent scripts were run directly on Node 24.22.3 and passed, including strict YAML validation over 942 files. The `pnpm run preflight` wrapper was stopped while it attempted to install 911 workspace dependencies and free disk fell to 181 MiB; temporary install files were removed and 1.3 GiB was restored.
- Exact-head GitHub CI is pending for the new remediation commit. The prior head's checks are historical evidence only.
- `validate:full`, full repository build/test, and live GitHub state-ref rehearsal were not run. No production state, key, live lease, or trading data was accessed.

## Remaining gates

- The owner has not created/protected the nusa-wip-lease-state GitHub Environment or configured the encryption key secret. Mutation remains disabled and no live state ref was created.

- Fresh exact-head review and CI are required after the remediation commit; PR #3492 remains Draft.
- No live GitHub API/state-branch rehearsal was run; adapter tests use synthetic responses only.
- Branch protections for `main`, workflow files, and the dedicated state ref were not verified or changed.
- A separately reviewed, tested receipt-capacity/key-rotation recovery migration must exist before live coordination use.
- Mutation activation, shadow/equivalence rehearsal, caller migration, cutover, merge, release, and deployment all require separate authorization and evidence.

## Safety

`PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, and `aiAuthority=ZERO_AUTHORITY` remain unchanged. The workflow code can use the repository-scoped `GITHUB_TOKEN` with `contents: write`; this broad token is why the mutation path remains disabled pending owner verification of protections.
