"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test, describe } = require("node:test");
const f2b = require("../scripts/alpha-lab/f2b-evalue-power.js");
const recorder = require("../scripts/alpha-lab/cross-section.js");
const supportsNoFollow = Number.isSafeInteger(fs.constants.O_NOFOLLOW) && fs.constants.O_NOFOLLOW !== 0;

const ZERO_SHA256 = "0".repeat(64);

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function refreshSyntheticRegistryCheckpoint(registryPath) {
  const bytes = fs.readFileSync(registryPath);
  const rows = bytes.length ? bytes.toString("utf8").trimEnd().split("\n").map((line) => JSON.parse(line)) : [];
  const checkpoint = {
    schemaVersion: 1,
    registrySha256: sha256(bytes),
    registrySequence: rows.length,
    tailRowSha256: rows.length ? rows.at(-1).rowSha256 : ZERO_SHA256,
  };
  fs.writeFileSync(path.join(path.dirname(registryPath), "anchor.json"), recorder.canonicalJson(checkpoint) + "\n", { mode: 0o600 });
}

function specFor(id = "synthetic-fixture-only", hold = 20) {
  return {
    schemaVersion: 1,
    id,
    shortNameKo: "테스트 전용 가설 fixture",
    kContribution: 1,
    alphaSpent: 0.0125,
    hold,
    universe: ["KRW-AAA", "KRW-BBB", "KRW-CCC", ...Array.from({ length: 18 }, (_, i) => `KRW-X${String(i).padStart(2, "0")}`)],
    signal: { kind: "momentum", lookbackDays: 1 },
    looks: [
      { id: "look-1", date: "2026-12-20" },
      { id: "look-2", date: "2027-01-20" },
    ],
  };
}

function writeRegisteredFixture(directory, spec = specFor(), firstEvaluableDate = "2026-12-10", recordedAtUtc = "2026-12-09T23:00:00.000Z") {
  fs.mkdirSync(directory, { recursive: true });
  const hypothesisText = recorder.canonicalJson(spec) + "\n";
  const hypothesisSha256 = sha256(Buffer.from(hypothesisText, "utf8"));
  const payload = {
    hypothesisSha256,
    kContribution: spec.kContribution,
    alphaSpent: spec.alphaSpent,
    hold: spec.hold,
    universe: spec.universe,
    firstEvaluableDate,
    shortNameKo: spec.shortNameKo,
    signal: spec.signal,
    looks: spec.looks,
  };
  const body = {
    schemaVersion: 1,
    sequence: 1,
    rowType: "REGISTERED",
    id: spec.id,
    recordedAtUtc,
    previousRowSha256: ZERO_SHA256,
    payload,
  };
  const row = { ...body, rowSha256: sha256(Buffer.from(recorder.canonicalJson(body), "utf8")) };
  const registryPath = path.join(directory, "events.jsonl");
  const hypothesisPath = path.join(directory, "hypothesis.json");
  fs.writeFileSync(registryPath, recorder.canonicalJson(row) + "\n", { mode: 0o600 });
  refreshSyntheticRegistryCheckpoint(registryPath);
  fs.writeFileSync(hypothesisPath, hypothesisText, { mode: 0o600 });
  fs.writeFileSync(path.join(directory, "programme.json"), recorder.canonicalJson({ annualAlpha: 0.05, schemaVersion: 1 }) + "\n", { mode: 0o600 });
  return { spec, registryPath, checkpointPath: path.join(directory, "anchor.json"), hypothesisPath, registration: recorder.readRegistry(registryPath)[0] };
}

function appendRegisteredFixture(registryPath, spec, firstEvaluableDate = "2026-12-10", recordedAtUtc = "2026-12-09T23:00:00.000Z") {
  const rows = fs.readFileSync(registryPath, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
  const hypothesisSha256 = sha256(Buffer.from(recorder.canonicalJson(spec) + "\n", "utf8"));
  const payload = {
    hypothesisSha256,
    kContribution: spec.kContribution,
    alphaSpent: spec.alphaSpent,
    hold: spec.hold,
    universe: spec.universe,
    firstEvaluableDate,
    shortNameKo: spec.shortNameKo,
    signal: spec.signal,
    looks: spec.looks,
  };
  const body = {
    schemaVersion: 1,
    sequence: rows.length + 1,
    rowType: "REGISTERED",
    id: spec.id,
    recordedAtUtc,
    previousRowSha256: rows.at(-1).rowSha256,
    payload,
  };
  const row = { ...body, rowSha256: sha256(Buffer.from(recorder.canonicalJson(body), "utf8")) };
  fs.appendFileSync(registryPath, recorder.canonicalJson(row) + "\n");
  refreshSyntheticRegistryCheckpoint(registryPath);
}

function syntheticFetcher() {
  const marketIndex = new Map(specFor().universe.map((market, index) => [market, index]));
  return async (market, count, to) => {
    const slope = marketIndex.get(market) + 1;
    return ["2026-12-11", "2026-12-10", "2026-12-09", "2026-12-08", "2026-12-12"].filter((date) => date < to.slice(0, 10)).sort().reverse().slice(0, count).map((date) => {
      const day = Date.parse(date + "T00:00:00.000Z");
      const base = 100 + marketIndex.get(market) * 30;
      const elapsed = Math.round((day - Date.parse("2026-12-08T00:00:00.000Z")) / 86400000);
      return {
        candle_date_time_utc: date + "T00:00:00",
        trade_price: base + elapsed * slope,
      };
    });
  };
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return function random() {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function syntheticPassCount(dailyIc, holdDays, replications = 200) {
  let passes = 0;
  const innovationOffset = 0x13579b; // F2b symmetric-t4 scenario seed offset.
  const seed = (f2b.PRIMARY_CONFIG.seed + holdDays * 100003 + Math.round(dailyIc * 100000) * 37 + innovationOffset) >>> 0;
  const random = mulberry32(seed);
  for (let replication = 0; replication < replications; replication += 1) {
    const pathData = f2b.generateExcessPath({
      random,
      dailyIc,
      holdDays,
      innovationShape: "symmetric-t4",
      costOn: dailyIc !== 0,
      config: f2b.PRIMARY_CONFIG,
    });
    const result = recorder.evaluateEProcess(Array.from(pathData.excess), f2b.PRIMARY_CONFIG.nullAlphaForComparisonOnly);
    if (result.status === "PASS") passes += 1;
  }
  return passes;
}

function fixtureDirectory(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-cross-section-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

describe("E3 filesystem-backed registry and recorder contract", {skip: supportsNoFollow ? false : "requires O_NOFOLLOW for authoritative registry reads"}, () => {
test("the registered hypothesis file and E1 row use exact canonical hashes", (t) => {
  const root = fixtureDirectory(t);
  const fixture = writeRegisteredFixture(root);
  assert.equal(recorder.readHypothesisFile(fixture.hypothesisPath).hypothesisSha256, fixture.registration.hypothesisSha256);
  assert.equal(recorder.findRegistration(fixture.spec, fixture.registration.hypothesisSha256, fixture.registryPath).firstEvaluableDate, "2026-12-10");
  const nonCanonical = path.join(root, "non-canonical.json");
  fs.writeFileSync(nonCanonical, JSON.stringify(fixture.spec, null, 2) + "\n");
  assert.throws(() => recorder.readHypothesisFile(nonCanonical), /HYPOTHESIS_FILE_NOT_CANONICAL/);
});

test("unregistered hypotheses fail before any public-data request", async (t) => {
  const root = fixtureDirectory(t);
  const fixture = writeRegisteredFixture(root);
  const emptyRegistry = path.join(root, "empty-events.jsonl");
  fs.writeFileSync(emptyRegistry, "", { mode: 0o600 });
  refreshSyntheticRegistryCheckpoint(emptyRegistry);
  let requests = 0;
  await assert.rejects(
    recorder.recordFromFile(fixture.hypothesisPath, path.join(root, "data"), {
      registryPath: emptyRegistry,
      now: new Date("2026-12-12T00:20:00.000Z"),
      fetcher: async () => { requests += 1; return []; },
    }),
    /HYPOTHESIS_NOT_REGISTERED/,
  );
  assert.equal(requests, 0);
});

test("registry reader rejects semantic duplicate hypotheses across different ids", (t) => {
  const root = fixtureDirectory(t);
  const firstSpec = specFor("duplicate-first-fixture");
  const fixture = writeRegisteredFixture(root, firstSpec);
  appendRegisteredFixture(fixture.registryPath, { ...firstSpec, id: "duplicate-second-fixture", shortNameKo: "다른 이름" });
  assert.throws(() => recorder.readRegistry(fixture.registryPath), /SEMANTIC_DUPLICATE/);
});

test("registry reader rejects malformed momentum definitions instead of silently skipping them", (t) => {
  const root = fixtureDirectory(t);
  const invalidSignals = [
    { kind: "momentum" },
    { kind: "momentum", lookbackDays: 0 },
    { kind: "momentum", lookbackDays: 3651 },
    { kind: "momentum", lookbackDays: 1, ignored: true },
  ];
  invalidSignals.forEach((signal, index) => {
    const fixture = writeRegisteredFixture(path.join(root, String(index)), specFor("valid-momentum-fixture"));
    appendRegisteredFixture(fixture.registryPath, { ...specFor(`invalid-momentum-${index}`), signal });
    assert.throws(() => recorder.readRegistry(fixture.registryPath), /HYPOTHESIS_MOMENTUM_SIGNAL_INVALID/);
  });
});

test("annual alpha budget violations and missing policy fail before collection", async (t) => {
  const root = fixtureDirectory(t);
  const highAlphaSpec = { ...specFor("over-budget-alpha-fixture"), alphaSpent: 0.9 };
  const highAlpha = writeRegisteredFixture(path.join(root, "high-alpha"), highAlphaSpec);
  let requests = 0;
  await assert.rejects(recorder.recordFromFile(highAlpha.hypothesisPath, path.join(root, "high-alpha-data"), {
    registryPath: highAlpha.registryPath,
    now: new Date("2026-12-12T00:20:00.000Z"),
    fetcher: async () => { requests += 1; return []; },
  }), /ANNUAL_ALPHA_BUDGET_EXCEEDED:2026/);
  assert.equal(requests, 0, "over-budget alpha must be rejected before public candle requests");

  const combined = writeRegisteredFixture(path.join(root, "combined"), {
    ...specFor("first-alpha-allocation-fixture"),
    alphaSpent: 0.03,
  });
  appendRegisteredFixture(combined.registryPath, {
    ...specFor("second-alpha-allocation-fixture"),
    signal: { kind: "momentum", lookbackDays: 2 },
    alphaSpent: 0.02,
  });
  assert.equal(recorder.listReadyRegistrations(
    combined.registryPath,
    new Date("2026-12-12T00:20:00.000Z"),
  ).ready.length, 2, "allocations exactly at the annual limit remain valid");
  appendRegisteredFixture(combined.registryPath, {
    ...specFor("third-alpha-allocation-fixture"),
    signal: { kind: "momentum", lookbackDays: 3 },
    alphaSpent: 0.0001,
  });
  assert.throws(() => recorder.listReadyRegistrations(
    combined.registryPath,
    new Date("2026-12-12T00:20:00.000Z"),
  ), /ANNUAL_ALPHA_BUDGET_EXCEEDED:2026/);

  const evaluation = writeRegisteredFixture(path.join(root, "evaluation"));
  const dataDir = path.join(root, "evaluation-data");
  await recorder.recordFromFile(evaluation.hypothesisPath, dataDir, {
    registryPath: evaluation.registryPath,
    now: new Date("2026-12-12T00:20:00.000Z"),
    fetcher: syntheticFetcher(),
  });
  appendRegisteredFixture(evaluation.registryPath, {
    ...specFor("late-over-budget-allocation-fixture"),
    signal: { kind: "momentum", lookbackDays: 2 },
    alphaSpent: 0.9,
  });
  assert.throws(() => recorder.evaluateDirectory(dataDir, { registryPath: evaluation.registryPath }), /ANNUAL_ALPHA_BUDGET_EXCEEDED:2026/);

  fs.rmSync(path.join(path.dirname(highAlpha.registryPath), "programme.json"), { force: true });
  await assert.rejects(recorder.recordFromFile(highAlpha.hypothesisPath, path.join(root, "missing-policy-data"), {
    registryPath: highAlpha.registryPath,
    now: new Date("2026-12-12T00:20:00.000Z"),
    fetcher: async () => { requests += 1; return []; },
  }), /PROGRAMME_FILE_NOT_FOUND/);
  assert.equal(requests, 0, "missing annual policy must fail closed before public candle requests");
});

test("date and first-evaluable guards prevent fetching early or before registration eligibility", async (t) => {
  const root = fixtureDirectory(t);
  const fixture = writeRegisteredFixture(root);
  let requests = 0;
  const beforeWallClockCutoff = await recorder.recordFromFile(fixture.hypothesisPath, path.join(root, "before-cutoff"), {
    registryPath: fixture.registryPath,
    now: new Date("2026-12-09T12:00:00.000Z"),
    fetcher: async () => { requests += 1; return []; },
  });
  assert.deepEqual(beforeWallClockCutoff, { recorded: false, reason: "FETCH_DATE_NOT_REACHED" });
  const beforeFirstEvaluation = await recorder.recordFromFile(fixture.hypothesisPath, path.join(root, "before-first-date"), {
    registryPath: fixture.registryPath,
    now: new Date("2026-12-11T00:20:00.000Z"),
    fetcher: async () => { requests += 1; return []; },
  });
  assert.deepEqual(beforeFirstEvaluation, { recorded: false, reason: "FIRST_EVALUABLE_DATE_NOT_REACHED" });
  assert.equal(requests, 0);
});

test("first observation starts on the first fetchable signal date when registration predates the blind window", async (t) => {
  const root = fixtureDirectory(t);
  const spec = specFor("pre-blind-window-fixture-only");
  const fixture = writeRegisteredFixture(root, spec, "2026-11-29", "2026-11-28T23:00:00.000Z");
  let requests = 0;
  const fetcher = async (market, count, to) => {
    requests += 1;
    const marketIndex = spec.universe.indexOf(market);
    const lastDate = new Date(Date.parse(to.slice(0, 10) + "T00:00:00.000Z") - 86_400_000);
    return Array.from({ length: count }, (_, index) => {
      const date = new Date(lastDate.getTime() - index * 86_400_000).toISOString().slice(0, 10);
      const elapsed = Math.round((Date.parse(date + "T00:00:00.000Z") - Date.parse("2026-12-07T00:00:00.000Z")) / 86_400_000);
      return {
        candle_date_time_utc: date + "T00:00:00",
        trade_price: 100 + marketIndex * 10 + elapsed * (marketIndex + 1),
      };
    });
  };

  assert.deepEqual(await recorder.recordFromFile(fixture.hypothesisPath, path.join(root, "data"), {
    registryPath: fixture.registryPath,
    now: new Date("2026-12-09T00:20:00.000Z"),
    fetcher,
  }), { recorded: false, reason: "FETCH_DATE_NOT_REACHED" });
  assert.equal(requests, 0);

  const first = await recorder.recordFromFile(fixture.hypothesisPath, path.join(root, "data"), {
    registryPath: fixture.registryPath,
    now: new Date("2026-12-10T00:20:00.000Z"),
    fetcher,
  });
  assert.equal(first.recorded, true);
  assert.equal(first.signalDate, "2026-12-08");
  const status = recorder.evaluateDirectory(path.join(root, "data"), { registryPath: fixture.registryPath });
  assert.equal(status.firstEvaluableDate, "2026-11-29");
  assert.equal(status.firstRecordableSignalDate, "2026-12-08");
});

test("blind-window lookbacks make zero requests until the entire exact range is permitted", async (t) => {
  const root = fixtureDirectory(t);
  const blindSpec = {
    ...specFor("blind-lookback-fixture-only"),
    signal: { kind: "momentum", lookbackDays: 5 },
  };
  const blind = writeRegisteredFixture(path.join(root, "blind"), blindSpec, "2026-12-10");
  let blindRequests = 0;
  assert.deepEqual(await recorder.recordFromFile(blind.hypothesisPath, path.join(root, "blind-data"), {
    registryPath: blind.registryPath,
    now: new Date("2026-12-12T00:20:00.000Z"),
    fetcher: async () => { blindRequests += 1; return []; },
  }), { recorded: false, reason: "BLIND_LOOKBACK_WINDOW_NOT_CLEARED" });
  assert.equal(blindRequests, 0);

  const forwardSpec = {
    ...specFor("forward-lookback-fixture-only"),
    signal: { kind: "momentum", lookbackDays: 10 },
  };
  const forward = writeRegisteredFixture(
    path.join(root, "forward"),
    forwardSpec,
    "2026-12-10",
    "2026-12-09T23:00:00.000Z",
  );
  const forwardCalls = [];
  const fetcher = async (market, count, to) => {
    forwardCalls.push({ market, count, to });
    const marketIndex = forwardSpec.universe.indexOf(market);
    const slope = marketIndex + 1;
    const endDate = new Date(Date.parse(to.slice(0, 10) + "T00:00:00.000Z") - 86400000).toISOString().slice(0, 10);
    return Array.from({ length: count }, (_, index) => {
      const date = new Date(Date.parse(endDate + "T00:00:00.000Z") - index * 86400000).toISOString().slice(0, 10);
      const elapsed = Math.round((Date.parse(date + "T00:00:00.000Z") - Date.parse("2026-12-06T00:00:00.000Z")) / 86400000);
      return {
        candle_date_time_utc: date + "T00:00:00",
        trade_price: 100 + marketIndex * 30 + elapsed * slope,
      };
    });
  };
  const beforeFullRange = await recorder.recordFromFile(forward.hypothesisPath, path.join(root, "forward-data"), {
    registryPath: forward.registryPath,
    now: new Date("2026-12-17T00:20:00.000Z"),
    fetcher,
  });
  assert.deepEqual(beforeFullRange, { recorded: false, reason: "BLIND_LOOKBACK_WINDOW_NOT_CLEARED" });
  assert.equal(forwardCalls.length, 0);

  const afterFullRange = await recorder.recordFromFile(forward.hypothesisPath, path.join(root, "forward-data"), {
    registryPath: forward.registryPath,
    now: new Date("2026-12-18T00:20:00.000Z"),
    fetcher,
  });
  assert.equal(afterFullRange.recorded, true);
  assert.equal(afterFullRange.signalDate, "2026-12-16");
  assert.equal(forwardCalls.length, forwardSpec.universe.length);
  assert.ok(forwardCalls.every((call) => call.count === 12 && call.to === "2026-12-18T00:00:00Z"));
  const firstObservation = recorder.readObservationChain(
    path.join(root, "forward-data"),
    forward.registration,
    forward.registryPath,
  )[0];
  assert.equal(firstObservation.signalDate, "2026-12-16");
  assert.equal(firstObservation.firstEvaluableDate, "2026-12-10");
  assert.equal(recorder.evaluateDirectory(path.join(root, "forward-data"), { registryPath: forward.registryPath }).firstRecordableSignalDate, "2026-12-16");
});

test("fewer than twenty eligible markets append NO_DATA and later data resumes without backfill", async (t) => {
  const root = fixtureDirectory(t);
  const spec = { ...specFor("incomplete-range-fixture-only"), signal: { kind: "momentum", lookbackDays: 2 } };
  const fixture = writeRegisteredFixture(root, spec);
  const calls = [];
  const dataDir = path.join(root, "data");
  const first = await recorder.recordFromFile(fixture.hypothesisPath, dataDir, {
    registryPath: fixture.registryPath,
    now: new Date("2026-12-12T00:20:00.000Z"),
    fetcher: async (market, count, to) => {
      calls.push({ market, count, to });
      const marketIndex = fixture.spec.universe.indexOf(market);
      const dates = ["2026-12-11", ...(marketIndex >= 19 ? [] : ["2026-12-10"]), "2026-12-09", "2026-12-08"];
      return dates.map((date) => ({
        candle_date_time_utc: date + "T00:00:00",
        trade_price: 100 + marketIndex + (date === "2026-12-11" ? 3 : 0),
      }));
    },
  });
  assert.equal(first.recorded, true);
  const noDataRow = recorder.readObservationChain(dataDir, fixture.registration)[0];
  assert.equal(noDataRow.rowType, "NO_DATA");
  assert.equal(noDataRow.payload.eligibleMarkets.length, 19);
  assert.equal(noDataRow.payload.reason, "FEWER_THAN_20_ELIGIBLE_MARKETS");
  assert.equal(recorder.evaluateDirectory(dataDir, { registryPath: fixture.registryPath }).status, "NO_DATA");
  const resumed = await recorder.recordFromFile(fixture.hypothesisPath, dataDir, {
    registryPath: fixture.registryPath,
    now: new Date("2026-12-13T00:20:00.000Z"),
    fetcher: syntheticFetcher(),
  });
  assert.equal(resumed.recorded, true);
  const rows = recorder.readObservationChain(dataDir, fixture.registration);
  assert.deepEqual(rows.map((row) => row.rowType), ["NO_DATA", "OBSERVATION"]);
  assert.equal(recorder.evaluateDirectory(dataDir, { registryPath: fixture.registryPath }).noDataDays, 1);
  assert.equal(calls.length, fixture.spec.universe.length);
  assert.ok(calls.every((call) => call.count === 4 && call.to === "2026-12-12T00:00:00Z"));
});

test("a held and basket market carries for three missed closes and is valued at zero on the fourth", async (t) => {
  const root = fixtureDirectory(t);
  const fixture = writeRegisteredFixture(root, specFor("held-market-gap-fixture-only", 20));
  const dataDir = path.join(root, "data");
  const missingMarket = "KRW-X17";
  const fetcher = async (market, count, to) => {
    const index = fixture.spec.universe.indexOf(market);
    const toDate = to.slice(0, 10);
    const rows = [];
    for (let day = 8; day < Number(toDate.slice(-2)); day += 1) {
      const date = `2026-12-${String(day).padStart(2, "0")}`;
      if (market === missingMarket && day >= 11 && day <= 14) continue;
      rows.push({
        candle_date_time_utc: date + "T00:00:00",
        trade_price: 100 + index * 20 + (day - 8) * (index + 1),
      });
    }
    return rows.reverse().slice(0, count);
  };
  const dates = [
    ["2026-12-12T00:20:00.000Z", "2026-12-10"],
    ["2026-12-13T00:20:00.000Z", "2026-12-11"],
    ["2026-12-14T00:20:00.000Z", "2026-12-12"],
    ["2026-12-15T00:20:00.000Z", "2026-12-13"],
  ];
  for (const [now, signalDate] of dates) {
    const result = await recorder.recordFromFile(fixture.hypothesisPath, dataDir, {
      registryPath: fixture.registryPath,
      now: new Date(now),
      fetcher,
    });
    assert.equal(result.recorded, true);
    assert.equal(result.signalDate, signalDate);
  }
  const rows = recorder.readObservationChain(dataDir, fixture.registration);
  assert.equal(rows.length, 4);
  assert.ok(rows[0].payload.weights.find((row) => row.market === missingMarket).weight > 0);
  assert.ok(rows[0].payload.basketWeights.find((row) => row.market === missingMarket).weight > 0);
  assert.deepEqual(rows.map((row) => row.payload.marketState.find((state) => state.market === missingMarket).missingDays), [1, 2, 3, 4]);
  assert.deepEqual(rows.map((row) => row.payload.dailyReturns.find((value) => value.market === missingMarket).value), [0, 0, 0, -1]);
  assert.equal(rows[3].payload.marketState.find((state) => state.market === missingMarket).lastClose, 0);
  assert.equal(rows[3].payload.closingWeights.find((row) => row.market === missingMarket).weight, 0);
  assert.equal(rows[3].payload.droppedMarkets, 1);
  assert.equal(rows[3].payload.gapMarketDays, 4);
});

test("missing data for a market outside every held basket does not count as held gap or drop it", async (t) => {
  const root = fixtureDirectory(t);
  const fixture = writeRegisteredFixture(root, specFor("unheld-market-gap-fixture-only", 20));
  const dataDir = path.join(root, "data");
  const missingMarket = "KRW-X17";
  const feed = (to, unavailableDates) => async (market, count) => {
    const index = fixture.spec.universe.indexOf(market);
    const lastDay = Number(to.slice(8, 10)) - 1;
    const rows = [];
    for (let day = 8; day <= lastDay; day += 1) {
      if (market === missingMarket && unavailableDates.has(day)) continue;
      rows.push({
        candle_date_time_utc: `2026-12-${String(day).padStart(2, "0")}T00:00:00`,
        trade_price: 100 + index * 20 + (day - 8) * (index + 1),
      });
    }
    return rows.reverse().slice(0, count);
  };
  await recorder.recordFromFile(fixture.hypothesisPath, dataDir, {
    registryPath: fixture.registryPath,
    now: new Date("2026-12-12T00:20:00.000Z"),
    fetcher: feed("2026-12-12T00:00:00Z", new Set([10])),
  });
  const second = await recorder.recordFromFile(fixture.hypothesisPath, dataDir, {
    registryPath: fixture.registryPath,
    now: new Date("2026-12-13T00:20:00.000Z"),
    fetcher: feed("2026-12-13T00:00:00Z", new Set([10, 11, 12])),
  });
  assert.equal(second.recorded, true);
  const rows = recorder.readObservationChain(dataDir, fixture.registration);
  assert.equal(rows[0].payload.eligibleMarkets.length, fixture.spec.universe.length - 1);
  assert.equal(rows[0].payload.weights.find((row) => row.market === missingMarket).weight, 0);
  assert.equal(rows[1].payload.marketState.find((row) => row.market === missingMarket).missingDays, 0);
  assert.equal(rows[1].payload.marketState.find((row) => row.market === missingMarket).dropped, false);
  assert.equal(rows[1].payload.gapMarketDays, 0);
  assert.equal(rows[1].payload.droppedMarkets, 0);
});

test("a PASS with any NO_DATA row is always held for review", () => {
  assert.equal(recorder.withMissingDataReview("PASS", 0), "PASS");
  assert.equal(recorder.withMissingDataReview("PASS", 1), "PASS_PENDING_REVIEW");
  assert.equal(recorder.withMissingDataReview("NOT_PASSED", 1), "NOT_PASSED");
});

test("record stores a reproducible ranked portfolio outcome and evaluate hashes its projection", async (t) => {
  const root = fixtureDirectory(t);
  const fixture = writeRegisteredFixture(root);
  const dataDir = path.join(root, "data", fixture.spec.id);
  const requestCursors = [];
  const first = await recorder.recordFromFile(fixture.hypothesisPath, dataDir, {
    registryPath: fixture.registryPath,
    now: new Date("2026-12-12T00:20:00.000Z"),
    fetcher: async (market, count, to) => {
      requestCursors.push(to);
      return syntheticFetcher()(market, count, to);
    },
  });
  assert.equal(first.recorded, true);
  assert.equal(first.signalDate, "2026-12-10");
  assert.equal(requestCursors.length, fixture.spec.universe.length);
  assert.ok(requestCursors.every((cursor) => cursor === "2026-12-12T00:00:00Z"));
  const firstRows = recorder.readObservationChain(dataDir, fixture.registration, fixture.registryPath);
  assert.equal(firstRows.length, 1);
  assert.equal(firstRows[0].payload.ranks[0].market, "KRW-X17");
  assert.equal(firstRows[0].payload.weights.filter((row) => row.weight > 0).length, 7);
  const expectedRandomControl = recorder.rankRandomControl(fixture.spec, fixture.registration.hypothesisSha256, first.signalDate);
  assert.equal(firstRows[0].schemaVersion, 4);
  assert.equal(firstRows[0].payload.randomControl.version, recorder.RANDOM_CONTROL_VERSION);
  assert.equal(firstRows[0].payload.randomControl.seed, expectedRandomControl.seed);
  assert.deepEqual(firstRows[0].payload.randomControl.ranks, expectedRandomControl.ranks);
  assert.equal(new Set(expectedRandomControl.ranks.map((row) => row.market)).size, fixture.spec.universe.length);
  assert.equal(firstRows[0].payload.randomControl.weights.filter((row) => row.weight > 0).length, 7);
  assert.ok(Math.abs(firstRows[0].payload.randomControl.turnover - 1) < 1e-12);
  assert.ok(Math.abs(firstRows[0].payload.randomControl.transactionCost - 0.0015) < 1e-12);
  assert.equal(firstRows[0].payload.pairedNetExcess,
    firstRows[0].payload.netExcess - firstRows[0].payload.randomControl.netExcess);
  assert.ok(Math.abs(firstRows[0].payload.turnover - 1) < 1e-12);
  assert.ok(Math.abs(firstRows[0].payload.transactionCost - 0.0015) < 1e-12);
  assert.equal(firstRows[0].payload.outcomeCloseDate, "2026-12-11");

  const second = await recorder.recordFromFile(fixture.hypothesisPath, dataDir, {
    registryPath: fixture.registryPath,
    now: new Date("2026-12-13T00:20:00.000Z"),
    fetcher: syntheticFetcher(),
  });
  assert.equal(second.recorded, true);
  assert.equal(second.signalDate, "2026-12-11");
  const rows = recorder.readObservationChain(dataDir, fixture.registration, fixture.registryPath);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].payload.rebalance, false);
  assert.equal(rows[1].payload.turnover, 0);
  assert.equal(rows[1].payload.transactionCost, 0);
  assert.equal(rows[1].payload.randomControl.turnover, 0);
  assert.equal(rows[1].payload.randomControl.transactionCost, 0);

  const status = recorder.evaluateDirectory(dataDir, { registryPath: fixture.registryPath });
  const { statusSha256, ...statusBody } = status;
  assert.equal(statusSha256, sha256(Buffer.from(recorder.canonicalJson(statusBody), "utf8")));
  assert.equal(status.days, 2);
  assert.equal(status.status, "NOT_PASSED");
  assert.equal(status.equalWeightStatus, "NOT_PASSED");
  assert.equal(status.equalWeightFirstPassDay, status.firstPassDay);
  assert.equal(status.compositeFirstPassDay, null);
  assert.equal(status.matchedRandomRankingEProcess.status, "NOT_PASSED");
  assert.equal(status.matchedRandomRankingEProcess.threshold, 1 / fixture.spec.alphaSpent);
  assert.equal(status.method.matchedRandomControl.version, recorder.RANDOM_CONTROL_VERSION);
  assert.match(status.method.matchedRandomControl.passPolicy, /both-equal-weight-and-matched-random-eprocesses/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, "status.json"), "utf8")).statusSha256, statusSha256);
});

test("the matched random ranking is deterministic by hypothesis, signal date, and control version", (t) => {
  const root = fixtureDirectory(t);
  const fixture = writeRegisteredFixture(root);
  const first = recorder.rankRandomControl(fixture.spec, fixture.registration.hypothesisSha256, "2026-12-10");
  const repeat = recorder.rankRandomControl(fixture.spec, fixture.registration.hypothesisSha256, "2026-12-10");
  const nextDate = recorder.rankRandomControl(fixture.spec, fixture.registration.hypothesisSha256, "2026-12-11");
  assert.deepEqual(repeat, first);
  assert.notEqual(nextDate.seed, first.seed);
  assert.deepEqual(first.ranks.map((row) => row.rank).sort((a, b) => a - b), Array.from({ length: 21 }, (_, index) => index + 1));
  assert.deepEqual(new Set(first.ranks.map((row) => row.market)), new Set(fixture.spec.universe));
});

test("a composite PASS requires both anytime-valid evidence processes to pass", () => {
  assert.equal(recorder.combinePassStatus({ status: "PASS" }, { status: "PASS" }), "PASS");
  assert.equal(recorder.combinePassStatus({ status: "PASS" }, { status: "NOT_PASSED" }), "NOT_PASSED");
  assert.equal(recorder.combinePassStatus({ status: "NOT_PASSED" }, { status: "PASS" }), "NOT_PASSED");
  assert.equal(recorder.combinePassStatus({ status: "NOT_PASSED" }, { status: "NOT_PASSED" }), "NOT_PASSED");
  const positive = Array.from({ length: 365 }, (_, index) => Math.sin(index * 1.7) * 0.02 + (index >= 20 ? 0.01 : 0));
  const inconclusive = Array.from({ length: 365 }, (_, index) => Math.sin(index * 1.7) * 0.02 + (index >= 20 ? 0.001 : 0));
  const alphaSpent = 0.0125;
  const candidatePass = recorder.evaluateEProcess(positive, alphaSpent);
  const controlPass = recorder.evaluateEProcess(positive, alphaSpent);
  const controlNotPassed = recorder.evaluateEProcess(inconclusive, alphaSpent);
  assert.equal(candidatePass.status, "PASS");
  assert.equal(controlPass.status, "PASS");
  assert.equal(controlNotPassed.status, "NOT_PASSED");
  assert.equal(recorder.combinePassStatus(candidatePass, controlPass), "PASS");
  assert.equal(recorder.combinePassStatus(candidatePass, controlNotPassed), "NOT_PASSED");
  assert.equal(recorder.compositeFirstPassDay(
    { status: "PASS", firstPassDay: 23 },
    { status: "PASS", firstPassDay: 41 },
  ), 41);
  assert.equal(recorder.compositeFirstPassDay(candidatePass, controlNotPassed), null);
});

test("hold-period weights drift with realized returns and rebalance turnover uses the drifted holdings", async (t) => {
  const root = fixtureDirectory(t);
  const markets = ["KRW-AAA", "KRW-BBB", "KRW-CCC", "KRW-DDD", "KRW-EEE", "KRW-FFF", ...Array.from({ length: 15 }, (_, index) => `KRW-X${String(index).padStart(2, "0")}`)];
  const spec = { ...specFor("weight-drift-fixture-only", 2), universe: markets };
  const fixture = writeRegisteredFixture(root, spec);
  const dataDir = path.join(root, "data", fixture.spec.id);
  const closes = {
    "2026-12-09": { "KRW-AAA": 100, "KRW-BBB": 100, "KRW-CCC": 100, "KRW-DDD": 100, "KRW-EEE": 100, "KRW-FFF": 100 },
    "2026-12-10": { "KRW-AAA": 200, "KRW-BBB": 150, "KRW-CCC": 120, "KRW-DDD": 110, "KRW-EEE": 105, "KRW-FFF": 101 },
    "2026-12-11": { "KRW-AAA": 200, "KRW-BBB": 180, "KRW-CCC": 120, "KRW-DDD": 110, "KRW-EEE": 105, "KRW-FFF": 101 },
    "2026-12-12": { "KRW-AAA": 220, "KRW-BBB": 180, "KRW-CCC": 180, "KRW-DDD": 121, "KRW-EEE": 105, "KRW-FFF": 101 },
    "2026-12-13": { "KRW-AAA": 220, "KRW-BBB": 180, "KRW-CCC": 180, "KRW-DDD": 121, "KRW-EEE": 105, "KRW-FFF": 101 },
  };
  for (const values of Object.values(closes)) for (const market of markets.slice(6)) values[market] = 100;
  const fetcher = async (market, count, to) => Object.entries(closes)
    .filter(([date]) => date < to.slice(0, 10))
    .sort(([left], [right]) => right.localeCompare(left))
    .slice(0, count)
    .map(([date, values]) => ({ candle_date_time_utc: date + "T00:00:00", trade_price: values[market] }));

  for (const now of ["2026-12-12T00:20:00.000Z", "2026-12-13T00:20:00.000Z", "2026-12-14T00:20:00.000Z"]) {
    const result = await recorder.recordFromFile(fixture.hypothesisPath, dataDir, {
      registryPath: fixture.registryPath,
      now: new Date(now),
      fetcher,
    });
    assert.equal(result.recorded, true);
  }

  const rows = recorder.readObservationChain(dataDir, fixture.registration, fixture.registryPath);
  const [first, second, third] = rows.map((row) => row.payload);
  assert.equal(first.rebalance, true);
  assert.equal(second.rebalance, false);
  assert.equal(third.rebalance, true);
  assert.ok(Math.abs(first.weights.find((row) => row.market === "KRW-AAA").weight - 1 / 7) < 1e-12);
  assert.ok(Math.abs(first.weights.find((row) => row.market === "KRW-BBB").weight - 1 / 7) < 1e-12);

  const secondStartA = second.weights.find((row) => row.market === "KRW-AAA").weight;
  const secondStartB = second.weights.find((row) => row.market === "KRW-BBB").weight;
  assert.ok(Math.abs(secondStartA - 5 / 36) < 1e-12);
  assert.ok(Math.abs(secondStartB - 1 / 6) < 1e-12);
  assert.notEqual(secondStartA, first.weights.find((row) => row.market === "KRW-AAA").weight);
  assert.equal(second.turnover, 0, "carrying the drifted portfolio between rebalance dates incurs no turnover");

  const selected = third.weights.filter((row) => row.weight > 0).map((row) => row.market);
  assert.ok(selected.includes("KRW-AAA") && selected.includes("KRW-CCC"));
  assert.equal(selected.length, 7);
  const expectedTurnover = third.weights.reduce((sum, row, index) => sum + Math.abs(row.weight - second.closingWeights[index].weight), 0);
  assert.ok(Math.abs(third.turnover - expectedTurnover) < 1e-12, "turnover is measured from the prior close's drifted weights");
  assert.ok(Math.abs(third.transactionCost - 0.0015 * expectedTurnover) < 1e-12);
  assert.ok(Math.abs(first.randomControl.turnover - 1) < 1e-12);
  assert.equal(second.randomControl.turnover, 0);
  assert.equal(second.randomControl.transactionCost, 0);
  assert.ok(third.randomControl.turnover >= 0);
  assert.ok(Math.abs(third.randomControl.transactionCost - 0.0015 * third.randomControl.turnover) < 1e-12);
});

test("retries are idempotent and missed dates recover from fetched closes", async (t) => {
  const root = fixtureDirectory(t);
  const fixture = writeRegisteredFixture(root);
  const dataDir = path.join(root, "data", fixture.spec.id);
  let requests = 0;
  const requested = [];
  const fetcher = async (...args) => { requests += 1; requested.push(args); return syntheticFetcher()(...args); };
  const first = await recorder.recordFromFile(fixture.hypothesisPath, dataDir, {
    registryPath: fixture.registryPath,
    now: new Date("2026-12-12T00:20:00.000Z"),
    fetcher,
  });
  assert.equal(first.recorded, true);
  const callsBeforeRetry = requests;
  const retry = await recorder.recordFromFile(fixture.hypothesisPath, dataDir, {
    registryPath: fixture.registryPath,
    now: new Date("2026-12-12T00:25:00.000Z"),
    fetcher,
  });
  assert.deepEqual(retry, { recorded: false, reason: "OBSERVATION_ALREADY_CURRENT" });
  assert.equal(requests, callsBeforeRetry);
  const missedDir = path.join(root, "missed");
  const recovered = await recorder.recordFromFile(fixture.hypothesisPath, missedDir, {
    registryPath: fixture.registryPath,
    now: new Date("2026-12-13T00:20:00.000Z"),
    fetcher,
  });
  assert.equal(recovered.recorded, true);
  assert.ok(requested.slice(callsBeforeRetry).every(([, count, to]) => count === 4 && to.startsWith("2026-12-13")));
  assert.deepEqual(recorder.readObservationChain(missedDir, fixture.registration).map((row) => row.signalDate), ["2026-12-10", "2026-12-11"]);
});

test("a same-day retry rebuilds a missing status from an existing observation without fetching", async (t) => {
  const root = fixtureDirectory(t);
  const fixture = writeRegisteredFixture(root);
  const dataRoot = path.join(root, "data");
  const dataDir = path.join(dataRoot, fixture.spec.id);
  const now = new Date("2026-12-12T00:20:00.000Z");
  const first = await recorder.recordFromFile(fixture.hypothesisPath, dataDir, {
    registryPath: fixture.registryPath,
    now,
    fetcher: syntheticFetcher(),
  });
  assert.equal(first.recorded, true);
  assert.equal(fs.existsSync(path.join(dataDir, recorder.STATUS_FILE)), false);
  const before = fs.readFileSync(path.join(dataDir, recorder.RECORD_FILE));
  const result = await recorder.runRegistered(dataRoot, {
    registryPath: fixture.registryPath,
    now,
    fetcher: async () => { throw new Error("UNEXPECTED_FETCH"); },
  });
  assert.equal(result.results[0].reason, "OBSERVATION_ALREADY_CURRENT");
  assert.equal(result.results[0].evaluation.observationCount, 1);
  assert.equal(fs.existsSync(path.join(dataDir, recorder.STATUS_FILE)), true);
  assert.deepEqual(fs.readFileSync(path.join(dataDir, recorder.RECORD_FILE)), before);
});

test("a regressed clock cannot recompute a status using a future observation", async (t) => {
  const root = fixtureDirectory(t);
  const fixture = writeRegisteredFixture(root);
  const dataRoot = path.join(root, "data");
  const dataDir = path.join(dataRoot, fixture.spec.id);
  for (const date of ["2026-12-12T00:20:00.000Z", "2026-12-13T00:20:00.000Z"]) {
    await recorder.runRegistered(dataRoot, { registryPath: fixture.registryPath, now: new Date(date), fetcher: syntheticFetcher() });
  }
  const before = fs.readFileSync(path.join(dataDir, recorder.STATUS_FILE));
  await assert.rejects(recorder.runRegistered(dataRoot, {
    registryPath: fixture.registryPath,
    now: new Date("2026-12-12T00:25:00.000Z"),
    fetcher: async () => { throw new Error("UNEXPECTED_FETCH"); },
  }), /OBSERVATION_CLOCK_REGRESSION/);
  assert.deepEqual(fs.readFileSync(path.join(dataDir, recorder.STATUS_FILE)), before);
});

test("a later hypothesis failure leaves earlier completed observations available for diagnostics", async (t) => {
  const root = fixtureDirectory(t);
  const firstSpec = specFor("partial-first-fixture");
  const fixture = writeRegisteredFixture(root, firstSpec);
  const secondSpec = { ...specFor("partial-second-fixture"), signal: { kind: "momentum", lookbackDays: 2 } };
  appendRegisteredFixture(fixture.registryPath, secondSpec);
  const dataRoot = path.join(root, "data");
  const normalFetcher = syntheticFetcher();
  let requests = 0;
  const fetcher = async (...args) => {
    requests += 1;
    if (requests > firstSpec.universe.length) throw new Error("SYNTHETIC_SECOND_HYPOTHESIS_FAILURE");
    return normalFetcher(...args);
  };
  await assert.rejects(recorder.runRegistered(dataRoot, {
    registryPath: fixture.registryPath,
    now: new Date("2026-12-12T00:20:00.000Z"),
    fetcher,
  }), /SYNTHETIC_SECOND_HYPOTHESIS_FAILURE/);
  const observations = recorder.readObservationChain(path.join(dataRoot, firstSpec.id), fixture.registration);
  assert.equal(observations.length, 1);
  assert.equal(observations[0].signalDate, "2026-12-10");
  assert.equal(fs.existsSync(path.join(dataRoot, secondSpec.id, recorder.RECORD_FILE)), false);
  const retry = await recorder.runRegistered(dataRoot, {
    registryPath: fixture.registryPath,
    now: new Date("2026-12-12T00:25:00.000Z"),
    fetcher: normalFetcher,
  });
  assert.equal(retry.results[0].recorded, false);
  assert.equal(retry.results[0].reason, "OBSERVATION_ALREADY_CURRENT");
  assert.equal(retry.results[0].evaluation.observationCount, 1);
  assert.equal(retry.results[1].recorded, true);
  assert.equal(recorder.readObservationChain(path.join(dataRoot, firstSpec.id), fixture.registration).length, 1);
});

test("terminal E1 verdicts and retirement stop future market-data access", async (t) => {
  const root = fixtureDirectory(t);
  const fixture = writeRegisteredFixture(root);
  const registrationRow = JSON.parse(fs.readFileSync(fixture.registryPath, "utf8").trimEnd());
  const verdictBody = {
    schemaVersion: 1,
    sequence: 2,
    rowType: "VERDICT",
    id: fixture.spec.id,
    recordedAtUtc: "2026-12-21T01:00:00.000Z",
    previousRowSha256: registrationRow.rowSha256,
    payload: {
      evidenceEvaluatedAtUtc: "2026-12-21T00:30:00.000Z",
      evidenceSha256: "a".repeat(64),
      look: "look-1",
      lookDate: "2026-12-20",
      resultCode: "FAIL",
    },
  };
  const verdictRow = { ...verdictBody, rowSha256: sha256(Buffer.from(recorder.canonicalJson(verdictBody), "utf8")) };
  fs.appendFileSync(fixture.registryPath, recorder.canonicalJson(verdictRow) + "\n");
  refreshSyntheticRegistryCheckpoint(fixture.registryPath);
  const registrations = recorder.readRegistry(fixture.registryPath);
  assert.equal(registrations[0].active, false);
  let requests = 0;
  const outcome = await recorder.recordFromFile(fixture.hypothesisPath, path.join(root, "terminal"), {
    registryPath: fixture.registryPath,
    now: new Date("2026-12-22T00:20:00.000Z"),
    fetcher: async () => { requests += 1; return []; },
  });
  assert.deepEqual(outcome, { recorded: false, reason: "HYPOTHESIS_NOT_ACTIVE" });
  assert.equal(requests, 0);

  const retirementDir = path.join(root, "retired-fixture");
  const retired = writeRegisteredFixture(retirementDir, specFor("retired-fixture-only"));
  const registeredRow = JSON.parse(fs.readFileSync(retired.registryPath, "utf8").trimEnd());
  const retirementBody = {
    schemaVersion: 1,
    sequence: 2,
    rowType: "RETIRED",
    id: retired.spec.id,
    recordedAtUtc: "2026-12-10T12:00:00.000Z",
    previousRowSha256: registeredRow.rowSha256,
    payload: { reason: "temporary test fixture retirement" },
  };
  const retirementRow = { ...retirementBody, rowSha256: sha256(Buffer.from(recorder.canonicalJson(retirementBody), "utf8")) };
  fs.appendFileSync(retired.registryPath, recorder.canonicalJson(retirementRow) + "\n");
  refreshSyntheticRegistryCheckpoint(retired.registryPath);
  assert.equal(recorder.readRegistry(retired.registryPath)[0].active, false);
});

test("registry reader rejects a validly hashed later verdict when the first look is unresolved", (t) => {
  const root = fixtureDirectory(t);
  const fixture = writeRegisteredFixture(root);
  const registered = JSON.parse(fs.readFileSync(fixture.registryPath, "utf8").trimEnd());
  const body = {
    schemaVersion: 1,
    sequence: 2,
    rowType: "VERDICT",
    id: fixture.spec.id,
    recordedAtUtc: "2027-01-20T01:00:00.000Z",
    previousRowSha256: registered.rowSha256,
    payload: {
      evidenceEvaluatedAtUtc: "2027-01-20T00:30:00.000Z",
      evidenceSha256: "a".repeat(64),
      look: "look-2",
      lookDate: "2027-01-20",
      resultCode: "NO_INFORMATION_YET",
    },
  };
  const row = { ...body, rowSha256: sha256(Buffer.from(recorder.canonicalJson(body), "utf8")) };
  fs.appendFileSync(fixture.registryPath, recorder.canonicalJson(row) + "\n");
  assert.throws(() => recorder.readRegistry(fixture.registryPath), /VERDICT_LOOK_OUT_OF_ORDER/);
  const firstBody = {
    ...body,
    recordedAtUtc: "2026-12-20T01:00:00.000Z",
    payload: { ...body.payload, look: "look-1", lookDate: "2026-12-20", evidenceEvaluatedAtUtc: "2026-12-20T00:30:00.000Z" },
  };
  const firstRow = { ...firstBody, rowSha256: sha256(Buffer.from(recorder.canonicalJson(firstBody), "utf8")) };
  const secondBody = { ...body, sequence: 3, previousRowSha256: firstRow.rowSha256 };
  const secondRow = { ...secondBody, rowSha256: sha256(Buffer.from(recorder.canonicalJson(secondBody), "utf8")) };
  fs.writeFileSync(fixture.registryPath, [registered, firstRow, secondRow].map((entry) => recorder.canonicalJson(entry)).join("\n") + "\n");
  refreshSyntheticRegistryCheckpoint(fixture.registryPath);
  assert.equal(recorder.readRegistry(fixture.registryPath)[0].verdicts.length, 2);
});

test("registry reader rejects a validly hashed event timestamp earlier than its predecessor", (t) => {
  const fixture = writeRegisteredFixture(fixtureDirectory(t));
  const other = { ...specFor("different-fixture"), signal: { kind: "momentum", lookbackDays: 2 } };
  appendRegisteredFixture(fixture.registryPath, other, "2026-12-10", "2026-12-09T22:59:59.999Z");
  assert.throws(() => recorder.readRegistry(fixture.registryPath), /REGISTRY_TIMESTAMP_REGRESSED/);
});

test("unsupported registered signals and observations past the last look never fetch", async (t) => {
  const root = fixtureDirectory(t);
  const unsupportedSpec = { ...specFor("unsupported-fixture-only"), signal: { kind: "low_volatility", lookbackDays: 20 } };
  const unsupported = writeRegisteredFixture(root, unsupportedSpec);
  assert.equal(unsupported.registration.supported, false);
  const firstRow = JSON.parse(fs.readFileSync(unsupported.registryPath, "utf8").trimEnd());
  const supportedSpec = specFor("supported-fixture-only");
  const supportedHypothesisText = recorder.canonicalJson(supportedSpec) + "\n";
  const supportedPayload = {
    hypothesisSha256: sha256(Buffer.from(supportedHypothesisText, "utf8")),
    kContribution: supportedSpec.kContribution,
    alphaSpent: supportedSpec.alphaSpent,
    hold: supportedSpec.hold,
    universe: supportedSpec.universe,
    firstEvaluableDate: "2026-12-10",
    shortNameKo: supportedSpec.shortNameKo,
    signal: supportedSpec.signal,
    looks: supportedSpec.looks,
  };
  const supportedBody = {
    schemaVersion: 1,
    sequence: 2,
    rowType: "REGISTERED",
    id: supportedSpec.id,
    recordedAtUtc: "2026-12-09T23:00:00.000Z",
    previousRowSha256: firstRow.rowSha256,
    payload: supportedPayload,
  };
  const supportedRow = { ...supportedBody, rowSha256: sha256(Buffer.from(recorder.canonicalJson(supportedBody), "utf8")) };
  fs.appendFileSync(unsupported.registryPath, recorder.canonicalJson(supportedRow) + "\n");
  refreshSyntheticRegistryCheckpoint(unsupported.registryPath);
  const ready = recorder.listReadyRegistrations(unsupported.registryPath, new Date("2026-12-12T00:20:00.000Z"));
  assert.deepEqual(ready.ready.map((registration) => registration.spec.id), [supportedSpec.id]);
  assert.equal(ready.reason, null);
  let requests = 0;
  assert.deepEqual(await recorder.recordRegistered(unsupported.registration, path.join(root, "unsupported"), {
    registryPath: unsupported.registryPath,
    now: new Date("2026-12-12T00:20:00.000Z"),
    fetcher: async () => { requests += 1; return []; },
  }), { recorded: false, reason: "HYPOTHESIS_SIGNAL_OR_UNIVERSE_UNSUPPORTED" });

  const cutoffSpec = {
    ...specFor("look-cutoff-fixture-only"),
    looks: [{ id: "only-look", date: "2026-12-20" }],
  };
  const cutoff = writeRegisteredFixture(path.join(root, "cutoff"), cutoffSpec, "2026-12-10");
  assert.deepEqual(await recorder.recordFromFile(cutoff.hypothesisPath, path.join(root, "after-look"), {
    registryPath: cutoff.registryPath,
    now: new Date("2026-12-22T00:20:00.000Z"),
    fetcher: async () => { requests += 1; return []; },
  }), { recorded: false, reason: "DECLARED_LOOK_WINDOW_CLOSED" });
  assert.equal(requests, 0);
});

test("edited or reordered observation rows fail hash-chain validation", async (t) => {
  const root = fixtureDirectory(t);
  const fixture = writeRegisteredFixture(root);
  const dataDir = path.join(root, "data", fixture.spec.id);
  for (const now of ["2026-12-12T00:20:00.000Z", "2026-12-13T00:20:00.000Z"]) {
    await recorder.recordFromFile(fixture.hypothesisPath, dataDir, {
      registryPath: fixture.registryPath,
      now: new Date(now),
      fetcher: syntheticFetcher(),
    });
  }
  const filePath = path.join(dataDir, recorder.RECORD_FILE);
  const original = fs.readFileSync(filePath, "utf8");
  const lines = original.trimEnd().split("\n");
  const edited = JSON.parse(lines[0]);
  edited.payload.netExcess += 0.01;
  const editedPath = path.join(root, "edited");
  fs.mkdirSync(editedPath);
  fs.writeFileSync(path.join(editedPath, recorder.RECORD_FILE), recorder.canonicalJson(edited) + "\n" + lines[1] + "\n");
  assert.throws(() => recorder.readObservationChain(editedPath, fixture.registration, fixture.registryPath), /OBSERVATION_ROW_HASH_MISMATCH/);
  const reorderedPath = path.join(root, "reordered");
  fs.mkdirSync(reorderedPath);
  fs.writeFileSync(path.join(reorderedPath, recorder.RECORD_FILE), lines.reverse().join("\n") + "\n");
  assert.throws(() => recorder.readObservationChain(reorderedPath, fixture.registration, fixture.registryPath), /OBSERVATION_CHAIN_LINK_INVALID|OBSERVATION_ROW_INVALID/);
});

test("rehashed control edits are rejected by deterministic semantic validation", async (t) => {
  const root = fixtureDirectory(t);
  const fixture = writeRegisteredFixture(root);
  const dataDir = path.join(root, "data", fixture.spec.id);
  await recorder.recordFromFile(fixture.hypothesisPath, dataDir, {
    registryPath: fixture.registryPath,
    now: new Date("2026-12-12T00:20:00.000Z"),
    fetcher: syntheticFetcher(),
  });
  const filePath = path.join(dataDir, recorder.RECORD_FILE);
  const row = JSON.parse(fs.readFileSync(filePath, "utf8").trimEnd());
  row.payload.randomControl.netExcess += 0.01;
  const { rowSha256: ignored, ...body } = row;
  row.rowSha256 = sha256(Buffer.from(recorder.canonicalJson(body), "utf8"));
  fs.writeFileSync(filePath, recorder.canonicalJson(row) + "\n");
  assert.throws(() => recorder.readObservationChain(dataDir, fixture.registration, fixture.registryPath), /OBSERVATION_RANDOM_CONTROL_METRIC_MISMATCH:netExcess/);
});

test("the combined baseline/adaptive e-process matches the synthetic F2b null and alternative behavior", () => {
  const nullPasses = syntheticPassCount(0, 20, 200);
  const alternativePasses = syntheticPassCount(0.04, 20, 200);
  assert.equal(nullPasses, 0, "null synthetic paths must not pass in 200 runs");
  assert.ok(alternativePasses > 0, "IC 0.04 / hold 20 synthetic alternatives should pass at a nonzero rate");
});

test("the workflow readiness query requires an anchored registry and is a no-op before the fetch date", (t) => {
  const root = fixtureDirectory(t);
  const absentRegistry = path.join(root, "missing-events.jsonl");
  assert.throws(() => recorder.listReadyRegistrations(absentRegistry, new Date("2026-12-20T00:20:00.000Z")), /REGISTRY_FILE_MISSING/);
  const emptyRegistry = path.join(root, "empty", "events.jsonl");
  fs.mkdirSync(path.dirname(emptyRegistry), { recursive: true });
  fs.writeFileSync(emptyRegistry, "", { mode: 0o600 });
  refreshSyntheticRegistryCheckpoint(emptyRegistry);
  assert.deepEqual(recorder.listReadyRegistrations(emptyRegistry, new Date("2026-12-20T00:20:00.000Z")), {
    ready: [],
    reason: "NO_ELIGIBLE_REGISTERED_HYPOTHESIS",
  });
  assert.deepEqual(recorder.listReadyRegistrations(emptyRegistry, new Date("2026-12-09T12:00:00.000Z")), {
    ready: [],
    reason: "FETCH_DATE_NOT_REACHED",
  });
});

test("the hosted workflow is schedule-only, main-ref-only, and cannot write repository content", () => {
  const workflow = fs.readFileSync(path.join(__dirname, "../.github/workflows/research-cross-section.yml"), "utf8").replace(/\r\n/g, "\n");
  assert.match(workflow, /schedule:[\s\S]*cron: "17 0 \* \* \*"/);
  assert.doesNotMatch(workflow, /workflow_dispatch:/, "a manually selected non-main ref could supply an edited workflow file");
  assert.match(workflow, /if: github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /runs-on: ubuntu-latest/);
  assert.match(workflow, /permissions: \{\}/);
  assert.match(workflow, /record:[\s\S]*permissions:\n\s+actions: read\n\s+contents: read/);
  assert.doesNotMatch(workflow, /:\s*write\b/);
  assert.match(workflow, /workflows\/research-cross-section\.yml\/runs\?branch=main&status=success/);
  assert.match(workflow, /head_branch == "main" and \.conclusion == "success"/);
  assert.match(workflow, /Latest successful main run .* has no unexpired recorder checkpoint; refusing to reset history\./);
  assert.match(workflow, /actions\/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093/);
  assert.match(workflow, /actions\/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02/);
  assert.match(workflow, /name: Preserve failed-run diagnostic evidence\s+if: failure\(\)\s+uses: actions\/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02/);
  assert.match(workflow, /name: alpha-lab-cross-section-failed-attempt-\$\{\{ github\.run_attempt \}\}/);
  assert.match(workflow, /Verify restored checkpoint provenance/);
  assert.match(workflow, /RECORDER_CHECKPOINT_PROVENANCE_INVALID/);
  assert.match(workflow, /gh run view "\$PREVIOUS_RUN_ID" --log/);
  assert.match(workflow, /verifyCheckpointTips\(process\.env\.DATA_DIR/);
  assert.match(workflow, /GITHUB_STEP_SUMMARY/);
  assert.ok(workflow.indexOf("Verify external anchor from the previous run") < workflow.indexOf("Record eligible registered hypotheses"));
  assert.ok(workflow.indexOf("Publish the checkpoint anchor") < workflow.indexOf("Persist the cumulative data"));
  assert.match(workflow, /protocol: 'main-run-artifact-v1'/);
  assert.match(workflow, /retention-days: 90/);
  assert.doesNotMatch(workflow, /DATA_BRANCH|refs\/heads\/alpha-lab-cross-section-data|git push/);
  assert.match(workflow, /scripts\/alpha-lab\/cross-section\.js', 'ready/);
  assert.doesNotMatch(workflow, /self-hosted|wrangler|deploy|release|secrets\./i);
  assert.match(workflow, /actions\/checkout@11d5960a326750d5838078e36cf38b85af677262/);
  assert.match(workflow, /actions\/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020/);
  assert.match(workflow, /ref: \$\{\{ github\.sha \}\}/);
  assert.match(workflow, /persist-credentials: false/);
});

test("bounded-loss process controls skewed nulls separately for both evidence streams", () => {
  const scenarios = [
    { probability: 0.02, loss: 0.5, days: 400 },
    { probability: 0.01, loss: 1, days: 500 },
    { probability: 0.01, loss: 1, days: 1000 },
    { probability: 0.05, loss: 0.2, days: 400 },
    // This distribution remains inside the registered -0.1 loss bound, so its
    // empirical crossing rate tests the betting process itself, not the review gate.
    { probability: 0.05, loss: 0.09, days: 1000 },
  ];
  const replications = 1000;
  const alpha = 0.05;
  for (const [scenarioIndex, { probability, loss, days }] of scenarios.entries()) {
    const gain = probability * loss / (1 - probability);
    const autoPasses = { equalWeight: 0, pairedRandom: 0 };
    const crossings = { equalWeight: 0, pairedRandom: 0 };
    let flooredEqualWeight = 0;
    let flooredPairedRandom = 0;
    for (let seed = 0; seed < replications; seed += 1) {
      // Independent deterministic streams model the two separately tested
      // components and avoid treating a shared result as two confirmations.
      const equalRandom = mulberry32(1083 + scenarioIndex * 100003 + seed * 2);
      const pairedRandom = mulberry32(1084 + scenarioIndex * 100003 + seed * 2);
      const equalValues = Array.from({ length: days }, () => equalRandom() < probability ? -loss : gain);
      const pairedValues = Array.from({ length: days }, () => pairedRandom() < probability ? -loss : gain);
      const equalResult = recorder.evaluateEProcess(equalValues, alpha);
      const pairedResult = recorder.evaluateEProcess(pairedValues, alpha);
      if (equalResult.firstPassDay !== null) crossings.equalWeight += 1;
      if (pairedResult.firstPassDay !== null) crossings.pairedRandom += 1;
      if (equalResult.status === "PASS") autoPasses.equalWeight += 1;
      if (pairedResult.status === "PASS") autoPasses.pairedRandom += 1;
      if (equalResult.flooredDays > 0) flooredEqualWeight += 1;
      if (pairedResult.flooredDays > 0) flooredPairedRandom += 1;
    }
    const maxPasses = Math.floor(replications * alpha);
    assert.ok(autoPasses.equalWeight <= maxPasses,
      `equal-weight automatic false-pass count ${autoPasses.equalWeight}/${replications} for ${JSON.stringify({ probability, loss, days })}`);
    assert.ok(autoPasses.pairedRandom <= maxPasses,
      `paired-random automatic false-pass count ${autoPasses.pairedRandom}/${replications} for ${JSON.stringify({ probability, loss, days })}`);
    if (loss <= 0.1) {
      assert.ok(crossings.equalWeight <= maxPasses,
        `equal-weight empirical crossing count ${crossings.equalWeight}/${replications} exceeds alpha for in-bound null`);
      assert.ok(crossings.pairedRandom <= maxPasses,
        `paired-random empirical crossing count ${crossings.pairedRandom}/${replications} exceeds alpha for in-bound null`);
      assert.equal(flooredEqualWeight, 0);
      assert.equal(flooredPairedRandom, 0);
    } else {
      assert.ok(flooredEqualWeight > 0, "equal-weight samples must exercise the below-bound review path");
      assert.ok(flooredPairedRandom > 0, "paired-random samples must exercise the below-bound review path");
      assert.ok(autoPasses.equalWeight <= crossings.equalWeight);
      assert.ok(autoPasses.pairedRandom <= crossings.pairedRandom);
    }
  }

  const adversarial = [...Array.from({ length: 20 }, (_, index) => index % 2 ? -0.00001 : 0.00001), -1, ...Array(400).fill(0.01)];
  const equalResult = recorder.evaluateEProcess(adversarial, alpha);
  const pairedResult = recorder.evaluateEProcess([...adversarial], alpha);
  for (const result of [equalResult, pairedResult]) {
    assert.equal(result.flooredDays, 1);
    assert.notEqual(result.firstPassDay, null, "the post-shock gains should exercise an otherwise crossing path");
    assert.equal(result.status, "PASS_PENDING_REVIEW");
  }
  assert.equal(recorder.combinePassStatus(equalResult, pairedResult), "PASS_PENDING_REVIEW");
});

test("observation timestamp cannot precede the settled outcome close", async (t) => {
  const root = fixtureDirectory(t);
  const fixture = writeRegisteredFixture(root);
  const dataDir = path.join(root, "data", fixture.spec.id);
  await recorder.recordFromFile(fixture.hypothesisPath, dataDir, {
    registryPath: fixture.registryPath,
    now: new Date("2026-12-12T00:20:00.000Z"),
    fetcher: syntheticFetcher(),
  });
  const filePath = path.join(dataDir, recorder.RECORD_FILE);
  const row = JSON.parse(fs.readFileSync(filePath, "utf8").trimEnd());
  row.recordedAtUtc = "2026-12-12T00:14:59.000Z";
  const { rowSha256: ignored, ...body } = row;
  row.rowSha256 = sha256(Buffer.from(recorder.canonicalJson(body), "utf8"));
  fs.writeFileSync(filePath, recorder.canonicalJson(row) + "\n");
  assert.throws(() => recorder.readObservationChain(dataDir, fixture.registration, fixture.registryPath), /OBSERVATION_RECORDED_BEFORE_SETTLEMENT/);
});

test("observation chain rejects a regressed recording timestamp", async (t) => {
  const root = fixtureDirectory(t);
  const fixture = writeRegisteredFixture(root);
  const dataDir = path.join(root, "data", fixture.spec.id);
  for (const date of ["2026-12-12T00:20:00.000Z", "2026-12-13T00:20:00.000Z"]) {
    await recorder.recordFromFile(fixture.hypothesisPath, dataDir, {
      registryPath: fixture.registryPath,
      now: new Date(date),
      fetcher: syntheticFetcher(),
    });
  }
  const filePath = path.join(dataDir, recorder.RECORD_FILE);
  const rows = fs.readFileSync(filePath, "utf8").trimEnd().split("\n").map(JSON.parse);
  rows[0].recordedAtUtc = "2026-12-14T00:20:00.000Z";
  const { rowSha256: firstHash, ...firstBody } = rows[0];
  rows[0].rowSha256 = sha256(Buffer.from(recorder.canonicalJson(firstBody), "utf8"));
  rows[1].previousRowSha256 = rows[0].rowSha256;
  const { rowSha256: secondHash, ...secondBody } = rows[1];
  rows[1].rowSha256 = sha256(Buffer.from(recorder.canonicalJson(secondBody), "utf8"));
  fs.writeFileSync(filePath, rows.map(recorder.canonicalJson).join("\n") + "\n");
  assert.throws(() => recorder.readObservationChain(dataDir, fixture.registration, fixture.registryPath), /OBSERVATION_TIMESTAMP_REGRESSED/);
});

test("stored closes stay immutable when upstream revises a value", (t) => {
  const root = fixtureDirectory(t);
  const first = new Map([["KRW-BTC", new Map([["2026-12-06", 100]])]]);
  recorder.persistCloses(root, first, "2026-12-10T00:20:00.000Z");
  const original = fs.readFileSync(path.join(root, "closes.jsonl"), "utf8");
  const changed = new Map([["KRW-BTC", new Map([["2026-12-06", 101], ["2026-12-07", 102]])]]);
  const stored = recorder.persistCloses(root, changed, "2026-12-11T00:20:00.000Z");
  assert.equal(stored.get("KRW-BTC").get("2026-12-06"), 100);
  assert.ok(fs.readFileSync(path.join(root, "closes.jsonl"), "utf8").startsWith(original));
  const revision = JSON.parse(fs.readFileSync(path.join(root, "revisions.jsonl"), "utf8").trim());
  assert.equal(revision.storedClose, 100);
  assert.equal(revision.observedClose, 101);
});

test("stored closes reject partial writes and concurrent writers", (t) => {
  const root = fixtureDirectory(t);
  const fetched = new Map([["KRW-BTC", new Map([["2026-12-06", 100]])]]);
  fs.writeFileSync(path.join(root, "closes.jsonl"), "{");
  assert.throws(() => recorder.persistCloses(root, fetched, "2026-12-10T00:20:00.000Z"), /CLOSES_STORE_TRUNCATED/);
  fs.unlinkSync(path.join(root, "closes.jsonl"));
  fs.writeFileSync(path.join(root, "closes.lock"), "occupied");
  assert.throws(() => recorder.persistCloses(root, fetched, "2026-12-10T00:20:00.000Z"), /CLOSES_WRITER_LOCKED/);
  assert.equal(fs.readFileSync(path.join(root, "closes.lock"), "utf8"), "occupied");
});

test("missed days recover only from stored closes and retry without duplication", async (t) => {
  const root = fixtureDirectory(t);
  const fixture = writeRegisteredFixture(root);
  const dataDir = path.join(root, "data", fixture.spec.id);
  const prices = new Map();
  for (const [index, market] of fixture.spec.universe.entries()) {
    const days = new Map();
    for (let day = 8; day <= 12; day++) days.set(`2026-12-${String(day).padStart(2, "0")}`, 100 + index * 30 + (day - 8) * (index + 1));
    prices.set(market, days);
  }
  recorder.persistCloses(dataDir, prices, "2026-12-13T00:20:00.000Z");
  const now = new Date("2026-12-13T00:20:00.000Z");
  const first = await recorder.recordFromFile(fixture.hypothesisPath, dataDir, { registryPath: fixture.registryPath, now, fetcher: syntheticFetcher() });
  assert.equal(first.recorded, true);
  const rows = recorder.readObservationChain(dataDir, fixture.registration);
  assert.deepEqual(rows.map((row) => row.signalDate), ["2026-12-10", "2026-12-11"]);
  assert.equal(rows[0].recordedAtUtc, now.toISOString());
  const retry = await recorder.recordFromFile(fixture.hypothesisPath, dataDir, { registryPath: fixture.registryPath, now, fetcher: async () => { throw new Error("UNEXPECTED_FETCH"); } });
  assert.equal(retry.reason, "OBSERVATION_ALREADY_CURRENT");
  assert.equal(recorder.readObservationChain(dataDir, fixture.registration).length, 2);
});

test("malformed provider response refuses the entire staged recovery", async (t) => {
  const root = fixtureDirectory(t);
  const fixture = writeRegisteredFixture(root);
  const dataDir = path.join(root, "data", fixture.spec.id);
  const prices = new Map();
  for (const [index, market] of fixture.spec.universe.entries()) {
    const days = new Map();
    for (let day = 8; day <= 11; day++) days.set(`2026-12-${String(day).padStart(2, "0")}`, 100 + index * 30 + (day - 8) * (index + 1));
    prices.set(market, days);
  }
  recorder.persistCloses(dataDir, prices, "2026-12-12T00:20:00.000Z");
  await assert.rejects(recorder.recordFromFile(fixture.hypothesisPath, dataDir, {
    registryPath: fixture.registryPath,
    now: new Date("2026-12-14T00:20:00.000Z"),
    fetcher: async () => ({}),
  }), /UPBIT_CANDLE_PAGE_INVALID/);
  assert.equal(fs.existsSync(path.join(dataDir, recorder.RECORD_FILE)), false);
});

test("external checkpoint anchor rejects a deleted tail and altered close store", (t) => {
  const root = fixtureDirectory(t);
  const directory = path.join(root, "hypothesis");
  fs.mkdirSync(directory);
  const record = path.join(directory, "observations.jsonl");
  const first = { signalDate: "2026-12-10", rowSha256: "a".repeat(64) };
  const second = { signalDate: "2026-12-11", rowSha256: "b".repeat(64) };
  fs.writeFileSync(record, JSON.stringify(first) + "\n" + JSON.stringify(second) + "\n");
  fs.writeFileSync(path.join(directory, "closes.jsonl"), "original\n");
  const anchor = recorder.checkpointTips(root);
  assert.equal(anchor.hypothesis.recordTipSha256, "b".repeat(64));
  assert.equal(anchor.hypothesis.lastSignalDate, "2026-12-11");
  assert.doesNotThrow(() => recorder.verifyCheckpointTips(root, anchor));
  fs.writeFileSync(record, JSON.stringify(first) + "\n");
  assert.throws(() => recorder.verifyCheckpointTips(root, anchor), /CHECKPOINT_EXTERNAL_ANCHOR_MISMATCH/);
  fs.writeFileSync(record, JSON.stringify(first) + "\n" + JSON.stringify(second) + "\n");
  fs.writeFileSync(path.join(directory, "closes.jsonl"), "altered\n");
  assert.throws(() => recorder.verifyCheckpointTips(root, anchor), /CHECKPOINT_EXTERNAL_ANCHOR_MISMATCH/);
});

test("a fully lost asset has zero closing weight while the remaining book survives", () => {
  const markets = ["KRW-AAA", "KRW-BBB"];
  const weights = new Map([["KRW-AAA", 0.5], ["KRW-BBB", 0.5]]);
  const returns = new Map([["KRW-AAA", -1], ["KRW-BBB", 0]]);
  const closing = recorder.driftWeightsAfterReturns(markets, weights, returns, -0.5, "BOOK_INVALID");
  assert.equal(closing.get("KRW-AAA"), 0);
  assert.equal(closing.get("KRW-BBB"), 1);
  assert.throws(() => recorder.driftWeightsAfterReturns(markets, weights, new Map([["KRW-AAA", -1.01], ["KRW-BBB", 0]]), -0.505, "BOOK_INVALID"), /BOOK_INVALID/);
  assert.throws(() => recorder.driftWeightsAfterReturns(markets, weights, new Map([["KRW-AAA", -1], ["KRW-BBB", -1]]), -1, "BOOK_INVALID"), /BOOK_INVALID/);
});

test("fewer than 20 registered markets cannot trigger a recorder fetch", async (t) => {
  const root = fixtureDirectory(t);
  const spec = { ...specFor("small-universe"), universe: specFor().universe.slice(0, 19) };
  const fixture = writeRegisteredFixture(root, spec);
  let requests = 0;
  const result = await recorder.runRegistered(path.join(root, "data"), {
    registryPath: fixture.registryPath,
    now: new Date("2026-12-12T00:20:00.000Z"),
    fetcher: async () => { requests += 1; return []; },
  });
  assert.deepEqual(result, { run: "NOOP", reason: "NO_ELIGIBLE_REGISTERED_HYPOTHESIS" });
  assert.equal(requests, 0);
  assert.equal(fixture.registration.supported, false);
  assert.doesNotThrow(() => recorder.validateHypothesis({ ...spec, universe: specFor().universe.slice(0, 20) }));
});

test("a missing market carries its last close for three days then loses its value", () => {
  let state = { lastClose: 100, missingDays: 0 };
  for (let day = 1; day <= 3; day++) {
    state = recorder.valueMarketClose(state.lastClose, null, state.missingDays);
    assert.equal(state.dailyReturn, 0);
    assert.equal(state.lastClose, 100);
    assert.equal(state.missingDays, day);
    assert.equal(state.dropped, false);
  }
  const recovered = recorder.valueMarketClose(state.lastClose, 80, state.missingDays);
  assert.ok(Math.abs(recovered.dailyReturn + 0.2) < 1e-12);
  assert.equal(recovered.missingDays, 0);
  const dropped = recorder.valueMarketClose(state.lastClose, null, state.missingDays);
  assert.equal(dropped.dailyReturn, -1);
  assert.equal(dropped.dropped, true);
  assert.throws(() => recorder.valueMarketClose(dropped.lastClose, 90, dropped.missingDays), /MARKET_ALREADY_DROPPED/);
  assert.throws(() => recorder.valueMarketClose(100, 0, 0), /MARKET_CLOSE_INVALID/);
});

function checkpointSelectorFixture(t) {
  const { spawnSync } = require("node:child_process");
  const workflow = require("js-yaml").load(fs.readFileSync(path.join(__dirname, "../.github/workflows/research-cross-section.yml"), "utf8"));
  const script = workflow.jobs.record.steps.find((step) => step.id === "previous").run;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "checkpoint-choice-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const marker = path.join(root, "research/alpha-lab/cross-section-genesis.json");
  fs.mkdirSync(path.dirname(marker), { recursive: true });
  fs.mkdirSync(path.join(root, "scripts/alpha-lab"), { recursive: true });
  fs.copyFileSync(path.join(__dirname, "../scripts/alpha-lab/cross-section.js"), path.join(root, "scripts/alpha-lab/cross-section.js"));
  fs.copyFileSync(path.join(__dirname, "../scripts/alpha-lab/registry.js"), path.join(root, "scripts/alpha-lab/registry.js"));
  const syntheticRegistry = path.join(root, "research/alpha-lab/registry/events.jsonl");
  fs.mkdirSync(path.dirname(syntheticRegistry), { recursive: true });
  fs.writeFileSync(syntheticRegistry, Buffer.alloc(0), { mode: 0o600 });
  refreshSyntheticRegistryCheckpoint(syntheticRegistry);
  fs.writeFileSync(path.join(root, "gh"), '#!/bin/sh\ncase "$2" in *artifacts*) echo "$ARTIFACTS";; */attempts/*) echo "$PRIOR_ATTEMPT";; *) echo "$RUNS";; esac\n', { mode: 0o700 });
  const boot = { state: "UNINITIALIZED" };
  const pinned = { state: "INITIALIZED", schemaVersion: 1, repositoryId: "42", workflowId: "7", genesisRunId: "10", registrySequence: 0, registryHeadSha256: ZERO_SHA256, ownerApprovedAtUtc: "2026-12-01T00:00:00Z" };
  const prev = { id: 10, workflow_id: 7, run_number: 1, head_branch: "main", conclusion: "success" };
  function select(mark, number, runs, eligible = "false", attempt = 1, priorConclusion = "failure", artifacts = { artifacts: [{ name: "alpha-lab-cross-section-data", expired: false }] }) {
    fs.writeFileSync(marker, JSON.stringify(mark));
    return spawnSync("bash", ["-c", script], { cwd: root, env: { ...process.env,
      PATH: root + path.delimiter + process.env.PATH, GITHUB_RUN_ID: "20", GITHUB_RUN_NUMBER: String(number),
      GITHUB_RUN_ATTEMPT: String(attempt), PRIOR_ATTEMPT: JSON.stringify({ id: 20, run_number: number, status: "completed", conclusion: priorConclusion }), GITHUB_REPOSITORY_ID: "42", GITHUB_REPOSITORY: "test/test",
      GITHUB_OUTPUT: path.join(root, "output"), ELIGIBLE: eligible,
      RUNS: JSON.stringify({ workflow_runs: runs }), ARTIFACTS: JSON.stringify(artifacts),
    } });
  }
  return { boot, pinned, prev, root, select };
}

test("checkpoint selection rejects lost history before artifact restore", { skip: process.platform === "win32" }, (t) => {
  const { boot, pinned, prev, root, select } = checkpointSelectorFixture(t);
  assert.equal(select(boot, 1, []).status, 0);
  assert.notEqual(select(boot, 1, [], "true").status, 0);
  assert.notEqual(select(boot, 2, []).status, 0);
  assert.notEqual(select(pinned, 2, []).status, 0);
  assert.equal(select(pinned, 2, [prev]).status, 0);
  assert.equal(select(pinned, 2, [prev], "false", 2).status, 0);
  assert.notEqual(select(pinned, 2, [prev], "false", 2, "success").status, 0);
  assert.notEqual(select(pinned, 3, [prev], "false", 2).status, 0);
  assert.equal(select(boot, 1, [], "false", 2).status, 0);
  assert.notEqual(select(boot, 1, [], "false", 2, "success").status, 0);
  assert.notEqual(select(pinned, 3, [prev]).status, 0);
  assert.notEqual(select(pinned, 2, [{ ...prev, id: 9 }]).status, 0);
  assert.notEqual(select({}, 1, []).status, 0);
  const fixture = writeRegisteredFixture(path.join(root, "research/alpha-lab/registry"));
  const row = JSON.parse(fs.readFileSync(fixture.registryPath, "utf8"));
  const anchored = {...pinned, registrySequence: 1, registryHeadSha256: row.rowSha256};
  assert.equal(select(anchored, 2, [prev]).status, 0);
  assert.notEqual(select({...anchored, registryHeadSha256: "f".repeat(64)}, 2, [prev]).status, 0);
  fs.writeFileSync(fixture.registryPath, "");
  assert.notEqual(select(anchored, 2, [prev]).status, 0);
});

test("checkpoint selection rejects a predecessor from a different workflow id", { skip: process.platform === "win32" }, (t) => {
  const { pinned, prev, select } = checkpointSelectorFixture(t);
  const result = select(pinned, 2, [{ ...prev, workflow_id: 8 }]);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout.toString(), /RECORDER_PREDECESSOR_MISSING/);
});

test("an uninitialized genesis marker rejects any existing successful predecessor", { skip: process.platform === "win32" }, (t) => {
  const { boot, prev, select } = checkpointSelectorFixture(t);
  // Run number 1 passes the UNINITIALIZED bootstrap gate, ensuring the test reaches
  // the separate guard that forbids adopting any pre-existing successful run.
  const result = select(boot, 1, [prev]);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout.toString(), /RECORDER_UNEXPECTED_RUN/);
});

test("checkpoint selection fails closed when the immediate predecessor artifact is missing or expired", { skip: process.platform === "win32" }, (t) => {
  const { pinned, prev, select } = checkpointSelectorFixture(t);
  for (const artifacts of [{ artifacts: [] }, { artifacts: [{ name: "alpha-lab-cross-section-data", expired: true }] }]) {
    const result = select(pinned, 2, [prev], "false", 1, "failure", artifacts);
    assert.notEqual(result.status, 0);
    assert.match(result.stdout.toString(), /no unexpired recorder checkpoint; refusing to reset history/);
  }
});


test("registry anchor must match a validated historical chain prefix", (t) => {
  const root = fixtureDirectory(t);
  const fixture = writeRegisteredFixture(root);
  const rows = fs.readFileSync(fixture.registryPath, "utf8").trimEnd().split("\n").map(JSON.parse);
  assert.equal(recorder.verifyRegistryAnchor(fixture.registryPath, 0, ZERO_SHA256, "2026-12-09T00:00:00Z"), true);
  assert.equal(recorder.verifyRegistryAnchor(fixture.registryPath, 1, rows[0].rowSha256, "2026-12-10T00:00:00Z"), true);
  assert.throws(() => recorder.verifyRegistryAnchor(fixture.registryPath, 0, ZERO_SHA256, "2026-12-10T00:00:00Z"), /REGISTRY_ANCHOR_OLD_REGISTRATION/);
  assert.throws(() => recorder.verifyRegistryAnchor(fixture.registryPath, 1, "f".repeat(64), "2026-12-10T00:00:00Z"), /REGISTRY_ANCHOR_MISMATCH/);
  assert.throws(() => recorder.verifyRegistryAnchor(fixture.registryPath, 2, rows[0].rowSha256, "2026-12-10T00:00:00Z"), /REGISTRY_ANCHOR_MISMATCH/);
  const corrupted = {...rows[0], payload: {...rows[0].payload, hold: 999}};
  fs.writeFileSync(fixture.registryPath, recorder.canonicalJson(corrupted) + "\n");
  assert.throws(() => recorder.verifyRegistryAnchor(fixture.registryPath, 1, rows[0].rowSha256, "2026-12-10T00:00:00Z"), /REGISTRY_ROW_HASH_MISMATCH/);
});
});

test("E3 refuses registry reads when O_NOFOLLOW is unavailable", {skip: supportsNoFollow}, (t) => {
  const root = fixtureDirectory(t);
  const registryPath = path.join(root, "events.jsonl");
  fs.writeFileSync(registryPath, Buffer.alloc(0), {mode: 0o600});
  refreshSyntheticRegistryCheckpoint(registryPath);
  assert.throws(() => recorder.readRegistry(registryPath), /REGISTRY_NOFOLLOW_UNAVAILABLE/);
});
