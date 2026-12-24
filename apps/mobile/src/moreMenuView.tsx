import React from "react";
import { fieldFonts } from "./fieldFonts";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { MORE_DESTINATIONS, type MoreDestination } from "./navigationContract";
import { fieldPalette, latticePalette, readableFont } from "./designSystem";
import { ScreenTitle } from "./screenFrame";
import { AiShell } from "./aiKit";
import { plainScreenChip } from "./stageTraceModel";

/** Field-style index grouped by what the owner is trying to do; thin rows, no cards. */
const LABELS: Readonly<Record<MoreDestination, { readonly title: string; readonly hint: string }>> = Object.freeze({
  Strategies: { title: "전략", hint: "어떤 전략이 판단하는지" },
  Portfolio: { title: "포트폴리오", hint: "PAPER 보유 자산" },
  Risk: { title: "위험", hint: "한도와 정지 조건" },
  Performance: { title: "성과", hint: "PAPER 수익과 손실" },
  PaperEvidence: { title: "PAPER 증거", hint: "판단과 체결 기록" },
  OrderHistory: { title: "주문 이력", hint: "PAPER 주문 목록" },
  SystemStatus: { title: "시스템 상태", hint: "서버와 연결 상태" },
  Notifications: { title: "알림", hint: "받은 알림" },
  Settings: { title: "설정", hint: "연결과 앱 설정" },
  Help: { title: "도움말", hint: "용어와 사용법" },
});

const GROUPS: readonly { readonly title: string; readonly items: readonly MoreDestination[] }[] = Object.freeze([
  { title: "자산과 기록", items: ["Portfolio", "Performance", "OrderHistory", "PaperEvidence"] },
  { title: "판단과 안전", items: ["Strategies", "Risk"] },
  { title: "앱", items: ["SystemStatus", "Notifications", "Settings", "Help"] },
]);

// Every destination must appear exactly once across the groups.
const grouped = GROUPS.flatMap((group) => group.items);
if (grouped.length !== MORE_DESTINATIONS.length || MORE_DESTINATIONS.some((destination) => !grouped.includes(destination))) {
  throw new Error("More menu groups must cover every destination exactly once");
}

export function MoreMenuView({ onOpen }: Readonly<{ onOpen: (destination: MoreDestination) => void }>) {
  return <AiShell chip={plainScreenChip("MORE")}><ScrollView style={styles.screen} contentContainerStyle={styles.content} testID="more-view">
    <View style={styles.titleWrap}><ScreenTitle title="기록" detail="MORE" /></View>
    {GROUPS.map((group) => <View key={group.title} style={styles.group}>
      <View style={styles.groupHead}><Text style={styles.groupTitle}>{group.title}</Text><View style={styles.groupRule} /></View>
      <View style={styles.list}>
        {group.items.map((destination) => <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${LABELS[destination].title}, ${LABELS[destination].hint}`}
          key={destination}
          onPress={() => onOpen(destination)}
          style={({ pressed }) => [styles.row, { opacity: pressed ? 0.6 : 1 }]}
          testID={`more-${destination}`}
        >
          <View style={styles.iconBox}><View style={styles.node} /></View>
          <View style={styles.rowMain}>
            <Text style={styles.rowTitle} numberOfLines={1}>{LABELS[destination].title}</Text>
            <Text style={styles.hint} numberOfLines={1}>{LABELS[destination].hint}</Text>
          </View>
          <View style={styles.chevron} />
        </Pressable>)}
      </View>
    </View>)}
    <Text style={styles.footer}>PAPER 전용 · LIVE 권한 없음 · AI 권한 없음</Text>
  </ScrollView></AiShell>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "transparent" },
  content: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 120, gap: 22 },
  // ScreenTitle bleeds to the screen edges with a negative margin; the 20 px content gutter is cancelled here.
  titleWrap: { marginHorizontal: 0 },
  group: { gap: 8 },
  // 구체B (doc section 8): a quiet line under the group title that fades out, and every row is a glass card with an icon box and a drawn chevron.
  groupHead: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 4 },
  groupTitle: { color: fieldPalette.muted, fontSize: 12, fontWeight: "600" },
  groupRule: { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: fieldPalette.dim },
  list: { gap: 6 },
  row: { minHeight: 60, flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, borderColor: fieldPalette.dim, backgroundColor: "rgba(255,255,255,0.035)" },
  iconBox: { width: 38, height: 38, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, borderColor: fieldPalette.dim, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.35)" },
  // Each row is led by one node of the lattice (UI v8).
  node: { width: 8, height: 8, borderRadius: 999, borderWidth: 1.2, borderColor: latticePalette.ice, opacity: 0.9 },
  rowMain: { flex: 1, minWidth: 0, gap: 2 },
  rowTitle: { color: fieldPalette.text, fontSize: 16, fontWeight: "700" },
  hint: { color: fieldPalette.muted, fontSize: 12 },
  chevron: { width: 8, height: 8, borderRightWidth: 1.5, borderTopWidth: 1.5, borderColor: fieldPalette.muted, transform: [{ rotate: "45deg" }], marginRight: 4 },
  footer: { color: fieldPalette.dim, fontSize: readableFont(11), ...fieldFonts.mono },
});
