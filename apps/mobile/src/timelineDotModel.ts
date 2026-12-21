import type { TimelineEvent } from "./recordsTimelineModel";

/**
 * 기록 timeline dot colour (owner 2026-12-21: events joined by a vertical line, dot colours keep their meaning). Names only; the view maps
 * them to design tokens. Colour carries the event's own tone and kind, never a server value of its own.
 */
export type TimelineDot = "NOW" | "FILL" | "ATTENTION" | "MUTED" | "PLAIN";

export function timelineDot(event: Pick<TimelineEvent, "tone" | "kind">): TimelineDot {
  if (event.tone === "NOW") return "NOW";
  if (event.tone === "ATTENTION" || event.kind === "LOSS_LIMIT") return "ATTENTION";
  if (event.tone === "MUTED") return "MUTED";
  if (event.kind === "FILL") return "FILL";
  return "PLAIN";
}

/** Where the connector runs through a row: the first row starts at its dot, the last ends at its dot, a lone row has no line. */
export function timelineLine(index: number, count: number): { readonly above: boolean; readonly below: boolean } {
  return { above: index > 0, below: index < count - 1 };
}
