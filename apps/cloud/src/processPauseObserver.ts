/**
 * Observation only (no behaviour change): counts garbage-collection pauses and reports the heap, so a stall that no work label covers
 * (UNATTRIBUTED, 89 percent of stalls on 2026-12-17) can be checked against a GC pause instead of guessed at.
 * Whole numbers only; nothing here can reach a trade, a limit or a gate.
 */
import { constants, PerformanceObserver, type PerformanceEntry } from "node:perf_hooks";
import { getHeapStatistics } from "node:v8";

export interface ProcessPauseSnapshot {
  readonly gcMajorCount: number;
  readonly gcMajorTotalMs: number;
  readonly gcMajorMaxMs: number;
  readonly gcMinorCount: number;
  readonly gcMinorTotalMs: number;
  readonly gcMinorMaxMs: number;
  /** Epoch ms of the most recent major GC, or null when none was seen. */
  readonly lastMajorGcAt: number | null;
  readonly heapUsedMb: number;
  readonly heapLimitMb: number;
}

export interface ProcessPauseObserver {
  start(): void;
  stop(): void;
  snapshot(): ProcessPauseSnapshot;
  /** Test hook: feeds one GC entry the way the observer would. */
  record(kind: number, durationMs: number, endedAt: number): void;
}

export interface ProcessPauseObserverOptions {
  readonly now?: () => number;
  readonly heapStats?: () => { used_heap_size: number; heap_size_limit: number };
  readonly createObserver?: (onEntries: (entries: readonly PerformanceEntry[]) => void) => { observe(): void; disconnect(): void };
}

const MAJOR = constants.NODE_PERFORMANCE_GC_MAJOR;
const MINOR = constants.NODE_PERFORMANCE_GC_MINOR;
const toMb = (bytes: number): number => Math.round(bytes / 1_048_576);

export function createProcessPauseObserver(options: ProcessPauseObserverOptions = {}): ProcessPauseObserver {
  const now = options.now ?? Date.now;
  const heapStats = options.heapStats ?? getHeapStatistics;
  let majorCount = 0; let majorTotal = 0; let majorMax = 0;
  let minorCount = 0; let minorTotal = 0; let minorMax = 0;
  let lastMajorAt: number | null = null;
  const record = (kind: number, durationMs: number, endedAt: number): void => {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    const ms = Math.round(durationMs);
    if (kind === MAJOR) { majorCount += 1; majorTotal += ms; majorMax = Math.max(majorMax, ms); lastMajorAt = endedAt; }
    else if (kind === MINOR) { minorCount += 1; minorTotal += ms; minorMax = Math.max(minorMax, ms); }
  };
  const create = options.createObserver ?? ((onEntries) => {
    const observer = new PerformanceObserver((list) => onEntries(list.getEntries()));
    return { observe: () => observer.observe({ entryTypes: ["gc"] }), disconnect: () => observer.disconnect() };
  });
  let handle: { observe(): void; disconnect(): void } | undefined;
  return {
    start() {
      if (handle != null) return;
      try {
        handle = create((entries) => {
          for (const entry of entries) {
            const detail = (entry as PerformanceEntry & { detail?: { kind?: number } }).detail;
            record(detail?.kind ?? (entry as PerformanceEntry & { kind?: number }).kind ?? -1, entry.duration, now());
          }
        });
        handle.observe();
      } catch { handle = undefined; /* observation must never affect the runtime */ }
    },
    stop() { try { handle?.disconnect(); } catch { /* ignore */ } handle = undefined; },
    record,
    snapshot() {
      const heap = heapStats();
      return Object.freeze({
        gcMajorCount: majorCount, gcMajorTotalMs: majorTotal, gcMajorMaxMs: majorMax,
        gcMinorCount: minorCount, gcMinorTotalMs: minorTotal, gcMinorMaxMs: minorMax,
        lastMajorGcAt: lastMajorAt, heapUsedMb: toMb(heap.used_heap_size), heapLimitMb: toMb(heap.heap_size_limit),
      });
    },
  };
}
