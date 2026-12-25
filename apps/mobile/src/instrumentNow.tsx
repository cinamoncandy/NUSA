import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { HeartbeatPulse } from "./heartbeatPulse";
import { Reveal, SectionLabel, useReducedMotion } from "./instrumentKit";
import { DotSphere } from "./dotSphere";
import type { ReliefSectors } from "./dotSphereModel";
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
  /** The stat block, key numbers, chart and list of the "시장 전체" board, drawn under the sphere inside the same plate. Null draws only the sphere. */
  readonly board?: React.ReactNode;
  /** Hourly counts lifted off the sphere (reference image); null lifts nothing. */
  readonly relief?: ReliefSectors | null;
}

/** "지금" instrument view for every state without the risk gate: hero line, the decision odometer (number first, above the fold), the dot sphere (구체B), the stage line (big market number and 시세 → 판단 → 주문 → 체결). Presentation only. */
export function InstrumentNow({ sparklines = null, tone, headline, sub, dim, decisionCount, orderCount, fillCount = null, countNote = null, stats, lastHeartbeatAt = null, lastMarketEventAt = null, board = null, relief = null }: Props) {
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const live = !dim && decisionCount != null;
  // 구체B (owner 2026-12-13, "왜 이 디자인이 되지 않느냐"): the sphere leads the screen, then the big market number and the stage line. When everything is
  // fine the old headline, the 판단·오늘 odometer and the sparkline are gone (the stage line already says 판단 0 · 막힘); only a state that needs
  // attention (stale, connecting, halted) gets one quiet banner above the sphere.
  const attention = dim || tone !== "NORMAL";
  return <View testID="now-hero">
    {attention ? <View style={[styles.banner, { borderColor: calmToneColor(tone) }]} testID="now-banner" accessible accessibilityLabel={`${headline}. ${sub ?? ""}`}>
      <View style={styles.bannerHead}><View style={[styles.bannerDot, { backgroundColor: calmToneColor(tone) }]} /><Text style={[styles.bannerTitle, { color: calmToneColor(tone) }]}>{headline}</Text></View>
      {sub ? <Text style={styles.bannerSub}>{sub}</Text> : null}
    </View> : null}
    {/* The "시장 전체" board of the final design: one plate holding the title, the sphere, the stat block and the market numbers. */}
    <View style={styles.board} testID="now-board">
      <Text style={styles.boardTitle} accessibilityRole="header" testID="now-board-title">시장 전체</Text>
      <View style={[styles.panelWrap, dim ? styles.dim : null]} onLayout={(e) => setWidth(Math.max(0, Math.round(e.nativeEvent.layout.width)))}>
        {width > 0 ? <DotSphere live={live} lastMarketEventAt={lastMarketEventAt} fillCount={live ? fillCount : null} relief={live ? relief : null} width={Math.min(width, SPHERE_MAX)} reducedMotion={reduced} /> : null}
        {width > 0 && live ? <HeartbeatPulse lastHeartbeatAt={lastHeartbeatAt} lastMarketEventAt={lastMarketEventAt} width={width} reducedMotion={reduced} /> : null}
      </View>
      {board == null ? null : <View style={[styles.boardBody, dim ? styles.dim : null]}>{board}</View>}
    </View>
  </View>;
}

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

// The sphere is capped so it fits above the tab bar on a normal phone (an emulator capture showed the full 350 px sphere cut off by the bar).
const SPHERE_MAX = 340;

const instrumentSub = { color: calmColors.muted, fontSize: readableFont(14), lineHeight: 21 } as const;

const styles = StyleSheet.create({
  dim: { opacity: 0.55 },
  banner: { marginHorizontal: 14, marginTop: 14, paddingVertical: 10, paddingHorizontal: 14, borderWidth: StyleSheet.hairlineWidth, borderRadius: 18, gap: 2 },
  bannerHead: { flexDirection: "row", alignItems: "center", gap: 10 },
  bannerDot: { width: 8, height: 8, borderRadius: 4 },
  board: { marginHorizontal: 14, marginTop: 14, padding: 14, borderRadius: 20, borderWidth: StyleSheet.hairlineWidth, borderColor: calmColors.line, backgroundColor: aiIslandPalette.groundGlow },
  boardTitle: { color: calmColors.text, fontSize: readableFont(17), fontWeight: "700" },
  boardBody: { marginTop: 4, gap: 12 },
  bannerTitle: { fontSize: readableFont(15), fontWeight: "700" },
  bannerSub: { color: calmColors.muted, fontSize: readableFont(13), lineHeight: 19 },
  sub: { paddingHorizontal: 20, marginTop: 10 },
  panelWrap: { marginTop: 6 },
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
