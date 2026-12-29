/**
 * Alpha Lab five-step dot track (owner 2026-12-21, spec §0.1): 가설 · 데이터 · 실험 · 검증 · 통과.
 * The server reports only a hypothesis state and the last recorded verdict code, never a step. So the position is inferred, and only as far as
 * the record proves it: a recorded verdict means the earlier steps ran; a claimed pass is NOT a pass until it is checked, so the last step
 * stays empty. A retired hypothesis has no known position and draws no filled step.
 */
export const LAB_STEPS = Object.freeze(["가설", "데이터", "실험", "검증", "통과"] as const);

export type LabRingTone = "PROGRESS" | "SHORT_DATA" | "FAILED" | "NONE";

export interface LabTrack {
  /** Index of the current step 0..4, or null when the position is unknown. */
  readonly current: number | null;
  /** Steps before `current` are filled dots. */
  readonly filledBefore: number;
  readonly ring: LabRingTone;
  /** One short plain line for screen readers and the row. */
  readonly label: string;
}

export function buildLabTrack(state: string, lastVerdictCode: string | null): LabTrack {
  if (state === "RETIRED") return Object.freeze({ current: null, filledBefore: 0, ring: "NONE", label: "종료된 가설 · 단계 알 수 없음" });
  if (state === "REGISTERED") return Object.freeze({ current: 0, filledBefore: 0, ring: "PROGRESS", label: "가설 단계" });
  const failed = state === "CLAIMED_FAIL" || state === "CLAIMED_FAIL_EARLY" || lastVerdictCode === "CLAIMED_FAIL" || lastVerdictCode === "CLAIMED_FAIL_EARLY";
  const short = lastVerdictCode === "CLAIMED_NOT_INFORMATIVE" || lastVerdictCode === "CLAIMED_NO_INFORMATION_YET";
  const ring: LabRingTone = failed ? "FAILED" : short ? "SHORT_DATA" : "PROGRESS";
  const label = failed ? "검증 단계 · 기각 주장 (확인 전)" : short ? "검증 단계 · 데이터 부족" : state === "CLAIMED_PASS" ? "검증 단계 · 통과 주장 (확인 전)" : "검증 단계";
  return Object.freeze({ current: 3, filledBefore: 3, ring, label });
}

/**
 * When a hypothesis is looked at next, in KST days. A day that has gone by without a recorded result is said as such: "다음 확인일" with a past date
 * reads as if the study were on its way while nothing was recorded. A date that is not a real day is unknown.
 */
export function nextLookText(nextLookDate: string | null | undefined, lastVerdictCode: string | null | undefined, nowMs: number): Readonly<{ text: string; overdue: boolean }> {
  if (nextLookDate == null) return Object.freeze({ text: "다음 확인일 · 예정 없음", overdue: false });
  const day = /^\d{4}-\d{2}-\d{2}$/.test(nextLookDate) ? Date.parse(`${nextLookDate}T00:00:00Z`) : Number.NaN;
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== nextLookDate || !Number.isFinite(nowMs)) return Object.freeze({ text: "다음 확인일 · 알 수 없음", overdue: false });
  const today = new Date(nowMs + 9 * 3_600_000).toISOString().slice(0, 10);
  if (nextLookDate >= today) return Object.freeze({ text: `다음 확인일 · ${nextLookDate}`, overdue: false });
  return Object.freeze({ text: lastVerdictCode == null ? `확인일 지남 · ${nextLookDate} · 결과를 받지 못했어요` : `지난 확인일 · ${nextLookDate}`, overdue: lastVerdictCode == null });
}
