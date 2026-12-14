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


## X3b collection receipt and preregistration (2026-12-14)

One bounded retrieval completed from the approved public source. No evaluation/strategy results have been computed. Collection was saved under `/tmp/nusa-x3b-upbit-public`, outside the repository. The raw responses are not signed by the provider; SHA-256 is reproducibility/integrity evidence, not source authentication. The fetch client was invoked inline and its source-code SHA was not captured; this provenance limitation is retained.

- Acquisition time: 2026-12-13T16:12:28.333454Z (2026-12-14 KST).
- Raw dataset combined SHA-256: `e46bfe8c55e4330a5af6baf72733d582b2c8fc080eb5ae2367c61586287b3eb1`.
- Manifest SHA-256: `f2579e3e7340184c7233e6dd5f87eba99b000bc42a4343e92377b27d14094bba`.
- Per-market rows / absent minute slots from 43,200 requested minute slots: BTC 42,891 / 309; ETH 42,783 / 417; NEAR 39,615 / 3,585; SOL 42,109 / 1,091; XRP 42,896 / 304. First and last returned opens are 2026-11-05T00:00Z and 2026-12-04T23:59Z in all five markets. Missing minutes are not imputed; absence cannot distinguish no-trade minutes from provider omissions.
- Raw file SHA-256s are in the adjacent acquisition manifest; no raw data is committed to Git.

Before reading raw OHLCV for X3b, preregistered transformation/evaluator:
- Aggregation program: `aggregate_x3b.py`, SHA-256 `dff6ca5b1e5dcbac7a3c4773bc59a0504872c83a57875619fbe20f096342a2d5`.
- Evaluator: derived from frozen X3 evaluator at PR #3511 head `8210ee10cebf4c96bbce1cf6727c048fb82f8d45`; only distinct X3b rule/study identity and exclusive end constant changed. X3b evaluator SHA-256 `5964edcc4013c9f9fefcbe38a533c7c873230cf465d11d6f46d0e9581dd3d5e3`; inherited detector SHA-256 `11783e360adfe7337947a8e7a195dcaec70e3351fa8e9b204ced83fdb2cb8a39`.
- Expected buckets per market: 8,640 5m and 720 1h. Use exact UTC epoch-aligned contiguous constituent minutes only. Open=first, high=max, low=min, close=last, volume=sum. Reject duplicate, malformed, unsorted or out-of-period rows. Incomplete 5m/1h buckets are excluded, never filled. Evaluator retains its strict close-before-end boundary; bars closing exactly at 2026-12-05T00:00Z are excluded. No data before interval start is used for warmup.
- Frozen signals, 15 bps/side, 12 contiguous 5m hold, same-time equal-weight baseline, ten fixed looks, and descriptive-only/no-pass/no-promotion rules are unchanged. No tuning or route comparison.

Status: `OWNER_APPROVED_ONE_BOUNDED_PUBLIC_FETCH_COMPLETE; X3B_EVALUATION_NOT_YET_RUN`. Source/provenance limitations remain explicit.


## X3b one-shot result receipt (2026-12-14)

The preregistered aggregation and evaluator were each run once on the bounded public collection. The result JSON is preserved at `docs/research/alpha-lab-x3b-exploration-result-2026-12-14.json` (result SHA-256 `5d176bf90c42b2781e5c45f01f74cbb9684e36eda8418a81c15a6ab5f793918c`). Aggregation summary SHA-256: `f76b0e1d990d5bf22039f59bb532fc8d64d995704f960fea3f926b9ae6d574ee`.

Coverage (complete / expected): BTC 5m 8,571/8,640 and 1h 707/720; ETH 8,468/8,640 and 648/720; NEAR 6,484/8,640 and 234/720; SOL 7,936/8,640 and 438/720; XRP 8,575/8,640 and 710/720. All incomplete buckets were excluded.

Descriptive signal-return summaries (simple means; not compounded portfolio returns):
- H-CRT: 11 candidate signals, 4 evaluated, 7 excluded for missing timestamp-matched benchmark. Mean net return -0.6302%; benchmark net -0.5546%; net excess -0.0756 percentage points. Evaluated observations came only from SOL (4); no inference or cross-market selection is warranted.
- H-CANDLE: 478 candidates, 178 evaluated, 67 overlap skips, 44 incomplete holds, 189 benchmark-missing exclusions. Mean net return -0.6635%; benchmark net -0.6529%; net excess -0.0106 percentage points. By-market mean net returns: BTC -0.6057%, ETH -0.6597%, NEAR -0.8961%, SOL -0.6883%, XRP -0.4767%.

The frozen evaluator records EXPLORATION_ONLY, significance NOT_TESTED, profitability NOT_ESTABLISHED, execution realism NOT_ESTABLISHED, and trade authority NONE. These are modeled theoretical OHLC returns with fixed 15 bps per-side costs; no actual feed receipt latency, spread/impact, queue, fills, or account return is measured. Public API fingerprints establish reproducibility, not signed source authenticity. The fetcher source hash was not captured. No strategy qualification, promotion, or trading change follows from this run.


## Owner decisions E1–E4 (2026-12-14)

OWNER accepted all four design recommendations in chat:
- E1: retain the 0.05 annual family-wise alpha budget; register H-CRT and H-CANDLE on 2027-01-02 under the fresh annual budget at 0.0125 alpha each (0.025 total allocated to these two hypotheses).
- E2: adopt gatekeeping; H-COMBO and H-TFM may be registered only after an earlier hypothesis passes or reaches its separately predeclared milestone/futility decision.
- E3: TimesFM uses offline pinned weights on the isolated research runner only; CORE must verify licence and exact weight hash first. This does not authorize a model download or external connection.
- E4: historical screening before registration is allowed only as declared, non-confirmatory exploration with the family look count recorded. X3b recorded ten fixed hypothesis-market looks; its results remain descriptive and cannot count as confirmation.

These decisions unblock preparation of the separate X4 preregistration. They do not themselves constitute X4 registration, authorize additional data access, choose an unrecorded minimum detectable effect, or permit a forward-data read before the Jan 2 registration.


## Owner-approved one-time X3b power-planning descriptives (2026-12-14)

After the X4 MDE blocker was explained, OWNER authorized: “X3b 자료로 기술통계 1회 승인.” This is a separate one-time descriptive planning pass over the already collected and hashed X3b dataset; it permits no network fetch or new source.

- Use only the previously hashed X3b 5m/1h aggregates (aggregation summary SHA-256 `f76b0e1d990d5bf22039f59bb532fc8d64d995704f960fea3f926b9ae6d574ee`) and the same frozen signal/cost/hold rules. Do not rerun the X3b study for performance selection; instrument its existing evaluator solely to expose the already-computed sample outcomes for planning summaries.
- Diagnostic source is the exact PR #3511 evaluator at HEAD `31f9d9b2ee6521f1e920c8213e8362aa5aba343e`, with only X3b identity/end and telemetry-only sample export added. SHA-256: `7e9879464a707fa9b9c9a878be36ef56bcde806214acfe90b7d722d9ef5ce0dd`. It adds market/hypothesis labels to existing event outcomes and does not alter signals, eligibility, costs, holding, missingness, or benchmark logic.
- One run only. Report candidate/evaluated/overlap/incomplete/benchmark-missing counts; per-signal net-excess count, mean, median, sample SD, 5th/95th percentiles; descriptive market-level summaries; number of UTC dates with candidates/evaluations and count-per-date summaries; linear count-rate projection to 250 24-hour market-day equivalents clearly labelled exploratory and non-predictive.
- Do not compute p-values, choose winners, alter thresholds, rerun/tune, or treat these outputs as strategy evidence. No account-level P&L/risk unit is provided by X3b, so no valid MDE/power conclusion is authorized; return dispersion alone cannot make observations independent.
- The previous ten strategy-market historical looks remain disclosed; this adds two descriptive hypothesis-level planning summaries, not new strategy candidates or confirmatory alpha spending.

This planning authorization does not register H-CRT/H-CANDLE, authorize post-2027-01-02 forward data collection, or change the adopted alpha/gatekeeping decisions.


## Pre-run diagnostic instrumentation amendment

Before execution, the one-time planning diagnostic was amended to include UTC signal-close timestamps for all frozen candidate events, including skipped/unmatched ones, so candidate-date counts are reproducible. This only exports existing event metadata and does not change signal rules or outcomes. The prior diagnostic SHA in the earlier preregistration is superseded before execution: new SHA-256 `00c1bdc5974ff86f140f22f734f2cdf21d3713966d33417534d8d1747790e556`. Added predeclared outputs: number of dates with candidate/evaluable events and candidate/evaluable counts per UTC date. No other metric or protocol changed.


## Final pre-run diagnostic timestamp amendment

To report evaluated dates accurately, the telemetry-only diagnostic now attaches the frozen candidate's signal-close UTC timestamp to each already-computed sample as well as exporting all candidate timestamps. This metadata-only change does not alter any return, inclusion, or signal rule. The prior diagnostic SHA `00c1bdc5974ff86f140f22f734f2cdf21d3713966d33417534d8d1747790e556` was not executed and is superseded before execution by SHA-256 `821bb138a7eacfee503f1417b73706b96cfec2b948e56824c8c50949d2ce7e50`. Predeclared UTC date counts remain included.


## One-time X3b power-planning descriptive result (2026-12-14)

The single OWNER-approved planning diagnostic ran once on the existing 5m/1h aggregates and returned exact equality with the prior X3b summary object. Artifact: `docs/research/alpha-lab-x3b-power-planning-descriptives-2026-12-14.json`, SHA-256 `f1c814f7dccc20be8f1a727d1663a9312c6e1685171179fd5eef3e14d6f9619e`; commit `8b90e845eb0599669de1a5298d2d3cd88af68cc8`.

- H-CRT: 11 candidate signals in 30 calendar days, 4 evaluable outcomes (all from SOL); linear 250-day projection 92 candidates / 33 evaluable. Net-excess mean -0.0756 percentage points, sample SD 0.2279 pp, n=4; q05 -0.2240 pp and q95 +0.1988 pp.
- H-CANDLE: 478 candidates, 178 evaluable over 30 days; candidates occurred on 28/30 days and evaluable outcomes on 23/30. Linear 250-day projection 3,983 candidates / 1,483 evaluable. Net-excess mean -0.01065 pp, sample SD 0.5917 pp, n=178; q05 -0.9847 pp and q95 +0.6933 pp. All five market mean net returns in the original result remain negative.

These projections assume the observed 30-day rate persists; they are descriptive only and not forecast or power estimates. No p-values, strategy selection, or parameter change. X3b does not provide account-level returns or a valid initial-risk denominator, and signal outcomes' serial/cross-market dependence is not established. Therefore the one-time analysis does **not** identify a valid MDE or power level and cannot satisfy X4's preregistration gate by itself. No second analysis or fetch is authorized.
