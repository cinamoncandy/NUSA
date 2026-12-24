"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { buildSparklines, ambientToneFor, SPARK_HOURS } = require("../dist/apps/mobile/src/sparklineModel.js");

const DAY = 86_400_000, HOUR = 3_600_000;
const day0 = Math.floor(Date.UTC(2026, 11, 8, 12) / DAY) * DAY;
const trace = (since, fill) => { const d = new Array(288).fill(0), o = new Array(288).fill(0); fill(d, o); return { since, bucketMs: 300000, decisions: d, orders: o }; };

test("ambient tone: green=mint, amber=amber, red=red, anything else neutral", () => {
  assert.equal(ambientToneFor("green"), "mint");
  assert.equal(ambientToneFor("amber"), "amber");
  assert.equal(ambientToneFor("red"), "red");
  assert.equal(ambientToneFor("dim"), "neutral");
  assert.equal(ambientToneFor(null), "neutral");
});

test("sparkline: no trace draws nothing and never zeros", () => {
  const s = buildSparklines({ trace: null, now: day0 + 5 * HOUR });
  assert.equal(s.decisions.hours.length, SPARK_HOURS);
  assert.ok(s.decisions.hours.every((h) => h === null));
  assert.equal(s.decisions.note, "기록 없음");
  assert.equal(s.fills.recorded, 0);
});

test("sparkline: only hours with server records are drawn, older hours stay null", () => {
  const now = day0 + 3 * HOUR + 30 * 60000;
  const t = trace(day0, (d, o) => { d[0] = 4; d[13] = 2; o[13] = 1; });
  const s = buildSparklines({ trace: t, now });
  assert.equal(s.decisions.recorded, 4);
  assert.equal(s.decisions.note, "기록 4시간치");
  assert.equal(s.decisions.hours.slice(0, 8).every((h) => h === null), true);
  assert.equal(s.decisions.hours[8], 4);
  assert.equal(s.decisions.hours[10], 0);
  assert.equal(s.decisions.heights[8], 1);
  assert.equal(s.orders.hours[10], 0);
});

test("sparkline: a trace that started mid-day leaves earlier hours empty; fill line is always unavailable", () => {
  const now = day0 + 6 * HOUR + 10 * 60000;
  const t = trace(day0 + 5 * HOUR, (d) => { d[5 * 12] = 3; d[6 * 12] = 1; });
  const s = buildSparklines({ trace: t, now });
  assert.equal(s.decisions.recorded, 2);
  assert.ok(s.fills.hours.every((h) => h === null));
  assert.equal(s.fills.note, "기록 없음");
});

test("sparkline: a trace from another window is ignored", () => {
  const t = trace(day0 - DAY, () => {});
  assert.equal(buildSparklines({ trace: t, now: day0 + 2 * HOUR }).decisions.recorded, 0);
});

test("source pins: glow tone follows the state and sparklines sit under the numbers", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", "apps/mobile/src", f), "utf8");
  assert.match(read("aiKit.tsx"), /glow\?: AmbientTone/);
  assert.match(read("nowView.tsx"), /glow=\{blocked \|\| heartbeat == null \? "neutral" : ambientToneFor\(field\.tone\)\}/);
  const inst = read("instrumentNow.tsx");
  // 구체B (owner 2026-12-13): the 판단·오늘 number block and its sparkline are gone from 지금; the stage line carries 판단.
  assert.doesNotMatch(inst, /<MiniSpark line=\{sparklines\.decisions\}/);
});

test("source pin: with no record at all no bars or dashes are drawn, only the note", () => {
  const inst = fs.readFileSync(path.join(__dirname, "..", "apps/mobile/src/instrumentNow.tsx"), "utf8");
  assert.match(inst, /line\.recorded === 0 \? null : <View style=\{styles\.sparkBars\}>/);
});
