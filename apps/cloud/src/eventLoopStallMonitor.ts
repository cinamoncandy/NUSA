import { performance } from "node:perf_hooks";

/**
 * Display-only measurement of how long the Node event loop was blocked. The PAPER writer lease (30 s) and the public
 * /health both depend on the loop answering in time, so a multi-second stall explains a lost lease and app time-outs.
 * A timer that fires every `intervalMs` notes how late it ran. It exposes bounded numeric measures and fixed work labels only;
 * nothing here reads or changes trading, risk, accounting or persistence state.
 */
export interface EventLoopStallSnapshot {
  readonly eventLoopMaxStallMs: number;
  readonly eventLoopStallCount: number;
  readonly lastEventLoopStallAt: number | null;
  readonly eventLoopCurrentWorkName: EventLoopWorkName | "IDLE";
  /** Direct synchronous attribution; UNATTRIBUTED means no measured segment covered the sampled lateness. */
  readonly lastEventLoopStallWorkName: EventLoopStallWorkName | null;
  /** Instrumented operation active at the last stall sample; correlation only, not causal attribution. */
  readonly lastEventLoopStallActiveWorkName: EventLoopActiveWorkName | null;
  /** Direct synchronous attribution for the largest sample; otherwise UNATTRIBUTED. */
  readonly eventLoopMaxStallWorkName: EventLoopStallWorkName | null;
  /** Instrumented operation active at the largest sample; correlation only, not causal attribution. */
  readonly eventLoopMaxStallActiveWorkName: EventLoopActiveWorkName | null;
  /** Direct synchronous attribution counts; uncovered stalls increment UNATTRIBUTED. */
  readonly eventLoopStallCountByWork: Readonly<Record<EventLoopStallWorkName, number>>;
  /** Correlation counts for the instrumented operation active at each stall sample; IDLE means no label was active. */
  readonly eventLoopStallCountByActiveWork: Readonly<Record<EventLoopActiveWorkName, number>>;
}
/** Fixed labels only: this set is also exposed by the unauthenticated /health endpoint. */
export const EVENT_LOOP_WORK_NAMES = [
  "RESEARCH_MANIFEST_BUILD",
  "GAP_FILL_RUN",
  "GAP_FILL_WRITE",
  "RESEARCH_STORE_READ",
  // Split out of RESEARCH_STORE_READ (2026-12-15) so the next /health reading says which reader blocks: the history receipt check (a read of up
  // to 45 days plus the material coverage proof) and the experiment candle reads (the first experiment tick after a boot).
  "RESEARCH_RECEIPT_VERIFY",
  "RESEARCH_EXPERIMENT_READ",
  // Split out of RESEARCH_STORE_READ (2026-12-16): the gap-fill window read in slices, and the absence-run list (one verifying read per row).
  "GAP_FILL_WINDOW_READ",
  "RESEARCH_ABSENCE_LIST",
  // Split out of RESEARCH_STORE_READ (2026-12-16, second round): newest/oldest close lookups, and the per-page range read of gap fill and backfill.
  "RESEARCH_EDGE_READ",
  "RESEARCH_PAGE_READ",
  // Split out of the manifest build (2026-12-17): its derive step (an unchunked pass over the whole base history), the receipt list, and the
  // per-receipt re-read and re-hash. Local reproduction at production scale showed no long hold, so the next /health reading must say which one blocks.
  "RESEARCH_MANIFEST_DERIVE",
  "RESEARCH_MATERIAL_REFS",
  "RESEARCH_MATERIAL_VERIFY",
  // Split out of RESEARCH_STORE_READ (2026-12-17, after release 9a234979): the 4,000-candle base reads of the manifest build, and the per-interval bar reads that feed it.
  // Reading, deriving, the receipt list and the receipt verify were each shown short; the 286 calls (54 s, max 6.6 s) left under the generic label are one of these two.
  "RESEARCH_BASE_SLICE_READ",
  "RESEARCH_BARS_READ",
  // Split out of RESEARCH_STORE_READ (2026-12-17, after release 58e42b77): the base slice and bar reads were short (90 calls, max 28 and 35 ms) but 107 reads
  // (59 s, max 15.7 s, 18 over 1 s: one per manifest build) remained. These are the remaining read sites of a build.
  "RESEARCH_VALIDATE_READ",
  "RESEARCH_SERIES_STATS_READ",
  "RESEARCH_MANIFEST_META_READ",
  "OBSERVATION_WRITE",
  // Added 2026-12-22 with the market structure option: the synchronous part of its once-a-minute refresh (turning the ticker list into samples,
  // updating the in-memory store and counting signal candidates). Without this label a stall caused by the option would be counted as UNATTRIBUTED.
  "MARKET_STRUCTURE_INGEST",
  // Added 2026-12-27: the synchronous writes of every accepted ticker, which ran without a label. 175 of 209 stalls in the 2026-12-26 reading were
  // UNATTRIBUTED; these say whether they are the durable market observation, the display-only PAPER learning history or the dashboard hydration.
  "MARKET_OBSERVATION_WRITE",
  "PAPER_LEARNING_WRITE",
  "DASHBOARD_HYDRATE",
] as const;
export const EVENT_LOOP_STALL_WORK_NAMES = [...EVENT_LOOP_WORK_NAMES, "UNATTRIBUTED"] as const;
export const EVENT_LOOP_ACTIVE_WORK_NAMES = [...EVENT_LOOP_WORK_NAMES, "IDLE"] as const;

export type EventLoopWorkName = typeof EVENT_LOOP_WORK_NAMES[number];
export type EventLoopStallWorkName = typeof EVENT_LOOP_STALL_WORK_NAMES[number];
export type EventLoopActiveWorkName = typeof EVENT_LOOP_ACTIVE_WORK_NAMES[number];
const isEventLoopWorkName = (value: unknown): value is EventLoopWorkName => typeof value === "string" && (EVENT_LOOP_WORK_NAMES as readonly string[]).includes(value);

/**
 * Cumulative timing of measured synchronous segments since start, split by the segment's own label and by the async operation that was
 * active when it ran (so a research-store read during a gap-fill run is told apart from one during a manifest build). Whole numbers only;
 * the label sets are fixed, so this is bounded (5 x 6 entries) and safe to expose on /health.
 */
export interface EventLoopWorkTiming {
  readonly count: number;
  readonly totalMs: number;
  readonly maxMs: number;
  /** Segments that took at least 50 ms, 250 ms and 1 000 ms. */
  readonly over50Ms: number;
  readonly over250Ms: number;
  readonly over1000Ms: number;
}
export type EventLoopWorkTimings = Readonly<Partial<Record<EventLoopWorkName, Readonly<Partial<Record<EventLoopActiveWorkName, EventLoopWorkTiming>>>>>>;

export interface EventLoopSynchronousWorkSample {
  readonly workName: EventLoopWorkName;
  readonly durationMs: number;
}

/** Fixed-code process-local labels shared by the runtime monitor and the instrumented synchronous segments. */
export interface EventLoopWorkTracker {
  currentWorkName(): EventLoopWorkName | null;
  /** Sets an async operation label until the returned idempotent restore function is called. */
  enter(workName: EventLoopWorkName): () => void;
  /** Measures one synchronous segment and records its elapsed time under a fixed label. */
  withSynchronousWork<T>(workName: EventLoopWorkName, work: () => T): T;
  /** Returns the longest single synchronous segment since the previous monitor sample and resets the bounded counters. */
  takeSynchronousWorkSample(): EventLoopSynchronousWorkSample | null;
  /** Cumulative per-label timings since the tracker was created (never reset by samples). */
  workTimings(): EventLoopWorkTimings;
}

export function createEventLoopWorkTracker(now: () => number = () => performance.now()): EventLoopWorkTracker {
  let activeWorkName: EventLoopWorkName | null = null;
  let synchronousWorkName: EventLoopWorkName | null = null;
  const activeScopes: Array<{ readonly token: symbol; readonly workName: EventLoopWorkName }> = [];
  const synchronousWorkMs: Record<EventLoopWorkName, number> = {
    RESEARCH_MANIFEST_BUILD: 0,
    GAP_FILL_RUN: 0,
    GAP_FILL_WRITE: 0,
    RESEARCH_STORE_READ: 0,
    RESEARCH_RECEIPT_VERIFY: 0,
    RESEARCH_EXPERIMENT_READ: 0,
    GAP_FILL_WINDOW_READ: 0,
    RESEARCH_ABSENCE_LIST: 0,
    RESEARCH_EDGE_READ: 0,
    RESEARCH_PAGE_READ: 0,
    RESEARCH_MANIFEST_DERIVE: 0,
    RESEARCH_MATERIAL_REFS: 0,
    RESEARCH_MATERIAL_VERIFY: 0,
    RESEARCH_BASE_SLICE_READ: 0,
    RESEARCH_BARS_READ: 0,
    RESEARCH_VALIDATE_READ: 0,
    RESEARCH_SERIES_STATS_READ: 0,
    RESEARCH_MANIFEST_META_READ: 0,
    OBSERVATION_WRITE: 0,
    MARKET_STRUCTURE_INGEST: 0,
    MARKET_OBSERVATION_WRITE: 0,
    PAPER_LEARNING_WRITE: 0,
    DASHBOARD_HYDRATE: 0,
  };

  const timings = new Map<string, { count: number; totalMs: number; maxMs: number; over50Ms: number; over250Ms: number; over1000Ms: number }>();
  const recordTiming = (workName: EventLoopWorkName, activeName: EventLoopActiveWorkName, elapsed: number): void => {
    const key = `${workName}|${activeName}`;
    let t = timings.get(key);
    if (t == null) { t = { count: 0, totalMs: 0, maxMs: 0, over50Ms: 0, over250Ms: 0, over1000Ms: 0 }; timings.set(key, t); }
    t.count += 1;
    t.totalMs += elapsed;
    if (elapsed > t.maxMs) t.maxMs = elapsed;
    if (elapsed >= 50) t.over50Ms += 1;
    if (elapsed >= 250) t.over250Ms += 1;
    if (elapsed >= 1000) t.over1000Ms += 1;
  };

  const enter = (workName: EventLoopWorkName): (() => void) => {
    if (!isEventLoopWorkName(workName)) return () => undefined;
    const token = Symbol(workName);
    activeScopes.push({ token, workName });
    activeWorkName = workName;
    let restored = false;
    return () => {
      if (restored) return;
      restored = true;
      const lastIndex = activeScopes.length - 1;
      if (activeScopes[lastIndex]?.token === token) activeScopes.pop();
      else {
        const index = activeScopes.findIndex((scope) => scope.token === token);
        if (index < 0) return;
        activeScopes.splice(index, 1);
      }
      activeWorkName = activeScopes[activeScopes.length - 1]?.workName ?? null;
    };
  };

  return {
    currentWorkName: () => synchronousWorkName ?? activeWorkName,
    enter,
    withSynchronousWork<T>(workName: EventLoopWorkName, work: () => T): T {
      if (!isEventLoopWorkName(workName)) return work();
      const previousSynchronousWorkName = synchronousWorkName;
      // The async operation active around this segment (the enclosing synchronous label wins when nested).
      const activeName: EventLoopActiveWorkName = previousSynchronousWorkName ?? activeWorkName ?? "IDLE";
      synchronousWorkName = workName;
      let startedAt = 0;
      try {
        startedAt = now();
        return work();
      } finally {
        try {
          const elapsed = now() - startedAt;
          if (Number.isFinite(elapsed) && elapsed > synchronousWorkMs[workName]) synchronousWorkMs[workName] = elapsed;
          if (Number.isFinite(elapsed) && elapsed >= 0) recordTiming(workName, activeName, elapsed);
        } finally {
          synchronousWorkName = previousSynchronousWorkName;
        }
      }
    },
    takeSynchronousWorkSample() {
      let workName: EventLoopWorkName | null = null;
      let durationMs = 0;
      for (const name of EVENT_LOOP_WORK_NAMES) {
        if (synchronousWorkMs[name] > durationMs) {
          workName = name;
          durationMs = synchronousWorkMs[name];
        }
        synchronousWorkMs[name] = 0;
      }
      return workName == null ? null : Object.freeze({ workName, durationMs });
    },
    workTimings() {
      const out: Partial<Record<EventLoopWorkName, Partial<Record<EventLoopActiveWorkName, EventLoopWorkTiming>>>> = {};
      for (const [key, t] of timings) {
        const [workName, activeName] = key.split("|") as [EventLoopWorkName, EventLoopActiveWorkName];
        (out[workName] ??= {})[activeName] = Object.freeze({ count: t.count, totalMs: Math.round(t.totalMs), maxMs: Math.round(t.maxMs), over50Ms: t.over50Ms, over250Ms: t.over250Ms, over1000Ms: t.over1000Ms });
      }
      return Object.freeze(out);
    },
  };
}

export interface EventLoopStallEvent {
  readonly at: number;
  readonly durationMs: number;
  /** Direct synchronous attribution; UNATTRIBUTED means no measured segment covered the sampled lateness. */
  readonly workName: EventLoopStallWorkName;
  /** Host I/O wait ("some" pressure) accumulated between the previous sample and this one, in ms; this window is the stall itself. null when unavailable. */
  readonly ioPressureDeltaMs: number | null;
  /** CPU time (user + system) this process used between the previous sample and this one, in ms. Close to durationMs: the process was computing; far below it: it was not given the CPU (host or VM). null when unavailable. */
  readonly cpuDeltaMs: number | null;
}

export interface EventLoopStallMonitor {
  start(): void;
  stop(): void;
  /** Takes one sample now; the timer calls this, tests call it directly. */
  sample(): void;
  snapshot(): EventLoopStallSnapshot;
}

export interface EventLoopStallMonitorOptions {
  readonly intervalMs?: number;
  /** A sample this much later than expected counts as a stall. */
  readonly thresholdMs?: number;
  readonly now?: () => number;
  /** Returns the fixed label of an operation still active at sample time; this is correlation, not causal attribution. */
  readonly currentWorkName?: () => EventLoopWorkName | null;
  /** Completed synchronous segments since the preceding sample, consumed once per sample. */
  readonly takeSynchronousWorkSample?: () => EventLoopSynchronousWorkSample | null;
  /** Cumulative CPU time of this process in ms (user + system), read on every sample; null where unavailable. */
  readonly processCpuMs?: () => number | null;
  /** Cumulative host I/O "some" pressure in ms (see hostIoPressure.ts), read on every sample; null where unavailable. */
  readonly hostIoPressureMs?: () => number | null;
  /** Receives threshold-crossing stalls only. Callback errors never affect monitoring. */
  readonly onStall?: (event: EventLoopStallEvent) => void;
}

export function createEventLoopStallMonitor(options: EventLoopStallMonitorOptions = {}): EventLoopStallMonitor {
  const intervalMs = options.intervalMs ?? 250;
  const thresholdMs = options.thresholdMs ?? 1_000;
  const now = options.now ?? Date.now;
  let lastSampleAt = now();
  let maxStallMs = 0;
  let stallCount = 0;
  let lastStallAt: number | null = null;
  let lastStallWorkName: EventLoopStallWorkName | null = null;
  let lastStallActiveWorkName: EventLoopActiveWorkName | null = null;
  let maxStallWorkName: EventLoopStallWorkName | null = null;
  let maxStallActiveWorkName: EventLoopActiveWorkName | null = null;
  const stallCountByWork: Record<EventLoopStallWorkName, number> = {
    RESEARCH_MANIFEST_BUILD: 0,
    GAP_FILL_RUN: 0,
    GAP_FILL_WRITE: 0,
    RESEARCH_STORE_READ: 0,
    RESEARCH_RECEIPT_VERIFY: 0,
    RESEARCH_EXPERIMENT_READ: 0,
    GAP_FILL_WINDOW_READ: 0,
    RESEARCH_ABSENCE_LIST: 0,
    RESEARCH_EDGE_READ: 0,
    RESEARCH_PAGE_READ: 0,
    RESEARCH_MANIFEST_DERIVE: 0,
    RESEARCH_MATERIAL_REFS: 0,
    RESEARCH_MATERIAL_VERIFY: 0,
    RESEARCH_BASE_SLICE_READ: 0,
    RESEARCH_BARS_READ: 0,
    RESEARCH_VALIDATE_READ: 0,
    RESEARCH_SERIES_STATS_READ: 0,
    RESEARCH_MANIFEST_META_READ: 0,
    OBSERVATION_WRITE: 0,
    MARKET_STRUCTURE_INGEST: 0,
    MARKET_OBSERVATION_WRITE: 0,
    PAPER_LEARNING_WRITE: 0,
    DASHBOARD_HYDRATE: 0,
    UNATTRIBUTED: 0,
  };
  const stallCountByActiveWork: Record<EventLoopActiveWorkName, number> = {
    RESEARCH_MANIFEST_BUILD: 0,
    GAP_FILL_RUN: 0,
    GAP_FILL_WRITE: 0,
    RESEARCH_STORE_READ: 0,
    RESEARCH_RECEIPT_VERIFY: 0,
    RESEARCH_EXPERIMENT_READ: 0,
    GAP_FILL_WINDOW_READ: 0,
    RESEARCH_ABSENCE_LIST: 0,
    RESEARCH_EDGE_READ: 0,
    RESEARCH_PAGE_READ: 0,
    RESEARCH_MANIFEST_DERIVE: 0,
    RESEARCH_MATERIAL_REFS: 0,
    RESEARCH_MATERIAL_VERIFY: 0,
    RESEARCH_BASE_SLICE_READ: 0,
    RESEARCH_BARS_READ: 0,
    RESEARCH_VALIDATE_READ: 0,
    RESEARCH_SERIES_STATS_READ: 0,
    RESEARCH_MANIFEST_META_READ: 0,
    OBSERVATION_WRITE: 0,
    MARKET_STRUCTURE_INGEST: 0,
    MARKET_OBSERVATION_WRITE: 0,
    PAPER_LEARNING_WRITE: 0,
    DASHBOARD_HYDRATE: 0,
    IDLE: 0,
  };
  let timer: ReturnType<typeof setInterval> | undefined;

  const currentWorkName = (): EventLoopActiveWorkName => {
    try {
      const name = options.currentWorkName?.();
      return name != null && (EVENT_LOOP_WORK_NAMES as readonly string[]).includes(name) ? name : "IDLE";
    } catch { return "IDLE"; }
  };

  let lastIoPressureMs: number | null = null;
  let lastCpuMs: number | null = null;
  const sample = (): void => {
    const at = now();
    const late = at - lastSampleAt - intervalMs;
    lastSampleAt = at;
    // The previous sample ran before the stall began and this one runs after it ended, so the difference is the I/O wait during the stall.
    let ioPressureDeltaMs: number | null = null;
    try {
      const io = options.hostIoPressureMs?.() ?? null;
      if (io != null && Number.isSafeInteger(io)) { if (lastIoPressureMs != null && io >= lastIoPressureMs) ioPressureDeltaMs = io - lastIoPressureMs; lastIoPressureMs = io; }
    } catch { /* measurement cannot affect monitoring */ }
    // The same window for the process's own CPU time: it separates a pause spent computing from a pause spent waiting for a CPU.
    let cpuDeltaMs: number | null = null;
    try {
      const cpu = options.processCpuMs?.() ?? null;
      if (cpu != null && Number.isSafeInteger(cpu)) { if (lastCpuMs != null && cpu >= lastCpuMs) cpuDeltaMs = cpu - lastCpuMs; lastCpuMs = cpu; }
    } catch { /* measurement cannot affect monitoring */ }
    let synchronousWork: EventLoopSynchronousWorkSample | null = null;
    try {
      const candidate = options.takeSynchronousWorkSample?.() ?? null;
      synchronousWork = candidate != null && isEventLoopWorkName(candidate.workName) && Number.isFinite(candidate.durationMs) && candidate.durationMs >= 0 ? candidate : null;
    } catch { /* measurement cannot affect monitoring */ }
    // A backwards clock step gives a negative number; it is not a stall and is ignored.
    if (!Number.isFinite(late) || late <= 0) return;
    const newMaximum = late > maxStallMs;
    const countsAsStall = late >= thresholdMs;
    if (!newMaximum && !countsAsStall) return;
    const activeWorkName = currentWorkName();
    // The operation active when the delayed timer fires is only correlation evidence: async work may
    // be suspended while unrelated work blocks the loop. Attribute a cause label only when a measured
    // synchronous segment covers the observed lateness; otherwise keep direct attribution UNATTRIBUTED.
    const workName = synchronousWork != null && synchronousWork.durationMs >= late ? synchronousWork.workName : "UNATTRIBUTED";
    if (newMaximum) {
      maxStallMs = Math.round(late);
      maxStallWorkName = workName;
      maxStallActiveWorkName = activeWorkName;
    }
    if (countsAsStall) {
      stallCount += 1;
      lastStallAt = at;
      lastStallWorkName = workName;
      lastStallActiveWorkName = activeWorkName;
      stallCountByWork[workName] += 1;
      stallCountByActiveWork[activeWorkName] += 1;
      try { options.onStall?.(Object.freeze({ at, durationMs: Math.round(late), workName, ioPressureDeltaMs, cpuDeltaMs })); } catch { /* display-only observer */ }
    }
  };

  return {
    start() {
      if (timer != null) return;
      lastSampleAt = now();
      timer = setInterval(sample, intervalMs);
      timer.unref?.();
    },
    stop() { if (timer != null) { clearInterval(timer); timer = undefined; } },
    sample,
    snapshot: () => Object.freeze({
      eventLoopMaxStallMs: maxStallMs,
      eventLoopStallCount: stallCount,
      lastEventLoopStallAt: lastStallAt,
      eventLoopCurrentWorkName: currentWorkName(),
      lastEventLoopStallWorkName: lastStallWorkName,
      lastEventLoopStallActiveWorkName: lastStallActiveWorkName,
      eventLoopMaxStallWorkName: maxStallWorkName,
      eventLoopMaxStallActiveWorkName: maxStallActiveWorkName,
      eventLoopStallCountByWork: Object.freeze({ ...stallCountByWork }),
      eventLoopStallCountByActiveWork: Object.freeze({ ...stallCountByActiveWork }),
    }),
  };
}
