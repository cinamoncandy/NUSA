"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { compare } = require("../scripts/offline-surge-avoidance-completeness.js"), surge = require("../scripts/offline-surge-avoidance-test.js");
const MIN = 60_000, HOUR = 60 * MIN, H0 = surge.FROM + 48 * HOUR;
/** Three hours of one market; the middle one rises by 5 percent. */
function market() {
  const bars = Array.from({ length: 180 }, (_, i) => { const p = i < 60 ? 100 : i < 120 ? 100 + (i - 59) / 12 : 105; return [H0 + i * MIN, p, p]; });
  const hours = [0, 1, 2].map((k) => { const b = bars.slice(k * 60, k * 60 + 60); return [H0 + k * HOUR, Math.max(...b.map((x) => x[2])), Math.min(...b.map((x) => x[2])), b[0][1], b.at(-1)[2]]; });
  return { bars, hours };
}
const differences = (r) => r.hoursWithoutMinutes + r.openDiffers + r.closeDiffers + r.outsideHighLow + r.minutesInHoursWithoutCandle;

test("complete minutes agree with the hourly candles", () => {
  const { bars, hours } = market(), r = compare(hours, { hours: 3, spans: [bars] }, surge);
  assert.equal(r.wantedHours, 3); assert.equal(differences(r), 0);
});

test("a lost hour, a lost start, a lost end and a wrong price are each seen", () => {
  const { bars, hours } = market(), seen = (list) => compare(hours, { hours: 3, spans: [list] }, surge);
  assert.equal(seen([...bars.slice(0, 60), ...bars.slice(120)]).hoursWithoutMinutes, 1);
  assert.equal(seen([...bars.slice(0, 60), ...bars.slice(65)]).openDiffers, 1);
  assert.equal(seen([...bars.slice(0, 110), ...bars.slice(120)]).closeDiffers, 1);
  assert.equal(seen(bars.map((b, i) => (i === 90 ? [b[0], 200, 200] : b))).outsideHighLow, 1);
});
