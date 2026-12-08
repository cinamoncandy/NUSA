# GitHub-native WIP/Lease candidate handoff — 2026-12-08

## Result

Implemented a manual, owner-controlled GitHub Actions candidate on branch codex/github-wip-lease-replacement-20261208, based on main commit 54b4631a7bf372d9fc29456703ae90d01796788b. Encrypted follow-up implementation commit: f3267e0883dc506b778033bb78dd9dbd9a451b92. Draft PR: #3492.

This is a review candidate, not an activated replacement. The mutation gate remains disabled by default. The existing Cloudflare coordinator and its callers are unchanged. No live lease/state branch was created and no WIP claim was made.

## Contract implemented

- Workflow input, persisted state, and workflow receipt are AES-256-GCM encrypted. The only workflow input is request_envelope; the public state ref stores an authenticated ciphertext envelope; stdout contains only the encrypted receipt. The environment secret is named NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY and is not configured by this candidate.
- Encryption binds purpose and the fixed repository/ref/path context. Missing/wrong keys and tampered or misrouted envelopes fail closed. Public actor/timing/ref activity, commit count, and approximate ciphertext size remain visible.
- Local prepare-request and decrypt-response CLI commands encrypt/decrypt envelopes using the environment key; plaintext request JSON and decrypted receipts stay local. Key backup and owner-controlled rotation/recovery are separate setup/migration work.

- Manual `workflow_dispatch` with `status`, `claim`, `renew`, and `release` only; no schedule or autonomous dispatch.
- Canonical repository, original workflow actor, triggering/rerun actor, and `refs/heads/main` are required before state access. Mutations additionally require `NUSA_GITHUB_WIP_LEASE_ENABLED=true`.
- State is stored as canonical `state.json` on the dedicated orphan ref `nusa-wip-lease-state`; updates use non-force Git ref compare-and-swap with five bounded attempts.
- Fixed cap of two active claims, one-hour TTL, and GitHub REST `Date` as the only clock source.
- The encrypted request contains a random idempotency ID; reusing the exact envelope is idempotent across reruns and repeat dispatches. Up to 8,192 receipts are retained without eviction; new mutations fail closed at the limit. Serialized state is capped at 4 MiB.
- Duplicate work items, branches, and conflict keys are refused. There is no Cloudflare call, branch-protection change, main write, PAPER/production permission, or automatic coding/PR/merge behavior.

## Validation

- On the encrypted candidate worktree, the focused WIP/Lease suite passed 23/23 on Node 24.22.3. It covers encryption purpose/key/tamper checks, encrypted state and request round-trips, workflow status receipt encryption, owner-trigger/rerun denial, local CLI prepare/decrypt, synthetic GitHub adapter writes, CAS contention, and refusal cases.
- Node syntax checks and git diff --check passed.
- Candidate WIP workflow authority-map entry and action SHA pins passed. The validators ran against the isolated sparse candidate tree; the action check covered the candidate workflow.
- Both changed AIPOS YAML files parse strictly with js-yaml. The full tracked AIPOS set was not available in this sparse checkout.
- Exact-head GitHub CI for code HEAD 29eb7b29410d2707d8f6a5b38ab50eea7cca4fc2: 12 required checks passed, 2 optional checks skipped, 0 failed. The documentation-only update that records this result creates a new head and requires its own CI result.
- Full repository preflight, validate:full, build, full test suite, full AIPOS/architecture validators, and live GitHub adapter rehearsal were not run on this encrypted candidate because the isolated checkout omits their inputs. No repository or trading runtime data was read.
- Earlier 17/17 and full preflight/AIPOS/safety validator results belong to the pre-encryption candidate and are not evidence for this encrypted HEAD.

## Remaining gates

- The owner has not created/protected the nusa-wip-lease-state GitHub Environment or configured the encryption key secret. Mutation remains disabled and no live state ref was created.

- Fresh independent review remains pending. Exact-head CI passed on code HEAD 29eb7b29410d2707d8f6a5b38ab50eea7cca4fc2; the following documentation-only commit needs its own CI run. PR #3492 remains Draft.
- No live GitHub API/state-branch rehearsal was run; adapter tests use synthetic responses only.
- Branch protections for `main`, workflow files, and the dedicated state ref were not verified or changed.
- Mutation activation, shadow/equivalence rehearsal, caller migration, cutover, merge, release, and deployment all require separate authorization and evidence.

## Safety

`PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, and `aiAuthority=ZERO_AUTHORITY` remain unchanged. The workflow code can use the repository-scoped `GITHUB_TOKEN` with `contents: write`; this broad token is why the mutation path remains disabled pending owner verification of protections.
