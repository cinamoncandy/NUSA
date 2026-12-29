import { krwPrice } from "./krwPrice";
import { monitorCode } from "./monitorCopy";
import type { PaperLearningUiEvent } from "./paperLearningScreen";

export const formatNumber = (value: number | null | undefined, digits = 2): string => value == null || !Number.isFinite(value)
  ? "—"
  : value.toLocaleString("ko-KR", { maximumFractionDigits: digits });

/** One recorded step of a PAPER cycle in plain Korean. Server reasons and gate names are shown as given; a value that is missing is never filled in. */
export const eventSummary = (event: PaperLearningUiEvent): string => {
  const parts: string[] = [];
  if (event.signal) parts.push(`신호 ${monitorCode(event.signal.action)}${event.signal.confidence == null ? "" : ` ${Math.round(event.signal.confidence * 100)}%`}`);
  if (event.decision) parts.push(`판단 ${monitorCode(event.decision.action)} · 비중 ${formatNumber(event.decision.allocation * 100, 1)}% · 확신 ${formatNumber(event.decision.confidence * 100, 1)}%`);
  if (event.gates?.length) parts.push(`관문 ${event.gates.map((gate) => `${gate.name} ${monitorCode(gate.status)} (${gate.reason})`).join(", ")}`);
  if (event.risk) parts.push(`위험 확인 ${monitorCode(event.risk.status)} (${event.risk.reason})`);
  if (event.fill) parts.push(`체결 ${monitorCode(event.fill.side)} ${formatNumber(event.fill.quantity, 8)} @ ${krwPrice(event.fill.price)} · 수수료 ${formatNumber(event.fill.fee)} · 슬리피지 ${formatNumber(event.fill.slippage, 6)}`);
  if (event.account) parts.push(`현금 ${formatNumber(event.account.cash)} · 자산 ${formatNumber(event.account.equity)} · 실현 손익 ${formatNumber(event.account.realizedPnL)} · 평가 손익 ${formatNumber(event.account.unrealizedPnL)}`);
  // No conclusion is not the conclusion "변경 없음".
  if (event.evidence) parts.push(`학습 결론 ${event.evidence.outcome == null ? "알 수 없음" : monitorCode(event.evidence.outcome)} · 점수 ${formatNumber(event.evidence.score, 4)} · 근거 ${event.evidence.evidenceId ?? "없음"}`);
  if (event.reason) parts.push(`이유 ${event.reason}`);
  return parts.join(" · ") || "관측 세부 정보 없음";
};
