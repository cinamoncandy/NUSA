"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const yaml = require("js-yaml");
const { validate, find } = require("../scripts/lib/nexus-registry");

const entry = (over = {}) => ({ id: "some-lesson", kind: "LESSON", status: "VERIFIED", origin: "MANUAL", trigger: "when something happens", guidance: "do this specific thing", evidence: [{ path: "a.js" }], proof: "node --test x", ...over });
const doc = (...entries) => ({ schema_version: 1, entries });
const yes = () => true;

test("the real registry is valid and every VERIFIED evidence file exists", () => {
  const root = path.join(__dirname, "..");
  const real = yaml.load(fs.readFileSync(path.join(root, ".aipos/nexus/registry.yaml"), "utf8"));
  const result = validate(real, (p) => fs.existsSync(path.join(root, p)));
  assert.deepEqual(result, { ok: true, errors: [] });
  assert.ok(real.entries.some((e) => e.status === "VERIFIED"));
});

test("VERIFIED needs existing evidence and a proof", () => {
  assert.equal(validate(doc(entry()), yes).ok, true);
  assert.match(validate(doc(entry({ evidence: [] })), yes).errors[0], /VERIFIED_NEEDS_EVIDENCE/);
  assert.match(validate(doc(entry()), () => false).errors[0], /EVIDENCE_MISSING a.js/);
  assert.match(validate(doc(entry({ proof: "" })), yes).errors[0], /VERIFIED_NEEDS_PROOF/);
});

test("Dreaming output can never be VERIFIED", () => {
  assert.match(validate(doc(entry({ origin: "DREAMING" })), yes).errors[0], /DREAMING_CANNOT_SELF_VERIFY/);
  assert.equal(validate(doc(entry({ origin: "DREAMING", status: "CANDIDATE", evidence: [] })), yes).ok, true);
});

test("duplicate ids, bad enums and bad shape are rejected", () => {
  assert.ok(validate(doc(entry(), entry()), yes).errors.some((e) => /ID_DUPLICATE/.test(e)));
  assert.ok(validate(doc(entry({ kind: "NOTE" })), yes).errors.some((e) => /KIND_INVALID/.test(e)));
  assert.deepEqual(validate({ entries: [] }, yes), { ok: false, errors: ["SHAPE"] });
});

test("find ranks by word overlap, VERIFIED first, and marks candidates", () => {
  const d = doc(
    entry({ id: "alpha-one", trigger: "release sha mismatch seen", guidance: "check the source sha in the log" }),
    entry({ id: "beta-two", status: "CANDIDATE", evidence: [], trigger: "release sha mismatch seen", guidance: "check the source sha in the log" }),
    entry({ id: "gamma-three", trigger: "something unrelated entirely", guidance: "nothing to see here at all" }),
  );
  const hits = find(d, "release sha mismatch");
  assert.deepEqual(hits.map((h) => [h.id, h.status]), [["alpha-one", "VERIFIED"], ["beta-two", "CANDIDATE"]]);
  assert.deepEqual(find(d, "zz"), []);
});

const caseEntry = (over = {}) => ({
  id: "case-one", kind: "CASE", status: "VERIFIED", origin: "MANUAL", authoredBy: "claude", trigger: "when a read path slows down", guidance: "label first then fix the one site",
  cycle: { finding: "stalls of 18 s measured in health", cause: "the lookup hashed every stored row", hypothesis: "seven sites rejected by their own labels", change: "one candidate row at a time", result: "167 s down to 0.1 s in the same window", independentVerification: "PENDING", followUp: "re-measure at long uptime" },
  ko: { title: "느려진 읽기 고치기", finding: "멈춤이 길게 측정됐어요.", cause: "저장된 것을 전부 읽었어요.", hypothesis: "후보를 하나씩 재서 확인했어요.", change: "한 줄씩 찾도록 바꿨어요.", result: "167초가 0.1초가 됐어요.", followUp: "오래 켠 서버로 다시 재요." },
  evidence: [{ path: "tests/a.test.js" }, { path: ".aipos/work-orders/WO-X.yaml" }], proof: "node --test tests/a.test.js", ...over,
});

test("an improvement case needs the whole cycle, a test and a work order as evidence, and a valid independent state", () => {
  const ok = (e) => validate({ schema_version: 1, entries: [e] }, () => true);
  assert.equal(ok(caseEntry()).ok, true);
  assert.match(ok(caseEntry({ cycle: undefined })).errors[0], /CASE_NEEDS_CYCLE/);
  const missing = caseEntry(); delete missing.cycle.cause;
  assert.match(ok(missing).errors[0], /CASE_STAGE_INVALID cause/);
  assert.match(ok(caseEntry({ evidence: [{ path: ".aipos/work-orders/WO-X.yaml" }] })).errors.join(), /CASE_NEEDS_TEST_EVIDENCE/);
  assert.match(ok(caseEntry({ evidence: [{ path: "tests/a.test.js" }] })).errors.join(), /CASE_NEEDS_WORK_ORDER_EVIDENCE/);
  const bad = caseEntry(); bad.cycle.independentVerification = "MAYBE";
  assert.match(ok(bad).errors.join(), /CASE_INDEPENDENT_VERIFICATION_INVALID/);
});

test("a case without the Korean card text is invalid, because the app could not show it", () => {
  const e = caseEntry(); delete e.ko.result;
  assert.match(validate({ schema_version: 1, entries: [e] }, () => true).errors.join(), /CASE_KO_STAGE_INVALID result/);
  assert.match(validate({ schema_version: 1, entries: [caseEntry({ ko: undefined })] }, () => true).errors.join(), /CASE_KO_TITLE_INVALID/);
});

test("the author cannot pass its own case: PASSED needs a named non-author verifier and a reference", () => {
  const withState = (extra) => { const e = caseEntry(); e.cycle = { ...e.cycle, independentVerification: "PASSED", ...extra }; return validate({ schema_version: 1, entries: [e] }, () => true); };
  assert.match(withState({}).errors.join(), /CASE_SELF_VERIFICATION/);
  assert.match(withState({ verifiedBy: "claude", verificationRef: "PR 1" }).errors.join(), /CASE_SELF_VERIFICATION/);
  assert.match(withState({ verifiedBy: "codex-reviewer", verificationRef: "  " }).errors.join(), /CASE_SELF_VERIFICATION/);
  assert.equal(withState({ verifiedBy: "codex-reviewer", verificationRef: "review of PR 3615" }).ok, true);
  const codexAuthored = caseEntry({ authoredBy: "codex" });
  codexAuthored.cycle = { ...codexAuthored.cycle, independentVerification: "PASSED", verifiedBy: "Codex", verificationRef: "PR 1 review" };
  assert.match(validate({ schema_version: 1, entries: [codexAuthored] }, yes).errors.join(), /CASE_SELF_VERIFICATION/);
});

test("find returns the whole cycle of a case", () => {
  const hit = find({ schema_version: 1, entries: [caseEntry()] }, "read path slows")[0];
  assert.equal(hit.kind, "CASE");
  assert.equal(hit.cycle.independentVerification, "PENDING");
});

test("the OFT definition correction (급등 눌림 매수) is recorded in the registry and the design docs, and M0-M3 and the signal line are not called OFT", () => {
  const root = path.join(__dirname, "..");
  const real = yaml.load(fs.readFileSync(path.join(root, ".aipos/nexus/registry.yaml"), "utf8"));
  const entry = real.entries.find((e) => e.id === "oft-is-surge-pullback-buy");
  assert.ok(entry, "the lesson exists");
  assert.equal(entry.status, "VERIFIED");
  assert.match(entry.guidance, /급등 눌림 매수/);
  assert.match(entry.guidance, /M0-M3/);
  assert.match(entry.guidance, /Never reuse a spent holdout/);
  assert.match(entry.guidance, /INSUFFICIENT/);
  const cost = fs.readFileSync(path.join(root, "docs/design/NUSA_OPPORTUNITY_COST_BASIS_DESIGN.md"), "utf8");
  assert.match(cost, /전략 이름: 급등 눌림 매수/);
  assert.match(cost, /검증 전 가설/);
  assert.match(cost, /M0–M3 전 종목 순위기[^\n]*이 전략이 아니다/);
  assert.match(cost, /신호 후보[^\n]*OFT가 아니다/);
  assert.match(cost, /전 종목 분봉[^\n]*증거는 없다/);
  assert.match(fs.readFileSync(path.join(root, "docs/design/NUSA_MARKET_STRUCTURE_API_DESIGN.md"), "utf8"), /정정 2026-12-23:\*\* OFT의 소유자 정의는 "급등 눌림 매수"/);
});

test("both strategies are recorded with each state kept apart, and nothing unmeasured is recorded as done (OFT and 박스권 되돌림, 2026-12-23)", () => {
  const root = path.join(__dirname, "..");
  const real = yaml.load(fs.readFileSync(path.join(root, ".aipos/nexus/registry.yaml"), "utf8"));
  const doc = fs.readFileSync(path.join(root, "docs/design/NUSA_OPPORTUNITY_COST_BASIS_DESIGN.md"), "utf8");
  const table = doc.slice(doc.indexOf("### 0.2 전략별 현재 상태표"), doc.indexOf("### 0.3 변동성 압축 돌파") > 0 ? doc.indexOf("### 0.3 변동성 압축 돌파") : doc.indexOf("## 1. 왜 지금은"));
  assert.ok(table.length > 400, "the status table exists");
  for (const row of ["사전등록", "구현 코드", "테스트", "비용 가정", "데이터·코드 버전", "OOS", "PAPER", "판정"]) assert.match(table, new RegExp(`\\| ${row}`), `row ${row}`);
  assert.match(table, /\| 판정 \| INSUFFICIENT \| INSUFFICIENT \|/, "both verdicts stay INSUFFICIENT");
  assert.doesNotMatch(table, /통과|성공|수익 확인|검증 완료/, "no unmeasured success is written as done");
  for (const id of ["oft-is-surge-pullback-buy", "box-range-reversion-candidate"]) {
    const entry = real.entries.find((e) => e.id === id);
    assert.ok(entry, id);
    assert.equal(entry.status, "VERIFIED");
    for (const word of ["OOS none", "PAPER none"]) assert.match(entry.guidance, new RegExp(word));
    assert.match(entry.guidance, /INSUFFICIENT/);
    assert.match(entry.guidance, /section 0\.2/);
  }
  const box = real.entries.find((e) => e.id === "box-range-reversion-candidate");
  assert.match(box.guidance, /candidate hypothesis/);
  assert.match(box.guidance, /pre-registration none, code none, tests none, OOS none, PAPER none/);
  const ledger = JSON.parse(fs.readFileSync(path.join(root, "docs/research-ledger/experiments.json"), "utf8"));
  assert.ok(!JSON.stringify(ledger).match(/BOX_RANGE|박스권/i), "no experiment is registered for the box range candidate yet; update the entry and the table when one is");
});

test("the volatility compression V1 spec and the V2 trade flow candidate are recorded with their states kept apart (issue 1813, PR 1814)", () => {
  const root = path.join(__dirname, "..");
  const real = yaml.load(fs.readFileSync(path.join(root, ".aipos/nexus/registry.yaml"), "utf8"));
  const doc = fs.readFileSync(path.join(root, "docs/design/NUSA_OPPORTUNITY_COST_BASIS_DESIGN.md"), "utf8");
  const table = doc.slice(doc.indexOf("### 0.3 변동성 압축 돌파"), doc.indexOf("## 1. 왜 지금은"));
  assert.ok(table.length > 600);
  for (const row of ["지위", "원본 이슈·PR", "사전등록", "구현 코드", "테스트", "비용 검토", "데이터·코드 버전", "OOS", "PAPER", "판정"]) assert.match(table, new RegExp(`\\| ${row}`), `row ${row}`);
  assert.match(table, /\| 판정 \| INSUFFICIENT \| INSUFFICIENT \|/);
  assert.match(table, /#1813/);
  assert.match(table, /#1814/);
  assert.match(table, /a8d7458b1000026cd29fb7c63631fc4af0a0d59f/, "the last head of the closed PR is recorded");
  assert.match(table, /병합 없이 닫힘/);
  assert.doesNotMatch(table, /통과 기록이 있다|성공했다|수익 확인|검증 완료/, "no unmeasured success is written as done");
  for (const id of ["vcb-v1-precommit-unmerged", "vcb-v2-tradeflow-confirmation-candidate"]) {
    const entry = real.entries.find((e) => e.id === id);
    assert.ok(entry, id);
    assert.equal(entry.status, "VERIFIED");
    assert.match(entry.guidance, /INSUFFICIENT/);
    assert.match(entry.guidance, /section 0\.3/);
    assert.match(entry.guidance, /OOS/);
    assert.match(entry.guidance, /PAPER/);
  }
  assert.match(real.entries.find((e) => e.id === "vcb-v1-precommit-unmerged").guidance, /code none/);
  assert.match(real.entries.find((e) => e.id === "vcb-v2-tradeflow-confirmation-candidate").guidance, /candidate hypothesis only/);
  const ledger = JSON.parse(fs.readFileSync(path.join(root, "docs/research-ledger/experiments.json"), "utf8"));
  assert.ok(!JSON.stringify(ledger).match(/VOLATILITY_COMPRESSION|vcb-/i), "no experiment is registered for the family yet; update the entries and the table when one is");
});

test("strategy reference materials are recorded as hypotheses with limits and no code copy (2026-12-25)", () => {
  const root = path.join(__dirname, "..");
  const real = yaml.load(fs.readFileSync(path.join(root, ".aipos/nexus/registry.yaml"), "utf8"));
  const doc = fs.readFileSync(path.join(root, "docs/design/NUSA_OPPORTUNITY_COST_BASIS_DESIGN.md"), "utf8");
  const table = doc.slice(doc.indexOf("### 0.4 전략 연구 자료"), doc.indexOf("## 1. 왜 지금은"));
  assert.ok(table.length > 800);
  for (const id of ["10792", "10801", "10806", "10905", "차트 20개", "ThewindMom/151-trading-strategies"]) assert.match(table, new RegExp(id));
  assert.match(table, /생존자 편향/);
  assert.match(table, /코드 복사 금지/);
  assert.match(table, /모두 가설/);
  assert.doesNotMatch(table, /수익 확인|검증 완료|채택했다|수익성 개선/, "no unmeasured success is written as done");
  for (const id of ["strategy-reference-hypotheses", "strategy-reference-repo-151-no-copy"]) {
    const entry = real.entries.find((e) => e.id === id);
    assert.ok(entry, id);
    assert.equal(entry.status, "VERIFIED");
    assert.match(entry.guidance, /section 0\.4/);
  }
  assert.match(real.entries.find((e) => e.id === "strategy-reference-repo-151-no-copy").guidance, /Copy no code/);
  assert.match(real.entries.find((e) => e.id === "strategy-reference-hypotheses").guidance, /INSUFFICIENT/);
});
