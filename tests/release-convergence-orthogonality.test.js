const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');

test('#1883 already-merged recovery cannot post-facto manufacture Release provenance', () => {
  const workflow = read('.github/workflows/autopilot-already-merged-audit-convergence.yml');
  assert.match(workflow, /RELEASE_PROVENANCE_MISSING/);
  assert.match(workflow, /CONVERGED existing exact-head dedicated Release authorization/);
  assert.match(workflow, /commits\/\$EXPECTED_HEAD\/statuses\?per_page=100/);
  assert.doesNotMatch(workflow, /--method POST.*statuses/);
  assert.doesNotMatch(workflow, /create-github-app-token/);
  assert.doesNotMatch(workflow, /Already-merged deterministic Audit provenance PASS/);
  assert.doesNotMatch(workflow, /workflows\/wo-0059-actual-paper-runtime\.yml\/dispatches/);
  assert.doesNotMatch(workflow, /autopilot-cloudflare-promote\.yml\/dispatches/);
  assert.doesNotMatch(workflow, /android-stable-release-trigger\.yml\/dispatches/);
  assert.doesNotMatch(workflow, /windows-desktop-stable-release\.yml\/dispatches/);
});

test('deployment receipt attests runtime convergence but never Release completion', () => {
  const workflow = read('.github/workflows/deployment-convergence-receipt.yml');
  assert.match(workflow, /CONVERGENCE_STATUS=CONVERGENCE_INCOMPLETE/);
  assert.match(workflow, /CONVERGENCE_STATUS=CONVERGED/);
  assert.match(workflow, /RELEASE_STATUS=RELEASE_PROVENANCE_UNKNOWN/);
  assert.doesNotMatch(workflow, /RELEASE_STATUS=RELEASE_COMPLETE/);
  assert.doesNotMatch(workflow, /STATUS=PASS/);
});

test('deployment receipt resolves the renamed PAPER host release run by exact name, SHA and success', () => {
  const workflow = read('.github/workflows/deployment-convergence-receipt.yml');
  const match = workflow.match(/^ {10}success_run_id\(\) \{\n[\s\S]*?^ {10}\}/m);
  assert.ok(match, 'the receipt success_run_id lookup is present');
  assert.match(workflow, /success_run_id "PAPER Host Release"/);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nusa-paper-host-receipt-'));
  const sha = 'a'.repeat(40);
  try {
    fs.writeFileSync(path.join(directory, 'runs.json'), JSON.stringify({ workflow_runs: [
      { id: 701, name: 'PAPER Host Release', head_sha: sha, status: 'completed', conclusion: 'success', created_at: '2026-12-12T10:00:00Z' },
      { id: 702, name: 'PAPER Host Release', head_sha: 'b'.repeat(40), status: 'completed', conclusion: 'success', created_at: '2026-12-12T12:00:00Z' },
      { id: 703, name: 'Oracle PAPER Release', head_sha: sha, status: 'completed', conclusion: 'success', created_at: '2026-12-12T13:00:00Z' },
      { id: 704, name: 'PAPER Host Release', head_sha: sha, status: 'completed', conclusion: 'failure', created_at: '2026-12-12T14:00:00Z' },
      { id: 705, name: 'PAPER Host Release', head_sha: sha, status: 'in_progress', conclusion: null, created_at: '2026-12-12T15:00:00Z' },
      { id: 706, name: 'PAPER Host Release', head_sha: sha, status: 'completed', conclusion: 'success', created_at: '2026-12-12T11:00:00Z' },
    ] }));
    const script = `${match[0].replace(/^ {10}/gm, '')}\nsuccess_run_id "PAPER Host Release"`;
    const result = spawnSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: { ...process.env, RUNNER_TEMP: directory, EXPECTED_SHA: sha },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), '706');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  assert.match(workflow, /oracle_paper_release: \{ pass: \$paper_host_ok, run_id: \$paper_host_run_id \}/, 'schema v2 receipt field remains compatible');
});

test('deployment watchdog stays a runtime repair loop and cannot assert Release authority', () => {
  const workflow = read('.github/workflows/deployment-convergence-watchdog.yml');
  assert.match(workflow, /Deployment Convergence Receipt/);
  assert.doesNotMatch(workflow, /RELEASE_COMPLETE/);
  assert.doesNotMatch(workflow, /nusa\/release-authorized/);
  assert.doesNotMatch(workflow, /DETERMINISTIC_AUDIT_PASS/);
  assert.doesNotMatch(workflow, /PAPER Host Release|Oracle PAPER Release|paper-host-release\.yml/, 'watchdog must not dispatch the host-mutation workflow');
  assert.match(workflow, /PAPER host release is intentionally not dispatched here/);
});


test('RELEASE_COMPLETE has one production classifier and outer workflow success cannot mint it elsewhere', () => {
  const productionRoots = ['apps/autopilot/src', '.github/workflows'];
  const offenders = [];
  const walk = (relative) => {
    const absolute = path.join(root, relative);
    for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
      const child = path.join(relative, entry.name);
      if (entry.isDirectory()) walk(child);
      else if (/\.(?:ts|ya?ml)$/i.test(entry.name) && !/\.test\.ts$/i.test(entry.name)) {
        const text = read(child);
        const normalizedChild = child.split(path.sep).join('/');
        const canMint = /(?:return\s+[\"']RELEASE_COMPLETE[\"']|RELEASE_STATUS\s*=\s*RELEASE_COMPLETE|release_status\s*:\s*[\"']?RELEASE_COMPLETE)/.test(text);
        if (canMint && normalizedChild !== 'apps/autopilot/src/releaseCompletion.ts') offenders.push(normalizedChild);
      }
    }
  };
  productionRoots.forEach(walk);
  assert.deepEqual(offenders, []);
  const evaluator = read('apps/autopilot/src/releaseCompletion.ts');
  assert.match(evaluator, /TrustedReleaseAuthorityPolicy/);
  assert.doesNotMatch(evaluator, /authorization\.expectedAppId/);
});
