"use strict";
// Alpha Lab status v2 publisher (WO-OPS-20261202-CODEX-ALPHA-LAB-STATUS-V2-PUBLISHER, design docs/ALPHA_LAB_PHONE_STATUS_V2_DESIGN_2026-12-01.md).
//
// Turns the cohort 1 recorder's run artifact into status-v2.json + publication.json. Every function below the CLI is pure: no network, no clock
// (time is passed in), no git, no GitHub call. The workflow does those calls with `gh api` / `git` and hands the answers in as files.
// The artifact is DATA: it is parsed, never executed, and nothing (reason code, path, command) is taken from log or artifact text except the one
// anchor line that the recorder itself defines. No price, candle or order-book value is read: cohort1.checkpointContents hashes the recorder's own
// files (the recorder's function, not a copy); only the hash-chained <id>.jsonl observation rows are parsed.
// scripts/alpha-lab/cohort1.js (pinned) and scripts/alpha-lab/status-export-v2.js are used through their exports/CLI and are not edited.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const childProcess = require("node:child_process");
const cohort = require("./cohort1.js");
const exporter = require("./status-export-v2.js");

const MAX_STATUS_BYTES = 64 * 1024;
const MAX_PUBLICATION_BYTES = 4 * 1024;
const MAX_LOG_BYTES = 8 * 1024 * 1024;
const MAX_CHECKPOINT_BYTES = 1024 * 1024;
const RECORDER_WORKFLOW_PATH = ".github/workflows/research-alpha-lab-cohort1.yml";
const MANIFEST_PROTOCOL = "cohort1-scheduled-main-artifact-v2";
const PIN_LINE = /^- Evaluation schedule: `research\/alpha-lab\/evaluation-schedule\.json`, sha256 `([0-9a-f]{64})`/gm;
const REGISTRATION_DOC = "docs/RESEARCH_PREREG_2026-11-28_ALPHA_LAB_COHORT1.md";
const ADDENDUM_DOC = "docs/RESEARCH_PREREG_2026-12-01_ALPHA_LAB_COHORT1_EVALUATION_SCHEDULE.md";
const SCHEDULE_FILE = "research/alpha-lab/evaluation-schedule.json";
const COHORT_UNIVERSE_FILE = "docs/research-data/broad-universe-filter-count-20bp-2026-11-24.json";
const REGISTRY_FILE = "research/alpha-lab/registry/events.jsonl";
const REGISTRY_CHECKPOINT_FILE = "research/alpha-lab/registry/anchor.json";
const REVIEW_LEDGER_FILE = "docs/research-ledger/alpha-lab-reviews.jsonl";

function fail(code) { throw new Error(code); }
function sha256(bytes) { return crypto.createHash("sha256").update(bytes).digest("hex"); }
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isSha = (value) => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const isPosInt = (value) => Number.isSafeInteger(value) && value > 0;

/** An RFC 3339 instant (any offset) as UTC with a trailing Z and no zero milliseconds; null when it is not a real instant. */
function normalizeUtc(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const millis = Date.parse(value);
  return Number.isFinite(millis) ? new Date(millis).toISOString().replace(/\.000Z$/, "Z") : null;
}

/** The single `COHORT1_CHECKPOINT <64 hex>` line the recorder prints; zero or two matches fail closed. */
function parseAnchor(logText) {
  if (typeof logText !== "string" || Buffer.byteLength(logText) > MAX_LOG_BYTES) fail("ANCHOR_LOG_INVALID");
  const matches = [...logText.matchAll(/^.*[ \t]COHORT1_CHECKPOINT ([a-f0-9]{64})\r?$/gm)];
  if (matches.length === 0) fail("ANCHOR_MISSING");
  if (matches.length > 1) fail("ANCHOR_AMBIGUOUS");
  return matches[0][1];
}

/** The recorder's own restore guard, as a function: anchor, protocol, run id and head sha of the artifact manifest. */
function verifyProvenance({ dataDir, run, anchor }) {
  if (!isRecord(run) || !isPosInt(run.id) || !isSha(run.head_sha)) fail("RUN_METADATA_INVALID");
  if (typeof anchor !== "string" || !/^[a-f0-9]{64}$/.test(anchor)) fail("ANCHOR_INVALID");
  const file = path.join(dataDir, "checkpoint.json");
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > MAX_CHECKPOINT_BYTES) fail("CHECKPOINT_FILE_INVALID");
  const bytes = fs.readFileSync(file);
  if (sha256(bytes) !== anchor) fail("CHECKPOINT_ANCHOR_MISMATCH");
  let manifest;
  try { manifest = JSON.parse(bytes.toString("utf8")); } catch { fail("RECORDER_CHECKPOINT_PROVENANCE_INVALID"); }
  if (!isRecord(manifest) || manifest.schemaVersion !== 1 || manifest.protocol !== MANIFEST_PROTOCOL ||
      manifest.runId !== String(run.id) || manifest.headSha !== run.head_sha) fail("RECORDER_CHECKPOINT_PROVENANCE_INVALID");
  if (!Number.isSafeInteger(manifest.runAttempt) || manifest.runAttempt < 1 || !isSha(manifest.headSha) || !isRecord(manifest.contents)) {
    fail("RECORDER_CHECKPOINT_METADATA_INVALID");
  }
  return manifest;
}

/**
 * The exporter's observation input. expected = what the recorder wrote; actual = recomputed from the restored files by cohort1's own function
 * against the registration bytes AT the artifact's head commit. If that function throws (a truncated or short file, a broken chain) actual is null and
 * the exporter withholds every figure (CHAIN_UNVERIFIED).
 */
function buildObservation({ dataDir, manifest, registrationBytes, anchorRunId }) {
  if (!isPosInt(anchorRunId)) fail("ANCHOR_RUN_ID_INVALID");
  const expected = manifest.contents;
  let actual = null;
  try { actual = cohort.checkpointContents(dataDir, registrationBytes); } catch { actual = null; }
  if (actual === null) return { rows: {}, rawJsonl: {}, checkpoint: { expected, actual: null }, anchorRunId };
  const rows = {}, rawJsonl = {};
  for (const { id } of cohort.HYPOTHESES) {
    const file = path.join(dataDir, id + ".jsonl");
    let text = "";
    try { text = fs.readFileSync(file, "utf8"); } catch (error) { if (error.code !== "ENOENT") throw error; }
    rows[id] = text === "" ? [] : text.slice(0, -1).split("\n").map((line) => JSON.parse(line));
    if (text !== "") rawJsonl[id] = text;
  }
  return { rows, rawJsonl, checkpoint: { expected, actual }, anchorRunId };
}

/** The pin of the evaluation schedule: exactly one matching line in the addendum, else null (the exporter then withholds SCHEDULE_UNVERIFIED). */
function readSchedulePin(addendumText) {
  const matches = [...String(addendumText).matchAll(PIN_LINE)];
  return matches.length === 1 ? matches[0][1] : null;
}

/** `git log -1 --format=%H%x09%cI -- <schedule>` -> { sha, committedAtUtc } or null. */
function parseScheduleCommit(text) {
  const match = /^([a-f0-9]{40})\t(\S+)\s*$/.exec(String(text));
  const committedAtUtc = match ? normalizeUtc(match[2]) : null;
  return match && committedAtUtc ? { sha: match[1], committedAtUtc } : null;
}

/** The trusted workflow_run payload (never log text). */
function mapRunEvent(run) {
  if (!isRecord(run) || !isPosInt(run.id)) fail("RUN_EVENT_INVALID");
  if (!["success", "failure", "cancelled", "timed_out"].includes(run.conclusion)) fail("RUN_CONCLUSION_UNSUPPORTED");
  const createdAtUtc = normalizeUtc(run.created_at);
  if (!createdAtUtc || !isPosInt(run.run_attempt) || !isSha(run.head_sha)) fail("RUN_EVENT_INVALID");
  return { event: { runId: run.id, conclusion: run.conclusion, createdAtUtc, reasonCode: run.conclusion === "success" ? null : "RUN_FAILED" },
    source: { runId: run.id, conclusion: run.conclusion, runAttempt: run.run_attempt, headSha: run.head_sha } };
}

/** Run metadata (GitHub REST run object) of a recorder run that may serve as the observation or the first observation. */
function validateRecorderRun(meta, repository) {
  if (!isRecord(meta) || !isPosInt(meta.id) || meta.event !== "schedule" || meta.head_branch !== "main" ||
      meta.status !== "completed" || meta.conclusion !== "success" ||
      (meta.path !== RECORDER_WORKFLOW_PATH && meta.path !== RECORDER_WORKFLOW_PATH + "@refs/heads/main") ||
      !isSha(meta.head_sha) || !isPosInt(meta.run_attempt) ||
      !isRecord(meta.repository) || !isRecord(meta.head_repository) ||
      meta.repository.full_name !== repository || meta.head_repository.full_name !== repository) fail("RECORDER_RUN_INVALID");
  const createdAtUtc = normalizeUtc(meta.created_at);
  if (!createdAtUtc) fail("RECORDER_RUN_INVALID");
  return { id: meta.id, head_sha: meta.head_sha, run_attempt: meta.run_attempt, createdAtUtc };
}

/**
 * The earliest successful recorder run whose checkpoint has an observation day. The first observation can only be PROVEN, never assumed:
 * - the run list must be complete (the workflow pages through it and says so; a list it could not read to the end is not proof);
 * - walking oldest first, every run before the first observation must have an unexpired artifact whose checkpoint shows no observation day. A run whose
 *   artifact is missing or expired could itself have been the first observation, so the walk stops there: the next run is NEVER taken as the first.
 * Anything else is FIRST_RUN_UNDETERMINED.
 */
function selectFirstObservationRun(listing) {
  if (!isRecord(listing) || listing.complete !== true || !Array.isArray(listing.candidates)) fail("FIRST_RUN_UNDETERMINED");
  for (const candidate of listing.candidates) {
    if (!isRecord(candidate) || !isRecord(candidate.run) || typeof candidate.artifactAvailable !== "boolean") fail("FIRST_RUN_CANDIDATES_INVALID");
    if (candidate.artifactAvailable !== true) fail("FIRST_RUN_UNDETERMINED");
    if (candidate.lastObservationDay !== null && candidate.lastObservationDay !== undefined) {
      return { id: candidate.run.id, headSha: candidate.run.head_sha, createdAtUtc: candidate.run.createdAtUtc };
    }
  }
  fail("FIRST_RUN_UNDETERMINED");
}

/** A stored first-observation record must still match the run's own metadata (run exists, success, scheduled, main, same head sha). */
function verifyStoredFirstRun(stored, validatedMeta) {
  if (!isRecord(stored) || !isPosInt(stored.id) || !isSha(stored.headSha) || typeof stored.createdAtUtc !== "string") fail("FIRST_RUN_STORED_INVALID");
  if (stored.id !== validatedMeta.id || stored.headSha !== validatedMeta.head_sha || stored.createdAtUtc !== validatedMeta.createdAtUtc) {
    fail("FIRST_RUN_REVERIFY_FAILED");
  }
  return { id: stored.id, headSha: stored.headSha, createdAtUtc: stored.createdAtUtc };
}

/** Completeness refusal (work order, completeness_refusal_owner): the output must hold every cohort 1 id and not be empty. */
function checkCompleteness(statusText) {
  let parsed;
  try { parsed = JSON.parse(statusText); } catch { fail("REGISTRY_INCOMPLETE"); }
  const present = new Set(Array.isArray(parsed?.hypotheses) ? parsed.hypotheses.map((hypothesis) => hypothesis?.id) : []);
  const required = cohort.HYPOTHESES.map((hypothesis) => hypothesis.id);
  if (present.size === 0 || required.some((id) => !present.has(id))) fail("REGISTRY_INCOMPLETE");
}

/** Everything that must hold before a status file leaves the build job or is written to the branch. */
function prePublishChecks(statusText) {
  if (typeof statusText !== "string" || Buffer.byteLength(statusText) > MAX_STATUS_BYTES) fail("STATUS_TOO_LARGE");
  let parsed;
  try { parsed = JSON.parse(statusText); } catch { fail("STATUS_INVALID"); }
  if (!isRecord(parsed) || Object.keys(parsed).sort().join(",") !== "hypotheses,schemaVersion" || parsed.schemaVersion !== 2) fail("STATUS_KEYS_INVALID");
  let again;
  try { again = exporter.serializeStatusV2(parsed); } catch { fail("STATUS_NOT_CANONICAL"); }
  if (again !== statusText) fail("STATUS_NOT_CANONICAL");
  checkCompleteness(statusText);
}

/** publication.json: canonical JSON with the freshness fields the host reads (the snapshot itself has no timestamp). */
function buildPublication({ source, publishedAtUtc, statusText, firstObservationRun }) {
  const published = normalizeUtc(publishedAtUtc);
  if (!published || !isRecord(source) || !isPosInt(source.runId) || !["success", "failure", "cancelled", "timed_out"].includes(source.conclusion) ||
      !isPosInt(source.runAttempt) || !isSha(source.headSha)) fail("PUBLICATION_INPUT_INVALID");
  const first = firstObservationRun === null ? null
    : isRecord(firstObservationRun) && isPosInt(firstObservationRun.id) && isSha(firstObservationRun.headSha) && normalizeUtc(firstObservationRun.createdAtUtc)
      ? { id: firstObservationRun.id, headSha: firstObservationRun.headSha, createdAtUtc: normalizeUtc(firstObservationRun.createdAtUtc) } : fail("PUBLICATION_INPUT_INVALID");
  const publication = {
    schemaVersion: 1, sourceRunId: source.runId, sourceRunConclusion: source.conclusion, sourceRunAttempt: source.runAttempt,
    sourceHeadSha: source.headSha, publishedAtUtc: published, snapshotSha256: sha256(statusText), firstObservationRun: first,
  };
  return exporter.canonical(publication) + "\n";
}

function verifyPublication(publicationText, statusText) {
  if (typeof publicationText !== "string" || Buffer.byteLength(publicationText) > MAX_PUBLICATION_BYTES) fail("PUBLICATION_INVALID");
  let parsed;
  try { parsed = JSON.parse(publicationText); } catch { fail("PUBLICATION_INVALID"); }
  if (!isRecord(parsed) || exporter.canonical(parsed) + "\n" !== publicationText) fail("PUBLICATION_NOT_CANONICAL");
  if (Object.keys(parsed).sort().join(",") !== "firstObservationRun,publishedAtUtc,schemaVersion,snapshotSha256,sourceHeadSha,sourceRunAttempt,sourceRunConclusion,sourceRunId" ||
      parsed.schemaVersion !== 1 || parsed.snapshotSha256 !== sha256(statusText)) fail("PUBLICATION_INVALID");
  return parsed;
}

/** The input file of the exporter CLI: paths for the files it reads itself, plus every injected value. */
function assembleExporterInput(parts) {
  return {
    registryPath: parts.registryPath, checkpointPath: parts.checkpointPath,
    cohortUniversePath: parts.cohortUniversePath, schedulePath: parts.schedulePath,
    observation: parts.observation, today: parts.today, scheduleSha256Pinned: parts.scheduleSha256Pinned,
    scheduleCommit: parts.scheduleCommit, firstObservationRun: parts.firstObservationRun,
    scheduleIsAncestorOfFirstRun: parts.scheduleIsAncestorOfFirstRun, runEvent: parts.runEvent, reviewLedgerRows: parts.reviewLedgerRows,
  };
}

function runExporter(inputFile) {
  const script = path.join(__dirname, "status-export-v2.js");
  try {
    return childProcess.execFileSync(process.execPath, [script, inputFile], { encoding: "utf8", maxBuffer: 4 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    const reason = String(error.stderr || "").split("\n")[0].trim();
    throw new Error(/^[A-Z][A-Z0-9_]{2,63}$/.test(reason) ? reason : "STATUS_EXPORT_FAILED");
  }
}

function readJson(file) { return JSON.parse(fs.readFileSync(file, "utf8")); }
function exists(file) { return fs.existsSync(file); }

function readReviewLedger(repoRoot) {
  const file = path.join(repoRoot, REVIEW_LEDGER_FILE);
  if (!exists(file)) return [];
  try { return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)); } catch { return []; }
}

/**
 * build: the inputs directory holds what the workflow collected with `gh api` / `git` (see the workflow); nothing is written to outDir unless every
 * check passed. repoRoot is the main checkout (registry, universe, schedule, addendum, review ledger are read from it).
 */
function build({ inDir, outDir, repoRoot, repository }) {
  const now = fs.readFileSync(path.join(inDir, "now.txt"), "utf8").trim();
  const nowUtc = normalizeUtc(now);
  if (!nowUtc) fail("CLOCK_INPUT_INVALID");
  const { event: runEvent, source } = mapRunEvent(readJson(path.join(inDir, "event.json")));

  let observation, lastObservationDay = null;
  const obsFile = path.join(inDir, "obs-run.json");
  if (exists(obsFile)) {
    const run = validateRecorderRun(readJson(obsFile), repository);
    const anchor = parseAnchor(fs.readFileSync(path.join(inDir, "obs.log"), "utf8"));
    const dataDir = path.join(inDir, "artifact");
    const manifest = verifyProvenance({ dataDir, run, anchor });
    observation = buildObservation({ dataDir, manifest, registrationBytes: fs.readFileSync(path.join(inDir, "registration.bin")), anchorRunId: run.id });
    lastObservationDay = manifest.contents.lastObservationDay ?? null;
  } else {
    observation = { rows: {}, rawJsonl: {}, checkpoint: { expected: null, actual: null }, anchorRunId: null };
  }

  let stored = null;
  const storedFile = path.join(inDir, "stored-publication.json");
  if (exists(storedFile)) {
    const previous = readJson(storedFile);
    stored = previous?.firstObservationRun ?? null;
    // A manual re-run of an OLDER recorder run must not replace a newer publication with an older one (run ids only grow).
    if (Number.isSafeInteger(previous?.sourceRunId) && previous.sourceRunId > source.runId) fail("STALE_SOURCE_RUN");
  }
  let firstObservationRun = null;
  if (stored !== null) {
    firstObservationRun = verifyStoredFirstRun(stored, validateRecorderRun(readJson(path.join(inDir, "first-run-meta.json")), repository));
  } else if (lastObservationDay !== null) {
    const listing = readJson(path.join(inDir, "first-candidates.json"));
    const candidates = Array.isArray(listing?.candidates) ? listing.candidates.map((candidate) => ({
      run: validateRecorderRun(candidate.run, repository), lastObservationDay: candidate.lastObservationDay, artifactAvailable: candidate.artifactAvailable })) : null;
    firstObservationRun = selectFirstObservationRun({ complete: listing?.complete, candidates });
    if (firstObservationRun === null) fail("FIRST_RUN_UNDETERMINED");
  }

  const ancestorText = exists(path.join(inDir, "ancestor.txt")) ? fs.readFileSync(path.join(inDir, "ancestor.txt"), "utf8").trim() : "false";
  const scheduleCommit = exists(path.join(inDir, "schedule-commit.txt")) ? parseScheduleCommit(fs.readFileSync(path.join(inDir, "schedule-commit.txt"), "utf8")) : null;
  const registryPath = path.join(repoRoot, REGISTRY_FILE);
  const checkpointPath = path.join(repoRoot, REGISTRY_CHECKPOINT_FILE);
  const exporterInput = assembleExporterInput({
    registryPath, checkpointPath,
    cohortUniversePath: path.join(repoRoot, COHORT_UNIVERSE_FILE), schedulePath: path.join(repoRoot, SCHEDULE_FILE),
    observation, today: nowUtc.slice(0, 10), scheduleSha256Pinned: readSchedulePin(fs.readFileSync(path.join(repoRoot, ADDENDUM_DOC), "utf8")),
    scheduleCommit, firstObservationRun, scheduleIsAncestorOfFirstRun: ancestorText === "true", runEvent, reviewLedgerRows: readReviewLedger(repoRoot),
  });
  const work = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "alpha-lab-publisher-"));
  let statusText;
  try {
    const inputFile = path.join(work, "exporter-input.json");
    fs.writeFileSync(inputFile, JSON.stringify(exporterInput));
    statusText = runExporter(inputFile);
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
  prePublishChecks(statusText);
  const publicationText = buildPublication({ source, publishedAtUtc: nowUtc, statusText, firstObservationRun });
  verifyPublication(publicationText, statusText);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "status-v2.json"), statusText);
  fs.writeFileSync(path.join(outDir, "publication.json"), publicationText);
  return { statusText, publicationText };
}

function verifyFiles({ statusFile, publicationFile }) {
  const statusText = fs.readFileSync(statusFile, "utf8");
  prePublishChecks(statusText);
  verifyPublication(fs.readFileSync(publicationFile, "utf8"), statusText);
}

function runCli(argv = process.argv.slice(2), io = process, env = process.env) {
  const [command, ...rest] = argv;
  const option = (name) => { const index = rest.indexOf(name); return index >= 0 ? rest[index + 1] : undefined; };
  try {
    if (command === "build" && option("--in") && option("--out")) {
      build({ inDir: option("--in"), outDir: option("--out"), repoRoot: option("--repo") || process.cwd(), repository: env.GITHUB_REPOSITORY });
      return 0;
    }
    if (command === "verify" && option("--status") && option("--publication")) {
      verifyFiles({ statusFile: option("--status"), publicationFile: option("--publication") });
      return 0;
    }
    io.stderr.write("Usage: status-publisher.js build --in <dir> --out <dir> [--repo <dir>] | verify --status <file> --publication <file>\n");
    return 2;
  } catch (error) {
    const reason = String(error.message || "");
    io.stderr.write((/^[A-Z][A-Z0-9_]{2,63}$/.test(reason) ? reason : "STATUS_PUBLISHER_ERROR") + "\n");
    return 1;
  }
}

if (require.main === module) process.exitCode = runCli();

module.exports = {
  MAX_STATUS_BYTES, RECORDER_WORKFLOW_PATH, MANIFEST_PROTOCOL, REGISTRATION_DOC, ADDENDUM_DOC,
  normalizeUtc, parseAnchor, verifyProvenance, buildObservation, readSchedulePin, parseScheduleCommit, mapRunEvent, validateRecorderRun,
  selectFirstObservationRun, verifyStoredFirstRun, checkCompleteness, prePublishChecks, buildPublication, verifyPublication,
  assembleExporterInput, build, verifyFiles, runCli,
};
