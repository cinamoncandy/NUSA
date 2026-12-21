import type {
  BalanceProvider,
  ProviderBalanceSnapshot,
} from "../../../execution/src/balance-reconciliation";
import type {
  FillProvider,
  FillRecord,
} from "../../../execution/src/fill-reconciliation";
import type {
  PositionProvider,
  ProviderPositionSnapshot,
} from "../../../execution/src/position-reconciliation";
import type { UpbitAccountBalance, UpbitOrder } from "./upbitRestAdapter";

export interface UpbitFillHistorySnapshot {
  /** Set only when every order and fill in the declared interval was read successfully. */
  readonly complete: true;
  readonly fromMs: number;
  readonly toMs: number;
  readonly orders: readonly UpbitOrder[];
}

export interface UpbitAccountReconciliationSnapshot {
  readonly accountId: string;
  readonly observedAtMs: number;
  /** Upbit /v1/accounts returns the account's complete currency list. */
  readonly balancesComplete: true;
  readonly accounts: readonly UpbitAccountBalance[];
  /** Omit unless the supplied order history is complete for its stated interval. */
  readonly fillHistory?: UpbitFillHistorySnapshot;
}

/**
 * Bridges a complete, read-only Upbit account snapshot into the existing
 * canonical reconciliation contracts. It performs no I/O or account mutation.
 */
export class UpbitAccountReconciliationProvider implements BalanceProvider, PositionProvider, FillProvider {
  private readonly accountId: string;
  private readonly observedAtMs: number;
  private readonly balances = new Map<string, UpbitAccountBalance>();
  private readonly currencyScales: Readonly<Record<string, number>>;
  private readonly fillHistory: UpbitFillHistorySnapshot | undefined;

  public constructor(input: {
    readonly snapshot: UpbitAccountReconciliationSnapshot;
    readonly decimalsByCurrency: Readonly<Record<string, number>>;
  }) {
    const { snapshot } = input;
    this.accountId = requiredText(snapshot.accountId, "accountId");
    if (!Number.isSafeInteger(snapshot.observedAtMs) || snapshot.observedAtMs < 0) throw new Error("UPBIT_SNAPSHOT_TIME_INVALID");
    if (snapshot.balancesComplete !== true) throw new Error("UPBIT_BALANCE_SNAPSHOT_INCOMPLETE");
    this.observedAtMs = snapshot.observedAtMs;
    this.currencyScales = Object.freeze({ ...input.decimalsByCurrency });
    for (const [currency, decimals] of Object.entries(this.currencyScales)) {
      if (!/^[A-Z0-9]{1,12}$/.test(currency) || !Number.isSafeInteger(decimals) || decimals < 0 || decimals > 18) {
        throw new Error("UPBIT_CURRENCY_PRECISION_INVALID");
      }
    }
    if (!Array.isArray(snapshot.accounts)) throw new Error("UPBIT_ACCOUNT_SNAPSHOT_INVALID");
    for (const balance of snapshot.accounts) {
      const currency = requiredText(balance.currency, "currency").toUpperCase();
      if (!/^[A-Z0-9]{1,12}$/.test(currency) || this.balances.has(currency)) throw new Error("UPBIT_ACCOUNT_CURRENCY_INVALID");
      const scale = this.currencyScales[currency];
      if (scale === undefined) throw new Error("UPBIT_ACCOUNT_CURRENCY_PRECISION_MISSING");
      const unitCurrency = normalizeCurrency(balance.unit_currency);
      const unitScale = this.currencyScales[unitCurrency];
      if (unitScale === undefined) throw new Error("UPBIT_UNIT_CURRENCY_PRECISION_MISSING");
      toRaw(balance.balance, scale, "balance");
      toRaw(balance.locked, scale, "locked");
      toRaw(balance.avg_buy_price, unitScale, "avg_buy_price");
      this.balances.set(currency, Object.freeze({ ...balance, currency, unit_currency: unitCurrency }));
    }
    this.fillHistory = snapshot.fillHistory;
    if (this.fillHistory !== undefined) {
      if (this.fillHistory.complete !== true || !Number.isSafeInteger(this.fillHistory.fromMs) || !Number.isSafeInteger(this.fillHistory.toMs) || this.fillHistory.fromMs < 0 || this.fillHistory.toMs < this.fillHistory.fromMs) {
        throw new Error("UPBIT_FILL_HISTORY_WINDOW_INVALID");
      }
    }
  }

  public getBalance(accountId: string, asset: string): ProviderBalanceSnapshot | undefined {
    if (accountId !== this.accountId) return undefined;
    const currency = normalizeCurrency(asset);
    const scale = this.currencyScales[currency];
    if (scale === undefined) return undefined;
    const account = this.balances.get(currency);
    const availableBalanceRaw = account === undefined ? 0n : toRaw(account.balance, scale, "balance");
    const lockedRaw = account === undefined ? 0n : toRaw(account.locked, scale, "locked");
    return Object.freeze({ accountId: this.accountId, asset: currency, walletBalanceRaw: availableBalanceRaw + lockedRaw, availableBalanceRaw, observedAtMs: this.observedAtMs });
  }

  public getPosition(accountId: string, symbol: string): ProviderPositionSnapshot | undefined {
    if (accountId !== this.accountId) return undefined;
    const normalized = requiredText(symbol, "symbol").toUpperCase();
    const match = /^([A-Z0-9]{1,12})-([A-Z0-9]{1,12})$/.exec(normalized);
    if (match === null) return undefined;
    const quoteCurrency = match[1]!;
    const baseCurrency = match[2]!;
    const baseScale = this.currencyScales[baseCurrency];
    const quoteScale = this.currencyScales[quoteCurrency];
    if (baseScale === undefined || quoteScale === undefined) return undefined;
    const account = this.balances.get(baseCurrency);
    const baseBalanceRaw = account === undefined ? 0n : toRaw(account.balance, baseScale, "balance");
    const lockedRaw = account === undefined ? 0n : toRaw(account.locked, baseScale, "locked");
    const baseQtyRaw = baseBalanceRaw + lockedRaw;
    if (baseQtyRaw === 0n) return Object.freeze({ accountId: this.accountId, symbol: normalized, baseQtyRaw, observedAtMs: this.observedAtMs });
    if (account === undefined || account.unit_currency.toUpperCase() !== quoteCurrency) return undefined;
    const averagePriceRaw = toRaw(account.avg_buy_price, quoteScale, "avg_buy_price");
    return Object.freeze({ accountId: this.accountId, symbol: normalized, baseQtyRaw, ...(averagePriceRaw > 0n ? { avgEntryPriceRaw: averagePriceRaw } : {}), observedAtMs: this.observedAtMs });
  }

  public listFills(accountId: string, fromMs: number, toMs: number): readonly FillRecord[] | undefined {
    if (accountId !== this.accountId || this.fillHistory === undefined || !Number.isSafeInteger(fromMs) || !Number.isSafeInteger(toMs) || fromMs < this.fillHistory.fromMs || toMs > this.fillHistory.toMs || toMs < fromMs) return undefined;
    try {
      return Object.freeze(this.fillHistory.orders.flatMap((order) => this.orderFills(order, fromMs, toMs)));
    } catch {
      return undefined;
    }
  }

  private orderFills(order: UpbitOrder, fromMs: number, toMs: number): FillRecord[] {
    const orderId = requiredText(order.uuid, "order uuid");
    const market = /^([A-Z0-9]{1,12})-([A-Z0-9]{1,12})$/.exec(requiredText(order.market, "market"));
    if (market === null || !["wait", "watch", "done", "cancel"].includes(order.state) || !Number.isSafeInteger(order.trades_count) || order.trades_count < 0 || !Array.isArray(order.trades)) throw new Error("UPBIT_ORDER_FILL_HISTORY_INVALID");
    const quoteScale = this.currencyScales[market[1]!];
    const baseScale = this.currencyScales[market[2]!];
    if (quoteScale === undefined || baseScale === undefined || order.trades.length !== order.trades_count) throw new Error("UPBIT_ORDER_FILL_HISTORY_INCOMPLETE");
    let executed = 0n;
    const fills = order.trades.map((trade) => {
      const quantity = toRaw(trade.volume, baseScale, "trade volume");
      const price = toRaw(trade.price, quoteScale, "trade price");
      if (quantity <= 0n || price <= 0n) throw new Error("UPBIT_ORDER_FILL_INVALID");
      executed += quantity;
      const fillTimeMs = Date.parse(requiredText(trade.created_at, "trade timestamp"));
      if (!Number.isSafeInteger(fillTimeMs)) throw new Error("UPBIT_ORDER_FILL_TIME_INVALID");
      return Object.freeze({ fillId: `${orderId}:${requiredText(trade.uuid, "trade uuid")}`, tradeId: trade.uuid, orderId, accountId: this.accountId, symbol: order.market, qtyRaw: quantity, priceRaw: price, fillTimeMs });
    });
    if (executed !== toRaw(order.executed_volume, baseScale, "executed_volume")) throw new Error("UPBIT_ORDER_EXECUTED_VOLUME_MISMATCH");
    return fills.filter((fill) => fill.fillTimeMs >= fromMs && fill.fillTimeMs <= toMs);
  }
}

function normalizeCurrency(value: string): string {
  const currency = requiredText(value, "currency").toUpperCase();
  if (!/^[A-Z0-9]{1,12}$/.test(currency)) throw new Error("UPBIT_CURRENCY_INVALID");
  return currency;
}

function requiredText(value: string, name: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`UPBIT_${name.toUpperCase()}_INVALID`);
  return value.trim();
}

function toRaw(value: string, decimals: number, name: string): bigint {
  if (!Number.isSafeInteger(decimals) || decimals < 0 || decimals > 18 || typeof value !== "string") throw new Error(`UPBIT_${name.toUpperCase()}_INVALID`);
  const normalized = value.trim();
  const match = /^(0|[1-9]\d*)(?:\.(\d+))?$/.exec(normalized);
  if (match === null) throw new Error(`UPBIT_${name.toUpperCase()}_INVALID`);
  const fraction = match[2] ?? "";
  if (fraction.length > decimals && /[^0]/.test(fraction.slice(decimals))) throw new Error(`UPBIT_${name.toUpperCase()}_PRECISION_LOSS`);
  return BigInt(`${match[1]}${fraction.slice(0, decimals).padEnd(decimals, "0")}`);
}
