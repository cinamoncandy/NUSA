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

/** Fixed labels only: this snapshot is also exposed by the unauthenticated /health endpoint. */
export type EventLoopWorkName = "RESEARCH_MANIFEST_BUILD";
export type EventLoopStallWorkName = EventLoopWorkName | "UNATTRIBUTED";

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
  const stallCountByWork: Record<EventLoopStallWorkName, number> = { RESEARCH_MANIFEST_BUILD: 0, UNATTRIBUTED: 0 };
  let timer: ReturnType<typeof setInterval> | undefined;

  const currentWorkName = (): EventLoopWorkName | "IDLE" => {
    try {
      const name = options.currentWorkName?.();
      return name === "RESEARCH_MANIFEST_BUILD" ? name : "IDLE";
    } catch { return "IDLE"; }
  };

  const sample = (): void => {
    const at = now();
    const late = at - lastSampleAt - intervalMs;
    lastSampleAt = at;
    // A backwards clock step gives a negative number; it is not a stall and is ignored.
    if (!Number.isFinite(late) || late <= 0) return;
    const newMaximum = late > maxStallMs;
    const countsAsStall = late >= thresholdMs;
    if (!newMaximum && !countsAsStall) return;
    const activeWorkName = currentWorkName();
    const workName = activeWorkName === "IDLE" ? "UNATTRIBUTED" : activeWorkName;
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
