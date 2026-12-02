"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { breakEvenWinRate, shrinkWinRate, appendTrial, verifyTrialLog, countTrials } = require("../scripts/alpha-lab/trial-controls.js");

const dirs = [];
const tmpLog = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trials-")); dirs.push(dir); return path.join(dir, "search_log.jsonl"); };
test.after(() => { for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true }); });
const codeOf = (fn) => { try { fn(); } catch (error) { return error.message; } return null; };

test("break-even win rate: the formula, and a 70 % win rate can still lose", () => {
  assert.equal(breakEvenWinRate({ avgWin: 1, avgLoss: 1, costs: 0 }), 0.5);
  assert.equal(breakEvenWinRate({ avgWin: 1, avgLoss: 3, costs: 0.2 }), (3 + 0.2) / (1 + 3));
  const breakEven = breakEvenWinRate({ avgWin: 1, avgLoss: 3, costs: 0 });
  assert.equal(breakEven, 0.75);
  assert.ok(0.7 < breakEven, "70 % with a payoff of 1 to 3 is below its break-even of 75 %");
  assert.ok(breakEvenWinRate({ avgWin: 1, avgLoss: 1, costs: 0.5 }) > breakEvenWinRate({ avgWin: 1, avgLoss: 1, costs: 0 }), "costs raise the bar");
});

test("break-even refuses bad numbers", () => {
  for (const bad of [{ avgWin: 0, avgLoss: 1, costs: 0 }, { avgWin: 1, avgLoss: 0, costs: 0 }, { avgWin: -1, avgLoss: 1, costs: 0 }, { avgWin: 1, avgLoss: 1, costs: -0.1 },
    { avgWin: Number.NaN, avgLoss: 1, costs: 0 }, { avgWin: 1, avgLoss: Infinity, costs: 0 }, { avgWin: "1", avgLoss: 1, costs: 0 }, { avgWin: 1, avgLoss: 1 }]) {
    assert.equal(codeOf(() => breakEvenWinRate(bad)), "BREAK_EVEN_INPUT_INVALID", JSON.stringify(bad));
  }
});

test("shrinkage pulls a small sample toward the base rate and keeps the sample size visible", () => {
  const small = shrinkWinRate({ wins: 12, cases: 17, baseRate: 0.5, priorCases: 20 });
  assert.equal(small.cases, 17);
  assert.ok(Math.abs(small.rawWinRate - 12 / 17) < 1e-12);
  assert.ok(Math.abs(small.shrunkWinRate - (12 + 10) / 37) < 1e-12);
  assert.ok(small.shrunkWinRate < small.rawWinRate && small.shrunkWinRate > 0.5);
  const large = shrinkWinRate({ wins: 7000, cases: 10000, baseRate: 0.5, priorCases: 20 });
  assert.ok(Math.abs(large.shrunkWinRate - large.rawWinRate) < 0.002, "a large sample is almost untouched");
  assert.deepEqual(shrinkWinRate({ wins: 0, cases: 0, baseRate: 0.4, priorCases: 10 }), { cases: 0, rawWinRate: null, shrunkWinRate: 0.4, baseRate: 0.4, priorCases: 10 });
});

test("shrinkage has no hidden default and refuses bad input", () => {
  assert.equal(codeOf(() => shrinkWinRate({ wins: 1, cases: 2, baseRate: 0.5 })), "SHRINK_INPUT_INVALID", "priorCases is required");
  for (const bad of [{ wins: 3, cases: 2 }, { wins: -1, cases: 2 }, { wins: 1.5, cases: 2 }, { wins: 1, cases: 2.5 }, { wins: 1, cases: 2, baseRate: 0 }, { wins: 1, cases: 2, baseRate: 1 },
    { wins: 1, cases: 2, baseRate: Number.NaN }, { wins: 1, cases: 2, priorCases: 0 }, { wins: 1, cases: 2, priorCases: -5 }, { wins: 1, cases: 2, priorCases: Infinity }]) {
    assert.equal(codeOf(() => shrinkWinRate({ baseRate: 0.5, priorCases: 20, ...bad })), "SHRINK_INPUT_INVALID", JSON.stringify(bad));
  }
});

test("the trial log is append-only and hash-chained; kept and dropped trials are both logged", () => {
  const file = tmpLog();
  assert.deepEqual(countTrials(file), { variantsTried: 0, ideas: 0, kept: 0, dropped: 0 }, "an absent log is empty");
  const first = appendTrial(file, { ideaId: "H-SPREAD", variantId: "v1", kept: false, parameters: { spreadBp: 8 } }, "2026-12-11T00:00:00Z");
  const second = appendTrial(file, { ideaId: "H-SPREAD", variantId: "v2", kept: true, parameters: { spreadBp: 12 } }, "2026-12-11T00:05:00.250Z");
  assert.equal(first.seq, 1); assert.equal(second.seq, 2); assert.equal(second.prev, first.hash);
  assert.deepEqual(verifyTrialLog(file), { valid: true, trials: 2, ideas: 1, tip: second.hash });
  assert.equal(fs.readFileSync(file, "utf8").split("\n").length, 3, "one line per trial and a trailing newline");
});

test("ideas are counted, not variants: 200 variants of one idea are one idea", () => {
  const file = tmpLog();
  for (let i = 0; i < 200; i += 1) appendTrial(file, { ideaId: "H-ONE", variantId: `v${i}`, kept: i === 0, parameters: { n: i } }, "2026-12-11T00:00:00Z");
  appendTrial(file, { ideaId: "H-TWO", variantId: "v0", kept: false, parameters: {} }, "2026-12-11T00:01:00Z");
  assert.deepEqual(countTrials(file), { variantsTried: 201, ideas: 2, kept: 1, dropped: 200 });
});

test("tampering is detected: an edited, deleted, reordered or truncated row, a forged hash, a bad time", () => {
  const make = () => { const file = tmpLog(); for (let i = 1; i <= 3; i += 1) appendTrial(file, { ideaId: "I" + i, variantId: "v", kept: i % 2 === 0, parameters: { i } }, `2026-12-11T00:0${i}:00Z`); return file; };
  const mutate = (fn) => { const file = make(); const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean); fn(lines, file); return file; };
  const cases = {
    "edited parameter": mutate((lines, file) => fs.writeFileSync(file, lines.map((l, i) => (i === 1 ? l.replace('"i":2', '"i":9') : l)).join("\n") + "\n")),
    "deleted row": mutate((lines, file) => fs.writeFileSync(file, [lines[0], lines[2]].join("\n") + "\n")),
    "reordered rows": mutate((lines, file) => fs.writeFileSync(file, [lines[1], lines[0], lines[2]].join("\n") + "\n")),
    "truncated": mutate((lines, file) => fs.writeFileSync(file, lines.join("\n"))),
    "garbage line": mutate((lines, file) => fs.writeFileSync(file, lines.join("\n") + "\nnot json\n")),
    "forged hash": mutate((lines, file) => fs.writeFileSync(file, lines.map((l, i) => (i === 2 ? l.replace(/"hash":"[0-9a-f]{64}"/, '"hash":"' + "a".repeat(64) + '"') : l)).join("\n") + "\n")),
    "extra key": mutate((lines, file) => fs.writeFileSync(file, lines.map((l, i) => (i === 0 ? l.replace("{", '{"note":"x",') : l)).join("\n") + "\n")),
  };
  for (const [label, file] of Object.entries(cases)) {
    assert.match(codeOf(() => verifyTrialLog(file)) ?? "", /^TRIAL_LOG_(INVALID|TRUNCATED)$/, label);
    assert.match(codeOf(() => countTrials(file)) ?? "", /^TRIAL_LOG_(INVALID|TRUNCATED)$/, label);
    const before = fs.readFileSync(file, "utf8");
    assert.match(codeOf(() => appendTrial(file, { ideaId: "X", variantId: "v", kept: true, parameters: {} }, "2026-12-12T00:00:00Z")) ?? "", /^TRIAL_LOG_(INVALID|TRUNCATED)$/, label + " (append refused)");
    assert.equal(fs.readFileSync(file, "utf8"), before, label + ": a damaged log is never written to");
  }
});

test("a trial and its time are validated before anything is written", () => {
  const file = tmpLog();
  const ok = { ideaId: "I", variantId: "v", kept: true, parameters: { a: 1 } };
  for (const bad of [null, [], {}, { ...ok, ideaId: "" }, { ...ok, ideaId: "bad id" }, { ...ok, variantId: 3 }, { ...ok, kept: "yes" }, { ...ok, parameters: null }, { ...ok, parameters: [] }, { ...ok, parameters: { text: "x".repeat(5000) } }]) {
    assert.equal(codeOf(() => appendTrial(file, bad, "2026-12-11T00:00:00Z")), "TRIAL_INVALID", JSON.stringify(bad)?.slice(0, 60));
  }
  for (const badTime of [undefined, "2026-12-11", "2026-12-11T00:00:00+09:00", "yesterday", 5, "2026-13-40T00:00:00Z"]) {
    assert.equal(codeOf(() => appendTrial(file, ok, badTime)), "TRIAL_TIME_INVALID", String(badTime));
  }
  assert.equal(fs.existsSync(file), false, "nothing was written");
  appendTrial(file, ok, "2026-12-11T00:10:00Z");
  assert.equal(codeOf(() => appendTrial(file, ok, "2026-12-11T00:09:59Z")), "TRIAL_TIME_INVALID", "time never goes backwards");
});

test("deterministic: the same trial and time give the same row and hash", () => {
  const a = tmpLog(), b = tmpLog();
  const trial = { ideaId: "I", variantId: "v", kept: true, parameters: { b: 2, a: 1 } };
  const rowA = appendTrial(a, trial, "2026-12-11T00:00:00Z");
  const rowB = appendTrial(b, { ...trial, parameters: { a: 1, b: 2 } }, "2026-12-11T00:00:00Z");
  assert.deepEqual(rowA, rowB, "parameter key order does not change the hash");
});

// ---- rows that are hand-built WITH a correct own hash, so only the chain rules can refuse them ----
const crypto = require("node:crypto");
const canon = (v) => Array.isArray(v) ? "[" + v.map(canon).join(",") + "]" : v !== null && typeof v === "object" ? "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}" : JSON.stringify(v);
const sealed = (body) => ({ ...body, hash: crypto.createHash("sha256").update(canon(body) + "\n").digest("hex") });
const base = (over) => ({ at: "2026-12-11T00:00:00Z", ideaId: "I", kept: true, parameters: {}, prev: "0".repeat(64), seq: 1, variantId: "v", ...over });
const writeRows = (rows, tail = "\n") => { const file = tmpLog(); fs.writeFileSync(file, rows.map(canon).join("\n") + tail); return file; };

test("a row with a correct own hash is still refused if it breaks the chain: wrong prev, wrong seq, time going backwards, an extra key", () => {
  const first = sealed(base({}));
  assert.equal(verifyTrialLog(writeRows([first])).trials, 1, "positive control");
  assert.equal(verifyTrialLog(writeRows([first, sealed(base({ seq: 2, prev: first.hash, at: "2026-12-11T00:01:00Z" }))])).trials, 2, "positive control, two rows");
  const wrongPrev = sealed(base({ seq: 2, prev: "b".repeat(64), at: "2026-12-11T00:01:00Z" }));
  assert.equal(codeOf(() => verifyTrialLog(writeRows([first, wrongPrev]))), "TRIAL_LOG_INVALID", "wrong prev");
  const wrongSeq = sealed(base({ seq: 3, prev: first.hash, at: "2026-12-11T00:01:00Z" }));
  assert.equal(codeOf(() => verifyTrialLog(writeRows([first, wrongSeq]))), "TRIAL_LOG_INVALID", "wrong seq");
  const backwards = sealed(base({ seq: 2, prev: first.hash, at: "2026-12-10T23:59:59Z" }));
  assert.equal(codeOf(() => verifyTrialLog(writeRows([first, backwards]))), "TRIAL_LOG_INVALID", "time backwards");
  const extra = sealed({ ...base({}), note: "x" });
  assert.equal(codeOf(() => verifyTrialLog(writeRows([extra]))), "TRIAL_LOG_INVALID", "extra key");
  const noParams = sealed(base({ parameters: [1] }));
  assert.equal(codeOf(() => verifyTrialLog(writeRows([noParams]))), "TRIAL_LOG_INVALID", "parameters must be an object");
});

test("a log that lacks only its final newline is reported as truncated, and a first row must start from the zero hash", () => {
  const first = sealed(base({}));
  assert.equal(codeOf(() => verifyTrialLog(writeRows([first], ""))), "TRIAL_LOG_TRUNCATED");
  assert.equal(codeOf(() => verifyTrialLog(writeRows([sealed(base({ prev: "c".repeat(64) }))]))), "TRIAL_LOG_INVALID");
});

test("break-even is refused when costs exceed the average win (no win rate can break even)", () => {
  assert.equal(codeOf(() => breakEvenWinRate({ avgWin: 1, avgLoss: 1, costs: 1.5 })), "BREAK_EVEN_UNREACHABLE");
  assert.equal(breakEvenWinRate({ avgWin: 1, avgLoss: 1, costs: 1 }), 1);
});

test("an anchor catches a removed tail, a removed file and a wrong tip; without an anchor those cannot be detected", () => {
  const file = tmpLog();
  const rows = [1, 2, 3].map((n) => appendTrial(file, { ideaId: "idea-a", variantId: `v${n}`, kept: false, parameters: { n } }, `2026-12-03T00:00:0${n}Z`));
  const anchor = { trials: 3, tip: rows[2].hash };
  assert.deepEqual(verifyTrialLog(file, anchor).trials, 3);
  const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
  fs.writeFileSync(file, lines.slice(0, 2).join("\n") + "\n");
  assert.equal(verifyTrialLog(file).valid, true, "without an anchor a removed tail still verifies (documented limit)");
  assert.equal(codeOf(() => verifyTrialLog(file, anchor)), "TRIAL_LOG_TRUNCATED");
  assert.equal(codeOf(() => countTrials(file, anchor)), "TRIAL_LOG_TRUNCATED");
  assert.equal(codeOf(() => appendTrial(file, { ideaId: "idea-a", variantId: "v9", kept: false, parameters: {} }, "2026-12-03T01:00:00Z", anchor)), "TRIAL_LOG_TRUNCATED");
  fs.rmSync(file);
  assert.equal(codeOf(() => verifyTrialLog(file, anchor)), "TRIAL_LOG_TRUNCATED");
  assert.equal(codeOf(() => appendTrial(file, { ideaId: "idea-a", variantId: "v9", kept: false, parameters: {} }, "2026-12-03T01:00:00Z", anchor)), "TRIAL_LOG_TRUNCATED");
  fs.writeFileSync(file, lines.join("\n") + "\n");
  assert.equal(codeOf(() => verifyTrialLog(file, { trials: 3, tip: "f".repeat(64) })), "TRIAL_LOG_ANCHOR_MISMATCH");
  assert.equal(codeOf(() => verifyTrialLog(file, { trials: -1, tip: "x" })), "TRIAL_ANCHOR_INVALID");
});

test("a second concurrent writer is refused, the lock is released afterwards, and CR characters are refused", () => {
  const file = tmpLog();
  fs.writeFileSync(`${file}.lock`, "");
  assert.equal(codeOf(() => appendTrial(file, { ideaId: "idea-a", variantId: "v1", kept: true, parameters: {} }, "2026-12-03T00:00:00Z")), "TRIAL_LOG_BUSY");
  fs.rmSync(`${file}.lock`);
  appendTrial(file, { ideaId: "idea-a", variantId: "v1", kept: true, parameters: {} }, "2026-12-03T00:00:00Z");
  assert.equal(fs.existsSync(`${file}.lock`), false);
  appendTrial(file, { ideaId: "idea-a", variantId: "v2", kept: true, parameters: {} }, "2026-12-03T00:00:01Z");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/\n/g, "\r\n"));
  assert.equal(codeOf(() => verifyTrialLog(file)), "TRIAL_LOG_INVALID");
});
