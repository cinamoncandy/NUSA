import React, { useEffect, useMemo, useRef, useState } from "react";
import type { AmbientTone } from "./sparklineModel";
import { Animated, Easing, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { Canvas, Group, LinearGradient, Points, RadialGradient, Rect, RoundedRect, Skia, vec } from "@shopify/react-native-skia";
import { aiIslandMotion, aiIslandPalette, readableFont } from "./designSystem";
import { fieldFonts } from "./fieldFonts";
import { calmColors } from "./uiKitModel";
import { AiShellContext } from "./aiShellContext";
import { ForceDarkTheme } from "./ThemeProvider";
import { useReducedMotion } from "./instrumentKit";
import { STAGE_STEP_MS, traceLabelOpacity, type AiChip, type TraceStep } from "./stageTraceModel";

/**
 * AI island kit (owner-chosen 2026-10-29): the backdrop, frosted glass panels, the status chip and the stage trace that every screen
 * shares, so the whole app moves and looks like the island on "지금". Presentation only: each part shows what it is given and invents
 * nothing. All motion uses aiIslandMotion and stops under the OS reduce-motion setting (or before the OS answers).
 */
export const aiEase = Easing.bezier(...aiIslandMotion.curve);

const GRID_STEP = 28;
const GLOW_COLORS: Record<AmbientTone, string> = { mint: aiIslandPalette.glowMint, amber: aiIslandPalette.glowAmber, red: aiIslandPalette.glowRed, neutral: aiIslandPalette.glowNeutral };

/** The deep ground with a soft glow at the top and a faint dot matrix (instead of lines) that fades out towards the edges and the bottom. */
export function AiBackdrop({ width, height, glow = "neutral" }: { readonly width: number; readonly height: number; readonly glow?: AmbientTone }) {
  const dots = useMemo(() => {
    const points: { x: number; y: number }[] = [];
    for (let x = GRID_STEP; x < width; x += GRID_STEP) for (let y = GRID_STEP; y < height; y += GRID_STEP) points.push({ x, y });
    return points;
  }, [width, height]);
  if (width <= 0 || height <= 0) return null;
  return <Canvas style={[StyleSheet.absoluteFill, { width, height }]} pointerEvents="none">
    <Rect x={0} y={0} width={width} height={height} color={aiIslandPalette.ground} />
    <Rect x={0} y={0} width={width} height={height}>
      <RadialGradient c={vec(width / 2, 0)} r={Math.max(width, height * 0.6)} colors={[aiIslandPalette.groundGlow, "transparent"]} />
    </Rect>
    <Rect x={0} y={0} width={width} height={height}>
      <RadialGradient c={vec(width / 2, 0)} r={width * 0.9} colors={[GLOW_COLORS[glow], "transparent"]} />
    </Rect>
    <Rect x={0} y={0} width={width} height={height}>
      <RadialGradient c={vec(width * 0.82, height * 0.12)} r={width * 0.75} colors={[aiIslandPalette.aurora, "transparent"]} />
    </Rect>
    <Rect x={0} y={0} width={width} height={height}>
      <RadialGradient c={vec(0, height * 0.9)} r={width * 0.9} colors={[aiIslandPalette.auroraLow, "transparent"]} />
    </Rect>
    {/* Two soft ice lights behind the cards (middle left, lower right): glass picks up their light. */}
    <Rect x={0} y={0} width={width} height={height}>
      <RadialGradient c={vec(width * 0.1, height * 0.55)} r={width * 0.75} colors={[aiIslandPalette.orbMid, "transparent"]} />
    </Rect>
    <Rect x={0} y={0} width={width} height={height}>
      <RadialGradient c={vec(width * 0.95, height * 0.82)} r={width * 0.85} colors={[aiIslandPalette.orbLow, "transparent"]} />
    </Rect>
    {/* layer: the dstIn mask must apply to the grid alone, not to the ground and glow drawn before it. */}
    <Group layer>
      <Points points={dots} mode="points" style="stroke" strokeCap="round" strokeWidth={1.6} color={aiIslandPalette.grid} />
      <Rect x={0} y={0} width={width} height={height} blendMode="dstIn">
        <RadialGradient c={vec(width / 2, height * 0.32)} r={width * 0.8} colors={["black", "transparent"]} />
      </Rect>
    </Group>
  </Canvas>;
}

/** Fades in and rises by aiIslandMotion.riseDistance, staggered by index. Shown at once under reduce-motion. */
export function AiRise({ index = 0, reducedMotion, style, children, testID }: { readonly index?: number; readonly reducedMotion: boolean | null; readonly style?: StyleProp<ViewStyle>; readonly children: React.ReactNode; readonly testID?: string }) {
  const v = useRef(new Animated.Value(reducedMotion === false ? 0 : 1)).current;
  useEffect(() => {
    if (reducedMotion !== false) { v.setValue(1); return undefined; }
    const anim = Animated.timing(v, { toValue: 1, duration: aiIslandMotion.transitionMs * 2, delay: Math.min(index, 6) * aiIslandMotion.staggerMs, easing: aiEase, useNativeDriver: true });
    anim.start();
    return () => anim.stop();
  }, [reducedMotion, index, v]);
  const translateY = v.interpolate({ inputRange: [0, 1], outputRange: [aiIslandMotion.riseDistance, 0] });
  return <Animated.View testID={testID} style={[style, { opacity: v, transform: [{ translateY }] }]}>{children}</Animated.View>;
}

/** A frosted glass panel: a faint fill, a hairline edge, rounded corners. */
export function GlassPanel({ children, style, strong = false, testID }: { readonly children: React.ReactNode; readonly style?: StyleProp<ViewStyle>; readonly strong?: boolean; readonly testID?: string }) {
  return <View testID={testID} style={[styles.glass, strong && styles.glassStrong, style]}><GlassEdge radius={18} />{children}</View>;
}

/**
 * The AI-glass finish of a card: a diagonal sheen over the body and a one-pixel gradient edge (bright top left, fading, a cool glow at the
 * far corner). Drawn once per card as a small Skia canvas; never takes touches. Presentation only.
 */
/** The specular catch sits in the corner that holds no text (rule R-C3); its reach is capped so it never spreads over a label. */
export const GLASS_SPECULAR_X = 0.88;
export const GLASS_SPECULAR_MAX_R = 120;

export function GlassEdge({ radius }: { readonly radius: number }) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  return <View pointerEvents="none" style={StyleSheet.absoluteFill} onLayout={(e) => setSize({ width: Math.round(e.nativeEvent.layout.width), height: Math.round(e.nativeEvent.layout.height) })}>
    {size.width < 8 || size.height < 8 ? null : <Canvas style={{ width: size.width, height: size.height }}>
      <RoundedRect x={0.5} y={0.5} width={size.width - 1} height={size.height - 1} r={radius}>
        <LinearGradient start={vec(0, 0)} end={vec(size.width * 0.7, size.height)} colors={[aiIslandPalette.glassBodyLit, aiIslandPalette.glassBodyMid, aiIslandPalette.glassBodyFar]} positions={[0, 0.5, 1]} />
      </RoundedRect>
      {/* Liquid glass: a specular catch in the top right corner (never behind the label at the top left) and a soft diagonal light streak. */}
      <RoundedRect x={0.5} y={0.5} width={size.width - 1} height={Math.min(size.height - 1, size.height * 0.55)} r={radius}>
        <RadialGradient c={vec(size.width * GLASS_SPECULAR_X, 0)} r={Math.min(GLASS_SPECULAR_MAX_R, Math.max(40, size.width * 0.35))} colors={[aiIslandPalette.glassSpecular, "transparent"]} />
      </RoundedRect>
      <RoundedRect x={0.5} y={0.5} width={size.width - 1} height={size.height - 1} r={radius}>
        <LinearGradient start={vec(size.width * 0.3, 0)} end={vec(size.width * 0.7, size.height)} colors={["transparent", aiIslandPalette.glassStreak, "transparent"]} positions={[0.35, 0.5, 0.65]} />
      </RoundedRect>
      <RoundedRect x={0.5} y={0.5} width={size.width - 1} height={size.height - 1} r={radius} style="stroke" strokeWidth={1}>
        <LinearGradient start={vec(0, 0)} end={vec(size.width, size.height)} colors={[aiIslandPalette.glassEdgeLit, aiIslandPalette.glassEdgeMid, aiIslandPalette.glassEdgeFar]} positions={[0, 0.55, 1]} />
      </RoundedRect>
      <RoundedRect x={1.5} y={1.5} width={size.width - 3} height={size.height - 3} r={Math.max(0, radius - 1)} style="stroke" strokeWidth={1}>
        <LinearGradient start={vec(0, size.height)} end={vec(size.width, size.height)} colors={["transparent", aiIslandPalette.glassRimLow, "transparent"]} positions={[0, 0.5, 1]} />
      </RoundedRect>
    </Canvas>}
  </View>;
}

/** The small mono label inside a panel, with an optional right-hand value. */
export function PanelLabel({ left, right = null, rightColor }: { readonly left: string; readonly right?: string | null; readonly rightColor?: string }) {
  return <View style={styles.panelLabel}>
    <Text style={[fieldFonts.mono, styles.panelLabelText]} numberOfLines={1}>{left}</Text>
    {right == null ? null : <Text style={[fieldFonts.mono, styles.panelLabelText, rightColor ? { color: rightColor } : null]}>{right}</Text>}
  </View>;
}

/** The status chip at the top: a breathing dot and a short label. `live` false shows it grey and still. */
export function AiStatusChip({ text, live, reducedMotion, testID = "ai-status-chip" }: { readonly text: string; readonly live: boolean; readonly reducedMotion: boolean | null; readonly testID?: string }) {
  const v = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (!live || reducedMotion !== false) { v.setValue(1); return undefined; }
    const half = aiIslandMotion.breathMs / 2;
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(v, { toValue: 0.3, duration: half, easing: aiEase, useNativeDriver: true }),
      Animated.timing(v, { toValue: 1, duration: half, easing: aiEase, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [live, reducedMotion, v]);
  const color = live ? aiIslandPalette.accentEnd : aiIslandPalette.label;
  return <View testID={testID} style={[styles.chip, live ? styles.chipLive : styles.chipIdle]} accessible accessibilityLabel={text}>
    <Animated.View style={[styles.chipDot, { backgroundColor: color, opacity: v, transform: [{ scale: v.interpolate({ inputRange: [0.3, 1], outputRange: [0.6, 1] }) }] }]} />
    <Text style={[fieldFonts.mono, styles.chipText, { color }]} numberOfLines={1}>{text}</Text>
  </View>;
}

/** 시세 → 판단 → 주문 → 체결: passed stages joined by the accent line, the broken one lit, the rest faint. */
function TraceLabel({ step, index, reducedMotion }: { readonly step: TraceStep; readonly index: number; readonly reducedMotion: boolean | null }) {
  const target = traceLabelOpacity(step.state);
  const v = useRef(new Animated.Value(reducedMotion === false ? 0.15 : target)).current;
  useEffect(() => {
    // The stages light one after another (90 ms apart) whenever the trace is drawn or its broken stage changes; reduce-motion settles at once.
    if (reducedMotion !== false) { v.setValue(target); return undefined; }
    v.setValue(0.15);
    const anim = Animated.timing(v, { toValue: target, duration: 160, delay: index * STAGE_STEP_MS, easing: Easing.out(Easing.quad), useNativeDriver: true });
    anim.start();
    return () => anim.stop();
  }, [step.state, target, index, reducedMotion, v]);
  return <Animated.Text style={[fieldFonts.mono, styles.traceLabel, step.state === "BROKEN" ? styles.traceBroken : step.state === "AHEAD" ? styles.traceAhead : null, { opacity: v }]}>{step.label}</Animated.Text>;
}

export function StageTrace({ steps, testID = "stage-trace" }: { readonly steps: readonly TraceStep[]; readonly testID?: string }) {
  const reduced = useReducedMotion();
  return <View style={styles.trace} testID={testID} importantForAccessibility="no-hide-descendants">
    {steps.map((s, i) => <React.Fragment key={s.id}>
      <TraceLabel step={s} index={i} reducedMotion={reduced} />
      {i === steps.length - 1 ? null : <View style={[styles.traceLine, s.state !== "PASSED" && styles.traceLineIdle]}>
        {s.state === "PASSED" ? <Canvas style={StyleSheet.absoluteFill}><Rect x={0} y={0} width={64} height={3}><LinearGradient start={vec(0, 0)} end={vec(32, 0)} colors={[aiIslandPalette.accentStart, aiIslandPalette.accentEnd]} /></Rect></Canvas> : null}
      </View>}
    </React.Fragment>)}
  </View>;
}

/** The same backdrop (ground + state glow) behind a screen that has no AiShell of its own (기록, 실거래), so every tab looks alike. */
export function AiBackdropFrame({ glow = "neutral", children }: { readonly glow?: AmbientTone; readonly children: React.ReactNode }) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  return <View style={styles.shell} onLayout={(e) => setSize({ width: Math.round(e.nativeEvent.layout.width), height: Math.round(e.nativeEvent.layout.height) })}>
    <AiBackdrop width={size.width} height={size.height} glow={glow} />
    {children}
  </View>;
}

/**
 * The common frame of every tab screen: the navy backdrop, a fixed top bar with the status chip, and the screen below it. The NUSA
 * name and island mark live in the app header (and on 지금), so the shell does not draw them again.
 * Scroll views placed inside must use a transparent background so the backdrop shows through.
 */
export function AiShell({ chip, children, testID }: { readonly chip: AiChip; readonly children: React.ReactNode; readonly testID?: string }) {
  const reduced = useReducedMotion();
  const [size, setSize] = useState({ width: 0, height: 0 });
  return <View testID={testID} style={styles.shell} onLayout={(e) => setSize({ width: Math.round(e.nativeEvent.layout.width), height: Math.round(e.nativeEvent.layout.height) })}>
    <AiBackdrop width={size.width} height={size.height} />
    <View style={styles.topBar}>
      <AiStatusChip text={chip.text} live={chip.live} reducedMotion={reduced} />
    </View>
    <View style={styles.shellBody}><AiShellContext.Provider value><ForceDarkTheme>{children}</ForceDarkTheme></AiShellContext.Provider></View>
  </View>;
}

const styles = StyleSheet.create({
  shell: { flex: 1, backgroundColor: aiIslandPalette.ground },
  shellBody: { flex: 1 },
  topBar: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", paddingHorizontal: 20, paddingTop: 14, paddingBottom: 6 },
  glass: { backgroundColor: aiIslandPalette.glass, borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, borderColor: aiIslandPalette.glassEdge, borderTopColor: aiIslandPalette.glassTopEdge, overflow: "hidden", paddingHorizontal: 16, paddingVertical: 14 },
  glassStrong: { backgroundColor: aiIslandPalette.glassStrong },
  panelLabel: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  panelLabelText: { color: aiIslandPalette.label, fontSize: readableFont(11), letterSpacing: 1 },
  chip: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 11, paddingVertical: 5, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth },
  chipLive: { backgroundColor: aiIslandPalette.chipFill, borderColor: aiIslandPalette.chipEdge },
  chipIdle: { backgroundColor: aiIslandPalette.idleFill, borderColor: aiIslandPalette.idleEdge },
  chipDot: { width: 6, height: 6, borderRadius: 3 },
  chipText: { fontSize: readableFont(11), letterSpacing: 0.6 },
  trace: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 10 },
  traceLabel: { color: aiIslandPalette.accentStart, fontSize: readableFont(11) },
  traceBroken: { color: calmColors.text, fontWeight: "700" },
  traceAhead: { color: aiIslandPalette.label, opacity: 0.6 },
  traceLine: { width: 28, height: 3, borderRadius: 2, overflow: "hidden" },
  traceLineIdle: { backgroundColor: aiIslandPalette.traceIdle },
});
