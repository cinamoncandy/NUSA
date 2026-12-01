"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const { canonicalJson } = require("../scripts/alpha-lab/registry.js");
const cohort1 = require("../scripts/alpha-lab/cohort1.js");

// The cohort 1 public evaluation schedule and its pin (design: docs/ALPHA_LAB_PHONE_STATUS_V2_DESIGN_2026-12-01.md section 6.1 A).
const FILE = "research/alpha-lab/evaluation-schedule.json";
const ADDENDUM = "docs/RESEARCH_PREREG_2026-12-01_ALPHA_LAB_COHORT1_EVALUATION_SCHEDULE.md";
const REGISTRATION = "docs/RESEARCH_PREREG_2026-11-28_ALPHA_LAB_COHORT1.md";
const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const addDays = (day, n) => iso(Date.parse(`${day}T00:00:00.000Z`) + n * 86400000);

test("the schedule file is canonical: re-canonicalising its parsed value reproduces its bytes, one trailing LF, no CR", () => {
  const raw = fs.readFileSync(FILE);
  assert.equal(raw.includes(13), false, "no carriage return (the file is pinned by hash; .gitattributes keeps it LF)");
  assert.equal(raw[raw.length - 1], 10);
  assert.equal(raw[raw.length - 2] === 10, false, "exactly one trailing LF");
  const parsed = JSON.parse(raw.toString("utf8"));
  assert.equal(Buffer.from(`${canonicalJson(parsed)}\n`).equals(raw), true);
});

test("the schedule has exactly the registered hypotheses, the first signal day, and the owner's 20 and 40 OK-day points", () => {
  const s = JSON.parse(fs.readFileSync(FILE, "utf8"));
  assert.deepEqual(Object.keys(s).sort(), ["cohort", "hypotheses", "schemaVersion", "windowFromDay"]);
  assert.equal(s.cohort, "alpha-lab-cohort-1");
  assert.equal(s.schemaVersion, 1);
  assert.equal(s.windowFromDay, iso(cohort1.FIRST_SIGNAL_DAY), "the window starts on the first signal day, read from cohort1 not copied");
  assert.equal(s.windowFromDay, "2026-12-06");
  assert.deepEqual(Object.keys(s.hypotheses).sort(), cohort1.HYPOTHESES.map((h) => h.id).sort(), "exactly the registered ids, no more and no fewer");
  for (const [id, h] of Object.entries(s.hypotheses)) {
    assert.deepEqual(Object.keys(h).sort(), ["evaluationPoints", "maxGapMarketDays", "maxNoDataDays"], id);
    assert.equal(h.maxNoDataDays, 0, id);
    assert.ok(Number.isSafeInteger(h.maxGapMarketDays) && h.maxGapMarketDays >= 0, id);
    assert.equal(h.maxGapMarketDays, 20, "the proposed availability limit, owner to confirm");
    assert.ok(h.evaluationPoints.length >= 1 && h.evaluationPoints.length <= 4, id);
    assert.deepEqual(h.evaluationPoints.map((p) => p.minimumOkDays), [20, 40], `${id}: the owner's shortest points`);
    assert.deepEqual(h.evaluationPoints.map((p) => p.lowSample), [true, false], id);
    assert.deepEqual(h.evaluationPoints.map((p) => p.evaluationDay), ["2026-12-25", "2027-01-14"], id);
    let previous = 0;
    for (const p of h.evaluationPoints) {
      assert.deepEqual(Object.keys(p).sort(), ["evaluationDay", "lowSample", "minimumOkDays"]);
      assert.ok(p.minimumOkDays > previous, "minimumOkDays strictly increases");
      previous = p.minimumOkDays;
      assert.equal(p.evaluationDay, addDays(s.windowFromDay, p.minimumOkDays - 1), "the Nth row has day windowFromDay + N - 1");
    }
  }
  assert.doesNotMatch(fs.readFileSync(FILE, "utf8"), /At\b|recorded|timestamp|Utc/i, "no timestamp field: pre-observation proof is GitHub evidence only");
});

test("the pin line appears exactly once in the addendum and equals the sha256 of the file", () => {
  const doc = fs.readFileSync(ADDENDUM, "utf8");
  const re = /^- Evaluation schedule: `research\/alpha-lab\/evaluation-schedule\.json`, sha256 `([0-9a-f]{64})`/gm;
  const matches = [...doc.matchAll(re)];
  assert.equal(matches.length, 1, "zero or two matches would be SCHEDULE_UNVERIFIED");
  assert.equal(matches[0][1], sha256(fs.readFileSync(FILE)));
});

test("the registration document carries no pin and its bytes are frozen (the recorder hashes it on every run)", () => {
  const bytes = fs.readFileSync(REGISTRATION);
  assert.equal(/^- Evaluation schedule:/m.test(bytes.toString("utf8")), false, "the pin lives in the addendum, not in the registration");
  // The scheduled recorder (first run 2026-12-02 00:40 UTC) stores sha256(registration bytes) in its checkpoint and every later run
  // must reproduce it. Any edit to this document after that point breaks the chain for good.
  assert.equal(sha256(bytes), "04195331d224d2c219703090e42586c296db07f59c9bf934ca7cbc34a137b75e", "docs/RESEARCH_PREREG_2026-11-28_ALPHA_LAB_COHORT1.md must not change: its sha256 is recorded in the cohort 1 checkpoint");
});

test("the addendum states the safety principles and adds no authority", () => {
  const doc = fs.readFileSync(ADDENDUM, "utf8");
  for (const text of ["PAPER_ONLY", "liveAuthority=NONE", "productionMutationAllowed=false", "aiAuthority=ZERO_AUTHORITY"]) assert.ok(doc.includes(text), text);
  assert.match(doc, /reads no market data/);
});

test(".gitattributes keeps the two hash-pinned files LF on every platform (a Windows checkout rewrote line endings of such files before: #3381)", () => {
  const attrs = fs.readFileSync(".gitattributes", "utf8").split(/\r?\n/);
  for (const file of [FILE, REGISTRATION]) {
    assert.ok(attrs.includes(`${file} text eol=lf`), `${file} must be pinned LF in .gitattributes`);
  }
});

test("the real status v2 exporter accepts this schedule with the pin from the addendum and rejects tampered bytes", () => {
  const { parseSchedule } = require("../scripts/alpha-lab/status-export-v2.js");
  const raw = fs.readFileSync(FILE);
  const doc = fs.readFileSync(ADDENDUM, "utf8");
  const pin = [...doc.matchAll(/^- Evaluation schedule: `research\/alpha-lab\/evaluation-schedule\.json`, sha256 `([0-9a-f]{64})`/gm)][0][1];
  const accepted = parseSchedule(raw, pin);
  assert.deepEqual(Object.keys(accepted.hypotheses || accepted).sort(), cohort1.HYPOTHESES.map((h) => h.id).sort());
  const text = raw.toString("utf8");
  const tampered = {
    "wrong pin": [raw, "0".repeat(64)],
    "CRLF bytes": [Buffer.from(text.replace(/\n$/, "\r\n")), null],
    "no trailing LF": [raw.subarray(0, raw.length - 1), null],
    "pretty printed": [Buffer.from(`${JSON.stringify(JSON.parse(text), null, 2)}\n`), null],
    "a changed day": [Buffer.from(text.replace("2026-12-25", "2026-12-26")), null],
    "an extra key": [Buffer.from(text.replace('{"cohort"', '{"aaa":1,"cohort"')), null],
  };
  for (const [name, [bytes, fixedPin]] of Object.entries(tampered)) {
    assert.throws(() => parseSchedule(bytes, fixedPin || sha256(bytes)), /SCHEDULE_UNVERIFIED/, name);
  }
});
