"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {spawnSync} = require("node:child_process");
const {compare} = require("../scripts/alpha-lab/post-signal-quotes");

const q = (ms, ask, bid, askSize = 1, bidSize = 1, market = "KRW-A") =>
  ({ms, market, ask, bid, askSize, bidSize});
const sample = {
  market: "KRW-A",
  entryMs: 10,
  exitMs: 20,
  quantity: 1,
  feeRate: 0.0005,
  entryClose: 100,
  exitClose: 105,
  maxEntryQuoteDelayMs: 5,
  maxExitQuoteDelayMs: 5,
  quotes: [q(10, 100, 99), q(11, 104, 103), q(20, 105, 104), q(21, 104, 103)],
};
const metadata = {
  basis: "TOP_OF_BOOK_QUOTE_NOT_FILL",
  unverified: [
    "QUOTE_CAPTURE_COMPLETENESS",
    "QUOTE_SOURCE_PROVENANCE",
    "QUEUE_PRIORITY",
    "MARKET_IMPACT",
    "ACTUAL_FILL",
    "VENUE_TICK_SIZE",
    "MINIMUM_ORDER_VALUE",
  ],
  freshnessBoundEffectivelyDisabled: false,
};

test("same-time quotes are excluded, delay is reported, and fees apply twice", () => {
  const r = compare(sample);
  assert.equal(r.status, "MEASURED");
  assert.deepEqual([r.entryQuoteMs, r.exitQuoteMs], [11, 21]);
  assert.deepEqual([r.entryQuoteDelayMs, r.exitQuoteDelayMs], [1, 1]);
  assert.deepEqual([r.maxEntryQuoteDelayMs, r.maxExitQuoteDelayMs], [5, 5]);
  assert.deepEqual({
    basis: r.basis,
    unverified: r.unverified,
    freshnessBoundEffectivelyDisabled: r.freshnessBoundEffectivelyDisabled,
  }, metadata);
  assert.ok(Math.abs(r.quoteNet - (-0.01060527428593383)) < 1e-12);
  assert.ok(r.closeNet > 0);
});

test("delay caps are inclusive, but the first quote beyond either cap is stale", () => {
  const atBoundary = compare({
    ...sample,
    maxEntryQuoteDelayMs: 1,
    maxExitQuoteDelayMs: 1,
  });
  assert.equal(atBoundary.status, "MEASURED");

  const lateEntry = compare({
    ...sample,
    maxEntryQuoteDelayMs: 1,
    quotes: [q(10, 100, 99), q(12, 104, 103), q(20, 105, 104), q(21, 104, 103)],
  });
  assert.equal(lateEntry.reason, "STALE_QUOTE");
  assert.deepEqual([lateEntry.entryQuoteDelayMs, lateEntry.exitQuoteDelayMs], [2, 1]);

  const lateExit = compare({
    ...sample,
    maxExitQuoteDelayMs: 1,
    quotes: [q(10, 100, 99), q(11, 104, 103), q(20, 105, 104), q(22, 104, 103)],
  });
  assert.equal(lateExit.reason, "STALE_QUOTE");
  assert.deepEqual([lateExit.entryQuoteDelayMs, lateExit.exitQuoteDelayMs], [1, 2]);
  assert.equal(lateExit.basis, metadata.basis);
});

test("thin first ask cannot be replaced with a later quote", () => {
  const quotes = sample.quotes.map(q => q.ms === 11 ? {...q, askSize: 0.5} : q);
  const r = compare({...sample, quotes});
  assert.equal(r.reason, "INSUFFICIENT_QUOTE");
  assert.equal(r.basis, metadata.basis);
});

test("insufficient exit bid size is unmeasurable", () => {
  const quotes = sample.quotes.map(q => q.ms === 21 ? {...q, bidSize: 0.5} : q);
  assert.equal(compare({...sample, quotes}).reason, "INSUFFICIENT_QUOTE");
});

test("missing exit quote and wrong-market data are refused", () => {
  assert.equal(compare({...sample, quotes: sample.quotes.slice(0, -1)}).reason, "MISSING_QUOTE");
  const wrongMarket = sample.quotes.map(q => q.ms === 11 ? {...q, market: "KRW-B"} : q);
  assert.equal(compare({...sample, quotes: wrongMarket}).reason, "UNVERIFIED_SEQUENCE");
});

test("unordered and crossed top-of-book quotes are refused", () => {
  assert.equal(compare({...sample, quotes: [...sample.quotes].reverse()}).reason, "UNVERIFIED_SEQUENCE");
  const crossed = sample.quotes.map(q => q.ms === 11 ? {...q, bid: 150} : q);
  assert.equal(compare({...sample, quotes: crossed}).reason, "CROSSED_QUOTE");
});

test("entry quote at the exit decision is excluded, while a locked book is allowed", () => {
  const noPreExitEntry = compare({
    ...sample,
    quotes: [q(10, 100, 99), q(20, 104, 104), q(21, 105, 105)],
  });
  assert.equal(noPreExitEntry.reason, "MISSING_QUOTE");

  const lockedBook = compare({
    ...sample,
    quotes: [q(10, 100, 99), q(11, 104, 104), q(20, 103, 103), q(21, 103, 103)],
  });
  assert.equal(lockedBook.status, "MEASURED");
});

test("adjacent same-millisecond records fail even when the rest of the sequence is ordered", () => {
  const quotes = [q(10, 100, 99), q(11, 104, 103), q(11, 104, 103), q(20, 105, 104), q(21, 104, 103)];
  assert.equal(compare({...sample, quotes}).reason, "UNVERIFIED_SEQUENCE");
});

test("null, arrays, missing delay caps, and invalid numeric boundaries fail closed", () => {
  assert.equal(compare(null).reason, "INVALID_INPUT");
  assert.equal(compare([]).reason, "INVALID_INPUT");
  assert.equal(compare({...sample, maxEntryQuoteDelayMs: undefined}).reason, "INVALID_INPUT");
  assert.equal(compare({...sample, maxEntryQuoteDelayMs: 0}).reason, "INVALID_INPUT");
  assert.equal(compare({...sample, maxExitQuoteDelayMs: 0}).reason, "INVALID_INPUT");
  assert.equal(compare({...sample, feeRate: 1}).reason, "INVALID_INPUT");
  assert.equal(compare({...sample, feeRate: "0.0005"}).reason, "INVALID_INPUT");
  assert.equal(compare({...sample, quantity: 0}).reason, "INVALID_INPUT");
  assert.equal(compare({...sample, quantity: -1}).reason, "INVALID_INPUT");
  const badPrice = sample.quotes.map(q => q.ms === 11 ? {...q, ask: "104"} : q);
  assert.equal(compare({...sample, quotes: badPrice}).reason, "INVALID_QUOTE");
  assert.equal(compare({...sample, entryClose: 1e-308, exitClose: 1e308}).reason, "INVALID_RETURN");
  assert.equal(compare({...sample, feeRate: 0}).status, "MEASURED");
});

test("maximum safe delay is explicit caller input, not a hidden universal freshness policy", () => {
  const cap = Number.MAX_SAFE_INTEGER;
  const result = compare({...sample, maxEntryQuoteDelayMs: cap});
  assert.equal(result.status, "MEASURED");
  assert.equal(result.maxEntryQuoteDelayMs, cap);
  assert.equal(result.maxExitQuoteDelayMs, sample.maxExitQuoteDelayMs);
  assert.equal(result.freshnessBoundEffectivelyDisabled, true);
  assert.equal(compare({...sample, maxEntryQuoteDelayMs: cap + 1}).reason, "INVALID_INPUT");
});

test("CLI reports fixed JSON and exits nonzero for unmeasurable input", () => {
  const script = require.resolve("../scripts/alpha-lab/post-signal-quotes");
  const invalid = spawnSync(process.execPath, [script], {input: "{bad", encoding: "utf8"});
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stderr, "");
  const parsed = JSON.parse(invalid.stdout);
  assert.equal(parsed.status, "UNMEASURABLE");
  assert.equal(parsed.reason, "INVALID_INPUT");
  assert.deepEqual({
    basis: parsed.basis,
    unverified: parsed.unverified,
    freshnessBoundEffectivelyDisabled: parsed.freshnessBoundEffectivelyDisabled,
  }, metadata);

  const measured = spawnSync(process.execPath, [script], {
    input: JSON.stringify(sample),
    encoding: "utf8",
  });
  assert.equal(measured.status, 0);
  assert.equal(JSON.parse(measured.stdout).status, "MEASURED");
});
