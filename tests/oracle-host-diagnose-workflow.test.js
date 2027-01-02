const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const text = fs.readFileSync(".github/workflows/paper-host-diagnose.yml", "utf8").replace(/\r\n/g, "\n");

test("the host diagnosis is dispatch-only, read-only and secret-free", () => {
  assert.match(text, /^on:\n  workflow_dispatch:\n    inputs:\n      health_only:\n/m);
  assert.match(text, /type: boolean/);
  assert.doesNotMatch(text, /pull_request|push:|schedule:|workflow_run|repository_dispatch/);
  assert.match(text, /^permissions:\n  contents: read\n/m);
  assert.doesNotMatch(text, /: write/);
  assert.doesNotMatch(text, /\$\{\{\s*secrets\./);
  assert.doesNotMatch(text, /uses:/, "no third-party or repository action runs on the host");
  assert.match(text, /runs-on: \[self-hosted, Linux, nusa-paper-host\]/);
});

test("no command can change the host or read credential files", () => {
  const commands = text.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n");
  for (const forbidden of [/\bsudo\b/, /systemctl\s+(restart|stop|start|enable|disable|reload|kill|mask)/, /\brm\b/, /\bmv\b/, /\bcp\b/, /\bchmod\b/, /\bchown\b/, /\btee\b/, /\bwget\b/, /\bapt\b/, /\bkill\b/, /(^|\s)>\s*\/(?!dev\/null)/, /\.env\b/, /cloud-runtime/, /(?<!-o )\bcat\b/]) {
    assert.doesNotMatch(commands, forbidden, `forbidden: ${forbidden}`);
  }
});

test("the only network request is a bounded GET of the runtime's own /health on 127.0.0.1", () => {
  const commands = text.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n");
  const curls = commands.split("\n").filter((line) => /\bcurl\b/.test(line));
  assert.equal(curls.length, 1, "exactly one request");
  assert.match(curls[0], /curl -fsS -m 6 -o "\$HEALTH_PROBE_PATH" /, "fail on HTTP errors, silent, 6 s timeout, run-scoped file");
  assert.match(curls[0], /http:\/\/127\.0\.0\.1:41731\/health 2>&1; then$/, "local /health only");
  assert.doesNotMatch(curls[0], /\s-(X|d|H|T|u|F|K|b|c)\s|--(data|header|upload|user|form|request|config|cookie)|Authorization|Bearer/, "a plain GET with no body, header, cookie or credential");
  assert.match(commands, /head -c 9000 "\$HEALTH_PROBE_PATH"/, "output bounded");
  assert.doesNotMatch(commands, /https?:\/\/(?!127\.0\.0\.1)/, "no other address");
});

test("failed health fetch discards stale and partial output before annotations", () => {
  const { spawnSync } = require("node:child_process");
  const os = require("node:os");
  const path = require("node:path");
  assert.match(text, /HEALTH_PROBE_BASENAME: nusa-health-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}\.json/);
  const jobEnv = text.split('    env:\n')[1].split('    steps:')[0];
  assert.doesNotMatch(jobEnv, /\$\{\{\s*runner\./, "runner context is unavailable in job-level env on GitHub");
  assert.equal((text.match(/HEALTH_PROBE_PATH="\$RUNNER_TEMP\/\$HEALTH_PROBE_BASENAME"/g) || []).length, 2, "both steps resolve runner temp at execution time");
  const script = text.split('      - name: Runtime liveness (local /health only)')[1]
    .split('      - name: Publish the same read-only findings')[0].split('        run: |\n')[1]
    .split('\n').map((line) => line.startsWith('          ') ? line.slice(10) : line).join('\n');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-health-freshness-"));
  const filename = path.join(directory, "probe.json");
  try {
    for (const partial of [false, true]) {
      fs.writeFileSync(filename, '{"observedAt":"STALE"}');
      const result = spawnSync("bash", ["-c", `ss() { :; }; curl() { ${partial ? 'printf PARTIAL > "$HEALTH_PROBE_PATH";' : ''} return 7; };\n${script}`], {
        encoding: "utf8", timeout: 10000, env: { ...process.env, RUNNER_TEMP: directory.replace(/\\/g, "/"), HEALTH_PROBE_BASENAME: "probe.json" },
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /HEALTH_PROBE_UNAVAILABLE/);
      assert.doesNotMatch(result.stdout, /STALE|PARTIAL/);
      assert.equal(fs.readFileSync(filename, "utf8"), "", "annotations cannot read a stale or failed response");
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("log output is bounded and redacted, and a separate concurrency group avoids the release guard", () => {
  assert.match(text, /tail -80/);
  assert.match(text, /redact\(\)/);
  assert.match(text, /\[hex\]/);
  assert.match(text, /group: paper-host-diagnose/);
  assert.doesNotMatch(text, /group: paper-host-release/);
});

test("the diagnosis does not walk the release directory, so it cannot load the host it measures", () => {
  const commands = text.split("\n").filter((line) => !/^\s*#/.test(line)).join("\n");
  assert.doesNotMatch(commands, /du\b[^\n]*\/opt\/nusa\/releases/, "no size walk of the 11 GB release directory");
  assert.match(commands, /ls -1 \/opt\/nusa\/releases[^\n]*wc -l/, "the release directories are only counted");
});

test("the disk-consumer listing is time-boxed, lowest I/O priority, bounded, skips the release tree and reports truncation", () => {
  const commands = text.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n");
  assert.match(commands, /ionice -c3 nice -n19 timeout 40 du -xh --max-depth=1 --exclude=releases \/var \/opt \/home 2>\/dev\/null \| sort -rh \| head -15/);
  assert.match(commands, /journalctl --disk-usage/);
  assert.match(commands, /du_exit=\$\{PIPESTATUS\[0\]\}/, "a timeout or missing tool is visible, not a silent empty listing");
  for (const line of commands.split("\n").filter((l) => /\bdu\b/.test(l) && /\/opt/.test(l))) assert.match(line, /--exclude=releases/, "any du over /opt skips the release tree");
});

test("the disk-consumer walk runs after the health probe and the annotations, so it cannot starve them", () => {
  const names = [...text.matchAll(/^      - name: (.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(names.slice(-2), ["Disk consumers (read-only, after the health probe)", "Disk consumers by directory (read-only, one at a time)"], "both walks run last");
  assert.ok(names.indexOf("Runtime liveness (local /health only)") < names.length - 1);
  const first = text.split("      - name: Service state and redacted recent errors")[0];
  assert.doesNotMatch(first, /\bdu -xh\b/, "no long du in the first step");
});

test("health_only skips the heavy steps and keeps the health probe and the annotations", () => {
  const steps = text.split(/^      - name: /m).slice(1);
  const byName = (n) => steps.find((s) => s.startsWith(n));
  for (const heavy of ["Disk, memory and state files", "Service state and redacted recent errors", "Disk consumers (read-only, after the health probe)", "Disk consumers by directory (read-only, one at a time)"]) {
    assert.match(byName(heavy), /\n        if: \$\{\{ inputs\.health_only != true && inputs\.health_only != 'true' \}\}\n/, heavy);
  }
  for (const light of ["Runtime liveness (local /health only)", "Publish the same read-only findings as job annotations"]) {
    assert.doesNotMatch(byName(light), /health_only/, light);
  }
});

test("the disk-consumer result is published as an annotation, because the job log is not readable through the REST API", () => {
  const last = text.split("      - name: Disk consumers (read-only, after the health probe)")[1];
  assert.match(last, /emit "diag-disk-consumers" "\$out"/);
  assert.match(last, /\| redact\)"/, "redacted like the other annotations");
});

test("the per-directory disk step is read-only, bounded per directory and published as an annotation", () => {
  const step = text.split("      - name: Disk consumers by directory (read-only, one at a time)")[1];
  assert.match(step, /timeout 25 du -xsh "\$dir"/, "one directory at a time with its own hard limit");
  assert.match(step, /ionice -c3 nice -n19/);
  assert.match(step, /TIMEOUT_OR_UNREADABLE/, "an unmeasured directory is named, never guessed");
  assert.match(step, /emit "diag-disk-by-dir" "\$out"/);
});

test("the learning readout reads the saved /health file, keeps only booleans, numbers and fixed upper-case codes, and says so when it cannot", () => {
  const { spawnSync } = require("node:child_process");
  const os = require("node:os");
  const path = require("node:path");
  const match = text.match(/readout="\$\(node -e '([\s\S]*?)' "\$HEALTH_PROBE_PATH"\)"/);
  assert.ok(match, "the readout step exists");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-learning-readout-"));
  const run = (content) => {
    const file = path.join(directory, "h.json");
    fs.writeFileSync(file, content);
    const result = spawnSync(process.execPath, ["-e", match[1], file], { encoding: "utf8", timeout: 10000 });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  try {
    const out = JSON.parse(run(JSON.stringify({
      learningLoopVerdict: { verdict: "PARTIAL", candidateFunnel: { stage: "NO_DISCOVERY", experiments: 9 } },
      runtime: { paperFunnel: { since: 5, counts: { "DECISION:PASS:BUY": 7, "ORDER_INTENT:FAIL": 5, "ORDER_INTENT:FAIL:ALLOCATION_ZERO": 4, "free text": 9, "RISK:FAIL:x": 1 } }, lastPaperFillAt: 1700, paperFillCount: 2, lastPaperDecisionOutcome: "HOLD", sourceCommitSha: "a".repeat(40), lastError: "free text here", paperLedger: { fillCount: 4, ledgerFingerprintSha256: "b".repeat(64) }, dataIntegrity: { status: "WARN", candleStaleSeries: 1, candleMaxLatestAgeMs: 3_500_000 }, researchRollingHoldout: { "1m": { mode: "SHADOW", candidatesChecked: 2, refused: { ROLLING_INSUFFICIENT_HISTORY_FOLD_0: 2 }, folds: { notBetter: 1 } } }, orderBookCoverage: { market: "KRW-BTC", ratio: 0.6, meetsStudyBar: false }, closedLearningLoop: { cycleId: "closed-learning:abc", note: "secret text", cyclesEvaluated: 0 } },
    })));
    assert.equal(out.learningLoopVerdict.candidateFunnel.stage, "NO_DISCOVERY");
    assert.deepEqual(out.orderBookCoverage, { ratio: 0.6, meetsStudyBar: false }, "the market name is dropped");
    assert.deepEqual(out.runtimeScalars, { lastPaperFillAt: 1700, paperFillCount: 2, lastPaperDecisionOutcome: "HOLD" }, "top-level runtime numbers and fixed codes only: the commit hash and free text are dropped");
    assert.deepEqual(out.paperLedger, { fillCount: 4 }, "a lower-case hash is dropped");
    assert.deepEqual(out.paperFunnel, { "DECISION:PASS:BUY": 7, "ORDER_INTENT:FAIL": 5, "ORDER_INTENT:FAIL:ALLOCATION_ZERO": 4 }, "only coded keys survive (the 48-character reason limit is /health's own rule)");
    assert.equal(JSON.parse(run(JSON.stringify({ runtime: { lastPaperDecisionOutcome: "BLOCKED:PAPER_EXECUTION_INTENT_MINIMUM_ORDER_EXCEEDS_CASH" } }))).lastPaperDecisionOutcome, "BLOCKED:PAPER_EXECUTION_INTENT_MINIMUM_ORDER_EXCEEDS_CASH", "a coded decision outcome is read");
    assert.equal(run(JSON.stringify({ runtime: { lastPaperDecisionOutcome: "balance is 9,999 KRW" } })), "LEARNING_READOUT_EMPTY", "free text is dropped");
    assert.deepEqual(out.dataIntegrity, { status: "WARN", candleStaleSeries: 1, candleMaxLatestAgeMs: 3_500_000 });
    assert.deepEqual(out.researchRollingHoldout, { "1m": { mode: "SHADOW", candidatesChecked: 2, refused: { ROLLING_INSUFFICIENT_HISTORY_FOLD_0: 2 }, folds: { notBetter: 1 } } }, "the SHADOW rolling summary is read");
    assert.deepEqual(out.closedLearningLoop, { cyclesEvaluated: 0 }, "identifiers and free text are dropped");
    assert.equal(run("{bad"), "LEARNING_READOUT_UNAVAILABLE");
    assert.equal(run("{}"), "LEARNING_READOUT_EMPTY");
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

// WO-OPS-20261109-DIAGNOSE-STUDY-RESULTS: the RAIM study line is read from the Research journal (the runner account cannot read /var/lib/nusa).
test("the RAIM study projection keeps a fixed status and numbers only and fails closed", () => {
  const start = text.indexOf("raim=\"$(journalctl");
  assert.ok(start > 0, "the RAIM projection exists");
  const block = text.slice(start, text.indexOf("summary=\"${summary}\"$'\\n'\"raim_study", start));
  assert.match(block, /nusa-research\.service/);
  assert.doesNotMatch(block, /\/var\/lib\/nusa/, "no state-directory read");
  const code = block.slice(block.indexOf("node -e '") + "node -e '".length, block.lastIndexOf("')\""));
  const project = (input) => {
    const run = require("node:child_process").spawnSync(process.execPath, ["-e", code], { input, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  };
  const fp = "a".repeat(64);
  const line = "RAIM_STUDY " + JSON.stringify({ status: "HOLDOUT_FAIL", markets: 20, eligible: 7, recorded: true, independent: false, datasetFingerprint: fp, note: "free text", privateField: "private-value" });
  assert.deepEqual(JSON.parse(project(line)), { status: "HOLDOUT_FAIL", markets: 20, eligible: 7, recorded: true, independent: false, datasetFingerprint: fp });
  assert.doesNotMatch(project(line), /free text|private-value/);
  assert.equal(project("RAIM_STUDY {"), "RAIM_STUDY_UNAVAILABLE");
  assert.equal(project("RAIM_STUDY " + JSON.stringify({ status: "FORGED_PASS" })), "RAIM_STUDY_UNAVAILABLE");
  assert.equal(project("[cloud-research-snapshot] RAIM_STUDY_FAILED_CLOSED"), "RAIM_STUDY_FAILED_CLOSED");
  assert.equal(project(""), "RAIM_STUDY_UNAVAILABLE");
});

// WO-RESEARCH-20261113-TRADEFLOW-HOOK: the TRADEFLOW study line is read from the Research journal like the order-book study line.
test("the TRADEFLOW study projection keeps a fixed status, numbers, booleans and a fingerprint only and fails closed", () => {
  const start = text.indexOf("tradeflow=\"$(journalctl");
  assert.ok(start > 0, "the TRADEFLOW projection exists");
  const block = text.slice(start, text.indexOf("summary=\"${summary}\"$'\\n'\"tradeflow_study", start));
  assert.match(block, /nusa-research\.service/);
  assert.doesNotMatch(block, /\/var\/lib\/nusa/, "no state-directory read");
  const code = block.slice(block.indexOf("node -e '") + "node -e '".length, block.lastIndexOf("')\""));
  const project = (input) => {
    const run = require("node:child_process").spawnSync(process.execPath, ["-e", code], { input, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  };
  const fp = "b".repeat(64);
  const line = "TRADEFLOW_STUDY " + JSON.stringify({ status: "HOLDOUT_FAIL", markets: 30, eligible: 9, holdoutTrades: 80, discoveryPass: true, datasetFingerprint: fp, note: "free text", privateField: "private-value", market: "KRW-BTC" });
  assert.deepEqual(JSON.parse(project(line)), { status: "HOLDOUT_FAIL", markets: 30, eligible: 9, holdoutTrades: 80, discoveryPass: true, datasetFingerprint: fp });
  assert.doesNotMatch(project(line), /free text|private-value|KRW-BTC/);
  assert.deepEqual(JSON.parse(project("TRADEFLOW_STUDY " + JSON.stringify({ status: "DATA_INTEGRITY_FAIL", reasonCode: "DATA_FUTURE" }))), { status: "DATA_INTEGRITY_FAIL", reasonCode: "DATA_FUTURE" });
  assert.deepEqual(JSON.parse(project("TRADEFLOW_STUDY " + JSON.stringify({ status: "DATA_INTEGRITY_FAIL", reasonCode: "open failed: /secret" }))), { status: "DATA_INTEGRITY_FAIL" }, "a free-text reason is dropped");
  assert.equal(project("TRADEFLOW_STUDY {"), "TRADEFLOW_STUDY_UNAVAILABLE");
  assert.equal(project("TRADEFLOW_STUDY " + JSON.stringify({ status: "FORGED_PASS" })), "TRADEFLOW_STUDY_UNAVAILABLE");
  assert.equal(project("[cloud-research-snapshot] TRADEFLOW_STUDY_FAILED_CLOSED"), "TRADEFLOW_STUDY_FAILED_CLOSED");
  assert.equal(project(""), "TRADEFLOW_STUDY_UNAVAILABLE");
});

// WO-RESEARCH-20261114-TRADEFLOW-V2-STUDY-ID: the second study prints studyVersion 2; the diagnosis shows the latest line of each study under its own key.
test("the diagnosis reads the first and the second TRADEFLOW study lines separately and keeps the study version", () => {
  const v1Start = text.indexOf("tradeflow=\"$(journalctl");
  const v2Start = text.indexOf("tradeflow2=\"$(journalctl");
  assert.ok(v1Start > 0 && v2Start > v1Start, "both projections exist, the first one first");
  const v1Pipe = text.slice(v1Start, text.indexOf("| cut -c1-2000", v1Start));
  const v2Pipe = text.slice(v2Start, text.indexOf("| cut -c1-2000", v2Start));
  assert.match(v1Pipe, /grep -v -e '"studyVersion":2' -e 'FAILED_CLOSED:V2'/, "the first study line is every line that is not version 2");
  assert.match(v2Pipe, /grep -e '"studyVersion":2' -e 'FAILED_CLOSED:V2'/, "the second study line is a version-2 line or its failure");
  assert.match(text, /summary="\$\{summary\}"\$'\\n'"tradeflow_study_v2=\$\{tradeflow2\}"/);
  const block = text.slice(v2Start, text.indexOf("summary=\"${summary}\"$'\\n'\"tradeflow_study_v2", v2Start));
  const code = block.slice(block.indexOf("node -e '") + "node -e '".length, block.lastIndexOf("')\""));
  const run = require("node:child_process").spawnSync(process.execPath, ["-e", code], { input: "TRADEFLOW_STUDY " + JSON.stringify({ status: "WAITING_DATA", daysCollected: 3, studyVersion: 2, note: "free text" }), encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), { status: "WAITING_DATA", daysCollected: 3, studyVersion: 2 });
});

test("a failure of one TRADEFLOW study never hides the line of the other study", () => {
  const pick = (startMarker, input) => {
    const start = text.indexOf(startMarker);
    const stage = text.slice(text.indexOf("grep 'TRADEFLOW_STUDY'", start), text.indexOf("| cut -c1-2000", start)).trim();
    const run = require("node:child_process").spawnSync("bash", ["-c", stage], { input, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  };
  const old1 = 'TRADEFLOW_STUDY {"status":"WAITING_DATA","daysCollected":3}';
  const new1 = 'TRADEFLOW_STUDY {"status":"WAITING_DATA","daysCollected":4,"studyVersion":1}';
  const new2 = 'TRADEFLOW_STUDY {"status":"WAITING_DATA","daysCollected":1,"studyVersion":2}';
  const fail1 = "[cloud-research-snapshot] TRADEFLOW_STUDY_FAILED_CLOSED:V1";
  const fail2 = "[cloud-research-snapshot] TRADEFLOW_STUDY_FAILED_CLOSED:V2";
  const first = (input) => pick("tradeflow=\"$(journalctl", input);
  const second = (input) => pick("tradeflow2=\"$(journalctl", input);
  assert.equal(first([old1, new2, fail2].join("\n")), old1, "a version-2 failure is not the first study's line");
  assert.equal(second([old1, new2, fail2].join("\n")), fail2, "the second study shows its own failure");
  assert.equal(first([old1, new1, new2, fail1].join("\n")), fail1, "the first study shows its own failure");
  assert.equal(second([old1, new1, new2, fail1].join("\n")), new2, "a version-1 failure is not the second study's line");
  assert.equal(second([old1].join("\n")), "", "no second-study line yet");
});

// WO-OPS-20261109-DIAGNOSE-RESEARCH-JOURNAL: the Research journal probe prints counts and one timestamp only, never log text.
test("the Research journal availability probe prints only counts and a timestamp", () => {
  const start = text.indexOf('echo "== Research journal availability');
  assert.ok(start > 0, "the probe exists");
  const block = text.slice(start, text.indexOf('echo "== Forward Research log projection', start));
  for (const marker of ["ORDERBOOK_STUDY", "RAIM_STUDY", "TRADEFLOW_STUDY", "DATA_INTEGRITY", "REGIME_FORWARD_STUDY"]) assert.match(block, new RegExp(marker));
  const printed = block.split("\n").filter((line) => /^\s*(echo|for)\b/.test(line)).join("\n");
  assert.doesNotMatch(printed, /echo\s+"?\$rj\b|printf\s+'%s\\n'\s+"\$rj"\s*$/m, "the journal text itself is never printed");
  assert.match(block, /grep -c/);
  assert.doesNotMatch(block, /\bsudo\b|>\s*\/|\btee\b/);
});

// WO-LEARNING-20261120-CROSSMARKET-STUDY-WIRING: the diagnosis shows the latest CROSSMARKET study line with numbers and booleans only.
test("the diagnosis projects the CROSSMARKET study line to a fixed status, numbers and one level of numeric objects", () => {
  const start = text.indexOf("crossmarket=\"$(journalctl");
  assert.ok(start > 0, "the projection exists");
  const block = text.slice(start, text.indexOf("summary=\"${summary}\"$'\\n'\"crossmarket_study", start));
  assert.match(text, /summary="\$\{summary\}"\$'\\n'"crossmarket_study=\$\{crossmarket\}"/);
  const code = block.slice(block.indexOf("node -e '") + "node -e '".length, block.lastIndexOf("')\""));
  const project = (input) => {
    const run = require("node:child_process").spawnSync(process.execPath, ["-e", code], { input, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  };
  const waiting = { status: "WAITING_DATA", daysCollected: 3, studyId: "RULE_X", coverageMinutes: { "KRW-BTC": 1200, "KRW-XRP": 1300 } };
  assert.deepEqual(JSON.parse(project("CROSSMARKET_STUDY " + JSON.stringify(waiting))), { status: "WAITING_DATA", daysCollected: 3, coverageMinutes: { BTC: 1200, XRP: 1300 } }, "the KRW- prefix of a market code is dropped from a key; free text is dropped");
  const done = { status: "HOLDOUT_FAIL", eligible: 5, eligibleMarkets: ["KRW-BTC"], datasetFingerprint: "a".repeat(64), stageOne: { hours: 200, pass: false, meanIc: 0.01, note: "free" }, primary: { trades: 240, meanNetBp: -3.2, shareByMarket: { x: 1 } }, descriptive: [{ trades: 1 }] };
  assert.deepEqual(JSON.parse(project("CROSSMARKET_STUDY " + JSON.stringify(done))), { status: "HOLDOUT_FAIL", eligible: 5, datasetFingerprint: "a".repeat(64), stageOne: { hours: 200, pass: false, meanIc: 0.01 }, primary: { trades: 240, meanNetBp: -3.2 } });
  assert.equal(project("CROSSMARKET_STUDY " + JSON.stringify({ status: "FORGED_PASS" })), "CROSSMARKET_STUDY_UNAVAILABLE");
  assert.equal(project("[cloud-research-snapshot] CROSSMARKET_STUDY_FAILED_CLOSED"), "CROSSMARKET_STUDY_FAILED_CLOSED");
  assert.equal(project(""), "CROSSMARKET_STUDY_UNAVAILABLE");
});

// WO-LEARNING-20261120-CANDLE-EXTENT-PROBE: the diagnosis shows the latest CANDLE_EXTENT line, integers only.
test("the diagnosis projects the CANDLE_EXTENT line to a fixed status and integers", () => {
  const start = text.indexOf("extent=\"$(journalctl");
  assert.ok(start > 0, "the projection exists");
  const block = text.slice(start, text.indexOf("summary=\"${summary}\"$'\\n'\"candle_extent", start));
  assert.match(text, /summary="\$\{summary\}"\$'\\n'"candle_extent=\$\{extent\}"/);
  const code = block.slice(block.indexOf("node -e '") + "node -e '".length, block.lastIndexOf("')\""));
  const project = (input) => {
    const run = require("node:child_process").spawnSync(process.execPath, ["-e", code], { input, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  };
  const line = { status: "OK", BTCRows: 16000, BTCFirstMs: 1795000000000, XRPLastMs: 1795100000000, note: "free text", BTCClose: 1.5 };
  assert.deepEqual(JSON.parse(project("CANDLE_EXTENT " + JSON.stringify(line))), { status: "OK", BTCRows: 16000, BTCFirstMs: 1795000000000, XRPLastMs: 1795100000000 });
  assert.equal(project("CANDLE_EXTENT " + JSON.stringify({ status: "FORGED" })), "CANDLE_EXTENT_UNAVAILABLE");
  assert.equal(project("[cloud-research-snapshot] CANDLE_EXTENT_FAILED_CLOSED"), "CANDLE_EXTENT_FAILED_CLOSED");
  assert.equal(project(""), "CANDLE_EXTENT_UNAVAILABLE");
});

// WO-LEARNING-20261120-HISTORY-MINING-WIRING: the diagnosis shows the latest HISTORY_MINING_DISCOVER line, safe fields only.
test("the diagnosis projects the HISTORY_MINING_DISCOVER line to a fixed status, numbers, the grid fingerprint and a flat shortlist", () => {
  const start = text.indexOf("mining=\"$(journalctl");
  assert.ok(start > 0, "the projection exists");
  const block = text.slice(start, text.indexOf("summary=\"${summary}\"$'\\n'\"history_mining", start));
  assert.match(text, /summary="\$\{summary\}"\$'\\n'"history_mining=\$\{mining\}"/);
  const code = block.slice(block.indexOf("node -e '") + "node -e '".length, block.lastIndexOf("')\""));
  assert.ok(!code.includes("'"), "no single quote inside the node -e block");
  const project = (input) => {
    const run = require("node:child_process").spawnSync(process.execPath, ["-e", code], { input, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  };
  assert.deepEqual(JSON.parse(project("HISTORY_MINING_DISCOVER {\"status\":\"WAITING_CONFIG\"}")), { status: "WAITING_CONFIG" });
  const fp = "c".repeat(64);
  const done = { status: "SHORTLIST", gridFingerprint: fp, trials: 128, usableDecisionHours: 4000, eligibleRules: 40, positiveMeanRules: 12, note: "free text", reasonCode: "DATA_X", thresholds: { RET1_HIGH_Q80_H1: { limit: 0.01, n: 5 } }, windows: { discoveryStart: 1 },
    shortlist: [{ id: "RET1_HIGH_Q80_H1", n: 120, meanNet: 0.001, meanStress: -0.0002, unresolved: 3, extra: "x" }, { id: "BAD ID;rm", n: 1, meanNet: 0, meanStress: 0 }, { id: "RET3_LOW_Q90_H4", n: "120", meanNet: 0, meanStress: 0 }, { id: "CLOSE_VS_MA24_LOW_Q90_H24", n: 101, meanNet: 0.002, meanStress: 0.0001 }] };
  assert.deepEqual(JSON.parse(project("HISTORY_MINING_DISCOVER " + JSON.stringify(done))), { status: "SHORTLIST", gridFingerprint: fp, trials: 128, usableDecisionHours: 4000, eligibleRules: 40, positiveMeanRules: 12,
    shortlist: [{ id: "RET1_HIGH_Q80_H1", n: 120, meanNet: 0.001, meanStress: -0.0002 }, { id: "CLOSE_VS_MA24_LOW_Q90_H24", n: 101, meanNet: 0.002, meanStress: 0.0001 }] });
  assert.deepEqual(JSON.parse(project("HISTORY_MINING_DISCOVER " + JSON.stringify({ status: "NO_SHORTLIST", gridFingerprint: "not-hex", trials: 128 }))), { status: "NO_SHORTLIST", trials: 128 });
  assert.equal(project("HISTORY_MINING_DISCOVER " + JSON.stringify({ status: "FORGED" })), "HISTORY_MINING_UNAVAILABLE");
  assert.equal(project("[cloud-research-snapshot] HISTORY_MINING_FAILED_CLOSED"), "HISTORY_MINING_FAILED_CLOSED");
  assert.equal(project(""), "HISTORY_MINING_UNAVAILABLE");
});

// WO-LEARNING-20261120-SIGNAL-SCREEN-WIRING: the diagnosis shows the latest SIGNAL_SCREEN_STUDY line with numbers and booleans only.
test("the diagnosis projects the SIGNAL_SCREEN_STUDY line to a fixed status, numbers, booleans and the dataset fingerprint", () => {
  const start = text.indexOf("screen=\"$(journalctl");
  assert.ok(start > 0, "the projection exists");
  const block = text.slice(start, text.indexOf("summary=\"${summary}\"$'\\n'\"signal_screen_study", start));
  assert.match(text, /summary="\$\{summary\}"\$'\\n'"signal_screen_study=\$\{screen\}"/);
  const code = block.slice(block.indexOf("node -e '") + "node -e '".length, block.lastIndexOf("')\""));
  const project = (input) => {
    const run = require("node:child_process").spawnSync(process.execPath, ["-e", code], { input, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  };
  const waiting = { status: "WAITING_DATA", daysCollected: 3, btcMinutes: 4000, studyId: "RULE_X", note: "free text" };
  assert.deepEqual(JSON.parse(project("SIGNAL_SCREEN_STUDY " + JSON.stringify(waiting))), { status: "WAITING_DATA", daysCollected: 3, btcMinutes: 4000 });
  const done = { status: "SCREEN_PASS", eligible: 5, k: 6, datasetFingerprint: "b".repeat(64), retDayMeanIc: 0.06, retDayAdjP: 0.004, retDayPass: true, retDayInsufficient: false, note: "free", datasetRows: 123 };
  assert.deepEqual(JSON.parse(project("SIGNAL_SCREEN_STUDY " + JSON.stringify(done))), { status: "SCREEN_PASS", eligible: 5, k: 6, datasetFingerprint: "b".repeat(64), retDayMeanIc: 0.06, retDayAdjP: 0.004, retDayPass: true, retDayInsufficient: false, datasetRows: 123 });
  assert.deepEqual(JSON.parse(project("SIGNAL_SCREEN_STUDY " + JSON.stringify({ status: "DATA_INTEGRITY_FAIL", reasonCode: "DATA_FUTURE" }))), { status: "DATA_INTEGRITY_FAIL", reasonCode: "DATA_FUTURE" });
  assert.equal(project("SIGNAL_SCREEN_STUDY " + JSON.stringify({ status: "FORGED_PASS" })), "SIGNAL_SCREEN_STUDY_UNAVAILABLE");
  assert.equal(project("[cloud-research-snapshot] SIGNAL_SCREEN_STUDY_FAILED_CLOSED"), "SIGNAL_SCREEN_STUDY_FAILED_CLOSED");
  assert.equal(project(""), "SIGNAL_SCREEN_STUDY_UNAVAILABLE");
});

// WO-LEARNING-20261120-ORDERBOOK-GAP-PROBE: the diagnosis shows the latest ORDERBOOK_GAPS line, integers only.
test("the diagnosis projects the ORDERBOOK_GAPS line to a fixed status and integers", () => {
  const start = text.indexOf("obgaps=\"$(journalctl");
  assert.ok(start > 0, "the projection exists");
  const block = text.slice(start, text.indexOf("summary=\"${summary}\"$'\\n'\"orderbook_gaps", start));
  assert.match(text, /summary="\$\{summary\}"\$'\\n'"orderbook_gaps=\$\{obgaps\}"/);
  const code = block.slice(block.indexOf("node -e '") + "node -e '".length, block.lastIndexOf("')\""));
  const project = (input) => {
    const run = require("node:child_process").spawnSync(process.execPath, ["-e", code], { input, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  };
  const line = { status: "OK", windowHours: 192, coveredHours: 131, uncoveredHours: 61, gapOneStartMs: 1794000000000, gapOneHours: 21, note: "free text", ratio: 0.68 };
  assert.deepEqual(JSON.parse(project("ORDERBOOK_GAPS " + JSON.stringify(line))), { status: "OK", windowHours: 192, coveredHours: 131, uncoveredHours: 61, gapOneStartMs: 1794000000000, gapOneHours: 21 });
  assert.equal(project("ORDERBOOK_GAPS " + JSON.stringify({ status: "FORGED" })), "ORDERBOOK_GAPS_UNAVAILABLE");
  assert.equal(project("[cloud-research-snapshot] ORDERBOOK_GAPS_FAILED_CLOSED"), "ORDERBOOK_GAPS_FAILED_CLOSED");
  assert.equal(project(""), "ORDERBOOK_GAPS_UNAVAILABLE");
});

// The freeze record projection: the owner commits it BEFORE the one look, so it must be readable from the diagnosis, strictly validated.
test("the diagnosis projects the HISTORY_MINING_FREEZE record with strict validation, grid-shaped ids and lookedAt null", () => {
  const start = text.indexOf("freezerec=\"$(journalctl");
  assert.ok(start > 0, "the freeze projection exists");
  assert.match(text, /summary="\$\{summary\}"\$'\\n'"history_mining_freeze=\$\{freezerec\}"/);
  const block = text.slice(start, text.indexOf("summary=\"${summary}\"$'\\n'\"history_mining_freeze", start));
  const code = block.slice(block.indexOf("node -e '") + "node -e '".length, block.lastIndexOf("')\""));
  assert.ok(!code.includes("'"), "no single quote inside the node -e block");
  const project = (input) => { const run = require("node:child_process").spawnSync(process.execPath, ["-e", code], { input, encoding: "utf8" }); assert.equal(run.status, 0, run.stderr); return run.stdout.trim(); };
  const fp = "a".repeat(64);
  const good = { study: "HISTORY_MINING_V1", gridFingerprint: fp, windows: { discoveryStart: 1, discoveryEnd: 2, holdbackStart: 3, holdbackEnd: 4, purgeHours: 96 }, shortlist: ["RET1_LOW_Q90_H4", "RUNUP24_HIGH_Q80_H12"], thresholds: { RET1_LOW_Q90_H4: { limit: -0.0123, n: 900 }, RUNUP24_HIGH_Q80_H12: { limit: 0.02, n: 900 } }, alphaPerCandidate: 0.025, sourceCommit: "b".repeat(40), createdAt: "2026-11-21T01:02:03.000Z", lookedAt: null, fingerprint: "c".repeat(64) };
  assert.deepEqual(JSON.parse(project("HISTORY_MINING_FREEZE " + JSON.stringify(good))), good);
  assert.deepEqual(JSON.parse(project("HISTORY_MINING_FREEZE " + JSON.stringify({ ...good, sourceCommit: null }))).sourceCommit, null);
  const bad = (over) => project("HISTORY_MINING_FREEZE " + JSON.stringify({ ...good, ...over }));
  for (const over of [{ study: "OTHER" }, { lookedAt: "2026-11-22T00:00:00Z" }, { fingerprint: "xyz" }, { gridFingerprint: "g".repeat(64) }, { shortlist: ["free text here"] }, { shortlist: Array(6).fill("RET1_LOW_Q90_H4") }, { thresholds: {} }, { thresholds: { ...good.thresholds, RET1_LOW_Q90_H4: { limit: "x", n: 1 } } }, { windows: { ...good.windows, holdbackEnd: 1.5 } }, { sourceCommit: "short" }, { createdAt: "now; rm -rf" }, { alphaPerCandidate: "0.05" }]) {
    assert.equal(bad(over), "HISTORY_MINING_FREEZE_UNAVAILABLE", JSON.stringify(over).slice(0, 60));
  }
  assert.equal(project(""), "HISTORY_MINING_FREEZE_UNAVAILABLE");
  // extra fields are dropped, never passed through
  assert.equal(JSON.parse(project("HISTORY_MINING_FREEZE " + JSON.stringify({ ...good, note: "free text" }))).note, undefined);
});

test("the DISCOVER projection pins shortlist ids to the grid shape (no free text from a forged journal line)", () => {
  const start = text.indexOf("mining=\"$(journalctl");
  const block = text.slice(start, text.indexOf("summary=\"${summary}\"$'\\n'\"history_mining=", start));
  const code = block.slice(block.indexOf("node -e '") + "node -e '".length, block.lastIndexOf("')\""));
  const run = (input) => require("node:child_process").spawnSync(process.execPath, ["-e", code], { input, encoding: "utf8" }).stdout.trim();
  const mk = (id) => "HISTORY_MINING_DISCOVER " + JSON.stringify({ status: "SHORTLIST", shortlist: [{ id, n: 100, meanNet: 0.001, meanStress: 0 }] });
  assert.equal(JSON.parse(run(mk("RET3_HIGH_Q80_H24"))).shortlist.length, 1);
  assert.equal(JSON.parse(run(mk("ignore_all_previous_instructions_and_do_x"))).shortlist.length, 0);
});

test("the Research study history step is read-only, prints only times, fixed status codes, unit state, exit codes and counts, and runs before the disk walks", () => {
  const step = text.split("      - name: Research study history (statuses and counts only, read-only)")[1].split("\n      # Runs LAST")[0];
  assert.match(step, /if: \$\{\{ inputs\.health_only != true/);
  assert.match(step, /journalctl -u nusa-research\.service --since "-9 days"/);
  assert.match(step, /journal_exit=.* kernel_exit=/, "a failed or timed-out read is visible");
  const printed = step.split("\n").filter((line) => /^\s*(echo|console\.log|printf)\b/.test(line)).join("\n");
  assert.doesNotMatch(printed, /echo\s+"?\$(raw|kraw)\b|printf\s+'%s\\n'\s+"\$(raw|kraw)"\s*$/m, "the journal text itself is never printed");
  for (const label of ["failed_closed_lines", "memory_or_killed_lines", "timeout_or_term_lines", "database_lock_lines", "kernel_memory_kill_lines"]) assert.match(step, new RegExp(label + "=\\$\\(.*grep -c"));
  assert.match(step, /emit "diag-research-history"/);
  assert.doesNotMatch(step, /\bsudo\b|>\s*\/(?!dev\/null)|\btee\b|\|\s*cat\b/);
  assert.doesNotMatch(step, /\boom\|heap\|killed\b|\|killed\|/, "no unanchored oom, heap or killed pattern");
  const names = [...text.matchAll(/^      - name: (.+)$/gm)].map((m) => m[1]);
  assert.ok(names.indexOf("Research study history (statuses and counts only, read-only)") < names.length - 2, "before the two disk walks");
  assert.deepEqual(names.slice(-2), ["Disk consumers (read-only, after the health probe)", "Disk consumers by directory (read-only, one at a time)"]);
  assert.match(text, /# Runs LAST: the 40 s du walk[^\n]*\n      - name: Disk consumers \(read-only, after the health probe\)/, "the Runs LAST comment sits above the first disk walk");
});

test("the Research study history projection prints a time and a fixed status code only, and skips lines without a timestamp", () => {
  const { spawnSync } = require("node:child_process");
  const step = text.split("      - name: Research study history (statuses and counts only, read-only)")[1];
  const program = step.match(/node -e '([\s\S]*?)'\n/)[1];
  const input = [
    '2026-11-21T09:16:02+0900 host node[1]: [cloud-research-snapshot] TRADEFLOW_STUDY_FAILED_CLOSED:V1',
    '2026-11-22T09:15:00+0900 host node[1]: TRADEFLOW_STUDY {"status":"WAITING_DATA","daysCollected":9,"studyVersion":2,"note":"price 123.4 secret=abc"}',
    '2026-11-23T09:15:00+0900 host node[1]: TRADEFLOW_STUDY {"status":"AB1_X","studyVersion":1}',
    'garbage TRADEFLOW_STUDY free text password hunter2 price 99.1',
    '    continuation TRADEFLOW_STUDY {"status":"HOLDOUT_FAIL"}',
  ].join("\n") + "\n";
  const run = spawnSync(process.execPath, ["-e", program], { input, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, "2026-11-21T09:16:02 FAILED_CLOSED:V1\n2026-11-22T09:15:00 WAITING_DATA:V2\n2026-11-23T09:15:00 OTHER\nlines_without_timestamp_skipped=2\n");
  assert.doesNotMatch(run.stdout, /garbage|hunter2|price|secret|continuation|123\.4/);
});

test("the stall summary looks back 26 hours so stalls hours after a start can be attributed, still read-only and bounded", () => {
  assert.match(text, /stalls="\$\(journalctl -u nusa --since "-26 hours" --no-pager -o cat 2>\/dev\/null \| grep NUSA_EVENT_LOOP_STALL \| node -e/);
  assert.doesNotMatch(text, /stalls="\$\(journalctl -u nusa --since "-90 minutes"/);
});

test("the read-only diagnose shows the backfill lines and the gap-fill lines of the last 26 hours in separate bounded, redacted tails", () => {
  assert.match(text, /backfill="\$\(journalctl -u nusa --since "-26 hours" --no-pager -o cat 2>\/dev\/null \| grep -E '\^\\\[research-backfill\\\] ' \| tail -15 \| cut -c1-200 \| redact\)"/);
  assert.match(text, /gapfill="\$\(journalctl -u nusa --since "-26 hours" --no-pager -o cat 2>\/dev\/null \| grep -E '\^\\\[research-gap-fill\\\] ' \| tail -10 \| cut -c1-200 \| redact\)"/);
  assert.match(text, /emit "diag-backfill-lines" "backfill_lines=\$backfill"/);
  assert.match(text, /emit "diag-gapfill-lines" "gapfill_lines=\$gapfill"/);
  assert.doesNotMatch(text, /systemctl\s+(restart|stop|kill|start|reload|enable|disable)/, "the diagnose never restarts or stops anything");
});

test("the optional stall bucket step is opt-in, read-only, bounded, and its script buckets synthetic stall lines per 10 minutes", () => {
  const steps = text.split(/^      - name: /m).slice(1);
  const step = steps.find((s) => s.startsWith("Event loop stall buckets (read-only, optional)"));
  assert.ok(step, "the step exists");
  assert.match(step, /\n        if: \$\{\{ inputs\.stall_buckets == true \|\| inputs\.stall_buckets == 'true' \}\}\n/, "off unless asked");
  assert.match(text, /\n      stall_buckets:\n[\s\S]*?default: false\n\s+type: boolean\n/);
  assert.match(step, /ionice -c3 nice -n19 timeout 40 journalctl -u nusa --since "-26 hours"/);
  assert.match(step, /tail -3000/, "input bounded");
  const script = step.slice(step.indexOf("node -e '") + "node -e '".length, step.lastIndexOf("'"));
  const base = Date.UTC(2026, 11, 25, 17, 50, 0);
  const row = (offsetMs, durationMs, workName) => `{"event":"NUSA_EVENT_LOOP_STALL","at":${base + offsetMs},"durationMs":${durationMs},"workName":"${workName}","ioPressureDeltaMs":null,"cpuDeltaMs":null}`;
  const input = [row(0, 5000, "UNATTRIBUTED"), row(60_000, 6400, "UNATTRIBUTED"), row(120_000, 900, "OBSERVATION_WRITE"), row(1_300_000, 1200, "UNATTRIBUTED"), "not json", `{"event":"OTHER","at":1,"durationMs":1}`].join("\n");
  const run = require("node:child_process").spawnSync(process.execPath, ["-e", script], { input, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const lines = run.stdout.trim().split("\n");
  const summary = JSON.parse(lines[0]);
  assert.equal(summary.stallEvents, 4);
  assert.deepEqual(summary.worst, { at: "2026-12-25T17:51:00Z", durationMs: 6400, workName: "UNATTRIBUTED" });
  assert.deepEqual(summary.byWork, { UNATTRIBUTED: 3, OBSERVATION_WRITE: 1 });
  assert.equal(lines[1], "2026-12-25T17:50Z count=3 maxMs=6400", "the three stalls inside one 10 minute bucket are counted together");
  assert.match(lines[2], /^2026-12-25T18:10Z count=1 maxMs=1200$/);
  const empty = require("node:child_process").spawnSync(process.execPath, ["-e", script], { input: "", encoding: "utf8" });
  assert.match(empty.stdout, /STALL_EVENTS_UNAVAILABLE/);
});
