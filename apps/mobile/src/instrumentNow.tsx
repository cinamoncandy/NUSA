import React, { useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Reveal, useReducedMotion } from "./instrumentKit";
import { DotSphere } from "./dotSphere";
import { WaterRipple } from "./waterRipple";
import { RESTING, marketRecent, type SphereFeed, type TurnState } from "./sphereMotionModel";
import { DecisionLinks } from "./decisionLinks";
import { DecodedText } from "./decodeText";
import { NowPill, PILL_COLOR } from "./nowPill";
import { usePillEvent } from "./usePillEvent";
import { useForeground } from "./useForeground";
import { useFreshCounts } from "./useFreshCounts";
import type { PillCounts } from "./nowPillModel";
import type { PaperOrderReasonCategory } from "./paperOrderReason";
import type { ReliefSectors } from "./dotSphereModel";
import { stageNodes, stagePeriod, type Stage, type StageNode } from "./stageLineModel";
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
  /** The server's own counts since it started; a real rise makes the pill grow. */
  readonly counts: PillCounts;
  /** When the server made these values (ms), or null. */
  readonly snapshotAt: number | null;
  /** What the last decision came to, as the server reported it. */
  readonly outcome?: PaperOrderReasonCategory | null;
  /** The one thing the person can do about this state (연결 설정 열기), right under the statement. Null draws nothing. */
  readonly action?: { readonly label: string; readonly onPress: () => void } | null;
}

/**
 * "지금" (owner 2026-12-27): one sentence about what is happening, the owner's original dot sphere over still water, then one pill with the counts
 * that grows when a decision, an order or a fill really happened (owner choice "가"). Presentation only.
 */
export function InstrumentNow({ tone, headline, sub, dim, live, fillCount, lastMarketEventAt, relief = null, stages, counts, snapshotAt, outcome = null, action = null }: Props) {
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const epoch = useRef(Date.now()).current;
  // One turn for the sphere and the net over it: the sphere moves it on, the net only reads it.
  const turn = useRef<TurnState>(RESTING);
  // What the sphere drew last: the water mirrors exactly that.
  const feed = useRef<SphereFeed>({ current: null, listener: null }).current;
  const shown = live && !dim;
  // Turning and breathing look like market activity, so they need a recent market event, not only known counts.
  const moving = shown && marketRecent(lastMarketEventAt, snapshotAt);
  // A count that rose while the app was away is not something that happens now, for the pill, the water and the sphere alike.
  const foreground = useForeground();
  const fresh = useFreshCounts(shown && foreground, snapshotAt);
  const event = usePillEvent(fresh, counts, outcome);
  const attention = dim || tone !== "NORMAL";
  const color = tone === "NORMAL" ? calmColors.text : calmToneColor(tone);
  return <View testID="now-hero">
    <View style={styles.statement} accessible accessibilityRole="header" accessibilityLabel={`모의투자. ${headline}. ${sub ?? ""}`} testID={attention ? "now-banner" : "now-statement"}>
      {splitHeroLines(headline).map((line, i) => <DecodedText key={i} text={line} reducedMotion={reduced} style={[styles.headline, { color }]} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.7} />)}
      {sub ? <Text style={styles.sub}>{sub}</Text> : null}
    </View>
    {action == null ? null : <Pressable accessibilityRole="button" onPress={action.onPress} style={({ pressed }) => [styles.action, pressed ? styles.dim : null]} testID="now-setup">
      <Text style={styles.actionText}>{action.label}</Text>
    </Pressable>}
    <View style={styles.scene} pointerEvents="none" onLayout={(e) => setWidth(Math.max(0, Math.round(e.nativeEvent.layout.width)))}>
      {width > 0 ? <WaterRipple size={Math.min(width, SPHERE_MAX)} wide={width} feed={feed} live={shown} lastMarketEventAt={lastMarketEventAt} fillCount={fresh ? fillCount : null} reducedMotion={reduced} /> : null}
      {width > 0 ? <DotSphere live={shown} idle={moving} lastMarketEventAt={lastMarketEventAt} fillCount={fresh ? fillCount : null} relief={shown ? relief : null} width={Math.min(width, SPHERE_MAX)} reducedMotion={reduced} epoch={epoch} turn={turn} feed={feed} showChip={false} alive /> : null}
      {width > 0 ? <DecisionLinks size={Math.min(width, SPHERE_MAX)} live={shown} turn={turn} eventAt={event?.at ?? null} color={event == null ? latticePalette.ice : PILL_COLOR[event.kind]} epoch={epoch} reducedMotion={reduced} /> : null}
    </View>
    <NowPill event={event} nodes={stageNodes(stages)} period={stagePeriod(stages)} dim={dim} available={width} reducedMotion={reduced} />
  </View>;
}

/** The four counted stages on one line, in the folded detail. The line is lit only between stages that both really have a count. */
export function StageRow({ stages, dim }: { readonly stages: readonly Stage[]; readonly dim: boolean }) {
  const nodes: readonly StageNode[] = stageNodes(stages), period = stagePeriod(stages);
  return <View style={dim ? styles.dim : null} accessible accessibilityLabel={`${period == null ? "" : `${period}. `}${nodes.map((n) => `${n.label} ${n.spoken}`).join(", ")}`} testID="now-stage-row">
    <View style={styles.stages}>
    {nodes.map((n, i) => {
      const passed = n.state === "passed", mark = n.key === "fill" ? latticePalette.fill : latticePalette.white;
      return <View key={n.key} style={styles.node} testID={`now-stage-${n.key}`}>
        {i === 0 ? null : <View style={[styles.link, { backgroundColor: passed && nodes[i - 1]!.state === "passed" ? latticePalette.white : wavePalette.idle }]} />}
        <View style={[styles.mark, passed ? { backgroundColor: mark, borderColor: mark } : null]} />
        <Text style={[styles.nodeValue, { color: !passed ? calmColors.muted : n.key === "fill" ? latticePalette.fill : calmColors.text }]} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.3}>{n.value}</Text>
        <Text style={styles.nodeLabel} numberOfLines={1} maxFontSizeMultiplier={1.3}>{n.label}</Text>
      </View>;
    })}
    </View>
    {period == null ? null : <Text style={styles.period} numberOfLines={1} maxFontSizeMultiplier={1.3} testID="now-stage-period">{period}</Text>}
  </View>;
}
// The sphere is capped so it fits above the tab bar on a normal phone.
const SPHERE_MAX = 340;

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
  // The shared NUSA bar above takes about 18 dp more than the old brand row: these gaps give it back so the three tiles stay above the menu.
  statement: { paddingHorizontal: 20, paddingTop: 2 },
  headline: { fontSize: 38, lineHeight: 46, fontWeight: "300", letterSpacing: -1.4 },
  sub: { color: calmColors.muted, fontSize: readableFont(15), lineHeight: 22, marginTop: 8 },
  action: { alignSelf: "flex-start", minHeight: 48, justifyContent: "center", marginHorizontal: 20, marginTop: 10, paddingHorizontal: 22, borderRadius: 24, backgroundColor: calmColors.text },
  actionText: { color: calmColors.ground, fontSize: readableFont(15), fontWeight: "700" },
  // The sphere's own square has about 30 empty points above the minute dial; the sphere moves up into that space, unchanged. Below it lies the
  // water: the padding gives the 12 points back, so the pill and the tiles keep their place, and the faint end of the water runs on behind the pill.
  scene: { marginTop: -28, paddingBottom: 12 },
  stages: { flexDirection: "row", paddingHorizontal: 12 },
  node: { flex: 1, minWidth: 0, alignItems: "center", paddingHorizontal: 4 },
  link: { position: "absolute", top: 5, left: "-50%", width: "100%", height: 1.5, transform: [{ scaleX: 0.72 }] },
  mark: { width: 12, height: 12, borderRadius: 6, borderWidth: 1.6, borderColor: calmColors.muted, marginBottom: 4 },
  nodeValue: { fontSize: 17, lineHeight: 23, fontWeight: "600", fontVariant: ["tabular-nums"] },
  nodeLabel: { color: calmColors.muted, fontSize: readableFont(13), lineHeight: 18 },
  period: { color: calmColors.muted, fontSize: readableFont(12), lineHeight: 17, textAlign: "center", marginTop: 2 },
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
