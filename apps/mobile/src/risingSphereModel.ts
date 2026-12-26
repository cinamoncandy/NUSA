import { apparentRadius, fibonacciDots, project, tickFor, type Tick, type V3 } from "./dotSphereModel";
import type { Stage, StageState } from "./stageLineModel";

/**
 * Geometry of the rising sphere on "지금" (owner choice "가. 떠오르는 구체", 2026-12-27): the same dot sphere, large, with only its upper part in
 * view, and the four counted stages on an arc above it. Pure: no clock, no random source, no value of its own.
 */
export interface SphereFrame { readonly width: number; readonly height: number; readonly cx: number; readonly cy: number; readonly scale: number; readonly fadeFrom: number }

export const RISING_MAX_WIDTH = 560;
/** Space above the sphere for the arc and its labels. */
export const RISING_TOP = 96;
/** More dots than the small sphere, so the large surface keeps a similar grain. */
export const RISING_DOTS: readonly V3[] = fibonacciDots(1700);
const ARC_GAP = 18;
const NODE_ANGLES: readonly number[] = [-115.5, -98.5, -81.5, -64.5];

export function risingFrame(width: number): SphereFrame | null {
  if (!Number.isFinite(width) || width < 200) return null;
  const w = Math.min(Math.round(width), RISING_MAX_WIDTH);
  const scale = w * 0.77;
  const height = Math.round(RISING_TOP + w * 0.68);
  return Object.freeze({ width: w, height, cx: w / 2, cy: RISING_TOP + apparentRadius(scale), scale, fadeFrom: Math.round(RISING_TOP + w * 0.3) });
}

/** True for a projected point that is on the front and inside the visible part. */
export function inFrame(p: { readonly x: number; readonly y: number; readonly z: number }, frame: SphereFrame): boolean {
  return p.z >= 0 && p.x >= 0 && p.x <= frame.width && p.y <= frame.height;
}

/** A market tick lands where it can be seen: the first dot from the event's own spot on that is clearly inside the visible part now. */
export function risingTickFor(eventAt: number, bornMs: number, frame: SphereFrame, yaw: number): Tick {
  const base = tickFor(eventAt, bornMs);
  const start = Math.abs(Math.floor(eventAt)) % RISING_DOTS.length;
  for (let i = 0; i < RISING_DOTS.length; i += 1) {
    const candidate = RISING_DOTS[(start + i) % RISING_DOTS.length]!;
    const p = project(candidate, yaw, frame.cx, frame.cy, frame.scale);
    if (p.z > 0.15 && p.x > 24 && p.x < frame.width - 24 && p.y > RISING_TOP + 20 && p.y < frame.fadeFrom + 40) return { ...base, target: candidate };
  }
  return base;
}

/** The point on the surface that shows at a fixed place right of the middle, for the fill effect: always visible whatever the turn. */
export function risingFillTarget(frame: SphereFrame, yaw: number): V3 {
  const x = frame.cx + frame.width * 0.17, y = RISING_TOP + frame.width * 0.24;
  let best = RISING_DOTS[0]!, distance = Number.POSITIVE_INFINITY;
  for (const candidate of RISING_DOTS) {
    const p = project(candidate, yaw, frame.cx, frame.cy, frame.scale);
    if (p.z < 0) continue;
    const d = (p.x - x) ** 2 + (p.y - y) ** 2;
    if (d < distance) { distance = d; best = candidate; }
  }
  return best;
}
export interface ArcNode { readonly key: Stage["key"]; readonly label: string; readonly value: string; readonly spoken: string; readonly state: StageState; readonly x: number; readonly y: number }
export interface StageArc { readonly radius: number; readonly nodes: readonly ArcNode[] }

/** The four counted stages on the arc. The number is the server's; an unknown count is "—" and is read aloud as 알 수 없음. */
export function stageArc(stages: readonly Stage[], frame: SphereFrame): StageArc {
  const radius = apparentRadius(frame.scale) + ARC_GAP;
  const nodes = stages.slice(0, NODE_ANGLES.length).map((stage, i): ArcNode => {
    const angle = (NODE_ANGLES[i]! * Math.PI) / 180;
    const value = stage.value.replace(/ · 막힘$/, "");
    return Object.freeze({ key: stage.key, label: stage.label, value, spoken: stage.state === "unknown" ? "알 수 없음" : value, state: stage.state, x: frame.cx + Math.cos(angle) * radius, y: frame.cy + Math.sin(angle) * radius });
  });
  return Object.freeze({ radius, nodes: Object.freeze(nodes) });
}
