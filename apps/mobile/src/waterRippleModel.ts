/**
 * The water under the dot sphere of 지금 (owner 2026-12-28: it mirrors the sphere and swells). Pure geometry and timing: no clock of its own, no
 * random source. The swell runs on the sphere's own turn, so the water moves exactly when the sphere may move and comes to rest with it; a ring
 * exists only because a real server value advanced. All lengths are fractions of the sphere's own square.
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
const ROOM = 0.14;
/** Gap between the sphere and the water (share of the square). */
const GAP = 0.012;
/** The mirrored sphere is this much lower than the real one, because the water is seen at a slant. */
export const SQUASH = 0.5;
/** Height of the swell, and how far its slope pushes the mirror sideways and along the view (share of the square). */
export const SWELL_HEIGHT = 1.3;
export const PUSH_X = 0.055;
export const PUSH_Y = 0.036;
/** How flat a ring on the water looks. */
export const RING_FLAT = 0.3;
export const TICK_RIPPLE_MS = 2_800;
export const FILL_RIPPLE_MS = 4_200;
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

export function pushRipple(ripples: readonly Ripple[], next: Ripple): readonly Ripple[] {
  const alive = ripples.filter((r) => ripplePhase(r, next.born) != null);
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

/** The swell: [across, along the view, speed, share]. The drawing in waterShader.ts uses the same numbers. */
export const WAVES: readonly (readonly [number, number, number, number])[] = Object.freeze([[2.4, 8.5, 1.3, 0.3], [-5.6, 13, 1.9, 0.26], [9.5, 21, -2.5, 0.24], [-17, 33, 3.3, 0.2], [27, 46, -4.2, 0.17]] as const);
/** Slope of the water at one point, across and along the view, about -1 to 1. Nearer water swells more; `swell` is how much of it there is now. */
export function slopeAt(x: number, y: number, frame: WaterFrame, seconds: number, rings: readonly Ring[] = [], swell = 1): readonly [number, number] {
  const near = Math.max(0, Math.min(1, y / frame.height)), depth = 1 / (near + 0.3), across = (x - frame.cx) / frame.size * depth * 1.7, crowd = depth * depth / frame.height;
  let sx = 0, sy = 0;
  for (const [a, b, speed, share] of WAVES) { const wave = Math.cos(a * across + b * depth + speed * seconds + 0.6 * Math.sin(1.7 * across - 0.4 * seconds)) * share / (1 + (b * crowd * 1.6) ** 2); const l = Math.hypot(a, b); sx += wave * (a / l) * 1.6; sy += wave * (b / l) * 1.6; }
  const strength = (0.5 + 0.5 * near) * swell * SWELL_HEIGHT;
  sx *= strength; sy *= strength;
  for (const r of rings) {
    const dx = x - r.x, dy = (y - r.y) / RING_FLAT, far = Math.hypot(dx, dy) || 1, off = (far - r.radius) / (frame.size * 0.035);
    const push = Math.sin(off * 2.2) * Math.exp(-off * off * 0.35) * r.height * 0.8;
    sx += push * dx / far; sy += push * dy / far;
  }
  return [sx, sy];
}

export interface Streak { readonly x: number; readonly y: number; readonly half: number; readonly opacity: number }
/** Where a dot of the sphere shows on the water, pushed about by the slope there; null when it is not above the water or lies outside. */
export function mirrored(x: number, y: number, frame: WaterFrame, seconds: number, rings: readonly Ring[] = [], swell = 1): Streak | null {
  const above = frame.line - y;
  if (!(above > 1)) return null;
  const base = frame.line + above * SQUASH;
  if (base >= frame.height * 0.985) return null;
  const [sx, sy] = slopeAt(x, base, frame, seconds, rings, swell), near = base / frame.height;
  // The drawing looks up what lies a push further on, so a dot shows a push back; both then move as one picture.
  const at = { x: x - sx * frame.size * PUSH_X * (0.5 + near), y: base - sy * frame.size * PUSH_Y * (0.5 + near) };
  // The deeper it lies the longer and fainter it gets, as light on moving water does.
  const fade = Math.max(0, 1 - ((base - frame.line) / (frame.height - frame.line)) ** 1.9);
  return { ...at, half: frame.size * (0.001 + 0.011 * Math.abs(sy) + 0.003 * near), opacity: fade * (0.72 + 0.28 * Math.max(-1, Math.min(1, sy))) };
}

/** Time and strength of the swell come from the sphere: its rim turns half a radian for every second it moved, and it is calm while the sphere rests. */
export const swellOf = (sphere: DrawnSphere): { readonly seconds: number; readonly swell: number } => ({ seconds: sphere.rim * 2, swell: 0.4 + 0.6 * sphere.wake });

export interface StreakBatch { readonly color: string; readonly opacity: number; readonly width: number; readonly points: { x: number; y: number }[] }
const LEVELS = 6;
/** The mirrored dots as pairs of line ends, in a few batches of one colour and brightness, so a frame is a handful of drawing calls. */
export function mirrorBatches(dots: readonly DrawnDot[], frame: WaterFrame, seconds: number, rings: readonly Ring[], swell: number): readonly StreakBatch[] {
  const batches = new Map<string, StreakBatch>(), side = (frame.width - frame.size) / 2;
  for (const dot of dots) {
    const at = mirrored(dot.x + side, dot.y - frame.top, frame, seconds, rings, swell);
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
export function waterUniforms(frame: WaterFrame, sphere: DrawnSphere, rings: readonly Ring[]): Record<string, number | number[]> {
  const { seconds, swell } = swellOf(sphere), places = Array.from({ length: MAX_RIPPLES }, (_, i) => rings[i]);
  return {
    res: [frame.width, frame.height], size: frame.size, ball: [frame.cx, frame.line, frame.radius, frame.ballY], time: seconds, swell, glow: sphere.glow, body: sphere.body, rim: sphere.rim,
    ring: places.flatMap((r) => (r == null ? [0, 0, 0, 0] : [r.x, r.y, r.radius, r.height])), kind: places.map((r) => (r?.fill ? 1 : 0)),
  };
}
