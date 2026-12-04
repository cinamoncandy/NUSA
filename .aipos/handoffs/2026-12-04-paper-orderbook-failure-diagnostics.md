# Handoff — bounded Actual PAPER orderbook failure diagnostics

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
