# GitHub-native WIP/Lease candidate handoff - 2026-12-08, updated 2026-12-13

## Result

Manual, owner-controlled GitHub Actions candidate on branch `codex/github-wip-lease-replacement-20261208`. PR #3492 is Draft. The PR base is `0b3ab1ac128fa81c9a8343c52f63a72a03e4c1cf`; the 2026-12-13 reconvergence check against current `main` `1fb70548489e0980fbee70a15ddf86f3dbd965fd` produced no merge conflicts and no overlapping contract change.

- Code hardening commit: `24eaa2dc3671450df2912693f2e2e55fb86d1fa6`; test-integrity commit: `146e143e8b2d239a5728ea7b7fc1d72f352f0db9`.
- Superseded heads: `20dd0eedb7a535a3e4028872b59f4a59ffc2245f` and `20510f0f2c0dd860faf6202e8ff9feb81c81215f` (evidence/doc heads), `dbcee285df07e7a5f7121968bdf0cd5392544904` (first hardening pass), `ee9a50a22b26180fa59d6e9aa50f8df2b1e2d179` (prior evidence head), and `621efa434b5713ea507f6614af8ab259ee501003` (original remediation code).
- The following AIPOS update is documentation-only. Resolve the actual PR head and its exact-head checks directly from GitHub after pushing.

This is a review candidate, not an activated replacement. Mutation stays disabled. The existing Cloudflare coordinator and its callers are unchanged. No live lease, state ref, marker, environment, secret, or claim was created.

## Contract implemented

- Workflow input, persisted state, and workflow receipt are AES-256-GCM encrypted. The only workflow input is `request_envelope`; the public state ref stores an authenticated ciphertext envelope; stdout contains only the encrypted receipt. The environment secret is named `NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY` and is not configured by this candidate.
- Encryption binds purpose and the fixed repository/ref/path context. Missing/wrong keys and tampered or misrouted envelopes fail closed. Public actor/timing/ref activity, commit count, and approximate ciphertext size remain visible.
- Local `prepare-request` and `decrypt-response` CLI commands encrypt/decrypt envelopes using the environment key; plaintext request JSON and decrypted receipts stay local.
- Manual `workflow_dispatch` with `status`, `claim`, `renew`, and `release` only; no schedule or autonomous dispatch.
- Canonical repository, original workflow actor, triggering/rerun actor, and `refs/heads/main` are required before state access. Mutations additionally require `NUSA_GITHUB_WIP_LEASE_ENABLED=true` and a recorded activation preflight (`NUSA_GITHUB_WIP_LEASE_PREFLIGHT=true`).
- State is stored as canonical `state.json` on the dedicated orphan ref `nusa-wip-lease-state`; updates use non-force Git ref compare-and-swap with five bounded attempts.
- Fixed cap of two active claims, one-hour TTL, and GitHub REST `Date` as the only clock source.
- The encrypted request contains a random idempotency ID; reusing the exact envelope is idempotent across reruns and repeat dispatches.
- Duplicate work items, branches, and conflict keys are refused. There is no Cloudflare call, branch-protection change, main write, PAPER/production permission, or automatic coding/PR/merge behavior.

## 2026-12-13 hardening

1. **Bootstrap re-entry.** The first bootstrap claim now also creates the `nusa-wip-lease-bootstrap` marker ref. If the state ref is deleted while the marker exists, all reads fail `STATE_REF_MISSING_AFTER_BOOTSTRAP`; if state exists without the marker, reads fail `STATE_BOOTSTRAP_MARKER_MISSING`. A failed marker write rolls the new state ref back (or fails `BOOTSTRAP_MARKER_WRITE_FAILED_ROLLBACK_FAILED` if rollback also fails).
2. **Receipt saturation.** Claims may append only while at least 512 slots stay free. At the 7,680 boundary a claim first reclaims old inactive receipts down to the boundary, so claims are not permanently blocked; if nothing is safely reclaimable the claim fails closed. At the 8,192 hard cap, renew/release reclaim only the oldest receipts whose lease is not active and that are at least seven days old, and increment the persisted `compactedReceipts` counter. Active-lease history is never reclaimed.
3. **State-ref deletion and force-update protection.** Compare-and-swap remains non-force. A new read-only preflight verifies that an active branch ruleset covers both `nusa-wip-lease-state` and `nusa-wip-lease-bootstrap` with `deletion` and `non_fast_forward` rules. The ruleset itself is an owner setup step; this candidate does not change protections.
4. **Environment precondition.** Mutation requires `NUSA_GITHUB_WIP_LEASE_PREFLIGHT=true`, set only after the preflight verifies required reviewers, `can_admins_bypass=false`, a main-only deployment policy, and the environment secret name. A referenced-but-missing environment therefore cannot silently activate, and no dispatch may occur before the protected environment exists because GitHub would create it implicitly without protection.
5. **Schema.** State schema is now version 2 with `compactedReceipts`; receipt timestamps must be non-decreasing.
6. **Work order/HEAD alignment.** The work order and state file now name the code commit that was actually validated instead of a stale earlier SHA.

## Validation

- `node --test tests/github-wip-lease.test.js tests/github-wip-lease-preflight.test.js`: 43/43 PASS on Node 24.18.0.
- Node syntax checks and `git diff --check` passed.
- Workflow authority-map validator passed (58 workflows); action-pin validator passed.
- All five preflight constituent scripts were run directly on Node 24.18.0 and passed, including strict AIPOS YAML validation over 942 files.
- `git merge-tree --write-tree origin/main origin/pr3492` reported no conflicts before the hardening commit; re-run against `main` `208145790e176a14c17f3f033e9d92ba3fd564c7` was also clean.
- Exact-head CI at `20dd0eedb7a535a3e4028872b59f4a59ffc2245f` passed guard, readiness, verify, rehearsal, actual-paper-runtime, bridge, coverage, coverage-core-0..3, and coverage-ui-e2e; `validation` failed only on the security gate's "1 secret findings" (a token-named test constant holding a credential-shaped literal), and the dependent `test` job failed only because it requires validation success. The finding is fixed in `146e143e8b2d239a5728ea7b7fc1d72f352f0db9` and the scanner now reports nothing for the changed files.
- Not run: `validate:full`, full repository build/test, live GitHub state-ref rehearsal, and the activation preflight against the real repository.
- Exact-head CI at `60f180c43b339e66f12370116d8fdeca41d59f7a`: 13 success (validation, test, guard, readiness, verify, rehearsal, actual-paper-runtime, bridge, coverage, coverage-core-0..3, coverage-ui-e2e), 3 skipped (audit-dispatch-fallback, causal-regression-contract, attest-causal-regression), 0 failures. The commit that records this result is documentation-only.
- No production state, key, live lease, or trading data was accessed.

## Remaining gates

- Fresh non-author review is the remaining code gate. The author account cannot supply the required non-author review.
- Environment approval requires a non-triggering reviewer, and GitHub forbids approving your own deployment. With a single maintainer identity activation cannot complete; a second trusted maintainer identity is required for both the review and the environment approval, with admin bypass disabled.
- The preflight needs a local repository-admin read token; the workflow token cannot read rulesets, environments, or environment secrets.
- No live GitHub API/state-branch rehearsal was run; adapter and preflight tests use synthetic responses only.
- The owner has not created the protected ruleset, environment, or key secret; no state ref or marker exists.
- Branch protections for `main`, workflow files, and the coordination refs were not verified or changed.
- Mutation activation, shadow/equivalence rehearsal, caller migration, cutover, merge, release, and deployment all require separate authorization and evidence.

## Safety

`PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, and `aiAuthority=ZERO_AUTHORITY` remain unchanged. The workflow code can use the repository-scoped `GITHUB_TOKEN` with `contents: write`; that broad token is why the mutation path remains disabled pending owner verification of protections.
