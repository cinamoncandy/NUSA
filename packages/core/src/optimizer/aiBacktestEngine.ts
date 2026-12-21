import { StrategyRegistry, type GeneratedStrategy } from "./aiStrategyEngine";

export interface BacktestCandle {
  readonly timestamp: number;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly volume: number;
}

export interface BacktestDatasetIdentity { readonly version: string; readonly checksum: string; }
export interface BacktestConfig { readonly initialCash?: number; readonly feeRate?: number; readonly slippageBps?: number; }
export const BACKTEST_EXECUTION_MODEL = "NEXT_OBSERVATION_CLOSE_V1" as const;
export interface BacktestFill { readonly side: "BUY" | "SELL"; /** First executable observation close. */ readonly timestamp: number; readonly signalTimestamp: number; readonly dataThroughTimestamp: number; readonly quantity: number; readonly referencePrice: number; readonly price: number; readonly fee: number; }
export interface BacktestTrade { readonly entryTime: number; readonly exitTime: number; readonly quantity: number; readonly entryPrice: number; readonly exitPrice: number; readonly fees: number; readonly netPnl: number; readonly holdingTimeMs: number; }
export interface BacktestDecision { /** Backward-readable alias for signalTimestamp. */ readonly timestamp: number; readonly signalTimestamp: number; readonly signalPrice: number; readonly action: "ENTRY" | "EXIT" | "HOLD"; readonly outcome: "FILLED" | "REJECTED" | "NONE" | "UNFILLED"; readonly reason: string; readonly dataThroughTimestamp: number; readonly executionTimestamp?: number; readonly unfilledReason?: "NO_NEXT_OBSERVATION"; readonly triggerPrice?: number; }
export interface BacktestMetrics {
  readonly initialEquity: number;
  readonly finalEquity: number;
  readonly totalReturn: number;
  readonly winRate: number;
  readonly profitFactor: number | null;
  readonly sharpeRatio: number | null;
  readonly sortinoRatio: number | null;
  readonly cagr: number | null;
  readonly maxDrawdown: number;
  readonly tradeCount: number;
  readonly closedTradeCount: number;
  readonly feesPaid: number;
  readonly slippageCost: number;
}
export interface BacktestReport {
  readonly schemaVersion: 2;
  readonly executionModel: typeof BACKTEST_EXECUTION_MODEL;
  readonly reportId: string;
  readonly strategy: Readonly<{ strategyId: string; version: string }>;
  readonly dataset: BacktestDatasetIdentity;
  readonly config: Readonly<{ initialCash: number; feeRate: number; slippageBps: number }>;
  readonly decisions: readonly BacktestDecision[];
  readonly fills: readonly BacktestFill[];
  readonly trades: readonly BacktestTrade[];
  readonly equityCurve: readonly { timestamp: number; equity: number }[];
  readonly metrics: BacktestMetrics;
  readonly safety: Readonly<{ researchOnly: true; paperOnly: true; liveMutationAllowed: false; lookAheadSafe: true }>;
}

export interface BacktestRunInput {
  readonly candles: readonly BacktestCandle[];
  readonly dataset: BacktestDatasetIdentity;
  readonly strategy: GeneratedStrategy;
  readonly registry: StrategyRegistry;
  readonly config?: BacktestConfig;
}

export interface BacktestResultRepository { save(report: BacktestReport): void; load(reportId: string): BacktestReport | null; }

export class InMemoryBacktestResultRepository implements BacktestResultRepository {
  private readonly values = new Map<string, string>();
  save(report: BacktestReport): void { this.values.set(report.reportId, serializeBacktestReport(report)); }
  load(reportId: string): BacktestReport | null { const value = this.values.get(reportId); return value == null ? null : restoreBacktestReport(value); }
}

const freeze = <T>(value: T): Readonly<T> => Object.freeze(value);
const DATASET_CHECKSUM = /^[a-f0-9]{64}$/i;
const DEFAULT_INITIAL_CASH = 10_000_000;
const DEFAULT_FEE_RATE = 0.0005;
const DEFAULT_SLIPPAGE_BPS = 0;
const DAY_MS = 86_400_000;

interface MutableBacktestDecision {
  timestamp: number;
  signalTimestamp: number;
  signalPrice: number;
  action: BacktestDecision["action"];
  outcome: BacktestDecision["outcome"];
  reason: string;
  dataThroughTimestamp: number;
  executionTimestamp?: number;
  unfilledReason?: BacktestDecision["unfilledReason"];
  triggerPrice?: number;
}
interface PendingExecution { readonly decisionIndex: number; readonly side: "BUY" | "SELL"; readonly quantity: number; }

function assertFinite(value: number, name: string): void { if (!Number.isFinite(value)) throw new Error(`${name} must be finite`); }
function assertPositive(value: number, name: string): void { assertFinite(value, name); if (value <= 0) throw new Error(`${name} must be positive`); }
const FNV_OFFSET_BASIS = 2166136261;
const FNV_PRIME = 16777619;

/** One FNV-1a pass, seeded so that different lanes are independent computations rather than the same one repeated. */
function fnv1aLane(value: string, seed: number): number {
  let hash = (FNV_OFFSET_BASIS ^ seed) >>> 0;
  for (let index = 0; index < value.length; index += 1) { hash ^= value.charCodeAt(index); hash = Math.imul(hash, FNV_PRIME); }
  return hash >>> 0;
}

/**
 * A 64-hex-character digest built from eight independently seeded FNV-1a lanes.
 *
 * Not a cryptographic hash -- React Native has no built-in `node:crypto`, and this
 * check exists to catch accidental corruption of a Paper backtest report, not to
 * resist a determined attacker. What it must not do is CLAIM more strength than it
 * has. The previous implementation computed ONE 32-bit FNV-1a hash and repeated the
 * same 8 hex characters eight times to fill the 64-character field: every "lane" was
 * identical, so the field carried exactly 32 bits of real entropy behind what reads
 * as a 256-bit digest. Two payloads that collide under ordinary 32-bit FNV-1a --
 * expected within roughly 77,000 payloads by the birthday bound, not an attacker
 * scenario -- were therefore indistinguishable to restoreBacktestReport's integrity
 * check. Eight independently seeded lanes make each block a genuinely separate
 * computation instead of the same one tiled.
 */
export function stableDigest(value: string): string {
  let digest = "";
  for (let lane = 0; lane < 8; lane += 1) digest += fnv1aLane(value, lane * 0x9e3779b1).toString(16).padStart(8, "0");
  return digest;
}
function payloadOf(report: BacktestReport): string { const { integrityDigest: _ignored, ...payload } = report as BacktestReport & { integrityDigest?: string }; return JSON.stringify(payload); }
function validateBacktestReportTiming(report: BacktestReport): void {
  if (report.schemaVersion !== 2 || report.executionModel !== BACKTEST_EXECUTION_MODEL) throw new Error("BACKTEST_REPORT_EXECUTION_MODEL_UNSUPPORTED");
  if (!report.reportId.endsWith(`:${BACKTEST_EXECUTION_MODEL}`) || report.decisions.length !== report.equityCurve.length) throw new Error("BACKTEST_REPORT_EXECUTION_IDENTITY_INVALID");
  const decisionsBySignalTime = new Map<number, BacktestDecision>();
  const observationTimes = new Set<number>();
  for (let index = 0; index < report.equityCurve.length; index += 1) {
    const point = report.equityCurve[index]!;
    if (!Number.isSafeInteger(point.timestamp) || !Number.isFinite(point.equity) || (index > 0 && point.timestamp <= report.equityCurve[index - 1]!.timestamp)) throw new Error("BACKTEST_EQUITY_CURVE_INVALID");
    observationTimes.add(point.timestamp);
  }
  for (let index = 0; index < report.decisions.length; index += 1) {
    const decision = report.decisions[index]!;
    if (!Number.isSafeInteger(decision.timestamp) || decision.timestamp !== decision.signalTimestamp || decision.timestamp !== decision.dataThroughTimestamp || decision.timestamp !== report.equityCurve[index]!.timestamp || !Number.isFinite(decision.signalPrice) || decision.signalPrice <= 0) throw new Error("BACKTEST_DECISION_TIME_INVALID");
    if (!["ENTRY", "EXIT", "HOLD"].includes(decision.action) || !["FILLED", "REJECTED", "NONE", "UNFILLED"].includes(decision.outcome) || typeof decision.reason !== "string" || !decision.reason.trim()) throw new Error("BACKTEST_DECISION_INVALID");
    if (decision.triggerPrice != null && (!Number.isFinite(decision.triggerPrice) || decision.triggerPrice <= 0)) throw new Error("BACKTEST_TRIGGER_PRICE_INVALID");
    if (decisionsBySignalTime.has(decision.signalTimestamp)) throw new Error("BACKTEST_DECISION_DUPLICATE_SIGNAL_TIME");
    decisionsBySignalTime.set(decision.signalTimestamp, decision);
    if (decision.outcome === "FILLED") {
      if (!Number.isSafeInteger(decision.executionTimestamp) || decision.executionTimestamp! <= decision.dataThroughTimestamp || !observationTimes.has(decision.executionTimestamp!) || decision.unfilledReason != null) throw new Error("BACKTEST_FILLED_DECISION_TIME_INVALID");
    } else if (decision.outcome === "UNFILLED") {
      if (index !== report.decisions.length - 1 || (decision.action !== "ENTRY" && decision.action !== "EXIT") || decision.executionTimestamp != null || decision.unfilledReason !== "NO_NEXT_OBSERVATION") throw new Error("BACKTEST_UNFILLED_DECISION_INVALID");
    } else if (decision.executionTimestamp != null && (!Number.isSafeInteger(decision.executionTimestamp) || decision.executionTimestamp <= decision.dataThroughTimestamp)) {
      throw new Error("BACKTEST_REJECTED_EXECUTION_TIME_INVALID");
    }
    if (decision.action === "HOLD" && (decision.outcome === "FILLED" || decision.outcome === "UNFILLED")) throw new Error("BACKTEST_HOLD_OUTCOME_INVALID");
    if (decision.action === "HOLD" && decision.outcome !== "NONE") throw new Error("BACKTEST_HOLD_OUTCOME_INVALID");
    if (decision.outcome === "NONE" && decision.action !== "HOLD") throw new Error("BACKTEST_NONE_OUTCOME_INVALID");
  }
  const fillsBySignalTime = new Map<number, BacktestFill>();
  for (const fill of report.fills) {
    if (!["BUY", "SELL"].includes(fill.side) || !Number.isSafeInteger(fill.signalTimestamp) || !Number.isSafeInteger(fill.dataThroughTimestamp) || !Number.isSafeInteger(fill.timestamp) || fill.signalTimestamp !== fill.dataThroughTimestamp || fill.timestamp <= fill.dataThroughTimestamp || !observationTimes.has(fill.timestamp) || !Number.isFinite(fill.quantity) || fill.quantity <= 0 || !Number.isFinite(fill.referencePrice) || fill.referencePrice <= 0 || !Number.isFinite(fill.price) || fill.price <= 0 || !Number.isFinite(fill.fee) || fill.fee < 0) throw new Error("BACKTEST_FILL_TIME_INVALID");
    if (fillsBySignalTime.has(fill.signalTimestamp)) throw new Error("BACKTEST_FILL_DUPLICATE_SIGNAL_TIME");
    const decision = decisionsBySignalTime.get(fill.signalTimestamp);
    if (!decision || decision.outcome !== "FILLED" || decision.executionTimestamp !== fill.timestamp || (decision.action === "ENTRY" ? fill.side !== "BUY" : decision.action === "EXIT" ? fill.side !== "SELL" : true)) throw new Error("BACKTEST_FILL_DECISION_MISMATCH");
    fillsBySignalTime.set(fill.signalTimestamp, fill);
  }
  for (const decision of report.decisions) {
    if ((decision.outcome === "FILLED") !== fillsBySignalTime.has(decision.signalTimestamp)) throw new Error("BACKTEST_DECISION_FILL_MISMATCH");
  }
}
function validateDataset(dataset: BacktestDatasetIdentity): void {
  if (!dataset.version.trim()) throw new Error("dataset version is required");
  if (!DATASET_CHECKSUM.test(dataset.checksum)) throw new Error("dataset checksum must be SHA-256");
}
function validateCandles(candles: readonly BacktestCandle[]): void {
  if (candles.length < 2) throw new Error("backtest requires at least two candles");
  let previous = -Infinity;
  for (const candle of candles) {
    if (!Number.isSafeInteger(candle.timestamp) || candle.timestamp <= previous) throw new Error("candle timestamps must be strictly increasing");
    for (const [name, value] of [["open", candle.open], ["high", candle.high], ["low", candle.low], ["close", candle.close]] as const) assertPositive(value, `candle ${name}`);
    if (candle.low > candle.high || candle.open < candle.low || candle.open > candle.high || candle.close < candle.low || candle.close > candle.high) throw new Error("candle OHLC bounds are invalid");
    if (!Number.isFinite(candle.volume) || candle.volume < 0) throw new Error("candle volume must be non-negative");
    previous = candle.timestamp;
  }
}
function simpleAverage(closes: readonly number[], endIndex: number, period: number): number | null {
  if (endIndex + 1 < period) return null;
  let total = 0;
  for (let index = endIndex - period + 1; index <= endIndex; index += 1) total += closes[index]!;
  return total / period;
}
function rsi(closes: readonly number[], endIndex: number, period: number): number | null {
  if (endIndex < period) return null;
  let gains = 0; let losses = 0;
  for (let index = endIndex - period + 1; index <= endIndex; index += 1) { const change = closes[index]! - closes[index - 1]!; if (change > 0) gains += change; else losses -= change; }
  if (losses === 0) return 100;
  return 100 - (100 / (1 + gains / losses));
}
function entrySignal(strategy: GeneratedStrategy, candles: readonly BacktestCandle[], index: number): boolean {
  const closes = candles.slice(0, index + 1).map((candle) => candle.close);
  const rule = strategy.dsl.entry;
  if (rule.type === "PRICE_THRESHOLD") return candles[index]!.close > rule.price;
  if (rule.type === "RSI_THRESHOLD") { const current = rsi(closes, index, rule.period); return current != null && current < rule.threshold; }
  if (rule.type === "DONCHIAN_BREAKOUT") {
    // Breakout: the close is above the highest HIGH of the previous `period` bars (the current bar is excluded, so no look-ahead).
    if (index < rule.period) return false;
    let highest = -Infinity;
    for (let back = index - rule.period; back < index; back += 1) highest = Math.max(highest, candles[back]!.high);
    return candles[index]!.close > highest;
  }
  const currentFast = simpleAverage(closes, index, rule.fastPeriod); const currentSlow = simpleAverage(closes, index, rule.slowPeriod);
  const previousFast = simpleAverage(closes, index - 1, rule.fastPeriod); const previousSlow = simpleAverage(closes, index - 1, rule.slowPeriod);
  if (currentFast == null || currentSlow == null || previousFast == null || previousSlow == null) return false;
  return rule.direction === "ABOVE" ? previousFast <= previousSlow && currentFast > currentSlow : previousFast >= previousSlow && currentFast < currentSlow;
}
function exitSignal(strategy: GeneratedStrategy, position: { entryPrice: number; entryTime: number; highestHigh: number }, candle: BacktestCandle): { reason: string; triggerPrice: number } | null {
  const stop = strategy.dsl.exits.find((exit) => exit.type === "STOP_LOSS");
  const trailingStop = strategy.dsl.exits.find((exit) => exit.type === "TRAILING_STOP");
  const take = strategy.dsl.exits.find((exit) => exit.type === "TAKE_PROFIT");
  const timeout = strategy.dsl.exits.find((exit) => exit.type === "TIMEOUT");
  const downsideStops: Array<{ reason: "STOP_LOSS" | "TRAILING_STOP"; triggerPrice: number; priority: number }> = [];
  if (stop?.type === "STOP_LOSS") {
    const triggerPrice = position.entryPrice * (1 - stop.percent / 100);
    if (candle.low <= triggerPrice) downsideStops.push({ reason: "STOP_LOSS", triggerPrice, priority: 0 });
  }
  if (trailingStop?.type === "TRAILING_STOP") {
    // Use only the high-water mark from earlier completed candles. The current bar's high
    // must not move the threshold tested against its low; OHLC does not reveal their order.
    const triggerPrice = position.highestHigh * (1 - trailingStop.percent / 100);
    if (candle.low <= triggerPrice) downsideStops.push({ reason: "TRAILING_STOP", triggerPrice, priority: 1 });
  }
  if (downsideStops.length) {
    downsideStops.sort((left, right) => right.triggerPrice - left.triggerPrice || left.priority - right.priority);
    return { reason: downsideStops[0]!.reason, triggerPrice: downsideStops[0]!.triggerPrice };
  }
  if (take?.type === "TAKE_PROFIT" && candle.high >= position.entryPrice * (1 + take.percent / 100)) return { reason: "TAKE_PROFIT", triggerPrice: position.entryPrice * (1 + take.percent / 100) };
  if (timeout?.type === "TIMEOUT" && candle.timestamp - position.entryTime >= timeout.minutes * 60_000) return { reason: "TIMEOUT", triggerPrice: candle.close };
  return null;
}
function positionNotional(strategy: GeneratedStrategy, equity: number, feeRate: number, slippageBps: number): number {
  const requested = strategy.dsl.risk.positionSize.mode === "PERCENT_OF_EQUITY" ? equity * strategy.dsl.risk.positionSize.value / 100 : strategy.dsl.risk.positionSize.value;
  const stop = strategy.dsl.exits.find((exit) => exit.type === "STOP_LOSS");
  const riskCap = stop?.type === "STOP_LOSS" ? equity * strategy.dsl.risk.maxRiskPercent / 100 / (stop.percent / 100) : equity * strategy.dsl.risk.maxRiskPercent / 100;
  const friction = 1 + feeRate + slippageBps / 10_000;
  return Math.min(requested, strategy.dsl.risk.maxPositionNotional, riskCap, equity / friction);
}
function mean(values: readonly number[]): number { return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0; }
function deviation(values: readonly number[]): number { const average = mean(values); return Math.sqrt(mean(values.map((value) => (value - average) ** 2))); }
function calculateMetrics(initialEquity: number, equityCurve: readonly { timestamp: number; equity: number }[], trades: readonly BacktestTrade[], feesPaid: number, slippageCost: number): BacktestMetrics {
  const finalEquity = equityCurve.at(-1)!.equity;
  const returns = equityCurve.slice(1).map((point, index) => { const prior = equityCurve[index]!.equity; return prior === 0 ? 0 : point.equity / prior - 1; });
  const positive = trades.filter((trade) => trade.netPnl > 0).reduce((sum, trade) => sum + trade.netPnl, 0);
  const negative = trades.filter((trade) => trade.netPnl < 0).reduce((sum, trade) => sum - trade.netPnl, 0);
  const meanReturn = mean(returns); const standardDeviation = deviation(returns); const downside = returns.filter((value) => value < 0).map((value) => value ** 2);
  const averageDelta = mean(equityCurve.slice(1).map((point, index) => point.timestamp - equityCurve[index]!.timestamp));
  const periodsPerYear = averageDelta > 0 ? 365.25 * DAY_MS / averageDelta : 0;
  let peak = initialEquity; let maxDrawdown = 0;
  for (const point of equityCurve) { peak = Math.max(peak, point.equity); if (peak > 0) maxDrawdown = Math.max(maxDrawdown, (peak - point.equity) / peak); }
  const elapsedYears = (equityCurve.at(-1)!.timestamp - equityCurve[0]!.timestamp) / (365.25 * DAY_MS);
  const annualizedReturn = elapsedYears > 0 && finalEquity > 0 ? (finalEquity / initialEquity) ** (1 / elapsedYears) - 1 : null;
  return freeze({ initialEquity, finalEquity, totalReturn: finalEquity / initialEquity - 1, winRate: trades.length ? trades.filter((trade) => trade.netPnl > 0).length / trades.length : 0, profitFactor: negative > 0 ? positive / negative : null, sharpeRatio: standardDeviation > 0 && periodsPerYear > 0 ? meanReturn / standardDeviation * Math.sqrt(periodsPerYear) : null, sortinoRatio: downside.length && mean(downside.map(Math.sqrt)) > 0 && periodsPerYear > 0 ? meanReturn / mean(downside.map(Math.sqrt)) * Math.sqrt(periodsPerYear) : null, cagr: annualizedReturn != null && Number.isFinite(annualizedReturn) ? annualizedReturn : null, maxDrawdown, tradeCount: trades.length, closedTradeCount: trades.length, feesPaid, slippageCost });
}
function reportId(strategy: GeneratedStrategy, dataset: BacktestDatasetIdentity): string { return `backtest:${strategy.strategyId}:${strategy.version}:${dataset.version}:${BACKTEST_EXECUTION_MODEL}`; }

export function runDslBacktest(input: BacktestRunInput): BacktestReport {
  validateDataset(input.dataset); validateCandles(input.candles);
  const registered = input.registry.get(input.strategy.strategyId, input.strategy.version);
  if (!registered || registered.status !== "VALIDATED") throw new Error("STRATEGY_NOT_REGISTERED");
  if (registered.evidence.datasetVersion !== input.dataset.version || registered.evidence.datasetChecksum !== input.dataset.checksum) throw new Error("DATASET_PROVENANCE_MISMATCH");
  if (registered.paperOnly !== true || registered.productionMutationAllowed !== false || registered.executionAllowed !== false) throw new Error("PAPER_BOUNDARY_INVALID");
  const initialCash = input.config?.initialCash ?? DEFAULT_INITIAL_CASH; const feeRate = input.config?.feeRate ?? DEFAULT_FEE_RATE; const slippageBps = input.config?.slippageBps ?? DEFAULT_SLIPPAGE_BPS;
  assertPositive(initialCash, "initialCash"); if (!Number.isFinite(feeRate) || feeRate < 0) throw new Error("feeRate must be non-negative"); if (!Number.isFinite(slippageBps) || slippageBps < 0 || slippageBps >= 10_000) throw new Error("slippageBps is invalid");
  let cash = initialCash; let position: { quantity: number; entryPrice: number; entryTime: number; entryFee: number; highestHigh: number } | null = null; let feesPaid = 0; let slippageCost = 0;
  const fills: BacktestFill[] = []; const trades: BacktestTrade[] = []; const decisions: MutableBacktestDecision[] = []; const equityCurve: Array<{ timestamp: number; equity: number }> = [];
  let pendingExecution: PendingExecution | undefined;
  for (let index = 0; index < input.candles.length; index += 1) {
    const candle = input.candles[index]!;
    let openedAtThisClose = false;
    let closedAtThisClose = false;
    if (pendingExecution) {
      const decision = decisions[pendingExecution.decisionIndex];
      if (!decision) throw new Error("BACKTEST_PENDING_DECISION_MISSING");
      const referencePrice = candle.close;
      const price = pendingExecution.side === "BUY" ? referencePrice * (1 + slippageBps / 10_000) : referencePrice * (1 - slippageBps / 10_000);
      const fee = price * pendingExecution.quantity * feeRate;
      decision.executionTimestamp = candle.timestamp;
      delete decision.unfilledReason;
      if (pendingExecution.side === "BUY" && pendingExecution.quantity > 0 && price * pendingExecution.quantity + fee <= cash) {
        cash -= price * pendingExecution.quantity + fee; feesPaid += fee; slippageCost += Math.abs(referencePrice - price) * pendingExecution.quantity;
        position = { quantity: pendingExecution.quantity, entryPrice: price, entryTime: candle.timestamp, entryFee: fee, highestHigh: price };
        fills.push(freeze({ side: "BUY", timestamp: candle.timestamp, signalTimestamp: decision.signalTimestamp, dataThroughTimestamp: decision.dataThroughTimestamp, quantity: pendingExecution.quantity, referencePrice, price, fee }));
        decision.outcome = "FILLED"; openedAtThisClose = true;
      } else if (pendingExecution.side === "SELL" && position && pendingExecution.quantity > 0 && pendingExecution.quantity <= position.quantity) {
        const closedPosition = position;
        cash += price * pendingExecution.quantity - fee; feesPaid += fee; slippageCost += Math.abs(referencePrice - price) * pendingExecution.quantity;
        fills.push(freeze({ side: "SELL", timestamp: candle.timestamp, signalTimestamp: decision.signalTimestamp, dataThroughTimestamp: decision.dataThroughTimestamp, quantity: pendingExecution.quantity, referencePrice, price, fee }));
        trades.push(freeze({ entryTime: closedPosition.entryTime, exitTime: candle.timestamp, quantity: pendingExecution.quantity, entryPrice: closedPosition.entryPrice, exitPrice: price, fees: closedPosition.entryFee + fee, netPnl: (price - closedPosition.entryPrice) * pendingExecution.quantity - closedPosition.entryFee - fee, holdingTimeMs: candle.timestamp - closedPosition.entryTime }));
        position = null; decision.outcome = "FILLED"; closedAtThisClose = true;
      } else {
        decision.outcome = "REJECTED"; decision.reason = pendingExecution.side === "BUY" ? "RISK_OR_BALANCE_LIMIT" : "EXIT_POSITION_UNAVAILABLE";
      }
      pendingExecution = undefined;
    }
    const decisionBase = { timestamp: candle.timestamp, signalTimestamp: candle.timestamp, signalPrice: candle.close, dataThroughTimestamp: candle.timestamp };
    const queueExecution = (decision: MutableBacktestDecision, side: PendingExecution["side"], quantity: number): void => {
      decision.outcome = "UNFILLED";
      if (index + 1 < input.candles.length) pendingExecution = { decisionIndex: decisions.length - 1, side, quantity };
      else decision.unfilledReason = "NO_NEXT_OBSERVATION";
    };
    if (position) {
      if (openedAtThisClose) decisions.push({ ...decisionBase, action: "HOLD", outcome: "NONE", reason: "POSITION_OPENED_AT_CLOSE" });
      else {
        const exit = exitSignal(registered, position, candle);
        if (exit) { const decision: MutableBacktestDecision = { ...decisionBase, action: "EXIT", outcome: "UNFILLED", reason: exit.reason, triggerPrice: exit.triggerPrice }; decisions.push(decision); queueExecution(decision, "SELL", position.quantity); }
        else {
          position.highestHigh = Math.max(position.highestHigh, candle.high);
          decisions.push({ ...decisionBase, action: "HOLD", outcome: "NONE", reason: "NO_RULE_TRIGGERED" });
        }
      }
    } else if (closedAtThisClose) {
      decisions.push({ ...decisionBase, action: "HOLD", outcome: "NONE", reason: "POSITION_CLOSED_AT_CLOSE" });
    } else if (entrySignal(registered, input.candles, index)) {
      const requestedNotional = positionNotional(registered, cash, feeRate, slippageBps); const estimatedExecutionPrice = candle.close * (1 + slippageBps / 10_000); const quantity = requestedNotional / estimatedExecutionPrice;
      if (quantity > 0 && estimatedExecutionPrice * quantity + estimatedExecutionPrice * quantity * feeRate <= cash) { const decision: MutableBacktestDecision = { ...decisionBase, action: "ENTRY", outcome: "UNFILLED", reason: "DSL_ENTRY" }; decisions.push(decision); queueExecution(decision, "BUY", quantity); }
      else decisions.push({ ...decisionBase, action: "ENTRY", outcome: "REJECTED", reason: "RISK_OR_BALANCE_LIMIT" });
    } else decisions.push({ ...decisionBase, action: "HOLD", outcome: "NONE", reason: "NO_RULE_TRIGGERED" });
    equityCurve.push(freeze({ timestamp: candle.timestamp, equity: cash + (position ? position.quantity * candle.close : 0) }));
  }
  const metrics = calculateMetrics(initialCash, equityCurve, trades, feesPaid, slippageCost);
  return freeze({ schemaVersion: 2, executionModel: BACKTEST_EXECUTION_MODEL, reportId: reportId(registered, input.dataset), strategy: freeze({ strategyId: registered.strategyId, version: registered.version }), dataset: freeze({ ...input.dataset }), config: freeze({ initialCash, feeRate, slippageBps }), decisions: freeze(decisions.map((decision) => freeze(decision))), fills: freeze(fills), trades: freeze(trades), equityCurve: freeze(equityCurve), metrics, safety: freeze({ researchOnly: true, paperOnly: true, liveMutationAllowed: false, lookAheadSafe: true }) });
}

export function serializeBacktestReport(report: BacktestReport): string {
  validateBacktestReportTiming(report);
  const payload = payloadOf(report); return JSON.stringify({ ...report, integrityDigest: stableDigest(payload) });
}

export function restoreBacktestReport(serialized: string): BacktestReport {
  let parsed: unknown;
  try { parsed = JSON.parse(serialized); } catch { throw new Error("BACKTEST_REPORT_INVALID_JSON"); }
  if (!parsed || typeof parsed !== "object") throw new Error("BACKTEST_REPORT_INVALID");
  const record = parsed as BacktestReport & { integrityDigest?: string };
  if (record.schemaVersion !== 2 || typeof record.integrityDigest !== "string" || record.integrityDigest !== stableDigest(payloadOf(record))) throw new Error("BACKTEST_REPORT_INTEGRITY_FAILURE");
  if (record.executionModel !== BACKTEST_EXECUTION_MODEL) throw new Error("BACKTEST_REPORT_EXECUTION_MODEL_UNSUPPORTED");
  if (record.safety?.liveMutationAllowed !== false || record.safety?.lookAheadSafe !== true) throw new Error("BACKTEST_REPORT_SAFETY_FAILURE");
  validateBacktestReportTiming(record);
  const { integrityDigest, ...withoutDigest } = record;
  void integrityDigest;
  return freeze({ ...withoutDigest, decisions: freeze(record.decisions), fills: freeze(record.fills), trades: freeze(record.trades), equityCurve: freeze(record.equityCurve) });
}
