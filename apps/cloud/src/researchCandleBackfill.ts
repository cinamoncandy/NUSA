import type { ResearchCandleAbsence, StoredResearchCandle } from "../../../packages/storage/src/researchCandleStore";
import { createHash } from "node:crypto";
import type { EventLoopWorkTracker } from "./eventLoopStallMonitor";

/**
 * One-time history fill for the research candle store from Upbit's PUBLIC 1-minute candle endpoint (no
 * credentials, GET only). The research experiments need train + validation + holdout days of closed candles;
 * collecting them only from the live ticker takes that many real days.
 *
 * Safety properties (research evidence only: LIVE NONE, no orders, no capital/risk/execution change):
 * - It only ever writes candles OLDER than anything already stored, evaluated at the moment of each append, so
 *   it can never conflict with, replace or race the live collector (stored candles are immutable).
 * - Only fully closed minutes are accepted; every candle is validated; invalid ones are dropped and counted.
 * - Requests are sequential, spaced, time-bounded and page-bounded; a rate limit or any request error stops the
 *   attempt and reports it. It never retries in a tight loop.
 */
export const UPBIT_MINUTE_CANDLES_URL = "https://api.upbit.com/v1/candles/minutes/1";
export const BACKFILL_PAGE_SIZE = 200;
const MINUTE_MS = 60_000;
const REQUEST_TIMEOUT_MS = 10_000;
const MARKET = /^KRW-[A-Z0-9-]+$/;
const UTC_LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/;

export class BackfillRateLimitedError extends Error {
  public constructor() { super("upbit candle request was rate limited"); this.name = "BackfillRateLimitedError"; }
}

export interface ParsedCandles {
  readonly candles: readonly StoredResearchCandle[];
  readonly rejected: number;
  /** Start of the oldest candle in the page (ms), for the next page cursor; undefined when the page had none. */
  readonly oldestStartMs: number | undefined;
}

const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/** Parses one Upbit page (newest first). Never throws: malformed items are counted and skipped. */
export function parseUpbitMinuteCandles(raw: unknown, market: string): ParsedCandles {
  if (!Array.isArray(raw)) return Object.freeze({ candles: Object.freeze([]), rejected: 1, oldestStartMs: undefined });
  const candles: StoredResearchCandle[] = [];
  let rejected = 0;
  let oldest: number | undefined;
  for (const item of raw) {
    const o = (item ?? {}) as Record<string, unknown>;
    const match = typeof o.candle_date_time_utc === "string" ? UTC_LOCAL.exec(o.candle_date_time_utc) : null;
    const startMs = match == null ? NaN : Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6]));
    const open = o.opening_price;
    const high = o.high_price;
    const low = o.low_price;
    const close = o.trade_price;
    const volume = o.candle_acc_trade_volume;
    const hasVolume = volume !== undefined && volume !== null;
    if (o.market !== market || !Number.isSafeInteger(startMs) || startMs <= 0 || startMs % MINUTE_MS !== 0
      || !positive(open) || !positive(high) || !positive(low) || !positive(close)
      || (hasVolume && (typeof volume !== "number" || !Number.isFinite(volume) || volume < 0))
      || high < Math.max(open, close, low) || low > Math.min(open, close, high)) { rejected += 1; continue; }
    oldest = oldest === undefined ? startMs : Math.min(oldest, startMs);
    candles.push(Object.freeze({ closeTimeMs: startMs + MINUTE_MS, open, high, low, close, ...(hasVolume ? { volume } : {}) }));
  }
  candles.sort((a, b) => a.closeTimeMs - b.closeTimeMs);
  return Object.freeze({ candles: Object.freeze(candles), rejected, oldestStartMs: oldest });
}

export interface BackfillStore {
  earliestCloseTime(market: string, intervalMs: number): number | undefined;
  append(market: string, intervalMs: number, candles: readonly StoredResearchCandle[]): number;
  read?: (market: string, intervalMs: number, fromCloseTimeMs: number, toCloseTimeMs: number) => readonly StoredResearchCandle[];
  receiptGaps?: (market: string, intervalMs: number, fromCloseTimeMs: number, toCloseTimeMs: number, source: string, sourceFingerprint: string) => { readonly uncovered: number; readonly uncoveredWithoutVolume: number };
  hasMaterialCoverage?: (market: string, intervalMs: number, fromCloseTimeMs: number, toCloseTimeMs: number, source: string, sourceFingerprint: string) => boolean;
  /** Optional: still-bounded runs of closes the exchange itself showed as having no candle (see ResearchCandleAbsence). */
  listAbsence?: (market: string, intervalMs: number, fromCloseMs: number, toCloseMs: number) => readonly ResearchCandleAbsence[];
  latestCloseTime?: (market: string, intervalMs: number) => number | undefined;
  appendWithMaterial?: (market: string, intervalMs: number, candles: readonly StoredResearchCandle[], material: { readonly source: string; readonly sourceFingerprint: string; readonly evidenceFingerprintSha256: string; readonly missingBuckets: number; readonly incompleteBuckets: number; readonly rejectedObservations: number }) => number;
  /** Optional: record an exchange-confirmed absence run (both bounds must be stored; the store rejects otherwise). */
  recordAbsence?: (absence: { readonly market: string; readonly intervalMs: number; readonly firstAbsentCloseMs: number; readonly lastAbsentCloseMs: number; readonly beforeCloseMs: number; readonly afterCloseMs: number; readonly evidenceFingerprintSha256: string; readonly observedAt: string }) => boolean;
}

/** An INCOMPLETE result that no further request can change: every stored minute without an exchange receipt is a live-collected row that can never get one. */
export const LIVE_ROWS_NOT_SOURCE_VERIFIABLE = "LIVE_ROWS_NOT_SOURCE_VERIFIABLE";

export interface BackfillResult {
  readonly market: string;
  readonly status: "COMPLETE" | "INCOMPLETE" | "RATE_LIMITED" | "ERROR";
  readonly recorded: number;
  readonly rejected: number;
  readonly pages: number;
  readonly earliestCloseMs?: number;
  readonly errorCode?: string;
  /** Why the last full-window receipt proof failed (observation only; absent when no proof ran or it passed). */
  readonly receiptDetail?: string;
}

export interface BackfillInput {
  readonly market: string;
  /** How far back from now the history should reach. */
  readonly targetSpanMs: number;
  readonly nowMs: number;
  readonly store: BackfillStore;
  /** Returns the raw JSON page ending before `toIso` (UTC, no zone suffix); the newest page when undefined. */
  readonly fetchPage: (market: string, toIso: string | undefined) => Promise<unknown>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly pageDelayMs?: number;
  readonly maxPages?: number;
  /** Cooperative production yield after each bounded page write/verification step. */
  readonly yieldControl?: () => Promise<void>;
  /** Display-only timing around synchronous research-store reads. */
  readonly eventLoopWorkTracker?: EventLoopWorkTracker;
}

const iso = (ms: number): string => new Date(ms).toISOString().slice(0, 19);
const sha256 = (value: unknown): string => createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
export const UPBIT_CANDLE_SOURCE_FINGERPRINT = sha256("UPBIT_PUBLIC_CANDLES:minute:1:v1");

function recordPage(store: BackfillStore, market: string, raw: unknown, toIso: string | undefined, observedAt: string, candles: readonly StoredResearchCandle[], rejected: number, eventLoopWorkTracker?: EventLoopWorkTracker): number {
  if (candles.length === 0) return 0;
  const missingBuckets = candles.slice(1).reduce((sum, candle, index) => sum + Math.max(0, (candle.closeTimeMs - candles[index]!.closeTimeMs) / MINUTE_MS - 1), 0);
  const material = store.appendWithMaterial == null ? undefined : {
      source: "UPBIT_PUBLIC_CANDLES",
      sourceFingerprint: UPBIT_CANDLE_SOURCE_FINGERPRINT,
      evidenceFingerprintSha256: sha256({ endpoint: UPBIT_MINUTE_CANDLES_URL, market, count: BACKFILL_PAGE_SIZE, to: toIso ?? null, observedAt, response: raw }),
      missingBuckets,
      incompleteBuckets: 0,
      rejectedObservations: rejected,
    };
  const append = (): number => material === undefined
    ? store.append(market, MINUTE_MS, candles)
    : store.appendWithMaterial!(market, MINUTE_MS, candles, material);
  return eventLoopWorkTracker == null ? append() : eventLoopWorkTracker.withSynchronousWork("GAP_FILL_WRITE", append);
}

/** Pure: every minute close in [fromClose, toClose] is a stored candle or inside an absence run. One sweep over both lists, no per-minute search. */
export function everyMinuteAccountedFor(candles: readonly StoredResearchCandle[], absences: readonly Pick<ResearchCandleAbsence, "firstAbsentCloseMs" | "lastAbsentCloseMs">[], fromClose: number, toClose: number): boolean {
  const runs = [...absences].sort((a, b) => a.firstAbsentCloseMs - b.firstAbsentCloseMs);
  let candleIndex = 0; let runIndex = 0;
  for (let close = fromClose; close <= toClose; close += MINUTE_MS) {
    while (candleIndex < candles.length && candles[candleIndex]!.closeTimeMs < close) candleIndex += 1;
    if (candleIndex < candles.length && candles[candleIndex]!.closeTimeMs === close) continue;
    while (runIndex < runs.length && runs[runIndex]!.lastAbsentCloseMs < close) runIndex += 1;
    if (runIndex < runs.length && runs[runIndex]!.firstAbsentCloseMs <= close) continue;
    return false;
  }
  return true;
}

/** Pure: the runs of minute closes in [fromClose, toClose] that are neither a stored candle nor inside an absence run (what everyMinuteAccountedFor rejects). */
export function unaccountedRuns(candles: readonly StoredResearchCandle[], absences: readonly Pick<ResearchCandleAbsence, "firstAbsentCloseMs" | "lastAbsentCloseMs">[], fromClose: number, toClose: number): readonly { readonly firstCloseMs: number; readonly lastCloseMs: number }[] {
  const runs = [...absences].sort((a, b) => a.firstAbsentCloseMs - b.firstAbsentCloseMs);
  const out: { firstCloseMs: number; lastCloseMs: number }[] = [];
  let candleIndex = 0; let runIndex = 0;
  for (let close = fromClose; close <= toClose; close += MINUTE_MS) {
    while (candleIndex < candles.length && candles[candleIndex]!.closeTimeMs < close) candleIndex += 1;
    if (candleIndex < candles.length && candles[candleIndex]!.closeTimeMs === close) continue;
    while (runIndex < runs.length && runs[runIndex]!.lastAbsentCloseMs < close) runIndex += 1;
    if (runIndex < runs.length && runs[runIndex]!.firstAbsentCloseMs <= close) continue;
    const last = out.at(-1);
    if (last != null && last.lastCloseMs === close - MINUTE_MS) last.lastCloseMs = close; else out.push({ firstCloseMs: close, lastCloseMs: close });
  }
  return Object.freeze(out.map((run) => Object.freeze(run)));
}

/** One short log fragment: how many unaccounted runs, the oldest, the newest and the longest (UTC, minute precision). */
export function describeUnaccounted(runs: readonly { readonly firstCloseMs: number; readonly lastCloseMs: number }[]): string {
  if (runs.length === 0) return "runs=0";
  const at = (ms: number): string => new Date(ms).toISOString().slice(5, 16).replace("T", " ");
  const len = (run: { firstCloseMs: number; lastCloseMs: number }): number => (run.lastCloseMs - run.firstCloseMs) / MINUTE_MS + 1;
  const longest = runs.reduce((best, run) => (len(run) > len(best) ? run : best), runs[0]!);
  const oldest = runs[0]!; const newest = runs.at(-1)!;
  return `runs=${runs.length} oldest=${at(oldest.firstCloseMs)}+${len(oldest)} newest=${at(newest.firstCloseMs)}+${len(newest)} longest=${at(longest.firstCloseMs)}+${len(longest)}`;
}

/**
 * The proof covers the window up to the newest stored minute when that is at most this old. The live collector stores closed minutes with a lag, and a quiet
 * market has no candle after its last trade, so the minutes just before the call's clock can be neither stored nor provable as absent (an absence run needs a
 * stored candle after it). Host lines on 2026-12-21 showed exactly that: one unaccounted run of 6 to 21 minutes at the newest edge for every market, no
 * older gap, so the proof failed on every boot and each boot paged 300 pages per market. A newer edge belongs to the collector and the gap fill. An edge
 * older than this stays unproven, so a stopped collector still reads INCOMPLETE.
 */
export const PROOF_TRAILING_GRACE_MS = 60 * MINUTE_MS;

/** Pages between full-window receipt proofs while paging (the proof also runs on the page that reaches the goal). */
export const RECEIPT_CHECK_EVERY_PAGES = 20;

export async function backfillMarket(input: BackfillInput): Promise<BackfillResult> {
  const { market, store } = input;
  const readStore = <T>(work: () => T): T => input.eventLoopWorkTracker == null ? work() : input.eventLoopWorkTracker.withSynchronousWork("RESEARCH_EDGE_READ", work);
  const pageRead = <T>(work: () => T): T => input.eventLoopWorkTracker == null ? work() : input.eventLoopWorkTracker.withSynchronousWork("RESEARCH_PAGE_READ", work);
  if (!MARKET.test(market)) throw new Error("backfill market is invalid");
  if (!Number.isSafeInteger(input.nowMs) || input.nowMs <= 0) throw new Error("backfill clock is invalid");
  if (!Number.isSafeInteger(input.targetSpanMs) || input.targetSpanMs < MINUTE_MS || input.targetSpanMs % MINUTE_MS !== 0) throw new Error("backfill span is invalid");
  const anchor = Math.floor(input.nowMs / MINUTE_MS) * MINUTE_MS; // the last minute that has fully closed
  const goal = anchor - input.targetSpanMs;
  const delay = input.pageDelayMs ?? 150;
  const maxPages = input.maxPages ?? Math.ceil(input.targetSpanMs / (BACKFILL_PAGE_SIZE * MINUTE_MS)) + 10;
  let recorded = 0;
  let rejected = 0;
  let pages = 0;
  let cursor: string | undefined;
  let cursorStartMs: number | undefined;
  let absenceRecorded = 0;
  let holesFilled = 0;
  const absenceStats = { seen: 0, inserted: 0, duplicate: 0, notBounded: 0, conflict: 0, outsideWindow: 0 };
  let receiptDetail: string | undefined;
  const result = (status: BackfillResult["status"], errorCode?: string): BackfillResult => {
    const earliest = readStore(() => store.earliestCloseTime(market, MINUTE_MS));
    return Object.freeze({ market, status, recorded, rejected, pages, ...(earliest === undefined ? {} : { earliestCloseMs: earliest }), ...(errorCode === undefined ? {} : { errorCode }), ...(status === "INCOMPLETE" && receiptDetail !== undefined ? { receiptDetail } : {}) });
  };
  const targetStart = goal + MINUTE_MS;
  const reached = (): boolean => { const earliest = readStore(() => store.earliestCloseTime(market, MINUTE_MS)); return earliest !== undefined && earliest <= targetStart; };
  const proofEnd = (): number => {
    const newest = store.latestCloseTime == null ? undefined : readStore(() => store.latestCloseTime!(market, MINUTE_MS));
    if (newest === undefined || newest >= anchor || newest < targetStart || newest < anchor - PROOF_TRAILING_GRACE_MS) return anchor;
    return newest;
  };
  let lastProofEnd = anchor;
  const receiptsComplete = (): boolean => {
    if (store.read == null || store.hasMaterialCoverage == null) { receiptDetail = "store=NO_READ_OR_COVERAGE"; return false; }
    // Measurement label (2026-12-15): this check reads up to 45 days of rows and then proves the material coverage over the same window; both
    // are timed under RESEARCH_RECEIPT_VERIFY so /health shows whether they are the long reads. Behaviour is unchanged.
    const verifyRead = <T>(work: () => T): T => input.eventLoopWorkTracker == null ? work() : input.eventLoopWorkTracker.withSynchronousWork("RESEARCH_RECEIPT_VERIFY", work);
    const end = proofEnd();
    lastProofEnd = end;
    const expectedCandles = (end - targetStart) / MINUTE_MS + 1;
    const trailing = `trailingMinutes=${(anchor - end) / MINUTE_MS}`;
    const candles = verifyRead(() => store.read!(market, MINUTE_MS, targetStart, end));
    const everyMinuteStored = candles.length === expectedCandles && candles.every((candle, index) => candle.closeTimeMs === targetStart + index * MINUTE_MS);
    // A minute the exchange has no candle for (nobody traded) can never be stored. Before 2026-12-19 any such minute made this proof fail for good, so a
    // market with a single quiet minute in the 45 days never completed and every restart paged through the whole window again (about 500 s of event loop,
    // 1,600 requests). A minute counts as accounted for when it is stored or lies inside a still-bounded, exchange-confirmed absence run.
    if (!everyMinuteStored) {
      const absences = store.listAbsence == null ? [] : verifyRead(() => store.listAbsence!(market, MINUTE_MS, targetStart, end));
      if (!everyMinuteAccountedFor(candles, absences, targetStart, end)) {
        const a = absenceStats;
        receiptDetail = `minutes=UNACCOUNTED stored=${candles.length}/${expectedCandles} absenceRecorded=${absenceRecorded} holesFilled=${holesFilled} absenceRuns=${a.seen}/${a.inserted}/${a.duplicate}/${a.notBounded}/${a.conflict}/${a.outsideWindow} ${describeUnaccounted(unaccountedRuns(candles, absences, targetStart, end))} ${trailing}`;
        return false;
      }
    }
    const covered = verifyRead(() => store.hasMaterialCoverage!(market, MINUTE_MS, targetStart, end, "UPBIT_PUBLIC_CANDLES", UPBIT_CANDLE_SOURCE_FINGERPRINT));
    receiptDetail = covered ? undefined : `minutes=ACCOUNTED receipts=MISSING stored=${candles.length}/${expectedCandles} ${trailing}`;
    return covered;
  };
  if (reached() && receiptsComplete()) return result("COMPLETE");
  // Futile walk guard. The live collector writes candles from observed prices and never a volume; an exchange page always carries one, and a stored row is
  // only receipted when it equals the fetched candle exactly (volume included), so such a row can never get an exchange receipt however many pages are fetched.
  // When history already reaches the goal, every minute is stored or absence-recorded and the ONLY stored minutes without a receipt are such rows, paging
  // the whole window (323 requests per market per attempt, up to four attempts per boot) cannot change the outcome. The proof itself is untouched: the result
  // stays INCOMPLETE, never COMPLETE, and any uncovered row that could still be receipted keeps the walk.
  if (reached() && receiptDetail?.startsWith("minutes=ACCOUNTED") === true && store.receiptGaps != null) {
    const gaps = readStore(() => store.receiptGaps!(market, MINUTE_MS, targetStart, lastProofEnd, "UPBIT_PUBLIC_CANDLES", UPBIT_CANDLE_SOURCE_FINGERPRINT));
    if (gaps.uncovered > 0 && gaps.uncovered === gaps.uncoveredWithoutVolume) {
      receiptDetail = `minutes=ACCOUNTED receipts=LIVE_ROWS_ONLY liveRowsWithoutReceipt=${gaps.uncoveredWithoutVolume}`;
      return result("INCOMPLETE", LIVE_ROWS_NOT_SOURCE_VERIFIABLE);
    }
  }
  while (pages < maxPages) {
    let raw: unknown;
    try {
      raw = await input.fetchPage(market, cursor);
    } catch (error) {
      if (error instanceof BackfillRateLimitedError) return result("RATE_LIMITED", "RATE_LIMITED");
      return result("ERROR", typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : "REQUEST_FAILED");
    }
    pages += 1;
    const parsed = parseUpbitMinuteCandles(raw, market);
    rejected += parsed.rejected;
    if (parsed.oldestStartMs === undefined) {
      if (parsed.rejected > 0) return result("ERROR", "MALFORMED_PAGE");
      return receiptsComplete() ? result("COMPLETE") : result("INCOMPLETE", "SOURCE_RECEIPTS_INCOMPLETE");
    }
    try {
      // Existing rows are only re-recorded as material after appendWithMaterial proves their exact content matches the fetched source page.
      const ceiling = readStore(() => store.earliestCloseTime(market, MINUTE_MS)) ?? Number.POSITIVE_INFINITY;
      // 2026-12-21: a minute the exchange has and the store lacks, older than the newest stored close, is a hole (a restart or feed gap the live collector
      // skipped). The recent gap fill only repairs its own window, so older holes stayed UNACCOUNTED for good. The check below is the gap fill's: no row exists
      // for the key (read in the same synchronous step as the append), and the minute is older than the newest stored one, so it cannot race the collector.
      const latestStored = store.latestCloseTime == null ? Number.NEGATIVE_INFINITY : readStore(() => store.latestCloseTime!(market, MINUTE_MS)) ?? Number.NEGATIVE_INFINITY;
      const pageCandles = parsed.candles.filter((candle) => candle.closeTimeMs >= targetStart && candle.closeTimeMs <= anchor);
      const existing = store.read == null || pageCandles.length === 0 ? new Map<number, StoredResearchCandle>() : new Map(pageRead(() => store.read!(market, MINUTE_MS, pageCandles[0]!.closeTimeMs, pageCandles.at(-1)!.closeTimeMs)).map((candle) => [candle.closeTimeMs, candle]));
      const eligible = pageCandles.filter((candle) => {
        const prior = existing.get(candle.closeTimeMs);
        if (prior == null && candle.closeTimeMs >= ceiling && candle.closeTimeMs < latestStored) { holesFilled += 1; return true; }
        return candle.closeTimeMs < ceiling || (prior != null && prior.open === candle.open && prior.high === candle.high && prior.low === candle.low && prior.close === candle.close && prior.volume === candle.volume);
      });
      if (store.appendWithMaterial == null) {
        const fresh = eligible.filter((candle) => candle.closeTimeMs < ceiling);
        if (fresh.length > 0) recorded += store.append(market, MINUTE_MS, fresh);
      } else {
        let group: StoredResearchCandle[] = [];
        const flush = (): void => { if (group.length > 0) recorded += recordPage(store, market, raw, cursor, new Date(input.nowMs).toISOString(), group, parsed.rejected, input.eventLoopWorkTracker); group = []; };
        for (const candle of eligible) {
          if (group.length > 0 && candle.closeTimeMs !== group.at(-1)!.closeTimeMs + MINUTE_MS) flush();
          group.push(candle);
        }
        flush();
      }
      // 2026-12-21: backfill pages also prove quiet minutes. Before this, absence runs were only recorded by the recent gap fill, so a quiet minute older
      // than its window stayed unaccounted for and the full-window proof failed on every boot (host: minutes=UNACCOUNTED for all five markets). The run
      // rule, bounds check and evidence fingerprint are the gap fill's; the completion proof is unchanged.
      if (store.recordAbsence != null && store.read != null) {
        const observedAt = new Date(input.nowMs).toISOString();
        const evidenceFingerprintSha256 = sha256({ endpoint: UPBIT_MINUTE_CANDLES_URL, market, count: BACKFILL_PAGE_SIZE, to: cursor ?? null, observedAt, response: raw });
        const runs = absenceRunsFromPage(parsed.candles, parsed.rejected, cursorStartMs, (closeMs) => closeMs <= anchor && pageRead(() => store.read!(market, MINUTE_MS, closeMs, closeMs)).length === 1);
        for (const run of runs) {
          const firstAbsentCloseMs = run.beforeCloseMs + MINUTE_MS;
          const lastAbsentCloseMs = run.afterCloseMs - MINUTE_MS;
          absenceStats.seen += 1;
          if (firstAbsentCloseMs < targetStart || lastAbsentCloseMs > anchor) { absenceStats.outsideWindow += 1; continue; }
          const absence = { market, intervalMs: MINUTE_MS, firstAbsentCloseMs, lastAbsentCloseMs, beforeCloseMs: run.beforeCloseMs, afterCloseMs: run.afterCloseMs, evidenceFingerprintSha256, observedAt };
          try {
            const inserted = input.eventLoopWorkTracker == null ? store.recordAbsence(absence) : input.eventLoopWorkTracker.withSynchronousWork("GAP_FILL_WRITE", () => store.recordAbsence!(absence));
            if (inserted) { absenceRecorded += (lastAbsentCloseMs - firstAbsentCloseMs) / MINUTE_MS + 1; absenceStats.inserted += 1; } else absenceStats.duplicate += 1;
          } catch (error) {
            const code = (error as { code?: unknown })?.code;
            if (code !== "ABSENCE_NOT_BOUNDED" && code !== "ABSENCE_CONFLICT") throw error;
            if (code === "ABSENCE_NOT_BOUNDED") absenceStats.notBounded += 1; else absenceStats.conflict += 1;
          }
        }
      }
    } catch (error) {
      return result("ERROR", typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : "STORE_FAILED");
    }
    // Give the HTTP loop and PAPER writer-lease heartbeat a turn after each synchronous
    // SQLite page write/receipt check. The default remains a no-op for deterministic tests and
    // non-production callers; production supplies setImmediate below.
    await (input.yieldControl?.() ?? Promise.resolve());
    // The full-window receipt proof reads and checksums up to 45 days of rows (about 375 ms of synchronous work). Running it after every page
    // cost ~600 s of blocked event loop per boot, so it now runs every RECEIPT_CHECK_EVERY_PAGES pages and on the page that reaches the goal.
    // The proof itself is unchanged: COMPLETE is still only returned after the same full-window verification.
    const reachesGoal = parsed.oldestStartMs <= goal;
    if ((reachesGoal || pages % RECEIPT_CHECK_EVERY_PAGES === 0) && reached() && receiptsComplete()) return result("COMPLETE");
    if (reachesGoal) return result("INCOMPLETE", "SOURCE_RECEIPTS_INCOMPLETE"); // the source reaches the target but some stored candles lack verified receipts
    cursor = iso(parsed.oldestStartMs);
    cursorStartMs = parsed.oldestStartMs;
    await input.sleep(delay);
  }
  return result("INCOMPLETE");
}

/** Public, credential-free page fetch with a hard timeout and no redirects. */
export function createUpbitMinuteCandleFetcher(fetchImpl: typeof fetch = fetch): BackfillInput["fetchPage"] {
  return async (market, toIso) => {
    if (!MARKET.test(market)) throw new Error("backfill market is invalid");
    const url = new URL(UPBIT_MINUTE_CANDLES_URL);
    url.searchParams.set("market", market);
    url.searchParams.set("count", String(BACKFILL_PAGE_SIZE));
    if (toIso !== undefined) url.searchParams.set("to", `${toIso}Z`);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetchImpl(url.toString(), { method: "GET", redirect: "error", signal: controller.signal });
      if (response.status === 429) throw new BackfillRateLimitedError();
      if (!response.ok) throw Object.assign(new Error(`upstream status ${response.status}`), { code: `UPSTREAM_${response.status}` });
      return await response.json() as unknown;
    } finally {
      clearTimeout(timer);
    }
  };
}

export interface GapFillStore extends BackfillStore {
  latestCloseTime(market: string, intervalMs: number): number | undefined;
  read(market: string, intervalMs: number, fromCloseMs: number, toCloseMs: number): readonly StoredResearchCandle[];
  /** Optional: records a run of closes the exchange page itself showed as having no candle (see ResearchCandleAbsence). */
  recordAbsence?: (absence: { readonly market: string; readonly intervalMs: number; readonly firstAbsentCloseMs: number; readonly lastAbsentCloseMs: number; readonly beforeCloseMs: number; readonly afterCloseMs: number; readonly evidenceFingerprintSha256: string; readonly observedAt: string }) => boolean;
  /** Optional read of validated, still-bounded absence runs for a display-only gap-fill summary. */
  listAbsence?: (market: string, intervalMs: number, fromCloseMs: number, toCloseMs: number) => readonly ResearchCandleAbsence[];
}

export interface GapFillResult {
  readonly market: string;
  readonly status: "NO_GAPS" | "FILLED" | "PARTIAL" | "RATE_LIMITED" | "ERROR";
  /** Missing 1m closes inside the window before this run. */
  readonly missing: number;
  readonly recorded: number;
  readonly rejected: number;
  readonly pages: number;
  /** Exclusive upstream `to` cursor for the next bounded pass, when this pass stopped at its page budget. */
  readonly nextCursorStartMs?: number;
  /** True only when the request reached the oldest required source candle; false/absent keeps a failed cursor retryable. */
  readonly historyComplete?: boolean;
  /** Missing closes newly recorded as exchange-confirmed absent in this run (no candle exists upstream). */
  readonly confirmedAbsent?: number;
  /** Cumulative exchange-confirmed absent closes still inside this gap-fill window, read from stored evidence. */
  readonly absentConfirmedInWindow?: number;
  /** Estimated missing closes that remain fillable after this run's writes and all still-valid absence evidence. */
  readonly fillableMissing?: number;
  readonly errorCode?: string;
}

/** Counts only unique, aligned, still-bounded absence closes inside the active gap-fill window. */
function countConfirmedAbsenceInWindow(store: GapFillStore, market: string, bottom: number, top: number, eventLoopWorkTracker?: EventLoopWorkTracker): number | undefined {
  if (store.listAbsence == null) return undefined;
  try {
    const absences = eventLoopWorkTracker == null
      ? store.listAbsence(market, MINUTE_MS, bottom, top)
      : eventLoopWorkTracker.withSynchronousWork("RESEARCH_ABSENCE_LIST", () => store.listAbsence!(market, MINUTE_MS, bottom, top));
    if (!Array.isArray(absences)) return undefined;
    // Use the same minute grid as `missingCloses`, including a non-aligned lower window bound.
    const firstWindowClose = top - Math.floor((top - bottom) / MINUTE_MS) * MINUTE_MS;
    let previousLastClose: number | undefined;
    let count = 0;
    for (const absence of absences) {
      if (absence == null || typeof absence !== "object"
        || absence.market !== market || absence.intervalMs !== MINUTE_MS
        || ![absence.firstAbsentCloseMs, absence.lastAbsentCloseMs, absence.beforeCloseMs, absence.afterCloseMs].every((value) => Number.isSafeInteger(value) && value > 0 && value % MINUTE_MS === 0)
        || absence.firstAbsentCloseMs > absence.lastAbsentCloseMs
        || absence.beforeCloseMs !== absence.firstAbsentCloseMs - MINUTE_MS
        || absence.afterCloseMs !== absence.lastAbsentCloseMs + MINUTE_MS) return undefined;
      const first = Math.max(firstWindowClose, absence.firstAbsentCloseMs);
      const last = Math.min(top, absence.lastAbsentCloseMs);
      if (first > last) continue;
      if (previousLastClose !== undefined && first <= previousLastClose) return undefined;
      previousLastClose = last;
      count += (last - first) / MINUTE_MS + 1;
      if (!Number.isSafeInteger(count) || count < 0) return undefined;
    }
    return count;
  } catch {
    // This is display-only: a read problem must not change the underlying gap-fill result.
    return undefined;
  }
}

/**
 * Runs of closes an Upbit page proves have no candle, as [firstAbsentClose, lastAbsentClose] with the bounding closes.
 * Inside the page: two consecutive candles more than one minute apart. Above the page: Upbit returns candles that START
 * strictly before the exclusive `to` bound, newest first, so every start between the newest returned candle and `to` has
 * none; that upper run is only reported when `afterCloseMs` (the candle starting at `to`) is given as stored. A page with
 * any malformed item proves nothing (the dropped item could be the minute).
 */
/** Minutes of candles per synchronous store read inside a gap-fill window read (about 150 ms on the production host). */
export const GAP_FILL_READ_SLICE_MINUTES = 1000;

/**
 * Close times of every stored 1-minute candle in [bottom, top], read in slices with a yield to the event loop between slices.
 * Returns the same set one big read would. Exported for tests.
 */
export async function readClosesInSlices(
  storeRead: <T>(work: () => T) => T,
  store: { read(market: string, intervalMs: number, fromCloseMs: number, toCloseMs: number): readonly StoredResearchCandle[] },
  market: string,
  bottom: number,
  top: number,
  yieldTurn: () => Promise<void> = () => new Promise<void>((resolve) => setImmediate(resolve)),
): Promise<Set<number>> {
  const present = new Set<number>();
  const sliceMs = GAP_FILL_READ_SLICE_MINUTES * MINUTE_MS;
  for (let from = bottom; from <= top; from += sliceMs) {
    const to = Math.min(top, from + sliceMs - MINUTE_MS);
    for (const candle of storeRead(() => store.read(market, MINUTE_MS, from, to))) present.add(candle.closeTimeMs);
    if (from + sliceMs <= top) await yieldTurn();
  }
  return present;
}

export function absenceRunsFromPage(candles: readonly StoredResearchCandle[], rejected: number, toStartMs: number | undefined, storedAfterClose: (closeMs: number) => boolean): readonly { readonly beforeCloseMs: number; readonly afterCloseMs: number }[] {
  if (rejected > 0 || candles.length === 0) return Object.freeze([]);
  const runs: { beforeCloseMs: number; afterCloseMs: number }[] = [];
  for (let k = 1; k < candles.length; k += 1) {
    const before = candles[k - 1]!.closeTimeMs;
    const after = candles[k]!.closeTimeMs;
    if (after - before > MINUTE_MS) runs.push({ beforeCloseMs: before, afterCloseMs: after });
  }
  const newest = candles[candles.length - 1]!.closeTimeMs;
  if (toStartMs !== undefined && Number.isSafeInteger(toStartMs) && toStartMs % MINUTE_MS === 0) {
    const afterClose = toStartMs + MINUTE_MS;
    if (afterClose - newest > MINUTE_MS && storedAfterClose(afterClose)) runs.push({ beforeCloseMs: newest, afterCloseMs: afterClose });
  }
  return Object.freeze(runs.map((run) => Object.freeze(run)));
}

/**
 * Fills missing closed 1-minute candles INSIDE the recent stored history (restart and feed gaps the live collector
 * skips and never revisits) from the same public Upbit 1-minute endpoint the history backfill uses. Only minutes
 * that are absent from the store, older than the latest stored close and fully closed are written; keys that
 * exist are never touched, re-checked synchronously at each append, so it cannot conflict with or replace any
 * stored candle or race the live collector. A minute the exchange also has no candle for stays missing.
 */
export async function fillRecentGaps(input: {
  readonly market: string;
  readonly windowMs: number;
  readonly nowMs: number;
  readonly store: GapFillStore;
  readonly fetchPage: BackfillInput["fetchPage"];
  readonly sleep: BackfillInput["sleep"];
  readonly pageDelayMs?: number;
  readonly maxPages?: number;
  /** Resume an earlier bounded pass at an older Upbit page without skipping its newest stored gaps. */
  readonly startBeforeMs?: number;
  /** Display-only fixed work labels around synchronous SQLite segments. */
  readonly eventLoopWorkTracker?: EventLoopWorkTracker;
}): Promise<GapFillResult> {
  const { market, store } = input;
  const storeRead = <T>(work: () => T): T => input.eventLoopWorkTracker == null ? work() : input.eventLoopWorkTracker.withSynchronousWork("RESEARCH_STORE_READ", work);
  // Measurement split (2026-12-16): the newest/oldest close lookups and the per-page range read get their own labels; single-minute presence reads stay here.
  const edgeRead = <T>(work: () => T): T => input.eventLoopWorkTracker == null ? work() : input.eventLoopWorkTracker.withSynchronousWork("RESEARCH_EDGE_READ", work);
  const pageRead = <T>(work: () => T): T => input.eventLoopWorkTracker == null ? work() : input.eventLoopWorkTracker.withSynchronousWork("RESEARCH_PAGE_READ", work);
  if (!MARKET.test(market)) throw new Error("gap fill market is invalid");
  if (!Number.isSafeInteger(input.nowMs) || input.nowMs <= 0) throw new Error("gap fill clock is invalid");
  if (!Number.isSafeInteger(input.windowMs) || input.windowMs < MINUTE_MS) throw new Error("gap fill window is invalid");
  const latest = edgeRead(() => store.latestCloseTime(market, MINUTE_MS));
  const anchor = Math.floor(input.nowMs / MINUTE_MS) * MINUTE_MS;
  if (latest === undefined) return Object.freeze({ market, status: "NO_GAPS", missing: 0, recorded: 0, rejected: 0, pages: 0 });
  // Up to the newest closed minute, not only up to the last stored close: REST candles are the only writer of the series head.
  const top = anchor;
  const bottom = Math.max(top - input.windowMs + MINUTE_MS, edgeRead(() => store.earliestCloseTime(market, MINUTE_MS)) ?? top);
  // The window read used to be ONE synchronous store read of up to a week of rows (measured on the server: about 1.3 s, 234 times in 8 hours,
  // max 2.6 s, all inside GAP_FILL_RUN). It is read in slices of GAP_FILL_READ_SLICE_MINUTES and the event loop gets a turn between slices.
  // Same rows, same set; only the blocking time per synchronous call shrinks.
  const windowRead = <T>(work: () => T): T => input.eventLoopWorkTracker == null ? work() : input.eventLoopWorkTracker.withSynchronousWork("GAP_FILL_WINDOW_READ", work);
  const present = await readClosesInSlices(windowRead, store, market, bottom, top);
  const missingCloses: number[] = [];
  for (let close = top; close >= bottom; close -= MINUTE_MS) if (!present.has(close)) missingCloses.push(close);
  if (missingCloses.length === 0) return Object.freeze({ market, status: "NO_GAPS", missing: 0, recorded: 0, rejected: 0, pages: 0 });
  const oldestMissing = missingCloses[missingCloses.length - 1]!;
  const delay = input.pageDelayMs ?? 150;
  const maxPages = input.maxPages ?? Math.ceil((top - oldestMissing) / (BACKFILL_PAGE_SIZE * MINUTE_MS)) + 2;
  let recorded = 0;
  let rejected = 0;
  let pages = 0;
  // The page ending before `to` holds candles that START before it; start just after the newest missing close.
  const resumeCursor = input.startBeforeMs;
  if (resumeCursor !== undefined && (!Number.isSafeInteger(resumeCursor) || resumeCursor <= 0 || resumeCursor % MINUTE_MS !== 0)) throw new Error("gap fill resume cursor is invalid");
  let cursor: string | undefined = iso(resumeCursor ?? missingCloses[0]!);
  let requestedCursorStartMs = resumeCursor ?? missingCloses[0]!;
  let previousPageOldestStartMs: number | undefined;
  let nextCursorStartMs: number | undefined;
  let historyComplete = false;
  let confirmedAbsent = 0;
  const done = (status: GapFillResult["status"], errorCode?: string): GapFillResult => {
    const absentConfirmedInWindow = countConfirmedAbsenceInWindow(store, market, bottom, top, input.eventLoopWorkTracker);
    const fillableMissing = absentConfirmedInWindow === undefined
      ? undefined
      : Math.max(0, missingCloses.length - recorded - absentConfirmedInWindow);
    return Object.freeze({
      market, status, missing: missingCloses.length, recorded, rejected, pages,
      ...(nextCursorStartMs === undefined ? {} : { nextCursorStartMs }),
      historyComplete, confirmedAbsent,
      ...(absentConfirmedInWindow === undefined || fillableMissing === undefined ? {} : { absentConfirmedInWindow, fillableMissing }),
      ...(errorCode === undefined ? {} : { errorCode }),
    });
  };
  while (pages < maxPages) {
    let raw: unknown;
    try { raw = await input.fetchPage(market, cursor); } catch (error) {
      if (error instanceof BackfillRateLimitedError) return done("RATE_LIMITED", "RATE_LIMITED");
      return done("ERROR", typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : "REQUEST_FAILED");
    }
    pages += 1;
    const parsed = parseUpbitMinuteCandles(raw, market);
    rejected += parsed.rejected;
    if (parsed.oldestStartMs === undefined) {
      if (parsed.rejected > 0) return done("ERROR", "MALFORMED_PAGE");
      break;
    }
    // A repeated or newer page cannot advance the bounded scan. Reject it before recording rows so a
    // provider/proxy replay cannot cause an infinite loop or falsely advance the durable cursor.
    if (parsed.oldestStartMs >= requestedCursorStartMs ||
      (previousPageOldestStartMs !== undefined && parsed.oldestStartMs >= previousPageOldestStartMs)) {
      return done("ERROR", "CURSOR_NOT_ADVANCING");
    }
    try {
      const wanted = parsed.candles.filter((candle) => candle.closeTimeMs >= oldestMissing && candle.closeTimeMs <= top);
      if (wanted.length > 0) {
        const lo = wanted[0]!.closeTimeMs;
        const hi = wanted[wanted.length - 1]!.closeTimeMs;
        const existing = new Set(pageRead(() => store.read(market, MINUTE_MS, lo, hi)).map((candle) => candle.closeTimeMs));
        const fresh = wanted.filter((candle) => !existing.has(candle.closeTimeMs));
        if (fresh.length > 0) recorded += recordPage(store, market, raw, cursor, new Date(input.nowMs).toISOString(), fresh, parsed.rejected, input.eventLoopWorkTracker);
      }
      if (store.recordAbsence != null) {
        const observedAt = new Date(input.nowMs).toISOString();
        const evidenceFingerprintSha256 = sha256({ endpoint: UPBIT_MINUTE_CANDLES_URL, market, count: BACKFILL_PAGE_SIZE, to: cursor ?? null, observedAt, response: raw });
        const runs = absenceRunsFromPage(parsed.candles, parsed.rejected, requestedCursorStartMs, (closeMs) => closeMs <= top && storeRead(() => store.read(market, MINUTE_MS, closeMs, closeMs)).length === 1);
        for (const run of runs) {
          const firstAbsentCloseMs = run.beforeCloseMs + MINUTE_MS;
          const lastAbsentCloseMs = run.afterCloseMs - MINUTE_MS;
          // Only runs inside the gap-fill window that this pass is actually trying to fill.
          if (firstAbsentCloseMs < bottom || lastAbsentCloseMs > top) continue;
          try {
            const absence = { market, intervalMs: MINUTE_MS, firstAbsentCloseMs, lastAbsentCloseMs, beforeCloseMs: run.beforeCloseMs, afterCloseMs: run.afterCloseMs, evidenceFingerprintSha256, observedAt };
            const inserted = input.eventLoopWorkTracker == null
              ? store.recordAbsence(absence)
              : input.eventLoopWorkTracker.withSynchronousWork("GAP_FILL_WRITE", () => store.recordAbsence!(absence));
            if (inserted) {
              confirmedAbsent += (lastAbsentCloseMs - firstAbsentCloseMs) / MINUTE_MS + 1;
            }
          } catch (error) {
            // A bound no longer stored or a candle inside the run: no proof for this run, the minutes stay plain missing.
            const code = (error as { code?: unknown })?.code;
            if (code !== "ABSENCE_NOT_BOUNDED" && code !== "ABSENCE_CONFLICT") throw error;
          }
        }
      }
    } catch (error) {
      return done("ERROR", typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : "STORE_FAILED");
    }
    if (parsed.oldestStartMs + MINUTE_MS <= oldestMissing || parsed.oldestStartMs + MINUTE_MS <= bottom) {
      nextCursorStartMs = undefined;
      historyComplete = true;
      break;
    }
    cursor = iso(parsed.oldestStartMs);
    requestedCursorStartMs = parsed.oldestStartMs;
    previousPageOldestStartMs = parsed.oldestStartMs;
    nextCursorStartMs = parsed.oldestStartMs;
    await input.sleep(delay);
  }
  return done(recorded >= missingCloses.length ? "FILLED" : "PARTIAL");
}
