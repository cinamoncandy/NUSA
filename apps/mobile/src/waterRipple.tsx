import React, { useEffect, useMemo, useRef, useState } from "react";
import { AppState, View } from "react-native";
import { Canvas, Circle, Group, Oval, Path, RadialGradient, Skia, vec } from "@shopify/react-native-skia";
import { latticePalette, spherePalette } from "./designSystem";
import { fillAdvanced, marketTickAdvanced } from "./dotSphereModel";
import { FILL_CHIP_MS } from "./dotSphere";
import { STILL_ARCS, fillRipple, pushRipple, ripplePhase, rippleRings, tickRipple, waterFrame, waterGlints, type Ripple } from "./waterRippleModel";

/**
 * Still water under the dot sphere, drawn behind it. A ripple starts only when the server's last market event time advances (lime) or its PAPER
 * fill count rises (mint); between ripples nothing is redrawn. Without live data it is faint and still, and under reduce-motion it never moves.
 * While the short "체결 n건" text is shown on it the surface steps back, so the text stays readable. Presentation only.
 */
export function WaterRipple({ size, live, lastMarketEventAt, fillCount, reducedMotion }: {
  readonly size: number;
  readonly live: boolean;
  readonly lastMarketEventAt: number | null;
  readonly fillCount: number | null;
  readonly reducedMotion: boolean | null;
}) {
  const frame = useMemo(() => waterFrame(size), [size]);
  const animate = live && reducedMotion === false;
  const ripples = useRef<readonly Ripple[]>([]);
  const previousMarket = useRef<number | null>(lastMarketEventAt);
  const previousFill = useRef<number | null>(fillCount);
  const [, setTick] = useState(0);
  const [run, setRun] = useState(0);
  const [quiet, setQuiet] = useState(false);
  const [active, setActive] = useState(AppState.currentState === "active");
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setActive(s === "active"));
    return () => sub.remove();
  }, []);
  useEffect(() => {
    const advanced = marketTickAdvanced(previousMarket.current, lastMarketEventAt);
    previousMarket.current = lastMarketEventAt;
    if (!advanced || !animate || lastMarketEventAt == null) return;
    ripples.current = pushRipple(ripples.current, tickRipple(lastMarketEventAt, Date.now()));
    setRun((n) => n + 1);
  }, [lastMarketEventAt, animate]);
  useEffect(() => {
    const rose = fillAdvanced(previousFill.current, fillCount);
    previousFill.current = fillCount;
    if (!rose) return undefined;
    setQuiet(true);
    if (animate) { ripples.current = pushRipple(ripples.current, fillRipple(Date.now())); setRun((n) => n + 1); }
    const timer = setTimeout(() => setQuiet(false), FILL_CHIP_MS);
    return () => { clearTimeout(timer); setQuiet(false); };
    // A change of `animate` alone must not end the quiet time early.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fillCount]);
  // Frames are requested only while a ripple is on the water.
  useEffect(() => {
    if (!animate) { ripples.current = []; setTick((n) => n + 1); return undefined; }
    if (!active || run === 0) return undefined;
    let handle = 0, last = 0, alive = true;
    const loop = (ts: number) => {
      if (!alive) return;
      if (ts - last >= 33) { last = ts; setTick((n) => n + 1); }
      const now = Date.now();
      if (ripples.current.some((r) => ripplePhase(r, now) != null)) handle = requestAnimationFrame(loop);
      else { ripples.current = []; setTick((n) => n + 1); }
    };
    handle = requestAnimationFrame(loop);
    return () => { alive = false; cancelAnimationFrame(handle); };
  }, [run, animate, active]);

  const still = useMemo(() => {
    if (frame == null) return null;
    const arcs = STILL_ARCS.map(([share, start, sweep, opacity]) => {
      const path = Skia.Path.Make(), rx = frame.rx * share, ry = frame.ry * share;
      path.addArc(Skia.XYWHRect(frame.cx - rx, frame.cy - ry, rx * 2, ry * 2), start, sweep);
      return { path, opacity };
    });
    const bright = Skia.Path.Make(), soft = Skia.Path.Make();
    for (const g of waterGlints(frame)) { const p = g.bright ? bright : soft; p.moveTo(g.x - g.half, g.y); p.lineTo(g.x + g.half, g.y); }
    return { arcs, bright, soft };
  }, [frame]);
  if (frame == null || still == null) return null;
  const now = Date.now();
  const surface = quiet ? 0.3 : live ? 1 : 0.5;
  return <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" testID="now-water" style={{ position: "absolute", top: frame.top, alignSelf: "center", width: frame.width, height: frame.height }}>
    <Canvas style={{ width: frame.width, height: frame.height }}>
      {/* A round glow pressed flat, so it fades out evenly to every side of the surface. */}
      <Group origin={vec(frame.cx, frame.cy)} transform={[{ scaleY: frame.ry / frame.rx }]} opacity={surface}>
        <Circle cx={frame.cx} cy={frame.cy} r={frame.rx}><RadialGradient c={vec(frame.cx, frame.cy)} r={frame.rx} colors={["rgba(127,166,200,0.16)", "rgba(127,166,200,0)"]} /></Circle>
      </Group>
      {still.arcs.map((a, i) => <Path key={i} path={a.path} style="stroke" strokeCap="round" strokeWidth={0.8} color={spherePalette.dotFront} opacity={a.opacity * surface} />)}
      <Path path={still.soft} style="stroke" strokeCap="round" strokeWidth={0.6} color={spherePalette.dotFront} opacity={0.12 * surface} />
      <Path path={still.bright} style="stroke" strokeCap="round" strokeWidth={0.7} color={spherePalette.dotFront} opacity={0.26 * surface} />
      {!animate ? null : ripples.current.flatMap((r) => rippleRings(r, now, frame).map((e, i) => <Oval key={`${r.kind}${r.born}-${i}`} x={e.cx - e.rx} y={e.cy - e.ry} width={e.rx * 2} height={e.ry * 2} style="stroke" strokeWidth={r.kind === "FILL" ? 1.4 : 1} color={r.kind === "FILL" ? latticePalette.fill : spherePalette.lime} opacity={e.opacity} />))}
    </Canvas>
  </View>;
}
