# X3b data-scope decision — 2026-12-14

## Decision

OWNER (@cinamoncandy) authorizes one new, exploratory X3b evaluation on the exact scope below. This records the OWNER's chat instruction to proceed with X3 and approval of the proposed scope. The earlier X3 evaluation and its pre-fix output remain excluded; X3b is a separate, non-overlapping window.

- Data route: existing NUSA one-minute material only; derive both the 5-minute signal bars and 1-hour reference bars in memory. No network fetch and no new source.
- Markets: KRW-BTC, KRW-ETH, KRW-NEAR, KRW-SOL, KRW-XRP.
- UTC interval: [2026-11-05T00:00:00Z, 2026-12-05T00:00:00Z).
- This window is disjoint from the prior X3 protocol's exclusive pre-2026-11-05 cutoff.
- Research only: preserve the frozen X3 signal rules, 15 bps per-side modeled cost, 12 contiguous 5-minute-bar holding period, same-time equal-weight benchmark, and descriptive-only outputs. No p-values, winner selection, pass/fail, eligibility, promotion, or trade authority.

## Aggregation and availability rules

- Use UTC epoch-aligned 5-minute and 1-hour buckets.
- A 5-minute bucket requires exactly five distinct, ordered, contiguous 1-minute rows; a 1-hour bucket requires exactly sixty. Aggregate open=first open, high=max high, low=min low, close=last close, and volume=sum volume.
- Reject duplicates and out-of-order rows. Do not interpolate, forward-fill, or manufacture missing observations. Exclude affected signal/benchmark pairs when required buckets are incomplete.
- A bucket is available only after its last constituent minute is closed and recorded. The 1-hour reference is eligible only if its close time is no later than the 5-minute signal close. The entry rule remains the first 5-minute open strictly after signal close.
- Preserve missingness counts and source provenance in the result.

## Pre-data source gate

The authorization covers only the existing one-minute snapshot matching the approved markets and interval. Before reading OHLCV rows, record its exact dataset/source ID, version, manifest or database fingerprint, provenance limitations, and verified coverage metadata in the active work order. If an exact pre-existing snapshot cannot be identified without fetching new data, or if its coverage is incomplete, stop and report the blocker. Do not substitute another source or date range.

