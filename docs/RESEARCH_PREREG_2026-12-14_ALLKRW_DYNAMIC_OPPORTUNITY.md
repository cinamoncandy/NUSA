# Upbit all-KRW dynamic opportunity ranking — preregistration draft

**Status: DRAFT; not registered for outcome access.** This file freezes the signal definitions and rank rules for the synthetic adapter. It does not authorize candle or quote reads, a fetch, aggregation, or an experiment. The exact market source, UTC evaluation dates, alternative exit family, and data-scope authorization remain open.

## Aim and boundary

Test whether point-in-time selection across Upbit KRW spot markets has economic value over cash and the existing fixed-market reference under identical capital, decision times, and execution costs. The ranker returns a research candidate only. It does not place or authorize orders. A future result is `NO_ELIGIBLE_STRATEGY` unless all existing qualification gates pass independently.

Previous broad-universe and ALLKRW results are discovery/negative evidence only. They do not certify these four exact definitions, and no previously viewed historical or holdout interval may be used as confirmatory evidence. The selected decision interval must begin after this preregistration and its review; exact dates require a separate recorded data-scope approval.

## Frozen signal definitions (synthetic adapter contract)

Signals are evaluated once per full UTC hour `t`, only after the observation ending at `t` is closed and available. The supplied `featureEndAt` must equal the decision hour, `featureAvailableAt` must be at or after it and no later than `decisionAt`, and no feature may use a row beyond that time. If data is not available at the decision hour, that hour is unavailable; it is not backdated or shifted. At least 20 listed markets must be available, reusing the existing cross-sectional minimum; below that the decision is `INSUFFICIENT_DATA`. Each input row represents one market in the complete point-in-time KRW universe at `t`; incomplete universe membership or any missing/incomplete market features makes that decision `INSUFFICIENT_DATA`, not a smaller survivor universe. The complete market list must account for listing and delisting at each decision time.

Returns use quote-currency close prices and are decimal returns. Turnover uses KRW traded value, not base-asset volume. Every variant selects at most one top-ranked candidate at a decision time. Ties resolve by ascending market code. A no-signal result is an abstention, not a zero-return trade.

| ID | Candidate condition | Rank score |
|---|---|---|
| M0 | 60-minute close return `r60 = close(t) / close(t-60m) - 1 > 0` | `r60` |
| M1 | Acceleration `a15 = r15(now) - r15(previous)` is positive and relative turnover `RV15 > 1` | `a15 × ln(RV15)`; `RV15` is current closed 15-minute KRW turnover divided by the median of the 96 immediately preceding, non-overlapping 15-minute turnover windows |
| M2 | Current closed 60-minute close exceeds the maximum high in the 24 immediately preceding completed hours; hourly relative turnover `RV1h > 1` | Normalized breakout `(close(t) - prior24hHigh) / ATR14h × ln(RV1h)`; `ATR14h` is Wilder ATR over the 14 completed hourly bars strictly preceding the breakout hour (ending at `t-1h`), and `RV1h` is current hourly KRW turnover divided by the median of the 24 immediately preceding completed hourly turnover windows |
| M3 | 60-minute return exceeds the median 60-minute return of the same complete eligible universe; prior 24-hour KRW turnover is positive | Mean of the market's midrank percentile for excess 60-minute return and midrank percentile for `ln(turnover24h)` within the eligible cross-section |

For M1 and M2, missing turnover windows are not imputed; zero or undefined denominators are insufficient data. M2 with nonpositive or undefined `ATR14h` is insufficient data. For M3, the cross-sectional median and percentiles use only the complete point-in-time universe. M0–M3 are four distinct hypotheses; any future threshold or exit variant increases the declared multiplicity family before outcomes are read.

The rank adapter consumes derived point-in-time fields; it does not build candles or features. Before any data use, the upstream feature producer must prove these exact windows, availability timestamps, gap treatment, and prefix invariance with synthetic tests and independent review. The adapter cannot turn unverified features into data-quality evidence.

## Timing, fills, cost, and primary exit

The synthetic adapter makes no fill claim. Same-close fills are forbidden. The future primary evaluation, if separately authorized, will use the existing execution/evaluation path and its current minimum-cost contract. Its primary exit is a fixed 60-minute hold so M0–M3 are compared under the same horizon. Actual quote ask/bid, fees, spread, and slippage must not be double-counted; quote-only observations are not confirmed fills. No next eligible observation is `UNFILLED`/`NO_NEXT_OBSERVATION`, and incomplete exit evidence is not silently marked to zero.

Alternative exits requested for later comparison (fixed TP/SL, ATR trail, momentum weakening, OFI/CVD reversal, and alternate time limits) are **not frozen or pass-eligible in this draft**. OFI/CVD requires event-level input and a separately verified data contract. Each alternative exit needs its exact formula, data availability rule, multiplicity count, and independent review recorded before any evaluation outcome is accessed.

## Evaluation gates still required before market values

1. Owner record naming the exact source/artifact, full point-in-time market universe, UTC start/end, timeframe, provenance, and allowed operation.
2. Independent review of this preregistration, especially input availability time, delisted-market coverage, quote semantics, cost accounting, exit rules, benchmark construction, trial count, and statistical decision rule.
3. Exact non-overlapping evaluation dates, candidate/exit family count, and existing eligibility thresholds frozen before the first market-value read.
4. Demonstrated data completeness and timestamp alignment. No forward-fill, fabricated zero, incomplete candle, or substitution of a current survivor list for historical membership.
5. Existing Alpha Lab/Alpha Gauntlet evaluator, ledger, cost contract, and independent verifier reused; no duplicate backtester or ledger.

Until all gates are recorded, only code inspection and deterministic synthetic tests are allowed. Missing market history, cost/fill inputs, power assumptions, or statistical prerequisites must yield `INSUFFICIENT_DATA`/`NOT_ELIGIBLE`. Synthetic results establish software behavior only, never alpha or market profitability.
