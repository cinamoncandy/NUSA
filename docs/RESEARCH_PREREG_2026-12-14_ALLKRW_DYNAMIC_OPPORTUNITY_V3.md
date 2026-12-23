# Upbit all-KRW dynamic opportunity ranking — preregistration v3

**Status: DRAFT; synthetic-only; no outcome or market-data access authorized.** Version 3 adds a frozen freshness rule in response to the exact-head review finding that a same-hour feature could be nearly one hour old at selection. Versions 1 and 2 remain unchanged.

## Frozen timing rule

For each completed-candle feature row, let `featureEndAt` be the UTC candle close, `featureAvailableAt` the first time the complete feature value and its provenance are available, and `decisionAt` the actual evaluation time. Both `featureAvailableAt - featureEndAt` and `decisionAt - featureEndAt` must be in `[0, 120000]` milliseconds. The observed `decisionAt - featureAvailableAt` is recorded separately. A missing freshness policy or any row outside either bound makes the entire universe decision `INSUFFICIENT`; it is not ranked, retried against a later snapshot, backfilled, or backdated.

The 120,000 ms ceiling reuses NUSA's existing active, validated completed-candle feature contract: `apps/cloud/src/featureRegistry.ts`, `realized-volatility` v1, `updateFrequencyMs: 60000`, `freshnessRequirementMs: 120000`, and provenance `completed-candles`. This is the conservative software ceiling for this synthetic contract, not evidence that the proposed Upbit producer meets it. The upstream producer's event-time/receipt-time mapping and source latency remain unverified and are still required pre-data gates.

## Synthetic-only acceptance cases

- A feature available 1 ms after candle close and decided at 1 ms is accepted; the output reports availability lag and decision feature age separately.
- Exactly 120,000 ms for both arrival lag and decision-time feature age is accepted.
- 120,001 ms arrival lag is refused as `FEATURE_AVAILABILITY_TOO_LATE`.
- 120,001 ms decision-time feature age is refused as `FEATURE_TOO_OLD_AT_DECISION`, even when the feature arrived promptly.
- The reviewed `featureAvailableAt = featureEndAt + 3,599,999 ms` case is refused and cannot yield `CANDIDATE_SELECTED`.
- Missing, zero, or over-ceiling freshness policy is refused.

These tests validate timestamp handling only. They do not establish source reliability, opportunity quality, execution, cost, profitability, or eligibility. M1's 15-minute research data remains out of scope in the current collection plan.

## Pre-data boundary

No data operation is authorized by this version. The source producer, point-in-time universe, exact dates, endpoint/rate limits, retained storage, execution-cost evidence, statistical protocol, independent review, and separate OWNER run authorization remain unresolved. Any producer mismatch or missing timestamp continues to fail closed.
