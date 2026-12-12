/**
 * Pure model for the orbit sphere on "지금" (궤도B, owner-chosen design 2026-12-12). A dot sphere with two tilted orbit rings and data
 * packets running on them. The only event motion is a market tick: when the server's last-market-event timestamp really advances, a
 * lime grain leaves the lime ring, dives into the sphere surface and sends a short wave over the dots. No event, no tick; the packets on
 * the rings are an idle "the system is live" motion and are drawn only while live data is present. Presentation only.
 */
export type V3 = readonly [number, number, number];

export const ORBIT_DOT_COUNT = 700;
export const ORBIT_TILT = 0.38;
export const ORBIT_CAMERA = 4.2;
/** Seconds a market tick takes from the ring to the surface, then the wave on the surface. */
export const TICK_DIVE_S = 0.42;
export const TICK_WAVE_S = 1.1;
export const MAX_TICKS = 6;
/** A burst of timestamps closer than this is one tick, so a busy market is a few grains, not a flood. */
export const TICK_MIN_GAP_MS = 180;

export interface OrbitRing { readonly normal: V3; readonly radius: number; readonly spin: number; readonly packets: readonly number[]; readonly lime: boolean }

const norm = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Evenly spread points on the unit sphere (Fibonacci lattice), the same every time. */
export function fibonacciDots(n: number = ORBIT_DOT_COUNT): readonly V3[] {
  const out: V3[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i += 1) {
    const y = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(1 - y * y);
    out.push([Math.cos(golden * i) * r, y, Math.sin(golden * i) * r]);
  }
  return out;
}

/** Two rings: the lime ring is the one market ticks leave from. Packet phases are fixed fractions of a turn. */
export const ORBIT_RINGS: readonly OrbitRing[] = Object.freeze([
  { normal: norm([0.25, 1, 0.18]), radius: 1.3, spin: 0.32, packets: [0.05, 0.38, 0.71], lime: true },
  { normal: norm([-0.7, 1, 0.35]), radius: 1.46, spin: -0.22, packets: [0.2, 0.62], lime: false },
]);

/** Point on a ring at angle theta (radians) in the sphere's own frame. */
export function ringPoint(ring: OrbitRing, theta: number): V3 {
  const u = norm(cross(ring.normal, Math.abs(ring.normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  const v = cross(ring.normal, u);
  return [(u[0] * Math.cos(theta) + v[0] * Math.sin(theta)) * ring.radius, (u[1] * Math.cos(theta) + v[1] * Math.sin(theta)) * ring.radius, (u[2] * Math.cos(theta) + v[2] * Math.sin(theta)) * ring.radius];
}

export interface Projected { readonly x: number; readonly y: number; readonly z: number; readonly k: number }
/** Yaw, tilt and perspective. z > 0 faces the viewer. */
export function project(v: V3, yaw: number, cx: number, cy: number, scale: number): Projected {
  const cyw = Math.cos(yaw), syw = Math.sin(yaw);
  const x = v[0] * cyw + v[2] * syw, z1 = -v[0] * syw + v[2] * cyw;
  const y = v[1] * Math.cos(ORBIT_TILT) - z1 * Math.sin(ORBIT_TILT), z = v[1] * Math.sin(ORBIT_TILT) + z1 * Math.cos(ORBIT_TILT);
  const k = ORBIT_CAMERA / (ORBIT_CAMERA - z);
  return { x: cx + x * scale * k, y: cy - y * scale * k, z, k };
}

/** Apparent radius of the sphere under the perspective, in the same units as `scale`. */
export function apparentRadius(scale: number): number {
  return scale * (ORBIT_CAMERA / Math.sqrt(ORBIT_CAMERA * ORBIT_CAMERA - 1));
}

/** True only when a newer, finite market-event timestamp than the previous one arrived. The first value seen never ticks. */
export function marketTickAdvanced(previous: number | null, next: number | null): boolean {
  if (previous == null || next == null) return false;
  if (!Number.isFinite(previous) || !Number.isFinite(next)) return false;
  return next > previous;
}

export interface Tick { readonly born: number; readonly ringAngle: number; readonly target: V3 }

/** Deterministic landing spot and ring angle from the tick's own timestamp (no random source: same event, same motion). */
export function tickFor(eventAt: number, bornMs: number): Tick {
  const dots = DOTS_CACHE;
  const i = Math.abs(Math.floor(eventAt)) % dots.length;
  return { born: bornMs, ringAngle: ((Math.abs(Math.floor(eventAt / 7)) % 628) / 100), target: dots[i]! };
}
const DOTS_CACHE: readonly V3[] = fibonacciDots();

/** Adds a tick unless the previous one is too recent; keeps at most MAX_TICKS and drops finished ones. */
export function pushTick(ticks: readonly Tick[], tick: Tick): readonly Tick[] {
  const live = ticks.filter((t) => tick.born - t.born < (TICK_DIVE_S + TICK_WAVE_S) * 1000);
  const last = live[live.length - 1];
  if (last != null && tick.born - last.born < TICK_MIN_GAP_MS) return live;
  return [...live, tick].slice(-MAX_TICKS);
}

/** Phase of a tick at `nowMs`: 'dive' 0..1 while it flies, then 'wave' 0..1 on the surface, then null when finished. */
export function tickPhase(tick: Tick, nowMs: number): { readonly kind: "dive" | "wave"; readonly t: number } | null {
  const s = (nowMs - tick.born) / 1000;
  if (s < 0) return null;
  if (s < TICK_DIVE_S) return { kind: "dive", t: s / TICK_DIVE_S };
  if (s < TICK_DIVE_S + TICK_WAVE_S) return { kind: "wave", t: (s - TICK_DIVE_S) / TICK_WAVE_S };
  return null;
}

/** Brightness 0..1 a dot gets from a wave that started at `target`: a narrow band that travels away over the surface and fades. */
export function waveLight(dot3: V3, target: V3, t: number): number {
  const ang = Math.acos(Math.max(-1, Math.min(1, dot(dot3, target))));
  const front = t * 2.2;
  return Math.exp(-((ang - front) ** 2) / 0.02) * Math.max(0, 1 - t);
}

/** Position of a ring packet 0..1 of a turn, plus a short trail behind it. */
export function packetAngle(ring: OrbitRing, phase: number, seconds: number): number {
  return (phase + seconds * ring.spin * 0.22) * Math.PI * 2;
}

/** Yaw (radians) for a time; the sphere turns only while live and allowed to move. */
export function orbitYaw(seconds: number, live: boolean, moving: boolean): number {
  if (!live || !moving || !Number.isFinite(seconds)) return 0.6;
  return 0.6 + seconds * 0.22;
}
