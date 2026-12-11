const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { buildStageDetail, formatServerAgo, STAGE_DETAIL_SOURCE_NOTE } = require("../dist/apps/mobile/src/stageDetailModel.js");

const base = { lastHeartbeatAt: 1_000_000, lastMarketEventAt: 988_000, eventCount: 39396, decisionCount: 0, buySignalCount: 0, buyBlockedCount: 0, paperOrderCount: 0, paperFillCount: 0 };

test("the decision stage is the broken one and every row reads the server counter it was judged from", () => {
  const rows = buildStageDetail("DECISION", base);
  assert.deepEqual(rows.map((r) => [r.id, r.state]), [["MARKET", "PASSED"], ["DECISION", "BROKEN"], ["ORDER", "AHEAD"], ["FILL", "AHEAD"]]);
  assert.equal(rows[0].value, "마지막 시세 12초 전", "server clock: heartbeat minus last market event");
  assert.equal(rows[0].note, "이벤트 39,396개");
  assert.equal(rows[1].value, "0건");
  assert.equal(rows[2].value, "0건");
  assert.equal(rows[3].value, "0건");
});

test("a missing or malformed counter is 알 수 없음, never 0", () => {
  const rows = buildStageDetail("DECISION", { ...base, decisionCount: undefined, paperOrderCount: -1, paperFillCount: "3", lastMarketEventAt: Number.NaN });
  assert.equal(rows[0].value, "알 수 없음");
  assert.equal(rows[1].value, "알 수 없음");
  assert.equal(rows[2].value, "알 수 없음");
  assert.equal(rows[3].value, "알 수 없음");
});

test("a feed that never produced a market event says so instead of a time", () => {
  assert.equal(buildStageDetail("MARKET", { ...base, lastMarketEventAt: null })[0].value, "아직 시세 없음");
});

test("blocked buy signals are shown only when there are some", () => {
  assert.equal(buildStageDetail("ORDER", { ...base, buySignalCount: 5, buyBlockedCount: 5 })[2].note, "주문 전에 막힌 신호 5건");
  assert.equal(buildStageDetail("ORDER", base)[2].note, null);
});

test("no input or an unknown broken stage gives no detail", () => {
  assert.equal(buildStageDetail("DECISION", null), null);
  assert.equal(buildStageDetail(undefined, base), null);
});

test("server-relative times use whole, floored units and reject negatives", () => {
  assert.equal(formatServerAgo(59_999), "59초 전");
  assert.equal(formatServerAgo(60_000), "1분 전");
  assert.equal(formatServerAgo(3_600_000), "1시간 전");
  assert.equal(formatServerAgo(172_800_000), "2일 전");
  assert.equal(formatServerAgo(-1), "알 수 없음");
  assert.equal(STAGE_DETAIL_SOURCE_NOTE, "서버 집계 · 서버가 시작된 뒤부터 센 값이에요");
});

test("the broken-stage card toggles the detail and hides it for a stale snapshot", () => {
  const src = fs.readFileSync("apps/mobile/src/nowView.tsx", "utf8").replace(/\r\n/g, "\n");
  assert.match(src, /const \[stageDetailOpen, setStageDetailOpen\] = useState\(false\);/);
  assert.match(src, /brokenStage == null \|\| stale \? null : buildStageDetail\(brokenStage\.stage, heartbeat\)/);
  assert.match(src, /accessibilityState=\{\{ expanded: stageDetailOpen \}\}/);
  assert.match(src, /stageDetailOpen && stageDetail != null/);
  assert.doesNotMatch(src.match(/detailHint: \{[^}]*\}/)[0], /#[0-9a-fA-F]{3,6}/, "no raw hex in the detail styles");
});

test("stage trace labels light in order 90 ms apart and the stages after the broken one stay faint; detail rows reveal in order", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const trace = require("../dist/apps/mobile/src/stageTraceModel.js");
  assert.equal(trace.STAGE_STEP_MS, 90);
  assert.equal(trace.traceLabelOpacity("PASSED"), 1);
  assert.equal(trace.traceLabelOpacity("BROKEN"), 1);
  assert.ok(trace.traceLabelOpacity("AHEAD") < 1, "a stage not reached is never drawn as lit");
  const kit = fs.readFileSync(path.join(__dirname, "..", "apps/mobile/src/aiKit.tsx"), "utf8").replace(/\r\n/g, "\n");
  assert.match(kit, /delay: index \* STAGE_STEP_MS/);
  assert.match(kit, /reducedMotion !== false\) \{ v\.setValue\(target\)/);
  assert.doesNotMatch(kit.slice(kit.indexOf("function TraceLabel"), kit.indexOf("export function StageTrace")), /Animated\.loop/);
  const view = fs.readFileSync(path.join(__dirname, "..", "apps/mobile/src/nowView.tsx"), "utf8").replace(/\r\n/g, "\n");
  assert.match(view, /<Reveal key=\{row\.id\} index=\{rowIndex\} reducedMotion=\{reduced\}>/);
});
