import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { calmColors } from "./uiKitModel";
import { calmPalette, latticePalette, readableFont } from "./designSystem";
import { fieldFonts } from "./fieldFonts";
import type { StageLine, StageState } from "./stageLineModel";
import type { MarketStructureNowStat } from "./marketStructureModel";

/**
 * The stat block of the final "시장 전체" board (V13 §0.1 C): a label with its caveat, the big market wide traded value of the newest known
 * minute, seven thin bars (시세 기회 판단 위험 주문 체결 학습) and one sentence about where the flow stopped. Every value is the server's; an unknown
 * value reads "알 수 없음" and an unknown stage is a grey bar, so nothing here is drawn from a guess. Presentation only.
 */
export function NowBoardStat({ stat, stageLine }: { readonly stat: MarketStructureNowStat; readonly stageLine: StageLine | null }) {
  const sentence = stageLine?.sentence ?? null;
  const label = `${stat.label} ${stat.unknown ? "알 수 없음" : `${stat.value}${stat.unit ?? ""}`}, ${stat.tag}. ${stageLine == null ? "" : stageLine.flow.map((s) => `${s.label} ${s.state === "unknown" ? "알 수 없음" : s.state === "passed" ? "지남" : s.state === "stopped" ? "멈춤" : "대기"}`).join(", ")}`;
  return <View style={styles.wrap} testID="now-board-stat" accessible accessibilityLabel={label}>
    <View style={styles.labelRow}>
      <Text style={styles.label}>{stat.label}</Text>
      <Text style={styles.tag}>{stat.tag}</Text>
    </View>
    <View style={styles.bigRow}>
      <Text style={[fieldFonts.displayLight, styles.big, stat.unknown && styles.bigUnknown]} numberOfLines={1} adjustsFontSizeToFit testID="now-board-big">{stat.value}</Text>
      {stat.unit == null ? null : <Text style={[fieldFonts.displayLight, styles.unit]}>{stat.unit}</Text>}
    </View>
    {stageLine == null ? null : <View style={styles.bars} testID="now-board-bars">
      {stageLine.bars.map((state, i) => <View key={stageLine.flow[i]!.key} style={[styles.bar, barStyle(state)]} testID={`now-board-bar-${stageLine.flow[i]!.key}`} />)}
    </View>}
    {sentence == null ? null : <Text style={styles.sentence} testID="now-board-sentence">
      {sentence.done ? <Text style={styles.strong}>시세부터 체결까지 이어졌어요</Text> : <>
        {sentence.passed == null ? null : <><Text style={styles.strong}>{sentence.passed}</Text> 지남 · </>}
        <Text style={styles.stop}>{sentence.stopped}</Text>에서 멈춤
      </>}
    </Text>}
  </View>;
}

function barStyle(state: StageState) {
  return state === "passed" ? styles.barPassed : state === "stopped" ? styles.barStopped : styles.barOff;
}

const styles = StyleSheet.create({
  wrap: { marginTop: 6 },
  labelRow: { flexDirection: "row", alignItems: "baseline", gap: 8, flexWrap: "wrap" },
  label: { color: calmColors.muted, fontSize: readableFont(13) },
  tag: { color: calmPalette.attention, fontSize: readableFont(12) },
  bigRow: { flexDirection: "row", alignItems: "flex-end", marginTop: 4 },
  big: { color: calmColors.text, fontSize: 52, lineHeight: 58, letterSpacing: -2, fontVariant: ["tabular-nums"], flexShrink: 1 },
  bigUnknown: { color: calmColors.muted, fontSize: 32, lineHeight: 40, letterSpacing: 0 },
  unit: { color: calmColors.text, fontSize: 30, lineHeight: 42, marginLeft: 2 },
  bars: { flexDirection: "row", gap: 4, marginTop: 12 },
  bar: { flex: 1, height: 3, borderRadius: 2 },
  barPassed: { backgroundColor: latticePalette.white },
  barStopped: { backgroundColor: calmPalette.attention },
  barOff: { backgroundColor: calmColors.line },
  sentence: { color: calmColors.muted, fontSize: readableFont(13), marginTop: 8 },
  strong: { color: calmColors.text, fontWeight: "700" },
  stop: { color: calmPalette.attention },
});
