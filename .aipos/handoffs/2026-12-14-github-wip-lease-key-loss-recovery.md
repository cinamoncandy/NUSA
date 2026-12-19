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

Safety remains `PAPER_ONLY / liveAuthority=NONE / productionMutationAllowed=false / aiAuthority=ZERO_AUTHORITY`.


## 2026-12-19 — owner-authorized execution follow-up

- Current main is `d1c17908ab465514b07b2c5c498fe1649a51a8b3`. PR #3580 is merged at `3b0fd20fadf749dd1ca7fd216a0e35f61e29e064`; its exact-head CI passed and non-author review was APPROVED. The stale “push PR #3580” next step is obsolete.
- The repository owner explicitly approved updating the recovery owner record and proceeding through the official key recovery and WIP/Lease claim path, limited to `WO-RESEARCH-20261214-ALLKRW-DYNAMIC-OPPORTUNITY` and branch `codex/wo-research-20261214-allkrw-dynamic-opportunity`. This does not authorize data access, collection, experiment/evaluation, PAPER operation, deployment, or trading.
- Owner-provided terminal output reports migration from `833d4fcb27c2a71dc7a91381f031860d8e2cad84` to `d3460f1250d1ae0cef5b876e5e548a6529fd07ab`, with mutation disabled and zero claims/receipts. The environment-secret metadata screenshot reports update time `2026-12-15T14:31:52Z`. These values are user-provided and have not yet been independently re-read through the authenticated CLI.
- Read-only GitHub API checks confirm the state ref is `d3460f1250d1ae0cef5b876e5e548a6529fd07ab`, its marker is `65bc289200a66196018dc772ad7817c7e74a9753`, and the state commit is an unsigned child of `833d4fcb27c2a71dc7a91381f031860d8e2cad84`. The parent has valid GitHub verification at `2026-12-15T12:26:14Z`; the current migration commit has `verified=false`, `reason=unsigned`, and no `verified_at`.
- Actions runs `50286421000` and `50294083687` both failed with `ENCRYPTED_PAYLOAD_INVALID` while parsing or decrypting the status request, before the state ref was read. The logged mutation variable was `false`; these failed status requests did not write the state. The request could be malformed or encrypted under a different key; the diagnostic cannot distinguish those causes. No key or plaintext state was exposed.
- In this Cloud session the injected `GH_TOKEN` is invalid. A GitHub CLI device-auth attempt was started for the repository owner, but CLI authentication is not yet available here. Do not paste or print any key. Use a fresh key only if the previous migration key cannot be recovered; bind the migration to the exact live state SHA, require the current activation preflight PASS, verify the encrypted read-back, replace the environment secret with that same key, and decrypt a successful status receipt locally before mutation is enabled for the authorized claim.
- Next: recover the exact key used by the completed migration from the original PowerShell process environment or protected backup. Do not reapply the key-loss migration: the current unsigned state commit fails its trusted-time guard, and that guard must not be weakened. With the recovered key, verify locally without printing it, align the environment secret only if needed, dispatch and decrypt a fresh `status`, then issue only the named claim. If the key cannot be recovered, require a separately reviewed recovery design. Leave data collection and economic evaluation blocked pending separate run authorization and technical gates.

Safety remains `PAPER_ONLY / liveAuthority=NONE / productionMutationAllowed=false / aiAuthority=ZERO_AUTHORITY`.
