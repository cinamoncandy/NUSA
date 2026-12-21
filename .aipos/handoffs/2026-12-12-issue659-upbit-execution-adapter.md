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
- `apps/execution/src/balance-reconciliation.ts`, `position-reconciliation.ts`,
  and `fill-reconciliation.ts` remain the canonical comparison logic.
- PR #3529's default factory and capability guards stay fail-closed. PR #3530 is
  a separate READ_ONLY readiness change and remains a Draft PR.

## Implemented on this branch

- Added explicit-opt-in `UpbitOrderMutationRestClient` and
  `UpbitExchangeExecutionPort` in the existing Upbit execution boundary. The
  ordinary `UpbitExecutionRestClient` submit/cancel methods remain disabled;
  the default trading factory and `createLiveOrderExecutionAdapter()` remain
  unchanged and fail-closed.
- Added signed POST/DELETE requests, stable identifier validation, order-type
  mapping, identifier lookup, strict identity/state/fill validation, and
  one-attempt mutation semantics. Network/429/5xx/duplicate-identifier outcomes
  stay UNKNOWN; subsequent reads reconcile by identifier or exchange UUID.
- Extended the durable contract with execution identity on query/submit,
  persisted exchange UUID during reconciliation, and recovery from stranded
  SUBMITTING/CANCEL_REQUESTED states without blind submission retry.
- Reconciled partial fills and fees before cancellation terminal states, added
  exact decimal quantity checks, and synchronized the SQLite transition mirror.
- Preserved cancellation intent when a cancel response confirms a partially
  filled order is still open; SQLite restart recovery resumes cancellation and
  retains the deduplicated fills.
- Added a pure Upbit account-snapshot provider bridge to the existing balance,
  wallet-position, and fill reconciliation contracts. Currency precision is
  explicit; incomplete/account-mismatched fill history remains unavailable, and
  malformed or precision-losing values are rejected instead of rounded into a
  match.
- Synthetic tests use only injected `https://adapter.test` transports and
  synthetic credentials. No Upbit endpoint or real credential was used.

## Local validation

- Focused Upbit/execution and snapshot-mapping tests: **46/46 passed**.
- Reconciliation and restricted-LIVE tests: **100/100 passed**.
- Strict TypeScript check of all changed source files: **passed**.
- Five preflight components, AIPOS YAML/drift/conformance/provenance,
  architecture lifecycle, safety, capability surface, and read-only broker
  guards: **passed**.
- Full `pnpm run typecheck` could not start because pnpm's automatic dependency
  install hit `ENOSPC`; a direct workspace typecheck then reported missing
  external declarations caused by that incomplete install. Exact-head CI is
  pending and must supply the full typecheck.
- Real account-to-ledger reconciliation, real broker outage recovery, and
  actual exchange execution remain UNKNOWN and untested by policy.

## Required checks

Draft PR #3533 is open after merging current main into the branch at
`cda8d0520f9f1b7e0f20c9718d0c3e0d33fe5dfb`. Exact-head CI is pending. Keep
actual endpoint use, credential execution, deployment, and activation out of
the task. Treat real account-to-ledger reconciliation and real exchange restart
evidence as UNKNOWN.
