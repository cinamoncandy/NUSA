/** Display-only relative time for the server-owned Risk evaluation timestamp. */
export function formatRiskEvaluationAge(evaluatedAt: unknown, now = Date.now()): string {
  if (typeof evaluatedAt !== "number" || !Number.isSafeInteger(evaluatedAt) || evaluatedAt < 0 || !Number.isSafeInteger(now) || now < 0) {
    return "알 수 없음";
  }
  const ageMs = now - evaluatedAt;
  if (ageMs < 0) return "알 수 없음";
  if (ageMs < 60_000) return "방금 전 기준";
  if (ageMs < 3_600_000) return `${Math.floor(ageMs / 60_000)}분 전 기준`;
  if (ageMs < 86_400_000) return `${Math.floor(ageMs / 3_600_000)}시간 전 기준`;
  return `${Math.floor(ageMs / 86_400_000)}일 전 기준`;
}
