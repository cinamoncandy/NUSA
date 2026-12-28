import React, { useState } from "react";
import { MonoText } from "./monoText";
import { firstBrokenStage } from "./firstBrokenStageModel";
import { AiBackdrop, AiRise, AiStatusChip, GlassPanel, PanelLabel } from "./aiKit";
import { nowStatusChip, stageTraceIndex } from "./stageTraceModel";
import { buildStageDetail, STAGE_DETAIL_SOURCE_NOTE } from "./stageDetailModel";
import { buildDataStamp } from "./dataStampModel";
import { Reveal, useReducedMotion } from "./instrumentKit";
import { aiIslandPalette } from "./designSystem";
import { HeartbeatPulse } from "./heartbeatPulse";
import { useRecentFill } from "./useRecentFill";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import type { HomeDestination } from "./homeView";
import type { PersonalPaperOperationsLoadResult } from "./personalPaperOperationsClient";
import type { WatchlistMarket } from "./watchlist";
import type { PublicCandle } from "./chartViewModel";
import { buildHomeFieldInput } from "./homeFieldInput";
import { ambientToneFor } from "./sparklineModel";
import { buildIntelligenceField } from "./intelligenceFieldModel";
import { haltCauseFromSnapshot } from "./haltReasonModel";
import { buildLossLimitLine, buildTodayRealizedLine, lossStreakOf } from "./lossLimitModel";
import { describePaperOrderReason } from "./paperOrderReason";
import { explainDecision } from "./whyNoTradeModel";
import { useDailyCounts } from "./useDailyCounts";
import { chooseDailyCounts, partialWindowNote } from "./dailyResetModel";
import { staleLabel } from "./cachedSnapshotModel";
import { marketRecent } from "./sphereMotionModel";
import { InstrumentEquity, InstrumentNow, StageRow } from "./instrumentNow";
import { buildNowScreen } from "./nowScreenModel";
import { buildStageLine } from "./stageLineModel";
import { buildRelief } from "./dotSphereModel";
import { buildRiskGate } from "./riskGateModel";
import { RiskGateFlow } from "./riskGateFlow";
import { buildDecisionTerrain } from "./decisionTerrainModel";
import { calmColors } from "./uiKitModel";
import { readableFont } from "./designSystem";
import { MarketStructurePanel } from "./marketStructurePanel";
import { NowBoardStat } from "./nowBoard";
import { marketStructureNowStat, type MarketStructureViewState } from "./marketStructureModel";
import { BackgroundAura } from "./backgroundAura";
import type { DashboardCredentialProvider } from "./personalPaperOperationsClient";

type Snapshot = Extract<PersonalPaperOperationsLoadResult, { status: "READY" }>["snapshot"];

interface NowViewProps {
  readonly snapshot: Snapshot | null;
  readonly cachedSnapshot?: { readonly snapshot: Snapshot; readonly savedAt: number } | null;
  readonly investmentPercent: number;
  readonly readOnlyError: string | null;
  readonly notConfigured: string | null;
  readonly sessionRecovering?: boolean;
  readonly refreshing: boolean;
  readonly publicMarket: string;
  readonly publicMarkets: readonly WatchlistMarket[] | null;
  readonly publicCandles: readonly PublicCandle[] | null;
  readonly publicCurrentPrice: number | null;
  readonly publicMarketConnectionState: string;
  readonly publicMarketStale: boolean;
  readonly onRefresh: () => void;
  readonly onGoSettings: () => void;
  readonly onNavigate: (destination: HomeDestination) => void;
  readonly onOpenPaperLearning: () => void;
  /** Server address and session for the read-only market structure panel. Both absent: the panel stays out. */
  readonly marketStructureBaseUrl?: string;
  readonly marketStructureCredentialProvider?: DashboardCredentialProvider;
}

/** "지금" — the calm redesign of HOME. Same props and data derivations as HomeView; presentation only. */
export function NowView({ snapshot: liveSnapshot, cachedSnapshot = null, readOnlyError, notConfigured, sessionRecovering = false, refreshing, publicMarketStale, onRefresh, onGoSettings, onNavigate, marketStructureBaseUrl, marketStructureCredentialProvider }: NowViewProps) {
  const stale = liveSnapshot == null && cachedSnapshot != null && notConfigured == null;
  const snapshot = stale ? cachedSnapshot.snapshot : liveSnapshot;
  const blocked = stale || notConfigured != null || readOnlyError != null || sessionRecovering;
  const fieldInput = buildHomeFieldInput({ snapshot: stale ? null : snapshot, readOnlyError, notConfigured, sessionRecovering: Boolean(sessionRecovering), publicMarketStale });
  const haltCause = haltCauseFromSnapshot(stale ? null : snapshot);
  const heartbeat = snapshot?.operations.heartbeat ?? null;
  const baselineCounts = useDailyCounts(stale ? null : heartbeat?.startedAt ?? null, stale ? null : fieldInput.decisionCount, stale ? null : fieldInput.paperOrderCount);
  const dailyCounts = stale ? Object.freeze({ decisionCount: null, paperOrderCount: null }) : chooseDailyCounts(heartbeat?.windowDecisionCount, heartbeat?.windowOrderCount, baselineCounts);
  const field = buildIntelligenceField({ ...fieldInput, haltCause, decisionCount: dailyCounts.decisionCount, paperOrderCount: dailyCounts.paperOrderCount });
  const account = snapshot?.portfolio?.account ?? null;
  const totalPnl = account == null ? null : (account.realizedPnl ?? account.position.realizedPnl) + account.unrealizedPnl;
  const orderReason = blocked ? null : describePaperOrderReason(heartbeat?.lastPaperDecisionOutcome);
  const todayRealized = blocked ? null : buildTodayRealizedLine(heartbeat?.todayRealized, Date.now());
  const lossLimit = blocked ? null : buildLossLimitLine(heartbeat?.lossLimit, Date.now(), haltCause != null || field.phase === "HALTED");
  const recentFill = useRecentFill(blocked ? null : snapshot?.paperLearning?.events);
  const model = buildNowScreen({
    phase: field.phase,
    phaseHeadline: field.headline,
    phaseDetail: field.detail,
    staleLabel: stale && cachedSnapshot != null ? staleLabel(cachedSnapshot.savedAt, Date.now()) : null,
    reconnecting: Boolean(sessionRecovering),
    equity: account?.equity ?? null,
    totalPnl,
    startingEquity: account != null && totalPnl != null ? account.equity - totalPnl : null,
    orderReasonText: orderReason?.text ?? null,
    whyLines: blocked ? [] : explainDecision(heartbeat?.lastDecisionDetail),
    decisionCount: heartbeat?.decisionCount ?? null,
    paperOrderCount: heartbeat?.paperOrderCount ?? null,
    fillCount: heartbeat?.paperFillCount ?? null,
    collectOnly: fieldInput.collectOnly === true,
    recentFill,
    marketEventCount: blocked ? null : heartbeat?.eventCount ?? null,
  });
  // The row under the sphere: why the last decision did not become an order, or why zero decisions is normal.
  const reason = model.why ?? (blocked ? null : model.countNote);
  // The main motion graphic: today's decision terrain from the server's display-only trace (nothing drawn while stale or blocked).
  const traceSource: { readonly decisionCount?: unknown; readonly decisionTrace?: unknown } | null = heartbeat ?? null;
  const rawLossLimit: { readonly consecutiveLossCount?: unknown; readonly maxConsecutiveLosses?: unknown; readonly periodStartedAt?: unknown; readonly limitReachedAt?: unknown } | null = heartbeat?.lossLimit ?? null;
  // Redesign 2026-10-19: when the loss limit holds new buys, say where the flow stopped (the risk gate), not just "no execution".
  const gate = blocked || field.phase !== "ATTENTION" ? null : buildRiskGate({ lossLimitState: lossLimit?.state ?? null, decisionCount: dailyCounts.decisionCount, paperOrderCount: dailyCounts.paperOrderCount, buySignalCount: heartbeat?.buySignalCount, buyBlockedCount: heartbeat?.buyBlockedCount, consecutiveLossCount: rawLossLimit?.consecutiveLossCount, maxConsecutiveLosses: rawLossLimit?.maxConsecutiveLosses, periodStartedAt: rawLossLimit?.periodStartedAt, limitReachedAt: rawLossLimit?.limitReachedAt, now: Date.now() });
  const terrain = buildDecisionTerrain({ trace: blocked ? null : traceSource?.decisionTrace, now: Date.now(), limitReachedAt: blocked ? null : rawLossLimit?.limitReachedAt });
  // The risk-gate flow and the loss-limit line already explain a designed hold, so the first-broken-stage line stays out of their way.
  const brokenStage = blocked || gate != null || lossLimit != null ? null : firstBrokenStage(heartbeat, Date.now());
  const needsSetup = notConfigured != null || readOnlyError != null;
  const stageLine = blocked || heartbeat == null ? buildStageLine({}) : buildStageLine({ eventCount: heartbeat.eventCount, decisionCount: heartbeat.decisionCount, orderCount: heartbeat.paperOrderCount, fillCount: heartbeat.paperFillCount, marketRecent: heartbeat.lastMarketEventAt == null || snapshot == null ? null : marketRecent(heartbeat.lastMarketEventAt, snapshot.generatedAt) });
  const [marketState, setMarketState] = useState<MarketStructureViewState | null>(null);
  const marketStat = marketStructureNowStat(marketState ?? { kind: "UNKNOWN", reason: "" });
  const board = <>
    <NowBoardStat stat={marketStat} stageLine={stageLine} />
    {blocked || marketStructureBaseUrl == null || marketStructureBaseUrl === "" ? null : <MarketStructurePanel baseUrl={marketStructureBaseUrl} credentialProvider={marketStructureCredentialProvider} embedded onState={setMarketState} />}
  </>;
  const [stageDetailOpen, setStageDetailOpen] = useState(false);
  // The "막힌 곳" card and the server stamp are kept as a folded detail (owner 2026-12-23): closed until the person opens it.
  const [detailOpen, setDetailOpen] = useState(false);
  const dataStamp = stale || snapshot == null ? null : buildDataStamp(snapshot.generatedAt, Date.now());
  const stageDetail = brokenStage == null || stale ? null : buildStageDetail(brokenStage.stage, heartbeat);
  const chip = nowStatusChip({ stale, blocked, hasHeartbeat: heartbeat != null, halted: haltCause != null || field.phase === "HALTED", dim: model.dim, hasDecisionCount: dailyCounts.decisionCount != null, collectOnly: fieldInput.collectOnly === true });
  const reduced = useReducedMotion();
  const [size, setSize] = useState({ width: 0, height: 0 });
  return <View style={styles.shell} testID="now-screen" onLayout={(e) => setSize({ width: Math.round(e.nativeEvent.layout.width), height: Math.round(e.nativeEvent.layout.height) })}>
    <AiBackdrop width={size.width} height={size.height} glow={blocked || heartbeat == null ? "neutral" : ambientToneFor(field.tone)} />
    {blocked || stale || heartbeat == null ? null : <BackgroundAura width={size.width} height={size.height} counters={{ lastMarketEventAt: heartbeat.lastMarketEventAt ?? null, decisionCount: dailyCounts.decisionCount, fillCount: heartbeat.paperFillCount ?? null }} stopped={brokenStage != null || gate != null} reducedMotion={reduced} />}
    <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl tintColor={calmColors.text} refreshing={refreshing} onRefresh={onRefresh} />} showsVerticalScrollIndicator={false}>
      {/* Every tab has the same top: the NUSA bar, the safety line, then the screen. This row only names the screen and its state. */}
      <View style={styles.topRow}><Text style={styles.kicker} accessibilityElementsHidden importantForAccessibility="no">모의투자</Text><AiStatusChip text={chip.text} live={chip.live} reducedMotion={reduced} /></View>
      <InstrumentNow tone={gate ? "ATTENTION" : model.tone} headline={gate ? gate.headline : model.headline} sub={gate ? lossLimit?.text ?? gate.detail : model.sub} dim={model.dim} live={!blocked && dailyCounts.decisionCount != null} fillCount={blocked ? null : heartbeat?.paperFillCount ?? null} lastMarketEventAt={blocked ? null : heartbeat?.lastMarketEventAt ?? null} relief={blocked ? null : buildRelief(terrain.rows)} stages={stageLine.stages} counts={{ decision: blocked ? null : heartbeat?.decisionCount ?? null, order: blocked ? null : heartbeat?.paperOrderCount ?? null, fill: blocked ? null : heartbeat?.paperFillCount ?? null }} snapshotAt={blocked ? null : snapshot?.generatedAt ?? null} outcome={orderReason?.category ?? null} action={needsSetup ? { label: "연결 설정 열기", onPress: onGoSettings } : null} />
      {reason == null ? null : <Pressable accessibilityRole="button" accessibilityLabel={`${reason}. 이유 보기`} onPress={() => onNavigate("Paper")} style={styles.why} testID="now-why">
        <Text style={styles.whyText}>{reason}</Text><Text style={styles.link}>이유 보기</Text>
      </Pressable>}
      {todayRealized == null ? null : <Text style={[styles.footnote, { color: todayRealized.tone === "LOSS" ? calmColors.loss : calmColors.text }]} testID="now-today-realized">{todayRealized.text}</Text>}
      <NowTiles blocked={blocked} lossLimitState={lossLimit?.state ?? null} lossStreak={blocked ? null : lossStreakOf(rawLossLimit)} pnlText={model.delta} />
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: detailOpen }} accessibilityLabel={detailOpen ? "자세히 접기" : "자세히 보기"} onPress={() => setDetailOpen((open) => !open)} style={styles.foldRow} testID="now-detail-toggle">
        <Text style={styles.foldText}>{detailOpen ? "자세히 접기 ▴" : "자세히 보기 ▾"}</Text>
      </Pressable>
      {detailOpen ? <View testID="now-detail">
        <StageRow stages={stageLine.stages} dim={model.dim} />
        {gate == null ? null : <RiskGateFlow gate={gate} windowNote={partialWindowNote(heartbeat?.buyCountsSince, Date.now())} terrain={terrain} />}
        <View style={styles.board} testID="now-board"><Text style={styles.detailTitle} accessibilityRole="header" testID="now-board-title">시장 전체</Text>{board}</View>
        {blocked ? null : <HeartbeatPulse lastHeartbeatAt={blocked ? null : heartbeat?.lastHeartbeatAt ?? null} lastMarketEventAt={blocked ? null : heartbeat?.lastMarketEventAt ?? null} width={size.width} reducedMotion={reduced} />}
      <InstrumentEquity value={model.equity} caption={model.delta} tone={model.deltaTone} dim={model.dim} />
        {stageLine.marketCount == null ? null : <Text style={styles.footnote} testID="now-market-count">들어온 시세 · 서버 시작 후 {stageLine.marketCount}건</Text>}
      {brokenStage == null ? null : <AiRise index={1} reducedMotion={reduced} style={styles.panelWrap}><GlassPanel strong testID="now-first-broken-stage">
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: stageDetailOpen }} accessibilityLabel={`막힌 곳: ${brokenStage.label}. ${brokenStage.text}. ${stageDetailOpen ? "접기" : "자세히 보기"}`} onPress={() => setStageDetailOpen((open) => !open)} testID="now-stage-detail-toggle">
          <PanelLabel left="막힌 곳" right={stageTraceIndex(brokenStage.stage)} rightColor={aiIslandPalette.accentStart} />
          <Text style={styles.panelNote}>{brokenStage.text}</Text>
          <Text style={styles.detailHint}>{stageDetailOpen ? "접기 ▴" : "단계별 숫자 보기 ▾"}</Text>
        </Pressable>
        {stageDetailOpen && stageDetail != null ? <View style={styles.detailList} testID="now-stage-detail">
          {stageDetail.map((row, rowIndex) => <Reveal key={row.id} index={rowIndex} reducedMotion={reduced}><View testID={`now-stage-detail-${row.id}`} style={styles.detailRow}>
            <Text style={[styles.detailLabel, row.state === "BROKEN" ? { color: aiIslandPalette.accentStart } : row.state === "AHEAD" ? { color: calmColors.muted } : null]}>{row.label}</Text>
            <View style={styles.detailValueBox}><Text style={styles.detailValue}>{row.value}</Text>{row.note == null ? null : <Text style={styles.detailNote}>{row.note}</Text>}</View>
          </View></Reveal>)}
          <Text style={styles.detailSource}>{STAGE_DETAIL_SOURCE_NOTE}</Text>
        </View> : null}
      </GlassPanel></AiRise>}

      {dataStamp == null ? null : <View style={styles.stampRow} accessible accessibilityLabel={`서버 집계, ${dataStamp.age} 갱신`} testID="now-data-stamp">
        <View style={[styles.stampDot, { backgroundColor: blocked ? calmColors.muted : calmColors.text }]} />
        <MonoText style={styles.stampText} numberOfLines={1}>{dataStamp.label} · {dataStamp.age} · {dataStamp.note}</MonoText>
      </View>}
      </View> : null}
      {dataStamp == null ? <Text style={styles.footnote}>숫자는 서버가 시작된 뒤부터 센 값이에요</Text> : null}
      {lossLimit == null || gate ? null : <AiRise index={2} reducedMotion={reduced} style={styles.panelWrap}><GlassPanel testID="now-loss-limit">
        <PanelLabel left="손실 한도" />
        <Text style={[styles.whyText, styles.panelText, { color: calmColors.attention }]}>{lossLimit.text}</Text>
      </GlassPanel></AiRise>}
    </ScrollView>
  </View>;
}

/** The three tiles of the final design: 기회 · 위험 한도 · 순손익. Only values the screen already has; the rest read "알 수 없음". */
function NowTiles({ blocked, lossLimitState, lossStreak, pnlText }: { readonly blocked: boolean; readonly lossLimitState: "STOPPED" | "WARNING" | "DISABLED" | null; readonly lossStreak: { readonly count: number; readonly max: number } | null; readonly pnlText: string | null }) {
  const stateWord = lossLimitState === "STOPPED" ? "한도 도달" : lossLimitState === "WARNING" ? "주의" : "해제됨";
  const risk = blocked ? "알 수 없음" : lossStreak != null ? `${lossStreak.count}/${lossStreak.max} 연패${lossLimitState === "STOPPED" ? " · 도달" : ""}` : lossLimitState == null ? "알 수 없음" : stateWord;
  const cells: readonly { readonly id: string; readonly label: string; readonly value: string }[] = [
    { id: "chance", label: "기회", value: "알 수 없음" },
    { id: "risk", label: "위험 한도", value: risk },
    { id: "pnl", label: "순손익", value: blocked || pnlText == null ? "알 수 없음" : pnlText },
  ];
  return <View style={styles.tiles} testID="now-tiles">
    {cells.map((c) => <View key={c.id} style={styles.tile} testID={`now-tile-${c.id}`} accessible accessibilityLabel={`${c.label} ${c.value}`}>
      <Text style={styles.tileLabel}>{c.label}</Text>
      <Text style={[styles.tileValue, c.value === "알 수 없음" ? { color: calmColors.muted } : null]} numberOfLines={2}>{c.value}</Text>
    </View>)}
  </View>;
}

const styles = StyleSheet.create({
  board: { marginHorizontal: 14, marginTop: 14, gap: 12 },
  detailTitle: { color: calmColors.text, fontSize: readableFont(17), fontWeight: "700", paddingHorizontal: 6 },
  foldRow: { marginHorizontal: 20, marginTop: 14, minHeight: 44, justifyContent: "center", borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: calmColors.line },
  foldText: { color: calmColors.muted, fontSize: readableFont(13) },
  tiles: { flexDirection: "row", gap: 12, paddingHorizontal: 20, marginTop: 6 },
  tile: { flex: 1, minWidth: 0, paddingVertical: 6 },
  tileLabel: { color: calmColors.muted, fontSize: readableFont(12) },
  tileValue: { color: calmColors.text, fontSize: readableFont(17), fontWeight: "600", marginTop: 3 },
  shell: { flex: 1, backgroundColor: aiIslandPalette.ground },
  content: { paddingBottom: 32, width: "100%", maxWidth: 720, alignSelf: "center" },
  topRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8, paddingHorizontal: 20, paddingTop: 6 },
  kicker: { color: calmColors.muted, fontSize: readableFont(12), letterSpacing: 0.2 },
  panelWrap: { marginHorizontal: 14, marginTop: 14 },
  stampRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 20, marginTop: 6 },
  stampDot: { width: 5, height: 5, borderRadius: 3 },
  stampText: { color: calmColors.muted, fontSize: readableFont(10.5), letterSpacing: 0.8, flexShrink: 1 },
  detailHint: { color: calmColors.muted, fontSize: readableFont(12), marginTop: 10 },
  detailList: { marginTop: 10, gap: 8 },
  detailRow: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 12 },
  detailLabel: { color: calmColors.text, fontSize: readableFont(13), fontWeight: "600", minWidth: 40 },
  detailValueBox: { flex: 1, alignItems: "flex-end" },
  detailValue: { color: calmColors.text, fontSize: readableFont(13), fontVariant: ["tabular-nums"] },
  detailNote: { color: calmColors.muted, fontSize: readableFont(11), marginTop: 1 },
  detailSource: { color: calmColors.muted, fontSize: readableFont(11), marginTop: 4 },
  panelNote: { color: calmColors.muted, fontSize: readableFont(13), lineHeight: 19, marginTop: 4 },
  panelText: { marginTop: 4 },
  dim: { opacity: 0.55 },
  why: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, minHeight: 52, marginHorizontal: 20 },
  whyText: { color: calmColors.text, fontSize: readableFont(14), lineHeight: 21, flexShrink: 1 },
  link: { color: aiIslandPalette.accentStart, fontSize: readableFont(14), fontWeight: "600" },
  footnote: { color: calmColors.muted, fontSize: readableFont(12), paddingHorizontal: 20, marginTop: 4 },
});
