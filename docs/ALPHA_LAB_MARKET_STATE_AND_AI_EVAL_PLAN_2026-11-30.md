# Alpha Lab addendum: Market State Engine, market-structure data, AI forecast evaluation (PLAN, 2026-11-30)

Korean summary (한 줄): 사장님의 추가 마스터 지시서(P1~P6)를 **기존 코드 재사용 기준**으로 정리한 계획이다. 앞선 Alpha Gauntlet 계획(`ALPHA_GAUNTLET_MASTER_PLAN_2026-11-30.md`)은 그대로 두고 아래만 더한다. 핵심은 "데이터나 AI를 **더했을 때 가격 기반 기준선보다 정말 나아지는가**"를 하나의 짝비교 시험으로 재는 것이며, 개선이 없으면 탈락시킨다. 효과 없음, 주문 권한 없음.

Status: **PLAN, docs only.** PAPER_ONLY, `liveAuthority=NONE`, `productionMutationAllowed=false`, `realOrderAuthority=false`, `realTransferAuthority=false`, `aiAuthority=ZERO_AUTHORITY`, FAIL_CLOSED. No code, workflow, data pull, gate, limit, capital or authority change. No multi-agent platform, no Autopilot, no revival of the retired L1-L8 loop.

## 1. Reuse first (checked 2026-11-30)
Existing: `apps/cloud/src/marketStateEngine.ts`, `marketRegimeEngine.ts`, `featureRegistry.ts`, `dataFeaturePipeline.ts`, `probabilityEngine.ts`, `packages/core/src/regimePolicy.ts`, `scripts/lib/regime-analysis-runner.js`, order-book coverage and quote persistence, `scripts/fetch-futures-history.js`, `run-futures-regime-study.js` (funding/OI research precedent, research-only). **P1 starts with an audit of these against the required feature list and builds only the gaps**, as pure offline functions in the research tree first; nothing is wired into the cloud runtime by this plan.

## 2. Work packages
| Pkg | Content | Done when |
|---|---|---|
| P1 | Deterministic Market State: mid price and spread, bid/ask imbalance, liquidity and volume change, realized volatility, multi-timeframe trend, state class (up, down, range, high-vol), BTC/ETH direction, hooks for the CRT/ICT/Daily Bias signals of the Gauntlet plan | same input gives the same output (hash-checked); look-ahead test (truncated vs extended input, identical prefix); injected missing/late/corrupt data **invalidates the signal** (value `INVALID`, never a guess); no AI computes or vouches for a number |
| P2 | Market-structure data as independent candidates: BTC dominance, funding, open interest, stablecoin supply, exchange in/outflow, token unlocks, TVL, active users, holder concentration, narrative attention | **Source audit first** (provider, licence/terms, cost, reliability, history depth, rate limits, Korean-market relevance), then real collection, storage and reproduction. Each record keeps `publishedAt` and `collectableAt` (first time we could have had it) and a content hash; a feature is usable at time t only if `collectableAt <= t`. Derivatives data (funding, OI) is research input only: no derivatives trading feature is added |
| P3 | Structured AI research judgement | schema below; any validation failure, insufficient data, model error or timeout means the record is `INVALID` and excluded; it is never read as a Risk decision, TradePermission or order approval |
| P4 | AI forecast value test | six arms below under identical data, period, cost and metrics |
| P5 | Separate the three roles | research AI (market study, hypothesis generation, failure analysis, proposals); evaluation model (structured state analysis, pre-registered predictions, outcome logging); deterministic verifier (backtest, OOS/forward, statistical verdict, cost and risk). Provider-neutral through the existing model interface; nothing here lets the research AI touch the verifier or the ledger |
| P6 | Position sizing study | offline only: fixed size, fixed risk amount, volatility-based, fractional Kelly, quarter Kelly, with estimation error, costs, loss streaks and extreme moves; **no result is applied to operating size**, and no risk limit changes (a limit change is a separate owner approval) |

### 2.1 AI research record schema (P3)
Fields: `hypothesisId, modelId, modelVersion, market, observedAt, regime, direction, setupQuality, directionConfidence, predictionHorizon, evidenceRefs, inputHash, promptVersion, invalidationReason, aiAuthority=ZERO_AUTHORITY`. Schema-validated at write; **the record is written before the outcome is known** and is append-only and hash-chained (a record is never edited or deleted, failures stay). `directionConfidence` is only a number the model emitted; it is **never** treated as a probability of success.

### 2.2 The six arms (P4)
1 deterministic strategy alone; 2 + market-structure data; 3 + AI judgement; 4 TimesFM alone; 5 deterministic + TimesFM; 6 everything combined. Same data, period, costs (15 bp per side plus fill constraints) and metrics. Metrics: cost-net excess, IC and IC decay, Brier score, calibration, out-of-sample result, MDD and risk-adjusted return, e-value and alpha budget, AI call cost and latency, and the **pure improvement from the added input** (paired difference against arm 1, on identical bars). No improvement means the feature is held or dropped and the result is recorded.

## 3. Statistical honesty (what the owner must know)
- **Every added data family or AI arm is another hypothesis.** The annual alpha (assumed 0.05, owner-changeable) has 0.0125 left in 2026. The Gauntlet two-stage rule applies: broad exploration with declared looks and a family-wise correction, then **one paired forward confirmation per approved candidate** against the deterministic baseline. Added-value claims need that forward paired test; a historical improvement is only a nomination.
- **AI contamination.** A language or forecasting model may already know prices, events and outcomes from its training data, so a historical AI evaluation is not trustworthy. AI arms are confirmed only on **forward predictions logged before the outcome**, with model version and prompt version pinned; changing either starts a new hypothesis. Historical replays are labelled exploration and never counted.
- **Announcement-time leakage** is the common failure of on-chain and unlock data (a value dated t but published later). `collectableAt` is the gate; revised values go to a revisions log, not over the original.
- **Cost and call budget.** AI calls have a cost and latency budget recorded per arm; an arm whose call cost exceeds a pre-declared share of its net edge is dropped.
- Prior evidence (no net-positive price-only candidate so far; futures regime and order-book studies failed or stayed inconclusive) means a clean list of failures is the likely result and a valid one.

## 4. Safety boundaries (all kept)
AI may analyse performance and propose new hypotheses; it may **not** change a strategy, a risk limit, place an order, deploy code, edit a result or delete a failed hypothesis; improvements enter only as new hypotheses or approved work orders. Blind windows stay closed (S2-S4 holdout prices 2026-11-05..2026-12-05; order-book values from 2026-11-25T19:00Z before 2026-12-10). The research tree is not imported by `apps/cloud`, `apps/mobile`, `deploy` or any release path (import-graph test). The final integration chain of the owner's message is accepted with the existing gates unchanged: research, pre-registration, Gauntlet, independent forward verification, PAPER candidate approval, Risk, TradePermission, PAPER Execution, Ledger.

## 5. Execution order
P1 audit and gaps and P2 source audit run in parallel with the Gauntlet P1 (common evaluator); P3 schema can start as pure code; P4 needs the Gauntlet evaluator and at least P1 features; P5 is a rule set, not code; P6 is independent and low priority. Large implementation goes to Codex by work order (`WO-RESEARCH-20261130-CODEX-MARKET-STATE-AND-DATA-AUDIT`, steps M1 audit and M2 source audit first); Claude reviews and designs; a non-author validates exact heads. P0 work (server release, host health) keeps priority.

## 6. Owner decisions (recommendations first)
| # | Decision | Recommendation |
|---|---|---|
| M1 | Which external data sources may be contacted (needs network allow-list entries and any licence/cost) | Decide after the source audit lists provider, terms and cost; start with free public sources only |
| M2 | AI evaluation budget (calls per day, cost cap) and which model(s) | Small fixed cap; one provider-neutral model for the first forward arm |
| M3 | Order of data families to test first | CORE proposes after the audit: funding, OI and BTC dominance first (cheap, free history, partly covered by existing futures tooling) |
| M4 | Accept the one-forward-test-per-candidate rule and the alpha budget (as G1/G2) | Adopt |

## 7. Not done here
No code, workflow, data collection, external call, model call, registration, gate, limit, capital or authority change.
