"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {compare} = require("../scripts/alpha-lab/post-signal-quotes");
const q = (ms, ask, bid) => ({ms, market:"KRW-A", ask, bid, askSize:1, bidSize:1});
const sample = {market:"KRW-A", entryMs:10, exitMs:20, quantity:1, feeRate:0.0005,
  entryClose:100, exitClose:105, quotes:[q(10,100,99),q(11,104,103),q(20,105,104),q(21,104,103)]};
test("same-time quotes are excluded on both sides and fees apply twice", () => {
  const r = compare(sample);
  assert.deepEqual([r.entryQuoteMs,r.exitQuoteMs],[11,21]);
  assert.ok(Math.abs(r.quoteNet - (-0.01060527428593383)) < 1e-12);
  assert.ok(r.closeNet > 0);
});
test("thin first ask cannot be replaced with a later quote", () => {
  const quotes = sample.quotes.map(q => q.ms === 11 ? {...q, askSize:0.5} : q);
  assert.equal(compare({...sample,quotes}).reason,"INSUFFICIENT_QUOTE");
});
test("missing exit and invalid capture order are unmeasurable", () => {
  assert.equal(compare({...sample,quotes:sample.quotes.slice(0,-1)}).reason,"MISSING_QUOTE");
  assert.equal(compare({...sample,quotes:[...sample.quotes].reverse()}).reason,"UNVERIFIED_SEQUENCE");
});
