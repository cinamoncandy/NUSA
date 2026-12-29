import { upbitErrorCopy } from "./upbitPanelModel";
import { krwPrice } from "./krwPrice";
import { serverErrorCopy } from "./serverErrorCopy";
import { AiShell } from "./aiKit";
import { plainScreenChip } from "./stageTraceModel";
import React from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { NusaButton } from "./components";
import { useTheme } from "./ThemeProvider";
import { buildPortfolioViewModel, buildPortfolioViewState, type PortfolioAccountResponse, type PortfolioFailure, type PortfolioViewModel } from "./portfolioViewModel";
import { createCashInvestmentEnvelope } from "./capitalAllocationGuard";
import type { PersonalPaperRiskSummaryProjection, PersonalPaperSpotPositionProjection } from "./personalPaperOperationsClient";
import type { UpbitReadOnlyAccountSnapshot, UpbitReadOnlyConnectionStatus, UpbitReadOnlyMonitorStatus } from "./upbitReadOnlyAccount";
import { buildLocalPortfolio, isLocalPaperActive } from "./localPaperLedger";
import { isLocalPaperLedgerDisplayable } from "./localPaperLedger";
import { useLocalPaperMarkPrice, useLocalPaperSnapshot } from "./localPaperLedgerHooks";
import { GlassPanel, PanelLabel } from "./aiKit";
import { AuthorityRail, FactRow, IntelligenceSection, MetricStrip, ScreenLead, StateNotice } from "./intelligenceOs";
import { labelFont, readableFont } from "./designSystem";
import { formatRiskEvaluationAge } from "./paperOperationsPresentation";

export type { PortfolioAccountResponse } from "./portfolioViewModel";
export interface PortfolioViewProps {
  readonly snapshot: PortfolioAccountResponse | null;
  readonly investmentPercent: number;
  readonly positions: readonly PersonalPaperSpotPositionProjection[] | undefined;
  readonly riskSummary: PersonalPaperRiskSummaryProjection | undefined;
  readonly paperSnapshotAvailable: boolean;
  readonly error: string | null;
  readonly refreshing: boolean;
  readonly onRefresh: () => void;
  readonly upbitSnapshot?: UpbitReadOnlyAccountSnapshot | null;
  readonly upbitStatus?: UpbitReadOnlyConnectionStatus;
  readonly upbitMonitorStatus?: UpbitReadOnlyMonitorStatus;
  readonly upbitError?: string | null;
  readonly onOpenPaperLearning?: () => void;
}

const UPBIT_STATUS_WORD: Readonly<Record<UpbitReadOnlyConnectionStatus, string>> = Object.freeze({ DISCONNECTED: "연결 안 됨", LOADING: "확인 중", READY: "연결됨", STALE: "오래됨", ERROR: "오류" });

function money(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "알 수 없음";
  return `₩${Math.round(value).toLocaleString("ko-KR")}`;
}
function priceText(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? "알 수 없음" : krwPrice(value);
}
function signedMoney(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "알 수 없음";
  return `${value > 0 ? "+" : value < 0 ? "-" : ""}${money(Math.abs(value))}`;
}
function serverTime(value: number | undefined): string | null {
  if (value == null || !Number.isSafeInteger(value) || value < 0) return null;
  return new Date(value).toLocaleString("ko-KR");
}
function buildLocalModel(snapshot: PortfolioAccountResponse | null): PortfolioViewModel | null {
  if (snapshot == null) return null;
  try { return buildPortfolioViewModel(snapshot); } catch { return null; }
}

export function PortfolioView(props: PortfolioViewProps) {
  return <AiShell chip={plainScreenChip("MORE")}><PortfolioBody {...props} /></AiShell>;
}

function PortfolioBody({ snapshot, investmentPercent, positions, riskSummary, paperSnapshotAvailable, error, refreshing, onRefresh, upbitSnapshot = null, upbitStatus = "DISCONNECTED", upbitMonitorStatus = "OFFLINE", upbitError = null, onOpenPaperLearning }: PortfolioViewProps) {
  const { theme } = useTheme();
  const { width } = useWindowDimensions();
  const tablet = width >= 768;
  const localPaperActive = snapshot === null && isLocalPaperActive() && isLocalPaperLedgerDisplayable();
  const localTradingSnapshot = useLocalPaperSnapshot();
  const localMarkPrice = useLocalPaperMarkPrice(localPaperActive);
  const localPortfolio = localPaperActive ? buildLocalPortfolio(localTradingSnapshot, localMarkPrice) : null;
  const localModel = buildLocalModel(localPortfolio);
  const usingLocalPaper = localModel !== null;
  const localAllocation = localModel == null ? null : createCashInvestmentEnvelope(localModel.cash, investmentPercent);
  const accountAvailable = snapshot != null && snapshot.account.available !== false;
  const account = accountAvailable ? snapshot?.account ?? null : null;
  const stale = error != null && /너무 오래|stale/i.test(error);
  const upbitConnected = upbitStatus === "READY" && upbitSnapshot != null && upbitError == null;
  const hasVisiblePortfolio = accountAvailable || localModel !== null;
  const visibleRealizedPnl = account?.realizedPnl ?? localModel?.realizedPnl;
  const visibleUnrealizedPnl = account?.unrealizedPnl ?? localModel?.unrealizedPnl;
  const summaryUnknown = account == null && localModel === null;
  // A server snapshot that came but could not be shown: say why (unavailable, numbers do not add up, or malformed), not just "unknown".
  const serverFailure: PortfolioFailure | null = snapshot != null && !usingLocalPaper ? (() => { const r = buildPortfolioViewState(snapshot); return r.state === "UNREADABLE" ? r.failure : null; })() : null;

  // Nothing came from the server and this device has no PAPER record: one notice says why, and the cards that could only repeat "알 수 없음" are left out.
  // Any snapshot at all (snapshot != null), also an unavailable or unreadable one, keeps every card and its own reason.
  const nothingKnown = summaryUnknown && snapshot == null && !paperSnapshotAvailable && positions == null && riskSummary == null;

  return <ScrollView style={{ backgroundColor: "transparent" }} contentContainerStyle={[styles.content, { maxWidth: tablet ? 1080 : 720 }]} refreshControl={<RefreshControl tintColor={theme.colors.primary} refreshing={refreshing} onRefresh={onRefresh} />} showsVerticalScrollIndicator={false} testID="portfolio-screen">
    <AuthorityRail detail="PAPER 서버 관측 · 읽기 전용 · LIVE 없음" status={usingLocalPaper ? "이 기기 모의투자" : accountAvailable ? "서버 연결됨" : error ? "응답 확인 불가" : "값 확인 불가"} tone={hasVisiblePortfolio ? "success" : "warning"} testID="portfolio-authority-rail" />
    <ScreenLead sphere eyebrow="포트폴리오" title="모의투자 자산과 결과" detail="서버가 제공한 계정·포지션·위험 관측값을 표시해요. 계산할 수 없는 값은 알 수 없음으로 남깁니다." badge="모의투자" badgeTone="primary" />
    {error && !nothingKnown ? <StateNotice title="PAPER 자산 정보 일부 불완전" detail={serverErrorCopy(error)} tone="danger" /> : null}
    {!paperSnapshotAvailable && localModel == null ? <StateNotice title={stale ? "오래된 PAPER 데이터" : "PAPER 서버 값 확인 불가"} detail={`${stale ? "서버 데이터가 오래되어 현재 상태로 표시하지 않습니다. 다시 연결되면 최신 값만 보여드립니다." : nothingKnown && error ? `${serverErrorCopy(error)}\n모르는 값은 0으로 채우지 않습니다.` : "서버 응답을 받을 수 없거나 아직 연결되지 않았습니다. 모르는 값은 0으로 채우지 않습니다."}${nothingKnown ? " 자산, 손익, 포지션, 위험 값은 서버에서 받으면 여기에 보여드려요." : ""}`} tone={nothingKnown && error && !stale ? "danger" : "warning"} testID="portfolio-unavailable" /> : null}
    {snapshot?.account.available === false ? <StateNotice title="PAPER 계정 값 확인 불가" detail={snapshot.account.reason ?? "서버가 계정 값을 사용할 수 없다고 응답했습니다."} tone="warning" /> : null}
    {!summaryUnknown && account != null && serverFailure != null && serverFailure.kind !== "UNAVAILABLE" ? <StateNotice title={serverFailure.title} detail={serverFailure.detail} tone="warning" testID="portfolio-consistency-notice" /> : null}
    {nothingKnown ? null : summaryUnknown ? <StateNotice title={serverFailure?.title ?? "자산과 손익 알 수 없음"} detail={serverFailure?.detail ?? "서버가 계정 값을 아직 주지 않았어요. 값이 오면 PAPER 자산, 현금, 실현·미실현 손익을 보여드려요."} tone="warning" testID="portfolio-supervisor-summary" /> : <MetricStrip testID="portfolio-supervisor-summary" items={[{ label: "PAPER 자산", value: account != null ? money(account?.equity) : money(localModel?.totalEquity) }, { label: "현금", value: account != null ? money(account?.cash) : money(localModel?.cash) }, { label: "실현 손익", value: account != null ? signedMoney(account?.realizedPnl) : signedMoney(localModel?.realizedPnl), tone: visibleRealizedPnl == null ? "neutral" : visibleRealizedPnl < 0 ? "danger" : "success" }, { label: "미실현 손익", value: account != null ? signedMoney(account?.unrealizedPnl) : signedMoney(localModel?.unrealizedPnl), tone: visibleUnrealizedPnl == null ? "neutral" : visibleUnrealizedPnl < 0 ? "danger" : "success" }]} />}
    <View style={tablet ? styles.columns : styles.stack}>
    {localAllocation ? <IntelligenceSection style={tablet ? styles.column : undefined} title="기기 PAPER 자본 배분" kicker="기기 PAPER" tone="primary" testID="portfolio-allocation-rail">
      <FactRow label="투자 한도" value={`${localAllocation.investmentPercent}%`} /><FactRow label="투자 가능 현금" value={money(localAllocation.investableCash)} testID="portfolio-investable-cash" /><FactRow label="보호 현금" value={money(localAllocation.reservedCash)} tone="success" testID="portfolio-reserved-cash" />
      <Text style={{ color: theme.colors.textMuted }}>기기 내 PAPER 원장에 저장된 값입니다.</Text>
    </IntelligenceSection> : null}
    {nothingKnown ? null : <GlassPanel style={tablet ? styles.column : undefined} testID="portfolio-server-positions">
      <PanelLabel left="PAPER 포지션" right={positions === undefined ? "알 수 없음" : `${positions.length}개`} />
      {positions === undefined ? <StateNotice title="포지션 값 알 수 없음" detail={error ? (stale ? "데이터가 오래되어 현재 포지션을 표시하지 않습니다." : "현재 서버 응답으로 포지션을 확인할 수 없습니다.") : paperSnapshotAvailable ? "아직 서버가 값을 주지 않아요." : "서버 응답을 받을 수 없어 포지션을 확인할 수 없습니다."} tone="warning" /> : positions.length === 0 ? <StateNotice title="보유 종목 없음" detail="서버가 열린 PAPER 포지션이 없다고 응답했습니다." tone="info" /> : <View style={styles.projectionList}>{positions.map((position, index) => <View key={`${position.symbol}-${index}`} style={[styles.positionRow, index > 0 && { borderTopColor: theme.colors.border, borderTopWidth: StyleSheet.hairlineWidth }]} testID={`portfolio-server-position-${index}`}>
        <FactRow label="종목" value={position.symbol} />
        <FactRow label="수량" value={String(position.quantity)} />
        <FactRow label="평균 단가" value={priceText(position.averagePrice)} />
        <FactRow label="현재가" value={priceText(position.markPrice)} />
        <FactRow label="미실현 손익" value={signedMoney(position.unrealizedPnl)} tone={position.unrealizedPnl < 0 ? "danger" : "success"} />
        {position.openedAt === undefined ? null : <FactRow label="진입 시각" value={serverTime(position.openedAt) ?? "알 수 없음"} />}
      </View>)}</View>}
    </GlassPanel>}
    {usingLocalPaper && localModel?.position ? <IntelligenceSection style={tablet ? styles.column : undefined} title="이 기기 PAPER 포지션" kicker="기기 PAPER" tone="info" testID="portfolio-local-position">
      <FactRow label="종목" value={localModel.position.market} /><FactRow label="수량" value={String(localModel.position.quantity)} /><FactRow label="평균 단가" value={priceText(localModel.position.averagePrice)} /><FactRow label="현재가" value={priceText(localModel.position.currentPrice)} /><FactRow label="평가 손익" value={signedMoney(localModel.position.unrealizedPnl)} tone={localModel.position.unrealizedPnl < 0 ? "danger" : "success"} />
    </IntelligenceSection> : null}
    {nothingKnown ? null : <GlassPanel style={tablet ? styles.column : undefined} testID="portfolio-server-risk-summary">
      <PanelLabel left="위험 요약" right={formatRiskEvaluationAge(riskSummary?.evaluatedAt)} />
      <FactRow label="연속 손실" value={riskSummary?.consecutiveLosses == null ? "알 수 없음" : String(riskSummary.consecutiveLosses)} tone={riskSummary?.consecutiveLosses ? "warning" : "neutral"} />
      {/* The server sends no value for these four: one row says so once. */}
      <FactRow label="노출 · 현재 낙폭 · 최대 낙폭 · 당일 손실" value="알 수 없음" />
    </GlassPanel>}
    </View>
    <View style={tablet ? styles.columns : styles.stack}>
    {nothingKnown ? onOpenPaperLearning ? <NusaButton label="학습 / 평가 근거 보기" tone="neutral" onPress={onOpenPaperLearning} testID="portfolio-paper-learning" /> : null : <IntelligenceSection style={tablet ? styles.column : undefined} title="PAPER 회계" kicker="회계" tone="success" testID="portfolio-account-breakdown">
      <FactRow label="미체결 주문" value={snapshot != null ? String(snapshot.openOrderCount) : localModel == null ? "알 수 없음" : String(localModel.openOrderCount)} />
      <FactRow label={usingLocalPaper ? "기기 PAPER 보유 평가액" : "서버 제공 보유 평가액"} value={account?.assetValue == null ? money(localModel?.assetValue) : money(account.assetValue)} />
      <FactRow label={usingLocalPaper ? "기기 PAPER 실현 손익" : "서버 제공 실현 손익"} value={signedMoney(visibleRealizedPnl)} />
      <FactRow label={usingLocalPaper ? "기기 PAPER 미실현 손익" : "서버 제공 미실현 손익"} value={signedMoney(visibleUnrealizedPnl)} />
      {onOpenPaperLearning ? <NusaButton label="학습 / 평가 근거 보기" tone="neutral" onPress={onOpenPaperLearning} testID="portfolio-paper-learning" /> : null}
    </IntelligenceSection>}
    <IntelligenceSection style={tablet ? styles.column : undefined} title="실계좌 기준선" kicker="실계좌 · 읽기 전용" tone="info" testID="portfolio-upbit-read-only">
      <FactRow label="연결" value={UPBIT_STATUS_WORD[upbitStatus]} tone={upbitConnected ? "success" : upbitError ? "danger" : "neutral"} />{upbitSnapshot == null ? null : <><FactRow label="원화 사용 가능" value={money(upbitSnapshot.cash.available)} /><FactRow label="원화 묶임" value={money(upbitSnapshot.cash.locked)} /><FactRow label="보유 자산" value={String(upbitSnapshot.assets.length)} /></>}
      {upbitError ? <StateNotice title="실계좌 정보 일부 불완전" detail={upbitErrorCopy(upbitMonitorStatus, upbitError)} tone="warning" testID="portfolio-upbit-monitor-error" /> : null}
      <Text style={[styles.note, { color: theme.colors.textMuted }]}>실계좌 잔고는 감독용 기준선이며 PAPER 성과와 절대 합산하지 않습니다.</Text>
    </IntelligenceSection>
    </View>
    <Text style={[styles.footer, { color: theme.colors.textMuted }]}>PAPER ONLY · LIVE NONE · AI ZERO AUTHORITY</Text>
  </ScrollView>;
}

const styles = StyleSheet.create({ content: { paddingHorizontal: 20, paddingTop: 10, paddingBottom: 96, gap: 14, width: "100%", alignSelf: "center" }, columns: { flexDirection: "row", alignItems: "stretch", gap: 16 }, stack: { gap: 14 }, column: { flex: 1, minWidth: 0 }, projectionList: { gap: 4 }, positionRow: { paddingTop: 4 }, note: { fontSize: readableFont(11), lineHeight: 17 }, footer: { textAlign: "center", fontSize: labelFont(9), lineHeight: 15, fontWeight: "600", letterSpacing: 1.05, paddingTop: 4 } });
