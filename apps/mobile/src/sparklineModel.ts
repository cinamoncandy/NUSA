/**
 * Mini trend lines (owner request 2026-12-08): the last 12 hours of decisions and PAPER orders under the "지금" numbers.
 * Presentation only. Built from the server's display-only decision trace (5-minute buckets since 09:00 KST). An hour the runtime did
 * not observe is null and drawn as "—", never zero. There is no hourly fill record, so the fill line is always unavailable.
 */
import { parseDecisionTrace, TERRAIN_BUCKET_MS, TERRAIN_BUCKETS } from "./decisionTerrainModel";

export const SPARK_HOURS = 12;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const PER_HOUR = HOUR_MS / TERRAIN_BUCKET_MS;

export interface Sparkline {
  /** Oldest first, SPARK_HOURS entries: hourly counts, or null where the server has no record for that hour. */
  readonly hours: readonly (number | null)[];
  /** Hours with a record. */
  readonly recorded: number;
  /** 0..1 bar heights (null stays null); the largest hour is 1. */
  readonly heights: readonly (number | null)[];
  /** Short note under the line, e.g. "기록 3시간치", or "기록 없음" when nothing is recorded (the view then draws no bars). */
  readonly note: string;
}
export interface SparklineSet { readonly decisions: Sparkline; readonly orders: Sparkline; readonly fills: Sparkline }

function build(hours: readonly (number | null)[]): Sparkline {
  const recorded = hours.filter((h) => h != null).length;
  const max = Math.max(1, ...hours.map((h) => h ?? 0));
  const heights = hours.map((h) => (h == null ? null : h / max));
  const note = recorded === 0 ? "기록 없음" : recorded >= SPARK_HOURS ? "최근 12시간" : `기록 ${recorded}시간치`;
  return Object.freeze({ hours: Object.freeze(hours.slice()), recorded, heights: Object.freeze(heights), note });
}

export function buildSparklines(input: { readonly trace: unknown; readonly now: number }): SparklineSet {
  const { now } = input;
  const windowStart = Math.floor(now / DAY_MS) * DAY_MS;
  const trace = parseDecisionTrace(input.trace);
  // A trace from another window describes a different day: draw nothing rather than misplace it.
  const usable = trace != null && trace.since >= windowStart && trace.since <= now ? trace : null;
  const decisions: (number | null)[] = [], orders: (number | null)[] = [], fills: (number | null)[] = [];
  const nowHourStart = Math.floor((now - windowStart) / HOUR_MS) * HOUR_MS + windowStart;
  for (let i = SPARK_HOURS - 1; i >= 0; i -= 1) {
    const start = nowHourStart - i * HOUR_MS;
    fills.push(null);
    if (usable == null || start < windowStart) { decisions.push(null); orders.push(null); continue; }
    let d = 0, o = 0, seen = 0;
    for (let j = 0; j < PER_HOUR; j += 1) {
      const b = Math.floor((start - windowStart) / TERRAIN_BUCKET_MS) + j;
      const bs = windowStart + b * TERRAIN_BUCKET_MS;
      if (b >= TERRAIN_BUCKETS || bs > now || bs + TERRAIN_BUCKET_MS <= usable.since) continue;
      d += usable.decisions[b]!; o += usable.orders[b]!; seen += 1;
    }
    decisions.push(seen === 0 ? null : d);
    orders.push(seen === 0 ? null : o);
  }
  return Object.freeze({ decisions: build(decisions), orders: build(orders), fills: build(fills) });
}

export type AmbientTone = "mint" | "amber" | "red" | "neutral";

/** Colour meaning of the top glow: healthy = mint, attention = amber, halted = red, unknown = neutral grey. */
export function ambientToneFor(fieldTone: string | null | undefined): AmbientTone {
  if (fieldTone === "green") return "mint";
  if (fieldTone === "amber") return "amber";
  if (fieldTone === "red") return "red";
  return "neutral";
}
