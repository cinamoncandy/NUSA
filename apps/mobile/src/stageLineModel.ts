/**
 * Pure model for the 지금 stage line (구체B, docs/NUSA_MOBILE_UIUX_V12_SPHERE_B.md §8): the big "들어온 시세" number and a four-dot line
 * 시세 → 판단 → 주문 → 체결. Every count is the server's own count since it started; nothing is invented. An unknown count stays unknown
 * ("—"), never 0. A stage is passed when its count is above zero; the first stage after a passed one that is still at zero is where the
 * flow stopped. Presentation only.
 */
export type StageState = "passed" | "stopped" | "waiting" | "unknown";
export interface Stage { readonly key: "market" | "decision" | "order" | "fill"; readonly label: string; readonly value: string; readonly state: StageState }
export interface StageLine {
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

export function buildStageLine(input: { readonly eventCount?: unknown; readonly decisionCount?: unknown; readonly orderCount?: unknown; readonly fillCount?: unknown }): StageLine {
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
    const value = v == null ? "—" : i === 0 && v > 0 ? "받는 중" : state === "stopped" ? `${fmt(v)} · 막힘` : fmt(v);
    return { key: keys[i]!, label: labels[i]!, value, state };
  });
  const stop = stages.find((s) => s.state === "stopped");
  const note = values.every((v) => v == null) ? null
    : stop == null ? (reached === 3 ? "시세부터 체결까지 이어졌어요." : null)
    : stop.key === "market" ? "아직 시세가 들어오지 않았어요."
    : `${stop.label}이 아직 없어서 다음 단계도 아직이에요.`;
  return { marketCount: values[0] == null ? null : fmt(values[0]!), stages, reached, note };
}

/** "48,325" -> ["48,", "325"]; a number with no thousands group, or an unknown one, is not split. */
export function splitTwoTone(text: string | null): readonly [string, string | null] {
  if (text == null) return ["—", null];
  const i = text.lastIndexOf(",");
  return i < 0 ? [text, null] : [text.slice(0, i + 1), text.slice(i + 1)];
}
