/**
 * The water under the dot sphere of 지금: a calm lake that mirrors the sphere and surges when a price or a fill arrives (owner 2026-12-29). Pure
 * geometry and timing: no clock of its own, no random source. The calm swell runs on the sphere's own turn, so it comes to rest with the sphere; a
 * ring and a surge exist only because a real server value advanced. All lengths are fractions of the sphere's own square.
 */
import { apparentRadius } from "./dotSphereModel";
import type { DrawnDot, DrawnSphere } from "./sphereMotionModel";

export type RippleKind = "TICK" | "FILL";
export interface Ripple { readonly kind: RippleKind; readonly born: number; /** Centre on the surface, -1 left edge to 1 right edge. */ readonly at: number }
export interface WaterFrame {
  /** Drawn width, and the side of the sphere's square that every length comes from. */
  readonly width: number; readonly size: number;
  /** Where the water begins in the sphere's square, and how high it is; it reaches `room` below the square. */
  readonly top: number; readonly height: number; readonly room: number;
  /** The sphere in water coordinates: its middle, its radius and the line it is mirrored at. */
  readonly cx: number; readonly ballY: number; readonly radius: number; readonly line: number;
}

const TOP = 0.75;
const ROOM = 0.09;
/** Gap between the sphere and the water (share of the square). */
const GAP = 0.012;
/** The mirrored sphere is this much lower than the real one, because the water is seen at a slant. */
export const SQUASH = 0.36;
/** Height of the calm swell and of the surge, and how far their slope pushes the mirror sideways and along the view (share of the square). */
export const SWELL_HEIGHT = 0.17;
export const SURGE_HEIGHT = 0.95;
export const PUSH_X = 0.06;
export const PUSH_Y = 0.03;
/** How flat a ring on the water looks. */
export const RING_FLAT = 0.3;
export const TICK_RIPPLE_MS = 2_800;
export const FILL_RIPPLE_MS = 4_200;
/** How long the water surges after an event; the ring on it is gone before that. */
export const TICK_SURGE_MS = 4_500;
export const FILL_SURGE_MS = 8_000;
/** Many market events a second still give one calm ripple at a time. */
export const TICK_RIPPLE_GAP_MS = 1_100;
export const MAX_RIPPLES = 4;

/** The water of a sphere of `size`; with more room beside it (`wide`) it reaches further to both sides. */
export function waterFrame(size: number, wide: number = size): WaterFrame | null {
  if (!Number.isFinite(size) || size < 120) return null;
  const width = Math.max(size, Math.min(size * 1.3, Number.isFinite(wide) ? wide : size)), top = size * TOP, room = size * ROOM, radius = apparentRadius(size * 0.33);
  return Object.freeze({ width, size, top, height: size - top + room, room, cx: width / 2, ballY: size / 2 - top, radius, line: size / 2 + radius + size * GAP - top });
}

/** The ripple of a market event: its place comes from the event's own time, so the same event always lands on the same spot. */
export function tickRipple(eventAt: number, born: number): Ripple {
  const step = Math.abs(Math.floor(eventAt / 1_000)) % 97;
  return Object.freeze({ kind: "TICK", born, at: ((step * 61) % 97) / 96 * 1.1 - 0.55 });
}
export const fillRipple = (born: number): Ripple => Object.freeze({ kind: "FILL", born, at: 0 });

/** Age from 0 to 1, or null when it has not started or is over. */
export function ripplePhase(ripple: Ripple, now: number): number | null {
  const t = (now - ripple.born) / (ripple.kind === "FILL" ? FILL_RIPPLE_MS : TICK_RIPPLE_MS);
  return Number.isFinite(t) && t >= 0 && t < 1 ? t : null;
}

/** 0 to 1 through the surge of an event, or null when it has not started or is over. */
function surgePhase(ripple: Ripple, now: number): number | null {
  const t = (now - ripple.born) / (ripple.kind === "FILL" ? FILL_SURGE_MS : TICK_SURGE_MS);
  return Number.isFinite(t) && t >= 0 && t < 1 ? t : null;
}
/** True while an event still moves the water. */
export const rippleAlive = (ripple: Ripple, now: number): boolean => surgePhase(ripple, now) != null;

/** The surge now: how strong it is (0 for the calm lake) and its own running time in seconds, because the sphere may stand still under a fill. */
export interface Surge { readonly strength: number; readonly seconds: number }
export const NO_SURGE: Surge = Object.freeze({ strength: 0, seconds: 0 });
/** It rises within half a second and dies away. A fill moves far more water than a price; of each kind only the strongest counts, so a busy market does not add up. */
export function surgeOf(ripples: readonly Ripple[], now: number, since: number): Surge {
  const most = { TICK: 0, FILL: 0 };
  for (const r of ripples) {
    const t = surgePhase(r, now);
    if (t != null) most[r.kind] = Math.max(most[r.kind], (1 - Math.exp(-(((now - r.born) / 450) ** 2))) * (1 - t) ** 2 * (1 + t) * (r.kind === "FILL" ? 1.5 : 0.6));
  }
  const strength = Math.min(1.7, most.TICK + most.FILL);
  return strength > 0 ? { strength, seconds: (now - since) / 1000 } : NO_SURGE;
}

export function pushRipple(ripples: readonly Ripple[], next: Ripple): readonly Ripple[] {
  const alive = ripples.filter((r) => rippleAlive(r, next.born));
  if (next.kind === "TICK" && alive.some((r) => r.kind === "TICK" && next.born - r.born < TICK_RIPPLE_GAP_MS)) return Object.freeze(alive);
  const all = [...alive, next];
  if (all.length <= MAX_RIPPLES) return Object.freeze(all);
  // Room is made by the oldest market ripple; a fill gives way only to newer fills.
  const drop = Math.max(0, all.findIndex((r) => r.kind === "TICK"));
  return Object.freeze(all.filter((_, i) => i !== drop));
}

/** One ring on the water now: middle, radius, and height from 1 down to 0. `height` is 0 for an empty place. */
export interface Ring { readonly x: number; readonly y: number; readonly radius: number; readonly height: number; readonly fill: boolean }
export function ringOf(ripple: Ripple, now: number, frame: WaterFrame): Ring | null {
  const t = ripplePhase(ripple, now);
  if (t == null) return null;
  const fill = ripple.kind === "FILL", reach = frame.size * (fill ? 0.62 : 0.36);
  return Object.freeze({ x: frame.cx + ripple.at * frame.size * 0.4, y: frame.line + frame.height * 0.2, radius: reach * (1 - (1 - t) ** 1.8), height: (1 - t) ** 1.4 * Math.min(1, t / 0.06) * (fill ? 1 : 0.7), fill });
}

export type Wave = readonly [number, number, number, number];
/** The calm lake: [across, along the view, speed, share]. The drawing in waterShader.ts uses the same numbers. */
export const CALM_WAVES: readonly Wave[] = Object.freeze([[0.9, 9, 0.7, 0.34], [-1.8, 15, 1, 0.3], [3.1, 25, -1.4, 0.24], [-4.6, 40, 1.9, 0.18]] as const);
/** The surge: long and smooth, so the mirror sways as one piece instead of tearing. */
export const SURGE_WAVES: readonly Wave[] = Object.freeze([[2, 3.2, 1.7, 0.4], [-2.8, 4.6, 2.2, 0.34], [3.4, 7.5, -2.9, 0.2], [-5, 14, 3.8, 0.1]] as const);
/** Slope of the water at one point, across and along the view. Nearer water moves more; `swell` is how much of the calm swell there is now. */
export function slopeAt(x: number, y: number, frame: WaterFrame, seconds: number, rings: readonly Ring[] = [], swell = 1, surge: Surge = NO_SURGE): readonly [number, number] {
  const near = Math.max(0, Math.min(1, y / frame.height)), depth = 1 / (near + 0.3), across = (x - frame.cx) / frame.size * depth * 1.7, crowd = depth * depth / frame.height;
  let sx = 0, sy = 0;
  const add = (waves: readonly Wave[], at: number, height: number): void => {
    if (height === 0) return;
    const bend = 0.6 * Math.sin(1.7 * across - 0.4 * at), strength = (0.5 + 0.5 * near) * height * 1.6;
    for (const [a, b, speed, share] of waves) { const l = Math.hypot(a, b), wave = Math.cos(a * across + b * depth + speed * at + bend) * share / (1 + (b * crowd * 1.6) ** 2) * strength; sx += wave * a / l; sy += wave * b / l; }
  };
  add(CALM_WAVES, seconds, swell * SWELL_HEIGHT);
  add(SURGE_WAVES, surge.seconds, surge.strength * SURGE_HEIGHT);
  for (const r of rings) {
    const dx = x - r.x, dy = (y - r.y) / RING_FLAT, far = Math.hypot(dx, dy) || 1, off = (far - r.radius) / (frame.size * 0.035);
    const push = Math.sin(off * 2.2) * Math.exp(-off * off * 0.35) * r.height * 0.35;
    sx += push * dx / far; sy += push * dy / far;
  }
  return [sx, sy];
}

export interface Streak { readonly x: number; readonly y: number; readonly half: number; readonly opacity: number }
/** Where a dot of the sphere shows on the water, pushed about by the slope there; null when it is not above the water or lies outside. */
export function mirrored(x: number, y: number, frame: WaterFrame, seconds: number, rings: readonly Ring[] = [], swell = 1, surge: Surge = NO_SURGE): Streak | null {
  const above = frame.line - y;
  if (!(above > 1)) return null;
  const base = frame.line + above * SQUASH;
  if (base >= frame.height * 0.985) return null;
  const [sx, sy] = slopeAt(x, base, frame, seconds, rings, swell, surge), near = base / frame.height;
  // The drawing looks up what lies a push further on, so a dot shows a push back; both then move as one picture.
  const at = { x: x - sx * frame.size * PUSH_X * (0.5 + near), y: base - sy * frame.size * PUSH_Y * (0.5 + near) };
  // On calm water a dot stays a dot; it is drawn out where the water moves, and it fades towards the lower edge.
  const fade = Math.max(0, 1 - ((base - frame.line) / (frame.height - frame.line)) ** 2.1);
  return { ...at, half: frame.size * (0.0004 + 0.005 * Math.abs(sy)), opacity: fade * (1.15 + 0.2 * Math.max(-1, Math.min(1, sy))) };
}

/** Time and strength of the calm swell come from the sphere: its rim turns half a radian for every second it moved, and it is calm while the sphere rests. */
export const swellOf = (sphere: DrawnSphere): { readonly seconds: number; readonly swell: number } => ({ seconds: sphere.rim * 2, swell: 0.4 + 0.6 * sphere.wake });

export interface StreakBatch { readonly color: string; readonly opacity: number; readonly width: number; readonly points: { x: number; y: number }[] }
const LEVELS = 6;
/** The mirrored dots as pairs of line ends, in a few batches of one colour and brightness, so a frame is a handful of drawing calls. */
export function mirrorBatches(dots: readonly DrawnDot[], frame: WaterFrame, seconds: number, rings: readonly Ring[], swell: number, surge: Surge = NO_SURGE): readonly StreakBatch[] {
  const batches = new Map<string, StreakBatch>(), side = (frame.width - frame.size) / 2;
  for (const dot of dots) {
    const at = mirrored(dot.x + side, dot.y - frame.top, frame, seconds, rings, swell, surge);
    if (at == null) continue;
    const level = Math.round(Math.min(1, dot.opacity * at.opacity) * LEVELS);
    if (level === 0) continue;
    const key = `${dot.color}${level}`, batch = batches.get(key) ?? { color: dot.color, opacity: level / LEVELS, width: 0.9 + level / LEVELS, points: [] };
    batch.points.push({ x: at.x - at.half, y: at.y }, { x: at.x + at.half, y: at.y });
    batches.set(key, batch);
  }
  return [...batches.values()];
}

/** Everything the drawing of the surface needs (waterShader.ts), under the names it uses there. */
export function waterUniforms(frame: WaterFrame, sphere: DrawnSphere, rings: readonly Ring[], surge: Surge = NO_SURGE): Record<string, number | number[]> {
  const { seconds, swell } = swellOf(sphere), places = Array.from({ length: MAX_RIPPLES }, (_, i) => rings[i]);
  return {
    res: [frame.width, frame.height], size: frame.size, ball: [frame.cx, frame.line, frame.radius, frame.ballY], time: seconds, swell, surge: surge.strength, beat: surge.seconds, glow: sphere.glow, body: sphere.body, rim: sphere.rim,
    ring: places.flatMap((r) => (r == null ? [0, 0, 0, 0] : [r.x, r.y, r.radius, r.height])), kind: places.map((r) => (r?.fill ? 1 : 0)),
  };
}
