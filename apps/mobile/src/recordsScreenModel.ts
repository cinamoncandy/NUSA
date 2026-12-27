import type { MoreDestination } from "./navigationContract";

/**
 * "기록" (Records) tab for the calm redesign: the former More menu, regrouped records-first.
 * Every More destination appears exactly once; LIVE never appears here.
 */
export interface RecordsEntry { readonly destination: MoreDestination; readonly title: string; readonly hint: string }
export interface RecordsGroup { readonly title: string; readonly items: readonly RecordsEntry[] }

const e = (destination: MoreDestination, title: string, hint: string): RecordsEntry => Object.freeze({ destination, title, hint });

/** These four screens open without content today, so the list says so instead of promising it. Put the real hint back when the screen has data. */
const NOT_READY = "준비 중 · 아직 볼 내용이 없어요";

export const RECORDS_GROUPS: readonly RecordsGroup[] = Object.freeze([
  Object.freeze({ title: "일어난 일", items: Object.freeze([
    e("OrderHistory", "주문 기록", "주문과 체결, 수수료"),
    e("PaperEvidence", "판단 기록", "왜 사고, 팔고, 기다렸는지"),
    e("Performance", "성과", "수익과 손실, 시작 대비"),
    e("Portfolio", "자산", "현금과 보유 코인"),
  ]) }),
  Object.freeze({ title: "판단 규칙", items: Object.freeze([
    e("Strategies", "전략", NOT_READY),
    e("Risk", "위험 한도", NOT_READY),
  ]) }),
  Object.freeze({ title: "앱", items: Object.freeze([
    e("Notifications", "알림", "받은 알림"),
    e("SystemStatus", "서버 상태", NOT_READY),
    e("Settings", "설정", "연결과 앱 설정"),
    e("Help", "도움말", NOT_READY),
  ]) }),
]);

export function recordsDestinations(): readonly MoreDestination[] {
  return RECORDS_GROUPS.flatMap((group) => group.items.map((item) => item.destination));
}

/**
 * Display-only count for a record tile, from the live heartbeat's own counters (counted since the server started, which the text says).
 * Only the order and decision tiles have a counter; every other tile, a stale snapshot (heartbeat null) and a missing or malformed
 * counter show nothing, never a 0 that was not reported.
 */
export function recordsTileCount(destination: MoreDestination, heartbeat: unknown): string | null {
  if (heartbeat == null || typeof heartbeat !== "object") return null;
  const source = heartbeat as { readonly paperOrderCount?: unknown; readonly decisionCount?: unknown };
  const value = destination === "OrderHistory" ? source.paperOrderCount : destination === "PaperEvidence" ? source.decisionCount : undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return null;
  return `${value.toLocaleString("ko-KR")}건`;
}
