# Alpha Lab X1 — KRW candle coverage and gaps

Report date: 2026-12-06 UTC  
Protected cutoff: candles ending at or after 2026-11-05T00:00:00.000Z are excluded.  
Inputs: tracked manifest metadata only; discovery segments only. No candle CSVs, holdout/hold-back segments, order-book data, or network fetches were used.

## Results

| Interval | Market | Coverage | Observed | Expected | Missing | Missing share |
|---|---|---:|---:|---:|---:|---:|
| 5m | KRW-BTC | NO_MANIFEST | — | — | — | — |
| 5m | KRW-ETH | NO_MANIFEST | — | — | — | — |
| 5m | KRW-NEAR | NO_MANIFEST | — | — | — | — |
| 5m | KRW-SOL | NO_MANIFEST | — | — | — | — |
| 5m | KRW-XRP | NO_MANIFEST | — | — | — | — |
| 1h | KRW-BTC | MANIFEST_REPORTED | 13398 | 13416 | 18 | 0.1342% |
| 1h | KRW-ETH | MANIFEST_REPORTED | 13398 | 13416 | 18 | 0.1342% |
| 1h | KRW-NEAR | MANIFEST_REPORTED | 13395 | 13416 | 21 | 0.1565% |
| 1h | KRW-SOL | MANIFEST_REPORTED | 13398 | 13416 | 18 | 0.1342% |
| 1h | KRW-XRP | MANIFEST_REPORTED | 13397 | 13416 | 19 | 0.1416% |

## Limits

- Manifest-reported counts were reconciled arithmetically; underlying candle files were not opened or hash-verified.
- Missing-candle counts do not identify contiguous gap locations because the manifest has no gap timestamp list.
- No 5m discovery segment was present in the safe manifest inputs used for this report; NO_MANIFEST means unknown coverage, not zero candles.
- The available 1h discovery segment is historical and does not establish current data freshness or represent every KRW market.
