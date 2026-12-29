"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { buildStageLine } = require("../dist/apps/mobile/src/stageLineModel.js");
const read = (f) => fs.readFileSync(`apps/mobile/src/${f}`, "utf8").replace(/\r\n/g, "\n");

test("today's real case: market flowing, no decision yet: 시세 passed, 판단 is where it stopped, the rest wait", () => {
  const m = buildStageLine({ eventCount: 39396, decisionCount: 0, orderCount: 0, fillCount: 0, marketRecent: true });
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

test("source pin: the board stat uses the design-system colours (white passed bar, amber stop) and reads no data of its own", () => {
  const src = read("nowBoard.tsx");
  assert.match(src, /latticePalette\.white/);
  assert.match(src, /calmPalette\.attention/);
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
  assert.match(src, /const stageLine = blocked \|\| heartbeat == null \? buildStageLine\(\{\}\) :/);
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

test("the line has the seven columns of the final design; 기회, 위험 and 학습 are unknown and never decide where the flow stopped", () => {
  const m = buildStageLine({ eventCount: 39396, decisionCount: 0, orderCount: 0, fillCount: 0, marketRecent: true });
  assert.deepEqual(m.flow.map((s) => s.label), ["시세", "기회", "판단", "위험", "주문", "체결", "학습"]);
  assert.deepEqual(m.flow.map((s) => s.state), ["passed", "unknown", "stopped", "unknown", "waiting", "waiting", "unknown"]);
  for (const key of ["chance", "risk", "learning"]) assert.deepEqual(m.flow.filter((s) => s.key === key).map((s) => [s.value, s.state]), [["—", "unknown"]]);
  assert.equal(m.litFlow, 2, "the lit line runs to the column where the flow stopped (판단)");
  assert.equal(m.stages.length, 4, "the four counted stages and their stop rule are unchanged");
  const through = buildStageLine({ eventCount: 10, decisionCount: 3, orderCount: 2, fillCount: 1 });
  assert.equal(through.litFlow, 5, "all counted stages passed: the line runs to 체결, not to the unknown 학습");
  const none = buildStageLine({});
  assert.equal(none.litFlow, -1);
  assert.ok(none.flow.every((s) => s.state === "unknown" && s.value === "—"));
});

test("source pin: the Now screen has the 시장 전체 title, the three tiles, and the folded detail (owner 2026-12-23)", () => {
  const view = read("nowView.tsx");
  assert.match(view, /testID="now-board-title">시장 전체</);
  assert.match(view, /<NowTiles blocked=\{blocked\}/);
  for (const id of ["chance", "risk", "pnl"]) assert.match(view, new RegExp(`id: "${id}"`));
  assert.match(view, /const \[detailOpen, setDetailOpen\] = useState\(false\)/, "the detail is closed until opened");
  assert.match(view, /\{detailOpen \? <View testID="now-detail">/);
  assert.match(view, /숫자는 서버가 시작된 뒤부터 센 값이에요/, "the since-server-start caveat stays visible outside the fold");
  assert.match(view, /value: "알 수 없음"/, "기회 has no server value: it reads 알 수 없음, never a made-up number");
  const board = read("nowBoard.tsx");
  assert.match(board, /stageLine\.bars\.map/);
  assert.match(board, /marketStructureNowStat|stat: MarketStructureNowStat/);
  assert.match(view, /<NowBoardStat stat=\{marketStat\} stageLine=\{stageLine\} \/>/);
  assert.match(view, /embedded onState=\{setMarketState\}/, "the market numbers sit inside the board, not in a plate of their own");
});

test("the bars and the sentence under the big number follow the counted stages; unknown stages are grey and never counted", () => {
  const m = buildStageLine({ eventCount: 39396, decisionCount: 0, orderCount: 0, fillCount: 0, marketRecent: true });
  assert.deepEqual(m.bars, ["passed", "unknown", "stopped", "unknown", "waiting", "waiting", "unknown"]);
  assert.deepEqual(m.sentence, { passed: "시세", stopped: "판단", done: false });
  const through = buildStageLine({ eventCount: 10, decisionCount: 3, orderCount: 2, fillCount: 1 });
  assert.deepEqual(through.sentence, { passed: null, stopped: null, done: true });
  assert.equal(buildStageLine({}).sentence, null);
});

test("the landing circles on the sphere were removed (owner 2026-12-23); the dropping dot and the lit nearby dots remain", () => {
  const src = read("dotSphere.tsx");
  assert.doesNotMatch(src, /scene\.rings|scene\.reticles|scene\.arcs|scene\.triad/);
  assert.match(src, /scene\.drops\.map/);
});

test("the 위험 한도 tile shows the server's loss streak against its limit, and only for whole non-negative counts", () => {
  const { lossStreakOf } = require("../dist/apps/mobile/src/lossLimitModel.js");
  assert.deepEqual(lossStreakOf({ consecutiveLossCount: 1, maxConsecutiveLosses: 3 }), { count: 1, max: 3 });
  assert.deepEqual(lossStreakOf({ consecutiveLossCount: 0, maxConsecutiveLosses: 3 }), { count: 0, max: 3 });
  for (const bad of [null, {}, { consecutiveLossCount: 1 }, { consecutiveLossCount: -1, maxConsecutiveLosses: 3 }, { consecutiveLossCount: 1.5, maxConsecutiveLosses: 3 }, { consecutiveLossCount: 1, maxConsecutiveLosses: 0 }, { consecutiveLossCount: "1", maxConsecutiveLosses: 3 }]) assert.equal(lossStreakOf(bad), null);
  const view = read("nowView.tsx");
  assert.match(view, /lossStreak=\{blocked \? null : lossStreakOf\(rawLossLimit\)\}/);
});

test("the account value row is part of the folded detail, not a row of the board (the final mock has none)", () => {
  const view = read("nowView.tsx");
  assert.ok(view.indexOf('<View testID="now-detail">') < view.indexOf("<InstrumentEquity "), "equity sits inside the detail");
  assert.equal((view.match(/<InstrumentEquity /g) ?? []).length, 1);
});
