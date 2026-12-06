# Alpha Gauntlet next gate: owner decision packet

**Status:** DRAFT FOR OWNER DECISION. This packet records unresolved contract fields; it does not approve a model, risk policy, data access, experiment, or implementation.

**Candidate:** local branch `codex/alpha-gauntlet-p1-consolidated-20261206`, code commit `231b0dd512f6415c606236d05b132107468ef82d`, latest documentation commit `0a13402ef7f876929e70f6fb3040518d309b7eeb`.

The implementation remains `P1_CORE_INCOMPLETE`; candidate decisions remain `NOT_ELIGIBLE`. The current code is PAPER_ONLY / ZERO_AUTHORITY / FAIL_CLOSED. No real or sealed data was accessed, and no experiment was run.

## Contracts needed before more evaluator implementation

1. **Net R provider and candidate aggregation**
   - The existing per-trade contract is already defined: after-cost matched-trade PnL divided by the positive initial-risk amount supplied by the risk layer at entry; partial exits allocate that risk proportionally; missing risk stays unavailable.
   - Identify the actual risk-layer provider/interface that the serialized Gauntlet may call, or state that no provider will be integrated.
   - Define one candidate-level statistic over available per-trade net R, including how missing values, unmatched/open trades, and the minimum trade count are handled. No implementation may infer risk from PnL, drawdown, or price movement.

2. **Stop/target level source for OHLC execution**
   - Name the approved source and type of absolute stop and target levels.
   - Specify when levels become effective, how long/short direction and bar frequency are represented, and what the runner does if either level is missing or invalid.
   - The adverse same-bar resolver is implemented as a pure helper; the current runner remains close-only until this contract is approved.

3. **Process resource isolation**
   - The CLI already has fixed request, result, candle, work, wall-time, aggregate CPU, and V8 heap limits.
   - Either approve an enforceable OS-specific process RSS limit and the supported runtime/platform boundary, plus a rule for direct in-process API calls, or explicitly retain `PROCESS_RSS_LIMIT_NOT_ENFORCED` and `COMPUTE_BUDGET_NOT_ENFORCED` as blockers.
   - Do not claim the current Node worker provides an OS-level RSS cap.

4. **Terminal audit custody**
   - Name the distinct custodian and the trusted mechanism that authenticates that identity.
   - Specify the durable single-use claim store, atomic claim-before-read behavior, consume-on-failure rule, allowed output manifest, and audit record retention.
   - The current readiness helper checks metadata only; it does not authorize, authenticate, or read the final evaluation.

## Separate prerequisites before algorithm comparison

- Verify the E1 strict registry reader and E4 programme-ledger integration on main, with exact-head CI and independent review. The production registry/checkpoint must not be inspected here.
- If registry initialization is needed, obtain a separate owner authorization and audited initialization procedure before any candidate registration.
- Confirm that LightGBM is available in an already locked, approved CPU-only runtime. A new native runtime or dependency requires its own reviewed work order.
- Freeze the complete pre-registration: data manifests and hashes, point-in-time feature/label definitions, nested folds, purge/embargo, search spaces, seeds, total looks, compute budgets, metrics, superiority margins, risk non-inferiority limits, and analysis-code hash.
- Obtain independent exact-head review of the evaluator implementation. Do not use a self-review as an independent review.

Until every applicable item is recorded and independently checked, keep the P1 in progress, keep candidates ineligible, and do not inspect labels/outcomes, register hypotheses, access sealed data, or launch an experiment.
