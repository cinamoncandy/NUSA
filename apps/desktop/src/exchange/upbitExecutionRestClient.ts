import { randomUUID } from "node:crypto";
import {
  LiveMutationDisabledError,
  UpbitApiError,
  UpbitConfigurationError,
  UpbitTransportError,
  createUpbitJwt,
  mapUpbitError,
  type UpbitAccountBalance,
  type UpbitCredentials,
  type UpbitLiveReadOnlySnapshot,
  type UpbitOrder,
  type UpbitOrderChance,
  type UpbitOrderQuery,
  type UpbitOrderTrade,
} from "./upbitRestAdapter";
import { ExchangeOrderNotFoundError } from "../../../execution/src/durable-execution";
import type {
  ExchangeCancelOrderResult,
  ExchangeExecutionPort,
  ExchangeOrderSnapshot,
  ExchangeSubmitOrderRequest,
  ExchangeSubmitOrderResult,
  ExecutionFill,
} from "../../../execution/src/durable-execution";

export type UpbitOrderSide = "bid" | "ask";
export type UpbitOrderType = "limit" | "price" | "market" | "best";

export interface UpbitSubmitOrderRequest {
  readonly market: string;
  readonly side: UpbitOrderSide;
  readonly ord_type: UpbitOrderType;
  readonly volume?: string;
  readonly price?: string;
  readonly identifier?: string;
  readonly time_in_force?: "ioc" | "fok" | "post_only";
  readonly smp_type?: "cancel_maker" | "cancel_taker" | "reduce";
}

export interface UpbitExecutionClientOptions {
  readonly credentials: UpbitCredentials;
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly nonce?: () => string;
  /** Bounds the existing fail-closed REST read request; mutation requests remain prohibited. */
  readonly requestTimeoutMs?: number;
}

export interface UpbitMutationClientOptions extends UpbitExecutionClientOptions {
  /** Mutation transport has no implicit production endpoint. */
  readonly baseUrl: string;
  /** Requires an explicit opt-in; this client is not created by the production adapter factory. */
  readonly enableMutationTransport: true;
}

export interface UpbitOrderAdapter {
  getAccounts(signal?: AbortSignal): Promise<readonly UpbitAccountBalance[]>;
  getOrders(query?: UpbitOrderQuery, signal?: AbortSignal): Promise<readonly UpbitOrder[]>;
  getOpenOrders(market?: string, signal?: AbortSignal): Promise<readonly UpbitOrder[]>;
  getOrder(uuid: string, signal?: AbortSignal): Promise<UpbitOrder>;
  getOrderByIdentifier(identifier: string, signal?: AbortSignal): Promise<UpbitOrder>;
  getOrderChance(market: string, signal?: AbortSignal): Promise<UpbitOrderChance>;
  captureSnapshot(market?: string, signal?: AbortSignal): Promise<UpbitLiveReadOnlySnapshot>;
}

export class UpbitExecutionRestClient implements UpbitOrderAdapter {
  private static readonly defaultRequestTimeoutMs = 30_000;
  private readonly credentials: UpbitCredentials;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly nonce: () => string;
  private readonly requestTimeoutMs: number;

  constructor(options: UpbitExecutionClientOptions) {
    const accessKey = options.credentials.accessKey.trim();
    const secretKey = options.credentials.secretKey.trim();
    if (!accessKey || !secretKey) throw new UpbitConfigurationError("Upbit credentials are required");
    this.credentials = Object.freeze({ accessKey, secretKey });
    this.baseUrl = (options.baseUrl ?? "https://api.upbit.com").replace(/\/$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.nonce = options.nonce ?? randomUUID;
    this.requestTimeoutMs = normalizeRequestTimeout(options.requestTimeoutMs ?? UpbitExecutionRestClient.defaultRequestTimeoutMs);
  }

  async getAccounts(signal?: AbortSignal): Promise<readonly UpbitAccountBalance[]> { return this.request("/v1/accounts", undefined, signal); }
  async getOrders(query: UpbitOrderQuery = {}, signal?: AbortSignal): Promise<readonly UpbitOrder[]> {
    const parameters: Record<string, string> = {};
    if (query.market?.trim()) parameters.market = query.market.trim();
    if (query.state?.trim()) parameters.state = query.state.trim();
    if (query.page !== undefined) parameters.page = positiveInteger(query.page, "page");
    if (query.limit !== undefined) parameters.limit = positiveInteger(query.limit, "limit");
    return this.request("/v1/orders", parameters, signal);
  }
  async getOpenOrders(market?: string, signal?: AbortSignal): Promise<readonly UpbitOrder[]> { return this.getOrders({ market, state: "wait" }, signal); }
  async getOrder(uuid: string, signal?: AbortSignal): Promise<UpbitOrder> { return this.request("/v1/order", { uuid: requiredText(uuid, "Order UUID") }, signal); }
  async getOrderByIdentifier(identifier: string, signal?: AbortSignal): Promise<UpbitOrder> { return this.request("/v1/order", { identifier: validateIdentifier(identifier) }, signal); }
  async getOrderChance(market: string, signal?: AbortSignal): Promise<UpbitOrderChance> { return this.request("/v1/orders/chance", { market: requiredText(market, "Market") }, signal); }
  async captureSnapshot(market?: string, signal?: AbortSignal): Promise<UpbitLiveReadOnlySnapshot> {
    const [accounts, openOrders] = await Promise.all([this.getAccounts(signal), this.getOpenOrders(market, signal)]);
    return Object.freeze({ observedAt: new Date().toISOString(), accounts, openOrders });
  }
  async testOrder(order: UpbitSubmitOrderRequest, _signal?: AbortSignal): Promise<never> {
    normalizeOrder(order);
    throw new LiveMutationDisabledError("LIVE:orderTest:external-order-endpoint-disabled");
  }
  async submitOrder(_order: UpbitSubmitOrderRequest, _signal?: AbortSignal): Promise<never> {
    throw new LiveMutationDisabledError("LIVE:submitOrder:policy-prohibited");
  }
  async cancelOrder(_uuid: string, _signal?: AbortSignal): Promise<never> {
    throw new LiveMutationDisabledError("LIVE:cancelOrder:policy-prohibited");
  }
  async withdraw(): Promise<never> { throw new LiveMutationDisabledError("LIVE:withdraw:policy-prohibited"); }

  protected async request<T>(path: string, query: Record<string, string> | undefined, signal?: AbortSignal, method: "GET" | "POST" | "DELETE" = "GET", body?: Record<string, string>): Promise<T> {
    // No caller-supplied option can grant write authority, including direct JS calls.
    if (method !== "GET" || body !== undefined) throw new LiveMutationDisabledError("LIVE:transport:policy-prohibited");
    const queryString = query ? new URLSearchParams(query).toString() : "";
    const signedParameters = query;
    const authQueryString = signedParameters ? Object.entries(signedParameters).map(([key, value]) => `${key}=${value}`).join("&") : "";
    const url = `${this.baseUrl}${path}${queryString ? `?${queryString}` : ""}`;
    let response: Response;
    try {
      const timeoutSignal = AbortSignal.timeout(this.requestTimeoutMs);
      const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
      response = await this.fetchImpl(url, {
        method: "GET",
        headers: { Authorization: createUpbitJwt(this.credentials, { queryString: authQueryString, nonce: this.nonce() }), Accept: "application/json" },
        signal: requestSignal,
      });
    } catch (error) {
      throw new UpbitTransportError(error instanceof Error ? error.message : String(error));
    }
    const text = await response.text();
    const payload = parseJson(text, response.status);
    if (response.ok) return payload as T;
    throw mapUpbitError(response.status, payload, response.statusText, parseRetryAfter(response.headers.get("retry-after")));
  }
}

/** Dormant order mapping. The production request boundary rejects every write. */
export class UpbitOrderMutationRestClient extends UpbitExecutionRestClient {
  constructor(options: UpbitMutationClientOptions) {
    if (options.enableMutationTransport !== true) throw new UpbitConfigurationError("Explicit mutation transport opt-in is required");
    if (typeof options.baseUrl !== "string" || options.baseUrl.trim() === "") throw new UpbitConfigurationError("Mutation transport requires an explicit endpoint");
    super(options);
  }

  async createOrderMutation(order: UpbitSubmitOrderRequest, signal?: AbortSignal): Promise<UpbitOrder> {
    const body = normalizeOrder(order);
    body.identifier = validateIdentifier(order.identifier ?? "");
    return this.request("/v1/orders", undefined, signal, "POST", body);
  }

  async cancelOrderMutation(reference: { readonly uuid?: string; readonly identifier?: string }, signal?: AbortSignal): Promise<UpbitOrder> {
    const query: Record<string, string> = reference.uuid
      ? { uuid: requiredText(reference.uuid, "Order UUID") }
      : { identifier: validateIdentifier(reference.identifier ?? "") };
    return this.request("/v1/order", query, signal, "DELETE");
  }
}

/** Upbit implementation of the durable execution contract. Ambiguous writes are never retried. */
export class UpbitExchangeExecutionPort implements ExchangeExecutionPort {
  public constructor(private readonly client: UpbitOrderMutationRestClient) {}

  async submitOrder(request: ExchangeSubmitOrderRequest): Promise<ExchangeSubmitOrderResult> {
    let upbitRequest: UpbitSubmitOrderRequest;
    try {
      upbitRequest = toUpbitOrderRequest(request);
    } catch {
      return { status: "REJECTED", reasonCode: "UPBIT_ORDER_REQUEST_INVALID" };
    }
    try {
      const order = await this.client.createOrderMutation(upbitRequest);
      const snapshot = toExchangeSnapshot(order, request);
      if (snapshot.state === "ACCEPTED" && snapshot.fills.length === 0) return { status: "ACCEPTED", exchangeOrderId: snapshot.exchangeOrderId! };
      return { status: "UNKNOWN", reasonCode: "UPBIT_SUBMIT_REQUIRES_RECONCILIATION" };
    } catch (error) {
      if (error instanceof LiveMutationDisabledError) return { status: "REJECTED", reasonCode: "UPBIT_MUTATION_DISABLED" };
      if (isDefiniteSubmitRejection(error)) return { status: "REJECTED", reasonCode: "UPBIT_ORDER_REJECTED" };
      return { status: "UNKNOWN", reasonCode: "UPBIT_SUBMIT_OUTCOME_UNKNOWN" };
    }
  }

  async cancelOrder(request: { readonly executionId: string; readonly clientOrderId: string; readonly exchangeOrderId: string | null }): Promise<ExchangeCancelOrderResult> {
    try {
      const order = await this.client.cancelOrderMutation(request.exchangeOrderId
        ? { uuid: request.exchangeOrderId }
        : { identifier: validateIdentifier(request.clientOrderId) });
      const snapshot = toExchangeSnapshot(order, request);
      const details = { fills: snapshot.fills, ...(snapshot.totalFee === undefined ? {} : { totalFee: snapshot.totalFee }), ...(snapshot.feeCurrency === undefined ? {} : { feeCurrency: snapshot.feeCurrency }) };
      if (snapshot.state === "CANCELED") return { status: "CANCELED", ...details };
      if (snapshot.state === "FILLED") return { status: "FILLED", ...details };
      if (snapshot.state === "PARTIALLY_FILLED") return { status: "PARTIALLY_FILLED", ...details };
      return { status: "UNKNOWN", reasonCode: "UPBIT_CANCEL_NOT_CONFIRMED" };
    } catch (error) {
      if (error instanceof LiveMutationDisabledError) return { status: "UNKNOWN", reasonCode: "UPBIT_MUTATION_DISABLED" };
      return { status: "UNKNOWN", reasonCode: "UPBIT_CANCEL_OUTCOME_UNKNOWN" };
    }
  }

  async getOrder(request: { readonly executionId: string; readonly clientOrderId: string; readonly exchangeOrderId: string | null }): Promise<ExchangeOrderSnapshot> {
    let order: UpbitOrder;
    try {
      order = request.exchangeOrderId
        ? await this.client.getOrder(request.exchangeOrderId)
        : await this.client.getOrderByIdentifier(validateIdentifier(request.clientOrderId));
    } catch (error) {
      if (error instanceof UpbitApiError && error.status === 404 && error.code === "order_not_found") throw new ExchangeOrderNotFoundError();
      throw error;
    }
    return toExchangeSnapshot(order, request);
  }
}

function toUpbitOrderRequest(request: ExchangeSubmitOrderRequest): UpbitSubmitOrderRequest {
  const market = requiredText(request.market, "Market");
  if (!/^[A-Z0-9]+-[A-Z0-9]+$/.test(market)) throw new UpbitConfigurationError("Invalid market");
  if (request.side !== "BUY" && request.side !== "SELL") throw new UpbitConfigurationError("Invalid side");
  const identifier = validateIdentifier(request.clientOrderId);
  if (request.orderType === "LIMIT") {
    if (request.requestedQuoteAmount !== null) throw new UpbitConfigurationError("limit orders cannot include requestedQuoteAmount");
    const limitOrder: UpbitSubmitOrderRequest = { market, side: request.side === "BUY" ? "bid" : "ask", ord_type: "limit", volume: requiredPositiveDecimal(request.requestedQuantity, "volume"), price: requiredPositiveDecimal(request.limitPrice, "price"), identifier };
    return request.side === "BUY" ? { ...limitOrder, time_in_force: "fok" } : limitOrder;
  }
  if (request.orderType !== "MARKET" || request.limitPrice !== null) throw new UpbitConfigurationError("Invalid market order shape");
  if (request.side === "BUY") {
    if (request.requestedQuantity !== null) throw new UpbitConfigurationError("market buys use requestedQuoteAmount");
    return { market, side: "bid", ord_type: "price", price: requiredPositiveDecimal(request.requestedQuoteAmount, "price"), identifier };
  }
  if (request.requestedQuoteAmount !== null) throw new UpbitConfigurationError("market sells use requestedQuantity");
  return { market, side: "ask", ord_type: "market", volume: requiredPositiveDecimal(request.requestedQuantity, "volume"), identifier };
}

function toExchangeSnapshot(order: UpbitOrder, identity: { readonly executionId: string; readonly clientOrderId: string; readonly exchangeOrderId?: string | null; readonly market?: string; readonly side?: "BUY" | "SELL" }): ExchangeOrderSnapshot {
  const uuid = requiredText(order.uuid, "Order UUID");
  const identifier = validateIdentifier(order.identifier ?? "");
  if (identifier !== identity.clientOrderId) throw new Error("UPBIT_ORDER_IDENTIFIER_MISMATCH");
  const market = requiredText(order.market, "Market");
  if (!/^[A-Z0-9]+-[A-Z0-9]+$/.test(market)) throw new Error("UPBIT_ORDER_MARKET_INVALID");
  if (order.side !== "bid" && order.side !== "ask") throw new Error("UPBIT_ORDER_SIDE_INVALID");
  if (identity.market !== undefined && market !== identity.market) throw new Error("UPBIT_ORDER_MARKET_MISMATCH");
  if (identity.side !== undefined && order.side !== (identity.side === "BUY" ? "bid" : "ask")) throw new Error("UPBIT_ORDER_SIDE_MISMATCH");
  const executedVolume = nonNegativeDecimal(order.executed_volume, "executed_volume");
  const paidFee = nonNegativeDecimal(order.paid_fee, "paid_fee");
  const trades = normalizeTrades(order.trades, order.trades_count, executedVolume, identity.executionId, market);
  const state = mapOrderState(order.state, executedVolume, trades.length);
  return Object.freeze({
    executionId: identity.executionId,
    exchangeOrderId: uuid,
    clientOrderId: identifier,
    state,
    fills: Object.freeze(trades),
    totalFee: paidFee,
    feeCurrency: market.split("-")[0]!,
  });
}

function normalizeTrades(trades: readonly UpbitOrderTrade[] | undefined, tradesCount: number, executedVolume: string, executionId: string, market: string): ExecutionFill[] {
  if (!Number.isSafeInteger(tradesCount) || tradesCount < 0) throw new Error("UPBIT_TRADE_COUNT_INVALID");
  if (trades !== undefined && !Array.isArray(trades)) throw new Error("UPBIT_TRADES_INVALID");
  const list = trades ?? [];
  if (list.length !== tradesCount || (compareDecimals(executedVolume, "0") > 0 && list.length === 0)) throw new Error("UPBIT_ORDER_FILLS_INCOMPLETE");
  const seen = new Set<string>();
  let sumVolume = "0";
  const fills = list.map((trade) => {
    const tradeId = requiredText(trade.uuid, "Trade UUID");
    if (seen.has(tradeId)) throw new Error("UPBIT_TRADE_ID_DUPLICATE");
    seen.add(tradeId);
    const quantity = positiveDecimal(trade.volume, "trade volume")!;
    const price = positiveDecimal(trade.price, "trade price")!;
    const executedAt = requiredText(trade.created_at, "Trade timestamp");
    if (!Number.isFinite(Date.parse(executedAt))) throw new Error("UPBIT_TRADE_TIMESTAMP_INVALID");
    const fee = trade.fee === undefined ? null : nonNegativeDecimal(trade.fee, "trade fee");
    sumVolume = addDecimals(sumVolume, quantity);
    return Object.freeze({ fillId: `${executionId}:${tradeId}`, executionId, exchangeTradeId: tradeId, quantity, price, fee, feeCurrency: fee === null ? null : market.split("-")[0]!, executedAt });
  });
  if (compareDecimals(sumVolume, executedVolume) !== 0) throw new Error("UPBIT_EXECUTED_VOLUME_MISMATCH");
  return fills;
}

function mapOrderState(state: string, executedVolume: string, fillCount: number): ExchangeOrderSnapshot["state"] {
  if (state === "done") {
    if (fillCount === 0 || compareDecimals(executedVolume, "0") <= 0) throw new Error("UPBIT_FILLED_ORDER_WITHOUT_FILLS");
    return "FILLED";
  }
  if (state === "cancel") return "CANCELED";
  if (state === "wait" || state === "watch") return compareDecimals(executedVolume, "0") > 0 ? "PARTIALLY_FILLED" : "ACCEPTED";
  throw new Error("UPBIT_ORDER_STATE_UNKNOWN");
}

function validateIdentifier(identifier: string): string {
  const value = requiredText(identifier, "Order identifier");
  if (value.length > 64 || !/^[A-Za-z0-9_-]+$/.test(value)) throw new UpbitConfigurationError("Order identifier must be 1-64 ASCII letters, numbers, underscores, or hyphens");
  return value;
}

function nonNegativeDecimal(value: string, name: string): string {
  if (typeof value !== "string") throw new Error(`INVALID_UPBIT_DECIMAL:${name}`);
  const normalized = value.trim();
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) throw new Error(`INVALID_UPBIT_DECIMAL:${name}`);
  return normalized;
}

function requiredPositiveDecimal(value: string | null, name: string): string {
  const normalized = positiveDecimal(value ?? undefined, name);
  if (!normalized) throw new UpbitConfigurationError(`${name} is required`);
  return normalized;
}

function addDecimals(left: string, right: string): string {
  const [leftInteger, leftFraction = ""] = left.split(".");
  const [rightInteger, rightFraction = ""] = right.split(".");
  const scale = Math.max(leftFraction.length, rightFraction.length);
  const total = BigInt(`${leftInteger}${leftFraction.padEnd(scale, "0")}`) + BigInt(`${rightInteger}${rightFraction.padEnd(scale, "0")}`);
  const digits = total.toString().padStart(scale + 1, "0");
  return scale === 0 ? digits : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

function compareDecimals(left: string, right: string): number {
  const [leftInteger, leftFraction = ""] = left.split(".");
  const [rightInteger, rightFraction = ""] = right.split(".");
  const scale = Math.max(leftFraction.length, rightFraction.length);
  const leftValue = BigInt(`${leftInteger}${leftFraction.padEnd(scale, "0")}`);
  const rightValue = BigInt(`${rightInteger}${rightFraction.padEnd(scale, "0")}`);
  return leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
}

function isDefiniteSubmitRejection(error: unknown): boolean {
  if (error instanceof UpbitConfigurationError) return true;
  if (!(error instanceof UpbitApiError)) return false;
  if (error.code?.toLowerCase().includes("identifier")) return false;
  // Only documented order-response classes prove that no order was created.
  // Timeouts, throttles and other statuses may arrive after the venue accepted the request.
  return [400, 401, 403, 404].includes(error.status);
}

function normalizeRequestTimeout(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new UpbitConfigurationError("requestTimeoutMs must be a positive safe integer");
  return value;
}

function requiredText(value: string, name: string): string { const normalized = value.trim(); if (!normalized) throw new UpbitConfigurationError(`${name} is required`); return normalized; }
function positiveInteger(value: number, name: string): string { if (!Number.isSafeInteger(value) || value < 1) throw new UpbitConfigurationError(`${name} must be a positive integer`); return String(value); }
function positiveDecimal(value: string | undefined, name: string): string | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(normalized) || /^0(?:\.0+)?$/.test(normalized)) throw new UpbitConfigurationError(`${name} must be a positive decimal string`);
  return normalized;
}
function normalizeOrder(order: UpbitSubmitOrderRequest): Record<string, string> {
  const market = requiredText(order.market, "Market");
  if (!/^[A-Z0-9]+-[A-Z0-9]+$/.test(market)) throw new UpbitConfigurationError("Market must use quote-base format such as KRW-BTC");
  if (order.side !== "bid" && order.side !== "ask") throw new UpbitConfigurationError("side must be bid or ask");
  if (!["limit", "price", "market", "best"].includes(order.ord_type)) throw new UpbitConfigurationError("Unsupported order type");
  const volume = positiveDecimal(order.volume, "volume");
  const price = positiveDecimal(order.price, "price");
  if (order.ord_type === "limit" && (!volume || !price)) throw new UpbitConfigurationError("limit order requires volume and price");
  if (order.ord_type === "price" && (order.side !== "bid" || !price || volume)) throw new UpbitConfigurationError("price order is a market buy and requires price only");
  if (order.ord_type === "market" && (order.side !== "ask" || !volume || price)) throw new UpbitConfigurationError("market order is a market sell and requires volume only");
  if (order.ord_type === "best" && !volume && !price) throw new UpbitConfigurationError("best order requires volume or price");
  if (order.time_in_force === "post_only" && order.smp_type) throw new UpbitConfigurationError("post_only cannot be combined with smp_type");
  const body: Record<string, string> = { market, side: order.side, ord_type: order.ord_type };
  if (volume) body.volume = volume;
  if (price) body.price = price;
  if (order.identifier?.trim()) body.identifier = order.identifier.trim();
  if (order.time_in_force) body.time_in_force = order.time_in_force;
  if (order.smp_type) body.smp_type = order.smp_type;
  return body;
}
function parseJson(text: string, status: number): unknown { if (!text) return null; try { return JSON.parse(text) as unknown; } catch { throw new UpbitApiError(status, "invalid_json", "Upbit returned invalid JSON", false); } }
function parseRetryAfter(value: string | null): number | undefined { if (!value) return undefined; const seconds = Number(value); return Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds * 1_000, 60_000) : undefined; }
