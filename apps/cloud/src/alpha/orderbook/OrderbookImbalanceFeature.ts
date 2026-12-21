import { createHash } from "node:crypto";

export interface OrderbookLevel {
  readonly price: number;
  readonly quantity: number;
}

export interface OrderbookSnapshot {
  readonly snapshotId: string;
  readonly market: string;
  readonly capturedAt: string;
  readonly bids: readonly OrderbookLevel[];
  readonly asks: readonly OrderbookLevel[];
  readonly sequence: number | null;
  readonly source: string;
}

export interface OrderbookImbalanceFeaturePolicy {
  readonly featureVersion: number;
  readonly depthLevels: number;
  readonly minimumTotalQuantity: number;
  readonly maximumSpreadRate: number;
  readonly staleAfterMs: number;
}

export interface OrderbookImbalanceFeature {
  readonly featureVersion: number;
  readonly snapshotId: string;
  readonly market: string;
  readonly generatedAt: string;
  readonly bestBid: number;
  readonly bestAsk: number;
  readonly midPrice: number;
  readonly spread: number;
  readonly spreadRate: number;
  readonly bidQuantity: number;
  readonly askQuantity: number;
  readonly bookImbalance: number;
  readonly queueImbalance: number;
  readonly microprice: number;
  readonly micropriceDeviationRate: number;
  readonly depthLevelsUsed: number;
  readonly eligible: boolean;
  readonly reasons: readonly string[];
  readonly provenance: readonly string[];
  readonly contentHash: string;
}

export interface OrderbookImbalanceEventContribution {
  readonly sequence: number;
  readonly sourceTime: string;
  readonly availableAt: string;
  readonly bidContribution: number;
  readonly askContribution: number;
  readonly value: number;
}

export interface OrderbookFlowImbalanceResult {
  readonly market: string;
  readonly source: string;
  readonly firstSequence: number;
  readonly lastSequence: number;
  readonly availableAt: string;
  readonly eventCount: number;
  readonly eventContributions: readonly OrderbookImbalanceEventContribution[];
  readonly sum: number;
  readonly contentHash: string;
}

export type SequencedOrderbookEvent = OrderbookSnapshot & { readonly receivedAt: string };

const SHA256 = /^[a-f0-9]{64}$/;
const finite = (value: number, label: string): void => {
  if (!Number.isFinite(value)) throw new Error(`${label} must be finite`);
};
const round = (value: number): number => {
  finite(value, "rounded value");
  if (Math.abs(value) >= 1e21) return value;
  const rounded = Math.round(value * 1_000_000_000) / 1_000_000_000;
  finite(rounded, "rounded value");
  return rounded;
};
const parseTime = (value: string, label: string): number => {
  const match = typeof value === "string"
    ? /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value)
    : null;
  if (!match) {
    throw new Error(`${label} must include an explicit ISO UTC offset`);
  }
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, , , , offsetHourText, offsetMinuteText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const offsetHour = offsetHourText === undefined ? 0 : Number(offsetHourText);
  const offsetMinute = offsetMinuteText === undefined ? 0 : Number(offsetMinuteText);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > (daysInMonth[month - 1] ?? 0)
      || hour > 23 || minute > 59 || second > 59 || offsetHour > 23 || offsetMinute > 59) {
    throw new Error(`${label} must be a valid calendar timestamp with an explicit UTC offset`);
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new Error(`${label} must be a valid ISO timestamp with an explicit UTC offset`);
  return parsed;
};
const canonical = (value: unknown): string => {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
    .join(",")}}`;
};
const hash = (value: unknown): string => createHash("sha256").update(canonical(value)).digest("hex");

const validatePolicy = (policy: OrderbookImbalanceFeaturePolicy): void => {
  if (!Number.isInteger(policy.featureVersion) || policy.featureVersion < 1) throw new Error("featureVersion must be a positive integer");
  if (!Number.isInteger(policy.depthLevels) || policy.depthLevels < 1) throw new Error("depthLevels must be a positive integer");
  finite(policy.minimumTotalQuantity, "minimumTotalQuantity");
  if (policy.minimumTotalQuantity < 0) throw new Error("minimumTotalQuantity must be non-negative");
  finite(policy.maximumSpreadRate, "maximumSpreadRate");
  if (policy.maximumSpreadRate < 0 || policy.maximumSpreadRate >= 1) throw new Error("maximumSpreadRate must be between 0 and 1");
  if (!Number.isInteger(policy.staleAfterMs) || policy.staleAfterMs < 0) throw new Error("staleAfterMs must be a non-negative integer");
};

const validateLevels = (levels: readonly OrderbookLevel[], side: "bid" | "ask"): void => {
  if (levels.length === 0) throw new Error(`${side} levels are required`);
  let previousPrice: number | null = null;
  for (let index = 0; index < levels.length; index += 1) {
    const level = levels[index];
    if (!level) throw new Error(`${side} level missing`);
    finite(level.price, `${side}[${index}].price`);
    finite(level.quantity, `${side}[${index}].quantity`);
    if (level.price <= 0 || level.quantity < 0) throw new Error(`${side} price must be positive and quantity non-negative`);
    if (previousPrice !== null) {
      if (side === "bid" && level.price >= previousPrice) throw new Error("bid levels must be strictly descending");
      if (side === "ask" && level.price <= previousPrice) throw new Error("ask levels must be strictly ascending");
    }
    previousPrice = level.price;
  }
};

export const computeOrderbookImbalanceFeature = (
  snapshot: OrderbookSnapshot,
  generatedAt: string,
  policy: OrderbookImbalanceFeaturePolicy
): OrderbookImbalanceFeature => {
  validatePolicy(policy);
  if (!snapshot.snapshotId.trim() || !snapshot.market.trim() || !snapshot.source.trim()) throw new Error("snapshotId, market, and source are required");
  const capturedAtMs = parseTime(snapshot.capturedAt, "capturedAt");
  const generatedAtMs = parseTime(generatedAt, "generatedAt");
  if (generatedAtMs < capturedAtMs) throw new Error("generatedAt cannot precede capturedAt");
  if (snapshot.sequence !== null && (!Number.isInteger(snapshot.sequence) || snapshot.sequence < 0)) throw new Error("sequence must be null or a non-negative integer");
  validateLevels(snapshot.bids, "bid");
  validateLevels(snapshot.asks, "ask");

  const depth = Math.min(policy.depthLevels, snapshot.bids.length, snapshot.asks.length);
  const bids = snapshot.bids.slice(0, depth);
  const asks = snapshot.asks.slice(0, depth);
  const bestBid = bids[0]?.price ?? 0;
  const bestAsk = asks[0]?.price ?? 0;
  if (bestBid >= bestAsk) throw new Error("crossed or locked orderbook is not supported");

  const bidQuantity = bids.reduce((sum, level) => sum + level.quantity, 0);
  const askQuantity = asks.reduce((sum, level) => sum + level.quantity, 0);
  const totalQuantity = bidQuantity + askQuantity;
  const topBidQuantity = bids[0]?.quantity ?? 0;
  const topAskQuantity = asks[0]?.quantity ?? 0;
  const topTotal = topBidQuantity + topAskQuantity;
  const midPrice = (bestBid + bestAsk) / 2;
  const spread = bestAsk - bestBid;
  const spreadRate = spread / midPrice;
  const bookImbalance = totalQuantity === 0 ? 0 : (bidQuantity - askQuantity) / totalQuantity;
  const queueImbalance = topTotal === 0 ? 0 : (topBidQuantity - topAskQuantity) / topTotal;
  const microprice = topTotal === 0
    ? midPrice
    : (bestAsk * topBidQuantity + bestBid * topAskQuantity) / topTotal;
  const micropriceDeviationRate = (microprice - midPrice) / midPrice;

  const reasons: string[] = [];
  if (generatedAtMs - capturedAtMs > policy.staleAfterMs) reasons.push("SNAPSHOT_STALE");
  if (totalQuantity < policy.minimumTotalQuantity) reasons.push("INSUFFICIENT_DEPTH_QUANTITY");
  if (spreadRate > policy.maximumSpreadRate) reasons.push("SPREAD_TOO_WIDE");
  if (reasons.length === 0) reasons.push("FEATURE_ELIGIBLE");

  const payload = {
    featureVersion: policy.featureVersion,
    snapshotId: snapshot.snapshotId.trim(),
    market: snapshot.market.trim(),
    generatedAt,
    bestBid: round(bestBid),
    bestAsk: round(bestAsk),
    midPrice: round(midPrice),
    spread: round(spread),
    spreadRate: round(spreadRate),
    bidQuantity: round(bidQuantity),
    askQuantity: round(askQuantity),
    bookImbalance: round(bookImbalance),
    queueImbalance: round(queueImbalance),
    microprice: round(microprice),
    micropriceDeviationRate: round(micropriceDeviationRate),
    depthLevelsUsed: depth,
    eligible: reasons.length === 1 && reasons[0] === "FEATURE_ELIGIBLE",
    reasons: Object.freeze(reasons),
    provenance: Object.freeze([snapshot.snapshotId.trim(), snapshot.source.trim()])
  };
  const contentHash = hash(payload);
  if (!SHA256.test(contentHash)) throw new Error("content hash invariant violated");
  return Object.freeze({ ...payload, contentHash });
};

/**
 * Full top-of-book event OFI over consecutive, validated book observations.
 * A sequence gap, duplicate, market/source change, or timestamp regression is
 * rejected; callers must never bridge missing events by inserting zero flow.
 * The result is a research feature only and carries no execution authority.
 */
export const computeOrderbookFlowImbalance = (
  events: readonly SequencedOrderbookEvent[]
): OrderbookFlowImbalanceResult => {
  if (events.length < 2) throw new Error("at least two sequential orderbook events are required");
  const first = events[0]!;
  if (first.sequence === null || !Number.isSafeInteger(first.sequence) || first.sequence < 0) throw new Error("event sequence is required");
  if (!first.market.trim() || !first.source.trim()) throw new Error("event market and source are required");
  const market = first.market.trim();
  const source = first.source.trim();
  const contributions: OrderbookImbalanceEventContribution[] = [];
  let previous = first;
  let previousAt = parseTime(first.capturedAt, "capturedAt");
  let previousReceivedAt = parseTime(first.receivedAt, "receivedAt");
  if (previousReceivedAt < previousAt) throw new Error("receivedAt cannot precede capturedAt");
  validateLevels(first.bids, "bid");
  validateLevels(first.asks, "ask");
  if (first.bids[0]!.price >= first.asks[0]!.price) throw new Error("crossed or locked orderbook is not supported");

  for (let index = 1; index < events.length; index += 1) {
    const current = events[index]!;
    const currentAt = parseTime(current.capturedAt, "capturedAt");
    const currentReceivedAt = parseTime(current.receivedAt, "receivedAt");
    if (current.market.trim() !== market || current.source.trim() !== source) throw new Error("event market and source must remain constant");
    if (current.sequence === null || !Number.isSafeInteger(current.sequence) || current.sequence !== previous.sequence! + 1) throw new Error("event sequence gap or duplicate");
    if (currentAt <= previousAt) throw new Error("event timestamps must be strictly increasing");
    if (currentReceivedAt < currentAt || currentReceivedAt < previousReceivedAt) throw new Error("event availability timestamps must be ordered and not precede source time");
    validateLevels(current.bids, "bid");
    validateLevels(current.asks, "ask");
    const priorBid = previous.bids[0]!;
    const nextBid = current.bids[0]!;
    const priorAsk = previous.asks[0]!;
    const nextAsk = current.asks[0]!;
    if (nextBid.price >= nextAsk.price) throw new Error("crossed or locked orderbook is not supported");

    const bidContribution = nextBid.price > priorBid.price
      ? nextBid.quantity
      : nextBid.price === priorBid.price ? nextBid.quantity - priorBid.quantity : -priorBid.quantity;
    const askContribution = nextAsk.price < priorAsk.price
      ? nextAsk.quantity
      : nextAsk.price === priorAsk.price ? nextAsk.quantity - priorAsk.quantity : -priorAsk.quantity;
    contributions.push(Object.freeze({
      sequence: current.sequence,
      sourceTime: current.capturedAt,
      availableAt: current.receivedAt,
      bidContribution: round(bidContribution),
      askContribution: round(askContribution),
      value: round(bidContribution - askContribution)
    }));
    previous = current;
    previousAt = currentAt;
    previousReceivedAt = currentReceivedAt;
  }

  const payload = {
    market,
    source,
    firstSequence: first.sequence,
    lastSequence: previous.sequence!,
    availableAt: previous.receivedAt,
    eventCount: events.length - 1,
    eventContributions: Object.freeze(contributions),
    sum: round(contributions.reduce((total, event) => total + event.value, 0))
  };
  return Object.freeze({ ...payload, contentHash: hash(payload) });
};
