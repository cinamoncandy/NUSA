# Issue #659 — Upbit execution adapter implementation handoff

## Objective

Complete the missing Upbit provider adapter against NUSA's existing execution
contracts. The OWNER's 2026-12-12 instruction authorizes source implementation
and synthetic tests only, under `.aipos/decisions/ADR-ISSUE-659-20261212-UPBIT-ADAPTER-CODE-ONLY.md`.

## Safety boundary

- Preserve `PAPER_ONLY`, `liveAuthority=NONE`,
  `productionMutationAllowed=false`, and `aiAuthority=ZERO_AUTHORITY`.
- Do not register the mutating adapter in a production composition root or
  change the default factory; it must continue to fail closed.
- Use only injected fake transports and synthetic credentials in tests. Do not
  contact Upbit, read or resolve real execution keys, deploy, or place/cancel
  real orders.
- Never retry an ambiguous mutation. Record UNKNOWN and reconcile by stable
  order identifier through the existing read/query contract.
- WO-0051 remains human/environment only and is not completed or weakened.

## Existing implementation to reuse

- `apps/execution/src/durable-execution.ts` owns idempotency, order state,
  partial fills, cancel races, restart replay, and unknown-result reconciliation.
- `apps/desktop/src/exchange/upbitExecutionRestClient.ts` already has Upbit JWT
  signing, GET order/account queries, order validation, and fail-closed mutation
  stubs.
- `apps/desktop/src/exchange/upbitRestAdapter.ts` owns the existing read-only
  account and order types.
- PR #3529's default factory and capability guards stay fail-closed. PR #3530 is
  a separate READ_ONLY readiness change and remains a Draft PR.

## Required checks

Run focused Upbit/execution tests, TypeScript, safety/capability/read-only
guards, AIPOS validation, and exact-head CI. Treat real account-to-ledger
reconciliation and real exchange restart evidence as UNKNOWN.
