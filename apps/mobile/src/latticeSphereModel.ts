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
export const LATTICE_FILL_MS = 1400;
export const LATTICE_MAX_PULSES = 8;
export const LATTICE_NODE_COUNT = 162;
export const LATTICE_EDGE_COUNT = 480;
/** Radians per second while live and allowed to move. */
export const LATTICE_YAW_RATE = 0.11;
export const LATTICE_TILT = 0.38;
export const LATTICE_REST_YAW = -0.5;

const normalize = (v: Vec3): Vec3 => { const n = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / n, v[1] / n, v[2] / n]; };

let cached: Lattice | null = null;

/** The same icosphere (frequency 4) every time. */
export function buildLattice(): Lattice {
  if (cached != null) return cached;
  const phi = (1 + Math.sqrt(5)) / 2;
  let vertices: Vec3[] = ([[-1, phi, 0], [1, phi, 0], [-1, -phi, 0], [1, -phi, 0], [0, -1, phi], [0, 1, phi], [0, -1, -phi], [0, 1, -phi], [phi, 0, -1], [phi, 0, 1], [-phi, 0, -1], [-phi, 0, 1]] as Vec3[]).map(normalize);
  let faces: (readonly [number, number, number])[] = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let round = 0; round < 2; round += 1) {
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
  cached = Object.freeze({ vertices: Object.freeze(vertices), edges: Object.freeze(edges) });
  return cached;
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

/** Whole-sphere white wash (0..1) `ms` after a real fill. */
export function fillWash(ms: number): number {
  if (!(ms >= 0) || ms > LATTICE_FILL_MS) return 0;
  const k = ms / LATTICE_FILL_MS;
  return Math.pow(1 - k, 2) * Math.min(1, ms / 100);
}

/** Afterglow (owner 2026-12-03, proposal W): a node a ring has passed stays a little lit and fades out over LATTICE_AFTERGLOW_MS. It only changes how bright the node is. */
export const LATTICE_AFTERGLOW_MS = 5000;
export const LATTICE_AFTERGLOW_PEAK = 0.55;

export interface Afterglow { readonly glow: number; readonly order: boolean }

/**
 * Afterglow (0..LATTICE_AFTERGLOW_PEAK) of a node from the rings still within their afterglow window: zero until the travelling
 * ring has reached the node, then a linear fade. `order` is true when the strongest glow came from an order ring. Pure.
 */
export function afterglow(vertex: Vec3, pulses: readonly LatticePulse[], now: number): Afterglow {
  let glow = 0, order = false;
  for (const p of pulses) {
    const age = now - p.born;
    if (!(age > 0) || age > LATTICE_PULSE_MS + LATTICE_AFTERGLOW_MS) continue;
    const passedAt = (angleBetween(vertex, p.origin) / (Math.PI * 1.05)) * LATTICE_PULSE_MS;
    if (age < passedAt) continue;
    const g = LATTICE_AFTERGLOW_PEAK * Math.max(0, 1 - (age - passedAt) / LATTICE_AFTERGLOW_MS);
    if (g > glow) { glow = g; order = p.order; }
  }
  return { glow, order };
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
 * Holographic tint (owner 2026-12-08, proposal 1) and film grain (proposal 5). Pure and deterministic.
 * The tint gives the plain front nodes and the front lines a faint cyan/violet/pink shift that depends on where they sit on the
 * screen and slowly on the turning angle; lit (event) nodes keep their own colours. The grain is a fixed set of tiny dots.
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

/** `count` fixed points inside the unit disc (xorshift, seeded): the same dots every time, never random at draw time. */
export function grainPoints(count: number, seed: number): readonly (readonly [number, number])[] {
  const n = Number.isSafeInteger(count) ? Math.max(0, Math.min(4000, count)) : 0;
  let state = (Number.isSafeInteger(seed) ? seed : 1) >>> 0 || 0x9e3779b9;
  const next = (): number => { state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state / 0x1_0000_0000; };
  const out: (readonly [number, number])[] = [];
  while (out.length < n) {
    const x = next() * 2 - 1, y = next() * 2 - 1;
    if (x * x + y * y <= 1) out.push([x, y]);
  }
  return Object.freeze(out);
}

/**
 * Scan line (owner 2026-12-08, proposal 1): when a new decision arrives, one thin band of light sweeps down the ball from top to
 * bottom and is gone. It lights nodes and a soft band only (brightness, never size or position). Pure: nothing happens without a
 * scan age, so the ball never scans by itself.
 */
export const LATTICE_SCAN_MS = 1400;
export const LATTICE_SCAN_PEAK = 0.85;
const LATTICE_SCAN_HALF_WIDTH = 0.12;

/** Height of the band on the ball (1 = top, -1 = bottom) `ms` after the scan began, or null outside the scan. */
export function scanPosition(ms: number): number | null {
  if (!Number.isFinite(ms) || ms < 0 || ms > LATTICE_SCAN_MS) return null;
  return 1 - 2 * (ms / LATTICE_SCAN_MS);
}

/** Fade of the whole scan: 0 at both ends, 1 in the middle. */
export function scanEnvelope(ms: number): number {
  return scanPosition(ms) == null ? 0 : Math.sin(Math.PI * (ms / LATTICE_SCAN_MS));
}

/** Light (0..LATTICE_SCAN_PEAK) the scan puts on a node at screen height `y` (-1..1), `ms` after it began. */
export function scanLight(y: number, ms: number): number {
  const pos = scanPosition(ms);
  if (pos == null || !Number.isFinite(y)) return 0;
  const d = (y - pos) / LATTICE_SCAN_HALF_WIDTH;
  return LATTICE_SCAN_PEAK * scanEnvelope(ms) * Math.exp(-d * d);
}

/** UI v11: the highlight arc on the rim stands still at this angle (radians). Nothing sweeps, turns or pulses on or behind the ball. */
export const LATTICE_RIM_REST = -0.9;
