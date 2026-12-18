"use strict";

/**
 * NEXUS Dreaming (pure, deterministic, no model, no network). Turns recorded failures into UNVERIFIED candidates:
 * registry candidates (origin DREAMING, status CANDIDATE), regression test stubs (test.todo, never a passing placeholder) and improvement notes.
 * Nothing here is verified, merged or applied. The CLI only writes a candidate file under .aipos/nexus/dreams/; promoting anything into the
 * registry or tests/ is a separate human-reviewed change, and the registry validator rejects a DREAMING entry that claims VERIFIED.
 */

const NON_RETRYABLE = new Set(["LEASE_LOST", "PERMISSION_DENIED", "POLICY_VIOLATION", "UNCERTAIN_EXTERNAL_CHANGE"]);
const CODE = /^[A-Z][A-Z0-9_]{1,47}$/;

/** runRecords: parsed run records; loopStates: parsed loop states. Returns failure events; malformed items are skipped, never guessed at. */
function collect(runRecords, loopStates) {
  const events = [];
  for (const record of runRecords ?? []) {
    for (const step of record?.steps ?? []) {
      if (step?.status === "FAILED" && CODE.test(step.errorClass ?? "")) events.push({ source: "RUN_STEP", code: step.errorClass, where: `${record.workItem}/${step.id}`, count: Math.max(1, step.attempts ?? 1) });
    }
  }
  for (const state of loopStates ?? []) {
    const counts = new Map();
    for (const a of state?.attempts ?? []) if (a?.outcome !== "OK" && CODE.test(a?.outcome ?? "")) counts.set(a.outcome, (counts.get(a.outcome) ?? 0) + 1);
    for (const [code, count] of counts) events.push({ source: "LOOP", code, where: state.runId, count });
  }
  return events;
}

const slug = (code) => code.toLowerCase().replace(/_/g, "-");

/** Groups by failure code; a code seen at least minCount times yields candidates. Sorted so the output is stable. */
function dream(events, { minCount = 2 } = {}) {
  const groups = new Map();
  for (const e of events) {
    const g = groups.get(e.code) ?? { code: e.code, total: 0, where: new Set(), sources: new Set() };
    g.total += e.count; g.where.add(e.where); g.sources.add(e.source);
    groups.set(e.code, g);
  }
  const candidates = [];
  for (const g of [...groups.values()].filter((x) => x.total >= minCount).sort((a, b) => b.total - a.total || a.code.localeCompare(b.code))) {
    const where = [...g.where].sort(); const sources = [...g.sources].sort();
    const safetyRelevant = NON_RETRYABLE.has(g.code);
    candidates.push({
      code: g.code,
      total: g.total,
      where,
      safetyRelevant,
      registryEntry: {
        id: `dream-${slug(g.code)}`, kind: "LESSON", status: "CANDIDATE", origin: "DREAMING", tags: ["dreaming", slug(g.code)],
        trigger: `Failure code ${g.code} recorded ${g.total} times (${sources.join(", ")})`,
        guidance: safetyRelevant ? `UNREVIEWED. ${g.code} is a non-retryable class: stop and report; do not add retries.` : `UNREVIEWED. Find the root cause of ${g.code} before adding another retry; see ${where.slice(0, 3).join(", ")}.`,
        evidence: [],
      },
      regressionStub: `test.todo(${JSON.stringify(`regression: ${g.code} must be detected or prevented (seen ${g.total} times at ${where.slice(0, 3).join(", ")})`)});`,
      improvement: { suggestion: safetyRelevant ? "REPORT_TO_OWNER_NO_AUTOMATIC_RETRY" : "NEEDS_ROOT_CAUSE_REVIEW", reviewRequired: true },
    });
  }
  return { status: "UNVERIFIED_CANDIDATES", note: "Nothing here is verified or applied. A human must review before any candidate enters the registry or tests.", candidates };
}

/** Test file text holding only todo stubs, for a human to complete. */
function renderStubFile(result) {
  const body = result.candidates.map((c) => `  ${c.regressionStub}`).join("\n");
  return `"use strict";\n// UNVERIFIED stubs from NEXUS Dreaming. Complete or delete each one; a todo proves nothing.\nconst { test } = require("node:test");\n\n${body === "" ? "// no repeated failures recorded\n" : `${body.replace(/^ {2}/gm, "")}\n`}`;
}

module.exports = { collect, dream, renderStubFile, NON_RETRYABLE };
