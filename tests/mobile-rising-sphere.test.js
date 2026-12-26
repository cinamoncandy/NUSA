"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const load = (name) => require(path.join(__dirname, "..", "dist/apps/mobile/src", `${name}.js`));
const read = (file) => fs.readFileSync(path.join(__dirname, "..", "apps/mobile/src", file), "utf8");
const rising = load("risingSphereModel");
const { project } = load("dotSphereModel");
const { buildStageLine } = load("stageLineModel");
const { recentFillText, RECENT_FILL_MS } = load("recentFillModel");
const { buildNowScreen } = load("nowScreenModel");

test("on every phone width the four stages and their labels stay on the screen and above the sphere, in order", () => {
  for (const width of [320, 360, 390, 412, 480, 560, 900]) {
    const frame = rising.risingFrame(width);
    assert.ok(frame.width <= rising.RISING_MAX_WIDTH);
    const { nodes, radius } = rising.stageArc(buildStageLine({ eventCount: 9, decisionCount: 3, orderCount: 1, fillCount: 1 }).stages, frame);
    assert.deepEqual(nodes.map((n) => n.key), ["market", "decision", "order", "fill"]);
    for (const [i, node] of nodes.entries()) {
      assert.ok(node.x - 34 >= 0 && node.x + 34 <= frame.width, `${width} ${node.key} label fits`);
      assert.ok(node.y - 58 >= 0 && node.y < frame.height, `${width} ${node.key} height`);
      assert.ok(Math.abs(Math.hypot(node.x - frame.cx, node.y - frame.cy) - radius) < 1e-6);
      if (i > 0) assert.ok(node.x - nodes[i - 1].x >= 56, `${width} labels do not run into each other`);
    }
  }
  assert.equal(rising.risingFrame(0), null);
  assert.equal(rising.risingFrame(Number.NaN), null);
});

test("the arc shows the server's counts; an unknown count is a dash and is read aloud as 알 수 없음, never 0", () => {
  const frame = rising.risingFrame(412);
  const some = rising.stageArc(buildStageLine({ eventCount: 20352, decisionCount: 0 }).stages, frame).nodes;
  assert.deepEqual(some.map((n) => [n.value, n.spoken, n.state]), [["받는 중", "받는 중", "passed"], ["0", "0", "stopped"], ["—", "알 수 없음", "unknown"], ["—", "알 수 없음", "unknown"]]);
});

test("a market tick and a fill always land on a spot that can be seen, for any time and turn", () => {
  const frame = rising.risingFrame(390);
  for (let i = 0; i < 200; i += 1) {
    const yaw = i * 0.37, at = 1_798_000_000_000 + i * 7919;
    for (const target of [rising.risingTickFor(at, at, frame, yaw).target, rising.risingFillTarget(frame, yaw)]) {
      const p = project(target, yaw, frame.cx, frame.cy, frame.scale);
      assert.ok(rising.inFrame(p, frame) && p.y > rising.RISING_TOP && p.y <= frame.fadeFrom + 45, `${i} ${p.y}`);
    }
  }
});

const now = Date.UTC(2026, 11, 27, 5, 36);
const fill = (over = {}) => ({ stage: "FILL", market: "KRW-BTC", occurredAt: now - 60_000, fill: { side: "BUY" }, ...over });

test("a trade is announced only for a recent fill the server recorded", () => {
  assert.deepEqual({ ...recentFillText([fill()], now) }, { headline: "방금 비트코인을 샀어요", sub: "14:35 모의 매수 체결 · 실제 돈은 쓰지 않아요" });
  assert.equal(recentFillText([fill(), fill({ occurredAt: now - 1_000, market: "KRW-ABC", fill: { side: "SELL" } })], now).headline, "방금 ABC 매도가 체결됐어요");
  for (const events of [null, [], [fill({ stage: "ORDER_INTENT" })], [fill({ occurredAt: now - RECENT_FILL_MS - 1 })], [fill({ occurredAt: now + 120_000 })], [fill({ fill: null })], [fill({ occurredAt: "x" })]]) assert.equal(recentFillText(events, now), null);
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

test("source pin: the whole sphere on other screens is unchanged, and the detail keeps every number that left the first view", () => {
  const sphere = read("dotSphere.tsx"), view = read("nowView.tsx");
  assert.match(sphere, /rising\?\.scale \?\? size \* 0\.33/);
  assert.match(sphere, /rising != null \? null : <><Path path=\{dial\.short\}/, "the minute dial stays on the whole sphere");
  const detail = view.slice(view.indexOf('testID="now-detail"'));
  for (const marker of ["{board}", "<HeartbeatPulse ", "<InstrumentEquity ", 'testID="now-market-count"']) assert.ok(detail.includes(marker), marker);
  assert.match(view, /model\.why \?\? \(blocked \? null : model\.countNote\)/);
});
