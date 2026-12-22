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
