const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const coreDir = path.join(root, "packages/core/src/optimizer");
const files = ["aiStrategyEngine", "aiBacktestEngine", "aiStrategyOptimizer"];

test("optimizer core lives in packages/core and imports nothing from apps/ or react-native", () => {
  for (const name of files) {
    const source = fs.readFileSync(path.join(coreDir, `${name}.ts`), "utf8");
    const specifiers = [...source.matchAll(/(?:from|import)\s+["']([^"']+)["']/g)].map((m) => m[1]);
    for (const spec of specifiers) {
      assert.ok(spec.startsWith("./"), `${name}.ts imports ${spec}; optimizer core may import only its own siblings`);
    }
  }
});
