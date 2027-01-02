"use strict";
// From what strategies say to orders, fills and books: the shared answer shape, then the real surge-pullback evaluator, then several rules in one account.
// Every price is invented. No strategy here has passed a study and the surge pullback failed its own; this shows that orders come out right, not that they earn.
const test = require("node:test"), assert = require("node:assert/strict");
const x = require("../dist/apps/execution/src/index.js"), rules = require("../dist/packages/core/src/spotStrategySignals.js"), oft = require("../dist/apps/cloud/src/paperSurgePullbackContract.js");
const contracts = require("../dist/packages/contracts/src/index.js"), storage = require("../dist/packages/storage/src/index.js"), { mulberry32 } = require("../scripts/lib/preregisteredStudyStats.js");
const S = x.SPOT_SCALE, krw = (n) => BigInt(n) * S, raw = (n) => x.spotRaw(n.toFixed(8)), MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, NOW = Date.UTC(2001, 0, 8), A = "KRW-AAA", B = "KRW-BBB", FEE = 500n;
const fee = (v) => (v * FEE + 999_999n) / 1_000_000n, value = (q, p) => (q * p) / S, total = (list) => list.reduce((a, b) => a + b, 0n);

function facts(market, bid, nowMs = NOW, { positionRaw = 0n, ask = bid + 1, tick = 1, ...rest } = {}) {
  const bidRaw = raw(bid), askRaw = raw(ask);
  return { market, positionRaw, orderInFlight: false, maxHoldingRaw: krw(1_000_000), tradingEndsAtMs: null,
    context: { rules: { market, tickBands: [{ minPriceRaw: 0n, tickRaw: raw(tick) }], quantityStepRaw: 1n, minTotalRaw: krw(5_000), maxTotalRaw: krw(1_000_000_000), feePpm: FEE, observedAtMs: nowMs }, state: { market, warning: false, cautions: [], tradingEndsAtMs: null, observedAtMs: nowMs },
      quote: { market, bidRaw, askRaw, observedAtMs: nowMs }, policy: { maxRulesAgeMs: HOUR, maxMarketStateAgeMs: HOUR, maxQuoteAgeMs: 5_000, blockingCautions: [] }, nowMs },
    book: { market, asks: [{ priceRaw: askRaw, quantityRaw: krw(1_000_000) }], bids: [{ priceRaw: bidRaw, quantityRaw: krw(1_000_000) }], observedAtMs: nowMs }, ...rest };
}
const strategy = (strategyId, parts, more = {}) => ({ strategyId, sellsBySignal: true, maxAnswerAgeMs: 2 * MIN, maxEntryDelayMs: MIN, horizonMs: HOUR, maxOrderRaw: krw(100_000), maxLossRaw: krw(5_000), parts, ...more });
const part = (signal, more = {}) => ({ market: A, heldRaw: 0n, opened: null, lastEntrySignalAtMs: null, signal, ...more });
const round = (strategies, markets, more = {}) => ({ nowMs: NOW, maxQuoteAgeMs: 5_000, exitLeadMs: 0, strategies, markets, freeCashRaw: krw(1_000_000), maxExposureRaw: krw(2_000_000), lossLeftRaw: krw(20_000), maxSlippageBps: 0n, exitSlippageBps: 100n, gapBps: 1_000n, maxDepthShareBps: 5_000n, toleranceRaw: krw(1_000), maxOrders: 10, ...more });
const buy = (more = {}) => ({ action: "BUY", signalAtMs: NOW, entryFromMs: NOW, stop: { priceRaw: krw(970), watch: "QUOTE" }, holdUntilMs: null, ...more });
const held = (more = {}) => ({ heldRaw: krw(50), opened: { openedAtMs: NOW - HOUR, stop: null, holdUntilMs: null, exiting: null, ...more } });
const one = (p, { market = {}, more = {}, all = {} } = {}) => { const r = x.planSpotSignals(round([strategy("S", [p], more)], [facts(A, 1_000, NOW, { positionRaw: p.heldRaw, ...market })], all)); return { ...r.parts[0], slice: r.plan.slices[0], orders: r.plan.plan.orders, plan: r.plan }; };

test("a buy: sized from its own stop, once per signal, in its time, and never without a stop", () => {
  const ok = one(part(buy())); assert.equal(ok.orders.length, 1); assert.equal(ok.orders[0].side, "BUY"); assert.deepEqual(ok.entry.opens, { stop: { priceRaw: krw(970), watch: "QUOTE" }, holdUntilMs: null }); assert.deepEqual(ok.orders[0].feasible, ok.entry.size.feasible, "what was sized is what is ordered"); assert.ok(ok.entry.size.lossAtStopRaw <= krw(5_000));
  const no = (signal, reason, more = {}, options = {}) => { const r = one(part(signal, more), options); assert.equal(r.noEntry, reason); assert.equal(r.entry, null); assert.equal(r.orders.length, 0); };
  no(buy({ stop: null }), "STOP_MISSING"); no(buy(), "SIGNAL_USED", { lastEntrySignalAtMs: NOW }); no(buy(), "SIGNAL_USED", { lastEntrySignalAtMs: NOW + 1 });
  no(buy({ entryFromMs: NOW + 1 }), "SIGNAL_EARLY"); no(buy({ signalAtMs: NOW - MIN - 1, entryFromMs: NOW - MIN - 1 }), "SIGNAL_LATE");
  assert.equal(one(part(buy({ signalAtMs: NOW - HOUR, entryFromMs: NOW - MIN }), { lastEntrySignalAtMs: NOW - HOUR - 1 })).orders.length, 1, "the age counts from the moment the rule allows the buy");
  for (const bad of [{ signalAtMs: NOW + 1, entryFromMs: NOW + 1 }, { entryFromMs: NOW - 1 }, { signalAtMs: NaN }, { holdUntilMs: NOW }, { holdUntilMs: undefined }, { stop: { priceRaw: 970n } }, { stop: { priceRaw: 0n, watch: "QUOTE" } }, { stop: undefined }, { stop: 5 }]) no(buy(bad), "SIGNAL_INVALID"); no(buy(), "SIGNAL_INVALID", { lastEntrySignalAtMs: "x" });
  no(buy(), "STOP_ALREADY_REACHED", {}, { market: facts(A, 970, NOW, { ask: 971 }) }); no(buy(), "MARKET_FACTS_MISSING", {}, { market: { book: null } }); no(buy(), "MARKET_FACTS_MISSING", {}, { market: { context: null } });
  for (const inFlight of [true, null]) no(buy(), "ORDER_IN_FLIGHT", {}, { market: { orderInFlight: inFlight } });
  no(buy(), "TRADING_ENDS_BEFORE_EXIT", {}, { market: (() => { const f = facts(A, 1_000); f.context.state.tradingEndsAtMs = NOW + HOUR; return f; })() });
  for (const action of ["SELL", "HOLD", "WAIT"]) { const r = one(part({ action, signalAtMs: NOW })); assert.deepEqual([r.exit.action, r.noEntry, r.orders.length], ["FLAT", null, 0]); } assert.equal(one(part(null)).orders.length, 0);
});

test("a holding: a certain SELL always sells, a missing or old answer is a doubt and never a HOLD", () => {
  const says = (signal, more = {}, options) => { const r = one(part(signal, held(more)), options); return r.exit.action === "HOLD" ? "HOLD" : `${r.exit.action} ${r.exit.reason}`; }, at = (action, signalAtMs = NOW, more = {}) => ({ action, signalAtMs, ...more });
  assert.equal(says(at("SELL")), "EXIT STRATEGY_EXIT"); assert.equal(says(at("SELL", NOW - 50 * MIN)), "EXIT STRATEGY_EXIT", "an old SELL still sells"); assert.equal(says(at("TARGET", NOW, { targetRaw: 0n })), "EXIT STRATEGY_EXIT");
  assert.equal(says(at("SELL", NOW - 2 * HOUR)), "UNKNOWN STRATEGY_UNKNOWN", "said before the buy");
  for (const signal of [at("HOLD"), buy(), at("TARGET", NOW, { targetRaw: krw(50_000) })]) assert.equal(says(signal), "HOLD");
  for (const signal of [null, at("WAIT"), at("HOLD", NOW - 2 * MIN - 1), at("HOLD", NOW + 1), at("SELL", NOW + 1), at("nonsense"), at("HOLD", NaN)]) { assert.equal(says(signal), "UNKNOWN STRATEGY_UNKNOWN"); assert.equal(says(signal, {}, { more: { sellsBySignal: false } }), "HOLD", "a rule that sells by the clock alone needs no answer"); }
  assert.equal(says(at("HOLD", NOW - 2 * MIN)), "HOLD"); assert.equal(says(at("SELL", NOW - HOUR)), "EXIT STRATEGY_EXIT", "at the moment of the buy"); assert.equal(says(at("HOLD"), { openedAtMs: undefined, stop: { priceRaw: krw(900), watch: "QUOTE" } }), "UNKNOWN INVALID_INPUT");
  assert.equal(says(null, { holdUntilMs: NOW }), "EXIT MAX_HOLD_REACHED"); assert.equal(says(null, { exiting: "STRATEGY_EXIT" }), "EXIT STRATEGY_EXIT", "a sale once begun goes on");
  assert.equal(says(at("HOLD"), { stop: { priceRaw: krw(1_000), watch: "QUOTE" } }), "EXIT STOP_REACHED"); assert.equal(says(at("HOLD"), { stop: { priceRaw: krw(1_000), watch: "STRATEGY" } }), "HOLD", "the strategy looks at completed closes, so the bid must not decide");
  const lost = (signal) => one(part(signal, { heldRaw: krw(50), opened: null })).exit; assert.deepEqual([lost(at("SELL")).action, lost(at("HOLD")).action, lost(null).action], ["EXIT", "UNKNOWN", "UNKNOWN"], "a holding whose memory is lost");
  assert.equal(says(at("HOLD"), { stop: { priceRaw: 5, watch: "QUOTE" } }), "UNKNOWN STRATEGY_UNKNOWN"); assert.equal(says(at("SELL"), { stop: { priceRaw: 5, watch: "QUOTE" } }), "EXIT STRATEGY_EXIT"); assert.equal(says(at("HOLD"), { openedAtMs: NOW + 1, stop: { priceRaw: krw(900), watch: "QUOTE" } }), "UNKNOWN INVALID_INPUT");
  assert.equal(one(part(at("SELL"), held())).orders[0].side, "SELL"); assert.equal(one(part(at("HOLD"), held()), { market: { tradingEndsAtMs: NOW + 5 }, all: { exitLeadMs: 5 } }).exit.reason, "TRADING_ENDS");
});

test("a target: cuts and sells, and a buy towards it is blocked because these rules have no stop", () => {
  const want = (targetRaw, signalAtMs = NOW) => part({ action: "TARGET", signalAtMs, targetRaw }, held());
  const cut = one(want(krw(20_000))); assert.equal(cut.orders[0].side, "SELL"); assert.equal(cut.orders[0].feasible.order.quantityRaw, krw(30)); assert.equal(one(want(0n)).orders[0].feasible.order.quantityRaw, krw(50));
  assert.equal(one(want(krw(20_000), NOW - MIN)).orders.length, 1); assert.equal(one(want(krw(20_000), NOW - MIN - 1)).orders.length, 0, "an old target is not chased"); const more = one(want(krw(90_000))); assert.deepEqual([more.slice.status, more.slice.reason, more.orders.length], ["BLOCKED", "STOP_MISSING", 0]);
  const flat = one(part({ action: "TARGET", signalAtMs: NOW, targetRaw: krw(90_000) })); assert.deepEqual([flat.slice.reason, flat.orders.length], ["STOP_MISSING", 0]); assert.equal(one(part({ action: "TARGET", signalAtMs: NOW, targetRaw: 5 })).slice.reason, "INVALID_INPUT");
});

test("several buys of one round share what is left, and what is held counts first", () => {
  const two = (all, held = []) => x.planSpotSignals(round([strategy("ONE", [part(buy()), ...held]), strategy("TWO", [part(buy(), { market: B })])], [facts(A, 1_000), facts(B, 1_000), ...(held.length ? [facts("KRW-CCC", 1_000, NOW, { positionRaw: krw(50) })] : [])], all));
  const risks = (r) => r.parts.filter((p) => p.market !== "KRW-CCC").map((p) => p.entry?.size.lossAtStopRaw ?? p.noEntry), free = two({}); assert.ok(risks(free).every((n) => typeof n === "bigint" && n > krw(3_900)), "nothing in the way");
  const tight = two({ lossLeftRaw: krw(6_000) }); assert.ok(total(risks(tight)) <= krw(6_000)); assert.deepEqual([tight.parts[0].entry.size.boundBy, tight.parts[1].entry.size.boundBy], ["MAX_ORDER", "LOSS_LEFT"]);
  assert.equal(two({ freeCashRaw: krw(150_000) }).parts[1].entry.size.boundBy, "FREE_CASH"); assert.equal(two({ maxExposureRaw: krw(150_000) }).parts[1].entry.size.boundBy, "EXPOSURE_LEFT");
  const c = (opened) => [{ market: "KRW-CCC", heldRaw: krw(50), opened, lastEntrySignalAtMs: null, signal: { action: "HOLD", signalAtMs: NOW } }], open = (stop) => ({ openedAtMs: NOW - MIN, stop, holdUntilMs: null, exiting: null });
  // 50 pieces at 1,000: without a stop 50,000 can be lost; with one at 900 it is 50,000 less 50 x 891 less the fee, 5,472.275.
  assert.deepEqual(risks(two({ lossLeftRaw: krw(50_000) }, c(open(null)))), ["NO_ROOM", "NO_ROOM"]); assert.deepEqual(risks(two({ lossLeftRaw: krw(50_000) }, c(null))), ["NO_ROOM", "NO_ROOM"]);
  const at = (watch, lossLeft) => risks(two({ lossLeftRaw: raw(lossLeft) }, c(open({ priceRaw: krw(900), watch })))); for (const watch of ["QUOTE", "STRATEGY"]) assert.ok(at(watch, 15_472.275).every((n) => typeof n === "bigint") && total(at(watch, 15_472.275)) <= krw(10_000) && total(at(watch, 11_472.275)) <= krw(6_000) && total(at(watch, 11_472.275)) > krw(5_950), watch);
  assert.deepEqual(at("QUOTE", 5_472.27), ["NO_ROOM", "NO_ROOM"]);
  // A stop above the price cannot make the risk smaller than what the sale costs.
  const above = risks(two({ lossLeftRaw: raw(500 + 24.75) }, c(open({ priceRaw: krw(1_100), watch: "STRATEGY" })))); assert.deepEqual(above, ["NO_ROOM", "NO_ROOM"]);
  const blind = (more) => { const r = round([strategy("ONE", [part(buy())])], [facts(A, 1_000), facts(B, 1_000, NOW, { positionRaw: 1n, ...more })]); return x.planSpotSignals(r).parts[0].noEntry; };
  assert.equal(blind({}), null); assert.equal(blind({ context: null }), "MARKET_FACTS_MISSING", "something is held and nobody knows its worth"); assert.equal(blind({ orderInFlight: null }), "ORDER_IN_FLIGHT");
  const gap = (key, value) => ({ context: { ...facts(B, 1_000).context, [key]: value } }); for (const [key, value] of [["quote", null], ["quote", {}], ["rules", null], ["rules", {}]]) { assert.equal(blind(gap(key, value)), "MARKET_FACTS_MISSING", key); const r = one(part(buy()), { market: { context: { ...facts(A, 1_000).context, [key]: value } } }); assert.equal(r.entry, null, key); assert.equal(r.orders.length, 0); }
  // Two holdings, each with its stop: 2 x 5,472.275 are used.
  const d = [...c(open({ priceRaw: krw(900), watch: "QUOTE" })), { ...c(open({ priceRaw: krw(900), watch: "QUOTE" }))[0], market: "KRW-DDD" }], both = (lossLeft) => { const r = x.planSpotSignals(round([strategy("ONE", [part(buy()), ...d])], [facts(A, 1_000), ...["KRW-CCC", "KRW-DDD"].map((m) => facts(m, 1_000, NOW, { positionRaw: krw(50) }))], { lossLeftRaw: raw(lossLeft) })); return r.parts[0].entry?.size.lossAtStopRaw ?? r.parts[0].noEntry; };
  assert.ok(both(13_944.55) <= krw(3_000) && both(13_944.55) > krw(2_950)); assert.equal(both(10_944.55), "NO_ROOM");
  // Coins of no strategy count with all they are worth, and so does a market whose parts are more than what is held.
  const own = (positionRaw, heldRaw, lossLeftRaw) => x.planSpotSignals(round([strategy("ONE", [part(buy()), { ...c(open({ priceRaw: krw(900), watch: "QUOTE" }))[0], heldRaw }])], [facts(A, 1_000), facts("KRW-CCC", 1_000, NOW, { positionRaw })], { lossLeftRaw })).parts[0].noEntry;
  assert.equal(own(krw(50), 0n, krw(50_000)), "NO_ROOM"); assert.equal(own(krw(50), krw(51), krw(50_000)), "NO_ROOM"); assert.equal(own(krw(50), krw(50), krw(50_000)), null);
});

test("broken input is refused as a whole, not guessed", () => {
  const good = () => round([strategy("S", [part(null)])], [facts(A, 1_000)]), bad = (change, code) => { const r = good(); assert.throws(() => x.planSpotSignals(change(r) ?? r), new RegExp(`SPOT_SIGNALS_${code}`)); }; x.planSpotSignals(good());
  for (const key of ["nowMs", "strategies", "markets"]) for (const wrong of [undefined, null, -1, -1n, "1", NaN]) bad((r) => ({ ...r, [key]: wrong }), "INPUT_INVALID"); bad(() => 5, "INPUT_INVALID");
  for (const key of ["strategyId", "parts"]) for (const wrong of [undefined, null, -1, -1n, ""]) bad((r) => ({ ...r, strategies: [{ ...r.strategies[0], [key]: wrong }] }), "STRATEGY_INVALID"); bad((r) => ({ ...r, strategies: [null] }), "STRATEGY_INVALID");
  bad((r) => ({ ...r, strategies: [r.strategies[0], r.strategies[0]] }), "STRATEGY_REPEATED"); bad((r) => ({ ...r, strategies: [strategy("S", [null])] }), "PART_INVALID"); bad((r) => ({ ...r, strategies: [strategy("S", [part(null, { heldRaw: -1n })])] }), "PART_INVALID"); bad((r) => ({ ...r, strategies: [strategy("S", [part(null, { market: B })])] }), "MARKET_MISSING");
  for (const m of [null, { ...facts(A, 1_000), positionRaw: -1n }, { ...facts(A, 1_000), market: "" }]) bad((r) => ({ ...r, markets: [m] }), "MARKET_INVALID"); bad((r) => ({ ...r, markets: [r.markets[0], r.markets[0]] }), "MARKET_REPEATED");
});

test("one value broken at a time: only a broken record of who holds what stops the round, everything else leaves the sale of another strategy alone", () => {
  const C = "KRW-CCC", keep = (stop) => ({ openedAtMs: NOW - HOUR, stop, holdUntilMs: null, exiting: null }), wrong = [undefined, null, 0, -1, 5, NaN, "", "x", -1n, 0n, true, {}, []];
  const make = () => round([strategy("BAD", [part({ action: "HOLD", signalAtMs: NOW }, { market: B, heldRaw: krw(50), opened: keep({ priceRaw: krw(900), watch: "QUOTE" }) }), part(buy(), { market: C })]), strategy("GOOD", [part({ action: "SELL", signalAtMs: NOW }, { heldRaw: krw(50), opened: keep(null) })])],
    [facts(A, 1_000, NOW, { positionRaw: krw(50) }), facts(B, 1_000, NOW, { positionRaw: krw(50) }), facts(C, 1_000)], { lossLeftRaw: krw(200_000) });
  const paths = [], walk = (o, path) => { for (const k of Object.keys(o)) { paths.push([...path, k]); if (o[k] !== null && typeof o[k] === "object") walk(o[k], [...path, k]); } }, whole = make(); walk(whole.strategies[0], ["strategies", 0]); for (const m of [1, 2]) walk(whole.markets[m], ["markets", m]);
  const sells = (r, market) => r.plan.legs.some((leg, n) => leg.market === market && r.plan.plan.legs[n].status === "ORDER" && r.plan.plan.legs[n].side === "SELL"); assert.ok(sells(x.planSpotSignals(make()), A)); let went = 0, stopped = 0;
  for (const path of paths) for (const value of wrong) {
    const r = make(); let at = r; for (const k of path.slice(0, -1)) at = at[k]; at[path.at(-1)] = value; const name = path.join("."), record = /^strategies\.0\.(strategyId|parts(\.\d(\.(market|heldRaw))?)?)$|^markets\.\d\.(market|positionRaw)$/.test(name); let out = null;
    try { out = x.planSpotSignals(r); } catch (error) { assert.ok(record, `${name} ${String(value)} ${error.stack}`); assert.match(error.message, /^SPOT_SIGNALS_[A-Z]+_(INVALID|MISSING)$/); stopped += 1; continue; }
    went += 1; assert.ok(sells(out, A), `${name} ${String(value)}`);
    if (/^strategies\.0\.(sellsBySignal|max|horizon)/.test(name)) { const ok = name.endsWith("sellsBySignal") ? value === true : name.endsWith("Ms") ? value === 0 || value === 5 : value === 0n; if (!ok) assert.deepEqual([out.parts[1].noEntry, out.parts[1].entry, out.parts[0].exit.action], ["STRATEGY_INVALID", null, "UNKNOWN"], `${name} ${String(value)}`); }
  }
  assert.ok(went > 1_000 && stopped > 50, `${went} ${stopped}`);
  // With broken settings the stop, the time and a SELL still sell; a target is not followed.
  for (const [signal, opened, want] of [[{ action: "HOLD", signalAtMs: NOW }, keep({ priceRaw: krw(1_000), watch: "QUOTE" }), "STOP_REACHED"], [null, { ...keep(null), holdUntilMs: NOW }, "MAX_HOLD_REACHED"], [{ action: "SELL", signalAtMs: NOW }, keep(null), "STRATEGY_EXIT"]]) assert.equal(one(part(signal, { heldRaw: krw(50), opened }), { more: { maxLossRaw: null } }).exit.reason, want);
  assert.equal(one(part({ action: "TARGET", signalAtMs: NOW, targetRaw: krw(20_000) }, held()), { more: { maxEntryDelayMs: null } }).orders.length, 0);
  // Facts of another moment are no facts: nothing is bought there, and a held market without facts stops every buy.
  assert.equal(one(part(buy()), { market: { context: facts(A, 1_000, NOW - 1).context } }).noEntry, "MARKET_FACTS_MISSING");
});

test("what the PAPER evaluators say, in the shared shape", () => {
  const of = x.spotSignalOfPaperDecision, e = { signalAt: NOW, support: 102.5 };
  assert.deepEqual(of({ action: "BUY", observedAt: NOW, surgePullbackSignalEvidence: e }), { action: "BUY", signalAtMs: NOW, entryFromMs: NOW, stop: { priceRaw: raw(102.5), watch: "STRATEGY" }, holdUntilMs: null }); assert.equal(of({ action: "BUY", observedAt: NOW }).stop, null);
  for (const action of ["SELL", "HOLD", "WAIT"]) assert.deepEqual(of({ action, observedAt: NOW, confidence: 0 }), { action, signalAtMs: NOW });
  for (const bad of [null, undefined, 5, {}, { action: "BUY" }, { action: "BUY", observedAt: -1 }, { action: "buy", observedAt: NOW }, ...[null, {}, { ...e, support: NaN }, { ...e, support: 0 }, { ...e, support: -1 }, { ...e, support: 1e12 }, { ...e, support: "102" }, { ...e, signalAt: NOW - 1 }].map((evidence) => ({ action: "BUY", observedAt: NOW, surgePullbackSignalEvidence: evidence }))]) assert.equal(of(bad).action, "WAIT", JSON.stringify(bad));
});

// ---- The real surge-pullback evaluator, with the settings of its failed study.
const SPEC = { candidateId: "synthetic", familyId: oft.SURGE_PULLBACK_FAMILY_ID, specificationHash: "a".repeat(64), costModelVersion: "v", parameters: { surgeBars: 4, minSurgeRate: 0.03, minRetraceRate: 0.2, maxRetraceRate: 0.6, maxSpreadBps: 20, maxSlippageBps: 20 } }, MODEL = { version: "v", feeRate: 0.0005, spreadBps: 10, slippageBps: 5, evidenceSha256: "0".repeat(64) };
/** What the evaluator is told about its own holding: only the fills of this strategy. readSurgePullbackPositionContext reads the whole market and refuses when another strategy bought there too. */
function surge(bars, nowMs, own) {
  if (own === null) return oft.evaluatePaperSurgePullbackCandidate({ spec: SPEC, market: A, bars, now: nowMs, positionContext: { status: "FLAT" } });
  const out = oft.evaluateSurgePullbackExit({ position: { status: "OPEN", market: A, firstEntryFillAt: own.openedAtMs, quantity: own.quantity, grossAverageEntryPrice: own.price, entryFees: own.fees, entryEvidence: { support: own.support, costModelVersion: "v" } }, bars, now: nowMs, retainedFromMinuteStartAt: bars[0]?.minuteStartAt ?? nowMs, costModel: MODEL });
  return { action: out.action, observedAt: out.observedAt, reason: out.reason };
}
const barsOf = (closes, from = NOW) => closes.flatMap((close, i) => (close === null ? [] : [{ minuteStartAt: from + i * MIN, closeAvailableAt: from + (i + 1) * MIN, close }]));
const SHAPE = [1000, 1000, 1000, 1000, 1040, 1030, 1025, 1028, 1032]; // flat, surge, two minutes back, two rising closes

test("surge pullback from the signal to the sale: support, 2R and twelve minutes, each sold in the round after the close that decides it", () => {
  const walk = (after, { fill = 1n, late = 0, other = 0n } = {}) => {
    const closes = [...SHAPE], log = []; let own = null, opened = null, last = null, heldRaw = 0n;
    for (let i = 0; i <= after.length; i += 1) {
      const nowMs = NOW + closes.length * MIN + late, price = closes.filter((c) => c !== null).at(-1), signal = x.spotSignalOfPaperDecision(surge(barsOf(closes), nowMs, own));
      const r = x.planSpotSignals(round([strategy("OFT", [part(signal, { heldRaw, opened, lastEntrySignalAtMs: last })]), strategy("OTHER", [part({ action: "HOLD", signalAtMs: nowMs }, { heldRaw: other, opened: other > 0n ? { openedAtMs: NOW, stop: null, holdUntilMs: null, exiting: null } : null })])], [facts(A, price, nowMs, { positionRaw: heldRaw + other })], { nowMs, lossLeftRaw: krw(5_000_000) }));
      const order = r.plan.plan.orders[0]; log.push(order ? `${i} ${order.side}` : r.parts[0].noEntry ?? r.parts[0].exit.action);
      if (order?.side === "BUY") { const q = order.feasible.order.quoteRaw === undefined ? (order.feasible.totalRaw * S) / raw(price + 1) / fill : 0n, paid = value(q, raw(price + 1)); heldRaw = q; last = r.parts[0].entry.signalAtMs; opened = { openedAtMs: nowMs + 200, ...r.parts[0].entry.opens, exiting: null }; own = { openedAtMs: nowMs + 200, quantity: Number(q) / 1e8, price: price + 1, fees: Number(fee(paid)) / 1e8, support: Number(opened.stop.priceRaw) / 1e8 }; }
      if (order?.side === "SELL") { assert.equal(order.feasible.order.quantityRaw, heldRaw, "only its own part"); return { log, sold: r.parts[0].exit.reason, i }; }
      closes.push(after[i]);
    }
    return { log, i: null };
  };
  const stay = (n) => Array(n).fill(1032);
  assert.deepEqual(walk([1032, 1030, 1024, 1032]).log, ["0 BUY", "HOLD", "HOLD", "3 SELL"]); assert.equal(walk([1020, 1032, 1025, 1032]).i, 3, "the minute of the fill is not judged; a close at the support is");
  const target = oft.calculateSurgePullbackNetTwoRTarget({ quantity: 90, grossAverageEntryPrice: 1033, entryFees: 46.5, support: 1025, costModel: MODEL }).targetPrice; assert.ok(target > 1050 && target < 1060, String(target));
  assert.equal(walk([1032, 1032, 1050, 1061]).i, 4); const time = walk(stay(20)); assert.equal(time.i, 13, "twelve whole minutes after the minute of the fill"); assert.equal(time.sold, "STRATEGY_EXIT");
  assert.equal(walk([1032, 1030, 1024], { fill: 3n }).i, 3, "a third filled is a position like any other"); assert.equal(walk([1032, 1030, 1024], { other: krw(40) }).i, 3, "another strategy in the same market neither stops nor joins the sale");
  assert.equal(walk([], { late: MIN + 1 }).log[0], "SIGNAL_LATE"); assert.equal(walk([1032, null, null, 1024]).i, 4, "minutes without a trade are waited for"); const doubt = walk([1032, null, null, null, 1024]); assert.equal(doubt.log[4], "UNKNOWN", "an answer older than allowed is a doubt"); assert.equal(doubt.i, 5);
});

test("after a sale the same signal does not buy again", () => {
  const nowMs = NOW + SHAPE.length * MIN, signal = x.spotSignalOfPaperDecision(surge(barsOf(SHAPE), nowMs, null)), ask = (lastEntrySignalAtMs) => x.planSpotSignals(round([strategy("OFT", [part(signal, { lastEntrySignalAtMs })])], [facts(A, 1032, nowMs)], { nowMs })).parts[0];
  assert.equal(signal.action, "BUY"); assert.equal(ask(signal.signalAtMs).noEntry, "SIGNAL_USED"); assert.notEqual(ask(signal.signalAtMs - MIN).entry, null);
});

// ---- One account.
function books() {
  const db = new storage.SqliteDatabase(), snapshots = new storage.SqliteStrategyPositionSnapshotRepository(db), service = new storage.StrategyPositionSnapshotService(new storage.SqlitePositionLedgerRepository(db), snapshots, new storage.SqliteAppliedLedgerMarkerRepository(db), db); let n = 0;
  return { db, read: (id, m) => snapshots.get("w", id, m) ?? contracts.emptyStrategyPositionSnapshot("w", id, m), again: (id, m) => service.rebuildFromLedger("w", id, m),
    book: (strategyId, symbol, side, baseQtyRaw, quoteQtyRaw, atMs) => { if (baseQtyRaw === 0n) return; n += 1; const at = new Date(atMs).toISOString(), entry = contracts.makePositionLedgerEntry({ id: `f${String(n).padStart(6, "0")}`, walletId: "w", strategyId, symbol, side, baseQtyRaw, quoteQtyRaw, ts: at, createdAt: at }); service.appendAndApply(entry); service.appendAndApply(entry); } };
}

test("surge pullback, RET48, a daily target and an invented rule in one account: own parts, own results, and every KRW is somewhere", () => {
  const seen = {}, count = (k) => { seen[k] = (seen[k] ?? 0) + 1; }, LIMIT = { loss: krw(4_000), exposure: krw(400_000) }, MARKETS = [A, B], IDS = ["OFT", "INVENTED", "RET48", "DAILY"];
  for (let run = 0; run < 60; run += 1) {
    const random = mulberry32(1_000 + run), pick = (list) => list[Math.floor(random() * list.length)], { db, read, again, book } = books(), start = krw(600_000), closes = { [A]: [], [B]: [] }, memory = new Map(), position = { [A]: 0n, [B]: 0n }, hourly = new Map(); let cash = start, script = [];
    for (let h = 0; h < 60; h += 1) hourly.set(NOW - h * HOUR, 1_000 - h * 2); // a strong 48 hours, so that RET48 wants to buy
    // The daily rule starts with a holding of its own: nothing could have bought it, because it has no stop.
    const gift = krw(40); cash -= value(gift, krw(1_000)); position[B] += gift; book("DAILY", B, "BUY", gift, value(gift, krw(1_000)), NOW - DAY); memory.set(`DAILY ${B}`, { opened: { openedAtMs: NOW - DAY, stop: null, holdUntilMs: null, exiting: null }, last: NOW - DAY });
    for (let i = 0; i < 90; i += 1) {
      if (script.length === 0) script = random() < 0.3 ? [...SHAPE.map((c) => c / 1000)] : [1 + (random() - 0.5) * 0.01];
      const base = closes[A].base ?? 1000, step = script.shift(); if (script.length === 0) closes[A].base = Math.max(300, Math.min(3000, base * step)); closes[A].push(random() < 0.01 ? null : Math.round(base * step)); closes[B].push(Math.round((closes[B].at(-1) ?? 1_000) * (1 + (random() - 0.5) * 0.02)));
      const nowMs = NOW + (i + 1) * MIN, price = { [A]: closes[A].findLast((c) => c !== null) ?? 1000, [B]: closes[B].at(-1) }, markets = MARKETS.map((m) => facts(m, price[m], nowMs, { positionRaw: position[m], ask: price[m] + 1 }));
      const own = (id, m) => { const s = read(id, m), kept = memory.get(`${id} ${m}`); return { market: m, heldRaw: s.baseQtyRaw, opened: s.baseQtyRaw > 0n ? kept.opened : null, lastEntrySignalAtMs: kept?.last ?? null }; }, o = own("OFT", A), f = memory.get(`OFT ${A}`);
      const invented = (m) => { const list = closes[m].filter((c) => c !== null), c = list.at(-1); return list.length > 3 && c > list.at(-4) ? { action: "BUY", signalAtMs: nowMs, entryFromMs: nowMs, stop: { priceRaw: raw(Math.floor(c * 0.985)), watch: "QUOTE" }, holdUntilMs: nowMs + 9 * MIN } : { action: "HOLD", signalAtMs: nowMs }; };
      const strategies = [
        strategy("OFT", [{ ...o, signal: x.spotSignalOfPaperDecision(surge(barsOf(closes[A]), nowMs, o.heldRaw > 0n ? f.own : null)) }], { maxAnswerAgeMs: 5 * MIN, maxLossRaw: krw(3_000) }),
        strategy("INVENTED", MARKETS.map((m) => ({ ...own("INVENTED", m), signal: random() < 0.05 ? null : invented(m) })), { maxLossRaw: krw(2_000), maxOrderRaw: krw(60_000) }),
        strategy("RET48", MARKETS.map((m) => ({ ...own("RET48", m), signal: rules.ret48Signal(hourly, NOW + HOUR, "Q90") })), { sellsBySignal: false, maxEntryDelayMs: DAY }),
        strategy("DAILY", [{ ...own("DAILY", B), signal: { action: "TARGET", signalAtMs: NOW, targetRaw: i < 30 ? krw(40_000) : i < 60 ? krw(20_000) : 0n } }], { maxAnswerAgeMs: DAY, maxEntryDelayMs: DAY }) ];
      const r = x.planSpotSignals(round(strategies, markets, { nowMs, freeCashRaw: cash, maxExposureRaw: LIMIT.exposure, lossLeftRaw: LIMIT.loss + total(MARKETS.map((m) => value(read("DAILY", m).baseQtyRaw, raw(price[m])))) }));
      r.parts.forEach((p, k) => { const s = r.plan.slices[k], kept = memory.get(`${p.strategyId} ${p.market}`); if (p.exit.action === "EXIT") { kept.opened = { ...kept.opened, exiting: p.exit.reason }; count(`${p.strategyId} ${p.exit.reason}`); assert.ok(s.status === "PLANNED" || s.reason === "OTHER_STRATEGY_FIRST" || s.reason === "BELOW_MINIMUM_TOTAL", JSON.stringify([p, s], (_k, v) => (typeof v === "bigint" ? `${v}` : v))); }
        if (p.strategyId === "RET48" && nowMs >= NOW + HOUR) { assert.equal(p.noEntry, "STOP_MISSING"); count("RET48 no stop"); } if (p.strategyId === "DAILY" || p.strategyId === "RET48") assert.ok(!r.plan.legs.some((leg, n) => leg.strategyIds.includes(p.strategyId) && r.plan.plan.legs[n].side === "BUY")); });
      r.plan.plan.legs.forEach((leg, n) => { if (leg.status !== "ORDER") return; const { market, strategyIds } = r.plan.legs[n], share = pick([1n, 1n, 2n]);
        if (leg.side === "BUY") { const id = strategyIds[0], p = r.parts.find((q) => q.strategyId === id && q.market === market), q = leg.feasible.totalRaw * S / raw(price[market] + 1) / share, gross = value(q, raw(price[market] + 1)), paid = gross + fee(gross); if (q === 0n) return; count(`${id} buy`);
          cash -= paid; position[market] += q; book(id, market, "BUY", q, paid, nowMs); memory.set(`${id} ${market}`, { last: p.entry.signalAtMs, opened: { openedAtMs: nowMs, ...p.entry.opens, exiting: null }, own: { openedAtMs: nowMs, quantity: Number(q) / 1e8, price: price[market] + 1, fees: Number(fee(gross)) / 1e8, support: Number(p.entry.opens.stop.priceRaw) / 1e8 } }); return; }
        const q = leg.feasible.order.quantityRaw / share, gross = value(q, raw(price[market])), got = gross - fee(gross); cash += got; position[market] -= q; if (strategyIds.length > 1) count("sold together");
        for (const s of x.shareSpotSale(q, got, strategyIds.map((strategyId) => ({ strategyId, heldRaw: read(strategyId, market).baseQtyRaw })))) book(s.strategyId, market, "SELL", s.soldRaw, s.receivedRaw, nowMs); });
      const all = IDS.flatMap((id) => MARKETS.map((m) => read(id, m))); for (const m of MARKETS) assert.equal(position[m], total(all.filter((s) => s.symbol === m).map((s) => s.baseQtyRaw))); assert.ok(cash >= 0n);
      assert.equal(cash, start + total(all.map((s) => s.realizedPnlRaw)) - total(all.map((s) => s.quoteCostRaw)), "cash is the start plus every result less what is still paid in");
    }
    for (const id of IDS) for (const m of MARKETS) { const s = read(id, m), t = again(id, m); assert.deepEqual([t.baseQtyRaw, t.quoteCostRaw, t.realizedPnlRaw], [s.baseQtyRaw, s.quoteCostRaw, s.realizedPnlRaw]); } db.close?.();
  }
  for (const k of ["OFT buy", "OFT STRATEGY_EXIT", "INVENTED buy", "INVENTED STOP_REACHED", "INVENTED MAX_HOLD_REACHED", "RET48 no stop", "DAILY STRATEGY_EXIT"]) assert.ok((seen[k] ?? 0) >= 10, `${k} ${JSON.stringify(seen)}`);
  assert.ok(!seen["RET48 buy"] && !seen["DAILY buy"], "a rule without a stop never bought");
});

test("a limit or setting of the round that is broken stops the buys and never a stop that is seen or a certain sale", () => {
  const C = "KRW-CCC", D = "KRW-DDD", at = (action) => ({ action, signalAtMs: NOW }), sellers = strategy("S", [part(at("HOLD"), held({ stop: { priceRaw: krw(1_200), watch: "QUOTE" } })), part(at("SELL"), { ...held(), market: C })]), buyer = strategy("T", [part(buy(), { market: D })]);
  const run = (more) => { const r = x.planSpotSignals(round([sellers, buyer], [facts(A, 1_000, NOW, { positionRaw: krw(50) }), facts(C, 1_000, NOW, { positionRaw: krw(50) }), facts(D, 1_000)], { lossLeftRaw: krw(1_000_000), ...more })); return [r.plan.plan.orders.filter((o) => o.side === "SELL").length, r.plan.plan.orders.length, r.parts[2].noEntry]; };
  assert.deepEqual(run(), [2, 3, null]);
  for (const key of ["maxQuoteAgeMs", "exitLeadMs", "freeCashRaw", "maxExposureRaw", "lossLeftRaw", "maxSlippageBps", "exitSlippageBps", "gapBps", "maxDepthShareBps", "toleranceRaw"]) for (const wrong of [undefined, null, -1, -1n, "1", NaN]) assert.deepEqual(run({ [key]: wrong }), [2, 2, "ROUND_INVALID"], `${key} ${String(wrong)}`);
  assert.deepEqual(run({ exitSlippageBps: 10_000n }), [2, 2, "ROUND_INVALID"]);
});
