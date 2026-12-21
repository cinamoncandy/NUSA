# Upbit Live Adapter implementation status and fail-closed repair

## Objective and boundary

Continue the existing Issue #659 rehearsal/readiness scope. Preserve `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`, and fail-closed behavior. Actual LIVE activation, real-money order/cancel/transfer, deployment, and credential execution are out of scope.

## Repository evidence

- Issue #659 permits local order rehearsal, idempotency, duplicate suppression, unknown-result reconciliation, restart/recovery, and kill-switch gates; it explicitly forbids actual submit/cancel and blind retry.
- PR #646 merged a dormant Upbit authenticated execution foundation and delegated adapter. PR #692 merged the generic dormant execution boundary without a real broker transport. PR #849 merged read-only readiness readers while leaving missing external account evidence UNKNOWN.
- PR #1085 is closed. OWNER review on its exact head rejected `POST /v1/orders`, `DELETE /v1/order`, restricted-live order/cancel-all IPC, and treating environment flags or confirmation strings as authority.
- WO-0035 and WO-0036 are completed and prohibit execution transport/credential use. WO-0051 is still `HUMAN_ENVIRONMENT_ONLY` and blocks LIVE transport connection and real-money mutation.
- The existing execution lifecycle, fake adapter, durable idempotency, partial fill, unknown submission recovery, restart replay, order/fill/balance/position/PnL reconciliation contracts, account/environment checks, and kill-switch boundaries are already present. Their validation is synthetic/local and does not establish real-account reconciliation or external broker recovery.

## Change

Implementation commit `e9dab1e29c9fdfc7f5c16f1f2901438a689b7ddf` on `codex/issue-659-order-rehearsal-safety-20261212` removes the dormant delegating LIVE execution adapter, hard-fixes the environment mutation flag to false, restricts the Upbit execution REST client to GET requests, and blocks the external order-test request before fetch. Three regressions failed on the old behavior before the repair: the external POST path was callable, an injected adapter could be wrapped, and a forged confirmation object was accepted.

No execution, risk, capital, or threshold behavior was enabled. Tests use injected fake transports and synthetic providers only; there were no actual exchange calls or credentials.

## Validation

- Targeted execution, reconciliation, persistence/restart, mock adapter, and LIVE safety suite: 91/91 pass.
- Root TypeScript compile: pass.
- Architecture, safety invariants, restricted-LIVE governance/capability, read-only broker integration, repository truth, AIPOS YAML/drift/conformance/provenance/evidence checks, and the five preflight component scripts: pass.
- Exact-head GitHub CI is pending until the final branch head is pushed and a Draft PR is opened. No non-author review is claimed; OWNER previously requested proceeding without one.

## Remaining blockers

- A real Upbit LIVE submit/cancel adapter and credential execution transport are not implemented because WO-0051 and the OWNER decision on PR #1085 prohibit them.
- Actual read-only account-to-ledger reconciliation and real exchange outage/restart recovery remain unverified/unwired. Keep those states UNKNOWN; do not treat synthetic tests as production evidence.
- Issue #659 remains `IN_PROGRESS`; its canonical external evidence readers remain incomplete.

## Next permitted action

Complete AIPOS validation and workspace cleanup, push the existing branch as a fast-forward, open one Draft PR, then inspect CI and its exact head. Do not merge, deploy, activate LIVE, change WO-0051, or claim real-account evidence.
