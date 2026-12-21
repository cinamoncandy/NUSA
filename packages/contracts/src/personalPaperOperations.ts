import type { DashboardHealth, DashboardMode, MobileDashboardResponse } from "./mobileDashboard";
import type { ResearchStatusProjection } from "./researchAutomation";
import type { AiReadOnlyProjection } from "./aiInference";
import { validatePaperLearningReadOnlySnapshot, type PaperLearningReadOnlySnapshot } from "./paperLearningReadOnly";

export type PersonalPaperOperationsHealth = "HEALTHY" | "DEGRADED" | "FAIL_CLOSED";
export type PersonalPaperRuntimeState = "HALTED" | "READY_OFFLINE" | "READY" | "RUNNING" | "DEGRADED" | "ERROR" | "STOPPING" | "STOPPED";
export type PersonalPaperSchedulerMode = "OFF" | "OBSERVE" | "ACTIVE";

/** Display only: why the latest canonical decision was what it was. Untrusted by the client; malformed values are dropped. */
export interface PersonalPaperResearchCollection {
  readonly market: string;
  /** Stored closed 1-minute candles for the market. */
  readonly candleCount: number;
  /** Candles needed before the first experiment (train + validation + holdout windows). */
  readonly requiredCandles: number;
  readonly firstCloseMs?: number;
  readonly lastCloseMs?: number;
  readonly observedAt: number;
}

export interface PersonalPaperDecisionDetail {
  readonly action: string;
  readonly score: number;
  readonly confidence: number;
  readonly risk: string;
  readonly hasPosition: boolean;
  readonly strategyAction?: string;
  /** Bare code charset only, at most 160 characters. */
  readonly reason?: string;
  readonly observedAt: number;
}

export interface PersonalPaperLossLimit {
  readonly consecutiveLossLimitEnabled?: boolean;
  readonly consecutiveLossCount: number;
  readonly maxConsecutiveLosses: number;
  readonly evaluatedAt: number;
  /** Display only: start of the KST trading day the counts belong to. */
  readonly periodStartedAt?: number;
  /** Display only: fill time of the loss that made today's streak reach the limit (absent below the limit). */
  readonly limitReachedAt?: number;
}

export interface PersonalPaperTodayRealized {
  readonly realizedPnlKrw: number;
  readonly evaluatedAt: number;
}

/**
 * Display only: the learning loop's measured numbers for the app's 학습 tab, copied from the closed-learning status (meta-learning ledger,
 * realized PAPER periods, owner-baseline shadow trades). Integers only (signed where a basis-point result can be negative); any field the
 * runtime cannot read consistently is omitted instead of guessed. It is measurement, never an input to Risk, qualification or Research.
 */
/**
 * Display only: the final result of the pre-registered ORDERBOOK study as the host Research service wrote it. Read-only; PASS here means
 * only "a candidate for PAPER-only verification", never LIVE or any authority. Absent when the result file is absent or malformed.
 */
/** Display only: one row of the research study schedule the host serves (names and first verdict times of the registered designs; nothing here is a measurement). */
export interface PersonalPaperStudyScheduleEntry {
  readonly id: string;
  readonly name: string;
  readonly verdictAtMs: number;
  readonly frozen: boolean;
  /** The order-book study id whose result this row may show; absent for studies whose result the app does not read. */
  readonly resultStudyId?: string;
}

export interface PersonalPaperOrderBookStudy {
  readonly schemaVersion: 1;
  readonly studyId: "ML_ORDERBOOK_60M_20261029" | "ML_ORDERBOOK_60M_20261111" | "ML_ORDERBOOK_60M_20261126";
  readonly status: "HOLDOUT_PASS" | "HOLDOUT_FAIL";
  readonly eligible: number;
  readonly discoveryPass: boolean;
  readonly resultFileMtimeMs?: number;
}

export interface PersonalPaperLearningLoop {
  /** Recorded Research experiments and the configurations they tested. */
  readonly experiments?: number;
  readonly configurations?: number;
  readonly discoveryPasses?: number;
  readonly holdoutPasses?: number;
  /** Share (0-100) of discovery passes that failed the holdout, as the ledger reports it. */
  readonly overfitRatePercent?: number;
  /** Realized PAPER periods the learner consumed, and the owner baseline's result over them in basis points (signed). */
  readonly paperPeriodsConsumed?: number;
  readonly paperNetBp?: number;
  /** Net result minus the buy-everything benchmark over the same periods, in basis points (signed). */
  readonly paperExcessBp?: number;
  /** Shadow trades of the owner baseline: count, wins, and the sum of gross gains, gross losses and fees in basis points (non-negative). */
  readonly shadowSince?: number;
  readonly shadowTrades?: number;
  readonly shadowWins?: number;
  readonly shadowGrossGainBp?: number;
  readonly shadowGrossLossBp?: number;
  readonly shadowFeeBp?: number;
  /**
   * Null comparators of that shadow, on the same bars and fee model: buy-and-hold (one unit per market with a measurable span) and a
   * fixed-seed random entry with the same number of round trips and holding times. Counts, and signed basis points. A comparison only:
   * not PAPER evidence, not promotable. nullBase* is the baseline shadow's own count and net result since the comparators started.
   */
  readonly nullSince?: number;
  readonly nullSeed?: number;
  readonly nullBaseTrades?: number;
  readonly nullBaseNetBp?: number;
  readonly nullHoldMarkets?: number;
  readonly nullHoldNetBp?: number;
  readonly nullRandTrades?: number;
  readonly nullRandWins?: number;
  readonly nullRandNetBp?: number;
  readonly nullRandSkipped?: number;
  readonly evaluatedAt: number;
}

/** Display only: how far Research candidates got (from the closed-learning loop's meta-learning ledger). Non-negative integers. */
export interface PersonalPaperLearningFunnel {
  /** Configurations tested in recorded experiments. */
  readonly configurations: number;
  /** Configurations that passed discovery (in-sample screen). */
  readonly discoveryPasses: number;
  /** Configurations that passed the independent holdout. */
  readonly holdoutPasses: number;
  /** Closed-learning cycles evaluated by this runtime. */
  readonly cyclesEvaluated: number;
  /** Display only: the loop verdict of /health learningLoopVerdict (fixed labels and codes). The app drops anything it does not recognise. */
  readonly loopVerdict?: PersonalPaperLearningLoopVerdict;
  readonly evaluatedAt: number;
}

export interface PersonalPaperLearningLoopVerdict {
  readonly verdict: "LOOP_VERIFIED" | "PARTIAL" | "BLOCKED" | "FAILED" | "UNKNOWN";
  readonly firstBrokenTransition: string;
  readonly firstBrokenCode: string;
  readonly cycleWaitingFor: "NONE" | "NO_DEPLOYABLE_CANDIDATE" | "EVALUATION_WINDOW" | "UNKNOWN";
}

/** Display only: decisions and PAPER orders per 5-minute bucket of the current 09:00 KST window (288 buckets). Buckets before `since` were not observed by this runtime. */
export interface PersonalPaperDecisionTrace {
  readonly since: number;
  readonly bucketMs: number;
  readonly decisions: readonly number[];
  readonly orders: readonly number[];
}

/** Display only: one open PAPER futures position as the app's futures tab shows it. */
export interface PersonalPaperFuturesPosition {
  readonly symbol: string;
  readonly side: "LONG" | "SHORT";
  readonly quantity: number;
  readonly entryPrice: number;
  readonly markPrice: number;
  readonly unrealizedPnl: number;
  /** Distance from the mark price to the liquidation price as a 0..1 ratio of the mark price. */
  readonly liquidationDistanceRatio: number;
}

/** Display only: the PAPER futures state for the app's futures tab. Absent until the futures engine actually trades; never invented. */
export interface PersonalPaperFuturesSnapshot {
  readonly positions: readonly PersonalPaperFuturesPosition[];
  /** Today's realized loss as a 0..1 ratio of futures capital. */
  readonly dayLossRatio: number;
  readonly consecutiveLosses: number;
}

export interface PersonalPaperRuntimeHeartbeat {
  readonly startedAt: number;
  readonly lastHeartbeatAt: number;
  readonly lastMarketEventAt: number | null;
  readonly lastPaperDecisionAt: number | null;
  readonly lastPaperOrderAt: number | null;
  readonly lastPaperFillAt: number | null;
  readonly eventCount: number;
  readonly decisionCount: number;
  readonly paperOrderCount: number;
  readonly paperFillCount: number;
  /** Display only, for the current 09:00 KST window: BUY decisions and BUY decisions the PAPER boundary refused (BLOCKED or REJECTED). Absent on older runtimes and when no canonical PAPER boundary measures them. */
  readonly buySignalCount?: number;
  readonly buyBlockedCount?: number;
  /** Display only: decisions and PAPER orders in the same 09:00 KST window. Absent on older runtimes and without a canonical PAPER boundary. */
  readonly windowDecisionCount?: number;
  readonly windowOrderCount?: number;
  /** Display only, same window: public market feed drops, ticker gaps longer than the stale window, and the longest gap in ms. */
  readonly feedDisconnectCount?: number;
  readonly feedStaleGapCount?: number;
  readonly feedMaxGapMs?: number;
  readonly feedCountsSince?: number;
  /** Display only: the numbers and strategy reason behind the latest decision. Absent without a canonical PAPER boundary. */
  readonly lastDecisionDetail?: PersonalPaperDecisionDetail;
  /** Display only: the markets this PAPER runtime watches and trades (the configured list, 1-5). Absent without a canonical PAPER boundary. */
  readonly tradedMarkets?: readonly string[];
  /** Display only: how much 1-minute candle history the research experiments have collected. Absent when research is off. */
  readonly researchCollection?: PersonalPaperResearchCollection;
  /** Display only: why researchCollection is absent. DISABLED: the continuous research experiments are off on this server; INVALID: their settings are rejected; UNAVAILABLE: they are on but the candle store could not be read. Never present together with researchCollection. */
  readonly researchCollectionState?: "DISABLED" | "INVALID" | "UNAVAILABLE";
  /** Display only: the PAPER consecutive-loss limit state from the canonical risk gateway's latest evaluation (today's KST trading day). Absent before the first evaluation or without a canonical PAPER boundary. */
  readonly lossLimit?: PersonalPaperLossLimit;
  /** Display only: today's (Asia/Seoul) realized PAPER P&L in KRW from the account's fills, computed outside RISK. Absent without a canonical PAPER loop or on an inconsistent ledger. */
  readonly todayRealized?: PersonalPaperTodayRealized;
  /** Display only: candidates tested -> discovery -> holdout -> cycles. Absent when the closed-learning loop reports no ledger. */
  readonly learningFunnel?: PersonalPaperLearningFunnel;
  /** Display only: the server's loop verdict on its own, so it is still sent when there is no closed-learning ledger (and therefore no learningFunnel). Fixed labels and codes; a malformed value is dropped. */
  readonly learningLoopVerdict?: PersonalPaperLearningLoopVerdict;
  /** Display only: measured learning-loop numbers (see PersonalPaperLearningLoop). Absent when the closed-learning loop reports no ledger. */
  readonly learningLoop?: PersonalPaperLearningLoop;
  /** Display only: the pre-registered ORDERBOOK study result (see PersonalPaperOrderBookStudy). Absent until the host writes a valid result. */
  readonly orderBookStudy?: PersonalPaperOrderBookStudy;
  /** Display only: the registered research studies and their first verdict times, served by the host so a new study needs no app build. Absent on an older host; the app then uses its built-in list. */
  readonly studySchedule?: readonly PersonalPaperStudyScheduleEntry[];
  /** Display only: the same window's decisions and orders per 5 minutes, for the app's decision terrain. Absent without a canonical PAPER boundary. */
  readonly decisionTrace?: PersonalPaperDecisionTrace;
  /** Display only: PAPER futures positions and limit usage. Absent while the futures engine has not traded; a malformed value is dropped on its own. */
  readonly futures?: PersonalPaperFuturesSnapshot;
  /** Epoch ms from which the counters above have been counted (the window start, or the runtime start if later). */
  readonly buyCountsSince?: number;
  /** Coded `STATUS:REASON` of the latest PAPER boundary decision (why an order was or was not placed). */
  readonly lastPaperDecisionOutcome?: string | null;
  readonly lastError: string | null;
}

export interface PersonalPaperSupervisorProjection {
  readonly managed: true;
  readonly status: "RUNNING";
  readonly restartAttempt: number;
  readonly restartCount: number;
  readonly startedAt: number;
  readonly lastExit: Readonly<{
    readonly code: number | null;
    readonly signal: string | null;
    readonly exitedAt: number;
    readonly uptimeMs: number;
  }> | null;
  readonly liveAuthority: "NONE";
  readonly productionMutationAllowed: false;
  readonly aiAuthority: "ZERO_AUTHORITY";
}

export type PersonalPaperRuntimeHaltReason =
  | "DASHBOARD_FAULTED"
  | "KILL_SWITCH_ACTIVE"
  | "AI_P0_OPEN"
  | "AI_P0_UNVERIFIABLE";

export interface PersonalPaperRuntimeProjection {
  readonly runtimeState: PersonalPaperRuntimeState;
  readonly schedulerRunning: boolean;
  readonly schedulerMode: PersonalPaperSchedulerMode;
  readonly pipelineStage: string;
  readonly transport: "ONLINE" | "OFFLINE";
  readonly killSwitchActive: boolean;
  readonly accountHalted: boolean;
  /**
   * Which fail-closed inputs asserted HALTED, when any did.
   *
   * `runtimeState` alone cannot be traced back to a cause, and `accountHalted` merges two
   * different ones (a FAULTED dashboard and an open/unverifiable AI P0), so a HALTED observation
   * in long-soak evidence could not be attributed. Present only while `runtimeState` is HALTED.
   */
  readonly runtimeHaltReasons?: readonly PersonalPaperRuntimeHaltReason[];
  readonly pendingWrites: number;
  readonly lastEventAt?: number;
  readonly updatedAt: number;
  readonly heartbeat?: PersonalPaperRuntimeHeartbeat;
  readonly supervisor?: PersonalPaperSupervisorProjection;
}

export interface PersonalPaperPortfolioProjection {
  readonly observedAt: string;
  readonly mode: "PAPER";
  readonly account: Readonly<{
    readonly available: true;
    readonly cash: number;
    readonly equity: number;
    readonly unrealizedPnl: number;
    readonly assetValue?: number;
    readonly realizedPnl?: number;
    readonly markPrice: number;
    readonly position: Readonly<{
      readonly market: string;
      readonly quantity: number;
      readonly averagePrice: number;
      readonly realizedPnl: number;
      readonly unrealizedPnl?: number;
    }>;
  }>;
  readonly openOrderCount: 0;
}

export interface PersonalPaperOrderProjection {
  readonly id: string;
  readonly market: string;
  readonly side: "BUY" | "SELL";
  readonly quantity: number;
  readonly price: number;
  readonly fee: number;
  readonly filledAt: string;
  readonly status: "FILLED";
  readonly fills: readonly Readonly<{
    readonly id: string;
    readonly quantity: number;
    readonly price: number;
    readonly filledAt: string;
  }>[];
}

/** Optional, server-sourced fields for the read-only PAPER account screens. */
export const MAX_PERSONAL_PAPER_CLOSED_TRADES = 200;
export const MAX_PERSONAL_PAPER_POSITIONS = 50;
export const MAX_PERSONAL_PAPER_STRATEGY_STATS = 100;
// Existing order history can contain 1,000 compact order/fill rows; 512 KiB bounds the whole
// response without rejecting that existing projection while leaving room for 200 closed trades.
export const MAX_PERSONAL_PAPER_OPERATIONS_RESPONSE_BYTES = 512 * 1024;

export interface PersonalPaperClosedTradeProjection {
  readonly id: string;
  /** Close time in epoch milliseconds. */
  readonly timestamp: number;
  readonly symbol: string;
  readonly strategy: string | null;
  readonly direction: "LONG";
  readonly entryPrice: number;
  readonly exitPrice: number;
  readonly quantity: number;
  readonly holdingTimeMs: number;
  /** Net realized P&L in KRW, after recorded fees. */
  readonly pnl: number;
  readonly fees: number;
  readonly status: "FILLED";
  readonly rMultiple?: number | null;
  readonly slippage?: number | null;
  readonly mae?: number | null;
  readonly mfe?: number | null;
  readonly exitEfficiency?: number | null;
  readonly ruleViolations?: readonly string[];
}

export interface PersonalPaperSpotPositionProjection {
  readonly symbol: string;
  readonly quantity: number;
  readonly averagePrice: number;
  readonly markPrice: number;
  readonly unrealizedPnl: number;
  /** Omitted when the canonical account state has no position-open timestamp. */
  readonly openedAt?: number;
}

export interface PersonalPaperRiskSummaryProjection {
  /** Time of the source Risk evaluation; values are not presented as newer than this. */
  readonly evaluatedAt: number;
  readonly exposure?: number;
  readonly availableCapital?: number;
  readonly currentDrawdown?: number;
  readonly maxDrawdown?: number;
  readonly dailyLoss?: number;
  readonly consecutiveLosses?: number;
}

export interface PersonalPaperStrategyStatsProjection {
  readonly strategyId: string;
  readonly closedTrades: number;
  readonly winRate: number;
  readonly netPnl: number;
  readonly maxDrawdown: number;
}

export interface PersonalPaperMarketProjection {
  readonly market: string;
  readonly price: number;
  readonly changeRate: number | null;
  readonly volume: number | null;
  readonly observedAt: string;
  readonly source: "UPBIT_PUBLIC_TICKER";
}

export interface PersonalPaperOperationsSnapshot {
  readonly schemaVersion: 1;
  readonly generatedAt: number;
  readonly mode: DashboardMode;
  readonly health: PersonalPaperOperationsHealth;
  readonly readyForPaperOperations: boolean;
  readonly dashboard: MobileDashboardResponse;
  readonly research: ResearchStatusProjection | null;
  readonly ai: AiReadOnlyProjection | null;
  readonly operations: PersonalPaperRuntimeProjection;
  readonly portfolio: PersonalPaperPortfolioProjection | null;
  readonly orders: readonly PersonalPaperOrderProjection[];
  readonly markets: readonly PersonalPaperMarketProjection[];
  /** Omitted unless complete server-owned closed-trade records are available. */
  readonly closedTrades?: readonly PersonalPaperClosedTradeProjection[];
  /** All currently open spot positions when a canonical PAPER loop is available. */
  readonly positions?: readonly PersonalPaperSpotPositionProjection[];
  /** Only fields already supplied by the canonical Risk source are present. */
  readonly riskSummary?: PersonalPaperRiskSummaryProjection;
  /** Omitted unless computed from server-owned closed-trade records. */
  readonly strategyStats?: readonly PersonalPaperStrategyStatsProjection[];
  /** Bounded, canonical PAPER learning evidence; observation only. */
  readonly paperLearning?: PaperLearningReadOnlySnapshot | null;
  readonly liveAuthority: "NONE";
  readonly productionMutationAllowed: false;
}

export interface PersonalPaperOperationsInput {
  readonly dashboard: MobileDashboardResponse;
  readonly research: ResearchStatusProjection | null;
  readonly ai?: AiReadOnlyProjection | null;
  readonly operations: PersonalPaperRuntimeProjection;
  readonly portfolio?: PersonalPaperPortfolioProjection | null;
  readonly orders?: readonly PersonalPaperOrderProjection[];
  readonly markets?: readonly PersonalPaperMarketProjection[];
  readonly closedTrades?: readonly PersonalPaperClosedTradeProjection[];
  readonly positions?: readonly PersonalPaperSpotPositionProjection[];
  readonly riskSummary?: PersonalPaperRiskSummaryProjection;
  readonly strategyStats?: readonly PersonalPaperStrategyStatsProjection[];
  readonly paperLearning?: PaperLearningReadOnlySnapshot | null;
}

const finite = (value: number, name: string): number => {
  if (!Number.isFinite(value)) throw new Error(`${name} must be finite`);
  return value;
};

const nonNegativeInteger = (value: number, name: string): number => {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} must be a non-negative safe integer`);
  return value;
};

const epochMilliseconds = (value: number, name: string): number => {
  if (!Number.isSafeInteger(value) || value < 0 || value > 8_640_000_000_000_000) throw new Error(`${name} must be a valid epoch millisecond value`);
  return value;
};

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

function validatePayloadSize(snapshot: PersonalPaperOperationsSnapshot): void {
  if (utf8ByteLength(JSON.stringify(snapshot)) > MAX_PERSONAL_PAPER_OPERATIONS_RESPONSE_BYTES) {
    throw new Error("personal PAPER operations response exceeds 512 KiB");
  }
}

const OPTIONAL_PAPER_PROJECTION_FIELDS = ["closedTrades", "positions", "riskSummary", "strategyStats"] as const;

function retainMostRecentOrders(orders: readonly PersonalPaperOrderProjection[], count: number): readonly PersonalPaperOrderProjection[] {
  if (count <= 0) return [];
  if (count >= orders.length) return orders;
  const indexed = orders.map((order, index) => ({ order, index, filledAt: Date.parse(order.filledAt) }));
  // The server keeps source recency order among equal timestamps (newest first).
  // For selection, put older source rows first so the newest tied rows are in the suffix.
  const retained = indexed
    .sort((left, right) => left.filledAt - right.filledAt || right.index - left.index)
    .slice(-count)
    // Restore the presentation order after choosing the retained rows.
    .sort((left, right) => left.filledAt - right.filledAt || left.index - right.index)
    .map(({ order }) => order);
  return retained;
}

function omitOptionalPaperProjections(snapshot: PersonalPaperOperationsSnapshot): PersonalPaperOperationsSnapshot {
  const compact = { ...snapshot } as unknown as Record<string, unknown>;
  for (const field of OPTIONAL_PAPER_PROJECTION_FIELDS) delete compact[field];
  return compact as unknown as PersonalPaperOperationsSnapshot;
}

/** Keep the read-only endpoint available when optional history grows over time. */
function fitPersonalPaperOperationsPayload(snapshot: PersonalPaperOperationsSnapshot): PersonalPaperOperationsSnapshot {
  if (utf8ByteLength(JSON.stringify(snapshot)) <= MAX_PERSONAL_PAPER_OPERATIONS_RESPONSE_BYTES) return snapshot;

  // Newly added projections are optional. Drop them before reducing the existing order history.
  const withoutOptionalProjections = omitOptionalPaperProjections(snapshot);
  if (utf8ByteLength(JSON.stringify(withoutOptionalProjections)) <= MAX_PERSONAL_PAPER_OPERATIONS_RESPONSE_BYTES) return withoutOptionalProjections;

  // Preserve the newest orders, removing the oldest only as far as needed to fit the response.
  let minimum = 0;
  let maximum = withoutOptionalProjections.orders.length;
  while (minimum < maximum) {
    const count = Math.ceil((minimum + maximum) / 2);
    const candidate = { ...withoutOptionalProjections, orders: retainMostRecentOrders(withoutOptionalProjections.orders, count) };
    if (utf8ByteLength(JSON.stringify(candidate)) <= MAX_PERSONAL_PAPER_OPERATIONS_RESPONSE_BYTES) minimum = count;
    else maximum = count - 1;
  }
  const fitted = { ...withoutOptionalProjections, orders: retainMostRecentOrders(withoutOptionalProjections.orders, minimum) };
  if (utf8ByteLength(JSON.stringify(fitted)) > MAX_PERSONAL_PAPER_OPERATIONS_RESPONSE_BYTES) {
    throw new Error("personal PAPER operations response exceeds 512 KiB after optional history was omitted");
  }
  return fitted;
}

function assertOnlyKeys<T>(value: T, allowedKeys: readonly string[], label: string): asserts value is T {
  if (value == null || typeof value !== "object" || Array.isArray(value) || Object.keys(value as object).some((key) => !allowedKeys.includes(key))) {
    throw new Error(`${label} contains an invalid object or unsupported field`);
  }
}

function validateDashboard(dashboard: MobileDashboardResponse): void {
  if (dashboard.apiVersion !== "1") throw new Error("unsupported dashboard apiVersion");
  finite(dashboard.generatedAt, "dashboard.generatedAt");
  if (dashboard.mode !== "PAPER" && dashboard.mode !== "STOPPED" && dashboard.mode !== "FAULTED") throw new Error("invalid dashboard mode");
  if (dashboard.overallHealth !== "HEALTHY" && dashboard.overallHealth !== "DEGRADED" && dashboard.overallHealth !== "DOWN") throw new Error("invalid dashboard health");
}

function validateFreshTimestamp(timestamp: number, now: number, maximumAgeMs: number, label: string): void {
  if (timestamp - now > maximumAgeMs) throw new Error(`${label} is from the future`);
  if (now - timestamp > maximumAgeMs) throw new Error(`${label} is stale`);
}

function validateResearch(research: ResearchStatusProjection | null): void {
  if (research == null) return;
  if (research.liveAuthority !== "NONE" || research.productionMutationAllowed !== false) throw new Error("research authority invariant violated");
  if (research.champion.authority !== "PAPER_ONLY" || research.challenger.authority !== "ZERO_AUTHORITY") throw new Error("research strategy authority invariant violated");
}

function validateAi(ai: AiReadOnlyProjection | null): void {
  if (ai == null) return;
  if (ai.liveAuthority !== "NONE" || ai.productionMutationAllowed !== false) throw new Error("AI authority invariant violated");
  if (ai.confidence < 0 || ai.confidence > 1 || !Number.isFinite(ai.confidence)) throw new Error("AI confidence must be between zero and one");
}

function validateOperations(operations: PersonalPaperRuntimeProjection): void {
  if (!["HALTED", "READY_OFFLINE", "READY", "RUNNING", "DEGRADED", "ERROR", "STOPPING", "STOPPED"].includes(operations.runtimeState)) throw new Error("invalid PAPER runtime state");
  if (!["OFF", "OBSERVE", "ACTIVE"].includes(operations.schedulerMode)) throw new Error("invalid PAPER scheduler mode");
  if (operations.transport !== "ONLINE" && operations.transport !== "OFFLINE") throw new Error("invalid PAPER transport state");
  nonNegativeInteger(operations.pendingWrites, "operations.pendingWrites");
  finite(operations.updatedAt, "operations.updatedAt");
  if (operations.lastEventAt != null) finite(operations.lastEventAt, "operations.lastEventAt");
  if (operations.heartbeat != null) {
    const heartbeat = operations.heartbeat;
    for (const [name, value] of [["startedAt", heartbeat.startedAt], ["lastHeartbeatAt", heartbeat.lastHeartbeatAt]] as const) finite(value, `operations.heartbeat.${name}`);
    for (const [name, value] of [["lastMarketEventAt", heartbeat.lastMarketEventAt], ["lastPaperDecisionAt", heartbeat.lastPaperDecisionAt], ["lastPaperOrderAt", heartbeat.lastPaperOrderAt], ["lastPaperFillAt", heartbeat.lastPaperFillAt]] as const) if (value != null) finite(value, `operations.heartbeat.${name}`);
    for (const [name, value] of [["eventCount", heartbeat.eventCount], ["decisionCount", heartbeat.decisionCount], ["paperOrderCount", heartbeat.paperOrderCount], ["paperFillCount", heartbeat.paperFillCount]] as const) nonNegativeInteger(value, `operations.heartbeat.${name}`);
    if (heartbeat.lastError != null && !heartbeat.lastError.trim()) throw new Error("operations.heartbeat.lastError must be non-empty when present");
    if (heartbeat.lastPaperDecisionOutcome != null && (typeof heartbeat.lastPaperDecisionOutcome !== "string" || !/^[A-Z]{3,12}:[A-Z0-9_.:+-]{1,100}$/.test(heartbeat.lastPaperDecisionOutcome))) throw new Error("operations.heartbeat.lastPaperDecisionOutcome must be a coded STATUS:REASON when present");
    if (heartbeat.lastHeartbeatAt < heartbeat.startedAt) throw new Error("operations.heartbeat clock regressed");
  }
  if (operations.supervisor != null) {
    const supervisor = operations.supervisor;
    if (supervisor.managed !== true || supervisor.status !== "RUNNING") throw new Error("invalid PAPER supervisor state");
    if (supervisor.liveAuthority !== "NONE" || supervisor.productionMutationAllowed !== false || supervisor.aiAuthority !== "ZERO_AUTHORITY") throw new Error("PAPER supervisor authority invariant violated");
    nonNegativeInteger(supervisor.restartAttempt, "operations.supervisor.restartAttempt");
    nonNegativeInteger(supervisor.restartCount, "operations.supervisor.restartCount");
    finite(supervisor.startedAt, "operations.supervisor.startedAt");
    if (supervisor.lastExit != null) {
      if (supervisor.lastExit.code != null && !Number.isSafeInteger(supervisor.lastExit.code)) throw new Error("invalid PAPER supervisor exit code");
      if (supervisor.lastExit.signal != null && !supervisor.lastExit.signal.trim()) throw new Error("invalid PAPER supervisor exit signal");
      finite(supervisor.lastExit.exitedAt, "operations.supervisor.lastExit.exitedAt");
      nonNegativeInteger(supervisor.lastExit.uptimeMs, "operations.supervisor.lastExit.uptimeMs");
    }
  }
}

function validateReadOnlyProjections(input: Pick<PersonalPaperOperationsSnapshot, "portfolio" | "orders" | "markets" | "closedTrades" | "positions" | "riskSummary" | "strategyStats">, generatedAt = Number.MAX_SAFE_INTEGER): void {
  if (input.portfolio != null) {
    const account = input.portfolio.account;
    if (input.portfolio.mode !== "PAPER" || account.available !== true || input.portfolio.openOrderCount !== 0 || !Number.isFinite(Date.parse(input.portfolio.observedAt))) throw new Error("invalid PAPER portfolio projection");
    for (const [name, value] of [["cash", account.cash], ["equity", account.equity], ["unrealizedPnl", account.unrealizedPnl], ["markPrice", account.markPrice], ["quantity", account.position.quantity], ["averagePrice", account.position.averagePrice], ["realizedPnl", account.position.realizedPnl]] as const) finite(value, `portfolio.${name}`);
    if (account.assetValue != null) finite(account.assetValue, "portfolio.assetValue");
    if (account.realizedPnl != null) finite(account.realizedPnl, "portfolio.realizedPnl");
    if (account.position.unrealizedPnl != null) finite(account.position.unrealizedPnl, "portfolio.position.unrealizedPnl");
    if (account.cash < 0 || account.equity < 0 || account.markPrice < 0 || account.position.quantity < 0 || account.position.averagePrice < 0 || (account.assetValue != null && account.assetValue < 0)) throw new Error("invalid PAPER portfolio balance");
    if (account.position.quantity > 0 && (!account.position.market.trim() || account.markPrice <= 0)) throw new Error("open PAPER position requires market and mark price");
    if (account.assetValue != null) {
      const tolerance = Math.max(1e-6, account.equity * 1e-9);
      if (Math.abs(account.cash + account.assetValue - account.equity) > tolerance) throw new Error("invalid PAPER portfolio totals");
    }
  }
  for (const order of input.orders) {
    if (!order.id.trim() || !order.market.trim() || !["BUY", "SELL"].includes(order.side) || order.status !== "FILLED" || !Number.isFinite(Date.parse(order.filledAt))) throw new Error("invalid PAPER order projection");
    if (!Number.isFinite(order.quantity) || order.quantity <= 0 || !Number.isFinite(order.price) || order.price <= 0 || !Number.isFinite(order.fee) || order.fee < 0) throw new Error("invalid PAPER order value");
    for (const fill of order.fills) if (!fill.id.trim() || !Number.isFinite(fill.quantity) || fill.quantity <= 0 || !Number.isFinite(fill.price) || fill.price <= 0 || !Number.isFinite(Date.parse(fill.filledAt))) throw new Error("invalid PAPER fill projection");
  }
  for (const market of input.markets) {
    if (!market.market.trim() || !Number.isFinite(market.price) || market.price <= 0 || !Number.isFinite(Date.parse(market.observedAt)) || market.source !== "UPBIT_PUBLIC_TICKER") throw new Error("invalid PAPER market projection");
    if (market.changeRate != null) finite(market.changeRate, "market.changeRate");
    if (market.volume != null && (!Number.isFinite(market.volume) || market.volume < 0)) throw new Error("invalid PAPER market volume");
  }
  if (input.closedTrades !== undefined) {
    if (!Array.isArray(input.closedTrades) || input.closedTrades.length > MAX_PERSONAL_PAPER_CLOSED_TRADES) throw new Error("invalid or oversized PAPER closed-trade history");
    const tradeIds = new Set<string>();
    for (const trade of input.closedTrades) {
      assertOnlyKeys(trade, ["id", "timestamp", "symbol", "strategy", "direction", "entryPrice", "exitPrice", "quantity", "holdingTimeMs", "pnl", "fees", "status", "rMultiple", "slippage", "mae", "mfe", "exitEfficiency", "ruleViolations"], "closedTrade");
      if (!trade.id.trim() || trade.id.length > 160 || tradeIds.has(trade.id) || !trade.symbol.trim() || trade.symbol.length > 80 || trade.status !== "FILLED" || trade.direction !== "LONG") throw new Error("invalid PAPER closed trade identity");
      tradeIds.add(trade.id);
      if (trade.strategy !== null && (!trade.strategy.trim() || trade.strategy.length > 120)) throw new Error("invalid PAPER closed-trade strategy");
      epochMilliseconds(trade.timestamp, "closedTrade.timestamp");
      if (trade.timestamp > generatedAt) throw new Error("PAPER closed trade cannot be newer than its snapshot");
      for (const [name, value] of [["entryPrice", trade.entryPrice], ["exitPrice", trade.exitPrice], ["quantity", trade.quantity], ["pnl", trade.pnl], ["fees", trade.fees]] as const) finite(value, `closedTrade.${name}`);
      if (trade.entryPrice <= 0 || trade.exitPrice <= 0 || trade.quantity <= 0 || trade.fees < 0) throw new Error("invalid PAPER closed-trade value");
      nonNegativeInteger(trade.holdingTimeMs, "closedTrade.holdingTimeMs");
      for (const [name, value] of [["rMultiple", trade.rMultiple], ["slippage", trade.slippage], ["mae", trade.mae], ["mfe", trade.mfe], ["exitEfficiency", trade.exitEfficiency]] as const) {
        if (value != null) finite(value, `closedTrade.${name}`);
      }
      if (trade.exitEfficiency != null && (trade.exitEfficiency < 0 || trade.exitEfficiency > 1)) throw new Error("closedTrade.exitEfficiency must be between zero and one");
      if (trade.ruleViolations !== undefined && (!Array.isArray(trade.ruleViolations) || trade.ruleViolations.length > 32 || trade.ruleViolations.some((item: unknown) => typeof item !== "string" || !/^[A-Z0-9_:-]{1,80}$/.test(item)))) throw new Error("invalid PAPER closed-trade rule violations");
    }
  }
  if (input.positions !== undefined) {
    if (!Array.isArray(input.positions) || input.positions.length > MAX_PERSONAL_PAPER_POSITIONS) throw new Error("invalid or oversized PAPER spot positions");
    const symbols = new Set<string>();
    for (const position of input.positions) {
      assertOnlyKeys(position, ["symbol", "quantity", "averagePrice", "markPrice", "unrealizedPnl", "openedAt"], "position");
      if (!/^[A-Z0-9._-]{1,80}$/.test(position.symbol) || symbols.has(position.symbol)) throw new Error("invalid PAPER spot position symbol");
      symbols.add(position.symbol);
      for (const [name, value] of [["quantity", position.quantity], ["averagePrice", position.averagePrice], ["markPrice", position.markPrice], ["unrealizedPnl", position.unrealizedPnl]] as const) finite(value, `position.${name}`);
      if (position.quantity <= 0 || position.averagePrice <= 0 || position.markPrice <= 0) throw new Error("invalid PAPER spot position value");
      if (position.openedAt !== undefined) {
        epochMilliseconds(position.openedAt, "position.openedAt");
        if (position.openedAt > generatedAt) throw new Error("PAPER position cannot open after its snapshot");
      }
    }
  }
  if (input.riskSummary !== undefined) {
    const summary = input.riskSummary;
    assertOnlyKeys(summary, ["evaluatedAt", "exposure", "availableCapital", "currentDrawdown", "maxDrawdown", "dailyLoss", "consecutiveLosses"], "riskSummary");
    epochMilliseconds(summary.evaluatedAt, "riskSummary.evaluatedAt");
    if (summary.evaluatedAt > generatedAt) throw new Error("PAPER Risk summary cannot be newer than its snapshot");
    const fields = [summary.exposure, summary.availableCapital, summary.currentDrawdown, summary.maxDrawdown, summary.dailyLoss, summary.consecutiveLosses];
    if (fields.every((value) => value === undefined)) throw new Error("empty PAPER Risk summary is not useful evidence");
    for (const [name, value] of [["exposure", summary.exposure], ["availableCapital", summary.availableCapital], ["currentDrawdown", summary.currentDrawdown], ["maxDrawdown", summary.maxDrawdown], ["dailyLoss", summary.dailyLoss]] as const) {
      if (value !== undefined) finite(value, `riskSummary.${name}`);
    }
    if (summary.exposure !== undefined && summary.exposure < 0) throw new Error("riskSummary.exposure must be non-negative");
    if (summary.availableCapital !== undefined && summary.availableCapital < 0) throw new Error("riskSummary.availableCapital must be non-negative");
    if (summary.currentDrawdown !== undefined && (summary.currentDrawdown < 0 || summary.currentDrawdown > 1)) throw new Error("riskSummary.currentDrawdown must be between zero and one");
    if (summary.maxDrawdown !== undefined && (summary.maxDrawdown < 0 || summary.maxDrawdown > 1)) throw new Error("riskSummary.maxDrawdown must be between zero and one");
    if (summary.dailyLoss !== undefined && summary.dailyLoss < 0) throw new Error("riskSummary.dailyLoss must be non-negative");
    if (summary.consecutiveLosses !== undefined) nonNegativeInteger(summary.consecutiveLosses, "riskSummary.consecutiveLosses");
    if (summary.currentDrawdown !== undefined && summary.maxDrawdown !== undefined && summary.currentDrawdown > summary.maxDrawdown) throw new Error("riskSummary.currentDrawdown exceeds maxDrawdown");
  }
  if (input.strategyStats !== undefined) {
    if (!Array.isArray(input.strategyStats) || input.strategyStats.length > MAX_PERSONAL_PAPER_STRATEGY_STATS) throw new Error("invalid or oversized PAPER strategy stats");
    const seen = new Set<string>();
    for (const stats of input.strategyStats) {
      assertOnlyKeys(stats, ["strategyId", "closedTrades", "winRate", "netPnl", "maxDrawdown"], "strategyStats");
      if (!stats.strategyId.trim() || stats.strategyId.length > 120 || seen.has(stats.strategyId)) throw new Error("invalid PAPER strategy stats identity");
      seen.add(stats.strategyId);
      nonNegativeInteger(stats.closedTrades, "strategyStats.closedTrades");
      for (const [name, value] of [["winRate", stats.winRate], ["netPnl", stats.netPnl], ["maxDrawdown", stats.maxDrawdown]] as const) finite(value, `strategyStats.${name}`);
      if (stats.winRate < 0 || stats.winRate > 1 || stats.maxDrawdown < 0 || stats.maxDrawdown > 1) throw new Error("invalid PAPER strategy stats ratio");
    }
  }
}

function deriveHealth(input: PersonalPaperOperationsInput): PersonalPaperOperationsHealth {
  if (
    input.dashboard.mode === "FAULTED" || input.dashboard.overallHealth === "DOWN" || input.dashboard.killSwitchActive ||
    input.operations.killSwitchActive || input.operations.accountHalted || input.operations.runtimeState === "HALTED" ||
    input.research?.health === "FAIL_CLOSED" || input.research?.recoveryStatus === "FAIL_CLOSED"
  ) return "FAIL_CLOSED";
  // Research is optional learning: while it is still gathering data (DEGRADED with no experiments yet) or its evidence is old (STALE) it
  // must not mark PAPER operations as unhealthy. Only a research FAIL_CLOSED, above, still does. Owner decision in chat 2026-10-06.
  if (
    input.dashboard.overallHealth === "DEGRADED" || !["READY", "RUNNING"].includes(input.operations.runtimeState) || input.operations.transport !== "ONLINE" ||
    input.operations.pendingWrites > 0
  ) return "DEGRADED";
  return "HEALTHY";
}

const cloneJsonProjection = <T>(value: T): T => {
  // Personal PAPER projections are JSON transport values. React Native Hermes versions used by
  // the Android app do not universally expose structuredClone, so keep this contract validator
  // portable instead of depending on a host global that exists in Node but may not exist on-device.
  return JSON.parse(JSON.stringify(value)) as T;
};

const deepFreeze = <T>(value: T): T => {
  if (value != null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
};

export function buildPersonalPaperOperationsSnapshot(input: PersonalPaperOperationsInput, generatedAt = Date.now()): PersonalPaperOperationsSnapshot {
  validateDashboard(input.dashboard);
  validateResearch(input.research);
  validateAi(input.ai ?? null);
  validateOperations(input.operations);
  if (input.paperLearning != null) {
    validatePaperLearningReadOnlySnapshot(input.paperLearning);
  }
  finite(generatedAt, "generatedAt");
  const health = deriveHealth(input);
  const readyForPaperOperations = health !== "FAIL_CLOSED" && input.dashboard.mode === "PAPER" && input.dashboard.tradingAllowed && !input.dashboard.killSwitchActive && !input.operations.killSwitchActive && !input.operations.accountHalted && (input.operations.runtimeState === "READY" || input.operations.runtimeState === "RUNNING" || input.operations.runtimeState === "READY_OFFLINE");
  const snapshot = {
    schemaVersion: 1 as const,
    generatedAt,
    mode: input.dashboard.mode,
    health,
    readyForPaperOperations,
    dashboard: input.dashboard,
    research: input.research,
    ai: input.ai ?? null,
    operations: input.operations,
    portfolio: input.portfolio ?? null,
    orders: input.orders ?? [],
    markets: input.markets ?? [],
    ...(input.closedTrades === undefined ? {} : { closedTrades: input.closedTrades }),
    ...(input.positions === undefined ? {} : { positions: input.positions }),
    ...(input.riskSummary === undefined ? {} : { riskSummary: input.riskSummary }),
    ...(input.strategyStats === undefined ? {} : { strategyStats: input.strategyStats }),
    paperLearning: input.paperLearning ?? null,
    liveAuthority: "NONE" as const,
    productionMutationAllowed: false as const
  };
  const normalized = cloneJsonProjection(snapshot);
  validateReadOnlyProjections(normalized, generatedAt);
  return deepFreeze(fitPersonalPaperOperationsPayload(normalized));
}

const DISPLAY_ONLY_COUNTERS = ["buySignalCount", "buyBlockedCount", "buyCountsSince", "windowDecisionCount", "windowOrderCount", "feedDisconnectCount", "feedStaleGapCount", "feedMaxGapMs", "feedCountsSince"] as const;
/**
 * The display-only counters are optional and untrusted: a malformed value is omitted (so the client falls back)
 * instead of rejecting the whole snapshot and hiding valid health, portfolio and operational state.
 */
function dropMalformedDisplayCounters(heartbeat: PersonalPaperRuntimeHeartbeat | undefined): void {
  if (heartbeat == null) return;
  const record = heartbeat as unknown as Record<string, unknown>;
  for (const name of DISPLAY_ONLY_COUNTERS) {
    const value = record[name];
    if (value !== undefined && !(typeof value === "number" && Number.isSafeInteger(value) && value >= 0)) delete record[name];
  }
  if (record.lastDecisionDetail !== undefined && !isValidDecisionDetail(record.lastDecisionDetail)) delete record.lastDecisionDetail;
  if (record.researchCollection !== undefined && !isValidResearchCollection(record.researchCollection)) delete record.researchCollection;
  if (record.researchCollectionState !== undefined && (record.researchCollection !== undefined || !["DISABLED", "INVALID", "UNAVAILABLE"].includes(record.researchCollectionState as string))) delete record.researchCollectionState;
  if (record.tradedMarkets !== undefined && !isValidMarketList(record.tradedMarkets)) delete record.tradedMarkets;
  if (record.lossLimit !== undefined && !isValidLossLimit(record.lossLimit)) delete record.lossLimit;
  if (record.lossLimit !== undefined) dropBadLossMarkers(record.lossLimit as Record<string, unknown>);
  if (record.todayRealized !== undefined && !isValidTodayRealized(record.todayRealized)) delete record.todayRealized;
  if (record.decisionTrace !== undefined && !isValidDecisionTrace(record.decisionTrace)) delete record.decisionTrace;
  if (record.futures !== undefined && !isValidFuturesSnapshot(record.futures)) delete record.futures;
  if (record.learningLoopVerdict !== undefined && !isValidLoopVerdict(record.learningLoopVerdict)) delete record.learningLoopVerdict;
  if (record.learningLoop !== undefined && !isValidLearningLoop(record.learningLoop)) delete record.learningLoop;
  if (record.orderBookStudy !== undefined && !isValidOrderBookStudy(record.orderBookStudy)) delete record.orderBookStudy;
  if (record.studySchedule !== undefined && !isValidStudySchedule(record.studySchedule)) delete record.studySchedule;
}

/** Display only. At most 16 rows; any unknown key, over-long text, non-integer or out-of-range time, non-boolean flag or bad result id makes the whole schedule unusable (the app then keeps its built-in list). */
const STUDY_RESULT_ID_BY_ROW: Readonly<Record<string, string>> = Object.freeze({ "호가": "ML_ORDERBOOK_60M_20261029", "호가2": "ML_ORDERBOOK_60M_20261111", "호가3": "ML_ORDERBOOK_60M_20261126" });
export function isValidStudySchedule(value: unknown): boolean {
  if (!Array.isArray(value) || value.length === 0 || value.length > 16) return false;
  const ids = new Set<string>();
  for (const row of value) {
    if (row == null || typeof row !== "object" || Array.isArray(row)) return false;
    const r = row as Record<string, unknown>;
    if (Object.keys(r).some((k) => !["id", "name", "verdictAtMs", "frozen", "resultStudyId"].includes(k))) return false;
    if (typeof r.id !== "string" || !/^[0-9A-Za-z가-힣~_-]{1,24}$/u.test(r.id) || ids.has(r.id)) return false;
    ids.add(r.id);
    if (typeof r.name !== "string" || r.name.length < 1 || r.name.length > 40 || /[\u0000-\u001f<>]/.test(r.name)) return false;
    if (typeof r.verdictAtMs !== "number" || !Number.isSafeInteger(r.verdictAtMs) || r.verdictAtMs < Date.UTC(2026, 0, 1) || r.verdictAtMs > Date.UTC(2031, 0, 1)) return false;
    if (typeof r.frozen !== "boolean") return false;
    // A row may only name the result of its own study: the pair must be the registered one (a row cannot show another study's result).
    if (r.resultStudyId !== undefined && (typeof r.resultStudyId !== "string" || !Object.prototype.hasOwnProperty.call(STUDY_RESULT_ID_BY_ROW, r.id) || STUDY_RESULT_ID_BY_ROW[r.id] !== r.resultStudyId)) return false;
  }
  return true;
}

/** Display only. Any unknown key, wrong version/study id/status, non-boolean or non-integer value makes the whole object unusable. */
function isValidOrderBookStudy(value: unknown): boolean {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some((k) => !["schemaVersion", "studyId", "status", "eligible", "discoveryPass", "resultFileMtimeMs"].includes(k))) return false;
  return v.schemaVersion === 1 && (v.studyId === "ML_ORDERBOOK_60M_20261029" || v.studyId === "ML_ORDERBOOK_60M_20261111" || v.studyId === "ML_ORDERBOOK_60M_20261126") && (v.status === "HOLDOUT_PASS" || v.status === "HOLDOUT_FAIL")
    && typeof v.eligible === "number" && Number.isSafeInteger(v.eligible) && v.eligible >= 0 && v.eligible <= 1_000_000
    && typeof v.discoveryPass === "boolean" && (v.resultFileMtimeMs === undefined || isTimeMs(v.resultFileMtimeMs));
}

const LOOP_VERDICTS = ["LOOP_VERIFIED", "PARTIAL", "BLOCKED", "FAILED", "UNKNOWN"];
const LOOP_WAITS = ["NONE", "NO_DEPLOYABLE_CANDIDATE", "EVALUATION_WINDOW", "UNKNOWN"];
/** Display only. Exactly the four published fields, the verdict and the wait from their fixed lists, the two codes as upper-case identifiers. */
export function isValidLoopVerdict(value: unknown): boolean {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const keys = Object.keys(v);
  if (keys.length !== 4 || keys.some((k) => !["verdict", "firstBrokenTransition", "firstBrokenCode", "cycleWaitingFor"].includes(k))) return false;
  const code = (x: unknown): boolean => typeof x === "string" && /^[A-Z][A-Z0-9_]{0,47}$/.test(x);
  return typeof v.verdict === "string" && LOOP_VERDICTS.includes(v.verdict) && typeof v.cycleWaitingFor === "string" && LOOP_WAITS.includes(v.cycleWaitingFor) && code(v.firstBrokenTransition) && code(v.firstBrokenCode);
}

const LEARNING_LOOP_COUNT_KEYS = ["experiments", "configurations", "discoveryPasses", "holdoutPasses", "paperPeriodsConsumed", "shadowSince", "shadowTrades", "shadowWins", "shadowGrossGainBp", "shadowGrossLossBp", "shadowFeeBp", "nullSince", "nullSeed", "nullBaseTrades", "nullHoldMarkets", "nullRandTrades", "nullRandWins", "nullRandSkipped"] as const;
const LEARNING_LOOP_SIGNED_KEYS = ["paperNetBp", "paperExcessBp", "nullBaseNetBp", "nullHoldNetBp", "nullRandNetBp"] as const;
/** Display only. Unknown keys, non-integers, out-of-range values and a part larger than its whole make the whole object unusable. */
function isValidLearningLoop(value: unknown): boolean {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const allowed = new Set<string>(["evaluatedAt", "overfitRatePercent", ...LEARNING_LOOP_COUNT_KEYS, ...LEARNING_LOOP_SIGNED_KEYS]);
  if (Object.keys(v).some((k) => !allowed.has(k)) || !isTimeMs(v.evaluatedAt)) return false;
  const int = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x);
  for (const k of LEARNING_LOOP_COUNT_KEYS) if (v[k] !== undefined && !(int(v[k]) && v[k] >= 0 && v[k] <= 1e15)) return false;
  for (const k of LEARNING_LOOP_SIGNED_KEYS) if (v[k] !== undefined && !(int(v[k]) && Math.abs(v[k]) <= 10_000_000)) return false;
  if (v.overfitRatePercent !== undefined && !(int(v.overfitRatePercent) && v.overfitRatePercent >= 0 && v.overfitRatePercent <= 100)) return false;
  const le = (a: unknown, b: unknown) => a === undefined || b === undefined || (a as number) <= (b as number);
  return le(v.discoveryPasses, v.configurations) && le(v.holdoutPasses, v.discoveryPasses) && le(v.shadowWins, v.shadowTrades) && le(v.nullRandWins, v.nullRandTrades);
}

function isValidDecisionTrace(value: unknown): boolean {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const buckets = (a: unknown): boolean => Array.isArray(a) && a.length === 288 && a.every((n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= 10_000_000);
  return isTimeMs(v.since) && v.bucketMs === 300_000 && buckets(v.decisions) && buckets(v.orders);
}

function isValidFuturesSnapshot(value: unknown): boolean {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const ratio = (n: unknown): boolean => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1;
  const price = (n: unknown): boolean => typeof n === "number" && Number.isFinite(n) && n > 0 && n <= 1_000_000_000;
  if (!Array.isArray(v.positions) || v.positions.length > 50 || !ratio(v.dayLossRatio) || !isCount(v.consecutiveLosses)) return false;
  return v.positions.every((p: unknown) => {
    if (p == null || typeof p !== "object" || Array.isArray(p)) return false;
    const q = p as Record<string, unknown>;
    return typeof q.symbol === "string" && /^[A-Z0-9_-]{2,20}$/.test(q.symbol) && (q.side === "LONG" || q.side === "SHORT") && price(q.quantity) && price(q.entryPrice) && price(q.markPrice)
      && typeof q.unrealizedPnl === "number" && Number.isFinite(q.unrealizedPnl) && Math.abs(q.unrealizedPnl) <= 1_000_000_000_000 && ratio(q.liquidationDistanceRatio);
  });
}

function isValidTodayRealized(value: unknown): boolean {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return typeof v.realizedPnlKrw === "number" && Number.isFinite(v.realizedPnlKrw) && Math.abs(v.realizedPnlKrw) <= 1_000_000_000_000 && isTimeMs(v.evaluatedAt);
}

function isValidLossLimit(value: unknown): boolean {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (v.consecutiveLossLimitEnabled === undefined || typeof v.consecutiveLossLimitEnabled === "boolean") && isCount(v.consecutiveLossCount) && isCount(v.maxConsecutiveLosses, 1) && isTimeMs(v.evaluatedAt);
}

/** The optional day markers are display-only extras: a bad or out-of-order one is dropped on its own and never hides the loss limit. */
function dropBadLossMarkers(value: Record<string, unknown>): void {
  const at = value.evaluatedAt as number;
  if (value.periodStartedAt !== undefined && (!isTimeMs(value.periodStartedAt) || (value.periodStartedAt as number) > at || at - (value.periodStartedAt as number) > 86_400_000)) delete value.periodStartedAt;
  if (value.limitReachedAt !== undefined && (!isTimeMs(value.limitReachedAt) || (value.limitReachedAt as number) > at || (value.periodStartedAt !== undefined && (value.limitReachedAt as number) < (value.periodStartedAt as number)))) delete value.limitReachedAt;
}

function isValidMarketList(value: unknown): boolean {
  return Array.isArray(value) && value.length >= 1 && value.length <= 5 && new Set(value).size === value.length
    && value.every((item) => typeof item === "string" && /^KRW-[A-Z0-9-]{1,16}$/.test(item));
}
const isCount = (value: unknown, min = 0): boolean => typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= 100_000_000;
function isValidResearchCollection(value: unknown): boolean {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return typeof v.market === "string" && /^KRW-[A-Z0-9-]{1,16}$/.test(v.market)
    && isCount(v.candleCount) && isCount(v.requiredCandles, 1)
    && (v.firstCloseMs === undefined || isTimeMs(v.firstCloseMs))
    && (v.lastCloseMs === undefined || isTimeMs(v.lastCloseMs))
    && isTimeMs(v.observedAt);
}

// Epoch milliseconds (about 1.8e12 today) are times, not counts: they must not be held to the 100,000,000 count limit, which rejected every real time
// and made the app show "집계 미수신". The upper bound is the largest time a JavaScript Date can hold.
const isTimeMs = (value: unknown): boolean => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;

const DECISION_CODE = /^[A-Z_]{2,16}$/;
const DECISION_REASON = /^[A-Za-z0-9_.:/=+-]{1,160}$/;
function isValidDecisionDetail(value: unknown): boolean {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return typeof v.action === "string" && DECISION_CODE.test(v.action)
    && typeof v.risk === "string" && DECISION_CODE.test(v.risk)
    && typeof v.score === "number" && Number.isFinite(v.score) && Math.abs(v.score) <= 1
    && typeof v.confidence === "number" && Number.isFinite(v.confidence) && v.confidence >= 0 && v.confidence <= 1
    && typeof v.hasPosition === "boolean"
    && (v.strategyAction === undefined || (typeof v.strategyAction === "string" && DECISION_CODE.test(v.strategyAction)))
    && (v.reason === undefined || (typeof v.reason === "string" && DECISION_REASON.test(v.reason)))
    && typeof v.observedAt === "number" && Number.isSafeInteger(v.observedAt) && v.observedAt >= 0;
}

export function validatePersonalPaperOperationsSnapshot(snapshot: PersonalPaperOperationsSnapshot, now = Date.now(), maximumAgeMs = 15_000): PersonalPaperOperationsSnapshot {
  if (snapshot.schemaVersion !== 1) throw new Error("unsupported personal PAPER operations schemaVersion");
  if (snapshot.liveAuthority !== "NONE" || snapshot.productionMutationAllowed !== false) throw new Error("personal PAPER operations authority invariant violated");
  finite(snapshot.generatedAt, "generatedAt");
  finite(now, "now");
  if (!Number.isFinite(maximumAgeMs) || maximumAgeMs < 0) throw new Error("maximumAgeMs must be non-negative");
  validateFreshTimestamp(snapshot.generatedAt, now, maximumAgeMs, "personal PAPER operations snapshot");
  validateDashboard(snapshot.dashboard);
  validateFreshTimestamp(snapshot.dashboard.generatedAt, now, maximumAgeMs, "personal PAPER dashboard");
  validateResearch(snapshot.research);
  validateAi(snapshot.ai);
  validateOperations(snapshot.operations);
  if (snapshot.paperLearning != null) {
    validatePaperLearningReadOnlySnapshot(snapshot.paperLearning);
  }
  validateReadOnlyProjections(snapshot, snapshot.generatedAt);
  const expectedHealth = deriveHealth(snapshot);
  if (snapshot.health !== expectedHealth) throw new Error("personal PAPER operations health mismatch");
  if (snapshot.mode !== snapshot.dashboard.mode) throw new Error("personal PAPER operations mode mismatch");
  let validated = cloneJsonProjection(snapshot);
  if (validated.riskSummary !== undefined && now - validated.riskSummary.evaluatedAt > maximumAgeMs) {
    // Risk is an optional point-in-time projection, not the snapshot heartbeat. Keep a fresh
    // dashboard usable while refusing to present an old Risk observation as current.
    const { riskSummary: _staleRiskSummary, ...withoutStaleRiskSummary } = validated;
    validated = withoutStaleRiskSummary;
  }
  validatePayloadSize(validated);
  dropMalformedDisplayCounters(validated.operations.heartbeat);
  return deepFreeze(validated);
}

export function dashboardHealthToOperationsHealth(health: DashboardHealth): PersonalPaperOperationsHealth {
  return health === "HEALTHY" ? "HEALTHY" : health === "DEGRADED" ? "DEGRADED" : "FAIL_CLOSED";
}
