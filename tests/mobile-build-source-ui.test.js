import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const homeView = fs.readFileSync("apps/mobile/src/homeView.tsx", "utf8");
const generatedConfig = fs.readFileSync("apps/mobile/src/generatedBuildConfig.ts", "utf8");

test("production HOME exposes exact packaged build source identity and UI family", () => {
  assert.match(generatedConfig, /export const BUILD_SOURCE_SHA/);
  assert.match(homeView, /BUILD_SOURCE_SHA/);
  assert.match(homeView, /BUILD_SOURCE_SHA\.slice\(0, 8\)/);
  assert.match(homeView, /testID="home-build-source"/);
  assert.match(homeView, /BUILD \{packagedBuildLabel\} · UI INTELLIGENCE OS/);
});
