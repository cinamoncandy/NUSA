"use strict";
// From the answers of several strategies to the books of each: exit, size, plan, part fills, the existing position ledger, and the next round. Invented
// prices and invented rules only: nothing here says that a strategy earns money.
const test = require("node:test"), assert = require("node:assert/strict");
const x = require("../dist/apps/execution/src/index.js"), contracts = require("../dist/packages/contracts/src/index.js"), storage = require("../dist/packages/storage/src/index.js");
const { mulberry32 } = require("../scripts/lib/preregisteredStudyStats.js");
const S = x.SPOT_SCALE, krw = (n) => BigInt(n) * S, NOW = 1_800_000_000_000, MIN = 60_000, DAY = 86_400_000, MARKETS = ["KRW-AAA", "KRW-BBB"], WALLET = "wallet", FEE = 500n, WORST = 100n, STEP = 10_000n, whole = (q) => q - (q % STEP); // the venue trades whole steps
const fee = (v) => (v * FEE + 999_999n) / 1_000_000n, value = (q, p) => (q * p) / S, total = (list) => list.reduce((a, b) => a + b, 0n), back = (q, p) => value(q, p) - fee(value(q, p)), counted = (stop) => (stop * (10_000n - WORST)) / 10_000n;
const RULES = [{ id: "NEAR", stopPercent: 97, rounds: 12, over: 2 }, { id: "FAR", stopPercent: 92, rounds: 40, over: 4 }, { id: "NO_STOP", stopPercent: null, rounds: 20, over: 2 }], LIMIT = { loss: krw(3_000), account: krw(8_000), holding: krw(150_000), exposure: krw(250_000) };

function books() {
  const db = new storage.SqliteDatabase(), ledger = new storage.SqlitePositionLedgerRepository(db), snapshots = new storage.SqliteStrategyPositionSnapshotRepository(db), service = new storage.StrategyPositionSnapshotService(ledger, snapshots, new storage.SqliteAppliedLedgerMarkerRepository(db), db); let n = 0;
  // A buy is booked with its fee added and a sell with its fee taken off, so that the cost is all that was paid.
  const book = (strategyId, symbol, side, baseQtyRaw, quoteQtyRaw, atMs) => { if (baseQtyRaw === 0n) return; n += 1; const at = new Date(atMs).toISOString(), entry = contracts.makePositionLedgerEntry({ id: `fill-${String(n).padStart(6, "0")}`, walletId: WALLET, strategyId, symbol, side, baseQtyRaw, quoteQtyRaw, ts: at, createdAt: at }); service.appendAndApply(entry); service.appendAndApply(entry); };
  return { db, book, service, read: (strategyId, symbol) => snapshots.get(WALLET, strategyId, symbol) ?? contracts.emptyStrategyPositionSnapshot(WALLET, strategyId, symbol) };
}

test("three invented strategies share one account for 120 runs: every stop goes out, every limit holds, and the books add up", () => {
  const random = mulberry32(20270102), pick = (list) => list[Math.floor(random() * list.length)], seen = {}, count = (k) => { seen[k] = (seen[k] ?? 0) + 1; };
  for (let run = 0; run < 120; run += 1) {
    const { db, book, service, read } = books(), start = krw(400_000), closes = Object.fromEntries(MARKETS.map((m) => [m, [1_000]])), position = Object.fromEntries(MARKETS.map((m) => [m, 0n])), memory = new Map(), late = []; let cash = start;
    for (let round = 0; round < 70; round += 1) {
      const nowMs = NOW + round * MIN, lost = {}, contexts = {}, depth = {};
      for (const m of MARKETS) { closes[m].push(Math.max(200, closes[m].at(-1) + pick([-12, -6, -3, 0, 2, 4, 9, random() < 0.05 ? -90 : 3]))); lost[m] = random() < 0.1;
        contexts[m] = { rules: { market: m, tickBands: [{ minPriceRaw: 0n, tickRaw: S }], quantityStepRaw: STEP, minTotalRaw: krw(5_000), maxTotalRaw: krw(1_000_000), feePpm: FEE, observedAtMs: nowMs }, state: { market: m, warning: false, cautions: [], tradingEndsAtMs: null, observedAtMs: nowMs }, quote: { market: m, bidRaw: krw(closes[m].at(-1)), askRaw: krw(closes[m].at(-1) + 1), observedAtMs: nowMs }, policy: { maxRulesAgeMs: DAY, maxMarketStateAgeMs: DAY, maxQuoteAgeMs: 5_000, blockingCautions: [] }, nowMs };
        const { bidRaw, askRaw } = contexts[m].quote; depth[m] = { market: m, asks: [{ priceRaw: askRaw, quantityRaw: krw(5_000) }], bids: [{ priceRaw: bidRaw, quantityRaw: krw(5_000) }], observedAtMs: nowMs }; }
      const bid = (m) => contexts[m].quote.bidRaw, all = RULES.flatMap((rule) => MARKETS.map((m) => ({ rule, market: m, key: `${rule.id} ${m}`, ...read(rule.id, m) }))), atRisk = (s) => { const r = value(s.baseQtyRaw, bid(s.market)) - back(s.baseQtyRaw, counted(memory.get(s.key).stop)); return r > 0n ? r : 0n; };

      // Each strategy answers for its own part. The stop is chosen once, before the buy, and kept.
      let riskRaw = total(all.filter((s) => s.baseQtyRaw > 0n).map(atRisk)), exposureRaw = total(MARKETS.map((m) => value(position[m], bid(m)))), cashRaw = cash; const sizes = new Map();
      const slices = all.map((s) => {
        const c = closes[s.market], { rule } = s, kept = s.baseQtyRaw > 0n ? memory.get(s.key) : undefined; if (kept === undefined) memory.delete(s.key);
        const exit = x.decideSpotExit({ market: s.market, heldRaw: s.baseQtyRaw, openedAtMs: kept?.openedAtMs ?? nowMs, stopPriceRaw: kept?.stop ?? null, holdUntilMs: kept?.until ?? null, strategyExit: lost[s.market] ? null : false, tradingEndsAtMs: null, exitLeadMs: 0, exiting: kept?.exiting ?? null }, lost[s.market] ? null : contexts[s.market].quote, { nowMs, maxQuoteAgeMs: 5_000 });
        if (exit.action === "EXIT") kept.exiting = exit.reason; const stop = kept?.stop ?? (rule.stopPercent === null ? null : krw(Math.floor((c.at(-1) * rule.stopPercent) / 100))), until = kept?.until ?? nowMs + rule.rounds * MIN;
        const slice = { strategyId: rule.id, market: s.market, heldRaw: s.baseQtyRaw, exit, targetRaw: null, stopPriceRaw: stop, latestExitAtMs: until }; if (exit.action !== "FLAT" || lost[s.market] || c.length <= rule.over || c.at(-1) <= c.at(-1 - rule.over)) return slice;
        if (stop === null) return { ...slice, targetRaw: krw(50_000) }; // it wants to buy, and never may
        if (random() < 0.02) return { ...slice, targetRaw: pick([NaN, "100000", -1n]) };
        // What the other parts hold and may lose, and what was sized before in this round, is taken off every limit.
        const left = (limit, used) => (limit > used ? limit - used : 0n), others = value(position[s.market], bid(s.market)), limits = { freeCashRaw: cashRaw, maxOrderRaw: krw(120_000), maxPositionRaw: left(LIMIT.holding, others), exposureLeftRaw: left(LIMIT.exposure, exposureRaw), maxLossRaw: LIMIT.loss, lossLeftRaw: left(LIMIT.account, riskRaw) };
        const sized = x.sizeSpotEntry({ market: s.market, stopPriceRaw: stop, latestExitAtMs: until, maxSlippageBps: 0n, exitSlippageBps: WORST, gapBps: 1_000n, maxDepthShareBps: 5_000n, heldRaw: 0n, heldCostRaw: 0n, limits }, contexts[s.market], depth[s.market]);
        if (sized.status === "BLOCKED") { count(`${sized.reason} ${sized.limit}`); return slice; } riskRaw += sized.lossAtStopRaw; exposureRaw += sized.budgetRaw; cashRaw -= sized.budgetRaw; sizes.set(s.key, sized); return { ...slice, targetRaw: sized.targetRaw };
      });
      const plan = x.planSpotStrategies({ nowMs, slices, markets: MARKETS.map((m) => ({ market: m, positionRaw: position[m], orderInFlight: late.some((l) => l.market === m), maxHoldingRaw: LIMIT.holding, context: lost[m] ? null : contexts[m] })), freeCashRaw: cash, toleranceRaw: krw(1_000), maxSlippageBps: 0n, maxOrders: 4 });

      slices.forEach((s, i) => { const o = plan.slices[i], own = `${o.status} ${o.reason ?? ""}`.trim(); if (s.exit.action === "EXIT") { count(`exit ${s.exit.reason}`); if (o.status === "PLANNED") assert.equal(plan.plan.legs[o.leg].status, "ORDER"); else assert.ok([late.some((l) => l.market === s.market) ? "WAITING ORDER_IN_FLIGHT" : "", "BLOCKED MARKET_FACTS_MISSING", "BLOCKED BELOW_MINIMUM_TOTAL"].includes(own), own); }
        if (s.strategyId === "NO_STOP") { assert.equal(s.heldRaw, 0n); assert.notEqual(o.status, "PLANNED"); count(own); } else if (s.targetRaw !== null && (typeof s.targetRaw !== "bigint" || s.targetRaw < 0n)) { if (own !== "WAITING ORDER_IN_FLIGHT") { assert.equal(own, "BLOCKED INVALID_INPUT"); count("nonsense"); } } });
      while (late.length > 0) late.shift().write();
      const before = total(all.filter((s) => s.baseQtyRaw > 0n).map(atRisk)); let added = 0n;
      plan.plan.legs.forEach((leg, i) => { if (leg.status !== "ORDER") return; const { market, strategyIds } = plan.legs[i], price = leg.side === "BUY" ? contexts[market].quote.askRaw : bid(market);
        if (leg.side === "BUY") { assert.equal(strategyIds.length, 1); const key = `${strategyIds[0]} ${market}`, sized = sizes.get(key); assert.deepEqual(leg.feasible, sized.feasible, "what was sized is what is ordered"); const amount = leg.feasible.totalRaw / pick([1n, 1n, 2n]), q = whole((amount * S) / price), paid = amount + fee(amount), slice = slices.find((s) => `${s.strategyId} ${s.market}` === key);
          cash -= paid; position[market] += q; memory.set(key, { stop: slice.stopPriceRaw, until: slice.latestExitAtMs, openedAtMs: nowMs, exiting: null, gapped: false, parts: 0, realized: read(strategyIds[0], market).realizedPnlRaw }); book(strategyIds[0], market, "BUY", q, paid, nowMs); added += paid - back(q, counted(slice.stopPriceRaw)); count("buy"); return; }
        const q = whole(leg.feasible.order.quantityRaw / pick([1n, 1n, 1n, 2n])), got = back(q, price), shares = x.shareSpotSale(q, got, strategyIds.map((strategyId) => ({ strategyId, heldRaw: read(strategyId, market).baseQtyRaw }))); position[market] -= q; cash += got; assert.equal(total(shares.map((s) => s.receivedRaw)), got); if (strategyIds.length > 1) count("shared sale");
        const write = () => { for (const s of shares) { if (s.soldRaw === 0n) continue; const kept = memory.get(`${s.strategyId} ${market}`); kept.parts += 1; if (price < counted(kept.stop)) kept.gapped = true; book(s.strategyId, market, "SELL", s.soldRaw, s.receivedRaw, nowMs); const after = read(s.strategyId, market); if (after.baseQtyRaw > 0n) continue; const lossRaw = kept.realized - after.realizedPnlRaw; count(kept.gapped ? "closed after a gap" : "closed"); if (!kept.gapped) assert.ok(lossRaw <= LIMIT.loss + BigInt(kept.parts) * 2n, `lost ${lossRaw}`); } };
        if (random() < 0.15) { late.push({ market, write }); count("booked late"); } else write(); });
      if (added > 0n) assert.ok(before + added <= LIMIT.account, "all stops together cost no more than the account may lose");
      if (added > 0n) { assert.ok(total(MARKETS.map((m) => value(position[m], bid(m)))) <= LIMIT.exposure); for (const m of MARKETS) assert.ok(value(position[m], bid(m)) <= LIMIT.holding || plan.plan.orders.every((o) => o.market !== m || o.side === "SELL")); }
      const now = RULES.flatMap((r) => MARKETS.map((m) => read(r.id, m))); assert.ok(cash >= 0n);
      if (late.length === 0) { for (const m of MARKETS) assert.equal(position[m], total(now.filter((s) => s.symbol === m).map((s) => s.baseQtyRaw))); assert.equal(cash, start + total(now.map((s) => s.realizedPnlRaw)) - total(now.map((s) => s.quoteCostRaw)), "every KRW is in the books of one strategy"); }
    }
    for (const r of RULES) for (const m of MARKETS) { const s = read(r.id, m); if (s.baseQtyRaw > 0n) count("still held"); const again = service.rebuildFromLedger(WALLET, r.id, m); assert.deepEqual([again.baseQtyRaw, again.quoteCostRaw, again.realizedPnlRaw], [s.baseQtyRaw, s.quoteCostRaw, s.realizedPnlRaw], "the books can be made again from the fills"); } db.close();
  }
  assert.equal(seen.buy, seen.closed + seen["closed after a gap"] + seen["still held"], "no position is lost on the way");
  for (const k of ["buy", "closed", "closed after a gap", "shared sale", "booked late", "nonsense", "exit STOP_REACHED", "exit MAX_HOLD_REACHED", "BLOCKED STOP_MISSING", "NO_ROOM LOSS_LEFT"]) assert.ok((seen[k] ?? 0) >= 10, `${k} ${seen[k]} of ${JSON.stringify(seen)}`);
});

test("why the fee belongs in the cost: left out, the size allows more loss than stated", () => {
  const stop = krw(900), held = krw(100), context = { rules: { market: "KRW-AAA", tickBands: [{ minPriceRaw: 0n, tickRaw: S }], quantityStepRaw: 1n, minTotalRaw: krw(5_000), maxTotalRaw: krw(1_000_000), feePpm: FEE, observedAtMs: NOW }, state: { market: "KRW-AAA", warning: false, cautions: [], tradingEndsAtMs: null, observedAtMs: NOW }, quote: { market: "KRW-AAA", bidRaw: krw(1_000), askRaw: krw(1_001), observedAtMs: NOW }, policy: { maxRulesAgeMs: DAY, maxMarketStateAgeMs: DAY, maxQuoteAgeMs: 5_000, blockingCautions: [] }, nowMs: NOW };
  const size = (heldCostRaw) => x.sizeSpotEntry({ market: "KRW-AAA", stopPriceRaw: stop, latestExitAtMs: NOW + DAY, maxSlippageBps: 0n, exitSlippageBps: 0n, gapBps: 0n, maxDepthShareBps: 10_000n, heldRaw: held, heldCostRaw, limits: { freeCashRaw: krw(900_000), maxOrderRaw: krw(900_000), maxPositionRaw: krw(900_000), exposureLeftRaw: krw(900_000), maxLossRaw: krw(20_000), lossLeftRaw: krw(900_000) } }, context, { market: "KRW-AAA", asks: [{ priceRaw: krw(1_001), quantityRaw: krw(9_000) }], bids: [{ priceRaw: krw(1_000), quantityRaw: krw(9_000) }], observedAtMs: NOW });
  const gross = krw(100_000), right = size(gross + fee(gross)), wrong = size(gross); assert.ok(right.lossAtStopRaw <= krw(20_000)); assert.ok(wrong.budgetRaw > right.budgetRaw); assert.ok(wrong.lossAtStopRaw + fee(gross) > krw(20_000));
});
