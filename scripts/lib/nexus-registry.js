"use strict";

/**
 * NEXUS Memory and Skill Registry (pure). One list of reusable experience: LESSONs (what went wrong or right, and the rule that follows) and SKILLs
 * (a repeatable procedure). An entry is VERIFIED only when it points at evidence that exists in the repository and names the test or command
 * that proves it. Anything produced by Dreaming must stay CANDIDATE: a model cannot promote its own output.
 */

const KINDS = new Set(["LESSON", "SKILL", "CASE"]);
const CASE_STAGES = ["finding", "cause", "hypothesis", "change", "result", "followUp"];
const INDEPENDENT = new Set(["PENDING", "PASSED", "FAILED"]);
const STATUSES = new Set(["VERIFIED", "CANDIDATE"]);
const ORIGINS = new Set(["MANUAL", "DREAMING"]);
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const MAX_ENTRIES = 200;

/** Returns { ok, errors }. exists(path) -> boolean decides whether evidence files are real. */
function validate(doc, exists) {
  const errors = [];
  const entries = doc?.entries;
  if (doc?.schema_version !== 1 || !Array.isArray(entries)) return { ok: false, errors: ["SHAPE"] };
  if (entries.length > MAX_ENTRIES) errors.push("TOO_MANY_ENTRIES");
  const seen = new Set();
  for (const e of entries) {
    const at = typeof e?.id === "string" ? e.id : "?";
    const bad = (why) => errors.push(`${at}: ${why}`);
    if (!ID.test(e?.id ?? "")) bad("ID_INVALID");
    else if (seen.has(e.id)) bad("ID_DUPLICATE");
    seen.add(e?.id);
    if (!KINDS.has(e?.kind)) bad("KIND_INVALID");
    if (!STATUSES.has(e?.status)) bad("STATUS_INVALID");
    if (!ORIGINS.has(e?.origin)) bad("ORIGIN_INVALID");
    if (typeof e?.trigger !== "string" || e.trigger.length < 8 || e.trigger.length > 200) bad("TRIGGER_INVALID");
    if (typeof e?.guidance !== "string" || e.guidance.length < 8 || e.guidance.length > 600) bad("GUIDANCE_INVALID");
    if (e?.origin === "DREAMING" && e?.status === "VERIFIED") bad("DREAMING_CANNOT_SELF_VERIFY");
    if (e?.kind === "CASE") {
      // An improvement case is the whole cycle in one entry: finding, cause, hypothesis, change, measured result, independent verification, follow-up.
      const c = e.cycle;
      if (c == null || typeof c !== "object") bad("CASE_NEEDS_CYCLE");
      else {
        for (const stage of CASE_STAGES) if (typeof c[stage] !== "string" || c[stage].length < 8 || c[stage].length > 400) bad(`CASE_STAGE_INVALID ${stage}`);
        if (!INDEPENDENT.has(c.independentVerification)) bad("CASE_INDEPENDENT_VERIFICATION_INVALID");
        // Compare declared identities instead of assuming one agent is always the author. This is a workflow guard, not cryptographic identity proof.
        if (c.independentVerification === "PASSED" && (typeof e.authoredBy !== "string" || e.authoredBy.trim().length < 3 || typeof c.verifiedBy !== "string" || c.verifiedBy.trim().length < 3 || c.verifiedBy.trim().toLowerCase() === e.authoredBy.trim().toLowerCase() || typeof c.verificationRef !== "string" || c.verificationRef.trim().length < 3)) bad("CASE_SELF_VERIFICATION");
      }
      // The Korean card text the app shows: a title and the six stages, plain and short. A case without it is not shown in the app.
      const ko = e.ko;
      if (ko == null || typeof ko !== "object" || typeof ko.title !== "string" || ko.title.length < 4 || ko.title.length > 80) bad("CASE_KO_TITLE_INVALID");
      else for (const stage of CASE_STAGES) if (typeof ko[stage] !== "string" || ko[stage].length < 8 || ko[stage].length > 200) bad(`CASE_KO_STAGE_INVALID ${stage}`);
      const paths = (Array.isArray(e.evidence) ? e.evidence : []).map((x) => String(x?.path ?? ""));
      if (!paths.some((x) => /(^|\/)tests?\//.test(x) || /\.test\.[jt]s$/.test(x))) bad("CASE_NEEDS_TEST_EVIDENCE");
      if (!paths.some((x) => /^\.aipos\/work-orders\//.test(x))) bad("CASE_NEEDS_WORK_ORDER_EVIDENCE");
    }
    if (e?.status === "VERIFIED") {
      const evidence = Array.isArray(e.evidence) ? e.evidence : [];
      if (evidence.length === 0) bad("VERIFIED_NEEDS_EVIDENCE");
      for (const item of evidence) if (typeof item?.path !== "string" || !exists(item.path)) bad(`EVIDENCE_MISSING ${item?.path}`);
      if (typeof e.proof !== "string" || e.proof.length < 5) bad("VERIFIED_NEEDS_PROOF");
    }
  }
  return { ok: errors.length === 0, errors };
}

const tokens = (text) => String(text).toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2);

/** Keyword match on id, trigger, guidance and tags. VERIFIED entries rank above CANDIDATE at equal score; CANDIDATEs are marked so they are never mistaken for proven. */
function find(doc, query, limit = 5) {
  const wanted = new Set(tokens(query));
  if (wanted.size === 0) return [];
  return doc.entries
    .map((e) => {
      const haystack = new Set(tokens(`${e.id} ${e.trigger} ${e.guidance} ${(e.tags ?? []).join(" ")}`));
      const score = [...wanted].filter((t) => haystack.has(t)).length;
      return { e, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || (a.e.status === "VERIFIED" ? -1 : 1) - (b.e.status === "VERIFIED" ? -1 : 1) || a.e.id.localeCompare(b.e.id))
    .slice(0, limit)
    .map(({ e, score }) => ({ id: e.id, kind: e.kind, status: e.status, score, trigger: e.trigger, guidance: e.guidance, evidence: e.evidence ?? [], proof: e.proof ?? null, ...(e.cycle == null ? {} : { cycle: e.cycle }) }));
}

module.exports = { validate, find, tokens, MAX_ENTRIES };
