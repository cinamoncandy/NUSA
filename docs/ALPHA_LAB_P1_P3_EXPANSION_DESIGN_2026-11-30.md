# Alpha Lab expansion: CRT, candle patterns, TimesFM (DESIGN, 2026-11-30)

Korean summary (한 줄): 사장님 요청(P1 CRT, P2 캔들 패턴, P3 TimesFM)을 **기존 Alpha Lab 등록·검증 체계 안에서만** 연구하는 설계안이다. 새 전략 엔진은 만들지 않고, 규칙을 데이터를 보기 전에 고정하며, **통계 예산(알파)이 이미 거의 소진되어 있어서** 등록 시점과 순서를 정해야 한다. 이 문서는 효과가 없고, 주문 권한이 없다.

Status: **DESIGN, docs only.** PAPER_ONLY, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`, FAIL_CLOSED. No code, gate, threshold, limit, capital or authority change. Not a pre-registration: the pre-registrations are separate PRs that freeze exact rules before any look at data.

## 1. Conflict check (done 2026-11-30)
No open PR, work order or state entry owns CRT, candle patterns or TimesFM (`.aipos/state.d`, `.aipos/work-orders`, open PRs searched). The existing 5-minute scalp screen (#3315, 8 rules, 0 eligible) and the order-book `LiquiditySweepFeature` are different things: CRT here uses **candles only**, no order book, and carries its own ids so it is never mistaken for that feature. Implementation is a large piece of work and goes to Codex by work order (`WO-RESEARCH-20261130-CODEX-ALPHA-LAB-P1-P3`), reviewed by a non-author.

## 2. What is tested (four registered hypotheses, one frozen rule set each)
Exactly one rule set per hypothesis, no tuning; a variant is a new, separately registered hypothesis that spends alpha.
| Id | Hypothesis | Frozen shape |
|---|---|---|
| H-CRT | Candle Range Theory long after a liquidity sweep | Reference candle = the closed 1h candle (CRH = its high, CRL = its low). On 5m candles: a **sweep** = a 5m low below CRL (or high above CRH); **range return** = a 5m close back inside the range. Long only (Upbit KRW spot has no short): enter on the 5m close of the return after a CRL sweep. Filters fixed in advance: market structure (higher low on 5m vs the prior swing) and a Fibonacci retracement band of the reference range. Stop below the sweep low, target at the reference midpoint or CRH, time stop 12 bars. All numbers frozen in the pre-registration, none chosen from data |
| H-CANDLE | Bullish pattern long (Hammer, Bullish Engulfing, Morning Star) | Bullish patterns only; Hanging Man, Gravestone Doji, Bearish Engulfing, Evening Star are **exit/avoid** signals evaluated only as a filter in H-COMBO because spot cannot short. Trend, volatility and market-structure context fixed in advance; compared with a bar-matched baseline of the same hold |
| H-COMBO | CRT sweep-return confirmed by a bullish pattern within N bars | Only registered after H-CRT or H-CANDLE passes or reaches the milestone in section 5 |
| H-TFM | H-COMBO (or H-CRT) plus a TimesFM forecast filter | Only registered after H-COMBO exists; the forecast must beat the baseline models in section 4 before it can filter anything |
Every hypothesis uses the existing Alpha Lab machinery: the hypothesis registry (#3355/#3351), the deterministic history screener (#3357) for exploration, the forward recorder (#3361/#3363) and the **bounded-loss e-process** (the clipped-sd version is invalid under skew). Cost: 15 bp per side as in cohort 1 (fees and slippage); a CRT or pattern edge below about 30 bp per round trip cannot pass.

## 3. No look-ahead, by construction
- A candle exists only after it closes; a signal at bar t uses bars <= t, the entry is at the **next** bar's open (or the stated fill rule), never at the signal bar's close.
- Multi-timeframe: a 1h CRH/CRL is usable by 5m bars only **after the 1h candle has closed**; the 5m bars inside the forming hour use the previous closed hour. A test builds the same series with future bars shuffled and requires identical signals up to t.
- Patterns are computed from closed candles only; swing highs/lows need a fixed confirmation lag declared in the rule.
- Detectors are pure functions of a closed-candle array; tests feed truncated and extended arrays and require identical output on the common prefix.
- Blind windows are untouched: no S2-S4 holdout prices (2026-11-05..2026-12-05) and no order-book value from 2026-11-25T19:00Z before 2026-12-10; the existing release receipt (`docs/research-ledger/s2-s4-holdout-release.json`) rule applies.

## 4. TimesFM (P3): independent forecast, never an authority
- Research-only batch on the research runner; **never imported by `apps/cloud`, `apps/mobile` or any release path** (a test greps the import graph), no network at inference, weights pinned by hash and model version recorded in the pre-registration.
- **Contamination risk (the real one).** A pretrained model may have seen Upbit/crypto history. Anything before the model's training cutoff is exploration-only; the confirmatory test is **forward only**, after the registration date, as in every Alpha Lab hypothesis.
- Compared with baselines on identical folds and costs: last value/drift, EWMA, and the existing statistical model; scored out of sample by the same cost-aware metric. The forecast is a feature for H-TFM only if it beats the best baseline by the pre-registered margin; otherwise H-TFM is discarded.
- Output is a research artifact (numbers and hashes). It carries no order authority and no permit; PAPER stays gated by the statistical PERMIT and the commissioning rules.

## 5. Multiplicity and the alpha budget (decide before registering)
- The programme budget is an **assumption of 0.05 per UTC year**, owner-changeable (#3361 note). Cohort 1 registers three hypotheses at 0.0125 each = **0.0375 spent**, leaving **0.0125 for 2026**: one more hypothesis at the same alpha, not four.
- Recommended: **gatekeeping, in order.** Register H-CRT and H-CANDLE together only if the owner raises the 2026 budget or accepts registration on **2027-01-02** (fresh year budget, 0.0125 each); H-COMBO and H-TFM are registered only after one of them passes or reaches a pre-set milestone (after 250 forward trading-day equivalents, a pre-registered futility rule discards it), so alpha is spent only where earlier stages justify it. Rejected: splitting 0.0125 four ways (threshold 320, almost no power), or tuning variants until one passes.
- History screening is **exploration**: it may justify the frozen rule, but every number tested on history is declared and counts toward the family's look count; it never counts as confirmation.

## 6. Honest limits
- Intraday patterns and CRT are widely taught but not shown to survive 30 bp round-trip costs on KRW spot; the prior (#3315: 0 of 8 scalp rules eligible) says to expect failure. Failure is a valid, recorded result.
- Power: an e-process needs many independent signals; a rule that fires rarely may not reach threshold in a year. The pre-registration states expected signal counts and the minimum detectable net edge before the first forward day.
- Candle-pattern definitions are conventions; the frozen numeric definition (e.g. body/shadow ratios) is part of the hypothesis and must not be tuned.
- This design does not claim any of these will work; it only makes failing cheap and passing credible.

## 7. Owner decisions (recommendations first)
| # | Decision | Recommendation |
|---|---|---|
| E1 | Annual alpha budget and registration date for H-CRT and H-CANDLE | Keep 0.05; register on 2027-01-02 (cleanest, no tuning of the budget) |
| E2 | Gatekeeping order (H-COMBO and H-TFM only after an earlier pass or milestone) | Adopt |
| E3 | TimesFM weights source and the research runner it runs on | Offline pinned weights on the research runner only; CORE verifies licence and hash first |
| E4 | Exploration on history before registration (declared, not confirmatory) | Yes, with the look count recorded |

## 8. Plan (every step a draft PR, non-author review)
X0 this design. X1 data availability and quality check for 5m/1h candles per market (manifests exist; report coverage and gaps; no price from blind windows). X2 pure detectors (CRT, patterns) with the no-look-ahead tests. X3 exploration report on allowed history (declared looks). X4 pre-registration PRs (rules and numbers frozen, expected signals, power, futility rule). X5 forward recorder support for the new signal kinds in the registry allowlist. X6 TimesFM harness and baseline comparison (offline, research only). Timing: X0-X4 about 2 to 3 weeks with reviews; forward evidence then takes months. **Nothing here enables PAPER orders.**

## 9. Not done here
No code, workflow, registration, data pull, model download, gate, limit, capital or authority change.
