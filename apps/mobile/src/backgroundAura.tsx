import React, { useEffect, useRef, useState } from "react";
import { StyleSheet } from "react-native";
import { Canvas, LinearGradient, Rect, vec } from "@shopify/react-native-skia";
import { calmPalette, latticePalette, spherePalette } from "./designSystem";
import { auraAnimating, auraFrame, detectAuraEvent, mergeAuraPulse, toRgba, type AuraCounters, type AuraKind, type AuraPulse } from "./auraModel";

/** Colour per event, all from design tokens: tick lime, stop amber, pass ice, fill mint, idle white. */
const AURA_TOKEN: Readonly<Record<AuraKind | "IDLE", string>> = Object.freeze({
  TICK: spherePalette.lime,
  STOP: calmPalette.attention,
  PASS: latticePalette.ice,
  FILL: latticePalette.fill,
  IDLE: spherePalette.white,
});

interface Props {
  readonly width: number;
  readonly height: number;
  readonly counters: AuraCounters;
  /** The flow is stopped at a stage: decisions that rise are STOP (amber), the resting light is faintly amber. */
  readonly stopped: boolean;
  readonly reducedMotion: boolean | null;
}

/**
 * Soft light on the bottom and side edges of the home screen (owner 2026-12-21). Static at rest; a requestAnimationFrame loop runs only
 * while a pulse is fading, so an idle screen costs nothing. No blur (cost on phones is unmeasured). Presentation only, never touches input.
 */
export function BackgroundAura({ width, height, counters, stopped, reducedMotion }: Props) {
  const prev = useRef<AuraCounters | null>(null);
  const pulse = useRef<AuraPulse | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const reduced = reducedMotion !== false;
  const { lastMarketEventAt, decisionCount, fillCount } = counters;

  useEffect(() => {
    const next: AuraCounters = { lastMarketEventAt, decisionCount, fillCount };
    const kind = detectAuraEvent(prev.current, next, stopped);
    prev.current = next;
    if (kind == null || reduced) return undefined;
    const t = Date.now();
    pulse.current = mergeAuraPulse(pulse.current, kind, t);
    let raf = 0;
    const step = () => {
      const n = Date.now();
      setNow(n);
      if (auraAnimating(pulse.current, n)) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [lastMarketEventAt, decisionCount, fillCount, stopped, reduced]);

  if (width <= 0 || height <= 0) return null;
  const frame = auraFrame(pulse.current, now, stopped, reduced);
  const token = AURA_TOKEN[frame.kind];
  const bottomH = Math.min(height * 0.3, 260);
  const sideW = Math.min(width * 0.16, 70);
  const strong = toRgba(token, frame.level);
  const side = toRgba(token, frame.level * 0.55);
  const none = toRgba(token, 0);
  return <Canvas style={[StyleSheet.absoluteFill, { width, height }]} pointerEvents="none" testID="home-aura">
    <Rect x={0} y={height - bottomH} width={width} height={bottomH}>
      <LinearGradient start={vec(0, height - bottomH)} end={vec(0, height)} colors={[none, strong]} />
    </Rect>
    <Rect x={0} y={0} width={sideW} height={height}>
      <LinearGradient start={vec(0, 0)} end={vec(sideW, 0)} colors={[side, none]} />
    </Rect>
    <Rect x={width - sideW} y={0} width={sideW} height={height}>
      <LinearGradient start={vec(width - sideW, 0)} end={vec(width, 0)} colors={[none, side]} />
    </Rect>
  </Canvas>;
}

