import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { COMMISSIONING_PAPER_ACCOUNT_ID, assertStrategyAccountId, isCommissioningAccountId, strategyPaperAccountId } from "./commissioningAccount";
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

test("source pin: the only places that open a PAPER account repository take the account from strategyPaperAccountId, never the commissioning id", () => {
  const dir = __dirname.replace(/dist[\\/]apps/, "apps").replace(/dist[\\/]/, "");
  const files = readdirSync(dir).filter((name) => /\.ts$/.test(name) && !/\.test\.ts$/.test(name) && !/\.d\.ts$/.test(name));
  const sites: string[] = [];
  for (const name of files) {
    const text = readFileSync(join(dir, name), "utf8").replace(/\r\n/g, "\n");
    for (const match of text.matchAll(/new SqliteCloudPaperAccountRepository\(/g)) {
      const window = text.slice(match.index ?? 0, (match.index ?? 0) + 400);
      assert.match(window, /accountId: strategyPaperAccountId\(config\.paperInitialCapitalKrw\)/, `${name} opens a PAPER account that is not the strategy account`);
      sites.push(name);
    }
    if (name !== "commissioningAccount.ts") assert.doesNotMatch(text, /COMMISSIONING_PAPER_ACCOUNT_ID|paper-commissioning/, `${name} refers to the commissioning account outside its own module (CP2 adds its own, reviewed use)`);
  }
  assert.deepEqual(sites.sort(), ["closedLearningProductionRuntime.ts", "runtime.ts"]);
});

test("strategyPaperAccountId is exactly paperAccountIdForCapital for every capital, and rejects a bad capital like it", () => {
  for (const capital of [1, 100_000, 10_000_000, 12_345_678, 0.5, 1e12]) assert.equal(strategyPaperAccountId(capital), paperAccountIdForCapital(capital));
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) assert.throws(() => strategyPaperAccountId(bad), /paper initial capital must be positive/);
});
