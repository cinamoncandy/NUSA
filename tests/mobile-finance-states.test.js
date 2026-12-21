"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { buildChartViewModel, chartErrorMessage, describeChartGaps, parsePublicCandles, aggregatePublicCandles } = require("../dist/apps/mobile/src/chartViewModel.js");
const { buildPortfolioViewState, explainPortfolioFailure } = require("../dist/apps/mobile/src/portfolioViewModel.js");
const read = (f) => fs.readFileSync(`apps/mobile/src/${f}`, "utf8").replace(/\r\n/g, "\n");

const row = (i, volume = 1) => ({ market: "KRW-BTC", candle_date_time_utc: new Date(i * 60_000).toISOString().replace(".000Z", ""), opening_price: 100 + i, high_price: 110 + i, low_price: 95 + i, trade_price: 105 + i, candle_acc_trade_volume: volume });
const build = (rows, interval = "1m") => buildChartViewModel({ market: "KRW-BTC", interval, rawCandles: rows, currentPrice: 105, connectionState: "CONNECTED", stale: false });

test("chart counts the minutes with no candle and never fills them", () => {
  const model = build([row(0), row(1), row(4), row(5)]);
  assert.equal(model.state, "READY");
  assert.equal(model.candles.length, 4, "the missing minutes are not invented");
  assert.equal(model.gapMinutes, 2);
  assert.equal(model.skippedBuckets, 0);
  assert.equal(build([row(0), row(1), row(2)]).gapMinutes, 0);
});

test("chart counts the 5m groups it leaves out because a minute is missing", () => {
  const rows = [...Array(10).keys()].filter((i) => i !== 2).map((i) => row(i));
  const model = build(rows, "5m");
  assert.equal(model.candles.length, 1, "only the complete group is drawn");
  assert.equal(model.skippedBuckets, 1);
  assert.equal(model.gapMinutes, 1);
  const base = parsePublicCandles(rows, "KRW-BTC");
  assert.deepEqual({ ...describeChartGaps(base, "5m", aggregatePublicCandles(base, "5m")) }, { gapMinutes: 1, skippedBuckets: 1 });
});

test("a real zero volume stays a real zero in the model (the view draws no bar for it, not a stub)", () => {
  const model = build([row(0, 0), row(1, 3)]);
  assert.equal(model.candles[0].volume, 0);
  assert.equal(model.candles[1].volume, 3);
  assert.equal(model.volume, 3);
  const view = read("chartView.tsx");
  assert.match(view, /height: bar\.volume > 0 \? Math\.max\(3, \(bar\.volume \/ maxVolume\) \* 42\) : 0/);
});

test("chart errors are shown as Korean sentences, never as codes or English", () => {
  for (const code of ["MARKET_DATA_NOT_READY", "PRICE_NOT_RECEIVED", "NO_COMPLETE_CANDLES", "candle 2 OHLCV is invalid", "something unexpected", null]) {
    const text = chartErrorMessage(code);
    assert.match(text, /[가-힣]/);
    assert.doesNotMatch(text, /MARKET_DATA|PRICE_NOT|OHLCV|unexpected/);
  }
  assert.match(read("chartView.tsx"), /message=\{chartErrorMessage\(model\.error\)\}/);
  assert.doesNotMatch(read("chartView.tsx"), /Market data is unavailable/);
});

const account = (over = {}) => ({ observedAt: "2026-12-12T00:00:00Z", mode: "PAPER", openOrderCount: 0, account: { cash: 600, equity: 1000, unrealizedPnl: 0, assetValue: 400, markPrice: 100, position: { market: "KRW-BTC", quantity: 4, averagePrice: 100, realizedPnl: 0 }, ...over } });

test("portfolio: a consistent account is READY; a server that has no value is UNAVAILABLE; numbers that do not add up are INCONSISTENT", () => {
  assert.equal(buildPortfolioViewState(account()).state, "READY");
  const unavailable = buildPortfolioViewState(account({ available: false, reason: "MARKET_DATA_UNAVAILABLE" }));
  assert.equal(unavailable.state, "UNREADABLE");
  assert.equal(unavailable.failure.kind, "UNAVAILABLE");
  const inconsistent = buildPortfolioViewState(account({ equity: 900 }));
  assert.equal(inconsistent.failure.kind, "INCONSISTENT");
  assert.match(inconsistent.failure.title, /맞지 않아요/);
  const noMark = buildPortfolioViewState(account({ markPrice: 0 }));
  assert.equal(noMark.failure.kind, "INCONSISTENT");
});

test("portfolio: a malformed number is INVALID and no value from the response is repeated in the text", () => {
  const bad = buildPortfolioViewState(account({ cash: Number.NaN }));
  assert.equal(bad.failure.kind, "INVALID");
  assert.doesNotMatch(JSON.stringify(bad.failure), /NaN|600|1000/);
  assert.equal(explainPortfolioFailure("not an error").kind, "INVALID");
});

test("source pin: the portfolio screen shows why a snapshot could not be read, and warns on inconsistent totals without hiding the server's own numbers", () => {
  const view = read("portfolioView.tsx");
  assert.match(view, /buildPortfolioViewState\(snapshot\)/);
  assert.match(view, /testID="portfolio-consistency-notice"/);
  assert.match(view, /title=\{serverFailure\?\.title \?\? "자산과 손익 알 수 없음"\}/);
});
