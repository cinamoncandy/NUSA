"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const load = (name) => require(path.join(__dirname, "..", "dist/apps/mobile/src", `${name}.js`));
const read = (file) => fs.readFileSync(path.join(__dirname, "..", "apps/mobile/src", file), "utf8");
const { buildStageLine, stageNodes, stagePeriod } = load("stageLineModel");
const { recentFillText, RECENT_FILL_MS } = load("recentFillModel");
const { buildNowScreen } = load("nowScreenModel");

test("the stage row shows the server's counts; an unknown count is a dash and is read aloud as 알 수 없음, never 0", () => {
  const some = stageNodes(buildStageLine({ eventCount: 20352, decisionCount: 0, marketRecent: true }).stages);
  assert.deepEqual(some.map((n) => n.key), ["market", "decision", "order", "fill"]);
  assert.deepEqual(some.map((n) => [n.value, n.spoken, n.state]), [["받는 중", "받는 중", "passed"], ["0", "0", "stopped"], ["—", "알 수 없음", "unknown"], ["—", "알 수 없음", "unknown"]]);
});

const now = Date.UTC(2026, 11, 27, 5, 36);
const fill = (over = {}) => ({ stage: "FILL", status: "PASS", market: "KRW-BTC", occurredAt: now - 60_000, fill: { side: "BUY" }, ...over });

test("a trade is announced only for a recent fill the server recorded", () => {
  assert.deepEqual({ ...recentFillText([fill()], now) }, { headline: "방금 비트코인을 샀어요", sub: "14:35 모의 매수 체결 · 실제 돈은 쓰지 않아요", expiresAt: now - 60_000 + RECENT_FILL_MS });
  assert.equal(recentFillText([fill(), fill({ occurredAt: now - 1_000, market: "KRW-ABC", fill: { side: "SELL" } })], now).headline, "방금 ABC 매도가 체결됐어요");
  for (const events of [null, [], [fill({ stage: "ORDER_INTENT" })], [fill({ occurredAt: now - RECENT_FILL_MS - 1 })], [fill({ occurredAt: now + 120_000 })], [fill({ fill: null })], [fill({ status: "FAIL" })], [fill({ status: undefined })], [fill({ occurredAt: "x" })]]) assert.equal(recentFillText(events, now), null);
});

const base = { phase: "CONNECTED", phaseHeadline: "h", phaseDetail: "d", staleLabel: null, equity: null, totalPnl: null, startingEquity: null, orderReasonText: null, whyLines: [], decisionCount: 0, paperOrderCount: 0, fillCount: 0, collectOnly: true };

test("the statement says 시세를 모으고 있어요 only when market events arrived, and never announces a trade over a stale or halted state", () => {
  assert.equal(buildNowScreen({ ...base, marketEventCount: 12 }).headline, "시세를 모으고 있어요");
  for (const marketEventCount of [0, null, undefined]) assert.equal(buildNowScreen({ ...base, marketEventCount }).headline, "주문 없이 지켜보는 중이에요");
  const recentFill = recentFillText([fill()], now);
  assert.equal(buildNowScreen({ ...base, recentFill }).headline, "방금 비트코인을 샀어요");
  assert.equal(buildNowScreen({ ...base, recentFill, staleLabel: "마지막 확인 2분 전" }).headline, "최근 값을 보여주고 있어요");
  assert.equal(buildNowScreen({ ...base, recentFill, phase: "HALTED" }).headline, "h");
});

test("source pin: 지금 keeps the original sphere (owner 2026-12-27), and the detail keeps every number that left the first view", () => {
  const sphere = read("dotSphere.tsx"), view = read("nowView.tsx"), now = read("instrumentNow.tsx");
  assert.match(sphere, /S = size \* 0\.33/);
  assert.match(sphere, /<Path path=\{dial\.short\}/, "the minute dial is there");
  assert.match(now, /const SPHERE_MAX = 340;/);
  assert.match(now, /<NowPill event=\{event\} nodes=\{stageNodes\(stages\)\} period=\{stagePeriod\(stages\)\}/);
  const detail = view.slice(view.indexOf('testID="now-detail"'));
  for (const marker of ["<StageRow stages={stageLine.stages}", "{board}", "<HeartbeatPulse ", "<InstrumentEquity ", 'testID="now-market-count"']) assert.ok(detail.includes(marker), marker);
  assert.match(view, /model\.why \?\? \(blocked \? null : model\.countNote\)/);
});

test("source pin: 연결 설정 열기 sits right under the statement, above the sphere, and only when the connection needs setup (owner 2026-12-27)", () => {
  const now = read("instrumentNow.tsx"), view = read("nowView.tsx");
  assert.ok(now.indexOf("styles.statement") < now.indexOf('testID="now-setup"') && now.indexOf('testID="now-setup"') < now.indexOf("<DotSphere "));
  assert.match(view, /action=\{needsSetup \? \{ label: "연결 설정 열기", onPress: onGoSettings \} : null\}/);
  assert.doesNotMatch(view, /testID="now-setup"/, "one button, not two");
});

test("source pin: the sphere moves up into the empty edge of its own square, leaves the fill text its place below, and never takes a touch meant for the button", () => {
  const now = read("instrumentNow.tsx");
  const [, up, back] = now.match(/scene: \{ marginTop: -(\d+), paddingBottom: (\d+) \}/).map(Number);
  // Owner 2026-12-29: the pill sits 18 points lower than before, so the mirror under the sphere is not cut off by it.
  assert.equal(up - back, -2, "what lies below the sphere moves down by this much and no more");
  const water = load("waterRippleModel").waterFrame(360, 393);
  assert.ok(water.room - back < 4, "the pill covers at most the faded edge of the water");
  // The minute dial is the outermost thing drawn; on a common phone width it stays under the line above.
  const { apparentRadius } = load("dotSphereModel"), size = 360;
  assert.ok(up <= size / 2 - (apparentRadius(size * 0.33) * 1.16 + 4.5), "only the empty edge is used");
  assert.match(now, /<View style=\{styles\.scene\} pointerEvents="none"/);
});

test("stage counts say 서버 시작 후 누계 when they differ from today's loss limit counts; nothing is said when no count is known (GRILL-001)", () => {
  const { buildRiskGate } = load("riskGateModel");
  const stages = buildStageLine({ eventCount: 90_000, decisionCount: 4_200, orderCount: 7, fillCount: 6 }).stages;
  const gate = buildRiskGate({ lossLimitState: "STOPPED", decisionCount: 310, paperOrderCount: 0 });
  assert.equal(stageNodes(stages)[1].value, "4,200");
  assert.equal(gate.decisions, 310, "today's count is another number");
  assert.equal(stagePeriod(stages), "서버 시작 후 누계");
  assert.equal(stagePeriod(buildStageLine({}).stages), null);
  assert.match(read("instrumentNow.tsx"), /testID="now-stage-period">\{period\}</);
  assert.match(read("nowPill.tsx"), /testID="now-pill-period">\{period\}</);
});

test("방금 …샀어요 goes away by itself when it expires, with no new data, and its timer is cleaned up (GRILL-002)", (t) => {
  const mobile = require("node:module").createRequire(path.join(__dirname, "..", "apps/mobile/package.json"));
  // The hook must use the same React as the renderer.
  const Module = require("node:module"), original = Module._resolveFilename;
  const reactFile = mobile.resolve("react");
  Module._resolveFilename = function resolve(request, ...rest) { return request === "react" ? reactFile : original.call(this, request, ...rest); };
  let useRecentFill;
  try { ({ useRecentFill } = load("useRecentFill")); } finally { Module._resolveFilename = original; }
  const React = mobile("react"), { act, create } = mobile("react-test-renderer");
  const before = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  t.after(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = before; });
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now });
  const events = [fill()];
  function Probe({ list }) { return useRecentFill(list)?.headline ?? "없음"; }
  let view;
  act(() => { view = create(React.createElement(Probe, { list: events })); });
  assert.equal(view.toJSON(), "방금 비트코인을 샀어요");
  act(() => { t.mock.timers.tick(RECENT_FILL_MS - 60_000); });
  assert.equal(view.toJSON(), "방금 비트코인을 샀어요", "still true at the exact end");
  act(() => { t.mock.timers.tick(1); });
  assert.equal(view.toJSON(), "없음", "gone without a new render from outside");
  const newer = [fill({ occurredAt: Date.now() })];
  act(() => { view.update(React.createElement(Probe, { list: newer })); });
  assert.equal(view.toJSON(), "방금 비트코인을 샀어요");
  act(() => { view.unmount(); });
  const cleared = t.mock.method(console, "error", () => {});
  t.mock.timers.tick(RECENT_FILL_MS * 2);
  assert.equal(cleared.mock.callCount(), 0);
  assert.match(read("useRecentFill.ts"), /return \(\) => clearTimeout\(timer\);/);
});
