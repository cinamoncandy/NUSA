"use strict";

// Offline single-market comparison. Times are UTC epoch milliseconds, sizes are base units.
// Input quotes must be the complete, capture-ordered sample for the specified market.
// Millisecond ties are refused because their event order cannot be recovered.
const RESULT_BASIS = "TOP_OF_BOOK_QUOTE_NOT_FILL";
const UNVERIFIED = Object.freeze([
  "QUOTE_CAPTURE_COMPLETENESS",
  "QUOTE_SOURCE_PROVENANCE",
  "QUEUE_PRIORITY",
  "MARKET_IMPACT",
  "ACTUAL_FILL",
  "VENUE_TICK_SIZE",
  "MINIMUM_ORDER_VALUE",
]);

function compare(input) {
  const metadata = () => ({
    basis: RESULT_BASIS,
    unverified: [...UNVERIFIED],
    freshnessBoundEffectivelyDisabled: Boolean(input && typeof input === "object" && !Array.isArray(input) &&
      (input.maxEntryQuoteDelayMs === Number.MAX_SAFE_INTEGER ||
       input.maxExitQuoteDelayMs === Number.MAX_SAFE_INTEGER)),
  });
  const unavailable = (reason, details = {}) => ({
    status: "UNMEASURABLE",
    ...metadata(),
    reason,
    ...details,
  });
  if (!input || typeof input !== "object" || Array.isArray(input))
    return unavailable("INVALID_INPUT");

  const { market, entryMs, exitMs, quantity, feeRate, quotes, entryClose, exitClose } = input;
  const positive = n => Number.isFinite(n) && n > 0;
  const { maxEntryQuoteDelayMs, maxExitQuoteDelayMs } = input;
  if (typeof market !== "string" || market.trim() === "" ||
      !Number.isSafeInteger(entryMs) || !Number.isSafeInteger(exitMs) ||
      entryMs >= exitMs || !positive(quantity) || !positive(entryClose) || !positive(exitClose) ||
      !(Number.isFinite(feeRate) && feeRate >= 0 && feeRate < 1) ||
      !Number.isSafeInteger(maxEntryQuoteDelayMs) || maxEntryQuoteDelayMs <= 0 ||
      !Number.isSafeInteger(maxExitQuoteDelayMs) || maxExitQuoteDelayMs <= 0 ||
      !Array.isArray(quotes))
    return unavailable("INVALID_INPUT");

  let previous = -Infinity;
  for (const quote of quotes) {
    if (!quote || typeof quote !== "object" || Array.isArray(quote) ||
        quote.market !== market || !Number.isSafeInteger(quote.ms) || quote.ms <= previous)
      return unavailable("UNVERIFIED_SEQUENCE");
    if (!positive(quote.ask) || !positive(quote.bid) ||
        !positive(quote.askSize) || !positive(quote.bidSize))
      return unavailable("INVALID_QUOTE");
    if (quote.bid > quote.ask) return unavailable("CROSSED_QUOTE");
    previous = quote.ms;
  }

  const buy = quotes.find(q => q.ms > entryMs);
  const sell = quotes.find(q => q.ms > exitMs);
  const timing = {
    maxEntryQuoteDelayMs,
    maxExitQuoteDelayMs,
    ...(buy && buy.ms < exitMs
      ? { entryQuoteMs: buy.ms, entryQuoteDelayMs: buy.ms - entryMs }
      : {}),
    ...(sell ? { exitQuoteMs: sell.ms, exitQuoteDelayMs: sell.ms - exitMs } : {}),
  };
  if (!buy || buy.ms >= exitMs || !sell) return unavailable("MISSING_QUOTE", timing);
  if (timing.entryQuoteDelayMs > maxEntryQuoteDelayMs ||
      timing.exitQuoteDelayMs > maxExitQuoteDelayMs)
    return unavailable("STALE_QUOTE", timing);
  if (buy.askSize < quantity || sell.bidSize < quantity)
    return unavailable("INSUFFICIENT_QUOTE", timing);

  const net = (a, b) => b / a * (1 - feeRate) / (1 + feeRate) - 1;
  const closeNet = net(entryClose, exitClose);
  const quoteNet = net(buy.ask, sell.bid);
  if (!Number.isFinite(closeNet) || !Number.isFinite(quoteNet))
    return unavailable("INVALID_RETURN", timing);
  return {
    status: "MEASURED",
    ...metadata(),
    ...timing,
    closeNet,
    quoteNet,
  };
}

module.exports = { compare };
if (require.main === module) {
  let input;
  try {
    input = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  } catch {
    input = undefined;
  }
  const result = compare(input);
  console.log(JSON.stringify(result));
  if (result.status === "UNMEASURABLE") process.exitCode = 1;
}
