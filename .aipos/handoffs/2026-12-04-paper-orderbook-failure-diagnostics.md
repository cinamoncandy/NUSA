# Handoff — bounded Actual PAPER orderbook failure diagnostics

## Current status (reconciled 2026-12-06)

- PR #3451 remains CLOSED/MERGED at corrected head 71f3c71d90a3c46de0b7f8b637c0b6dc4643b5d7 and merge commit 10bda0338d23141ea78e368977e179d853ac7d41. Its diagnostics-only work is complete; the original PAPER_ORDERBOOK_UNRECONCILED cause remains unknown.
- The cross-spawn advisory that failed the 10bda... main CI was addressed by the 7.1.2 patch carried in PR #3261 and merged at 22f1efbb740fc55e5270dac43a5e64f5e6aa8dc4.
- On the #3261 merge-commit push, CI 47531155485, Actual PAPER 47531155430, Android Stable Release Trigger 47531155449, Event Bridge 47531155471, Sandbox New-File Guard 47531155473, and Mobile Native 47531155533 passed. Android Release Pipeline Guard 47531155455 initially failed before DSL validation because Maven Central returned HTTP 429 fetching org.jetbrains.kotlin.jvm.gradle.plugin:2.1.20. On 2026-12-06, its failed job alone was retried as run attempt 2 (job 145958804336) and passed. This is separate from #3451 diagnostics and is tracked in WO-OPS-20261205-RELEASE-UNBLOCK-INTEGRATION; no artifacts or host data were accessed.
- Do not manually rerun Actual PAPER or infer that the old orderbook cause was fixed. No host deployment or release action is authorized here.

## Historical status at #3451 merge (2026-12-04)

- Work order: `WO-OPS-20261204-PAPER-ORDERBOOK-DIAGNOSTICS` — `COMPLETED` for the diagnostics-only scope.
- PR #3451 is closed and merged. Corrected PR HEAD: `71f3c71d90a3c46de0b7f8b637c0b6dc4643b5d7`; merge commit/current main at reconciliation: `10bda0338d23141ea78e368977e179d853ac7d41`; merged at `2026-12-04T23:21:32Z`.
- Exact-head checks on the corrected PR HEAD passed 6/6: CI `47390196249`, Actual PAPER `47390196060`, Activation `47390196438`, Transport `47390196242`, Capability `47390196000`, Broker `47390196059`.
- The standard post-merge Actual PAPER run `47446089924` passed. No later failure has exercised the new diagnostic fields, so the original `PAPER_ORDERBOOK_UNRECONCILED` cause remains unknown. No manual rerun was performed.
- At the 2026-12-04 merge snapshot, CI 47446090002 failed at the Security gate on high cross-spawn advisory 1251581; Android Stable Release Trigger 47446089945 failed waiting for exact-main CI. Event Bridge 47446090085 and Sandbox New-File Guard 47446089922 passed. The issue was later addressed by #3261 as recorded above. Only the failed job log was inspected for that gate cause; no artifacts were opened.
- GitHub lists zero formal review submissions on #3451. The supplied `ACCEPT` report is recorded as advisory evidence; its reviewer identity is not established from GitHub metadata.
- Next: no further action under this work order. If a future standard Actual PAPER run fails, inspect only `feed_diagnostics`; any runtime repair requires a separate work order. Preserve PAPER_ONLY / ZERO_AUTHORITY / FAIL_CLOSED.

The sections below retain the pre-merge implementation history. Any earlier statement that #3451 is open, draft, or awaiting its corrected-head CI is superseded by this status section.

## Task

- Work order: `WO-OPS-20261204-PAPER-ORDERBOOK-DIAGNOSTICS`.
- Base: current `main` at `30bf63765c1140aa9b916916e77e507a9b884542` when this work began.
- Implementation branch: `WO-OPS-20261204-PAPER-ORDERBOOK-DIAGNOSTICS`.
- Scope is limited to adding existing read-only feed-health counters to the sanitized Actual PAPER failure tuple and synthetic tests.

## Evidence that prompted the task

For PR #3359 head `5abb03bd77cc15d69518e94b86575177cdd54b6a`, Actual PAPER run `46324460790` failed. The artifact was downloaded only after verifying the exact-head failure writer does not persist quote or orderbook values on this failure path. Only an allowlisted projection was read.

- Startup synchronization was `CLEAN_STARTUP`, with two consecutive clean snapshots and zero startup synchronization errors.
- Observation failed after 31.283 seconds and 32 samples.
- Decision cycles observed: 0.
- Failure: `PAPER_RUNTIME_NOT_RUNNING`.
- Diagnostic: `HALTED`, `KILL_SWITCH_ACTIVE`, scheduler running, last error `PAPER_ORDERBOOK_UNRECONCILED`.
- This points to an observation-time orderbook reconciliation failure, not a failure in the bounded startup gate. It does not establish whether the cause was a feed gap or a missing, expired, or invalid REST snapshot.

## Implementation contract

Add only sanitized telemetry already available in the read-only operations snapshot:

- disconnect count and stale-gap count, bounded to 1,000,000;
- maximum stale gap, bounded to 86,400,000 ms;
- the validated counter-window start time;
- last market-event age as a fixed enum bucket.

Missing, malformed, or excessive values become `UNKNOWN` or `OVER_LIMIT`. Do not include market symbols, prices, orderbook sizes, raw errors, response bodies, account values, credentials, or identifiers. No failure classification, grace period, retry, readiness, runtime or trading behavior may change.

## Validation and limits

Initial implementation validation before the review-driven correction:

- `node --test tests/actual-paper-runtime-observation.test.js`: 41/41 passed.
- `node --check scripts/actual-paper-runtime-e2e.js` and `git diff --check`: passed.
- `pnpm run preflight`: passed, including Node 24.22.3 runtime, portability, platform-independent tests, Android release contract, AIPOS work-order status, and strict YAML parsing.
- `pnpm run aipos:yaml`, `pnpm run aipos:drift`, `pnpm run aipos:provenance`, and `pnpm run aipos:conformance`: passed.

The initial PR head `4994742ef3ce4ed34771ae67f58b27a8f338774b` passed exact-head GitHub CI 6/6 (runs `47354202541`, `47354202718`, `47354202561`, `47354202476`, `47354202771`, `47354202478`). The Actual PAPER standard check passed; its artifact was not opened. This evidence applies only to the initial head.

## Review findings and correction

A read-only review of the initial head found that negative or pre-2020 `lastMarketEventAt` values were classified as `OVER_10M`, and requested exact boundary and sensitive-field sentinel tests. The implementation now requires valid epoch timestamps from 2020 through the JavaScript Date maximum before calculating age. New synthetic tests cover exact inclusive counters/date skew and inject order, credential, account, raw-error, response-body, and unknown heartbeat sentinels. Focused tests pass 43/43; `node --check`, `git diff --check`, preflight, and AIPOS YAML/drift/provenance/conformance checks pass on the corrected working tree. The corrected code has not yet been pushed, so its exact-head CI is pending; do not reuse the initial head's CI as evidence for the corrected head.

PR #3451 remains OPEN/Draft. Push the correction only after final local validation; then use standard exact-head CI, without manually rerunning the prior failed workflow. No host access, deployment, market-history fetch/look, or order is authorized.

Even if new telemetry points to a provider/feed issue, this change is diagnostic only. A subsequent runtime fix requires separate evidence and scope; do not claim this work order resolves the underlying failure.
