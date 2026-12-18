/**
 * Improvement cases for the 학습 screen: what was found, why, what changed, what the measurement showed, and whether someone other than the author has
 * verified it. Presentation only. The cases come from the repository's registry (a generated copy), never from the server, so they are not live data and
 * are labelled as a record. An independent verification that is not PASSED is always shown as waiting, never as done. Anything malformed shows nothing.
 */
export type IndependentState = "PENDING" | "PASSED" | "FAILED";
export interface ImprovementCaseCard {
  readonly id: string;
  readonly title: string;
  /** Six plain lines in order: 발견 · 원인 · 가설 · 수정 · 결과 · 다음. */
  readonly lines: readonly { readonly label: string; readonly text: string }[];
  readonly state: IndependentState;
  readonly stateLabel: string;
  readonly tone: "NORMAL" | "ATTENTION";
}

const STAGES: readonly (readonly [string, string])[] = [
  ["finding", "발견"], ["cause", "원인"], ["hypothesis", "가설"], ["change", "수정"], ["result", "결과"], ["followUp", "다음"],
];
const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.length >= 4 && v.length <= max ? v : null);

const STATE_LABEL: Record<IndependentState, string> = {
  PENDING: "작성자 확인만 끝남 · 독립 검증 대기",
  PASSED: "독립 검증 통과",
  FAILED: "독립 검증 실패 · 다시 고치는 중",
};

export function buildImprovementCases(raw: unknown): readonly ImprovementCaseCard[] {
  if (!Array.isArray(raw)) return [];
  const cards: ImprovementCaseCard[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== "object") continue;
    const c = item as Record<string, unknown>;
    const stages = c.stages as Record<string, unknown> | null | undefined;
    const id = text(c.id, 80); const title = text(c.title, 80);
    if (id == null || title == null || stages == null || typeof stages !== "object") continue;
    const lines = STAGES.map(([key, label]) => ({ label, text: text(stages[key], 200) }));
    if (lines.some((l) => l.text == null)) continue;
    const state = c.independentVerification === "PASSED" ? "PASSED" : c.independentVerification === "FAILED" ? "FAILED" : "PENDING";
    // PASSED is only believed when the registry names a different author and verifier and a review reference.
    const authoredBy = typeof c.authoredBy === "string" ? c.authoredBy.trim().toLowerCase() : "";
    const verifiedBy = typeof c.verifiedBy === "string" ? c.verifiedBy.trim().toLowerCase() : "";
    const verificationRef = typeof c.verificationRef === "string" ? c.verificationRef.trim() : "";
    const independentlyVerified = authoredBy.length >= 3 && verifiedBy.length >= 3 && authoredBy !== verifiedBy && verificationRef.length >= 3;
    const believed: IndependentState = state === "PASSED" && !independentlyVerified ? "PENDING" : state;
    cards.push({ id, title, lines: lines.map((l) => ({ label: l.label, text: l.text as string })), state: believed, stateLabel: STATE_LABEL[believed], tone: believed === "PASSED" ? "NORMAL" : "ATTENTION" });
  }
  return cards;
}
