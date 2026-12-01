"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { validateHypothesis } = require("../scripts/alpha-lab/registry.js");

// A one-character ticker (KRW-A) is a real market in the pinned cohort universe. The three alpha-lab validators must
// accept it and keep rejecting everything that is not a KRW market of 1 to 12 upper-case letters or digits.
const FILES = ["registry.js", "screen.js", "cross-section.js"];

function spec(universe) {
  return {
    schemaVersion: 1, id: "market-pattern-001", shortNameKo: "시장 형식 시험", kContribution: 1, alphaSpent: 0.0125, hold: 20,
    universe, signal: { kind: "momentum", lookbackDays: 28 },
    looks: [{ id: "L30", date: "2026-12-29" }, { id: "L60", date: "2027-01-28" }],
  };
}

test("all three alpha-lab files use the same 1 to 12 character market pattern", () => {
  for (const f of FILES) {
    const source = fs.readFileSync(`scripts/alpha-lab/${f}`, "utf8");
    assert.match(source, /const MARKET_RE = \/\^KRW-\[A-Z0-9\]\{1,12\}\$\/;/, f);
  }
});

test("registry accepts a one-character ticker and keeps the sorted and duplicate rules", () => {
  assert.doesNotThrow(() => validateHypothesis(spec(["KRW-A", "KRW-BTC"])));
  assert.throws(() => validateHypothesis(spec(["KRW-BTC", "KRW-A"])), /HYPOTHESIS_UNIVERSE_NOT_SORTED/);
  assert.throws(() => validateHypothesis(spec(["KRW-A", "KRW-A"])), /HYPOTHESIS_MARKET_DUPLICATE/);
});

test("registry still rejects what is not a KRW market of 1 to 12 upper-case letters or digits", () => {
  for (const bad of ["KRW-", "KRW-a", "KRW-ABCDEFGHIJKLM", "KRW-BT C", "KRW-BTC\n", "krw-BTC", "BTC-KRW", "KRW--A", "KRW-A-B", "KRW-가", "", " KRW-A"]) {
    assert.throws(() => validateHypothesis(spec([bad])), /HYPOTHESIS_MARKET_INVALID/, JSON.stringify(bad));
  }
  assert.doesNotThrow(() => validateHypothesis(spec(["KRW-ABCDEFGHIJKL"])), "12 characters is still the upper limit");
});

test("the pinned cohort universe is accepted in full by the registry rule", () => {
  const text = fs.readFileSync("docs/research-data/broad-universe-filter-count-20bp-2026-11-24.json", "utf8");
  const markets = [...new Set(text.match(/KRW-[A-Z0-9]+/g))].sort();
  assert.ok(markets.includes("KRW-A"));
  assert.equal(markets.length, 56);
  assert.doesNotThrow(() => validateHypothesis(spec(markets)));
});

// Behavioural checks for the other two validators (the review asked for more than a source-text match).
const { validateGrammar } = require("../scripts/alpha-lab/screen.js");
const crossSection = require("../scripts/alpha-lab/cross-section.js");

const BAD_MARKETS = ["KRW-", "KRW-a", "KRW-ABCDEFGHIJKLM", "KRW-BT C", "krw-BTC", "BTC-KRW", "KRW--A", "KRW-A-B", "KRW-가", "", " KRW-A"];

function grammar(universe) {
  return {
    schemaVersion: 1, declaredAtUtc: "2026-11-28T00:00:00.000Z", k: 1, minHistoryDays: 90, universe,
    families: [{ id: "SIZE_REV_H7", kind: "SIZE_REV", holdDays: 7, parameters: { turnoverLookbackDays: 30, pickFraction: 0.5, returnLookbackDays: 7 } }],
  };
}

test("screen grammar accepts KRW-A and rejects every bad market, keeping the sorted rule", () => {
  assert.doesNotThrow(() => validateGrammar(grammar(["KRW-A", "KRW-BTC"])));
  for (const bad of BAD_MARKETS) assert.throws(() => validateGrammar(grammar([bad])), /GRAMMAR_MARKET_INVALID/, JSON.stringify(bad));
  assert.throws(() => validateGrammar(grammar(["KRW-BTC", "KRW-A"])), /GRAMMAR_UNIVERSE_NOT_SORTED/);
});

function crossSpec(universe) {
  return {
    schemaVersion: 1, id: "market-pattern-xs-001", shortNameKo: "시장 형식 시험", kContribution: 1, alphaSpent: 0.0125, hold: 20, universe,
    signal: { kind: "momentum", lookbackDays: 1 }, looks: [{ id: "look-1", date: "2026-12-20" }, { id: "look-2", date: "2027-01-20" }],
  };
}
const twenty = ["KRW-A", "KRW-AAA", "KRW-BBB", ...Array.from({ length: 17 }, (_, i) => `KRW-X${String(i).padStart(2, "0")}`)];

test("cross-section hypothesis accepts KRW-A in a 20-market universe and rejects every bad market", () => {
  assert.equal(twenty.length, 20);
  assert.deepEqual([...twenty].sort(), twenty, "fixture is sorted");
  assert.doesNotThrow(() => crossSection.validateHypothesis(crossSpec(twenty)));
  for (const bad of BAD_MARKETS) {
    assert.throws(() => crossSection.validateHypothesis(crossSpec([bad, ...twenty.slice(1)].sort())), /HYPOTHESIS_MARKET_INVALID/, JSON.stringify(bad));
  }
});
