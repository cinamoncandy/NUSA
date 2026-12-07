"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const yaml = require("js-yaml");

const WORKFLOW = ".github/workflows/research-alpha-lab-cohort1.yml";
const STEP_NAME = "Find the latest successful main-run checkpoint";
const ANCHOR = "a".repeat(64);

function stepScript() {
  const parsed = yaml.load(fs.readFileSync(WORKFLOW, "utf8").replace(/\r\n/g, "\n"));
  const jobs = Object.values(parsed.jobs);
  const step = jobs.flatMap((job) => job.steps || []).find((candidate) => candidate.name === STEP_NAME);
  assert.ok(step, "the continuity step exists");
  assert.equal(step["continue-on-error"], undefined, "the step must not ignore its own failure");
  return step.run;
}

// Runs the REAL step script in bash with `gh` and `sleep` replaced by stubs. `failFirst` makes the named read fail with a 502
// that many times before it succeeds; Infinity makes it fail every time.
function runStep(script, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cohort1-continuity-"));
  try {
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    const runNumber = options.runNumber ?? 6;
    const previousRunNumber = options.previousRunNumber ?? runNumber - 1;
    const runs = options.noPreviousRun ? { workflow_runs: [] } : {
      workflow_runs: [{ id: 123456, run_number: previousRunNumber, run_attempt: 1, head_branch: "main", conclusion: "success", head_sha: "b".repeat(40) }],
    };
    const artifacts = { artifacts: options.noArtifact ? [] : [{ name: "alpha-lab-cohort1-data", expired: false }] };
    fs.writeFileSync(path.join(dir, "runs.json"), JSON.stringify(runs));
    fs.writeFileSync(path.join(dir, "artifacts.json"), JSON.stringify(artifacts));
    fs.writeFileSync(path.join(dir, "logs.txt"), `step  COHORT1_CHECKPOINT ${ANCHOR}\n`);
    const failFirst = options.failFirst ?? {};
    fs.writeFileSync(path.join(bin, "gh"), `#!/usr/bin/env bash
set -u
dir=${JSON.stringify(dir)}
kind=other
case "$*" in
  *"/runs?event=schedule"*) kind=runs; file=runs.json ;;
  *"/artifacts?"*) kind=artifacts; file=artifacts.json ;;
  "run view"*) kind=logs; file=logs.txt ;;
  *) echo "unexpected gh call: $*" >&2; exit 99 ;;
esac
echo "$kind" >> "$dir/calls.log"
count=$(grep -c "^$kind$" "$dir/calls.log")
limit=$(cat "$dir/fail-$kind" 2>/dev/null || echo 0)
if [ "$limit" = inf ] || [ "$count" -le "$limit" ]; then
  echo "failed to get jobs: HTTP 502: Server Error" >&2
  exit 1
fi
cat "$dir/$file"
`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "sleep"), "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });
    for (const [kind, count] of Object.entries(failFirst)) fs.writeFileSync(path.join(dir, `fail-${kind}`), count === Infinity ? "inf" : String(count));
    fs.writeFileSync(path.join(dir, "output.txt"), "");
    const result = spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", script], {
      encoding: "utf8",
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        HOME: dir,
        RUNNER_TEMP: dir,
        GITHUB_REPOSITORY: "owner/repo",
        GITHUB_RUN_ID: "999",
        GITHUB_RUN_NUMBER: String(runNumber),
        GITHUB_OUTPUT: path.join(dir, "output.txt"),
        GH_TOKEN: "test",
        DATA_DIR: path.join(dir, "data"),
      },
    });
    const calls = fs.existsSync(path.join(dir, "calls.log")) ? fs.readFileSync(path.join(dir, "calls.log"), "utf8").trim().split("\n").filter(Boolean) : [];
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, calls, output: fs.readFileSync(path.join(dir, "output.txt"), "utf8") };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("a single transient 5xx on the log read no longer breaks the continuity step (run 3 of 2026-12-04)", () => {
  const result = runStep(stepScript(), { failFirst: { logs: 1 } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.calls.filter((call) => call === "logs").length, 2, "one failure, one success");
  assert.match(result.output, new RegExp(`anchor=${ANCHOR}`));
  assert.match(result.output, /run_id=123456/);
});

test("transient errors on the run list and the artifact list are retried the same way", () => {
  const result = runStep(stepScript(), { failFirst: { runs: 2, artifacts: 1 } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.calls.filter((call) => call === "runs").length, 3);
  assert.equal(result.calls.filter((call) => call === "artifacts").length, 2);
});

test("a persistent failure still fails the step after exactly three attempts (fail closed)", () => {
  for (const kind of ["runs", "artifacts", "logs"]) {
    const result = runStep(stepScript(), { failFirst: { [kind]: Infinity } });
    assert.notEqual(result.status, 0, `${kind}: a read that never succeeds must fail the step`);
    assert.equal(result.calls.filter((call) => call === kind).length, 3, `${kind}: bounded to three attempts`);
    assert.equal(result.output.includes("anchor="), false, `${kind}: nothing is emitted on failure`);
  }
});

test("the continuity rule itself is unchanged: a gap or a failed predecessor is still refused without any retry", () => {
  const gap = runStep(stepScript(), { runNumber: 6, previousRunNumber: 2 });
  assert.notEqual(gap.status, 0);
  assert.match(gap.stdout, /Recorder continuity requires review/, "the refusal message is printed");
  assert.deepEqual(gap.calls, ["runs"], "the refusal needs no further read and is not retried");
  const missingArtifact = runStep(stepScript(), { noArtifact: true });
  assert.notEqual(missingArtifact.status, 0, "a missing unexpired checkpoint artifact is still refused");
  assert.equal(missingArtifact.calls.filter((call) => call === "logs").length, 0);
  const text = stepScript();
  assert.match(text, /Recorder continuity requires review: previous scheduled run is missing or failed\./);
  assert.match(text, /refusing to reset history/);
  assert.match(text, /1796688000/, "the first-checkpoint cut-off date is untouched");
});

test("only read-only gh calls are wrapped; the wrapper adds no write, no other command and no extra permission", () => {
  const text = stepScript();
  assert.match(text, /gh_read\(\)/);
  for (const [, command] of text.matchAll(/gh_read\s+(gh\s+\S+\s+\S+)/g)) assert.ok(/^gh (api|run view)\b/.test(command), command);
  assert.doesNotMatch(text, /gh_read[^\n]*(-X|--method|POST|PUT|PATCH|DELETE|rerun|dispatch)/i);
  const parsed = yaml.load(fs.readFileSync(WORKFLOW, "utf8").replace(/\r\n/g, "\n"));
  assert.deepEqual(Object.keys(parsed.permissions || Object.values(parsed.jobs)[0].permissions || {}).sort().filter((key) => (parsed.permissions || Object.values(parsed.jobs)[0].permissions)[key] === "write"), [], "no write permission appears");
});
