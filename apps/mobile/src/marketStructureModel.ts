import type { MarketStructureSnapshot } from "../../../packages/contracts/src/marketStructure";
import type { MarketStructureLoadResult } from "./marketStructureClient";

/** Pure model for the grain sphere (구체C). It draws only what the server observed or estimated; unknown stays unknown. */
export type MarketStructureLayout = "SPHERE" | "MARKET_TIME" | "TIME" | "MARKET" | "SIZE";
export const MARKET_STRUCTURE_LAYOUTS: readonly MarketStructureLayout[] = Object.freeze(["SPHERE", "MARKET_TIME", "TIME", "MARKET", "SIZE"]);
/** Same limits as sphere B: at most 6 simultaneous price reactions. */
export const MARKET_STRUCTURE_MAX_REACTIONS = 6;

export interface MarketStructureGrainView {
  /** Stable across refreshes: market id plus the absolute start time of its minute (or the trade time bucket). */
  readonly key: string;
  readonly marketId: string;
  readonly marketIndex: number;
  readonly minuteStartMs: number;
  readonly size: 1 | 2 | 3 | 4 | 5;
  readonly side: "ASK" | "BID" | null;
  /** Unit-sphere position, stable per key. */
  readonly sphere: { readonly x: number; readonly y: number; readonly z: number };
  /** Normalized 0..1 positions for each flat layout. */
  readonly positions: Readonly<Record<Exclude<MarketStructureLayout, "SPHERE">, { readonly x: number; readonly y: number }>>;
}

export type MarketStructureViewState =
  | { readonly kind: "UNKNOWN"; readonly reason: string }
  | {
      readonly kind: "READY";
      readonly stale: boolean;
      readonly partial: boolean;
      readonly estimate: boolean;
      readonly marketIds: readonly string[];
      readonly grains: readonly MarketStructureGrainView[];
    };

function hash32(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 15; h = Math.imul(h, 2246822507); h ^= h >>> 13; h = Math.imul(h, 3266489909); h ^= h >>> 16;
  return h >>> 0;
}

function unit(seed: number): number { return (seed >>> 0) / 4294967296; }

export function marketStructureViewState(result: MarketStructureLoadResult | null, nowMs: number): MarketStructureViewState {
  if (result == null) return Object.freeze({ kind: "UNKNOWN", reason: "불러오는 중입니다." });
  if (result.status !== "READY") return Object.freeze({ kind: "UNKNOWN", reason: result.reason });
  const snapshot = result.snapshot;
  const age = nowMs - snapshot.asOfMs;
  // The server marks STALE after 3 minutes; the phone also applies it so an old cached snapshot is never shown as live.
  const stale = snapshot.status === "STALE" || age >= 180_000;
  return Object.freeze({
    kind: "READY",
    stale,
    partial: snapshot.status === "PARTIAL",
    estimate: snapshot.basis === "TICKER_DELTA_ESTIMATE",
    marketIds: Object.freeze(snapshot.markets.map((m) => m.id)),
    grains: buildGrains(snapshot),
  });
}

function buildGrains(snapshot: MarketStructureSnapshot): readonly MarketStructureGrainView[] {
  const marketCount = Math.max(1, snapshot.markets.length);
  const first = snapshot.minutes[0]?.t ?? snapshot.asOfMs - snapshot.windowMinutes * 60_000;
  const windowMs = snapshot.windowMinutes * 60_000;
  // Grains of the same bucket stack within it, so identical keys never share one spot.
  const seen = new Map<string, number>();
  // Oldest first, so a newly arrived trade never renumbers the older grains of its minute (that would look like new grains).
  const rows = [...snapshot.grains].reverse().map((grain) => {
    const market = snapshot.markets[grain.m];
    const minuteStartMs = Math.floor((snapshot.asOfMs - grain.agoMs) / 60_000) * 60_000;
    const bucket = `${market?.id ?? "?"}:${minuteStartMs}`;
    const ordinal = seen.get(bucket) ?? 0;
    seen.set(bucket, ordinal + 1);
    const key = `${bucket}:${ordinal}`;
    return { grain, market, minuteStartMs, key, bucket, ordinal };
  });
  rows.reverse();
  const perMinute = new Map<number, number>();
  const perMarket = new Map<number, number>();
  const perSize = new Map<number, number>();
  return Object.freeze(rows.map((row) => {
    const h = hash32(row.key);
    const z = unit(h) * 2 - 1;
    const theta = unit(Math.imul(h, 2654435761)) * Math.PI * 2;
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    const t = Math.min(1, Math.max(0, (row.minuteStartMs - first) / Math.max(1, windowMs)));
    const stack = (map: Map<number, number>, k: number): number => { const n = map.get(k) ?? 0; map.set(k, n + 1); return n; };
    const jitter = unit(Math.imul(h, 40503)) * 0.6 + 0.2;
    const timeN = stack(perMinute, row.minuteStartMs);
    const marketN = stack(perMarket, row.grain.m);
    const sizeN = stack(perSize, row.grain.v);
    const view: MarketStructureGrainView = {
      key: row.key,
      marketId: row.market?.id ?? "",
      marketIndex: row.grain.m,
      minuteStartMs: row.minuteStartMs,
      size: row.grain.v,
      side: row.grain.side,
      sphere: Object.freeze({ x: r * Math.cos(theta), y: z, z: r * Math.sin(theta) }),
      positions: Object.freeze({
        MARKET_TIME: Object.freeze({ x: t, y: (row.grain.m + jitter) / marketCount }),
        TIME: Object.freeze({ x: t, y: Math.min(1, (timeN % 24) / 24 + 0.02) }),
        MARKET: Object.freeze({ x: (row.grain.m + jitter) / marketCount, y: Math.min(1, (marketN % 60) / 60 + 0.02) }),
        SIZE: Object.freeze({ x: (row.grain.v - 1 + jitter) / 5, y: Math.min(1, (sizeN % 60) / 60 + 0.02) }),
      }),
    };
    return Object.freeze(view);
  }));
}

/**
 * Grains present now that were not in the previous snapshot are "new". Only the newest few react,
 * so a long outage or the first load never causes a burst of reactions.
 */
export function newMarketStructureGrainKeys(previous: MarketStructureViewState | null, next: MarketStructureViewState): readonly string[] {
  if (previous == null || previous.kind !== "READY" || next.kind !== "READY" || next.stale) return Object.freeze([]);
  const known = new Set(previous.grains.map((g) => g.key));
  return Object.freeze(
    next.grains
      .filter((g) => !known.has(g.key))
      .sort((a, b) => b.minuteStartMs - a.minuteStartMs || (a.key < b.key ? -1 : 1))
      .slice(0, MARKET_STRUCTURE_MAX_REACTIONS)
      .map((g) => g.key),
  );
}
