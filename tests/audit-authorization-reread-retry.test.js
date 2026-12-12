"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const text = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "autopilot-deterministic-audit-release.yml"), "utf8").replace(/\r\n/g, "\n");
const stepStart = text.indexOf("      - name: Publish exact-head release authorization");
const stepEnd = text.indexOf("\n      - name:", stepStart);
assert.ok(stepStart >= 0 && stepEnd > stepStart, "the exact-head authorization step is present and bounded");
const step = text.slice(stepStart, stepEnd);
const loopStart = step.indexOf('          observed_status=""');
const loopDone = step.indexOf("\n          done", loopStart);
assert.ok(loopStart >= 0 && loopDone > loopStart, "the authorization readback loop is present");
const readbackLoop = step.slice(loopStart, loopDone + "\n          done".length)
  .split("\n")
  .map((line) => line.startsWith("          ") ? line.slice(10) : line)
  .join("\n");
const validatorStart = step.indexOf('          jq -e --argjson id "$status_id"', loopDone);
const validatorEnd = step.indexOf("\n", validatorStart);
assert.ok(validatorStart > loopDone && validatorEnd > validatorStart, "the readback validator follows the loop");
const readbackValidator = step.slice(validatorStart, validatorEnd).trimStart();

const statusId = 424242;
const statusContext = "nusa/release-authorized";
const statusTargetUrl = "https://github.com/cinamoncandy/NUSA/actions/runs/12345";
const statusUrl = "https://api.github.com/repos/cinamoncandy/NUSA/statuses/0123456789abcdef0123456789abcdef01234567";
const statusCreator = "nusa-release-authority[bot]";
const validStatusObject = {
  id: statusId,
  state: "success",
  context: statusContext,
  target_url: statusTargetUrl,
  url: statusUrl,
  creator: { login: statusCreator },
};
const validStatus = JSON.stringify(validStatusObject);
const publicationFilter = step.match(/jq -e --arg context[\s\S]*? '([^']+)' <<<"\$status" >\/dev\/null/);
const readbackFilter = step.match(/jq -e --argjson id[\s\S]*? '([^']+)' <<<"\$observed_status" >\/dev\/null/);
assert.ok(publicationFilter && readbackFilter, "both jq authorization validators are present");

function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

function runReadback(responses, validate = false) {
  const cases = responses.map((response, index) =>
    `    ${index + 1}) printf '%s' ${shellQuote(response.stdout)}; return ${response.exitCode} ;;`).join("\n");
  const script = `set -euo pipefail
status_id=${statusId}
AUTH_GH_TOKEN=synthetic-token
EXPECTED_HEAD=0123456789abcdef0123456789abcdef01234567
GITHUB_REPOSITORY=cinamoncandy/NUSA
AUTH_CONTEXT=${shellQuote(statusContext)}
expected_target_url=${shellQuote(statusTargetUrl)}
expected_status_url=${shellQuote(statusUrl)}
expected_creator=${shellQuote(statusCreator)}
CALL_FILE="$(mktemp)"
TRACE_FILE="$(mktemp)"
trap 'rm -f "$CALL_FILE" "$TRACE_FILE"' EXIT
sleep_count=0
gh() {
  local call_number=0
  if [ -f "$CALL_FILE" ]; then IFS= read -r call_number < "$CALL_FILE"; fi
  call_number=$((call_number + 1))
  printf '%s\\n' "$call_number" > "$CALL_FILE"
  printf '%s\\n' "$*" >> "$TRACE_FILE"
  case "$call_number" in
${cases}
    *) printf '%s' 'unexpected extra gh call'; return 97 ;;
  esac
}
sleep() {
  [ "$#" -eq 1 ] && [ "$1" = "2" ] || return 98
  sleep_count=$((sleep_count + 1))
}
${readbackLoop}
${validate ? readbackValidator : ""}
call_count=0
if [ -f "$CALL_FILE" ]; then IFS= read -r call_count < "$CALL_FILE"; fi
printf 'NUSA_ATTEMPTS=%s\\n' "$call_count"
printf 'NUSA_SLEEPS=%s\\n' "$sleep_count"
printf 'NUSA_OBSERVED_BEGIN\\n%s\\nNUSA_OBSERVED_END\\n' "$observed_status"
printf 'NUSA_TRACE_BEGIN\\n'
cat "$TRACE_FILE"
printf 'NUSA_TRACE_END\\n'
`;
  const result = spawnSync("bash", ["--noprofile", "--norc", "-c", script], {
    encoding: "utf8",
    timeout: 5000,
    windowsHide: true,
  });
  assert.ifError(result.error);
  if (validate) return result;
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const attempts = result.stdout.match(/NUSA_ATTEMPTS=(\d+)/);
  const sleeps = result.stdout.match(/NUSA_SLEEPS=(\d+)/);
  const observed = result.stdout.match(/NUSA_OBSERVED_BEGIN\n([\s\S]*?)\nNUSA_OBSERVED_END/);
  const trace = result.stdout.match(/NUSA_TRACE_BEGIN\n([\s\S]*?)\nNUSA_TRACE_END/);
  assert.ok(attempts && sleeps && observed && trace, result.stdout);
  return {
    attempts: Number(attempts[1]),
    sleeps: Number(sleeps[1]),
    observed: observed[1],
    calls: trace[1].split("\n").filter(Boolean),
  };
}

test("the authorization re-read retries the same status id at most five times and sleeps only between reads", () => {
  assert.ok(step.length > 500, "step found");
  assert.match(step, /for attempt in 1 2 3 4 5; do/);
  assert.match(step, /select\(\.id == \$status_id\)/);
  assert.match(step, /if candidate="\$\(GH_TOKEN="\$AUTH_GH_TOKEN" gh api[\s\S]*?\)"; then/);
  assert.match(step, /if \[ "\$attempt" -lt 5 \]; then\n\s+sleep 2\n\s+fi/);
  assert.doesNotMatch(step, /gh api[^\n]*\|\| true/);
  assert.equal((step.match(/\.id \| type == "number" and \. > 0 and floor == \./g) || []).length, 2,
    "both the published and re-read status ids must be positive integers");
  // Both strict validators remain after the bounded readback and fail closed.
  const loopEnd = step.indexOf("done", step.indexOf("for attempt in"));
  const after = step.slice(loopEnd);
  assert.match(after, /jq -e --argjson id "\$status_id"/);
  assert.match(after, /\.id == \$id and \.state == "success" and \.context == \$context/);
  assert.match(step, /set -euo pipefail/);
  assert.match(step, /\.creator\.login == \$creator/);
});

test("the actual readback validator stops the shell when all five reads fail", (t) => {
  const jqVersion = spawnSync("jq", ["--version"], { encoding: "utf8", windowsHide: true });
  if (jqVersion.error && jqVersion.error.code === "ENOENT") {
    t.skip("jq is not installed");
    return;
  }
  assert.ifError(jqVersion.error);
  const failure = runReadback(Array.from({ length: 5 }, () => ({ stdout: validStatus, exitCode: 7 })), true);
  assert.notEqual(failure.status, 0, "failed reads must make the real validator stop the shell");
  assert.doesNotMatch(failure.stdout, /NUSA_ATTEMPTS=/, "commands after the validator must not run");
  const success = runReadback([{ stdout: validStatus, exitCode: 0 }], true);
  assert.equal(success.status, 0, success.stderr || success.stdout);
  assert.match(success.stdout, /NUSA_ATTEMPTS=1/);
});

test("the actual shell loop retries a failed gh call even when it prints success-shaped JSON", () => {
  const failureOutput = JSON.stringify({ ...JSON.parse(validStatus), context: "forged-context" });
  const result = runReadback([
    { stdout: failureOutput, exitCode: 7 },
    { stdout: "", exitCode: 0 },
    { stdout: validStatus, exitCode: 0 },
  ]);
  assert.equal(result.attempts, 3);
  assert.equal(result.sleeps, 2);
  assert.equal(result.observed, validStatus, "only output from the successful gh call is retained");
  assert.equal(result.calls.length, 3);
  for (const call of result.calls) {
    assert.match(call, /repos\/cinamoncandy\/NUSA\/commits\/0123456789abcdef0123456789abcdef01234567\/statuses\?per_page=100/);
    assert.match(call, new RegExp(`select\\\\?\\(\\.id == ${statusId}\\)`));
  }
});

test("four empty reads then the fifth success produce five reads and four waits", () => {
  const result = runReadback([
    { stdout: "", exitCode: 0 },
    { stdout: "", exitCode: 0 },
    { stdout: "", exitCode: 0 },
    { stdout: "", exitCode: 0 },
    { stdout: validStatus, exitCode: 0 },
  ]);
  assert.equal(result.attempts, 5);
  assert.equal(result.sleeps, 4);
  assert.equal(result.observed, validStatus);
});

test("five failed reads discard all stdout, fail closed with no observation, and do not wait after the last read", () => {
  const result = runReadback(Array.from({ length: 5 }, () => ({ stdout: validStatus, exitCode: 7 })));
  assert.equal(result.attempts, 5);
  assert.equal(result.sleeps, 4);
  assert.equal(result.observed, "", "stdout from every unsuccessful gh invocation must be discarded");
});

test("the published authorization still requires exact status identity and all pre-merge guards", () => {
  for (const needle of [
    'test "$(jq -r \'.state\' <<<"$pr")" = "open"',
    'test "$release_hold" = "false"',
    'test "$(jq -r \'.head.sha\' <<<"$pr")" = "$EXPECTED_HEAD"',
    'test "$main" = "$AUDITED_BASE"',
    "nusa-release-authority[bot]",
  ]) {
    assert.ok(step.includes(needle), needle);
  }
});

test("the actual jq publication and re-read validators reject invalid ids and status content", (t) => {
  const jqVersion = spawnSync("jq", ["--version"], { encoding: "utf8", windowsHide: true });
  if (jqVersion.error && jqVersion.error.code === "ENOENT") {
    t.skip("jq is not installed in this test environment; source contracts still require positive integer guards and strict fields");
    return;
  }
  assert.ifError(jqVersion.error);
  const publicationArgs = ["-e", "--arg", "context", statusContext, "--arg", "target", statusTargetUrl,
    "--arg", "status_url", statusUrl, "--arg", "creator", statusCreator, publicationFilter[1]];
  const readbackArgs = ["-e", "--argjson", "id", String(statusId), "--arg", "context", statusContext,
    "--arg", "target", statusTargetUrl, "--arg", "status_url", statusUrl, "--arg", "creator", statusCreator, readbackFilter[1]];
  const runJq = (args, value) => spawnSync("jq", args, {
    input: typeof value === "string" ? value : JSON.stringify(value),
    encoding: "utf8",
    windowsHide: true,
  });
  for (const id of [1, 42, 9007199254740991]) {
    const result = runJq(publicationArgs, { ...validStatusObject, id });
    assert.equal(result.status, 0, `positive integer id ${id} should pass: ${result.stderr}`);
  }
  for (const id of [0, -1, 1.5, "1", null]) {
    assert.notEqual(runJq(publicationArgs, { ...validStatusObject, id }).status, 0,
      `invalid published id ${JSON.stringify(id)} must fail`);
    assert.notEqual(runJq(readbackArgs, { ...validStatusObject, id }).status, 0,
      `invalid re-read id ${JSON.stringify(id)} must fail`);
  }
  assert.equal(runJq(readbackArgs, validStatusObject).status, 0, "exact valid status should pass readback");
  assert.notEqual(runJq(readbackArgs, { ...validStatusObject, id: statusId + 1 }).status, 0, "different status id must fail");
  assert.notEqual(runJq(readbackArgs, { ...validStatusObject, context: "other" }).status, 0, "wrong context must fail");
  assert.notEqual(runJq(readbackArgs, { ...validStatusObject, state: "failure" }).status, 0, "non-success status must fail");
  assert.notEqual(runJq(readbackArgs, { ...validStatusObject, state: "pending" }).status, 0, "pending status must fail");
  assert.notEqual(runJq(readbackArgs, "not JSON").status, 0, "malformed status output must fail");
});
