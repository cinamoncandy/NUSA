/**
 * The lattice sphere (UI/UX v6 phase 4d, design E; the owner chose "섬 대신 구" on 2026-11-25): a sphere of 162 nodes and 480 edges
 * that replaces the island on the live 지금 screen. Pure geometry and rules, no randomness: it shows only what the caller passes
 * (real count rises) and invents nothing. Presentation only.
 */
export type Vec3 = readonly [number, number, number];

export interface Lattice { readonly vertices: readonly Vec3[]; readonly edges: readonly (readonly [number, number])[] }

/** One light wave from a real decision (or order): where it started (a unit vector in model space) and when. */
export interface LatticePulse { readonly born: number; readonly order: boolean; readonly origin: Vec3 }

export const LATTICE_PULSE_MS = 2600;
export const LATTICE_MAX_PULSES = 8;
export const LATTICE_NODE_COUNT = 162;
export const LATTICE_EDGE_COUNT = 480;
/** Radians per second while live and allowed to move. */
export const LATTICE_YAW_RATE = 0.11;
export const LATTICE_TILT = 0.38;
export const LATTICE_REST_YAW = -0.5;

const normalize = (v: Vec3): Vec3 => { const n = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / n, v[1] / n, v[2] / n]; };

let cached: Lattice | null = null;
let cachedCore: Lattice | null = null;

/** The same icosphere (frequency 4) every time. */
export function buildLattice(): Lattice {
  if (cached == null) cached = buildIcosphere(2);
  return cached;
}

/** The sparse core inside the ball (owner 2026-12-08): the frequency-2 icosphere, 42 nodes and 120 edges. */
export function buildCore(): Lattice {
  if (cachedCore == null) cachedCore = buildIcosphere(1);
  return cachedCore;
}

function buildIcosphere(rounds: number): Lattice {
  const phi = (1 + Math.sqrt(5)) / 2;
  let vertices: Vec3[] = ([[-1, phi, 0], [1, phi, 0], [-1, -phi, 0], [1, -phi, 0], [0, -1, phi], [0, 1, phi], [0, -1, -phi], [0, 1, -phi], [phi, 0, -1], [phi, 0, 1], [-phi, 0, -1], [-phi, 0, 1]] as Vec3[]).map(normalize);
  let faces: (readonly [number, number, number])[] = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let round = 0; round < rounds; round += 1) {
    const midpoint = new Map<number, number>();
    const mid = (a: number, b: number): number => {
      const key = Math.min(a, b) * 100_000 + Math.max(a, b);
      const found = midpoint.get(key);
      if (found != null) return found;
      const v = normalize([(vertices[a]![0] + vertices[b]![0]) / 2, (vertices[a]![1] + vertices[b]![1]) / 2, (vertices[a]![2] + vertices[b]![2]) / 2]);
      vertices = [...vertices, v];
      midpoint.set(key, vertices.length - 1);
      return vertices.length - 1;
    };
    const next: (readonly [number, number, number])[] = [];
    for (const [a, b, c] of faces) {
      const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    faces = next;
  }
  const seen = new Set<number>();
  const edges: (readonly [number, number])[] = [];
  for (const [a, b, c] of faces) for (const [p, q] of [[a, b], [b, c], [c, a]] as const) {
    const lo = Math.min(p, q), hi = Math.max(p, q), key = lo * 100_000 + hi;
    if (!seen.has(key)) { seen.add(key); edges.push([lo, hi]); }
  }
  return Object.freeze({ vertices: Object.freeze(vertices), edges: Object.freeze(edges) });
}

/** Rotate a model-space point by yaw (around the vertical axis) then tilt (around the horizontal axis). */
export function rotate(p: Vec3, yaw: number, tilt: number): Vec3 {
  const x1 = p[0] * Math.cos(yaw) + p[2] * Math.sin(yaw);
  const z1 = -p[0] * Math.sin(yaw) + p[2] * Math.cos(yaw);
  const y2 = p[1] * Math.cos(tilt) - z1 * Math.sin(tilt);
  const z2 = p[1] * Math.sin(tilt) + z1 * Math.cos(tilt);
  return [x1, y2, z2];
}

/** The inverse of rotate: a viewer-space point back into model space (so a pulse origin stays fixed on the sphere as it turns). */
export function unrotate(p: Vec3, yaw: number, tilt: number): Vec3 {
  const y1 = p[1] * Math.cos(tilt) + p[2] * Math.sin(tilt);
  const z1 = -p[1] * Math.sin(tilt) + p[2] * Math.cos(tilt);
  return [p[0] * Math.cos(yaw) - z1 * Math.sin(yaw), y1, p[0] * Math.sin(yaw) + z1 * Math.cos(yaw)];
}

/** The yaw: turning only while live and allowed to move; otherwise a fixed, calm pose. */
export function latticeYaw(seconds: number, live: boolean, moving: boolean): number {
  if (!live || !moving || !Number.isFinite(seconds)) return LATTICE_REST_YAW;
  return LATTICE_REST_YAW + seconds * LATTICE_YAW_RATE;
}

/** Light (0..1) a pulse puts on a point at angular distance `angle` from its origin, `ms` after it was born: a ring that travels over the sphere and fades. */
export function pulseLight(angle: number, ms: number): number {
  if (!(ms >= 0) || ms > LATTICE_PULSE_MS || !Number.isFinite(angle)) return 0;
  const k = ms / LATTICE_PULSE_MS;
  const front = k * Math.PI * 1.05;
  const d = (angle - front) / 0.32;
  return Math.exp(-d * d) * Math.pow(1 - k, 1.2);
}

export function angleBetween(a: Vec3, b: Vec3): number {
  return Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
}

export interface NodeLight { readonly light: number; readonly order: number }

/** The strongest wave on a node, and how much of it is an order wave (0..1). Without pulses both are 0: the sphere never lights by itself. */
export function nodeLight(vertex: Vec3, pulses: readonly LatticePulse[], now: number): NodeLight {
  let light = 0, order = 0;
  for (const p of pulses) {
    const l = pulseLight(angleBetween(vertex, p.origin), now - p.born);
    if (l > light) light = l;
    if (p.order && l > order) order = l;
  }
  return { light, order };
}

/** Opacity of a node by depth z (-1 back .. 1 front) and state. No data: grey and dimmer. */
export function nodeOpacity(z: number, live: boolean): number {
  const base = z > 0 ? 0.5 + 0.5 * z : 0.22;
  return live ? base : base * 0.55;
}

/** Radius of a node by depth. */
export function nodeRadius(z: number, scale: number): number {
  return (z > 0 ? 1.2 + 1.3 * z : 0.9) * scale;
}

/** Real count rises to pulses (capped); the last `orders` of them are order pulses. Origin = the point facing the viewer, given in model space. */
export function pulsesForCounts(prevDecisions: number | null, nextDecisions: number | null, prevOrders: number | null, nextOrders: number | null, now: number, origin: Vec3): readonly LatticePulse[] {
  const rise = (a: number | null, b: number | null): number => (a != null && b != null && Number.isSafeInteger(a) && Number.isSafeInteger(b) && b > a ? b - a : 0);
  const decisions = Math.min(LATTICE_MAX_PULSES, rise(prevDecisions, nextDecisions));
  const orders = Math.min(LATTICE_MAX_PULSES, rise(prevOrders, nextOrders));
  const total = Math.min(LATTICE_MAX_PULSES, Math.max(decisions, orders));
  const out: LatticePulse[] = [];
  for (let i = 0; i < total; i += 1) out.push({ born: now + i * 320, order: i >= total - orders, origin });
  return Object.freeze(out);
}

/** How long a still highlight stays when the sphere may not move (reduce-motion, or before the OS answers). */
export const LATTICE_STATIC_MS = 1500;

/** The pulse age to draw when nothing may move: a fixed early frame (the origin lit) while the highlight lasts, then nothing. */
export function staticPulseMs(age: number): number {
  return age >= 0 && age < LATTICE_STATIC_MS ? 40 : Number.POSITIVE_INFINITY;
}

/**
 * Numbered study markers on the sphere (the learning screen): `count` front-facing nodes, spread out (farthest-point choice, no
 * randomness), numbered clockwise from the top so marker n is study n. Fewer than `count` come back only if the sphere has no room.
 */
export function studyMarkers(count: number, yaw: number, tilt: number): readonly { readonly node: number; readonly x: number; readonly y: number }[] {
  const n = Number.isSafeInteger(count) ? Math.max(0, Math.min(16, count)) : 0;
  if (n === 0) return Object.freeze([]);
  const { vertices } = buildLattice();
  const P = vertices.map((v) => rotate(v, yaw, tilt));
  const front = P.map((p, i) => ({ i, p })).filter(({ p }) => p[2] > 0.3);
  if (front.length === 0) return Object.freeze([]);
  const dist = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const chosen = [front.reduce((best, c) => (c.p[2] > best.p[2] ? c : best))];
  while (chosen.length < Math.min(n, front.length)) {
    let best = front[0]!, bestD = -1;
    for (const c of front) {
      const d = Math.min(...chosen.map((k) => dist(c.p, k.p)));
      if (d > bestD + 1e-12) { bestD = d; best = c; }
    }
    chosen.push(best);
  }
  // Clockwise from the top (screen angle: up = 0, right = 90 degrees).
  const angle = (p: Vec3): number => { const a = Math.atan2(p[0], p[1]); return a < 0 ? a + Math.PI * 2 : a; };
  const ordered = [...chosen].sort((a, b) => angle(a.p) - angle(b.p) || a.i - b.i);
  return Object.freeze(ordered.map((c) => Object.freeze({ node: c.i, x: c.p[0], y: c.p[1] })));
}

/**
 * Aurora tint (owner 2026-12-07, proposal 4): a faint violet/teal colour wash on the ball that drifts around it. It follows only the
 * turning angle (no data, no randomness) at 0.6 of the turning speed, so it stands still whenever the sphere does. Radians, 0..2pi.
 */
export function auroraAngle(yaw: number): number {
  if (!Number.isFinite(yaw)) return 0;
  const a = (yaw * 0.6) % (Math.PI * 2);
  return a < 0 ? a + Math.PI * 2 : a;
}

/** Depth blur (owner 2026-12-07, proposal 3): the blur radius in pixels for the back nodes and back lines. Front stays sharp. */
export const LATTICE_BACK_BLUR = 1.2;

/**
 * Holographic tint (owner 2026-12-08, proposal 1). Pure and deterministic.
 * The tint gives the plain front nodes and the front lines a faint cyan/violet/pink shift that depends on where they sit on the
 * screen and slowly on the turning angle; lit (event) nodes keep their own colours.
 */
/** How many tint steps there are (the colours are latticePalette.iris in the design system). */
export const LATTICE_IRIS_COUNT = 4;

/** Phase 0..1 of the tint at screen position (x, y in -1..1 on the ball) for a turning angle. */
export function irisPhase(x: number, y: number, yaw: number): number {
  const t = 0.3 + (Number.isFinite(x) ? x : 0) * 0.5 + (Number.isFinite(y) ? y : 0) * 0.35 + (Number.isFinite(yaw) ? yaw : 0) * 0.15;
  return t - Math.floor(t);
}

/** Which tint step a phase picks. */
export function irisIndex(phase: number): number {
  const i = Math.floor((Number.isFinite(phase) ? phase : 0) * LATTICE_IRIS_COUNT);
  return Math.min(LATTICE_IRIS_COUNT - 1, Math.max(0, i));
}

/**
 * Neural links and thinking dots (owner 2026-12-08, proposals 1 and 5). When a new decision arrives (not an order), short lines
 * spread from the node nearest the decision's origin to its nearest neighbours for LATTICE_NEURAL_MS, and three small dots under
 * the ball blink in turn for LATTICE_THINK_MS. Event-bound only: the dots are NOT a loading indicator and say nothing about the
 * server; nothing shows without a real new decision. Pure: no randomness, no clock.
 */
export const LATTICE_NEURAL_MS = 1500;
export const LATTICE_NEURAL_LINKS = 9;
export const LATTICE_THINK_MS = 1500;
const LATTICE_THINK_STEP_MS = 300;

/** The vertex nearest to a model-space origin (ties: the lower index). */
export function neuralOriginIndex(vertices: readonly Vec3[], origin: Vec3): number {
  let best = 0, bestDot = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < vertices.length; i += 1) {
    const v = vertices[i]!;
    const dot = v[0] * origin[0] + v[1] * origin[1] + v[2] * origin[2];
    if (dot > bestDot + 1e-12) { bestDot = dot; best = i; }
  }
  return best;
}

/** The `count` vertices nearest to vertex `from` (not itself), nearest first; ties by index. Fixed for a given lattice. */
export function neuralTargets(vertices: readonly Vec3[], from: number, count: number = LATTICE_NEURAL_LINKS): readonly number[] {
  const origin = vertices[from];
  const n = Number.isSafeInteger(count) ? Math.max(0, Math.min(32, count)) : 0;
  if (origin == null || n === 0) return Object.freeze([]);
  const ranked = vertices.map((v, i) => ({ i, d: angleBetween(origin, v) })).filter((e) => e.i !== from)
    .sort((a, b) => a.d - b.d || a.i - b.i);
  return Object.freeze(ranked.slice(0, n).map((e) => e.i));
}

/**
 * Event ring (owner 2026-12-08): when a new decision or a real fill arrives, one thin ring leaves the edge of the ball, grows a
 * little (still inside the canvas: 0.42 * 1.15 < 0.5 of the width) and fades out. The ball itself never changes size. Pure: nothing
 * shows without a ring age, so the ball never rings by itself.
 */
export const LATTICE_EVENT_RING_MS = 1600;
export const LATTICE_EVENT_RING_GROWTH = 0.15;

export interface EventRingState { readonly radiusScale: number; readonly alpha: number }

/** Ring radius (as a multiple of the ball radius) and opacity `ms` after the event, or null outside the window. */
export function eventRing(ms: number): EventRingState | null {
  if (!Number.isFinite(ms) || ms < 0 || ms > LATTICE_EVENT_RING_MS) return null;
  const k = ms / LATTICE_EVENT_RING_MS;
  const eased = 1 - (1 - k) * (1 - k);
  return { radiusScale: 1 + LATTICE_EVENT_RING_GROWTH * eased, alpha: Math.min(1, ms / 80) * Math.pow(1 - k, 1.3) };
}

/**
 * Core sphere (owner 2026-12-08): a small, sparse, dark wireframe ball inside the main ball. It turns the other way at
 * LATTICE_CORE_TURN of the main speed, so it follows the turning angle only (still when the main ball is still), and a new decision
 * lights a few of its nodes for LATTICE_CORE_MS. Pure: no randomness, no clock. The main ball's size and nodes never change.
 */
export const LATTICE_CORE_SCALE = 0.34;
export const LATTICE_CORE_TILT = 0.5;
export const LATTICE_CORE_TURN = -0.6;
export const LATTICE_CORE_MS = 1400;
export const LATTICE_CORE_LIT_NODES = 5;

/** The core's turning angle for the main ball's angle: opposite direction, slower, same rest pose. */
export function coreYaw(yaw: number): number {
  if (!Number.isFinite(yaw)) return LATTICE_REST_YAW;
  return LATTICE_REST_YAW + (yaw - LATTICE_REST_YAW) * LATTICE_CORE_TURN;
}

/** Opacity (0..1) of the lit core nodes `ms` after a decision: quick in, slow out; 0 outside the window. */
export function coreFlash(ms: number): number {
  if (!Number.isFinite(ms) || ms < 0 || ms > LATTICE_CORE_MS) return 0;
  return Math.min(1, ms / 100) * (1 - ms / LATTICE_CORE_MS);
}

/** Indices of the `count` front-facing core nodes nearest the screen centre-right of the core, nearest first (ties: lower index). */
export function coreLitNodes(projected: readonly Vec3[], count: number = LATTICE_CORE_LIT_NODES): readonly number[] {
  const n = Number.isSafeInteger(count) ? Math.max(0, Math.min(16, count)) : 0;
  const ranked = projected.map((p, i) => ({ i, d: Math.hypot(p[0] - 0.25, p[1] - 0.2) })).filter((e) => projected[e.i]![2] > 0.15)
    .sort((a, b) => a.d - b.d || a.i - b.i);
  return Object.freeze(ranked.slice(0, n).map((e) => e.i));
}

/** Opacity (0..1) of the links `ms` after the decision: quick in, slow out; 0 outside the window. */
export function neuralAlpha(ms: number): number {
  if (!Number.isFinite(ms) || ms < 0 || ms > LATTICE_NEURAL_MS) return 0;
  return Math.min(1, ms / 120) * (1 - ms / LATTICE_NEURAL_MS);
}

/** Brightness (0..1) of the three dots `ms` after the decision: one bright dot chasing round, 0 outside the window. */
export function thinkingDots(ms: number): readonly [number, number, number] {
  if (!Number.isFinite(ms) || ms < 0 || ms > LATTICE_THINK_MS) return [0, 0, 0];
  const phase = (ms / LATTICE_THINK_STEP_MS) % 3;
  const envelope = Math.min(1, ms / 150, (LATTICE_THINK_MS - ms) / 250);
  const dot = (i: number): number => {
    const d = Math.abs(phase - i);
    return envelope * (0.25 + 0.75 * Math.max(0, 1 - Math.min(d, 3 - d)));
  };
  return [dot(0), dot(1), dot(2)];
}

/**
 * Neural firing (owner 2026-12-08): the signal of a new decision spreads along the lattice edges hop by hop from the node nearest
 * its origin, like a neuron firing: only some branches carry it (a fixed pattern from the edge ends and the decision's second),
 * and each lit edge and node fades behind the wavefront. Brightness only; nothing moves. Pure: no randomness, no clock.
 */
export const LATTICE_FIRE_HOP_MS = 85;
export const LATTICE_FIRE_BRANCH_PERCENT = 55;

/** Hop distance of every vertex from `from` along the edges (breadth first); a vertex that cannot be reached gets -1. */
export function hopDistances(lattice: Lattice, from: number): readonly number[] {
  const count = lattice.vertices.length;
  const hops = new Array<number>(count).fill(-1);
  if (!Number.isSafeInteger(from) || from < 0 || from >= count) return Object.freeze(hops);
  const next: number[][] = Array.from({ length: count }, () => []);
  for (const [a, b] of lattice.edges) { next[a]!.push(b); next[b]!.push(a); }
  hops[from] = 0;
  const queue = [from];
  for (let head = 0; head < queue.length; head += 1) {
    const at = queue[head]!;
    for (const to of next[at]!) if (hops[to] === -1) { hops[to] = hops[at]! + 1; queue.push(to); }
  }
  return Object.freeze(hops);
}

/** Whether the edge (a, b) carries this decision's signal: always next to the origin, otherwise a fixed share by a hash of the ends and the seed. */
export function fireBranch(a: number, b: number, seed: number, hopLow: number): boolean {
  if (hopLow === 0) return true;
  const lo = Math.min(a, b), hi = Math.max(a, b);
  const h = (Math.imul(lo + 1, 73856093) ^ Math.imul(hi + 1, 19349663) ^ Math.imul((seed | 0) + 1, 83492791)) >>> 0;
  return h % 100 < LATTICE_FIRE_BRANCH_PERCENT;
}

/** Brightness (0..1) of an edge whose ends are `hopLow` and `hopHigh` hops from the origin, `ms` after the decision: a bump riding the wavefront. */
export function edgeFire(ms: number, hopLow: number, hopHigh: number): number {
  if (!Number.isFinite(ms) || !Number.isFinite(hopLow) || !Number.isFinite(hopHigh) || hopLow < 0 || hopHigh < hopLow) return 0;
  const alpha = neuralAlpha(ms);
  if (alpha <= 0) return 0;
  const d = (ms / LATTICE_FIRE_HOP_MS - (hopLow + hopHigh + 1) / 2) / 1.1;
  return alpha * Math.exp(-d * d);
}

/** Brightness (0..1) of a node `hop` hops from the origin, `ms` after the decision. */
export function nodeFire(ms: number, hop: number): number {
  if (!Number.isFinite(ms) || !Number.isFinite(hop) || hop < 0) return 0;
  const alpha = neuralAlpha(ms);
  if (alpha <= 0) return 0;
  const d = (ms / LATTICE_FIRE_HOP_MS - hop) / 0.9;
  return alpha * Math.exp(-d * d);
}

/** UI v11: the highlight arc on the rim stands still at this angle (radians). Nothing sweeps, turns or pulses on or behind the ball. */
export const LATTICE_RIM_REST = -0.9;
