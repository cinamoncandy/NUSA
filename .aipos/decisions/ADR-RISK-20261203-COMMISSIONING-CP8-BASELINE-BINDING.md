# ADR-RISK-20261203-COMMISSIONING-CP8-BASELINE-BINDING

## Status
Proposed (draft PR; needs a non-author review of the exact head). PAPER only. liveAuthority NONE, productionMutationAllowed false, aiAuthority ZERO_AUTHORITY, realOrderAuthority false. Fail closed.

## Context
The grant's `strategyParameterHash` was only checked as 64 hex and never compared with anything, and the docs never named the baseline id. Tests used made-up ids and hashes.

## Decision
- `OWNER_BASELINE_SPECIFICATION_HASH` is exported from `ownerBaselinePaperStrategy.ts`, computed by the function the binding uses. Value: `0e16f87408502b0031a4a959ce4529cf1d66f8533addf54693558a103581313d`. Baseline id: `owner-baseline-sma-5-20`.
- The controller accepts only that pair for `--strategy-id` and `--strategy-hash` (named refusal `NOT_BASELINE_STRATEGY`, before any write). Its table equals the cloud constants (test).
- The boundary's commissioning second check passes the specification hash of the order's own candidate binding to the authority; a hash that differs or is absent is refused `NOT_BASELINE_SPECIFICATION` (after the id check). Only the commissioning second check changed; the number of statistical-permit sites and the order of checks are unchanged.
- Rejected: reading the id from the live decision (it would make the id dynamic and weaken the no-back-door rule).

## Consequences
Only an order from the exact baseline specification can use a grant; a challenger or any changed baseline parameter is refused. A deliberate change of the baseline changes the hash and needs a new controller table and a new grant. The first grant may produce no order: the baseline trades only on an SMA 5/20 cross, so the grant length (24 h at most) is the owner's informed choice. The controller changed: re-stage and re-run `install.sh --upgrade-controller`. No release, grant or order is part of this change.
