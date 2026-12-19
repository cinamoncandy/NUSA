/**
 * Observation only (no behaviour change): after every restart the host blocks its event loop for 1 to 5.6 s at a time for
 * about ten minutes, almost all of it process CPU time and none of it covered by a work label (measured 2026-12-18, 77 of 77
 * stalls computing, 0 not running, 4 to 25 ms I/O wait). A stall cannot show its own stack, so this keeps the V8 sampling
 * profiler on for a bounded window after start and writes ONE summary line when the window ends: the busiest functions by
 * own time and by inclusive time in application code, plus busy milliseconds per minute. Function names, repository-relative
 * file names and whole numbers only; no market data, no account data, nothing that can reach a trade, a limit or a gate.
 * Fail-open: when the inspector is unavailable the observer stays silent and says so once.
 */
import { Session } from "node:inspector";

export interface CpuProfileCallFrame { readonly functionName?: string; readonly url?: string; readonly lineNumber?: number }
export interface CpuProfileNode { readonly id: number; readonly callFrame: CpuProfileCallFrame; readonly children?: readonly number[] }
export interface CpuProfileLike {
  readonly nodes: readonly CpuProfileNode[];
  readonly samples?: readonly number[];
  readonly timeDeltas?: readonly number[];
  readonly startTime: number;
  readonly endTime: number;
}

export interface CpuProfileFunctionEntry { readonly fn: string; readonly file: string; readonly line: number; readonly ms: number }
export interface StartupCpuProfileSummary {
  readonly windowMs: number;
  readonly busyMs: number;
  readonly idleMs: number;
  readonly gcMs: number;
  readonly busyMsPerMinute: readonly number[];
  readonly topSelf: readonly CpuProfileFunctionEntry[];
  readonly topInclusiveApp: readonly CpuProfileFunctionEntry[];
}

const IDLE = "(idle)";
const NON_WORK = new Set(["(root)", "(program)", IDLE, "(garbage collector)"]);
const safeText = (value: string, max: number): string => value.replace(/[^A-Za-z0-9_$./@<>() -]/g, "?").slice(0, max);

/** Shortens a script location to its last path segments after dist/ (or the last three), without query or protocol. */
export function shortScriptName(url: string | undefined): string {
  if (!url) return "";
  const clean = url.replace(/^file:\/\//, "").replace(/[?#].*$/, "");
  const afterDist = clean.lastIndexOf("/dist/");
  const tail = afterDist >= 0 ? clean.slice(afterDist + 6) : clean.split("/").slice(-3).join("/");
  return safeText(tail, 100);
}

const isApplicationCode = (url: string | undefined): boolean => url != null && /\/(apps|packages)\//.test(url) && !url.includes("/node_modules/");

/** Pure: turns a V8 CPU profile into the bounded summary. Sample time is taken from the following time delta, as DevTools does. */
export function summarizeCpuProfile(profile: CpuProfileLike, topCount = 15): StartupCpuProfileSummary {
  const nodes = new Map<number, CpuProfileNode>();
  const parent = new Map<number, number>();
  for (const node of profile.nodes) {
    nodes.set(node.id, node);
    for (const child of node.children ?? []) parent.set(child, node.id);
  }
  const selfUs = new Map<number, number>();
  const samples = profile.samples ?? []; const deltas = profile.timeDeltas ?? [];
  const perMinuteUs: number[] = [];
  let idleUs = 0; let gcUs = 0; let busyUs = 0; let elapsedUs = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const us = Math.max(0, deltas[i + 1] ?? 0);
    const id = samples[i]!; const node = nodes.get(id);
    elapsedUs += Math.max(0, deltas[i] ?? 0);
    if (node == null) continue;
    const name = node.callFrame.functionName ?? "";
    if (name === IDLE) { idleUs += us; continue; }
    if (name === "(garbage collector)") gcUs += us;
    busyUs += us;
    const minute = Math.floor(elapsedUs / 60_000_000);
    perMinuteUs[minute] = (perMinuteUs[minute] ?? 0) + us;
    selfUs.set(id, (selfUs.get(id) ?? 0) + us);
  }
  const key = (node: CpuProfileNode): string => `${node.callFrame.functionName ?? ""}\u0000${node.callFrame.url ?? ""}\u0000${node.callFrame.lineNumber ?? 0}`;
  const selfByFunction = new Map<string, number>(); const inclusiveByFunction = new Map<string, number>(); const nodeOfKey = new Map<string, CpuProfileNode>();
  for (const [id, us] of selfUs) {
    const node = nodes.get(id)!;
    nodeOfKey.set(key(node), node);
    selfByFunction.set(key(node), (selfByFunction.get(key(node)) ?? 0) + us);
    const seen = new Set<string>();
    for (let current: number | undefined = id; current != null; current = parent.get(current)) {
      const cur = nodes.get(current); if (cur == null) break;
      if (NON_WORK.has(cur.callFrame.functionName ?? "") || !isApplicationCode(cur.callFrame.url)) continue;
      const k = key(cur); if (seen.has(k)) continue;
      seen.add(k); nodeOfKey.set(k, cur);
      inclusiveByFunction.set(k, (inclusiveByFunction.get(k) ?? 0) + us);
    }
  }
  const top = (source: Map<string, number>): CpuProfileFunctionEntry[] => [...source.entries()]
    .sort((a, b) => b[1] - a[1]).slice(0, topCount)
    .map(([k, us]) => {
      const node = nodeOfKey.get(k)!;
      const fn = node.callFrame.functionName ?? "";
      return { fn: safeText(fn === "" ? "(anonymous)" : fn, 80), file: shortScriptName(node.callFrame.url), line: Math.max(0, Math.trunc(node.callFrame.lineNumber ?? 0)) + 1, ms: Math.round(us / 1000) };
    });
  return {
    windowMs: Math.round(Math.max(0, profile.endTime - profile.startTime) / 1000),
    busyMs: Math.round(busyUs / 1000), idleMs: Math.round(idleUs / 1000), gcMs: Math.round(gcUs / 1000),
    busyMsPerMinute: perMinuteUs.map((us) => Math.round((us ?? 0) / 1000)),
    topSelf: top(new Map([...selfByFunction].filter(([k]) => !NON_WORK.has(k.split("\u0000")[0]!) || k.startsWith("(garbage collector)")))),
    topInclusiveApp: top(inclusiveByFunction),
  };
}

export interface StartupCpuProfiler { start(): void; stop(): void }
export type TimerHandle = { unref?: () => unknown };

export interface StartupCpuProfilerOptions {
  /** How long the profiler stays on after start. Default 20 minutes. */
  readonly windowMs?: number;
  /** Sampling interval in microseconds. Default 5000 (5 ms): seconds-long stalls are far above it. */
  readonly samplingIntervalUs?: number;
  readonly onSummary: (summary: StartupCpuProfileSummary) => void;
  readonly onUnavailable?: () => void;
  /** Test hook: replaces the inspector session. */
  readonly createSession?: () => ProfilerSession;
  readonly setTimer?: (fn: () => void, ms: number) => TimerHandle;
  readonly clearTimer?: (timer: TimerHandle) => void;
}

export interface ProfilerSession {
  connect(): void;
  disconnect(): void;
  post(method: string, params: object | undefined, callback: (error: Error | null, result?: unknown) => void): void;
}

export function createStartupCpuProfiler(options: StartupCpuProfilerOptions): StartupCpuProfiler {
  const windowMs = options.windowMs ?? 20 * 60_000;
  const interval = options.samplingIntervalUs ?? 5_000;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((t: TimerHandle) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let session: ProfilerSession | undefined; let timer: TimerHandle | undefined; let running = false;
  const post = (method: string, params?: object): Promise<unknown> => new Promise((resolve, reject) => {
    session!.post(method, params, (error, result) => (error != null ? reject(error) : resolve(result)));
  });
  const finish = async (): Promise<void> => {
    if (!running || session == null) return;
    running = false;
    if (timer != null) { clearTimer(timer); timer = undefined; }
    try {
      const result = await post("Profiler.stop") as { profile?: CpuProfileLike } | undefined;
      if (result?.profile != null) options.onSummary(summarizeCpuProfile(result.profile));
    } catch { options.onUnavailable?.(); } finally { try { session.disconnect(); } catch { /* already closed */ } session = undefined; }
  };
  return {
    start() {
      if (running || session != null) return;
      try {
        session = options.createSession?.() ?? (new Session() as unknown as ProfilerSession);
        session.connect();
        running = true;
        void (async () => {
          try {
            await post("Profiler.enable"); await post("Profiler.setSamplingInterval", { interval }); await post("Profiler.start");
            if (!running) return;
            timer = setTimer(() => { void finish(); }, windowMs); timer.unref?.();
          } catch { running = false; options.onUnavailable?.(); try { session?.disconnect(); } catch { /* ignore */ } session = undefined; }
        })();
      } catch { running = false; session = undefined; options.onUnavailable?.(); }
    },
    stop() { void finish(); },
  };
}
