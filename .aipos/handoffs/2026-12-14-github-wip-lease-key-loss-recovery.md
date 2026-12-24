# Handoff — GitHub WIP/Lease key-loss migration candidate (2026-12-14)

## Verified starting state

- Current `main`: `b96dd635234f21eca84d718fe0966c841a992b32`.
- PR #3492 is merged; do not reopen or push to its old branch.
- PR #3565 is closed and merged as `b7bb199b4af4a81ee0980c1998e564603fc46269` from head `be7d96648070979adfec6479105b65cc125e8f78`. Its six observed workflow checks passed; the only recorded review was `DISMISSED`, so it did not satisfy fresh non-author review.
- Read-only GitHub branch/commit metadata showed state head `ee93a0144c914fccad91a497acaaa0954980d255`, with valid commit verification timestamp `2026-12-15T02:06:13Z`. No secret value or encrypted state content was read.
- No GitHub state-ref or secret write was performed in this follow-up.

## Work in progress

Historical note (superseded on 2026-12-19): the original 2026-12-15 approval covered implementation and PR preparation only. The owner has since explicitly authorized updating the owner record and proceeding through the official recovery/claim path for the named research work order and branch. The P1 finding was that the migration trusted forgeable Git author/committer dates. Commit `b863547` on isolated branch `codex/wip-key-loss-verified-at-20261215`, rebased onto current `main` `b96dd635234f21eca84d718fe0966c841a992b32`, still requires `verification.verified=true`, `reason=valid`, and uses GitHub's `verification.verified_at` for the 65-minute age calculation. The new main commit had reverted that guard to author/committer time; the rebase preserves our guard and its regressions. Exact-head CI and review must be rerun for the rebased branch. The existing `--apply` remains prohibited until separate gates pass.

Code diff SHA-256: `c6c8e664561c2c8dfbf2383ee2ab62159236a94710f97300831bfa65340cf082` (migration script + migration test only; based on `b96dd635234f21eca84d718fe0966c841a992b32`).

## Validation recorded

- `node tests/github-wip-lease-key-loss-migration.test.js`: 11/11 PASS.
- `node tests/github-wip-lease-preflight.test.js`: 22/22 PASS.
- Changed-file ESLint, changed AIPOS YAML parsing, `node --check`, `git diff --check`, runtime, portability, platform-independent test, and Android release contract checks: PASS.
- Full AIPOS validator passed its work-order status check, then sandbox denied its `git ls-files` subprocess with `EPERM`; package preflight dependencies are unavailable.
- `git diff --check`: PASS.
- `node tests/github-wip-lease.test.js`: 36/37 passed; the local CLI subprocess test was blocked by sandbox `EPERM` on `spawnSync` of the managed Node binary.
- The previous PR head's exact CI passed, but is not evidence for the rebased head. New CI and review are pending.

## Published review state

- Draft PR #3580: https://github.com/cinamoncandy/NUSA/pull/3580
- The PR's prior head was `76939f7f1926bb332a04289db4000a181101ba86`; CI passed and a non-author review was requested.
- `main` advanced to `b96dd635234f21eca84d718fe0966c841a992b32` and reverted the timestamp guard. To avoid force-pushing the published PR branch, the latest main was merged into that branch; the guard remains in the resulting tree. Publish the new merge head and refresh the review request.
- Keep the PR Draft and do not merge or execute the migration until new exact-head CI and non-author review complete.

## Current permitted action

PR #3580 is already merged and its exact-head CI plus non-author review passed. The owner has authorized key recovery and one claim for the named research work order. Continue only after authenticated exact-ref reads, current PASS preflight, successful migration read-back and secret alignment, and a locally decrypted `status` response. Do not access or collect market data, evaluate strategies, use holdouts, or enable trading.

## 2026-12-19 — owner-authorized execution follow-up

- Current main was `d1c17908ab465514b07b2c5c498fe1649a51a8b3` at the start of this follow-up and is now `6e0bf821dffd706327a2ca24f4dc368d3bd6df17`. PR #3580 is merged at `3b0fd20fadf749dd1ca7fd216a0e35f61e29e064`; its exact-head CI passed and non-author review was APPROVED. The stale “push PR #3580” next step is obsolete.
- The repository owner explicitly approved updating the recovery owner record and proceeding through the official key recovery and WIP/Lease claim path, limited to `WO-RESEARCH-20261214-ALLKRW-DYNAMIC-OPPORTUNITY` and branch `codex/wo-research-20261214-allkrw-dynamic-opportunity`. This does not authorize data access, collection, experiment/evaluation, PAPER operation, deployment, or trading.
- Owner-provided terminal output reports migration from `833d4fcb27c2a71dc7a91381f031860d8e2cad84` to `d3460f1250d1ae0cef5b876e5e548a6529fd07ab`, with mutation disabled and zero claims/receipts. The environment-secret metadata screenshot reports update time `2026-12-15T14:31:52Z`. These values are user-provided and have not yet been independently re-read through the authenticated CLI.
- Read-only GitHub API checks confirm the state ref is `d3460f1250d1ae0cef5b876e5e548a6529fd07ab`, its marker is `65bc289200a66196018dc772ad7817c7e74a9753`, and the state commit is an unsigned child of `833d4fcb27c2a71dc7a91381f031860d8e2cad84`. The parent has valid GitHub verification at `2026-12-15T12:26:14Z`; the current migration commit has `verified=false`, `reason=unsigned`, and no `verified_at`.
- Actions runs `50286421000` and `50294083687` both failed with `ENCRYPTED_PAYLOAD_INVALID` while parsing or decrypting the status request, before the state ref was read. The logged mutation variable was `false`; these failed status requests did not write the state. The request could be malformed or encrypted under a different key; the diagnostic cannot distinguish those causes. No key or plaintext state was exposed.
- Cloud GitHub CLI device authentication later completed for `cinamoncandy`, but the local Windows device remains offline to remote tooling. Do not paste or print any key.
- The owner-provided PowerShell diagnostic now confirms both `$env:NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY` and `$key` are absent (`IsString=false`, length `0`). Local `prepare-request` returned `ENCRYPTION_KEY_INVALID` before any GitHub API request. This proves no key was available in that PowerShell session; it does not establish whether the write-only GitHub Actions secret matches the encrypted state. No secret, ref, mutation variable, or claim changed during this diagnostic.
- Next: recover the exact migration key from a protected backup. Do not reapply the key-loss migration: current state `d3460f1250d1ae0cef5b876e5e548a6529fd07ab` is unsigned and the trusted-time guard must not be weakened. After recovering the key, validate it locally without printing it, perform a GET-only status read, and decrypt the receipt locally before any secret alignment, mutation enablement, or named claim. If no protected copy exists, prepare a separately reviewed recovery design with independently verifiable timing/provenance. Leave data collection and economic evaluation blocked pending separate run authorization and technical gates.

Safety remains `PAPER_ONLY / liveAuthority=NONE / productionMutationAllowed=false / aiAuthority=ZERO_AUTHORITY`.

## 2026-12-20 — read-only key-concordance probe

- Probe run [#50560251790](https://github.com/cinamoncandy/NUSA/actions/runs/50560251790) completed successfully with bounded result `STATE_UNREADABLE` at `2026-12-20T01:19:35.8683279Z`; the workflow required lease mutation to remain disabled.
- The probe cannot distinguish an absent/wrong key from damaged ciphertext. It does not authorize migration, secret replacement, mutation enablement, or a claim.
- Read-only refs remain state `d3460f1250d1ae0cef5b876e5e548a6529fd07ab` and marker `65bc289200a66196018dc772ad7817c7e74a9753`. The current state commit remains unsigned with no trusted `verified_at`; do not repeat the migration.
- Next permitted recovery evidence is the exact key from a protected backup, followed by a local-only format check and a GET-only status/decryption check. If that key cannot be recovered, keep this work order blocked pending a separately reviewed recovery design with independently verifiable timing and provenance.

No secret, key, plaintext state, lease detail, or request payload was read or recorded.
