import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { PressScale, SectionLabel } from "./instrumentKit";
import { calmColors } from "./uiKitModel";
import { readableFont } from "./designSystem";
import { buildImprovementCases } from "./improvementCasesModel";

/**
 * 개선 사례: the cycle behind a fix (발견 → 원인 → 가설 → 수정 → 결과 → 다음), as a record from the repository, not live data. The state line says plainly whether
 * anyone other than the author has verified it. Shows nothing when there is no valid case. Presentation only; one card open at a time.
 */
export function ImprovementCasesPanel({ raw }: { readonly raw: unknown }) {
  const cards = React.useMemo(() => buildImprovementCases(raw), [raw]);
  const [open, setOpen] = React.useState<string | null>(null);
  if (cards.length === 0) return null;
  return <View style={styles.block} testID="learning-improvement-cases">
    <SectionLabel left="개선 사례 · 기록" right={`${cards.length}`} />
    {cards.map((card) => {
      const expanded = open === card.id;
      return <View key={card.id} style={styles.card}>
        <PressScale accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setOpen(expanded ? null : card.id)} style={styles.head} testID={`learning-case-${card.id}`}>
          <View style={styles.headText}>
            <Text style={styles.title}>{card.title}</Text>
            <Text style={[styles.state, card.tone === "ATTENTION" ? styles.attention : null]}>{card.stateLabel}</Text>
          </View>
          <Text style={styles.chev} importantForAccessibility="no" accessibilityElementsHidden>{expanded ? "⌃" : "⌄"}</Text>
        </PressScale>
        {expanded ? <View style={styles.body}>
          {card.lines.map((line) => <View key={line.label} style={styles.row}><Text style={styles.label}>{line.label}</Text><Text style={styles.text}>{line.text}</Text></View>)}
        </View> : null}
      </View>;
    })}
  </View>;
}

const styles = StyleSheet.create({
  block: { paddingHorizontal: 20, marginTop: 18 },
  card: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: calmColors.line },
  head: { minHeight: 56, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 10 },
  headText: { flex: 1, paddingRight: 12 },
  title: { color: calmColors.text, fontSize: readableFont(15), lineHeight: 22 },
  state: { color: calmColors.muted, fontSize: readableFont(12), lineHeight: 18, marginTop: 2 },
  attention: { color: calmColors.attention },
  chev: { color: calmColors.muted, fontSize: readableFont(14) },
  body: { paddingBottom: 12, gap: 8 },
  row: { flexDirection: "row", gap: 12 },
  label: { width: 36, color: calmColors.muted, fontSize: readableFont(12), lineHeight: 20 },
  text: { flex: 1, color: calmColors.text, fontSize: readableFont(13), lineHeight: 20 },
});
