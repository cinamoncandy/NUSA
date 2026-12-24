import { DOT_SHADE_STEPS, dotShade, fibonacciDots, project, shadeStep } from "./dotSphereModel";

/** Frozen 구체B on 실거래: the front dots only, one fixed pose, drawn dark so it reads as switched off. */
export const FROZEN_YAW = 0.6;
export const FROZEN_DOT_COUNT = 520;
export const FROZEN_RIM_DASH = 4;
/** About 55% of the live sphere's step opacity (0.28, 0.5, 0.75, 0.95). */
export const FROZEN_DOT_OPACITY: readonly number[] = Object.freeze([0.15, 0.27, 0.4, 0.52]);

export interface FrozenPoint { readonly x: number; readonly y: number }

/** Front-facing dots grouped by shade step (index 0 darkest). Pure and deterministic: same input, same points. */
export function frozenSphereBatches(cx: number, cy: number, radius: number): readonly (readonly FrozenPoint[])[] {
  const out: FrozenPoint[][] = Array.from({ length: DOT_SHADE_STEPS }, () => []);
  if (!(radius > 0) || !Number.isFinite(cx) || !Number.isFinite(cy)) return Object.freeze(out.map((a) => Object.freeze(a)));
  for (const v of fibonacciDots(FROZEN_DOT_COUNT)) {
    const p = project(v, FROZEN_YAW, cx, cy, radius);
    if (p.z <= 0) continue;
    out[shadeStep(dotShade(p).brightness)].push({ x: p.x, y: p.y });
  }
  return Object.freeze(out.map((a) => Object.freeze(a)));
}
