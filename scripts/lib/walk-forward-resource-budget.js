"use strict";

// Fixed, code-owned limits. Request fields cannot raise these values.
const GAUNTLET_RESOURCE_LIMITS = Object.freeze({
  requestBytes: 16 * 1024 * 1024,
  resultBytes: 24 * 1024 * 1024,
  evaluatedCandlesPerMarket: 50_000,
  estimatedWorkUnits: 100_000_000,
  wallTimeMs: 5 * 60 * 1000,
  cpuTimeMs: 4 * 60 * 1000,
  maxOldGenerationSizeMb: 256,
  maxYoungGenerationSizeMb: 32,
  pollIntervalMs: 20
});

function sanitizeGauntletRequestForWorker(request) {
  const reserve = request?.gauntlet?.untouchedOosCandles;
  const length = Array.isArray(request?.candles) ? request.candles.length : 0;
  if (!Number.isSafeInteger(reserve) || reserve < 1 || !Array.isArray(request?.candles) || reserve > length) {
    throw new RangeError("invalid untouched OOS reserve; refusing worker sanitization");
  }
  if (request.marketPanels !== undefined) {
    if (!Array.isArray(request.marketPanels) || request.marketPanels.some((panel) => !Array.isArray(panel?.candles) || panel.candles.length !== length)) {
      throw new RangeError("market panel candle count must match the primary market before worker sanitization");
    }
  }
  const evaluatedCount = length - reserve;
  const copy = {};
  for (const key of Object.keys(request ?? {})) {
    if (key === "candles" || key === "marketPanels") continue;
    copy[key] = request[key];
  }
  if (Array.isArray(request?.candles)) {
    copy.candles = request.candles.slice(0, evaluatedCount).concat(Array(reserve).fill(null));
  } else {
    copy.candles = request?.candles;
  }
  if (Array.isArray(request?.marketPanels)) {
    copy.marketPanels = request.marketPanels.map((panel) => ({
      market: panel?.market,
      candles: Array.isArray(panel?.candles)
        ? panel.candles.slice(0, evaluatedCount).concat(Array(reserve).fill(null))
        : panel?.candles
    }));
  }
  return copy;
}

module.exports = { GAUNTLET_RESOURCE_LIMITS, sanitizeGauntletRequestForWorker };
