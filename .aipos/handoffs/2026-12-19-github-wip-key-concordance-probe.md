# Handoff — Read-only GitHub WIP/Lease key concordance probe

## Current verified state

- Latest GitHub main: 52386ad7152060974a1095d47dbbc466445ab0af (observed 2026-12-19).
- Current WIP/Lease state ref: d3460f1250d1ae0cef5b876e5e548a6529fd07ab.
- Current bootstrap marker: 65bc289200a66196018dc772ad7817c7e74a9753.
- Current scripts/lib/github-wip-lease.js blob on main: 54095a4422da4a8922a0bc6219f58e57e8172021. The implementation checkout is on an older local commit (d1c17908ab465514b07b2c5c498fe1649a51a8b3), but its copy of that library has the same Git blob SHA. Shell network access cannot fetch main; the GitHub connector is used to publish the feature branch from the exact verified remote main SHA.
- PR #3634 remains Draft/open and does not change main. The existing key-loss work order still prohibits state writes, secret replacement, mutation enablement, and claim creation. No key value, ciphertext, decrypted WIP state, or lease data was read.
- The GitHub App cannot read environment reviewer/bypass settings (403). The new workflow references the existing nusa-wip-lease-state environment. Confirm its non-owner required reviewer, self-review prohibition, non-bypassability, and main-only deployment allowlist before dispatch. Do not infer these settings solely from the existence of the environment or its secret.

## Owner authorization

On 2026-12-19 OWNER approved this separate work order, a one-time code-only exception limited to the named branch and file allowlist, remote feature-branch publication, a Draft PR, and required existing PR validation (including the public-market/PAPER validation trigger). OWNER approved one read-only hosted probe only after exact-head CI and fresh non-author implementation review pass. The code-work exception hard-expires at 2026-12-20T00:00:00Z and is never a WIP claim. It grants no access to research or holdout data, no WIP/Lease mutation, no secret or variable change, no claim, no trade, and no merge/release.

## Implementation

The new scripts/github-wip-lease-key-concordance-probe.js uses only the existing key parser and encrypted-state validator. It makes GET-only GitHub API calls to capture the state and marker refs, reads the state commit/tree/blob at the captured SHA, verifies marker ancestry, checks that both refs stayed unchanged, and prints only one bounded enum: STATE_DECRYPTABLE, STATE_UNREADABLE, or FAIL_CLOSED.

The dedicated workflow has no inputs and requires the canonical repository ID/name, main, workflow_dispatch, and both original and triggering actors to be the owner. It has only contents: read, checks out the dispatched commit SHA, references the existing protected environment, requires mutation to be exactly false, and passes the key and read token only to the final probe step. It does not call the existing mutator workflow, write artifacts, emit a receipt, or expose state details.

## Validation and review

- node tests/github-wip-lease-key-concordance-probe.test.js: 41/41 PASS on Node 24.22.3 after adding tree SHA and Date/HTTP-denial regressions.
- node --check for the probe and its test: PASS.
- Targeted ESLint for the probe and test: PASS (ESLint 9.39.5 installed temporarily outside the repository).
- Preflight components check-runtime, repository portability, platform-independent tests, Android release contract, and workflow action pins: PASS. Workflow-authority map PASS (59 workflows); AIPOS provenance, drift, and cross-AI conformance PASS.
- AIPOS work-order status and strict YAML validation: PASS (936 work orders; 1,071 tracked AIPOS YAML files). The validator's Node git ls-files child process is denied with sandbox EPERM; the same validator ran with the shell-captured tracked file list and js-yaml 4.3.2 installed temporarily outside the repository.
- git diff --cached --check: PASS.
- pnpm run preflight wrapper could not install missing workspace dependencies because the sandbox pnpm SQLite store cannot open its database. All individual preflight components were run directly; no dependency files in the repository were changed.
- Current main helper blob was re-read from GitHub and matches the helper used by the focused tests byte-for-byte (blob SHA 54095a4422da4a8922a0bc6219f58e57e8172021).
- Design draft received a fresh independent security review with no blocking, high, or medium findings. This is not the required implementation review.
- Implementation review: pending a fresh non-author reviewer against the exact current PR head.
- The first implementation review found that the returned tree object's SHA was not compared with `commit.tree.sha`. The code now fails closed on missing or mismatched tree SHA; both cases are in the published head `628058d5c955e20e73d48bad584e21f157a8f4de`.
- A second implementation review required missing/invalid trusted `Date` and HTTP-denial regressions. The code already failed closed; tests now cover those paths and bounded output locally. The tests and corrected AIPOS chronology are not yet published; fresh exact-head review is pending.
- Required exact-head CI, including the existing public-market/PAPER validation workflow: pending.
- Hosted probe: pending; only one run is authorized after the review and CI gates, and only after the owner verifies environment protections. The run must be separately approved by the configured non-owner environment reviewer. A result never implies a claim or migration.

## Published review state

- Draft PR #3643: https://github.com/cinamoncandy/NUSA/pull/3643
- Initial published head: b915ded0de3b4ae679d944ef8119b08a2634fbe9 (one commit directly on exact main 52386ad7152060974a1095d47dbbc466445ab0af).
- The PR has exactly the six allowed files. Published head `628058d5c955e20e73d48bad584e21f157a8f4de` requires `tree.truncated === false` and verifies the returned tree SHA. The latest Date/HTTP-denial regression tests are local.

## Next permitted action

Publish the missing/invalid trusted Date and HTTP-denial regression tests plus corrected AIPOS chronology, verify the new exact PR head, and obtain all required exact-head CI plus fresh independent review. Then verify environment protections directly and, if confirmed, continue only through the one approved read-only probe and its separate non-owner environment reviewer gate. Any STATE_UNREADABLE result stops this work; the key and state causes remain indistinguishable, and no secret replacement, migration, mutation, or claim is authorized.

Safety remains PAPER_ONLY / liveAuthority=NONE / productionMutationAllowed=false / aiAuthority=ZERO_AUTHORITY.
