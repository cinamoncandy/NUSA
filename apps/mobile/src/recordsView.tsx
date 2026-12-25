import React, { useEffect, useRef, useState } from "react";
import { AiBackdropFrame, GlassEdge } from "./aiKit";
import { Animated, ScrollView, StyleSheet, Text, View } from "react-native";
import { buildTodayTimeline, type TimelineEvent } from "./recordsTimelineModel";
import { buildDecisionTerrain } from "./decisionTerrainModel";
import { HourDial } from "./hourDial";
import type { MoreDestination } from "./navigationContract";
import { RECORDS_GROUPS, recordsTileCount } from "./recordsScreenModel";
import { InstrumentHero, PressScale, Reveal, SectionLabel, useReducedMotion } from "./instrumentKit";
import { fieldFonts } from "./fieldFonts";
import { DotSphere } from "./dotSphere";
import { calmColors } from "./uiKitModel";
import { timelineDot, timelineLine, type TimelineDot } from "./timelineDotModel";
import { glassSurface, latticePalette, readableFont, spherePalette } from "./designSystem";

const DOT_COLOR: Readonly<Record<TimelineDot, string>> = Object.freeze({ NOW: spherePalette.lime, FILL: latticePalette.fill, ATTENTION: calmColors.attention, MUTED: calmColors.muted, PLAIN: spherePalette.white });

/** "기록" — calm redesign of the More menu. Same `onOpen` contract as MoreMenuView. */
export function RecordsView({ onOpen, heartbeat = null }: Readonly<{ onOpen: (destination: MoreDestination) => void; /** Live heartbeat only (display); null when stale. */ heartbeat?: unknown }>) {
  const events = buildTodayTimeline(heartbeat, Date.now());
  const now = Date.now();
  const reduced = useReducedMotion();
  // The day as one hairline ridge per hour (display only, from the server's decision trace); a tap picks an hour.
  const hb = heartbeat != null && typeof heartbeat === "object" ? heartbeat as { readonly decisionTrace?: unknown; readonly lossLimit?: { readonly limitReachedAt?: unknown } } : null;
  const terrain = buildDecisionTerrain({ trace: hb?.decisionTrace, now, limitReachedAt: hb?.lossLimit?.limitReachedAt });
  const [width, setWidth] = useState(0);
  // The pick is remembered by the hour it starts, not by row index: rows slide when a new hour arrives. No pick (or an hour that
  // scrolled out of view) follows the live hour.
  const [pickedStart, setPickedStart] = useState<number | null>(null);
  const lastRow = terrain.rows.length - 1;
  const foundRow = pickedStart == null ? -1 : terrain.rows.findIndex((r) => r.startAt === pickedStart);
  const rowIndex = foundRow >= 0 ? foundRow : lastRow;
  const row = lastRow < 0 ? null : terrain.rows[rowIndex]!;
  const pick = (index: number) => setPickedStart(index >= lastRow ? null : terrain.rows[index]?.startAt ?? null);
  const hourEvents = row == null ? [] : events.filter((e) => e.at >= row.startAt && e.at < row.startAt + 3_600_000);
  return <AiBackdropFrame><ScrollView style={styles.screen} contentContainerStyle={styles.content} testID="records-view">
    <InstrumentHero index="05 / 기록" lines={[{ text: "오늘의" }, { text: "로그" }]} />
    {/* A small lattice sphere in the corner: it never turns (this screen has no health signal, so it must not look like a healthy running system); a fresh heartbeat only keeps it white instead of grey. It lights nothing here. */}
    <View style={styles.corner} pointerEvents="none" testID="records-sphere"><DotSphere live={hb != null} lastMarketEventAt={null} width={CORNER_SIZE} reducedMotion={reduced} testID="records-sphere-graphic" /></View>
    {hb == null || !terrain.hasTrace || row == null ? null : <View style={styles.ridge} testID="records-ridge" onLayout={(e) => setWidth(Math.max(0, Math.round(e.nativeEvent.layout.width) - 40))}>
      <SectionLabel left="하루 · 점 하나 = 한 시간" right="눌러서 고르기" />
      {width > 0 ? <HourDial model={terrain} size={Math.min(width, 300)} live={hb != null} reducedMotion={reduced} selectedRow={rowIndex} onSelectRow={pick} testID="records-ridge-graphic" /> : null}
      <View style={styles.hour} testID="records-ridge-hour" accessible accessibilityLabel={row.decisionCount == null ? `${String(row.hour).padStart(2, "0")}시, 기록 없음` : `${String(row.hour).padStart(2, "0")}시, 판단 ${row.decisionCount}번, 주문 ${row.orderCount ?? 0}번`}>
        <Text style={[fieldFonts.mono, styles.hourTitle]}>{String(row.hour).padStart(2, "0")}:00</Text>
        <Text style={[fieldFonts.mono, styles.hourStat]}>{row.decisionCount == null ? "기록 없음" : `판단 ${row.decisionCount.toLocaleString("en-US")} · 주문 ${(row.orderCount ?? 0).toLocaleString("en-US")}`}</Text>
      </View>
      {hourEvents.length === 0 ? <Text style={styles.hourNone}>이 시간에 따로 남은 기록은 없어요</Text> : hourEvents.map((event) => <Text key={`${event.at}-${event.text}`} style={styles.hourEvent}>{event.time}  {event.text}</Text>)}
    </View>}
    {events.length === 0 ? null : <View style={styles.timeline} testID="records-today" accessibilityLabel={`오늘: ${events.map((e) => `${e.time} ${e.text}`).join(", ")}`}>
      <SectionLabel left="오늘 · 한국 시간" right={`${events.length}`} />
      {events.map((event, i) => <TimelineRow key={`${event.at}-${event.text}`} event={event} last={i === events.length - 1} line={timelineLine(i, events.length)} />)}
    </View>}
    {RECORDS_GROUPS.map((group, g) => <Reveal key={group.title} index={g} reducedMotion={reduced} style={styles.group}>
      <SectionLabel left={group.title} right={`${group.items.length}`} />
      {group.items.map((item) => <PressScale
        accessibilityRole="button"
        accessibilityLabel={`${item.title}, ${item.hint}`}
        key={item.destination}
        onPress={() => onOpen(item.destination)}
        style={({ pressed }) => [styles.row, { opacity: pressed ? 0.6 : 1 }]}
        testID={`more-${item.destination}`}
      >
        <GlassEdge radius={glassSurface.radius} />
        <View style={styles.iconBox}><View style={styles.node} /></View>
        <View style={styles.rowMain}>
          <Text style={styles.rowTitle}>{item.title}</Text>
          <Text style={styles.hint}>{item.hint}</Text>
        </View>
        {recordsTileCount(item.destination, heartbeat) == null ? null : <Text style={[fieldFonts.mono, styles.tileCount]} testID={`records-count-${item.destination}`}>{recordsTileCount(item.destination, heartbeat)}</Text>}
        <View style={styles.chevron} />
      </PressScale>)}
    </Reveal>)}
    <Text style={styles.footer}>모의투자 전용 · 실거래 잠김 · AI는 의견만</Text>
  </ScrollView></AiBackdropFrame>;
}

// One log line: mono time, a tag named by the event kind, the text. The live line ends in a blinking cursor; it stops when the OS
// reduce-motion setting is on.
const TAG: Record<TimelineEvent["kind"], string> = { DECISION: "판단", FILL: "체결", LOSS_LIMIT: "한도", START: "시작" };

function TimelineRow({ event, last, line }: { readonly event: TimelineEvent; readonly last: boolean; readonly line: { readonly above: boolean; readonly below: boolean } }) {
  const reducedMotion = useReducedMotion();
  const blink = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (reducedMotion !== false || event.tone !== "NOW") return undefined;
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(blink, { toValue: 0, duration: 0, delay: 500, useNativeDriver: true }),
      Animated.timing(blink, { toValue: 1, duration: 0, delay: 500, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [reducedMotion, event.tone, blink]);
  const amber = event.tone === "ATTENTION";
  const now = event.tone === "NOW";
  const tag = now ? "NOW" : TAG[event.kind];
  return <View style={[styles.event, last ? styles.eventLast : null]}>
    <Text style={[fieldFonts.mono, styles.eventTime, now ? { color: calmColors.text } : null]}>{now ? `지금\n${event.time}` : event.time}</Text>
    <View style={styles.rail} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" testID="timeline-rail">
      {line.above ? <View style={[styles.railLine, { top: 0, height: RAIL_DOT_TOP + RAIL_DOT / 2 }]} /> : null}
      {line.below ? <View style={[styles.railLine, { top: RAIL_DOT_TOP + RAIL_DOT / 2, bottom: 0 }]} /> : null}
      <View style={[styles.railDot, { backgroundColor: DOT_COLOR[timelineDot(event)], top: RAIL_DOT_TOP }]} />
    </View>
    <View style={styles.eventMain}>
      <View style={styles.eventLine}>
        <Text style={[fieldFonts.mono, styles.tag, amber ? styles.tagAmber : null]}>{tag}</Text>
        <Text style={[styles.eventText, event.tone === "MUTED" ? { color: calmColors.muted } : null]}>{event.text}</Text>
        {now ? <Animated.View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.cursor, { opacity: blink }]} /> : null}
      </View>
    </View>
  </View>;
}

const CORNER_SIZE = 104;
const RAIL_DOT = 9;
const RAIL_DOT_TOP = 17;

const styles = StyleSheet.create({
  corner: { position: "absolute", right: 14, top: 8, width: CORNER_SIZE, height: CORNER_SIZE },
  ridge: { paddingHorizontal: 20, marginTop: 22 },
  hour: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", marginTop: 12, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: calmColors.line },
  hourTitle: { color: calmColors.text, fontSize: readableFont(14) },
  hourStat: { color: calmColors.muted, fontSize: readableFont(12) },
  hourNone: { color: calmColors.muted, fontSize: readableFont(13), marginTop: 6 },
  hourEvent: { color: calmColors.text, fontSize: readableFont(13), lineHeight: 20, marginTop: 4 },
  timeline: { paddingHorizontal: 20, marginTop: 24, marginBottom: 6 },
  event: { flexDirection: "row", gap: 10, paddingVertical: 11 },
  eventLast: {},
  rail: { width: 12, alignItems: "center", marginVertical: -11 },
  railLine: { position: "absolute", width: StyleSheet.hairlineWidth * 2, left: 5, backgroundColor: calmColors.line },
  railDot: { position: "absolute", width: 9, height: 9, borderRadius: 4.5, left: 1.5 },
  eventMain: { flex: 1 },
  eventLine: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  eventTime: { width: 48, color: calmColors.muted, fontSize: readableFont(12), paddingTop: 2 },
  eventText: { color: calmColors.text, fontSize: readableFont(14), lineHeight: 20, flexShrink: 1 },
  tag: { color: calmColors.muted, fontSize: readableFont(11), borderWidth: 1, borderColor: calmColors.line, paddingHorizontal: 5 },
  tagAmber: { color: calmColors.attention, borderColor: calmColors.attention },
  cursor: { width: 7, height: 14, backgroundColor: calmColors.attention },
  // Transparent: the AiShell backdrop (ground + glow) shows through, like Lab and 선물 (owner screenshot 2026-12-08).
  screen: { flex: 1, backgroundColor: "transparent" },
  content: { paddingBottom: 40, width: "100%", maxWidth: 720, alignSelf: "center" },
  group: { paddingHorizontal: 20, marginTop: 14 },
  // 구체B (mock 기록 list): every entry is a rounded row card with an icon box, title, hint, optional count and a drawn chevron.
  row: { flexDirection: "row", alignItems: "center", minHeight: 64, paddingVertical: 10, paddingHorizontal: 14, marginTop: 8, borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, borderColor: calmColors.line, gap: 14, overflow: "hidden" },
  iconBox: { width: 38, height: 38, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, borderColor: calmColors.line, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.35)" },
  node: { width: 8, height: 8, borderRadius: 999, borderWidth: 1.2, borderColor: calmColors.text, opacity: 0.85 },
  // The four things that happened sit as a 2x2 grid of tiles (touch target well above 48 px); other groups stay as rows.
  // PressScale wraps its Pressable in an Animated.View, so the equal-width rule sits on this cell, not on the tile.
  // Two lines are always reserved for the hint so the titles of neighbouring tiles line up (an emulator capture showed one hint wrapping and the other not).
  tileCount: { color: calmColors.text, fontSize: readableFont(13), fontVariant: ["tabular-nums"] },
  rowMain: { flex: 1, gap: 2 },
  rowTitle: { color: calmColors.text, fontSize: readableFont(16) },
  hint: { color: calmColors.muted, fontSize: readableFont(12) },
  chevron: { width: 8, height: 8, borderRightWidth: 1.5, borderTopWidth: 1.5, borderColor: calmColors.muted, transform: [{ rotate: "45deg" }], marginRight: 4 },
  footer: { color: calmColors.muted, fontSize: readableFont(12), paddingHorizontal: 20, marginTop: 24 },
});
