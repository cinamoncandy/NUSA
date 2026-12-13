import type { BrokenStageId } from "./firstBrokenStageModel";
import { buildStageTrace, type TraceState } from "./stageTraceModel";

/**
 * Display-only detail rows for the "막힌 곳" card: for each stage, the server counter the card's verdict was drawn from.
 * Every value comes from the heartbeat fields the app already receives; a missing or malformed field reads "알 수 없음",
 * never 0. Times use the server's clock (heartbeat minus event), so the phone clock cannot make a feed look stale.
 */
export interface StageDetailInput {
  readonly lastHeartbeatAt?: unknown;
  readonly lastMarketEventAt?: unknown;
  readonly eventCount?: unknown;
  readonly decisionCount?: unknown;
  readonly buySignalCount?: unknown;
  readonly buyBlockedCount?: unknown;
  readonly paperOrderCount?: unknown;
  readonly paperFillCount?: unknown;
}
export interface StageDetailRow { readonly id: BrokenStageId; readonly label: string; readonly state: TraceState; readonly value: string; readonly note: string | null }

export const STAGE_DETAIL_SOURCE_NOTE = "서버 집계 · 서버가 시작된 뒤부터 센 값이에요";
const UNKNOWN = "알 수 없음";
const count = (value: unknown): number | null => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null);
const time = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);
const n = (value: number): string => value.toLocaleString("ko-KR");

export function formatServerAgo(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return UNKNOWN;
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}초 전`;
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86_400) return `${Math.floor(s / 3600)}시간 전`;
  return `${Math.floor(s / 86_400)}일 전`;
}

export function buildStageDetail(broken: BrokenStageId, input: StageDetailInput | null | undefined): readonly StageDetailRow[] | null {
  const trace = buildStageTrace(broken);
  if (trace == null || input == null) return null;
  const state = (id: BrokenStageId): TraceState => trace.find((step) => step.id === id)?.state ?? "AHEAD";
  const heartbeat = time(input.lastHeartbeatAt);
  const market = input.lastMarketEventAt === null ? null : time(input.lastMarketEventAt);
  const events = count(input.eventCount);
  const decisions = count(input.decisionCount);
  const buys = count(input.buySignalCount);
  const blocked = count(input.buyBlockedCount);
  const orders = count(input.paperOrderCount);
  const fills = count(input.paperFillCount);
  const marketValue = input.lastMarketEventAt === null ? "아직 시세 없음" : market == null || heartbeat == null ? UNKNOWN : `마지막 시세 ${formatServerAgo(heartbeat - market)}`;
  return Object.freeze([
    Object.freeze({ id: "MARKET" as const, label: "시세", state: state("MARKET"), value: marketValue, note: events == null ? null : `이벤트 ${n(events)}개` }),
    Object.freeze({ id: "DECISION" as const, label: "판단", state: state("DECISION"), value: decisions == null ? UNKNOWN : `${n(decisions)}건`, note: buys == null ? null : `매수 신호 ${n(buys)}건` }),
    Object.freeze({ id: "ORDER" as const, label: "주문", state: state("ORDER"), value: orders == null ? UNKNOWN : `${n(orders)}건`, note: blocked == null || blocked === 0 ? null : `주문 전에 막힌 신호 ${n(blocked)}건` }),
    Object.freeze({ id: "FILL" as const, label: "체결", state: state("FILL"), value: fills == null ? UNKNOWN : `${n(fills)}건`, note: null }),
  ]);
}
