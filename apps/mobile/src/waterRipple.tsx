import React, { useEffect, useMemo, useRef, useState } from "react";
import { AppState, View } from "react-native";
import { Canvas, Points, Rect, Shader, Skia, type SkRuntimeEffect } from "@shopify/react-native-skia";
import { fillAdvanced, marketTickAdvanced } from "./dotSphereModel";
import type { SphereFeed } from "./sphereMotionModel";
import { fillRipple, mirrorBatches, pushRipple, ringOf, rippleAlive, surgeOf, swellOf, tickRipple, waterFrame, waterUniforms, type Ring, type Ripple } from "./waterRippleModel";
import { WATER_SHADER } from "./waterShader";

/**
 * The lake under the dot sphere, drawn behind it. It mirrors the frame the sphere drew last and is almost still. Only when the server's last market
 * event time advances (lime ring, light surge) or its PAPER fill count rises (mint ring, strong surge) does it surge, and then it calms again. Under reduce-motion nothing moves. Presentation only.
 */
export function WaterRipple({ size, wide, feed, live, lastMarketEventAt, fillCount, reducedMotion }: {
  readonly size: number;
  /** Room across the screen; the water may reach beyond the sphere's square. */
  readonly wide: number;
  /** What the sphere drew last. */
  readonly feed: SphereFeed;
  readonly live: boolean;
  readonly lastMarketEventAt: number | null;
  readonly fillCount: number | null;
  readonly reducedMotion: boolean | null;
}) {
  const frame = useMemo(() => waterFrame(size, wide), [size, wide]);
  const animate = live && reducedMotion === false;
  const ripples = useRef<readonly Ripple[]>([]);
  const previousMarket = useRef<number | null>(lastMarketEventAt);
  const previousFill = useRef<number | null>(fillCount);
  const [, setTick] = useState(0);
  const drawnAt = useRef(0);
  const since = useRef(Date.now());
  const [run, setRun] = useState(0);
  const [active, setActive] = useState(AppState.currentState === "active");
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setActive(s === "active"));
    return () => sub.remove();
  }, []);
  // The sphere asks for the frames; the water draws the same ones.
  useEffect(() => {
    const listener = () => { drawnAt.current = Date.now(); setTick((n) => n + 1); };
    feed.listener = listener;
    if (feed.current != null) listener();
    return () => { if (feed.listener === listener) feed.listener = null; };
  }, [feed]);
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
    if (!rose || !animate) return;
    ripples.current = pushRipple(ripples.current, fillRipple(Date.now()));
    setRun((n) => n + 1);
  }, [fillCount, animate]);
  // Frames of its own are requested only while an event still moves the water, and drawn only when the sphere draws none.
  useEffect(() => {
    if (!animate) { ripples.current = []; setTick((n) => n + 1); return undefined; }
    if (!active || run === 0) return undefined;
    let handle = 0, last = 0, alive = true;
    const loop = (ts: number) => {
      if (!alive) return;
      const now = Date.now();
      if (ts - last >= 33) { last = ts; if (now - drawnAt.current > 60) setTick((n) => n + 1); }
      if (ripples.current.some((r) => rippleAlive(r, now))) handle = requestAnimationFrame(loop);
      else { ripples.current = []; setTick((n) => n + 1); }
    };
    handle = requestAnimationFrame(loop);
    return () => { alive = false; cancelAnimationFrame(handle); };
  }, [run, animate, active]);

  if (frame == null) return null;
  const now = Date.now(), sphere = feed.current;
  if (sphere == null) return null;
  const rings = animate ? ripples.current.map((r) => ringOf(r, now, frame)).filter((r): r is Ring => r != null) : [];
  const surge = surgeOf(animate ? ripples.current : [], now, since.current);
  const { seconds, swell } = swellOf(sphere), effect = waterEffect();
  return <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" testID="now-water" style={{ position: "absolute", top: frame.top, alignSelf: "center", width: frame.width, height: frame.height }}>
    <Canvas style={{ width: frame.width, height: frame.height }}>
      {effect == null ? null : <Rect x={0} y={0} width={frame.width} height={frame.height}><Shader source={effect} uniforms={waterUniforms(frame, sphere, rings, surge)} /></Rect>}
      {mirrorBatches(sphere.dots, frame, seconds, rings, swell, surge).map((b) => <Points key={`${b.color}${b.opacity}`} points={b.points} mode="lines" style="stroke" strokeCap="round" strokeWidth={b.width} color={b.color} opacity={b.opacity * (0.6 + 0.4 * sphere.glow)} />)}
    </Canvas>
  </View>;
}

/** Compiled once, at the first drawing. Null when the device refuses it: then only the mirrored dots are drawn. */
let compiled: SkRuntimeEffect | null | undefined;
function waterEffect(): SkRuntimeEffect | null {
  if (compiled === undefined) { try { compiled = Skia.RuntimeEffect.Make(WATER_SHADER); } catch { compiled = null; } }
  return compiled;
}
