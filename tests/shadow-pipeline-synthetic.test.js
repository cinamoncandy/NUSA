"use strict";
/**
 * From a strategy's signal to its SHADOW record and its order shapes, replayed on invented prices. The signal functions are the pinned ones of the RET48
 * study, imported and not changed. The RET48 registration forbids computing any signal of its span before 2028-03-31, so NOTHING HERE IS EVIDENCE: the
 * prices come from a random number generator, the markets do not exist and the year is 2001. No strategy has passed a study, and no real SHADOW row exists.
 * The recorder below lives in this test on purpose. A writer with a store needs its own work order once a candidate has passed.
 */
const test = require("node:test"), assert = require("node:assert/strict"), { createHash } = require("node:crypto");
const { verifyShadowLedger } = require("../dist/packages/contracts/src/shadowLedger.js");
const x = require("../dist/apps/execution/src/index.js");
const { UPBIT_KRW_SPOT_SPEC: spec } = require("../dist/apps/cloud/src/researchVenueSpec.js");
const mining = require("../scripts/run-history-mining.js"), { RULE_LIMITS, PRIMARY } = require("../scripts/run-history-mining-forward.js");
const { mulberry32 } = require("../scripts/lib/preregisteredStudyStats.js");

const H = 3_600_000, HOLD = 24, LOOKBACK = 72, FROM = Date.UTC(2001, 0, 8), END = FROM + 40 * 24 * H;
const MARKETS = ["KRW-FAKEA", "KRW-FAKEB", "KRW-FAKEC", "KRW-FAKED"], START = [90_000, 3_000, 700, 12];
const RULE = mining.RULES.find((r) => r.id === PRIMARY), THRESHOLDS = { RET48: { q90: { high: RULE_LIMITS[PRIMARY] } } };
const POLICY = { maximumDecisionDelayMs: 60_000, maximumOutcomeDelayMs: 60_000 }, sha = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const COST = { version: "synthetic-v1", feeRatePerSide: 0.0005, slippageRatePerSide: 0, spreadRate: 0, evidence: "CONSERVATIVE_MODEL" };

/** Invented hourly closes: market -> Map(close time -> close). `hole` leaves a close out. */
function prices(seed, hole = () => false) {
  const rand = mulberry32(seed);
  return new Map(MARKETS.map((market, i) => {
    const closes = new Map(); let p = START[i];
    for (let t = FROM - LOOKBACK * H; t <= END; t += H) { p *= 1 + (rand() + rand() + rand() - 1.5) * 0.025; if (!hole(market, t, rand)) closes.set(t, p); }
    return [market, closes];
  }));
}

/** One pass of the recorder for every hour from..to. What it knows between two hours comes from the ledger rows alone, so it can stop and continue anywhere. */
function record(series, from, to, before = []) {
  const rows = [...before], chain = verifyShadowLedger(rows, POLICY), open = new Map(), free = new Map();
  const learn = (row) => {
    rows.push(row);
    if (row.kind === "DECISION") { open.set(row.rowId, row.content); if (row.content.side === "BUY") free.set(row.content.market, row.content.decisionAtMs + HOLD * H); }
    else { const d = open.get(row.content.decisionRowId); open.delete(row.content.decisionRowId); if (d.side === "BUY" && row.content.result.voidReason === "NO_ENTRY_PRICE") free.delete(d.market); }
  };
  rows.length = 0; before.forEach(learn);
  const common = { sourceCommitSha: "0".repeat(40), runId: "synthetic-replay" };
  for (let t = from; t <= to; t += H) {
    for (const [decisionRowId, d] of [...open]) {
      const closes = series.get(d.market), entryAtMs = d.decisionAtMs + H, exitAtMs = entryAtMs + HOLD * H, entryPrice = closes.get(entryAtMs), exitPrice = closes.get(exitAtMs);
      let result = null;
      if (t === entryAtMs && entryPrice === undefined) result = { status: "VOID", voidReason: "NO_ENTRY_PRICE" };
      else if (t === exitAtMs) result = exitPrice === undefined ? { status: "VOID", voidReason: "NO_EXIT_PRICE" } : { status: "LABELLED", entryPrice, entryAtMs, exitPrice, exitAtMs, exitRule: "TIME_24H" };
      if (result !== null) learn(chain.sealOutcome({ decisionRowId, inputSha256: sha([entryPrice ?? null, t === exitAtMs ? exitPrice ?? null : null]), gapFlags: result.status === "VOID" ? ["MISSING_BARS"] : [], ...common, result }, t + 1_000));
    }
    for (const market of MARKETS) {
      const closes = series.get(market), seen = []; for (let k = LOOKBACK; k >= 0; k -= 1) if (closes.has(t - k * H)) seen.push([t - k * H, closes.get(t - k * H)]);
      const value = mining.signalTable(closes, t, t + H)[0]?.values.RET48, holding = t < (free.get(market) ?? -Infinity);
      // A hole during a hold is still a hold. Written as "no data" it looked like the end of the hold, and the order side below tried to sell too early.
      const reason = holding ? "HOLDING" : value === undefined ? "NO_SIGNAL_DATA" : value >= RULE_LIMITS[PRIMARY] ? "RULE_MET" : "RULE_NOT_MET";
      learn(chain.sealDecision({ candidateId: "SYNTHETIC-PIPELINE-FIXTURE", hypothesisSha256: sha("no hypothesis: synthetic fixture"), market, side: reason === "RULE_MET" ? "BUY" : "NONE", reason, decisionAtMs: t, inputsAsOfMs: seen.at(-1)?.[0] ?? 0, inputSha256: sha(seen),
        regime: "UNKNOWN", probability: null, sizeBasis: { kind: "UNIT_NOTIONAL", value: 1 }, outcomeDefinitionId: "next-hour-close-hold-24h", outcomeDueAtMs: t + (HOLD + 1) * H, costModel: COST, gapFlags: value === undefined ? ["MISSING_BARS"] : [], ...common }, t + 2_000));
    }
  }
  return { rows, chain };
}
/** What became of every decision, read back from the rows. */
function results(rows) {
  const out = new Map(rows.filter((r) => r.kind === "OUTCOME").map((r) => [r.content.decisionRowId, r.content]));
  return rows.filter((r) => r.kind === "DECISION").map((r) => ({ ...r.content, outcome: out.get(r.rowId) ?? null }));
}
/** The registered scoring of the same prices. */
function study(series, market) {
  const closes = series.get(market), rows = mining.signalTable(closes, FROM, END - HOLD * H);
  return { market, closes, rows, ...mining.tradesFor(RULE, rows, closes, THRESHOLDS) };
}
const buys = (list, market) => list.filter((d) => d.market === market && d.side === "BUY");

test("without gaps the ledger alone gives the study's trades, their gross returns and its baseline", () => {
  const series = prices(1), { rows, chain } = record(series, FROM, END), all = results(rows); let trades = 0;
  for (const market of MARKETS) {
    const expected = study(series, market), own = buys(all, market).filter((d) => d.decisionAtMs <= END - 25 * H); trades += own.length;
    assert.deepEqual(own.map((d) => [d.decisionAtMs, d.outcome.grossReturn]), expected.trades.map((t) => [t.t, t.gross]));
    const every = all.filter((d) => d.market === market && d.outcome !== null), base = mining.baselineFor(HOLD, [expected]).byMarket.get(market);
    assert.equal(every.length, base.n); assert.ok(Math.abs(every.reduce((s, d) => s + d.outcome.grossReturn, 0) / every.length - mining.COST - base.mean) < 1e-12, "a row for every hour, also the quiet ones, is what makes the baseline computable");
    // The study takes the cost off the return, the ledger off each price. They differ by the cost times the return, so net returns must not be compared across the two.
    for (const d of own) { const gap = d.outcome.netReturn - (d.outcome.grossReturn - mining.COST); assert.ok(Math.abs(gap + mining.COST * d.outcome.grossReturn) < 1e-6, String(gap)); }
  }
  assert.ok(trades > 50, `${trades} trades`);
  const s = chain.summary(END + 2_000); assert.deepEqual([s.decisions, s.overdue.length, s.late.length, s.voided], [4 * (40 * 24 + 1), 0, 0, 0]);
});

test("a decision never depends on a later price: other futures leave every earlier row identical", () => {
  const middle = FROM + 6 * 24 * H, last = FROM + 12 * 24 * H, whole = prices(2), until = (rows) => rows.filter((r) => r.writtenAtMs < middle + H).map((r) => r.rowSha256), expected = until(record(whole, FROM, last).rows);
  assert.ok(expected.length > 1_000);
  for (const future of [(p) => p * 3, (p) => p / 3, () => undefined]) {
    const changed = new Map([...whole].map(([m, closes]) => [m, new Map([...closes].map(([t, p]) => [t, t > middle ? future(p) : p]).filter(([, p]) => p !== undefined))]));
    assert.deepEqual(until(record(changed, FROM, last).rows), expected);
  }
});

test("the same prices give the same last hash, in one run, in pieces and through a file", () => {
  const last = FROM + 15 * 24 * H, series = prices(3, (_m, _t, rand) => rand() < 0.02), whole = record(series, FROM, last); let rows = [];
  for (const [a, b] of [[0, 1], [2, 30], [31, 200], [201, 15 * 24]]) rows = JSON.parse(JSON.stringify(record(series, FROM + a * H, FROM + b * H, rows).rows));
  assert.deepEqual(rows, JSON.parse(JSON.stringify(whole.rows))); assert.equal(verifyShadowLedger(rows, POLICY, whole.chain.headSha256()).headSha256(), whole.chain.headSha256());
  assert.equal(record(prices(3, (_m, _t, rand) => rand() < 0.02), FROM, last).chain.headSha256(), whole.chain.headSha256());
});

test("missing prices become VOID rows, never a missing row and never an invented return", () => {
  const series = prices(4, (_m, _t, rand) => rand() < 0.03), { rows, chain } = record(series, FROM, END), due = results(rows).filter((d) => d.decisionAtMs <= END - 25 * H), seen = {};
  for (const d of due) {
    const closes = series.get(d.market), entry = closes.has(d.decisionAtMs + H), exit = closes.has(d.decisionAtMs + 25 * H), why = !entry ? "NO_ENTRY_PRICE" : !exit ? "NO_EXIT_PRICE" : "LABELLED";
    assert.equal(d.outcome.result.voidReason ?? d.outcome.result.status, why); seen[why] = (seen[why] ?? 0) + 1;
    if (!closes.has(d.decisionAtMs)) { assert.ok(["NO_SIGNAL_DATA", "HOLDING"].includes(d.reason)); assert.deepEqual(d.gapFlags, ["MISSING_BARS"]); assert.ok(d.inputsAsOfMs < d.decisionAtMs); }
  }
  assert.ok(Object.values(seen).length === 3 && Object.values(seen).every((n) => n > 50), JSON.stringify(seen)); assert.equal(chain.summary(END + 2_000).overdue.length, 0);
});

test("known difference: the study forgets a trade whose exit price is missing, a live record is still holding it", () => {
  const plain = prices(5), { rows } = record(plain, FROM, END), limit = RULE_LIMITS[PRIMARY], at = (m, t) => mining.signalTable(plain.get(m), t, t + H)[0].values.RET48;
  const first = results(rows).find((d) => d.side === "BUY" && at(d.market, d.decisionAtMs + H) >= limit && at(d.market, d.decisionAtMs + 2 * H) >= limit), { market, decisionAtMs: t } = first;
  const series = new Map(plain).set(market, new Map([...plain.get(market)].filter(([time]) => time !== t + 25 * H)));
  const scored = study(series, market), mine = results(record(series, FROM, END).rows).filter((d) => d.market === market);
  assert.ok(!scored.trades.some((trade) => trade.t === t) && scored.trades.some((trade) => trade.t === t + H), "the study drops the trade and buys one hour later instead"); assert.equal(scored.unresolved, 1);
  const row = (time) => mine.find((d) => d.decisionAtMs === time); assert.deepEqual([row(t).side, row(t).outcome.result.voidReason, row(t + H).reason], ["BUY", "NO_EXIT_PRICE", "HOLDING"]);
});

test("a buy that got no entry price is not a position: the record and the study both look again", () => {
  const plain = prices(5), { rows } = record(plain, FROM, END), at = (m, t) => mining.signalTable(plain.get(m), t, t + H)[0].values.RET48;
  const { market, decisionAtMs: t } = results(rows).find((d) => d.side === "BUY" && at(d.market, d.decisionAtMs + 2 * H) >= RULE_LIMITS[PRIMARY]);
  const series = new Map(plain).set(market, new Map([...plain.get(market)].filter(([time]) => time !== t + H)));
  const again = results(record(series, FROM, END).rows).filter((d) => d.market === market && d.side === "BUY").map((d) => [d.decisionAtMs, d.outcome?.result.voidReason ?? null]).filter(([time]) => time >= t).slice(0, 2);
  assert.deepEqual(again, [[t, "NO_ENTRY_PRICE"], [t + 2 * H, null]]); assert.ok(study(series, market).trades.some((trade) => trade.t === t + 2 * H));
});

// The order side. The account, the amount and the stop are invented: RET48 states none of them.
const raw = (n) => x.spotRaw(n.toFixed(8)), krw = (n) => BigInt(n) * x.SPOT_SCALE, AMOUNT = krw(100_000), SYNTHETIC_STOP_SHARE = 0.5;
const bands = spec.tickBands.value.map(({ minPrice, tick }) => ({ minPriceRaw: raw(minPrice), tickRaw: raw(tick) }));
function facts(market, t, close, quoteAgeMs = 0) {
  const tick = x.tickAt(bands, raw(close)), bidRaw = raw(close) - (raw(close) % tick);
  return { rules: { market, tickBands: bands, quantityStepRaw: 1n, minTotalRaw: krw(5_000), maxTotalRaw: krw(1_000_000_000), feePpm: 500n, observedAtMs: t }, state: { market, warning: false, cautions: [], tradingEndsAtMs: null, observedAtMs: t },
    quote: { market, bidRaw, askRaw: bidRaw + tick, observedAtMs: t - quoteAgeMs }, policy: { maxRulesAgeMs: H, maxMarketStateAgeMs: H, maxQuoteAgeMs: 5_000, blockingCautions: [] }, nowMs: t };
}
/** Walks the recorded decisions with an invented account. An order of hour t is filled at the next hourly close; without one it is not filled. */
function trade(series, rows, { cash = krw(10_000_000), stale = () => false } = {}) {
  const held = new Map(MARKETS.map((m) => [m, 0n])), decided = new Map(rows.filter((r) => r.kind === "DECISION").map((r) => [`${r.content.market}|${r.content.decisionAtMs}`, r.content])), log = [];
  for (let t = FROM; t < END; t += H) {
    const legs = MARKETS.flatMap((market) => {
      const d = decided.get(`${market}|${t}`), buy = d.side === "BUY"; if (!buy && (held.get(market) === 0n || d.reason === "HOLDING")) return [];
      const close = series.get(market).get(t);
      return [{ market, targetRaw: buy ? AMOUNT : 0n, positionRaw: held.get(market), stopPriceRaw: raw((close ?? 1) * SYNTHETIC_STOP_SHARE), latestExitAtMs: t + 25 * H, context: close === undefined ? null : facts(market, t, close, stale(market, t) ? 60_000 : 0) }];
    });
    if (legs.length === 0) continue;
    const plan = x.planSpotRebalance({ freeCashRaw: cash, legs, toleranceRaw: AMOUNT / 2n, maxSlippageBps: 100n, maxOrders: 8 });
    for (const leg of plan.legs) {
      const next = series.get(leg.market).get(t + H), o = leg.feasible, filled = leg.status === "ORDER" && next !== undefined;
      log.push({ t, market: leg.market, side: leg.side, status: leg.status, reason: leg.reason, signal: decided.get(`${leg.market}|${t}`).side, filled });
      if (!filled) continue;
      if (leg.side === "BUY") { cash -= o.order.amountRaw + o.feeRaw; held.set(leg.market, held.get(leg.market) + (o.order.amountRaw * x.SPOT_SCALE) / raw(next)); }
      else { const got = (o.quantityRaw * raw(next)) / x.SPOT_SCALE; cash += got - got / 2_000n; held.set(leg.market, held.get(leg.market) - o.quantityRaw); }
      assert.ok(cash >= 0n && held.get(leg.market) >= 0n);
    }
  }
  return { log, held };
}

test("every recorded buy leads to one order or to a position kept, and every ended hold to one sale", () => {
  const series = prices(1), { rows } = record(series, FROM, END), { log } = trade(series, rows), count = (f) => log.filter(f).length;
  const bought = count((l) => l.status === "ORDER" && l.side === "BUY"), sold = count((l) => l.status === "ORDER" && l.side === "SELL"), kept = count((l) => l.status === "ON_TARGET");
  assert.equal(count((l) => l.signal === "BUY"), bought + kept); assert.equal(log.length, bought + sold + kept); assert.ok(bought - sold >= 0 && bought - sold <= MARKETS.length, "only holds open at the end are unsold");
  // Known difference: a rule met again at the end of a hold is a new trade with a full cost in the study, but no order at all here.
  assert.ok(kept > 5 && bought > 20, `${bought} bought, ${sold} sold, ${kept} kept`);
});

test("a sale that could not be filled or judged is tried again, and a stale quote stops the order but not the record", () => {
  const series = prices(6, (_m, _t, rand) => rand() < 0.03), { rows, chain } = record(series, FROM, END), old = (market, t) => (t / H + market.charCodeAt(8)) % 7 === 0, { log } = trade(series, rows, { stale: old });
  const open = new Map(); let again = 0, staleBuys = 0; const last = new Map();
  for (const l of log) {
    if (l.side === "BUY" && l.filled) last.set(l.market, l.t); else if (l.status === "ON_TARGET" && series.get(l.market).has(l.t + H)) last.set(l.market, l.t); // without an entry price the record voids the new hold
    if (l.side === "SELL" && l.signal !== "BUY") assert.ok(l.t >= last.get(l.market) + HOLD * H, "never sold before its time");
    if (open.has(l.market)) { assert.equal(l.t, open.get(l.market) + H, "asked again in the next hour"); open.delete(l.market); again += 1; }
    if (l.side === "SELL" && l.signal !== "BUY" && !l.filled) open.set(l.market, l.t); // the end of a hold; a buy signal can also trim a grown position
    if (l.signal === "BUY" && l.reason === "QUOTE_STALE") { staleBuys += 1; assert.ok(rows.some((r) => r.kind === "DECISION" && r.content.market === l.market && r.content.decisionAtMs === l.t && r.content.side === "BUY")); }
  }
  assert.ok(again > 3 && staleBuys > 3, `${again} sales tried again, ${staleBuys} buys without an order`); assert.equal(chain.summary(END + 2_000).overdue.length, 0);
});

test("known gaps: a strategy without a stop gets no order, and the record has no place for an order that was refused", () => {
  const t = FROM, leg = { market: MARKETS[0], targetRaw: AMOUNT, positionRaw: 0n, stopPriceRaw: null, latestExitAtMs: t + 25 * H, context: facts(MARKETS[0], t, 90_000) };
  const plan = (o) => x.planSpotRebalance({ freeCashRaw: krw(1_000_000), legs: [{ ...leg, ...o }], toleranceRaw: 0n, maxSlippageBps: 100n, maxOrders: 1 }).legs[0];
  assert.equal(plan({}).reason, "INVALID_INPUT"); assert.equal(plan({ stopPriceRaw: raw(45_000) }).status, "ORDER");
  const { rows, chain } = record(prices(1), FROM, FROM); assert.throws(() => chain.sealDecision({ ...rows.at(-1).content, orderStatus: "BLOCKED" }, t + 2_000), /SHAPE/);
});

test("with the order side's answers in the ledger, a signal no order could follow is named, and no return changes", () => {
  const series = prices(6, (_m, _t, rand) => rand() < 0.03), { rows, chain } = record(series, FROM, END - H), old = (market, t) => (t / H + market.charCodeAt(8)) % 7 === 0, { log } = trade(series, rows, { stale: old, cash: krw(250_000) });
  const answers = new Map(log.map((l) => [`${l.market}|${l.t}`, l])), both = verifyShadowLedger([], POLICY), written = []; let waiting = [];
  const flush = () => { for (const r of waiting) { const { market, decisionAtMs: t } = r.content, l = answers.get(`${market}|${t}`); if (l !== undefined) written.push(both.sealOrderCheck({ decisionRowId: r.rowId, checkedAtMs: t + 2_000, status: l.status === "ORDER" ? "ORDER_POSSIBLE" : l.status, side: l.side ?? null, reason: l.reason ?? null, inputSha256: sha([market, t]), sourceCommitSha: "0".repeat(40), runId: "synthetic-replay" }, t + 3_000)); } waiting = []; };
  for (const r of rows) {
    if (waiting.length > 0 && r.writtenAtMs > waiting[0].writtenAtMs) flush();
    if (r.kind === "DECISION") { const again = both.sealDecision(r.content, r.writtenAtMs); assert.equal(again.rowId, r.rowId); written.push(again); waiting.push(again); }
    else { const { grossReturn, netReturn, ...input } = r.content; written.push(both.sealOutcome(input, r.writtenAtMs)); }
  }
  flush(); verifyShadowLedger(JSON.parse(JSON.stringify(written)), POLICY, both.headSha256());
  const signals = log.filter((l) => l.signal === "BUY"), of = (f) => signals.filter(f).length;
  assert.deepEqual(both.buyChecks(), { possible: of((l) => l.status === "ORDER" && l.side === "BUY"), onTarget: of((l) => l.status === "ON_TARGET"), waiting: of((l) => l.status === "WAITING" && l.side === "BUY"), blocked: of((l) => l.status === "BLOCKED" && l.side !== "SELL"), sellInstead: of((l) => l.side === "SELL"), unchecked: [] });
  assert.ok(both.buyChecks().possible > 20 && both.buyChecks().blocked > 3 && both.buyChecks().waiting > 3, JSON.stringify(both.buyChecks()));
  const returns = (list) => results(list).map((d) => d.outcome?.netReturn ?? null); assert.deepEqual(returns(written), returns(rows)); assert.deepEqual(both.summary(END + H), chain.summary(END + H));
});
