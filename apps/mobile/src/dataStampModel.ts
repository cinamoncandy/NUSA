import { formatServerAgo } from "./stageDetailModel";

/**
 * Display-only provenance stamp under the home screen: when the server produced the numbers on screen. It is the snapshot's own
 * generation time (already validated as fresh by the contract), shown as an age; a missing or future time gives nothing, so the
 * plain footnote stays. It adds no data and no authority.
 */
export interface DataStamp { readonly label: string; readonly age: string; readonly note: string }

export function buildDataStamp(generatedAt: unknown, now: number): DataStamp | null {
  if (typeof generatedAt !== "number" || !Number.isFinite(generatedAt) || generatedAt <= 0 || !Number.isFinite(now)) return null;
  const age = now - generatedAt;
  if (age < 0) return null;
  return Object.freeze({ label: "SNAPSHOT", age: formatServerAgo(age), note: "서버 집계 · 서버가 시작된 뒤부터 센 값" });
}
