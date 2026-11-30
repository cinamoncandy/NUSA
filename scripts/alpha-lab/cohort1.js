#!/usr/bin/env node
"use strict";
// Alpha Lab cohort 1: forward recorder and anytime-valid e-process for three pre-registered cross-section hypotheses.
// Registration: docs/RESEARCH_PREREG_2026-11-28_ALPHA_LAB_COHORT1.md. Method: docs/ALPHA_LAB_V3_CROSS_SECTION_EVALUE_DESIGN_2026-11-27.md
// section 7 (top third equal weight versus the equal basket, 15 bp per side on the tilt's turnover, 20-day
// burn-in, fixed lambda grid averaged with a predictable adaptive bet, threshold 1/alpha), except that the bet is on x / 0.2 with a
// hard loss bound instead of a clipped predictable-sd scale (see eProcess).
// Data: the recorder keeps its own append-only store of closes (closes.jsonl). Each run fetches only the last few closed days; a day
// already stored is never overwritten (a different value from Upbit is logged in revisions.jsonl). All rows are recomputed from the
// store, so a past row can only change if the store changed, which the store never does.
// Commands:
//   node scripts/alpha-lab/cohort1.js record <recordsDir>   (hosted runner; needs research/alpha-lab/cohort1-holdout-cleared on main)
//   node scripts/alpha-lab/cohort1.js self-test             (synthetic checks only, no network)
// OFFLINE / hosted runner only. No host access, no order path, no secret. PAPER_ONLY, aiAuthority=ZERO_AUTHORITY.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const DAY_MS = 86_400_000;
const ROOT = path.resolve(__dirname, "../..");
const UNIVERSE_FILE = "docs/research-data/broad-universe-filter-count-20bp-2026-11-24.json";
const UNIVERSE_SHA256 = "8c145fed3cd2e0d88919418ff7c2c3af0fd1a62e02efa6c1a9c3872211ea330d";
const HOLDOUT_CLEARED_FILE = "research/alpha-lab/cohort1-holdout-cleared";
const FIRST_SIGNAL_DAY = Date.UTC(2026, 11, 6); // 2026-12-06 close
const LOOKBACK_DAYS = 30;
const COST = 0.0015, ALPHA = 0.0125, BURN_IN = 20, LOSS_BOUND = 0.1, MIN_MARKETS = 20, MAX_GAP_DAYS = 3, REFETCH_DAYS = 3;
const LAMBDAS = Object.freeze([0.1, 0.25, 0.5, 0.75, 1]);
const HYPOTHESES = Object.freeze([
  Object.freeze({ id: "C1_LOWVOL20_H20", signal: "low_volatility_20d", hold: 20 }),
  Object.freeze({ id: "C1_REV28_H20", signal: "long_term_reversal_28d", hold: 20 }),
  Object.freeze({ id: "C1_STR1_H5", signal: "short_term_reversal_1d", hold: 5 }),
]);

const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Signal at the close of day t from stored closes through t only. Higher value = more wanted. */
function signalValue(closes, signal, t) {
  const c = closes.get(t);
  if (!(c > 0)) return null;
  if (signal === "short_term_reversal_1d") { const p = closes.get(t - DAY_MS); return p > 0 ? -(c / p - 1) : null; }
  if (signal === "long_term_reversal_28d") { const p = closes.get(t - 28 * DAY_MS); return p > 0 ? -(c / p - 1) : null; }
  if (signal === "low_volatility_20d") {
    const r = [];
    for (let k = 0; k < 20; k += 1) { const a = closes.get(t - k * DAY_MS), b = closes.get(t - (k + 1) * DAY_MS); if (!(a > 0 && b > 0)) return null; r.push(Math.log(a / b)); }
    const m = r.reduce((x, y) => x + y, 0) / r.length;
    return -Math.sqrt(r.reduce((x, y) => x + (y - m) ** 2, 0) / (r.length - 1));
  }
  throw new Error("UNKNOWN_SIGNAL:" + signal);
}

/** Selection at the close of day t, using data through t only: eligible = signal computable at t; top third (rounded) by signal. */
function selectAt(universe, closesByMarket, signal, t) {
  const scored = [];
  for (const m of universe) { const v = signalValue(closesByMarket.get(m) || new Map(), signal, t); if (v != null && Number.isFinite(v)) scored.push([m, v]); }
  if (scored.length < MIN_MARKETS) return null;
  scored.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const k = Math.round(scored.length / 3);
  return { top: scored.slice(0, k).map((s) => s[0]), eligible: scored.map((s) => s[0]) };
}

/**
 * Value of market m over one day for a position opened earlier. Gap rule (registered): a missing close is carried at the last
 * close for up to MAX_GAP_DAYS consecutive days (return 0 on those days; the move is realised when a close returns); a longer gap
 * values the position at zero (-100 percent) on the day the limit is passed and drops it.
 */
function stepMarket(closes, m, t, state) {
  const next = closes.get(t + DAY_MS);
  const last = state.lastClose[m];
  if (next > 0) { state.gap[m] = 0; state.lastClose[m] = next; return { r: next / last - 1, dropped: false, gap: false }; }
  state.gap[m] = (state.gap[m] || 0) + 1;
  if (state.gap[m] > MAX_GAP_DAYS) return { r: -1, dropped: true, gap: true };
  return { r: 0, dropped: false, gap: true };
}

/** Buy-and-hold book: values per market, drifted daily. Returns the book's daily return and drops dead markets. */
function stepBook(book, closesByMarket, t) {
  const before = Object.values(book.values).reduce((a, b) => a + b, 0);
  if (!(before > 0)) return { r: 0, gaps: 0, drops: 0 };
  let after = 0, gaps = 0, drops = 0;
  for (const m of Object.keys(book.values)) {
    const s = stepMarket(closesByMarket.get(m) || new Map(), m, t, book);
    if (s.gap) gaps += 1;
    const v = book.values[m] * (1 + s.r);
    if (s.dropped) { drops += 1; delete book.values[m]; continue; }
    book.values[m] = v; after += v;
  }
  return { r: after / before - 1, gaps, drops };
}

function newBook(markets, closesByMarket, t) {
  const book = { values: {}, lastClose: {}, gap: {} };
  for (const m of markets) { book.values[m] = 1 / markets.length; book.lastClose[m] = closesByMarket.get(m).get(t); book.gap[m] = 0; }
  return book;
}
function weightsOf(book) { const s = Object.values(book.values).reduce((a, b) => a + b, 0); const w = {}; for (const [m, v] of Object.entries(book.values)) w[m] = s > 0 ? v / s : 0; return w; }

/** All rows from the first signal day while the next close is known. Pure function of the stored closes. */
function buildRows(universe, closesByMarket, lastClosedDay) {
  const out = {};
  for (const hy of HYPOTHESES) {
    const rows = []; let tilt = null, basket = null, since = 0;
    for (let t = FIRST_SIGNAL_DAY; t + DAY_MS <= lastClosedDay; t += DAY_MS) {
      let rebalance = false, turnover = 0;
      if (tilt == null || since >= hy.hold) {
        const sel = selectAt(universe, closesByMarket, hy.signal, t);
        if (sel != null) {
          const prev = tilt == null ? {} : weightsOf(tilt);
          tilt = newBook(sel.top, closesByMarket, t); basket = newBook(sel.eligible, closesByMarket, t);
          const now = weightsOf(tilt);
          for (const m of new Set([...Object.keys(prev), ...Object.keys(now)])) turnover += Math.abs((now[m] || 0) - (prev[m] || 0));
          rebalance = true; since = 0;
        }
      }
      since += 1;
      if (tilt == null) { rows.push({ day: iso(t), status: "NO_DATA" }); continue; }
      const a = stepBook(tilt, closesByMarket, t), b = stepBook(basket, closesByMarket, t);
      const gross = a.r - b.r, net = gross - COST * turnover;
      rows.push({ day: iso(t), status: "OK", rebalance, holdings: Object.keys(tilt.values).sort(), basketSize: Object.keys(basket.values).length, gross: +gross.toFixed(8), net: +net.toFixed(8), turnover: +turnover.toFixed(6), gapMarkets: a.gaps + b.gaps, droppedMarkets: a.drops + b.drops });
    }
    out[hy.id] = rows;
  }
  return out;
}

/**
 * e-process over the net excess series (bounded-loss betting). y = x / LOSS_BOUND with a registered hard bound on one day's loss
 * of the tilt against the basket (LOSS_BOUND = 0.1, i.e. -20 percent in one day); y is floored at -1 only beyond that bound, which
 * is disclosed and counted; a hypothesis with any floored day cannot PASS automatically (verdict PASS_PENDING_REVIEW). Gains are never cut. Each factor 1 + lambda * y with lambda <= 1 stays >= 0, so the fixed grid mixture
 * and the predictable adaptive bet are test supermartingales under E[x | past] <= 0 for any distribution of x above the bound,
 * skewed or not. The F2b design scaled by a predictable sd and clipped both sides; that is invalid for skewed excess (found by the
 * independent review of 2026-11-28) and is replaced here.
 */
function eProcess(xs) {
  const e = LAMBDAS.map(() => 1); let eA = 1, ys = 0, yq = 0, ny = 0, value = 1, passDay = null, floored = 0;
  for (let i = 0; i < xs.length; i += 1) {
    const raw = xs[i] / LOSS_BOUND;
    if (raw < -1) floored += 1;
    const y = Math.max(-1, raw);
    if (i >= BURN_IN) {
      let mix = 0; for (let k = 0; k < LAMBDAS.length; k += 1) { e[k] *= 1 + LAMBDAS[k] * y; mix += e[k]; }
      const lam = ny < 5 ? 0 : Math.max(0, Math.min(1, (ys / ny) / Math.max(1e-9, yq / ny)));
      eA *= 1 + lam * y;
      value = 0.5 * eA + 0.5 * (mix / LAMBDAS.length);
      if (passDay == null && value >= 1 / ALPHA) passDay = i;
    }
    ys += y; yq += y * y; ny += 1; // after use: the adaptive bet at day i uses days before i only
  }
  return { value, passDayIndex: passDay, evaluatedDays: Math.max(0, xs.length - BURN_IN), flooredDays: floored };
}

function chain(rows) { let prev = "0".repeat(64); return rows.map((r) => { const body = JSON.stringify({ ...r, prev }); prev = sha256(body); return { ...r, prev, hash: prev }; }); }

// ---- closes store (append-only) ----
function readStore(file) {
  const byMarket = new Map(); if (!fs.existsSync(file)) return byMarket;
  for (const line of fs.readFileSync(file, "utf8").split("\n").filter(Boolean)) { const r = JSON.parse(line); if (!byMarket.has(r.m)) byMarket.set(r.m, new Map()); byMarket.get(r.m).set(Date.parse(r.d + "T00:00:00Z"), r.c); }
  return byMarket;
}
/** Merge fetched closes into the store: new days are appended, stored days are kept; a differing value is returned as a revision. */
function mergeStore(store, fetched) {
  const appended = [], revisions = [];
  for (const [m, closes] of fetched) {
    if (!store.has(m)) store.set(m, new Map());
    const s = store.get(m);
    for (const [d, c] of [...closes].sort((a, b) => a[0] - b[0])) {
      if (!s.has(d)) { s.set(d, c); appended.push({ m, d: iso(d), c }); }
      else if (s.get(d) !== c) revisions.push({ m, d: iso(d), stored: s.get(d), upbit: c });
    }
  }
  return { appended, revisions };
}

async function fetchDays(market, fromDay, throughDay) {
  const closes = new Map(); let to = throughDay + DAY_MS;
  for (let page = 0; page < 3; page += 1) {
    const q = new URLSearchParams({ market, count: "200", to: new Date(to).toISOString().slice(0, 19) + "Z" });
    let res, attempt = 0;
    for (;;) { res = await fetch("https://api.upbit.com/v1/candles/days?" + q, { headers: { Accept: "application/json", "User-Agent": "NUSA-Alpha-Lab-Cohort1/1.0" }, signal: AbortSignal.timeout(20000) }); if (res.ok || attempt >= 3 || (res.status !== 429 && res.status < 500)) break; attempt += 1; await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt)); }
    if (!res.ok) return { closes, error: "HTTP_" + res.status }; // one market's 4xx/5xx is "no candle", logged, not fatal
    const batch = await res.json(); if (!Array.isArray(batch) || batch.length === 0) break;
    let oldest = Infinity;
    for (const c of batch) { const d = Date.parse(c.candle_date_time_utc + "Z"); if (d <= throughDay && d >= fromDay && c.trade_price > 0 && c.market === market) closes.set(d, Number(c.trade_price)); oldest = Math.min(oldest, d); }
    if (oldest <= fromDay || batch.length < 200) break; to = oldest;
    await new Promise((r) => setTimeout(r, 150));
  }
  return { closes, error: null };
}

function loadUniverse() {
  const raw = fs.readFileSync(path.join(ROOT, UNIVERSE_FILE));
  if (sha256(raw) !== UNIVERSE_SHA256) throw new Error("UNIVERSE_SHA256_MISMATCH");
  const d = JSON.parse(raw.toString("utf8"));
  return [...new Set([...d.discoveryPool, ...d.forwardPool, "KRW-BTC"])].sort();
}

async function record(dir) {
  const now = Date.now(), lastClosedDay = Math.floor(now / DAY_MS) * DAY_MS - DAY_MS;
  if (!fs.existsSync(path.join(ROOT, HOLDOUT_CLEARED_FILE))) { console.log("COHORT1 WAITING: " + HOLDOUT_CLEARED_FILE + " is not on main yet (S2-S4 result not merged); nothing is read"); return; }
  if (lastClosedDay < FIRST_SIGNAL_DAY + DAY_MS) { console.log("COHORT1 WAITING: the first row needs the close of " + iso(FIRST_SIGNAL_DAY + DAY_MS)); return; }
  fs.mkdirSync(dir, { recursive: true });
  const storeFile = path.join(dir, "closes.jsonl"), store = readStore(storeFile);
  const universe = loadUniverse(), fetched = new Map(), errors = [];
  const firstRun = store.size === 0;
  const fromDay = firstRun ? FIRST_SIGNAL_DAY - LOOKBACK_DAYS * DAY_MS : lastClosedDay - REFETCH_DAYS * DAY_MS;
  for (const m of universe) { const f = await fetchDays(m, fromDay, lastClosedDay); fetched.set(m, f.closes); if (f.error) errors.push({ m, error: f.error }); }
  const { appended, revisions } = mergeStore(store, fetched);
  if (appended.length) fs.appendFileSync(storeFile, appended.map((r) => JSON.stringify(r)).join("\n") + "\n");
  if (revisions.length || errors.length) fs.appendFileSync(path.join(dir, "revisions.jsonl"), JSON.stringify({ at: new Date(now).toISOString(), revisions, fetchErrors: errors }) + "\n");
  const rows = buildRows(universe, store, lastClosedDay);
  const status = { schemaVersion: 1, cohort: "ALPHA_LAB_COHORT1", recordedAt: new Date(now).toISOString(), lastClosedDay: iso(lastClosedDay), storedCloses: [...store.values()].reduce((a, s) => a + s.size, 0), revisionsThisRun: revisions.length, fetchErrorsThisRun: errors.length, hypotheses: {} };
  for (const hy of HYPOTHESES) {
    const file = path.join(dir, hy.id + ".jsonl"), chained = chain(rows[hy.id]);
    const old = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
    for (let i = 0; i < old.length; i += 1) if (old[i] !== JSON.stringify(chained[i])) throw new Error("PAST_ROW_CHANGED:" + hy.id + ":" + i);
    fs.writeFileSync(file, chained.map((r) => JSON.stringify(r)).join("\n") + (chained.length ? "\n" : ""));
    const ok = rows[hy.id].filter((r) => r.status === "OK"), ep = eProcess(ok.map((r) => r.net));
    status.hypotheses[hy.id] = { okDays: ok.length, noDataDays: rows[hy.id].length - ok.length, evaluatedDays: ep.evaluatedDays, eValue: +ep.value.toFixed(6), threshold: 1 / ALPHA, verdict: ep.passDayIndex == null ? "OPEN" : ep.flooredDays > 0 ? "PASS_PENDING_REVIEW" : "PASS", flooredDays: ep.flooredDays, gapMarketDays: ok.reduce((a, r) => a + r.gapMarkets, 0), droppedMarkets: ok.reduce((a, r) => a + r.droppedMarkets, 0), lastHash: chained.length ? chained[chained.length - 1].hash : null };
  }
  fs.writeFileSync(path.join(dir, "status.json"), JSON.stringify(status, null, 2) + "\n");
  console.log("COHORT1 " + JSON.stringify(status));
}

function selfTest() {
  const assert = (c, m) => { if (!c) throw new Error("SELF_TEST:" + m); };
  let s = 7; const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
  // Symmetric null never passes (200 x 365 days); strong drift passes.
  let nullPass = 0; for (let k = 0; k < 200; k += 1) if (eProcess(Array.from({ length: 365 }, () => 0.012 * gauss())).passDayIndex != null) nullPass += 1;
  assert(nullPass <= 3, "symmetric null passes " + nullPass);
  assert(eProcess(Array.from({ length: 365 }, () => 0.006 + 0.012 * gauss())).passDayIndex != null, "strong drift passes");
  // Skewed zero-mean null (small gains, rare large losses): clipping must not make it pass often.
  // Skewed zero-mean null: small gains, rare large losses inside the loss bound; it must not pass more than the symmetric one.
  let skewPass = 0; for (let k = 0; k < 200; k += 1) { const xs = Array.from({ length: 365 }, () => (rnd() < 0.05 ? -0.09 : 0.09 * 0.05 / 0.95) + 0.002 * gauss()); if (eProcess(xs).passDayIndex != null) skewPass += 1; }
  assert(skewPass <= 3, "skewed zero-mean null passes " + skewPass);
  // No look-ahead: a future close does not change the signal or the selection at t.
  const D = DAY_MS, U = [...Array(25).keys()].map((i) => "M" + i), cl = new Map();
  for (const m of U) { const mp = new Map(); for (let t = FIRST_SIGNAL_DAY - 40 * D; t <= FIRST_SIGNAL_DAY; t += D) mp.set(t, 100 + U.indexOf(m) + ((t / D) % 5)); cl.set(m, mp); }
  const sel1 = selectAt(U, cl, "short_term_reversal_1d", FIRST_SIGNAL_DAY);
  for (const m of U) cl.get(m).set(FIRST_SIGNAL_DAY + D, 1e9);
  cl.get("M0").delete(FIRST_SIGNAL_DAY + D);
  const sel2 = selectAt(U, cl, "short_term_reversal_1d", FIRST_SIGNAL_DAY);
  assert(JSON.stringify(sel1) === JSON.stringify(sel2), "selection uses no t+1 information");
  // A delisted market does not freeze the hypothesis: rows keep coming and it is dropped after the gap limit.
  const U2 = [...Array(24).keys()].map((i) => "M" + i), cl2 = new Map();
  for (const m of U2) { const mp = new Map(); for (let t = FIRST_SIGNAL_DAY - 40 * D; t <= FIRST_SIGNAL_DAY + 30 * D; t += D) mp.set(t, 100 + U2.indexOf(m) + ((t / D) % 3)); cl2.set(m, mp); }
  for (let t = FIRST_SIGNAL_DAY + 2 * D; t <= FIRST_SIGNAL_DAY + 30 * D; t += D) cl2.get("M5").delete(t);
  const rows = buildRows(U2, cl2, FIRST_SIGNAL_DAY + 30 * D);
  for (const id of Object.keys(rows)) { assert(rows[id].length === 30 && rows[id].every((r) => r.status === "OK"), "delisted market freezes " + id); assert(rows[id].some((r) => r.droppedMarkets > 0), "drop recorded " + id); }
  // Store: a stored day is never overwritten; a different value is a revision.
  const store = new Map([["A", new Map([[D, 1]])]]), r = mergeStore(store, new Map([["A", new Map([[D, 2], [2 * D, 3]])]]));
  assert(store.get("A").get(D) === 1 && r.revisions.length === 1 && r.appended.length === 1, "store append-only");
  // Chain: any edit changes the hash.
  const c1 = chain([{ a: 1 }, { a: 2 }]), c2 = chain([{ a: 1 }, { a: 3 }]); assert(c1[0].hash === c2[0].hash && c1[1].hash !== c2[1].hash, "chain");
  console.log("COHORT1 SELF_TEST PASS (symmetric null " + nullPass + "/200, skewed null " + skewPass + "/200)");
  return { nullPass, skewPass };
}

if (require.main === module) {
  const [cmd, dir] = process.argv.slice(2);
  if (cmd === "record" && dir) record(dir).catch((e) => { console.error("COHORT1_FAILED " + (e && e.message)); process.exit(1); });
  else if (cmd === "self-test") selfTest();
  else { console.error("usage: cohort1.js record <dir> | self-test"); process.exit(2); }
}
module.exports = { HYPOTHESES, FIRST_SIGNAL_DAY, MAX_GAP_DAYS, signalValue, selectAt, buildRows, eProcess, chain, mergeStore, selfTest };
