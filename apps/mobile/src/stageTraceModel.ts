import type { BrokenStageId } from "./firstBrokenStageModel";

/** The four stages a PAPER trade passes, in order. */
export const TRACE_STAGES: readonly { readonly id: BrokenStageId; readonly label: string }[] = Object.freeze([
  { id: "MARKET", label: "시세" },
  { id: "DECISION", label: "판단" },
  { id: "ORDER", label: "주문" },
  { id: "FILL", label: "체결" },
]);

/** Gap between one stage lighting and the next, in ms: the stages light in order and the trace stops at the broken one. */
export const STAGE_STEP_MS = 90;
/** Resting brightness of a label by state; AHEAD stages stay faint, so a lit trace never claims a stage passed. */
export function traceLabelOpacity(state: "PASSED" | "BROKEN" | "AHEAD"): number { return state === "AHEAD" ? 0.4 : 1; }

export type TraceState = "PASSED" | "BROKEN" | "AHEAD";
export interface TraceStep { readonly id: BrokenStageId; readonly label: string; readonly state: TraceState }

/**
 * The stage trace on "지금": stages before the first broken one are drawn as passed, the broken one is lit, the rest wait.
 * Only a real first-broken stage draws a trace; without one (no data, or nothing contradicts the heartbeat) it returns null
 * and the screen shows nothing, so it never claims a stage passed.
 */
export function buildStageTrace(broken: BrokenStageId | null | undefined): readonly TraceStep[] | null {
  const at = TRACE_STAGES.findIndex((s) => s.id === broken);
  if (at < 0) return null;
  return TRACE_STAGES.map((s, i) => ({ id: s.id, label: s.label, state: i < at ? "PASSED" : i === at ? "BROKEN" : "AHEAD" }));
}

/** "02 / 04": which of the four stages is broken, for the mono corner of the card. */
export function stageTraceIndex(broken: BrokenStageId | null | undefined): string | null {
  const at = TRACE_STAGES.findIndex((s) => s.id === broken);
  return at < 0 ? null : `0${at + 1} / 0${TRACE_STAGES.length}`;
}

/**
 * The status chip on "지금". It says PAPER in every state and is lit only when the island itself is live: a fresh, unblocked snapshot
 * whose phase is running (not halted, not dimmed) and that carries today's decision count.
 */
export function nowStatusChip(input: { readonly stale: boolean; readonly blocked: boolean; readonly hasHeartbeat: boolean; readonly halted: boolean; readonly dim: boolean; readonly hasDecisionCount: boolean; readonly collectOnly?: boolean }): { readonly text: string; readonly live: boolean } {
  if (input.stale) return { text: "PAPER · 지난 값", live: false };
  if (input.blocked || !input.hasHeartbeat) return { text: "PAPER · 연결 대기", live: false };
  if (input.halted) return { text: "PAPER · 멈춤", live: false };
  if (input.collectOnly === true && !input.dim) return { text: "PAPER · 수집 전용", live: false };
  if (input.dim || !input.hasDecisionCount) return { text: "PAPER · 확인 중", live: false };
  return { text: "PAPER · 모의 운영", live: true };
}

export interface AiChip { readonly text: string; readonly live: boolean }

/** 실거래: LIVE has no authority (liveAuthority=NONE), so the chip is always grey and says it is locked; it never reads as open. */
export function liveScreenChip(): AiChip {
  return { text: "LIVE · 잠김", live: false };
}

/** 선물: lit only while the server reports PAPER futures running and still entering; sample data, "not started" and "resting" are grey. */
export function futuresScreenChip(started: boolean, preview: boolean, resting = false): AiChip {
  if (preview) return { text: "FUTURES · 예시", live: false };
  if (!started) return { text: "FUTURES · 시작 전", live: false };
  return resting ? { text: "FUTURES · 쉬는 중", live: false } : { text: "FUTURES · 모의 운영", live: true };
}

/** 모의, 학습, 더보기: these screens carry no live signal of their own, so their chip names the screen and stays grey. */
export function plainScreenChip(name: "PAPER" | "LEARN" | "MORE"): AiChip {
  return { text: name === "PAPER" ? "PAPER · 모의 증거" : name === "LEARN" ? "LAB · PAPER 연계" : "NUSA · 더보기", live: false };
}
