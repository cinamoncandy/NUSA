"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { LOOKS, MARKETS, addDays, archiveDelistedMarket, buildSeries, fetchDataset, fetchMarketCandles, hashedEnvelope, runLook, serializeJson } = require("../scripts/alpha-lab/breadth-look.js");

const LAST_TRADING_DAY = "2027-01-11";
const MARKET = "KRW-WAVES";
const at = (iso) => Date.parse(iso);

/** Synthetic Upbit: every market is flat at 100; the delisted one falls 10 percent a day over its last five closed days, then answers 404 for every day. */
function upbit({ delisted = new Map() } = {}) {
  const price = (market, day) => {
    const last = delisted.get(market);
    if (last === undefined) return 100;
    const left = Math.round((at(last) - at(day)) / 86_400_000);
    return 100 * 0.9 ** Math.max(0, 6 - left);
  };
  return async (url) => {
    const query = new URL(url).searchParams;
    const market = query.get("market");
    const last = delisted.get(market);
    if (last !== undefined && Date.now() >= at(`${last}T06:00:00.000Z`)) return { ok: false, status: 404, json: async () => ({ error: { name: 404, message: "Code not found" } }) };
    const newest = addDays(query.get("to").slice(0, 10), -1);
    const rows = Array.from({ length: 200 }, (_, index) => addDays(newest, -index)).map((day) => ({ market, candle_date_time_utc: `${day}T00:00:00Z`, trade_price: price(market, day) }));
    return { ok: true, status: 200, json: async () => rows };
  };
}
async function inTemp(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-breadth-delisted-"));
  try { return await run(directory); } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}
/** The registered pause between requests is real time; it is skipped so 56 markets take no seconds. */
function clock(t, iso) {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: at(iso) });
  t.mock.method(globalThis, "setTimeout", (callback) => { queueMicrotask(callback); return 0; });
}
const delisted = new Map([[MARKET, LAST_TRADING_DAY]]);

test("a delisted market keeps its loss in L60 through the archive of its last trading day", async (t) => inTemp(async (directory) => {
  const archives = path.join(directory, "archives");
  fs.mkdirSync(archives);
  clock(t, `${LAST_TRADING_DAY}T00:20:00.000Z`);
  const kept = await archiveDelistedMarket(MARKET, LAST_TRADING_DAY, path.join(archives, `${MARKET}.json`), { fetchImpl: upbit({ delisted }) });
  assert.equal(kept.lastDay, "2027-01-10");
  assert.deepEqual(Object.keys(kept).sort(), ["candles", "firstDay", "lastDay", "market", "missingDays", "sha256"], "no price leaves the archive step");

  clock(t, "2027-02-04T03:10:00.000Z");
  const data = path.join(directory, "look");
  await fetchDataset(data, { fetchImpl: upbit({ delisted }), lookName: "L60", archiveDirectory: archives });
  const manifest = JSON.parse(fs.readFileSync(path.join(data, "manifest.json"), "utf8")).payload;
  assert.equal(manifest.files.length, 56);
  assert.deepEqual(manifest.files.filter((file) => file.archive).map((file) => [file.market, file.archive.lastTradingDay, file.archive.sha256]), [[MARKET, LAST_TRADING_DAY, kept.sha256]]);
  assert.equal(runLook(data, "L60").envelope.payload.look, "L60");

  const read = (market) => new Map(JSON.parse(fs.readFileSync(path.join(data, "candles", `${market}.json`), "utf8")).map((candle) => [candle.date, candle.close]));
  const days = new Map(buildSeries(new Map(MARKETS.map((market) => [market, read(market)])), "L60").map((day) => [day.heldDay, day]));
  assert.ok(Math.abs(days.get("2027-01-10").dailyReturn - -0.1 / 56) < 1e-12, "the last fall is in the basket");
  assert.equal(days.get("2027-01-11").eligibleCount, 56);
  assert.equal(days.get("2027-01-11").dailyReturn, 0, "the day without a closed candle is held flat, as registered");
  assert.equal(days.get("2027-01-12").eligibleCount, 55, "and the market is out from the next signal day");
}));

test("a delisted market without an archive still stops the look", async (t) => inTemp(async (directory) => {
  clock(t, "2027-02-04T03:10:00.000Z");
  await assert.rejects(() => fetchDataset(path.join(directory, "look"), { fetchImpl: upbit({ delisted }), lookName: "L60", archiveDirectory: directory }), /UPBIT_HTTP_404/);
  assert.equal(fs.existsSync(path.join(directory, "look", "manifest.json")), false);
}));

test("a market that still trades is fetched live, even when an archive exists, and other errors never use one", async (t) => inTemp(async (directory) => {
  clock(t, `${LAST_TRADING_DAY}T00:20:00.000Z`);
  await archiveDelistedMarket(MARKET, LAST_TRADING_DAY, path.join(directory, `${MARKET}.json`), { fetchImpl: upbit({ delisted }) });
  clock(t, "2027-02-04T03:10:00.000Z");
  await fetchDataset(path.join(directory, "live"), { fetchImpl: upbit(), lookName: "L60", archiveDirectory: directory });
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, "live", "manifest.json"), "utf8")).payload;
  assert.equal(manifest.files.some((file) => file.archive), false);
  const failing = async (url) => (new URL(url).searchParams.get("market") === MARKET ? { ok: false, status: 500 } : upbit()(url));
  await assert.rejects(() => fetchDataset(path.join(directory, "error"), { fetchImpl: failing, lookName: "L60", archiveDirectory: directory }), /UPBIT_HTTP_500/);
}));

test("an archive is refused on any other day, for an unregistered market, and when it already exists", async (t) => inTemp(async (directory) => {
  const file = path.join(directory, `${MARKET}.json`);
  clock(t, "2027-01-10T23:59:00.000Z");
  await assert.rejects(() => archiveDelistedMarket(MARKET, LAST_TRADING_DAY, file, { fetchImpl: upbit({ delisted }) }), /ARCHIVE_REQUIRES_LAST_TRADING_DAY/);
  clock(t, `${LAST_TRADING_DAY}T00:20:00.000Z`);
  await assert.rejects(() => archiveDelistedMarket("KRW-CVC", LAST_TRADING_DAY, file, { fetchImpl: upbit({ delisted }) }), /ARCHIVE_MARKET_NOT_REGISTERED/);
  assert.equal(fs.existsSync(file), false);
  await archiveDelistedMarket(MARKET, LAST_TRADING_DAY, file, { fetchImpl: upbit({ delisted }) });
  await assert.rejects(() => archiveDelistedMarket(MARKET, LAST_TRADING_DAY, file, { fetchImpl: upbit({ delisted }) }), /EEXIST/);
}));

test("a changed, foreign or shortened archive is refused", async (t) => inTemp(async (directory) => {
  const file = path.join(directory, `${MARKET}.json`);
  clock(t, `${LAST_TRADING_DAY}T00:20:00.000Z`);
  await archiveDelistedMarket(MARKET, LAST_TRADING_DAY, file, { fetchImpl: upbit({ delisted }) });
  const { payload, sha256 } = JSON.parse(fs.readFileSync(file, "utf8"));
  clock(t, "2027-02-04T03:10:00.000Z");
  const attempt = async (name, envelope) => {
    fs.writeFileSync(file, serializeJson(envelope));
    return fetchDataset(path.join(directory, name), { fetchImpl: upbit({ delisted }), lookName: "L60", archiveDirectory: directory });
  };
  await assert.rejects(() => attempt("a", { payload: { ...payload, candles: payload.candles.map((candle) => ({ ...candle, close: 100 })) }, sha256 }), /DELISTED_ARCHIVE_HASH_MISMATCH/);
  await assert.rejects(() => attempt("b", hashedEnvelope({ ...payload, market: "KRW-AHT" })), /DELISTED_ARCHIVE_INVALID/);
  await assert.rejects(() => attempt("c", hashedEnvelope({ ...payload, candles: payload.candles.slice(0, -3) })), /DELISTED_ARCHIVE_INCOMPLETE/);
  const candles = payload.candles;
  await assert.rejects(() => attempt("d", hashedEnvelope({ ...payload, candles: candles.slice(-60) })), /DELISTED_ARCHIVE_INCOMPLETE/, "too little history for eligibility");
  await assert.rejects(() => attempt("e", hashedEnvelope({ ...payload, candles: candles.filter((candle) => candle.date !== "2027-01-08") })), /DELISTED_ARCHIVE_GAP_NOT_NAMED/);
  for (const [name, bad] of [["f", { ...candles[5], close: -1 }], ["g", { ...candles[5], close: null }], ["h", candles[4]], ["i", { ...candles[5], date: "2027-13-01" }]]) {
    await assert.rejects(() => attempt(name, hashedEnvelope({ ...payload, candles: candles.map((candle, index) => (index === 5 ? bad : candle)) })), /DELISTED_ARCHIVE_CANDLE_INVALID|INVALID_UTC_DAY/, name);
  }
}));

test("a look accepts an archive only for an announced end of trading, kept before trading ended", async (t) => inTemp(async (directory) => {
  const attempt = async (name, market, day, time) => {
    const gone = new Map([[market, day]]);
    const archives = path.join(directory, name);
    fs.mkdirSync(archives);
    clock(t, `${day}T00:20:00.000Z`);
    await archiveDelistedMarket(market, day, path.join(archives, `${market}.json`), { fetchImpl: upbit({ delisted: gone }) });
    if (time) {
      const { payload } = JSON.parse(fs.readFileSync(path.join(archives, `${market}.json`), "utf8"));
      fs.writeFileSync(path.join(archives, `${market}.json`), serializeJson(hashedEnvelope({ ...payload, fetchedAt: `${day}T${time}` })));
    }
    clock(t, "2027-02-04T03:10:00.000Z");
    return fetchDataset(path.join(archives, "look"), { fetchImpl: upbit({ delisted: gone }), lookName: "L60", archiveDirectory: archives });
  };
  await attempt("aht", "KRW-AHT", "2027-01-18");
  await assert.rejects(() => attempt("unlisted", "KRW-KAVA", "2027-01-15"), /DELISTED_ARCHIVE_NOT_REGISTERED/);
  await assert.rejects(() => attempt("other-day", MARKET, "2027-01-10"), /DELISTED_ARCHIVE_NOT_REGISTERED/);
  await assert.rejects(() => attempt("late", MARKET, LAST_TRADING_DAY, "06:00:00.000Z"), /DELISTED_ARCHIVE_NOT_REGISTERED/);
}));

test("a day without a trade is kept as a named gap", async (t) => inTemp(async (directory) => {
  clock(t, `${LAST_TRADING_DAY}T00:20:00.000Z`);
  const live = upbit({ delisted });
  const withGap = async (url) => { const answer = await live(url); const rows = await answer.json(); return { ...answer, json: async () => rows.filter((row) => !row.candle_date_time_utc.startsWith("2026-12-20")) }; };
  assert.deepEqual((await archiveDelistedMarket(MARKET, LAST_TRADING_DAY, path.join(directory, "x.json"), { fetchImpl: withGap })).missingDays, ["2026-12-20"]);
}));

test("an earlier look reads only its own days from an archive", async (t) => inTemp(async (directory) => {
  clock(t, `${LAST_TRADING_DAY}T00:20:00.000Z`);
  await archiveDelistedMarket(MARKET, LAST_TRADING_DAY, path.join(directory, `${MARKET}.json`), { fetchImpl: upbit({ delisted }) });
  clock(t, "2027-01-12T03:00:00.000Z");
  await fetchDataset(path.join(directory, "look"), { fetchImpl: upbit({ delisted }), lookName: "L30", archiveDirectory: directory });
  const candles = JSON.parse(fs.readFileSync(path.join(directory, "look", "candles", `${MARKET}.json`), "utf8"));
  assert.equal(candles.at(-1).date, LOOKS.L30.lastHeldDay);
  await assert.rejects(() => fetchMarketCandles(MARKET, "2027-01-12T03:00:00.000Z", upbit({ delisted }), "L30"), /UPBIT_HTTP_404/);
}));

test("a 404 before the announced end of trading stops the look although an archive exists", async (t) => inTemp(async (directory) => {
  clock(t, `${LAST_TRADING_DAY}T00:20:00.000Z`);
  await archiveDelistedMarket(MARKET, LAST_TRADING_DAY, path.join(directory, `${MARKET}.json`), { fetchImpl: upbit({ delisted }) });
  clock(t, `${LAST_TRADING_DAY}T05:59:00.000Z`);
  const early = async (url) => (new URL(url).searchParams.get("market") === MARKET ? { ok: false, status: 404 } : upbit()(url));
  await assert.rejects(() => fetchDataset(path.join(directory, "look"), { fetchImpl: early, lookName: "L30", archiveDirectory: directory }), /UPBIT_HTTP_404/);
}));

test("history before the 90 candles the rule needs changes no day of the look", async (t) => {
  clock(t, "2027-02-04T03:10:00.000Z");
  const fetchImpl = upbit({ delisted: new Map([[MARKET, "2027-02-04"]]) });
  const full = await fetchMarketCandles(MARKET, "2027-02-04T03:10:00.000Z", async (url) => { const now = Date.now; Date.now = () => at("2027-02-04T00:00:00.000Z"); try { return await fetchImpl(url); } finally { Date.now = now; } }, "L60");
  const from = full.filter((candle) => candle.date <= "2026-12-05").slice(-90)[0].date;
  assert.ok(full[0].date < from);
  const days = (own) => buildSeries(new Map(MARKETS.map((market) => [market, new Map((market === MARKET ? own : full).map((candle) => [candle.date, candle.close]))])), "L60");
  assert.deepEqual(days(full.filter((candle) => candle.date >= from)), days(full));
});
