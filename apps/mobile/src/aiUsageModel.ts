/**
 * Pure model for the "AI 사용량" card on the AI screen. It shows only what the server's read-only AI projection carries: how many model
 * calls and attempts the latest run made and the token count the provider reported. Nothing is estimated here:
 *  - tokens appear only from the provider's own usage report (VERIFIED exact, PARTIAL as "at least"); a reserved output budget is a limit, not usage, and is never shown as usage;
 *  - there is no price source in the repository, so cost always reads unknown instead of a made-up figure;
 *  - there is no with-AI versus no-AI result in the projection, so the comparison reads "no record", and the card never words AI use as a success.
 * Presentation only; no trading permission.
 */
export interface AiUsageRow { readonly id: "calls" | "attempts" | "tokens" | "cost" | "baseline"; readonly label: string; readonly value: string; readonly known: boolean }
export interface AiUsageCard { readonly rows: readonly AiUsageRow[]; readonly note: string }

/** The four fields of the server AI projection this card reads (added to it by aiInferenceResources); every value is untrusted and checked here. */
export interface UsageFields {
  readonly inferenceModelCalls?: unknown;
  readonly inferenceAttempts?: unknown;
  readonly inferenceUsageAccountingStatus?: unknown;
  readonly inferenceActualTotalTokens?: unknown;
}

const wholeCount = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);
const fmt = (n: number): string => n.toLocaleString("ko-KR");

export const AI_USAGE_NOTE = "수익 개선이 입증되기 전에는 AI 사용을 성공 사례로 보지 않습니다. 비용과 무호출 대비 결과는 근거가 생길 때만 표시합니다.";

export function buildAiUsageCard(ai: UsageFields | null | undefined): AiUsageCard {
  const calls = ai == null ? null : wholeCount(ai.inferenceModelCalls);
  const attempts = ai == null ? null : wholeCount(ai.inferenceAttempts);
  const status = ai?.inferenceUsageAccountingStatus;
  const total = ai == null ? null : wholeCount(ai.inferenceActualTotalTokens);
  let tokens: { value: string; known: boolean };
  if (status === "VERIFIED" && total !== null) tokens = { value: `${fmt(total)} 토큰 (공급자 보고)`, known: true };
  else if (status === "PARTIAL" && total !== null) tokens = { value: `${fmt(total)} 토큰 이상 (일부만 집계)`, known: true };
  else tokens = { value: "알 수 없음 (사용량 미집계)", known: false };
  return Object.freeze({
    rows: Object.freeze([
      Object.freeze({ id: "calls" as const, label: "모델 호출", value: calls === null ? "알 수 없음" : `${fmt(calls)}회`, known: calls !== null }),
      Object.freeze({ id: "attempts" as const, label: "시도(재시도 포함)", value: attempts === null ? "알 수 없음" : `${fmt(attempts)}회`, known: attempts !== null }),
      Object.freeze({ id: "tokens" as const, label: "토큰", value: tokens.value, known: tokens.known }),
      Object.freeze({ id: "cost" as const, label: "비용", value: "알 수 없음 (단가 근거 없음)", known: false }),
      Object.freeze({ id: "baseline" as const, label: "무호출 대비 결과", value: "비교 기록 없음", known: false }),
    ]),
    note: AI_USAGE_NOTE,
  });
}
