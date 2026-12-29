export type OrderHistoryFilter = "ALL" | "FILLED" | "CANCELLED";
export type OrderHistorySort = "TIME_DESC" | "TIME_ASC" | "PRICE_DESC" | "QUANTITY_DESC";
export type OrderHistoryStatus = "FILLED" | "CANCELLED" | "OPEN" | "FAILED";
export type OrderHistoryPeriod = "ALL" | "TODAY" | "7D" | "30D";

/** Shown wherever a commissioning order, fill or P&L appears (design section 5/6 C6): a machinery check, never evidence about a strategy. */
export const COMMISSIONING_LABEL = "시운전 · 전략 증거 아님";
export const ORDER_HISTORY_TRUNCATION_FALLBACK_LIMIT = 750;

/**
 * Prefer an explicit server truncation marker. The count fallback is only a warning heuristic;
 * a byte-bounded server response can be shorter than this threshold without a marker.
 */
export function shouldWarnAboutOrderHistoryTruncation(rawOrders: readonly unknown[], serverTruncated?: unknown): boolean {
  if (serverTruncated === true) return true;
  if (serverTruncated === false) return false;
  return rawOrders.length >= ORDER_HISTORY_TRUNCATION_FALLBACK_LIMIT;
}

/**
 * True for a row that carries any commissioning marker: any permitClass other than the statistical PERMIT, a grantId, an account id that is not a strategy PAPER account, or a commissioning
 * object. FAIL CLOSED: a marker of an unexpected type still counts, so an odd row is labelled and kept out of strategy summaries rather than shown as a
 * strategy row. A plain strategy row carries none of these fields.
 */
export function isCommissioningMarked(row: unknown): boolean {
  if (row === null || typeof row !== "object") return false;
  const r = row as Record<string, unknown>;
  if (r.permitClass !== undefined && !(typeof r.permitClass === "string" && ["PERMIT", "STATISTICAL"].includes(r.permitClass.trim().toUpperCase()))) return true;
  if (r.grantId !== undefined && r.grantId !== null) return true;
  if (r.commissioning !== undefined && r.commissioning !== null) return true;
  // A row from any account that is not a strategy PAPER account (paper-default, paper-krw-<capital>) is not strategy evidence.
  if (r.accountId !== undefined && !(typeof r.accountId === "string" && /^paper-(?:default|krw-[0-9_]+)$/.test(r.accountId))) return true;
  return false;
}

export interface OrderHistoryEntry {
  /** Present (true) only for a commissioning order, so a stored strategy record keeps its exact shape and checksum: the view labels it COMMISSIONING_LABEL and strategy summaries never count it. */
  readonly commissioning?: true;
  readonly id: string;
  readonly market: string;
  readonly side: "BUY" | "SELL";
  readonly quantity: number;
  readonly price: number;
  readonly fee: number;
  readonly filledAt: string;
  readonly status: OrderHistoryStatus;
  readonly fills: readonly { readonly id: string; readonly quantity: number; readonly price: number; readonly filledAt: string }[];
}

export interface OrderHistoryViewModel {
  readonly state: "LOADING" | "EMPTY" | "READY" | "ERROR";
  readonly error: string | null;
  readonly query: string;
  readonly filter: OrderHistoryFilter;
  readonly sort: OrderHistorySort;
  readonly page: number;
  readonly pageCount: number;
  readonly total: number;
  readonly orders: readonly OrderHistoryEntry[];
  readonly period: OrderHistoryPeriod;
}

const freeze = <T>(value: T): Readonly<T> => Object.freeze(value);
const marketPattern = /^[A-Z0-9]+-[A-Z0-9]+$/;
const statuses = new Set<OrderHistoryStatus>(["FILLED", "CANCELLED", "OPEN", "FAILED"]);

function validDate(value: string): boolean {
  return value.length > 0 && Number.isFinite(Date.parse(value));
}

export function parseOrderHistory(raw: unknown): readonly OrderHistoryEntry[] {
  if (!Array.isArray(raw)) throw new Error("order history is invalid");
  const entries = raw.map((value, index) => {
    if (value === null || typeof value !== "object") throw new Error(`order ${index} is invalid`);
    const row = value as Record<string, unknown>;
    const id = typeof row.id === "string" ? row.id.trim() : "";
    const market = typeof row.market === "string" ? row.market.trim().toUpperCase() : "";
    const side = row.side;
    const status = row.status === undefined ? "FILLED" : row.status;
    if (!id || !marketPattern.test(market) || (side !== "BUY" && side !== "SELL") || !statuses.has(status as OrderHistoryStatus) || !Number.isFinite(row.quantity) || (row.quantity as number) <= 0 || !Number.isFinite(row.price) || (row.price as number) <= 0 || !Number.isFinite(row.fee) || (row.fee as number) < 0 || typeof row.filledAt !== "string" || !validDate(row.filledAt)) throw new Error(`order ${index} is invalid`);
    const fills = row.fills === undefined ? [] : Array.isArray(row.fills) ? row.fills.map((fill, fillIndex) => { if (fill === null || typeof fill !== "object") throw new Error(`order ${index} fill ${fillIndex} is invalid`); const item = fill as Record<string, unknown>; if (typeof item.id !== "string" || !Number.isFinite(item.quantity) || (item.quantity as number) <= 0 || !Number.isFinite(item.price) || (item.price as number) <= 0 || typeof item.filledAt !== "string" || !validDate(item.filledAt)) throw new Error(`order ${index} fill ${fillIndex} is invalid`); return freeze({ id: item.id, quantity: item.quantity as number, price: item.price as number, filledAt: item.filledAt }); }) : (() => { throw new Error(`order ${index} fills are invalid`); })();
    return freeze({ ...(isCommissioningMarked(row) ? { commissioning: true as const } : {}), id, market, side: side as "BUY" | "SELL", quantity: row.quantity as number, price: row.price as number, fee: row.fee as number, filledAt: row.filledAt, status: status as OrderHistoryStatus, fills });
  });
  const ids = new Set<string>();
  for (const entry of entries) {
    if (ids.has(entry.id)) throw new Error(`duplicate order ${entry.id}`);
    ids.add(entry.id);
  }
  return freeze(entries);
}

/** The orders a STRATEGY summary may count: commissioning rows are never part of strategy evidence. */
export function strategySummaryOrders(entries: readonly OrderHistoryEntry[]): readonly OrderHistoryEntry[] {
  return freeze(entries.filter((entry) => !entry.commissioning));
}

function compare(left: OrderHistoryEntry, right: OrderHistoryEntry, sort: OrderHistorySort): number {
  if (sort === "TIME_ASC") return left.filledAt.localeCompare(right.filledAt) || left.id.localeCompare(right.id);
  if (sort === "PRICE_DESC") return right.price - left.price || right.filledAt.localeCompare(left.filledAt) || left.id.localeCompare(right.id);
  if (sort === "QUANTITY_DESC") return right.quantity - left.quantity || right.filledAt.localeCompare(left.filledAt) || left.id.localeCompare(right.id);
  return right.filledAt.localeCompare(left.filledAt) || left.id.localeCompare(right.id);
}

export function buildOrderHistoryViewModel(input: { readonly rawOrders: readonly unknown[] | null; readonly query: string; readonly filter: OrderHistoryFilter; readonly sort: OrderHistorySort; readonly page: number; readonly pageSize?: number; readonly period?: OrderHistoryPeriod; readonly referenceAt?: string }): OrderHistoryViewModel {
  const pageSize = input.pageSize ?? 20;
  const period = input.period ?? "ALL";
  const empty = (state: OrderHistoryViewModel["state"], error: string | null): OrderHistoryViewModel => freeze({ state, error, query: input.query, filter: input.filter, sort: input.sort, period, page: 1, pageCount: 0, total: 0, orders: [] });
  if (input.rawOrders === null) return empty("LOADING", null);
  if (!Number.isSafeInteger(pageSize) || pageSize <= 0) return empty("ERROR", "PAGE_SIZE_INVALID");
  let parsed: readonly OrderHistoryEntry[];
  try { parsed = parseOrderHistory(input.rawOrders); } catch (error) { return empty("ERROR", error instanceof Error ? error.message : "ORDER_HISTORY_INVALID"); }
  const query = input.query.trim().toUpperCase();
  const reference = Date.parse(input.referenceAt ?? new Date().toISOString());
  if (!Number.isFinite(reference)) return empty("ERROR", "REFERENCE_DATE_INVALID");
  // "오늘" is the Korean calendar day, not the last 24 hours.
  const kstDay = (ms: number): number => Math.floor((ms + 32400000) / 86400000);
  const age = period === "7D" ? 604800000 : period === "30D" ? 2592000000 : Number.POSITIVE_INFINITY;
  const filtered = parsed.filter((order) => (input.filter === "ALL" || order.status === input.filter) && reference - Date.parse(order.filledAt) >= 0 && reference - Date.parse(order.filledAt) <= age && (period !== "TODAY" || kstDay(Date.parse(order.filledAt)) === kstDay(reference)) && (query === "" || order.id.toUpperCase().includes(query) || order.market.includes(query)));
  const sorted = [...filtered].sort((left, right) => compare(left, right, input.sort));
  const pageCount = Math.ceil(sorted.length / pageSize);
  if (sorted.length === 0) return empty("EMPTY", "NO_MATCHING_ORDERS");
  const page = Math.min(Math.max(Number.isSafeInteger(input.page) ? input.page : 1, 1), pageCount);
  return freeze({ state: "READY", error: null, query: input.query, filter: input.filter, sort: input.sort, period, page, pageCount, total: sorted.length, orders: freeze(sorted.slice((page - 1) * pageSize, page * pageSize)) });
}
