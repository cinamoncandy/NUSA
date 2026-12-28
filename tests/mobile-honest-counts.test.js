"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const load = (name) => require(path.join(__dirname, "..", "dist/apps/mobile/src", `${name}.js`));
const read = (file) => fs.readFileSync(path.join(__dirname, "..", "apps/mobile/src", file), "utf8").replace(/\r\n/g, "\n");
const HOUR = 3_600_000, DAY = Date.UTC(2026, 11, 28);

test("an hour the server did not observe has no counts, an observed quiet hour has a real zero", () => {
  const zeros = () => new Array(288).fill(0), decisions = zeros();
  decisions[5 * 12 + 7] = 4; // 14:35 KST
  const m = load("decisionTerrainModel").buildDecisionTerrain({ trace: { since: DAY + 5 * HOUR + 30 * 60_000, bucketMs: 300_000, decisions, orders: zeros() }, now: DAY + 7 * HOUR + 60_000 });
  assert.deepEqual(m.rows.map((r) => [r.hour, r.decisionCount, r.orderCount]), [[9, null, null], [10, null, null], [11, null, null], [12, null, null], [13, null, null], [14, 4, 0], [15, 0, 0], [16, 0, 0]]);
  const dial = load("hourDialModel").buildHourDial(m, 300, null);
  assert.deepEqual(dial.map((n) => n.level), [null, null, null, null, null, 1, 0, 0], "an unobserved hour is an empty socket");
});

test("the loss limit row stands at the moment it was reached, not at the last look", () => {
  const { buildTodayTimeline } = load("recordsTimelineModel"), now = DAY + 6 * HOUR;
  const loss = { consecutiveLossCount: 3, maxConsecutiveLosses: 3, evaluatedAt: now - 1000 };
  const reached = buildTodayTimeline({ lossLimit: { ...loss, limitReachedAt: DAY + 2 * HOUR } }, now)[0];
  assert.equal(reached.time, "11:00"); assert.equal(reached.text, "연속 손실 3/3 도달 · 새 매수 멈춤");
  const older = buildTodayTimeline({ lossLimit: loss }, now)[0];
  assert.equal(older.text, "연속 손실 3/3 확인 · 새 매수 멈춤", "without that moment it only says when it looked");
});

test("시세 says 받는 중 only while prices are recent; unknown freshness shows the count", () => {
  const first = (marketRecent) => load("stageLineModel").buildStageLine({ eventCount: 1234, decisionCount: 1, marketRecent }).stages[0];
  assert.equal(first(true).value, "받는 중");
  assert.equal(first(false).value, "멈춤");
  assert.equal(first(null).value, "1,234"); assert.equal(first(undefined).value, "1,234");
  assert.match(read("nowView.tsx"), /marketRecent: heartbeat\.lastMarketEventAt == null \|\| snapshot == null \? null : marketRecent\(heartbeat\.lastMarketEventAt, snapshot\.generatedAt\)/);
});

test("source pin: every count names the span it was counted over, and a turned down buy is never called waiting", () => {
  const flow = read("riskGateFlow.tsx"), records = read("recordsView.tsx");
  assert.match(flow, /left="오전 9시부터의 숫자"/); assert.doesNotMatch(flow, /대기|기다린|오늘의 숫자/);
  assert.match(records, /\{RECORDS_COUNT_SINCE\}<\/Text>/); assert.match(records, /, \$\{RECORDS_COUNT_SINCE\} \$\{recordsTileCount/);
  assert.equal(load("recordsScreenModel").RECORDS_COUNT_SINCE, "서버 시작 후");
});

test("source pin: reading the Lab again keeps its values on the screen, but never those of another server", () => {
  assert.match(read("learningView.tsx"), /shown\.status === "READY" && shownFor\.current === refreshKey \? shown :/);
});

test("성과: an hour whose account value stayed the same is 변화 없음, only an hour without a record is empty", () => {
  const { buildPerformanceScreen, buildEquitySeries } = load("performanceModel"), now = DAY + 12 * HOUR;
  const event = (hoursAgo, equity) => ({ cycleId: `c${hoursAgo}`, occurredAt: now - hoursAgo * HOUR + 60_000, account: { equity, realizedPnL: 0 } });
  const events = [event(4, 100), event(3, 100), event(1, 90)];
  const performance = { realizedPnL: 0, unrealizedPnL: 0, fees: 0, turnover: 0, completedCycles: 3, filledCycles: 0, winRate: null, expectancy: null, maxDrawdown: 0 };
  const { hours } = buildPerformanceScreen(performance, true, buildEquitySeries(events, now, 31), now, events);
  assert.deepEqual(hours.slice(-4), ["flat", "flat", "empty", "down"]);
});
