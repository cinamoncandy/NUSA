"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { buildStageLine } = require("../dist/apps/mobile/src/stageLineModel.js");
const read = (f) => fs.readFileSync(`apps/mobile/src/${f}`, "utf8").replace(/\r\n/g, "\n");

test("today's real case: market flowing, no decision yet: 시세 passed, 판단 is where it stopped, the rest wait", () => {
  const m = buildStageLine({ eventCount: 39396, decisionCount: 0, orderCount: 0, fillCount: 0 });
  assert.equal(m.marketCount, "39,396");
  assert.deepEqual(m.stages.map((s) => s.state), ["passed", "stopped", "waiting", "waiting"]);
  assert.deepEqual(m.stages.map((s) => s.value), ["받는 중", "0 · 막힘", "0", "0"]);
  assert.equal(m.reached, 0);
  assert.equal(m.note, "판단이 아직 없어서 다음 단계도 아직이에요.");
});

test("all the way through: every stage passed, the line reaches 체결", () => {
  const m = buildStageLine({ eventCount: 10, decisionCount: 3, orderCount: 2, fillCount: 1 });
  assert.deepEqual(m.stages.map((s) => s.state), ["passed", "passed", "passed", "passed"]);
  assert.equal(m.reached, 3);
  assert.equal(m.note, "시세부터 체결까지 이어졌어요.");
});

test("stops at 주문: decisions but no order", () => {
  const m = buildStageLine({ eventCount: 10, decisionCount: 3, orderCount: 0, fillCount: 0 });
  assert.deepEqual(m.stages.map((s) => s.state), ["passed", "passed", "stopped", "waiting"]);
  assert.equal(m.reached, 1);
  assert.equal(m.note, "주문이 아직 없어서 다음 단계도 아직이에요.");
});

test("no market at all: 시세 is where it stopped", () => {
  const m = buildStageLine({ eventCount: 0, decisionCount: 0, orderCount: 0, fillCount: 0 });
  assert.equal(m.stages[0].state, "stopped");
  assert.equal(m.reached, -1);
  assert.equal(m.note, "아직 시세가 들어오지 않았어요.");
});

test("unknown stays unknown: missing, negative, fractional or non-number counts are '—', never 0", () => {
  const m = buildStageLine({ eventCount: undefined, decisionCount: -1, orderCount: 1.5, fillCount: "3" });
  assert.equal(m.marketCount, null);
  assert.deepEqual(m.stages.map((s) => s.state), ["unknown", "unknown", "unknown", "unknown"]);
  assert.deepEqual(m.stages.map((s) => s.value), ["—", "—", "—", "—"]);
  assert.equal(m.note, null);
});

test("source pin: the stage line uses the design-system colours (lime market, mint fill) and reads no data of its own", () => {
  const src = read("nowStageLine.tsx");
  assert.match(src, /spherePalette\.lime/);
  assert.match(src, /latticePalette\.fill/);
  assert.doesNotMatch(src, /#[0-9A-Fa-f]{6}/, "no raw colours");
  assert.doesNotMatch(src, /fetch\(|Date\.now|Math\.random/);
  assert.doesNotMatch(read("stageLineModel.ts"), /Date\.now|Math\.random/, "pure");
});

test("with no server values the stage line shows every stage as unknown (—), never as 0", () => {
  const { buildStageLine } = require("../dist/apps/mobile/src/stageLineModel.js");
  const line = buildStageLine({});
  assert.deepEqual(line.stages.map((s) => s.value), ["—", "—", "—", "—"]);
  assert.ok(line.stages.every((s) => s.state === "unknown"));
  const src = require("node:fs").readFileSync("apps/mobile/src/nowView.tsx", "utf8").replace(/\r\n/g, "\n");
  assert.match(src, /stageLine=\{blocked \|\| heartbeat == null \? buildStageLine\(\{\}\) :/);
});

test("구체B (mock 순손익 row): the account value is one quiet row, label left and value right, not a 34 px heading", () => {
  const src = require("node:fs").readFileSync("apps/mobile/src/instrumentNow.tsx", "utf8").replace(/\r\n/g, "\n");
  assert.match(src, /<Text style=\{styles\.equityLabel\}>평가금액 · 모의투자<\/Text>/);
  assert.match(src, /equityRow: \{ flexDirection: "row", justifyContent: "space-between"/);
  assert.doesNotMatch(src, /fontSize: 34/);
});

test("two-tone numeral (transit-analytics reference): the leading groups stay bright, the last three digits are dimmed; unknown is not split", () => {
  const { splitTwoTone } = require("../dist/apps/mobile/src/stageLineModel.js");
  assert.deepEqual(splitTwoTone("48,325"), ["48,", "325"]);
  assert.deepEqual(splitTwoTone("1,234,567"), ["1,234,", "567"]);
  assert.deepEqual(splitTwoTone("812"), ["812", null]);
  assert.deepEqual(splitTwoTone(null), ["—", null]);
});
