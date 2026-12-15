/**
 * Pure model for the dot sphere on "지금" (구체B, owner-named design 2026-12-12). A calm dot sphere with a thin rim. Two kinds of motion:
 * idle (slow turning, a dim twinkle and a thin scan band; only while live data is present and motion is allowed) and events that are
 * tied to real server values: a market tick when the last-market-event timestamp advances (a lime dot lands, a ring spreads, nearby
 * dots light) and a fill effect when the PAPER fill count rises (mint, strong). No event, no effect. Presentation only.
 */
export type V3 = readonly [number, number, number];

export const DOT_COUNT = 1200;
export const DOT_TILT = 0.38;
export const DOT_CAMERA = 4.2;
/** Market tick: seconds to drop onto the surface, then seconds the landing ring and wave last. */
export const TICK_DROP_S = 0.5;
export const TICK_RING_S = 1.5;
export const MAX_TICKS = 6;
/** Timestamps closer than this are one tick, so a busy market is a few landings, not a flood. */
export const TICK_MIN_GAP_MS = 180;
/** Fill effect: seconds of lock-on, then seconds of burst. */
export const FILL_LOCK_S = 0.45;
export const FILL_TOTAL_S = 7;
export const MAX_FILLS = 3;

export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const norm = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Evenly spread points on the unit sphere (Fibonacci lattice), the same every time. */
export function fibonacciDots(n: number = DOT_COUNT): readonly V3[] {
  const out: V3[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i += 1) {
    const y = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(1 - y * y);
    out.push([Math.cos(golden * i) * r, y, Math.sin(golden * i) * r]);
  }
  return out;
}
const DOTS: readonly V3[] = fibonacciDots();

export interface Projected { readonly x: number; readonly y: number; readonly z: number; readonly k: number; readonly ry: number }
/** Yaw, tilt and perspective. z > 0 faces the viewer; ry is the turned height (-1..1), used by the scan band. */
export function project(v: V3, yaw: number, cx: number, cy: number, scale: number): Projected {
  const cyw = Math.cos(yaw), syw = Math.sin(yaw);
  const x = v[0] * cyw + v[2] * syw, z1 = -v[0] * syw + v[2] * cyw;
  const y = v[1] * Math.cos(DOT_TILT) - z1 * Math.sin(DOT_TILT), z = v[1] * Math.sin(DOT_TILT) + z1 * Math.cos(DOT_TILT);
  const k = DOT_CAMERA / (DOT_CAMERA - z);
  return { x: cx + x * scale * k, y: cy - y * scale * k, z, k, ry: y };
}
export function apparentRadius(scale: number): number {
  return scale * (DOT_CAMERA / Math.sqrt(DOT_CAMERA * DOT_CAMERA - 1));
}

/** True only when a newer, finite market-event timestamp than the previous one arrived. The first value seen never ticks. */
export function marketTickAdvanced(previous: number | null, next: number | null): boolean {
  if (previous == null || next == null) return false;
  if (!Number.isFinite(previous) || !Number.isFinite(next)) return false;
  return next > previous;
}
/** True only when the fill count really rose (both counts known, whole numbers, next above previous). The first value seen never fires. */
export function fillAdvanced(previous: number | null, next: number | null): boolean {
  if (previous == null || next == null) return false;
  if (!Number.isSafeInteger(previous) || !Number.isSafeInteger(next)) return false;
  return next > previous;
}

export type TickKind = 0 | 1 | 2 | 3;
export interface Tick { readonly born: number; readonly kind: TickKind; readonly target: V3; readonly dir: V3 }

/** Deterministic landing spot, variant and arc direction from the event's own timestamp (no random source: same event, same motion). */
export function tickFor(eventAt: number, bornMs: number): Tick {
  const e = Math.abs(Math.floor(eventAt));
  const i = e % DOTS.length;
  return { born: bornMs, kind: (e % 4) as TickKind, target: DOTS[i]!, dir: DOTS[(i * 7 + 13) % DOTS.length]! };
}

/** Adds a tick unless the previous one is too recent; keeps at most MAX_TICKS and drops finished ones. */
export function pushTick(ticks: readonly Tick[], tick: Tick): readonly Tick[] {
  const live = ticks.filter((t) => tick.born - t.born < (TICK_DROP_S + TICK_RING_S) * 1000);
  const last = live[live.length - 1];
  if (last != null && tick.born - last.born < TICK_MIN_GAP_MS) return live;
  return [...live, tick].slice(-MAX_TICKS);
}

/** 'drop' 0..1 while the dot falls onto the surface, then 'ring' 0..1 while the ring and wave run, then null. */
export function tickPhase(tick: Tick, nowMs: number): { readonly kind: "drop" | "ring"; readonly t: number } | null {
  const s = (nowMs - tick.born) / 1000;
  if (s < 0) return null;
  if (s < TICK_DROP_S) return { kind: "drop", t: s / TICK_DROP_S };
  if (s < TICK_DROP_S + TICK_RING_S) return { kind: "ring", t: (s - TICK_DROP_S) / TICK_RING_S };
  return null;
}

/** Brightness 0..1 a dot gets from a landing wave `ageS` seconds old: a narrow band travelling away over the surface that fades. */
export function waveLight(d: V3, target: V3, ageS: number): number {
  const ang = Math.acos(Math.max(-1, Math.min(1, dot(d, target))));
  return Math.exp(-((ang - ageS * 1.5) ** 2) / 0.006) * Math.max(0, 1 - ageS / TICK_RING_S);
}
/** Colour ramp position of a wave dot: +1 the leading edge (aqua), 0 the body (lime), -1 the tail (white). */
export function waveTone(d: V3, target: V3, ageS: number): -1 | 0 | 1 {
  const ang = Math.acos(Math.max(-1, Math.min(1, dot(d, target))));
  const rel = (ang - ageS * 1.5) / 0.12;
  return rel > 0.25 ? 1 : rel < -0.25 ? -1 : 0;
}

export interface FillFx { readonly born: number; readonly target: V3 }
/** A fill's landing spot is placed on the front of the sphere from its own time, so the effect is always visible. */
export function fillFor(bornMs: number): FillFx {
  const i = Math.abs(Math.floor(bornMs / 7)) % DOTS.length;
  const d = DOTS[i]!;
  return { born: bornMs, target: norm([d[0] * 0.8, Math.abs(d[1]) * 0.5 + 0.1, Math.abs(d[2]) * 0.6 + 0.5]) };
}
export function pushFill(fills: readonly FillFx[], fx: FillFx): readonly FillFx[] {
  return [...fills.filter((f) => fx.born - f.born < FILL_TOTAL_S * 1000), fx].slice(-MAX_FILLS);
}
/** 'lock' 0..1 while the aiming ring closes in, then 'burst' seconds since impact, then null. */
export function fillPhase(fx: FillFx, nowMs: number): { readonly kind: "lock" | "burst"; readonly t: number } | null {
  const s = (nowMs - fx.born) / 1000;
  if (s < 0 || s >= FILL_TOTAL_S) return null;
  return s < FILL_LOCK_S ? { kind: "lock", t: s / FILL_LOCK_S } : { kind: "burst", t: s - FILL_LOCK_S };
}
/** Mint light 0..1 a dot gets from the fill wave `burstS` seconds after impact: faster and wider than a market wave. */
export function fillWave(d: V3, target: V3, burstS: number): number {
  if (burstS < 0 || burstS > 2.2) return 0;
  const ang = Math.acos(Math.max(-1, Math.min(1, dot(d, target))));
  return Math.exp(-((ang - burstS * 2.4) ** 2) / 0.05) * Math.max(0, 1 - burstS / 2.2);
}

/** Yaw (radians) for a time; the sphere turns only while live and allowed to move. */
export function dotYaw(seconds: number, live: boolean, moving: boolean): number {
  if (!live || !moving || !Number.isFinite(seconds)) return 0.6;
  return 0.6 + seconds * 0.14;
}
/** Dim twinkle 0..1 for a dot; every third dot shares a phase so drawing stays three batches. */
export function twinkle(group: number, seconds: number): number {
  return 0.5 + 0.5 * Math.sin(seconds * 1.1 + group * 2.1);
}
/** Height (-1..1) of the thin scan band at a time. */
export function scanY(seconds: number): number {
  return Math.sin(seconds * 0.38) * 0.92;
}
export function scanLight(ry: number, seconds: number): number {
  return Math.exp(-((ry - scanY(seconds)) ** 2) / 0.006);
}

/** Latitudes (radians) of the faint parallels drawn on the sphere (구체B mock: five quiet lines). */
export const DOT_LATITUDES: readonly number[] = Object.freeze([-1.0, -0.5, 0, 0.5, 1.0]);
/** Points of one parallel, front half only is drawn by the caller (z > 0). Deterministic. */
export function parallelPoints(lat: number, steps = 48): readonly V3[] {
  const out: V3[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const th = (i / steps) * Math.PI * 2;
    out.push([Math.cos(lat) * Math.cos(th), Math.sin(lat), Math.cos(lat) * Math.sin(th)]);
  }
  return out;
}

/** 70 specks of dust on a loose shell around the sphere (구체B mock), deterministic so every frame and every device agree. */
export const DOT_DUST: readonly V3[] = Object.freeze((() => {
  let seed = 20261214;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const out: V3[] = [];
  for (let i = 0; i < 70; i += 1) {
    const u = rnd() * 2 - 1, th = rnd() * Math.PI * 2, r = 1.3 + rnd() * 0.5, s = Math.sqrt(1 - u * u);
    out.push([r * s * Math.cos(th), r * u, r * s * Math.sin(th)]);
  }
  return out;
})());

/** 24 hour sectors around the sphere (구체B, reference image: dots that rise off the surface in patches). */
export const RELIEF_SECTORS = 24;
export interface ReliefSectors { readonly decision: readonly number[]; readonly order: readonly number[] }
/**
 * Turns the server's hourly counts (decisions, orders) into 0..1 heights per sector. A missing count is 0 height (nothing rises), never a
 * made-up bump. Heights are scaled by the larger of the two maxima so the two can be compared.
 */
export function buildRelief(rows: readonly { readonly hour: number; readonly decisionCount: number | null; readonly orderCount: number | null }[]): ReliefSectors | null {
  const decision = new Array<number>(RELIEF_SECTORS).fill(0), order = new Array<number>(RELIEF_SECTORS).fill(0);
  let peak = 0;
  for (const r of rows) {
    if (!Number.isInteger(r.hour) || r.hour < 0 || r.hour >= RELIEF_SECTORS) continue;
    const d = r.decisionCount != null && Number.isFinite(r.decisionCount) && r.decisionCount > 0 ? r.decisionCount : 0;
    const o = r.orderCount != null && Number.isFinite(r.orderCount) && r.orderCount > 0 ? r.orderCount : 0;
    decision[r.hour] = d; order[r.hour] = o; peak = Math.max(peak, d, o);
  }
  if (peak === 0) return null;
  return Object.freeze({ decision: Object.freeze(decision.map((v) => v / peak)), order: Object.freeze(order.map((v) => v / peak)) });
}
/** The hour sector (0..23) a dot belongs to, by its longitude on the unturned sphere. */
export function sectorOf(v: V3): number {
  const th = Math.atan2(v[2], v[0]);
  return Math.min(RELIEF_SECTORS - 1, Math.floor(((th + Math.PI) / (Math.PI * 2)) * RELIEF_SECTORS));
}

/**
 * Ambient relief (reference image, owner 2026-12-15): six soft patches drift slowly over the sphere and lift the dots under them. This is an
 * illustration that keeps the sphere alive while the server reports no decisions or orders; it carries NO value and is drawn in the quiet ice
 * tone, never in the order or loss colours. 0..1 per dot.
 */
const PATCHES: readonly { readonly a: number; readonly b: number; readonly w: number }[] = Object.freeze([
  { a: 0.4, b: 0.35, w: 0.045 }, { a: 1.9, b: -0.5, w: -0.06 }, { a: 3.3, b: 0.1, w: 0.05 },
  { a: 4.4, b: 0.7, w: -0.04 }, { a: 5.5, b: -0.2, w: 0.07 }, { a: 2.6, b: 0.95, w: -0.055 },
]);
export function ambientRise(v: V3, seconds: number): number {
  let best = 0;
  for (const p of PATCHES) {
    const a = p.a + p.w * seconds, cb = Math.cos(p.b);
    const c: V3 = [Math.cos(a) * cb, Math.sin(p.b), Math.sin(a) * cb];
    const t = (v[0] * c[0] + v[1] * c[1] + v[2] * c[2] - 0.9) / 0.1;
    if (t > best) best = t;
  }
  return best <= 0 ? 0 : Math.min(1, best) ** 1.2;
}
