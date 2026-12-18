import assert from "node:assert/strict";
import test from "node:test";
import { buildImprovementCases } from "./improvementCasesModel";
import { IMPROVEMENT_CASES } from "./improvementCases.generated";

const good = (over: Record<string, unknown> = {}) => ({
  id: "case-one", title: "느려진 읽기 고치기", independentVerification: "PENDING",
  stages: { finding: "멈춤이 길게 측정됐어요.", cause: "저장된 것을 전부 읽었어요.", hypothesis: "후보를 하나씩 재서 확인했어요.", change: "한 줄씩 찾도록 바꿨어요.", result: "167초가 0.1초가 됐어요.", followUp: "오래 켠 서버로 다시 재요." },
  ...over,
});

test("a case shows six plain lines and is marked as waiting for independent verification", () => {
  const [card] = buildImprovementCases([good()]);
  assert.ok(card);
  assert.deepEqual(card.lines.map((l) => l.label), ["발견", "원인", "가설", "수정", "결과", "다음"]);
  assert.equal(card.state, "PENDING");
  assert.match(card.stateLabel, /독립 검증 대기/);
  assert.equal(card.tone, "ATTENTION");
});

test("PASSED is believed only with a named verifier; otherwise it is shown as waiting", () => {
  assert.equal(buildImprovementCases([good({ independentVerification: "PASSED" })])[0]!.state, "PENDING");
  const passed = buildImprovementCases([good({ independentVerification: "PASSED", authoredBy: "claude", verifiedBy: "codex-reviewer", verificationRef: "PR 123 review" })])[0]!;
  assert.deepEqual([passed.state, passed.tone], ["PASSED", "NORMAL"]);
  assert.equal(buildImprovementCases([good({ independentVerification: "PASSED", authoredBy: "codex", verifiedBy: "Codex", verificationRef: "PR 123" })])[0]!.state, "PENDING");
  assert.equal(buildImprovementCases([good({ independentVerification: "PASSED", authoredBy: "claude", verifiedBy: "codex-reviewer" })])[0]!.state, "PENDING");
  assert.equal(buildImprovementCases([good({ independentVerification: "FAILED" })])[0]!.state, "FAILED");
});

test("anything malformed shows nothing instead of a guess", () => {
  assert.deepEqual(buildImprovementCases(undefined), []);
  assert.deepEqual(buildImprovementCases("x"), []);
  const missing = good(); delete (missing.stages as Record<string, unknown>).result;
  assert.deepEqual(buildImprovementCases([null, 5, missing, good({ title: 1 })]), []);
});

test("the generated copy of the registry cases builds real cards", () => {
  const cards = buildImprovementCases(IMPROVEMENT_CASES);
  assert.ok(cards.length >= 1);
  assert.ok(cards.every((c) => c.state !== "PASSED"), "no case has been independently verified yet, so none may show as passed");
});
