# PAPER ledger rejects malformed fill sides

Work order: `WO-PAPER-20261214-LEDGER-SIDE-VALIDATION`  
Implementation branch: `codex/nusa-main-trade-engine-completion-20261214`  
Base main: `0fc7e0d1af8336d34f25d8901729922a3baa76be`

## Finding and change

`apps/cloud/src/paperAccountingLedger.ts` replayed every fill whose side was not `BUY` through the `SELL` branch. Reproduction with a valid BUY followed by a fill with side `CORRUPT` returned cash `1100`, realized PnL `100`, and a zero position. The canonical fill boundary now accepts only exact `BUY` and `SELL` values and throws `PAPER_LEDGER_INVALID_FILL` otherwise.

The added regression checks malformed, empty, and lowercase sides and verifies valid BUY/SELL cash, position, and realized PnL remain unchanged. No order activation, permit, risk policy, exchange transport, production composition, or LIVE boundary changed.

## Verification

- Focused regression plus existing legacy recovery: 7/7 passed (2 new, 5 legacy).
- `pnpm run preflight`: passed.
- AIPOS YAML (1004 files), drift, work-order provenance, and cross-AI conformance: passed.
- `git diff --check`: passed.
- Targeted `tsc` reached three TS2352 errors in unchanged `packages/storage` files (`evolutionLearningLedger.ts:186`, `researchCandleStore.ts:247,257`); no diagnostic referenced a changed file.
- Exact-head CI and independent review are pending publication.

## Next

Publish the validated change as an OPEN Draft PR on the claimed branch, then require exact-head CI and fresh independent review. Keep PAPER order activation OFF; no merge, deployment, or live execution is authorized by this work order.
