# Upbit adapter code-only implementation closeout

PR #3533 merged the dormant Upbit execution adapter to main; its exact head passed CI and the required safety/PAPER companion workflows. The adapter remains disconnected from production, and actual LIVE use remains blocked.

This handoff supersedes the earlier pending-PR and adapter-removal status in `2026-12-12-issue659-upbit-execution-adapter.md` and `2026-12-12-upbit-live-adapter-safety.md`.

## Verified repository state

- Current main at verification: `97f70a819ab355542e42c7e2ed7203590143ac98`.
- PR #3533 head: `bfdc3843f573101760a8861d6276d7c615b27bf9`.
- PR #3533 merge commit: `0b8704ca9ba40d0372aac2e5d9a2508cecbee31b`.
- Main retains `UpbitOrderMutationRestClient` and `UpbitExchangeExecutionPort` on the existing durable execution contract. The default `createLiveOrderExecutionAdapter()` still throws, `liveOrderMutationEnabled` remains hard-coded false, and no production composition root registers the mutating adapter.
- The explicit code-only decision is `.aipos/decisions/ADR-ISSUE-659-20261212-UPBIT-ADAPTER-CODE-ONLY.md`. This closes only implementation and synthetic-validation scope.

## Validation evidence

- Exact-head CI: run `48972635483`, success at PR head `bfdc3843f573101760a8861d6276d7c615b27bf9`.
- Actual PAPER public-market runtime evidence: run `48972635452`, success at the same head. This did not exercise or activate the LIVE adapter.
- Read-only Broker Credential Integration: `48972635475`, success.
- Restricted LIVE Transport Credential Readiness: `48972635407`, success.
- Restricted LIVE Activation Rehearsal: `48972635403`, success.
- Restricted LIVE Capability Surface Guard: `48972635425`, success.
- Mobile Native: `48972635420`, success.
- PR body records focused Upbit execution tests 10/10 after its fixture-only security-scan correction; earlier local evidence records the broader focused synthetic suites.

## Remaining boundary

- No real Upbit credential, account request, order, cancel, transfer, withdrawal, or deployment was used.
- Real account-to-ledger reconciliation and actual broker outage/restart recovery remain `UNKNOWN`; synthetic evidence does not establish them.
- WO-0051 remains `HUMAN_ENVIRONMENT_ONLY`. Actual LIVE transport connection, credential execution, real-money mutation, activation, and risk-envelope change require separate human/environment authorization.
- No non-author review was performed, per OWNER instruction. Exact-head CI results are reported as CI evidence, not as a review or release authorization.

## Next permitted action

The Issue #659 code-only adapter implementation is complete. Continue only with a separately scoped permitted non-LIVE work order; do not connect or activate the adapter.
