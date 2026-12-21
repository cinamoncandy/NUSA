const test = require("node:test");
const assert = require("node:assert/strict");
const { LIVE_ROWS_NOT_SOURCE_VERIFIABLE, RECEIPT_CHECK_EVERY_PAGES, backfillMarket, parseUpbitMinuteCandles, createUpbitMinuteCandleFetcher, BackfillRateLimitedError, BACKFILL_PAGE_SIZE, UPBIT_MINUTE_CANDLES_URL, UPBIT_CANDLE_SOURCE_FINGERPRINT } = require("../dist/apps/cloud/src/researchCandleBackfill.js");
const { readResearchExperimentSettings } = require("../dist/apps/cloud/src/researchExperimentComposition.js");
const { SqliteDatabase, SqliteResearchCandleStore } = require("../dist/packages/storage/src/index.js");

const M = 60_000;
const MARKET = "KRW-XRP";
const NOW = Date.UTC(2026, 9, 3, 6, 0, 30); // 30 s into a minute: the current minute is NOT closed
const ANCHOR = Math.floor(NOW / M) * M;
const stamp = (startMs) => new Date(startMs).toISOString().slice(0, 19);
const candle = (startMs, price = 1000) => ({ market: MARKET, candle_date_time_utc: stamp(startMs), opening_price: price, high_price: price + 1, low_price: price - 1, trade_price: price + 0.5, candle_acc_trade_volume: 2 });

// An exchange with one candle per minute from `firstStartMs` to the in-progress minute, served newest first like Upbit.
function exchange(firstStartMs) {
  const calls = [];
  const fetchPage = async (market, toIso) => {
    calls.push(toIso);
    const upperExclusive = toIso === undefined ? ANCHOR + M : Date.parse(`${toIso}Z`);
    const out = [];
    for (let start = upperExclusive - M; start >= firstStartMs && out.length < BACKFILL_PAGE_SIZE; start -= M) out.push(candle(start, 1000 + ((start / M) % 7)));
    return out;
  };
  return { fetchPage, calls };
}
const newStore = () => new SqliteResearchCandleStore(new SqliteDatabase(":memory:"));
const run = (store, over = {}) => backfillMarket({ market: MARKET, targetSpanMs: 3 * 3_600_000, nowMs: NOW, store, sleep: async () => undefined, ...over });

test("an empty store is filled back to the target span with closed minutes only", async () => {
  const store = newStore();
  const ex = exchange(ANCHOR - 24 * 3_600_000);
  const result = await run(store, { fetchPage: ex.fetchPage });
  assert.equal(result.status, "COMPLETE");
  assert.ok(store.latestCloseTime(MARKET, M) <= ANCHOR, "the in-progress minute is never stored");
  assert.equal(store.latestCloseTime(MARKET, M), ANCHOR);
  assert.ok(store.earliestCloseTime(MARKET, M) <= ANCHOR - 3 * 3_600_000 + M);
  assert.ok(store.count(MARKET, M) >= 180);
  assert.equal(store.hasMaterialCoverage(MARKET, M, ANCHOR - 3 * 3_600_000 + M, ANCHOR, "UPBIT_PUBLIC_CANDLES", UPBIT_CANDLE_SOURCE_FINGERPRINT), true, "every target candle has a durable source-page receipt");
  assert.equal(ex.calls[0], undefined, "the first request asks for the newest page");
  assert.ok(ex.calls.slice(1).every((c) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(c)));
});

test("it only writes candles older than anything already stored and never conflicts with live data", async () => {
  const store = newStore();
  // Live collector already stored the last 30 minutes with DIFFERENT prices than the exchange's.
  const live = []; for (let i = 29; i >= 0; i -= 1) live.push({ closeTimeMs: ANCHOR - i * M, open: 5, high: 6, low: 4, close: 5.5 });
  store.append(MARKET, M, live);
  const liveEarliest = store.earliestCloseTime(MARKET, M);
  const result = await run(store, { fetchPage: exchange(ANCHOR - 24 * 3_600_000).fetchPage });
  assert.equal(result.status, "INCOMPLETE", "unmatched live candles cannot be represented as source-verified evidence");
  const kept = store.read(MARKET, M, liveEarliest, ANCHOR);
  assert.equal(kept.length, 30);
  assert.ok(kept.every((c) => c.open === 5 && c.close === 5.5), "live candles are untouched");
  assert.ok(store.earliestCloseTime(MARKET, M) <= ANCHOR - 3 * 3_600_000 + M);
});

test("a finished store makes no request", async () => {
  const store = newStore();
  await run(store, { fetchPage: exchange(ANCHOR - 24 * 3_600_000).fetchPage });
  let calls = 0;
  const again = await run(store, { fetchPage: async () => { calls += 1; return []; } });
  assert.equal(again.status, "COMPLETE");
  assert.equal(calls, 0);
});

test("a rate limit stops the attempt and reports it; progress so far is kept", async () => {
  const store = newStore();
  const ex = exchange(ANCHOR - 24 * 3_600_000);
  let n = 0;
  const result = await run(store, { targetSpanMs: 20 * 3_600_000, fetchPage: async (m, to) => { n += 1; if (n === 3) throw new BackfillRateLimitedError(); return ex.fetchPage(m, to); } });
  assert.equal(result.status, "RATE_LIMITED");
  assert.equal(result.pages, 2);
  assert.ok(result.recorded > 0 && store.count(MARKET, M) === result.recorded);
});

test("request and store errors stop the attempt with a code and never throw", async () => {
  const failing = await run(newStore(), { fetchPage: async () => { throw Object.assign(new Error("boom"), { code: "UPSTREAM_500" }); } });
  assert.deepEqual([failing.status, failing.errorCode, failing.recorded], ["ERROR", "UPSTREAM_500", 0]);
  const plain = await run(newStore(), { fetchPage: async () => { throw new Error("socket"); } });
  assert.equal(plain.errorCode, "REQUEST_FAILED");
  const garbage = await run(newStore(), { fetchPage: async () => ({ not: "an array" }) });
  assert.equal(garbage.status, "ERROR");
  assert.equal(garbage.errorCode, "MALFORMED_PAGE");
});

test("an empty upstream page cannot claim completion without full source-receipt coverage", async () => {
  const result = await run(newStore(), { fetchPage: async () => [] });
  assert.equal(result.status, "INCOMPLETE");
  assert.equal(result.errorCode, "SOURCE_RECEIPTS_INCOMPLETE");
});

test("an incomplete result says which half of the receipt proof failed", async () => {
  const empty = await run(newStore(), { fetchPage: async () => [] });
  assert.match(empty.receiptDetail, /^minutes=UNACCOUNTED stored=0\/\d+ absenceRecorded=\d+ holesFilled=\d+ absenceRuns=[\d\/]+ runs=1 oldest=.+ newest=.+ longest=.+$/);
  // Every minute is stored by the live collector, but with prices that differ from the exchange's, so no source receipt can be written for them.
  const store = newStore();
  const span = 3 * 3_600_000;
  const live = [];
  for (let close = ANCHOR - span + M; close <= ANCHOR; close += M) live.push({ market: MARKET, intervalMs: M, closeTimeMs: close, open: 5, high: 6, low: 4, close: 5.5, volume: 1 });
  store.append(MARKET, M, live);
  const ex = exchange(ANCHOR - 24 * 3_600_000);
  const result = await run(store, { fetchPage: ex.fetchPage });
  assert.equal(result.status, "INCOMPLETE");
  assert.equal(result.errorCode, "SOURCE_RECEIPTS_INCOMPLETE");
  assert.equal(result.recorded, 0);
  assert.match(result.receiptDetail, /^minutes=ACCOUNTED receipts=MISSING stored=\d+\/\d+ trailingMinutes=\d+$/);
});

test("live-collected rows can never be receipted, so a history that already reaches the goal makes no request (and is still INCOMPLETE)", async () => {
  const span = 3 * 3_600_000;
  const ex = exchange(ANCHOR - 24 * 3_600_000);
  // Live rows at the EXCHANGE's exact prices but with no volume: still never equal to a fetched candle (which carries a volume), so no receipt is possible.
  const store = newStore();
  const live = [];
  for (let close = ANCHOR - span + M; close <= ANCHOR; close += M) { const c = candle(close - M, 1000 + (((close - M) / M) % 7)); live.push({ closeTimeMs: close, open: c.opening_price, high: c.high_price, low: c.low_price, close: c.trade_price }); }
  store.append(MARKET, M, live);
  let calls = 0;
  const result = await run(store, { fetchPage: async (m, to) => { calls += 1; return ex.fetchPage(m, to); } });
  assert.equal(result.status, "INCOMPLETE", "the completion proof is not relaxed");
  assert.equal(result.errorCode, LIVE_ROWS_NOT_SOURCE_VERIFIABLE);
  assert.equal(calls, 0, "no request can change this outcome");
  assert.equal(result.pages, 0);
  assert.match(result.receiptDetail, /^minutes=ACCOUNTED receipts=LIVE_ROWS_ONLY liveRowsWithoutReceipt=\d+$/);
  assert.equal(store.read(MARKET, M, ANCHOR - span + M, ANCHOR).every((c) => c.volume === undefined), true, "stored rows are untouched");
});

test("an uncovered row that CAN still be receipted keeps the walk going", async () => {
  const span = 3 * 3_600_000;
  const ex = exchange(ANCHOR - 24 * 3_600_000);
  const store = newStore();
  // The exchange's own candles stored without a receipt (as if the receipt table were lost): identical content, so a page can still receipt them.
  const rows = [];
  for (let close = ANCHOR - span + M; close <= ANCHOR; close += M) { const c = candle(close - M, 1000 + (((close - M) / M) % 7)); rows.push({ closeTimeMs: close, open: c.opening_price, high: c.high_price, low: c.low_price, close: c.trade_price, volume: c.candle_acc_trade_volume }); }
  store.append(MARKET, M, rows);
  let calls = 0;
  const result = await run(store, { fetchPage: async (m, to) => { calls += 1; return ex.fetchPage(m, to); } });
  assert.equal(result.status, "COMPLETE");
  assert.ok(calls > 0, "pages are fetched to write the missing receipts");
});

test("the page budget bounds the work", async () => {
  const store = newStore();
  const result = await run(store, { targetSpanMs: 20 * 86_400_000, maxPages: 2, fetchPage: exchange(ANCHOR - 30 * 86_400_000).fetchPage });
  assert.equal(result.status, "INCOMPLETE");
  assert.equal(result.pages, 2);
});

test("a non-minute-aligned target span is rejected instead of producing fractional coverage", async () => {
  await assert.rejects(run(newStore(), { targetSpanMs: 3 * M + 1, fetchPage: exchange(ANCHOR - 24 * 3_600_000).fetchPage }), /backfill span is invalid/);
});

test("existing identical candles can acquire receipts, but receipt-incomplete history is not complete", async () => {
  const store = newStore();
  const raw = [];
  for (let start = ANCHOR - 4 * M; start < ANCHOR; start += M) raw.push(candle(start, 1000 + ((start / M) % 7)));
  const rows = raw.map((item) => ({ closeTimeMs: Date.parse(`${item.candle_date_time_utc}Z`) + M, open: item.opening_price, high: item.high_price, low: item.low_price, close: item.trade_price, volume: item.candle_acc_trade_volume }));
  store.append(MARKET, M, rows);
  const result = await run(store, { targetSpanMs: 3 * M, fetchPage: async () => raw });
  assert.equal(result.status, "COMPLETE");
  assert.equal(result.recorded, 0, "receipt recovery does not rewrite immutable candles");
  assert.equal(store.hasMaterialCoverage(MARKET, M, ANCHOR - 2 * M, ANCHOR, "UPBIT_PUBLIC_CANDLES", UPBIT_CANDLE_SOURCE_FINGERPRINT), true);
});

test("malformed or inconsistent candles are dropped and counted, never stored", () => {
  const good = candle(ANCHOR - 5 * M);
  const parsed = parseUpbitMinuteCandles([
    good,
    { ...candle(ANCHOR - 6 * M), market: "KRW-BTC" },
    { ...candle(ANCHOR - 7 * M), trade_price: 0 },
    { ...candle(ANCHOR - 8 * M), high_price: 1, opening_price: 1000 },
    { ...candle(ANCHOR - 9 * M), candle_date_time_utc: "2026-10-03 05:51:07" },
    { ...candle(ANCHOR - 10 * M), candle_date_time_utc: stamp(ANCHOR - 10 * M + 7_000) },
    null, "x", {},
  ], MARKET);
  assert.equal(parsed.candles.length, 1);
  assert.equal(parsed.candles[0].closeTimeMs, ANCHOR - 4 * M, "close time is the candle start plus one minute");
  assert.equal(parsed.rejected, 8);
  assert.equal(parseUpbitMinuteCandles("nope", MARKET).rejected, 1);
});

test("the public fetcher is a bounded GET with no redirects and maps 429 to a rate limit", async () => {
  const seen = [];
  const ok = createUpbitMinuteCandleFetcher(async (url, init) => { seen.push([url, init]); return { status: 200, ok: true, json: async () => [] }; });
  await ok(MARKET, "2026-10-03T05:00:00");
  const url = new URL(seen[0][0]);
  assert.equal(`${url.origin}${url.pathname}`, UPBIT_MINUTE_CANDLES_URL);
  assert.deepEqual([url.searchParams.get("market"), url.searchParams.get("count"), url.searchParams.get("to")], [MARKET, "200", "2026-10-03T05:00:00Z"]);
  assert.equal(seen[0][1].method, "GET");
  assert.equal(seen[0][1].redirect, "error");
  assert.ok(seen[0][1].signal, "has a timeout signal");
  await assert.rejects(createUpbitMinuteCandleFetcher(async () => ({ status: 429, ok: false }))(MARKET, undefined), BackfillRateLimitedError);
  await assert.rejects(createUpbitMinuteCandleFetcher(async () => ({ status: 503, ok: false }))(MARKET, undefined), /status 503/);
  await assert.rejects(ok("../../etc", undefined), /market is invalid/);
});

test("the setting is on by default, and anything but ENABLED turns it off", () => {
  const base = { NUSA_CLOUD_RESEARCH_EXPERIMENTS: "1", NUSA_SOURCE_COMMIT_SHA: "a".repeat(40), NUSA_RESEARCH_MARKETS: "KRW-XRP" };
  assert.equal(readResearchExperimentSettings(base).settings.backfill, true);
  assert.equal(readResearchExperimentSettings({ ...base, NUSA_RESEARCH_BACKFILL: "ENABLED" }).settings.backfill, true);
  assert.equal(readResearchExperimentSettings({ ...base, NUSA_RESEARCH_BACKFILL: "DISABLED" }).settings.backfill, false);
  assert.equal(readResearchExperimentSettings({ ...base, NUSA_RESEARCH_BACKFILL: "enabled" }).settings.backfill, false, "a typo fails closed");
  assert.equal(readResearchExperimentSettings({ NUSA_RESEARCH_MARKETS: "KRW-XRP" }).status, "DISABLED", "research off means no backfill");
});

const { fillRecentGaps } = require("../dist/apps/cloud/src/researchCandleBackfill.js");
const stored = (closeMs, price = 10) => ({ closeTimeMs: closeMs, open: price, high: price + 1, low: price - 1, close: price });

test("gap fill writes only the minutes missing inside the stored history and never touches stored candles", async () => {
  const store = newStore();
  const first = ANCHOR - 600 * M;
  const live = [];
  for (let close = first; close <= ANCHOR; close += M) if (!(close > ANCHOR - 400 * M && close <= ANCHOR - 380 * M) && close !== ANCHOR - 10 * M) live.push(stored(close, 5));
  store.append(MARKET, M, live);
  const before = store.read(MARKET, M, first, ANCHOR).find((c) => c.closeTimeMs === ANCHOR - 100 * M);
  const ex = exchange(ANCHOR - 24 * 3_600_000);
  const result = await fillRecentGaps({ market: MARKET, windowMs: 600 * M, nowMs: NOW, store, fetchPage: ex.fetchPage, sleep: async () => undefined });
  assert.equal(result.missing, 21);
  assert.equal(result.recorded, 21);
  assert.equal(result.status, "FILLED");
  assert.equal(result.confirmedAbsent, 0, "an attempted fill reports no newly confirmed absences explicitly");
  assert.equal(result.historyComplete, true, "the scan reached the oldest required candle");
  assert.equal(result.absentConfirmedInWindow, 0, "the stored absence read reports a cumulative zero explicitly");
  assert.equal(result.fillableMissing, 0, "all missing closes were recorded during this run");
  assert.equal(store.count(MARKET, M), 601, "every minute in the window now exists");
  assert.deepEqual(store.read(MARKET, M, first, ANCHOR).find((c) => c.closeTimeMs === ANCHOR - 100 * M), before, "stored candles are unchanged");
  assert.equal(store.read(MARKET, M, ANCHOR - 390 * M, ANCHOR - 390 * M)[0].close, 1000.5 + ((ANCHOR - 391 * M) / M % 7), "filled from the exchange candle that started one minute earlier");
});

test("gap fill does nothing without gaps and leaves exchange-missing minutes missing", async () => {
  const store = newStore();
  const all = [];
  for (let close = ANCHOR - 60 * M; close <= ANCHOR; close += M) all.push(stored(close));
  store.append(MARKET, M, all);
  let calls = 0;
  const none = await fillRecentGaps({ market: MARKET, windowMs: 60 * M, nowMs: NOW, store, fetchPage: async () => { calls += 1; return []; }, sleep: async () => undefined });
  assert.equal(none.status, "NO_GAPS");
  assert.equal(none.confirmedAbsent, undefined, "the no-gap short circuit did not evaluate a gap-fill page");
  assert.equal(none.historyComplete, undefined, "the no-gap short circuit has no history scan completeness result");
  assert.equal(none.absentConfirmedInWindow, undefined, "the no-gap short circuit does not claim an assessed absence count");
  assert.equal(none.fillableMissing, undefined, "the no-gap short circuit does not create a new display estimate");
  assert.equal(calls, 0);

  const sparse = newStore();
  sparse.append(MARKET, M, [stored(ANCHOR - 30 * M), stored(ANCHOR)]);
  const quiet = await fillRecentGaps({ market: MARKET, windowMs: 30 * M, nowMs: NOW, store: sparse, fetchPage: async () => [], sleep: async () => undefined });
  assert.equal(quiet.status, "PARTIAL");
  assert.equal(quiet.recorded, 0);
  assert.equal(quiet.confirmedAbsent, 0);
  assert.equal(quiet.historyComplete, false);
  assert.equal(sparse.count(MARKET, M), 2, "nothing is invented when the exchange has no candle either");
});

test("gap fill stops on a rate limit without retrying", async () => {
  const store = newStore();
  store.append(MARKET, M, [stored(ANCHOR - 5 * M), stored(ANCHOR)]);
  let calls = 0;
  const result = await fillRecentGaps({ market: MARKET, windowMs: 10 * M, nowMs: NOW, store, fetchPage: async () => { calls += 1; throw new BackfillRateLimitedError(); }, sleep: async () => undefined });
  assert.equal(result.status, "RATE_LIMITED");
  assert.equal(result.confirmedAbsent, 0, "an attempted but blocked scan reports zero new absence records");
  assert.equal(result.historyComplete, false, "a rate-limited scan did not reach the oldest required candle");
  assert.equal(calls, 1);
});

test("gap fill rejects a repeated upstream page before re-recording it or advancing the cursor", async () => {
  const store = newStore();
  const first = ANCHOR - 501 * M;
  store.append(MARKET, M, [stored(first), stored(ANCHOR - M)]);
  const page = [];
  for (let start = ANCHOR - 200 * M; page.length < 200; start += M) page.push(candle(start));
  let calls = 0;
  const result = await fillRecentGaps({
    market: MARKET,
    windowMs: 600 * M,
    nowMs: NOW,
    store,
    maxPages: 2,
    fetchPage: async () => { calls += 1; return page; },
    sleep: async () => undefined,
  });
  assert.equal(result.status, "ERROR");
  assert.equal(result.errorCode, "CURSOR_NOT_ADVANCING");
  assert.equal(result.pages, 2);
  assert.equal(calls, 2);
  assert.equal(result.nextCursorStartMs, ANCHOR - 200 * M, "the last advancing cursor is preserved for a later retry");
});

test("gap fill also fetches the newest closed minutes after the last stored close (the series head is written only by REST candles)", async () => {
  const store = newStore();
  const stale = ANCHOR - 300 * M;
  const live = [];
  for (let close = stale - 120 * M; close <= stale; close += M) live.push(stored(close, 5));
  store.append(MARKET, M, live);
  const ex = exchange(ANCHOR - 24 * 3_600_000);
  const result = await fillRecentGaps({ market: MARKET, windowMs: 600 * M, nowMs: NOW, store, fetchPage: ex.fetchPage, sleep: async () => undefined });
  assert.equal(result.status, "FILLED");
  assert.equal(result.missing, 300, "the 300 closed minutes after the stale head");
  assert.equal(store.latestCloseTime(MARKET, M), ANCHOR, "head caught up to the newest closed minute");
  assert.equal(store.count(MARKET, M), 121 + 300);
});

test("backfill yields to the event loop after each processed page", async () => {
  const store = newStore();
  const ex = exchange(ANCHOR - 24 * 3_600_000);
  let yields = 0;
  const result = await run(store, { targetSpanMs: 8 * 3_600_000, fetchPage: ex.fetchPage, yieldControl: async () => { yields += 1; } });
  assert.equal(result.status, "COMPLETE");
  assert.equal(yields, result.pages);
  assert.ok(yields >= 2, "the fixture must exercise multiple bounded pages");
});

// ---- exchange-confirmed absence (an Upbit page proves a run of minutes has no candle upstream) ----
const { absenceRunsFromPage } = require("../dist/apps/cloud/src/researchCandleBackfill.js");

test("absence runs come only from what one page proves: gaps inside it, and the run up to the exclusive `to` bound", () => {
  const c = (close) => ({ closeTimeMs: close, open: 1, high: 1, low: 1, close: 1 });
  const page = [c(10 * M), c(11 * M), c(15 * M), c(16 * M)];
  assert.deepEqual(absenceRunsFromPage(page, 0, undefined, () => true), [{ beforeCloseMs: 11 * M, afterCloseMs: 15 * M }]);
  // `to` = start 20 min: candles starting 16..19 min (closes 17..20) do not exist; the candle starting at 20 (close 21) is stored
  assert.deepEqual(absenceRunsFromPage(page, 0, 20 * M, (close) => close === 21 * M), [{ beforeCloseMs: 11 * M, afterCloseMs: 15 * M }, { beforeCloseMs: 16 * M, afterCloseMs: 21 * M }]);
  assert.deepEqual(absenceRunsFromPage(page, 0, 20 * M, () => false), [{ beforeCloseMs: 11 * M, afterCloseMs: 15 * M }], "no stored after-bound, no upper run");
  assert.deepEqual(absenceRunsFromPage(page, 1, 20 * M, () => true), [], "a malformed item could have been the minute: the page proves nothing");
  assert.deepEqual(absenceRunsFromPage([], 0, 20 * M, () => true), []);
  assert.deepEqual(absenceRunsFromPage([c(19 * M), c(20 * M)], 0, 20 * M, () => true), [], "the page reaches the bound: nothing absent");
});

test("gap fill records an exchange-quiet run as confirmed absent, leaves it unwritten, and keeps our own losses plain missing", async () => {
  const store = newStore();
  // stored: closes 0..100 and 106..200 of a 200-minute window; the exchange has no candles starting 100..104 (closes 101..105)
  const base = ANCHOR - 200 * M;
  const have = [];
  for (let k = 0; k <= 200; k += 1) if (k <= 100 || k >= 106) have.push(stored(base + k * M));
  store.append(MARKET, M, have);
  const quietStarts = new Set([100, 101, 102, 103, 104].map((k) => base + k * M));
  const fetchPage = async (market, toIso) => {
    const upper = toIso === undefined ? ANCHOR + M : Date.parse(`${toIso}Z`);
    const out = [];
    for (let start = upper - M; start >= base - 400 * M && out.length < BACKFILL_PAGE_SIZE; start -= M) if (!quietStarts.has(start)) out.push(candle(start));
    return out;
  };
  const result = await fillRecentGaps({ market: MARKET, windowMs: 201 * M, nowMs: NOW, store, fetchPage, sleep: async () => undefined });
  assert.equal(result.missing, 5);
  assert.equal(result.recorded, 0, "nothing is invented");
  assert.equal(result.confirmedAbsent, 5);
  assert.equal(result.absentConfirmedInWindow, 5, "the first pass reads its newly persisted absence proof cumulatively");
  assert.equal(result.fillableMissing, 0, "all remaining missing closes are exchange-confirmed absent");
  assert.equal(result.historyComplete, true);
  const runs = store.listAbsence(MARKET, M, base, ANCHOR);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].firstAbsentCloseMs, base + 101 * M);
  assert.equal(runs[0].lastAbsentCloseMs, base + 105 * M);
  assert.match(runs[0].evidenceFingerprintSha256, /^[a-f0-9]{64}$/);
  // a second pass proves the same run again: no duplicate, no error
  const again = await fillRecentGaps({ market: MARKET, windowMs: 201 * M, nowMs: NOW + M, store, fetchPage, sleep: async () => undefined });
  assert.equal(again.confirmedAbsent, 0, "the repeated pass adds no new absence records");
  assert.equal(again.absentConfirmedInWindow, 5, "a later attempt retains the cumulative proof count");
  assert.equal(again.fillableMissing, 0, "confirmed absences are not misreported as fillable after a repeated pass");
  assert.equal(again.historyComplete, true);
  assert.equal(store.listAbsence(MARKET, M, base, ANCHOR).length, 1);

  // our own loss: the exchange HAS the candles but the page carrying them is malformed -> no absence is recorded
  const lossy = newStore();
  lossy.append(MARKET, M, have);
  const broken = async (market, toIso) => { const page = await fetchPage(market, toIso); return [...page, { market: MARKET, candle_date_time_utc: "bad" }]; };
  const lost = await fillRecentGaps({ market: MARKET, windowMs: 201 * M, nowMs: NOW, store: lossy, fetchPage: broken, sleep: async () => undefined });
  assert.equal(lost.confirmedAbsent, 0, "a malformed page records no new confirmed absence");
  assert.equal(lost.absentConfirmedInWindow, 0, "a malformed page does not fabricate stored absence evidence");
  assert.equal(lost.fillableMissing, 5, "unproven and unfilled misses remain potentially fillable");
  assert.equal(lost.historyComplete, true, "the scan reached the oldest required candle even though the rejected page proved no absence");
  assert.equal(lossy.listAbsence(MARKET, M, base, ANCHOR).length, 0);
});

test("gap fill reports one remaining fillable minute after a complete scan with one malformed page item", async () => {
  const store = newStore();
  const base = ANCHOR - 10 * M;
  const missingCloses = new Set([2, 3, 4, 5, 6].map((minute) => base + minute * M));
  const present = [];
  for (let minute = 0; minute <= 10; minute += 1) {
    const close = base + minute * M;
    if (!missingCloses.has(close)) present.push(stored(close));
  }
  store.append(MARKET, M, present);
  const withheldStart = base + 4 * M;
  const fetchPage = async () => [
    ...Array.from({ length: 11 }, (_, index) => ANCHOR - M - index * M)
      .filter((startMs) => startMs !== withheldStart)
      .map((startMs) => candle(startMs)),
    { market: MARKET, candle_date_time_utc: "invalid" },
  ];

  const result = await fillRecentGaps({ market: MARKET, windowMs: 11 * M, nowMs: NOW, store, fetchPage, sleep: async () => undefined });
  assert.equal(result.status, "PARTIAL");
  assert.equal(result.missing, 5);
  assert.equal(result.recorded, 4);
  assert.equal(result.historyComplete, true);
  assert.equal(result.absentConfirmedInWindow, 0);
  assert.equal(result.fillableMissing, 1, "one gap without stored absence proof remains fillable");
});

test("failure to read display-only absence evidence leaves the gap-fill outcome intact", async () => {
  const store = newStore();
  store.append(MARKET, M, [stored(ANCHOR - 5 * M), stored(ANCHOR)]);
  store.listAbsence = () => { throw new Error("private storage detail"); };
  const result = await fillRecentGaps({ market: MARKET, windowMs: 10 * M, nowMs: NOW, store, fetchPage: async () => [], sleep: async () => undefined });
  assert.equal(result.status, "PARTIAL");
  assert.equal(result.errorCode, undefined);
  assert.equal(result.absentConfirmedInWindow, undefined);
  assert.equal(result.fillableMissing, undefined);
  assert.doesNotMatch(JSON.stringify(result), /private storage detail/);
});

test("the full-window receipt proof runs every few pages and on the goal page, not after every page", async () => {
  const store = newStore();
  const ex = exchange(ANCHOR - 40 * 3_600_000);
  // History already reaches the target, so only the receipt proof decides completion; the store has no receipts for the older half.
  let reads = 0;
  let proofs = 0;
  const counting = new Proxy(store, { get(target, prop) {
    if (prop === "hasMaterialCoverage") return (...a) => { proofs += 1; return false; };
    if (prop === "read") return (...a) => { reads += 1; return target.read(...a); };
    const v = target[prop]; return typeof v === "function" ? v.bind(target) : v;
  } });
  const span = 30 * 3_600_000; // 1,800 minutes = 9 pages of 200
  await backfillMarket({ market: MARKET, targetSpanMs: span, nowMs: NOW, store: counting, sleep: async () => undefined, fetchPage: ex.fetchPage });
  assert.ok(proofs <= Math.ceil(10 / RECEIPT_CHECK_EVERY_PAGES) + 2, `proof ran ${proofs} times`);
});

// A market with quiet minutes (nobody traded) must still reach COMPLETE, so a restart does not page through the whole window again.
const { everyMinuteAccountedFor } = require("../dist/apps/cloud/src/researchCandleBackfill.js");
function quietExchange(quietStarts) {
  const calls = [];
  const fetchPage = async (market, toIso) => {
    calls.push(toIso);
    const upper = toIso === undefined ? ANCHOR + M : Date.parse(`${toIso}Z`);
    const out = [];
    for (let start = upper - M; start >= ANCHOR - 24 * 3_600_000 && out.length < BACKFILL_PAGE_SIZE; start -= M) if (!quietStarts.has(start)) out.push(candle(start, 1000 + ((start / M) % 7)));
    return out;
  };
  return { fetchPage, calls };
}

test("every minute is accounted for when it is stored or inside an absence run, and a single unexplained minute is not", () => {
  const stored = (k) => ({ closeTimeMs: 100 * M + k * M, open: 1, high: 1, low: 1, close: 1 });
  const candles = [0, 1, 2, 6, 7].map(stored); // closes 100..102 and 106..107; 103..105 are missing
  const run = { firstAbsentCloseMs: 103 * M, lastAbsentCloseMs: 105 * M };
  assert.equal(everyMinuteAccountedFor(candles, [run], 100 * M, 107 * M), true);
  assert.equal(everyMinuteAccountedFor(candles, [], 100 * M, 107 * M), false);
  assert.equal(everyMinuteAccountedFor(candles, [{ firstAbsentCloseMs: 103 * M, lastAbsentCloseMs: 104 * M }], 100 * M, 107 * M), false, "one minute of the gap is not covered");
  assert.equal(everyMinuteAccountedFor(candles, [run, { firstAbsentCloseMs: 50 * M, lastAbsentCloseMs: 60 * M }], 100 * M, 107 * M), true, "runs outside the window and out of order do not matter");
  assert.equal(everyMinuteAccountedFor(candles, [run], 100 * M, 108 * M), false, "a minute after the last candle that nothing explains");
});

test("a market with quiet minutes completes on the first backfill and the next boot makes no request", async () => {
  const store = newStore();
  const quiet = new Set([60, 61, 62, 100].map((k) => ANCHOR - k * M - M)); // closes ANCHOR-k*M have no candle upstream
  const ex = quietExchange(quiet);
  const first = await run(store, { targetSpanMs: 3 * 3_600_000, fetchPage: ex.fetchPage });
  assert.equal(first.status, "COMPLETE", "since 2026-12-21 the backfill pages themselves record the quiet minutes as exchange-confirmed absence");
  assert.equal(store.listAbsence(MARKET, M, ANCHOR - 3 * 3_600_000 + M, ANCHOR).reduce((n, a) => n + (a.lastAbsentCloseMs - a.firstAbsentCloseMs) / M + 1, 0), 4);
  const calls = [];
  const second = await run(store, { targetSpanMs: 3 * 3_600_000, fetchPage: async (...args) => { calls.push(args); return []; } });
  assert.equal(second.status, "COMPLETE");
  assert.equal(calls.length, 0, "no request: the stored candles with receipts plus the confirmed absences prove the window");
  assert.equal(second.pages, 0);
});

test("a missing minute that nothing explains still blocks completion, so lost data is never declared complete", async () => {
  const store = newStore();
  const ex = quietExchange(new Set());
  await run(store, { targetSpanMs: 3 * 3_600_000, fetchPage: ex.fetchPage });
  const victim = ANCHOR - 50 * M; // our own loss: delete one stored candle directly
  store.db?.connection?.prepare?.("DELETE FROM research_closed_candles WHERE close_time_ms = ?").run(victim);
  const calls = [];
  const again = await run(store, { targetSpanMs: 3 * 3_600_000, fetchPage: async (...args) => { calls.push(args); return []; } });
  assert.notEqual(again.status, "COMPLETE");
});

test("backfill records quiet minutes as exchange-confirmed absence so the window can complete", async () => {
  const store = newStore();
  const quiet = (start) => start < ANCHOR - 10 * M && (start / M) % 97 === 5;
  const fetchPage = async (market, toIso) => {
    const upperExclusive = toIso === undefined ? ANCHOR + M : Date.parse(`${toIso}Z`);
    const out = [];
    for (let start = upperExclusive - M; start >= ANCHOR - 24 * 3_600_000 && out.length < BACKFILL_PAGE_SIZE; start -= M) if (!quiet(start)) out.push(candle(start, 1000 + ((start / M) % 7)));
    return out;
  };
  const result = await run(store, { fetchPage });
  assert.equal(result.status, "COMPLETE", JSON.stringify(result));
  const absences = store.listAbsence(MARKET, M, ANCHOR - 3 * 3_600_000 + M, ANCHOR);
  assert.ok(absences.length >= 1, "quiet minutes in the target window are recorded");
  let calls = 0;
  const again = await run(store, { fetchPage: async () => { calls += 1; return []; } });
  assert.equal(again.status, "COMPLETE");
  assert.equal(calls, 0, "the next boot makes no request");
});

test("backfill fills an older hole the exchange has, so the window completes and the next boot makes no request", async () => {
  const store = newStore();
  const ex = exchange(ANCHOR - 24 * 3_600_000);
  const first = await run(store, { fetchPage: ex.fetchPage });
  assert.equal(first.status, "COMPLETE");
  const victim = ANCHOR - 50 * M; // a restart gap: the row is missing, the exchange still has the candle
  store.db?.connection?.prepare?.("DELETE FROM research_closed_candles WHERE close_time_ms = ?").run(victim);
  assert.equal(store.read(MARKET, M, victim, victim).length, 0, "the hole exists");
  const again = await run(store, { fetchPage: ex.fetchPage });
  assert.equal(again.status, "COMPLETE", JSON.stringify(again));
  assert.equal(store.read(MARKET, M, victim, victim).length, 1, "the hole is filled from the exchange page");
  const third = []; const last = await run(store, { fetchPage: async (...args) => { third.push(args); return []; } });
  assert.equal(last.status, "COMPLETE");
  assert.equal(third.length, 0, "no request once the window is proven");
});

test("holes between live rows are filled from the exchange while the differing live rows stay untouched", async () => {
  const store = newStore();
  const live = [];
  for (let i = 29; i >= 0; i -= 1) if (i !== 15) live.push({ closeTimeMs: ANCHOR - i * M, open: 5, high: 6, low: 4, close: 5.5 });
  store.append(MARKET, M, live);
  await run(store, { fetchPage: exchange(ANCHOR - 24 * 3_600_000).fetchPage });
  const hole = store.read(MARKET, M, ANCHOR - 15 * M, ANCHOR - 15 * M);
  assert.equal(hole.length, 1, "the hole between live rows is filled from the exchange");
  assert.notEqual(hole[0].open, 5, "the filled row is the exchange candle");
  const kept = store.read(MARKET, M, ANCHOR - 29 * M, ANCHOR).filter((c) => c.closeTimeMs !== ANCHOR - 15 * M);
  assert.equal(kept.length, 29);
  assert.ok(kept.every((c) => c.open === 5 && c.close === 5.5), "every differing live row is untouched");
});

test("unaccountedRuns lists exactly the minutes that are neither stored nor inside an absence run", () => {
  const { unaccountedRuns, describeUnaccounted, everyMinuteAccountedFor } = require("../dist/apps/cloud/src/researchCandleBackfill.js");
  const c = (k) => ({ closeTimeMs: k * M, open: 1, high: 2, low: 1, close: 1.5 });
  const candles = [c(10), c(11), c(14), c(20)];
  const absences = [{ firstAbsentCloseMs: 12 * M, lastAbsentCloseMs: 12 * M }];
  const runs = unaccountedRuns(candles, absences, 10 * M, 20 * M);
  assert.deepEqual(runs.map((r) => [r.firstCloseMs / M, r.lastCloseMs / M]), [[13, 13], [15, 19]]);
  assert.equal(everyMinuteAccountedFor(candles, absences, 10 * M, 20 * M), false, "agrees with the proof");
  assert.deepEqual(unaccountedRuns([c(10), c(11)], [], 10 * M, 11 * M), []);
  assert.match(describeUnaccounted(runs), /^runs=2 oldest=\d\d-\d\d \d\d:\d\d\+1 newest=\d\d-\d\d \d\d:\d\d\+5 longest=\d\d-\d\d \d\d:\d\d\+5$/);
  assert.equal(describeUnaccounted([]), "runs=0");
});

test("the proof ends at the newest stored minute when the collector lags by under an hour, so the next boot makes no request", async () => {
  const store = newStore();
  const ex = exchange(ANCHOR - 24 * 3_600_000);
  // The first boot ran 6 minutes ago: everything up to then is stored and receipted, nothing newer is stored yet (collector lag).
  assert.equal((await run(store, { fetchPage: ex.fetchPage, nowMs: NOW - 6 * M })).status, "COMPLETE");
  const calls = [];
  const again = await run(store, { fetchPage: async (...args) => { calls.push(args); return []; } });
  assert.equal(again.status, "COMPLETE", JSON.stringify(again));
  assert.equal(calls.length, 0, "no request: the window up to the newest stored minute is proven");
});

test("a collector that stopped more than an hour ago does not read as complete", async () => {
  const store = newStore();
  const ex = exchange(ANCHOR - 24 * 3_600_000);
  assert.equal((await run(store, { fetchPage: ex.fetchPage, nowMs: NOW - 90 * M })).status, "COMPLETE");
  const again = await run(store, { fetchPage: async () => [] });
  assert.notEqual(again.status, "COMPLETE");
  assert.match(String(again.receiptDetail), /trailingMinutes=0/, "beyond the grace the edge stays the call clock");
});
