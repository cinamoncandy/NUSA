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
