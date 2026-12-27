/**
 * The pill under the dot sphere of 지금 (owner choice "가", 2026-12-27). Pure: counts in, words and shape out. It grows only when a real server
 * count rose while the app was watching; the first value seen, a lost value and a restarted counter are a new starting point, never an event.
 * It names no condition values: the server does not send them.
 */
import type { PaperOrderReasonCategory } from "./paperOrderReason";
import type { StageNode } from "./stageLineModel";

export interface PillCounts { readonly decision: number | null; readonly order: number | null; readonly fill: number | null }
export type PillEventKind = "DECISION" | "ORDER" | "FILL";
export interface PillEvent { readonly kind: PillEventKind; readonly title: string; readonly detail: string | null; readonly at: number }
export interface PillShape { readonly width: number; readonly height: number; readonly radius: number }

export const PILL_MS: Readonly<Record<PillEventKind, number>> = Object.freeze({ DECISION: 4_500, ORDER: 5_000, FILL: 6_500 });
/** Decisions can come with every price; the pill speaks about them at most this often. Orders and fills are always shown. */
export const DECISION_GAP_MS = 60_000;
/** The tallest shape; the row always keeps this room so nothing below it moves. */
export const PILL_ROW_HEIGHT = 80;
const RANK: Readonly<Record<PillEventKind, number>> = Object.freeze({ DECISION: 0, ORDER: 1, FILL: 2 });

/** Short words for the last outcome the server reported. The full reason stays in its own row below. */
const OUTCOME: Readonly<Record<PaperOrderReasonCategory, string | null>> = Object.freeze({
  FILLED: "최근 결과: 체결", WAITING: "최근 결과: 기다림", RISK_BLOCKED: "최근 결과: 위험 검사에서 멈춤", EXECUTION_BLOCKED: "최근 결과: 주문하지 않음",
  INSUFFICIENT_EVIDENCE: "최근 결과: 근거가 부족해 주문하지 않음", UNKNOWN: null,
});

const count = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);
const rise = (before: number | null, after: number | null): number => (count(before) != null && count(after) != null && after! > before! ? after! - before! : 0);
const n = (v: number): string => v.toLocaleString("ko-KR");
const titleOf = (word: string, by: number, total: number): string => (by === 1 ? `${n(total)}번째 ${word}` : `${word} ${n(by)}번 늘어 ${n(total)}번`);

export function pillEvent(before: PillCounts, after: PillCounts, category: PaperOrderReasonCategory | null, at: number, lastDecisionAt: number | null): PillEvent | null {
  const fill = rise(before.fill, after.fill), order = rise(before.order, after.order), decision = rise(before.decision, after.decision);
  if (fill > 0) return Object.freeze({ kind: "FILL", title: titleOf("모의 체결", fill, after.fill!), detail: "실제 돈은 쓰지 않아요", at });
  if (order > 0) return Object.freeze({ kind: "ORDER", title: titleOf("모의 주문", order, after.order!), detail: "체결을 기다려요", at });
  if (decision > 0 && (lastDecisionAt == null || at - lastDecisionAt >= DECISION_GAP_MS)) return Object.freeze({ kind: "DECISION", title: titleOf("판단", decision, after.decision!), detail: category == null ? null : OUTCOME[category], at });
  return null;
}

/** A shown event stays until its time is over, unless a more important one arrives. */
export function nextPill(shown: PillEvent | null, next: PillEvent | null, now: number): PillEvent | null {
  const alive = shown != null && now - shown.at < PILL_MS[shown.kind] ? shown : null;
  if (next == null) return alive;
  return alive == null || RANK[next.kind] >= RANK[alive.kind] ? next : alive;
}

/** The resting text: the server's counts. An unknown count is "—" and is read aloud as 알 수 없음, never 0. */
export function pillRest(nodes: readonly StageNode[]): { readonly text: string; readonly spoken: string } {
  const shown = nodes.filter((node) => node.key !== "market");
  if (shown.length === 0 || shown.every((node) => node.state === "unknown")) return Object.freeze({ text: "아직 받은 값이 없어요", spoken: "판단, 주문, 체결을 알 수 없음" });
  return Object.freeze({ text: shown.map((node) => `${node.label} ${node.value}`).join(" · "), spoken: shown.map((node) => `${node.label} ${node.spoken}`).join(", ") });
}

export function pillShape(kind: PillEventKind | null, available: number): PillShape {
  // Before the first layout the width is unknown; a narrow phone is assumed so the pill does not grow out of nothing.
  const room = (available > 0 ? available : 320) - 40;
  const [width, height, radius] = kind == null ? [270, 46, 23] : kind === "DECISION" ? [300, 68, 25] : kind === "ORDER" ? [320, 72, 23] : [room, 78, 20];
  return Object.freeze({ width: Math.min(width, room), height, radius });
}
