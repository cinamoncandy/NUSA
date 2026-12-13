const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const workflowPath = path.join(process.cwd(), '.github', 'workflows', 'windows-desktop-stable-release.yml');
const rawWorkflow = fs.readFileSync(workflowPath, 'utf8');
const normalizeLineEndings = (text) => text.replace(/\r\n?/g, '\n');
const workflowVariants = [
  { label: 'checkout line endings', source: rawWorkflow },
  { label: 'forced CRLF round-trip', source: rawWorkflow.replace(/\r?\n/g, '\r\n') }
];

function testBothLineEndings(name, assertWorkflow) {
  for (const variant of workflowVariants) {
    test(`${name} (${variant.label})`, () => assertWorkflowWithNormalizedLineEndings(variant.source, assertWorkflow));
  }
}

function assertWorkflowWithNormalizedLineEndings(source, assertWorkflow) {
  assertWorkflow(normalizeLineEndings(source));
}

test('file-backed comparison branch preserves jq input and removes its temporary file', (t) => {
  const jq = spawnSync('jq', ['--version'], { encoding: 'utf8' });
  if (jq.error?.code === 'ENOENT') return t.skip('jq is not available');
  const bash = spawnSync('bash', ['--version'], { encoding: 'utf8' });
  if (bash.error?.code === 'ENOENT') return t.skip('bash is not available');
  assert.ifError(bash.error);
  assert.ifError(jq.error);
  const workflow = normalizeLineEndings(rawWorkflow);
  const start = workflow.indexOf('# BEGIN TESTED FILE-BACKED COMPARE BLOCK');
  const end = workflow.indexOf('# END TESTED FILE-BACKED COMPARE BLOCK');
  assert.ok(start >= 0 && end > start, 'the workflow must retain the complete tested compare block');
  const blockStart = workflow.indexOf('\n', start) + 1;
  const block = workflow.slice(blockStart, end).trimEnd();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nusa-windows-compare-'));
  try {
    const compareInput = path.join(dir, 'compare.json');
    const pages = [{ status: 'ahead', ahead_by: 1, behind_by: 0, total_commits: 1,
      files: [{ filename: 'docs/readme.md', status: 'modified' }], commits: [{ message: 'x'.repeat(200000) }] }];
    fs.writeFileSync(compareInput, JSON.stringify(pages));
    const command = [
      'set -euo pipefail',
      'COMPARE_PAGES="$(cat "$COMPARE_PAGES_FILE")"',
      block,
      'printf \'%s\\n\' "$INPUT_JSON"',
      'printf \'__COMPARE_FILE__=%s\\n\' "$COMPARE_FILE"',
    ].join('\n');
    const result = spawnSync('bash', ['-c', command], { encoding: 'utf8', maxBuffer: 1024 * 1024,
      env: { ...process.env, SOURCE_SHA: 'a'.repeat(40), RELEASE_TARGET: 'b'.repeat(40), COMPARE_PAGES_FILE: compareInput } });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const marker = result.stdout.lastIndexOf('__COMPARE_FILE__=');
    assert.ok(marker >= 0, 'test harness captures the temporary file path before shell exit');
    const inputJson = result.stdout.slice(0, marker).trim();
    const compareFile = result.stdout.slice(marker + '__COMPARE_FILE__='.length).trim().split('\n')[0];
    assert.deepEqual(JSON.parse(inputJson).comparisonPages, pages, 'the file-backed jq input is format-equivalent');
    assert.ok(compareFile.length > 0);
    assert.equal(fs.existsSync(compareFile), false, 'the workflow EXIT trap removes the temporary file');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('multiline workflow assertions require the shared CRLF normalizer', () => {
  const crlfWorkflow = workflowVariants[1].source;
  const permissionsAssertion = (workflow) => assert.match(workflow, /^permissions:\n  contents: write/m);

  assert.match(crlfWorkflow, /\r\n/);
  assert.throws(() => permissionsAssertion(crlfWorkflow), (error) => error?.code === 'ERR_ASSERTION');
  assert.doesNotThrow(() => assertWorkflowWithNormalizedLineEndings(crlfWorkflow, permissionsAssertion));
});

test('workflow source assertions are independent of Windows and Unix line endings', () => {
  const crlfWorkflow = workflowVariants[1].source;
  assert.match(crlfWorkflow, /\r\n/);
  assert.equal(normalizeLineEndings(crlfWorkflow), normalizeLineEndings(rawWorkflow));
});

testBothLineEndings('Windows desktop stable release is exact-main and CI gated', (workflow) => {
  assert.ok(workflow.includes('workflow_run:'));
  assert.ok(workflow.includes('workflows: [CI]'));
  assert.ok(workflow.includes('branches: [main]'));
  assert.ok(workflow.includes('Resolve current-main Windows release candidate'));
  assert.ok(workflow.includes('needs: resolve'));
  assert.ok(workflow.includes('Skipping stale Windows workflow_run'));
  assert.ok(workflow.includes('Refusing stale Windows release'));
  assert.ok(workflow.includes('canonical CI run'));
  assert.ok(workflow.includes('SUPERSEDED: built $EXPECTED_SHA but current main is $CURRENT_MAIN; stale Windows publication is a non-terminal no-op.'));
});

testBothLineEndings('automatic path classification runs only after stale-run filtering and manual dispatch always publishes', (workflow) => {
  const staleIndex = workflow.indexOf('Skip stale workflow_run release candidate');
  const impactIndex = workflow.indexOf('Classify changed paths since the last stable Windows publish');
  const decisionIndex = workflow.indexOf('Resolve publish decision and write summary');
  assert.ok(staleIndex >= 0);
  assert.ok(impactIndex > staleIndex);
  assert.ok(decisionIndex > impactIndex);
  assert.match(workflow, /if: github\.event_name == 'workflow_run' && steps\.freshness\.outputs\.current == 'true'/);
  assert.match(workflow, /if: github\.event_name == 'workflow_run' && steps\.freshness\.outputs\.current == 'true' && steps\.impact_checkout\.outcome == 'success'/);
  assert.match(workflow, /if \[ "\$EVENT_NAME" = "workflow_dispatch" \]; then\s+APPLICABLE=true\s+REASON=manual_dispatch_always_publishes/);
  assert.match(workflow, /needs\.resolve\.outputs\.applicable == 'true'/);
  assert.match(workflow, /echo 'applicable=false' >> "\$GITHUB_OUTPUT"|echo 'current=false' >> "\$GITHUB_OUTPUT"/);
  assert.match(workflow, /Refusing stale Windows release/);
  assert.match(workflow, /Skipping stale Windows workflow_run/);
  assert.match(workflow, /source_sha:\n\s+description: "Exact source commit SHA to release/);
  assert.match(workflow, /SOURCE_SHA="\$\{DISPATCH_SHA:-\}"/);
  assert.match(workflow, /if \[ "\$SOURCE_SHA" != "\$CURRENT_MAIN" \]; then/);
  assert.match(workflow, /canonical CI run/);
  assert.doesNotMatch(workflow.slice(0, workflow.indexOf('permissions:')), /paths:/);
});

testBothLineEndings('a path-filter skip is a successful resolve decision with a visible reason', (workflow) => {
  assert.match(workflow, /non_app_paths_only_/);
  assert.match(workflow, /applicable: \$APPLICABLE/);
  assert.match(workflow, /reason: \$REASON/);
  assert.match(workflow, /\$GITHUB_STEP_SUMMARY/);
  assert.match(workflow, /if: always\(\)/);
});

testBothLineEndings('baseline and compare API failures select publish without changing workflow authority', (workflow) => {
  assert.match(workflow, /gh release view nusa-windows --json targetCommitish/);
  assert.match(workflow, /gh api --paginate --slurp "repos\/\$GITHUB_REPOSITORY\/compare\/\$RELEASE_TARGET\.\.\.\$SOURCE_SHA\?per_page=100"/);
  assert.match(workflow, /apiError:"release_target_unavailable"/);
  assert.match(workflow, /apiError:"compare_api_unavailable"/);
  assert.match(workflow, /if ! RELEASE_TARGET=/);
  assert.match(workflow, /elif ! COMPARE_PAGES=/);
  assert.match(workflow, /impact_source_unavailable_publish/);
  assert.match(workflow, /impact_decision_unavailable_publish/);
  assert.match(workflow, /^permissions:\n  contents: write/m);
  assert.match(workflow, /    permissions:\n      contents: read/m);
  assert.doesNotMatch(workflow, /contents: write[\s\S]{0,100}actions: write/);
});

testBothLineEndings('Windows desktop stable release packages the canonical Electron renderer', (workflow) => {
  assert.ok(workflow.includes('pnpm run preflight && pnpm run build'));
  assert.ok(workflow.includes("find dist -type f -name '*.map' -delete"));
  assert.ok(workflow.includes('node scripts/validate-package.js'));
  assert.ok(workflow.includes('pnpm exec electron-builder --win nsis'));
  assert.ok(workflow.includes('pnpm run package:validate'));
  assert.ok(workflow.includes('data-runtime-owner="canonical"'));
  assert.ok(workflow.includes('app-runtime.js'));
  assert.ok(workflow.includes("index-v2\\.html|simple-ui\\.js|simple-ui\\.css"));
});

testBothLineEndings('Windows desktop stable release prunes maps before pre-packaging validation', (workflow) => {
  const pruneIndex = workflow.indexOf("find dist -type f -name '*.map' -delete");
  const validateIndex = workflow.indexOf('node scripts/validate-package.js');
  const packageIndex = workflow.indexOf('pnpm exec electron-builder --win nsis');
  assert.ok(pruneIndex >= 0);
  assert.ok(validateIndex > pruneIndex);
  assert.ok(packageIndex > validateIndex);
});

testBothLineEndings('Windows desktop stable release publishes immutable provenance with safety invariants', (workflow) => {
  assert.ok(workflow.includes('NUSA-Windows-Setup.exe.sha256'));
  assert.ok(workflow.includes('NUSA-Windows.provenance.txt'));
  assert.ok(workflow.includes('renderer_index_sha256'));
  assert.ok(workflow.includes('live_authority=NONE'));
  assert.ok(workflow.includes('production_mutation_allowed=false'));
  assert.ok(workflow.includes('ai_authority=ZERO_AUTHORITY'));
  assert.ok(workflow.includes('auto_update=sha256_verified_silent_nsis'));
  assert.ok(workflow.includes('gh release upload nusa-windows'));
  assert.ok(workflow.includes('gh release create nusa-windows'));
});
