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
- Direct preflight components all PASS: runtime, repository portability, platform-independent tests, Android release contract, and strict AIPOS YAML (1,218 files).
- Direct repository checks PASS: AIPOS drift, cross-AI conformance, work-order provenance, repository truth, safety architecture, AI zero-authority, architecture, research architecture, architecture surfaces, safety invariants, and safety-input literals.
- `git diff --check`: PASS before the final AIPOS evidence commit.
- `pnpm run preflight` wrapper did not reach its scripts: pnpm attempted automatic dependency setup and failed with `ENOENT` while creating `/home/agent/.local/share/pnpm`. No install or dependency change was attempted. Its component scripts were run directly and passed.
- Full root `pnpm run validate:full` was not run: the sparse worktree and missing pnpm install wrapper do not provide the full package workspace. Its relevant direct architecture, AIPOS, safety, and zero-authority scripts passed.

## Review, CI, and operations

- PR: not opened yet; code remains on the claimed branch until final local diff and AIPOS evidence checks finish.
- Independent review: pending; no reviewer is designated in this work order and no self-review is claimed.
- Exact-head CI: pending.
- Merge, deployment, activation, real order, credential access, server/DB change, and fund movement: not performed.

## Next action

Complete final AIPOS/diff checks, open a Draft PR on the existing branch, and leave it unmerged pending exact-head CI and a non-author independent review. Preserve all existing LIVE and WO-0051 gates.
