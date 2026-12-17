"use strict";

/**
 * NEXUS Memory and Skill Registry (pure). One list of reusable experience: LESSONs (what went wrong or right, and the rule that follows) and SKILLs
 * (a repeatable procedure). An entry is VERIFIED only when it points at evidence that exists in the repository and names the test or command
 * that proves it. Anything produced by Dreaming must stay CANDIDATE: a model cannot promote its own output.
 */

const KINDS = new Set(["LESSON", "SKILL"]);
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
    .map(({ e, score }) => ({ id: e.id, kind: e.kind, status: e.status, score, trigger: e.trigger, guidance: e.guidance, evidence: e.evidence ?? [], proof: e.proof ?? null }));
}

module.exports = { validate, find, tokens, MAX_ENTRIES };
