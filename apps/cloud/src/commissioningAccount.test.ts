import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { COMMISSIONING_PAPER_ACCOUNT_ID, assertStrategyAccountId, isCommissioningAccountId, strategyPaperAccountId } from "./commissioningAccount";
import { RETIRED_PAPER_ACCOUNTS_ENV, retiredPaperAccountIds, retirePaperAccounts } from "./paperAccountRetirement";
import { LEGACY_PAPER_ACCOUNT_ID, paperAccountIdForCapital } from "./paperTradingExecutionLoop";

test("the commissioning account id is fixed and fits the account repository's id rule", () => {
  assert.equal(COMMISSIONING_PAPER_ACCOUNT_ID, "paper-commissioning");
  assert.match(COMMISSIONING_PAPER_ACCOUNT_ID, /^paper-[a-z0-9_-]{1,64}$/);
  assert.notEqual(COMMISSIONING_PAPER_ACCOUNT_ID, LEGACY_PAPER_ACCOUNT_ID);
});

test("a strategy account id never collides with it, for any capital", () => {
  for (const capital of [1, 100_000, 10_000_000, 12_345_678, 0.5, 1e12, 1.5e6, 99_999_999_999]) {
    const id = paperAccountIdForCapital(capital);
    assert.notEqual(id, COMMISSIONING_PAPER_ACCOUNT_ID, String(capital));
    assert.equal(isCommissioningAccountId(id), false, id);
    assert.doesNotThrow(() => assertStrategyAccountId(id), id);
  }
});

test("the commissioning account and anything that looks like it is refused where a strategy account is meant", () => {
  for (const bad of ["paper-commissioning", "Paper-Commissioning", " paper-commissioning", "paper-commissioning ", "paper-commissioning-2", "PAPER-COMMISSIONING_1"]) {
    assert.equal(isCommissioningAccountId(bad), true, bad);
    assert.throws(() => assertStrategyAccountId(bad), /STRATEGY_EVIDENCE_ACCOUNT_INVALID/, bad);
  }
  for (const bad of [undefined, null, 0, 1, {}, [], "", "x", "paper-", "paper-UPPER", "other-account", "paper-a b", "paper-" + "a".repeat(65)]) {
    assert.throws(() => assertStrategyAccountId(bad), /STRATEGY_EVIDENCE_ACCOUNT_INVALID/, String(bad));
  }
  for (const notAString of [undefined, null, 0, {}, []]) assert.equal(isCommissioningAccountId(notAString), true, "a non-string is treated as possibly commissioning (fail closed)");
  assert.doesNotThrow(() => assertStrategyAccountId("paper-default"));
  assert.doesNotThrow(() => assertStrategyAccountId("paper-krw-100000"));
});

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
}
function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx|js|cjs|mjs)$/.test(entry.name) && !/\.(test|spec)\.|\.d\.ts$/.test(entry.name)) out.push(full);
  }
  return out;
}

test("source pin: the only places that open a PAPER account repository take the account from strategyPaperAccountId, never the commissioning id", () => {
  const root = join(__dirname.replace(/dist[\\/]apps/, "apps"), "..", "..", "..");
  const sites: string[] = [];
  for (const sub of ["apps", "packages", "scripts", "deploy"]) {
    for (const file of sourceFiles(join(root, sub))) {
      const text = stripComments(readFileSync(file, "utf8").replace(/\r\n/g, "\n"));
      // Any construction of a class named like a PAPER account repository, aliased or not, in any source language of the repository.
      for (const match of text.matchAll(/new\s+[A-Za-z0-9_$.]*PaperAccountRepository\s*\(/g)) {
        const window = text.slice(match.index ?? 0, (match.index ?? 0) + 400);
        // CP2: the commissioning module is the one reviewed place that opens the commissioning account, and it may open nothing else.
        if (/apps[\\/]cloud[\\/]src[\\/]commissioningAccount\.ts$/.test(file)) assert.match(window, /accountId:\s*COMMISSIONING_PAPER_ACCOUNT_ID/, `${file} opens an account that is not the commissioning account`);
        else assert.match(window, /accountId:\s*strategyPaperAccountId\(config\.paperInitialCapitalKrw\)/, `${file} opens a PAPER account that is not the strategy account`);
        sites.push(file.slice(root.length + 1).replace(/\\/g, "/"));
      }
      if (!/commissioningAccount\.ts$|paperAccountRetirement\.ts$/.test(file)) {
        assert.doesNotMatch(text, /COMMISSIONING_PAPER_ACCOUNT_ID|paper-commissioning|paper-commission/i, `${file} refers to the commissioning account outside its own module (CP2 adds its own, reviewed use)`);
      }
    }
  }
  assert.deepEqual(sites.sort(), ["apps/cloud/src/closedLearningProductionRuntime.ts", "apps/cloud/src/commissioningAccount.ts", "apps/cloud/src/runtime.ts"]);
});

test("the pin ignores comments, so a commented-out good line cannot hide a bad site", () => {
  const bad = "new SqliteCloudPaperAccountRepository(db, { accountId: process.env.X /* accountId: strategyPaperAccountId(config.paperInitialCapitalKrw) */ })";
  assert.doesNotMatch(stripComments(bad), /accountId:\s*strategyPaperAccountId/);
  assert.doesNotMatch(stripComments("new R(db) // accountId: strategyPaperAccountId(config.paperInitialCapitalKrw)"), /strategyPaperAccountId/);
});

test("the commissioning account cannot be retired by configuration or by a direct call (its audit rows must not be deleted)", () => {
  assert.throws(() => retiredPaperAccountIds({ [RETIRED_PAPER_ACCOUNTS_ENV]: "paper-commissioning" }), /commissioning PAPER account cannot be retired/);
  assert.throws(() => retiredPaperAccountIds({ [RETIRED_PAPER_ACCOUNTS_ENV]: "paper-krw-1,paper-commissioning-2" }), /commissioning PAPER account cannot be retired/);
  assert.deepEqual([...retiredPaperAccountIds({ [RETIRED_PAPER_ACCOUNTS_ENV]: "paper-krw-1,paper-krw-2" })], ["paper-krw-1", "paper-krw-2"]);
  const neverTouched = { connection: { prepare() { throw new Error("the database must not be touched"); } }, transaction() { throw new Error("the database must not be touched"); } } as never;
  assert.throws(() => retirePaperAccounts(neverTouched, ["paper-commissioning"], "paper-default"), /commissioning PAPER account cannot be retired/);
  assert.throws(() => retirePaperAccounts(neverTouched, ["paper-krw-1", "Paper-Commissioning"], "paper-default"), /commissioning PAPER account cannot be retired/);
});

test("strategyPaperAccountId is exactly paperAccountIdForCapital for every capital, and rejects a bad capital like it", () => {
  for (const capital of [1, 100_000, 10_000_000, 12_345_678, 0.5, 1e12]) assert.equal(strategyPaperAccountId(capital), paperAccountIdForCapital(capital));
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) assert.throws(() => strategyPaperAccountId(bad), /paper initial capital must be positive/);
  // A capital whose id the account repository itself would refuse ("paper-krw-1e+21") is refused here, at the same startup point, with a fixed code.
  for (const huge of [1e21, 1.79e308]) assert.throws(() => strategyPaperAccountId(huge), /STRATEGY_EVIDENCE_ACCOUNT_INVALID/);
});
