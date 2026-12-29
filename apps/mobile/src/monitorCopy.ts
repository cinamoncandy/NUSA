/**
 * Plain-Korean labels for the monitor screens (PAPER learning, markets, LIVE readiness). A label with no entry is
 * shown as given, so an unknown or server-supplied term is never altered or hidden. Safety wording such as
 * "PAPER ONLY", "LIVE NONE" and "ZERO AUTHORITY" is values, not labels, and is deliberately not translated.
 */
const LABELS: Readonly<Record<string, string>> = Object.freeze({
  MARKET: "시장", CYCLE: "주기", DATA: "데이터", SIGNAL: "신호", DECISION: "판단", MODE: "모드", LIVE: "라이브", RISK: "위험",
  "PERMISSION GATES": "권한 관문", ORDER: "주문", FILL: "체결", CASH: "현금", EQUITY: "자산",
  "REALIZED PNL": "실현 손익", "UNREALIZED PNL": "평가 손익", "FEE / SLIPPAGE": "수수료 · 슬리피지",
  OUTCOME: "결과", SCORE: "점수", EVIDENCE: "근거", "INPUT HASH": "입력 해시",
  REALIZED: "실현", UNREALIZED: "평가", "WIN RATE": "승률", "MAX DD": "최대 낙폭",
  "CYCLES / FILLED": "주기 · 체결", FEES: "수수료", TURNOVER: "거래 대금", EXPECTANCY: "기대값",
  "EVIDENCE DETAIL": "근거 상세", "NO COMPLETED CYCLE": "완료된 주기 없음", "NO EVENTS": "이벤트 없음",
  "LOCAL FALLBACK": "기기 기록 대체", "STALE DATA": "오래된 시세", "PUBLIC FEED ERROR": "공개 시세 오류",
  "PAPER CONTEXT": "PAPER 참고", STRATEGY: "전략",
  // 실거래 · 실계좌 · 재현 · 학습 화면 (2026-12-27)
  STATUS: "상태", "LAST REFRESH": "마지막 확인", HEAD: "서버 코드 버전", ACTIVATION: "활성화 상태", LEASE: "활성화 임대", CREDENTIAL: "인증 정보",
  GOVERNANCE: "거버넌스", "TRADE PERMISSION": "거래 허가", "RISK AUTHORITY": "위험 권한", RECONCILIATION: "대조", "KILL SWITCH TEST": "비상 정지 시험",
  "CIRCUIT BREAKER": "자동 차단", "CREDENTIAL SOURCE": "인증 출처", "PROHIBITED MUTATION": "금지된 변경 검사",
  "KILL SWITCH": "비상 정지", "STALE MARKET": "오래된 시세", "BALANCE DRIFT": "잔고 어긋남",
  CONNECTION: "연결", FRESHNESS: "최신 여부", "LAST ERROR": "마지막 오류", ACCOUNT: "계좌", "OBSERVED AT": "확인 시각", "OPEN ORDERS": "열린 주문", ASSETS: "보유 종류",
  REFRESH: "확인 횟수", ERROR: "오류 횟수", "ORDER MUTATION": "주문 변경", WITHDRAWAL: "출금", TRANSFER: "이체",
  SYMBOL: "종목", GENERATED: "만든 시각", SESSION: "세션", CLOSED: "완료된 봉", DUPLICATE: "중복된 봉", STALE: "오래된 봉", "OUT OF ORDER": "순서가 어긋난 봉", "LAST MARKET": "마지막 시세",
  SIGNALS: "신호", "HYPOTHETICAL ORDERS": "가상 주문", "HYPOTHETICAL FILLS": "가상 체결", "BROKER CALLS": "실제 주문 호출",
  ATTENTION: "살펴볼 것", "EVIDENCE FRESHNESS": "근거 최신 여부", AUTHORITY: "권한", LATEST: "최신 기록", RESULT: "결과", HYPOTHESIS: "가설", FAILURE: "실패 이유", "RECENT LEARNING": "최근 학습",
});

export const monitorLabel = (label: string): string => LABELS[label] ?? label;
export const MONITOR_LABEL_KEYS: readonly string[] = Object.freeze(Object.keys(LABELS));

/** Fixed state words with one plain meaning. Anything else, server codes included, is shown as given. */
const VALUES: Readonly<Record<string, string>> = Object.freeze({
  UNKNOWN: "알 수 없음", UNAVAILABLE: "사용할 수 없음", ACTIVE: "작동함", CLEAR: "이상 없음", CONFIGURED: "설정됨", NOT_CONFIGURED: "설정 안 됨", FRESH: "최신", STALE: "오래됨",
  // 실계좌 관측: 상태, 연결 결과, 대조 결과
  HEALTHY: "정상", DEGRADED: "일부 이상", ERROR: "오류", OFFLINE: "연결 끊김", CONNECTED: "연결됨", CLOCK_UNSAFE: "시간 불일치", INVALID_CREDENTIALS: "인증 정보 오류", IP_NOT_ALLOWED: "허용되지 않은 IP",
  NETWORK_ERROR: "네트워크 오류", TIMEOUT: "응답 시간 초과", PROVIDER_ERROR: "거래소 오류", MATCH: "일치", DIFF: "차이 있음",
  BUY: "매수", SELL: "매도", FILLED: "체결", CANCELLED: "취소", REJECTED: "거부",
});
export const monitorValue = (value: string): string => VALUES[value] ?? value;

/** Event, stage, alert and run-state codes of the 재현 and 실계좌 screens in plain Korean. A code with no entry is shown as given, never hidden. */
const CODES: Readonly<Record<string, string>> = Object.freeze({
  // 재현: 실행 상태
  IDLE: "대기", PRECHECK: "시작 전 점검", READY: "준비됨", RUNNING: "실행 중", PAUSED: "잠시 멈춤", COMPLETED: "끝남", HALTED: "안전 정지", FAILED: "실패", INVALIDATED: "무효",
  // 재현: 이벤트, 단계, 결과
  SESSION_STARTED: "세션 시작", SIGNAL_OBSERVED: "신호 관측", HYPOTHETICAL_FILL: "가상 체결", BLOCKED: "막힘", SESSION_STOPPED: "세션 종료", MARKET_CONNECTION: "시세 연결",
  MARKET_DATA: "시세", SIGNAL: "신호", CANDIDATE: "후보", DECISION: "판단", PERMISSION: "허가", RISK: "위험 확인", ORDER_INTENT: "주문 의도", ORDER_SUBMIT: "주문 제출", ACK: "접수 확인", FILL: "체결", RECONCILIATION: "대조", PNL: "손익", LEARNING: "학습", HALT: "정지",
  PASS: "통과", SKIP: "건너뜀", FAIL: "실패",
  // 실계좌: 이벤트와 경보
  CONNECTION_ESTABLISHED: "연결됨", CONNECTION_LOST: "연결 끊김", AUTH_FAILURE: "인증 실패", AUTH_RECOVERED: "인증 복구", ACCOUNT_REFRESH: "계좌 새로 확인", ACCOUNT_SNAPSHOT_STALE: "계좌 정보 오래됨", ACCOUNT_DATA_STALE: "계좌 정보 오래됨",
  RECONCILIATION_MATCH: "대조 일치", RECONCILIATION_MISMATCH: "대조 불일치", BALANCE_DRIFT: "잔고 어긋남", MALFORMED_BROKER_RESPONSE: "거래소 응답 형식 오류", RELAY_FAILURE: "중계 서버 실패", CREDENTIAL_READINESS_REGRESSION: "인증 준비 상태 나빠짐", BROKER_DISCONNECTED: "거래소 연결 끊김", RECOVERED: "복구됨",
  INFO: "알림", WARNING: "주의", CRITICAL: "긴급",
  // 모의투자 학습: 단계, 판단
  IDEMPOTENCY: "중복 확인", PERIOD_OPEN: "평가 기간 시작", PERIOD_REALIZED_PERSISTED: "평가 기간 손익 저장", PERIOD_REJECTED: "평가 기간 거부", HOLD: "지켜보기", REDUCE: "비중 줄이기", INCREASE: "비중 늘리기",
  PROMOTE: "전략 승격", REJECT: "전략 거부", PAUSE: "일시 중단", UNCHANGED: "변경 없음",
  // 시스템 학습: 결과, 살펴볼 정도, 최신 여부
  SUCCESS: "성공", PARTIAL_SUCCESS: "부분 성공", UNDERPERFORMED: "기대 미달", REGRESSION: "이전보다 나빠짐", VERIFIED: "검증됨",
  WATCH: "지켜보기", REVIEW: "확인 필요", INSUFFICIENT: "근거 부족", AGING: "하루 지남",
});
export const monitorCode = (code: string): string => CODES[code] ?? monitorValue(code);
