# NUSA 디자인 v13 — 섬의 판단 (FRONTEND 인계 명세)

상태: **인계본 v1 (2026-12-21).** v12 구체B([`NUSA_MOBILE_UIUX_V12_SPHERE_B.md`](../NUSA_MOBILE_UIUX_V12_SPHERE_B.md))를 바꾸지 않고 넓힌다. 규칙은 [`NUSA_UIUX_RULES.md`](../NUSA_UIUX_RULES.md)가 우선한다.
시안 캔버스: https://claude.ai/artifact/QKSS3MxVTRT9MJPRz3AEHd (보드 10개: 디자인 시스템, 모바일 6화면, 데스크톱, 모션, 상태). 소유자가 공유해야 다른 사람이 열 수 있다.
PAPER_ONLY · `liveAuthority=NONE` · `productionMutationAllowed=false` · `aiAuthority=ZERO_AUTHORITY`. 화면은 표현만 하고 거래 권한·한도·위험을 바꾸지 않는다.

## 0. FRONTEND가 먼저 알아야 할 것
- 시안 숫자는 모두 **예시**다. 앱에는 서버가 보낸 값만 나온다(R-D1). 없는 값은 "알 수 없음".
- 새 라이브러리를 설치하지 않는다. Skia(`@shopify/react-native-skia` 2.12)와 RN Animated만 쓴다.
- 색은 `apps/mobile/src/designSystem.ts` 토큰만 쓴다(`lint-mobile`이 막는다). 새 토큰은 §1의 두 개뿐이다.
- 소유자가 거절한 표현(궤도 고리, 혜성 꼬리, 네온 번짐, 흰 박스, 벤토 격자, 세로 글자, 바코드 장식)은 v13에서도 금지다.

## 1. v12 대비 바뀌는 것
| 항목 | v12 | v13 | 이유 |
|---|---|---|---|
| 정체성 | 점 구체 하나 | 구체(섬) + **수평선**(바다와 섬의 경계) + **해안선**(구체를 감싼 점선 = 권한·위험 경계) | NUSA = 섬. 장식이 아니라 상태를 말하는 선 두 개 |
| 해안선 | 없음 | 평소 흐린 점선, 막히면 주황 실선 + 이유 줄 | 막힘이 그림에서도 보임(같은 정보는 글로도 있음) |
| 흐름 | 시세→판단→주문→체결 (4칸) | 시세→기회→판단→위험→주문→체결→학습 (7칸) | OFT 기회와 학습을 흐름에 넣음 |
| 값 신분 | 관측·미확인 | **관측·계산·추정·미확인** 네 가지 | 추정값을 관측처럼 보이지 않게 |
| 카드 바탕 | 흰 4.5%→1.5% 그라데이션 | 단색 `surface #0B1118` | 대비 계산이 정확해짐 |
| 새 토큰 | — | `surface #0B1118`, `opportunity = aqua #78EBEB`(v12 물결 앞 색을 승격) | 둘만 추가 |
| 아래 메뉴 | 지금·Lab·실거래·선물·기록 | **지금·기회·거래·연구·기록** (NEXUS는 지금 화면 오른쪽 위, 데스크톱은 왼쪽 메뉴) | 하루 흐름 순서. 실거래·선물은 "거래" 안의 탭 |

## 2. 공통 컴포넌트 (만들 것 / 재사용할 것)
| 컴포넌트 | 기반 | 입력(props) | 완료 기준 |
|---|---|---|---|
| `IslandSphere` | `islandCore.tsx`, `islandCoreModel.ts` 확장 | `lastMarketEventAt`, `paperFillCount`, `firstBrokenStage`, `size: 'hero'|'mini'` | 해안선 상태 추가. 데이터 없음·움직임 줄이기에서 정지 |
| `Horizon` | 새(View 1px) | `accent?: boolean` | 첫 구역 위에만 연두→투명 |
| `FlowLine` | 기존 진행선(`nowScreenModel.ts`) 확장 | 7단계 상태 배열 `done|block|todo` + 단계별 짧은 글 | 첫 막힘만 주황. 색만으로 구분하지 않음(테두리/채움) |
| `ValueText` | 새, `dataStampModel` 사용 | `value`, `kind: 'observed'|'computed'|'estimated'|'unknown'`, `receivedAt`, `staleAfterMs`, `uncertainty?` | 오래되면 흐려지고 값 숨김(R-D4). 추정은 ≈와 ±폭 |
| `ReasonLine` | 새 | `stage`, `message`, `resolver?` | 화면 맨 위(R-H2). 코드는 펼침 안 |
| `EmptyNote` | 기존 빈 상태 | `title`, `why` | 0으로 채우지 않음 |
| `StateCard` | 새 래퍼 | `state: 'ok'|'loading'|'error'|'blocked'|'empty'|'stale'` | 여섯 상태 모두 스냅샷 테스트 |

## 3. 화면별 명세
각 화면은 정상·로딩·오류·차단·데이터 없음·오래됨 여섯 상태를 가진다(캔버스 "상태" 보드).

### B. 지금 (`nowView.tsx`, `nowScreenModel.ts`)
- 첫 질문: 섬이 일하고 있나, 어디서 멈췄나.
- 순서: 이유 줄(막혔을 때만) → 구체+수평선 → 들어온 시세 큰 숫자 → 흐름선 7칸 → 자산 카드 → 기회·데이터 두 칸 → 섬의 상태 4행.
- 데이터: heartbeat `runtime.lastMarketEventAt`, `runMode`, `orderPathReady`, `decisionCount`, `paperOrderCount`, `paperFillCount`; `learningLoopVerdict.firstBrokenTransition`/`firstBrokenCode`; `dataIntegrity`(빈 분·기록 수); 포트폴리오 계약.
- 기회 칸: OFT 계약이 없으면 칸을 숨긴다(§5).
- 완료: 막힘 상태에서 이유 줄이 가장 위, 숫자는 Manrope 고정폭, 큰 글자 설정에서 잘리지 않음.

### C. OFT 기회 (새 화면)
- 첫 질문: 비용을 넘는 기회가 있나.
- 기회 바다 지도(산점도): 가로 = 기대수익 − 비용(추정), 세로 = 불확실성, 점 크기 = 거래 대금, 비용선 오른쪽만 청록. 축 뜻을 그림 아래 글로.
- 기회 카드: 순위, 마켓, 단계(발생·성장·정점·소멸), 비용 눈금 위의 기대 구간(점 + 폭), 판정 문장(진입 가능/보류/관찰 + 이유).
- 거절 이유 막대(실제 건수, 같은 눈금), 추적 결과(사후 계산, 거래 결과 아님).
- 데이터: **계약 미정.** SUB의 #3574(OFT 계획, 수집 승인 전). 계약 전에는 화면을 메뉴에 넣지 않거나 "아직 연결 전" 빈 상태로 둔다.

### D. 거래·위험 (`portfolioView.tsx`, `safetyView.tsx`, `orderHistoryView.tsx` 통합)
- 거래 사다리(시간 순): 시세 판단 → 진입 판단 → 위험 평가 → PAPER 주문 → 체결 → 청산 판단. 단계 점 색은 흐름 색과 같음.
- 위험 반원 게이지: 한도 없으면 바늘 없음 + "알 수 없음". 화면에서 한도 변경 불가.
- 자본 24시간 점 24개: 빈 시간은 점선 빈 점.
- 권한 3행: 모드·실거래·AI 권한 — 바꾸는 버튼 없음.
- 데이터: PAPER 원장·포트폴리오 계약, 위험 요약 계약(기존 `safetyScreenModel.ts`).

### E. Alpha Lab (`alphaLabStatusPanel.tsx`, `learningView.tsx`)
- 깔때기(가설→데이터 준비→실험→홀드아웃→Gauntlet): 막대 = 실제 개수 비율.
- 연구 카드: 상태 칩(홀드아웃 실패·데이터 부족·수집 중), 이유 한 문장, 5칸 진행.
- Evolve 표: 같은 데이터·같은 비용으로 잰 기존/새 숫자만 나란히. "나아졌다"는 문장 없음.
- 배운 것 목록: 날짜 + 한 줄.
- 데이터: `alphaLabStatusClient.ts`, 연구 원장 상태(`orderbook_study`, `crossmarket_study`, `tradeflow_study_v2`, `signal_screen_study`).

### F. Alpha Gauntlet (새 화면, 연구 탭 안)
- 관문 5개: 데이터 무결성 → 표본 충분 → 비용 후 수익 → 강건성 → PAPER 시험. 통과 ✓, 실패 ×, 대기 숫자.
- 실패 카드(빨강 테두리): 어느 문에서, 수치, 기준, 증거 링크.
- 기준 대비 막대: 값 막대 + 기준 눈금.
- 강건성 격자(기간 × 비용 가정): 채움+"통"/빈칸+"×".
- 데이터: **계약 미정**(Gauntlet 결과 기록 형식). MAIN·SUB와 정한 뒤 연결.

### G. NEXUS (`improvementCasesPanel.tsx` 확장)
- 맨 위: 주인님이 할 일(있을 때만) + 버튼 하나.
- 담당별 카드(Claude·MAIN·SUB·FRONTEND): 지금 일, 작업→CI→검토→병합→적용 5칸.
- 막힌 곳: 경과 시간 + 72시간 규칙 단계.
- 개발 속도: 측정값만, 없으면 "알 수 없음".
- 데이터: GitHub(PR·CI) 읽기 전용 요약, `.aipos/nexus/measurements.jsonl`. 앱이 GitHub 토큰을 갖지 않도록 서버 요약 엔드포인트가 필요(아직 없음, §5).

### B′. 데스크톱 (`apps/desktop`)
- 왼쪽 메뉴 220 · 가운데 구체 · 오른쪽 400 판단 흐름/자산/상태. 같은 토큰, 같은 컴포넌트 규칙.

## 4. 모션 (캔버스 "모션" 보드)
| 단계 | 트리거(서버) | 보이는 것 | 시간 | 정지 시 |
|---|---|---|---|---|
| 수집 | `lastMarketEventAt` 갱신 | 수평선 아래 청록 물결 한 줄 | 0.8초 | 시각만 갱신 |
| 분석 | 스캔 완료 | 마켓 점 한 번 밝아짐 | 0.6초 | 글만 |
| 기회 | 기회 목록 새 항목 | 점이 수평선에서 구체로 떠오름 | 0.5초 | 숫자만 |
| 판단 | `decisionCount` 증가 | 구체 점 일부 얼음색(크기 불변) | 0.3초 | 흐름선 칸 |
| 위험 | 통과/거절 | 해안선 이어짐 / 주황 실선 | 0.4초 | 이유 줄 |
| 주문 | `paperOrderCount` 증가 | 분홍 점 고정 | 0.3초 | 칩 |
| 체결 | `paperFillCount` 증가 | v12 체결 효과(민트) | 0.45+1.6초 | 칩·숫자 |
| 손익 | 손익 갱신 | 숫자 교체만 | 0.2초 | 즉시 |
| 학습 | 학습 기록 추가 | 수평선에 눈금 하나 | 0.3초 | 목록 한 줄 |

- 최대 30fps, 백그라운드·화면 밖에서 시계 정지, 이벤트 없는 1분 뒤 회전도 정지.
- 효과 큐 하나, 300ms 안 같은 종류는 합침.
- 움직임 줄이기·OS 응답 전·데이터 없음: 모두 끔, 끝 상태 즉시.
- 외부 기술: Motion·Shifty·TweenJS는 이징/스프링 공식만 차용. Lottie·Remotion·Motion Canvas·Manim·Two.js·CreateJS·Lume은 쓰지 않음(런타임 아님, 웹 전용, 새 의존성). AffectUI·21st.dev는 상태 칩·빈 상태 문장 패턴만 참고.

## 5. 구현 우선순위와 난이도
| 순서 | 일 | 난이도 | 막힘 |
|---|---|---|---|
| 1 | `ValueText`·`StateCard`·`ReasonLine` + 토큰 2개 | 낮음 | 없음 |
| 2 | 지금 화면(7칸 흐름선, 해안선) | 중간 | 없음 |
| 3 | 거래·위험 통합 화면 | 중간 | 없음 |
| 4 | Alpha Lab 개편 | 중간 | 없음 |
| 5 | 아래 메뉴 개편(지금·기회·거래·연구·기록) | 낮음 | 기회 화면이 비어 있을 동안 "기회" 탭을 숨길지 결정 |
| 6 | 데스크톱 지금 | 중간 | 없음 |
| 7 | 모션 9단계 | 높음 | 기기에서 프레임 측정 필요 |
| 8 | NEXUS 화면 | 중간 | 서버 요약 엔드포인트 없음 |
| 9 | OFT 기회 | 높음 | OFT 데이터 계약 없음(#3574 승인 전) |
| 10 | Gauntlet | 높음 | 결과 기록 계약 없음 |

## 6. 완료 판정 (화면마다)
1. 규칙 R-D1~R-S2 위반 없음(규칙 테스트 통과, `lint-mobile` 통과).
2. 여섯 상태 각각 모델 테스트.
3. 움직임 줄이기에서 아무것도 움직이지 않음(테스트).
4. 실제 기기 화면 캡처(작은 안드로이드, 큰 글자 설정 포함). 이 캡처는 소유자 또는 기기를 가진 담당이 확인한다.
5. 프레임 측정: 구체 화면 30fps 유지, 이벤트 없는 상태 CPU 사용 측정값 기록.

## 7. 아직 안 된 것
- 실제 기기 검증 없음(이 환경에서는 기기 화면을 볼 수 없다).
- OFT·Gauntlet·NEXUS 화면의 데이터 계약 없음.
- 라이트 모드 시안 없음: 섬 화면은 v12처럼 항상 어둡게(ForceDarkTheme). 설정·기록 화면의 라이트 대비는 토큰 표로만 확인.
- 판단 효과 색(얼음)은 v12에서 소유자 확인 대기였다. v13은 크기 변화 없이 색만 바꾸는 안으로 둔다.
