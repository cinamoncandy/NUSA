# Alpha Lab cohort 1: pre-registration of three cross-section hypotheses (2026-11-28)

Korean summary (한 줄): 알파랩 첫 가설 3개(저변동성 20일 보유, 28일 반전 20일 보유, 1일 반전 5일 보유)를 **결과를 보기 전에** 고정한다. 기록은 2026-12-06 종가부터 매일 쌓이고, 언제 봐도 되는 검정(e-값)이 80 이상이 되면 통과(그림자 후보)다. 통과는 실거래도 PAPER 주문도 아니다.

Status: **REGISTERED on merge** (binding once merged; nothing evaluated before 2026-12-06). Owner direction 2026-11-28 ("해": start Alpha Lab registration now). PAPER_ONLY, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`.

## 1. Frozen definitions
- Code: `scripts/alpha-lab/cohort1.js`, sha256 `85cc8adcda62e462f5634d1222efe49282339d8703e60699447512cfac6a0598` at registration. Any later change to a rule, number or the universe needs a new registration (a change before the first recorded day re-hashes this line through a reviewed PR).
- Universe: the 56 markets of `docs/research-data/broad-universe-filter-count-20bp-2026-11-24.json` (discoveryPool + forwardPool + KRW-BTC; file sha256 checked by the script). Selection at a close uses data through that close only: a market is eligible when its signal is computable; at least 20 eligible markets are required. The next close is not used to select.
- Holdings: at the close of a rebalance day, the top third (rounded) by signal, equal weight; held for the stated hold; excess = held return minus the equal basket of the same eligible markets, close to close; cost 15 bp per side on turnover. Between rebalances, hold quantities fixed and let weights drift with realized returns. Charge the sum of absolute changes from drifted closing weights to new target weights, including the initial entry from cash (the tilt only; the basket is a benchmark). **Gap rule:** a held or basket market without a close is carried at its last close for up to 3 consecutive days (the move is realised when a close returns); a longer gap values it at zero (-100 percent) and drops it.
- Test (bounded-loss betting, replacing the clipped-sd version of the v3 design after the independent review showed that clipping can pass a skewed zero-mean null): y = net excess / 0.1, floored at -1 only on a day losing more than 10 percent against the basket (disclosed, counted); gains never cut; 20-day burn-in; average (weights 0.5/0.5) of the fixed grid lambda in {0.1, 0.25, 0.5, 0.75, 1} and a predictable adaptive bet (past mean over past mean square, capped at 1). **Exact null:** E[net excess | past] <= 0 for any distribution above the -10 percent bound. **Alpha 0.0125 per hypothesis**, threshold e >= 80; the three form one family (Bonferroni, 0.0375 in total). No programme alpha is registered here. Synthetic checks (in `self-test`): symmetric null 0 of 200 and a skewed zero-mean null 0 of 200 passed; at about 365 days an annual net Sharpe near 2.4 passes about 40 percent of the time, near 1.3 about 11 percent.

| Id | Signal (higher = wanted) | Hold | Source and prior |
|---|---|---|---|
| C1_LOWVOL20_H20 | minus the sample sd of the last 20 daily log returns | 20 days | low-volatility family (docs/RESEARCH_STRATEGY_COLLECTION_2026-11-25.md §2 row 3); historical IC rose with horizon to 0.095 at 20 days (docs/ALPHA_LAB_IC_DECAY_RESULT_2026-11-28.md) |
| C1_REV28_H20 | minus the 28-day return (long-term reversal) | 20 days | the IC measurement showed 28-day momentum with a NEGATIVE IC at every horizon (-0.036 at 20 days), so the registered direction is reversal |
| C1_STR1_H5 | minus the 1-day return (short-term reversal) | 5 days | short-term reversal (collection §2 row 1); historical IC peaked at 5 days (0.031) and vanished by 20 |

## 2. Blind rules
- The first signal day is the close of **2026-12-06** UTC; the first recorded return is 2026-12-06 to 2026-12-07. Lookback reads closes before 2026-12-06, which were S2-S4 holdout prices; the recorder reads nothing until the reviewed S2-S4 release receipt (section 4) is on main, and the first run with a row is the one after the 2026-12-07 UTC candle closes.
- The historical IC (already-read history to 2026-11-04, survivor-biased, no costs) chose the directions and holds; it is not evidence. Only forward rows count.
- Rows are hash-chained and append-only; the recorder refuses to rewrite a past row.

## 3. Outcomes
- **PASS** (e >= 80 on any day): the hypothesis becomes a PAPER-only **shadow candidate**; it then needs the PAPER admission path (fold-in plan S5) and the owner's Stage B before any order. It is never a live permission.
- **OPEN**: recording continues. Stop rule (proposal): after 365 recorded days without PASS the hypothesis is retired as NOT_PASSED (not "no effect").
- NO_DATA is recorded only when no position exists and fewer than 20 markets are eligible; gaps inside a position follow the gap rule and are counted (gapMarketDays, droppedMarkets). A PASS with any NO_DATA day or any floored day becomes **PASS_PENDING_REVIEW** (independent review before it counts). Archived rows are never edited.

## 4. Recorder
`.github/workflows/research-alpha-lab-cohort1.yml`: daily on a GitHub-hosted runner (no secret, no host), keeps cumulative rows and status in a run-scoped GitHub Actions artifact. It restores only the latest successful scheduled main run after checking checkpoint provenance, registration hash, observation date and the hashes of all required files. It stops if that checkpoint is absent, expired, or inconsistent. The first outcome requires the 2026-12-07 UTC candle to have closed. Before the first fetch, the scheduled runner checks the S2–S4 completion and release receipt from its protected-main checkout. The design owner must publish the reviewed receipt at `docs/research-ledger/s2-s4-holdout-release.json` with the hashes of the result and review. A missing or inconsistent receipt blocks collection. The receipt format is a proposal; the implementation trusts the protected checkout to provide the reviewed attestation. The recorder keeps its own append-only store of closes (`closes.jsonl`, part of the checkpoint): the first run fetches the 30-day lookback; later runs fetch only from each market's last stored close (minus 3 days) to the latest closed day, so a missed run is caught up from closes, not guessed. A stored close is never overwritten; a different value from Upbit is logged in `revisions.jsonl`. One market's HTTP error is logged and treated as no candle (gap rule), not a halt. A same-day retry leaves a completed record unchanged.

## 5. Not done here
No order, no host change, no gate, limit, capital or authority change. No result is claimed.
