import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { PaperShadowMonitorView } from "./paperShadowMonitorView";
import { buildLearningScreen, splitHeroLines } from "./learningScreenModel";
import { buildLearningFunnel, standaloneVerdictLine } from "./learningFunnelModel";
import { LearningFunnel } from "./learningFunnel";
import { AiShell } from "./aiKit";
import { plainScreenChip } from "./stageTraceModel";
import { InstrumentHero, PressScale, Reveal, SectionLabel, useReducedMotion } from "./instrumentKit";
import { CalmTiles } from "./uiKit";
import { calmColors, calmToneColor } from "./uiKitModel";
import { CornerSphere, CORNER_SPHERE_RESERVE } from "./cornerSphere";
import { latticePalette, readableFont } from "./designSystem";
import { chainLinePercents, loopChain } from "./loopChainModel";
import { CostWaterfall, NullComparison, OverfitGate, PaperResultBars, StudyTimeline } from "./learningPanels";
import { loadAlphaLabStatus, type AlphaLabStatusLoadResult } from "./alphaLabStatusClient";
import { AlphaLabStatusPanel } from "./alphaLabStatusPanel";
import { ImprovementCasesPanel } from "./improvementCasesPanel";
import { IMPROVEMENT_CASES } from "./improvementCases.generated";
import type { DashboardCredentialProvider } from "./personalPaperOperationsClient";

type Props = React.ComponentProps<typeof PaperShadowMonitorView> & { /** Server heartbeat learningFunnel (display only); null when stale or absent. */ readonly learningFunnel?: unknown; /** Server heartbeat learningLoopVerdict (display only); sent even without a funnel. */ readonly learningLoopVerdict?: unknown; /** Server heartbeat learningLoop (display only): measured numbers for the panels; null when absent. */ readonly learningLoop?: unknown; /** Server heartbeat orderBookStudy (display only): the pre-registered study result; null when absent. */ readonly orderBookStudy?: unknown; /** Server heartbeat studySchedule (display only, untrusted); absent or malformed falls back to the built-in list. */ readonly studySchedule?: unknown; /** The server is healthy with no order path (COLLECT_ONLY): a paused loop is worded as the designed state. */ readonly collectOnly?: boolean; /** The already configured dashboard endpoint and its in-memory credential provider. */ readonly alphaLabBaseUrl?: string; readonly alphaLabCredentialProvider?: DashboardCredentialProvider };

const NO_ALPHA_LAB_CREDENTIAL: DashboardCredentialProvider = async () => null;
const INITIAL_ALPHA_LAB_STATUS: AlphaLabStatusLoadResult = Object.freeze({ status: "NOT_CONFIGURED", reason: "Lab 상태를 아직 불러오지 않았습니다." });

/**
 * "학습" — calm redesign of the PAPER tab. The summary is new; the full read-only monitors
 * (운영/학습/재현/실계좌) stay available behind "자세히 보기" so no evidence is removed.
 */
export function LearningView(props: Props) {
  const [details, setDetails] = useState(false);
  const [legacyOpen, setLegacyOpen] = useState(false);
  const reduced = useReducedMotion();
  const { learningFunnel, learningLoopVerdict, learningLoop, orderBookStudy, studySchedule, collectOnly, alphaLabBaseUrl, alphaLabCredentialProvider, ...monitorProps } = props;
  const [alphaLabStatus, setAlphaLabStatus] = useState<AlphaLabStatusLoadResult>(INITIAL_ALPHA_LAB_STATUS);
  const [alphaLabRefreshing, setAlphaLabRefreshing] = useState(false);
  const alphaLabRequest = useRef(0);
  const refreshKey = alphaLabBaseUrl ?? "";
  /** Server address the shown Lab values belong to: values of another server never stay. */
  const shownFor = useRef<string | null>(null);
  const refreshAlphaLab = useCallback(async () => {
    const requestId = ++alphaLabRequest.current;
    setAlphaLabRefreshing(true);
    // Known values stay on the screen while they are read again; only a first read says it is still looking.
    setAlphaLabStatus((shown) => shown.status === "READY" && shownFor.current === refreshKey ? shown : { status: "UNAVAILABLE", reason: "Lab 상태를 확인하는 중입니다." });
    shownFor.current = refreshKey;
    try {
      const result = await loadAlphaLabStatus({ baseUrl: alphaLabBaseUrl ?? "", credentialProvider: alphaLabCredentialProvider ?? NO_ALPHA_LAB_CREDENTIAL });
      if (requestId === alphaLabRequest.current) setAlphaLabStatus(result);
    } finally {
      if (requestId === alphaLabRequest.current) setAlphaLabRefreshing(false);
    }
  }, [alphaLabBaseUrl, alphaLabCredentialProvider, refreshKey]);
  useEffect(() => {
    void refreshAlphaLab();
    return () => { alphaLabRequest.current += 1; };
  }, [alphaLabRequest, refreshAlphaLab]);
  const refreshVisibleData = useCallback(() => {
    void Promise.allSettled([Promise.resolve().then(() => monitorProps.onRefresh()), refreshAlphaLab()]);
  }, [monitorProps.onRefresh, refreshAlphaLab]);
  const model = buildLearningScreen(props.paper, { collectOnly: collectOnly === true });
  const funnel = buildLearningFunnel(learningFunnel);
  const verdictOnly = standaloneVerdictLine(funnel, learningLoopVerdict);
  if (details) return <AiShell chip={plainScreenChip("LEARN")}><View style={styles.screen}>
    <Pressable accessibilityRole="button" onPress={() => setDetails(false)} style={styles.back} testID="learning-summary-back"><Text style={styles.backText}>‹ Lab 요약</Text></Pressable>
    <PaperShadowMonitorView {...monitorProps} embedded />
  </View></AiShell>;
  return <AiShell chip={plainScreenChip("LEARN")}><ScrollView style={styles.screen} contentContainerStyle={styles.content} testID="learning-view" refreshControl={<RefreshControl refreshing={props.refreshing || alphaLabRefreshing} onRefresh={refreshVisibleData} />}>
    {funnel ? <LearningFunnel model={funnel} /> : <>
      <View style={styles.heroWrap}>
        <InstrumentHero index="Lab" reserve={CORNER_SPHERE_RESERVE} lines={splitHeroLines(model.headline).map((text) => ({ text, color: calmToneColor(model.tone) }))} label={model.headline} />
        <View style={styles.heroSphere} pointerEvents="none"><CornerSphere testID="lab-head-sphere" /></View>
      </View>
      {model.sub ? <Reveal index={1} reducedMotion={reduced}><Text style={styles.sub}>{model.sub}</Text></Reveal> : null}
      {verdictOnly == null ? null : <Reveal index={2} reducedMotion={reduced}><Text style={styles.sub} testID="learning-loop-verdict-standalone">{verdictOnly}</Text></Reveal>}
    </>}
    <AlphaLabStatusPanel result={alphaLabStatus} refreshing={alphaLabRefreshing} onRefresh={() => { void refreshAlphaLab(); }} />
    <PressScale accessibilityRole="button" onPress={() => setDetails(true)} style={styles.fold} testID="learning-details">
      <Text style={styles.foldText}>자세히 보기 (운영 · 학습 · 재현 · 실계좌)</Text><Text style={styles.foldText}>›</Text>
    </PressScale>
    {/* A risk block (가장 좁아지는 곳: 안전) is a safety notice and must stay visible even while the old PAPER record is folded. */}
    {model.narrowest ? <Text style={styles.narrow}>{model.narrowest}</Text> : null}
    <PressScale accessibilityRole="button" accessibilityState={{ expanded: legacyOpen }} onPress={() => setLegacyOpen((open) => !open)} style={styles.fold} testID="learning-legacy-toggle">
      <Text style={styles.foldText}>과거 모의투자 기록{model.periodLabel ? ` · ${model.periodLabel}` : ""}</Text><Text style={styles.foldText} importantForAccessibility="no" accessibilityElementsHidden>{legacyOpen ? "⌃" : "⌄"}</Text>
    </PressScale>
    {legacyOpen ? <>
    <View style={styles.labelWrap}><SectionLabel left="PAPER 연계 · 모의투자" right={`${model.steps.filter((x) => x.state === "DONE").length} / ${model.steps.length}`} /></View>
    <LoopChainStrip steps={model.steps} />
    {model.rows.length === 0 ? null : <View style={styles.labelWrap}><SectionLabel left="성과 · 모의투자" right={`${model.rows.length}`} /></View>}
    {model.rows.length === 0 || model.periodLabel == null ? null : <Text style={styles.period} testID="learning-result-period">{model.periodLabel}</Text>}
    <View style={styles.list}><Reveal index={2} reducedMotion={reduced}><CalmTiles rows={model.rows} testID="learning-result-tiles" /></Reveal></View>
    <CostWaterfall raw={learningLoop} />
    <NullComparison raw={learningLoop} />
    <PaperResultBars raw={learningLoop} />
    <OverfitGate raw={learningLoop} />
    </> : null}
    <StudyTimeline nowMs={Date.now()} orderBookStudy={orderBookStudy} studySchedule={studySchedule} />
    <ImprovementCasesPanel raw={IMPROVEMENT_CASES} />
  </ScrollView></AiShell>;
}

/** The loop as one chain: confirmed nodes lit, the line lit up to the last confirmed one, the next unconfirmed step ringed in ice. Static. */
function LoopChainStrip({ steps }: { readonly steps: readonly { readonly label: string; readonly state: "DONE" | "NONE" | "BLOCKED" }[] }) {
  const chain = loopChain(steps);
  const line = chainLinePercents(steps.length, chain.lastDone);
  return <View style={styles.track} testID="learning-loop-chain" accessibilityLabel={steps.map((s) => `${s.label} ${s.state === "DONE" ? "확인" : s.state === "BLOCKED" ? "막힘" : "없음"}`).join(", ")}>
    <View style={[styles.chainLine, { left: `${line.start}%`, right: `${100 - line.end}%` }]} />
    {chain.lastDone >= 0 ? <View style={[styles.chainLit, { left: `${line.start}%`, right: `${100 - line.litEnd}%` }]} /> : null}
    {steps.map((step, i) => <View key={step.label} style={styles.step}>
      <View style={[styles.node, step.state === "DONE" ? styles.done : step.state === "BLOCKED" ? styles.blocked : chain.nextIndex === i ? styles.next : null]} />
      <Text style={styles.stepLabel}>{step.label}</Text>
    </View>)}
  </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "transparent" },
  content: { paddingBottom: 40, width: "100%", maxWidth: 720, alignSelf: "center" },
  heroWrap: { position: "relative" },
  heroSphere: { position: "absolute", right: 20, top: 14, width: 76, height: 76 },
  sub: { color: calmColors.muted, fontSize: readableFont(14), lineHeight: 21, paddingHorizontal: 20, marginTop: 10, marginBottom: 8 },
  labelWrap: { paddingHorizontal: 20, marginTop: 10 },
  track: { flexDirection: "row", justifyContent: "space-between", marginHorizontal: 20, paddingVertical: 14, position: "relative" },
  // The line sits behind the nodes at the height of their centres (14 px nodes, 14 px strip padding): the hairline top is 21 (14 + 7); the 1.5 px lit line starts half a pixel higher so both are centred on the same y.
  chainLine: { position: "absolute", top: 14 + 7, height: StyleSheet.hairlineWidth, backgroundColor: calmColors.line },
  chainLit: { position: "absolute", top: 14 + 7 - 0.5, height: 1.5, backgroundColor: calmColors.text, opacity: 0.7 },
  step: { alignItems: "center", gap: 6, flex: 1 },
  node: { width: 14, height: 14, borderRadius: 7, borderWidth: 1.5, borderColor: calmColors.muted, backgroundColor: calmColors.ground },
  done: { backgroundColor: calmColors.text, borderColor: calmColors.text },
  blocked: { borderColor: calmColors.attention },
  next: { borderColor: latticePalette.ice, borderWidth: 2 },
  stepLabel: { color: calmColors.muted, fontSize: readableFont(12) },
  narrow: { color: calmColors.attention, fontSize: readableFont(14), lineHeight: 21, marginHorizontal: 20, marginBottom: 6 },
  list: { paddingHorizontal: 20 },
  period: { color: calmColors.muted, fontSize: readableFont(12), lineHeight: 18, paddingHorizontal: 20, marginTop: 2, marginBottom: 4 },
  fold: { marginHorizontal: 20, marginTop: 8, minHeight: 52, flexDirection: "row", justifyContent: "space-between", alignItems: "center", borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: calmColors.line },
  foldText: { color: calmColors.text, fontSize: readableFont(14) },
  back: { minHeight: 44, justifyContent: "center", paddingHorizontal: 16, backgroundColor: "transparent" },
  backText: { color: calmColors.muted, fontSize: readableFont(14) },
});
