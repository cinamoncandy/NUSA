# Alpha Gauntlet next gate: owner decision packet

**Status:** OWNER APPROVED FOR CANDIDATE-LEVEL NET-R AGGREGATION ONLY. The approval below does not approve a model, risk policy, data access, experiment, or terminal audit.

**Candidate:** local branch `codex/alpha-gauntlet-p1-consolidated-20261206`, code commit `9d3b53a44684294463209d2f38c31c07ff9a577f`. AIPOS validation evidence was refreshed after this code commit; no remote PR or review is claimed.

The implementation remains `P1_CORE_INCOMPLETE`; candidate decisions remain `NOT_ELIGIBLE`. The current code is PAPER_ONLY / ZERO_AUTHORITY / FAIL_CLOSED. No real or sealed data was accessed, and no experiment was run.

## Owner-approved net-R aggregation addendum

On 2026-12-06 the owner approved the following candidate-level contract for the existing Net-R work order:

- The candidate statistic is the arithmetic mean across completed original entry lots. Group all partial exit rows by originating BUY entry-lot ID, sum after-cost net PnL within each lot, and divide once by that lot's positive initial risk amount.
- Any closed lot with missing, invalid, inconsistent, or non-finite risk/PnL makes the entire candidate aggregate unavailable. Do not omit incomplete lots.
- Any open position at the end of an outer test fold makes that fold and the candidate aggregate unavailable. Do not treat open PnL as zero or infer a mark-to-market R rule.
- Require at least 30 completed entry lots for every candidate in every outer test fold. A larger preregistered power-analysis minimum supersedes 30. This is only a sample floor; it does not prove significance or eligibility.
- The serialized risk provider remains `NONE`; this approval defines aggregation only. Net-R remains unavailable until a separately approved provider is integrated.

The child work order records this scope amendment and adds the independent verifier path. The candidate remains `NOT_ELIGIBLE` and P1 remains incomplete.

## Other unresolved contracts before evaluator integration

1. **Actual net-R provider**
   - No current provider is approved or configured. Do not infer risk from PnL, drawdown, or price movement. Serialized results must remain unavailable until a separate provider decision and integration.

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
