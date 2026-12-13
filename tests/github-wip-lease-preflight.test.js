"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { refMatches, ruleTypesFor, runPreflight } = require("../scripts/github-wip-lease-preflight");
const { BOOTSTRAP_MARKER_BRANCH, STATE_BRANCH } = require("../scripts/lib/github-wip-lease");

const OWNER = "cinamoncandy";
const fakeAuthValue = "fake-token-for-test-only-123456";
const DATE = "Tue, 08 Dec 2026 12:00:00 GMT";
const STATE_REF = `GET /repos/${OWNER}/NUSA/git/ref/heads/${STATE_BRANCH}`;
const MARKER_REF = `GET /repos/${OWNER}/NUSA/git/ref/heads/${BOOTSTRAP_MARKER_BRANCH}`;

function preflightRoutes(overrides = {}) {
  const routes = new Map([
    [`GET /repos/${OWNER}/NUSA/environments/nusa-wip-lease-state/deployment-branch-policies`, {
      total_count: 1, branch_policies: [{ name: "main", type: "branch" }],
    }],
    [`GET /repos/${OWNER}/NUSA/rulesets?includes_parents=true&per_page=100`, [{ id: 7, target: "branch", enforcement: "active" }]],
    [`GET /repos/${OWNER}/NUSA/rulesets/7`, {
      id: 7,
      target: "branch",
      enforcement: "active",
      conditions: { ref_name: { include: ["refs/heads/nusa-wip-lease-*"], exclude: [] } },
      rules: [{ type: "deletion" }, { type: "non_fast_forward" }],
    }],
    [`GET /repos/${OWNER}/NUSA/environments/nusa-wip-lease-state`, {
      protection_rules: [{ type: "required_reviewers", prevent_self_review: true, reviewers: [{ type: "User", reviewer: { login: "second-maintainer" } }] }],
      deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
      can_admins_bypass: false,
    }],
    [`GET /repos/${OWNER}/NUSA/environments/nusa-wip-lease-state/secrets`, {
      secrets: [{ name: "NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY" }],
    }],
    [`GET /repos/${OWNER}/NUSA/contents/.github/workflows/github-wip-lease.yml?ref=main`, { type: "file" }],
    [`GET /repos/${OWNER}/NUSA/actions/variables?per_page=100`, {
      total_count: 2, variables: [{ name: "NUSA_GITHUB_WIP_LEASE_ENABLED" }, { name: "NUSA_GITHUB_WIP_LEASE_PREFLIGHT" }],
    }],
  ]);
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) routes.delete(key);
    else routes.set(key, value);
  }
  return routes;
}

function preflightFetch(routes, calls = []) {
  return async (url, init) => {
    const parsed = new URL(url);
    const key = `${init.method} ${parsed.pathname}${parsed.search}`;
    calls.push(key);
    const value = routes.get(key);
    return new Response(JSON.stringify(value ?? {}), { status: value === undefined ? 404 : 200, headers: { date: DATE } });
  };
}

test("ref matching understands exact, wildcard, all, default, and exclude conditions", () => {
  assert.equal(refMatches(`refs/heads/${STATE_BRANCH}`, { ref_name: { include: [`refs/heads/${STATE_BRANCH}`] } }), true);
  assert.equal(refMatches(`refs/heads/${STATE_BRANCH}`, { ref_name: { include: ["refs/heads/nusa-wip-lease-*"] } }), true);
  assert.equal(refMatches("refs/heads/other", { ref_name: { include: ["refs/heads/nusa-wip-lease-*"] } }), false);
  assert.equal(refMatches("refs/heads/main", { ref_name: { include: ["~DEFAULT_BRANCH"] } }), true);
  assert.equal(refMatches("refs/heads/main", { ref_name: { include: ["~ALL"], exclude: ["refs/heads/main"] } }), false);
});

test("a ruleset is ignored unless it is active and targets branches", () => {
  const rules = [{ type: "deletion" }, { type: "non_fast_forward" }];
  const conditions = { ref_name: { include: ["refs/heads/nusa-wip-lease-*"] } };
  assert.deepEqual(ruleTypesFor({ target: "branch", enforcement: "active", conditions, rules }, `refs/heads/${STATE_BRANCH}`), ["deletion", "non_fast_forward"]);
  assert.deepEqual(ruleTypesFor({ target: "branch", enforcement: "evaluate", conditions, rules }, `refs/heads/${STATE_BRANCH}`), []);
  assert.deepEqual(ruleTypesFor({ target: "tag", enforcement: "active", conditions, rules }, `refs/heads/${STATE_BRANCH}`), []);
});

test("preflight passes only when protections, environment, secret, variables, workflow, and refs all agree", async () => {
  const calls = [];
  const result = await runPreflight({ token: fakeAuthValue, fetchImpl: preflightFetch(preflightRoutes(), calls) });
  assert.equal(result.status, "PASS");
  assert.equal(result.checks.every((check) => check.status === "PASS"), true);
  assert.ok(result.checks.some((check) => check.id === `ruleset:refs/heads/${STATE_BRANCH}`));
  assert.ok(result.checks.some((check) => check.id === `ruleset:refs/heads/${BOOTSTRAP_MARKER_BRANCH}`));
  assert.ok(calls.every((call) => call.startsWith("GET ")));
});

test("preflight fails when the state ref is not protected against deletion and force updates", async () => {
  const routes = preflightRoutes({
    [`GET /repos/${OWNER}/NUSA/rulesets/7`]: {
      id: 7,
      target: "branch",
      enforcement: "active",
      conditions: { ref_name: { include: ["refs/heads/nusa-wip-lease-*"] } },
      rules: [{ type: "deletion" }],
    },
  });
  const result = await runPreflight({ token: fakeAuthValue, fetchImpl: preflightFetch(routes) });
  assert.equal(result.status, "FAIL");
  assert.equal(result.checks.find((check) => check.id === `ruleset:refs/heads/${STATE_BRANCH}`).status, "FAIL");
});

test("preflight fails without a protected environment, secret, or main-only deployment policy", async () => {
  const unprotected = preflightRoutes({
    [`GET /repos/${OWNER}/NUSA/environments/nusa-wip-lease-state`]: {
      protection_rules: [],
      deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
    },
    [`GET /repos/${OWNER}/NUSA/environments/nusa-wip-lease-state/secrets`]: { secrets: [] },
  });
  const result = await runPreflight({ token: fakeAuthValue, fetchImpl: preflightFetch(unprotected) });
  assert.equal(result.status, "FAIL");
  assert.equal(result.checks.find((check) => check.id === "environment:nusa-wip-lease-state").status, "FAIL");
  assert.equal(result.checks.find((check) => check.id === "environment-secret").status, "FAIL");

  const wrongBranch = preflightRoutes({
    [`GET /repos/${OWNER}/NUSA/environments/nusa-wip-lease-state`]: {
      protection_rules: [{ type: "required_reviewers", prevent_self_review: true, reviewers: [{ type: "User", reviewer: { login: "second-maintainer" } }] }],
      deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
      can_admins_bypass: false,
    },
    [`GET /repos/${OWNER}/NUSA/environments/nusa-wip-lease-state/deployment-branch-policies`]: {
      branch_policies: [{ name: "release" }],
    },
  });
  const branchResult = await runPreflight({ token: fakeAuthValue, fetchImpl: preflightFetch(wrongBranch) });
  assert.equal(branchResult.status, "FAIL");
  assert.equal(branchResult.checks.find((check) => check.id === "environment-branch-policy:nusa-wip-lease-state").status, "FAIL");
});

test("preflight fails when administrators can bypass environment protection", async () => {
  const routes = preflightRoutes({
    [`GET /repos/${OWNER}/NUSA/environments/nusa-wip-lease-state`]: {
      protection_rules: [{ type: "required_reviewers", prevent_self_review: true, reviewers: [{ type: "User", reviewer: { login: "second-maintainer" } }] }],
      deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
      can_admins_bypass: true,
    },
  });
  const result = await runPreflight({ token: fakeAuthValue, fetchImpl: preflightFetch(routes) });
  assert.equal(result.status, "FAIL");
  assert.equal(result.checks.find((check) => check.id === "environment-admin-bypass:nusa-wip-lease-state").status, "FAIL");
});

test("preflight accepts a custom deployment policy that allows only main", async () => {
  const routes = preflightRoutes({
    [`GET /repos/${OWNER}/NUSA/environments/nusa-wip-lease-state`]: {
      protection_rules: [{ type: "required_reviewers", prevent_self_review: true, reviewers: [{ type: "User", reviewer: { login: "second-maintainer" } }] }],
      deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
      can_admins_bypass: false,
    },
    [`GET /repos/${OWNER}/NUSA/environments/nusa-wip-lease-state/deployment-branch-policies`]: {
      total_count: 1, branch_policies: [{ name: "main", type: "branch" }],
    },
  });
  const result = await runPreflight({ token: fakeAuthValue, fetchImpl: preflightFetch(routes) });
  assert.equal(result.status, "PASS");
});

test("preflight fails on one-sided refs or a leftover bootstrap variable", async () => {
  const routes = preflightRoutes({
    [STATE_REF]: { ref: `refs/heads/${STATE_BRANCH}`, object: { sha: "a".repeat(40) } },
    [`GET /repos/${OWNER}/NUSA/actions/variables?per_page=100`]: {
      total_count: 3, variables: [
        { name: "NUSA_GITHUB_WIP_LEASE_ENABLED" },
        { name: "NUSA_GITHUB_WIP_LEASE_PREFLIGHT" },
        { name: "NUSA_GITHUB_WIP_LEASE_BOOTSTRAP" },
      ],
    },
  });
  const result = await runPreflight({ token: fakeAuthValue, fetchImpl: preflightFetch(routes) });
  assert.equal(result.status, "FAIL");
  assert.equal(result.checks.find((check) => check.id === "state-ref-pair").status, "FAIL");
  assert.equal(result.checks.find((check) => check.id === "bootstrap-variable-absent").status, "FAIL");
});

test("preflight fails when the workflow is absent from main or the state ref pair is reversed", async () => {
  const routes = preflightRoutes({
    [`GET /repos/${OWNER}/NUSA/contents/.github/workflows/github-wip-lease.yml?ref=main`]: undefined,
    [MARKER_REF]: { ref: `refs/heads/${BOOTSTRAP_MARKER_BRANCH}`, object: { sha: "b".repeat(40) } },
  });
  const result = await runPreflight({ token: fakeAuthValue, fetchImpl: preflightFetch(routes) });
  assert.equal(result.status, "FAIL");
  assert.equal(result.checks.find((check) => check.id === "workflow-on-main").status, "FAIL");
  assert.equal(result.checks.find((check) => check.id === "state-ref-pair").status, "FAIL");
});

test("preflight refuses a non-allowlisted repository or missing token", async () => {
  await assert.rejects(runPreflight({ token: "short", fetchImpl: preflightFetch(preflightRoutes()) }), /GITHUB_TOKEN_MISSING/);
  await assert.rejects(runPreflight({ token: fakeAuthValue, repository: "other/NUSA", fetchImpl: preflightFetch(preflightRoutes()) }), /REPOSITORY_NOT_ALLOWED/);
});

for (const [label, change] of [
  ["self approval", rule => { rule.prevent_self_review = false; }],
  ["missing self-review setting", rule => { delete rule.prevent_self_review; }],
  ["empty reviewers", rule => { rule.reviewers = []; }],
  ["only the triggering owner", rule => { rule.reviewers[0].reviewer.login = OWNER.toUpperCase(); }],
  ["all protected branches", (_, env) => { env.deployment_branch_policy = { protected_branches: true, custom_branch_policies: false }; }],
  ["additional branch", (_, env, list) => { list.branch_policies.push({ type: "branch", name: "other" }); list.total_count++; }],
  ["main tag", (_, env, list) => { list.branch_policies[0].type = "tag"; }],
  ["incomplete page", (_, env, list) => { list.total_count++; }],
]) {
  test("preflight rejects " + label, async () => {
    const routes = preflightRoutes();
    const key = `GET /repos/${OWNER}/NUSA/environments/nusa-wip-lease-state`;
    const env = routes.get(key);
    change(env.protection_rules[0], env, routes.get(key + "/deployment-branch-policies"));
    const result = await runPreflight({ token: fakeAuthValue, fetchImpl: preflightFetch(routes) });
    assert.equal(result.status, "FAIL");
  });
}

test("preflight fails closed when ref reads are unavailable or malformed", async () => {
  const normalFetch = preflightFetch(preflightRoutes());
  const unavailable = async (url, init) => {
    const parsed = new URL(url);
    const key = `${init.method} ${parsed.pathname}${parsed.search}`;
    if (key === STATE_REF || key === MARKER_REF) {
      return new Response("{}", { status: 500, headers: { date: DATE } });
    }
    return normalFetch(url, init);
  };
  const unavailableResult = await runPreflight({ token: fakeAuthValue, fetchImpl: unavailable });
  assert.equal(unavailableResult.status, "FAIL");
  assert.equal(unavailableResult.checks.find((check) => check.id === "state-ref-pair").status, "FAIL");

  const malformedRef = async (url, init) => {
    const parsed = new URL(url);
    const key = `${init.method} ${parsed.pathname}${parsed.search}`;
    if (key === STATE_REF) {
      return new Response(JSON.stringify({ ref: "refs/heads/unexpected", object: { sha: "a".repeat(40) } }), {
        status: 200, headers: { date: DATE },
      });
    }
    return normalFetch(url, init);
  };
  const malformedResult = await runPreflight({ token: fakeAuthValue, fetchImpl: malformedRef });
  assert.equal(malformedResult.status, "FAIL");
  assert.equal(malformedResult.checks.find((check) => check.id === "state-ref-pair").status, "FAIL");
});

test("rejects an environment override before any request", async () => {
  const calls = [];
  await assert.rejects(runPreflight({ token: fakeAuthValue, environment: "other",
    fetchImpl: preflightFetch(preflightRoutes(), calls) }), /ENVIRONMENT_NOT_ALLOWED/);
  assert.equal(calls.length, 0);
});

test("a truncated repository variable list cannot prove bootstrap absence", async () => {
  const routes = preflightRoutes();
  routes.set(`GET /repos/${OWNER}/NUSA/actions/variables?per_page=100`, {
    total_count: 101, variables: Array.from({ length: 100 }, (_, i) => ({ name: "VAR_" + i })),
  });
  const result = await runPreflight({ token: fakeAuthValue, fetchImpl: preflightFetch(routes) });
  assert.equal(result.status, "FAIL");
  for (const [name, status] of [["NUSA_GITHUB_WIP_LEASE_BOOTSTRAP", "FAIL"], ["OTHER", "PASS"]]) {
    routes.set(`GET /repos/${OWNER}/NUSA/actions/variables?per_page=100&page=2`, {
      total_count: 101, variables: [{ name }],
    });
    const next = await runPreflight({ token: fakeAuthValue, fetchImpl: preflightFetch(routes) });
    assert.equal(next.status, status);
  }
});

test("two 503 responses cannot establish first bootstrap", async () => {
  const normal = preflightFetch(preflightRoutes());
  const fetchImpl = (url, init) => new URL(url).pathname.includes("/git/ref/")
    ? new Response("{}", { status: 503 }) : normal(url, init);
  const result = await runPreflight({ token: fakeAuthValue, fetchImpl });
  assert.equal(result.checks.find(check => check.id === "state-ref-pair").status, "FAIL");
});
