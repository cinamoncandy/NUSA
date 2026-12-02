import type { PortfolioPlan } from "./portfolioOrchestrator";
import { COMMISSIONING_NOTIONAL_HEADROOM, isCommissioningMarket, type CommissioningMarket } from "./commissioningAuthority";
import { buildPaperOrderBookExecutionReceipt } from "./paperOrderBookExecution";
import type { PaperObservedExecutionQuote } from "./paperRuntimeExecutionCostEvidence";

/**
 * CP4b C1 (WO-RISK-20261202-COMMISSIONING-CP4B-ORDER-PATH): the commissioning PortfolioPlan source.
 *
 * It is a pure function of the COMMISSIONING account's own equity and cash, the strategy's decision (action, confidence, risk, allocation: copied,
 * never widened) and the grant's order cap. It is asked by the boundary only while a valid grant exists, it never reads the strategy account, and
 * its plan is never given to the strategy path. The size is the SMALLEST of: the grant cap with the authority's documented 1 % headroom, the
 * decision's own allocation share of the commissioning equity and the commissioning cash. It can never exceed the grant caps; every doubt is null
 * (no plan, so no order).
 *
 * C3 (the 6 600 and 8 000 KRW ledger refusals): the loop rounds a fill's notional to 8 decimals while the accounting ledger truncates the exact
 * product. A depth VWAP such as 6 600 / 0.000132 = 49 999 999.99999999 differs from the level price by one float step, so the two notionals differ
 * by 1e-8 and the average entry price, which divides by a quantity of about 1e-4, drifts by about 7.6e-5: the reconciliation refuses ("paper account
 * persistence failed"). Only some quantities hit it. This source therefore asks the REAL depth model (buildPaperOrderBookExecutionReceipt) what
 * the BUY would fill at and steps the quantity down, a few 1e-8 at a time, until both notionals agree. The shared loop and ledger are untouched.
 */

const SCALE = 100_000_000n;
const round8 = (value: number): number => Number(value.toFixed(8));
const scaled = (value: number): bigint => BigInt(Math.round(value * 1e8));
/** Upbit minimum order (5 000 KRW) with the intent builder's 1 % headroom: below this the intent builder would RAISE the order, which a plan must not rely on. */
export const COMMISSIONING_MINIMUM_PLAN_CAPITAL_KRW = 5_050;
/**
 * CP6 P3: the minimum plan capital per market, recomputed per market and never copied. The record is typed over the allow-list, so adding a market to
 * COMMISSIONING_MARKETS without a minimum here does not compile (and a test pins the keys). Upbit's KRW minimum order is 5 000 KRW (the repository's
 * UPBIT_KRW_MINIMUM_ORDER_KRW) with the intent builder's 1 % headroom = 5 050 KRW for both markets today; no XRP tick data is assumed.
 */
export const COMMISSIONING_MINIMUM_PLAN_CAPITAL_BY_MARKET: Readonly<Record<CommissioningMarket, number>> = Object.freeze({ "KRW-BTC": 5_050, "KRW-XRP": 5_050 });
export function commissioningMinimumPlanCapitalKrw(market: string): number | null {
  return isCommissioningMarket(market) ? COMMISSIONING_MINIMUM_PLAN_CAPITAL_BY_MARKET[market] : null;
}
/** Counted reasons why a candidate lot was skipped (a loop/ledger mismatch is a counted reason, not a silent no-plan). */
export type CommissioningLotSkipReason = "BUDGET_LIMITED" | "FLOORED_LOT" | "LEDGER_DISAGREES";
export const commissioningLotSkipCounts: Record<CommissioningLotSkipReason, number> = { BUDGET_LIMITED: 0, FLOORED_LOT: 0, LEDGER_DISAGREES: 0 };
/** A fill below the planned quantity by at most this many units is the depth model's floor, not a thin book: that lot is skipped. A larger shortfall is a REAL part fill, intentionally allowed (continuation fills are judged on arrival). */
export const COMMISSIONING_FLOOR_TOLERANCE = 1e-8;
export const COMMISSIONING_LOT_SEARCH_STEPS = 400;
/** The loop reserves 0.1 % for fees on a BUY (cloudPaperExecutionBoundary requiredCash). */
const FEE_BUFFER = 1.001;

export interface CommissioningPlanDecision {
  readonly action: "BUY" | "SELL";
  readonly decidedAt: number;
  readonly confidence: number;
  readonly risk: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  readonly allocation: number;
}

export interface CommissioningPlanInput {
  /** The tick's market (the allocation's symbol). The authority, not this source, refuses a market other than the grant's (CAP_MARKET). */
  readonly market: string;
  /** CP6: the GRANT's market (caps.market), from the closed allow-list; it decides the per-market minimum. Never a constant, never defaulted: anything else means no plan. */
  readonly grantMarket: string;
  readonly decision: CommissioningPlanDecision;
  /** The COMMISSIONING account's own numbers. */
  readonly equity: number;
  readonly cash: number;
  /** The grant's caps.maxOrderNotionalKrw. */
  readonly maxOrderNotionalKrw: number;
  readonly referencePrice: number;
  readonly now: number;
  readonly observedQuote?: PaperObservedExecutionQuote | undefined;
}

/** True when the loop's rounded notional and the ledger's truncated notional of one fill are the same number (the C3 condition). */
export function loopAndLedgerNotionalAgree(quantity: number, price: number): boolean {
  if (!(Number.isFinite(quantity) && Number.isFinite(price) && quantity > 0 && price > 0)) return false;
  return scaled(round8(quantity * price)) === (scaled(quantity) * scaled(price)) / SCALE;
}

function skipReason(input: CommissioningPlanInput, quantity: number, capital: number): CommissioningLotSkipReason | null {
  const quote = input.observedQuote;
  if (quote?.depth == null) return null; // the modeled-fill path has no VWAP: nothing to predict
  let receipt;
  try { receipt = buildPaperOrderBookExecutionReceipt({ quote, side: "BUY", requestedQuantity: quantity, filledAt: input.now, maximumNotional: capital }); }
  catch { return null; } // the book cannot execute it at all: nothing fills, so there is no ledger row to disagree about (the loop and the risk gate decide)
  // The loop's "PAPER_STRATEGY_BUDGET_EXHAUSTED" path records a fill the ledger may then refuse to close (XRP, CP6 sweep).
  if (receipt.budgetLimited === true) return "BUDGET_LIMITED";
  const shortfall = round8(quantity - receipt.filledQuantity);
  if (shortfall > 0 && shortfall <= COMMISSIONING_FLOOR_TOLERANCE) return "FLOORED_LOT";
  // A part fill is judged on what would actually be filled; the continuation fills are judged when they arrive.
  return loopAndLedgerNotionalAgree(receipt.filledQuantity, receipt.vwapPrice) ? null : "LEDGER_DISAGREES";
}

/** The plan for ONE commissioning decision, or null (no plan, no order). */
export function buildCommissioningPortfolioPlan(input: CommissioningPlanInput): PortfolioPlan | null {
  const { decision, equity, cash } = input;
  const minimumCapital = commissioningMinimumPlanCapitalKrw(input.grantMarket);
  if (minimumCapital == null) return null;
  if (!(Number.isFinite(equity) && equity > 0 && Number.isFinite(cash) && cash >= 0 && cash <= equity + 1e-6)) return null;
  if (!(Number.isSafeInteger(decision.decidedAt) && decision.decidedAt >= 0 && Number.isFinite(input.referencePrice) && input.referencePrice > 0)) return null;
  const deployed = round8(Math.max(0, equity - cash));
  if (decision.action === "SELL") {
    // Closing: no target allocation. The intent builder sells what the commissioning account holds.
    return Object.freeze({ allocations: Object.freeze([]), deployedCapital: deployed, cashCapital: round8(equity - deployed), reservedCapital: 0, grossShare: round8(deployed / equity), futuresShare: 0, decidedAt: decision.decidedAt });
  }
  if (decision.action !== "BUY") return null;
  if (!(Number.isFinite(decision.allocation) && decision.allocation > 0 && decision.allocation <= 1 && Number.isFinite(input.maxOrderNotionalKrw) && input.maxOrderNotionalKrw > 0)) return null;
  const ceiling = Math.min(input.maxOrderNotionalKrw / (1 + COMMISSIONING_NOTIONAL_HEADROOM), decision.allocation * equity, cash / FEE_BUFFER);
  if (!(ceiling >= minimumCapital)) return null;
  // Largest 8-decimal quantity whose capital stays inside the ceiling; then step down until the ledger agrees (C3).
  let quantity = Math.floor((ceiling / input.referencePrice) * 1e8) / 1e8;
  for (let step = 0; step <= COMMISSIONING_LOT_SEARCH_STEPS && quantity > 0; step += 1, quantity = round8(quantity - 1e-8)) {
    const capital = round8(quantity * input.referencePrice);
    if (capital < minimumCapital) return null;
    if (capital > ceiling + 1e-8 || round8(capital / input.referencePrice) !== quantity) continue;
    if (capital * (1 + COMMISSIONING_NOTIONAL_HEADROOM) > input.maxOrderNotionalKrw) continue;
    const skipped = skipReason(input, quantity, capital);
    if (skipped !== null) { commissioningLotSkipCounts[skipped] += 1; continue; }
    const share = round8(capital / equity);
    if (share > decision.allocation + 1e-8) continue;
    return Object.freeze({
      allocations: Object.freeze([Object.freeze({ symbol: input.market, instrument: "SPOT" as const, action: "BUY" as const, capital, share, leverage: 1, confidence: decision.confidence, risk: decision.risk })]),
      deployedCapital: round8(deployed + capital), cashCapital: round8(equity - deployed - capital), reservedCapital: 0, grossShare: round8((deployed + capital) / equity), futuresShare: 0, decidedAt: decision.decidedAt
    });
  }
  return null;
}
