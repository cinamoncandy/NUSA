const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const workflowsDir = path.join(__dirname, '..', '.github', 'workflows');
const canonicalName = 'autopilot-deterministic-audit-release.yml';
const realCreateStatusFixture = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures', 'github-create-commit-status-response.json'),
  'utf8',
));

function workflowFiles() {
  return fs.readdirSync(workflowsDir)
    .filter((name) => /\.ya?ml$/i.test(name))
    .map((name) => ({ name, text: fs.readFileSync(path.join(workflowsDir, name), 'utf8').replace(/\r\n/g, '\n') }));
}

function canonicalReleaseJob() {
  const canonical = fs.readFileSync(path.join(workflowsDir, canonicalName), 'utf8').replace(/\r\n/g, '\n');
  const release = canonical.match(/\n  release:\n[\s\S]*?(?=\n  [A-Za-z0-9_-]+:\n|$)/)?.[0] || '';
  assert.notEqual(release, '', 'missing canonical release job');
  return release;
}

function releaseJobPermissions(release) {
  const permissions = release.match(/\n    permissions:\n((?:      [^\n]+\n)+)/)?.[1] || '';
  assert.notEqual(permissions, '', 'missing explicit job-level permissions');
  return permissions;
}

function simulatePostSuccessThenFailure({ verificationPass, mergePass }) {
  let published = false;
  let merged = false;
  let latestAuthorizationState = 'none';

  latestAuthorizationState = 'success';
  published = true;

  if (!verificationPass) {
    if (published && !merged) latestAuthorizationState = 'failure';
    return { published, merged, latestAuthorizationState };
  }

  if (mergePass) merged = true;
  if (published && !merged) latestAuthorizationState = 'failure';
  return { published, merged, latestAuthorizationState };
}

test('no workflow calls the direct PR merge API', () => {
  const mergeMutation = /pulls\/[^\s"']+\/merge/;
  const offenders = workflowFiles()
    .filter(({ text }) => mergeMutation.test(text))
    .map(({ name }) => name);
  assert.deepEqual(offenders, []);
});

test('canonical queue admission is bound to the dedicated Release App token without contents write', () => {
  const canonical = fs.readFileSync(path.join(workflowsDir, canonicalName), 'utf8');
  assert.match(canonical, /environment:\s*nusa-release-authority/);
  assert.match(canonical, /app-id:\s*\$\{\{ secrets\.NUSA_RELEASE_AUTH_APP_ID \}\}/);
  assert.match(canonical, /private-key:\s*\$\{\{ secrets\.NUSA_RELEASE_AUTH_APP_PRIVATE_KEY \}\}/);

  const enqueueStep = canonical.match(/- name: Enqueue audited PR into GitHub merge queue[\s\S]*?(?=\r?\n\s{6}- name:|$)/)?.[0] || '';
  assert.notEqual(enqueueStep, '');
  assert.match(enqueueStep, /GH_TOKEN:\s*\$\{\{ steps\.release_authority_token\.outputs\.token \}\}/);
  assert.doesNotMatch(enqueueStep, /GH_TOKEN:\s*\$\{\{ github\.token \}\}/);
  assert.match(enqueueStep, /enqueuePullRequest/);
  assert.match(enqueueStep, /expectedHeadOid/);
  assert.match(canonical, /permission-pull-requests:\s*write/);
  assert.doesNotMatch(canonical, /permission-contents:\s*write/);
});

test('ordinary GITHUB_TOKEN has no Release merge or status mutation authority', () => {
  const release = canonicalReleaseJob();
  const permissions = releaseJobPermissions(release);
  assert.match(permissions, /^      actions: write$/m);
  assert.match(permissions, /^      contents: read$/m);
  assert.match(permissions, /^      issues: read$/m);
  assert.match(permissions, /^      pull-requests: read$/m);
  assert.doesNotMatch(permissions, /^      contents: write$/m);
  assert.doesNotMatch(permissions, /^      pull-requests: write$/m);
  assert.doesNotMatch(permissions, /^      statuses: write$/m);
});

test('execution consumer remains non-Release and keeps safety invariants', () => {
  const consumer = fs.readFileSync(path.join(workflowsDir, 'autopilot-execution-consumer.yml'), 'utf8');
  assert.doesNotMatch(consumer, /^\s{2}release:/m);
  assert.doesNotMatch(consumer, /^\s{2}release-recovery:/m);
  assert.doesNotMatch(consumer, /pulls\/[^\s"']+\/merge/);
  assert.match(consumer, /live_authority !== 'NONE'/);
  assert.match(consumer, /production_mutation_allowed !== false/);
  assert.match(consumer, /ai_authority !== 'ZERO_AUTHORITY'/);
});

test('canonical Release preserves P0 #903 serialization before authority mint', () => {
  const release = canonicalReleaseJob();
  const serialization = release.indexOf('- name: Enforce canonical P0 Release serialization');
  const mint = release.indexOf('- name: Mint dedicated release authority token');
  assert.notEqual(serialization, -1, 'missing canonical P0 serialization');
  assert.notEqual(mint, -1, 'missing dedicated App token mint');
  assert.ok(serialization < mint, 'P0 serialization must precede Release authority mint');
  assert.match(release, /issues\?state=open&per_page=100/);
  assert.match(release, /Refs\\s\+#903/);
  assert.match(release, /Release serialized behind canonical P0 #903 repair/);
});

test('real GitHub Create Commit Status response is verified without nonexistent sha or commit_url fields', () => {
  assert.equal(realCreateStatusFixture.state, 'success');
  assert.equal(realCreateStatusFixture.context, 'nusa/release-authorized');
  assert.equal(realCreateStatusFixture.target_url, 'https://github.com/cinamoncandy/NUSA/actions/runs/34813290255');
  assert.equal(realCreateStatusFixture.url,
    'https://api.github.com/repos/cinamoncandy/NUSA/statuses/4f2a0402b1ba96b0dfaac0554f0d03c566e1e4f6');
  assert.equal(realCreateStatusFixture.creator.login, 'nusa-release-authority[bot]');
  assert.equal(typeof realCreateStatusFixture.id, 'number');
  assert.equal(Object.hasOwn(realCreateStatusFixture, 'sha'), false);
  assert.equal(Object.hasOwn(realCreateStatusFixture, 'commit_url'), false);

  const release = canonicalReleaseJob();
  assert.match(release, /commits\/\$EXPECTED_HEAD\/statuses/,
    'exact SHA must be established by the SHA-bound status-list endpoint');
  assert.match(release, /select\(\.id == \$status_id\)/,
    'the SHA-bound re-read must select the exact POST-returned status id');
  assert.doesNotMatch(release, /\.sha == \$head|\.commit_url/);
});

test('an attempted authorization is revoked unless the exact audited-head queue merge is verified', () => {
  const release = canonicalReleaseJob();
  const authorize = release.indexOf('- name: Publish exact-head release authorization');
  const attempted = release.indexOf("echo 'authorization_attempted=true' >> \"$GITHUB_OUTPUT\"");
  const statusPost = release.indexOf('status="$(GH_TOKEN="$AUTH_GH_TOKEN" gh api --method POST', authorize);
  const selfVerify = release.indexOf('status_id="$(jq -r', statusPost);
  const merge = release.indexOf('- name: Wait for exact audited merge-queue result');
  const revoke = release.indexOf('- name: Revoke authorization unless exact-head merge is verified');

  assert.ok(authorize >= 0 && attempted > authorize && statusPost > attempted && selfVerify > statusPost && merge > selfVerify && revoke > merge);
  assert.match(release, /if:\s*\$\{\{ always\(\) && steps\.authorize\.outputs\.authorization_attempted == 'true' && steps\.merge\.outputs\.merged_main == '' \}\}/);
  const revokeStep = release.slice(revoke);
  assert.match(revokeStep, /statuses\/\$EXPECTED_HEAD/);
  assert.match(revokeStep, /-f state=failure/);
  assert.match(revokeStep, /AUTH_GH_TOKEN:\s*\$\{\{ steps\.release_status_token\.outputs\.token \}\}/);

  const outcome = simulatePostSuccessThenFailure({ verificationPass: false, mergePass: false });
  assert.deepEqual(outcome, {
    published: true,
    merged: false,
    latestAuthorizationState: 'failure',
  });
});

test('authorization, queue proof, and invalidation remain fail-closed and ordered', () => {
  const release = canonicalReleaseJob();
  const statusToken = release.indexOf('- name: Mint status-only token to invalidate prior same-head authorization');
  const invalidatePrior = release.indexOf('- name: Revoke any prior same-head release authorization before gates');
  const gate1 = release.indexOf('- name: Enforce authoritative release-control gate 1 from audited base');
  const worker2 = release.indexOf('- name: Read reversed Worker release-control shadow 2');
  const gate2 = release.indexOf('- name: Enforce authoritative release-control gate 2 from audited base before merge');
  const mint = release.indexOf('- name: Mint dedicated release authority token');
  const authorize = release.indexOf('- name: Publish exact-head release authorization');
  const reverify = release.indexOf('- name: Re-verify authorization is still current before merge');
  const enqueue = release.indexOf('- name: Enqueue audited PR into GitHub merge queue');
  const merge = release.indexOf('- name: Wait for exact audited merge-queue result');
  const revoke = release.indexOf('- name: Revoke authorization unless exact-head merge is verified');
  assert.ok(statusToken >= 0 && invalidatePrior > statusToken && gate1 > invalidatePrior && worker2 > gate1 && gate2 > worker2 && mint > gate2 && authorize > mint && reverify > authorize && enqueue > reverify && merge > enqueue && revoke > merge);
  const statusTokenStep = release.slice(statusToken, invalidatePrior);
  assert.match(statusTokenStep, /permission-statuses:\s*write/);
  assert.doesNotMatch(statusTokenStep, /permission-(?:contents|pull-requests):\s*write/);
  assert.match(release, /AUTH_GH_TOKEN:\s*\$\{\{ steps\.release_authority_token\.outputs\.token \}\}/);
  assert.match(release, /statuses\/\$EXPECTED_HEAD/);
  assert.match(release, /expected_status_url="\$GITHUB_API_URL\/repos\/\$GITHUB_REPOSITORY\/statuses\/\$EXPECTED_HEAD"/);
  assert.match(release, /expected_target_url="\$GITHUB_SERVER_URL\/\$GITHUB_REPOSITORY\/actions\/runs\/\$GITHUB_RUN_ID"/);
  assert.match(release, /expected_creator='nusa-release-authority\[bot\]'/);
  assert.match(release, /commits\/\$EXPECTED_HEAD\/statuses/);
  assert.doesNotMatch(release, /\.sha == \$head|\.commit_url/,
    'exact-head proof must use the SHA-bound status endpoints and real GitHub status fields');
  assert.match(release, /\.target_url == \$target/);
  assert.match(release, /\.url == \$status_url/);
  assert.match(release, /\.creator\.login == \$creator/);
  assert.match(release, /context=\"\$AUTH_CONTEXT\"/);
  const attempted = release.indexOf("echo 'authorization_attempted=true' >> \"$GITHUB_OUTPUT\"");
  const selfVerify = release.indexOf('status_id="$(jq -r', authorize);
  assert.ok(attempted > authorize && attempted < selfVerify,
    'the revocation cleanup is armed before status publication and self-verification');
  assert.match(release, /if:\s*\$\{\{ always\(\) && steps\.authorize\.outputs\.authorization_attempted == 'true' && steps\.merge\.outputs\.merged_main == '' \}\}/);
  assert.match(release, /parent_count/);
  assert.match(release, /test "\$parent_base" = "\$AUDITED_BASE"/);
  assert.match(release, /test "\$parent_head" = "\$EXPECTED_HEAD"/);
  assert.match(release, /NUSA_RELEASE_MERGE_QUEUE_READY/);
  assert.match(release, /enqueuePullRequest/);
  assert.match(release, /expectedHeadOid/);
  assert.match(release, /timeout-minutes: 35/);
});
