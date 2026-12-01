"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { CUTOFF_EXCLUSIVE, canonicalJson, parseRowsBeforeCutoff, screen, validateGrammar } = require("../scripts/alpha-lab/screen.js");

const markets = ["KRW-BTC", ...Array.from({ length: 19 }, (_, i) => `KRW-M${String(i).padStart(2, "0")}`)].sort();
const grammar = {
  schemaVersion: 1,
  declaredAtUtc: "2026-11-28T00:00:00.000Z",
  k: 6,
  minHistoryDays: 90,
  universe: markets,
  families: [
    { id: "SIZE_REV_H7", kind: "SIZE_REV", holdDays: 7, parameters: { turnoverLookbackDays: 30, pickFraction: 0.5, returnLookbackDays: 7 } },
    { id: "LISTING_AGE_H7", kind: "LISTING_AGE", holdDays: 7, parameters: { minAgeDays: 90, maxAgeDays: 240, returnLookbackDays: 28 } },
    { id: "FRIDAY_MOMENTUM_H3", kind: "WEEKDAY_XS", holdDays: 3, parameters: { utcWeekday: 5, returnLookbackDays: 3 } },
    { id: "BTC_BETA_ROT_H7", kind: "BTC_BETA_ROT", holdDays: 7, parameters: { betaLookbackDays: 60, btcTrendLookbackDays: 20 } },
    { id: "VOL_COMPRESS_BREAK_H5", kind: "VOL_COMPRESS_BREAK", holdDays: 5, parameters: { rangeDays: 10, historyDays: 120, quantile: 0.2, breakoutDays: 10, volumeLookbackDays: 20 } },
    { id: "DOWNVOL_LOW_H14", kind: "DOWNVOL_LOW", holdDays: 14, parameters: { lookbackDays: 60, minimumDownDays: 5 } },
  ],
};

function fixtureRows(marketIndex, count = 673) {
  const start = Date.parse("2025-01-01T00:00:00.000Z");
  const rows = [];
  for (let day = 0; day < count; day++) {
    const close = 100 + marketIndex * 0.7 + day * 0.025 + ((day * 7 + marketIndex) % 11) * 0.013;
    rows.push([
      start + day * 86_400_000,
      close * 0.999,
      close * 1.01,
      close * 0.99,
      close,
      1_000 + marketIndex * 5 + day,
    ]);
  }
  return rows;
}

function makeInput() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alpha-lab-screen-"));
  markets.forEach((market, i) => fs.writeFileSync(path.join(dir, `${market}.json`), `${JSON.stringify(fixtureRows(i))}\n`));
  const grammarBytes = Buffer.from(`${canonicalJson(grammar)}\n`, "utf8");
  return { dir, grammarBytes, grammar: JSON.parse(grammarBytes.toString("utf8")) };
}

function singleFamilyGrammar(input, family) {
  const value = { ...input.grammar, k: 1, families: [family] };
  const bytes = Buffer.from(`${canonicalJson(value)}\n`, "utf8");
  return { grammar: value, grammarBytes: bytes };
}

test("listing age refuses a zero-volatility candidate instead of sorting NaN", () => {
  const input = makeInput();
  try {
    const rows = fixtureRows(0).map((row) => [row[0], 100, 100, 100, 100, row[5]]);
    fs.writeFileSync(path.join(input.dir, `${markets[0]}.json`), JSON.stringify(rows));
    const family = input.grammar.families.find((item) => item.kind === "LISTING_AGE");
    assert.throws(() => screen({ ...singleFamilyGrammar(input, family), inputDir: input.dir }), /LISTING_AGE_ZERO_VOLATILITY/);
  } finally {
    fs.rmSync(input.dir, { recursive: true, force: true });
  }
});

test("grammar is frozen, bounded, and K covers every declared family", () => {
  assert.equal(validateGrammar(grammar), grammar);
  assert.throws(() => validateGrammar({ ...grammar, k: 0 }), /GRAMMAR_K_INVALID/);
  assert.throws(() => validateGrammar({ ...grammar, k: 0, families: [{ ...grammar.families[0], id: "SECOND" }] }), /GRAMMAR_K_INVALID/);
  assert.throws(() => validateGrammar({ ...grammar, universe: [...markets].reverse() }), /GRAMMAR_UNIVERSE_NOT_SORTED/);
  assert.throws(() => validateGrammar({
    ...grammar,
    families: grammar.families.map((family) => family.kind === "WEEKDAY_XS" ? { ...family, holdDays: 8 } : family),
  }), /WEEKDAY_HOLD_OVERLAP_INVALID/);
});

test("BTC beta rotation requires BTC in the declared universe before any data is opened", () => {
  const withoutBtc = { ...grammar, universe: grammar.universe.filter((market) => market !== "KRW-BTC") };
  const bytes = Buffer.from(`${canonicalJson(withoutBtc)}\n`, "utf8");
  assert.throws(() => validateGrammar(withoutBtc), /BTC_BETA_REQUIRES_BTC/);
  const missingInput = path.join(os.tmpdir(), "nusa-nonexistent-alpha-lab-input");
  assert.throws(() => screen({ grammar: withoutBtc, grammarBytes: bytes, inputDir: missingInput }), /BTC_BETA_REQUIRES_BTC/);
  const unrelated = { ...withoutBtc, k: 1, families: [withoutBtc.families.find((family) => family.kind === "DOWNVOL_LOW")] };
  assert.doesNotThrow(() => validateGrammar(unrelated));
});

test("compression breakout accepts declared lookbacks longer than its range history", () => {
  const input = makeInput();
  try {
    const family = {
      id: "LONG_LOOKBACK_COMPRESSION",
      kind: "VOL_COMPRESS_BREAK",
      holdDays: 5,
      parameters: { rangeDays: 2, historyDays: 10, quantile: 0.2, breakoutDays: 90, volumeLookbackDays: 180 },
    };
    const declared = singleFamilyGrammar(input, family);
    assert.doesNotThrow(() => screen({ ...declared, inputDir: input.dir }));
  } finally {
    fs.rmSync(input.dir, { recursive: true, force: true });
  }
});

test("compression breakout checks highs across the entire declared lookback", () => {
  const input = makeInput();
  try {
    const template = fixtureRows(0);
    const target = template.findIndex((row, i) => i >= 550 && (row[0] / 86_400_000) % 5 === 0);
    for (const market of markets) {
      const rows = template.map((row) => [row[0], 100, 100, 100, 100, 1000]);
      rows[target - 30][2] = 200;
      for (let i = target - 10; i <= target - 2; i++) rows[i][3] = 0.1;
      rows[target - 1][3] = 50;
      rows[target] = [rows[target][0], 100, 101, 50, 101, 1000];
      fs.writeFileSync(path.join(input.dir, `${market}.json`), JSON.stringify(rows));
    }
    const family = {
      id: "BREAKOUT_HISTORY",
      kind: "VOL_COMPRESS_BREAK",
      holdDays: 5,
      parameters: { rangeDays: 2, historyDays: 10, quantile: 0.2, breakoutDays: 10, volumeLookbackDays: 180 },
    };
    const short = screen({ ...singleFamilyGrammar(input, family), inputDir: input.dir }).families[0];
    family.parameters.breakoutDays = 90;
    const long = screen({ ...singleFamilyGrammar(input, family), inputDir: input.dir }).families[0];
    assert.equal(short.cohorts, 1);
    assert.equal(long.cohorts, 0);
  } finally {
    fs.rmSync(input.dir, { recursive: true, force: true });
  }
});

test("compression breakout ranks using the declared volume lookback", () => {
  const input = makeInput();
  try {
    const template = fixtureRows(0);
    const target = template.findIndex((row, i) => i >= 550 && (row[0] / 86_400_000) % 5 === 0);
    markets.forEach((market, marketIndex) => {
      const rows = template.map((row) => [row[0], 100, 100, 100, 100, 1000]);
      for (let i = target - 180; i < target; i++) {
        rows[i][5] = (i >= target - 20) === (marketIndex < 5) ? 1000 : 1;
      }
      for (let i = target - 10; i <= target - 2; i++) rows[i][3] = 0.1;
      rows[target - 1][3] = 50;
      rows[target] = [rows[target][0], 100, 101, 50, 101, 100];
      if (marketIndex < 5) rows[target + 5] = [rows[target + 5][0], 100, 120, 100, 120, 1000];
      fs.writeFileSync(path.join(input.dir, `${market}.json`), JSON.stringify(rows));
    });
    const family = {
      id: "VOLUME_HISTORY",
      kind: "VOL_COMPRESS_BREAK",
      holdDays: 5,
      parameters: { rangeDays: 2, historyDays: 10, quantile: 0.2, breakoutDays: 10, volumeLookbackDays: 20 },
    };
    const short = screen({ ...singleFamilyGrammar(input, family), inputDir: input.dir }).families[0];
    family.parameters.volumeLookbackDays = 180;
    const long = screen({ ...singleFamilyGrammar(input, family), inputDir: input.dir }).families[0];
    assert.equal(short.confirmationCohorts, 1);
    assert.equal(long.confirmationCohorts, 1);
    assert.ok(short.meanConfirmationExcess < 0);
    assert.ok(long.meanConfirmationExcess > 0);
  } finally {
    fs.rmSync(input.dir, { recursive: true, force: true });
  }
});

test("daily parser rejects the reserved date before parsing its OHLCV payload", () => {
  const ts = CUTOFF_EXCLUSIVE;
  assert.throws(() => parseRowsBeforeCutoff(`[[${ts},this-is-not-valid-json]]`), /DATA_DATE_AFTER_CUTOFF/);
  const allowed = parseRowsBeforeCutoff(`[[${ts - 86_400_000},1,2,0.5,1.5,10]]`);
  assert.equal(allowed.length, 1);
  assert.throws(() => parseRowsBeforeCutoff(`[[${ts - 86_400_000},1,2,0.5,1.5,10],[${ts},ignored]]`), /DATA_DATE_AFTER_CUTOFF/);
});

test("same declared grammar and bounded inputs produce identical hashed summaries", () => {
  const input = makeInput();
  try {
    const first = screen({ grammar: input.grammar, grammarBytes: input.grammarBytes, inputDir: input.dir });
    const second = screen({ grammar: input.grammar, grammarBytes: input.grammarBytes, inputDir: input.dir });
    assert.deepEqual(first, second);
    assert.equal(first.rulesTested, 6);
    assert.equal(first.declaredK, 6);
    assert.equal(first.dataEndDateUtc, "2026-11-04");
    assert.equal(first.cutoffDateUtc, "2026-11-04");
    assert.equal(first.disclosures.historyWasAlreadyRead, true);
    assert.equal(first.disclosures.currentMarketUniverseSurvivorshipBias, true);
    assert.equal(first.disclosures.fillAtSignalCloseIsOptimistic, true);
    assert.match(first.disclosures.reproductionDeviations[0], /reducing discovery cohorts/);
    assert.match(first.disclosures.reproductionDeviations[1], /lexicographically by market name/);
    assert.match(first.disclosures.reproductionDeviations[2], /singleton samples sampleStd returns zero.*reference.*NaN/);
    assert.match(first.disclosures.reproductionDeviations[3], /blocks every family/);
    assert.deepEqual(first.missingInputDays, []);
    assert.ok(first.families.every((family) => family.completeInputCoverage));
    assert.ok(first.families.every((family) => family.verdict === (family.discoveryPass && family.secondFilterPass ? "PASS" : "FAIL")));
    const { outputSha256, ...content } = first;
    const expected = crypto.createHash("sha256").update(`${canonicalJson(content)}\n`).digest("hex");
    assert.equal(outputSha256, expected);
    assert.match(first.sourceFiles[0].sourceSha256, /^[a-f0-9]{64}$/);
  } finally {
    fs.rmSync(input.dir, { recursive: true, force: true });
  }
});

test("synthetic desk-family outcomes agree with the existing offline reference screen", () => {
  const input = makeInput();
  try {
    const actual = screen({ grammar: input.grammar, grammarBytes: input.grammarBytes, inputDir: input.dir });
    const reference = execFileSync(process.execPath, [path.join(__dirname, "../scripts/offline-desk-a-screen.js"), input.dir], { encoding: "utf8" });
    const rows = reference.split("\n").filter((line) => grammar.families.some((family) => line.startsWith(`${family.kind} |`)));
    assert.equal(rows.length, grammar.families.length);
    const byKind = new Map(rows.map((line) => {
      const columns = line.split("|").map((value) => value.trim());
      return [columns[0], {
        cohorts: Number(columns[1]),
        discoveryPass: columns[5] === "PASS",
        confirmationCohorts: Number(columns[6]),
        secondFilterPass: columns[9].startsWith("PASS"),
      }];
    }));
    for (const family of actual.families) {
      const expected = byKind.get(family.kind);
      assert.ok(expected, `reference missing ${family.kind}`);
      assert.deepEqual({
        cohorts: family.cohorts,
        discoveryPass: family.discoveryPass,
        confirmationCohorts: family.confirmationCohorts,
        secondFilterPass: family.secondFilterPass,
      }, expected, family.kind);
    }
  } finally {
    fs.rmSync(input.dir, { recursive: true, force: true });
  }
});

test("input market list must exactly match the declared sorted universe", () => {
  const input = makeInput();
  try {
    const wrongUniverse = { ...input.grammar, universe: input.grammar.universe.slice(0, -1) };
    const wrongUniverseBytes = Buffer.from(`${canonicalJson(wrongUniverse)}\n`, "utf8");
    assert.throws(() => screen({ grammar: wrongUniverse, grammarBytes: wrongUniverseBytes, inputDir: input.dir }), /DATA_UNIVERSE_MISMATCH/);
  } finally {
    fs.rmSync(input.dir, { recursive: true, force: true });
  }
});

test("market rows must be sorted UTC daily OHLCV with finite positive prices", () => {
  const rows = fixtureRows(0, 2);
  assert.throws(() => parseRowsBeforeCutoff(JSON.stringify([rows[1], rows[0]])), /DATA_ROWS_NOT_STRICTLY_SORTED/);
  assert.throws(() => parseRowsBeforeCutoff(JSON.stringify([[rows[0][0], 1, 0.5, 1, 1, 1]])), /DATA_ROW_VALUE_INVALID/);
});

test("daily candles reject opens and closes outside their high-low range", () => {
  const ts = fixtureRows(0, 1)[0][0];
  for (const row of [
    [ts, 111, 110, 90, 100, 1],
    [ts, 89, 110, 90, 100, 1],
    [ts, 100, 110, 90, 111, 1],
    [ts, 100, 110, 90, 89, 1],
  ]) assert.throws(() => parseRowsBeforeCutoff(JSON.stringify([row])), /DATA_ROW_VALUE_INVALID/);
  assert.equal(parseRowsBeforeCutoff(JSON.stringify([[ts, 90, 110, 90, 110, 1]])).length, 1);
});

test("weekday discovery cohorts cannot use outcomes that cross into the confirmation period", () => {
  const input = makeInput();
  try {
    const family = {
      ...grammar.families.find((candidate) => candidate.kind === "WEEKDAY_XS"),
      holdDays: 7,
    };
    const declared = singleFamilyGrammar(input, family);
    const result = screen({ ...declared, inputDir: input.dir }).families[0];
    const rows = fixtureRows(0);
    const start = rows[0][0];
    const last = rows.at(-1)[0];
    const cut = last - 365 * 86_400_000;
    const weekdaySignals = rows.map((row) => row[0]).filter((t) => new Date(t).getUTCDay() === family.parameters.utcWeekday);
    const usable = weekdaySignals.filter((t) => t - start >= grammar.minHistoryDays * 86_400_000 && t + 7 * 86_400_000 <= last);
    assert.equal(result.discoveryCohorts, usable.filter((t) => t + 7 * 86_400_000 <= cut).length);
    assert.equal(result.confirmationCohorts, usable.filter((t) => t >= cut).length);
  } finally {
    fs.rmSync(input.dir, { recursive: true, force: true });
  }
});

test("a missing exit candle is disclosed and blocks forward eligibility instead of silently changing the sample", () => {
  const input = makeInput();
  try {
    const extraMarket = "KRW-M20";
    fs.writeFileSync(path.join(input.dir, `${extraMarket}.json`), `${JSON.stringify(fixtureRows(20))}\n`);
    const expandedInput = {
      ...input,
      grammar: { ...input.grammar, universe: [...input.grammar.universe, extraMarket].sort() },
    };
    const family = {
      ...grammar.families.find((candidate) => candidate.kind === "WEEKDAY_XS"),
      holdDays: 7,
    };
    const declared = singleFamilyGrammar(expandedInput, family);
    const complete = screen({ ...declared, inputDir: input.dir }).families[0];

    const btcPath = path.join(input.dir, "KRW-BTC.json");
    const btcRows = JSON.parse(fs.readFileSync(btcPath, "utf8"));
    const missingExitTs = btcRows[107][0];
    btcRows.splice(107, 1);
    fs.writeFileSync(btcPath, `${JSON.stringify(btcRows)}\n`);

    const incomplete = screen({ ...declared, inputDir: input.dir }).families[0];
    assert.equal(missingExitTs, btcRows[106][0] + 86_400_000);
    assert.equal(complete.cohorts - incomplete.cohorts, 1);
    assert.equal(incomplete.incompleteDiscoveryCohorts + incomplete.incompleteConfirmationCohorts, 1);
    assert.equal(incomplete.incompleteOutcomeCohorts.length, 1);
    assert.equal(incomplete.incompleteOutcomeCohorts[0].exitDate, new Date(missingExitTs).toISOString().slice(0, 10));
    assert.ok(incomplete.incompleteOutcomeCohorts[0].missingMarkets.includes("KRW-BTC"));
    assert.equal(incomplete.completeOutcomeCoverage, false);
    assert.equal(incomplete.verdict, "INDETERMINATE_INCOMPLETE_DATA");
    assert.equal(incomplete.meanConfirmationExcess, null);
    assert.equal(incomplete.oneSidedNormalP, null);
    assert.equal(incomplete.meanConfirmationStressExcess, null);
    assert.equal(incomplete.eligibleForForwardRegistration, false);
    const result = screen({ ...declared, inputDir: input.dir });
    assert.match(result.disclosures.incompleteOutcomePolicy, /prevent forward-registration eligibility/);
  } finally {
    fs.rmSync(input.dir, { recursive: true, force: true });
  }
});

test("a missing signal-day candle cannot silently shrink the research universe", () => {
  const input = makeInput();
  try {
    const extraMarket = "KRW-M20";
    fs.writeFileSync(path.join(input.dir, `${extraMarket}.json`), `${JSON.stringify(fixtureRows(20))}\n`);
    const expandedInput = {
      ...input,
      grammar: { ...input.grammar, universe: [...input.grammar.universe, extraMarket].sort() },
    };
    const family = grammar.families.find((candidate) => candidate.kind === "WEEKDAY_XS");
    const declared = singleFamilyGrammar(expandedInput, family);
    const btcPath = path.join(input.dir, "KRW-BTC.json");
    const btcRows = JSON.parse(fs.readFileSync(btcPath, "utf8"));
    const missingDate = new Date(btcRows[107][0]).toISOString().slice(0, 10);
    assert.equal(new Date(btcRows[107][0]).getUTCDay(), family.parameters.utcWeekday);
    btcRows.splice(107, 1);
    fs.writeFileSync(btcPath, `${JSON.stringify(btcRows)}\n`);

    const result = screen({ ...declared, inputDir: input.dir });
    const screened = result.families[0];
    assert.equal(screened.completeOutcomeCoverage, true, "the missing signal day is not an exit-day gap");
    assert.equal(screened.completeInputCoverage, false);
    assert.equal(screened.eligibleForForwardRegistration, false);
    assert.equal(screened.verdict, "INDETERMINATE_INCOMPLETE_DATA");
    assert.equal(screened.meanConfirmationExcess, null);
    assert.equal(screened.oneSidedNormalP, null);
    assert.equal(screened.meanConfirmationStressExcess, null);
    assert.ok(result.missingInputDays.some((gap) =>
      gap.market === "KRW-BTC" && gap.firstMissingDateUtc === missingDate && gap.missingDays === 1));
  } finally {
    fs.rmSync(input.dir, { recursive: true, force: true });
  }
});

test("a market that stops reporting before the common end date blocks a pass", () => {
  const input = makeInput();
  try {
    const btcPath = path.join(input.dir, "KRW-BTC.json");
    const btcRows = JSON.parse(fs.readFileSync(btcPath, "utf8"));
    const missingDate = new Date(btcRows.at(-1)[0]).toISOString().slice(0, 10);
    btcRows.pop();
    fs.writeFileSync(btcPath, `${JSON.stringify(btcRows)}\n`);
    const result = screen({ grammar: input.grammar, grammarBytes: input.grammarBytes, inputDir: input.dir });
    assert.ok(result.missingInputDays.some((gap) =>
      gap.market === "KRW-BTC" && gap.firstMissingDateUtc === missingDate && gap.missingDays === 1));
    assert.ok(result.families.every((family) =>
      !family.completeInputCoverage && !family.discoveryPass && !family.secondFilterPass && !family.eligibleForForwardRegistration));
  } finally {
    fs.rmSync(input.dir, { recursive: true, force: true });
  }
});

test("missing dates before a market's first supplied row are not inferred as price gaps", () => {
  const input = makeInput();
  try {
    const btcPath = path.join(input.dir, "KRW-BTC.json");
    const btcRows = JSON.parse(fs.readFileSync(btcPath, "utf8"));
    fs.writeFileSync(btcPath, `${JSON.stringify(btcRows.slice(20))}\n`);
    const result = screen({ grammar: input.grammar, grammarBytes: input.grammarBytes, inputDir: input.dir });
    assert.deepEqual(result.missingInputDays, []);
    assert.ok(result.families.every((family) => family.completeInputCoverage));
    assert.equal(result.disclosures.currentMarketUniverseSurvivorshipBias, true);
    assert.match(result.disclosures.incompleteInputPolicy, /earlier history.*not verified/);
  } finally {
    fs.rmSync(input.dir, { recursive: true, force: true });
  }
});

test("compression-break screen waits for the reference 140-row history", () => {
  const input = makeInput();
  try {
    const day = 86_400_000;
    for (const market of markets) {
      const rows = Array.from({ length: 240 }, (_, index) => {
        const ts = Date.parse("2025-01-01T00:00:00.000Z") + index * day;
        return [ts, 100, 110, 90, 100, 1000];
      });
      for (let index = 118; index <= 127; index += 1) rows[index] = [rows[index][0], 100, 100, 99, 100, 1000];
      rows[128] = [rows[128][0], 101, 101, 100.5, 101, 1000];
      fs.writeFileSync(path.join(input.dir, `${market}.json`), `${JSON.stringify(rows)}\n`);
    }
    const family = {
      id: "EARLY_COMPRESSION_BREAK",
      kind: "VOL_COMPRESS_BREAK",
      holdDays: 1,
      parameters: { rangeDays: 10, historyDays: 120, quantile: 0.2, breakoutDays: 10, volumeLookbackDays: 20 },
    };
    const result = screen({ ...singleFamilyGrammar(input, family), inputDir: input.dir }).families[0];
    assert.equal(result.cohorts, 0, "a candidate requiring only 129 rows must not be screened before the reference's 140-row history is present");
  } finally {
    fs.rmSync(input.dir, { recursive: true, force: true });
  }
});

test("missing outcomes for cohorts crossing the discovery cut are disclosed", () => {
  const input = makeInput();
  try {
    const extraMarket = "KRW-M20";
    fs.writeFileSync(path.join(input.dir, `${extraMarket}.json`), `${JSON.stringify(fixtureRows(20))}\n`);
    const expanded = { ...input, grammar: { ...input.grammar, universe: [...input.grammar.universe, extraMarket].sort() } };
    const day = 86_400_000;
    const rows = fixtureRows(0);
    const cut = rows.at(-1)[0] - 365 * day;
    const signal = cut - day;
    const family = { ...grammar.families.find((item) => item.kind === "WEEKDAY_XS"), holdDays: 7,
      parameters: { ...grammar.families.find((item) => item.kind === "WEEKDAY_XS").parameters, utcWeekday: new Date(signal).getUTCDay() } };
    const btcPath = path.join(input.dir, "KRW-BTC.json");
    const btcRows = JSON.parse(fs.readFileSync(btcPath, "utf8")).filter((row) => row[0] !== signal + 7 * day);
    fs.writeFileSync(btcPath, `${JSON.stringify(btcRows)}\n`);
    const result = screen({ ...singleFamilyGrammar(expanded, family), inputDir: input.dir }).families[0];
    assert.ok(result.incompleteOutcomeCohorts.some((cohort) => cohort.period === "straddling" && cohort.date === new Date(signal).toISOString().slice(0, 10)));
    assert.equal(result.verdict, "INDETERMINATE_INCOMPLETE_DATA");
  } finally {
    fs.rmSync(input.dir, { recursive: true, force: true });
  }
});
