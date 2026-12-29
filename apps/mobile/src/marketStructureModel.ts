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
/** What the minute line adds up: every KRW market, or only the few markets of the list (a server without the market wide reading). */
export type MarketStructureScope = { readonly kind: "ALL" } | { readonly kind: "LISTED"; readonly count: number };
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
      readonly scope: MarketStructureScope;
      readonly windowMinutes: number;
      /** Large markets the server leaves out of the list, so the screen never lets them look small. */
      readonly leftOut: readonly string[];
      readonly top: readonly MarketStructureTopRow[];
      /** Signal candidates (CIO BUY on a fresh ticker, cost NOT checked), or null when the server does not report them. */
      readonly signals: { readonly evaluated: number; readonly candidates: number; readonly top: string | null } | null;
      /** Market wide reading of all KRW markets (WO D), or null when the server does not report it. */
      readonly overview: MarketStructureOverviewView | null;
      /** Stable keys of the grains (one per market and minute, or per trade) present in this snapshot. */
      readonly grainKeys: readonly string[];
    };

export interface MarketStructureOverviewView {
  readonly marketCount: number;
  /** 0..1 or null. */
  readonly top10Share: number | null;
  /** Median of the known minute totals in KRW, or null when no minute total is known. */
  readonly medianMinuteKrw: number | null;
  /** The busiest known minute (start ms and its total), or null. */
  readonly busiest: { readonly t: number; readonly valueKrw: number } | null;
  /** Total of the newest minute whose total is known, or null. */
  readonly latestMinuteKrw: number | null;
  /** Start (ms) of that minute when it is not one of the two newest ones, so the screen names the time instead of saying "최근"; else null. */
  readonly latestMinuteOldAt: number | null;
}

function buildOverview(snapshot: MarketStructureSnapshot): MarketStructureOverviewView | null {
  const overview = snapshot.overview;
  if (overview == null) return null;
  const known: { t: number; v: number }[] = [];
  overview.minuteTotalsKrw.forEach((v, i) => { const minute = snapshot.minutes[i]; if (v !== null && minute !== undefined) known.push({ t: minute.t, v }); });
  const sorted = known.map((k) => k.v).sort((a, b) => a - b);
  const median = sorted.length === 0 ? null : sorted.length % 2 === 1 ? sorted[(sorted.length - 1) / 2]! : (sorted[sorted.length / 2 - 1]! + sorted[sorted.length / 2]!) / 2;
  const busiest = known.length === 0 ? null : known.reduce((best, k) => (k.v > best.v ? k : best));
  const latest = known[known.length - 1] ?? null, newest = snapshot.minutes[snapshot.minutes.length - 1]?.t ?? null;
  const oldAt = latest != null && newest != null && newest - latest.t > 60_000 ? latest.t : null;
  return Object.freeze({ marketCount: overview.marketCount, top10Share: overview.top10Share, medianMinuteKrw: median, busiest: busiest === null ? null : Object.freeze({ t: busiest.t, valueKrw: busiest.v }), latestMinuteKrw: latest?.v ?? null, latestMinuteOldAt: oldAt });
}

export interface MarketStructureNowStat {
  readonly label: string;
  /** Short caveat shown beside the label ("추정 · 공개 시세", "오래됨"). */
  readonly tag: string;
  /** The number part ("18.9"), or "알 수 없음". */
  readonly value: string;
  /** The unit ("억원"), or null when the value is unknown. */
  readonly unit: string | null;
  readonly unknown: boolean;
}
/**
 * The big number of the final design: the market wide traded value of the newest minute whose total the server knows (an estimate from the
 * public ticker). Unknown when the server sends no market wide reading or no minute is known; never 0 for an unknown minute.
 */
export function marketStructureNowStat(state: MarketStructureViewState): MarketStructureNowStat {
  const label = "최근 1분 전체 거래대금";
  const unknownStat = Object.freeze({ label, tag: "공개 시세", value: "알 수 없음", unit: null, unknown: true });
  if (state.kind !== "READY" || state.overview == null) return unknownStat;
  const latest = state.overview.latestMinuteKrw;
  const text = formatKrwShort(latest);
  if (text == null) return unknownStat;
  const match = /^([\d.,]+)(.+)$/.exec(text);
  if (match == null) return unknownStat;
  const at = state.overview.latestMinuteOldAt;
  return Object.freeze({ label: at == null ? label : `${kstMinute(at)}의 1분 전체 거래대금`, tag: state.stale ? "오래됨 · 추정" : state.estimate ? "추정 · 공개 시세" : "공개 시세", value: match[1]!, unit: match[2]!, unknown: false });
}

export interface MarketStructureOverviewCell { readonly id: "count" | "median" | "busiest" | "top10"; readonly label: string; readonly value: string }
const KST_OFFSET_MS = 9 * 3_600_000;
const kstMinute = (ms: number): string => new Date(ms + KST_OFFSET_MS).toISOString().slice(11, 16);
/**
 * The four number cells of the final design. Every value comes from the server's market wide reading; a missing one reads "알 수 없음", never 0.
 * Null when the server sends no market wide reading at all (the option is off or the server is older), so the cells stay out instead of being empty.
 */
export function marketStructureOverviewCells(state: MarketStructureViewState): readonly MarketStructureOverviewCell[] | null {
  if (state.kind !== "READY" || state.overview == null) return null;
  const o = state.overview, unknown = "알 수 없음";
  const hhmm = o.busiest == null ? null : kstMinute(o.busiest.t);
  return Object.freeze([
    Object.freeze({ id: "count" as const, label: "공개 시세 종목", value: o.marketCount > 0 ? `${o.marketCount}개` : unknown }),
    Object.freeze({ id: "median" as const, label: "분당 거래대금 중앙값", value: formatKrwShort(o.medianMinuteKrw) ?? unknown }),
    Object.freeze({ id: "busiest" as const, label: "가장 바쁜 시각", value: hhmm ?? unknown }),
    Object.freeze({ id: "top10" as const, label: "상위 10개 비중", value: o.top10Share == null ? unknown : `${Math.round(o.top10Share * 100)}%` }),
  ]);
}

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
    scope: Object.freeze(snapshot.overview == null ? { kind: "LISTED" as const, count: snapshot.markets.length } : { kind: "ALL" as const }),
    windowMinutes: snapshot.windowMinutes,
    leftOut: Object.freeze(snapshot.markets.length === 0 ? [] : ["BTC", "ETH"].filter((coin) => !snapshot.markets.some((m) => m.id === `KRW-${coin}`))),
    top: buildTop(snapshot),
    signals: snapshot.signals == null ? null : Object.freeze({ evaluated: snapshot.signals.evaluated, candidates: snapshot.signals.candidates, top: snapshot.signals.top }),
    overview: buildOverview(snapshot),
    grainKeys: buildGrainKeys(snapshot),
  });
}

function buildSeries(snapshot: MarketStructureSnapshot): readonly MarketStructureSeriesPoint[] {
  // The line stands beside market wide numbers (median, busiest minute), so it shows the same market wide minutes whenever the server sends them.
  const totals = snapshot.overview?.minuteTotalsKrw;
  if (totals != null) return Object.freeze(snapshot.minutes.map((minute, i) => Object.freeze({ t: minute.t, valueKrw: totals[i] ?? null })));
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
  if (valueKrw > 0 && valueKrw < 1e4) return "1만원 미만";
  const man = Math.round(valueKrw / 1e4);
  return man >= 1e4 ? "1.0억원" : `${man.toLocaleString("ko-KR")}만원`;
}

export interface MarketStructureChart {
  /** Runs of consecutive known minutes as plot points. An unknown minute ends a run, so the line is never drawn through a gap. */
  readonly runs: readonly (readonly { readonly x: number; readonly y: number }[])[];
  readonly maxKrw: number;
  readonly baselineY: number;
  /** x of the newest minute, for the "now" marker; null when there are no minutes or the newest minute is unknown. */
  readonly nowX: number | null;
  /** y of the newest minute; null exactly when nowX is null. An unknown newest minute gets no marker, so the marker never shows an older value as "now". */
  readonly nowY: number | null;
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
  const newest = series[n - 1];
  const newestKnown = n > 0 && newest != null && newest.valueKrw != null;
  const lastRun = runs[runs.length - 1];
  const lastPoint = newestKnown && lastRun != null ? lastRun[lastRun.length - 1] : undefined;
  return Object.freeze({
    runs: Object.freeze(runs.map((run) => Object.freeze(run))),
    maxKrw,
    baselineY,
    nowX: lastPoint == null ? null : lastPoint.x,
    nowY: lastPoint == null ? null : lastPoint.y,
  });
}

type ReadyState = Extract<MarketStructureViewState, { readonly kind: "READY" }>;

/** The caveat lines under the panel. Shared by the screen and the screen reader label, so a reader never hears less than a sighted user sees. */
export function marketStructureNotes(state: ReadyState): readonly string[] {
  const notes: string[] = [];
  if (state.estimate) notes.push("분당 값은 하루 누적 거래대금의 차이로 계산한 추정이에요");
  if (state.partial) notes.push("일부 구간은 아직 기록이 없어요");
  if (state.stale) notes.push(`마지막 갱신이 3분을 넘었어요 (${kstMinute(state.asOfMs)} 값)`);
  if (state.top.length > 0) notes.push("비중은 위에 보이는 종목끼리의 비율이에요");
  return Object.freeze(notes);
}

/** Which markets the line adds up. */
export const marketStructureChartTitle = (state: ReadyState): string => (state.scope.kind === "ALL" ? "분당 전체 거래대금" : `${state.scope.count}개 종목 분당 거래대금`);
/** How far back the numbers go, from the server's own window. */
export const marketStructureWindowText = (state: ReadyState): string => (state.windowMinutes % 60 === 0 ? `최근 ${state.windowMinutes / 60}시간` : `최근 ${state.windowMinutes}분`);
/** What the list leaves out. The server drops BTC and ETH from it, and a reader would otherwise take them for small markets. */
export const marketStructureLeftOutText = (state: ReadyState): string => `${[...state.leftOut, "스테이블코인"].join("·")} 제외`;

/** A failed refresh keeps the last values for a while; they turn stale by their own time and say so. After that the reason is shown. */
export const MARKET_STRUCTURE_KEEP_MS = 30 * 60_000;
export function keepLastMarketStructure(last: MarketStructureLoadResult | null, next: MarketStructureLoadResult, nowMs: number): MarketStructureLoadResult {
  return next.status === "UNAVAILABLE" && last?.status === "READY" && nowMs - last.snapshot.asOfMs < MARKET_STRUCTURE_KEEP_MS ? last : next;
}

/** What the chart axis says. No known minute at all is "unknown", never "최대 0" (which would claim a real zero). */
export function marketStructureAxisText(chart: MarketStructureChart | null, state: ReadyState): string {
  if (chart == null) return "";
  if (chart.runs.length === 0) return "분당 값이 아직 없어요 (알 수 없음, 0이 아니에요)";
  return `최대 ${formatKrwShort(chart.maxKrw) ?? "알 수 없음"}${chart.nowX == null ? " · 가장 최근 분은 아직 알 수 없어요" : state.stale ? ` · 오른쪽 끝은 ${kstMinute(state.asOfMs)}` : " · 오른쪽 끝이 지금"}`;
}

/** The text shown when the top list is empty: collecting (partial snapshot) is not the same as no trades. */
export function marketStructureEmptyTopText(state: ReadyState): string {
  return state.partial ? "아직 집계 중이라 종목별 값이 없어요 (0이 아니라 알 수 없음)" : "아직 거래가 기록된 종목이 없어요.";
}

/** One accessibility label for the whole panel: chart, top list with values and shares, the signal line and every caveat. */
export function marketStructureAccessibilityLabel(state: ReadyState, chart: MarketStructureChart | null): string {
  const parts: string[] = [`시장 구조, ${state.estimate ? "추정, 공개 시세" : "공개 시세"}`];
  if (chart != null) parts.push(chart.runs.length === 0 ? "분당 거래대금은 아직 알 수 없음" : `${marketStructureChartTitle(state)} 선 그래프, ${marketStructureWindowText(state)}, ${marketStructureAxisText(chart, state)}`);
  if (state.top.length > 0) parts.push(marketStructureLeftOutText(state));
  parts.push(state.top.length === 0
    ? marketStructureEmptyTopText(state)
    : `상위 종목 ${state.top.map((r, i) => `${i + 1}위 ${r.id.replace(/^KRW-/, "")} ${formatKrwShort(r.valueKrw) ?? "알 수 없음"} 비중 ${(r.share * 100).toFixed(1)}퍼센트`).join(", ")}`);
  const signal = signalCandidatesLine(state.signals);
  if (signal != null) parts.push(signal);
  parts.push(...marketStructureNotes(state));
  return parts.join(". ");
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
