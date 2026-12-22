import type { MarketStructureSnapshot } from "../../../packages/contracts/src/marketStructure";
import type { MarketStructureLoadResult } from "./marketStructureClient";

/**
 * Pure model for the "지금" home (구체B plus a per-minute value chart and a top-markets list). It shows only what the server observed or
 * estimated; unknown stays unknown (null), it is never drawn as zero. It reads no clock of its own: the caller passes the current time.
 */
/** Same limit as sphere B: at most 6 simultaneous price reactions. */
export const MARKET_STRUCTURE_MAX_REACTIONS = 6;
/** The top list shows at most this many markets. */
export const MARKET_STRUCTURE_TOP_COUNT = 6;
/** Stablecoins carry little information about the market, so the top list and its shares leave them out (owner, 2026-12-21). */
export const MARKET_STRUCTURE_STABLECOINS: ReadonlySet<string> = new Set(["KRW-USDT", "KRW-USDS", "KRW-USDC", "KRW-DAI", "KRW-TUSD"]);
export const MARKET_STRUCTURE_STALE_MS = 180_000;

export interface MarketStructureSeriesPoint {
  readonly t: number;
  /** Sum over markets of the minute's value in KRW, or null when no market has a known value for that minute. */
  readonly valueKrw: number | null;
}
export interface MarketStructureTopRow {
  readonly id: string;
  readonly valueKrw: number;
  /** 0..1 of the listed (non-stablecoin) markets' total in the window. */
  readonly share: number;
}

export type MarketStructureViewState =
  | { readonly kind: "UNKNOWN"; readonly reason: string }
  | {
      readonly kind: "READY";
      readonly asOfMs: number;
      readonly stale: boolean;
      readonly partial: boolean;
      /** True when minute values are estimates from accumulated-value deltas, so the screen must say "추정". */
      readonly estimate: boolean;
      readonly series: readonly MarketStructureSeriesPoint[];
      readonly top: readonly MarketStructureTopRow[];
      /** Signal candidates (CIO BUY on a fresh ticker, cost NOT checked), or null when the server does not report them. */
      readonly signals: { readonly evaluated: number; readonly candidates: number; readonly top: string | null } | null;
      /** Stable keys of the grains (one per market and minute, or per trade) present in this snapshot. */
      readonly grainKeys: readonly string[];
    };

export function marketStructureViewState(result: MarketStructureLoadResult | null, nowMs: number): MarketStructureViewState {
  if (result == null) return Object.freeze({ kind: "UNKNOWN", reason: "불러오는 중입니다." });
  if (result.status !== "READY") return Object.freeze({ kind: "UNKNOWN", reason: result.reason });
  const snapshot = result.snapshot;
  // The server marks STALE after 3 minutes; the phone also applies it so an old cached snapshot is never shown as live.
  const stale = snapshot.status === "STALE" || nowMs - snapshot.asOfMs >= MARKET_STRUCTURE_STALE_MS;
  return Object.freeze({
    kind: "READY",
    asOfMs: snapshot.asOfMs,
    stale,
    partial: snapshot.status === "PARTIAL",
    estimate: snapshot.basis === "TICKER_DELTA_ESTIMATE",
    series: buildSeries(snapshot),
    top: buildTop(snapshot),
    signals: snapshot.signals == null ? null : Object.freeze({ evaluated: snapshot.signals.evaluated, candidates: snapshot.signals.candidates, top: snapshot.signals.top }),
    grainKeys: buildGrainKeys(snapshot),
  });
}

function buildSeries(snapshot: MarketStructureSnapshot): readonly MarketStructureSeriesPoint[] {
  return Object.freeze(snapshot.minutes.map((minute) => {
    let sum = 0;
    let known = false;
    for (const value of minute.valuesKrw) if (value !== null) { sum += value; known = true; }
    return Object.freeze({ t: minute.t, valueKrw: known ? sum : null });
  }));
}

function buildTop(snapshot: MarketStructureSnapshot): readonly MarketStructureTopRow[] {
  const eligible = snapshot.markets.filter((m) => !MARKET_STRUCTURE_STABLECOINS.has(m.id) && m.valueKrw > 0);
  const total = eligible.reduce((sum, m) => sum + m.valueKrw, 0);
  if (total <= 0) return Object.freeze([]);
  return Object.freeze(
    [...eligible]
      .sort((a, b) => b.valueKrw - a.valueKrw || (a.id < b.id ? -1 : 1))
      .slice(0, MARKET_STRUCTURE_TOP_COUNT)
      .map((m) => Object.freeze({ id: m.id, valueKrw: m.valueKrw, share: m.valueKrw / total })),
  );
}

function buildGrainKeys(snapshot: MarketStructureSnapshot): readonly string[] {
  // Oldest first within a bucket, so a newly arrived trade never renumbers the older grains of its minute (that would look like new grains).
  const seen = new Map<string, number>();
  const keys: string[] = new Array(snapshot.grains.length);
  for (let i = snapshot.grains.length - 1; i >= 0; i -= 1) {
    const grain = snapshot.grains[i]!;
    const market = snapshot.markets[grain.m];
    const minuteStartMs = Math.floor((snapshot.asOfMs - grain.agoMs) / 60_000) * 60_000;
    const bucket = `${market?.id ?? "?"}:${minuteStartMs}`;
    const ordinal = seen.get(bucket) ?? 0;
    seen.set(bucket, ordinal + 1);
    keys[i] = `${bucket}:${ordinal}`;
  }
  return Object.freeze(keys);
}

/**
 * Keys present now that were not in the previous snapshot are "new". Only the newest few react, so a long outage or the first load never
 * causes a burst of reactions. Keys end in the bucket ordinal; the minute inside the key orders them newest first.
 */
export function newMarketStructureReactionKeys(previous: MarketStructureViewState | null, next: MarketStructureViewState): readonly string[] {
  if (previous == null || previous.kind !== "READY" || next.kind !== "READY" || next.stale) return Object.freeze([]);
  const known = new Set(previous.grainKeys);
  const minuteOf = (key: string): number => Number(key.split(":")[1]);
  return Object.freeze(
    next.grainKeys
      .filter((key) => !known.has(key))
      .sort((a, b) => minuteOf(b) - minuteOf(a) || (a < b ? -1 : 1))
      .slice(0, MARKET_STRUCTURE_MAX_REACTIONS),
  );
}

/** KRW as a short Korean amount: 억원 from 100 million, otherwise 만원. Null for a value that is not a finite non-negative number. */
export function formatKrwShort(valueKrw: number | null): string | null {
  if (valueKrw == null || !Number.isFinite(valueKrw) || valueKrw < 0) return null;
  if (valueKrw >= 1e8) return `${(valueKrw / 1e8).toFixed(valueKrw >= 1e10 ? 0 : 1)}억원`;
  return `${Math.round(valueKrw / 1e4).toLocaleString("ko-KR")}만원`;
}

export interface MarketStructureChart {
  /** Runs of consecutive known minutes as plot points. An unknown minute ends a run, so the line is never drawn through a gap. */
  readonly runs: readonly (readonly { readonly x: number; readonly y: number }[])[];
  readonly maxKrw: number;
  readonly baselineY: number;
  /** x of the newest minute, for the "now" marker; null when there are no minutes. */
  readonly nowX: number | null;
}
/** Plots the minute series into a width x height box with `pad` pixels above and below. Pure; unknown minutes are gaps, not zeros. */
export function buildMarketStructureChart(series: readonly MarketStructureSeriesPoint[], width: number, height: number, pad = 6): MarketStructureChart {
  const n = series.length;
  const baselineY = Math.max(pad, height - pad);
  let maxKrw = 0;
  for (const point of series) if (point.valueKrw != null && point.valueKrw > maxKrw) maxKrw = point.valueKrw;
  const runs: { x: number; y: number }[][] = [];
  let current: { x: number; y: number }[] | null = null;
  series.forEach((point, index) => {
    if (point.valueKrw == null) { current = null; return; }
    const x = n <= 1 ? width / 2 : (index / (n - 1)) * width;
    const y = maxKrw <= 0 ? baselineY : baselineY - (point.valueKrw / maxKrw) * (baselineY - pad);
    if (current == null) { current = []; runs.push(current); }
    current.push({ x, y });
  });
  return Object.freeze({ runs: Object.freeze(runs.map((run) => Object.freeze(run))), maxKrw, baselineY, nowX: n === 0 ? null : n <= 1 ? width / 2 : width });
}

/**
 * One calm line for the signal candidates. It never says "기회" or "비용을 넘은": the server only counts markets the CIO rule rates BUY on one
 * public ticker reading, with no spread, slippage or fee check. Null when the server reports nothing.
 */
export function signalCandidatesLine(signals: { readonly evaluated: number; readonly candidates: number; readonly top: string | null } | null): string | null {
  if (signals == null) return null;
  if (signals.evaluated === 0) return "신호를 계산할 수 있는 종목이 아직 없어요";
  const top = signals.top == null ? "" : ` · 1순위 ${signals.top.replace(/^KRW-/, "")}`;
  return `신호 후보 ${signals.candidates}개 / ${signals.evaluated}종목 · 비용 검증 전${top}`;
}
