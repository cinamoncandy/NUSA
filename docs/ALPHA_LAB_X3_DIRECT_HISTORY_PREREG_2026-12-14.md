# X3 direct-history preregistration — 2026-12-14

## State

OWNER approved the complete bounded scope in chat (“전체 범위 승인”) after the exact source, market set, UTC interval, and no-derivation route were presented. This is one exploratory historical X3 run. It is separate from the already-recorded X3b 2026-11 window and from any confirmatory X4 study.

**Data status at initial preregistration: NOT COLLECTED.** The owner-authorized first collection attempt later stopped at HTTP 429; its partial output is not eligible for evaluation. The replacement-attempt status and new exact-head review gate are recorded in the amendment at the end of this document.

## Approved source and window

- Source: public, unauthenticated Upbit market-candle REST endpoints only:
  - direct 5-minute candles: `/v1/candles/minutes/5`
  - direct 1-hour candles: `/v1/candles/minutes/60`
- Markets: exactly KRW-BTC, KRW-ETH, KRW-NEAR, KRW-SOL, KRW-XRP.
- Candle open-time interval: `[2021-12-20T00:00:00Z, 2023-07-03T00:00:00Z)`.
- Request only the named market-candle endpoints. No account/order endpoints, authentication, private data, Oracle/runtime database, or other source.
- Use the direct 5m and direct 60m series. Do not derive either interval from 1m material. Do not mix direct and derived routes.
- Do not use bars opened outside the interval. A signal is evaluable only when its complete signal, entry, 12-bar hold, required 1h reference, and timestamp-matched benchmark are within the approved interval. Bars/contexts outside the left boundary are unavailable for warm-up; wait until enough in-window closed bars and a fully closed in-window hourly reference exist.
- If the public endpoint cannot provide the approved interval or a matching direct 5m/1h series, stop. Do not substitute another source or date range.
- Upbit candle responses may omit intervals with no trade. Missing rows are unclassified absence, not zero-volume candles. Never interpolate, forward-fill, or synthesize bars. Exclude affected signals/benchmarks and report missingness separately.
- Preserve raw response bytes and request metadata outside Git; record UTC acquisition time, exact endpoint/parameters, page/cursor counts, per-market coverage and gaps, raw-file and dataset SHA-256 values, and provenance limits before any evaluator reads OHLCV. Hashes establish integrity/reproducibility, not provider authenticity.

## Frozen evaluator and numeric definitions

Reuse the existing X3 implementation and its detector without edits. The frozen source is PR #3511 head `1eb4943932224226c216c1c331272a9450be2f8f`, files `scripts/alpha-lab/x3-exploration.js` and `scripts/alpha-lab/price-action-detectors.js`. The current X3 ruleset is `X3_EXPLORATION_2026-12-10_V1`; no rule may be tuned after data access.

- Declared look count: exactly 10, two hypotheses (H-CRT and the single union H-CANDLE) across five markets. No per-pattern looks, subgroup selection, or result-based winner selection.
- H-CRT: long-only 5m low strictly below the prior fully closed 1h reference low and 5m close strictly back inside that range; use the latest two confirmed 5m swing lows with two-bar confirmation lag and require the latest to be strictly higher (minimum higher-low fraction 0); signal close must lie within the 0.500–0.618 inclusive reference-range fraction.
- H-CANDLE: one union signal of Hammer, Bullish Engulfing, and Morning Star. Prior trend is 12 contiguous closed 5m bars with close-to-close return at or below -0.5%. Hammer: body/range <=0.30, lower-shadow/body >=2.0, upper-shadow/body <=0.50. Bullish Engulfing: body expansion >=1.0x with strict body engulfment. Morning Star: first body/range >=0.60, middle <=0.30, final close recovers >=0.50 of first body. A market/timestamp contributes at most one union signal.
- Reference availability: the 1h reference must be fully closed and its close time no later than the 5m signal open; only fully closed signal bars may be used.
- Entry: open of the first 5m bar immediately after signal close; non-adjacent or missing entry bars are incomplete, never delayed.
- Exit: close of the 12th contiguous 5m bar from entry. At most one active observation per market/hypothesis; signals during an active hold are skipped.
- Costs: fixed adverse-price 15 bps per side, applied to entry and exit using the frozen evaluator formula. This is a modeled cost, not an observed fill.
- Benchmark: same-time, same-hold, same-cost five-market equal-weight basket. If any market lacks a complete aligned bar, exclude the candidate/benchmark pair; never impute.
- Timestamp semantics: theoretical candle timestamps only. Feed receipt, decision/network latency, spread/impact, queue, and actual fills are unavailable and must remain unclaimed.

## Predeclared output and interpretation

Report per hypothesis and market: candidate signals, evaluated signals, overlap skips, incomplete holds, benchmark-missing exclusions, mean gross/net signal return, benchmark gross/net return, and gross/net excess. Retain source-code and data hashes and per-market missingness.

This is descriptive exploration only: no p-values, t-statistics, confidence intervals, pass/fail, MDE/power, strategy selection, profitability conclusion, eligibility, promotion, or trade authority. No account-level compounding or R-multiple claim. The result cannot serve as confirmatory evidence or an X4 registration.

## Review and execution gate

Before retrieval, a non-author reviewer must review this exact preregistration on the exact PR head and confirm that the data route, interval, definitions, look count, missingness, and output contract are frozen. After review, pin and validate the bounded acquisition script and record its SHA-256 before fetching. Keep PR #3511 Draft. Do not change merge/release/operating state. No raw candle access, fetch, aggregation, or experiment is authorized until both gates are recorded.


## Bounded acquisition implementation — pinned, not executed

- Script: `scripts/alpha-lab/fetch-x3-direct-history.js`.
- Script SHA-256: `11d460bcac4f02aad40a828528150128d50dc7a899ce1f62fb53a398d08ca366`.
- Source was checked out from PR #3511 at the recorded script commit; `node --check` passed on the exact fetched bytes. A mock-only synthetic run passed for all ten market/interval combinations, checked endpoint/market/window/count bounds, and confirmed an empty series fails closed. No live API call, candle retrieval, aggregation, or experiment was run.
- The script is hard-bounded to the approved endpoints, five markets, and open-time interval. It writes only normalized in-scope OHLCV rows and a manifest outside the repository; timestamps alone are used to discard Upbit cursor-boundary rows earlier than the approved start. It stops on HTTP errors, malformed/duplicate rows, non-decreasing cursors, or page-limit exhaustion. No retry, interpolation, or fallback source is implemented.
- It records page cursors/counts, per-series coverage/missing-slot counts, normalized-row hashes, acquisition timestamps, and its own source hash. NDJSON rows are written newest-first; any downstream evaluator must sort by `openTimeMs` ascending and recheck uniqueness. Missing slots remain unclassified; no zero-volume candles are synthesized.

The data gate remains closed until a non-author review approves the exact preregistration and bounded script at the same exact PR HEAD. Current candidate head when this note was prepared: `e115eff34788d2d604a06d27b50041efc91017c6`.

## Owner-approved replacement collection amendment — 2026-12-14

After the first bounded collection stopped on HTTP 429, OWNER approved one replacement attempt for this same scope, conditioned on collector correction and independent review. This authorizes exactly one new collection attempt after the amended collector is approved on the exact PR HEAD. It does not authorize another source, market, interval, derivation, hypothesis, or evaluation.

### First attempt disposition

- The initial collector terminated on `HTTP_ERROR_429` without retry, as designed.
- Output remains outside Git at `/tmp/nusa-x3-direct-history-data-approved`.
- Partial files: `KRW-BTC_5m.ndjson`, 18,265,362 bytes, SHA-256 `f0c029042e5f009ff72f336bd564da92a9c40a8489c5ee3d9442dc3aba4de6c7`; `KRW-BTC_60m.ndjson`, empty, SHA-256 `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`.
- No completion manifest exists. The partial output is preserved but must not be read for signal evaluation, aggregation, or performance analysis. It is not combined with the replacement attempt.

### Replacement collector and retention contract

- Updated collector: `scripts/alpha-lab/fetch-x3-direct-history.js`, SHA-256 `871a29ecb27b66bfb8ce3237cbadb488e4e291052b0e9af0b6f88d1ff08ffa2e`.
- Synthetic regression test: `tests/alpha-lab-x3-direct-history-fetch.test.js`, SHA-256 `740e98796efacace37430b12038fe1c15e335f2122deb4cbbc9a5320a998b538`.
- Retain exact response bytes outside Git. If every candle row in a successful page is within the approved interval, retain the exact full response body; if the response includes left-boundary cursor spillover, retain exact JSON byte slices only for in-scope row objects and discard out-of-window OHLCV bytes without parsing or storing them. Retain full HTTP error bodies such as 429. Record the exact request URL/parameters, request and response UTC timestamps, HTTP status, selected non-secret response headers, full-body byte length and opaque SHA-256, retained-artifact byte length/hash, cursor/page order, row count, and normalized per-series hash.
- Write an incomplete manifest with accumulated page metadata and available response bodies for handled HTTP/parse/API failures. A non-2xx response, including 429, is preserved and then terminates the attempt; do not retry or continue to another series.
- Request pacing: wait at least 500 ms before the next page after a successful full page; if Upbit's `remaining-req` reports `sec <= 1`, wait at least 1,100 ms. Respect any server limits expressed by those headers. This is a pacing rule, not a retry authorization.
- The manifest records separate aggregate SHA-256 values for retained source-artifact descriptors and normalized in-scope rows. The response-body digest on a boundary-spillover page is an opaque integrity hash only; out-of-window candle values are not retained. An incomplete attempt remains ineligible for evaluation.

### Replacement attempt gate and status

- The replacement attempt uses only the already-approved direct 5m/60m endpoints, five KRW markets, and `[2021-12-20T00:00:00Z, 2023-07-03T00:00:00Z)`; it excludes the first attempt's partial outputs.
- The exact script hash above and this amendment must be on the same PR HEAD. A non-author reviewer must review and approve that exact HEAD, including the source, pacing, error behavior, retention, markets, interval, missingness, and frozen output rules, before the replacement fetch.
- After review, perform exactly one replacement collection to the new empty output directory `/tmp/nusa-x3-direct-history-data-replacement`, outside the repository. If that attempt fails or remains incomplete, stop; no further retry or data analysis is authorized by this amendment.
- Current status: `OWNER_APPROVED_REPLACEMENT_PENDING_EXACT_HEAD_INDEPENDENT_REVIEW`. No replacement fetch, aggregation, or evaluation has run.


## Owner-approved third collection amendment — 2026-12-14

The second attempt also stopped on HTTP 429, this time during the first requested series (KRW-BTC 5m). OWNER approved one additional attempt in the active conversation at 2026-12-14T06:47:51Z, limited to the exact source, markets, interval, hypotheses, and output rules already preregistered here. This approval authorizes exactly one third collection attempt after the revised collector and this amendment are present on the same exact PR HEAD and independently reviewed. It does not authorize retry within the attempt or any fourth attempt.

### Second attempt disposition

- Collector stopped at page 496 with HTTP 429 and response body {"name":"too_many_requests"}; response headers recorded remaining-req sec=0 and no Retry-After header.
- 495 successful pages and 99,000 in-scope BTC 5m rows were retained before failure. The attempt manifest status is COLLECTION_INCOMPLETE; no other series completed. The partial data is preserved outside Git at /tmp/nusa-x3-direct-history-data-replacement and must not be evaluated, aggregated, or combined with another attempt.
- Manifest SHA-256: f449c520e97debf86cff5de4c3199c60230c58643964ac5f1533694e7e631b13. Error body SHA-256: afc0174d3df0a98976189bff3ee0f4a19dbd951cafa154396374b71731b7aa40.

### Revised collector controls

- Minimum delay after each successful page: 2,000 ms. If remaining-req sec<=1: 2,500 ms.
- HTTP errors, including 429, remain persist-and-stop with no retry. This attempt is not a test of recovery after 429; it is one fresh bounded collection at a lower request rate.
- All other output retention, provenance, market, interval, and frozen X3 evaluator rules remain unchanged. The second attempt's partial files are excluded.

### Third attempt gate

- Revised collector: `scripts/alpha-lab/fetch-x3-direct-history.js`, SHA-256 `65e6c78ccd60dd58d8de9615af7333ead5f1bb0bc779765c376e3f85c8da7efe`.
- Synthetic regression test: `tests/alpha-lab-x3-direct-history-fetch.test.js`, SHA-256 `4b60ca7757b9d997128c3a2e8574fa6aa4ff5be2b2bf6aee8425218fec387803`.
- These exact hashes and this amendment are recorded in the active work order on the same PR HEAD. A non-author reviewer must approve that exact HEAD after checking the request pacing, failure behavior, retained artifacts, exact markets and dates, and frozen evaluation scope.
- Once approved, perform exactly one new collection to a fresh empty outside-repository directory: /tmp/nusa-x3-direct-history-data-third-attempt. If incomplete or failed, stop; no further collection, retry, or evaluation is authorized by this amendment.
- A complete manifest and integrity/coverage checks are required before the single preregistered descriptive evaluation. No profitability, eligibility, promotion, or trade-authority claim is permitted.
- ## Third attempt outcome — 2026-12-14

The owner-approved and exact-head-reviewed third collection ran once from 2026-12-14T07:03:49.339Z to 2026-12-14T09:11:00.752Z, then stopped with COLLECTION_IO_ERROR because the filesystem had 0 bytes available (7.9 GB total, 100% used). The incomplete manifest is /tmp/nusa-x3-direct-history-data-third-attempt/manifest.json, SHA-256 f5791aa2f636b7f3afd049c80cdad14f475a21dae380df404e5a3cfde615eee8. It records six completed series: BTC, ETH, and NEAR at 5m/60m; SOL 5m is a 14,471,299-byte partial file absent from manifest partialSeries. 3,293 raw page artifacts are preserved outside Git. Preserve all files; partial SOL and all incomplete-scope data are excluded from evaluation. No aggregation or evaluation ran. The one authorized attempt is exhausted; no additional collection, retry, or evaluation is authorized.

Current status: THIRD_ATTEMPT_FAILED_COLLECTION_IO_ERROR; PR #3511 remains OPEN/Draft.


## Additional owner-authorized collection amendment — 2026-12-14

OWNER approved one additional collection in the active conversation at approximately 2026-12-14 09:23 UTC. This authorization is limited to exactly one fresh attempt under the same direct public Upbit source, five markets, 5m/60m intervals, UTC open-time window, frozen X3 rules, ten-look count, and descriptive output contract above. It does not authorize another source, date range, interval derivation, hypothesis, retry within the attempt, or combining prior attempts.

The third attempt remains failed and excluded: its incomplete manifest is `/tmp/nusa-x3-direct-history-data-third-attempt/manifest.json`, SHA-256 `f5791aa2f636b7f3afd049c80cdad14f475a21dae380df404e5a3cfde615eee8`; no aggregation or evaluation was run. Preserve all prior attempt outputs and repository WIP.

Reuse the currently pinned collector `65e6c78ccd60dd58d8de9615af7333ead5f1bb0bc779765c376e3f85c8da7efe` and synthetic regression test `4b60ca7757b9d997128c3a2e8574fa6aa4ff5be2b2bf6aee8425218fec387803`. Before retrieval, check free space and use only a new empty output directory outside Git. A non-author reviewer must approve the exact PR HEAD containing this amendment and the pinned hashes. No retrieval or analysis is authorized before that review. The fourth attempt, if reviewed and run, is one-shot; on any incomplete result, stop without retry or evaluation of partial data. A complete result remains limited to the already-preregistered descriptive evaluation. PR #3511 remains Draft.
