#!/usr/bin/env node
"use strict";

// Read-only activation preflight for the GitHub-native WIP/Lease candidate.
// This never mutates repository, environment, secret, variable, or ref state.
// It prints only names and rule identities; it never reads or prints a secret value.
// Run it locally with a repository-admin read token in GITHUB_TOKEN. That token is more
// privileged than the workflow token and must never be committed, logged, or echoed.

const { STATE_BRANCH, BOOTSTRAP_MARKER_BRANCH, ENCRYPTION_SECRET_NAME } = require("./lib/github-wip-lease");

const API_VERSION = "2022-11-28";
const EXPECTED_REPOSITORY = "cinamoncandy/NUSA";
const API_BASE = "https://api.github.com";
const REQUIRED_STATE_RULES = ["deletion", "non_fast_forward"];

function refMatches(ref, conditions) {
  const includes = conditions?.ref_name?.include ?? [];
  const excludes = conditions?.ref_name?.exclude ?? [];
  const matches = (pattern) => {
    if (pattern === "~ALL") return true;
    if (pattern === "~DEFAULT_BRANCH") return ref === "refs/heads/main";
    if (pattern.endsWith("*")) return ref.startsWith(pattern.slice(0, -1));
    return ref === pattern;
  };
  return includes.some(matches) && !excludes.some(matches);
}

function ruleTypesFor(ruleset, ref) {
  if (!ruleset || ruleset.enforcement !== "active" || ruleset.target !== "branch") return [];
  if (!refMatches(ref, ruleset.conditions)) return [];
  return (ruleset.rules ?? []).map((rule) => rule.type).filter((type) => typeof type === "string");
}

async function runPreflight({ token, repository = EXPECTED_REPOSITORY, environment = "nusa-wip-lease-state", fetchImpl = fetch }) {
  if (typeof token !== "string" || token.length < 20) throw new Error("GITHUB_TOKEN_MISSING");
  if (repository !== EXPECTED_REPOSITORY) throw new Error("REPOSITORY_NOT_ALLOWED");
  if (environment !== "nusa-wip-lease-state") throw new Error("ENVIRONMENT_NOT_ALLOWED");
  const [owner, repo] = repository.split("/");
  const checks = [];

  async function request(path) {
    const response = await fetchImpl(`${API_BASE}/repos/${owner}/${repo}${path}`, {
      method: "GET",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "x-github-api-version": API_VERSION,
      },
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    let value = null;
    try { value = text ? JSON.parse(text) : null; } catch { value = null; }
    return { status: response.status, ok: response.ok, value };
  }

  function record(id, ok, detail) {
    checks.push({ id, status: ok ? "PASS" : "FAIL", detail });
  }

  // 1. One active branch ruleset must cover both coordination refs with deletion and
  //    non-fast-forward protection. A ruleset is the only real deletion guard.
  const list = await request("/rulesets?includes_parents=true&per_page=100");
  const summaries = Array.isArray(list.value) ? list.value : [];
  const details = [];
  for (const summary of summaries) {
    if (summary?.target !== "branch" || summary?.enforcement !== "active") continue;
    const detail = await request(`/rulesets/${summary.id}`);
    if (detail.ok && detail.value) details.push(detail.value);
  }
  for (const ref of [`refs/heads/${STATE_BRANCH}`, `refs/heads/${BOOTSTRAP_MARKER_BRANCH}`]) {
    const types = new Set(details.flatMap((ruleset) => ruleTypesFor(ruleset, ref)));
    const missing = REQUIRED_STATE_RULES.filter((rule) => !types.has(rule));
    const detail = !list.ok ? `ruleset list read failed ${list.status}`
      : missing.length === 0 ? "deletion and non_fast_forward rules cover the ref"
        : `missing rules: ${missing.join(", ")}`;
    record(`ruleset:${ref}`, list.ok && missing.length === 0, detail);
  }

  // 2. The environment must exist with required reviewers, no admin bypass, and a
  //    main-only branch policy. An implicitly created environment has none of these.
  const environmentResponse = await request(`/environments/${environment}`);
  const protection = environmentResponse.value?.protection_rules ?? [];
  const hasReviewers = Array.isArray(protection) && protection.some((rule) =>
    rule?.type === "required_reviewers" && rule.prevent_self_review === true
    && Array.isArray(rule.reviewers) && rule.reviewers.some(entry => {
      const reviewer = entry?.reviewer;
      if (entry?.type === "Team") return typeof reviewer?.slug === "string" && reviewer.slug.trim() !== "";
      return entry?.type === "User" && typeof reviewer?.login === "string"
        && reviewer.login.trim() !== "" && reviewer.login.trim().toLowerCase() !== owner.toLowerCase();
    }));
  record(`environment:${environment}`, environmentResponse.status === 200 && hasReviewers,
    environmentResponse.status !== 200 ? `environment read failed ${environmentResponse.status}`
      : hasReviewers ? "environment exists with required reviewers" : "independent reviewer or self-review protection missing");
  record(`environment-admin-bypass:${environment}`, environmentResponse.value?.can_admins_bypass === false,
    environmentResponse.value?.can_admins_bypass === false
      ? "administrators cannot bypass environment protection"
      : "administrators can bypass environment protection or the field is absent");

  let mainOnly = false;
  const branchPolicy = environmentResponse.value?.deployment_branch_policy;
  if (branchPolicy?.protected_branches === false && branchPolicy.custom_branch_policies === true) {
    const policies = await request(`/environments/${environment}/deployment-branch-policies`);
    const entries = policies.value?.branch_policies;
    mainOnly = policies.status === 200 && policies.value?.total_count === 1
      && Array.isArray(entries) && entries.length === 1
      && entries[0]?.type === "branch" && entries[0].name === "main";
  }
  record(`environment-branch-policy:${environment}`, mainOnly,
    mainOnly ? "environment deployment is restricted to main" : "environment deployment is not restricted to main");

  // 3. The encryption key must exist as an environment secret. The value is never read.
  const secrets = await request(`/environments/${environment}/secrets`);
  const secretNames = Array.isArray(secrets.value?.secrets) ? secrets.value.secrets.map((secret) => secret.name) : [];
  record("environment-secret", secrets.ok && secretNames.includes(ENCRYPTION_SECRET_NAME),
    secrets.ok ? `secret ${ENCRYPTION_SECRET_NAME} ${secretNames.includes(ENCRYPTION_SECRET_NAME) ? "present" : "absent"}` : `secret read failed ${secrets.status}`);

  // 4. The workflow must already exist on the protected default branch so a dispatch is possible.
  const workflow = await request("/contents/.github/workflows/github-wip-lease.yml?ref=main");
  record("workflow-on-main", workflow.status === 200, workflow.status === 200 ? "workflow present on main" : `workflow status ${workflow.status}`);

  // 5. The temporary bootstrap variable must be gone before normal coordination use.
  //    Enablement variables are deliberately not required here: the preflight is the
  //    prerequisite for setting them, so requiring them would be circular.
  let expected;
  let scanned = 0;
  let bootstrapFound = false;
  for (let page = 1; ; page++) {
    const response = await request("/actions/variables?per_page=100" + (page === 1 ? "" : "&page=" + page));
    const { total_count: total, variables } = response.value ?? {};
    if (response.status !== 200 || !Number.isSafeInteger(total) || total < 0
      || (expected !== undefined && expected !== total) || !Array.isArray(variables)
      || variables.length !== Math.min(100, total - scanned)
      || variables.some(item => typeof item?.name !== "string" || !item.name.trim())) break;
    expected = total;
    scanned += variables.length;
    bootstrapFound = variables.some(item => item.name.toUpperCase() === "NUSA_GITHUB_WIP_LEASE_BOOTSTRAP");
    if (bootstrapFound || scanned === expected) break;
  }
  const complete = expected !== undefined && scanned === expected;
  record("bootstrap-variable-absent", complete && !bootstrapFound,
    bootstrapFound ? "bootstrap variable still set" : complete ? "bootstrap variable absent" : "variable list incomplete");

  // 6. The state ref and its bootstrap marker must be consistently absent or present.
  const stateRef = await request(`/git/ref/heads/${STATE_BRANCH}`);
  const markerRef = await request(`/git/ref/heads/${BOOTSTRAP_MARKER_BRANCH}`);
  function verifiedRef(response, expectedRef) {
    if (response.status === 404) return "ABSENT";
    if (response.status !== 200
      || response.value?.ref !== expectedRef
      || !/^[a-f0-9]{40}$/.test(response.value?.object?.sha ?? "")) return null;
    return "PRESENT";
  }
  const stateStatus = verifiedRef(stateRef, `refs/heads/${STATE_BRANCH}`);
  const markerStatus = verifiedRef(markerRef, `refs/heads/${BOOTSTRAP_MARKER_BRANCH}`);
  const pairVerified = stateStatus !== null && markerStatus !== null && stateStatus === markerStatus;
  const pairDetail = stateStatus === null || markerStatus === null
    ? `ref status or identity unverified: state=${stateRef.status}, marker=${markerRef.status}`
    : pairVerified
      ? (stateStatus === "PRESENT" ? "state ref and bootstrap marker both present" : "neither ref exists yet; first claim must bootstrap")
      : `one-sided refs: state=${stateStatus}, marker=${markerStatus}`;
  record("state-ref-pair", pairVerified, pairDetail);

  const status = checks.every((check) => check.status === "PASS") ? "PASS" : "FAIL";
  return { status, environment, checks };
}

async function main(env = process.env, fetchImpl = fetch) {
  const result = await runPreflight({
    token: env.GITHUB_TOKEN,
    repository: env.GITHUB_REPOSITORY,
    environment: env.NUSA_GITHUB_WIP_LEASE_ENVIRONMENT,
    fetchImpl,
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (result.status !== "PASS") process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    const code = typeof error?.message === "string" && /^[A-Z0-9_]+$/.test(error.message) ? error.message : "WIP_LEASE_PREFLIGHT_FAILED";
    process.stderr.write(`::error::GitHub WIP/Lease preflight failed: ${code}\n`);
    process.exitCode = 1;
  });
}

module.exports = { runPreflight, refMatches, ruleTypesFor, main };
