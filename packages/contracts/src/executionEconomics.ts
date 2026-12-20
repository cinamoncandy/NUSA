/** Fractional rates per unit turnover. Gross returns only, never already net ledger PnL.
 * Slippage excludes the separately accounted spread. No implicit zero costs.
 */
export interface ExecutionRates {
  readonly feeRate: number;
  readonly spreadRate: number;
  readonly slippageRate: number;
}

export function executionCostRate(turnover: number, rates: ExecutionRates): number {
  const { feeRate, spreadRate, slippageRate } = rates;
  if (![turnover, feeRate, spreadRate, slippageRate].every(n => Number.isFinite(n) && n >= 0)) {
    throw new Error("invalid execution cost input");
  }
  const cost = turnover * (feeRate + spreadRate + slippageRate);
  if (!Number.isFinite(cost)) throw new Error("execution cost overflow");
  return cost;
}

export interface ExecutionCounts {
  /** Distinct accepted orders in the supplied account/window, including unfilled orders if available. */
  readonly orderCount: number;
  readonly fillCount: number;
  /** Distinct completed trade units from the matching ledger. Unknown without close evidence. */
  readonly closedTradeCount: number | null;
}

function identities(ids: readonly string[]): Set<string> {
  const unique = new Set<string>();
  for (const id of ids) {
    if (typeof id !== "string" || !id.trim() || id !== id.trim() || unique.has(id)) throw new Error("invalid or duplicate execution identity");
    unique.add(id);
  }
  return unique;
}

export function executionCounts(orderIds: readonly string[], fills: readonly { id: string; orderId: string }[],
  closedTradeIds: readonly string[] | null): ExecutionCounts {
  const orders = identities(orderIds);
  if (fills.some(fill => !orders.has(fill.orderId))) throw new Error("orphan execution fill");
  return Object.freeze({
    orderCount: orders.size,
    fillCount: identities(fills.map(fill => fill.id)).size,
    closedTradeCount: closedTradeIds === null ? null : identities(closedTradeIds).size,
  });
}
