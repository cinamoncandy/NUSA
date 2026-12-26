import type { PersonalPaperOrderCommand } from "../../../packages/contracts/src/personalPaperOrderCommand";
import type { MobileDashboardApiInput } from "./mobileDashboardApi";
import {
  PaperTradingExecutionLoop,
  type PaperExecutionResult,
  type PaperExecutionTick,
  type PaperManualOrderContext
} from "./paperTradingExecutionLoop";
import type { CloudPaperRiskGate, CloudPaperRiskRequest } from "./cloudPaperCanonicalRiskGateway";
import { validatePaperCandidateExecutionBinding, type PaperCandidateExecutionBinding } from "./cioDecisionEngine";
import { buildPaperExecutionIntent, UPBIT_KRW_MINIMUM_ORDER_KRW, paperExecutionIntentCommandId, validatePaperExecutionIntent, type PaperExecutionIntent } from "./paperExecutionIntent";
import { PaperRuntimeExecutionCostEvidenceError, validatePaperObservedExecutionDepth, validatePaperObservedExecutionQuote } from "./paperRuntimeExecutionCostEvidence";
import { buildPaperOrderBookExecutionReceipt } from "./paperOrderBookExecution";
import { automaticPaperConfidenceAllowsAction } from "./automaticPaperExecutionPolicy";
import { PaperTradePermissionMemory, refusePaperTradePermission, type PaperTradePermissionAuthority, type PaperTradePermissionQuery } from "./paperTradePermissionGuard";
import type { CommissioningOrderPort, CommissioningOrderRequest, CommissioningStamp } from "./commissioningAuthority";
import type { CommissioningAccount } from "./commissioningAccount";
import type { PortfolioPlan } from "./portfolioOrchestrator";
import { NO_PAPER_TRADE_PERMISSION_AUTHORITY } from "./paperTradePermissionGuard";

export interface CloudPaperExecutionBoundaryOptions {
  readonly loop: PaperTradingExecutionLoop;
  readonly riskGate: CloudPaperRiskGate;
  readonly readP0State: () => Readonly<{ openP0: boolean }>;
  /**
   * Canonical TradePermission source (#3108). Required: a strategy order, new or continued, reaches the simulator only
   * with an unexpired PERMIT bound to its intent. Use NO_PAPER_TRADE_PERMISSION_AUTHORITY when no producer exists.
   */
  readonly tradePermissionAuthority: PaperTradePermissionAuthority;
  readonly maximumMarketAgeMs?: number;
  /**
   * CP2 commissioning permit. Omitted (production today): nothing below changes. When present, the commissioning authority is asked ONLY when the
   * statistical authority answered exactly PAPER_TRADE_PERMISSION_ABSENT; it can only add refusals and never produces a PERMIT.
   */
  readonly commissioning?: CommissioningBoundaryOptions;
}

export interface CommissioningBoundaryOptions {
  readonly port: CommissioningOrderPort;
  /**
   * Strategy-account boundary only: opens (once, lazily) the separate commissioning account and returns it, or undefined while no valid grant
   * exists. A boundary built for the commissioning account itself has none and never delegates.
   */
  readonly openAccount?: () => CommissioningAccount | undefined;
  /**
   * CP4b C1/C2: the commissioning PortfolioPlan source, called only after a valid grant opened the account. It sizes the order from the COMMISSIONING
   * account's own equity and cash and the grant's cap, so a loss in the strategy account can neither block nor resize a commissioning order. Returns
   * undefined for "no plan, no order". Never consulted by the strategy path and never given strategy-account state.
   */
  readonly planFor?: (tick: PaperExecutionTick, decision: PaperExecutionTick["decisions"][number]) => PortfolioPlan | undefined;
}

interface CommissioningOrderShape { readonly side: "BUY" | "SELL"; readonly quantity: number; readonly price: number }
interface PermitDecision { readonly refusal: string | null; readonly stamp?: CommissioningStamp }

/** The only statistical answer after which the commissioning authority may be asked. Everything else is final. */
const COMMISSIONING_ASKED_ON = "PAPER_TRADE_PERMISSION_ABSENT";

export type PaperManualOrderAllocationContext = PaperManualOrderContext & { readonly investmentPercent?: number };

type PaperCandidateDecisionWithOftEvidence = NonNullable<PaperExecutionTick["decisions"][number]["paperCandidateStrategyDecision"]> &
  Pick<PaperExecutionIntent, "surgePullbackSignalEvidence" | "surgePullbackEntryEvidence">;

function surgePullbackExecutionFailure(input: {
  readonly binding: PaperCandidateExecutionBinding;
  readonly market: string;
  readonly now: number;
  readonly quote: PaperExecutionTick["observedQuote"];
  readonly side: "BUY" | "SELL";
  readonly quantity: number;
  readonly signalObservedAt?: number;
}): string | null {
  const strategy = input.binding.candidateStrategy;
  if (strategy?.familyId !== "surge-pullback-buy") return null;
  const maxSpreadBps = strategy.parameters.maxSpreadBps;
  const maxSlippageBps = strategy.parameters.maxSlippageBps;
  if (typeof maxSpreadBps !== "number" || !Number.isFinite(maxSpreadBps) || maxSpreadBps <= 0 ||
      typeof maxSlippageBps !== "number" || !Number.isFinite(maxSlippageBps) || maxSlippageBps <= 0) {
    return "PAPER_SURGE_PULLBACK_EXECUTION_LIMITS_INVALID";
  }
  if (input.quote == null) return "PAPER_SURGE_PULLBACK_ORDERBOOK_REQUIRED";
  let quote;
  try {
    quote = validatePaperObservedExecutionQuote(input.quote, input.market, input.now);
    validatePaperObservedExecutionDepth(quote, input.market, input.now);
    if (input.signalObservedAt !== undefined &&
        (!Number.isSafeInteger(input.signalObservedAt) || quote.observedAt <= input.signalObservedAt)) {
      return "PAPER_SURGE_PULLBACK_QUOTE_NOT_AFTER_SIGNAL";
    }
  } catch (error) {
    return error instanceof PaperRuntimeExecutionCostEvidenceError ? error.code : "PAPER_SURGE_PULLBACK_ORDERBOOK_INVALID";
  }
  const mid = (quote.askPrice + quote.bidPrice) / 2;
  const spreadBps = (quote.askPrice - quote.bidPrice) / mid * 10_000;
  if (!Number.isFinite(spreadBps) || spreadBps > maxSpreadBps) return "PAPER_SURGE_PULLBACK_SPREAD_LIMIT";
  let depthExecution;
  try {
    depthExecution = buildPaperOrderBookExecutionReceipt({ quote, side: input.side, requestedQuantity: input.quantity, filledAt: input.now });
  } catch {
    return "PAPER_SURGE_PULLBACK_LIQUIDITY_UNAVAILABLE";
  }
  if (depthExecution.liquidityLimited || depthExecution.filledQuantity + 1e-8 < input.quantity) {
    return "PAPER_SURGE_PULLBACK_LIQUIDITY_INSUFFICIENT";
  }
  const referencePrice = input.side === "BUY" ? quote.askPrice : quote.bidPrice;
  const adverseMove = input.side === "BUY" ? depthExecution.vwapPrice - referencePrice : referencePrice - depthExecution.vwapPrice;
  const slippageBps = Math.max(0, adverseMove / referencePrice * 10_000);
  if (!Number.isFinite(slippageBps) || slippageBps > maxSlippageBps) return "PAPER_SURGE_PULLBACK_SLIPPAGE_LIMIT";
  return null;
}

const normalizedHealth = (value: MobileDashboardApiInput["overallHealth"]): CloudPaperRiskRequest["overallHealth"] => value === "HEALTHY" ? "HEALTHY" : "DEGRADED";

/**
 * The only production Cloud PAPER mutation boundary.
 * The underlying execution loop keeps its existing deterministic simulator semantics, but its
 * mutation methods are never invoked here until the canonical risk adapter returns ALLOW.
 */
export class CloudPaperExecutionBoundary {
  private readonly maximumMarketAgeMs: number;
  private readonly permitMemory = new PaperTradePermissionMemory();
  private commissioning: CommissioningBoundaryOptions | undefined;

  public constructor(private readonly options: CloudPaperExecutionBoundaryOptions) {
    this.maximumMarketAgeMs = options.maximumMarketAgeMs ?? 30_000;
    if (!Number.isSafeInteger(this.maximumMarketAgeMs) || this.maximumMarketAgeMs < 1_000) throw new Error("cloud PAPER maximum market age is invalid");
    this.commissioning = options.commissioning;
  }

  /** CP2: switches the commissioning second check on, once, after construction (the construction call itself stays exactly as qualified). */
  public enableCommissioning(commissioning: CommissioningBoundaryOptions): void {
    if (this.commissioning != null) throw new Error("commissioning is already configured");
    this.commissioning = commissioning;
  }

  public submitManualOrder(approvedBy: string, command: PersonalPaperOrderCommand, context: PaperManualOrderAllocationContext): PaperExecutionResult {
    const state = this.options.loop.snapshot();
    if (!command.idempotencyKey.trim() || command.authority !== "PAPER_ONLY" || command.productionMutationAllowed !== false || !command.market.trim() || !Number.isFinite(command.quantity) || command.quantity <= 0) {
      return this.options.loop.submitManualOrder(command, context);
    }

    // Preserve the simulator's existing duplicate/conflict semantics without claiming a second
    // canonical idempotency record for a command the PAPER account has already resolved.
    if (state.orders.some((order) => order.idempotencyKey === command.idempotencyKey) || state.processedIdempotencyKeys.includes(command.idempotencyKey)) {
      return this.options.loop.submitManualOrder(command, context);
    }

    if (command.orderType === "LIMIT") {
      const limit = command.limitPrice;
      if (!Number.isFinite(limit) || (limit ?? 0) <= 0) return this.options.loop.submitManualOrder(command, context);
    }

    if (command.side === "BUY") {
      const investmentPercent = context.investmentPercent ?? 100;
      if (!Number.isFinite(investmentPercent) || investmentPercent < 0 || investmentPercent > 100) return this.blocked("INVALID_INVESTMENT_ALLOCATION");
      if (command.market.trim().toUpperCase().startsWith("KRW-") && command.quantity * context.marketPrice < UPBIT_KRW_MINIMUM_ORDER_KRW) return this.rejected("PAPER_ORDER_BELOW_EXCHANGE_MINIMUM");
      // Conservative 0.1% fee buffer keeps the protected cash envelope intact even though the
      // simulator's production fee is currently lower. SELL/exit paths are intentionally unaffected.
      const requiredCash = command.quantity * context.marketPrice * 1.001;
      const investableCash = state.cash * (investmentPercent / 100);
      if (!Number.isFinite(requiredCash) || requiredCash > investableCash + 1e-8) return this.blocked("PAPER_INVESTMENT_ALLOCATION_EXCEEDED");
    }

    const openP0 = this.readOpenP0();
    if (openP0 !== false) return this.blocked(openP0 === true ? "OPEN_P0_ALERT" : "P0_STATE_UNVERIFIABLE");
    const risk = this.options.riskGate.evaluate({
      path: "MANUAL",
      commandId: command.idempotencyKey,
      signalId: command.idempotencyKey,
      clientOrderId: command.idempotencyKey,
      strategyId: "MANUAL",
      market: command.market.trim().toUpperCase(),
      side: command.side,
      quantity: command.quantity,
      price: context.marketPrice,
      now: context.now,
      observedAt: context.observedAt,
      maximumMarketAgeMs: this.maximumMarketAgeMs,
      killSwitchActive: context.killSwitchActive,
      openP0,
      overallHealth: normalizedHealth(context.overallHealth),
      state,
      approvedBy
    });
    if (risk.status !== "ALLOW") return this.riskResult(risk.status, risk.reasonCodes);
    const execution = command.orderType === "LIMIT"
      ? this.options.loop.openLimitOrder(command, context)
      : this.options.loop.submitManualOrder(command, context);
    return this.withRisk(execution, risk);
  }


  public fillWorkingOrder(approvedBy: string, orderId: string, fillQuantity: number, context: PaperManualOrderAllocationContext, fillEventId?: string): PaperExecutionResult {
    const working = (this.options.loop.snapshot().workingOrders ?? []).find((order) => order.id === orderId);
    if (working == null) return this.options.loop.fillWorkingOrder(orderId, fillQuantity, context, fillEventId);
    if (working.executionIntent != null || working.candidateProvenance != null) return this.rejected("PAPER_STRATEGY_WORKING_ORDER_AUTOMATIC_ONLY");
    const openP0 = this.readOpenP0();
    if (openP0 !== false) return this.blocked(openP0 === true ? "OPEN_P0_ALERT" : "P0_STATE_UNVERIFIABLE");
    const risk = this.options.riskGate.evaluate({
      path: "MANUAL", commandId: fillEventId?.trim() || `fill:${orderId}:${working.lifecycle.transitionSequence}`,
      signalId: working.idempotencyKey, clientOrderId: working.id, strategyId: "MANUAL",
      market: working.market, side: working.side, quantity: Math.min(fillQuantity, working.lifecycle.remainingQuantity),
      price: context.marketPrice, now: context.now, observedAt: context.observedAt, maximumMarketAgeMs: this.maximumMarketAgeMs,
      killSwitchActive: context.killSwitchActive, openP0, overallHealth: normalizedHealth(context.overallHealth),
      state: this.options.loop.snapshot(), approvedBy
    });
    if (risk.status !== "ALLOW") return this.riskResult(risk.status, risk.reasonCodes);
    return this.withRisk(this.options.loop.fillWorkingOrder(orderId, fillQuantity, context, fillEventId), risk);
  }

  public cancelWorkingOrder(approvedBy: string, orderId: string, context: PaperManualOrderAllocationContext): PaperExecutionResult {
    const working = (this.options.loop.snapshot().workingOrders ?? []).find((order) => order.id === orderId);
    if (working == null) return this.options.loop.cancelWorkingOrder(orderId, context.now);
    const openP0 = this.readOpenP0();
    if (openP0 !== false) return this.blocked(openP0 === true ? "OPEN_P0_ALERT" : "P0_STATE_UNVERIFIABLE");
    const risk = this.options.riskGate.evaluate({
      path: "MANUAL", commandId: `cancel:${orderId}:${working.lifecycle.transitionSequence}`,
      signalId: working.idempotencyKey, clientOrderId: working.id, strategyId: "MANUAL",
      market: working.market, side: working.side, quantity: working.lifecycle.remainingQuantity,
      price: context.marketPrice, now: context.now, observedAt: context.observedAt, maximumMarketAgeMs: this.maximumMarketAgeMs,
      killSwitchActive: context.killSwitchActive, openP0, overallHealth: normalizedHealth(context.overallHealth),
      state: this.options.loop.snapshot(), approvedBy
    });
    if (risk.status !== "ALLOW") return this.riskResult(risk.status, risk.reasonCodes);
    return this.withRisk(this.options.loop.cancelWorkingOrder(orderId, context.now), risk);
  }

  public processTick(tick: PaperExecutionTick & { readonly investmentPercent?: number }): PaperExecutionResult {
    if (this.commissioning?.openAccount != null) {
      const owner = this.routeToCommissioningAccount(tick);
      if (owner != null) {
        const own = this.commissioningTick(tick);
        return own == null ? this.blocked("COMMISSIONING_PLAN_UNAVAILABLE") : this.innerBoundary(owner).processTick(own);
      }
    }
    const stateBeforeDecision = this.options.loop.snapshot();
    const strategyWorkingOrders = (stateBeforeDecision.workingOrders ?? []).filter((order) => order.market === tick.market.trim().toUpperCase() && order.executionIntent != null);
    if (strategyWorkingOrders.length > 1) return this.blocked("PAPER_STRATEGY_WORKING_ORDER_AMBIGUOUS");
    if (strategyWorkingOrders.length === 1) {
      const working = strategyWorkingOrders[0]!;
      let intent;
      try { intent = validatePaperExecutionIntent(working.executionIntent!); }
      catch { return this.blocked("PAPER_STRATEGY_WORKING_INTENT_INVALID"); }
      if (working.candidateProvenance == null) return this.blocked("PAPER_STRATEGY_WORKING_PROVENANCE_REQUIRED");
      let binding;
      try { binding = validatePaperCandidateExecutionBinding(working.candidateProvenance.binding, working.candidateProvenance.decisionAt); }
      catch { return this.blocked("PAPER_STRATEGY_WORKING_PROVENANCE_INVALID"); }
      if (working.idempotencyKey !== paperExecutionIntentCommandId(intent) ||
          working.requestFingerprint !== intent.intentFingerprintSha256 ||
          working.requestedQuantity !== intent.quantity ||
          working.side !== intent.side ||
          working.candidateProvenance.decisionAt !== intent.decisionDecidedAt ||
          binding.candidateId !== intent.candidateId ||
          binding.bindingFingerprintSha256 !== intent.candidateBindingFingerprintSha256) {
        return this.blocked("PAPER_STRATEGY_WORKING_IDENTITY_MISMATCH");
      }
      // A challenger replacement revokes the earlier binding, but its open working order would keep
      // filling inside the new binding's realized window (and block the new challenger, since only
      // one strategy working order may exist per market). When the current decisions for this market
      // are bound to a different candidate binding, the order belongs to a superseded strategy
      // version: cancel it (risk-reducing, no new exposure) instead of continuing it.
      const currentBindings = tick.decisions
        .filter((decision) => decision.symbol === working.market && decision.paperCandidateBinding != null)
        .map((decision) => decision.paperCandidateBinding!.bindingFingerprintSha256);
      if (currentBindings.length > 0 && !currentBindings.includes(binding.bindingFingerprintSha256)) {
        return this.options.loop.cancelWorkingOrder(working.id, tick.now);
      }
      // A BUY restored from before the exchange-minimum rule cannot be sent to the exchange: cancel it
      // (risk-reducing, no new exposure) rather than filling a sub-minimum order.
      if (intent.side === "BUY" && intent.market.startsWith("KRW-") && intent.allocationCapital < UPBIT_KRW_MINIMUM_ORDER_KRW) {
        return this.options.loop.cancelWorkingOrder(working.id, tick.now);
      }
      const openP0 = this.readOpenP0();
      if (openP0 !== false) return this.blocked(openP0 === true ? "OPEN_P0_ALERT" : "P0_STATE_UNVERIFIABLE");
      const lastOrderBookObservedAt = working.lastOrderBookObservedAt ?? 0;
      if (lastOrderBookObservedAt > 0) {
        if (tick.observedQuote?.depth == null || tick.observedQuote.depthFingerprintSha256 == null) {
          return Object.freeze({ status: "WAIT", reason: "PAPER_STRATEGY_WORKING_WAITING_FOR_DEPTH", orders: Object.freeze([]), fills: Object.freeze([]), state: stateBeforeDecision });
        }
        if (tick.observedQuote.observedAt <= lastOrderBookObservedAt) {
          return Object.freeze({ status: "WAIT", reason: "PAPER_STRATEGY_WORKING_WAITING_FOR_NEW_DEPTH", orders: Object.freeze([]), fills: Object.freeze([]), state: stateBeforeDecision });
        }
      }
      const quoteFailure = this.executionQuoteFailure(tick);
      if (quoteFailure != null) return quoteFailure;
      const candidateExecutionFailure = surgePullbackExecutionFailure({
        binding,
        market: working.market,
        now: tick.now,
        quote: tick.observedQuote,
        side: working.side,
        quantity: working.lifecycle.remainingQuantity,
      });
      if (candidateExecutionFailure != null) return this.blocked(candidateExecutionFailure);
      const continuationQuery = { decisionId: paperExecutionIntentCommandId(intent), strategyId: intent.candidateId, market: intent.market };
      const continuationOrder = { side: working.side, quantity: working.lifecycle.remainingQuantity, price: tick.price };
      const continuationPermitRefusal = refusePaperTradePermission(this.options.tradePermissionAuthority, continuationQuery, tick.now, this.permitMemory);
      const continuationPermit = this.commissioningSecondCheck(continuationPermitRefusal, continuationQuery, continuationOrder, tick, "PENDING", false, binding.candidateStrategy?.specificationHash);
      if (continuationPermit.refusal != null) return this.blocked(continuationPermit.refusal);
      const continuationCommandId = `${working.idempotencyKey}:continue:${working.lifecycle.transitionSequence + 1}`;
      const risk = this.options.riskGate.evaluate({
        path: "STRATEGY",
        commandId: continuationCommandId,
        signalId: working.idempotencyKey,
        clientOrderId: working.id,
        strategyId: intent.candidateId,
        market: working.market,
        side: working.side,
        quantity: working.lifecycle.remainingQuantity,
        price: tick.price,
        now: tick.now,
        observedAt: tick.observedAt,
        maximumMarketAgeMs: this.maximumMarketAgeMs,
        killSwitchActive: tick.killSwitchActive,
        openP0,
        overallHealth: normalizedHealth(tick.overallHealth),
        state: stateBeforeDecision,
        payloadFingerprintSha256: intent.intentFingerprintSha256
      });
      if (risk.status !== "ALLOW") return this.riskResult(risk.status, risk.reasonCodes);
      // Check again immediately before the simulator: the permit must still hold after the risk gate ran (no gap between lookup and use).
      const continuationRecheckRefusal = refusePaperTradePermission(this.options.tradePermissionAuthority, continuationQuery, tick.now, this.permitMemory);
      const continuationRecheck = this.commissioningSecondCheck(continuationRecheckRefusal, continuationQuery, continuationOrder, tick, risk.status, false, binding.candidateStrategy?.specificationHash);
      if (continuationRecheck.refusal != null) return this.blocked(continuationRecheck.refusal);
      return this.stamped(this.withRisk(this.options.loop.advanceStrategyWorkingOrder(working.id, tick), risk), continuationRecheck.stamp);
    }

    const actionable = tick.decisions
      .filter((decision) => decision.symbol === tick.market && (decision.action === "BUY" || decision.action === "SELL"))
      .sort((left, right) => left.symbol.localeCompare(right.symbol) || left.action.localeCompare(right.action));
    if (actionable.length === 0) return this.options.loop.processTick(tick);
    if (actionable.length !== 1) return this.blocked("PAPER_EXECUTION_INTENT_AMBIGUOUS");
    if (tick.portfolio == null) return this.blocked("PAPER_PORTFOLIO_EXECUTION_INTENT_REQUIRED");

    const openP0 = this.readOpenP0();
    if (openP0 !== false) return this.blocked(openP0 === true ? "OPEN_P0_ALERT" : "P0_STATE_UNVERIFIABLE");
    const state = stateBeforeDecision;
    const investmentPercent = tick.investmentPercent ?? 100;
    if (!Number.isFinite(investmentPercent) || investmentPercent < 0 || investmentPercent > 100) return this.blocked("INVALID_INVESTMENT_ALLOCATION");

    const decision = actionable[0]!;
    // Generic CIO decisions remain advisory. Automatic PAPER mutation is allowed only when the
    // action is the exact output of an immutable, currently bound Research/League challenger.
    if (decision.paperCandidateBinding == null || decision.paperCandidateStrategyDecision == null) {
      return this.blocked("PAPER_CANDIDATE_BINDING_REQUIRED");
    }
    let candidateBinding;
    try { candidateBinding = validatePaperCandidateExecutionBinding(decision.paperCandidateBinding, decision.decidedAt); }
    catch { return this.blocked("PAPER_CANDIDATE_BINDING_INVALID"); }
    const candidateDecision = decision.paperCandidateStrategyDecision;
    const candidateDecisionWithOftEvidence = candidateDecision as PaperCandidateDecisionWithOftEvidence;
    if (candidateBinding.candidateStrategy == null ||
        candidateDecision.action !== decision.action ||
        candidateDecision.score !== decision.score ||
        candidateDecision.confidence !== decision.confidence ||
        !Number.isSafeInteger(candidateDecision.observedAt) ||
        candidateDecision.observedAt < candidateBinding.periodStartAt ||
        candidateDecision.observedAt > decision.decidedAt ||
        !candidateDecision.reason.trim()) {
      return this.blocked("PAPER_CANDIDATE_STRATEGY_DECISION_INVALID");
    }

    // Cloud automatic strategy authority is deliberately PAPER-only and spot-only. An actionable
    // challenger decision must be self-consistent before it is even presented to the canonical risk gate.
    if (tick.mode !== "PAPER" || decision.leverage !== 1 || decision.risk === "HIGH" || decision.risk === "CRITICAL" ||
        !automaticPaperConfidenceAllowsAction(decision.confidence) ||
        !Number.isFinite(decision.allocation) || decision.allocation < 0 || decision.allocation > 1 ||
        (decision.action === "BUY" && decision.allocation <= 0)) {
      return this.blocked("STRATEGY_APPROVAL_REJECTED");
    }

    // CP4b C2: with a valid grant and no statistical authority, the decision is handed to the commissioning account before the strategy INTENT, cash and quote checks. Earlier checks (strategy snapshot, strategy working-order block, P0, candidate binding) still run first; they can only block or divert, and no strategy state feeds the commissioning plan.
    if (this.commissioning?.openAccount != null && this.commissioning.planFor != null && this.options.tradePermissionAuthority === NO_PAPER_TRADE_PERMISSION_AUTHORITY) {
      const routed = this.routeDecisionToCommissioning(tick);
      if (routed != null) return routed;
    }

    let executionIntent;
    try {
      executionIntent = buildPaperExecutionIntent({
        now: tick.now,
        market: tick.market,
        referencePrice: tick.price,
        portfolio: tick.portfolio,
        decision,
        state,
        investmentPercent,
        surgePullbackSignalEvidence: candidateDecisionWithOftEvidence.surgePullbackSignalEvidence,
        surgePullbackEntryEvidence: candidateDecisionWithOftEvidence.surgePullbackEntryEvidence,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : "PAPER_EXECUTION_INTENT_INVALID";
      if (reason === "PAPER_EXECUTION_INTENT_ALLOCATION_ZERO") return this.rejected("decision allocation is zero");
      if (reason === "PAPER_EXECUTION_INTENT_POSITION_REQUIRED") return this.rejected("insufficient paper position");
      return this.blocked(reason.startsWith("PAPER_EXECUTION_INTENT_") ? reason : "PAPER_EXECUTION_INTENT_INVALID");
    }

    // Surge-pullback BUY and SELL intents share the same observed-depth gate. It must run before
    // TradePermission, Risk, and the simulator so a missing SELL book cannot reach modeled fallback.
    const candidateExecutionFailure = surgePullbackExecutionFailure({
      binding: candidateBinding,
      market: executionIntent.market,
      now: tick.now,
      quote: tick.observedQuote,
      side: executionIntent.side,
      quantity: executionIntent.quantity,
      signalObservedAt: candidateDecision.observedAt,
    });
    if (candidateExecutionFailure != null) return this.blocked(candidateExecutionFailure);

    if (executionIntent.side === "BUY" && executionIntent.market.startsWith("KRW-") && tick.observedQuote != null &&
        executionIntent.quantity * tick.observedQuote.askPrice < UPBIT_KRW_MINIMUM_ORDER_KRW) {
      return this.blocked("PAPER_EXECUTION_INTENT_EXECUTABLE_QUOTE_BELOW_MINIMUM");
    }

    if (executionIntent.side === "BUY") {
      // Owner capital-allocation protection remains an independent outer envelope around the
      // canonical PortfolioPlan target. Portfolio may reduce the intent, but cannot widen this cap.
      const requiredCash = executionIntent.quantity * tick.price * 1.001;
      const investableCash = state.cash * (investmentPercent / 100);
      if (!Number.isFinite(requiredCash) || requiredCash > investableCash + 1e-8) {
        return this.blocked("PAPER_INVESTMENT_ALLOCATION_EXCEEDED");
      }
    }

    const quoteFailure = this.executionQuoteFailure(tick);
    if (quoteFailure != null) return quoteFailure;
    const commandId = paperExecutionIntentCommandId(executionIntent);
    // Canonical TradePermission (#3108): refused before the risk gate and the simulator are touched.
    const permitQuery = { decisionId: commandId, strategyId: executionIntent.candidateId, market: executionIntent.market };
    const permitOrder = { side: executionIntent.side, quantity: executionIntent.quantity, price: tick.price };
    const permitRefusal = refusePaperTradePermission(this.options.tradePermissionAuthority, permitQuery, tick.now, this.permitMemory);
    const permit = this.commissioningSecondCheck(permitRefusal, permitQuery, permitOrder, tick, "PENDING", true, candidateBinding.candidateStrategy?.specificationHash);
    if (permit.refusal != null) return this.blocked(permit.refusal);
    if (permit.stamp != null && this.commissioning?.openAccount != null) return this.delegateToCommissioningAccount(tick);
    const risk = this.options.riskGate.evaluate({
      path: "STRATEGY",
      commandId,
      signalId: commandId,
      clientOrderId: commandId,
      strategyId: executionIntent.candidateId,
      market: executionIntent.market,
      side: executionIntent.side,
      quantity: executionIntent.quantity,
      price: tick.price,
      now: tick.now,
      observedAt: tick.observedAt,
      maximumMarketAgeMs: this.maximumMarketAgeMs,
      killSwitchActive: tick.killSwitchActive,
      openP0,
      overallHealth: normalizedHealth(tick.overallHealth),
      state,
      payloadFingerprintSha256: executionIntent.intentFingerprintSha256
    });
    if (risk.status !== "ALLOW") return this.riskResult(risk.status, risk.reasonCodes);
    // Check again immediately before the simulator: the permit must still hold after the risk gate ran (no gap between lookup and use).
    const permitRecheckRefusal = refusePaperTradePermission(this.options.tradePermissionAuthority, permitQuery, tick.now, this.permitMemory);
    const permitRecheck = this.commissioningSecondCheck(permitRecheckRefusal, permitQuery, permitOrder, tick, this.commissioning?.openAccount != null ? "PENDING" : risk.status, true, candidateBinding.candidateStrategy?.specificationHash);
    if (permitRecheck.refusal != null) return this.blocked(permitRecheck.refusal);
    if (permitRecheck.stamp != null && this.commissioning?.openAccount != null) return this.delegateToCommissioningAccount(tick);

    // PortfolioPlan -> immutable intent -> canonical risk -> execution is now one identity chain.
    // LIVE/production mutation authority remains absent by design.
    const execution = this.options.loop.processTick(Object.freeze({
      ...tick,
      quantity: executionIntent.quantity,
      executionIntent,
    }));
    return this.stamped(this.withRisk(execution, risk), permitRecheck.stamp);
  }

  /**
   * CP2. `statistical` is the statistical authority's answer for this site (null = PERMIT). Only the exact ABSENT answer may be followed by a
   * question to the commissioning authority; every other answer (REJECT, EXPIRED, TAMPERED, REPLAYED, UNVERIFIABLE, anything new) is returned
   * unchanged. No valid grant, or no commissioning option at all, returns ABSENT unchanged, so today's refusal text is identical.
   * `riskDecision` is "PENDING" before the risk gate; after it, the real answer, and the reservation is taken here, immediately before the simulator.
   * A strategy-account boundary never lets a commissioning grant continue one of its own working orders (`allowOnStrategyAccount` false there).
   */
  private commissioningSecondCheck(statistical: string | null, query: PaperTradePermissionQuery, order: CommissioningOrderShape, tick: PaperExecutionTick, riskDecision: string, allowOnStrategyAccount: boolean, specificationHash: string | undefined): PermitDecision {
    const commissioning = this.commissioning;
    // The boundary of the commissioning account itself (no openAccount): EVERY order there is held to the grant's caps, whatever the statistical
    // answer was, so a real PERMIT can never run a BUY in that account without the caps. A strategy-account boundary is untouched by a PERMIT.
    const commissioningAccountBoundary = commissioning != null && commissioning.openAccount == null;
    if (statistical == null && !commissioningAccountBoundary) return { refusal: null };
    if (statistical != null && statistical !== COMMISSIONING_ASKED_ON) return { refusal: statistical };
    if (commissioning == null) return { refusal: statistical };
    if (!allowOnStrategyAccount && commissioning.openAccount != null) return { refusal: statistical };
    const request: CommissioningOrderRequest = { decisionId: query.decisionId, strategyId: query.strategyId, market: query.market, side: order.side, quantity: order.quantity, price: order.price, now: tick.now, killSwitchActive: tick.killSwitchActive, strategyParameterHash: specificationHash };
    try {
      let outcome = commissioning.port.authorize(request);
      if (outcome.ok && riskDecision !== "PENDING") outcome = commissioning.port.reserve(outcome, request, riskDecision);
      if (outcome.ok) return { refusal: null, stamp: outcome.stamp };
      return { refusal: outcome.verified || statistical == null ? `COMMISSIONING_${outcome.code}` : statistical };
    } catch {
      return { refusal: statistical ?? "COMMISSIONING_UNVERIFIABLE" };
    }
  }

  /**
   * CP4b C2. Reached only when the statistical authority is the "no authority" singleton, whose answer for any query is exactly ABSENT (it holds no
   * permit: `latestPermit` returns null; pinned by a test that asks the real guard), AND a valid grant opened the commissioning account. Otherwise
   * undefined: today's path, unchanged. It adds no statistical question: the four existing sites stay the only ones.
   */
  private routeDecisionToCommissioning(tick: PaperExecutionTick & { readonly investmentPercent?: number }): PaperExecutionResult | undefined {
    let account: CommissioningAccount | undefined;
    try { account = this.commissioning?.openAccount?.(); } catch { account = undefined; }
    if (account == null) return undefined;
    const own = this.commissioningTick(tick);
    return own == null ? this.blocked("COMMISSIONING_PLAN_UNAVAILABLE") : this.innerBoundary(account).processTick(own);
  }

  /** The tick as the commissioning account sees it: the plan comes from the commissioning source, never from the strategy account. null = actionable but no plan. */
  private commissioningTick(tick: PaperExecutionTick & { readonly investmentPercent?: number }): (PaperExecutionTick & { readonly investmentPercent?: number }) | null {
    const planFor = this.commissioning?.planFor;
    if (planFor == null) return tick;
    const actionable = tick.decisions.filter((decision) => decision.symbol === tick.market && (decision.action === "BUY" || decision.action === "SELL"));
    if (actionable.length !== 1) return tick;
    let plan: PortfolioPlan | undefined;
    try { plan = planFor(tick, actionable[0]!); } catch { plan = undefined; }
    // The cap belongs to the grant, not to the owner's strategy allocation percentage: the commissioning account is checked against its own cash only.
    return plan == null ? null : Object.freeze({ ...tick, portfolio: plan, investmentPercent: 100 });
  }

  private stamped(result: PaperExecutionResult, stamp: CommissioningStamp | undefined): PaperExecutionResult {
    return stamp == null ? result : Object.freeze({ ...result, commissioning: stamp });
  }

  private commissioningBoundary?: { readonly account: CommissioningAccount; readonly boundary: CloudPaperExecutionBoundary };
  private innerBoundary(account: CommissioningAccount): CloudPaperExecutionBoundary {
    if (this.commissioningBoundary?.account !== account) {
      const commissioning = this.commissioning;
      this.commissioningBoundary = { account, boundary: new CloudPaperExecutionBoundary({
        loop: account.loop, riskGate: account.riskGate, readP0State: this.options.readP0State, tradePermissionAuthority: this.options.tradePermissionAuthority,
        maximumMarketAgeMs: this.maximumMarketAgeMs, ...(commissioning == null ? {} : { commissioning: { port: commissioning.port } })
      }) };
    }
    return this.commissioningBoundary.boundary;
  }

  /** The order is for the separate commissioning account: its own loop, risk gate, lease and rows. Fails closed when the account cannot be opened. */
  private delegateToCommissioningAccount(tick: PaperExecutionTick & { readonly investmentPercent?: number }): PaperExecutionResult {
    let account: CommissioningAccount | undefined;
    try { account = this.commissioning?.openAccount?.(); } catch { account = undefined; }
    if (account == null) return this.blocked("COMMISSIONING_ACCOUNT_UNAVAILABLE");
    const own = this.commissioningTick(tick);
    return own == null ? this.blocked("COMMISSIONING_PLAN_UNAVAILABLE") : this.innerBoundary(account).processTick(own);
  }

  /** True when the commissioning account (open only while a valid grant exists) holds a position or working order in the market and the strategy account holds none. */
  private routeToCommissioningAccount(tick: PaperExecutionTick): CommissioningAccount | undefined {
    const open = this.commissioning?.openAccount;
    if (open == null) return undefined;
    let account: CommissioningAccount | undefined;
    try { account = open(); } catch { return undefined; }
    if (account == null) return undefined;
    const market = tick.market.trim().toUpperCase();
    const holds = (state: ReturnType<PaperTradingExecutionLoop["snapshot"]>): boolean =>
      state.positions.some((p) => p.market === market && p.quantity > 0) || (state.workingOrders ?? []).some((o) => o.market === market);
    return holds(account.loop.snapshot()) && !holds(this.options.loop.snapshot()) ? account : undefined;
  }

  /** Never admit a production strategy fill into the simulator's incomplete-cost fallback. */
  private executionQuoteFailure(tick: PaperExecutionTick): PaperExecutionResult | null {
    if (tick.observedQuote == null) return this.blocked("INVALID_ORDERBOOK_QUOTE");
    try {
      validatePaperObservedExecutionQuote(tick.observedQuote, tick.market, tick.now);
      if (tick.observedQuote.depth != null || tick.observedQuote.depthFingerprintSha256 != null) {
        validatePaperObservedExecutionDepth(tick.observedQuote, tick.market, tick.now);
      }
      return null;
    } catch (error) {
      return this.blocked(error instanceof PaperRuntimeExecutionCostEvidenceError ? error.code : "INVALID_ORDERBOOK_QUOTE");
    }
  }

  private readOpenP0(): boolean | null {
    try { return this.options.readP0State().openP0; }
    catch { return null; }
  }

  private riskResult(status: "REJECT" | "HALT", reasonCodes: readonly string[]): PaperExecutionResult {
    return Object.freeze({
      status: status === "REJECT" ? "REJECTED" : "BLOCKED",
      reason: `PAPER_RISK_${status}:${reasonCodes.join(",") || "UNSPECIFIED"}`,
      orders: Object.freeze([]),
      fills: Object.freeze([]),
      state: this.options.loop.snapshot(),
      risk: Object.freeze({ status, reasonCodes: Object.freeze([...reasonCodes]) })
    });
  }

  private rejected(reason: string): PaperExecutionResult {
    return Object.freeze({ status: "REJECTED", reason, orders: Object.freeze([]), fills: Object.freeze([]), state: this.options.loop.snapshot() });
  }

  private blocked(reason: string): PaperExecutionResult {
    return Object.freeze({ status: "BLOCKED", reason, orders: Object.freeze([]), fills: Object.freeze([]), state: this.options.loop.snapshot() });
  }

  private withRisk(result: PaperExecutionResult, risk: Readonly<{ readonly status: "ALLOW" | "REJECT" | "HALT"; readonly reasonCodes: readonly string[] }>): PaperExecutionResult {
    return Object.freeze({ ...result, risk: Object.freeze({ status: risk.status, reasonCodes: Object.freeze([...risk.reasonCodes]) }) });
  }
}
