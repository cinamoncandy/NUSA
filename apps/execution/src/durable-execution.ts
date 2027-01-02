import { randomUUID } from "node:crypto";

export type ExecutionState =
  | "INTENT_CREATED" | "RISK_APPROVED" | "RISK_REJECTED" | "QUEUED" | "SUBMITTING"
  | "ACCEPTED" | "REJECTED" | "SUBMISSION_UNKNOWN" | "PARTIALLY_FILLED" | "FILLED"
  | "CANCEL_REQUESTED" | "CANCELING" | "CANCELED" | "EXPIRED"
  | "RECONCILIATION_REQUIRED" | "RECONCILED";

export type ReconciliationStatus = "NOT_REQUIRED" | "PENDING" | "MATCH" | "DIFF" | "UNKNOWN";
export interface ExecutionRecord {
  readonly executionId: string; readonly clientOrderId: string; readonly strategyId: string;
  readonly signalId: string | null; readonly exchange: "UPBIT"; readonly market: string;
  readonly side: "BUY" | "SELL"; readonly orderType: "MARKET" | "LIMIT";
  readonly requestedQuantity: string | null; readonly requestedQuoteAmount: string | null;
  readonly limitPrice: string | null; readonly state: ExecutionState;
  readonly exchangeOrderId: string | null; readonly submittedQuantity: string | null;
  readonly filledQuantity: string; readonly remainingQuantity: string | null;
  readonly averageFillPrice: string | null; readonly totalFee: string | null; readonly feeCurrency: string | null;
  readonly riskDecisionId: string | null; readonly reconciliationStatus: ReconciliationStatus;
  readonly createdAt: string; readonly updatedAt: string; readonly submittedAt: string | null;
  readonly acceptedAt: string | null; readonly completedAt: string | null; readonly version: number;
}
export interface ExecutionTransition { readonly transitionId: string; readonly executionId: string; readonly fromState: ExecutionState | null; readonly toState: ExecutionState; readonly reasonCode: string; readonly metadata: Readonly<Record<string, unknown>>; readonly createdAt: string; readonly sequence: number; }
export interface ExecutionFill { readonly fillId: string; readonly executionId: string; readonly exchangeTradeId: string; readonly quantity: string; readonly price: string; readonly fee: string | null; readonly feeCurrency: string | null; readonly executedAt: string; }
export interface CreateExecutionIntent { readonly strategyId: string; readonly signalId?: string | null; readonly market: string; readonly side: "BUY" | "SELL"; readonly orderType: "MARKET" | "LIMIT"; readonly requestedQuantity?: string | null; readonly requestedQuoteAmount?: string | null; readonly limitPrice?: string | null; readonly createdAt?: string; }
export interface ExchangeSubmitOrderRequest { readonly executionId: string; readonly clientOrderId: string; readonly market: string; readonly side: "BUY" | "SELL"; readonly orderType: "MARKET" | "LIMIT"; readonly requestedQuantity: string | null; readonly requestedQuoteAmount: string | null; readonly limitPrice: string | null; }
export type ExchangeSubmitOrderResult = Readonly<{ status: "ACCEPTED"; exchangeOrderId: string }> | Readonly<{ status: "REJECTED"; reasonCode: string }> | Readonly<{ status: "UNKNOWN"; reasonCode: string }>;
export interface ExchangeOrderSnapshot { readonly executionId: string; readonly exchangeOrderId: string | null; readonly clientOrderId: string | null; readonly state: "ACCEPTED" | "PARTIALLY_FILLED" | "FILLED" | "CANCELED" | "REJECTED" | "EXPIRED"; readonly fills: readonly ExecutionFill[]; readonly totalFee?: string | null; readonly feeCurrency?: string | null; }
export type ExchangeCancelOrderResult = Readonly<{ status: "CANCELED" | "FILLED" | "PARTIALLY_FILLED"; readonly fills?: readonly ExecutionFill[]; readonly totalFee?: string | null; readonly feeCurrency?: string | null }> | Readonly<{ status: "UNKNOWN"; reasonCode: string }>;
export interface ExchangeExecutionPort { submitOrder(request: ExchangeSubmitOrderRequest): Promise<ExchangeSubmitOrderResult>; cancelOrder(request: { readonly executionId: string; readonly clientOrderId: string; readonly exchangeOrderId: string | null }): Promise<ExchangeCancelOrderResult>; getOrder(request: { readonly executionId: string; readonly clientOrderId: string; readonly exchangeOrderId: string | null }): Promise<ExchangeOrderSnapshot>; }
export class LiveMutationDisabledError extends Error { public constructor() { super("LIVE_MUTATION_DISABLED"); this.name = "LiveMutationDisabledError"; } }
/** A getOrder response proving that the venue has no order for the requested identifier. */
export class ExchangeOrderNotFoundError extends Error { public constructor() { super("EXCHANGE_ORDER_NOT_FOUND"); this.name = "ExchangeOrderNotFoundError"; } }
export class DisabledExchangeExecutionPort implements ExchangeExecutionPort { public readonly productionMutationAllowed = false as const; submitOrder(): Promise<ExchangeSubmitOrderResult> { return Promise.reject(new LiveMutationDisabledError()); } cancelOrder(): Promise<ExchangeCancelOrderResult> { return Promise.reject(new LiveMutationDisabledError()); } getOrder(): Promise<ExchangeOrderSnapshot> { return Promise.reject(new Error("LIVE_LOOKUP_UNAVAILABLE")); } }
export class FakeExchangeExecutionPort implements ExchangeExecutionPort { public readonly testOnly = true as const; public submitCalls = 0; public cancelCalls = 0; public constructor(private readonly submitResult: ExchangeSubmitOrderResult, private readonly cancelResult: ExchangeCancelOrderResult = { status: "CANCELED" }, private readonly snapshot?: ExchangeOrderSnapshot) {} submitOrder(): Promise<ExchangeSubmitOrderResult> { this.submitCalls += 1; return Promise.resolve(this.submitResult); } cancelOrder(): Promise<ExchangeCancelOrderResult> { this.cancelCalls += 1; return Promise.resolve(this.cancelResult); } getOrder(request: { readonly executionId: string; readonly clientOrderId: string; readonly exchangeOrderId: string | null }): Promise<ExchangeOrderSnapshot> { return Promise.resolve(this.snapshot ?? { executionId: request.executionId, exchangeOrderId: request.exchangeOrderId, clientOrderId: request.clientOrderId, state: "ACCEPTED", fills: [] }); } }

const transitions: Readonly<Record<ExecutionState, readonly ExecutionState[]>> = {
  INTENT_CREATED: ["RISK_APPROVED", "RISK_REJECTED"], RISK_APPROVED: ["QUEUED"], QUEUED: ["SUBMITTING", "CANCELED"],
  SUBMITTING: ["ACCEPTED", "REJECTED", "SUBMISSION_UNKNOWN", "PARTIALLY_FILLED", "FILLED", "CANCELED", "EXPIRED", "RECONCILIATION_REQUIRED"], ACCEPTED: ["PARTIALLY_FILLED", "FILLED", "CANCEL_REQUESTED", "CANCELED", "EXPIRED", "RECONCILIATION_REQUIRED"],
  PARTIALLY_FILLED: ["PARTIALLY_FILLED", "FILLED", "CANCEL_REQUESTED", "CANCELED", "EXPIRED", "RECONCILIATION_REQUIRED"], CANCEL_REQUESTED: ["CANCELING", "RECONCILIATION_REQUIRED"],
  CANCELING: ["CANCEL_REQUESTED", "CANCELED", "FILLED", "PARTIALLY_FILLED", "REJECTED", "EXPIRED", "SUBMISSION_UNKNOWN", "RECONCILIATION_REQUIRED"], SUBMISSION_UNKNOWN: ["ACCEPTED", "PARTIALLY_FILLED", "FILLED", "REJECTED", "CANCELED", "EXPIRED", "RECONCILIATION_REQUIRED"],
  RECONCILIATION_REQUIRED: ["RECONCILED", "ACCEPTED", "PARTIALLY_FILLED", "FILLED", "CANCEL_REQUESTED", "CANCELED", "REJECTED", "EXPIRED"],
  RISK_REJECTED: [], REJECTED: [], FILLED: [], CANCELED: [], EXPIRED: [], RECONCILED: []
};
export function allowedExecutionTransitions(): Readonly<Record<ExecutionState, readonly ExecutionState[]>> { return transitions; }
export function assertExecutionTransition(from: ExecutionState, to: ExecutionState): void { if (from === to) return; if (!transitions[from].includes(to)) throw new Error(`INVALID_EXECUTION_TRANSITION:${from}->${to}`); }
function decimal(value: string | null | undefined, name: string): void { if (value != null && (!/^\d+(?:\.\d+)?$/.test(value) || value === "0")) throw new Error(`INVALID_DECIMAL:${name}`); }
function nonNegativeDecimal(value: string | null | undefined, name: string): void { if (value != null && !/^\d+(?:\.\d+)?$/.test(value)) throw new Error(`INVALID_DECIMAL:${name}`); }
function iso(value?: string): string { const x = value ?? new Date().toISOString(); if (Number.isNaN(Date.parse(x))) throw new Error("INVALID_TIMESTAMP"); return x; }
function sum(a: string, b: string): string { const [ai, af = ""] = a.split("."); const [bi, bf = ""] = b.split("."); const scale = Math.max(af.length, bf.length); const n = BigInt(`${ai}${af.padEnd(scale, "0")}`) + BigInt(`${bi}${bf.padEnd(scale, "0")}`); const s = n.toString().padStart(scale + 1, "0"); return scale === 0 ? s : `${s.slice(0, -scale)}.${s.slice(-scale)}`.replace(/\.0+$/, ""); }
function compareDecimal(a: string, b: string): number { const [ai, af = ""] = a.split("."); const [bi, bf = ""] = b.split("."); const scale = Math.max(af.length, bf.length); const left = BigInt(`${ai}${af.padEnd(scale, "0")}`); const right = BigInt(`${bi}${bf.padEnd(scale, "0")}`); return left < right ? -1 : left > right ? 1 : 0; }
function subtractDecimal(a: string, b: string): string { const [ai, af = ""] = a.split("."); const [bi, bf = ""] = b.split("."); const scale = Math.max(af.length, bf.length); const value = BigInt(`${ai}${af.padEnd(scale, "0")}`) - BigInt(`${bi}${bf.padEnd(scale, "0")}`); if (value < 0n) throw new Error("NEGATIVE_DECIMAL_RESULT"); const digits = value.toString().padStart(scale + 1, "0"); if (scale === 0) return digits; const fraction = digits.slice(-scale).replace(/0+$/, ""); return fraction ? `${digits.slice(0, -scale)}.${fraction}` : digits.slice(0, -scale); }
/** Canonical decimal form so "0.10" and "0.1" compare equal. Exchange fill quantities arrive in arbitrary scales; a raw string comparison would wedge the execution in PARTIALLY_FILLED forever. */
function canonicalDecimal(value: string): string { if (!value.includes(".")) return value; const [head, tail] = value.split("."); const trimmed = tail.replace(/0+$/, ""); return trimmed === "" ? head : `${head}.${trimmed}`; }
function createRecord(input: CreateExecutionIntent, now: string): ExecutionRecord { decimal(input.requestedQuantity, "requestedQuantity"); decimal(input.requestedQuoteAmount, "requestedQuoteAmount"); decimal(input.limitPrice, "limitPrice"); return Object.freeze({ executionId: randomUUID(), clientOrderId: `nusa_${Date.now()}_${randomUUID().replaceAll("-", "")}`, strategyId: input.strategyId, signalId: input.signalId ?? null, exchange: "UPBIT", market: input.market, side: input.side, orderType: input.orderType, requestedQuantity: input.requestedQuantity ?? null, requestedQuoteAmount: input.requestedQuoteAmount ?? null, limitPrice: input.limitPrice ?? null, state: "INTENT_CREATED", exchangeOrderId: null, submittedQuantity: null, filledQuantity: "0", remainingQuantity: input.requestedQuantity ?? null, averageFillPrice: null, totalFee: null, feeCurrency: null, riskDecisionId: null, reconciliationStatus: "NOT_REQUIRED", createdAt: now, updatedAt: now, submittedAt: null, acceptedAt: null, completedAt: null, version: 1 } as ExecutionRecord); }

export interface ExecutionRepository { get(id: string): ExecutionRecord | null; getByClientOrderId(id: string): ExecutionRecord | null; save(record: ExecutionRecord, transition: ExecutionTransition): ExecutionRecord; transitions(id: string): readonly ExecutionTransition[]; fills(id: string): readonly ExecutionFill[]; appendFill(fill: ExecutionFill): void; listActive(): readonly ExecutionRecord[]; }
export class InMemoryExecutionRepository implements ExecutionRepository {
  private readonly records = new Map<string, ExecutionRecord>(); private readonly history = new Map<string, ExecutionTransition[]>(); private readonly fillMap = new Map<string, ExecutionFill[]>();
  get(id: string): ExecutionRecord | null { return this.records.get(id) ?? null; } getByClientOrderId(id: string): ExecutionRecord | null { return [...this.records.values()].find(x => x.clientOrderId === id) ?? null; }
  save(record: ExecutionRecord, transition: ExecutionTransition): ExecutionRecord { const old = this.records.get(record.executionId); if (old) { assertExecutionTransition(old.state, record.state); if (record.version !== old.version + 1) throw new Error("EXECUTION_VERSION_CONFLICT"); } else if (transition.fromState !== null || transition.sequence !== 1) throw new Error("INVALID_INITIAL_TRANSITION"); this.records.set(record.executionId, Object.freeze({ ...record })); const list = this.history.get(record.executionId) ?? []; if (list.some(x => x.sequence === transition.sequence)) throw new Error("DUPLICATE_TRANSITION_SEQUENCE"); list.push(Object.freeze(transition)); this.history.set(record.executionId, list); return record; }
  transitions(id: string): readonly ExecutionTransition[] { return Object.freeze([...(this.history.get(id) ?? [])]); } fills(id: string): readonly ExecutionFill[] { return Object.freeze([...(this.fillMap.get(id) ?? [])]); }
  appendFill(fill: ExecutionFill): void { const list = this.fillMap.get(fill.executionId) ?? []; const dupe = list.find(x => x.exchangeTradeId === fill.exchangeTradeId); if (dupe !== undefined) { if (dupe.quantity !== fill.quantity || dupe.price !== fill.price || dupe.fee !== fill.fee || dupe.feeCurrency !== fill.feeCurrency || dupe.executedAt !== fill.executedAt) throw new Error("EXECUTION_FILL_CONFLICT"); return; } decimal(fill.quantity, "fillQuantity"); decimal(fill.price, "fillPrice"); nonNegativeDecimal(fill.fee, "fillFee"); if (fill.feeCurrency !== null && !fill.feeCurrency.trim()) throw new Error("INVALID_FEE_CURRENCY"); list.push(Object.freeze(fill)); this.fillMap.set(fill.executionId, list); }
  listActive(): readonly ExecutionRecord[] { return Object.freeze([...this.records.values()].filter(x => !["RISK_REJECTED", "REJECTED", "FILLED", "CANCELED", "EXPIRED", "RECONCILED"].includes(x.state))); }
}

export class ExecutionService {
  public constructor(private readonly repository: ExecutionRepository, private readonly port: ExchangeExecutionPort = new DisabledExchangeExecutionPort(), private readonly productionMutationAllowed = false,
    /** null keeps ambiguous submissions active; configure only above transport timeout and documented venue visibility delay. */
    private readonly neverArrivedAfterMs: number | null = null) {
    if (neverArrivedAfterMs !== null && (!Number.isSafeInteger(neverArrivedAfterMs) || neverArrivedAfterMs < 0)) throw new Error("INVALID_NEVER_ARRIVED_AFTER");
  }
  private transition(record: ExecutionRecord, state: ExecutionState, reasonCode: string, metadata: Readonly<Record<string, unknown>> = {}, patch: Partial<ExecutionRecord> = {}): ExecutionRecord { assertExecutionTransition(record.state, state); const now = new Date().toISOString(); const next = Object.freeze({ ...record, ...patch, state, updatedAt: now, version: record.version + 1, submittedAt: state === "SUBMITTING" ? now : record.submittedAt, acceptedAt: state === "ACCEPTED" ? now : record.acceptedAt, completedAt: ["RISK_REJECTED", "REJECTED", "FILLED", "CANCELED", "EXPIRED", "RECONCILED"].includes(state) ? now : record.completedAt, reconciliationStatus: state === "RECONCILIATION_REQUIRED" ? "PENDING" : record.reconciliationStatus }); const event: ExecutionTransition = Object.freeze({ transitionId: randomUUID(), executionId: record.executionId, fromState: record.state, toState: state, reasonCode, metadata, createdAt: now, sequence: this.repository.transitions(record.executionId).length + 1 }); return this.repository.save(next, event); }
  async createIntent(input: CreateExecutionIntent): Promise<ExecutionRecord> { if (!input.strategyId || !input.market) throw new Error("INVALID_EXECUTION_INTENT"); const now = iso(input.createdAt); const record = createRecord(input, now); if (this.repository.getByClientOrderId(record.clientOrderId)) throw new Error("DUPLICATE_CLIENT_ORDER_ID"); return this.repository.save(record, { transitionId: randomUUID(), executionId: record.executionId, fromState: null, toState: record.state, reasonCode: "INTENT_CREATED", metadata: {}, createdAt: now, sequence: 1 }); }
  async approveRisk(id: string, riskDecisionId: string): Promise<ExecutionRecord> { const r = this.require(id); return this.transition(r, "RISK_APPROVED", "RISK_APPROVED", { riskDecisionId }, { riskDecisionId }); }
  async rejectRisk(id: string, riskDecisionId: string, reasonCode: string): Promise<ExecutionRecord> { const r = this.require(id); return this.transition(r, "RISK_REJECTED", reasonCode, {}, { riskDecisionId }); }
  async queue(id: string): Promise<ExecutionRecord> { return this.transition(this.require(id), "QUEUED", "QUEUED"); }
  async submit(id: string): Promise<ExecutionRecord> { const r = this.require(id); if (r.state !== "QUEUED") throw new Error("SUBMIT_REQUIRES_QUEUED"); if (!this.productionMutationAllowed || this.port instanceof DisabledExchangeExecutionPort) throw new LiveMutationDisabledError(); const submitting = this.transition(r, "SUBMITTING", "SUBMIT_STARTED"); try { const result = await this.port.submitOrder({ executionId: submitting.executionId, clientOrderId: submitting.clientOrderId, market: submitting.market, side: submitting.side, orderType: submitting.orderType, requestedQuantity: submitting.requestedQuantity, requestedQuoteAmount: submitting.requestedQuoteAmount, limitPrice: submitting.limitPrice }); if (result.status === "ACCEPTED") { if (!result.exchangeOrderId.trim()) return this.transition(submitting, "SUBMISSION_UNKNOWN", "EXCHANGE_ORDER_ID_MISSING"); return this.transition({ ...submitting, exchangeOrderId: result.exchangeOrderId }, "ACCEPTED", "EXCHANGE_ACCEPTED"); } if (result.status === "REJECTED") return this.transition(submitting, "REJECTED", result.reasonCode); return this.transition(submitting, "SUBMISSION_UNKNOWN", result.reasonCode); } catch { return this.transition(submitting, "SUBMISSION_UNKNOWN", "SUBMISSION_OUTCOME_UNKNOWN"); } }
  async requestCancel(id: string): Promise<ExecutionRecord> { return this.transition(this.require(id), "CANCEL_REQUESTED", "CANCEL_REQUESTED"); }
  async cancel(id: string): Promise<ExecutionRecord> {
    const r = this.require(id);
    if (r.state !== "CANCEL_REQUESTED") throw new Error("CANCEL_REQUIRES_REQUEST");
    const canceling = this.transition(r, "CANCELING", "CANCEL_STARTED");
    let result: ExchangeCancelOrderResult;
    try {
      result = await this.port.cancelOrder({ executionId: canceling.executionId, clientOrderId: canceling.clientOrderId, exchangeOrderId: canceling.exchangeOrderId });
    } catch {
      return this.transition(canceling, "SUBMISSION_UNKNOWN", "CANCEL_OUTCOME_UNKNOWN", { cancelIntent: true });
    }
    if (result.status === "UNKNOWN") return this.transition(canceling, "RECONCILIATION_REQUIRED", result.reasonCode, { cancelIntent: true });
    let current = canceling;
    for (const fill of result.fills ?? []) {
      if (fill.executionId !== current.executionId) return this.transition(current, "RECONCILIATION_REQUIRED", "CANCEL_FILL_IDENTITY_MISMATCH", { cancelIntent: true });
      this.repository.appendFill(fill);
      current = this.applyFills(current);
    }
    const feePatch = result.totalFee === undefined ? {} : { totalFee: result.totalFee, feeCurrency: result.feeCurrency ?? null };
    if (result.status === "CANCELED") {
      if (current.state === "FILLED") return this.transition(current, "FILLED", "CANCEL_RACE_FILLED", {}, feePatch);
      return this.transition(current, "CANCELED", "CANCEL_CONFIRMED", {}, feePatch);
    }
    if (result.status === "FILLED") return this.transition(current, "FILLED", "CANCEL_RACE_FILLED", {}, feePatch);
    if (result.status === "PARTIALLY_FILLED") {
      if (current.state === "FILLED") return current;
      return this.transition(current, "CANCEL_REQUESTED", "CANCEL_ORDER_STILL_OPEN", { cancelIntent: true }, feePatch);
    }
    throw new Error("INVALID_CANCEL_RESULT");
  }
  async reconcile(id: string): Promise<ExecutionRecord> {
    const r = this.require(id);
    if (!["SUBMITTING", "SUBMISSION_UNKNOWN", "RECONCILIATION_REQUIRED", "ACCEPTED", "PARTIALLY_FILLED", "CANCELING"].includes(r.state)) throw new Error("RECONCILIATION_NOT_REQUIRED");
    const cancelIntent = this.hasPendingCancel(r);
    let snapshot: ExchangeOrderSnapshot;
    try {
      snapshot = await this.port.getOrder({ executionId: r.executionId, clientOrderId: r.clientOrderId, exchangeOrderId: r.exchangeOrderId });
    } catch (error) {
      if (error instanceof ExchangeOrderNotFoundError && this.neverArrived(r)) return this.transition(r, "REJECTED", "NEVER_ARRIVED");
      if (r.state === "SUBMITTING") return this.transition(r, "SUBMISSION_UNKNOWN", "SUBMISSION_RECONCILIATION_UNAVAILABLE");
      throw new Error("EXCHANGE_RECONCILIATION_UNAVAILABLE");
    }
    if (!Array.isArray(snapshot.fills)) return this.transition(r, "RECONCILIATION_REQUIRED", "RECONCILIATION_PAYLOAD_INVALID", cancelIntent ? { cancelIntent: true } : {});
    if (snapshot.executionId !== r.executionId || snapshot.clientOrderId !== r.clientOrderId || (r.exchangeOrderId !== null && snapshot.exchangeOrderId !== r.exchangeOrderId)) {
      return this.transition(r, "RECONCILIATION_REQUIRED", "RECONCILIATION_DIFF", cancelIntent ? { cancelIntent: true } : {});
    }
    let target: ExecutionState;
    switch (snapshot.state) {
      case "ACCEPTED": target = "ACCEPTED"; break;
      case "PARTIALLY_FILLED": target = "PARTIALLY_FILLED"; break;
      case "FILLED": target = "FILLED"; break;
      case "CANCELED": target = "CANCELED"; break;
      case "REJECTED": target = "REJECTED"; break;
      case "EXPIRED": target = "EXPIRED"; break;
      default: return this.transition(r, "RECONCILIATION_REQUIRED", "RECONCILIATION_STATE_INVALID", cancelIntent ? { cancelIntent: true } : {});
    }
    let current = r;
    for (const fill of snapshot.fills) {
      if (fill.executionId !== r.executionId) return this.transition(current, "RECONCILIATION_REQUIRED", "RECONCILIATION_FILL_IDENTITY_MISMATCH", cancelIntent ? { cancelIntent: true } : {});
      this.repository.appendFill(fill);
      current = this.applyFills(current);
    }
    if (cancelIntent && (target === "ACCEPTED" || target === "PARTIALLY_FILLED")) target = "CANCEL_REQUESTED";
    if (current.state === "FILLED" && target === "CANCELED") target = "FILLED";
    if (snapshot.totalFee != null) nonNegativeDecimal(snapshot.totalFee, "totalFee");
    if (snapshot.feeCurrency != null && !snapshot.feeCurrency.trim()) return this.transition(current, "RECONCILIATION_REQUIRED", "RECONCILIATION_FEE_CURRENCY_INVALID", cancelIntent ? { cancelIntent: true } : {});
    const feePatch = snapshot.totalFee === undefined ? {} : { totalFee: snapshot.totalFee, feeCurrency: snapshot.feeCurrency ?? null };
    return this.transition(current, target, "RECONCILIATION_MATCH", target === "CANCEL_REQUESTED" ? { cancelIntent: true } : {}, { ...feePatch, exchangeOrderId: snapshot.exchangeOrderId ?? current.exchangeOrderId });
  }
  async addFill(fill: ExecutionFill): Promise<ExecutionRecord> { const r = this.require(fill.executionId); this.repository.appendFill(fill); return this.applyFills(r); }
  getExecution(id: string): Promise<ExecutionRecord | null> { return Promise.resolve(this.repository.get(id)); } listActiveExecutions(): Promise<readonly ExecutionRecord[]> { return Promise.resolve(this.repository.listActive()); }
  async replayRecovery(): Promise<readonly ExecutionRecord[]> { const active = this.repository.listActive(); const recovered: ExecutionRecord[] = []; for (const record of active) { if (record.state === "CANCEL_REQUESTED") { try { recovered.push(await this.cancel(record.executionId)); } catch { recovered.push(record); } } else if (["SUBMITTING", "SUBMISSION_UNKNOWN", "ACCEPTED", "PARTIALLY_FILLED", "CANCELING", "RECONCILIATION_REQUIRED"].includes(record.state)) { try { recovered.push(await this.reconcile(record.executionId)); } catch { recovered.push(record); } } } return Object.freeze(recovered); }
  /** Close only work that provably never crossed the exchange boundary. */
  async closeNeverSent(id: string): Promise<ExecutionRecord> { let r = this.require(id); if (r.state === "INTENT_CREATED") return this.transition(r, "RISK_REJECTED", "NEVER_SENT"); if (r.state === "RISK_APPROVED") r = this.transition(r, "QUEUED", "NEVER_SENT"); if (r.state !== "QUEUED") throw new Error("EXECUTION_WAS_SENT"); return this.transition(r, "CANCELED", "NEVER_SENT"); }
  private neverArrived(r: ExecutionRecord): boolean { return this.neverArrivedAfterMs !== null && (r.state === "SUBMITTING" || r.state === "SUBMISSION_UNKNOWN") && r.exchangeOrderId === null && r.submittedAt !== null && this.repository.fills(r.executionId).length === 0 && Date.now() - Date.parse(r.submittedAt) >= this.neverArrivedAfterMs; }
  private hasPendingCancel(record: ExecutionRecord): boolean { if (record.state === "CANCELING") return true; if (record.state !== "RECONCILIATION_REQUIRED" && record.state !== "SUBMISSION_UNKNOWN") return false; const last = this.repository.transitions(record.executionId).at(-1); return last?.metadata.cancelIntent === true; }
  private applyFills(record: ExecutionRecord): ExecutionRecord { const fills = this.repository.fills(record.executionId); const quantity = fills.reduce((x, f) => sum(x, f.quantity), "0"); if (record.requestedQuantity != null && compareDecimal(quantity, record.requestedQuantity) > 0) throw new Error("EXECUTION_OVERFILL"); const target = record.requestedQuantity != null && canonicalDecimal(quantity) === canonicalDecimal(record.requestedQuantity) ? "FILLED" : "PARTIALLY_FILLED" as ExecutionState; const priced = fills.reduce((x, f) => x + Number(f.quantity) * Number(f.price), 0); const qty = Number(quantity); const fees = fills.filter((f) => f.fee !== null); const currencies = [...new Set(fees.map((f) => f.feeCurrency).filter((x): x is string => x !== null))]; const feeCurrencyKnown = fees.length > 0 && fees.every((f) => f.feeCurrency !== null) && currencies.length === 1; const totalFee = fees.length === 0 ? record.totalFee : feeCurrencyKnown ? fees.reduce((x, f) => sum(x, f.fee!), "0") : null; const feeCurrency = fees.length === 0 ? record.feeCurrency : feeCurrencyKnown ? currencies[0] ?? null : null; return this.transition(record, target, target === "FILLED" ? "FILL_COMPLETE" : "FILL_PARTIAL", {}, { filledQuantity: quantity, averageFillPrice: Number.isFinite(priced / qty) ? String(priced / qty) : null, remainingQuantity: record.requestedQuantity == null ? null : subtractDecimal(record.requestedQuantity, quantity), totalFee, feeCurrency }); }
  private require(id: string): ExecutionRecord { const record = this.repository.get(id); if (!record) throw new Error("EXECUTION_NOT_FOUND"); return record; }
}
