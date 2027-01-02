# USD-cent request validation handoff — 2027-01-02

## Scope and authority

- Work order: `WO-CORE-20270102-USD-CENT-VALIDATION`.
- Base `main`: `54b6a798e4537cbd8006766c87025570739c4774`.
- Branch: `WO-CORE-20270102-USD-CENT-VALIDATION`.
- Implementation commit: `a03882a5560e9c15ac37eec2e525dddd9476afdf`.
- Fix the existing decimal-cent false rejection in `validateLiveTransportRequest`; no request fields, envelope mapping, risk policy, credentials, exchange connection, or order behavior change.
- Preserve `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `realOrderAuthority=false`, `realTransferAuthority=false`, `aiAuthority=ZERO_AUTHORITY`, and fail-closed defaults.

## Why this was selected

- Issue #3772 item 3 records that `Number.isSafeInteger(requestedNotionalUsd * 100)` rejects ordinary two-decimal values because binary floating point does not preserve every multiplication as an integer.
- The work was kept independent of PR #3787's order-cancel scope and PR #3788's CCXT comparison. No strategy or UI files were touched.

## Implementation and test evidence

- Added an exact cent round-trip check: a positive finite amount must map to a safe positive integer cent count and `cents / 100` must equal the original JavaScript number. This admits representable cent amounts without an epsilon and still rejects sub-cent values.
- Added a focused regression over all 100,000 amounts from USD 0.01 to USD 1000.00. Before the fix it failed and counted 9,175 rejected amounts; after the fix it passes. Added rejection checks for zero, negative, sub-cent, non-finite, and unsafe-cent-magnitude inputs.
- Focused test: 6/6 PASS on Node 24.22.3 using native TypeScript stripping and a temporary resolver for the repository's extensionless relative TypeScript import.
- Changed-source strict TypeScript check: PASS with TypeScript 5.9.3 and no-unused checks.
- Direct preflight components all PASS: runtime, repository portability, platform-independent tests, Android release contract, and strict AIPOS YAML (1,219 files).
- Direct repository checks PASS: AIPOS drift, cross-AI conformance, work-order provenance, repository truth, safety architecture, AI zero-authority, architecture, research architecture, architecture surfaces, safety invariants, and safety-input literals.
- `git diff --check`: PASS before the final AIPOS evidence commit.
- The local `pnpm run preflight` wrapper did not reach its scripts: automatic dependency setup failed with `ENOENT` while creating its user-local pnpm data directory. No install or dependency change was attempted. Its component scripts were run directly and passed.
- CI run `53309817544` failed at `validate-repository-portability.js`: the three AIPOS evidence files contained an absolute Unix home path. This metadata update removed that environment-specific path, and local portability validation passed.
- Full root `pnpm run validate:full` was not run: the sparse worktree and missing pnpm install wrapper do not provide the full package workspace. Its relevant direct architecture, AIPOS, safety, and zero-authority scripts passed.

## Review, CI, and operations

- PR: [#3789](https://github.com/cinamoncandy/NUSA/pull/3789), Draft/open; it was mergeable at the latest metadata check against main `54b6a798e4537cbd8006766c87025570739c4774`.
- Corrected head `2f6704b06e0b220efc65ede959e2cf2406fc3ef5`: CI run `53310388272` passed. The `validation` job, all four core coverage shards, and UI/E2E coverage passed.
- PAPER public-market runtime run `53310388284` passed. Restricted LIVE activation rehearsal, transport credential readiness, capability surface guard, and read-only broker credential integration runs `53310388342`, `53310388329`, `53310388273`, and `53310388314` all passed.
- Independent review: pending; no per-PR non-author reviewer is designated in this work order and no self-review is claimed.
- Merge, deployment, activation, real order, credential access, server/DB change, and fund movement: not performed.

## Next action

Record these results on the existing Draft PR branch, then verify exact-head CI for the evidence-only update and obtain a per-PR non-author reviewer designation. Preserve all existing LIVE and WO-0051 gates and leave the PR unmerged until independent review passes.
