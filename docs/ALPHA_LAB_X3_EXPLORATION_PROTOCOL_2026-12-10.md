# Alpha Lab X3 exploratory protocol — 2026-12-10

## State

This file freezes one exploratory ruleset before any price data is read. It is
not an X4 preregistration, a confirmatory study, or a strategy eligibility
decision. The implementation is research-only and emits no order authority.

No X3 price evaluation has been run. The latest X1 coverage report records only
an allowed 60-minute discovery segment (2021-12-20 through the candle starting
2023-07-01 23:00 UTC) for KRW-BTC, KRW-ETH, KRW-NEAR, KRW-SOL, and KRW-XRP. It
reports no safe 5-minute discovery manifest. The work order prohibits a new
data fetch unless the existing collector already covers the required interval;
therefore X3 is blocked on 5-minute inputs. X1 manifest counts do not establish
5-minute price availability.

## Fixed study definition

- Allowed candle close times are strictly earlier than `2026-11-05T00:00:00Z`.
  Rows at or beyond that boundary are excluded before reading OHLC values.
- Markets: exactly KRW-BTC, KRW-ETH, KRW-NEAR, KRW-SOL, and KRW-XRP.
- Declared look count: 10, defined as two hypotheses for each of the five
  markets. H-CANDLE is one union signal; individual patterns are not separate
  looks. Market and pooled rows are descriptive only and cannot be used to
  select a winner.
- Each hypothesis emits long-only theoretical signals from closed candles.
  Entry is the open of the first 5-minute candle after the signal candle closes.
  Timestamps are theoretical candle times only; feed-receipt time and decision
  latency are unavailable and are not modeled.
- Holding period: the close of the 12th contiguous 5-minute candle from entry
  (60 minutes). A missing candle in the hold or benchmark window excludes the
  pair; no interpolation or synthetic fill is allowed. At most one
  observation is recorded per market/hypothesis while a prior 12-bar holding
  window is active.
- Cost: fixed 15 bps adverse-price cost per side. For entry open `E` and exit
  close `X`, net return is `(X * (1 - 0.0015)) / (E * (1 + 0.0015)) - 1`.
  This fixed cost does not model queue position, market impact, or observed
  execution; results are not fill-quality evidence.
- Bar-matched benchmark: the five-market equal-weight basket over the same
  entry and exit timestamps, holding length, and per-side cost. All five
  markets must have aligned complete bars; otherwise both the candidate and
  benchmark observation are excluded. Gross and net excess are the candidate
  market return minus the corresponding basket return.
- Output: candidate signal count, evaluated count, exclusions, mean gross and
  net return, mean gross and net benchmark return, and mean gross and net
  excess. Each output includes the X3 evaluator source SHA-256. Input candle
  SHA-256 values and evaluator hash support reproducibility only; they do not
  authenticate a data source. No p-values, pass/fail thresholds, Sharpe claims,
  confirmation, or promotion decisions are produced.

## H-CRT

- Use only the most recent fully closed 1-hour reference candle available
  before the 5-minute signal candle opens.
- Long signal: the 5-minute low is strictly below the reference low and the
  candle closes strictly inside the reference range.
- Market-structure filter: the two latest confirmed 5-minute swing lows use a
  two-bar confirmation lag; the latest low must be strictly higher than the
  prior low (`minimumHigherLowFraction = 0`).
- Fibonacci filter: signal close is between 0.500 and 0.618 inclusive of the
  reference-range fraction `(close - referenceLow) / (referenceHigh -
  referenceLow)`.
- Upper sweeps, ambiguous sweeps, unconfirmed structure, and failed range
  returns do not qualify.

## H-CANDLE

One long-only union of Hammer, Bullish Engulfing, and Morning Star. A market and
timestamp can contribute at most one union signal, even if detectors emit more
than one bullish pattern.

- Prior trend: 12 contiguous bars before the pattern; close-to-close return must
  be at or below `-0.5%`.
- Hammer: body/range at most `0.30`; lower-shadow/body at least `2.0`; upper-
  shadow/body at most `0.50`.
- Bullish Engulfing: current real body expands the previous real body by at
  least `1.0x`; the existing detector also requires strict body engulfment and
  the prior downtrend.
- Morning Star: first body/range at least `0.60`; middle body/range at most
  `0.30`; final close recovers at least `0.50` of the first candle body; the
  existing detector also requires the prior downtrend and contiguous bars.
- The remaining required detector fields are frozen as
  `dojiBodyToRangeMax=0.10`, `gravestoneLowerShadowToRangeMax=0.10`, and
  `gravestoneUpperShadowToRangeMin=0.60`; they do not add bearish signals to
  this long-only H-CANDLE union.

## Interpretation limits and gates

The evaluator reports descriptive historical observations only. It cannot
establish that prices were available to the research process at each decision
time, verify feed receipt times, model decision latency, reconstruct fills, or
prove source provenance. Caller timestamps and hashes do not establish
point-in-time availability.
No sealed/blind-window values, order-book data, Actual PAPER artifacts, or
post-cutoff prices may be used. A future run must use an already approved,
existing 5-minute collector/data source and preserve its provenance. Results
must not be tuned or treated as confirmatory; forward preregistration remains
separate.

PAPER_ONLY, ZERO_AUTHORITY, FAIL_CLOSED, `liveAuthority=NONE`,
`productionMutationAllowed=false`, and `aiAuthority=ZERO_AUTHORITY` remain in
force.
