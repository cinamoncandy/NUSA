# Alpha Lab X3 historical exploration result — 2026-12-10

## Post-review correction — 2026-12-11

An independent review found that the pre-fix evaluator did not verify that the
first entry bar opened exactly when the signal bar closed. If that first bar was
missing, the evaluator could silently use a later bar as entry. The evaluator
now excludes that signal as an incomplete window, and synthetic regressions
cover both H-CRT and H-CANDLE.

The one-shot figures below were produced before this correction. The raw
owner-supplied output is preserved unchanged for audit history, but these
figures are **not protocol-conformant evidence** and must not support strategy
selection, profitability, or promotion. Corrected sample counts and returns
are unknown. The same historical period has not been rerun or tuned.

Benchmark-missing exclusions were 13/19 H-CRT candidates (68.4%) and 117/230
H-CANDLE candidates (50.9%). Missingness was not analyzed against candidate
outcomes; the surviving signal/basket means may therefore be non-representative.

The corrected evaluator has not received exact-head GitHub CI or an independent
review yet. Keep PR #3511 Draft and do not re-use the old result as a strategy
eligibility signal.

## Result

This is a single, post-protocol, historical exploration of H-CRT and H-CANDLE.
It is descriptive only. It is not a preregistered confirmation, a strategy
qualification, or evidence of profitability. The machine-readable host output
is preserved in `alpha-lab-x3-exploration-result-2026-12-10.json`.

The supplied terminal output reports a one-shot, read-only run with no database
mutation and no network fetch. It used stored 1-minute candles strictly before
`2026-11-05T00:00:00Z`, derived complete 5-minute and 1-hour bars in memory,
charged the frozen 15 bps per side, held for 12 contiguous 5-minute bars, and
compared each observation with the timestamp-matched five-market equal-weight
basket. The output reports ten fixed hypothesis-market looks; market and
pooled summaries are descriptive, with no p-values or pass/fail threshold.

| Hypothesis | Candidates | Evaluated | Overlap skipped | Incomplete hold | Benchmark missing | Mean gross | Mean net | Benchmark net | Net excess |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| H-CRT | 19 | 2 | 0 | 4 | 13 | -0.1303% | -0.4295% | -0.1429% | -0.2866%p |
| H-CANDLE | 230 | 53 | 31 | 29 | 117 | -0.1525% | -0.4516% | -0.4893% | +0.0376%p |

Returns are arithmetic means per evaluated signal, not compounded portfolio
returns. H-CANDLE's small positive excess over its benchmark does not change
the negative absolute mean net return. H-CRT has only two evaluated signals
and underperformed its benchmark. Neither result supports a profitable
strategy claim.

All five H-CANDLE market-level mean net returns were negative. Net excess was
negative in BTC and SOL, and modestly positive in ETH, NEAR, and XRP; these
subgroup rows are descriptive and were not used to select a winner. H-CRT had
one evaluated ETH signal and one NEAR signal, both with negative net excess;
BTC had nine candidate signals but no evaluable benchmark pair. The full
per-market counts and values are in the JSON output.

## Data and reproducibility limits

- The output records the source as `UPBIT_PUBLIC_CANDLES`, but also labels its
  evidence scope `CALLER_SUPPLIED_CANDLES_UNVERIFIED`. Input hashes provide
  reproducibility only; they do not authenticate the source or prove what was
  available to the research process at the time.
- Timestamps are theoretical candle close times. Feed receipt, decision
  latency, queue position, and market impact were not verified or modeled.
- The result explicitly reports statistical significance `NOT_TESTED`,
  profitability `NOT_ESTABLISHED`, execution realism `NOT_ESTABLISHED`, and
  point-in-time integrity as caller-timestamp-only.
- No sealed/blind-window outcome values or Actual PAPER artifacts were used.
  `promotionEligible` is false and `tradeAuthority` is `NONE`.

The frozen protocol remains unchanged as the pre-data rules record. This report
records the later observation; it does not alter the rules or authorize tuning
on this history. No follow-up parameter search or rerun is authorized by this
result.
