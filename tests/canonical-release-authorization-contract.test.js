const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const workflowPath = join(process.cwd(), ".github", "workflows", "autopilot-deterministic-audit-release.yml");
const workflow = readFileSync(workflowPath, "utf8").replace(/\r\n/g, "\n");

function position(label, needle) {
  const index = workflow.indexOf(needle);
  assert.notEqual(index, -1, `${label} must remain in canonical release workflow`);
  return index;
}

test("release authorization uses a dedicated protected GitHub App boundary", () => {
  assert.match(workflow, /environment:\s+nusa-release-authority/);
  assert.match(workflow, /uses:\s+actions\/create-github-app-token@fee1f7d63c2ff003460e3d139729b119787bc349\s+# v2/);
  assert.match(workflow, /secrets\.NUSA_RELEASE_AUTH_APP_ID/);
  assert.match(workflow, /secrets\.NUSA_RELEASE_AUTH_APP_PRIVATE_KEY/);
  assert.match(workflow, /AUTH_CONTEXT:\s+nusa\/release-authorized/);
  const releasePermissions = workflow.match(/  release:\n[\s\S]*?    permissions:\n((?:      .*\n)+)/)?.[1] || "";
  assert.ok(releasePermissions, "release job permissions must remain explicit");
  assert.doesNotMatch(releasePermissions, /statuses:\s*write/,
    "generic GITHUB_TOKEN must not gain status-write authority");
  assert.match(workflow, /permission-statuses:\s*write/,
    "the dedicated status App token may write exact-head revocation statuses");
});

test("direct Release authorization is published only after every preflight and bound to one exact merge attempt", () => {
  const firstReverify = position("pre-authorization recheck", "- name: Re-verify expected head and audited base");
  const preflight = position("pre-status checks", "- name: Preflight exact PR, Auto-merge, blockers, and review threads before publishing success");
  const appToken = position("dedicated App token", "- name: Mint dedicated release authority token");
  const authorize = position("authorization publisher", "- name: Publish exact-head release authorization");
  const publishEnd = workflow.indexOf("\n      - name: Re-verify authorization is still current before merge", authorize);
  const publishBlock = workflow.slice(authorize, publishEnd);
  const reverifyBlock = workflow.slice(publishEnd, workflow.indexOf("\n      - name: Wait for protected-branch authorization propagation", publishEnd));
  const propagationBlock = workflow.slice(
    workflow.indexOf("\n      - name: Wait for protected-branch authorization propagation", publishEnd),
    workflow.indexOf("\n      - name: Canonical expected-head merge", publishEnd),
  );
  const mergeBlock = workflow.slice(
    workflow.indexOf("\n      - name: Canonical expected-head merge", publishEnd),
    workflow.indexOf("\n      - name: Revoke authorization unless exact-head merge is verified", publishEnd),
  );
  const statusTarget = publishBlock.indexOf('statuses/$EXPECTED_HEAD');
  const secondReverify = position("post-authorization recheck", "- name: Re-verify authorization is still current before merge");
  const merge = position("canonical exact-head merge", "- name: Canonical expected-head merge");
  const revoke = position("failed merge revocation", "- name: Revoke authorization unless exact-head merge is verified");

  assert.ok(firstReverify < preflight && preflight < appToken && appToken < authorize && statusTarget >= 0,
    "exact PR, Auto-merge, active blockers, and review threads must pass before status publication");
  assert.ok(statusTarget < secondReverify && secondReverify < merge && merge < revoke,
    "authorization must be rechecked before direct merge and revoked on merge-path failure");
  assert.ok(position("gate 1", "- name: Enforce authoritative release-control gate 1 from audited base") < preflight);
  assert.ok(position("gate 2", "- name: Enforce authoritative release-control gate 2 from audited base before merge") < preflight);

  const requiredBindings = [
    'test "$(jq -r \'.head.sha\' <<<"$pr")" = "$EXPECTED_HEAD"',
    'test "$(jq -r \'.base.ref\' <<<"$pr")" = "main"',
    'test "$(jq -r \'.base.sha\' <<<"$pr")" = "$AUDITED_BASE"',
    'test "$main" = "$AUDITED_BASE"'
  ];
  for (const binding of requiredBindings) {
    assert.ok(workflow.split(binding).length >= 3, `binding must be checked both before and after authorization: ${binding}`);
  }

  assert.match(workflow, /-f state=success/);
  assert.match(workflow, /always\(\).*steps\.authorize\.outputs\.authorization_attempted == 'true'.*steps\.merge\.outputs\.merged_main == ''/s);
  assert.match(workflow, /authorization_attempted=true/);
  assert.match(publishBlock, /authorization_attempted=true[\s\S]*gh api --method POST/);
  assert.match(publishBlock, /authorization_status_id=\$status_id/,
    "the successful status id must be exported only after its readback validation");
  assert.ok(publishBlock.indexOf("authorization_status_id=$status_id") > publishBlock.indexOf("<<<\"$observed_status\""),
    "the status id must not be exposed before exact-id readback succeeds");
  for (const [name, block] of [["pre-merge recheck", reverifyBlock], ["propagation wait", propagationBlock], ["merge step", mergeBlock]]) {
    assert.match(block, /AUTH_STATUS_ID:\s*\$\{\{ steps\.authorize\.outputs\.authorization_status_id \}\}/,
      `${name} must receive this run's published status id`);
    assert.match(block, /sort_by\(\.id\) \| last/,
      `${name} must require this run's authorization to remain latest for the context`);
    assert.match(block, /\.id == \$id and \.state == "success" and \.context == \$context and \.target_url == \$target and \.url == \$status_url and \.creator\.login == \$creator/,
      `${name} must bind the current status id, context, target URL, status URL, and creator`);
  }
  const mergeAttempts = mergeBlock.slice(mergeBlock.indexOf("for merge_attempt"), mergeBlock.indexOf("\n          done", mergeBlock.indexOf("for merge_attempt")));
  assert.ok(mergeAttempts.indexOf("assert_all_release_inputs") >= 0
    && mergeAttempts.indexOf("assert_all_release_inputs") < mergeAttempts.indexOf("pulls/$PR_NUMBER/merge"),
    "each merge attempt must recheck exact PR/base, HOLD, Auto-merge, P0 closure, reviews, and status immediately before the API call");
  const preflightBlock = workflow.slice(preflight, appToken);
  assert.match(preflightBlock, /allow_auto_merge/);
  assert.match(preflightBlock, /\.auto_merge == null/);
  assert.match(preflightBlock, /closingIssuesReferences\(first:100\)/);
  assert.match(preflightBlock, /reviewThreads\(first:100\)/);
  assert.match(workflow, /permission-pull-requests:\s*write/);
  assert.doesNotMatch(workflow, /permission-contents:\s*write/,
    "the App token can merge the exact PR but cannot write repository contents");
  assert.match(workflow, /group: deterministic-release-main[\s\S]*cancel-in-progress: false/);
  assert.match(workflow, /-f state=failure/);
});

test("canonical release keeps PAPER and zero-authority invariants", () => {
  assert.match(workflow, /p\.live_authority !== 'NONE'/);
  assert.match(workflow, /p\.production_mutation_allowed !== false/);
  assert.match(workflow, /p\.ai_authority !== 'ZERO_AUTHORITY'/);
  assert.match(workflow, /liveAuthority=NONE/);
  assert.match(workflow, /productionMutationAllowed=false/);
  assert.match(workflow, /aiAuthority=ZERO_AUTHORITY/);
});
