"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { ShadowLedgerChain, verifyShadowLedger, shadowReturns } = require("../dist/packages/contracts/src/shadowLedger.js");
const T = 1_800_000_000_000, MIN = 60_000, sha = (c) => c.repeat(64), commit = "c".repeat(40), policy = { maximumDecisionDelayMs: 5 * MIN, maximumOutcomeDelayMs: 0 };
const costModel = { version: "cost-v1", feeRatePerSide: 0.0005, slippageRatePerSide: 0.0005, spreadRate: 0.001, evidence: "CONSERVATIVE_MODEL" };
const decision = (o = {}) => ({ candidateId: "cand-1", hypothesisSha256: sha("a"), market: "KRW-BTC", side: "BUY", reason: "RULE_MET", decisionAtMs: T, inputsAsOfMs: T - 1, inputSha256: sha("b"), regime: "UNKNOWN", probability: null,
  sizeBasis: { kind: "UNIT_NOTIONAL", value: 1 }, outcomeDefinitionId: "hold-24h", outcomeDueAtMs: T + 1500 * MIN, costModel, gapFlags: [], sourceCommitSha: commit, runId: "run-1", ...o });
const outcome = (decisionRowId, result = {}, o = {}) => ({ decisionRowId, inputSha256: sha("d"), gapFlags: [], sourceCommitSha: commit, runId: "run-2", result: { status: "LABELLED", entryPrice: 100, entryAtMs: T + MIN, exitPrice: 103, exitAtMs: T + 1440 * MIN, exitRule: "TIME", ...result }, ...o });
const code = (c) => (error) => error.name === "ShadowLedgerError" && error.code === c;
function ledger() {
  const chain = new ShadowLedgerChain(policy), a = chain.sealDecision(decision(), T + 1), none = chain.sealDecision(decision({ side: "NONE", reason: "RULE_NOT_MET", decisionAtMs: T + MIN, inputsAsOfMs: T + MIN }), T + MIN), out = chain.sealOutcome(outcome(a.rowId), T + 1441 * MIN);
  return { chain, a, none, out, rows: [a, none, out] };
}

test("a ledger of decisions and outcomes verifies from its first row, also after a trip through JSON", () => {
  const { rows, out } = ledger();
  verifyShadowLedger(rows, policy); verifyShadowLedger(JSON.parse(JSON.stringify(rows)), policy); assert.ok(Object.isFrozen(out.content.result));
  assert.ok(Math.abs(out.content.grossReturn - 0.03) < 1e-12);
  // Each side pays 0.05 + 0.05 percent and half of the 0.1 percent spread.
  assert.ok(Math.abs(out.content.netReturn - ((103 * 0.9985) / (100 * 1.0015) - 1)) < 1e-15);
});

test("a changed, removed, reordered or inserted row is found", () => {
  const { rows } = ledger(), copy = () => JSON.parse(JSON.stringify(rows));
  const price = copy(); price[2].content.result.exitPrice = 110; assert.throws(() => verifyShadowLedger(price, policy), code("ROW_CHANGED"));
  const late = copy(); late[2].writtenAtMs += 1; assert.throws(() => verifyShadowLedger(late, policy), code("ROW_CHANGED"), "even the writing time of the last row");
  const mine = decision(), kept = new ShadowLedgerChain(policy).sealDecision(mine, T); mine.costModel = { ...costModel, version: "changed" }; assert.equal(kept.content.costModel.version, "cost-v1");
  const side = copy(); side[0].content.side = "NONE"; assert.throws(() => verifyShadowLedger(side, policy), code("ROW_CHANGED"));
  assert.throws(() => verifyShadowLedger([rows[0], rows[2]], policy), code("SEQUENCE")); assert.throws(() => verifyShadowLedger([rows[1], rows[0]], policy), code("SEQUENCE"));
  const renumbered = copy().slice(1).map((r, i) => ({ ...r, sequence: i })); assert.throws(() => verifyShadowLedger(renumbered, policy), code("CHAIN_BROKEN"));
  const { chain } = ledger(), noted = chain.headSha256(); assert.equal(noted, rows[2].rowSha256); verifyShadowLedger(rows, policy, noted); verifyShadowLedger(rows, policy, rows[1].rowSha256);
  assert.throws(() => verifyShadowLedger(rows.slice(0, 2), policy, noted), code("NOTED_HEAD_MISSING"), "cutting the end off needs a head noted elsewhere to show");
  const live = copy(); live[0].liveAuthority = "BOUNDED_LIVE"; assert.throws(() => verifyShadowLedger(live, policy), code("AUTHORITY"));
});

test("a loser cannot be dropped without notice: an outcome that is due and missing is listed", () => {
  const { chain, none } = ledger(), at = (ms) => chain.summary(ms);
  assert.deepEqual(at(T + 1450 * MIN), { decisions: 2, buys: 1, labelled: 1, voided: 0, open: 1, overdue: [], late: [] });
  assert.deepEqual(at(T + 1501 * MIN).overdue, [none.rowId]);
  chain.sealOutcome(outcome(none.rowId, {}, { result: { status: "VOID", voidReason: "NO_EXIT_PRICE" } }), T + 1502 * MIN);
  assert.deepEqual({ ...at(T + 1503 * MIN) }, { decisions: 2, buys: 1, labelled: 1, voided: 1, open: 0, overdue: [], late: [none.rowId] }, "filling it in later does not hide that it was missing");
  const slow = { ...policy, maximumOutcomeDelayMs: 10 * MIN }, again = new ShadowLedgerChain(slow), d = again.sealDecision(decision(), T);
  assert.deepEqual(again.summary(T + 1510 * MIN).overdue, []); assert.deepEqual(again.summary(T + 1510 * MIN + 1).overdue, [d.rowId]);
  again.sealOutcome(outcome(d.rowId), T + 1510 * MIN); assert.deepEqual(again.summary(T + 1510 * MIN).late, [], "inside the allowed delay");
  for (const bad of [NaN, -1, 1.5, T]) assert.throws(() => again.summary(bad), code("SUMMARY_TIME"));
});

test("the future and the past cannot be written in", () => {
  const chain = new ShadowLedgerChain(policy);
  assert.throws(() => chain.sealDecision(decision({ inputsAsOfMs: T + 1 }), T + 1), code("LOOKAHEAD"));
  assert.throws(() => chain.sealDecision(decision(), T + 5 * MIN + 1), code("BACKFILLED_DECISION")); assert.throws(() => chain.sealDecision(decision(), T - 1), code("WRITTEN_AT"));
  const d = chain.sealDecision(decision(), T + 5 * MIN), last = new ShadowLedgerChain(policy); last.sealOutcome(outcome(last.sealDecision(decision(), T).rowId, { exitAtMs: T + 1500 * MIN }), T + 1500 * MIN);
  for (const [result, writtenAt, expected] of [
    [{ entryAtMs: T }, T + 1441 * MIN, "ENTRY_NOT_AFTER_DECISION"], [{ exitAtMs: T + MIN }, T + 1441 * MIN, "EXIT_NOT_AFTER_ENTRY"],
    [{ exitAtMs: T + 1501 * MIN }, T + 1600 * MIN, "EXIT_AFTER_DUE"], [{}, T + 1439 * MIN, "WRITTEN_AT"], [{ exitPrice: 0 }, T + 1441 * MIN, "OUTCOME_PRICE"],
  ]) assert.throws(() => chain.sealOutcome(outcome(d.rowId, result), writtenAt), code(expected), expected);
  assert.throws(() => chain.sealDecision(decision({ decisionAtMs: T + 1, inputsAsOfMs: T + 1 }), T + 2), code("WRITTEN_AT"), "an earlier writing time than the last row");
});

test("one decision has one outcome, a sell has none, and a refused row changes nothing", () => {
  const { chain, a } = ledger(), before = chain.summary(T + 1441 * MIN);
  assert.throws(() => chain.sealOutcome(outcome(a.rowId), T + 1500 * MIN), code("DUPLICATE_OUTCOME")); assert.throws(() => chain.sealOutcome(outcome(sha("f")), T + 1500 * MIN), code("DECISION_UNKNOWN"));
  const later = { decisionAtMs: T + 1500 * MIN, inputsAsOfMs: T + 1500 * MIN, outcomeDueAtMs: T + 3000 * MIN };
  assert.deepEqual(chain.summary(T + 1441 * MIN), before);
  const s = chain.sealDecision(decision({ side: "SELL", ...later }), T + 1500 * MIN);
  assert.throws(() => chain.sealOutcome(outcome(s.rowId, { entryAtMs: T + 1501 * MIN, exitAtMs: T + 1502 * MIN }), T + 1503 * MIN), code("SELL_HAS_NO_OUTCOME"));
  assert.throws(() => chain.sealDecision(decision({ side: "SELL", ...later }), T + 1500 * MIN), code("DUPLICATE_DECISION"));
});

test("returns cannot be supplied, and no order, account or exchange identifier can ride along", () => {
  const chain = new ShadowLedgerChain(policy), d = chain.sealDecision(decision(), T);
  assert.throws(() => chain.sealOutcome({ ...outcome(d.rowId), netReturn: 0.5 }, T + 1441 * MIN), code("SHAPE"));
  for (const extra of [{ orderId: "1" }, { accountId: "1" }]) assert.throws(() => new ShadowLedgerChain(policy).sealDecision({ ...decision(), ...extra }, T), code("SHAPE"));
  for (const [change, expected] of [[{ probability: 1.1 }, "PROBABILITY"], [{ probability: NaN }, "PROBABILITY"], [{ gapFlags: ["OTHER"] }, "GAP_FLAGS"], [{ hypothesisSha256: "x" }, "HASH"], [{ costModel: { ...costModel, spreadRate: -1 } }, "COST_MODEL"], [{ market: "BTC" }, "MARKET_OR_SIDE"], [{ outcomeDueAtMs: T }, "TIME"]])
    assert.throws(() => new ShadowLedgerChain(policy).sealDecision(decision(change), T), code(expected), expected);
  for (const bad of [{ ...policy, maximumDecisionDelayMs: 0 }, { ...policy, maximumOutcomeDelayMs: -1 }, { maximumDecisionDelayMs: 1 }]) assert.throws(() => new ShadowLedgerChain(bad), code("POLICY"));
  // Hostile objects: the policy is read once, and what cannot be read has a named error.
  let reads = 0; const turning = { maximumOutcomeDelayMs: 1, get maximumDecisionDelayMs() { reads += 1; return reads > 1 ? Infinity : 300_000; } }, late = new ShadowLedgerChain(turning); assert.equal(reads, 1); assert.throws(() => late.sealDecision(decision(), T + 1_000 * MIN), code("BACKFILLED_DECISION"));
  const gone = () => { const p = Proxy.revocable([], {}); p.revoke(); return p.proxy; }, broken = [1]; broken[Symbol.iterator] = () => { throw new TypeError("x"); };
  assert.throws(() => new ShadowLedgerChain(gone()), code("SHAPE")); assert.throws(() => new ShadowLedgerChain({ get maximumDecisionDelayMs() { throw new TypeError("x"); } }), code("SHAPE")); for (const rows of [gone(), broken, null, {}, [null], [gone()]]) assert.throws(() => verifyShadowLedger(rows, policy), code("SHAPE"));
  let deep = []; for (let i = 0; i < 40; i += 1) deep = [deep, deep]; assert.throws(() => new ShadowLedgerChain(policy).sealDecision({ ...decision(), gapFlags: deep }, T), code("SHAPE"));
  assert.throws(() => new ShadowLedgerChain(policy).sealDecision(decision({ outcomeDueAtMs: T + MIN }), T + MIN), code("WRITTEN_AFTER_DUE"));
});

test("costs only ever lower the return", () => {
  for (const [a, b] of [[100, 90], [100, 100], [100, 140]]) { const r = shadowReturns(a, b, costModel); assert.ok(r.net < r.gross); }
  const free = shadowReturns(100, 110, { ...costModel, feeRatePerSide: 0, slippageRatePerSide: 0, spreadRate: 0 }); assert.equal(free.net, free.gross);
});

const check = (decisionRowId, o = {}) => ({ decisionRowId, checkedAtMs: T + 1, status: "ORDER_POSSIBLE", side: "BUY", reason: null, inputSha256: sha("e"), sourceCommitSha: commit, runId: "run-1", ...o });

test("an order check says what became of a signal on the order side, and changes no return", () => {
  const plain = ledger(), chain = new ShadowLedgerChain(policy), a = chain.sealDecision(decision(), T + 1), c = chain.sealOrderCheck(check(a.rowId, { status: "BLOCKED", reason: "QUOTE_STALE" }), T + 2), out = chain.sealOutcome(outcome(a.rowId), T + 1441 * MIN);
  assert.equal(a.rowId, plain.a.rowId); assert.deepEqual(out.content, plain.out.content); assert.deepEqual(chain.summary(T + 1441 * MIN), { decisions: 1, buys: 1, labelled: 1, voided: 0, open: 0, overdue: [], late: [] });
  assert.deepEqual(chain.buyChecks(), { possible: 0, onTarget: 0, waiting: 0, blocked: 1, sellInstead: 0, unchecked: [] }); assert.deepEqual(plain.chain.buyChecks().unchecked, [plain.a.rowId], "a buy nobody checked is named");
  assert.deepEqual(verifyShadowLedger(JSON.parse(JSON.stringify([a, c, out])), policy).buyChecks(), chain.buyChecks());
  const changed = JSON.parse(JSON.stringify([a, c, out])); changed[1].content.status = "ORDER_POSSIBLE"; changed[1].content.reason = null; assert.throws(() => verifyShadowLedger(changed, policy), code("ROW_CHANGED"));
});

test("every answer is counted once, in its own place", () => {
  const chain = new ShadowLedgerChain(policy), answers = [{}, { status: "ON_TARGET", side: null }, { status: "WAITING", reason: "FREE_CASH" }, { status: "BLOCKED", reason: "INVALID_INPUT" }, { status: "BLOCKED", side: null, reason: "MARKET_FACTS_MISSING" }, { side: "SELL" }, { status: "BLOCKED", side: "SELL", reason: "QUOTE_STALE" }, null];
  const rows = answers.map((_, i) => chain.sealDecision(decision({ market: `KRW-M${i}` }), T)), none = chain.sealDecision(decision({ side: "NONE" }), T);
  answers.forEach((o, i) => { if (o !== null) chain.sealOrderCheck(check(rows[i].rowId, { checkedAtMs: T, ...o }), T); }); chain.sealOrderCheck(check(none.rowId, { checkedAtMs: T, side: "SELL" }), T);
  assert.deepEqual(chain.buyChecks(), { possible: 1, onTarget: 1, waiting: 1, blocked: 2, sellInstead: 2, unchecked: [rows[7].rowId] });
});

test("an order check cannot be written late, twice, after the result, for an unknown decision or with a made up answer", () => {
  const fresh = () => { const chain = new ShadowLedgerChain(policy); return { chain, a: chain.sealDecision(decision(), T) }; };
  for (const [o, at, expected] of [[{ checkedAtMs: T + 5 * MIN + 1 }, T + 5 * MIN + 1, "BACKFILLED_ORDER_CHECK"], [{ checkedAtMs: T - 1 }, T, "WRITTEN_AT"], [{ checkedAtMs: T + 2 }, T + 1, "WRITTEN_AT"], [{ decisionRowId: sha("f") }, T + 1, "DECISION_UNKNOWN"],
    [{ status: "FILLED" }, T + 1, "ORDER_CHECK_STATUS"], [{ status: "BLOCKED" }, T + 1, "ORDER_CHECK_REASON"], [{ status: "WAITING", reason: "no cash" }, T + 1, "ORDER_CHECK_REASON"], [{ reason: "FREE_CASH" }, T + 1, "ORDER_CHECK_REASON"],
    [{ side: null }, T + 1, "ORDER_CHECK_SIDE"], [{ status: "ON_TARGET" }, T + 1, "ORDER_CHECK_SIDE"], [{ status: "WAITING", reason: "FREE_CASH", side: null }, T + 1, "ORDER_CHECK_SIDE"], [{ side: "NONE" }, T + 1, "ORDER_CHECK_SIDE"], [{ status: "BLOCKED", reason: "QUOTE_STALE", side: "NONE" }, T + 1, "ORDER_CHECK_SIDE"], [{ runId: "" }, T + 1, "HASH"], [{ checkedAtMs: T + 0.5 }, T + 1, "TIME"], [{ orderId: "1" }, T + 1, "SHAPE"], [{ inputSha256: [sha("e")] }, T + 1, "HASH"]]) {
    const { chain, a } = fresh(), before = chain.headSha256(); assert.throws(() => chain.sealOrderCheck(check(a.rowId, o), at), code(expected), JSON.stringify(o)); assert.equal(chain.headSha256(), before); assert.equal(chain.buyChecks().unchecked.length, 1);
  }
  const { chain, a } = fresh(); chain.sealOrderCheck(check(a.rowId), T + 5 * MIN); assert.throws(() => chain.sealOrderCheck(check(a.rowId), T + 5 * MIN), code("DUPLICATE_ORDER_CHECK"));
  const late = fresh(); late.chain.sealOutcome(outcome(late.a.rowId, {}, { result: { status: "VOID", voidReason: "NO_ENTRY_PRICE" } }), T + 1); assert.throws(() => late.chain.sealOrderCheck(check(late.a.rowId), T + 2), code("ORDER_CHECK_AFTER_OUTCOME"));
});

/** A row whose hashes are right for content nobody checked: what a faulty or dishonest writer could store. */
const { createHash } = require("node:crypto"), { canonicalResearchJson } = require("../dist/packages/contracts/src/researchRuntime.js"), digest = (v) => createHash("sha256").update(canonicalResearchJson(v), "utf8").digest("hex");
function forge(row, change, rowId) { const { rowSha256, ...rest } = JSON.parse(JSON.stringify(row)), content = change(rest.content), made = { ...rest, content, rowId: rowId ?? digest({ kind: rest.kind, content }) }; return { ...made, rowSha256: digest(made) }; }

test("a stored row with correct hashes is still judged by its content", () => {
  const { a, none, out } = ledger(), decided = (o) => () => verifyShadowLedger([forge(a, (c) => ({ ...c, ...o }))], policy), resulted = (o) => () => verifyShadowLedger([a, none, forge(out, (c) => ({ ...c, ...o }))], policy);
  decided({})(); resulted({})();
  for (const o of [{ netReturn: 0.5 }, { grossReturn: 0.5 }, { netReturn: null }]) assert.throws(resulted(o), code("RETURN_MISMATCH")); assert.throws(resulted({ orderId: "1" }), code("SHAPE")); assert.throws(() => verifyShadowLedger([a, none, forge(out, () => null)], policy), code("SHAPE"));
  for (const voidReason of ["LOST_MONEY", null, ["DATA_GAP"]]) assert.throws(resulted({ result: { status: "VOID", voidReason }, grossReturn: null, netReturn: null }), code("VOID_REASON")); resulted({ result: { status: "VOID", voidReason: "DATA_GAP" }, grossReturn: null, netReturn: null })();
  assert.throws(() => verifyShadowLedger([forge(a, (c) => c, sha("f"))], policy), code("ROW_CHANGED"), "a row id that is not the hash of the content");
  for (const key of ["hypothesisSha256", "inputSha256", "sourceCommitSha"]) assert.throws(decided({ [key]: [decision()[key]] }), code("HASH"), `${key} in a list`); assert.throws(decided({ market: ["KRW-BTC"] }), code("MARKET_OR_SIDE"));
  for (const key of ["inputSha256", "sourceCommitSha"]) assert.throws(resulted({ [key]: [outcome("x")[key]] }), code("HASH"), `${key} in a list`);
  for (const key of ["candidateId", "reason", "regime", "outcomeDefinitionId", "runId"]) for (const bad of ["", " ", "x".repeat(257), 1]) assert.throws(decided({ [key]: bad }), code("TEXT"), key);
});

test("a summary is asked for at a real time", () => {
  const { chain } = ledger(); for (const at of [T + 2000 * MIN + 0.5, Infinity, NaN, null, undefined, T]) assert.throws(() => chain.summary(at), code("SUMMARY_TIME"), String(at));
});

test("costs are bounded one by one and together", () => {
  const cost = (o) => () => new ShadowLedgerChain(policy).sealDecision(decision({ costModel: { ...costModel, ...o } }), T);
  for (const key of ["feeRatePerSide", "slippageRatePerSide", "spreadRate"]) { cost({ [key]: 0.49 })(); for (const bad of [0.5, 1, -0.1, NaN]) assert.throws(cost({ [key]: bad }), code("COST_MODEL"), `${key} ${bad}`); }
  assert.throws(cost({ feeRatePerSide: 0.4, slippageRatePerSide: 0.4, spreadRate: 0.49 }), code("COST_MODEL"), "a loss of more than everything");
});

test("a decision recorded when its result could already be known gets no result", () => {
  const chain = new ShadowLedgerChain(policy), d = chain.sealDecision(decision(), T + 4 * MIN), result = (exitAtMs) => () => chain.sealOutcome(outcome(d.rowId, { entryAtMs: T + 1, exitAtMs }), T + 1441 * MIN);
  for (const exitAtMs of [T + 2 * MIN, T + 4 * MIN]) assert.throws(result(exitAtMs), code("DECISION_WRITTEN_AFTER_EXIT"));
  const seen = chain.summary(T + 9000 * MIN); assert.deepEqual([seen.labelled, seen.voided, seen.overdue], [0, 0, [d.rowId]], "it stays listed, because it is missing from the returns"); result(T + 4 * MIN + 1)();
});

test("a caller that changes its rows after they were accepted changes nothing in the ledger", () => {
  const rows = JSON.parse(JSON.stringify(ledger().rows)), chain = verifyShadowLedger(rows, policy), before = [chain.headSha256(), chain.summary(T + 1441 * MIN)];
  rows[0].content.side = "NONE"; rows[1].content.outcomeDueAtMs = T; rows[2].content.result.status = "VOID"; rows[2].rowSha256 = sha("0"); assert.deepEqual([chain.headSha256(), chain.summary(T + 1441 * MIN)], before);
});

test("a wrong value anywhere is a named refusal, and a list holding one matching text is not that text", () => {
  const WRONG = [undefined, null, true, 0, -1, 1.5, NaN, "", "x", 0n, [], {}, [null], [, 1], [,], () => 1, Symbol("s"), new Uint8Array(3), new Number(5), new Map()]; let refused = 0;
  function* spoiled(value, rebuild = (v) => v) {
    for (const wrong of WRONG) yield rebuild(wrong);
    if (Array.isArray(value)) for (let i = 0; i < value.length; i += 1) yield* spoiled(value[i], (v) => rebuild(value.with(i, v)));
    else if (value !== null && typeof value === "object") for (const key of Object.keys(value)) yield* spoiled(value[key], (v) => rebuild({ ...value, [key]: v }));
  }
  const start = () => { const chain = new ShadowLedgerChain(policy); return [chain, chain.sealDecision(decision(), T)]; }, [whole, a] = start(), rows = JSON.parse(JSON.stringify([a, whole.sealOrderCheck(check(a.rowId), T + 1), whole.sealOutcome(outcome(a.rowId), T + 1441 * MIN)]));
  const attempt = (f) => { try { f(); } catch (error) { assert.equal(error.name, "ShadowLedgerError", error.stack); refused += 1; } };
  for (const bad of spoiled(policy)) attempt(() => new ShadowLedgerChain(bad)); for (const bad of spoiled(decision({ gapFlags: ["STALE_QUOTE"] }))) attempt(() => new ShadowLedgerChain(policy).sealDecision(bad, T));
  for (const bad of WRONG) attempt(() => new ShadowLedgerChain(policy).sealDecision(decision(), bad));
  for (const bad of spoiled(check(a.rowId))) attempt(() => start()[0].sealOrderCheck(bad, T + 1)); for (const bad of spoiled(outcome(a.rowId))) attempt(() => start()[0].sealOutcome(bad, T + 1441 * MIN));
  for (const bad of spoiled(rows)) attempt(() => verifyShadowLedger(bad, policy)); assert.ok(refused > 2_000, String(refused));
  for (const [key, expected] of [["hypothesisSha256", "HASH"], ["inputSha256", "HASH"], ["sourceCommitSha", "HASH"], ["market", "MARKET_OR_SIDE"]]) assert.throws(() => new ShadowLedgerChain(policy).sealDecision(decision({ [key]: [decision()[key]] }), T), code(expected), key);
  for (const gapFlags of [[,], [, "STALE_QUOTE"]]) assert.throws(() => new ShadowLedgerChain(policy).sealDecision(decision({ gapFlags }), T), code("GAP_FLAGS"));
  attempt(() => start()[0].sealOutcome(outcome(a.rowId, { entryPrice: 5e-324, exitPrice: 1e308 }), T + 1441 * MIN));
  for (const bad of spoiled([100, 110, costModel])) attempt(() => { const r = shadowReturns(...(Array.isArray(bad) ? bad : [bad])); assert.ok(Number.isFinite(r.gross) && r.net <= r.gross && r.net > -1); });
  for (const [bad, c] of [[[100, 110, null], "SHAPE"], [[100n, 110, costModel], "OUTCOME_PRICE"], [[0, 110, costModel], "OUTCOME_PRICE"], [[5e-324, 1e308, costModel], "OUTCOME_PRICE"], [[100, 110, { ...costModel, feeRatePerSide: 5 }], "COST_MODEL"]]) assert.throws(() => shadowReturns(...bad), code(c));
  for (const at of [new Uint8Array(3), Buffer.from("x")]) { assert.throws(() => new ShadowLedgerChain(policy).sealDecision(decision(), at), code("WRITTEN_AT")); assert.throws(() => start()[0].sealOutcome(outcome(a.rowId), at), code("WRITTEN_AT")); assert.throws(() => start()[0].sealOrderCheck(check(a.rowId), at), code("WRITTEN_AT")); }
});

test("a value that reads differently the second time is judged and kept as it was first read", () => {
  const { rows } = ledger(), base = JSON.parse(JSON.stringify(rows)), turning = (object, key, first, then) => { let reads = 0; return Object.defineProperty({ ...object }, key, { enumerable: true, get: () => (reads++ === 0 ? first : then) }); };
  const chain = new ShadowLedgerChain(policy); chain.accept({ ...base[0], content: turning(base[0].content, "side", "BUY", "SELL") }); assert.equal(chain.summary(T + MIN).buys, 1); chain.accept(base[1]);
  chain.accept({ ...base[2], content: { ...base[2].content, result: turning(base[2].content.result, "exitPrice", 103, 200) } }); assert.equal(chain.headSha256(), rows[2].rowSha256);
  const sealed = new ShadowLedgerChain(policy).sealDecision(turning(decision(), "market", "KRW-BTC", "KRW-ETH"), T); assert.equal(sealed.content.market, "KRW-BTC");
  assert.throws(() => chain.accept({ ...base[0], get content() { throw new Error("own"); } }), code("SHAPE"));
  for (const kind of ["NOTIONAL_KRW", "FRACTION_OF_EQUITY"]) new ShadowLedgerChain(policy).sealDecision(decision({ sizeBasis: { kind, value: 1 }, costModel: { ...costModel, evidence: "OBSERVED" } }), T);
  for (const exitRule of ["", 5]) { const c = new ShadowLedgerChain(policy), d = c.sealDecision(decision(), T); assert.throws(() => c.sealOutcome(outcome(d.rowId, { exitRule }), T + 1441 * MIN), code("OUTCOME_PRICE")); }
});

test("a row with correct hashes but a made up answer is refused when a ledger is read", () => {
  const chain = new ShadowLedgerChain(policy), a = chain.sealDecision(decision(), T), good = chain.sealOrderCheck(check(a.rowId), T + 1);
  verifyShadowLedger([a, forge(good, (c) => c)], policy); for (const [o, expected] of [[{ status: "FILLED" }, "ORDER_CHECK_STATUS"], [{ reason: "FREE_CASH" }, "ORDER_CHECK_REASON"], [{ side: null }, "ORDER_CHECK_SIDE"], [{ orderId: "1" }, "SHAPE"]]) assert.throws(() => verifyShadowLedger([a, forge(good, (c) => ({ ...c, ...o }))], policy), code(expected));
});

// Found by changing every operator of the compiled file one at a time: the code was right here, but no test would have noticed the check going missing.
test("a check that can go missing unnoticed: authority, times, flags, sizes and prices of a stored row", () => {
  const { a } = ledger(), refit = (o) => () => { const { rowSha256, ...rest } = JSON.parse(JSON.stringify(a)), made = { ...rest, ...o }; return verifyShadowLedger([{ ...made, rowSha256: digest(made) }], policy); }; refit({})();
  for (const o of [{ schemaVersion: 2 }, { authority: "LIVE" }, { liveAuthority: "BOUNDED_LIVE" }, { productionMutationAllowed: true }, { aiAuthority: "FULL" }]) assert.throws(refit(o), code("AUTHORITY"), JSON.stringify(o));
  for (const writtenAtMs of [T + 1.5, null, String(T + 1)]) assert.throws(refit({ writtenAtMs }), code("WRITTEN_AT"));
  const seal = (o) => () => new ShadowLedgerChain(policy).sealDecision(decision(o), T);
  assert.throws(seal({ gapFlags: ["STALE_QUOTE", "STALE_QUOTE"] }), code("GAP_FLAGS"), "the same flag twice"); for (const probability of [0, 1]) seal({ probability })(); for (const probability of ["0.5", -0.1, true]) assert.throws(seal({ probability }), code("PROBABILITY"));
  for (const sizeBasis of [{ kind: "UNIT_NOTIONAL", value: "1" }, { kind: "UNIT_NOTIONAL", value: -1 }, { kind: "COINS", value: 1 }]) assert.throws(seal({ sizeBasis }), code("SIZE")); seal({ sizeBasis: { kind: "UNIT_NOTIONAL", value: 0 } })();
  seal({ costModel: { ...costModel, feeRatePerSide: 0 }, reason: "x".repeat(256) })(); assert.throws(seal({ costModel: { ...costModel, feeRatePerSide: 0.45, slippageRatePerSide: 0.45, spreadRate: 0.2 } }), code("COST_MODEL"), "one side costs exactly everything");
  const { sourceCommitSha, ...without } = decision(); assert.throws(() => new ShadowLedgerChain(policy).sealDecision(without, T), code("SHAPE")); assert.throws(() => new ShadowLedgerChain(policy).sealDecision({ ...without, zzz: 1 }, T), code("SHAPE"));
  const result = (r) => () => { const chain = new ShadowLedgerChain(policy), d = chain.sealDecision(decision(), T); chain.sealOutcome(outcome(d.rowId, r, r.status === "VOID" ? { result: r } : {}), T + 1441 * MIN); };
  for (const price of [Infinity, 0, -1, "100", null]) for (const key of ["entryPrice", "exitPrice"]) assert.throws(result({ [key]: price }), (error) => error.name === "ShadowLedgerError"); assert.throws(result({ status: "VOID", voidReason: "DATA_GAP", exitPrice: 90 }), code("SHAPE"), "a void row may not carry a price");
});

test("a caller that changes its policy later changes no rule of the ledger", () => {
  const mine = { ...policy }, chain = new ShadowLedgerChain(mine); mine.maximumDecisionDelayMs = 1e12; mine.maximumOutcomeDelayMs = 1e12;
  assert.throws(() => chain.sealDecision(decision(), T + 50 * MIN), code("BACKFILLED_DECISION")); const d = chain.sealDecision(decision(), T); assert.deepEqual(chain.summary(T + 1500 * MIN + 1).overdue, [d.rowId]);
});

test("a sell is never listed as a missing result, and a buy is", () => {
  const chain = new ShadowLedgerChain(policy), buy = chain.sealDecision(decision(), T); for (const reason of ["RULE_EXIT", "RULE_STOP"]) chain.sealDecision(decision({ side: "SELL", reason }), T);
  const seen = chain.summary(T + 9_000 * MIN); assert.deepEqual(seen.overdue, [buy.rowId]); assert.equal(seen.buys, 1);
});
