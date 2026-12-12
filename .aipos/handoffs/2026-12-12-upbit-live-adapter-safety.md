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
- Issue #659 remains `IN_PROGRESS`; canonical risk, governance, shadow, exact-head, and other external evidence readers remain incomplete.

## Read-only relay wiring in PR #3530

- Current Draft PR: https://github.com/cinamoncandy/NUSA/pull/3530 (`codex/issue-659-postmerge-state-20261212`, based on `dc17db617d8cd9a32b96abbde37ef675f5d7da89`).
- The existing Upbit relay account summary now returns only a masked credential hint and a stable HMAC-SHA256 fingerprint alongside the previously sanitized balances/assets. Raw Upbit credentials are not returned.
- Cloud uses only authenticated `GET http://127.0.0.1:3001/api/v1/account/summary`, polls every 30 seconds, and marks evidence stale after the existing 90-second bound. Both Cloud production composition roots wire the same monitor into the existing REAL_READ_ONLY endpoint and `LiveReadinessSourceProvider` readers.
- Missing/invalid tokens, stale/malformed summaries, authentication failures, and relay errors remain non-ready. Reconciliation remains `UNKNOWN`; no order endpoint is called, and `liveAuthority=NONE`, `productionMutationAllowed=false`, and `aiAuthority=ZERO_AUTHORITY` are fixed.
- Local validation after the last edit: focused Cloud tests 13/13, Upbit relay tests 21/21, focused TypeScript dependency-graph check and emit, AIPOS YAML/drift/provenance/evidence, architecture/safety, restricted-LIVE, and read-only-broker guards pass. The full repository TypeScript check could not run because the minimal temporary tool install lacks unrelated Electron/React/Vitest/Sigstore workspace dependencies. The security gate confirmed backports PASS and secret scan 0, but license verification is blocked because the full lockfile package metadata is not installed. No production relay, secret file, or Oracle runtime was read; deployed token availability and live account status remain `UNKNOWN`.
- Owner requested no non-author review. Keep PR #3530 Draft; exact-head GitHub CI remains pending. No deployment, merge, or runtime evidence claim.

### Exact-head CI follow-up

- The first published head `7ea4970368e4f35463032528c2e4fca856f4180e` passed the Restricted LIVE Activation Rehearsal, Restricted LIVE Transport Credential Readiness, Restricted LIVE Capability Surface Guard, Read-only Broker Credential Integration, and Actual PAPER Public-Market Runtime Evidence workflows. Its CI validation job failed at the security gate because two test fixture values used a non-approved literal bearer-token placeholder; coverage shards passed, and later validation steps were skipped.
- Replaced both fixture literals with the security scanner's explicit `test` placeholder without changing the scan rules. `tests/real-read-only-runtime-monitor.test.js` passes 5/5 and the changed-file secret scan reports zero findings. A fresh exact-head CI run is required after publishing this correction.
- PR #3530 remained Draft and mergeable at head `7ea4970`; publish the correction with a guarded fast-forward update, then recheck its exact-head CI. Do not deploy, merge, access credentials, or request non-author review.

## Next permitted action

Keep `PAPER_ONLY`, `liveAuthority=NONE`, `productionMutationAllowed=false`, and `aiAuthority=ZERO_AUTHORITY`. Publish the scanner-clean test-fixture correction to the existing Draft PR #3530, then verify the new exact-head CI. Do not request non-author review, mark Ready, deploy, merge, connect an order endpoint, change WO-0051, access production secrets, or claim runtime account-to-ledger/recovery evidence. Continue Issue #659 only through canonical read-only evidence; actual account-to-ledger reconciliation and real exchange outage/restart recovery remain UNKNOWN.
