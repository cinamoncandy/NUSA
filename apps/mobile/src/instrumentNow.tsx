import React, { useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Canvas, Circle, Path, Skia } from "@shopify/react-native-skia";
import { Reveal, useReducedMotion } from "./instrumentKit";
import { DotSphere } from "./dotSphere";
import type { ReliefSectors } from "./dotSphereModel";
import { risingFrame, stageArc, type SphereFrame, type StageArc } from "./risingSphereModel";
import type { Stage } from "./stageLineModel";
import { splitHeroLines } from "./learningScreenModel";
import { aiIslandPalette } from "./designSystem";
import { calmColors, calmToneColor, type CalmTone } from "./uiKitModel";
import { readableFont, latticePalette, wavePalette } from "./designSystem";
import type { Sparkline } from "./sparklineModel";

interface Props {
  readonly tone: CalmTone;
  readonly headline: string;
  readonly sub: string | null;
  readonly dim: boolean;
  /** Server values are present and current; false keeps the sphere still and grey. */
  readonly live: boolean;
  /** The server's PAPER fill count; each real rise plays the mint effect. */
  readonly fillCount: number | null;
  /** Server-reported time of the last market event (ms); each advance lands one dot. */
  readonly lastMarketEventAt: number | null;
  /** Hourly counts lifted off the sphere; null lifts nothing. */
  readonly relief?: ReliefSectors | null;
  readonly stages: readonly Stage[];
}

/**
 * "지금", owner choice "가. 떠오르는 구체" (2026-12-27): one sentence about what is happening, then the dot sphere rising into the screen with
 * 시세 → 판단 → 주문 → 체결 on an arc above it. A stage with a count is filled, one without is hollow; an unknown count is "—". Presentation only.
 */
export function InstrumentNow({ tone, headline, sub, dim, live, fillCount, lastMarketEventAt, relief = null, stages }: Props) {
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const shown = live && !dim;
  const attention = dim || tone !== "NORMAL";
  const color = tone === "NORMAL" ? calmColors.text : calmToneColor(tone);
  const frame = useMemo(() => risingFrame(width), [width]);
  return <View testID="now-hero">
    <View style={styles.statement} accessible accessibilityRole="header" accessibilityLabel={`모의투자. ${headline}. ${sub ?? ""}`} testID={attention ? "now-banner" : "now-statement"}>
      <Text style={styles.kicker}>모의투자</Text>
      {splitHeroLines(headline).map((line, i) => <Text key={`${i}-${line}`} style={[styles.headline, { color }]} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.7}>{line}</Text>)}
      {sub ? <Text style={styles.sub}>{sub}</Text> : null}
    </View>
    <View style={[styles.scene, dim ? styles.dim : null]} onLayout={(e) => setWidth(Math.max(0, Math.round(e.nativeEvent.layout.width)))} testID="now-rising">
      {frame == null ? null : <View style={{ width: frame.width, height: frame.height }}>
        <DotSphere live={shown} lastMarketEventAt={lastMarketEventAt} fillCount={shown ? fillCount : null} relief={shown ? relief : null} width={frame.width} frame={frame} reducedMotion={reduced} />
        <StageArcView arc={stageArc(stages, frame)} frame={frame} />
      </View>}
    </View>
  </View>;
}

/** The arc and its four stages. The lit part runs through the stages that really have a count. */
function StageArcView({ arc, frame }: { readonly arc: StageArc; readonly frame: SphereFrame }) {
  const segments = useMemo(() => arc.nodes.slice(1).map((to, i) => {
    const from = arc.nodes[i]!;
    const path = Skia.Path.Make();
    const angle = (x: number, y: number) => (Math.atan2(y - frame.cy, x - frame.cx) * 180) / Math.PI;
    const start = angle(from.x, from.y);
    path.addArc(Skia.XYWHRect(frame.cx - arc.radius, frame.cy - arc.radius, arc.radius * 2, arc.radius * 2), start, angle(to.x, to.y) - start);
    return { path, lit: from.state === "passed" && to.state === "passed" };
  }), [arc, frame]);
  return <View style={StyleSheet.absoluteFill} pointerEvents="none" accessible accessibilityLabel={arc.nodes.map((n) => `${n.label} ${n.spoken}`).join(", ")} testID="now-stage-arc">
    <Canvas style={{ width: frame.width, height: frame.height }}>
      {segments.map((segment, i) => <Path key={i} path={segment.path} style="stroke" strokeWidth={1.6} color={segment.lit ? latticePalette.white : wavePalette.idle} opacity={segment.lit ? 1 : 0.6} />)}
      {arc.nodes.map((n) => n.state === "passed"
        ? <Circle key={n.key} cx={n.x} cy={n.y} r={6} color={n.key === "fill" ? latticePalette.fill : latticePalette.white} />
        : <Circle key={n.key} cx={n.x} cy={n.y} r={5.2} style="stroke" strokeWidth={1.6} color={calmColors.muted} />)}
    </Canvas>
    {arc.nodes.map((n) => <View key={n.key} style={[styles.node, { left: n.x - NODE_WIDTH / 2, top: n.y - 58 }]} testID={`now-stage-${n.key}`}>
      <Text style={[styles.nodeValue, { color: n.state !== "passed" ? calmColors.muted : n.key === "fill" ? latticePalette.fill : calmColors.text }]} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.3}>{n.value}</Text>
      <Text style={styles.nodeLabel} numberOfLines={1} maxFontSizeMultiplier={1.3}>{n.label}</Text>
    </View>)}
  </View>;
}
const NODE_WIDTH = 68;

/** Account value in the instrument language: a section label, the amount in the mono display face, and the change since the start. */
export function InstrumentEquity({ value, caption, tone, dim }: { readonly value: string; readonly caption: string | null; readonly tone: CalmTone; readonly dim: boolean }) {
  const reduced = useReducedMotion();
  // The dim sits on an outer View: Reveal animates opacity itself and would override it.
  return <View style={dim ? styles.dim : undefined}>
    <Reveal index={6} reducedMotion={reduced} style={styles.equity}>
      {/* 구체B (mock "순손익" row): one quiet line, label left and value right, instead of a 34 px heading. */}
      <View style={styles.equityRow} accessible accessibilityLabel={`평가금액 ${value}`}>
        <Text style={styles.equityLabel}>평가금액 · 모의투자</Text>
        <Text style={styles.equityValue} accessibilityRole="header" numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
      </View>
      {caption ? <Text style={[styles.equityCaption, { color: calmToneColor(tone) }]}>{caption}</Text> : null}
    </Reveal>
  </View>;
}


/** 12 hourly bars, oldest first. An hour without a server record is a thin dash, never a zero-height bar; with no record at all only the note is drawn. */
export function MiniSpark({ line, color, label }: { readonly line: Sparkline; readonly color: string; readonly label: string }) {
  return <View style={styles.sparkWrap} accessible accessibilityLabel={`${label} 최근 12시간, ${line.note}`} testID={`spark-${label}`}>
    {line.recorded === 0 ? null : <View style={styles.sparkBars}>
      {line.heights.map((h, i) => h == null
        ? <View key={i} style={styles.sparkGap} />
        : <View key={i} style={[styles.sparkBar, { height: Math.max(2, Math.round(h * 18)), backgroundColor: color }]} />)}
    </View>}
    <Text style={styles.sparkNote}>{line.note}</Text>
  </View>;
}

const styles = StyleSheet.create({
  dim: { opacity: 0.75 },
  statement: { paddingHorizontal: 20, paddingTop: 20 },
  kicker: { color: calmColors.muted, fontSize: readableFont(14), fontWeight: "600" },
  headline: { fontSize: 38, lineHeight: 46, fontWeight: "700", letterSpacing: -1 },
  sub: { color: calmColors.muted, fontSize: readableFont(15), lineHeight: 22, marginTop: 8 },
  scene: { marginTop: 14, alignItems: "center" },
  node: { position: "absolute", width: NODE_WIDTH, alignItems: "center" },
  nodeValue: { fontSize: 17, lineHeight: 23, fontWeight: "600", fontVariant: ["tabular-nums"] },
  nodeLabel: { color: calmColors.muted, fontSize: readableFont(13), lineHeight: 18 },
  equity: { paddingHorizontal: 20, marginTop: 18, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: calmColors.line, paddingTop: 14 },
  equityRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 12 },
  equityLabel: { color: calmColors.muted, fontSize: readableFont(13) },
  equityValue: { color: calmColors.text, fontSize: 18, lineHeight: 24, fontWeight: "700", fontVariant: ["tabular-nums"], flexShrink: 1 },
  equityCaption: { fontSize: readableFont(12), marginTop: 4, letterSpacing: 0.4, textAlign: "right" },
  sparkWrap: { width: "100%", marginTop: 8 },
  sparkBars: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", height: 18 },
  sparkBar: { width: 8, borderRadius: 2, opacity: 0.85 },
  sparkGap: { width: 8, height: 1, backgroundColor: aiIslandPalette.glassEdge },
  sparkNote: { color: calmColors.muted, fontSize: readableFont(11), marginTop: 4 },
});
