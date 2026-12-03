const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..", "apps", "mobile");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

test("product v5 keeps the four primary jobs literal and glanceable", () => {
  const contract = read("src/navigationContract.ts");
  assert.match(contract, /PRIMARY_DESTINATIONS = \["Home", "Paper", "Live", "Futures", "More"\]/);
  const app = read("App.tsx");
  assert.match(app, /<PrimaryNavigation/);
  assert.match(app, /activeTab === "Paper" \? <PaperShadowMonitorView/);
  assert.match(app, /activeTab === "Live" \? <LiveReadinessMonitorView/);
  const home = read("src/homeView.tsx");
  assert.match(home, /PAPER 자산/);
  assert.match(home, /총 손익/);
  assert.doesNotMatch(app, /Home: "HOME", Markets: "MARKETS", Paper: "PAPER", Portfolio: "PORTFOLIO"/);
});

test("product v5 uses flatter secondary sections and Android-sized actions", () => {
  const intelligence = read("src/intelligenceOs.tsx");
  assert.match(intelligence, /section: { borderTopWidth: StyleSheet.hairlineWidth, borderRadius: 0/);
  assert.match(intelligence, /sectionAction: { minHeight: 48/);
  assert.match(intelligence, /leadTitle: { fontSize: 28, lineHeight: 36, ...fieldFonts.displayLight/);
  assert.match(intelligence, /leadDetail: { maxWidth: 720, fontSize: readableFont\(11\)/, "secondary copy goes through the shared readability floor");
});

test("Cloud PAPER setup communicates server-verified owner device session without changing authority", () => {
  const settings = read("src/settingsView.tsx");
  const experience = read("src/ownerConnectionExperience.tsx");
  assert.match(settings, /<OwnerConnectionExperience/);
  assert.match(settings, /stage=\{ownerConnectionStage\}/);
  assert.match(settings, /onAuthenticateOwner=\{\(\) => \{ void requestPaperConnection\(\); \}\}/);
  assert.match(settings, /onRecoverWithPairing=\{\(\) => \{ void requestRecoveryPairing\(\); \}\}/);
  assert.match(experience, /PAPER 서버 확인/);
  assert.match(experience, /소유자 확인/);
  assert.match(experience, /이 휴대폰 등록/);
  assert.match(experience, /복구 연결/);
  assert.match(experience, /PAPER ONLY/);
  assert.match(experience, /LIVE AUTH SEPARATE/);
  assert.doesNotMatch(settings, /placeOrder|cancelOrder|withdraw/);
  const productionPaper = read("src/tradingView.tsx");
  assert.match(productionPaper, /<PaperLearningMonitorView/);
  assert.doesNotMatch(productionPaper, /<LegacyTradingView/);
  assert.doesNotMatch(productionPaper, /<NusaTextField|placeOrder\(|submitOrder\(/);
  assert.match(productionPaper, /PAPER ONLY · LIVE NONE · AI ZERO AUTHORITY/);
});

test("Android product UX acceptance bounds emulator startup and preserves diagnostic evidence", () => {
  const workflow = fs.readFileSync(
    path.join(__dirname, "..", ".github", "workflows", "android-product-ux-acceptance.yml"),
    "utf8",
  );
  assert.match(workflow, /export ANDROID_AVD_HOME="\$RUNNER_TEMP\/\.android\/avd"/);
  assert.match(workflow, /echo "ANDROID_AVD_HOME=\$ANDROID_AVD_HOME" >> "\$GITHUB_ENV"/);
  assert.doesNotMatch(workflow, /ANDROID_AVD_HOME: \$\{\{ runner\.temp/);
  assert.match(workflow, /mkdir -p "\$ANDROID_AVD_HOME"/);
  assert.match(workflow, /emulator" -list-avds \| grep -qx nusa_product_qa/);
  assert.match(workflow, /test -f "\$ANDROID_AVD_HOME\/nusa_product_qa\.ini"/);
  assert.match(workflow, /sudo chmod 666 \/dev\/kvm/);
  assert.match(workflow, /timeout 120 adb wait-for-device/);
  assert.match(workflow, /timeout 300 bash -c/);
  assert.match(workflow, /cat "\$RUNNER_TEMP\/emulator\.log" \|\| true/);
  assert.doesNotMatch(workflow, /^\s*adb wait-for-device\s*$/m);
  assert.match(workflow, /enter_personal\(\)/);
  assert.match(workflow, /"local-entry-submit"/);
  assert.match(workflow, /"now-screen"/);
  for (const marker of ["tab-Paper", "tab-Live", "tab-Home", "tab-More", "more-PaperEvidence", "learning-details", "more-Portfolio", "header-tools-menu", "header-settings", "utility-close"]) {
    assert.match(workflow, new RegExp(`(?:tap|tap_after_scroll) "${marker}"`));
  }
  for (const ambiguousLabel of ["MARKETS", "PAPER", "PORTFOLIO", "HOME", "도구", "설정", "설정 닫기"]) {
    assert.doesNotMatch(workflow, new RegExp(`tap "${ambiguousLabel}"`));
  }
  assert.ok(workflow.includes('print(ET.tostring(root, encoding="unicode"), file=sys.stderr)'));
  assert.match(workflow, /if: always\(\)/);
  // calm-v1 presenters (#2541): the gate keys on the testIDs the shipped screens actually render.
  assert.match(workflow, /grep -q "records-view" qa\/android-product-ux\/05-more\.xml/);
  assert.match(workflow, /grep -q "learning-view" qa\/android-product-ux\/06-paper\.xml/);
  assert.match(workflow, /grep -q "paper-learning-monitor" qa\/android-product-ux\/07-paper-evidence-open\.xml/);
  assert.match(workflow, /learning-view\|dashboard-connection-required/);
  assert.match(workflow, /grep -q "safety-view" qa\/android-product-ux\/03-live-readiness\.xml/);
  const src = (file) => fs.readFileSync(`apps/mobile/src/${file}`, "utf8");
  for (const [file, id] of [["nowView.tsx", "now-screen"], ["recordsView.tsx", "records-view"], ["learningView.tsx", "learning-view"], ["learningView.tsx", "learning-details"], ["safetyView.tsx", "safety-view"], ["paperLearningMonitorView.tsx", "paper-learning-monitor"]]) {
    assert.ok(src(file).includes(`testID="${id}"`), `${file} renders ${id}`);
  }
  assert.match(workflow, /grep -q "portfolio-screen" qa\/android-product-ux\/09-portfolio\.xml/);
  // Acceptance keys on testIDs, never on display copy: renaming a label must not fail the emulator gate.
  for (const file of ["03-live-readiness", "09-portfolio"]) {
    const greps = workflow.split("\n").filter((line) => line.includes(`qa/android-product-ux/${file}.xml`) && /\bgrep\b/.test(line));
    assert.equal(greps.length, 1, `${file} must have exactly one acceptance check`);
    // The pattern must look like a testID (lowercase-hyphen); any display copy, Korean or English, fails.
    assert.match(greps[0], /grep -q "[a-z][a-z0-9]*(?:-[a-z0-9]+)+" /, `${file} must be keyed on a testID, not display copy`);
  }
  assert.match(workflow, /grep -q "now-screen" qa\/android-product-ux\/13-home-return\.xml/);
  assert.match(workflow, /evidence_disclosure=PASS/);
});
