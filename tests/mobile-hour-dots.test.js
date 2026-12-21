"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildHourDots, buildPerformanceScreen } = require("../dist/apps/mobile/src/performanceModel.js");

const H = 3_600_000;
const now = 1_800_000_000_000;

test("no recorded account values: all 24 dots are empty, never a made-up zero", () => {
  const dots = buildHourDots([], now);
  assert.equal(dots.length, 24);
  assert.ok(dots.every((d) => d === "empty"));
});

test("a dot compares the hour's last value with the previous recorded value", () => {
  const start = now - 24 * H;
  const dots = buildHourDots([
    { at: start - H, equity: 100 },
    { at: start + 1 * H + 5, equity: 110 },
    { at: start + 2 * H + 5, equity: 110 },
    { at: start + 3 * H + 5, equity: 90 },
  ], now);
  assert.equal(dots[0], "empty");
  assert.equal(dots[1], "up");
  assert.equal(dots[2], "flat");
  assert.equal(dots[3], "down");
  assert.equal(dots[23], "empty");
});

test("the performance screen carries 24 hour dots, also when no server record is connected", () => {
  const input = { realizedPnL: 0, unrealizedPnL: 0, winRate: null, expectancy: null, maxDrawdown: 0, fees: 0, turnover: 0, filledCycles: 0, completedCycles: 0 };
  assert.equal(buildPerformanceScreen(input, false, [], now).hours.length, 24);
  assert.equal(buildPerformanceScreen(input, true, [], now).hours.length, 24);
});
