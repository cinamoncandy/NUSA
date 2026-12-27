/**
 * The calm water under the dot sphere of 지금 (owner choice "가. 잔잔한 물결", 2026-12-27). Pure geometry and timing: no clock of its own, no
 * random source. The surface itself stands still; a ripple exists only because a real server value advanced. All lengths are fractions of the
 * sphere's own square, so the water stays below the sphere on every width.
 */
export type RippleKind = "TICK" | "FILL";
export interface Ripple { readonly kind: RippleKind; readonly born: number; /** Centre on the surface, -1 left edge to 1 right edge. */ readonly at: number }
export interface WaterFrame { readonly width: number; readonly top: number; readonly height: number; readonly cx: number; readonly cy: number; readonly rx: number; readonly ry: number }
export interface Ellipse { readonly cx: number; readonly cy: number; readonly rx: number; readonly ry: number; readonly opacity: number }

const TOP = 0.815;
const CENTRE = 0.912;
const HALF_WIDTH = 0.42;
/** How flat the surface looks. */
const FLAT = 0.165;
export const TICK_RIPPLE_MS = 2_200;
export const FILL_RIPPLE_MS = 3_600;
/** Many market events a second still give one calm ripple at a time. */
export const TICK_RIPPLE_GAP_MS = 1_100;
export const MAX_RIPPLES = 4;

export function waterFrame(size: number): WaterFrame | null {
  if (!Number.isFinite(size) || size < 120) return null;
  const top = size * TOP, rx = size * HALF_WIDTH;
  return Object.freeze({ width: size, top, height: size - top, cx: size / 2, cy: size * CENTRE - top, rx, ry: rx * FLAT });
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

/** The rings of one ripple now: two for a market event, three wider ones for a PAPER fill. They stay inside the water. */
export function rippleRings(ripple: Ripple, now: number, frame: WaterFrame): readonly Ellipse[] {
  const t = ripplePhase(ripple, now);
  if (t == null) return Object.freeze([]);
  const fill = ripple.kind === "FILL", cx = frame.cx + ripple.at * frame.rx;
  const limit = Math.min(frame.rx - Math.abs(cx - frame.cx), frame.rx * (fill ? 1 : 0.42));
  const rings: Ellipse[] = [];
  for (let i = 0; i < (fill ? 3 : 2); i += 1) {
    const local = (t - i * 0.14) / (1 - i * 0.14);
    if (local <= 0) continue;
    const rx = limit * (1 - (1 - local) ** 2);
    rings.push(Object.freeze({ cx, cy: frame.cy, rx, ry: rx * FLAT, opacity: (1 - local) * (fill ? 0.85 : 0.7) * (1 - i * 0.28) }));
  }
  return Object.freeze(rings);
}

/** Broken arcs of the still surface: [radius share, start degree, sweep degrees, opacity]. */
export const STILL_ARCS: readonly (readonly [number, number, number, number])[] = Object.freeze([
  [0.24, 200, 210, 0.36], [0.24, 60, 95, 0.3], [0.48, 150, 130, 0.27], [0.48, 310, 120, 0.24], [0.48, 88, 40, 0.2], [0.74, 175, 85, 0.17], [0.74, 330, 95, 0.16], [0.74, 95, 55, 0.13],
] as const);

export interface Glint { readonly x: number; readonly y: number; readonly half: number; readonly bright: boolean }
/** Short flat glints, placed once by a fixed rule and denser near the middle. */
export function waterGlints(frame: WaterFrame, count = 34): readonly Glint[] {
  const out: Glint[] = [];
  for (let i = 0; i < count; i += 1) {
    const angle = i * 2.399963, d = Math.sqrt((i + 0.5) / count) * 0.94;
    const half = frame.rx * (0.03 + 0.09 * (((i * 7) % 11) / 10)) * (1 - d * 0.5);
    const x = frame.cx + Math.cos(angle) * d * frame.rx;
    out.push(Object.freeze({ x: Math.min(frame.cx + frame.rx - half, Math.max(frame.cx - frame.rx + half, x)), y: frame.cy + Math.sin(angle) * d * frame.ry, half, bright: d < 0.5 }));
  }
  return Object.freeze(out);
}
