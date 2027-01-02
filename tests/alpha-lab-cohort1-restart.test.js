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
const failedRuns = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => ({ id: 1000 + from + i, run_number: from + i, run_attempt: 1, status: "completed", conclusion: "failure" }));

function find({ previous = EMPTY, runNumber = 31, later = failedRuns(previous.run_number + 1, runNumber - 1), anchor = EMPTY_ANCHOR, runAttempt = 1, earlier = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cohort1-restart-"));
  try {
    fs.mkdirSync(path.join(dir, "bin"));
    const success = { ...previous, status: "completed", conclusion: "success", run_attempt: 5, head_branch: "main", head_sha: "b".repeat(40) };
    const current = { id: 999, run_number: runNumber, status: "in_progress", conclusion: null };
    fs.writeFileSync(path.join(dir, "success.json"), JSON.stringify({ workflow_runs: [success] }));
    fs.writeFileSync(path.join(dir, "all.json"), JSON.stringify({ workflow_runs: [current, ...later, success] }));
    fs.writeFileSync(path.join(dir, "artifacts.json"), JSON.stringify({ artifacts: [{ name: "alpha-lab-cohort1-data", expired: false }] }));
    for (const [name, conclusion] of Object.entries(earlier)) fs.writeFileSync(path.join(dir, `attempt-${name}`), conclusion + "\n");
    fs.writeFileSync(path.join(dir, "logs.txt"), `step  COHORT1_CHECKPOINT ${anchor}\n`);
    fs.writeFileSync(path.join(dir, "output.txt"), "");
    fs.writeFileSync(path.join(dir, "bin/gh"), `#!/usr/bin/env bash
case "$*" in
  *"status=success"*) cat "${dir}/success.json" ;;
  *"/runs?event=schedule"*) cat "${dir}/all.json" ;;
  *"/runs/"*"/attempts/"*) url="$2"; id="\${url##*/runs/}"; cat "${dir}/attempt-\${id%%/*}-\${url##*/}" ;;
  *"/artifacts?"*) cat "${dir}/artifacts.json" ;;
  "run view"*) cat "${dir}/logs.txt" ;;
  *) exit 99 ;;
esac
`, { mode: 0o755 });
    const result = spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", "sleep() { :; }\n" + stepNamed("Find the latest successful main-run checkpoint").run], {
      encoding: "utf8",
      env: { PATH: `${dir}/bin:${process.env.PATH}`, HOME: dir, RUNNER_TEMP: dir, GITHUB_REPOSITORY: "owner/repo", GITHUB_RUN_ID: "999", GITHUB_RUN_NUMBER: String(runNumber), GITHUB_RUN_ATTEMPT: String(runAttempt), GITHUB_OUTPUT: path.join(dir, "output.txt"), GH_TOKEN: "test", DATA_DIR: dir },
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

test("an earlier attempt that succeeded may hold observations, so the restart is refused", () => {
  const again = (number, attempts) => failedRuns(7, 30).map((run) => (run.run_number === number ? { ...run, run_attempt: attempts } : run));
  const id = 1000 + 20;
  const failedBefore = find({ later: again(20, 3), earlier: { [`${id}-1`]: "failure", [`${id}-2`]: "failure" } });
  assert.equal(failedBefore.status, 0, failedBefore.stdout);
  assert.match(failedBefore.output, /^restart=true$/m, "a re-run after failures only is the registered recovery");
  refused({ later: again(20, 3), earlier: { [`${id}-1`]: "success", [`${id}-2`]: "failure" } });
  assert.match(find({ later: again(30, 2), earlier: { "1030-1": "cancelled" } }).output, /^restart=true$/m, "a cancelled attempt is no successful one; a re-run repairs it");
  refused({ later: again(30, 2), earlier: { "1030-1": "null" } });
  refused({ runAttempt: 2, earlier: { "999-1": "success" } });
  assert.match(find({ runAttempt: 2, earlier: { "999-1": "failure" } }).output, /^restart=true$/m, "this run may be repeated after a failure");
  for (const attempts of [null, 0, "3x"]) refused({ later: again(20, attempts) });
  refused({ runAttempt: "" });
  const unknown = find({ later: again(20, 2) });
  assert.notEqual(unknown.status, 0, "an attempt that cannot be read stops the run");
  assert.equal(unknown.output, "");
});

test("only the newest run may restart: an older failed run that is run again is refused", () => {
  const newer = (number, over = {}) => ({ id: 1000 + number, run_number: number, run_attempt: 1, status: "completed", conclusion: "failure", ...over });
  const older = { runNumber: 32, runAttempt: 2, earlier: { "999-1": "failure", "1033-1": "success" } };
  const before = failedRuns(7, 31);
  refused({ ...older, later: [newer(33, { run_attempt: 2 }), ...before] });
  refused({ ...older, later: [newer(34), ...before] });
  refused({ ...older, later: [newer(33, { status: "in_progress", conclusion: null }), ...before] });
  refused({ ...older, later: [newer(33), ...before] });
  const newest = find({ runNumber: 33, runAttempt: 2, later: failedRuns(7, 32), earlier: { "999-1": "failure" } });
  assert.match(newest.output, /^restart=true$/m, "after several failures the newest run catches up alone");
});

test("a run that succeeded once is never repeated, also long after the first observation", () => {
  const ordinary = { previous: { id: 5, run_number: 31 }, runNumber: 32, anchor: "c".repeat(64) };
  refused({ ...ordinary, runAttempt: 2, earlier: { "999-1": "success" } }, /an earlier attempt of this run succeeded/);
  refused({ ...ordinary, runAttempt: 3, earlier: { "999-1": "success", "999-2": "failure" } }, /an earlier attempt of this run succeeded/);
  assert.match(find({ ...ordinary, runAttempt: 3, earlier: { "999-1": "failure", "999-2": "cancelled" } }).output, /^restart=false$/m);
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

/**
 * Runs the REAL record step. The recorder itself is replaced: attempt n writes what attempts[n-1] says. The stubs are shell functions,
 * not files on PATH: the bash of Git for Windows puts its own tools first, and there the real `sleep 60` ran.
 */
function recordStep(attempts, restoredLines = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cohort1-record-")), data = path.join(dir, "data");
  try {
    fs.mkdirSync(data);
    const line = (errors) => JSON.stringify({ at: "x", revisions: [], fetchErrors: errors }) + "\n";
    fs.writeFileSync(path.join(data, "kept.txt"), "restored");
    if (restoredLines.length) fs.writeFileSync(path.join(data, "revisions.jsonl"), restoredLines.map(line).join(""));
    attempts.forEach((errors, i) => {
      if (Array.isArray(errors)) fs.writeFileSync(path.join(dir, `line${i + 1}`), line(errors));
      if (errors === "crash") fs.writeFileSync(path.join(dir, `crash${i + 1}`), "");
    });
    const stubs = `sleep() { echo "$1" >> "$STUB_DIR/slept"; }
node() {
  if [ "$2" != record ]; then "$REAL_NODE" "$@"; return; fi
  echo x >> "$STUB_DIR/calls"
  local n; n="$(grep -c x "$STUB_DIR/calls")"
  echo "attempt$n" >> "$3/written.txt"
  echo "RESULT of attempt$n"
  if [ -e "$STUB_DIR/line$n" ]; then cat "$STUB_DIR/line$n" >> "$3/revisions.jsonl"; fi
  if [ -e "$STUB_DIR/crash$n" ]; then return 1; fi
}
`;
    const result = spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", stubs + stepNamed("Record the closed cohort outcomes and recompute status").run], {
      encoding: "utf8", timeout: 20_000, env: { PATH: process.env.PATH, HOME: dir, RUNNER_TEMP: dir, DATA_DIR: data, STUB_DIR: dir, REAL_NODE: process.execPath },
    });
    const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
    return { status: result.status, stdout: result.stdout, written: read(path.join(data, "written.txt")), kept: read(path.join(data, "kept.txt")), calls: read(path.join(dir, "calls")).split("x").length - 1, slept: read(path.join(dir, "slept")).trim(), shown: read(path.join(dir, "cohort1-output.txt")).trim() };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test("a fetch error keeps nothing of that attempt; a market that left Upbit does not stop the run", () => {
  const broken = [{ m: "KRW-AAA", error: "HTTP_500" }], gone = [{ m: "KRW-WAVES", error: "HTTP_404" }];
  const clean = recordStep([null]);
  assert.deepEqual([clean.status, clean.calls, clean.written, clean.slept], [0, 1, "attempt1\n", ""]);
  const left = recordStep([gone, gone]);
  assert.deepEqual([left.status, left.calls, left.written, left.slept], [0, 2, "attempt2\n", "60"], "only a 404 that stays is a market that left");
  const other = recordStep([gone, [...gone, { m: "KRW-ADA", error: "HTTP_404" }]]);
  assert.equal(other.status, 1, "a market that answers 404 only once has not left");
  assert.match(other.stdout, /FETCH_INCOMPLETE KRW-ADA:HTTP_404\n/);
  const all = Array.from({ length: 56 }, (_, i) => ({ m: `KRW-M${i}`, error: "HTTP_404" }));
  assert.equal(recordStep([all, all]).status, 1, "not every market left");
  const passing = recordStep([gone, null]);
  assert.deepEqual([passing.status, passing.written], [0, "attempt2\n"], "a 404 that passes leaves no gap");
  const second = recordStep([[...gone, ...broken], gone]);
  assert.deepEqual([second.status, second.calls, second.written, second.kept], [0, 2, "attempt2\n", "restored"]);
  const never = recordStep([[...gone, ...broken], [...gone, { m: "KRW-AAA", error: "HTTP_429" }]]);
  assert.deepEqual([never.status, never.calls], [1, 2]);
  for (const run of [never, second, clean]) assert.doesNotMatch(run.stdout, /RESULT/, "the step itself shows no result");
  assert.equal(second.shown, "RESULT of attempt2");
  assert.match(never.stdout, /FETCH_INCOMPLETE KRW-WAVES:HTTP_404,KRW-AAA:HTTP_500[\s\S]*FETCH_INCOMPLETE KRW-AAA:HTTP_429[\s\S]*::error::/);
  const old = recordStep([null], [broken]);
  assert.deepEqual([old.status, old.calls], [0, 1], "an error of an earlier run is not counted again");
  const crash = recordStep(["crash"]);
  assert.deepEqual([crash.status === 0, crash.calls], [false, 1], "the recorder's own refusal is not retried");
  assert.ok(stepNamed("Record the closed cohort outcomes and recompute status")["timeout-minutes"] < 20, "the step ends before the job limit");
});

test("results are shown only after the checkpoint is kept, and a refused run leaves none", () => {
  const names = steps().map((step) => step.name), show = stepNamed("Show the recorded status");
  assert.ok(names.indexOf("Show the recorded status") > names.indexOf("Persist the cumulative data as a run-scoped artifact"));
  assert.equal(show.if, undefined, "the default: only when every step before it succeeded");
  const evidence = stepNamed("Preserve failed-run diagnostic evidence");
  assert.equal(evidence.if, "failure()");
  assert.match(evidence.with.path, /\/revisions\.jsonl$/);
});

test("why: a close that arrives a day late stops every later run", async (t) => {
  t.mock.method(console, "log", () => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cohort1-late-"));
  try {
    const receiptFile = path.join(dir, "receipt.json"), data = path.join(dir, "data");
    fs.writeFileSync(receiptFile, JSON.stringify({ schemaVersion: 1, evaluation: "S2-S4", firstDayUtc: "2026-11-05", lastDayUtc: "2026-12-05", status: "FINALIZED_AND_RELEASED", resultSha256: "a".repeat(64), reviewSha256: "b".repeat(64), releasedAtUtc: "2027-01-02T00:00:00.000Z" }));
    const fetchWith = (bad) => async (universe, lastDay, _fetch, from) => {
      const out = new Map(); out.errors = [];
      universe.forEach((market, index) => {
        const closes = new Map();
        if (market === bad) out.errors.push({ m: market, error: "HTTP_500" });
        else for (let day = from(market); day <= lastDay; day += DAY) closes.set(day, 1000 + index + 50 * Math.sin(day / DAY + index));
        out.set(market, closes);
      });
      return out;
    };
    const at = (date, bad) => recorder.record(data, { now: Date.UTC(2027, 0, date, 7), receiptFile, fetchMarkets: fetchWith(bad) });
    await at(3);
    await at(4, "KRW-BTC");
    for (const date of [5, 6, 20]) await assert.rejects(at(date), /PAST_ROW_CHANGED/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
