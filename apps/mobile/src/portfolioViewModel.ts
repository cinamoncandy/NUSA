export interface PortfolioAccountSnapshot {
  readonly available?: boolean;
  readonly reason?: string;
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
  readonly orders?: readonly unknown[];
}

export interface PortfolioAccountResponse {
  readonly observedAt: string;
  readonly mode: "PAPER" | "SHADOW";
  readonly account: PortfolioAccountSnapshot;
  readonly openOrderCount: number;
}

export interface PortfolioViewModel {
  readonly totalEquity: number;
  readonly cash: number;
  readonly assetValue: number;
  readonly totalPnl: number;
  readonly realizedPnl: number;
  readonly unrealizedPnl: number;
  readonly returnRate: number | null;
  readonly position: Readonly<{
    readonly market: string;
    readonly quantity: number;
    readonly averagePrice: number;
    readonly currentPrice: number;
    readonly unrealizedPnl: number;
    readonly realizedPnl: number;
  }> | null;
  readonly openOrderCount: number;
}

const finite = (value: number, field: string): void => {
  if (!Number.isFinite(value)) throw new Error(`${field} must be finite`);
};

const nonNegative = (value: number, field: string): void => {
  finite(value, field);
  if (value < 0) throw new Error(`${field} must be non-negative`);
};

export function buildPortfolioViewModel(response: PortfolioAccountResponse): PortfolioViewModel {
  if (response.account.available === false) throw new Error(response.account.reason ?? "portfolio data unavailable");
  nonNegative(response.account.cash, "cash");
  nonNegative(response.account.equity, "equity");
  finite(response.account.unrealizedPnl, "unrealizedPnl");
  if (response.account.assetValue != null) nonNegative(response.account.assetValue, "assetValue");
  if (response.account.realizedPnl != null) finite(response.account.realizedPnl, "realizedPnl");
  nonNegative(response.account.position.quantity, "position.quantity");
  nonNegative(response.account.position.averagePrice, "position.averagePrice");
  finite(response.account.position.realizedPnl, "position.realizedPnl");
  if (response.account.position.unrealizedPnl != null) finite(response.account.position.unrealizedPnl, "position.unrealizedPnl");
  nonNegative(response.openOrderCount, "openOrderCount");

  const hasPosition = response.account.position.quantity > 0;
  if (hasPosition && (!response.account.position.market.trim() || !Number.isFinite(response.account.markPrice) || response.account.markPrice <= 0)) throw new Error("open position market and markPrice are required");
  if (!hasPosition && (!Number.isFinite(response.account.markPrice) || response.account.markPrice < 0)) throw new Error("markPrice must be non-negative");

  const assetValue = response.account.assetValue ?? (hasPosition ? response.account.position.quantity * response.account.markPrice : 0);
  finite(assetValue, "assetValue");
  const tolerance = Math.max(1e-6, response.account.equity * 1e-9);
  if (Math.abs(response.account.cash + assetValue - response.account.equity) > tolerance) throw new Error("portfolio totals do not reconcile");
  const realizedPnl = response.account.realizedPnl ?? response.account.position.realizedPnl;
  const positionUnrealizedPnl = response.account.position.unrealizedPnl ?? response.account.unrealizedPnl;

  const position = hasPosition
    ? Object.freeze({
      market: response.account.position.market,
      quantity: response.account.position.quantity,
      averagePrice: response.account.position.averagePrice,
      currentPrice: response.account.markPrice,
      unrealizedPnl: positionUnrealizedPnl,
      realizedPnl: response.account.position.realizedPnl,
    })
    : null;
  return Object.freeze({
    totalEquity: response.account.equity,
    cash: response.account.cash,
    assetValue,
    totalPnl: response.account.unrealizedPnl + realizedPnl,
    realizedPnl,
    unrealizedPnl: response.account.unrealizedPnl,
    returnRate: null,
    position,
    openOrderCount: response.openOrderCount,
  });
}

/**
 * Why a portfolio could not be shown (18.3-6). The old path swallowed every failure into "no value"; a server that says it has no
 * data and numbers that do not add up are different situations and must not read the same on screen. Codes and Korean sentences
 * only; no value from the response is repeated.
 */
export type PortfolioFailureKind = "UNAVAILABLE" | "INCONSISTENT" | "INVALID";
export interface PortfolioFailure { readonly kind: PortfolioFailureKind; readonly title: string; readonly detail: string }

export function explainPortfolioFailure(error: unknown): PortfolioFailure {
  const message = error instanceof Error ? error.message : "";
  if (/reconcile/i.test(message)) return Object.freeze({ kind: "INCONSISTENT", title: "숫자가 서로 맞지 않아요", detail: "현금과 보유 자산을 더한 값이 총자산과 달라요. 아래 값을 그대로 믿지 말고 새로고침해 보세요. 계속 같으면 서버 기록을 확인해야 해요." });
  if (/market and markPrice/i.test(message)) return Object.freeze({ kind: "INCONSISTENT", title: "보유 종목의 시세가 오지 않았어요", detail: "열린 포지션이 있는데 종목이나 현재 시세가 오지 않았어요. 값을 추측하지 않았어요." });
  if (/unavailable|UNAVAILABLE|MARKET_DATA/.test(message)) return Object.freeze({ kind: "UNAVAILABLE", title: "서버가 아직 계정 값을 주지 않았어요", detail: "값이 오면 PAPER 자산, 현금, 실현·미실현 손익을 보여드려요. 0원으로 채우지 않아요." });
  return Object.freeze({ kind: "INVALID", title: "받은 계정 값이 올바르지 않아요", detail: "숫자 형식이 맞지 않는 값이 있었어요. 값을 고치거나 추측하지 않았어요." });
}

export type PortfolioViewState =
  | { readonly state: "READY"; readonly model: PortfolioViewModel }
  | { readonly state: "UNREADABLE"; readonly failure: PortfolioFailure };

/** Same checks as buildPortfolioViewModel, but a failure comes back as a reason instead of being thrown away. */
export function buildPortfolioViewState(response: PortfolioAccountResponse): PortfolioViewState {
  try { return Object.freeze({ state: "READY", model: buildPortfolioViewModel(response) }); }
  catch (error) { return Object.freeze({ state: "UNREADABLE", failure: explainPortfolioFailure(error) }); }
}
