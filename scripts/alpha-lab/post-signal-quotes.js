"use strict";

// Offline single-market comparison. Times are UTC epoch milliseconds, sizes are base units.
// Input quotes must be the complete, capture-ordered sample for the specified market.
function compare(input) {
  const unavailable = reason => ({ status: "UNMEASURABLE", reason });
  const { market, entryMs, exitMs, quantity, feeRate, quotes, entryClose, exitClose } = input;
  const positive = n => Number.isFinite(n) && n > 0;
  if (!market || !Number.isSafeInteger(entryMs) || !Number.isSafeInteger(exitMs) ||
      entryMs >= exitMs || !positive(quantity) || !positive(entryClose) || !positive(exitClose) ||
      !(Number.isFinite(feeRate) && feeRate >= 0 && feeRate < 1) || !Array.isArray(quotes))
    return unavailable("INVALID_INPUT");
  let previous = -Infinity;
  for (const quote of quotes) {
    if (!quote || quote.market !== market || !Number.isSafeInteger(quote.ms) || quote.ms <= previous)
      return unavailable("UNVERIFIED_SEQUENCE");
    previous = quote.ms;
  }
  const buy = quotes.find(q => q.ms > entryMs);
  const sell = quotes.find(q => q.ms > exitMs);
  if (!buy || buy.ms >= exitMs || !sell) return unavailable("MISSING_QUOTE");
  if (!positive(buy.ask) || !positive(sell.bid) || !positive(buy.askSize) ||
      !positive(sell.bidSize) || buy.askSize < quantity || sell.bidSize < quantity)
    return unavailable("INSUFFICIENT_QUOTE");
  const net = (a, b) => b / a * (1 - feeRate) / (1 + feeRate) - 1;
  const closeNet = net(entryClose, exitClose);
  const quoteNet = net(buy.ask, sell.bid);
  if (!Number.isFinite(closeNet) || !Number.isFinite(quoteNet)) return unavailable("INVALID_RETURN");
  return { status: "MEASURED", entryQuoteMs: buy.ms, exitQuoteMs: sell.ms, closeNet, quoteNet };
}

module.exports = { compare };
if (require.main === module) {
  const input = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  console.log(JSON.stringify(compare(input)));
}
