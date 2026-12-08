import React, { useEffect, useMemo, useRef, useState } from "react";
import { AppState, Text, View } from "react-native";
import { BlurMask, Canvas, Circle, Group, LinearGradient, Path, Points, RadialGradient, Rect, Skia, SweepGradient, vec } from "@shopify/react-native-skia";
import { fillRise } from "./waveCoreModel";
import { LATTICE_BACK_BLUR, LATTICE_IRIS_COUNT, LATTICE_RIM_REST, LATTICE_SCAN_MS, LATTICE_FILL_MS, LATTICE_AFTERGLOW_MS, LATTICE_MAX_PULSES, LATTICE_PULSE_MS, LATTICE_REST_YAW, LATTICE_STATIC_MS, LATTICE_TILT, LATTICE_YAW_RATE, afterglow, auroraAngle, buildLattice, grainPoints, irisIndex, irisPhase, studyMarkers, fillWash, nodeLight, nodeOpacity, nodeRadius, pulsesForCounts, rotate, scanEnvelope, scanLight, scanPosition, staticPulseMs, unrotate, type LatticePulse, type Vec3 } from "./latticeSphereModel";
import { latticePalette, wavePalette } from "./designSystem";

// Depth buckets for the plain (unlit) nodes: one Points draw per bucket instead of one Circle per node.
const BUCKETS: readonly { readonly min: number; readonly max: number; readonly z: number }[] = [
  { min: -2, max: 0, z: -0.5 }, { min: 0, max: 1 / 3, z: 1 / 6 }, { min: 1 / 3, max: 2 / 3, z: 0.5 }, { min: 2 / 3, max: 2, z: 5 / 6 },
];

/**
 * The lattice sphere, the motion graphic of "지금" (design E; owner chose a sphere instead of the island on 2026-11-25).
 * It reacts only to real rises: a rise in the decision count sends a ring over the sphere from the point facing the viewer; the
 * nodes on the ring change colour only (owner 2026-12-03: no glow, no size change, no ripple, no slip, no sideways pull: the sphere has no event motion);
 * a rise in PAPER orders makes that ring pink; a real fill turns the nodes white. It turns slowly only while live and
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
  const fillAt = useRef<number | null>(null);
  // Afterglow keeps the rings a few seconds longer than they travel.
  const trails = useRef<readonly LatticePulse[]>([]);
  const lastDecisions = useRef<number | null>(decisionCount);
  const lastOrders = useRef<number | null>(orderCount);
  const lastFills = useRef<number | null>(fillCount);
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
    pulses.current = [...pulses.current.filter((p) => now - p.born < LATTICE_PULSE_MS + LATTICE_STATIC_MS), ...fresh].slice(-LATTICE_MAX_PULSES);
    trails.current = [...trails.current.filter((p) => now - p.born < LATTICE_PULSE_MS + LATTICE_AFTERGLOW_MS), ...fresh].slice(-LATTICE_MAX_PULSES);
    setFrame((n) => n + 1);
    setKick((n) => n + 1);
    settleLater();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decisionCount, orderCount, live, moving]);
  useEffect(() => {
    const n = fillRise(lastFills.current, fillCount);
    lastFills.current = fillCount;
    if (n === 0) return;
    fillAt.current = Date.now();
    setFrame((k) => k + 1);
    setKick((k) => k + 1);
    settleLater();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fillCount]);
  // Frames: only while the sphere may move. Turning runs about 30 per second; a fading ring or wash runs frames until it ends. Without motion there is no loop.
  useEffect(() => {
    if (!active || !moving) return undefined;
    let alive = true, handle = 0, last = 0;
    const loop = (ts: number) => {
      if (!alive) return;
      const now = Date.now();
      pulses.current = pulses.current.filter((p) => now - p.born < LATTICE_PULSE_MS);
      trails.current = trails.current.filter((p) => now - p.born < LATTICE_PULSE_MS + LATTICE_AFTERGLOW_MS);
      const animating = pulses.current.length > 0 || trails.current.length > 0 || (fillAt.current != null && now - fillAt.current < LATTICE_FILL_MS);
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
    const washMs = fillAt.current == null ? Infinity : moving ? now - fillAt.current : staticPulseMs(now - fillAt.current);
    const wash = fillWash(washMs);
    // The ball, its nodes and its lines never move on an event; only the turning below moves them.
    const cx = size / 2, cy = size / 2, R = size * 0.42;
    const lights = lattice.vertices.map((v) => (live ? nodeLight(v, shown, now) : { light: 0, order: 0 }));
    // The afterglow shows only with motion allowed and live data; it changes brightness, never positions.
    const glows = lattice.vertices.map((v) => (moving && live ? afterglow(v, trails.current, now) : { glow: 0, order: false }));
    const P: Vec3[] = lattice.vertices.map((v) => rotate(v, yaw, LATTICE_TILT));
    // Scan line: only with motion allowed and live data, one sweep per new decision (not per order).
    const scanAges = moving && live ? shown.filter((p) => !p.order).map((p) => now - p.born).filter((ms) => ms >= 0 && ms <= LATTICE_SCAN_MS) : [];
    const newest = scanAges.length === 0 ? null : Math.min(...scanAges);
    const band = newest == null ? null : { y: cy - (scanPosition(newest) ?? 0) * R, alpha: scanEnvelope(newest) };
    const xy = P.map((p) => [cx + p[0] * R, cy - p[1] * R] as const);
    const front = Skia.Path.Make(), back = Skia.Path.Make();
    for (const [a, b] of lattice.edges) {
      const target = (P[a]![2] + P[b]![2]) / 2 > 0 ? front : back;
      target.moveTo(xy[a]![0], xy[a]![1]); target.lineTo(xy[b]![0], xy[b]![1]);
    }
    const nodes = lattice.vertices.map((v, i) => {
      const l = lights[i]!;
      const g = glows[i]!;
      return { x: xy[i]![0], y: xy[i]![1], z: P[i]![2], l: Math.min(1, Math.max(l.light, live ? wash : 0, g.glow, scanAges.reduce((m, ms) => Math.max(m, scanLight(P[i]![1], ms)), 0))), pink: (l.order > 0.15 && l.order >= l.light * 0.6) || (g.order && g.glow > l.light) };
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
    return { cx, cy, R, front, back, plain, iris, lit, band, clip: Skia.Path.Make().addCircle(cx, cy, R), tintAngle: yaw * 0.15 * Math.PI * 2, aurora: auroraAngle(yaw) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame, size, live, moving, lattice]);

  // Film grain: a fixed set of tiny dots over the ball (static; the same for every frame).
  const grain = useMemo(() => {
    const cx = size / 2, cy = size / 2, R = size * 0.42;
    const dots = grainPoints(1400, 20261208).map(([x, y]) => ({ x: cx + x * R, y: cy + y * R }));
    return { light: dots.filter((_, i) => i % 2 === 0), dark: dots.filter((_, i) => i % 2 === 1), clip: Skia.Path.Make().addCircle(cx, cy, R) };
  }, [size]);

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
      <Path path={scene.front} style="stroke" strokeWidth={0.7} color={tone} opacity={live ? 0.5 : legible ? 0.7 : 0.22}>
        {live ? <LinearGradient start={vec(scene.cx - scene.R * Math.cos(scene.tintAngle), scene.cy - scene.R * Math.sin(scene.tintAngle))} end={vec(scene.cx + scene.R * Math.cos(scene.tintAngle), scene.cy + scene.R * Math.sin(scene.tintAngle))} colors={[latticePalette.iris[0]!, latticePalette.iris[1]!, latticePalette.iris[2]!, latticePalette.iris[0]!]} /> : null}
      </Path>
      {scene.plain.map((pts, b) => pts.length === 0 ? null : <Points key={`b${b}`} points={pts} mode="points" style="stroke" strokeCap="round" strokeWidth={2 * nodeRadius(BUCKETS[b]!.z, 1)} color={live || legible ? (BUCKETS[b]!.z > 0 ? latticePalette.white : latticePalette.back) : wavePalette.idle} opacity={legible ? Math.max(0.75, nodeOpacity(BUCKETS[b]!.z, live)) : nodeOpacity(BUCKETS[b]!.z, live)}>{BUCKETS[b]!.z < 0 ? <BlurMask blur={LATTICE_BACK_BLUR} style="normal" /> : null}</Points>)}
      {scene.iris.map((buckets, h) => buckets.map((pts, b) => pts.length === 0 ? null : <Points key={`i${h}-${b}`} points={pts} mode="points" style="stroke" strokeCap="round" strokeWidth={2 * nodeRadius(BUCKETS[b]!.z, 1)} color={latticePalette.iris[h]!} opacity={nodeOpacity(BUCKETS[b]!.z, live)} />))}
      {/* Glass shell: a faint translucent skin (no highlight spot: owner 2026-12-08), so the front nodes read as in front of it. */}
      <Circle cx={scene.cx} cy={scene.cy} r={scene.R} opacity={live ? 1 : legible ? 0.6 : 0.3}>
        <RadialGradient c={vec(scene.cx - scene.R * 0.35, scene.cy - scene.R * 0.4)} r={scene.R * 1.5} colors={["rgba(235,245,255,0.07)", "rgba(120,150,200,0.05)", "rgba(10,14,22,0.10)"]} positions={[0, 0.55, 1]} />
      </Circle>
      {/* Scan line: one soft band of light sweeping down the ball when a decision arrives (nothing otherwise). */}
      {scene.band == null ? null : <Group clip={scene.clip}>
        <Rect x={scene.cx - scene.R} y={scene.band.y - scene.R * 0.12} width={scene.R * 2} height={scene.R * 0.24} opacity={scene.band.alpha}>
          <LinearGradient start={vec(0, scene.band.y - scene.R * 0.12)} end={vec(0, scene.band.y + scene.R * 0.12)} colors={["rgba(191,233,255,0)", "rgba(191,233,255,0.38)", "rgba(191,233,255,0)"]} />
        </Rect>
      </Group>}
      {/* Film grain: fine static dots over the ball, under the lit event nodes so those stay crisp. */}
      <Group clip={grain.clip} opacity={live ? 1 : legible ? 0.6 : 0.4}>
        <Points points={grain.light as { x: number; y: number }[]} mode="points" style="stroke" strokeWidth={1} color="rgba(255,255,255,0.10)" />
        <Points points={grain.dark as { x: number; y: number }[]} mode="points" style="stroke" strokeWidth={1} color="rgba(0,0,0,0.18)" />
      </Group>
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
