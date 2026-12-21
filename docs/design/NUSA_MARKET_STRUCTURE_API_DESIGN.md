# 구체C 서버 읽기 API 설계 (제안, 2026-12-21)

상태: **설계 제안. 코드 변경 없음.** 서버 구현은 소유자 승인 뒤 작업 지시(WO)를 나눠 시작한다.
안전: PAPER_ONLY · `liveAuthority=NONE` · `productionMutationAllowed=false` · `aiAuthority=ZERO_AUTHORITY`. 이 API는 읽기 전용 관측값이며 거래 권한·한도·위험을 주지 않는다.
관련: 화면 기준안은 [`NUSA_DESIGN_V13_HANDOFF.md`](NUSA_DESIGN_V13_HANDOFF.md) §0.1(구체C), 앞선 데이터 제안은 [`NUSA_MARKET_STRUCTURE_CONTRACT.md`](NUSA_MARKET_STRUCTURE_CONTRACT.md).

## 0. 먼저 알아야 할 정정 (코드를 읽고 확인함)
앞선 제안서와 시안은 "공개 거래소 307개 종목"을 기준으로 만들었다. 서버 코드를 확인하니 **그대로는 서버에서 만들 수 없다.**

| 사실 | 근거 | 의미 |
|---|---|---|
| 서버가 보는 종목은 **최대 5개**다 | `apps/cloud/src/cloudRuntimeConfig.ts` 48행: `markets.length > 5`이면 오류, 기본값은 BTC·ETH | 307개 종목 알갱이는 지금 서버 데이터로 불가능 |
| 1분 봉에는 **거래대금(volume)이 거의 없다** | `packages/storage/src/researchCandleStore.ts` 13행: "volume is deliberately not stored (ticker-derived candles have none)". 거래소 페이지로 채운 과거 봉에만 있다 | 봉으로는 "분당 거래대금"을 못 만든다 |
| **실제 체결 한 건 한 건은 저장된다** | `research_trade_ticks_v2(market, traded_at_ms, price, volume, side)`, 호스트에 약 200만 건(진단 로그 `tradeTicks`) | 알갱이 하나 = 체결 한 건이 **진짜 값**이 된다 |
| 체결 기록은 연구 종목에만 있다 | `NUSA_RESEARCH_MARKETS`(기본 BTC), 호스트 5종목 | 데이터 범위 = 설정된 연구 종목 |
| 이벤트 루프 멈춤이 있다 | 호스트 진단: 26시간 중 434번, 대부분 디스크 대기 | 요청 때 무거운 읽기 금지 |

그래서 이 설계는 두 단계로 나눈다.

## 1. 단계 1 — 서버가 이미 가진 데이터로 만든다 (제안: 먼저 이것)
**알갱이 하나 = 최근 체결 한 건** (설정된 종목들, 최대 5개). 새 수집 없음, 새 외부 요청 없음.

- 구체C의 의미가 바뀐다: "307종목 × 거래 있던 분"이 아니라 **"방금 거래소에서 체결된 거래들"**. 시세 반응(알갱이가 내려앉음)은 **실제 체결이 도착하는 순간**이 된다(지금 시안의 재생이 아니라 진짜 실시간).
- 배치 탭 대응: 구체(체결 전체) · 종목×시간(종목 5줄 × 최근 60분) · 시간대별(분 단위 체결 수) · 종목별(종목 5칸) · 크기별(체결 대금 크기).
- 한계(솔직히): 종목이 5개뿐이라 "시장 전체의 침묵"이나 "상위 10개 집중" 같은 이야기는 못 한다. 대신 값이 전부 서버의 진짜 관측값이다.

## 2. 단계 2 — 전체 종목 (소유자 결정: 진행, OFT 때문)
소유자가 OFT 때문에 전체 종목 확장을 하기로 했다(12-21). 아래 방법은 아직 고르지 않았고, 먼저 측정한다. 5개 제한은 풀지 않는다.

시안의 307종목을 실제로 만들려면 서버가 **전체 KRW 종목을 보게** 해야 한다. 이는 새 수집이며 비용이 있다.

| 방법 | 장점 | 위험 |
|---|---|---|
| 1분마다 공개 REST `ticker`(전 종목 한 번) | 요청 1회/분, 구현 단순 | 24시간 누적 거래대금이라 분당 값은 차이로 근사(추정으로 표시) |
| 1분마다 종목별 1분 봉 | 정확한 분당 거래대금 | 분당 약 300 요청, 속도 제한과 이벤트 루프 부담 |
| 전 종목 웹소켓 체결 | 가장 정확 | 초당 수백 건 쓰기, 호스트 디스크 대기와 충돌 위험 |

권고: 단계 1(WO A~C)과 병행해 방법을 측정한다. 측정 항목은 요청 수/분, 응답 시간, 속도 제한 응답 비율, 이벤트 루프 지연, 디스크 대기 증가분이다. 방법은 측정 뒤 소유자가 고른다. `cloudRuntimeConfig`의 5개 제한은 **풀지 않는다**(안전 제한).

## 3. API
`GET /api/market-structure?schema=1` — 읽기 전용, 인증 필수. 기존 Alpha Lab 상태와 같은 방식(`server.ts`의 `/api/alpha-lab/status`, `authorizeDashboardReadRequest`, 익명 관측 허용 목록에 넣지 않음).
- 실패는 빈 성공이 아니다: 스냅샷이 없거나 낡으면 `503 { error: "MARKET_STRUCTURE_UNAVAILABLE" }`.
- 알 수 없는 `schema` 값은 `400 UNSUPPORTED_SCHEMA`.

### 응답 (v1, 크기 목표 40 KB 이하)
```
{
  schemaVersion: 1,
  asOfMs, windowMinutes: 60, status: "OK" | "PARTIAL" | "STALE",
  markets: [{ id: "KRW-BTC", rank: 1, tradeCount, valueKrw, lastTradeAtMs | null }],
  minutes: [{ t: <분 시작 ms>, counts: number[markets.length], valuesKrw: number[markets.length] }],   // 최근 60분, 거래 없음은 0 (관측값)
  grains: [{ m: <markets 인덱스>, agoMs: number, v: 1|2|3|4|5, side: "ASK"|"BID" }]            // 최근 체결 최대 1,500건, 크기는 5단계로만
}
```
- **신분 구분**: `markets`/`minutes`/`grains`는 관측값. 순위·합계는 서버가 같은 관측값에서 계산(계산값). 기록이 없어서 모르는 구간은 `status: "PARTIAL"`과 해당 종목의 `lastTradeAtMs: null`로 알린다(0으로 바꾸지 않는다). 거래소가 "거래 없음"을 확인한 분(absence)이 있는 종목·분만 0을 관측값으로 취급한다.
- 개별 체결의 정확한 가격·수량은 내보내지 않는다(크기 5단계, 시각은 "얼마 전"). 응답은 화면용 요약이다.
- 권한 관련 필드를 두지 않는다. 주문·한도·위험 값은 이 API에 없다.

## 4. 서버 구현 조건 (호스트 이벤트 루프 보호)
1. **요청 경로에서 DB를 읽지 않는다.** 60초마다 메모리 스냅샷을 만들고 요청은 그것을 돌려준다. 스냅샷 생성은 `eventLoopWorkTracker`에 새 라벨(`RESEARCH_MARKET_STRUCTURE_READ`)을 달아 `/health`에서 측정한다.
2. **읽기는 인덱스 범위로만:** `research_trade_ticks_v2`의 기본키 `(market, traded_at_ms, ...)` 접두 범위를 종목별로 한 번씩, 최근 60분만. 분 단위 집계는 SQL `GROUP BY traded_at_ms / 60000`로 하고, 알갱이용 최근 체결은 `ORDER BY traded_at_ms DESC LIMIT 300`(종목당)으로 제한한다.
3. 종목 사이에 `setImmediate` 양보를 넣어 한 번에 길게 막지 않는다(기존 `yieldControl` 방식).
4. 스냅샷이 3분 넘게 갱신되지 않으면 `STALE`, 10분 넘으면 503.
5. 종목 수는 설정값(≤5)을 그대로 따르고 하드코딩하지 않는다.
6. 새 로그/숫자는 고정 코드와 정수만(경로·오류 문구 노출 금지, 기존 health sanitizer 규칙).

## 5. 앱 쪽
- `packages/contracts/src/marketStructure.ts`: 응답 타입과 `validateMarketStructureSnapshot`(알 수 없는 필드·범위 밖 값 거부, `alphaLabStatus` 계약과 같은 방식).
- `apps/mobile/src/marketStructureClient.ts`: `alphaLabStatusClient.ts`와 같은 보안 규칙(검증된 서버 주소만, https만, 리다이렉트 금지, 10초 시간 제한, 요청 중 세션 바뀜 감지).
- `apps/mobile/src/marketStructureModel.ts`: 순수 모델. 응답 → 구체C 알갱이(배치별 목표 위치, 시간 순 반응 이벤트). 서버 값이 없으면 "알 수 없음" 상태를 그린다(알갱이 없음, 점선 윤곽).
- 가져오기 주기 30~60초. 사이에는 직전 값으로 움직이고, 새 체결(`agoMs`가 작은 알갱이)이 오면 시세 반응을 한 번씩 낸다(최대 6개, 0.18초 규칙).
- 판단·체결 반응은 이 API가 아니라 기존 `decisionCount`·체결 수 증가에서만 낸다(지금 구체B와 같은 규칙).

## 6. 테스트
- 계약: 정상, 알 수 없는 필드, 범위 밖 숫자, 빈 종목, 음수·NaN 거부.
- 빌더(순수): 체결 목록 → 분 집계·순위·알갱이 크기 단계, 거래 없는 분은 0과 모름을 구분, 한 종목에 기록이 없을 때 `PARTIAL`.
- HTTP: 인증 없음 401, 잘못된 schema 400, 스냅샷 없음 503, 정상 200이며 DB를 읽지 않음(읽기 호출 수 0).
- 성능: 합성 200만 행 DB에서 스냅샷 생성 시간 측정(목표 50 ms 이하, 하지만 **측정값을 기록**하고 목표를 먼저 믿지 않는다).
- 앱: 알 수 없음 상태, 낡은 스냅샷, 새 체결 반응 개수 제한, 움직임 줄이기에서 반응 없음.

## 7. 작업 나누기 (각각 별도 PR, Draft 시작)
| WO | 내용 | 의존 | 호스트 릴리스 |
|---|---|---|---|
| A | 계약 + 순수 빌더 + 테스트 (배선 없음) | 없음 | 불필요 |
| B | 스냅샷 갱신기(60초, 라벨 측정) + HTTP 라우트, 옵션으로 켜기(기본 꺼짐) | A | 필요 (관찰만 먼저) |
| C | 앱 클라이언트 + 모델 + 구체C 연결 | A, B | 앱 빌드 |
| D | 전 종목 확장 (소유자 결정됨) | 부하 측정, 방법 선택 | 필요 |

## 8. 열린 질문 (소유자 결정)
1. (결정됨) 전체 종목 확장을 한다(OFT 때문). 단계 1은 그 토대로 먼저 만든다. 307종목 이야기는 단계 2가 끝나기 전에는 서버 값으로 쓰지 않는다.
2. (남음) §2의 세 방법 중 무엇을 측정할 것인가. 제안: 1번(전 종목 현재가 1분 1회)부터 측정한다.
3. (남음) 서버의 연구 종목(`NUSA_RESEARCH_MARKETS`)을 호스트에서 어떻게 정할 것인가(현재 5개).

## 9. 확인하지 못한 것
- 호스트에서 실제 체결 기록이 종목별로 최근 60분 동안 빠짐없이 쌓이는지(커버리지 진단은 시간 단위 합계만 있다).
- 스냅샷 생성 시간(실제 호스트의 디스크 대기 포함).
- 앱에서 알갱이 1,500개를 스프링으로 움직이는 비용(기기 측정 필요).
