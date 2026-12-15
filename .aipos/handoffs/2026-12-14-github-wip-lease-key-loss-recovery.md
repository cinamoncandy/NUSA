# Handoff — GitHub WIP/Lease key-loss migration candidate (2026-12-14)

## Verified starting state

- Current `main`: `b520a81fa73fd8e51a0081716edd0eb3d8b7e73c`.
- PR #3492 is merged; do not reopen or push to its old branch.
- PR #3565 is closed and merged as `b7bb199b4af4a81ee0980c1998e564603fc46269` from head `be7d96648070979adfec6479105b65cc125e8f78`. Its six observed workflow checks passed; the only recorded review was `DISMISSED`, so it did not satisfy fresh non-author review.
- Read-only GitHub branch/commit metadata showed state head `ee93a0144c914fccad91a497acaaa0954980d255`, with valid commit verification timestamp `2026-12-15T02:06:13Z`. No secret value or encrypted state content was read.
- No GitHub state-ref or secret write was performed in this follow-up.

## Work in progress

The original key is not available in this session. Owner approved a 24-hour local implementation exception on 2026-12-15 and later approved remote branch publication and draft PR creation. Merge, migration, secret change, mutation enablement, and claim remain excluded. The P1 finding was that the migration trusted forgeable Git author/committer dates. Commit `ce236f3` on isolated branch `codex/wip-key-loss-verified-at-20261215`, rebased onto the current `main`, requires `verification.verified=true`, `reason=valid`, and uses GitHub's `verification.verified_at` for the 65-minute age calculation. Regression tests cover backdated Git dates and missing, invalid, malformed, or future verification metadata. The existing `--apply` remains prohibited until separate gates pass.

Code diff SHA-256: `c6c8e664561c2c8dfbf2383ee2ab62159236a94710f97300831bfa65340cf082` (migration script + migration test only; based on `b520a81fa73fd8e51a0081716edd0eb3d8b7e73c`).

## Validation recorded

- `node tests/github-wip-lease-key-loss-migration.test.js`: 11/11 PASS.
- `node tests/github-wip-lease-preflight.test.js`: 22/22 PASS.
- Changed-file ESLint, changed AIPOS YAML parsing, `node --check`, `git diff --check`, runtime, portability, platform-independent test, and Android release contract checks: PASS.
- Full AIPOS validator passed its work-order status check, then sandbox denied its `git ls-files` subprocess with `EPERM`; package preflight dependencies are unavailable.
- `git diff --check`: PASS.
- `node tests/github-wip-lease.test.js`: 36/37 passed; the local CLI subprocess test was blocked by sandbox `EPERM` on `spawnSync` of the managed Node binary.
- No repository-wide CI or fresh independent review has run on this local diff.

## Published review state

- Draft PR #3580: https://github.com/cinamoncandy/NUSA/pull/3580
- The PR is based on current `main` `b520a81fa73fd8e51a0081716edd0eb3d8b7e73c`; the exact-head checks started after publication and are currently in progress.
- Fresh non-author review is pending. Keep the PR Draft and do not merge or execute the migration.
- No remote CI or fresh independent review has run on this local diff.

## Next permitted action

Complete available local validation and hand off this exact local diff for fresh non-author review. The current exception prohibits push/PR. Do not run `--apply`, change the environment secret, re-enable mutation, bootstrap, or create a claim in this work order.

Safety remains `PAPER_ONLY / liveAuthority=NONE / productionMutationAllowed=false / aiAuthority=ZERO_AUTHORITY`.
