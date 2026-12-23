# Upbit all-KRW dynamic opportunity ranking — preregistration v2

**Status: DRAFT; not registered for outcome access.** This version amends the synthetic input-time contract and M3 candidate condition before any market-value access or experiment. Version 1 remains unchanged as the prior draft record. This amendment does not authorize data collection, reads, aggregation, evaluation, or promotion.

## Changes from v1

1. **Decision timing:** one attempt is scheduled for each UTC hourly bucket. `featureEndAt` identifies that bucket boundary. `decisionAt` is the actual time at which the complete feature set is evaluated, and may be later than the boundary. Every row must have `featureEndAt = floor(decisionAt / 3,600,000) × 3,600,000`; `featureAvailableAt` must satisfy `featureEndAt ≤ featureAvailableAt ≤ decisionAt`. Thus data arriving 1 ms after the boundary is accepted only when `decisionAt` is at or after its arrival and still in that UTC hour. If the next hourly bucket begins first, the previous bucket is stale and is refused. No decision is backdated. Actual availability-to-decision lag must be recorded and carried into the existing execution evaluator; this adapter makes no fill claim.
2. **M3 absolute direction:** a candidate must have both `return60m > 0` and `return60m > universeMedianReturn60m`. Relative leadership among negative-return markets alone is not an opportunity.

M0, M1, M2, universe completeness, ranking, tie-breaking, abstention, costs, fixed 60-minute primary exit, and all eligibility gates otherwise remain as in v1. The multiplicity family remains M0–M3; v2 adds no new candidate or exit variant.

## Synthetic-only acceptance cases

- A complete feature set available 1 ms after the hourly boundary is accepted when the evaluation timestamp follows that availability within the same UTC hour.
- A feature set from the previous bucket is refused after the next UTC hour begins.
- M3 returns `NO_ELIGIBLE_OPPORTUNITY` when every market's absolute 60-minute return is negative, even if one market is relatively strongest.
- Existing deterministic ranking, tie, incomplete-universe, missing-feature, and future-feature regressions remain unchanged.

These cases establish software behavior only. They do not establish alpha, execution quality, costs, profitability, or eligibility.

## Remaining pre-data gates

All source, exact-date, point-in-time membership, quote/cost, fill, statistical, retention, independent review, and owner-authorization gates in v1 remain in force. No market values have been accessed under v2. The data work order remains `AUTHOR_PLAN_ONLY`, and no run is authorized.
