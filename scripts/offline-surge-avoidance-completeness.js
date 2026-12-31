"use strict";
/**
 * Were any minute candles lost on the way? Fetches the hourly candles of the same window again, derives the wanted spans from them, and compares with the
 * saved minute files. An hourly candle exists only when something traded in that hour, its open is the open of the first traded minute and its close the close of
 * the last one, so a missing hour, a missing start or a missing end of any hour shows. Reads public Upbit candles; computes no return; changes nothing.
 * Usage: node scripts/offline-surge-avoidance-completeness.js <data dir> [test module that exports FROM, TO and neededSpans]
 */
const fs = require("node:fs"), path = require("node:path");
const MIN = 60_000, HOUR = 60 * MIN;

/** hours: [startMs, high, low, open, close] fetched again; saved: the market file. */
function compare(hours, saved, spec) {
  const out = { savedHours: saved.hours, hours: hours.length, spans: saved.spans.length, wantedHours: 0, hoursWithoutMinutes: 0, openDiffers: 0, closeDiffers: 0, outsideHighLow: 0, minutesInHoursWithoutCandle: 0 };
  const wanted = spec.neededSpans(hours).map(([a, b]) => [a, Math.min(b, spec.TO + HOUR)]), byHour = new Map();
  for (const bars of saved.spans) for (const b of bars) { const h = Math.floor(b[0] / HOUR) * HOUR, list = byHour.get(h); if (list) list.push(b); else byHour.set(h, [b]); }
  const known = new Map(hours.map((h) => [h[0], h]));
  for (const [a, b] of wanted) for (let h = a; h < b; h += HOUR) {
    const candle = known.get(h), bars = byHour.get(h);
    if (candle == null) { if (bars != null && h >= spec.FROM - HOUR && h < spec.TO) out.minutesInHoursWithoutCandle += 1; continue; }
    out.wantedHours += 1;
    if (bars == null) { out.hoursWithoutMinutes += 1; continue; }
    if (bars[0][1] !== candle[3]) out.openDiffers += 1;
    if (bars.at(-1)[2] !== candle[4]) out.closeDiffers += 1;
    if (bars.some((x) => Math.max(x[1], x[2]) > candle[1] || Math.min(x[1], x[2]) < candle[2])) out.outsideHighLow += 1;
  }
  return out;
}

async function main(dir, spec) {
  const markets = JSON.parse(fs.readFileSync(path.join(dir, "markets.json"), "utf8")), queue = [...markets], total = {}, bad = [];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); let next = 0;
  const get = async (q) => {
    for (let a = 0; a < 7; a += 1) {
      const wait = Math.max(0, next - Date.now()); next = Math.max(next, Date.now()) + 125; await sleep(wait); // at most 8 requests a second
      let r = null; try { r = await fetch(`https://api.upbit.com/v1/${q}`, { signal: AbortSignal.timeout(20_000) }); if (r.ok) return await r.json(); } catch { r = null; }
      if (r != null && r.status !== 429 && r.status < 500) throw new Error(`HTTP_${r.status}`);
      await sleep(800 * 2 ** a);
    }
    throw new Error("HTTP_RETRY_EXHAUSTED");
  };
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let m = queue.shift(); m != null; m = queue.shift()) {
      const hours = []; let cursor = spec.TO;
      while (cursor > spec.FROM - HOUR) {
        const page = await get(`candles/minutes/60?market=${m}&to=${new Date(cursor).toISOString().slice(0, 19)}Z&count=200`);
        if (page.length === 0) break;
        for (const c of page) { const s = Date.parse(`${c.candle_date_time_utc}Z`); if (c.market !== m || !(s < cursor)) throw new Error("CANDLE_INVALID"); cursor = s; if (s >= spec.FROM - HOUR) hours.push([s, c.high_price, c.low_price, c.opening_price, c.trade_price]); }
      }
      const r = compare(hours.reverse(), JSON.parse(fs.readFileSync(path.join(dir, `${m}.json`), "utf8")), spec);
      for (const [k, v] of Object.entries(r)) total[k] = (total[k] ?? 0) + v;
      if (r.savedHours !== r.hours || r.hoursWithoutMinutes + r.openDiffers + r.closeDiffers + r.outsideHighLow + r.minutesInHoursWithoutCandle > 0) bad.push({ market: m, ...r });
    }
  }));
  console.log(JSON.stringify({ window: [new Date(spec.FROM).toISOString(), new Date(spec.TO).toISOString()], markets: markets.length, total, marketsWithADifference: bad }, null, 1));
}

module.exports = { compare };
if (require.main === module) {
  const [dir, mod = path.join(__dirname, "offline-surge-avoidance-test.js")] = process.argv.slice(2);
  if (!dir) { console.error("usage: <data dir> [test module]"); process.exit(2); }
  main(path.resolve(dir), require(path.resolve(mod))).catch((e) => { console.error(e.message); process.exit(1); });
}
