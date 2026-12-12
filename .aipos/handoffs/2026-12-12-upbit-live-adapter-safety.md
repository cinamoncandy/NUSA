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
- Exact-head GitHub checks passed on PR #3529 head `00e8a47aedbaf55a9be0cc25554271e14d6c1084` against base `85b358b2c2588dbf994a4bab4096aeb5f895f11b`; all seven required runs passed. A separate read-only exact-head review found no actionable findings. This is not an independent human approval or release approval.

## Merge and post-merge evidence

- PR #3529: https://github.com/cinamoncandy/NUSA/pull/3529 — merged 2026-12-12 07:14:58 UTC.
- Merge commit and current `main`: `dc17db617d8cd9a32b96abbde37ef675f5d7da89`.
- Exact-head required runs passed: CI `48942841239`, Mobile Native `48942841319`, Actual PAPER Public-Market Runtime Evidence `48942841296`, Read-only Broker Credential Integration `48942841184`, Restricted LIVE Activation Rehearsal `48942841241`, Restricted LIVE Capability Surface Guard `48942841173`, and Restricted LIVE Transport Credential Readiness `48942841169`.
- Post-merge main CI `48945904964` and Actual PAPER runtime evidence `48945904981` passed.
- Android Stable Release Trigger `48945905148` failed after dispatching Android Stable Release run `48946849190`. Signing readiness passed, but `Build and publish exact stable APK` failed because Maven Central returned HTTP 429 while resolving `org.jetbrains.kotlin.jvm.gradle.plugin:2.1.20`. Firebase distribution and release finalization were skipped; the published stable target remains `85b358b2c2588dbf994a4bab4096aeb5f895f11b`, so no new artifact was published. No retry was started because it could publish an Android release and that action is outside this task.

## Remaining blockers

- A real Upbit LIVE submit/cancel adapter and credential execution transport are not implemented because WO-0051 and the OWNER decision on PR #1085 prohibit them.
- Actual read-only account-to-ledger reconciliation and real exchange outage/restart recovery remain unverified/unwired. Keep those states UNKNOWN; do not treat synthetic tests as production evidence.
- Issue #659 remains `IN_PROGRESS`; its canonical external evidence readers remain incomplete.

## Next permitted action

Keep `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, and `aiAuthority=ZERO_AUTHORITY`. Actual Upbit submit/cancel and credential execution remain blocked by WO-0051, WO-0035/0036, and the OWNER decision on PR #1085. Continue Issue #659 only through canonical read-only evidence; actual account-to-ledger reconciliation and real exchange outage/restart recovery remain UNKNOWN. Do not connect an order endpoint, change WO-0051, or claim real-account evidence.
