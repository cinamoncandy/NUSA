"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");

const {
  FIRST_HELD_DAY,
  FIRST_SIGNAL_DAY,
  LOOKS,
  MARKETS,
  addDays,
  assertLookTime,
  buildSeries,
  countSwitches,
  createIndeterminateLedgerRecord,
  createResultLedgerRecord,
  drawSchedule,
  evaluateLook,
  fetchDataset,
  fetchMarketCandles,
  formatLedgerComment,
  hashedEnvelope,
  parseLedgerComments,
  runLook,
  serializeJson,
  sha256,
  validateLedgerRecord,
  validateLookProgress,
  validatePriorComputations,
  validateSourceRun,
} = require("../scripts/alpha-lab/breadth-look.js");

function makeReturns(parts) {
  return parts.flatMap(([days, value]) => Array(days).fill(value));
}

function makeCandles(returns, { marketCount = MARKETS.length, historyDays = 150, initialClose = 100 } = {}) {
  const candlesByMarket = new Map();
  const historyStart = addDays(FIRST_SIGNAL_DAY, -(historyDays - 1));
  for (const market of MARKETS.slice(0, marketCount)) {
    let close = initialClose;
    const candles = new Map();
    for (let index = 0; index < historyDays; index += 1) {
      const date = addDays(historyStart, index);
      if (index > 0) close *= 1.001;
      candles.set(date, close);
    }
    for (let index = 0; index < returns.length; index += 1) {
      close *= 1 + returns[index];
      candles.set(addDays(FIRST_HELD_DAY, index), close);
    }
    candlesByMarket.set(market, candles);
  }
  return candlesByMarket;
}

function makeFlatCandles(heldDays, options) {
  return makeCandles(Array(heldDays).fill(0), options);
}

function buildAtLook(candles, lookName) {
  return buildSeries(candles, lookName);
}

function makeLookFixture(directory, fetchedAt, candlesByMarket) {
  const candleDirectory = path.join(directory, "candles");
  fs.mkdirSync(candleDirectory, { recursive: true });
  const files = [];
  for (const market of MARKETS) {
    const candles = candlesByMarket.get(market) || new Map();
    const rows = [...candles.entries()].map(([date, close]) => ({ date, close }));
    const buffer = Buffer.from(serializeJson(rows));
    const file = `candles/${market}.json`;
    fs.writeFileSync(path.join(directory, file), buffer);
    files.push({ market, file, sha256: sha256(buffer) });
  }
  const manifest = hashedEnvelope({ schemaVersion: 1, fetchedAt, source: "synthetic-test", files });
  fs.writeFileSync(path.join(directory, "manifest.json"), serializeJson(manifest));
}

function makeSourceRun(runId, { branch = "main", path = ".github/workflows/research-breadth-look.yml", event = "workflow_dispatch" } = {}) {
  return {
    id: Number(runId),
    event,
    path,
    name: "Registered breadth staged look",
    head_branch: branch,
    head_repository: { full_name: "cinamoncandy/NUSA" },
    head_sha: String(runId).padStart(40, "0"),
    validatedMainSha: "f".repeat(40),
    status: "completed",
    conclusion: "success",
  };
}

function makeLedgerRecord(lookName, outcome, runId = 1) {
  const manifestEnvelope = hashedEnvelope({ schemaVersion: 1, files: [] });
  const resultEnvelope = hashedEnvelope({
    schemaVersion: 1,
    study: "RESEARCH_PREREG_BREADTH_FILTER_2026-11-25",
    look: lookName,
    outcome,
    runAt: LOOKS[lookName].runAt,
    computedAt: LOOKS[lookName].runAt,
    manifestSha256: manifestEnvelope.sha256,
    metrics: { syntheticFixture: true },
  });
  return createResultLedgerRecord({
    lookName,
    manifestEnvelope,
    resultEnvelope,
    sourceRun: makeSourceRun(runId),
    recordedAt: new Date(Date.parse(LOOKS[lookName].runAt) + 60000).toISOString(),
  });
}

test("registered market set is fixed and unique", () => {
  assert.equal(MARKETS.length, 56);
  assert.equal(new Set(MARKETS).size, MARKETS.length);
  assert.equal(MARKETS.includes("KRW-BTC"), true);
});

test("placebo schedules preserve H, total switches from initial cash, and availability", () => {
  const availability = [true, true, true, true];
  const startsCash = drawSchedule(availability, 2, 3, () => 0, new Map());
  const startsInvested = drawSchedule(availability, 2, 3, () => 0xffffffff, new Map());
  assert.equal(startsCash[0], false);
  assert.equal(startsInvested[0], true);
  for (const schedule of [startsCash, startsInvested]) {
    assert.equal(schedule.filter(Boolean).length, 2);
    assert.equal(countSwitches(schedule), 3);
    assert.ok(schedule.every((value, index) => !value || availability[index]));
  }
});

test("the switch count includes an initial cash-to-invested entry", () => {
  assert.equal(countSwitches([]), 0);
  assert.equal(countSwitches([false, false]), 0);
  assert.equal(countSwitches([true, true]), 1);
  assert.equal(countSwitches([true, false, true]), 3);
});

test("Upbit fetch paginates older candles using the previous page's oldest UTC day", async (t) => {
  const market = MARKETS[0];
  const fetchedAt = "2027-01-05T04:00:00.000Z";
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(fetchedAt) });
  const firstDates = Array.from({ length: 80 }, (_, index) => addDays("2027-01-04", -index));
  const secondDates = Array.from({ length: 100 }, (_, index) => addDays(firstDates.at(-1), -(index + 1)));
  const rows = (dates) => dates.map((date) => ({
    market,
    candle_date_time_utc: `${date}T00:00:00Z`,
    trade_price: 100,
  }));
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(new URL(url));
    const body = calls.length === 1 ? rows(firstDates) : rows(secondDates);
    return { ok: true, status: 200, json: async () => body };
  };

  const candles = await fetchMarketCandles(market, fetchedAt, fetchImpl, "L30");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].searchParams.get("to"), "2027-01-05T00:00:00.000Z");
  assert.equal(calls[1].searchParams.get("to"), `${firstDates.at(-1)}T00:00:00.000Z`);
  assert.equal(candles.length, 180);
  assert.equal(candles[0].date, secondDates.at(-1));
  assert.equal(candles.at(-1).date, firstDates[0]);
});

test("a delayed L30 fetch never requests candles after the L30 held window", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-02-05T04:00:00.000Z") });
  const market = MARKETS[0];
  const requested = [];
  const fetchImpl = async (url) => {
    requested.push(new URL(url));
    const rows = Array.from({ length: 200 }, (_, index) => ({
      market,
      candle_date_time_utc: `${addDays(LOOKS.L30.lastHeldDay, -index)}T00:00:00Z`,
      trade_price: 100,
    }));
    return { ok: true, status: 200, json: async () => rows };
  };
  const candles = await fetchMarketCandles(market, "2027-02-05T04:00:00.000Z", fetchImpl, "L30");
  assert.equal(requested[0].searchParams.get("to"), "2027-01-05T00:00:00.000Z");
  assert.ok(candles.every((candle) => candle.date <= LOOKS.L30.lastHeldDay));
});

test("each delayed look requests no newer than its own final held day", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-07-01T04:00:00.000Z") });
  for (const [lookName, look] of Object.entries(LOOKS)) {
    const requests = [];
    const fetchImpl = async (url) => {
      const request = new URL(url);
      requests.push(request);
      const cursorDay = request.searchParams.get("to").slice(0, 10);
      const rows = Array.from({ length: 200 }, (_, index) => ({
        market: MARKETS[0],
        candle_date_time_utc: `${addDays(cursorDay, -index - 1)}T00:00:00Z`,
        trade_price: 100,
      }));
      return { ok: true, status: 200, json: async () => rows };
    };
    const candles = await fetchMarketCandles(MARKETS[0], "2027-07-01T04:00:00.000Z", fetchImpl, lookName);
    assert.equal(requests[0].searchParams.get("to"), `${addDays(look.lastHeldDay, 1)}T00:00:00.000Z`);
    assert.ok(candles.every((candle) => candle.date <= look.lastHeldDay));
  }
});

test("a response containing candles beyond the selected look is refused", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-02-05T04:00:00.000Z") });
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => [{ market: MARKETS[0], candle_date_time_utc: "2027-01-05T00:00:00Z", trade_price: 100 }],
  });
  await assert.rejects(() => fetchMarketCandles(MARKETS[0], "2027-02-05T04:00:00.000Z", fetchImpl, "L30"), /CANDLE_AFTER_LOOK_WINDOW/);
});

test("the look rejects a dataset containing a candle after its held window", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-breadth-window-"));
  try {
    const now = Date.parse("2027-02-05T04:00:00.000Z");
    t.mock.timers.enable({ apis: ["Date"], now });
    const candles = makeFlatCandles(LOOKS.L30.heldDays);
    candles.get(MARKETS[0]).set(addDays(LOOKS.L30.lastHeldDay, 1), 100);
    makeLookFixture(directory, new Date(now).toISOString(), candles);
    assert.throws(() => runLook(directory, "L30"), /CANDLE_AFTER_LOOK_WINDOW/);
    assert.equal(fs.existsSync(path.join(directory, "results", "L30.json")), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("a fixed-market HTTP 404 fails the fetch instead of silently omitting that market", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-05T04:00:00.000Z") });
  await assert.rejects(
    () => fetchMarketCandles(MARKETS[0], "2027-01-05T04:00:00.000Z", async () => ({
      ok: false,
      status: 404,
      json: async () => ({ error: { message: "Market not found" } }),
    }), "L30"),
    /UPBIT_HTTP_404/,
  );
});

test("an empty successful response fails instead of silently omitting a fixed market", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-05T04:00:00.000Z") });
  await assert.rejects(
    () => fetchMarketCandles(MARKETS[0], "2027-01-05T04:00:00.000Z", async () => ({
      ok: true,
      status: 200,
      json: async () => [],
    }), "L30"),
    /UPBIT_EMPTY_MARKET_HISTORY/,
  );
});

test("a later-stage fetch is refused before that stage's deadline without network access", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-breadth-fetch-unopened-"));
  const directory = path.join(root, "data");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(LOOKS.L60.runAt) - 1 });
  let requests = 0;
  await assert.rejects(() => fetchDataset(directory, { lookName: "L60", fetchImpl: async () => { requests += 1; return {}; } }), /LOOK_NOT_YET_OPEN/);
  assert.equal(requests, 0);
  assert.equal(fs.existsSync(directory), false);
});

test("a direct fetch cannot use a fabricated future fetch time to bypass the look deadline", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(LOOKS.L60.runAt) - 1 });
  let requests = 0;
  await assert.rejects(() => fetchMarketCandles(MARKETS[0], LOOKS.L60.runAt, async () => {
    requests += 1;
    return { ok: true, status: 200, json: async () => [] };
  }, "L60"), /LOOK_NOT_YET_OPEN/);
  assert.equal(requests, 0);
});

test("a future fetch timestamp is refused even after the look has opened", async (t) => {
  const now = Date.parse(LOOKS.L30.runAt);
  t.mock.timers.enable({ apis: ["Date"], now });
  let requests = 0;
  await assert.rejects(() => fetchMarketCandles(MARKETS[0], new Date(now + 1).toISOString(), async () => {
    requests += 1;
    return {};
  }, "L30"), /FETCH_TIME_IN_FUTURE/);
  assert.equal(requests, 0);
});

test("a fetch without a named look fails before creating files or requesting data", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-breadth-fetch-unnamed-"));
  const directory = path.join(root, "data");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let requests = 0;
  await assert.rejects(() => fetchDataset(directory, { lookName: "", fetchImpl: async () => { requests += 1; return {}; } }), /UNKNOWN_LOOK/);
  assert.equal(requests, 0);
  assert.equal(fs.existsSync(directory), false);
});

test("date guard refuses each registered look until its run time", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(LOOKS.L30.runAt) - 1 });
  for (const [lookName, look] of Object.entries(LOOKS)) {
    const runAt = Date.parse(look.runAt);
    t.mock.timers.setTime(runAt - 1);
    assert.throws(() => assertLookTime(lookName), /LOOK_NOT_YET_OPEN/);
    t.mock.timers.setTime(runAt);
    assert.equal(assertLookTime(lookName), look);
  }
});

test("early look command checks the date before reading its directory", (t) => {
  const absentDirectory = path.join(os.tmpdir(), "nusa-breadth-look-missing-input");
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(LOOKS.L30.runAt) - 1 });
  assert.throws(() => runLook(absentDirectory, "L30"), /LOOK_NOT_YET_OPEN/);
});

test("a second look in the same data directory is refused", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-breadth-look-once-"));
  try {
    const now = Date.parse("2027-01-05T04:00:00.000Z");
    t.mock.timers.enable({ apis: ["Date"], now });
    const candles = makeFlatCandles(LOOKS.L30.heldDays);
    makeLookFixture(directory, new Date(now).toISOString(), candles);
    const first = runLook(directory, "L30");
    assert.equal(fs.existsSync(first.resultPath), true);
    assert.equal(Object.hasOwn(first.envelope.payload, "metrics"), false);
    assert.throws(() => runLook(directory, "L30"), /LOOK_RESULT_ALREADY_EXISTS/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("staged ledger allows only the registered next look and preserves accepted outcomes", () => {
  const l30 = makeLedgerRecord("L30", "CONTINUE", 30);
  const l60 = makeLedgerRecord("L60", "NO_INFORMATION_YET", 60);
  const l90 = makeLedgerRecord("L90", "NOT_INFORMATIVE", 90);
  assert.equal(validateLookProgress("L60", [l30], Date.parse(LOOKS.L60.runAt)).allowed, true);
  assert.equal(validateLookProgress("L90", [l30, l60], Date.parse(LOOKS.L90.runAt)).allowed, true);
  assert.equal(validateLookProgress("L183", [l30, l60, l90], Date.parse(LOOKS.L183.runAt)).allowed, true);
});

test("terminal early FAIL and L90 FAIL stop every later look", () => {
  const l30Fail = makeLedgerRecord("L30", "FAIL_EARLY", 31);
  assert.throws(() => validateLookProgress("L60", [l30Fail], Date.parse(LOOKS.L60.runAt)), /PRIOR_LOOK_TERMINATED/);

  const l30 = makeLedgerRecord("L30", "NO_INFORMATION_YET", 32);
  const l60Fail = makeLedgerRecord("L60", "FAIL_EARLY", 33);
  assert.throws(() => validateLookProgress("L90", [l30, l60Fail], Date.parse(LOOKS.L90.runAt)), /PRIOR_LOOK_TERMINATED/);

  const l60 = makeLedgerRecord("L60", "CONTINUE", 34);
  const l90Fail = makeLedgerRecord("L90", "FAIL", 35);
  assert.throws(() => validateLookProgress("L183", [l30, l60, l90Fail], Date.parse(LOOKS.L183.runAt)), /PRIOR_LOOK_TERMINATED/);
});

test("missing, duplicate, corrupt and indeterminate ledger entries fail closed", () => {
  const l60 = makeLedgerRecord("L60", "CONTINUE", 61);
  assert.throws(() => validateLookProgress("L90", [l60], Date.parse(LOOKS.L90.runAt)), /STAGE_GAP/);
  const l30 = makeLedgerRecord("L30", "CONTINUE", 62);
  assert.throws(() => validateLookProgress("L60", [l30, l30], Date.parse(LOOKS.L60.runAt)), /DUPLICATE_LOOK/);
  const sameRunDifferentStage = makeLedgerRecord("L60", "CONTINUE", 62);
  assert.throws(() => validateLookProgress("L60", [l30, sameRunDifferentStage], Date.parse(LOOKS.L60.runAt)), /DUPLICATE_LOOK_OR_RUN/);
  assert.throws(() => validateLookProgress("L30", [l30], Date.parse(LOOKS.L30.runAt)), /RESULT_ALREADY_EXISTS/);

  const sourceRun = makeSourceRun(63);
  const unknown = createIndeterminateLedgerRecord({ lookName: "L30", sourceRun, reason: "RESULT_ARTIFACT_MISSING" });
  assert.throws(() => validateLookProgress("L60", [unknown], Date.parse(LOOKS.L60.runAt)), /INDETERMINATE_BLOCKS/);

  const json = JSON.parse(formatLedgerComment(l30).split("<!-- NUSA_BREADTH_LOOK_LEDGER_V1\n")[1].split("\nNUSA_BREADTH_LOOK_LEDGER_V1 -->")[0]);
  json.outcome = "FAIL_EARLY";
  const tampered = formatLedgerComment(l30).replace(/<!-- NUSA_BREADTH_LOOK_LEDGER_V1\r?\n[\s\S]*\r?\nNUSA_BREADTH_LOOK_LEDGER_V1 -->/, `<!-- NUSA_BREADTH_LOOK_LEDGER_V1\n${JSON.stringify(json)}\nNUSA_BREADTH_LOOK_LEDGER_V1 -->`);
  assert.throws(() => parseLedgerComments([{ user: { login: "github-actions[bot]" }, body: tampered }]), /LEDGER_RESULT_INVALID/);
  assert.deepEqual(parseLedgerComments([{ user: { login: "human" }, body: formatLedgerComment(l30) }]), []);
});

test("an unarchived look cannot be rerun after the artifact/history retention window", () => {
  const deadline = Date.parse(LOOKS.L30.runAt) + 90 * 24 * 60 * 60 * 1000;
  assert.throws(() => validateLookProgress("L30", [], deadline), /ARCHIVE_WINDOW_CLOSED/);
});

test("a prior successful computation blocks replay while a fetch-only failure can retry", () => {
  const run = makeSourceRun(71);
  const completed = [{
    run,
    jobs: [{
      name: "Breadth look L30",
      status: "completed",
      steps: [{ name: "Compute the registered look once", status: "completed", conclusion: "success" }],
    }],
  }];
  assert.throws(() => validatePriorComputations("L30", completed, 99), /NEEDS_LEDGER/);
  const uncertainComputeFailure = [{
    run: makeSourceRun(74),
    jobs: [{ name: "Breadth look L30", status: "completed", steps: [{ name: "Compute the registered look once", status: "completed", conclusion: "failure" }] }],
  }];
  assert.throws(() => validatePriorComputations("L30", uncertainComputeFailure, 99), /NEEDS_LEDGER/);
  const failedBeforeCompute = [{
    run: makeSourceRun(72),
    jobs: [{ name: "Breadth look L30", status: "completed", steps: [
      { name: "Fetch registered daily candles", status: "completed", conclusion: "failure" },
      { name: "Compute the registered look once", status: "completed", conclusion: "skipped" },
    ] }],
  }];
  assert.equal(validatePriorComputations("L30", failedBeforeCompute, 99), true);
  const canceledBeforeCompute = [{ run: makeSourceRun(77), jobs: [{ name: "Breadth look L30", status: "completed", conclusion: "cancelled", steps: [] }] }];
  assert.equal(validatePriorComputations("L30", canceledBeforeCompute, 99), true);
  const missingComputeOnSuccess = [{ run: makeSourceRun(78), jobs: [{ name: "Breadth look L30", status: "completed", conclusion: "success", steps: [] }] }];
  assert.throws(() => validatePriorComputations("L30", missingComputeOnSuccess, 99), /STEP_UNKNOWN/);
  const computeStepUnknown = [{ run: makeSourceRun(79), jobs: [{ name: "Breadth look L30", status: "completed", steps: null }] }];
  assert.throws(() => validatePriorComputations("L30", computeStepUnknown, 99), /STEPS_UNKNOWN/);
  assert.throws(() => validatePriorComputations("L30", [{ ...completed[0], run: makeSourceRun(73, { branch: "topic" }) }], 99), /PROVENANCE_INVALID/);
});

test("durable writer is main workflow_run only; dispatch path has no write authority", () => {
  const dispatchWorkflow = fs.readFileSync(path.resolve(__dirname, "../.github/workflows/research-breadth-look.yml"), "utf8").replace(/\r\n/g, "\n");
  const writerWorkflow = fs.readFileSync(path.resolve(__dirname, "../.github/workflows/research-breadth-ledger.yml"), "utf8").replace(/\r\n/g, "\n");
  assert.match(dispatchWorkflow, /workflow_dispatch:/);
  assert.match(dispatchWorkflow, /persist-credentials:\s*false/);
  assert.match(dispatchWorkflow, /pull-requests:\s*read|issues:\s*read/);
  assert.doesNotMatch(dispatchWorkflow, /(?:issues|pull-requests|contents|actions):\s*write/);
  assert.match(dispatchWorkflow, /issues\/3359\/comments/);
  assert.match(dispatchWorkflow, /research-breadth-look\.yml\/runs/);
  assert.match(dispatchWorkflow, /name: Fetch registered daily candles\s+env:\s+LOOK: \$\{\{ inputs\.look \}\}\s+run: node scripts\/alpha-lab\/breadth-look\.js fetch/);
  assert.match(writerWorkflow, /workflow_run:/);
  assert.match(writerWorkflow, /branches:\s*\[main\]/);
  assert.match(writerWorkflow, /permissions:\s*\{\}/);
  assert.doesNotMatch(writerWorkflow, /workflow_dispatch:/);
  assert.match(writerWorkflow, /issues:\s*write/);
  assert.doesNotMatch(writerWorkflow, /pull-requests:\s*write|contents:\s*write|actions:\s*write/);
  assert.match(writerWorkflow, /\.head_repository\.full_name == \$repository/);
  assert.match(writerWorkflow, /\.path == "\.github\/workflows\/research-breadth-look\.yml"/);
  assert.match(writerWorkflow, /persist-credentials: false/);
  assert.match(writerWorkflow, /ref: main/);
  assert.match(writerWorkflow, /fetch-depth:\s*0/);
  assert.match(writerWorkflow, /git merge-base --is-ancestor \"\$source_head_sha\" \"\$validated_main_sha\"/);
  assert.match(writerWorkflow, /validatedMainSha/);
  assert.match(writerWorkflow, /BREADTH_ARTIFACT_POLL_BEGIN[\s\S]*for attempt in 1 2 3 4 5 6[\s\S]*BREADTH_ARTIFACT_POLL_END/);
  assert.doesNotMatch(writerWorkflow, /secrets\.[A-Z_]+/);
  assert.doesNotThrow(() => validateSourceRun(makeSourceRun(75)));
  assert.throws(() => validateSourceRun(makeSourceRun(76, { event: "pull_request" })), /PROVENANCE_INVALID/);
});

test("ledger records bind the source run to a validated default-branch head", () => {
  const record = makeLedgerRecord("L30", "CONTINUE", 79);
  assert.equal(record.validatedMainSha, "f".repeat(40));
  assert.match(formatLedgerComment(record), /Validated default-branch head/);
  assert.throws(() => validateLedgerRecord({ ...record, validatedMainSha: "not-a-commit" }), /LEDGER_RECORD_INVALID/);
});

test("ledger ancestry guard accepts only source commits in the validated main history", (t) => {
  const bashProbe = spawnSync("bash", ["--version"], { encoding: "utf8" });
  const jqProbe = spawnSync("jq", ["--version"], { encoding: "utf8" });
  const gitProbe = spawnSync("git", ["--version"], { encoding: "utf8" });
  if ([bashProbe, jqProbe, gitProbe].some((probe) => probe.error?.code === "ENOENT")) {
    t.skip("bash, jq, and git are required to execute the workflow's extracted shell block");
    return;
  }
  const workflow = fs.readFileSync(path.resolve(__dirname, "../.github/workflows/research-breadth-ledger.yml"), "utf8").replace(/\r\n/g, "\n");
  const lines = workflow.split("\n");
  const start = lines.findIndex((line) => line.includes("BREADTH_SOURCE_ANCESTRY_BEGIN"));
  const end = lines.findIndex((line) => line.includes("BREADTH_SOURCE_ANCESTRY_END"));
  assert.ok(start >= 0 && end > start, "source-ancestry markers must bracket the workflow block");
  const block = lines.slice(start + 1, end).map((line) => line.replace(/^ {10}/, "")).join("\n");

  function git(directory, args) {
    const result = spawnSync("git", args, { cwd: directory, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  function createRepo(label) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-breadth-main-history-"));
    git(directory, ["init", "--quiet", "--initial-branch=main"]);
    git(directory, ["config", "core.autocrlf", "false"]);
    git(directory, ["config", "core.eol", "lf"]);
    git(directory, ["config", "user.name", "Synthetic Test"]);
    git(directory, ["config", "user.email", "synthetic@example.invalid"]);
    fs.writeFileSync(path.join(directory, "source.txt"), `${label} registered\n`);
    git(directory, ["add", "source.txt"]);
    git(directory, ["commit", "--quiet", "-m", "registered source"]);
    const ancestor = git(directory, ["rev-parse", "HEAD"]);
    fs.writeFileSync(path.join(directory, "source.txt"), `${label} validated main\n`);
    git(directory, ["add", "source.txt"]);
    git(directory, ["commit", "--quiet", "-m", "validated main head"]);
    const mainHead = git(directory, ["rev-parse", "HEAD"]);
    return { directory, ancestor, mainHead };
  }
  function runBlock(repository, sourceSha) {
    const runnerTemp = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-breadth-ancestry-temp-"));
    const program = `run_json='{"head_sha":"${sourceSha}"}'\n${block}`;
    const result = spawnSync("bash", ["--noprofile", "--norc", "-e", "-u", "-o", "pipefail", "-c", program], {
      cwd: repository.directory,
      encoding: "utf8",
      env: { ...process.env, RUNNER_TEMP: runnerTemp },
      timeout: 5000,
    });
    let recorded = null;
    const sourceRunPath = path.join(runnerTemp, "breadth-source-run.json");
    if (fs.existsSync(sourceRunPath)) recorded = JSON.parse(fs.readFileSync(sourceRunPath, "utf8"));
    fs.rmSync(runnerTemp, { recursive: true, force: true });
    return { ...result, recorded };
  }

  const trusted = createRepo("trusted");
  const accepted = runBlock(trusted, trusted.ancestor);
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(accepted.recorded.head_sha, trusted.ancestor);
  assert.equal(accepted.recorded.validatedMainSha, trusted.mainHead);

  const unrelated = createRepo("unrelated");
  const rejected = runBlock(trusted, unrelated.mainHead);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr + rejected.stdout, /BREADTH_SOURCE_HEAD_NOT_IN_CURRENT_MAIN_HISTORY/);
  assert.equal(rejected.recorded, null);
  fs.rmSync(trusted.directory, { recursive: true, force: true });
  fs.rmSync(unrelated.directory, { recursive: true, force: true });
});

test("ledger workflow retries artifact visibility and distinguishes absence from API failure", (t) => {
  const bashProbe = spawnSync("bash", ["--version"], { encoding: "utf8" });
  const jqProbe = spawnSync("jq", ["--version"], { encoding: "utf8" });
  if (bashProbe.error?.code === "ENOENT" || jqProbe.error?.code === "ENOENT") {
    t.skip("bash and jq are required to execute the workflow's extracted shell block");
    return;
  }
  const workflow = fs.readFileSync(path.resolve(__dirname, "../.github/workflows/research-breadth-ledger.yml"), "utf8").replace(/\r\n/g, "\n");
  const lines = workflow.split("\n");
  const start = lines.findIndex((line) => line.includes("BREADTH_ARTIFACT_POLL_BEGIN"));
  const end = lines.findIndex((line) => line.includes("BREADTH_ARTIFACT_POLL_END"));
  assert.ok(start >= 0 && end > start, "artifact-poll markers must bracket the workflow block");
  const block = lines.slice(start + 1, end).map((line) => line.replace(/^ {10}/, "")).join("\n");

  function runScenario(scenario) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-breadth-artifact-poll-"));
    const outputFile = path.join(directory, "github-output.txt");
    fs.writeFileSync(outputFile, "");
    const shell = [
      "printf '0\\n' > \"$RUNNER_TEMP/calls\"",
      "waited=0",
      "gh() {",
      "  calls=\"$(cat \"$RUNNER_TEMP/calls\")\"",
      "  calls=$((calls + 1))",
      "  printf '%s\\n' \"$calls\" > \"$RUNNER_TEMP/calls\"",
      "  if [[ \"$SCENARIO\" == \"api_error\" || ( \"$SCENARIO\" == \"transient_error\" && \"$calls\" -eq 1 ) ]]; then return 22; fi",
      "  if [[ \"$SCENARIO\" == \"missing\" || \"$SCENARIO\" == \"transient_error\" ]]; then printf '{\"artifacts\":[]}\\n'; return 0; fi",
      "  if [[ \"$SCENARIO\" == \"delayed\" && \"$calls\" -lt 3 ]]; then printf '{\"artifacts\":[]}\\n'; return 0; fi",
      "  printf '{\"artifacts\":[{\"name\":\"breadth-look-L30\",\"expired\":false,\"id\":123}]}\\n'",
      "}",
      "sleep() { waited=$((waited + $1)); }",
      "finish_probe() { printf 'calls=%s\\nwaited=%s\\n' \"$(cat \"$RUNNER_TEMP/calls\")\" \"$waited\" > \"$RUNNER_TEMP/probe.txt\"; }",
      "trap finish_probe EXIT",
      "look=\"$LOOK\"",
      block,
    ].join("\n");
    const result = spawnSync("bash", ["--noprofile", "--norc", "-e", "-u", "-o", "pipefail", "-c", shell], {
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_OUTPUT: outputFile,
        GITHUB_REPOSITORY: "cinamoncandy/NUSA",
        LOOK: "L30",
        RUNNER_TEMP: directory,
        SCENARIO: scenario,
        SOURCE_RUN_ID: "123",
      },
      timeout: 5000,
    });
    const probe = fs.readFileSync(path.join(directory, "probe.txt"), "utf8");
    const outputs = fs.readFileSync(outputFile, "utf8");
    fs.rmSync(directory, { recursive: true, force: true });
    return { ...result, probe, outputs };
  }

  const delayed = runScenario("delayed");
  assert.equal(delayed.status, 0, delayed.stderr);
  assert.equal(delayed.probe, "calls=3\nwaited=3\n");
  assert.match(delayed.outputs, /artifact_present=true/);
  assert.doesNotMatch(delayed.outputs, /artifact_present=false/);

  const absent = runScenario("missing");
  assert.equal(absent.status, 0, absent.stderr);
  assert.equal(absent.probe, "calls=6\nwaited=31\n");
  assert.match(absent.outputs, /artifact_present=false/);

  const unavailable = runScenario("api_error");
  assert.notEqual(unavailable.status, 0);
  assert.equal(unavailable.probe, "calls=6\nwaited=31\n");
  assert.doesNotMatch(unavailable.outputs, /artifact_present=false/);
  assert.match(unavailable.stderr + unavailable.stdout, /BREADTH_ARTIFACT_ABSENCE_UNCONFIRMED/);

  const transientError = runScenario("transient_error");
  assert.notEqual(transientError.status, 0);
  assert.equal(transientError.probe, "calls=6\nwaited=31\n");
  assert.doesNotMatch(transientError.outputs, /artifact_present=false/);
  assert.match(transientError.stderr + transientError.stdout, /BREADTH_ARTIFACT_ABSENCE_UNCONFIRMED/);
});

test("workflow authority baseline records only the ledger writer's issue-write scope", () => {
  const baseline = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../.github/workflow-authority-map.json"), "utf8"));
  assert.deepEqual(baseline.jobs["research-breadth-ledger.yml:record"].write, ["issues"]);
});

test("synthetic L90 path pins all seven registered conditions and the fixed placebo count", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(LOOKS.L90.runAt) });
  const returns = makeReturns([
    [20, 0.02],
    [7, -0.04],
    [20, 0.02],
    [43, -0.04],
  ]);
  const days = buildAtLook(makeCandles(returns), "L90");
  const result = evaluateLook(days, "L90");
  assert.equal(result.outcome, "DEFENSIVE_ONLY_PASS");
  assert.equal(result.decisive, true);
  assert.deepEqual(result.conditions, {
    condition1: true,
    condition2: true,
    condition3: true,
    condition4: true,
    condition5: true,
    condition6: true,
    condition7: true,
  });
  assert.equal(result.metrics.placeboSchedules, 10000);
  assert.equal(result.metrics.placeboWins, 9819);
  assert.equal(result.stage, "PROVISIONAL_REQUIRES_L183_CONFIRMATION");
  assert.equal(result.provisional, true);
});

test("fewer than ten eligible markets force a held day to cash", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(LOOKS.L30.runAt) });
  const days = buildAtLook(makeFlatCandles(LOOKS.L30.heldDays, { marketCount: 9 }), "L30");
  assert.equal(days[0].eligibleCount, 9);
  assert.equal(days[0].available, false);
  assert.equal(days[0].invested, false);
  assert.equal(days[0].dailyReturn, 0);
});

test("early no-information rule takes precedence when benchmark drawdown is below ten percent", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(LOOKS.L30.runAt) });
  const days = buildAtLook(makeFlatCandles(LOOKS.L30.heldDays), "L30");
  const result = evaluateLook(days, "L30");
  assert.equal(result.outcome, "NO_INFORMATION_YET");
  assert.equal(result.reason, "BENCHMARK_DRAWDOWN_BELOW_EARLY_THRESHOLD");
  assert.equal(result.decisive, false);
});

test("L60 early rule rejects low activity only after a meaningful benchmark drawdown", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(LOOKS.L60.runAt) });
  const returns = [-0.2, ...Array(59).fill(-0.01)];
  const result = evaluateLook(buildAtLook(makeCandles(returns), "L60"), "L60");
  assert.equal(result.outcome, "FAIL_EARLY");
  assert.equal(result.reason, "FILTER_ACTIVITY_BELOW_EARLY_THRESHOLD");
});

test("L90 is not informative when fewer than 75 signal days have ten eligible markets", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(LOOKS.L90.runAt) });
  const returns = makeReturns([
    [20, 0.02],
    [7, -0.04],
    [20, 0.02],
    [43, -0.04],
  ]);
  const candles = makeCandles(returns);
  const lastAvailableHeldDay = addDays(FIRST_HELD_DAY, 73);
  for (const marketCandles of candles.values()) marketCandles.delete(lastAvailableHeldDay);
  const result = evaluateLook(buildAtLook(candles, "L90"), "L90");
  assert.equal(result.outcome, "NOT_INFORMATIVE");
  assert.equal(result.decisive, false);
  assert.equal(result.metrics.eligibleSignalDays, 74);
  assert.ok(result.metrics.benchmark.maxDrawdown >= 0.2);
  assert.equal(result.stage, "CONTINUES_TO_L183");
});

test("look refuses a pre-deadline fetch manifest before reading candle files", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-breadth-look-early-manifest-"));
  try {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse(LOOKS.L30.runAt) });
    fs.writeFileSync(path.join(directory, "manifest.json"), serializeJson(hashedEnvelope({
      schemaVersion: 1,
      fetchedAt: new Date(Date.parse(LOOKS.L30.runAt) - 1).toISOString(),
      source: "synthetic-test",
      files: [],
    })));
    assert.throws(() => runLook(directory, "L30"), /LOOK_REQUIRES_POST_RUN_FETCH/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
