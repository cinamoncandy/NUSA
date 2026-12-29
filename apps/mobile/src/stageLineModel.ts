/**
 * Pure model for the 지금 stage line (구체B, docs/NUSA_MOBILE_UIUX_V12_SPHERE_B.md §8): the big "들어온 시세" number and a four-dot line
 * 시세 → 판단 → 주문 → 체결. Every count is the server's own count since it started; nothing is invented. An unknown count stays unknown
 * ("—"), never 0. A stage is passed when its count is above zero; the first stage after a passed one that is still at zero is where the
 * flow stopped. Presentation only.
 */
export type StageState = "passed" | "stopped" | "waiting" | "unknown";
export interface Stage { readonly key: "market" | "decision" | "order" | "fill"; readonly label: string; readonly value: string; readonly state: StageState }
/** One column of the seven step flow of the final design (V13 §0.1 C): 시세 · 기회 · 판단 · 위험 · 주문 · 체결 · 학습. */
export interface FlowStep { readonly key: Stage["key"] | "chance" | "risk" | "learning"; readonly label: string; readonly value: string; readonly state: StageState }
export interface StageLine {
  /** The seven columns shown on the line. 기회, 위험 and 학습 have no server count here yet, so they stay unknown ("—") and never take part in where the flow stopped. */
  readonly flow: readonly FlowStep[];
  /** One state per flow column, for the seven thin bars of the final design (V13 §0.1 C). */
  readonly bars: readonly StageState[];
  /** The one sentence under the bars: the passed stages, then where it stopped. All null when nothing is known. */
  readonly sentence: { readonly passed: string | null; readonly stopped: string | null; readonly done: boolean } | null;
  /** Index in `flow` the lit part of the line runs to (the stopped column, else the last passed one), or -1. */
  readonly litFlow: number;
  /** "39,396" or null when the server did not send a count. */
  readonly marketCount: string | null;
  readonly stages: readonly Stage[];
  /** Index of the last passed stage (-1 when none); the lit part of the line runs to it. */
  readonly reached: number;
  /** One short sentence about where the flow is, or null when nothing is known. */
  readonly note: string | null;
}

const count = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);
const fmt = (n: number): string => n.toLocaleString("en-US");

export function buildStageLine(input: { readonly eventCount?: unknown; readonly decisionCount?: unknown; readonly orderCount?: unknown; readonly fillCount?: unknown; /** Whether the last price is recent, by the server's own times; null or absent when the server does not say. */ readonly marketRecent?: boolean | null }): StageLine {
  const values = [count(input.eventCount), count(input.decisionCount), count(input.orderCount), count(input.fillCount)];
  const keys = ["market", "decision", "order", "fill"] as const;
  const labels = ["시세", "판단", "주문", "체결"];
  let reached = -1;
  let stopped = false;
  const stages = values.map((v, i): Stage => {
    let state: StageState;
    if (v == null) state = "unknown";
    else if (v > 0 && !stopped) { state = "passed"; reached = i; }
    else if (v > 0) state = "passed";
    else if (!stopped && (i === 0 || values[i - 1] != null && values[i - 1]! > 0)) { state = "stopped"; stopped = true; }
    else state = "waiting";
    const value = v == null ? "—" : i === 0 && v > 0 ? (input.marketRecent == null ? fmt(v) : input.marketRecent ? "받는 중" : "멈춤") : state === "stopped" ? `${fmt(v)} · 막힘` : fmt(v);
    return { key: keys[i]!, label: labels[i]!, value, state };
  });
  const stop = stages.find((s) => s.state === "stopped");
  const note = values.every((v) => v == null) ? null
    : stop == null ? (reached === 3 ? "시세부터 체결까지 이어졌어요." : null)
    : stop.key === "market" ? "아직 시세가 들어오지 않았어요."
    : `${stop.label}이 아직 없어서 다음 단계도 아직이에요.`;
  const unknownStep = (key: "chance" | "risk" | "learning", label: string): FlowStep => ({ key, label, value: "—", state: "unknown" });
  const flow: readonly FlowStep[] = [stages[0]!, unknownStep("chance", "기회"), stages[1]!, unknownStep("risk", "위험"), stages[2]!, stages[3]!, unknownStep("learning", "학습")];
  const stoppedFlow = flow.findIndex((s) => s.state === "stopped");
  const litFlow = stoppedFlow >= 0 ? stoppedFlow : flow.reduce((last, s, i) => (s.state === "passed" ? i : last), -1);
  const passedLabels = flow.filter((f) => f.state === "passed").map((f) => f.label);
  const stoppedLabel = flow.find((f) => f.state === "stopped")?.label ?? null;
  const sentence = values.every((v) => v == null) ? null
    : stoppedLabel == null ? (reached === 3 ? { passed: null, stopped: null, done: true } : null)
    : { passed: passedLabels.length === 0 ? null : passedLabels.join(" → "), stopped: stoppedLabel, done: false };
  return { flow, bars: flow.map((f) => f.state), sentence, litFlow, marketCount: values[0] == null ? null : fmt(values[0]!), stages, reached, note };
}

/** "48,325" -> ["48,", "325"]; a number with no thousands group, or an unknown one, is not split. */
export function splitTwoTone(text: string | null): readonly [string, string | null] {
  if (text == null) return ["—", null];
  const i = text.lastIndexOf(",");
  return i < 0 ? [text, null] : [text.slice(0, i + 1), text.slice(i + 1)];
}

export interface StageNode { readonly key: Stage["key"]; readonly label: string; readonly value: string; readonly spoken: string; readonly state: StageState }

/** The stages as short marks for 지금. The number is the server's; an unknown count is "—" and is read aloud as 알 수 없음, never 0. */
export function stageNodes(stages: readonly Stage[]): readonly StageNode[] {
  return stages.map((stage) => {
    const value = stage.value.replace(/ · 막힘$/, "");
    return Object.freeze({ key: stage.key, label: stage.label, value, spoken: stage.state === "unknown" ? "알 수 없음" : value, state: stage.state });
  });
}

/** The stages count since the server started, which is not the same as "today" in the loss limit detail; said next to them whenever a count is shown. */
export const STAGE_PERIOD_TEXT = "서버 시작 후 누계";
export function stagePeriod(stages: readonly Stage[]): string | null {
  return stages.some((stage) => stage.state !== "unknown") ? STAGE_PERIOD_TEXT : null;
}
