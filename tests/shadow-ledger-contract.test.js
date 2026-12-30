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
  const d = chain.sealDecision(decision(), T + 5 * MIN);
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
  assert.throws(() => new ShadowLedgerChain(policy).sealDecision(decision({ outcomeDueAtMs: T + MIN }), T + MIN), code("WRITTEN_AFTER_DUE"));
});

test("costs only ever lower the return", () => {
  for (const [a, b] of [[100, 90], [100, 100], [100, 140]]) { const r = shadowReturns(a, b, costModel); assert.ok(r.net < r.gross); }
  const free = shadowReturns(100, 110, { ...costModel, feeRatePerSide: 0, slippageRatePerSide: 0, spreadRate: 0 }); assert.equal(free.net, free.gross);
});
