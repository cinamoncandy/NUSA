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
  readonly lastEventLoopStallWorkName: EventLoopStallWorkName | null;
  readonly eventLoopMaxStallWorkName: EventLoopStallWorkName | null;
  readonly eventLoopStallCountByWork: Readonly<Record<EventLoopStallWorkName, number>>;
}
/** Fixed labels only: this set is also exposed by the unauthenticated /health endpoint. */
export const EVENT_LOOP_WORK_NAMES = [
  "RESEARCH_MANIFEST_BUILD",
  "GAP_FILL_RUN",
  "GAP_FILL_WRITE",
  "RESEARCH_STORE_READ",
  "OBSERVATION_WRITE",
] as const;
export const EVENT_LOOP_STALL_WORK_NAMES = [...EVENT_LOOP_WORK_NAMES, "UNATTRIBUTED"] as const;

export type EventLoopWorkName = typeof EVENT_LOOP_WORK_NAMES[number];
export type EventLoopStallWorkName = typeof EVENT_LOOP_STALL_WORK_NAMES[number];
const isEventLoopWorkName = (value: unknown): value is EventLoopWorkName => typeof value === "string" && (EVENT_LOOP_WORK_NAMES as readonly string[]).includes(value);

export interface EventLoopSynchronousWorkSample {
  readonly workName: EventLoopWorkName;
  readonly durationMs: number;
}

/** Bounded, process-local labels shared by the runtime monitor and the instrumented synchronous segments. */
export interface EventLoopWorkTracker {
  currentWorkName(): EventLoopWorkName | null;
  /** Sets an async operation label until the returned idempotent restore function is called. */
  enter(workName: EventLoopWorkName): () => void;
  /** Measures one synchronous segment and records its elapsed time under a fixed label. */
  withSynchronousWork<T>(workName: EventLoopWorkName, work: () => T): T;
  /** Returns the longest single synchronous segment since the previous monitor sample and resets the bounded counters. */
  takeSynchronousWorkSample(): EventLoopSynchronousWorkSample | null;
}

export function createEventLoopWorkTracker(now: () => number = () => performance.now()): EventLoopWorkTracker {
  let activeWorkName: EventLoopWorkName | null = null;
  const synchronousWorkMs: Record<EventLoopWorkName, number> = {
    RESEARCH_MANIFEST_BUILD: 0,
    GAP_FILL_RUN: 0,
    GAP_FILL_WRITE: 0,
    RESEARCH_STORE_READ: 0,
    OBSERVATION_WRITE: 0,
  };

  const enter = (workName: EventLoopWorkName): (() => void) => {
    if (!isEventLoopWorkName(workName)) return () => undefined;
    const previous = activeWorkName;
    activeWorkName = workName;
    let restored = false;
    return () => {
      if (restored) return;
      restored = true;
      activeWorkName = previous;
    };
  };

  return {
    currentWorkName: () => activeWorkName,
    enter,
    withSynchronousWork<T>(workName: EventLoopWorkName, work: () => T): T {
      if (!isEventLoopWorkName(workName)) return work();
      const restore = enter(workName);
      const startedAt = now();
      try {
        return work();
      } finally {
        const elapsed = now() - startedAt;
        if (Number.isFinite(elapsed) && elapsed > synchronousWorkMs[workName]) synchronousWorkMs[workName] = elapsed;
        restore();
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
  };
}

export interface EventLoopStallEvent {
  readonly at: number;
  readonly durationMs: number;
  readonly workName: EventLoopStallWorkName;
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
  /** Returns one fixed, non-sensitive work label while an instrumented heavy operation is active. */
  readonly currentWorkName?: () => EventLoopWorkName | null;
  /** Completed synchronous segments since the preceding sample, consumed once per sample. */
  readonly takeSynchronousWorkSample?: () => EventLoopSynchronousWorkSample | null;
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
  let maxStallWorkName: EventLoopStallWorkName | null = null;
  const stallCountByWork: Record<EventLoopStallWorkName, number> = {
    RESEARCH_MANIFEST_BUILD: 0,
    GAP_FILL_RUN: 0,
    GAP_FILL_WRITE: 0,
    RESEARCH_STORE_READ: 0,
    OBSERVATION_WRITE: 0,
    UNATTRIBUTED: 0,
  };
  let timer: ReturnType<typeof setInterval> | undefined;

  const currentWorkName = (): EventLoopWorkName | "IDLE" => {
    try {
      const name = options.currentWorkName?.();
      return name != null && (EVENT_LOOP_WORK_NAMES as readonly string[]).includes(name) ? name : "IDLE";
    } catch { return "IDLE"; }
  };

  const sample = (): void => {
    const at = now();
    const late = at - lastSampleAt - intervalMs;
    lastSampleAt = at;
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
    // A synchronous wrapper ends before its delayed interval callback can run. Use its measured time only
    // when it covers the observed lateness; otherwise retain the active high-level label as correlation.
    const attributedWorkName = synchronousWork != null && synchronousWork.durationMs >= late ? synchronousWork.workName : activeWorkName;
    const workName = attributedWorkName === "IDLE" ? "UNATTRIBUTED" : attributedWorkName;
    if (newMaximum) {
      maxStallMs = Math.round(late);
      maxStallWorkName = workName;
    }
    if (countsAsStall) {
      stallCount += 1;
      lastStallAt = at;
      lastStallWorkName = workName;
      stallCountByWork[workName] += 1;
      try { options.onStall?.(Object.freeze({ at, durationMs: Math.round(late), workName })); } catch { /* display-only observer */ }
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
      eventLoopMaxStallWorkName: maxStallWorkName,
      eventLoopStallCountByWork: Object.freeze({ ...stallCountByWork }),
    }),
  };
}
