# Alpha Lab: "no-trade conditions" as pre-registered filters (DESIGN NOTE, 2026-12-02)

Korean summary (한 줄): 소유자가 붙여 준 외부 글(연 12% EA를 "지지 않는 조건"으로 만들었다는 주장)에서 **NUSA에 필요한 것만** 흡수한다: **"거래하지 않는 조건"을 사후에 고르지 않고, 미리 등록한 필터 가설로 검증한다.** 글의 수치와 신청 링크는 흡수하지 않는다. 코드, 게이트, 한도, 기존 가설(코호트 1)은 바꾸지 않는다.

Status: **DESIGN NOTE, docs only.** PAPER_ONLY, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`. Nothing here registers a hypothesis, changes `scripts/alpha-lab/cohort1.js` (pinned), the registry, a schedule, a threshold, a limit or capital. No protected data (S2-S4 holdout prices to 2026-12-05, order-book values from 2026-11-25T19:00Z before 2026-12-10) is read.

## 1. What was in the source, and what is taken
The source is an unverified social-media post: a retail trader says his expert advisor (EA) reaches 12 % a year over a 5-year backtest "without martingale", built by adding conditions under which it does not trade, and invites readers to a messaging-app link to request the EA. Its numbers, its backtest and its link are **claims**; none is used or followed.
| Idea in the post | Verdict for NUSA | Why |
|---|---|---|
| Do not average down (no martingale) | **Nothing to add; to be verified before relying on it** | the cohort 1 strategies hold fixed baskets for a fixed period and never add to a loser (from their definitions); whether the PAPER risk gate also forbids position-adding was NOT checked here |
| A daily loss cap | **Exists** (`maxDailyLoss`, scaled by the account capital, per the commissioning design section 4) | no change |
| Do not trade when spread is wide, when volatility is low, outside chosen hours, after a losing streak, when the stop distance is abnormal | **Take as hypotheses**, under the rules in section 2 | costs are charged on every trade, so a rule that avoids trading when costs are high is a testable idea; whether it helps is NOT known (this note makes no claim that costs are the problem) |
| Choose each condition by re-running the backtest until the losing hours and regimes disappear | **Reject** | that is the multiple-testing trap the Alpha Lab exists to avoid; it makes any backtest result look better and tells nothing about the future |
| 5-year result as proof; "free EA" link | **Reject** | unverified, survivorship and selection, and an acquisition funnel |

## 2. How a no-trade condition may be tested here (the rules)
1. **A filter is a hypothesis, not a tweak.** It is written down before any look: the exact condition, its single parameter value, the base strategy it filters, the evaluation days and the alpha it spends. Conditions are NOT chosen by looking at which hours or regimes lost money.
2. **One filter, one parameter, one registration.** A family of K filters spends K x its alpha (Bonferroni, as the registry already does). No grid of thresholds: a threshold is fixed from a cost argument (for example "skip a rebalance when the quoted spread exceeds the strategy's expected gross edge per trade"), not from a backtest.
3. **Forward only.** A filter is evaluated on days after its registration with the same recorder protocol as cohort 1 (hash-chained daily rows, anchored in the run log, schedule committed before the first observation). No evidence from before registration can pass it.
4. **Paired comparison.** Each filtered run is compared with the SAME base strategy unfiltered on the same days (the existing "basket control" pattern), so the claim is "the filter changed net return by X", never "the strategy made X".
5. **A filter can only remove trades.** It may not add entries, enlarge size, widen a stop or move any limit. A candidate that changes size or stop is a new strategy and goes through the full registration instead.
6. **Costs stay in.** The comparison uses net returns with the recorder's fee and its quote-based execution check (the post-signal quote comparison of PR #3400 is the intended input for the spread conditions once it is accepted); a filter that wins only on gross returns is a fail.

## 3. What data a filter needs, and when
| Condition | Needs | Available |
|---|---|---|
| Wide spread | best bid/ask at the decision time | order-book recorder; values are protected until 2026-12-10, so the earliest registration is after that date |
| Low volatility | candles only | candle history (protected holdout window until 2026-12-05) |
| Hours of day | decision timestamps only | already recorded, but a time window must come from a cost or liquidity argument, not from where the strategy lost |
| After a losing streak | the strategy's own rows | cohort 1's rows exist from 2026-12-06; but a streak rule is a stop rule that changes exposure, so it is a separate design, not a filter in the sense of section 2.5 |

## 4. Honest limits
- A filter that avoids costly trades can help only if costs, not signal quality, are the problem; many filters will do nothing. A null result is a valid and expected outcome.
- Removing trades reduces the sample, so a filter needs more days than its base to say anything; at 20 days it will say very little.
- Nothing here claims any filter, strategy or the post's result works.

## 5. Owner decisions (N1 to N3 approved as recommended on 2026-12-02 ("해"); N2 and N3 keep their stated conditions)
| # | Decision | Recommendation |
|---|---|---|
| N1 | Adopt section 2 as the rule for any "no-trade condition" research | Yes. **Approved by the owner on 2026-12-02 ("해").** |
| N2 | Reserve annual alpha for filters (a separate small pool, for example 0.005 per filter, so the cohort 1 budget 0.0375 of 0.05 is not touched) | Keep the programme budget 0.05; decide the per-filter amount only when the first filter is drafted |
| N3 | First candidate to draft after 2026-12-10: a **spread-versus-expected-edge** filter on the existing cohort 1 strategies, using the accepted quote comparison | Yes, as a draft registration PR, after the order-book window opens |

## 6. Not done here
No hypothesis is registered; no code, schedule, threshold, limit or authority changed; the post's link was not opened.

## 7. Four small controls absorbed from a second external prompt (2026-12-02)
The owner also pasted two images of an unverified "+EV strategy miner" prompt for a chat-bot (nightly search of up to 2,000 rules, seven gates, paper only). Its sizes, thresholds and bracketed numbers are placeholders without source and are NOT used. The Alpha Lab already has pre-registration, sealed holdouts, costs in every figure, a paired control, Bonferroni and a hash-chained record, so most of the prompt adds nothing. Four ideas are worth adding as controls for any future hypothesis or filter:
1. **Break-even next to every win rate.** Report break-even win rate = (average loss + costs) / (average win + average loss) beside any win rate and payoff; a win rate that does not clear its break-even is a loser whatever its size.
2. **A trial log.** Every rule or parameter ever tried (kept or dropped) is logged in one append-only file (the file alone cannot prove that its tail or the whole file was not removed: the caller keeps `{ trials, tip }` from the last verify in an external record and passes it back as the anchor; one writer at a time, enforced by a lock file), so the number of tries is known when the luck correction is applied. A result whose tries are unknown cannot be registered.
3. **Count ideas, not variants.** Near-identical rules are clustered by hand at registration (the `ideaId` is free text, so the registration must list the idea mapping; the tool does no clustering); 200 variants of one idea spend the alpha of one idea, once.
4. **Shrink small samples.** A win rate from few cases is pulled toward the base rate before it is shown (12 wins of 17 is not 70 %), and the number of cases is shown beside it.

**Not absorbed:** the nightly 2,000-rule search (selecting last night's winners from history is the selection effect this note rejects; the prompt's own luck check names no threshold), the 0.15R threshold and the 50-analog count, trade-order shuffling as the luck check (it measures path luck, not the luck of choosing the rule), and any route from this prompt towards real money.

**Honest limit:** whether the Alpha Lab already runs a random-data (shuffled price) null test was not checked here; if it does not, a shuffled-data control is a candidate for a later design, not a claim.

Owner decision **N4**: adopt controls 1 to 4 for every future registration. **Approved by the owner on 2026-12-02 ("흡수할거만 해").** They are available as a small offline tool, `scripts/alpha-lab/trial-controls.js` (tests: `tests/alpha-lab-trial-controls.test.js`): `breakEvenWinRate`, `shrinkWinRate` (the prior strength must be passed in, there is no hidden default), `appendTrial` / `verifyTrialLog` / `countTrials` (an append-only, hash-chained trial log; a damaged log is never written to; ideas are counted apart from variants). The tool registers nothing, reads no market data and changes no cohort, schedule, threshold or limit; using it is a rule for future registrations, not a gate on the running cohort 1.

### 7.1 Two more controls from a third external prompt (a regime-switching bot prompt, 2026-12-02); owner decision N5 approved ("예")
That prompt sorts bars into four "regimes" with a strategy per regime and a nightly list of improvements. The regime split, its percentile cut-offs (for example "top 10 % volatility"), its bar counts and its bracketed numbers are unsourced placeholders, and a strategy per regime multiplies the choices to tune; none of it is used. Two checks in it are worth keeping as registration controls:
5. **Named stress windows.** Every registration states, before any look, which known crisis windows (for example March 2020 and the 2022 bear market) its data covers and reports the result inside them next to the full period. A window that the available data does not cover, or that lies inside a sealed holdout, is listed as NOT TESTED, never silently dropped. Whether the exchange data the lab uses reaches those windows was NOT checked here; this control only requires the statement.
6. **Look-ahead check.** A registration states, before any look, that the signal uses only closed bars (nothing from the bar being decided) and names the test that shows it (for example: recomputing the signal from data truncated at the decision time gives the identical value). The cohort 1 recorder is described as using closed days only; that is not re-verified by this note.

Neither control is a gate on the running cohort 1; both apply to future registrations. No regime classifier is adopted.
