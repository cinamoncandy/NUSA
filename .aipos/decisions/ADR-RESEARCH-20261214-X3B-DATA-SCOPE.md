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

## Source identity preflight status

- Repository code identifies one-minute source/version as `UPBIT_PUBLIC_CANDLES:minute:1:v1`; the code-level source fingerprint is `sha256("UPBIT_PUBLIC_CANDLES:minute:1:v1")`.
- The expected durable store is the existing NUSA SQLite state DB selected by `NUSA_CLOUD_STATE_DB_PATH`, table `research_dataset_material`. This identifies the storage contract but is not an exact dataset snapshot ID or row-data fingerprint.
- Repository inventory found a tracked 1-minute closes artifact dated 2026-10-08, outside the approved X3b interval; no tracked 1-minute snapshot/manifest for the approved interval was identified.
- Status: `BLOCKED_SOURCE_SNAPSHOT_NOT_AVAILABLE_IN_APPROVED_WORKSPACE`. No OHLCV rows, SQLite database, or Oracle host were accessed; no network fetch or experiment was run. The code-level fingerprint must not be represented as authenticating dataset rows.
- Resume only if an existing, non-Oracle snapshot for the exact approved markets and interval is supplied or made available within the approved workspace. Record its dataset ID, version, exact fingerprint, provenance limits, and metadata-only coverage before reading OHLCV rows.

## Repository metadata-only snapshot check

- `docs/research-data/broad-universe-fetch-manifests-2026-11-24.json` states its artifacts contain public Upbit 60-minute candles only. Its reproduced group manifests/fingerprints therefore do not identify the approved 1-minute source or interval.
- `docs/research-data/history-mining-upbit-60m-manifest-2026-11-23.json` is also explicitly a 60-minute source. The only tracked 1-minute closes artifact found is dated 2026-10-08, outside X3b.
- No OHLCV values were opened. No SQLite or Oracle database, workflow artifact ZIP, network source, or external store was accessed.
- Source gate remains `BLOCKED_SOURCE_SNAPSHOT_NOT_AVAILABLE_IN_APPROVED_WORKSPACE`; no data read, derivation, or X3b experiment is authorized until a matching existing non-Oracle 1-minute snapshot and its dataset fingerprint are supplied or located within the approved workspace.


## Owner amendment — one bounded public collection (2026-12-14)

After the source blocker was explained, OWNER instructed: “새 수집” (“new collection”). This authorizes one bounded retrieval for the already approved X3b study only, superseding the earlier “no network fetch” restriction solely for this collection. It does not authorize use of Oracle, any runtime state DB, private credentials, exchange order/account endpoints, other markets, or another period.

- Source: Upbit public REST candle endpoint, `https://api.upbit.com/v1/candles/minutes/1`; market OHLCV only, no authentication.
- Markets and interval remain exactly as above: five KRW markets, `[2026-11-05T00:00:00Z, 2026-12-05T00:00:00Z)`.
- Request only 1-minute candles with open time in the half-open interval. Use bounded pagination, at most 200 rows per request, cursor strictly decreasing, and honor server rate-limit headers; reject duplicate/out-of-range rows. Do not request anything beyond the approved end, and stop on API error, cursor stall, or incomplete coverage rather than filling gaps.
- Preserve untouched response rows and request metadata outside the repository working tree; record acquisition time, endpoint/parameters, response/page counts, coverage and gap counts, transformation/script SHA-256, and final dataset SHA-256 before reading rows for the X3b evaluation. No interpolation, forward fill, or synthetic values.
- The existing one-shot X3b evaluation rules remain unchanged and exploratory only. Raw collection is not a trading signal or strategy eligibility evidence.
- Authorization status: `OWNER_APPROVED_ONE_BOUNDED_PUBLIC_FETCH`.
