const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

test("the authenticated Lab route is wired to the existing E5 source and excluded from anonymous reads", () => {
  const server = read("apps/cloud/src/server.ts");
  const anonymous = read("apps/cloud/src/observation/anonymousObservationScope.ts");
  const runtime = read("apps/cloud/src/runtime.ts");
  assert.match(server, /\/api\/alpha-lab\/status.*handleAlphaLabStatusHttp\(dashboardRequest/);
  assert.match(runtime, /loadAlphaLabStatus:\s*loadAlphaLabStatusFromRepository/);
  assert.doesNotMatch(anonymous, /\/api\/alpha-lab\/status/);
});

test("the Lab screen consumes and renders only the status and next-look projection", () => {
  const app = read("apps/mobile/App.tsx");
  const view = read("apps/mobile/src/learningView.tsx");
  const panel = read("apps/mobile/src/alphaLabStatusPanel.tsx");
  assert.match(app, /alphaLabBaseUrl=\{getConfiguredPaperEndpoint\(\) \?\? ""\}/);
  assert.match(app, /alphaLabCredentialProvider=\{credentialSession\.credentialProvider\}/);
  assert.match(view, /<AlphaLabStatusPanel result=\{alphaLabStatus\}/);
  assert.match(panel, /hypothesis\.nextLookDate/);
  assert.match(panel, /hypothesis\.state/);
  assert.match(panel, /hypothesis\.lastVerdictCode/);
  assert.doesNotMatch(panel, /hypothesis\.(?:returns|price|alpha|evidenceSha256|orders)/);
  assert.match(panel, /alpha-lab-status-refresh/);
});
