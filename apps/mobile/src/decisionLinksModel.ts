/**
 * Thin lines between dots of the sphere while a decision, order or fill is shown (owner 2026-12-27, "AI스러운 요소"). Decoration of a real event:
 * the lines carry no value. Pure geometry with no random source, on the sphere's own dots, turn and tilt.
 */
import { fibonacciDots, project, type V3 } from "./dotSphereModel";
import { pushed, swell } from "./sphereMotionModel";

export const LINKS_MS = 2_600;
const MIN_GAP = 0.42;
const NEAR = 3;

export interface Links { readonly nodes: readonly V3[]; readonly edges: readonly (readonly [number, number])[] }
const gap = (a: V3, b: V3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Dots of the sphere that are well apart, each joined to its nearest ones; every pair once. */
export function buildLinks(): Links {
  const dots = fibonacciDots(), nodes: V3[] = [];
  for (let i = 0; i < dots.length; i += 1) { const dot = dots[(i * 311) % dots.length]!; if (nodes.every((o) => gap(o, dot) > MIN_GAP)) nodes.push(dot); }
  const seen = new Set<string>(), edges: (readonly [number, number])[] = [];
  nodes.forEach((a, i) => {
    const near = nodes.map((b, j) => ({ j, d: gap(a, b) })).filter((o) => o.j !== i).sort((p, q) => p.d - q.d || p.j - q.j).slice(0, NEAR);
    for (const { j } of near) { const key = i < j ? `${i}-${j}` : `${j}-${i}`; if (!seen.has(key)) { seen.add(key); edges.push(i < j ? [i, j] : [j, i]); } }
  });
  return Object.freeze({ nodes: Object.freeze(nodes), edges: Object.freeze(edges) });
}

export interface LinkLine { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number; readonly opacity: number }
export interface LinkScene { readonly lines: readonly LinkLine[]; readonly dots: readonly { readonly x: number; readonly y: number; readonly opacity: number }[]; /** How far the signal has run from the sphere down to the pill, 0 to 1. */ readonly signal: number; readonly opacity: number }

/** The front of the net at one moment, lit from the top down, then the signal below it; null before it starts and when it is over. */
export function linkScene(links: Links, elapsedMs: number, yaw: number, size: number, /** The sphere's own time, so the net breathes with its dots; null keeps the still sphere. */ breath: number | null = null, /** How much the sphere breathes now, 0 to 1. */ wake = 1): LinkScene | null {
  const t = elapsedMs / LINKS_MS;
  if (!Number.isFinite(t) || t < 0 || t >= 1) return null;
  const at = links.nodes.map((node) => project(breath == null ? node : pushed(node, swell(node, breath) * wake), yaw, size / 2, size / 2, size * 0.33));
  const fade = t > 0.7 ? (1 - t) / 0.3 : 1;
  const lit = (ry: number): number => Math.min(1, Math.max(0, t * 3.4 - (1 - ry) * 0.55)) * fade;
  const lines = links.edges.filter(([a, b]) => at[a]!.z > 0.02 && at[b]!.z > 0.02).map(([a, b]) => ({ x0: at[a]!.x, y0: at[a]!.y, x1: at[b]!.x, y1: at[b]!.y, opacity: 0.5 * lit((at[a]!.ry + at[b]!.ry) / 2) }));
  const dots = at.filter((p) => p.z > 0.02).map((p) => ({ x: p.x, y: p.y, opacity: 0.95 * lit(p.ry) }));
  return Object.freeze({ lines: Object.freeze(lines), dots: Object.freeze(dots), signal: Math.min(1, Math.max(0, (t - 0.32) / 0.25)), opacity: fade });
}
