"use strict";
/**
 * How often can the registered cohort 1 test (scripts/alpha-lab/cohort1.js, eProcess, unchanged) pass if a hypothesis is really good?
 * Synthetic independent normal daily excess returns only: no market data, no network. It judges the waiting time, not a strategy.
 * Usage: node scripts/offline-cohort1-evalue-power.js
 */
const { eProcess } = require("./alpha-lab/cohort1.js");

const PATHS = 2000, DAYS = 730;

function mulberry32(seed) {
  let a = seed | 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Share of paths that pass within one and within two years, for one daily standard deviation and one true annual net Sharpe ratio. */
function passShare(dailySd, sharpe, paths = PATHS) {
  const random = mulberry32(20270101 + Math.round(dailySd * 1e5) + sharpe * 10);
  const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  let year1 = 0, year2 = 0;
  for (let path = 0; path < paths; path += 1) {
    const { passDayIndex } = eProcess(Array.from({ length: DAYS }, () => dailySd * (sharpe / Math.sqrt(365) + normal())));
    if (passDayIndex !== null) { year2 += 1; if (passDayIndex < 365) year1 += 1; }
  }
  return { dailySd, sharpe, year1: year1 / paths, year2: year2 / paths };
}

if (require.main === module) {
  for (const dailySd of [0.008, 0.015, 0.03]) for (const sharpe of [0, 1, 1.5, 2, 3]) console.log(JSON.stringify(passShare(dailySd, sharpe)));
}
module.exports = { passShare };
