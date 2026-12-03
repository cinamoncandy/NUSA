"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const registry = require("../scripts/alpha-lab/registry.js");
const cohort1 = require("../scripts/alpha-lab/cohort1.js");
const exporter = require("../scripts/alpha-lab/status-export-v2.js");
const v1 = require("../scripts/alpha-lab/status-export.js");

// Bookkeeping of the cohort 1 registration in the Alpha Lab registry (docs/RESEARCH_PREREG_2026-11-28_ALPHA_LAB_COHORT1.md): the three
// hypotheses, their hold and signal, the frozen 56-market universe and alpha 0.0125 each (one family of three, 0.0375).
const HYP_DIR = "research/alpha-lab/hypotheses";
const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const IDS = cohort1.HYPOTHESES.map((h) => h.id);
const SIGNALS = {
  C1_LOWVOL20_H20: { kind: "low_volatility", lookbackDays: 20 },
  C1_REV28_H20: { kind: "long_term_reversal", lookbackDays: 28 },
  C1_STR1_H5: { kind: "short_term_reversal", lookbackDays: 1 },
};

test("the registry is valid and holds exactly the three cohort 1 registrations, nothing else", () => {
  assert.deepEqual(registry.verifyRegistry(), { valid: true, rows: 3, hypotheses: 3 });
  const state = registry.readRegistry();
  assert.deepEqual([...state.hypotheses.keys()].sort(), IDS.slice().sort());
  assert.deepEqual(state.rows.map((row) => row.rowType), ["REGISTERED", "REGISTERED", "REGISTERED"], "no verdict, retirement or other event yet");
  assert.deepEqual(state.rows.map((row) => row.id), IDS, "registered in the order of cohort1's HYPOTHESES");
});

test("each registration matches cohort1.js and the frozen universe, with alpha 0.0125 and one family contribution", () => {
  const universe = exporter.parseCohortUniverse(fs.readFileSync("docs/research-data/broad-universe-filter-count-20bp-2026-11-24.json"));
  assert.equal(universe.length, 56);
  const state = registry.readRegistry();
  for (const h of cohort1.HYPOTHESES) {
    const r = state.hypotheses.get(h.id);
    assert.equal(r.hold, h.hold, `${h.id} hold read from cohort1.HYPOTHESES`);
    assert.deepEqual(r.signal, SIGNALS[h.id]);
    assert.deepEqual(r.universe, universe, `${h.id} universe is exactly the frozen 56 markets, sorted, KRW-A included`);
    assert.equal(r.alphaSpent, 0.0125);
    assert.equal(r.kContribution, 1);
    assert.deepEqual(r.looks, [{ id: "L20", date: "2026-12-25" }, { id: "L40", date: "2027-01-14" }], "the two public evaluation days of the schedule");
    assert.ok(r.firstEvaluableDate <= "2026-12-06", "registered before the first signal day");
  }
});

test("the registered spec files are the committed files: hypothesisSha256 equals the sha256 of each file", () => {
  const state = registry.readRegistry();
  for (const id of IDS) {
    const bytes = fs.readFileSync(`${HYP_DIR}/${id}.json`);
    assert.equal(bytes.includes(13), false, "no CR (the files are pinned by hash)");
    const row = state.rows.find((event) => event.id === id);
    assert.equal(row.payload.hypothesisSha256, sha256(bytes), id);
    assert.equal(Buffer.from(`${registry.canonicalJson(JSON.parse(bytes.toString("utf8")))}\n`).equals(bytes), true, `${id} is canonical`);
  }
  assert.deepEqual(fs.readdirSync(HYP_DIR).sort(), IDS.map((id) => `${id}.json`).sort(), "no extra spec file");
});

test("the programme budget covers the three registrations and the .gitattributes pin keeps the hashed files LF", () => {
  const programme = JSON.parse(fs.readFileSync("research/alpha-lab/programme.json", "utf8"));
  assert.deepEqual(Object.keys(programme).sort(), ["annualAlpha", "schemaVersion"]);
  assert.equal(programme.annualAlpha, 0.05, "an ASSUMPTION of the Gauntlet plan (G1), owner-changeable, not set by the pre-registration");
  assert.ok(3 * 0.0125 <= programme.annualAlpha + 1e-12);
  const rawProgramme = fs.readFileSync("research/alpha-lab/programme.json");
  assert.equal(Buffer.from(`${registry.canonicalJson(programme)}\n`).equals(rawProgramme), true, "programme.json is canonical");
  const attrs = fs.readFileSync(".gitattributes", "utf8").split(/\r?\n/);
  for (const line of ["research/alpha-lab/programme.json text eol=lf", "research/alpha-lab/hypotheses/*.json text eol=lf", "research/alpha-lab/registry/events.jsonl text eol=lf"]) {
    assert.ok(attrs.includes(line), line);
  }
  assert.equal(fs.readFileSync("research/alpha-lab/registry/events.jsonl").includes(13), false, "events.jsonl has no CR");
});

test("the merged status v2 exporter accepts this registry (it threw COHORT_REGISTRY_MISMATCH while the registry was empty) and the phone v1 block reads REGISTERED", () => {
  const registryState = registry.readRegistry();
  const registration = fs.readFileSync("docs/RESEARCH_PREREG_2026-11-28_ALPHA_LAB_COHORT1.md");
  const fsTmp = fs.mkdtempSync(require("node:os").tmpdir() + "/cohort1-empty-");
  const checkpoint = cohort1.checkpointContents(fsTmp, registration);
  const addendum = fs.readFileSync("docs/RESEARCH_PREREG_2026-12-01_ALPHA_LAB_COHORT1_EVALUATION_SCHEDULE.md", "utf8");
  const pin = [...addendum.matchAll(/^- Evaluation schedule: `research\/alpha-lab\/evaluation-schedule\.json`, sha256 `([0-9a-f]{64})`/gm)][0][1];
  const out = JSON.parse(exporter.serializeStatusV2(exporter.buildStatusV2({
    registryState,
    cohortUniverseBytes: fs.readFileSync("docs/research-data/broad-universe-filter-count-20bp-2026-11-24.json"),
    scheduleBytes: fs.readFileSync("research/alpha-lab/evaluation-schedule.json"),
    scheduleSha256Pinned: pin,
    observation: { rows: Object.fromEntries(IDS.map((id) => [id, []])), rawJsonl: {}, checkpoint: { expected: checkpoint, actual: checkpoint }, anchorRunId: 1 },
    today: "2026-12-02", scheduleCommit: null, firstObservationRun: null, scheduleIsAncestorOfFirstRun: false, runEvent: null, reviewLedgerRows: [],
  })));
  assert.deepEqual(out.hypotheses.map((h) => h.id), IDS);
  for (const h of out.hypotheses) assert.deepEqual(h.research, { state: "REGISTERED", nextLookDate: "2026-12-25", lastVerdictCode: null });
  const phoneV1 = v1.buildStatusFromRegistry(registryState).hypotheses;
  assert.deepEqual(phoneV1.map((h) => [h.id, h.state, h.nextLookDate]), IDS.map((id) => [id, "REGISTERED", "2026-12-25"]));
  assert.deepEqual(phoneV1.map((h) => h.shortNameKo), ["저변동성 20일 보유", "28일 반전 20일 보유", "1일 반전 5일 보유"]);
});
