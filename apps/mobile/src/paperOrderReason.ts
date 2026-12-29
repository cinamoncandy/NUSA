/**
 * Answers "why was no PAPER order placed?" from the coded outcome the cloud boundary publishes
 * (`STATUS:REASON`, see `paperDecisionOutcome.ts`). Presentation only: it never infers a reason the
 * cloud did not report, and an unrecognised code is shown verbatim instead of being guessed at.
 */
export type PaperOrderReasonCategory = "FILLED" | "WAITING" | "RISK_BLOCKED" | "EXECUTION_BLOCKED" | "INSUFFICIENT_EVIDENCE" | "UNKNOWN";

export interface PaperOrderReason {
  readonly category: PaperOrderReasonCategory;
  readonly text: string;
  readonly code: string;
}

const OUTCOME = /^([A-Z]{3,12}):([A-Z0-9_.:+-]{1,100})$/;

const KNOWN: Readonly<Record<string, Readonly<{ category: PaperOrderReasonCategory; text: string }>>> = Object.freeze({
  // These WAIT outcomes are recorded together with a real PAPER fill; they are not "no order".
  "WAIT:PAPER_STRATEGY_PARTIALLY_FILLED": { category: "FILLED", text: "주문이 일부 체결되었습니다. 남은 수량은 체결을 기다립니다." },
  "WAIT:PAPER_LIMIT_PARTIALLY_FILLED": { category: "FILLED", text: "지정가 주문이 일부 체결되었습니다. 남은 수량은 체결을 기다립니다." },
  // Budget exhaustion is reported both with and without a fill, so it is described neutrally.
  "WAIT:PAPER_STRATEGY_BUDGET_EXHAUSTED": { category: "UNKNOWN", text: "전략에 배정된 예산을 모두 사용해 이번 주문을 마쳤습니다." },
  "WAIT:NO_ACTIONABLE_PAPER_DECISION": { category: "WAITING", text: "전략이 매수·매도 신호를 내지 않아 주문하지 않았습니다." },
  "BLOCKED:PAPER_INVESTMENT_ALLOCATION_EXCEEDED": { category: "EXECUTION_BLOCKED", text: "투자 비중 한도를 넘는 주문이라 실행하지 않았습니다." },
  "BLOCKED:PAPER_EXECUTION_INTENT_MINIMUM_ORDER_EXCEEDS_CASH": { category: "EXECUTION_BLOCKED", text: "남은 현금이 최소 주문금액(₩5,050)보다 적어 매수하지 않았어요. 모의투자 자본이 늘어야 다시 매수해요." },
  "BLOCKED:PAPER_EXECUTION_INTENT_MINIMUM_ORDER_EXCEEDS_EQUITY_CEILING": { category: "EXECUTION_BLOCKED", text: "자산이 너무 작아 매수하지 않았어요. 최소 주문(₩5,050)이 자산의 60%를 넘으면 막아요(자산 약 ₩8,417 미만). 모의투자 자본이 늘어야 다시 매수해요." },
  "BLOCKED:PAPER_EXECUTION_INTENT_EXECUTABLE_QUOTE_BELOW_MINIMUM": { category: "EXECUTION_BLOCKED", text: "호가 기준 주문액이 최소 주문금액(₩5,000) 미만이라 주문하지 않았습니다." },
  // OFT (surge pullback) evidence checks of buildPaperExecutionIntent / validatePaperExecutionIntent. They need a person, not a new quote, so no text promises a retry.
  "BLOCKED:PAPER_EXECUTION_INTENT_OFT_ENTRY_EVIDENCE_REQUIRED": { category: "INSUFFICIENT_EVIDENCE", text: "급등 눌림목 매수 신호의 근거 기록이 없어 매수하지 않았습니다. 같은 안내가 계속되면 서버 담당의 확인이 필요합니다." },
  "BLOCKED:PAPER_EXECUTION_INTENT_OFT_ENTRY_EVIDENCE_INVALID": { category: "INSUFFICIENT_EVIDENCE", text: "급등 눌림목 매수 신호의 근거 기록이 전략과 맞지 않아 매수하지 않았습니다. 같은 안내가 계속되면 서버 담당의 확인이 필요합니다." },
  "BLOCKED:PAPER_EXECUTION_INTENT_OFT_STRATEGY_IDENTITY_INVALID": { category: "INSUFFICIENT_EVIDENCE", text: "급등 눌림목 전략의 등록 정보를 확인할 수 없어 주문하지 않았습니다. 같은 안내가 계속되면 서버 담당의 확인이 필요합니다." },
  "BLOCKED:PAPER_EXECUTION_INTENT_OFT_PINNED_EXIT_EVIDENCE_REQUIRED": { category: "INSUFFICIENT_EVIDENCE", text: "매수할 때 남긴 근거 기록이 없어 매도하지 않았습니다. 보유한 모의 수량은 그대로입니다. 같은 안내가 계속되면 서버 담당의 확인이 필요합니다." },
  "BLOCKED:PAPER_EXECUTION_INTENT_OFT_EXIT_BINDING_MISMATCH": { category: "INSUFFICIENT_EVIDENCE", text: "매수할 때와 지금의 전략·시장 정보가 달라 매도하지 않았습니다. 보유한 모의 수량은 그대로입니다. 같은 안내가 계속되면 서버 담당의 확인이 필요합니다." },
  "BLOCKED:PAPER_EXECUTION_INTENT_OFT_EXIT_EVIDENCE_INVALID": { category: "INSUFFICIENT_EVIDENCE", text: "매수할 때 남긴 근거 기록이 지금 전략과 맞지 않아 매도하지 않았습니다. 보유한 모의 수량은 그대로입니다. 같은 안내가 계속되면 서버 담당의 확인이 필요합니다." },
  "BLOCKED:PAPER_EXECUTION_INTENT_OFT_EXIT_SPECIFICATION_MISMATCH": { category: "INSUFFICIENT_EVIDENCE", text: "매수할 때와 지금의 전략 규칙이나 비용 기준이 달라 매도하지 않았습니다. 보유한 모의 수량은 그대로입니다. 같은 안내가 계속되면 서버 담당의 확인이 필요합니다." },
  "REJECTED:INSUFFICIENT_PAPER_POSITION": { category: "EXECUTION_BLOCKED", text: "매도할 PAPER 포지션이 없어 주문하지 않았습니다." },
  "REJECTED:DECISION_ALLOCATION_IS_ZERO": { category: "EXECUTION_BLOCKED", text: "배분 비중이 0이라 주문하지 않았습니다." },
  "BLOCKED:PAPER_PORTFOLIO_EXECUTION_INTENT_REQUIRED": { category: "EXECUTION_BLOCKED", text: "포트폴리오 실행 계획이 없어 주문하지 않았습니다." },
  "BLOCKED:OPEN_P0_ALERT": { category: "RISK_BLOCKED", text: "열린 중대 경보가 있어 주문을 막았습니다." },
  "BLOCKED:P0_STATE_UNVERIFIABLE": { category: "RISK_BLOCKED", text: "경보 상태를 확인할 수 없어 주문을 막았습니다." },
  "BLOCKED:STRATEGY_APPROVAL_REJECTED": { category: "RISK_BLOCKED", text: "전략 승인 조건(신뢰도·위험 등급)을 충족하지 못해 주문하지 않았습니다." },
  "BLOCKED:PAPER_CANDIDATE_BINDING_REQUIRED": { category: "INSUFFICIENT_EVIDENCE", text: "검증된 후보 전략 근거가 없어 자동 주문을 하지 않았습니다." },
  // Every refusal of refusePaperTradePermission. A missing or refused permit always means no order.
  "BLOCKED:PAPER_TRADE_PERMISSION_ABSENT": { category: "INSUFFICIENT_EVIDENCE", text: "이 주문에 대한 매매 허가 기록이 없어 주문하지 않았습니다." },
  "BLOCKED:PAPER_TRADE_PERMISSION_NOT_PERMIT": { category: "EXECUTION_BLOCKED", text: "매매 허가 심사를 통과하지 못해 주문하지 않았습니다." },
  "BLOCKED:PAPER_TRADE_PERMISSION_EXPIRED": { category: "EXECUTION_BLOCKED", text: "매매 허가의 유효 시간이 지나 주문하지 않았습니다." },
  "BLOCKED:PAPER_TRADE_PERMISSION_MISMATCH": { category: "INSUFFICIENT_EVIDENCE", text: "매매 허가가 이번 주문의 전략·시장·기준과 맞지 않아 주문하지 않았습니다." },
  "BLOCKED:PAPER_TRADE_PERMISSION_EVIDENCE_INCOMPLETE": { category: "INSUFFICIENT_EVIDENCE", text: "매매 허가의 근거가 모두 갖춰지지 않아 주문하지 않았습니다." },
  "BLOCKED:PAPER_TRADE_PERMISSION_EVIDENCE_UNVERIFIED": { category: "INSUFFICIENT_EVIDENCE", text: "매매 허가의 근거 기록을 찾을 수 없어 주문하지 않았습니다." },
  "BLOCKED:PAPER_TRADE_PERMISSION_INVALID_TIME": { category: "INSUFFICIENT_EVIDENCE", text: "매매 허가에 적힌 시각이 올바르지 않아 주문하지 않았습니다. 같은 안내가 계속되면 서버 담당의 확인이 필요합니다." },
  "BLOCKED:PAPER_TRADE_PERMISSION_TAMPERED": { category: "INSUFFICIENT_EVIDENCE", text: "매매 허가를 다시 계산한 결과가 기록과 달라 주문하지 않았습니다. 서버 담당의 확인이 필요합니다." },
  "BLOCKED:PAPER_TRADE_PERMISSION_REPLAYED": { category: "INSUFFICIENT_EVIDENCE", text: "가장 최근 매매 허가가 아니어서 주문하지 않았습니다. 같은 안내가 계속되면 서버 담당의 확인이 필요합니다." },
  "BLOCKED:PAPER_TRADE_PERMISSION_UNVERIFIABLE": { category: "INSUFFICIENT_EVIDENCE", text: "매매 허가를 확인할 수 없어 주문하지 않았습니다. 같은 안내가 계속되면 서버 담당의 확인이 필요합니다." },
  // The server only returns these codes; it schedules no retry. The texts below say when a new check is possible and never promise one.
  // Public order-book checks on main, shared by every PAPER strategy (executionQuoteFailure). The OFT gate passes these same codes through.
  "BLOCKED:INVALID_ORDERBOOK_QUOTE": { category: "INSUFFICIENT_EVIDENCE", text: "쓸 수 있는 호가가 없거나 호가 기록이 올바르지 않아 주문을 진행하지 않았습니다. 새 호가가 들어온 뒤 다음 판단이 실행되면 다시 확인할 수 있습니다." },
  "BLOCKED:STALE_QUOTE": { category: "INSUFFICIENT_EVIDENCE", text: "마지막 호가가 5초보다 오래되어 주문을 진행하지 않았습니다. 새 호가가 들어온 뒤 다음 판단이 실행되면 다시 확인할 수 있습니다." },
  "BLOCKED:FUTURE_QUOTE": { category: "INSUFFICIENT_EVIDENCE", text: "호가 시각이 서버의 판단 시각보다 늦어 주문을 진행하지 않았습니다. 새 호가로 다음 판단이 실행되면 다시 확인할 수 있습니다." },
  "BLOCKED:MISSING_BOOK_SIDE": { category: "INSUFFICIENT_EVIDENCE", text: "매수 호가나 매도 호가 한쪽이 비어 있어 주문을 진행하지 않았습니다. 양쪽 호가가 들어온 뒤 다음 판단이 실행되면 다시 확인할 수 있습니다." },
  "BLOCKED:CROSSED_ORDERBOOK": { category: "INSUFFICIENT_EVIDENCE", text: "매수 호가가 매도 호가보다 낮지 않은 비정상 호가라 주문을 진행하지 않았습니다. 새 호가로 다음 판단이 실행되면 다시 확인할 수 있습니다." },
  "BLOCKED:ORDERBOOK_DEPTH_PROVENANCE_REQUIRED": { category: "INSUFFICIENT_EVIDENCE", text: "호가 잔량 기록이 없어 주문을 진행하지 않았습니다. 잔량이 포함된 호가가 들어온 뒤 다음 판단이 실행되면 다시 확인할 수 있습니다." },
  // OFT (surge pullback) execution gate. Names are read from draft PRs 3725 and 3738 and are not a final contract; an unlisted or renamed code still shows verbatim.
  "BLOCKED:PAPER_SURGE_PULLBACK_EXECUTION_LIMITS_INVALID": { category: "EXECUTION_BLOCKED", text: "후보 전략의 스프레드·슬리피지 상한 설정이 올바르지 않아 주문하지 않았습니다. 서버 담당의 설정 확인이 필요합니다." },
  "BLOCKED:PAPER_SURGE_PULLBACK_ORDERBOOK_REQUIRED": { category: "INSUFFICIENT_EVIDENCE", text: "관측된 호가가 없어 주문하지 않았습니다. 호가가 들어온 뒤 다음 판단이 실행되면 다시 확인할 수 있습니다." },
  "BLOCKED:PAPER_SURGE_PULLBACK_ORDERBOOK_INVALID": { category: "INSUFFICIENT_EVIDENCE", text: "호가 확인 중 예상하지 못한 문제가 생겨 주문하지 않았습니다. 같은 안내가 계속되면 서버 담당의 확인이 필요합니다." },
  "BLOCKED:PAPER_SURGE_PULLBACK_QUOTE_NOT_AFTER_SIGNAL": { category: "INSUFFICIENT_EVIDENCE", text: "신호 이후에 관측된 호가가 아직 없어 주문하지 않았습니다. 신호보다 늦은 호가가 들어온 뒤 다음 판단이 실행되면 다시 확인할 수 있습니다." },
  "BLOCKED:PAPER_SURGE_PULLBACK_SPREAD_LIMIT": { category: "EXECUTION_BLOCKED", text: "호가 스프레드(매수·매도 호가 차이)가 허용 한도보다 커서 주문하지 않았습니다. 스프레드가 줄어든 뒤 다음 판단이 실행되면 다시 확인할 수 있습니다." },
  "BLOCKED:PAPER_SURGE_PULLBACK_SLIPPAGE_LIMIT": { category: "EXECUTION_BLOCKED", text: "예상 슬리피지(체결가가 불리하게 움직이는 정도)가 허용 한도를 넘어 주문하지 않았습니다. 다음 판단이 실행되면 다시 확인할 수 있습니다." },
  "BLOCKED:PAPER_SURGE_PULLBACK_LIQUIDITY_INSUFFICIENT": { category: "EXECUTION_BLOCKED", text: "호가 잔량이 요청 수량보다 적어 주문하지 않았습니다. 잔량이 늘어난 뒤 다음 판단이 실행되면 다시 확인할 수 있습니다." },
  "BLOCKED:PAPER_SURGE_PULLBACK_LIQUIDITY_UNAVAILABLE": { category: "INSUFFICIENT_EVIDENCE", text: "호가 잔량을 계산할 수 없어 주문하지 않았습니다. 새 호가로 다음 판단이 실행되면 다시 확인할 수 있습니다." },
});

export function describePaperOrderReason(outcome: string | null | undefined): PaperOrderReason | null {
  if (typeof outcome !== "string") return null;
  const match = OUTCOME.exec(outcome);
  if (match == null) return null;
  const status = match[1]!;
  const known = KNOWN[outcome];
  if (known != null) return Object.freeze({ ...known, code: outcome });
  if (status === "FILLED") return Object.freeze({ category: "FILLED" as const, text: "직전 판단이 체결되었습니다.", code: outcome });
  // Only outcomes that carry the risk gate's own prefix are labelled as risk results; any other
  // rejection is shown neutrally because its source is not reported.
  const riskMatch = /^PAPER_RISK_(REJECT|HALT):(.+)$/.exec(match[2]!);
  if (riskMatch != null) {
    return Object.freeze({ category: "RISK_BLOCKED" as const, text: riskMatch[1] === "HALT" ? `위험 검사가 거래를 중단시켰습니다 (${riskMatch[2]}).` : `위험 검사가 주문을 거부했습니다 (${riskMatch[2]}).`, code: outcome });
  }
  if (status === "REJECTED") return Object.freeze({ category: "UNKNOWN" as const, text: `주문이 거부되었습니다 (${match[2]}).`, code: outcome });
  return Object.freeze({ category: "UNKNOWN" as const, text: `직전 판단 결과: ${outcome}`, code: outcome });
}
