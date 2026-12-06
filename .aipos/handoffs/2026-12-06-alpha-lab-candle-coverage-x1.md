# Alpha Lab X1 — KRW candle coverage and gaps

## Scope

Work Order: `WO-RESEARCH-20261130-CODEX-ALPHA-LAB-P1-P3` (step X1)  
PR: [#3460](https://github.com/cinamoncandy/NUSA/pull/3460)  
Branch: `codex/wo-research-20261130-alpha-lab-x1-candle-coverage`  
Base: GitHub `main` at `22f1efbb740fc55e5270dac43a5e64f5e6aa8dc4`  
Code-bearing HEAD: `bea6d0d2aba41722414db50e6b9d7d922fd6b31a`  
PR state: OPEN / Draft. Exact-head CI passed at `57be9485763793b4dc11fef96ca96b5fba93b247`; this document-only follow-up will require fresh exact-head checks.

This slice reports only metadata from the existing allowed 60-minute discovery manifest. It parses the manifest JSON but only dereferences allowed discovery metadata. It never opens candle CSVs or holdout/hold-back CSV contents, order-book data, or the more recent manifests whose candle ranges cross the protected cutoff. It makes no network requests and fetches no new data.

## Implementation

- `scripts/alpha-lab/candle-coverage.js` reads manifest metadata only, accepts only `KRW-*` discovery CSV entries for 5m/60m, validates interval alignment and `observed + missing = expected`, and excludes any segment whose last candle reaches the exclusive `2026-11-05T00:00:00Z` cutoff.
- Holdback filenames are skipped by key before their metadata values are dereferenced. The JSON document is parsed as a whole, but holdback values and all CSV contents do not enter the output.
- Duplicate market/interval discovery segments fail closed rather than being added twice.
- `NO_MANIFEST` is explicitly unknown coverage, never an assertion of zero candles.
- The command writes the short report and machine-readable summary under `docs/`.

## Manifest-reported result

The permitted historical discovery segment covers 2021-12-20 through the candle starting 2023-07-01 23:00 UTC for five KRW markets. Each 60-minute count reconciles against the manifest's listed hours:

| Market | Observed | Expected | Missing | Missing share |
|---|---:|---:|---:|---:|
| KRW-BTC | 13,398 | 13,416 | 18 | 0.1342% |
| KRW-ETH | 13,398 | 13,416 | 18 | 0.1342% |
| KRW-NEAR | 13,395 | 13,416 | 21 | 0.1565% |
| KRW-SOL | 13,398 | 13,416 | 18 | 0.1342% |
| KRW-XRP | 13,397 | 13,416 | 19 | 0.1416% |

No safe 5-minute discovery manifest was available in the included inputs, so 5m coverage remains unknown for these markets. The manifest records missing-candle counts but no individual gap timestamps; the report therefore does not claim gap locations. This 2021–2023 segment says nothing about present-day freshness or all KRW markets.

## Validation and safety

- Synthetic tests: **4/4 passed**, covering discovery-only handling, holdback-value non-dereference, cutoff exclusion, arithmetic mismatch rejection, duplicate rejection, and explicit unknown coverage.
- The report generator was run against the tracked discovery manifest; it uses only discovery metadata and does not open the underlying CSVs or any held-back CSV.
- Runtime, portability, platform-independent-test, Android contract, AIPOS work-order status, and strict YAML validation components passed when invoked directly. `pnpm run preflight` initially could not create the environment's default pnpm store; dependencies were installed with a writable `/tmp` store before direct validation.
- `node --check`, scoped ESLint, and `git diff --check` passed.
- Exact-head GitHub checks on `57be9485763793b4dc11fef96ca96b5fba93b247`: 13 passed, 2 optional causal checks skipped, 0 failed. CI run `47675882956`; Actual PAPER `47675883010`; Guard `47675882995`; Readiness `47675882973`; Rehearsal `47675882979`; Verify `47675882948`. The Actual PAPER status was read; its artifact was not opened. The later document-only commit requires new exact-head checks.

No blind-window prices, holdback outcomes, order-book data, or network data source was accessed. No profitability, strategy result, or execution claim is made.

The PR remains Draft pending exact-head CI and non-author review. No promotion, order authority, Ready transition, merge, or deployment is requested.
