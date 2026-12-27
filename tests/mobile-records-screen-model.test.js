"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const SRC = path.join(__dirname, "..", "apps", "mobile", "src");
function load(name) {
  const out = ts.transpileModule(fs.readFileSync(path.join(SRC, `${name}.ts`), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const mod = { exports: {} };
  new Function("module", "exports", "require", out)(mod, mod.exports, (id) => load(id.replace(/^\.\//, "")));
  return mod.exports;
}
const records = load("recordsScreenModel");
const nav = load("navigationContract");

test("records tab covers every More destination exactly once, records first", () => {
  const list = records.recordsDestinations();
  assert.equal(list.length, nav.MORE_DESTINATIONS.length);
  assert.deepEqual([...list].sort(), [...nav.MORE_DESTINATIONS].sort());
  assert.equal(list[0], "OrderHistory");
});

test("no LIVE entry and no English codes in titles", () => {
  for (const group of records.RECORDS_GROUPS) for (const item of group.items) {
    assert.doesNotMatch(item.title + item.hint, /LIVE|실거래 시작/);
    assert.doesNotMatch(item.title, /[A-Z]{3,}/);
  }
});

test("source pin (owner 2026-12-27): every 기록 entry is one plain list row (title, hint, drawn chevron; no box, no empty icon) and keeps its more- testID and onOpen", () => {
  const fs = require("node:fs"), path = require("node:path");
  const view = fs.readFileSync(path.join(__dirname, "..", "apps", "mobile", "src", "recordsView.tsx"), "utf8").replace(/\r\n/g, "\n");
  assert.doesNotMatch(view, /records-tiles|tileCell|minHeight: 112/, "the 2x2 tiles are gone");
  assert.equal((view.match(/testID=\{`more-\$\{item\.destination\}`\}/g) ?? []).length, 1, "one row for every entry");
  assert.equal((view.match(/onPress=\{\(\) => onOpen\(item\.destination\)\}/g) ?? []).length, 1);
  assert.doesNotMatch(view, /iconBox|GlassEdge/);
  assert.match(view, /  row: \{[^\n]*minHeight: 60/, "touch height above 48");
  assert.match(view, /<View style=\{styles\.chevron\} \/>/);
});

test("the 주문 기록 hint is short enough to stay on one line in a tile (no break inside a word)", () => {
  const records = load("recordsScreenModel");
  const entry = records.RECORDS_GROUPS.flatMap((g) => g.items).find((i) => i.destination === "OrderHistory");
  assert.equal(entry.hint, "주문과 체결, 수수료");
  assert.ok([...entry.hint].length <= 12);
});
