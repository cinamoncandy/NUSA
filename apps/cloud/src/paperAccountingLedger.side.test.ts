import assert from "node:assert/strict";
import test from "node:test";
import { projectPaperAccounting } from "./paperAccountingLedger";
import type { PaperFillRecord } from "./paperTradingExecutionLoop.ts";

const fill = (input: Partial<PaperFillRecord> & Pick<PaperFillRecord, "id" | "orderId" | "side" | "quantity" | "price" | "filledAt">): PaperFillRecord => ({
  market: "KRW-BTC",
  fee: 0,
  ...input,
});

test("PAPER ledger rejects unsupported fill sides instead of treating them as sells", () => {
  const buy = fill({ id: "buy-1", orderId: "order-buy-1", side: "BUY", quantity: 1, price: 100, filledAt: 1 });
  for (const side of ["CORRUPT", "", "buy"] as const) {
    const invalid = fill({
      id: `bad-${side || "empty"}`,
      orderId: `order-bad-${side || "empty"}`,
      side,
      quantity: 1,
      price: 200,
      filledAt: 2,
    } as unknown as Partial<PaperFillRecord> & Pick<PaperFillRecord, "id" | "orderId" | "side" | "quantity" | "price" | "filledAt">);
    assert.throws(() => projectPaperAccounting(1_000, [buy, invalid]), /PAPER_LEDGER_INVALID_FILL/);
  }
});

test("PAPER ledger preserves canonical BUY and SELL accounting", () => {
  const projection = projectPaperAccounting(1_000, [
    fill({ id: "buy-1", orderId: "order-buy-1", side: "BUY", quantity: 1, price: 100, fee: 1, filledAt: 1 }),
    fill({ id: "sell-1", orderId: "order-sell-1", side: "SELL", quantity: 1, price: 110, fee: 1, filledAt: 2 }),
  ]);

  assert.equal(projection.cash, 1_008);
  assert.equal(projection.realizedPnL, 8);
  assert.equal(projection.positions[0]?.quantity, 0);
});

test("PAPER ledger preserves execution order for fills in the same millisecond", () => {
  const projection = projectPaperAccounting(1_000, [
    fill({ id: "fill:z-buy", orderId: "order-z-buy", side: "BUY", quantity: 1, price: 100, filledAt: 1_000 }),
    fill({ id: "fill:a-sell", orderId: "order-a-sell", side: "SELL", quantity: 1, price: 110, filledAt: 1_000 }),
  ]);

  assert.equal(projection.cash, 1_010);
  assert.equal(projection.realizedPnL, 10);
  assert.equal(projection.positions[0]?.quantity, 0);
});
