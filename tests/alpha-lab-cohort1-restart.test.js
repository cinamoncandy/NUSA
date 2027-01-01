"use strict";
// The one-time restart of the cohort 1 recorder (docs/RESEARCH_AFTER_S2_S5_PLAN_2027-01-01.md, section 3). The REAL step scripts of the
// workflow run in bash with `gh` and `sleep` replaced by stubs. Prices are invented; nothing is fetched.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const yaml = require("js-yaml");
const recorder = require("../scripts/alpha-lab/cohort1.js");

const WORKFLOW = ".github/workflows/research-alpha-lab-cohort1.yml";
const EMPTY = { id: 47784473014, run_number: 6 };
const EMPTY_ANCHOR = "54187eaa23fefc2416e427fdca35fb432d14bed6c1b707bcfcc6106cc4918b27";
const DAY = 86_400_000;

const steps = () => Object.values(yaml.load(fs.readFileSync(WORKFLOW, "utf8").replace(/\r\n/g, "\n")).jobs).flatMap((job) => job.steps);
const stepNamed = (name) => { const step = steps().find((candidate) => candidate.name === name); assert.ok(step, name); return step; };
const failedRuns = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => ({ id: 1000 + from + i, run_number: from + i, status: "completed", conclusion: "failure" }));

function find({ previous = EMPTY, runNumber = 31, later = failedRuns(previous.run_number + 1, runNumber - 1), anchor = EMPTY_ANCHOR } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cohort1-restart-"));
  try {
    fs.mkdirSync(path.join(dir, "bin"));
    const success = { ...previous, status: "completed", conclusion: "success", run_attempt: 5, head_branch: "main", head_sha: "b".repeat(40) };
    const current = { id: 999, run_number: runNumber, status: "in_progress", conclusion: null };
    fs.writeFileSync(path.join(dir, "success.json"), JSON.stringify({ workflow_runs: [success] }));
    fs.writeFileSync(path.join(dir, "all.json"), JSON.stringify({ workflow_runs: [current, ...later, success] }));
    fs.writeFileSync(path.join(dir, "artifacts.json"), JSON.stringify({ artifacts: [{ name: "alpha-lab-cohort1-data", expired: false }] }));
    fs.writeFileSync(path.join(dir, "logs.txt"), `step  COHORT1_CHECKPOINT ${anchor}\n`);
    fs.writeFileSync(path.join(dir, "output.txt"), "");
    fs.writeFileSync(path.join(dir, "bin/gh"), `#!/usr/bin/env bash
case "$*" in
  *"status=success"*) cat "${dir}/success.json" ;;
  *"/runs?event=schedule"*) cat "${dir}/all.json" ;;
  *"/artifacts?"*) cat "${dir}/artifacts.json" ;;
  "run view"*) cat "${dir}/logs.txt" ;;
  *) exit 99 ;;
esac
`, { mode: 0o755 });
    fs.writeFileSync(path.join(dir, "bin/sleep"), "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });
    const result = spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", stepNamed("Find the latest successful main-run checkpoint").run], {
      encoding: "utf8",
      env: { PATH: `${dir}/bin:${process.env.PATH}`, HOME: dir, RUNNER_TEMP: dir, GITHUB_REPOSITORY: "owner/repo", GITHUB_RUN_ID: "999", GITHUB_RUN_NUMBER: String(runNumber), GITHUB_OUTPUT: path.join(dir, "output.txt"), GH_TOKEN: "test", DATA_DIR: dir },
    });
    return { status: result.status, stdout: result.stdout, output: fs.readFileSync(path.join(dir, "output.txt"), "utf8") };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function refused(options, message = /Recorder continuity requires review/) {
  const result = find(options);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, message);
  assert.equal(result.output, "", "nothing is handed to the later steps");
}

test("the reviewed empty checkpoint is accepted when every run after it failed", () => {
  const result = find();
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.output, /^restart=true$/m);
  assert.match(result.output, new RegExp(`^anchor=${EMPTY_ANCHOR}$`, "m"));
  assert.match(result.output, new RegExp(`^run_id=${EMPTY.id}$`, "m"));
});

test("a deleted, cancelled, unfinished or repeated later run refuses the restart", () => {
  const all = failedRuns(7, 30);
  refused({ later: all.filter((run) => run.run_number !== 20) });
  refused({ later: [] });
  refused({ later: all.map((run) => (run.run_number === 20 ? { ...run, conclusion: "cancelled" } : run)) });
  refused({ later: all.map((run) => (run.run_number === 20 ? { ...run, conclusion: "success" } : run)) });
  refused({ later: all.map((run) => (run.run_number === 30 ? { ...run, status: "in_progress", conclusion: null } : run)) });
  refused({ later: all.map((run) => (run.run_number === 20 ? { ...run, run_number: 21 } : run)) });
});

test("no other predecessor and no other checkpoint may be further back than one run", () => {
  refused({ previous: { id: EMPTY.id + 1, run_number: 6 } });
  refused({ previous: { id: EMPTY.id, run_number: 7 } });
  refused({ previous: { id: 5, run_number: 31 }, runNumber: 40 });
  refused({ anchor: "a".repeat(64) }, /not the reviewed one/);
});

test("an ordinary run after the first observation keeps the ordinary rule", () => {
  const result = find({ previous: { id: 5, run_number: 31 }, runNumber: 32, anchor: "c".repeat(64) });
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.output, /^restart=false$/m);
});

test("the reviewed checkpoint really is empty and carries today's registration", () => {
  // The bytes of checkpoint.json of run 6, attempt 5 (artifact alpha-lab-cohort1-data).
  const bytes = '{"schemaVersion":1,"protocol":"cohort1-scheduled-main-artifact-v2","runId":"47784473014","runAttempt":5,"headSha":"54b33936c0af7d81a7c8e767a5ffc550bfc3d158","previousMainRunId":"47626050151","createdAtUtc":"2026-12-07T11:16:49.883Z","contents":{"registrationSha256":"04195331d224d2c219703090e42586c296db07f59c9bf934ca7cbc34a137b75e","lastObservationDay":null,"files":{}}}\n';
  assert.equal(crypto.createHash("sha256").update(bytes).digest("hex"), EMPTY_ANCHOR);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cohort1-empty-"));
  try { recorder.verifyCheckpointContents(dir, fs.readFileSync("docs/RESEARCH_PREREG_2026-11-28_ALPHA_LAB_COHORT1.md"), JSON.parse(bytes).contents); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

async function firstObservation({ drop = () => false, error = null, lastClosedDay = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cohort1-first-"));
  const receiptFile = path.join(dir, "receipt.json"), data = path.join(dir, "data");
  fs.writeFileSync(receiptFile, JSON.stringify({ schemaVersion: 1, evaluation: "S2-S4", firstDayUtc: "2026-11-05", lastDayUtc: "2026-12-05", status: "FINALIZED_AND_RELEASED", resultSha256: "a".repeat(64), reviewSha256: "b".repeat(64), releasedAtUtc: "2027-01-02T00:00:00.000Z" }));
  const fetchMarkets = async (universe, lastDay) => {
    const out = new Map(); out.errors = error ? [error] : [];
    universe.forEach((market, index) => {
      const closes = new Map();
      for (let day = recorder.FIRST_SIGNAL_DAY - 30 * DAY; day <= lastDay; day += DAY) if (!drop(market, day)) closes.set(day, 1000 + index + 50 * Math.sin(day / DAY + index));
      out.set(market, closes);
    });
    return out;
  };
  await recorder.record(data, { now: Date.UTC(2027, 0, 3, 7), receiptFile, fetchMarkets });
  if (lastClosedDay !== null) { const file = path.join(data, "status.json"); fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), lastClosedDay })); }
  const step = stepNamed("Refuse an incomplete first observation");
  assert.equal(step.if, "steps.previous.outputs.restart == 'true'");
  const result = spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", step.run], { encoding: "utf8", env: { PATH: process.env.PATH, DATA_DIR: data } });
  const rows = fs.readFileSync(path.join(data, "C1_LOWVOL20_H20.jsonl"), "utf8").trim().split("\n").length;
  fs.rmSync(dir, { recursive: true, force: true });
  return { ...result, rows };
}

test("the first observation run catches up every day since 2026-12-06 from an empty folder", async (t) => {
  t.mock.method(console, "log", () => {});
  const result = await firstObservation();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.rows, 27, "2026-12-06 to 2027-01-01");
});

test("a first observation without one market, or with a failed fetch, keeps no checkpoint", async (t) => {
  t.mock.method(console, "log", () => {});
  const absent = await firstObservation({ drop: (market) => market === "KRW-WAVES" });
  assert.notEqual(absent.status, 0);
  assert.match(absent.stderr, /FIRST_OBSERVATION_INCOMPLETE errors=0 missingDays=KRW-WAVES:58/);
  const failed = await firstObservation({ error: { m: "KRW-AHT", error: "HTTP_404" } });
  assert.match(failed.stderr, /FIRST_OBSERVATION_INCOMPLETE errors=1/);
  const names = steps().map((step) => step.name);
  assert.ok(names.indexOf("Refuse an incomplete first observation") < names.indexOf("Write the run checkpoint manifest"));
});

test("the power table: no edge almost never passes, and an annual net Sharpe of 2 rarely passes within a year", () => {
  const { passShare } = require("../scripts/offline-cohort1-evalue-power.js");
  assert.ok(passShare(0.015, 0, 400).year2 <= 0.0125);
  const good = passShare(0.015, 2, 400);
  assert.ok(good.year1 > 0.05 && good.year1 < 0.25, String(good.year1));
  assert.ok(good.year2 > good.year1);
});

test("a first observation with a market's closes only partly there keeps no checkpoint", async (t) => {
  t.mock.method(console, "log", () => {});
  const first = recorder.FIRST_SIGNAL_DAY, last = Date.UTC(2027, 0, 2);
  const gaps = {
    "only days before the signal day (the case of the independent review)": [(day) => day >= first, 28],
    "the signal day": [(day) => day === first, 1],
    "one day of the lookback": [(day) => day === first - 13 * DAY, 1],
    "the first lookback day": [(day) => day === first - 30 * DAY, 1],
    "a day between two rows": [(day) => day === first + 9 * DAY, 1],
    "the last closed day": [(day) => day === last, 1],
  };
  for (const [name, [gone, days]] of Object.entries(gaps)) {
    const result = await firstObservation({ drop: (market, day) => market === "KRW-AHT" && gone(day) });
    assert.notEqual(result.status, 0, name);
    assert.match(result.stderr, new RegExp(`FIRST_OBSERVATION_INCOMPLETE errors=0 missingDays=KRW-AHT:${days}\\b`), name);
  }
  for (const bad of ["", "2026-12-06", "nonsense"]) assert.match((await firstObservation({ lastClosedDay: bad })).stderr, /FIRST_OBSERVATION_RANGE_INVALID/, bad);
});
