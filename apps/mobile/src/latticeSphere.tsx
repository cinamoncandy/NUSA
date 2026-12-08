import React, { useEffect, useMemo, useRef, useState } from "react";
import { AppState, Text, View } from "react-native";
import { BlurMask, Canvas, Circle, Group, LinearGradient, Path, Points, RadialGradient, Rect, Skia, SweepGradient, vec } from "@shopify/react-native-skia";
import { LATTICE_BACK_BLUR, LATTICE_EVENT_RING_MS, eventRing, LATTICE_CORE_MS, LATTICE_CORE_SCALE, LATTICE_CORE_TILT, LATTICE_IRIS_COUNT, LATTICE_RIM_REST, LATTICE_MAX_PULSES, LATTICE_PULSE_MS, LATTICE_REST_YAW, LATTICE_STATIC_MS, LATTICE_TILT, LATTICE_YAW_RATE, auroraAngle, buildCore, buildLattice, coreFlash, coreLitNodes, coreYaw, irisIndex, irisPhase, studyMarkers, nodeLight, nodeOpacity, nodeRadius, pulsesForCounts, rotate, staticPulseMs, unrotate, type LatticePulse, type Vec3, LATTICE_NEURAL_MS, LATTICE_THINK_MS, neuralAlpha, neuralOriginIndex, hopDistances, fireBranch, edgeFire, nodeFire, thinkingDots } from "./latticeSphereModel";
import { fillRise } from "./waveCoreModel";
import { calmPalette, latticePalette, wavePalette } from "./designSystem";

// Depth buckets for the plain (unlit) nodes: one Points draw per bucket instead of one Circle per node.
const BUCKETS: readonly { readonly min: number; readonly max: number; readonly z: number }[] = [
  { min: -2, max: 0, z: -0.5 }, { min: 0, max: 1 / 3, z: 1 / 6 }, { min: 1 / 3, max: 2 / 3, z: 0.5 }, { min: 2 / 3, max: 2, z: 5 / 6 },
];

/**
 * The lattice sphere, the motion graphic of "지금" (design E; owner chose a sphere instead of the island on 2026-11-25).
 * It reacts only to real rises: a rise in the decision count sends a ring over the sphere from the point facing the viewer; the
 * nodes on the ring change colour only (owner 2026-12-03: no glow, no size change, no ripple, no slip, no sideways pull: the sphere has no event motion);
 * a rise in PAPER orders makes that ring pink; a real fill has no effect on the sphere (owner 2026-12-08). It turns slowly only while live and
 * allowed to move; under reduce-motion (or before the OS answers) nothing moves at all: a real rise shows a brief static
 * highlight at the origin instead of a travelling ring. Without data it is grey, dim and still. `still` keeps it from turning
 * (an ornament on a screen that has no health signal). Presentation only: it reads no data of its own and invents nothing.
 */
/** Below this drawn width a grey (not live) sphere is lifted to stay legible. */
export const SMALL_SPHERE_PX = 130;
export function LatticeSphere({ decisionCount, orderCount, fillCount = null, live, width, reducedMotion, still = false, testID = "now-core" }: {
  readonly decisionCount: number | null;
  readonly orderCount: number | null;
  readonly fillCount?: number | null;
  readonly live: boolean;
  readonly width: number;
  readonly reducedMotion: boolean | null;
  /** No turning and no frame loop, whatever the motion setting; the colours still follow `live`. */
  readonly still?: boolean;
  readonly testID?: string;
}) {
  const lattice = useMemo(() => buildLattice(), []);
  const core = useMemo(() => buildCore(), []);
  const size = Math.max(0, Math.min(width, 360));
  const moving = reducedMotion === false;
  const turning = moving && live && !still;
  // The turn angle only ever grows from where it was: starting or stopping never makes the sphere jump.
  const turn = useRef<{ acc: number; since: number | null }>({ acc: 0, since: null });
  const yawAt = (now: number): number => LATTICE_REST_YAW + turn.current.acc + (turn.current.since == null ? 0 : ((now - turn.current.since) / 1000) * LATTICE_YAW_RATE);
  useEffect(() => {
    const now = Date.now(), t = turn.current;
    if (turning) { if (t.since == null) t.since = now; }
    else if (t.since != null) { t.acc += ((now - t.since) / 1000) * LATTICE_YAW_RATE; t.since = null; }
  }, [turning]);
  const pulses = useRef<readonly LatticePulse[]>([]);
  const lastDecisions = useRef<number | null>(decisionCount);
  const lastOrders = useRef<number | null>(orderCount);
  const lastFills = useRef<number | null>(fillCount);
  // Event rings: a decision (pink) or a real fill (red) sends one ring out from the edge of the ball.
  const rings = useRef<readonly { readonly born: number; readonly kind: "DECISION" | "FILL" }[]>([]);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const [frame, setFrame] = useState(0);
  // Bumped by every real rise so the frame loop restarts after it has settled.
  const [kick, setKick] = useState(0);
  const [active, setActive] = useState(AppState.currentState === "active");
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setActive(s === "active"));
    return () => { sub.remove(); timers.current.forEach(clearTimeout); timers.current = []; };
  }, []);
  // Without motion a highlight is drawn for a moment and then cleared by one timed redraw (no frame loop).
  const settleLater = () => { if (!moving) timers.current.push(setTimeout(() => setFrame((n) => n + 1), LATTICE_STATIC_MS + 60)); };
  // A real rise starts a ring at the point facing the viewer now (kept fixed on the sphere in model space).
  useEffect(() => {
    const now = Date.now();
    const fresh = pulsesForCounts(lastDecisions.current, decisionCount, lastOrders.current, orderCount, now, unrotate([0, 0, 1], yawAt(now), LATTICE_TILT));
    lastDecisions.current = decisionCount;
    lastOrders.current = orderCount;
    if (fresh.length === 0) return;
    const decisionRings = fresh.filter((p) => !p.order).map((p) => ({ born: p.born, kind: "DECISION" as const }));
    if (decisionRings.length > 0) rings.current = [...rings.current.filter((r) => now - r.born < LATTICE_EVENT_RING_MS), ...decisionRings].slice(-LATTICE_MAX_PULSES);
    pulses.current = [...pulses.current.filter((p) => now - p.born < LATTICE_PULSE_MS + LATTICE_STATIC_MS), ...fresh].slice(-LATTICE_MAX_PULSES);
    setFrame((n) => n + 1);
    setKick((n) => n + 1);
    settleLater();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decisionCount, orderCount, live, moving]);
  useEffect(() => {
    const n = fillRise(lastFills.current, fillCount);
    lastFills.current = fillCount;
    if (n === 0) return;
    const now = Date.now();
    rings.current = [...rings.current.filter((r) => now - r.born < LATTICE_EVENT_RING_MS), { born: now, kind: "FILL" as const }].slice(-LATTICE_MAX_PULSES);
    setFrame((k) => k + 1);
    setKick((k) => k + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fillCount]);
  // Frames: only while the sphere may move. Turning runs about 30 per second; a fading ring runs frames until it ends. Without motion there is no loop.
  useEffect(() => {
    if (!active || !moving) return undefined;
    let alive = true, handle = 0, last = 0;
    const loop = (ts: number) => {
      if (!alive) return;
      const now = Date.now();
      pulses.current = pulses.current.filter((p) => now - p.born < LATTICE_PULSE_MS);
      rings.current = rings.current.filter((r) => now - r.born < LATTICE_EVENT_RING_MS);
      const animating = pulses.current.length > 0 || rings.current.length > 0;
      if (!turning && !animating) { setFrame((n) => n + 1); return; }
      if (ts - last >= 33) { last = ts; setFrame((n) => n + 1); }
      handle = requestAnimationFrame(loop);
    };
    handle = requestAnimationFrame(loop);
    return () => { alive = false; cancelAnimationFrame(handle); };
  }, [active, moving, turning, kick]);

  const scene = useMemo(() => {
    const now = Date.now();
    const yaw = yawAt(now);
    // Without motion a pulse is a still highlight at its origin for a short time; with motion it is the travelling ring.
    const shown = pulses.current.map((p) => ({ ...p, born: now - (moving ? now - p.born : staticPulseMs(now - p.born)) })).filter((p) => now - p.born <= LATTICE_PULSE_MS);
    // The ball, its nodes and its lines never move on an event; only the turning below moves them.
    const cx = size / 2, cy = size / 2, R = size * 0.42;
    const lights = lattice.vertices.map((v) => (live ? nodeLight(v, shown, now) : { light: 0, order: 0 }));
    const P: Vec3[] = lattice.vertices.map((v) => rotate(v, yaw, LATTICE_TILT));
    // Neural links and thinking dots: only with motion allowed and live data, once per new decision (not per order).
    const born = moving && live ? shown.filter((p) => !p.order && now - p.born >= 0 && now - p.born <= Math.max(LATTICE_NEURAL_MS, LATTICE_THINK_MS)).reduce<(typeof shown)[number] | null>((a, p) => (a == null || p.born > a.born ? p : a), null) : null;
    const age = born == null ? -1 : now - born.born;
    // Core sphere: sparse, dark, turns the other way; a new decision (not an order) lights a few of its nodes once.
    const coreP: Vec3[] = core.vertices.map((v) => rotate(v, coreYaw(yaw), LATTICE_CORE_TILT));
    const coreXY = coreP.map((p) => [cx + p[0] * R * LATTICE_CORE_SCALE, cy - p[1] * R * LATTICE_CORE_SCALE] as const);
    const coreFront = Skia.Path.Make(), coreBack = Skia.Path.Make();
    for (const [a, b] of core.edges) {
      const target = (coreP[a]![2] + coreP[b]![2]) / 2 > 0 ? coreFront : coreBack;
      target.moveTo(coreXY[a]![0], coreXY[a]![1]); target.lineTo(coreXY[b]![0], coreXY[b]![1]);
    }
    const flashAges = moving && live ? shown.filter((p) => !p.order).map((p) => now - p.born).filter((ms) => ms >= 0 && ms <= LATTICE_CORE_MS) : [];
    const flash = flashAges.length === 0 ? 0 : coreFlash(Math.min(...flashAges));
    const coreLit = flash > 0 ? coreLitNodes(coreP).map((i) => ({ x: coreXY[i]![0], y: coreXY[i]![1] })) : [];
    const coreNodes = coreP.map((p, i) => ({ x: coreXY[i]![0], y: coreXY[i]![1], front: p[2] > 0 }));
    const xy = P.map((p) => [cx + p[0] * R, cy - p[1] * R] as const);
    const front = Skia.Path.Make(), back = Skia.Path.Make();
    for (const [a, b] of lattice.edges) {
      const target = (P[a]![2] + P[b]![2]) / 2 > 0 ? front : back;
      target.moveTo(xy[a]![0], xy[a]![1]); target.lineTo(xy[b]![0], xy[b]![1]);
    }
    const nodes = lattice.vertices.map((v, i) => {
      const l = lights[i]!;
      return { x: xy[i]![0], y: xy[i]![1], z: P[i]![2], l: l.light, pink: l.order > 0.15 && l.order >= l.light * 0.6 };
    });
    // Plain nodes are drawn as a few point sets by depth; only the lit ones become separate circles.
    const plain = BUCKETS.map(() => [] as { x: number; y: number }[]);
    // Holographic tint: with live data, plain front nodes are grouped by tint colour and depth; the rest stay in `plain`.
    const iris = Array.from({ length: LATTICE_IRIS_COUNT }, () => BUCKETS.map(() => [] as { x: number; y: number }[]));
    const lit: typeof nodes = [];
    for (const n of nodes) {
      if (n.l > 0.05 && n.z > -0.2) { lit.push(n); continue; }
      const b = BUCKETS.findIndex((k) => n.z > k.min && n.z <= k.max);
      if (live && b >= 1) { iris[irisIndex(irisPhase((n.x - cx) / R, (cy - n.y) / R, yaw))]![b]!.push({ x: n.x, y: n.y }); continue; }
      plain[b < 0 ? 0 : b]!.push({ x: n.x, y: n.y });
    }
    // Neural firing: the decision's signal spreads along the edges hop by hop from the node nearest its origin, on some branches only.
    let fire: { readonly paths: readonly ReturnType<typeof Skia.Path.Make>[]; readonly nodes: { x: number; y: number }[] } | null = null;
    if (born != null && neuralAlpha(age) > 0) {
      const from = neuralOriginIndex(lattice.vertices, born.origin);
      const hops = hopDistances(lattice, from);
      const seed = Math.floor(born.born / 1000);
      const levels = [Skia.Path.Make(), Skia.Path.Make(), Skia.Path.Make()];
      for (const [a, b] of lattice.edges) {
        const hopLow = Math.min(hops[a]!, hops[b]!), hopHigh = Math.max(hops[a]!, hops[b]!);
        if (hopLow < 0 || (P[a]![2] + P[b]![2]) / 2 <= 0 || !fireBranch(a, b, seed, hopLow)) continue;
        const light = edgeFire(age, hopLow, hopHigh);
        if (light < 0.12) continue;
        const path = levels[light < 0.35 ? 0 : light < 0.7 ? 1 : 2]!;
        path.moveTo(xy[a]![0], xy[a]![1]); path.lineTo(xy[b]![0], xy[b]![1]);
      }
      const nodes: { x: number; y: number }[] = [];
      for (let i = 0; i < hops.length; i += 1) if (P[i]![2] > 0 && hops[i]! >= 0 && nodeFire(age, hops[i]!) > 0.6) nodes.push({ x: xy[i]![0], y: xy[i]![1] });
      fire = { paths: levels, nodes };
    }
    const think = born == null ? null : thinkingDots(age).map((a, i) => ({ x: cx + (i - 1) * size * 0.035, y: cy + R + size * 0.045, a }));
    // Event rings: only with motion allowed and live data.
    const eventRings = moving && live ? rings.current.flatMap((r) => { const e = eventRing(now - r.born); return e == null ? [] : [{ r: R * e.radiusScale, alpha: e.alpha, fill: r.kind === "FILL" }]; }) : [];
    return { eventRings, cx, cy, R, fire, fireAlpha: neuralAlpha(age), think, coreFront, coreBack, coreNodes, coreLit, flash, front, back, plain, iris, lit, tintAngle: yaw * 0.15 * Math.PI * 2, aurora: auroraAngle(yaw) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame, size, live, moving, lattice]);

  const validCount = decisionCount != null && Number.isSafeInteger(decisionCount);
  const label = `판단 구. ${validCount ? `오늘 판단 ${decisionCount.toLocaleString("en-US")}번` : "판단 수를 받지 못했어요"}${orderCount == null || !Number.isSafeInteger(orderCount) ? "" : `, 모의 주문 ${orderCount.toLocaleString("en-US")}번`}. 구는 새 판단(하늘색), 주문(분홍), 체결(흰색)이 생길 때만 출렁이고 색이 바뀌어요`;
  // A small grey sphere (corner of a screen head) must stay readable: its lines and nodes are lifted so a dense lattice does not collapse into a dark blob.
  const legible = !live && size < SMALL_SPHERE_PX;
  const tone = live || legible ? latticePalette.edge : wavePalette.idle;
  return <View style={{ width: size, height: size, alignSelf: "center" }} testID={testID} accessible accessibilityLabel={label}>
    <Canvas style={{ width: size, height: size }} pointerEvents="none">
      {/* UI v11 floor light: one flat pool of light under the ball, as if it floats above a surface. Static: nothing round expands, pulses or turns behind the sphere. Its half-width is inside the canvas (0.4 * size) and its bottom is above the canvas edge. */}
      <Group origin={vec(scene.cx, scene.cy + scene.R * 0.97)} transform={[{ scaleY: 0.14 }]}>
        <Circle cx={scene.cx} cy={scene.cy + scene.R * 0.97} r={size * 0.4} opacity={live ? 0.9 : legible ? 0.5 : 0.25}>
          <RadialGradient c={vec(scene.cx, scene.cy + scene.R * 0.97)} r={size * 0.4} colors={["rgba(143,211,242,0.40)", "rgba(110,150,255,0.14)", "rgba(110,150,255,0)"]} positions={[0, 0.55, 1]} />
        </Circle>
      </Group>
      <Circle cx={scene.cx} cy={scene.cy} r={scene.R} color="rgba(14,18,22,0.55)" />
      <Circle cx={scene.cx} cy={scene.cy} r={scene.R} opacity={live ? 1 : legible ? 0.7 : 0.4}>
        <RadialGradient c={vec(scene.cx - scene.R * 0.3, scene.cy - scene.R * 0.32)} r={scene.R * 1.1} colors={["rgba(191,233,255,0.22)", "rgba(110,150,255,0.08)", "transparent"]} positions={[0, 0.5, 1]} />
      </Circle>
      {/* Aurora tint: a faint violet/teal wash drifting with the turning angle (still when the ball is still). */}
      <Group origin={vec(scene.cx, scene.cy)} transform={[{ rotate: scene.aurora }]} opacity={live ? 0.16 : legible ? 0.08 : 0.04}>
        <Circle cx={scene.cx} cy={scene.cy} r={scene.R}>
          <SweepGradient c={vec(scene.cx, scene.cy)} colors={["rgba(150,120,255,0.9)", "rgba(110,220,230,0.9)", "rgba(150,120,255,0.0)", "rgba(150,120,255,0.9)"]} positions={[0, 0.3, 0.65, 1]} />
        </Circle>
      </Group>
      <Circle cx={scene.cx} cy={scene.cy} r={scene.R} style="stroke" strokeWidth={1} color={tone} opacity={live ? 0.35 : legible ? 0.5 : 0.2} />
      <Group origin={vec(scene.cx, scene.cy)} transform={[{ rotate: LATTICE_RIM_REST }]} opacity={live ? 0.95 : legible ? 0.6 : 0.3}>
        <Circle cx={scene.cx} cy={scene.cy} r={scene.R} style="stroke" strokeWidth={2.4} strokeCap="round">
          <SweepGradient c={vec(scene.cx, scene.cy)} colors={["transparent", "rgba(191,233,255,0.95)", "transparent", "transparent"]} positions={[0, 0.16, 0.34, 1]} />
        </Circle>
      </Group>
      <Path path={scene.back} style="stroke" strokeWidth={0.6} color={live || legible ? latticePalette.back : wavePalette.idle} opacity={live ? 0.13 : legible ? 0.2 : 0.1}><BlurMask blur={LATTICE_BACK_BLUR} style="normal" /></Path>
      {/* Core sphere: a small sparse dark wireframe ball inside, turning the other way; it sits behind the main ball's front lines and nodes. */}
      <Group opacity={live ? 1 : legible ? 0.55 : 0.3}>
        <Path path={scene.coreBack} style="stroke" strokeWidth={0.5} color={latticePalette.back} opacity={0.14} />
        <Path path={scene.coreFront} style="stroke" strokeWidth={0.6} color={latticePalette.back} opacity={0.38} />
        <Points points={scene.coreNodes.filter((n) => n.front)} mode="points" style="stroke" strokeCap="round" strokeWidth={2.2} color={latticePalette.white} opacity={0.5} />
        <Points points={scene.coreNodes.filter((n) => !n.front)} mode="points" style="stroke" strokeCap="round" strokeWidth={1.4} color={latticePalette.back} opacity={0.2} />
        {scene.flash > 0 ? scene.coreLit.map((n, i) => <Circle key={`c${i}`} cx={n.x} cy={n.y} r={2.4} color={latticePalette.ice} opacity={scene.flash} />) : null}
      </Group>
      <Path path={scene.front} style="stroke" strokeWidth={0.7} color={tone} opacity={live ? 0.5 : legible ? 0.7 : 0.22}>
        {live ? <LinearGradient start={vec(scene.cx - scene.R * Math.cos(scene.tintAngle), scene.cy - scene.R * Math.sin(scene.tintAngle))} end={vec(scene.cx + scene.R * Math.cos(scene.tintAngle), scene.cy + scene.R * Math.sin(scene.tintAngle))} colors={[latticePalette.iris[0]!, latticePalette.iris[1]!, latticePalette.iris[2]!, latticePalette.iris[0]!]} /> : null}
      </Path>
      {scene.plain.map((pts, b) => pts.length === 0 ? null : <Points key={`b${b}`} points={pts} mode="points" style="stroke" strokeCap="round" strokeWidth={2 * nodeRadius(BUCKETS[b]!.z, 1)} color={live || legible ? (BUCKETS[b]!.z > 0 ? latticePalette.white : latticePalette.back) : wavePalette.idle} opacity={legible ? Math.max(0.75, nodeOpacity(BUCKETS[b]!.z, live)) : nodeOpacity(BUCKETS[b]!.z, live)}>{BUCKETS[b]!.z < 0 ? <BlurMask blur={LATTICE_BACK_BLUR} style="normal" /> : null}</Points>)}
      {scene.iris.map((buckets, h) => buckets.map((pts, b) => pts.length === 0 ? null : <Points key={`i${h}-${b}`} points={pts} mode="points" style="stroke" strokeCap="round" strokeWidth={2 * nodeRadius(BUCKETS[b]!.z, 1)} color={latticePalette.iris[h]!} opacity={nodeOpacity(BUCKETS[b]!.z, live)} />))}
      {/* Glass shell: a faint translucent skin (no highlight spot: owner 2026-12-08), so the front nodes read as in front of it. */}
      <Circle cx={scene.cx} cy={scene.cy} r={scene.R} opacity={live ? 1 : legible ? 0.6 : 0.3}>
        <RadialGradient c={vec(scene.cx - scene.R * 0.35, scene.cy - scene.R * 0.4)} r={scene.R * 1.5} colors={["rgba(235,245,255,0.07)", "rgba(120,150,200,0.05)", "rgba(10,14,22,0.10)"]} positions={[0, 0.55, 1]} />
      </Circle>
      {/* Neural firing: the new decision's signal runs along the edges from its node, on some branches only, and fades behind the wavefront. */}
      {scene.fire == null ? null : <Group opacity={scene.fireAlpha}>
        {scene.fire.paths.map((path, level) => <Path key={`f${level}`} path={path} style="stroke" strokeWidth={0.9 + level * 0.5} strokeCap="round" color={latticePalette.ice} opacity={0.35 + level * 0.3} />)}
        {scene.fire.nodes.length > 0 ? <Points points={scene.fire.nodes} mode="points" style="stroke" strokeCap="round" strokeWidth={3.4} color={latticePalette.flash} opacity={0.9} /> : null}
      </Group>}
      {/* Thinking dots: three small dots blink in turn under the ball after a new decision (event-bound, not a loading indicator). */}
      {scene.think == null ? null : scene.think.map((d, i) => d.a <= 0 ? null : <Circle key={`t${i}`} cx={d.x} cy={d.y} r={size * 0.011} color={latticePalette.ice} opacity={d.a} />)}
      {/* Event ring: one thin ring leaves the edge of the ball per new decision (pink) or real fill (red), grows a little and fades. */}
      {scene.eventRings.map((e, i) => <Circle key={`e${i}`} cx={scene.cx} cy={scene.cy} r={e.r} style="stroke" strokeWidth={2} color={e.fill ? calmPalette.loss : wavePalette.pink} opacity={0.9 * e.alpha} />)}
      {scene.lit.map((n, i) => <Group key={`l${i}`}>
        <Circle cx={n.x} cy={n.y} r={nodeRadius(n.z, 1) + 1.2 * n.l} color={n.pink ? wavePalette.pink : latticePalette.flash} opacity={Math.min(1, 0.4 + n.l)} />
      </Group>)}
    </Canvas>
  </View>;
}

/**
 * The learning screen's sphere: one numbered marker per registered study (the same numbers as the list below), the next verdict
 * ringed in ice-blue. A fixed pose, no loop and no motion at all. It shows only how many studies there are and which one is next;
 * the dates and states stay in the list. Presentation only.
 */
export function StudyLattice({ count, nextIndex, width, testID = "learning-lattice" }: { readonly count: number; /** Zero-based index of the next study, or null. */ readonly nextIndex: number | null; readonly width: number; readonly testID?: string }) {
  const lattice = useMemo(() => buildLattice(), []);
  const size = Math.max(0, Math.min(width, 260));
  const scene = useMemo(() => {
    const cx = size / 2, cy = size / 2, R = size * 0.43;
    const yaw = LATTICE_REST_YAW;
    const P: Vec3[] = lattice.vertices.map((v) => rotate(v, yaw, LATTICE_TILT));
    const front = Skia.Path.Make(), back = Skia.Path.Make();
    for (const [a, b] of lattice.edges) {
      const target = (P[a]![2] + P[b]![2]) / 2 > 0 ? front : back;
      target.moveTo(cx + P[a]![0] * R, cy - P[a]![1] * R); target.lineTo(cx + P[b]![0] * R, cy - P[b]![1] * R);
    }
    const markers = studyMarkers(count, yaw, LATTICE_TILT).map((m) => ({ node: m.node, x: cx + m.x * R, y: cy - m.y * R }));
    return { cx, cy, R, P, front, back, markers };
  }, [size, count, lattice]);
  const shownCount = scene.markers.length;
  const label = `연구 구. 사전 등록 연구 ${count}개${shownCount < count ? `, 구에는 앞의 ${shownCount}개만 표시해요` : ""}, 번호는 아래 목록과 같아요${nextIndex == null || nextIndex >= shownCount ? "" : `. 다음 판정은 ${nextIndex + 1}번`}`;
  return <View style={{ width: size, height: size, alignSelf: "center" }} testID={testID} accessible accessibilityLabel={label}>
    <Canvas style={{ width: size, height: size }} pointerEvents="none">
      <Circle cx={scene.cx} cy={scene.cy} r={scene.R} color="rgba(14,18,22,0.55)" />
      <Circle cx={scene.cx} cy={scene.cy} r={scene.R} style="stroke" strokeWidth={1} color={latticePalette.edge} opacity={0.3} />
      <Path path={scene.back} style="stroke" strokeWidth={0.6} color={latticePalette.back} opacity={0.12} />
      <Path path={scene.front} style="stroke" strokeWidth={0.7} color={latticePalette.edge} opacity={0.45} />
      {scene.P.map((p, i) => <Circle key={i} cx={scene.cx + p[0] * scene.R} cy={scene.cy - p[1] * scene.R} r={nodeRadius(p[2], 0.85)} color={p[2] > 0 ? latticePalette.white : latticePalette.back} opacity={nodeOpacity(p[2], true)} />)}
      {scene.markers.map((m, k) => <Group key={`m${k}`}>
        <Circle cx={m.x} cy={m.y} r={10} color={latticePalette.markerFill} />
        <Circle cx={m.x} cy={m.y} r={10} style="stroke" strokeWidth={k === nextIndex ? 1.6 : 1} color={k === nextIndex ? latticePalette.ice : latticePalette.white} opacity={k === nextIndex ? 1 : 0.6} />
      </Group>)}
    </Canvas>
    {scene.markers.map((m, k) => <Text key={`t${k}`} allowFontScaling={false} numberOfLines={1} style={{ position: "absolute", left: m.x - 10, top: m.y - 7, width: 20, height: 14, lineHeight: 14, textAlign: "center", color: k === nextIndex ? latticePalette.ice : latticePalette.white, fontSize: k >= 9 ? 9 : 11, fontWeight: "600", fontVariant: ["tabular-nums"] }} importantForAccessibility="no-hide-descendants">{k + 1}</Text>)}
  </View>;
}
