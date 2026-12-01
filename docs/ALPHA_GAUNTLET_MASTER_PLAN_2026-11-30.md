# Alpha Gauntlet: strategy competition inside Alpha Lab (MASTER PLAN, 2026-11-30)

Korean summary (한 줄): 사장님의 마스터 지시서(2026-11-30)를 **기존 코드 재사용 기준으로** 실행 계획으로 바꾼 문서다. 전략 후보를 많이 늘리되 **새 엔진은 만들지 않고**, 공통 평가기(Alpha Gauntlet)로 같은 조건에서 비교하며, **확정 증거는 전향 e-process만** 인정한다. 후보가 20개 가까이라서 통계 예산(알파)이 병목이므로 **탐색 단계와 확정 단계를 분리**한다. 효과 없음, 주문 권한 없음.

Status: **PLAN, docs only.** PAPER_ONLY, `liveAuthority=NONE`, `productionMutationAllowed=false`, `realOrderAuthority=false`, `realTransferAuthority=false`, `aiAuthority=ZERO_AUTHORITY`, FAIL_CLOSED. Supersedes the P1-P3 numbering of `ALPHA_LAB_P1_P3_EXPANSION_DESIGN_2026-11-30.md`, whose CRT/candle/TimesFM content becomes P2 and P5 below.

## 1. Reuse first (checked in the repository 2026-11-30)
Already present, to extend and not rewrite: `scripts/run-walk-forward.js`, `scripts/lib/walk-forward-verifier.js`, `scripts/lib/parameter-robustness-runner.js`, `scripts/lib/cross-market-validation-runner.js`, `scripts/offline-daily-screen.js`, `scripts/offline-breakout-walkforward.js`, the Alpha Lab registry/screener/recorder PRs (#3351/#3355/#3357/#3361/#3363) and the bounded-loss e-process. No existing EMA/MACD/RSI/Bollinger/Supertrend/CRT/pattern implementation was found. Open Alpha Lab PRs own registry, screener, recorder, ledger and the phone status; this plan adds only the missing pieces and rebases on them.

## 2. The central statistical rule (the reason for two stages)
About 20 candidate families, several parameter choices and 7 exit policies are hundreds of implicit looks. The annual alpha budget (assumption 0.05 per UTC year, owner-changeable) is 0.0375 spent by cohort 1, so **0.0125 is left for 2026**. Blind windows that every stage respects: S2-S4 holdout prices 2026-11-05..2026-12-05, and order-book values from 2026-11-25T19:00Z before 2026-12-10. Therefore:
- **Stage 1, Gauntlet (exploration).** All candidates run under identical conditions on allowed history. Every look is declared and counted; results are ranked **with a family-wise correction** (a pre-declared Holm/BH over the declared look count, plus a data-snooping control such as a reality-check/bootstrap against the best of N). A Stage 1 result **never** counts as confirmation and never as "PASS".
- **Stage 2, Forward confirmation.** Only the few Stage 1 survivors the owner approves are pre-registered (rules frozen, numbers fixed, expected signals and power stated) and confirmed by the forward bounded-loss e-process, spending alpha one hypothesis at a time. Candidates beyond the budget wait for the next year or for the owner's budget decision.
- **Exit policies (position management)** are compared on one fixed entry signal and are exploration; at most **one** exit policy per registered hypothesis, chosen before registration. Seven policies times many entries is never registered as seven confirmations.

## 3. Common evaluator (Gauntlet) conditions
Same markets, period and starting capital for every candidate; fees and slippage at the cohort-1 cost (15 bp per side) plus exchange fill constraints (minimum order, partial fills); baselines: **cash**, **buy and hold**, and the **equal-weight basket**; walk-forward with a purge/embargo and an untouched OOS tail; regimes (up, down, sideways) labelled from a rule fixed in advance and reported separately; metrics: cost-net return, excess over baselines, MDD, Sharpe/Sortino, Profit Factor, net R-Multiple (R = the initial risk amount) and expectancy, trades, win rate, turnover, market exposure, OOS result and its confidence interval. **Same-bar stop and target**: when both are inside one candle the **adverse outcome (stop) is assumed**; no favourable ordering is ever assumed. Failed hypotheses are kept in the ledger; no result is deleted or edited afterwards (hash-chained, as the recorder).

## 4. Market Scanner (research only)
Point-in-time universe per date from information knowable then: volume and liquidity, spread, volatility, trend strength, market direction, data quality and freshness, expected return net of cost. Survivorship: markets listed after the date or delisted later are handled by the date-of-knowledge rule, not by today's list; no future bar enters a feature. The scanner selects **research** symbols; it is not a trading selector and has no order authority.

## 5. Work packages and owners (large implementation to Codex, review by Claude/another non-author)
| Pkg | Content | Depends on |
|---|---|---|
| P1 | Gauntlet core: common evaluator on top of the existing walk-forward and robustness runners; baselines, costs, same-bar rule, regime split, family-wise correction, metrics, ledger record | none (first) |
| P2 | Price-action and pattern detectors: Daily Bias, EMA 9/21, CRT, candle patterns (design in the P1-P3 expansion doc), no-look-ahead tests | P1 interface |
| P3 | Market Scanner and the exit-policy comparison (7 policies, net R) | P1 |
| P4 | Remaining candidates: Golden Cross, MACD, Trend Join Long, Turtle, Ichimoku, 52-week high, RSI/RSI-2, VWAP, Bollinger, Stochastic + trend filter, Supertrend, ICT concepts expressed as frozen rules | P1, P2 pattern |
| P5 | TimesFM as an independent research forecast (offline, pinned, forward-only confirmation, never imported by cloud/mobile) and its added value over baselines | P1 |
Independent packages run in parallel once P1's interface is merged (a draft PR with the interface counts). Each package is its own work order, branch and draft PR.

## 6. Phone and records
Use the existing Alpha Lab screen (#3366) and the PAPER ledger. Show: strategies in research, validation progress, performance versus baselines, pass/hold/drop reasons, per-trade R, cumulative net and MDD, rule-change log, data errors and block reasons. **Backtest results are labelled "연구 · 백테스트" and never mixed with PAPER results**; the commissioning label rule stays. No Telegram is added.

## 7. Execution chain (unchanged safety)
Candidate approval for PAPER requires: Stage 2 e-process PASS (PAPER-only shadow candidate), then the existing Risk, TradePermission, PAPER Execution and Ledger. This plan adds no producer, grant, gate or limit change; the statistical PERMIT and the owner-adopted commissioning rule are the only order paths, and Stage B stays a separate owner approval. AI proposes and forecasts only. The L1-L8 learning loop is not revived.

## 8. Honest limits
- Prior evidence says most candidates will fail after 30 bp round-trip costs (0 of 8 scalp rules eligible; the cross-section studies so far found no net-positive candidate). A clean list of failures is a valid result.
- Exploration on history reuses the same data many times; this is why Stage 1 only nominates and Stage 2 alone confirms.
- Video-derived rules and risk percentages are hypotheses; no risk limit is changed by this plan (a limit change is a separate owner approval).
- Confirming even one candidate takes months of forward data at this alpha.

## 9. Owner decisions (recommendations first)
| # | Decision | Recommendation |
|---|---|---|
| G1 | Two-stage rule (exploration vs forward confirmation) and the annual alpha budget 0.05 | Adopt; keep 0.05 |
| G2 | How many Stage 1 survivors enter Stage 2 | Budget-bound: at most the number the remaining alpha allows (0.0125 per hypothesis, so 1 for the rest of 2026), never more than 2 per quarter, ranked after correction |
| G3 | Which P4 candidates are worth a slot | CORE ranks; owner may veto |
| G4 | Earlier E1-E4 (2027-01-02 registration, gatekeeping, TimesFM weights, declared exploration) | As recommended |

## 10. Not done here
No code, registration, data pull, model download, workflow, gate, limit, capital or authority change.
