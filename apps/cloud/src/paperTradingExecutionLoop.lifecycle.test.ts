import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PaperTradingExecutionLoop } from "./paperTradingExecutionLoop";
import type { PersonalPaperOrderCommand } from "../../../packages/contracts/src/personalPaperOrderCommand";

const context = (marketPrice: number, now = 1_000) => ({
  now,
  marketPrice,
  observedAt: now,
  mode: "PAPER" as const,
  killSwitchActive: false,
  tradingAllowed: true,
  overallHealth: "HEALTHY" as const,
});

const limitOrder = (idempotencyKey: string, quantity: number, limitPrice: number): PersonalPaperOrderCommand => ({
  schemaVersion: 1,
  authority: "PAPER_ONLY",
  productionMutationAllowed: false,
  idempotencyKey,
  market: "KRW-BTC",
  side: "BUY",
  orderType: "LIMIT",
  quantity,
  limitPrice,
});

const sellLimitOrder = (idempotencyKey: string, quantity: number, limitPrice: number): PersonalPaperOrderCommand => ({
  ...limitOrder(idempotencyKey, quantity, limitPrice),
  side: "SELL",
});

describe("PAPER working-order execution invariants", () => {
  it("rejects restored fill fees that disagree with the immutable execution profile", () => {
    const loop = new PaperTradingExecutionLoop({ initialCapital: 1_000, feeRate: 0.01 });
    const opened = loop.openLimitOrder(limitOrder("fee-profile-check-0001", 1, 100), context(100));
    const orderId = opened.state.workingOrders?.[0]?.id;
    assert.ok(orderId);
    const filled = loop.fillWorkingOrder(orderId, 1, context(100, 1_001));
    assert.equal(filled.status, "FILLED");

    const inconsistent = {
      ...filled.state,
      cash: 900,
      equity: 1_000,
      unrealizedPnL: 0,
      orders: filled.state.orders.map((order) => ({ ...order, fee: 0 })),
      fills: filled.state.fills.map((fill) => ({ ...fill, fee: 0 })),
      positions: filled.state.positions.map((position) => ({ ...position, averageEntryPrice: 100, unrealizedPnL: 0 })),
    };
    assert.throws(
      () => new PaperTradingExecutionLoop({ initialCapital: 1_000, restoredState: inconsistent }),
      /paper fill fee\/execution profile mismatch/,
    );
  });

  it("fails closed when one fill event ID is reused for a different order", () => {
    const loop = new PaperTradingExecutionLoop({ initialCapital: 1_000, feeRate: 0 });
    const first = loop.openLimitOrder(limitOrder("event-owner-order-0001", 1, 100), context(100));
    const second = loop.openLimitOrder(limitOrder("event-owner-order-0002", 1, 100), context(100, 1_001));
    const firstId = first.state.workingOrders?.find((order) => order.idempotencyKey === "event-owner-order-0001")?.id;
    const secondId = second.state.workingOrders?.find((order) => order.idempotencyKey === "event-owner-order-0002")?.id;
    assert.ok(firstId);
    assert.ok(secondId);

    const accepted = loop.fillWorkingOrder(firstId, 0.5, context(100, 1_002), "shared-fill-event-1");
    assert.equal(accepted.status, "WAIT");
    const cashAfterFirst = accepted.state.cash;
    const fillsAfterFirst = accepted.state.fills.length;

    const conflict = loop.fillWorkingOrder(secondId, 0.5, context(100, 1_003), "shared-fill-event-1");
    assert.equal(conflict.status, "REJECTED");
    assert.equal(conflict.reason, "PAPER_FILL_EVENT_ID_CONFLICT");
    assert.equal(conflict.state.cash, cashAfterFirst);
    assert.equal(conflict.state.fills.length, fillsAfterFirst);
    assert.equal(conflict.state.workingOrders?.find((order) => order.id === secondId)?.lifecycle.filledQuantity, 0);
  });

  it("reserves held position across open SELL limits and releases it on cancellation", () => {
    const loop = new PaperTradingExecutionLoop({ initialCapital: 1_000, feeRate: 0 });
    const buy = loop.openLimitOrder(limitOrder("seed-position-0001", 1, 100), context(100));
    const buyId = buy.state.workingOrders?.[0]?.id;
    assert.ok(buyId);
    assert.equal(loop.fillWorkingOrder(buyId, 1, context(100, 1_001)).status, "FILLED");

    const firstSell = loop.openLimitOrder(sellLimitOrder("reserve-sell-first-0001", 0.75, 100), context(100, 1_002));
    assert.equal(firstSell.status, "WAIT");
    const firstSellId = firstSell.state.workingOrders?.[0]?.id;
    assert.ok(firstSellId);
    const overcommitted = loop.openLimitOrder(sellLimitOrder("reserve-sell-second-0001", 0.5, 100), context(100, 1_003));
    assert.equal(overcommitted.status, "REJECTED");
    assert.equal(overcommitted.reason, "insufficient paper position");
    assert.equal(overcommitted.state.positions.find((position) => position.market === "KRW-BTC")?.quantity, 1);

    assert.equal(loop.cancelWorkingOrder(firstSellId, 1_004).status, "WAIT");
    assert.equal(loop.openLimitOrder(sellLimitOrder("reserve-sell-second-0001", 0.5, 100), context(100, 1_005)).status, "WAIT");
  });

  it("reduces SELL position reservation after a partial fill and retains it across restart", () => {
    let persisted: ReturnType<PaperTradingExecutionLoop["snapshot"]> | undefined;
    const repository = {
      save: (state: ReturnType<PaperTradingExecutionLoop["snapshot"]>) => { persisted = state; },
      loadLatest: () => persisted,
      clear: () => { persisted = undefined; },
    };
    const loop = new PaperTradingExecutionLoop({ initialCapital: 1_000, feeRate: 0, repository });
    const buy = loop.openLimitOrder(limitOrder("seed-position-0002", 1, 100), context(100));
    const buyId = buy.state.workingOrders?.[0]?.id;
    assert.ok(buyId);
    assert.equal(loop.fillWorkingOrder(buyId, 1, context(100, 1_001)).status, "FILLED");
    const sell = loop.openLimitOrder(sellLimitOrder("reserve-sell-partial-0001", 0.75, 100), context(100, 1_002));
    const sellId = sell.state.workingOrders?.find((order) => order.idempotencyKey === "reserve-sell-partial-0001")?.id;
    assert.ok(sellId);
    const partial = loop.fillWorkingOrder(sellId, 0.5, context(100, 1_003));
    assert.equal(partial.status, "WAIT");
    assert.equal(partial.state.positions.find((position) => position.market === "KRW-BTC")?.quantity, 0.5);

    const restored = new PaperTradingExecutionLoop({ initialCapital: 1_000, feeRate: 0, repository });
    assert.equal(restored.openLimitOrder(sellLimitOrder("reserve-sell-partial-0002", 0.25, 100), context(100, 1_004)).status, "WAIT");
  });

  it("reserves available cash across open BUY limits and releases it on cancellation", () => {
    const loop = new PaperTradingExecutionLoop({ initialCapital: 100, feeRate: 0 });
    const first = loop.openLimitOrder(limitOrder("reserve-first-0001", 0.75, 100), context(100));
    assert.equal(first.status, "WAIT");
    const firstOrderId = first.state.workingOrders?.[0]?.id;
    assert.ok(firstOrderId);
    const overcommitted = loop.openLimitOrder(limitOrder("reserve-second-0001", 0.5, 100), context(100, 1_001));
    assert.equal(overcommitted.status, "REJECTED");
    assert.equal(overcommitted.reason, "insufficient paper cash");
    assert.equal(overcommitted.state.cash, 100);
    assert.equal(overcommitted.state.workingOrders?.length, 1);
    assert.equal(loop.cancelWorkingOrder(firstOrderId, 1_002).status, "WAIT");
    assert.equal(loop.openLimitOrder(limitOrder("reserve-second-0001", 0.5, 100), context(100, 1_003)).status, "WAIT");
  });

  it("reduces the cash reservation after a partial fill and retains it across restart", () => {
    let persisted: ReturnType<PaperTradingExecutionLoop["snapshot"]> | undefined;
    const repository = {
      save: (state: ReturnType<PaperTradingExecutionLoop["snapshot"]>) => { persisted = state; },
      loadLatest: () => persisted,
      clear: () => { persisted = undefined; },
    };
    const firstLoop = new PaperTradingExecutionLoop({ initialCapital: 100, feeRate: 0, repository });
    const first = firstLoop.openLimitOrder(limitOrder("reserve-partial-0001", 0.75, 100), context(100));
    const firstOrderId = first.state.workingOrders?.[0]?.id;
    assert.ok(firstOrderId);
    const partial = firstLoop.fillWorkingOrder(firstOrderId, 0.5, context(100, 1_001));
    assert.equal(partial.status, "WAIT");
    assert.equal(partial.state.cash, 50);
    const restored = new PaperTradingExecutionLoop({ initialCapital: 100, feeRate: 0, repository });
    assert.equal(restored.openLimitOrder(limitOrder("reserve-partial-0002", 0.25, 100), context(100, 1_002)).status, "WAIT");
  });


  it("converges a capped partial fill to terminal FILLED when the remaining quantity fits the original-order liquidity cap", () => {
    const loop = new PaperTradingExecutionLoop({ initialCapital: 1_000_000, maxFillRatio: 0.5 });
    const opened = loop.openLimitOrder(limitOrder("partial-terminal", 2, 100), context(100));
    assert.equal(opened.status, "WAIT");
    const orderId = opened.state.workingOrders?.[0]?.id;
    assert.ok(orderId);

    const first = loop.fillWorkingOrder(orderId, 2, context(100, 1_001));
    assert.equal(first.status, "WAIT");
    assert.equal(first.fills[0]?.quantity, 1);
    const profile = first.state.workingOrders?.[0]?.executionProfile;
    assert.ok(profile);
    assert.equal(first.fills[0]?.executionProfileFingerprintSha256, profile.fingerprintSha256);
    assert.equal(first.fills[0]?.executionEngineVersion, profile.engineVersion);
    assert.equal(first.state.workingOrders?.[0]?.lifecycle.remainingQuantity, 1);

    const second = loop.fillWorkingOrder(orderId, 1, context(100, 1_002));
    assert.equal(second.status, "FILLED");
    assert.equal(second.fills[0]?.quantity, 1);
    assert.equal(second.orders[0]?.quantity, 2);
    assert.equal(second.orders[0]?.lifecycle?.status, "FILLED");
    assert.equal(second.state.workingOrders?.length ?? 0, 0);
  });

  it("treats a replayed fill event as a duplicate without mutating cash, fills, or lifecycle", () => {
    const loop = new PaperTradingExecutionLoop({ initialCapital: 1_000_000, maxFillRatio: 0.5 });
    const opened = loop.openLimitOrder(limitOrder("fill-idempotency", 2, 100), context(100));
    const orderId = opened.state.workingOrders?.[0]?.id;
    assert.ok(orderId);

    const first = loop.fillWorkingOrder(orderId, 2, context(100, 1_001), "exchange-event-1");
    assert.equal(first.status, "WAIT");
    const cashAfterFirst = first.state.cash;
    const filledAfterFirst = first.state.workingOrders?.[0]?.lifecycle.filledQuantity;
    const fillCountAfterFirst = first.state.fills.length;

    const replay = loop.fillWorkingOrder(orderId, 2, context(100, 1_002), "exchange-event-1");
    assert.equal(replay.status, "DUPLICATE");
    assert.equal(replay.reason, "exchange-event-1");
    assert.equal(replay.state.cash, cashAfterFirst);
    assert.equal(replay.state.fills.length, fillCountAfterFirst);
    assert.equal(replay.state.workingOrders?.[0]?.lifecycle.filledQuantity, filledAfterFirst);
    assert.equal(replay.fills[0]?.id, "fill-event:exchange-event-1");
  });

  it("enforces latencyTicks by deterministic fill-attempt sequence and persists the counter", () => {
    const loop = new PaperTradingExecutionLoop({ initialCapital: 1_000_000, latencyTicks: 2 });
    const opened = loop.openLimitOrder(limitOrder("latency-sequence", 1, 100), context(100));
    const orderId = opened.state.workingOrders?.[0]?.id;
    assert.ok(orderId);

    const tick1 = loop.fillWorkingOrder(orderId, 1, context(100, 1_001), "latency-fill");
    assert.equal(tick1.status, "WAIT");
    assert.equal(tick1.reason, "PAPER_EXECUTION_LATENCY:1/2");
    assert.equal(tick1.state.workingOrders?.[0]?.observedTicks, 1);
    assert.equal(tick1.state.fills.length, 0);

    const tick2 = loop.fillWorkingOrder(orderId, 1, context(100, 1_002), "latency-fill");
    assert.equal(tick2.status, "WAIT");
    assert.equal(tick2.reason, "PAPER_EXECUTION_LATENCY:2/2");
    assert.equal(tick2.state.workingOrders?.[0]?.observedTicks, 2);
    assert.equal(tick2.state.fills.length, 0);

    const tick3 = loop.fillWorkingOrder(orderId, 1, context(100, 1_003), "latency-fill");
    assert.equal(tick3.status, "FILLED");
    assert.equal(tick3.fills[0]?.id, "fill-event:latency-fill");
  });

  it("persists terminal cancellation evidence after a partial fill", () => {
    const loop = new PaperTradingExecutionLoop({ initialCapital: 1_000_000, maxFillRatio: 0.5 });
    const opened = loop.openLimitOrder(limitOrder("partial-cancel-0001", 2, 100), context(100));
    const orderId = opened.state.workingOrders?.[0]?.id;
    assert.ok(orderId);
    const partial = loop.fillWorkingOrder(orderId, 2, context(100, 1_001), "partial-before-cancel");
    assert.equal(partial.status, "WAIT");

    const cancelled = loop.cancelWorkingOrder(orderId, 1_002);
    assert.equal(cancelled.status, "WAIT");
    assert.equal(cancelled.state.workingOrders?.length ?? 0, 0);
    assert.equal(cancelled.orders[0]?.status, "CANCELLED");
    assert.equal(cancelled.orders[0]?.lifecycle?.status, "CANCELLED");
    assert.equal(cancelled.orders[0]?.quantity, 1);
    assert.equal(cancelled.fills[0]?.id, "fill-event:partial-before-cancel");
    assert.equal(cancelled.state.orders[0]?.id, orderId);
    const restored = new PaperTradingExecutionLoop({ initialCapital: 1_000_000, maxFillRatio: 0.5, restoredState: cancelled.state });
    assert.equal(restored.snapshot().orders[0]?.status, "CANCELLED");
    assert.equal(restored.snapshot().orders[0]?.lifecycle?.remainingQuantity, 1);
  });

  it("restores a zero-fill cancelled LIMIT order without fabricating accounting", () => {
    const loop = new PaperTradingExecutionLoop({ initialCapital: 1_000_000 });
    const opened = loop.openLimitOrder(limitOrder("zero-fill-cancel-0001", 2, 100), context(100));
    const orderId = opened.state.workingOrders?.[0]?.id;
    assert.ok(orderId);
    const cancelled = loop.cancelWorkingOrder(orderId, 1_001);
    assert.equal(cancelled.orders[0]?.status, "CANCELLED");
    assert.equal(cancelled.orders[0]?.quantity, 0);
    assert.equal(cancelled.state.fills.length, 0);
    const restored = new PaperTradingExecutionLoop({ initialCapital: 1_000_000, restoredState: cancelled.state });
    assert.equal(restored.snapshot().orders[0]?.status, "CANCELLED");
    assert.equal(restored.snapshot().cash, 1_000_000);
    assert.equal(restored.snapshot().fills.length, 0);
  });

  it("restores working lifecycle and latency counter from persisted state", () => {
    let persisted: ReturnType<PaperTradingExecutionLoop["snapshot"]> | undefined;
    const repository = {
      save: (state: ReturnType<PaperTradingExecutionLoop["snapshot"]>) => { persisted = state; },
      loadLatest: () => persisted,
      clear: () => { persisted = undefined; },
    };
    const firstLoop = new PaperTradingExecutionLoop({ initialCapital: 1_000_000, latencyTicks: 2, repository });
    const opened = firstLoop.openLimitOrder(limitOrder("restart-latency-01", 1, 100), context(100));
    const orderId = opened.state.workingOrders?.[0]?.id;
    assert.ok(orderId);
    const firstTick = firstLoop.fillWorkingOrder(orderId, 1, context(100, 1_001), "restart-fill");
    assert.equal(firstTick.state.workingOrders?.[0]?.observedTicks, 1);

    const restored = new PaperTradingExecutionLoop({ initialCapital: 1_000_000, latencyTicks: 2, repository });
    assert.equal(restored.snapshot().workingOrders?.[0]?.id, orderId);
    assert.equal(restored.snapshot().workingOrders?.[0]?.observedTicks, 1);
    const secondTick = restored.fillWorkingOrder(orderId, 1, context(100, 1_002), "restart-fill");
    assert.equal(secondTick.reason, "PAPER_EXECUTION_LATENCY:2/2");
    const terminal = restored.fillWorkingOrder(orderId, 1, context(100, 1_003), "restart-fill");
    assert.equal(terminal.status, "FILLED");
  });

  it("does not fill a BUY limit when adverse modeled execution price breaches the limit", () => {
    const loop = new PaperTradingExecutionLoop({ initialCapital: 1_000_000, slippageBps: 20, spreadBps: 20 });
    const opened = loop.openLimitOrder(limitOrder("limit-protection", 1, 100), context(100));
    const orderId = opened.state.workingOrders?.[0]?.id;
    assert.ok(orderId);

    const result = loop.fillWorkingOrder(orderId, 1, context(100, 1_001));
    assert.equal(result.status, "WAIT");
    assert.equal(result.reason, "PAPER_LIMIT_MODELED_PRICE_OUTSIDE_LIMIT");
    assert.equal(result.fills.length, 0);
    assert.equal(result.state.workingOrders?.[0]?.lifecycle.filledQuantity, 0);
    assert.equal(result.state.cash, 1_000_000);
  });
});
