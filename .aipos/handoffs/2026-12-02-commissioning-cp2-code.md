# Handoff 2026-12-02: commissioning CP2 code (draft PR, orders stay OFF)

Work order: WO-RISK-20261202-COMMISSIONING-CP2-AUTHORITY-AND-BOUNDARY. Branch `claude/cp2-commissioning-code`. Draft PR; it must not merge before #3408 (CP1) and needs a non-author review of the exact head.

## What this adds
- `apps/cloud/src/commissioningAuthority.ts`: pure `verifyGrant` and `decideCommissioningOrder`, a reader with injected file system and clock (one open, `fstat` and bytes from the same descriptor), the cloud's own clock high-water mark, durable one-slot-per-intent reservations, and the port the boundary asks. It only reads the grant. No network, no exchange client (source-pin test).
- `apps/cloud/src/commissioningAccount.ts`: the one place the `paper-commissioning` account is opened (own repository, writer lease, loop, and a risk gate on a throw-away in-memory database so no shared evidence store is written), plus the lazy wiring.
- `apps/cloud/src/cloudPaperExecutionBoundary.ts`: the second check after each of the four existing statistical checks, only on the exact `PAPER_TRADE_PERMISSION_ABSENT`. Reservation after the risk gate returned ALLOW and just before the simulator. Delegation to a boundary built for the commissioning account.
- `apps/cloud/src/runtime.ts`: `enableCommissioning(...)` after the qualified construction call, only when the order path is ON.

## Behaviour without a grant
Unchanged. `tests/commissioning-boundary.test.js` compares every boundary result, the strategy ledger and the table list with and without the option, for no grant, an empty file, a directory, and every field removed or mistyped.

## Open points for the reviewer
1. The EXECUTION blob pin in `cloudPaperExecutionBoundary.requalification.test.ts` was rebound. `moduleQualificationV1.ts` still holds the old blob and is outside this work order's paths.
2. No commissioning-sized PortfolioPlan exists. The boundary refuses to resize an intent (fingerprint), so a commissioning BUY needs a plan whose equity equals the commissioning account. That source belongs to CP4.
3. The real risk gate rejects a CONTINUATION of any working order as DUPLICATE_SIGNAL (existing behaviour for strategy orders too). Commissioning inherits it.
4. A BTC order of 8000 KRW at 50 000 000 KRW produced an average-entry-price drift of 6e-5 that the accounting ledger refuses (PAPER_LEDGER_RECONCILIATION_REQUIRED, fail closed). Other sizes reconcile. CP4 should test the real sizes.
5. `resolveRiskAccountId` and `scripts/reset-paper-writer-lease.js` are not listed in this work order and were not touched.
6. The pinned strategy parameter hash cannot be checked at the boundary (the intent carries no parameter hash): it is enforced only when the caller supplies one.

Next safe action: independent review of the exact head, then CP4 (dry run against a fake host). CP5 (controller install, Stage B, first grant) is the owner's.
