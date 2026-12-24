"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { buildAiUsageCard, AI_USAGE_NOTE } = require("../dist/apps/mobile/src/aiUsageModel.js");
const byId = (card, id) => card.rows.find((r) => r.id === id);

test("with no AI projection every row is unknown and nothing is invented", () => {
  for (const input of [null, undefined, {}]) {
    const card = buildAiUsageCard(input);
    assert.deepEqual(card.rows.map((r) => r.id), ["calls", "attempts", "tokens", "cost", "baseline"]);
    assert.ok(card.rows.every((r) => r.known === false));
    assert.equal(byId(card, "calls").value, "알 수 없음");
    assert.equal(byId(card, "tokens").value, "알 수 없음 (사용량 미집계)");
  }
});

test("calls and attempts are shown only as whole counts; a zero call run is a known zero, a bad value is unknown", () => {
  const zero = buildAiUsageCard({ inferenceModelCalls: 0, inferenceAttempts: 0, inferenceUsageAccountingStatus: "UNAVAILABLE", inferenceActualTotalTokens: null });
  assert.equal(byId(zero, "calls").value, "0회");
  assert.equal(byId(zero, "calls").known, true);
  const bad = buildAiUsageCard({ inferenceModelCalls: -1, inferenceAttempts: 1.5 });
  assert.equal(byId(bad, "calls").known, false);
  assert.equal(byId(bad, "attempts").known, false);
});

test("tokens come only from the provider's own usage report: exact when VERIFIED, 'at least' when PARTIAL, unknown otherwise; a reserved budget is never usage", () => {
  assert.equal(byId(buildAiUsageCard({ inferenceUsageAccountingStatus: "VERIFIED", inferenceActualTotalTokens: 12345 }), "tokens").value, "12,345 토큰 (공급자 보고)");
  assert.equal(byId(buildAiUsageCard({ inferenceUsageAccountingStatus: "PARTIAL", inferenceActualTotalTokens: 900 }), "tokens").value, "900 토큰 이상 (일부만 집계)");
  for (const input of [{ inferenceUsageAccountingStatus: "UNAVAILABLE", inferenceActualTotalTokens: 500 }, { inferenceUsageAccountingStatus: "VERIFIED", inferenceActualTotalTokens: null }, { inferenceUsageAccountingStatus: "VERIFIED", inferenceActualTotalTokens: "9" }, { inferenceReservedOutputTokens: 4096 }]) {
    const row = byId(buildAiUsageCard(input), "tokens");
    assert.equal(row.known, false);
    assert.equal(row.value, "알 수 없음 (사용량 미집계)");
  }
});

test("cost and the no-call comparison stay unknown (no price source, no baseline record) and the card never words AI use as a success", () => {
  const card = buildAiUsageCard({ inferenceModelCalls: 4, inferenceAttempts: 4, inferenceUsageAccountingStatus: "VERIFIED", inferenceActualTotalTokens: 50000 });
  assert.equal(byId(card, "cost").value, "알 수 없음 (단가 근거 없음)");
  assert.equal(byId(card, "cost").known, false);
  assert.equal(byId(card, "baseline").value, "비교 기록 없음");
  assert.equal(byId(card, "baseline").known, false);
  assert.equal(card.note, AI_USAGE_NOTE);
  assert.doesNotMatch(JSON.stringify(card), /성공 사례입니다|수익 개선됨|효과 입증|절감/);
  assert.match(card.note, /입증되기 전에는/);
});

test("source pin: the AI screen shows the card from the model only, and the model reads no clock, network or price", () => {
  const view = fs.readFileSync("apps/mobile/src/aiView.tsx", "utf8").replace(/\r\n/g, "\n");
  assert.match(view, /testID="ai-usage-card">\{usage\.rows\.map\(/);
  assert.match(view, /buildAiUsageCard\(ai as unknown as UsageFields \| null\)/);
  const model = fs.readFileSync("apps/mobile/src/aiUsageModel.ts", "utf8");
  assert.doesNotMatch(model, /Date\.now|fetch\(|Math\.random|usdPer|perMillion/);
});

test("the NEXUS lesson states what the records really hold: no dev run reported tokens or credits, and the lesson exists (update it when one does)", () => {
  const yaml = require("js-yaml");
  const real = yaml.load(fs.readFileSync(".aipos/nexus/registry.yaml", "utf8"));
  const entry = real.entries.find((e) => e.id === "ai-call-cost-utility-evidence");
  assert.ok(entry);
  assert.equal(entry.status, "VERIFIED");
  assert.match(entry.guidance, /cost stays unknown/);
  assert.match(entry.guidance, /never call AI use a success/);
  const lines = fs.readFileSync(".aipos/nexus/measurements.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const claimed = /null in all (\d+) lines/.exec(entry.guidance);
  assert.ok(claimed, "the lesson names how many lines it checked");
  assert.equal(lines.length, Number(claimed[1]), "a new measurement line means the lesson must be rechecked");
  assert.ok(lines.every((l) => l.measured_tokensReported === null && l.measured_creditsReported === null), "if a run reports tokens or credits, update the lesson and show the number");
});
