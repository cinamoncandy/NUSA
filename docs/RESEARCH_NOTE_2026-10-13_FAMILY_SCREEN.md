# 연구 노트 2026-10-13: 다른 전략 계열 3종 사전등록 검증 (authority_impact: none)

읽기 전용 오프라인 연구입니다. 주문, 설정, 위험 한도, 승격 결정에 영향이 없습니다.
재현: `node scripts/offline-family-screen.js` (작업지시 `WO-RESEARCH-20261013-FAMILY-SCREEN`).

## 왜 했나
학습 폐루프가 한 바퀴도 돌지 못하는 이유는 Research 심사를 통과한 후보가 없기 때문입니다(`RESEARCH_NOT_DEPLOYABLE`, 지금 돌아가는 `owner-baseline-sma-5-20`은 Research 계보가 없음). 기준을 낮추지 않고 통과할 수 있는 후보가 있는지, 소유자 결정(2026-10-13, 1번과 2번)에 따라 다른 계열을 찾았습니다.

## 사전 등록 (결과를 보기 전에 커밋)
규칙과 통과 기준은 스크립트 머리말과 작업지시에 있고, 실행 전에 커밋(`a85d87044`)했습니다.
- **BOLLINGER**: 종가가 SMA(20)+k·표준편차를 넘으면 매수, SMA(20) 아래로 내려가면 매도. k = 2.0, 2.5.
- **SQUEEZE (변동성 압축)**: 직전 밴드폭이 직전 120봉 중 하위 20%이고 종가가 직전 20봉 최고 종가를 넘으면 매수, 직전 10봉 최저 종가 이탈 시 매도.
- **REGIME_BREAKOUT (장세 필터 돌파)**: 이전 노트의 돌파(N=20/50/100)와 같되, 종가가 SMA(200) 위이고 SMA(200)이 24봉 전보다 높을 때만 진입. 하락 장세에서는 들어가지 않는 규칙입니다.
- 공통: 롱 온리, 종가 체결, 한쪽당 수수료 0.05% + 슬리피지 5bp, 2배 비용 스트레스, 파일마다 연속 6개 구간.
- **통과 기준**(이전 노트와 동일): 6개 구간 중 4개 이상 플러스, 상승 구간 평균과 하락 구간 평균 둘 다 플러스, 2배 비용에서도 4개 이상 플러스. **두 데이터 파일(최근 250일, 그 이전 383일) 모두에서 통과해야 생존.**

## 결과: 생존 0개
| 설정 | 최근 250일 (플러스 구간 / 2배 비용 / 상승 평균 / 하락 평균) | 이전 383일 (같은 순서) | 생존 |
|---|---|---|---|
| BOLLINGER k=2.0 | 3/6, 1/6, +1.50%, −7.73% | 2/6, 1/6, +5.36%, −17.18% | 아님 |
| BOLLINGER k=2.5 | 3/6, 2/6, +3.40%, −6.17% | 2/6, 1/6, +4.91%, −12.06% | 아님 |
| SQUEEZE | 2/6, 0/6, −1.33%, −3.46% | 1/6, 1/6, +0.15%, −7.32% | 아님 |
| REGIME_BREAKOUT N=20 | 2/6, 1/6, +2.75%, −1.27% | 3/6, 3/6, +6.96%, −3.79% | 아님 |
| REGIME_BREAKOUT N=50 | 1/6, 1/6, +2.40%, −1.88% | 3/6, 3/6, +7.28%, −2.02% | 아님 |
| REGIME_BREAKOUT N=100 | 2/6, 2/6, +5.25%, −3.04% | 3/6, 3/6, +7.78%, −2.66% | 아님 |

## 읽는 법
- **세 계열 모두 사전 기준을 통과하지 못했습니다.** 학습 루프에 넣을 후보는 이번에도 없습니다.
- 장세 필터는 효과가 있었습니다. 이전 383일에서 필터 없는 돌파의 하락 구간 평균은 약 −1.5%~−18.7%였는데, 필터를 넣으니 약 −2.0%~−3.8%로 줄었습니다. 하지만 여전히 마이너스이고, 최근 250일에서는 강한 상승 구간 하나(W5)가 수익 대부분을 만듭니다.
- 볼린저는 상승 장세에서만 이기고 하락 장세에서 크게 집니다. 변동성 압축은 비용을 못 이깁니다.

## 한계
- 60분봉, 5개 시장, 롱 온리, 단순 종가 체결, 구간 6개라서 통계적 결론이 아닙니다.
- REGIME_BREAKOUT의 N 값은 이전 노트에서 이미 본 설정이라 과거 검증은 완전한 표본 외가 아닙니다.
- 기각도 확정이 아닙니다. 다만 "기준을 통과할 후보"는 나오지 않았습니다.

## 1번(앞으로의 데이터로 가상 검증)에 대해
과거 검증을 통과하지 못한 규칙을 앞으로의 데이터로 몇 주 시험하는 것은 근거가 약해서, **SHADOW 가상 검증은 시작하지 않았습니다.** 소유자가 그래도 원하면, 가장 가까웠던 REGIME_BREAKOUT N=50을 지금 규칙 그대로 고정하고 2026-10-14 이후 데이터로만 평가하는 계획을 별도 작업지시로 등록할 수 있습니다.

## 결론
학습 루프 코드는 준비되어 있지만, 비용(왕복 약 0.2%)을 이기는 단순 추세·돌파 규칙은 이 데이터에서 찾지 못했습니다. 기준·한도는 바꾸지 않았습니다. PAPER_ONLY, liveAuthority=NONE, productionMutationAllowed=false, aiAuthority=ZERO_AUTHORITY.

## 추가 1: 하락장 필터 돌파(N=50) 앞으로의 데이터 시험 (소유자 결정 1번)
- 규칙과 판정 기준을 앞으로의 데이터가 생기기 전에 고정했습니다(커밋 `d915e5afe`, `scripts/forward-regime-breakout.js`).
- 평가는 2026-10-14 00:00 UTC 이후 60분봉만 씁니다. 실제 주문은 없는 가상 시험입니다.
- 60일 전에는 항상 `INCOMPLETE`이고, **가장 빠른 판정일은 2026-12-13**입니다. PASS 조건: 5개 시장 평균 순수익이 기본 비용과 2배 비용에서 모두 플러스, 왕복 20회 이상, 5개 중 3개 이상 시장 플러스.
- 실행: `node scripts/forward-regime-breakout.js` (Upbit 공개 시세만 읽음).

## 추가 2: 일봉 추세 전략 (소유자 결정 3번, 다른 방향)
규칙은 데이터를 받기 전에 커밋했습니다(`d915e5afe`). 고정 입력: `docs/research-data/2026-10-13-upbit-1d-closes.json`(sha256 `c813b78d1b05b318a1c7cf85ac892172ce4362e2ba6a25f77aa2cdc9e653a94c`), 5개 시장 공통 1824일(2021-10-15~2026-10-12), 구간 6개(각 270일). 재현: `node scripts/offline-daily-screen.js`.

| 설정 | W1 하락 | W2 상승 | W3 상승 | W4 상승 | W5 상승 | W6 하락 | 플러스 | 2배 비용 | 하락 평균 | 통과 |
|---|---|---|---|---|---|---|---|---|---|---|
| DONCHIAN_D N=20 | +11.82 | −2.89 | +104.86 | +91.61 | +21.93 | +4.09 | 5/6 | 5/6 | +7.95% | **통과** |
| DONCHIAN_D N=55 | +1.15 | −9.48 | +109.48 | +91.23 | +2.31 | −1.99 | 4/6 | 4/6 | −0.42% | 아님 |
| REGIME_DONCHIAN_D N=20 | −0.33 | −3.24 | +102.35 | +87.22 | +6.07 | +1.18 | 4/6 | 4/6 | +0.42% | **통과(아슬아슬)** |
| REGIME_DONCHIAN_D N=55 | −1.08 | −4.91 | +107.84 | +79.88 | +5.77 | −0.97 | 3/6 | 3/6 | −1.02% | 아님 |
| GOLDEN_CROSS_D | −12.23 | −2.22 | +129.00 | +16.66 | −14.95 | −2.29 | 2/6 | 2/6 | −7.26% | 아님 |
| TSMOM_D | −17.43 | −7.73 | +139.80 | +54.63 | +5.25 | −17.11 | 3/6 | 3/6 | −17.27% | 아님 |

(동일가중 보유: W1 −42.28%, W2 +27.23%, W3 +150.41%, W4 +49.81%, W5 +24.95%, W6 −34.38%)

### 읽는 법
- **처음으로 사전 기준을 통과한 규칙이 나왔습니다: 일봉 20일 돌파(DONCHIAN_D N=20).** 두 하락 구간(−42%, −34%)에서도 플러스였고, 비용 2배에서도 5/6 구간이 플러스입니다.
- 상승장에서는 그냥 보유보다 덜 벌고(W3 +105% 대 +150%), 하락장에서 손실을 피하는 성격입니다.
- 60분봉 결과와 달리 일봉에서는 거래가 적어(5년간 시장당 약 34회) 비용 부담이 작습니다.

### 한계 (정직한 범위)
- 구간 6개, 하락 구간 2개뿐이라 통계적 결론이 아닙니다. 20일 돌파는 널리 알려진 규칙이라 이 데이터에 맞춰 고른 것은 아니지만, 여러 설정 중 하나가 통과한 것이라 우연 가능성이 있습니다(6개 중 2개 통과).
- **승격 근거가 아닙니다.** 다음 단계는 Research 파이프라인의 정식 실험(독립 Audit 포함)입니다. 그 결과가 QUALIFIED_FOR_LEAGUE여야 학습 루프에 들어갑니다.
- 지금 PAPER 런타임은 1분봉 시세로 1시간 주기 평가를 합니다. 일봉 전략은 거래가 몇 주에 한 번이라 학습 루프 한 바퀴의 증거가 쌓이는 데 오래 걸립니다. 일봉 후보를 넣으려면 Research와 PAPER에 일봉 전략 계열을 등록하는 코드 작업과 소유자 승인이 필요합니다.


## Forward test final verdict — 2026-12-13

**Verdict: FAIL.** This is the pre-existing recorded 60.0-day verdict for the frozen REGIME_BREAKOUT N=50 shadow test. Its PAPER promotion is blocked. No rule, start date, cost, minimum period, or pass criterion was changed.

- Baseline: `7907b44dd249196d3c96753934a561be01b3e55c`
- Original run time reported in pre-existing Draft PR #3550: `2026-12-13T01:00:00Z`; the frozen script does not persist its internal clock.
- Frozen script commit: `d915e5afedf48f6732f19e16c5d1d2bb8d55ae4`
- Frozen script SHA-256: `b0b495b52d5317d93d7bdd914f0afbb2fe3342ca12d4b801bbb444854ac3a9e3`
- Original stdout hash: not preserved. Result-record SHA-256: `7fb7170a0ad1b1949c77c0a02b8e331b0b17cdec71a60a50c8a9dd6a79173fcf` (hash of the JSON summary below, not a run transcript).
- Source: public Upbit 60-minute candles from 2026-10-14T00:00:00Z; the exact candle payload was not retained.
- Costs: base per side is 0.05% fee plus 5 bp slippage; stress uses 2x costs.
- Preregistered PASS criteria after at least 60 forward days: mean net > 0 in both base and 2x costs, at least 20 round trips, and at least 3/5 markets positive at base costs.

| Market | Base net | Round trips preserved? | 2x-cost net preserved? |
|---|---:|---|---|
| KRW-BTC | 0.00% | Yes: 0 | No |
| KRW-ETH | -6.06% | No | No |
| KRW-XRP | -9.87% | No | No |
| KRW-SOL | -5.09% | No | No |
| KRW-DOGE | -0.58% | No | No |
| **Mean / total** | **-4.32%** | **7 total** | **-4.58% mean** |

The original record lacks non-BTC per-market trade counts, per-market 2x-cost returns, and raw output. Missing values are left unknown rather than inferred. The 2x-cost mean is another 0.26 percentage points lower than base; gross-to-net cost contribution is unavailable.

### Failure causes and limits

1. **Trade scarcity:** 7 round trips versus 20 required; BTC had no trade.
2. **Costs:** the mean is negative after base costs and falls further under the 2x stress. The frozen output does not retain gross returns, so the precise gross-to-net cost contribution is unknown.
3. **Market losses:** 0/5 markets were positive. ETH, XRP, SOL, and DOGE were negative after base costs.
4. **Execution assumptions:** the frozen script uses the signal candle's 60-minute close as its fill price, does not explicitly exclude the current partial candle, and forces any terminal open position closed at the last close. These assumptions do not establish an executable fill.

The pinned-main candidate records show no eligible `QUALIFIED_FOR_LEAGUE` strategy. The historical daily Donchian screen is not formal Research qualification; merged Alpha Gauntlet PR #3456 added evaluator/diagnostic tooling and did not select or promote a candidate. Result: **NO_ELIGIBLE_STRATEGY**. Do not promote, tune, or reuse this candidate's forward period.

Machine-readable summary: `.aipos/evidence/2026-12-13-regime-breakout-forward-fail.json`.
