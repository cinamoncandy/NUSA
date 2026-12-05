"use strict";
// Synthetic-only tests of scripts/alpha-lab/status-publisher.js with the REAL exporter, the REAL registry writer and cohort1's OWN chain and checkpoint
// functions. Nothing is fetched; no price, candle or order-book value exists in any fixture (the closes/status files hold a placeholder line).
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const registry = require("../scripts/alpha-lab/registry.js");
const cohort = require("../scripts/alpha-lab/cohort1.js");
const exporter = require("../scripts/alpha-lab/status-export-v2.js");
const publisher = require("../scripts/alpha-lab/status-publisher.js");
const supportsNoFollow = Number.isSafeInteger(fs.constants.O_NOFOLLOW) && fs.constants.O_NOFOLLOW !== 0;

const ROOT = path.resolve(__dirname, "..");
const REPO = "owner/nusa";
const IDS = cohort.HYPOTHESES.map((h) => h.id);
const REGISTRATION = fs.readFileSync(path.join(ROOT, publisher.REGISTRATION_DOC));
const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const HEAD_A = "a".repeat(40), HEAD_B = "b".repeat(40), SCHEDULE_SHA = "c".repeat(40);
const DAY = 86400000;
const dayText = (index) => new Date(cohort.FIRST_SIGNAL_DAY + index * DAY).toISOString().slice(0, 10);

const cleanups = [];
function tmp(name) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), `publisher-${name}-`)); cleanups.push(dir); return dir; }
test.after(() => { for (const dir of cleanups) fs.rmSync(dir, { recursive: true, force: true }); });

function readSpec(id) { return JSON.parse(fs.readFileSync(path.join(ROOT, "research/alpha-lab/hypotheses", id + ".json"), "utf8")); }
/** A synthetic repository root: a registry built by the real writer from the given specs, plus the real pinned universe, schedule and addendum. */
function makeRepo({ specs = IDS.map(readSpec), addendum } = {}) {
  const dir = tmp("repo");
  for (const file of ["docs/research-data/broad-universe-filter-count-20bp-2026-11-24.json", "research/alpha-lab/evaluation-schedule.json", publisher.ADDENDUM_DOC]) {
    fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, file), path.join(dir, file));
  }
  if (addendum !== undefined) fs.writeFileSync(path.join(dir, publisher.ADDENDUM_DOC), addendum);
  fs.writeFileSync(path.join(dir, "programme.json"), exporter.canonical({ annualAlpha: 0.2, schemaVersion: 1 }) + "\n");
  const registryPath = path.join(dir, "research/alpha-lab/registry/events.jsonl");
  const checkpointPath = path.join(path.dirname(registryPath), "anchor.json");
  fs.mkdirSync(path.dirname(registryPath), { recursive: true });
  const emptyBytes = Buffer.alloc(0);
  fs.writeFileSync(registryPath, emptyBytes, { mode: 0o600 });
  fs.writeFileSync(checkpointPath, `${registry.canonicalJson({
    schemaVersion: 1,
    registrySha256: sha256(emptyBytes),
    registrySequence: 0,
    tailRowSha256: "0".repeat(64),
  })}\n`, { mode: 0o600 });
  for (const spec of specs) {
    const file = path.join(dir, `spec-${spec.id}.json`);
    fs.writeFileSync(file, exporter.canonical(spec) + "\n");
    registry.registerHypothesis(registryPath, file, { checkpointPath, programmePath: path.join(dir, "programme.json"), now: () => new Date("2026-12-02T00:00:00Z") });
  }
  return dir;
}

function writeArtifact(dir, { days, runId, headSha = HEAD_A, manifest = {}, mutate } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  for (const id of IDS) {
    const rows = cohort.chain(Array.from({ length: days }, (_, i) => ({ day: dayText(i), status: "OK", strategyNet: 0.001, benchmarkReturn: 0.0005, gross: 0.0005, net: 0.0005 })));
    fs.writeFileSync(path.join(dir, id + ".jsonl"), rows.map((row) => JSON.stringify(row)).join("\n") + (days ? "\n" : ""));
  }
  if (days > 0) for (const file of ["status.json", "closes.jsonl"]) fs.writeFileSync(path.join(dir, file), "synthetic placeholder\n");
  if (mutate) mutate(dir);
  let contents;
  try { contents = cohort.checkpointContents(dir, REGISTRATION); } catch { contents = { registrationSha256: sha256(REGISTRATION), lastObservationDay: dayText(days - 1), files: {} }; }
  const body = { schemaVersion: 1, protocol: publisher.MANIFEST_PROTOCOL, runId: String(runId), runAttempt: 1, headSha, previousMainRunId: null, createdAtUtc: "2026-12-08T00:41:00.000Z", contents, ...manifest };
  const bytes = JSON.stringify(body) + "\n";
  fs.writeFileSync(path.join(dir, "checkpoint.json"), bytes);
  return sha256(bytes);
}

function runMeta(id, extra = {}) {
  return { id, event: "schedule", head_branch: "main", status: "completed", conclusion: "success", path: publisher.RECORDER_WORKFLOW_PATH, head_sha: HEAD_A, run_attempt: 1,
    created_at: "2026-12-08T00:40:30Z", repository: { full_name: REPO }, head_repository: { full_name: REPO }, ...extra };
}
function eventRun(id, conclusion, created = "2026-12-08T00:45:00Z") { return { id, conclusion, created_at: created, run_attempt: 1, head_sha: HEAD_A }; }

/** The files the workflow collects, as a directory. */
function makeInputs({ days = 3, observed = true, event = eventRun(500, "success"), obsRunId = 500, anchorLines, manifest, mutate, registration = REGISTRATION,
  now = "2026-12-09T01:00:00Z", scheduleCommit = `${SCHEDULE_SHA}\t2026-12-01T10:00:00+00:00\n`, ancestor = "true", first = { id: 100, createdAt: "2026-12-06T00:40:30Z" } } = {}) {
  const dir = tmp("in");
  fs.writeFileSync(path.join(dir, "event.json"), JSON.stringify(event));
  fs.writeFileSync(path.join(dir, "now.txt"), now + "\n");
  fs.writeFileSync(path.join(dir, "schedule-commit.txt"), scheduleCommit);
  fs.writeFileSync(path.join(dir, "ancestor.txt"), ancestor + "\n");
  if (observed) {
    const anchor = writeArtifact(path.join(dir, "artifact"), { days, runId: obsRunId, manifest, mutate });
    fs.writeFileSync(path.join(dir, "obs-run.json"), JSON.stringify(runMeta(obsRunId)));
    const lines = anchorLines ?? [`2026-12-08T00:41:00.1Z COHORT1_CHECKPOINT ${anchor}`];
    fs.writeFileSync(path.join(dir, "obs.log"), ["noise line", ...lines, "echo \"COHORT1_CHECKPOINT $digest\""].join("\n") + "\n");
    fs.writeFileSync(path.join(dir, "registration.bin"), registration);
    if (days > 0 && first) {
      fs.writeFileSync(path.join(dir, "first-candidates.json"), JSON.stringify({ complete: true, candidates: [{ run: runMeta(first.id, { created_at: first.createdAt }), lastObservationDay: dayText(0), artifactAvailable: true }] }));
    }
  }
  return dir;
}
function buildWith(inputs, repo = makeRepo()) {
  const outDir = path.join(tmp("out"), "o");
  const result = publisher.build({ inDir: inputs, outDir, repoRoot: repo, repository: REPO });
  return { ...result, outDir, status: JSON.parse(result.statusText) };
}
const throwsCode = (fn, code) => assert.throws(fn, (error) => error.message === code, `expected ${code}`);
const noFiles = (inputs, repo, code) => {
  const outDir = path.join(tmp("out"), "o");
  throwsCode(() => publisher.build({ inDir: inputs, outDir, repoRoot: repo ?? makeRepo(), repository: REPO }), code);
  assert.equal(fs.existsSync(outDir), false, `${code}: nothing was written`);
};

test("E5 passes the registry's paired checkpoint to the strict v2 exporter", () => {
  const input = publisher.assembleExporterInput({registryPath: "/synthetic/events.jsonl", checkpointPath: "/synthetic/anchor.json"});
  assert.equal(input.registryPath, "/synthetic/events.jsonl");
  assert.equal(input.checkpointPath, "/synthetic/anchor.json");
});

describe("E5 publisher filesystem integration with strict registry reads", {skip: supportsNoFollow ? false : "requires O_NOFOLLOW for authoritative registry reads"}, () => {
// ---- A1 ----
test("A1 happy path: the exporter accepts the build, publication.json is canonical and no return key appears before an evaluation day", () => {
  const { status, statusText, publicationText, outDir } = buildWith(makeInputs());
  assert.deepEqual(Object.keys(status).sort(), ["hypotheses", "schemaVersion"]);
  assert.deepEqual(status.hypotheses.map((h) => h.id), IDS);
  for (const h of status.hypotheses) {
    assert.equal(h.recording.lastGoodObservationDay, dayText(2));
    assert.equal(h.recording.status, "RECORDING");
    assert.deepEqual(h.evaluation.points.map((p) => p.status), ["NOT_DUE", "NOT_DUE"]);
  }
  assert.doesNotMatch(statusText, /strategyNetReturn|benchmarkReturn|excessReturn/);
  assert.equal(exporter.serializeStatusV2(status), statusText, "the exporter's own bytes");
  const publication = JSON.parse(publicationText);
  assert.equal(exporter.canonical(publication) + "\n", publicationText);
  assert.equal(publication.snapshotSha256, sha256(statusText));
  assert.deepEqual(publication.firstObservationRun, { id: 100, headSha: HEAD_A, createdAtUtc: "2026-12-06T00:40:30Z" });
  assert.deepEqual(fs.readdirSync(outDir).sort(), ["publication.json", "status-v2.json"]);
  assert.equal(fs.readFileSync(path.join(outDir, "status-v2.json"), "utf8"), statusText);
});

// ---- A2 ----
test("A2 provenance guards: each is refused and nothing is written", () => {
  noFiles(makeInputs({ manifest: { runId: "501" } }), null, "RECORDER_CHECKPOINT_PROVENANCE_INVALID");
  noFiles(makeInputs({ manifest: { headSha: HEAD_B } }), null, "RECORDER_CHECKPOINT_PROVENANCE_INVALID");
  noFiles(makeInputs({ manifest: { protocol: "other" } }), null, "RECORDER_CHECKPOINT_PROVENANCE_INVALID");
  noFiles(makeInputs({ manifest: { schemaVersion: 2 } }), null, "RECORDER_CHECKPOINT_PROVENANCE_INVALID");
  noFiles(makeInputs({ anchorLines: [] }), null, "ANCHOR_MISSING");
  noFiles(makeInputs({ anchorLines: ["x COHORT1_CHECKPOINT " + "1".repeat(64), "y COHORT1_CHECKPOINT " + "1".repeat(64)] }), null, "ANCHOR_AMBIGUOUS");
  noFiles(makeInputs({ anchorLines: ["x COHORT1_CHECKPOINT " + "1".repeat(64)] }), null, "CHECKPOINT_ANCHOR_MISMATCH");
});

test("A2 a changed, truncated or wrongly registered artifact is built with every figure withheld (CHAIN_UNVERIFIED), never published", () => {
  const cases = {
    "a row edited in place": (dir) => { const file = path.join(dir, IDS[0] + ".jsonl"); fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("0.001", "0.002")); },
    "a file truncated mid-line": (dir) => { const file = path.join(dir, IDS[1] + ".jsonl"); fs.writeFileSync(file, fs.readFileSync(file, "utf8").slice(0, -20)); },
    "a file shorter than its siblings": (dir) => { const file = path.join(dir, IDS[2] + ".jsonl"); fs.writeFileSync(file, fs.readFileSync(file, "utf8").split("\n").slice(0, 2).join("\n") + "\n"); },
  };
  for (const [label, mutate] of Object.entries(cases)) {
    // The manifest is written AFTER the mutation from whatever is on disk; the exporter must still refuse to trust it.
    const { status } = buildWith(makeInputs({ days: 4, mutate, now: "2026-12-26T01:00:00Z" }));
    for (const h of status.hypotheses) {
      assert.notEqual(h.recording.status, "RECORDING", label);
      assert.ok(h.evaluation.points.every((p) => p.status !== "PUBLISHED"), label);
      assert.deepEqual(h.evaluation.points.map((p) => p.reasonCode), ["CHAIN_UNVERIFIED", "CHAIN_UNVERIFIED"].slice(0, h.evaluation.points.length), label);
    }
  }
  // A consistent re-chained rewrite: the recomputed checkpoint no longer equals the one the recorder wrote.
  const rewritten = makeInputs({ days: 3, now: "2026-12-26T01:00:00Z" });
  const manifestPath = path.join(rewritten, "artifact", "checkpoint.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const file = path.join(rewritten, "artifact", IDS[0] + ".jsonl");
  const rows = cohort.chain(Array.from({ length: 3 }, (_, i) => ({ day: dayText(i), status: "OK", strategyNet: 0.01, benchmarkReturn: 0, gross: 0.01, net: 0.01 })));
  fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  assert.notEqual(cohort.checkpointContents(path.join(rewritten, "artifact"), REGISTRATION).files[IDS[0] + ".jsonl"], manifest.contents.files[IDS[0] + ".jsonl"]);
  const { status } = buildWith(rewritten);
  assert.ok(status.hypotheses.every((h) => h.recording.status === "UNKNOWN"));
});

test("A2 registration bytes taken from the wrong commit are not trusted", () => {
  const { status } = buildWith(makeInputs({ registration: Buffer.from("another registration document\n") , now: "2026-12-26T01:00:00Z" }));
  for (const h of status.hypotheses) {
    assert.equal(h.recording.status, "UNKNOWN");
    assert.ok(h.evaluation.points.every((p) => p.status === "WITHHELD" && p.reasonCode === "CHAIN_UNVERIFIED"));
  }
});

// ---- A3 ----
test("A3 a failed recorder run: the last good observation and the failed run's id are published, status INTERRUPTED", () => {
  const { status } = buildWith(makeInputs({ days: 3, obsRunId: 400, event: eventRun(500, "failure") }));
  for (const h of status.hypotheses) {
    assert.equal(h.recording.status, "INTERRUPTED");
    assert.equal(h.recording.lastGoodObservationDay, dayText(2));
    assert.deepEqual(h.recording.interruption, { sinceDay: "2026-12-08", reasonCode: "RUN_FAILED", runId: 500 });
  }
  const none = buildWith(makeInputs({ observed: false, event: eventRun(500, "failure") }));
  for (const h of none.status.hypotheses) {
    assert.equal(h.recording.status, "INTERRUPTED");
    assert.equal(h.recording.lastGoodObservationDay, null);
    assert.equal(h.recording.interruption.runId, 500);
  }
  assert.equal(JSON.parse(none.publicationText).firstObservationRun, null);
});

// ---- A4 ----
test("A4 an empty registry or one lacking any cohort 1 id is refused before anything is written", () => {
  const inputs = makeInputs();
  noFiles(inputs, makeRepo({ specs: [] }), "REGISTRY_INCOMPLETE");
  for (const missing of IDS) noFiles(inputs, makeRepo({ specs: IDS.filter((id) => id !== missing).map(readSpec) }), "REGISTRY_INCOMPLETE");
});

test("A4 the completeness rule is 'at least cohort 1'; today the merged exporter itself refuses any other registered hypothesis, and a differing universe or signal fails with its code", () => {
  // Deviation from the work order text, found by running it: status-export-v2.js (merged, not editable here) throws COHORT_REGISTRY_MISMATCH for a registered
  // hypothesis that is not one of the three cohort 1 ids. So an extra hypothesis cannot be published until the exporter learns later cohorts; the
  // publisher's own rule stays "contains every cohort 1 id" and does not add a second, stricter one. This test pins the real behaviour.
  const extra = { ...readSpec(IDS[0]), id: "C2_EXTRA_H5", alphaSpent: 0.001, hold: 7, shortNameKo: "추가 가설" };
  noFiles(makeInputs(), makeRepo({ specs: [...IDS.map(readSpec), extra] }), "COHORT_REGISTRY_MISMATCH");
  const wrongUniverse = { ...readSpec(IDS[1]), universe: readSpec(IDS[1]).universe.slice(1) };
  noFiles(makeInputs(), makeRepo({ specs: [readSpec(IDS[0]), wrongUniverse, readSpec(IDS[2])] }), "COHORT_REGISTRY_MISMATCH");
  const wrongSignal = { ...readSpec(IDS[2]), signal: { kind: "low_volatility", lookbackDays: 20 } };
  noFiles(makeInputs(), makeRepo({ specs: [readSpec(IDS[0]), readSpec(IDS[1]), wrongSignal] }), "COHORT_REGISTRY_MISMATCH");
});

// ---- A5 ----
test("A5 schedule evidence: the pin line, the ancestry and the clock each decide, and a failure withholds with SCHEDULE_UNVERIFIED", () => {
  const good = buildWith(makeInputs());
  assert.ok(good.status.hypotheses.every((h) => h.evaluation.points.length === 2), "positive control: a verified schedule shows its points");
  const real = fs.readFileSync(path.join(ROOT, publisher.ADDENDUM_DOC), "utf8");
  const pinLine = real.split("\n").find((line) => line.startsWith("- Evaluation schedule: `research/alpha-lab/evaluation-schedule.json`"));
  assert.ok(pinLine);
  const withheld = (built) => built.status.hypotheses.every((h) => h.evaluation.status === "WITHHELD" && h.evaluation.reasonCode === "SCHEDULE_UNVERIFIED" && h.evaluation.points.length === 0);
  assert.ok(withheld(buildWith(makeInputs(), makeRepo({ addendum: real.replace(pinLine, "no pin") }))), "pin absent");
  assert.ok(withheld(buildWith(makeInputs(), makeRepo({ addendum: real + "\n" + pinLine + "\n" }))), "pin duplicated");
  assert.ok(withheld(buildWith(makeInputs({ ancestor: "false" }))), "not an ancestor");
  assert.ok(withheld(buildWith(makeInputs({ scheduleCommit: `${SCHEDULE_SHA}\t2026-12-06T00:40:30+00:00\n` }))), "committed at the run's own instant, not earlier");
  assert.ok(withheld(buildWith(makeInputs({ scheduleCommit: "" }))), "no schedule commit");
  assert.deepEqual(publisher.parseScheduleCommit(`${SCHEDULE_SHA}\t2026-12-01T19:00:00+09:00\n`), { sha: SCHEDULE_SHA, committedAtUtc: "2026-12-01T10:00:00Z" });
  assert.equal(publisher.parseScheduleCommit("garbage"), null);
});

test("A5 the ancestry command the workflow uses distinguishes ancestor, non-ancestor and error in a synthetic git repository", () => {
  const { execFileSync, spawnSync } = require("node:child_process");
  const dir = tmp("git");
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false"); git("config", "core.eol", "lf");
  fs.writeFileSync(path.join(dir, "a"), "1"); git("add", "a"); git("commit", "-q", "-m", "one"); const first = git("rev-parse", "HEAD");
  fs.writeFileSync(path.join(dir, "a"), "2"); git("commit", "-q", "-am", "two"); const second = git("rev-parse", "HEAD");
  const code = (a, b) => spawnSync("git", ["-C", dir, "merge-base", "--is-ancestor", a, b]).status;
  assert.equal(code(first, second), 0);
  assert.equal(code(second, first), 1);
  assert.equal(code("f".repeat(40), second) > 1, true);
  const workflow = fs.readFileSync(path.join(ROOT, ".github/workflows/research-alpha-lab-status-publisher.yml"), "utf8").replace(/\r\n/g, "\n");
  assert.match(workflow, /git merge-base --is-ancestor "\$schedule_sha" "\$first_sha" \|\| status=\$\?/);
  assert.match(workflow, /git log -1 --format='%H%x09%cI' origin\/main -- research\/alpha-lab\/evaluation-schedule\.json/);
});

// ---- A6 ----
test("A6 publication.json: freshness comes from the injected clock, changes every run and ties to the snapshot bytes; oversize or non-canonical snapshots are refused", () => {
  const one = buildWith(makeInputs({ now: "2026-12-09T01:00:00Z" }));
  const two = buildWith(makeInputs({ now: "2026-12-09T13:00:00Z", event: eventRun(501, "success", "2026-12-09T00:45:00Z"), obsRunId: 501 }));
  assert.equal(JSON.parse(one.publicationText).publishedAtUtc, "2026-12-09T01:00:00Z");
  assert.equal(JSON.parse(two.publicationText).publishedAtUtc, "2026-12-09T13:00:00Z");
  const sameBytes = publisher.buildPublication({ source: { runId: 500, conclusion: "success", runAttempt: 1, headSha: HEAD_A }, publishedAtUtc: "2026-12-09T01:00:00Z", statusText: one.statusText, firstObservationRun: null });
  const later = publisher.buildPublication({ source: { runId: 501, conclusion: "success", runAttempt: 1, headSha: HEAD_A }, publishedAtUtc: "2026-12-10T01:00:00Z", statusText: one.statusText, firstObservationRun: null });
  assert.notEqual(sameBytes, later, "equal snapshot bytes, different publication");
  assert.equal(JSON.parse(sameBytes).snapshotSha256, sha256(one.statusText));
  assert.ok(publisher.verifyPublication(one.publicationText, one.statusText));
  throwsCode(() => publisher.verifyPublication(one.publicationText, one.statusText + " "), "PUBLICATION_INVALID");
  throwsCode(() => publisher.verifyPublication(JSON.stringify(JSON.parse(one.publicationText), null, 2) + "\n", one.statusText), "PUBLICATION_NOT_CANONICAL");
  throwsCode(() => publisher.prePublishChecks(JSON.stringify(JSON.parse(one.statusText))), "STATUS_NOT_CANONICAL");
  throwsCode(() => publisher.prePublishChecks(one.statusText + " ".repeat(publisher.MAX_STATUS_BYTES)), "STATUS_TOO_LARGE");
  const extraKey = JSON.stringify({ ...JSON.parse(one.statusText), extra: 1 }, null, 2) + "\n";
  throwsCode(() => publisher.prePublishChecks(extraKey), "STATUS_KEYS_INVALID");
  throwsCode(() => publisher.buildPublication({ source: { runId: 500, conclusion: "success", runAttempt: 1, headSha: HEAD_A }, publishedAtUtc: "yesterday", statusText: one.statusText, firstObservationRun: null }), "PUBLICATION_INPUT_INVALID");
});

// ---- first observation run ----
const metaRun = (id, created, head = HEAD_A) => publisher.validateRecorderRun(runMeta(id, { created_at: created, head_sha: head }), REPO);
const cand = (id, created, day, artifactAvailable = true) => ({ run: metaRun(id, created), lastObservationDay: day, artifactAvailable });
const listing = (candidates, complete = true) => ({ complete, candidates });
const writeListing = (inputs, value) => fs.writeFileSync(path.join(inputs, "first-candidates.json"), JSON.stringify(value));
const rawCand = (id, created, day, artifactAvailable = true) => ({ run: runMeta(id, { created_at: created }), lastObservationDay: day, artifactAvailable });

test("the first observation run is chosen once, then only re-verified from run metadata; a changed record stops the publisher", () => {
  assert.deepEqual(publisher.selectFirstObservationRun(listing([
    cand(90, "2026-12-05T00:40:30Z", null), cand(100, "2026-12-06T00:40:30Z", "2026-12-06"), cand(101, "2026-12-07T00:40:30Z", "2026-12-07"),
  ])), { id: 100, headSha: HEAD_A, createdAtUtc: "2026-12-06T00:40:30Z" });
  const stored = { id: 100, headSha: HEAD_A, createdAtUtc: "2026-12-06T00:40:30Z" };
  assert.deepEqual(publisher.verifyStoredFirstRun(stored, metaRun(100, "2026-12-06T00:40:30Z")), stored);
  throwsCode(() => publisher.verifyStoredFirstRun(stored, metaRun(100, "2026-12-06T00:40:30Z", HEAD_B)), "FIRST_RUN_REVERIFY_FAILED");
  throwsCode(() => publisher.verifyStoredFirstRun(stored, metaRun(101, "2026-12-06T00:40:30Z")), "FIRST_RUN_REVERIFY_FAILED");
  // End to end: a stored record is used without candidates; a failing re-verification stops the build and nothing is written.
  const inputs = makeInputs({ first: null });
  fs.writeFileSync(path.join(inputs, "stored-publication.json"), JSON.stringify({ firstObservationRun: stored }));
  fs.writeFileSync(path.join(inputs, "first-run-meta.json"), JSON.stringify(runMeta(100, { created_at: "2026-12-06T00:40:30Z" })));
  assert.deepEqual(JSON.parse(buildWith(inputs).publicationText).firstObservationRun, stored);
  fs.writeFileSync(path.join(inputs, "first-run-meta.json"), JSON.stringify(runMeta(100, { created_at: "2026-12-06T00:40:30Z", conclusion: "failure" })));
  noFiles(inputs, null, "RECORDER_RUN_INVALID");
});

test("FIRST_RUN_UNDETERMINED: no candidate with an observation day, no listing, or an empty list stops the publisher", () => {
  throwsCode(() => publisher.selectFirstObservationRun(listing([cand(90, "2026-12-05T00:40:30Z", null)])), "FIRST_RUN_UNDETERMINED");
  throwsCode(() => publisher.selectFirstObservationRun(listing([])), "FIRST_RUN_UNDETERMINED");
  throwsCode(() => publisher.selectFirstObservationRun(null), "FIRST_RUN_UNDETERMINED");
  const inputs = makeInputs({ first: null });
  writeListing(inputs, { complete: true, candidates: [rawCand(90, "2026-12-05T00:40:30Z", null)] });
  noFiles(inputs, null, "FIRST_RUN_UNDETERMINED");
});

test("regression: the artifact of the FIRST observation run is expired or missing, so the next run is never taken as the first (FIRST_RUN_UNDETERMINED)", () => {
  // Run 100 recorded the first observation day, but its artifact has expired; run 101 (the next day) still has one with a day.
  const expiredFirst = listing([
    cand(90, "2026-12-05T00:40:30Z", null),
    cand(100, "2026-12-06T00:40:30Z", null, false),
    cand(101, "2026-12-07T00:40:30Z", "2026-12-07"),
  ]);
  throwsCode(() => publisher.selectFirstObservationRun(expiredFirst), "FIRST_RUN_UNDETERMINED");
  // The same, if the walk already stopped at the unavailable run (what the workflow writes).
  throwsCode(() => publisher.selectFirstObservationRun(listing([cand(90, "2026-12-05T00:40:30Z", null), cand(100, "2026-12-06T00:40:30Z", null, false)])), "FIRST_RUN_UNDETERMINED");
  // An unavailable run anywhere before the answer stops it, also the oldest one.
  throwsCode(() => publisher.selectFirstObservationRun(listing([cand(80, "2026-12-04T00:40:30Z", null, false), cand(100, "2026-12-06T00:40:30Z", "2026-12-06")])), "FIRST_RUN_UNDETERMINED");
  // End to end through the build: nothing is written, and an observation run whose own artifact is fine does not rescue it.
  const inputs = makeInputs({ first: null });
  writeListing(inputs, { complete: true, candidates: [rawCand(90, "2026-12-05T00:40:30Z", null), rawCand(100, "2026-12-06T00:40:30Z", null, false)] });
  noFiles(inputs, null, "FIRST_RUN_UNDETERMINED");
  // Positive control: with every artifact present the earliest run with a day is the first.
  assert.equal(publisher.selectFirstObservationRun(listing([cand(90, "2026-12-05T00:40:30Z", null), cand(100, "2026-12-06T00:40:30Z", "2026-12-06")])).id, 100);
});

test("regression: more than 100 past runs. An incomplete list (not read to its end) is no proof; the first observation as the 101st past run is found only from the complete list", () => {
  const run = (index) => `2026-${String(Math.floor(index / 28) + 1).padStart(2, "0")}-${String((index % 28) + 1).padStart(2, "0")}T00:40:30Z`;
  // 130 successful runs, oldest first: runs 1..100 have no observation day, run 101 is the first with one.
  const all = Array.from({ length: 130 }, (_, i) => cand(1000 + i, run(i), i + 1 >= 101 ? dayText(i + 1 - 101) : null));
  // What the first page alone (the newest 100) would show: no run without an observation day, i.e. the first 30 runs are missing.
  const newestHundred = all.slice(30);
  throwsCode(() => publisher.selectFirstObservationRun(listing(newestHundred, false)), "FIRST_RUN_UNDETERMINED");
  throwsCode(() => publisher.selectFirstObservationRun(listing(all, false)), "FIRST_RUN_UNDETERMINED");
  // Without the completeness flag even a list that happens to contain the answer is refused.
  assert.equal(publisher.selectFirstObservationRun(listing(all.slice(0, 101), true)).id, 1100, "the 101st past run, from the complete list");
  assert.equal(publisher.selectFirstObservationRun(listing(all, true)).id, 1100);
  // End to end: incomplete -> nothing written; complete -> published with the 101st run as the first observation.
  const incomplete = makeInputs({ first: null });
  writeListing(incomplete, { complete: false, candidates: all.slice(0, 101).map((c) => rawCand(c.run.id, c.run.createdAtUtc, c.lastObservationDay, true)) });
  noFiles(incomplete, null, "FIRST_RUN_UNDETERMINED");
  const complete = makeInputs({ first: null });
  writeListing(complete, { complete: true, candidates: all.slice(0, 101).map((c) => rawCand(c.run.id, c.run.createdAtUtc, c.lastObservationDay, true)) });
  assert.equal(JSON.parse(buildWith(complete).publicationText).firstObservationRun.id, 1100);
});

test("the workflow reads the run list page by page, records whether it reached the end, and stops its walk at the first run without an artifact", () => {
  const workflow = fs.readFileSync(path.join(ROOT, ".github/workflows/research-alpha-lab-status-publisher.yml"), "utf8").replace(/\r\n/g, "\n");
  assert.match(workflow, /per_page=100&page=\$page/);
  assert.match(workflow, /total_count/);
  assert.match(workflow, /if \[ "\$collected" -eq "\$total" \]; then complete=true; fi/);
  assert.match(workflow, /artifactAvailable: false/);
  assert.match(workflow, /\{complete: \$complete, candidates: \.\}/);
  assert.doesNotMatch(workflow, /if \[ -z "\$artifact_id" \]; then continue; fi/, "a run without an artifact is never skipped");
});

// ---- pure helpers ----
test("run metadata and event guards: scheduled, main, success, this repository, the recorder workflow", () => {
  for (const bad of [{ event: "workflow_dispatch" }, { head_branch: "feature" }, { conclusion: "failure" }, { status: "in_progress" }, { path: ".github/workflows/other.yml" },
    { repository: { full_name: "x/y" } }, { head_repository: { full_name: "fork/nusa" } }, { head_sha: "zz" }]) {
    throwsCode(() => publisher.validateRecorderRun(runMeta(1, bad), REPO), "RECORDER_RUN_INVALID");
  }
  assert.deepEqual(publisher.mapRunEvent(eventRun(7, "cancelled")).event, { runId: 7, conclusion: "cancelled", createdAtUtc: "2026-12-08T00:45:00Z", reasonCode: "RUN_FAILED" });
  assert.equal(publisher.mapRunEvent(eventRun(7, "success")).event.reasonCode, null);
  throwsCode(() => publisher.mapRunEvent(eventRun(7, "skipped")), "RUN_CONCLUSION_UNSUPPORTED");
  throwsCode(() => publisher.parseAnchor("x".repeat(9 * 1024 * 1024)), "ANCHOR_LOG_INVALID");
});

test("the CLI exits 0 on success, 1 with a fixed reason code on refusal and 2 on bad usage, and writes nothing on refusal", () => {
  const stderr = []; const io = { stderr: { write: (text) => stderr.push(text) } };
  const out = path.join(tmp("cli"), "o");
  assert.equal(publisher.runCli(["build", "--in", makeInputs({ anchorLines: [] }), "--out", out, "--repo", makeRepo()], io, { GITHUB_REPOSITORY: REPO }), 1);
  assert.equal(stderr.join(""), "ANCHOR_MISSING\n");
  assert.equal(fs.existsSync(out), false);
  assert.equal(publisher.runCli(["nonsense"], io, {}), 2);
  assert.equal(publisher.runCli(["build", "--in", makeInputs(), "--out", out, "--repo", makeRepo()], io, { GITHUB_REPOSITORY: REPO }), 0);
  assert.equal(publisher.runCli(["verify", "--status", path.join(out, "status-v2.json"), "--publication", path.join(out, "publication.json")], io, {}), 0);
  fs.writeFileSync(path.join(out, "status-v2.json"), fs.readFileSync(path.join(out, "status-v2.json"), "utf8") + " ");
  assert.equal(publisher.runCli(["verify", "--status", path.join(out, "status-v2.json"), "--publication", path.join(out, "publication.json")], io, {}), 1);
});

// ---- A8 ----
test("A8 untouched files: the pinned recorder and the frozen registration document keep their sha256", () => {
  // Line endings normalised: a Windows checkout is CRLF, and the pin is the hash of the LF text.
  assert.equal(sha256(fs.readFileSync(path.join(ROOT, "scripts/alpha-lab/cohort1.js"), "utf8").replace(/\r\n/g, "\n")), "3daa06e3e88b35a5d0751df2e1b587580a8050164fb325446d41f49967133d43");
  assert.equal(sha256(REGISTRATION), "04195331d224d2c219703090e42586c296db07f59c9bf934ca7cbc34a137b75e");
});

// ---- review hardening (independent review of #3399) ----
test("a stored record is re-verified on EVERY field, the createdAtUtc included", () => {
  const stored = { id: 100, headSha: HEAD_A, createdAtUtc: "2026-12-06T00:40:30Z" };
  throwsCode(() => publisher.verifyStoredFirstRun({ ...stored, createdAtUtc: "2026-12-06T00:40:31Z" }, metaRun(100, "2026-12-06T00:40:30Z")), "FIRST_RUN_REVERIFY_FAILED");
});

test("a manual re-run of an older recorder run does not replace a newer publication (STALE_SOURCE_RUN); the same or a newer run does", () => {
  const stale = makeInputs({ first: null, event: eventRun(499, "success"), obsRunId: 499 });
  fs.writeFileSync(path.join(stale, "stored-publication.json"), JSON.stringify({ sourceRunId: 500, firstObservationRun: null }));
  noFiles(stale, null, "STALE_SOURCE_RUN");
  const same = makeInputs();
  fs.writeFileSync(path.join(same, "stored-publication.json"), JSON.stringify({ sourceRunId: 500, firstObservationRun: null }));
  assert.equal(JSON.parse(buildWith(same).publicationText).sourceRunId, 500);
});

test("the recorder run path may carry the @refs/heads/main suffix, but no other ref or file", () => {
  const meta = (extra) => publisher.validateRecorderRun(runMeta(1, extra), REPO);
  assert.equal(meta({ path: publisher.RECORDER_WORKFLOW_PATH + "@refs/heads/main" }).id, 1);
  throwsCode(() => meta({ path: publisher.RECORDER_WORKFLOW_PATH + "@refs/heads/feature" }), "RECORDER_RUN_INVALID");
  throwsCode(() => meta({ path: ".github/workflows/other.yml@refs/heads/main" }), "RECORDER_RUN_INVALID");
});

test("the workflow takes only UNEXPIRED recorder artifacts of that exact name and does not let a failing ls-remote look like an absent branch", () => {
  const workflow = fs.readFileSync(path.join(ROOT, ".github/workflows/research-alpha-lab-status-publisher.yml"), "utf8").replace(/\r\n/g, "\n");
  assert.match(workflow, /select\(\.name == "alpha-lab-cohort1-data" and \.expired == false\)/);
  assert.doesNotMatch(workflow, /alpha-lab-cohort1-failed-attempt/);
  assert.equal((workflow.match(/heads="\$\(git ls-remote --heads origin alpha-lab-status\)"/g) ?? []).length, 2, "build and publish");
  assert.doesNotMatch(workflow, /\[ -n "\$\(git ls-remote/);
});
});
