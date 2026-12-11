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

test("authorization is exact-head, exact-base, fail-closed, and admitted through the merge queue", () => {
  const firstReverify = position("pre-authorization recheck", "- name: Re-verify expected head and audited base");
  const appToken = position("dedicated App token", "- name: Mint dedicated release authority token");
  const authorize = position("authorization publisher", "- name: Publish exact-head release authorization");
  const publishEnd = workflow.indexOf("\n      - name: Re-verify authorization is still current before merge", authorize);
  const publishBlock = workflow.slice(authorize, publishEnd);
  const reverifyBlock = workflow.slice(publishEnd, workflow.indexOf("\n      - name: Wait for protected-branch authorization propagation", publishEnd));
  const propagationBlock = workflow.slice(
    workflow.indexOf("\n      - name: Wait for protected-branch authorization propagation", publishEnd),
    workflow.indexOf("\n      - name: Preflight merge-queue admission", publishEnd),
  );
  const queuePreflight = position("merge-queue preflight", "- name: Preflight merge-queue admission");
  const enqueue = position("exact-head queue admission", "- name: Enqueue audited PR into GitHub merge queue");
  const waitForMerge = position("bounded merge-queue result", "- name: Wait for exact audited merge-queue result");
  const revoke = position("failed queue revocation", "- name: Revoke authorization unless exact-head merge is verified");
  const enqueueBlock = workflow.slice(enqueue, waitForMerge);
  const mergeBlock = workflow.slice(waitForMerge, revoke);
  const statusTarget = publishBlock.indexOf('statuses/$EXPECTED_HEAD');
  const secondReverify = position("post-authorization recheck", "- name: Re-verify authorization is still current before merge");

  assert.ok(firstReverify < appToken && appToken < authorize && statusTarget >= 0,
    "authorization must follow release head/base validation and dedicated App token minting");
  assert.ok(statusTarget < secondReverify && secondReverify < queuePreflight && queuePreflight < enqueue && enqueue < waitForMerge && waitForMerge < revoke,
    "authorization must be rechecked before queue admission and revoked if the exact queue merge is not verified");
  assert.ok(position("first authoritative gate", "- name: Enforce authoritative release-control gate 1 from audited base") < authorize);
  assert.ok(position("second authoritative gate", "- name: Enforce authoritative release-control gate 2 from audited base before merge") < authorize);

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
  for (const [name, block] of [["pre-merge recheck", reverifyBlock], ["propagation wait", propagationBlock], ["queue admission", enqueueBlock]]) {
    assert.match(block, /AUTH_STATUS_ID:\s*\$\{\{ steps\.authorize\.outputs\.authorization_status_id \}\}/,
      `${name} must receive this run's published status id`);
    assert.match(block, /sort_by\(\.id\) \| last/,
      `${name} must require this run's authorization to remain latest for the context`);
    assert.match(block, /\.id == \$id and \.state == "success" and \.context == \$context and \.target_url == \$target and \.url == \$status_url and \.creator\.login == \$creator/,
      `${name} must bind the current status id, context, target URL, status URL, and creator`);
  }
  assert.match(enqueueBlock, /enqueuePullRequest\(input:\{pullRequestId:\$pullRequestId,expectedHeadOid:\$expectedHeadOid\}\)/,
    "the queue mutation must compare-and-enqueue the exact audited PR head");
  assert.match(mergeBlock, /for poll in \$\(seq 1 60\)/,
    "the queue result wait is bounded");
  assert.doesNotMatch(workflow, /pulls\/\$PR_NUMBER\/merge/,
    "the canonical workflow must not bypass merge-group checks with a direct merge API call");
  const groupJob = workflow.slice(workflow.indexOf("\n  merge_group_authorization:"));
  assert.ok(groupJob.indexOf("Enforce authoritative merge-group gate 2") < groupJob.indexOf("Publish exact merge-group status after gates"));
  assert.ok(groupJob.indexOf("Revalidate exact merge-group binding after gates") < groupJob.indexOf("Publish exact merge-group status after gates"));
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
