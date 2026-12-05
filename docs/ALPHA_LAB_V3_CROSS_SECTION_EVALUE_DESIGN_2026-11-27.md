# Alpha Lab v3: cross-section evidence with anytime-valid tests, and the F2 check (DESIGN PROPOSAL + RESULT, 2026-11-27)

> **2026-11-30 recorder correction under review.** The standard-deviation clipping procedure described in the historical proposal below can inflate false passes for skewed zero-mean excess. PR #3361 now uses the bounded-loss mixture: `y = max(-1, excess / 0.1)`, with gains uncut, a predictable adaptive bet and a fixed lambda mixture. Its null is `E[excess | past] <= 0` for excess bounded below by -0.1. An observation below that bound is counted and any otherwise passing result becomes `PASS_PENDING_REVIEW`. The recorder also adds a hash-chained `NO_DATA` row only when no position exists and fewer than 20 markets are eligible; a pass after any such row is pending review. Synthetic tests cover three-day last-close carry and zero valuation/drop on day four. The hosted GitHub artifact restore/log-anchor path has not been exercised in a real workflow, and no market data was fetched for this correction. The proposed annual programme alpha of 0.05 is an owner-changeable assumption. Registration must fail closed without an approved programme configuration. No actual programme configuration is supplied here.


Korean summary (한 줄): 사장님 지시("니가 할 수 있는 최고로", 권장대로 진행)로 알파랩을 **횡단면(56종목 순위) + 언제 봐도 되는 검정(e-값)** 구조로 재설계했다. 합성 자료 실험(F2) 결과: 횡단면은 **같은 예측력에서 샤프를 크게 올리지만**, **수수료가 매일 교체를 망가뜨리고**, 현실적인 순샤프(1~3)는 **1년 안에도 통과가 드물다**(최대 약 22%). 주 1회 교체가 매일 교체보다 나은지는 이 실험이 **보여 주지 못했다**(예측력 정의가 기간마다 달랐다). 기다림을 줄이는 마법은 없다.

Status: **PROPOSAL (design) + RESULT (offline synthetic script), independent review applied (2026-11-27).** PAPER_ONLY, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`, FAIL_CLOSED. Owner delegation 2026-11-26: the AI proceeds on its own recommendation and the owner amends afterwards; this never covers Stage B, risk limits, capital, live authority, host releases or release-control merges. Builds on `docs/ALPHA_LAB_2_SMALL_FARM_AND_TRACK_R_DESIGN_2026-11-26.md` and the F1 note. Server-code PRs frozen until 2026-11-28 15:00 KST.

## 1. Why change again
F1 showed that one rule on one time series over 180 days needs a true Sharpe near 5. v3 changes the **unit of evidence** (a daily ranking of many markets, not one price path) and the **test** (an e-process that may be read every day without inflating false passes).

## 2. Design
1. **Hypothesis registry** (roadmap A1): hash, K, state, verdicts; failures kept. Hypotheses come from repeatedly documented effects (momentum, low volatility, volume-shock reversal, breadth), at most about 10 per year, so K stays small.
2. **Cross-section engine**: on a scheduled rebalance, rank only markets with both registered signal inputs available; require at least 20 eligible markets. Hold the top third equally and compare against an equal-weight basket of the same eligible set; a hash-seeded random ranking is a second control. Evidence uses next-close returns and 15 bp per side on turnover. If a held or comparator-basket market lacks a close, carry its last close for up to three days; on the fourth consecutive missing close, value it at zero and remove it from those books. A missing market outside every held book does not accrue gap days. A previously dropped market can re-enter only on a later eligible rebalance after the signal input closes are available again. Record `NO_DATA` only when no position exists and fewer than 20 markets are eligible. The hosted runner can catch up from the append-only close store; changed source values go to a revisions log and never overwrite a stored close.
3. **Test**: the current recorder uses a bounded-loss mixture betting e-process on net excess, with `y = max(-1, excess / 0.1)`, no gain cap, fixed lambda grid `{0.1, 0.25, 0.5, 0.75, 1}`, a predictable adaptive bet capped at 1, and a 20-day burn-in. The null is `E[excess | past] <= 0` when each excess is bounded below by -0.1; the test counts observations below the bound and any otherwise passing result remains `PASS_PENDING_REVIEW`. The threshold is `1/alpha`, with alpha 0.0125 per hypothesis under the programme budget. The e-process starts after registration; no pre-registration or holdout data is used. PASS = shadow candidate only (PAPER-only tracking), then the existing path (shadow ledger, PAPER evidence, owner Stage B, canary).
4. **Track R** unchanged (registered breadth looks). **Data asset** unchanged (trade flow, order book, 1-minute), blind windows unchanged.
5. **Learning** is limited to measured cost and fill models and the list of failed hypotheses; no parameter is fitted to test data.

## 3. Historical F2 result under the superseded clip-4 method (synthetic only)

This section records the 2026-11-27 experiment and its original procedure. It does not validate the bounded-loss procedure now used by PR #3361. A later independent review reproduced inflated false passes for clip-4 under skewed zero-mean excess; this experiment used symmetric innovations and did not test that failure mode.
Command `node scripts/offline-lab-f2-crosssection-evalue.js 1000` (1,000 runs per row, seed 20261127, script sha256 prefix `2964a940be1e816a`). One-factor t4 model: market vol 3 percent a day, idiosyncratic 3.5 percent, 56 markets, 365 days, 20-day burn-in. The signal predicts the next HOLD days of idiosyncratic return with correlation IC.

| Hold | Cost | IC | Net Sharpe | Gross Sharpe (gross mean / net sd) | Pass by day 180 | Pass by day 365 | Median days, among passing runs only |
|---|---|---|---|---|---|---|---|
| 1 | none | 0 | 0.0 | 0.0 | 0 | 0 (upper 0.004) | - |
| 1 | none | 0.02 | 2.2 | 2.2 | 0.002 | 0.092 | 311 |
| 1 | none | 0.04 | 4.4 | 4.4 | 0.068 | 0.764 | 265 |
| 1 | 15 bp | 0.04 | -1.5 | 4.3 | 0 | 0 | - |
| 1 | 15 bp | 0.06 | 0.7 | 6.5 | 0 | 0.003 | 298 |
| 1 | 15 bp | 0.08 | 2.8 | 8.6 | 0.006 | 0.221 | 307 |
| 5 | 15 bp | 0 | -1.1 | 0.0 | 0 | 0 (upper 0.004) | - |
| 5 | 15 bp | 0.04 | 0.8 | 1.9 | 0 | 0.004 | 340 |
| 5 | 15 bp | 0.06 | 1.8 | 2.9 | 0.001 | 0.031 | 319 |
| 5 | 15 bp | 0.08 | 2.7 | 3.8 | 0.003 | 0.164 | 304 |
| 20 | 15 bp | 0.08 | 1.6 | 1.9 | 0 | 0.024 | 305 |
(Full output: 20 rows; the other rows lie between those shown.)

What it showed for that historical symmetric simulation: (a) no false pass in its null rows (upper bound 0.4 percent against 1.25 percent); only the no-cost IC 0 row really tests the false-pass rate, because cost rows have a negative mean; (b) the cross-section turns a tiny IC into a large gross Sharpe in that model; (c) daily rebalancing is damaged by fees; (d) the tested e-process was slow. None of those figures measures power, false-pass rate or timing for the current bounded-loss recorder. The long-hold comparison also changed per-day IC, so it does not establish that weekly holding keeps an edge.

What it does not show: real data, real cross-market correlation beyond one factor, fill rates, maker fees, or whether any real IC near 0.04 to 0.08 exists after costs. Synthetic bounds only.

## 4. Consequences (AI recommendation, owner may amend)
- **Keep** the cross-section engine and the e-process; choose the rebalance interval only after F2b compares holds at equal per-day IC; always report turnover.
- **Do not promise speed**: realistic edges need about a year of forward data; early passes happen only for large effects.
- The 2026-11-27 recommendation to explore a wider clip referred to the superseded clip-4 method. The current bounded-loss method needs its own synthetic power and skew-null evidence before any power claim; measure maker-fee execution in shadow; first register at most 3 hypotheses so alpha is not spread thin.
- Track R stays the first live-candidate path.

## 5. Build order (KST)
| Step | Work | When |
|---|---|---|
| V0 | this document and F2, independent review | now |
| V1 | F2b: adaptive e-process power check and equal per-day IC hold comparison (offline) | next |
| V2 | hosted-runner signal recorder and e-process calculator for the cross-section; breadth workflows (first held day 2026-12-06) | after 11-28 15:00, draft PRs, non-author review |
| V3 | first registration (at most 3 hypotheses), evaluated only on days after registration | after V1 and V2 |

## 6. Not done here
No code on the host, no workflow, no market data read, no release, no gate or policy value. No strategy is claimed.

## Recorder continuity and recovery

The scheduled recorder requires an owner-approved genesis marker and a contiguous sequence of successful main-branch runs. The initialized marker binds a historical registry sequence and row hash. Later registrations whose recorded time is earlier than marker approval are refused. The registration timestamp comes from the writer's clock and is not independent proof of time. An intentional marker update must be reviewed against the registry history.

When a scheduled run fails, is cancelled or times out, a later run cannot skip it. In GitHub Actions, rerun the oldest unsuccessful run first, then rerun each later blocked run in order. The guard verifies that the immediately preceding attempt failed, was cancelled or timed out and that the prior successful run number is contiguous. The first run can be retried only while its marker is UNINITIALIZED and no hypothesis is eligible. The transition to INITIALIZED needs the reviewed marker before the next scheduled run.

This recovery needs the previous runs, their anchor logs and their unexpired artifacts to remain available. If any of them is unavailable, or a scheduled run cannot be rerun, the recorder stops. An owner-reviewed recovery decision and a separately reviewed implementation are needed before any new baseline; a marker alone does not reconstruct lost data. Actions artifacts are configured for 90-day retention, while the availability of the run and log must be checked separately. The real hosted retry and artifact restoration path has not yet been exercised.
