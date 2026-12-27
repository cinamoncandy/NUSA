const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const source = fs.readFileSync(path.join(root, "apps/mobile/src/performanceModel.ts"), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const shim = { exports: {} };
new Function("module", "exports", "require", compiled)(shim, shim.exports, require);
const { buildPerformanceScreen } = shim.exports;

const perf = (over = {}) => ({ realizedPnL: -40, unrealizedPnL: 11, fees: 38, turnover: 80000, completedCycles: 1200, filledCycles: 8, winRate: 0.375, expectancy: -5, maxDrawdown: 0.061, ...over });
/** One server event that carries the account: without it every result reads as unknown. */
const measured = [{ cycleId: "m", occurredAt: 1, account: { realizedPnL: 0 } }];

test("performance is shown only for a server-sourced projection", () => {
  const off = buildPerformanceScreen(perf(), false);
  assert.equal(off.available, false);
  assert.equal(off.rows.length, 0);
});

test("rows read in plain Korean with signed won and honest empties", () => {
  const screen = buildPerformanceScreen(perf(), true, [], 0, measured);
  const row = (label) => screen.rows.find((r) => r.label === label);
  assert.equal(row("총 손익").value, "−₩29");
  assert.equal(row("총 손익").tone, "neg");
  assert.equal(row("승률").value, "38%");
  assert.equal(row("최대 낙폭").value, "−6.10%", "the drawdown is a ratio of the peak, not an amount in KRW");
  assert.equal(row("체결 사이클 / 전체").value, "8 / 1,200");
  const empty = buildPerformanceScreen(perf({ winRate: null, expectancy: null, filledCycles: 0, maxDrawdown: 0 }), true, [], 0, measured);
  assert.equal(empty.rows.find((r) => r.label === "승률").value, "아직 없음");
  assert.match(empty.headline, /이릅니다/);
});

test("the headline explains the two windows only when there is a result but no fill", () => {
  const withPnl = buildPerformanceScreen(perf({ filledCycles: 0, realizedPnL: -6925, unrealizedPnL: -7 }), true, [], 0, measured);
  assert.match(withPnl.headline, /아직 체결이 없어/);
  assert.match(withPnl.headline, /계좌 누적 기준/);
  const offsetting = buildPerformanceScreen(perf({ filledCycles: 0, realizedPnL: -5, unrealizedPnL: 5 }), true, [], 0, measured);
  assert.match(offsetting.headline, /계좌 누적 기준/);
  const flat = buildPerformanceScreen(perf({ filledCycles: 0, realizedPnL: 0, unrealizedPnL: 0 }), true, [], 0, measured);
  assert.doesNotMatch(flat.headline, /계좌 누적/);
  const filled = buildPerformanceScreen(perf({ filledCycles: 8 }), true, [], 0, measured);
  assert.doesNotMatch(filled.headline, /계좌 누적/);
});

test("More → 성과 routes to the real screen; Risk/System/Help stay honest placeholders", () => {
  const app = fs.readFileSync(path.join(root, "apps/mobile/App.tsx"), "utf8");
  assert.match(app, /detailSurface === "Performance" \? <PerformanceView screen=\{buildPerformanceScreen\(paperLearningState\.performance, paperLearningState\.dataSource === "SERVER_STREAM", buildEquitySeries\(paperLearningState\.timeline, Date\.now\(\), 31\), Date\.now\(\), paperLearningState\.timeline\)\}/);
  assert.match(app, /detailSurface === "Risk" \|\| detailSurface === "SystemStatus" \|\| detailSurface === "Help" \?/);
});

test("the equity series keeps server account points from the last 7 days, deduplicated, oldest first", () => {
  const { buildEquitySeries } = shim.exports;
  const day = 86_400_000, now = 10 * day;
  const series = buildEquitySeries([
    { occurredAt: now - 8 * day, account: { equity: 1 } },
    { occurredAt: now - 2 * day, account: { equity: 10000 } },
    { occurredAt: now - day, account: { equity: 10000 } },
    { occurredAt: now - day / 2 },
    { occurredAt: now - 1000, account: { equity: 9971 } },
  ], now);
  assert.deepEqual(series.map((p) => p.equity), [10000, 9971]);
  const view = fs.readFileSync(path.join(root, "apps/mobile/src/paperLearningMonitorView.tsx"), "utf8");
  assert.match(view, /state\.dataSource === "SERVER_STREAM" \? <EquityChart points=\{buildEquitySeries\(state\.timeline, Date\.now\(\)\)\} \/>/);
});

const { buildPeriodPerformance, PERIOD_WINDOWS } = shim.exports;
const DAY = 86_400_000;
const NOW = 1_800_000_000_000;

test("periods: daily, weekly and monthly change of the account value; a window is shown only when the history reaches its start", () => {
  assert.deepEqual(PERIOD_WINDOWS.map((w) => w.days), [1, 7, 30]);
  const none = buildPeriodPerformance([], NOW);
  assert.equal(none.length, 3);
  assert.ok(none.every((r) => r.value === "기록 없음" && r.tone === "neutral"));
  const points = [{ at: NOW - 40 * DAY, equity: 1_000_000 }, { at: NOW - 8 * DAY, equity: 1_010_000 }, { at: NOW - 2 * DAY, equity: 1_000_000 }, { at: NOW - 3_600_000, equity: 1_005_000 }];
  const rows = buildPeriodPerformance(points, NOW);
  assert.match(rows[0].label, /^일간/);
  assert.match(rows[1].label, /^주간/);
  assert.match(rows[2].label, /^월간/);
  assert.equal(rows[0].value, "+₩5,000 (+0.50%)", "daily: baseline is the last point at or before 24h ago (1,000,000), now 1,005,000");
  assert.equal(rows[0].tone, "pos");
  assert.equal(rows[1].value, "−₩5,000 (−0.50%)", "weekly: the last point at or before 7 days ago is the 1,010,000 of day -8");
  assert.equal(rows[1].tone, "neg");
  assert.equal(rows[2].value, "+₩5,000 (+0.50%)", "monthly: baseline 1,000,000 from day -40");
});

test("periods: history shorter than a window says how much history there is and never guesses", () => {
  const short = [{ at: NOW - 3 * DAY, equity: 1_000_000 }, { at: NOW - 1000, equity: 1_001_000 }];
  const rows = buildPeriodPerformance(short, NOW);
  assert.equal(rows[0].value, "+₩1,000 (+0.10%)", "daily is covered");
  assert.equal(rows[1].value, "기록 3일치만 있어요");
  assert.equal(rows[2].value, "기록 3일치만 있어요");
  assert.ok(rows.slice(1).every((r) => r.tone === "neutral"));
  const fresh = buildPeriodPerformance([{ at: NOW - 3_600_000, equity: 1_000_000 }], NOW);
  assert.ok(fresh.every((r) => r.value === "기록 1일 미만"));
});

test("periods: bad input is ignored, a zero baseline shows no percentage, the screen carries the rows only when server-sourced", () => {
  const noisy = [{ at: Number.NaN, equity: 1 }, { at: NOW - 2 * DAY, equity: Number.NaN }, { at: NOW + 5, equity: 9 }, { at: NOW - 2 * DAY, equity: 0 }, { at: NOW - 1000, equity: 500 }];
  const rows = buildPeriodPerformance(noisy, NOW);
  assert.equal(rows[0].value, "+₩500", "no percentage when the baseline is zero");
  assert.ok(buildPeriodPerformance([{ at: 1, equity: 1 }], 0).every((r) => r.value === "기록 없음"));
  const off = buildPerformanceScreen(perf(), false, [{ at: NOW - 2 * DAY, equity: 1 }], NOW);
  assert.equal(off.periods.length, 0);
  const on = buildPerformanceScreen(perf(), true, [{ at: NOW - 2 * DAY, equity: 1_000_000 }, { at: NOW - 1000, equity: 1_000_100 }], NOW);
  assert.equal(on.periods.length, 3);
  assert.equal(on.periods[0].value, "+₩100 (+0.01%)");
  assert.equal(buildPerformanceScreen(perf(), true, [], 0, measured).periods.length, 3, "no equity points: three honest empty rows");
});

const { buildStrategyPerformance } = shim.exports;
test("strategies: realized change is credited to the strategy of the later cycle; the first observed cycle is only the baseline", () => {
  const ev = (cycleId, at, strategyId, extra = {}) => ({ cycleId, occurredAt: at, ...(strategyId ? { strategyId } : {}), ...extra });
  const events = [
    ev("c1", 1, "SMA", { account: { realizedPnL: 100 } }),
    ev("c2", 2, "SMA", { account: { realizedPnL: 130 } }), ev("c2", 2, "SMA", { fill: { fee: 5 } }),
    ev("c3", 3, "RSI", { account: { realizedPnL: 110 } }), ev("c3", 3, "RSI", { fill: { fee: 7 } }), ev("c3", 3, "RSI", { fill: { fee: 3 } }),
    ev("c4", 4, undefined, { account: { realizedPnL: 110 } }),
  ];
  const rows = buildStrategyPerformance(events);
  const byLabel = Object.fromEntries(rows.map((r) => [r.label, r]));
  assert.equal(byLabel["전략 SMA"].value, "실현 +₩30 · 체결 1회 · 수수료 ₩5", "c2 adds +30; c1 is the baseline");
  assert.equal(byLabel["전략 SMA"].tone, "pos");
  assert.equal(byLabel["전략 RSI"].value, "실현 −₩20 · 체결 2회 · 수수료 ₩10");
  assert.equal(byLabel["전략 RSI"].tone, "neg");
  assert.equal(byLabel["전략 미지정"].value, "실현 ₩0 · 체결 0회 · 수수료 ₩0");
  assert.equal(byLabel["전략 미지정"].tone, "neutral");
});

test("strategies: a realized change or a fill nobody measured reads unknown, never 0", () => {
  const value = (events) => buildStrategyPerformance(events)[0].value;
  assert.equal(value([{ cycleId: "a", occurredAt: 1, strategyId: "A" }]), "실현 알 수 없음 · 체결·수수료 알 수 없음");
  assert.equal(value([{ cycleId: "a", occurredAt: 1, strategyId: "A", account: { realizedPnL: 50 } }]), "실현 알 수 없음 · 체결 0회 · 수수료 ₩0", "the first cycle is only the baseline");
  assert.equal(value([{ cycleId: "a", occurredAt: 1, strategyId: "A", account: { realizedPnL: 50 } }, { cycleId: "b", occurredAt: 2, strategyId: "A", account: { realizedPnL: 50 } }]), "실현 ₩0 · 체결 0회 · 수수료 ₩0", "a measured 0 stays 0");
});

test("strategies: no events, bad rows and more than six strategies stay honest and bounded", () => {
  assert.deepEqual(buildStrategyPerformance([]), []);
  assert.deepEqual(buildStrategyPerformance([{ cycleId: 5, occurredAt: 1 }, { cycleId: "x", occurredAt: Number.NaN }]), []);
  const many = Array.from({ length: 9 }, (_, i) => ({ cycleId: `c${i}`, occurredAt: i + 1, strategyId: `S${i}`, account: { realizedPnL: i } }));
  assert.equal(buildStrategyPerformance(many).length, 6, "capped");
  const off = buildPerformanceScreen(perf(), false, [], 0, many);
  assert.equal(off.strategies.length, 0, "only for a server-sourced projection");
  assert.equal(buildPerformanceScreen(perf(), true, [], 0, many).strategies.length, 6);
});
