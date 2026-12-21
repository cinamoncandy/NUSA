const test = require("node:test");
const assert = require("node:assert/strict");
const { executionCounts, executionCostRate } = require("../dist/packages/contracts/src/executionEconomics.js");

test("partial fills, unfilled orders and completed trade units are independent", () => {
  const fills = ["f1", "f2"].map(id => ({ id, orderId: "a" }));
  assert.deepEqual(executionCounts(["a","b"], fills, null), { orderCount: 2, fillCount: 2, closedTradeCount: null });
  assert.equal(executionCounts(["a"], fills, ["trade"]).closedTradeCount, 1);
  assert.throws(() => executionCounts(["a"], [...fills, fills[0]], []), /duplicate/);
  assert.throws(() => executionCounts([], fills, []), /orphan/);
});

test("gross return costs require explicit finite nonnegative rates", () => {
  const rates = { feeRate: 0.001, spreadRate: 0.002, slippageRate: 0.003 };
  assert.equal(executionCostRate(2, rates), 0.012);
  for (const spreadRate of [-1, undefined, NaN, Infinity, Number.MAX_VALUE]) {
    assert.throws(() => executionCostRate(2, { ...rates, spreadRate }));
  }
});
