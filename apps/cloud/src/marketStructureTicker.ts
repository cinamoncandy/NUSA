import {
  MARKET_STRUCTURE_MINUTE_MS,
  type MarketStructureGrain,
  type MarketStructureOverview,
  type MarketStructureSignals,
  type MarketStructureSnapshot,
} from "../../../packages/contracts/src/marketStructure";
import { evaluateSignalCandidates } from "./marketStructureSignals";
import type { EventLoopWorkTracker } from "./eventLoopStallMonitor";
import { MARKET_STRUCTURE_WINDOW_MINUTES, marketStructureMinuteSize } from "../../../packages/contracts/src/marketStructureBuilder";

/** Screen-only display set: top 5 by 24h traded value, fixed once per Korean day. It never touches research or trading markets. */
export const MARKET_STRUCTURE_DISPLAY_COUNT = 5;
export const MARKET_STRUCTURE_EXCLUDED_MARKETS: ReadonlySet<string> = new Set([
  "KRW-BTC", "KRW-ETH", "KRW-USDT", "KRW-USDS", "KRW-USDC", "KRW-DAI", "KRW-TUSD",
]);
/** A delta is only attributed when the two samples are close; a missed fetch leaves its minutes unknown, never zero. */
export const MARKET_STRUCTURE_MAX_SAMPLE_GAP_MS = 150_000;
/** Stablecoins are left out of the top 10 share (owner, 2026-12-21); BTC and ETH stay in. */
const STABLECOIN_MARKETS: ReadonlySet<string> = new Set(["KRW-USDT", "KRW-USDS", "KRW-USDC", "KRW-DAI", "KRW-TUSD"]);
/** A minute total is only known when at least this share of the readable markets contributed a delta to it. */
const MIN_TOTAL_CONTRIBUTION = 0.5;
const MIN_SAMPLES_TO_SELECT = 50;
const KST_OFFSET_MS = 9 * 3_600_000;
const DAY_MS = 86_400_000;
const MARKET_PATTERN = /^KRW-[A-Z0-9]{1,15}$/;

export interface MarketStructureTickerSample {
  readonly market: string;
  /** Accumulated traded value since the exchange's UTC day start, in KRW. */
  readonly accTradePrice: number;
  /** Rolling 24h traded value in KRW. */
  readonly accTradePrice24h: number;
  readonly tradeTimestampMs: number | null;
}

interface Last { acc: number; atMs: number; tradeTimestampMs: number | null }

/** Memory-only. Everything here is derived from the public ticker: minute values are ESTIMATES from accumulated-value deltas. */
export class MarketStructureTickerStore {
  private readonly last = new Map<string, Last>();
  private readonly minutes = new Map<string, Map<number, number>>();
  /** Market wide: per minute the summed delta of every market and how many markets contributed (an unfinished minute is never a total). */
  private readonly totals = new Map<number, { sum: number; contributors: number; readable: number }>();
  private overviewBase: { readonly marketCount: number; readonly top10Share: number | null } | undefined;
  private display: { readonly ids: readonly string[]; readonly day: number } | undefined;
  private lastIngestAtMs: number | undefined;
  private signals: MarketStructureSignals | undefined;

  static koreanDay(nowMs: number): number { return Math.floor((nowMs + KST_OFFSET_MS) / DAY_MS); }

  ingest(samples: readonly MarketStructureTickerSample[], nowMs: number): void {
    const minuteStart = Math.floor(nowMs / MARKET_STRUCTURE_MINUTE_MS) * MARKET_STRUCTURE_MINUTE_MS;
    const valid = samples.filter((s) => MARKET_PATTERN.test(s.market) && Number.isFinite(s.accTradePrice) && s.accTradePrice >= 0 && Number.isFinite(s.accTradePrice24h) && s.accTradePrice24h >= 0);
    let contributors = 0, deltaSum = 0;
    for (const sample of valid) {
      const previous = this.last.get(sample.market);
      const gap = previous === undefined ? undefined : nowMs - previous.atMs;
      // A drop in the accumulated value is the exchange's day reset: that interval stays unknown.
      if (previous !== undefined && gap !== undefined && gap > 0 && gap <= MARKET_STRUCTURE_MAX_SAMPLE_GAP_MS && sample.accTradePrice >= previous.acc) {
        const byMinute = this.minutes.get(sample.market) ?? new Map<number, number>();
        byMinute.set(minuteStart, (byMinute.get(minuteStart) ?? 0) + (sample.accTradePrice - previous.acc));
        this.minutes.set(sample.market, byMinute);
        contributors += 1;
        deltaSum += sample.accTradePrice - previous.acc;
      }
      this.last.set(sample.market, { acc: sample.accTradePrice, atMs: nowMs, tradeTimestampMs: sample.tradeTimestampMs !== null && Number.isFinite(sample.tradeTimestampMs) ? sample.tradeTimestampMs : null });
    }
    if (valid.length > 0) {
      const total = this.totals.get(minuteStart) ?? { sum: 0, contributors: 0, readable: 0 };
      total.sum += deltaSum;
      total.contributors = Math.max(total.contributors, contributors);
      total.readable = Math.max(total.readable, valid.length);
      this.totals.set(minuteStart, total);
      const real = valid.filter((s) => !STABLECOIN_MARKETS.has(s.market));
      const all24h = real.reduce((sum, s) => sum + s.accTradePrice24h, 0);
      const top10 = [...real].sort((a, b) => b.accTradePrice24h - a.accTradePrice24h).slice(0, 10).reduce((sum, s) => sum + s.accTradePrice24h, 0);
      this.overviewBase = Object.freeze({ marketCount: Math.min(valid.length, 400), top10Share: real.length >= 10 && all24h > 0 ? Math.min(1, top10 / all24h) : null });
    }
    const oldest = minuteStart - (MARKET_STRUCTURE_WINDOW_MINUTES + 10) * MARKET_STRUCTURE_MINUTE_MS;
    for (const t of this.totals.keys()) if (t < oldest) this.totals.delete(t);
    for (const byMinute of this.minutes.values()) for (const t of byMinute.keys()) if (t < oldest) byMinute.delete(t);
    const day = MarketStructureTickerStore.koreanDay(nowMs);
    if (valid.length >= MIN_SAMPLES_TO_SELECT && (this.display === undefined || this.display.day !== day)) {
      const ids = valid
        .filter((s) => !MARKET_STRUCTURE_EXCLUDED_MARKETS.has(s.market))
        .sort((a, b) => b.accTradePrice24h - a.accTradePrice24h || (a.market < b.market ? -1 : 1))
        .slice(0, MARKET_STRUCTURE_DISPLAY_COUNT)
        .map((s) => s.market);
      if (ids.length === MARKET_STRUCTURE_DISPLAY_COUNT) this.display = Object.freeze({ ids: Object.freeze(ids), day });
    }
    if (valid.length > 0) this.lastIngestAtMs = nowMs;
  }

  /** Signal candidates of the latest successful fetch; null clears them (e.g. the rule could not run). */
  setSignals(signals: MarketStructureSignals | null): void { this.signals = signals ?? undefined; }

  displayMarkets(): readonly string[] { return this.display?.ids ?? []; }
  asOfMs(): number | undefined { return this.lastIngestAtMs; }

  private overview(first: number, windowMinutes: number): MarketStructureOverview | undefined {
    if (this.overviewBase === undefined) return undefined;
    const minuteTotalsKrw = Array.from({ length: windowMinutes }, (_, i): number | null => {
      const total = this.totals.get(first + i * MARKET_STRUCTURE_MINUTE_MS);
      if (total === undefined || total.contributors < 1 || total.contributors < total.readable * MIN_TOTAL_CONTRIBUTION) return null;
      return total.sum;
    });
    return { basis: "TICKER_ALL_KRW_ESTIMATE", marketCount: this.overviewBase.marketCount, top10Share: this.overviewBase.top10Share, minuteTotalsKrw };
  }

  /** null until a display set exists and at least one fetch succeeded. */
  snapshot(): MarketStructureSnapshot | null {
    const asOfMs = this.lastIngestAtMs;
    if (this.display === undefined || asOfMs === undefined) return null;
    const windowMinutes = MARKET_STRUCTURE_WINDOW_MINUTES;
    const current = Math.floor(asOfMs / MARKET_STRUCTURE_MINUTE_MS) * MARKET_STRUCTURE_MINUTE_MS;
    const first = current - (windowMinutes - 1) * MARKET_STRUCTURE_MINUTE_MS;
    const ids = this.display.ids;
    const valueAt = (id: string, t: number): number | null => this.minutes.get(id)?.get(t) ?? null;
    const minutes = Array.from({ length: windowMinutes }, (_, i) => {
      const t = first + i * MARKET_STRUCTURE_MINUTE_MS;
      return { t, counts: ids.map(() => null), valuesKrw: ids.map((id) => valueAt(id, t)) };
    });
    const markets = ids.map((id, index) => ({
      id,
      rank: index + 1,
      tradeCount: null,
      valueKrw: minutes.reduce((sum, minute) => sum + (minute.valuesKrw[index] ?? 0), 0),
      lastTradeAtMs: this.last.get(id)?.tradeTimestampMs ?? null,
    }));
    const overview = this.overview(first, windowMinutes);
    const grains: MarketStructureGrain[] = [];
    ids.forEach((_, index) => {
      for (const minute of minutes) {
        const value = minute.valuesKrw[index];
        if (value !== null && value !== undefined && value > 0) grains.push({ m: index, agoMs: Math.max(0, asOfMs - minute.t), v: marketStructureMinuteSize(value), side: null });
      }
    });
    grains.sort((a, b) => a.agoMs - b.agoMs || a.m - b.m);
    const complete = minutes.every((minute) => minute.valuesKrw.every((value) => value !== null));
    return { schemaVersion: 1, asOfMs, windowMinutes, status: complete ? "OK" : "PARTIAL", basis: "TICKER_DELTA_ESTIMATE", markets, minutes, grains, ...(this.signals === undefined ? {} : { signals: this.signals }), ...(overview === undefined ? {} : { overview }) };
  }
}

export type MarketStructureFetch = (url: string, init: { method: "GET"; redirect: "error"; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export const MARKET_STRUCTURE_TICKER_URL = "https://api.upbit.com/v1/ticker/all?quote_currencies=KRW";
const FETCH_TIMEOUT_MS = 10_000;
const RATE_LIMIT_BACKOFF_MS = 3 * 60_000;

/** Fixed codes only: the diagnostics never carry a message, path or response text. */
export const MARKET_STRUCTURE_REFRESH_CODES = Object.freeze(["NONE", "HTTP_ERROR", "RATE_LIMITED", "BAD_PAYLOAD", "NETWORK", "BACKING_OFF"] as const);
export type MarketStructureRefreshCode = (typeof MARKET_STRUCTURE_REFRESH_CODES)[number];

export interface MarketStructureRefresherDiagnostics {
  readonly okCount: number;
  readonly failCount: number;
  readonly lastDurationMs: number | null;
  readonly lastErrorCode: MarketStructureRefreshCode;
}

/** Read-only liveness view of the refresher: counts, one fixed code, one duration and the time of the last good fetch. */
export interface MarketStructureRefreshLiveness extends MarketStructureRefresherDiagnostics {
  readonly lastSuccessAt: number | null;
}

/** One public GET per interval, never overlapping. Failures keep the previous snapshot and fixed codes only (no paths or messages). */
export class MarketStructureRefresher {
  private timer: ReturnType<typeof setInterval> | undefined;
  private inFlight = false;
  private backoffUntilMs = 0;
  private ok = 0;
  private fail = 0;
  private duration: number | null = null;
  private code: MarketStructureRefreshCode = "NONE";

  constructor(
    private readonly store: MarketStructureTickerStore,
    private readonly fetchImpl: MarketStructureFetch = (url, init) => fetch(url, init) as ReturnType<MarketStructureFetch>,
    private readonly now: () => number = Date.now,
    private readonly intervalMs = 60_000,
    /** Optional: labels the synchronous part of each refresh so a stall it causes is named, not UNATTRIBUTED. */
    private readonly workTracker?: EventLoopWorkTracker,
  ) {}

  start(): void {
    if (this.timer !== undefined) return;
    void this.tick();
    this.timer = setInterval(() => { void this.tick(); }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void { if (this.timer !== undefined) { clearInterval(this.timer); this.timer = undefined; } }

  diagnostics(): MarketStructureRefresherDiagnostics {
    return { okCount: this.ok, failCount: this.fail, lastDurationMs: this.duration, lastErrorCode: this.code };
  }

  async tick(): Promise<void> {
    const startedAt = this.now();
    if (this.inFlight) return;
    if (startedAt < this.backoffUntilMs) { this.code = "BACKING_OFF"; return; }
    this.inFlight = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await this.fetchImpl(MARKET_STRUCTURE_TICKER_URL, { method: "GET", redirect: "error", signal: controller.signal });
      if (response.status === 429) { this.backoffUntilMs = startedAt + RATE_LIMIT_BACKOFF_MS; this.fail += 1; this.code = "RATE_LIMITED"; return; }
      if (!response.ok) { this.fail += 1; this.code = "HTTP_ERROR"; return; }
      const payload = await response.json();
      if (!Array.isArray(payload)) { this.fail += 1; this.code = "BAD_PAYLOAD"; return; }
      const ingest = (): boolean => {
        const samples: MarketStructureTickerSample[] = [];
        for (const row of payload as unknown[]) {
          if (row === null || typeof row !== "object") continue;
          const r = row as Record<string, unknown>;
          if (typeof r.market !== "string" || typeof r.acc_trade_price !== "number" || typeof r.acc_trade_price_24h !== "number") continue;
          samples.push({ market: r.market, accTradePrice: r.acc_trade_price, accTradePrice24h: r.acc_trade_price_24h, tradeTimestampMs: typeof r.trade_timestamp === "number" ? r.trade_timestamp : null });
        }
        if (samples.length === 0) return false;
        this.store.ingest(samples, startedAt);
        this.store.setSignals(evaluateSignalCandidates(payload, startedAt));
        return true;
      };
      const accepted = this.workTracker === undefined ? ingest() : this.workTracker.withSynchronousWork("MARKET_STRUCTURE_INGEST", ingest);
      if (!accepted) { this.fail += 1; this.code = "BAD_PAYLOAD"; return; }
      this.ok += 1;
      this.code = "NONE";
    } catch {
      this.fail += 1;
      this.code = "NETWORK";
    } finally {
      clearTimeout(timeout);
      this.duration = Math.max(0, Math.round(this.now() - startedAt));
      this.inFlight = false;
    }
  }
}
