import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { HeartbeatPulse } from "./heartbeatPulse";
import { splitHeroLines } from "./learningScreenModel";
import { InstrumentHero, Odometer, Reveal, SectionLabel, useReducedMotion } from "./instrumentKit";
import { LatticeSphere } from "./latticeSphere";
import { GlassPanel } from "./aiKit";
import { aiIslandPalette } from "./designSystem";
import { calmColors, calmToneColor, type CalmTone } from "./uiKitModel";
import { fieldFonts } from "./fieldFonts";
import { readableFont, latticePalette, calmPalette } from "./designSystem";
import type { Sparkline, SparklineSet } from "./sparklineModel";

interface Props {
  /** Last-12-hour mini lines for 판단 / 주문 / 체결. Null draws none. */
  readonly sparklines?: SparklineSet | null;
  readonly tone: CalmTone;
  readonly headline: string;
  readonly sub: string | null;
  readonly dim: boolean;
  readonly decisionCount: number | null;
  /** Today's PAPER order count; each rise throws sparks off the core. */
  readonly orderCount: number | null;
  /** Today's PAPER fill count; each rise makes the wave lock into one line. */
  readonly fillCount?: number | null;
  /** One calm line under the number (why zero is normal). Null draws nothing. */
  readonly countNote?: string | null;
  readonly stats: readonly { readonly label: string; readonly value: string; readonly tone: CalmTone }[];
  /** Server-reported time of its last heartbeat (ms). The scan line sweeps when this advances. */
  readonly lastHeartbeatAt?: number | null;
  /** Server-reported time of the last market event (ms). The 시세 mark flashes when this advances. */
  readonly lastMarketEventAt?: number | null;
}

/** "지금" instrument view for every state without the risk gate: hero line, the decision odometer (number first, above the fold), the lattice sphere, ledger. Presentation only. */
export function InstrumentNow({ sparklines = null, tone, headline, sub, dim, decisionCount, orderCount, fillCount = null, countNote = null, stats, lastHeartbeatAt = null, lastMarketEventAt = null }: Props) {
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const live = !dim && decisionCount != null;
  return <View style={dim ? styles.dim : undefined} testID="now-hero">
    <InstrumentHero index="01 / 지금" topGap={20} scale={HERO_SCALE_NOW} lines={splitHeroLines(headline).map((text) => ({ text, color: calmToneColor(tone) }))} label={headline} />
    {sub ? <Reveal index={1} reducedMotion={reduced}><Text style={[instrumentSub, styles.sub]}>{sub}</Text></Reveal> : null}
    <Reveal index={2} reducedMotion={reduced} style={styles.countWrap}>
      <SectionLabel left="판단 · 오늘" right={live ? "서버 집계" : "—"} live={live} />
      {decisionCount == null ? <Text style={[fieldFonts.mono, styles.empty]}>—</Text> : <Odometer value={decisionCount} size={64} reducedMotion={reduced} />}
      {countNote ? <Text style={styles.countNote} testID="now-count-note">{countNote}</Text> : null}
      {sparklines == null ? null : <MiniSpark line={sparklines.decisions} color={latticePalette.ice} label="판단" />}
    </Reveal>
    <View style={styles.panelWrap} onLayout={(e) => setWidth(Math.max(0, Math.round(e.nativeEvent.layout.width) - 40))}>
      {width > 0 ? <LatticeSphere decisionCount={live ? decisionCount : null} orderCount={live ? orderCount : null} fillCount={live ? fillCount : null} live={live && tone === "NORMAL"} width={Math.min(width, SPHERE_MAX)} reducedMotion={reduced} /> : null}
      {width > 0 && live ? <HeartbeatPulse lastHeartbeatAt={lastHeartbeatAt} lastMarketEventAt={lastMarketEventAt} width={width} reducedMotion={reduced} /> : null}
    </View>
    <GlassPanel style={styles.ledger}>
      {stats.filter((s) => s.label !== "판단").map((s, i) => <Reveal key={s.label} index={3 + i} reducedMotion={reduced} style={[styles.row, i === 0 && styles.firstRow]}>
        <Text style={styles.rowLabel}>{s.label}</Text>
        <Text style={[fieldFonts.mono, styles.rowValue, { color: calmToneColor(s.tone) }]}>{s.value}</Text>
        {sparklines == null || sparkFor(sparklines, s.label) == null ? null : <MiniSpark line={sparkFor(sparklines, s.label)!} color={s.label === "체결" ? latticePalette.fill : calmPalette.order} label={s.label} />}
      </Reveal>)}
    </GlassPanel>
  </View>;
}

/** Account value in the instrument language: a section label, the amount in the mono display face, and the change since the start. */
export function InstrumentEquity({ value, caption, tone, dim }: { readonly value: string; readonly caption: string | null; readonly tone: CalmTone; readonly dim: boolean }) {
  const reduced = useReducedMotion();
  // The dim sits on an outer View: Reveal animates opacity itself and would override it.
  return <View style={dim ? styles.dim : undefined}>
    <Reveal index={6} reducedMotion={reduced} style={styles.equity}>
      <SectionLabel left="평가금액" right="모의투자" />
      <Text style={[fieldFonts.displayStrong, styles.equityValue]} accessibilityRole="header" numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
      {caption ? <Text style={[styles.equityCaption, { color: calmToneColor(tone) }]}>{caption}</Text> : null}
    </Reveal>
  </View>;
}

function sparkFor(set: SparklineSet, label: string): Sparkline | null {
  return label === "주문" ? set.orders : label === "체결" ? set.fills : null;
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

// The sphere is capped so it fits above the tab bar on a normal phone (an emulator capture showed the full 350 px sphere cut off by the bar).
const SPHERE_MAX = 300;
/** The headline here is a sentence, not a screen name: 80% of the usual title size keeps it to two calm lines and lets the decision number lead. */
const HERO_SCALE_NOW = 0.8;

const instrumentSub = { color: calmColors.muted, fontSize: readableFont(14), lineHeight: 21 } as const;

const styles = StyleSheet.create({
  dim: { opacity: 0.55 },
  sub: { paddingHorizontal: 20, marginTop: 10 },
  panelWrap: { paddingHorizontal: 20, marginTop: 6 },
  equity: { paddingHorizontal: 20, marginTop: 22 },
  equityValue: { color: calmColors.text, fontSize: 34, lineHeight: 40, letterSpacing: -1, fontVariant: ["tabular-nums"] },
  equityCaption: { fontSize: readableFont(12), marginTop: 4, letterSpacing: 0.4 },
  countWrap: { paddingHorizontal: 20, marginTop: 14 },
  // No count yet: a small dash, not a 64 px one that leaves a large empty gap above the sphere (emulator capture).
  empty: { color: calmColors.muted, fontSize: 40, lineHeight: 48 },
  countNote: { color: calmColors.muted, fontSize: readableFont(13), marginTop: 6 },
  // Order and fill sit side by side (one short row instead of two stacked ones), so the account value below comes up into view.
  ledger: { marginHorizontal: 14, marginTop: 16, paddingVertical: 2, flexDirection: "row" },
  row: { flex: 1, paddingVertical: 12, paddingHorizontal: 16, borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: aiIslandPalette.glassEdge },
  firstRow: { borderLeftWidth: 0 },
  rowLabel: { color: aiIslandPalette.label, fontSize: readableFont(13), fontWeight: "500" },
  rowValue: { fontSize: readableFont(24), marginTop: 4 },
  sparkWrap: { width: "100%", marginTop: 8 },
  sparkBars: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", height: 18 },
  sparkBar: { width: 8, borderRadius: 2, opacity: 0.85 },
  sparkGap: { width: 8, height: 1, backgroundColor: aiIslandPalette.glassEdge },
  sparkNote: { color: calmColors.muted, fontSize: readableFont(11), marginTop: 4 },
});
