# GitHub-native WIP/Lease candidate handoff - 2026-12-08, updated 2026-12-13

## Result

Manual, owner-controlled GitHub Actions candidate on branch `codex/github-wip-lease-replacement-20261208`. PR #3492 remains Draft. The recovery is assigned to Codex as sole implementer by OWNER comment #7671046542, superseding Claude; the original recovery approval expires 2026-12-14T10:33:21Z. The PR base is `0b3ab1ac128fa81c9a8343c52f63a72a03e4c1cf`; the prior reconvergence check against current `main` `1fb70548489e0980fbee70a15ddf86f3dbd965fd` produced no conflicts or overlapping contract changes.

- Code hardening commit: `24eaa2dc3671450df2912693f2e2e55fb86d1fa6`; test-integrity commit: `146e143e8b2d239a5728ea7b7fc1d72f352f0db9`.
- Superseded heads: `20dd0eedb7a535a3e4028872b59f4a59ffc2245f` and `20510f0f2c0dd860faf6202e8ff9feb81c81215f` (evidence/doc heads), `dbcee285df07e7a5f7121968bdf0cd5392544904` (first hardening pass), `ee9a50a22b26180fa59d6e9aa50f8df2b1e2d179` (prior evidence head), and `621efa434b5713ea507f6614af8ab259ee501003` (original remediation code).
- The following AIPOS update is documentation-only. Resolve the actual PR head and its exact-head checks directly from GitHub after pushing.

This is a review candidate, not an activated replacement. Mutation stays disabled. The existing Cloudflare coordinator and its callers are unchanged. No live lease, state ref, marker, environment, secret, or claim was created.

## Contract implemented

- Workflow input, persisted state, and workflow receipt are AES-256-GCM encrypted. Mutation requests include an encrypted issue time; the trusted GitHub API clock rejects requests more than five minutes in the future or seven days old. The only workflow input is `request_envelope`; the public state ref stores an authenticated ciphertext envelope; stdout contains only the encrypted receipt. The environment secret is named `NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY` and is not configured by this candidate.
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
2. **Receipt saturation.** Claims fail closed at 7,680 receipts to reserve up to 512 entries for renew and release. When capacity is needed, a mutation can remove only receipts older than the seven-day request validity window plus five-minute future skew. Expired request envelopes are rejected before receipt lookup or execution, so compacted IDs cannot replay an operation. If no safely expired receipt can be reclaimed, the mutation fails closed.
3. **State-ref deletion and force-update protection.** Compare-and-swap remains non-force. A new read-only preflight verifies that an active branch ruleset covers both `nusa-wip-lease-state` and `nusa-wip-lease-bootstrap` with `deletion` and `non_fast_forward` rules. The read-only preflight accepts ref state only when each API result is an exact valid 200 ref+SHA or an explicit 404; errors and malformed identities fail closed. The ruleset itself is an owner setup step; this candidate does not change protections.
4. **Environment precondition.** Mutation requires `NUSA_GITHUB_WIP_LEASE_PREFLIGHT=true`, set only after the preflight verifies a non-triggering user/team reviewer with self-review prevented, `can_admins_bypass=false`, and a custom deployment allowlist containing only `main`, and the environment secret name. A referenced-but-missing environment therefore cannot silently activate, and no dispatch may occur before the protected environment exists because GitHub would create it implicitly without protection.
5. **Schema.** State schema remains version 2; `compactedReceipts` counts safely expired receipts removed. Receipt timestamps must be non-decreasing.
6. **Work order/HEAD alignment.** The work order and state file now name the code commit that was actually validated instead of a stale earlier SHA.

## Validation

- Historical baseline before this expiry-safe compaction change: `node --test tests/github-wip-lease.test.js tests/github-wip-lease-preflight.test.js` reported 43/43 PASS on Node 24.18.0. It is not evidence for the revised bounded replay-window contract.
- Node syntax checks and `git diff --check` passed.
- Workflow authority-map validator passed (58 workflows); action-pin validator passed.
- All five preflight constituent scripts were run directly on Node 24.18.0 and passed, including strict AIPOS YAML validation over 942 files.
- `git merge-tree --write-tree origin/main origin/pr3492` reported no conflicts before the hardening commit; re-run against `main` `208145790e176a14c17f3f033e9d92ba3fd564c7` was also clean.
- Exact-head CI at `20dd0eedb7a535a3e4028872b59f4a59ffc2245f` passed guard, readiness, verify, rehearsal, actual-paper-runtime, bridge, coverage, coverage-core-0..3, and coverage-ui-e2e; `validation` failed only on the security gate's "1 secret findings" (a token-named test constant holding a credential-shaped literal), and the dependent `test` job failed only because it requires validation success. The finding is fixed in `146e143e8b2d239a5728ea7b7fc1d72f352f0db9` and the scanner now reports nothing for the changed files.
- Not run: `validate:full`, full repository build/test, live GitHub state-ref rehearsal, and the activation preflight against the real repository.
- Exact-head CI at `60f180c43b339e66f12370116d8fdeca41d59f7a`: 14 success (validation, test, guard, readiness, verify, rehearsal, actual-paper-runtime, bridge, coverage, coverage-core-0..3, coverage-ui-e2e), 3 skipped (audit-dispatch-fallback, causal-regression-contract, attest-causal-regression), 0 failures. The commit that records this result is documentation-only.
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

## Recovery follow-up - 2026-12-13

- OWNER approval #7670629270 permits the limited recovery through 2026-12-14T10:33:21Z. OWNER implementer update #7671046542 assigns Codex as sole implementer, superseding Claude; no concurrent edits are authorized.
- Reproduced two defects at baseline HEAD `d69cccdabb8e2645522459e6bb1c75ec52a58733`: the read-only preflight treated ref API errors as absent refs when both requests failed, and the lease state evicted old request receipts at capacity, shortening idempotency history.
- The recovery patch makes ref-pair checks require explicit 404 or a 200 response with exact ref identity and a valid SHA; other responses and malformed identities fail closed. Mutation requests carry an encrypted issue time; requests older than seven days or over five minutes in the future fail closed. Receipts are compacted only after that replay window plus skew, so a compacted request cannot execute again.
- Regression evidence for this revision is recorded by the focused test run at the implementation worktree; exact implementation-head CI is still required. Earlier CI and PAPER rehearsal evidence applies to earlier heads and is not evidence for this revision.
- Expiry-safe implementation commit: `19c53bfcbd12ff73ccd494f278c53cc14299b23a`. Focused tests pass 37/37 on Node 24.22.3; syntax checks, workflow authority/pinning validators, PyYAML parsing, and `git diff --check` pass. `validate-aipos-yaml.js` could not run in the isolated worktree because `js-yaml` is not installed. Exact-head CI and non-author review remain pending.
- Fresh non-author validation remains pending. PR remains Draft; mutation, claims, protection changes, activation, merge, deployment, and PAPER orders remain disabled/unapproved.
