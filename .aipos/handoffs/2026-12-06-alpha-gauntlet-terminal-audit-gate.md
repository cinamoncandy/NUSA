# Alpha Gauntlet terminal holdout readiness gate

## Result

Added `scripts/lib/terminal-holdout-readiness.js`, a pure metadata-only checker for a future terminal holdout handoff. It binds the exact candidate source commit/tree, preregistration, development result, candidate set, and selected candidate; any changed identity invalidates the review and custody pins.

The checker requires explicit attestations for the fixed alpha budget and verified exploration ledger, a real net-R provider, adverse same-bar OHLC execution, complete process-resource limits, full validation at the exact head, and independent exact-head review. Custody metadata must name a distinct custodian, pin one evaluation and an allowed-output manifest, claim durably before any read, and consume the claim on failure.

Even when every synthetic field is complete, the only positive result is `READY_FOR_EXTERNAL_CUSTODIAN_VERIFICATION`; `executionAuthorized` remains false. The helper does not authenticate evidence or identity and does not implement a one-use claim service.

## Validation

- `node --test tests/terminal-holdout-readiness.test.js`: 5/5 passed.
- `node --check scripts/lib/terminal-holdout-readiness.js`: passed.
- `git diff --check`: passed.
- Synthetic getters for holdout candles and market rows were not accessed.

## Still blocked

No terminal tail was read, hashed, cloned, evaluated, or consumed. No experiment was run. Net-R, same-bar OHLC, portable RSS/direct API isolation, full repository validation, independent exact-head review, verified custodian identity, and durable one-time claim enforcement remain unresolved. The parent P1 order remains `IN_PROGRESS`; this is not an audit result, performance claim, or release authorization.

Safety remains `PAPER_ONLY / liveAuthority=NONE / productionMutationAllowed=false / aiAuthority=ZERO_AUTHORITY / FAIL_CLOSED`.
