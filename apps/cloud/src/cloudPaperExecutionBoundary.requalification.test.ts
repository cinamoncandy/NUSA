import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const EXPECTED_EXECUTION_BLOB = "7e9798de1d622b73f20ce9c044633a209b3e390c";

function gitBlobSha(content: string): string {
  const normalized = content.replace(/\r\n/g, "\n");
  const body = Buffer.from(normalized, "utf8");
  return createHash("sha1").update(`blob ${body.length}\0`, "utf8").update(body).digest("hex");
}

describe("EXECUTION exact-source re-qualification evidence", () => {
  it("binds qualification to the exact PortfolioPlan -> intent -> risk -> execution boundary", () => {
    const source = readFileSync("apps/cloud/src/cloudPaperExecutionBoundary.ts", "utf8");
    assert.equal(gitBlobSha(source), EXPECTED_EXECUTION_BLOB);
    assert.match(source, /PAPER_PORTFOLIO_EXECUTION_INTENT_REQUIRED/);
    assert.match(source, /buildPaperExecutionIntent\(\{/);
    assert.match(source, /payloadFingerprintSha256: executionIntent\.intentFingerprintSha256/);
    assert.match(source, /const commandId = paperExecutionIntentCommandId\(executionIntent\)/);
    assert.match(source, /quantity: executionIntent\.quantity/);
    assert.match(source, /executionIntent,/);
    assert.match(source, /strategyWorkingOrders/);
    assert.match(source, /continuationCommandId/);
    assert.match(source, /quantity: working\.lifecycle\.remainingQuantity/);
    assert.match(source, /advanceStrategyWorkingOrder\(working\.id, tick\)/);
    assert.match(source, /PAPER_STRATEGY_WORKING_WAITING_FOR_NEW_DEPTH/);
    assert.match(source, /PAPER_STRATEGY_WORKING_ORDER_AUTOMATIC_ONLY/);
    assert.match(source, /validatePaperObservedExecutionQuote/);
    assert.match(source, /validatePaperObservedExecutionDepth/);
    assert.match(source, /this\.executionQuoteFailure\(tick\)/);
    assert.match(source, /automaticPaperConfidenceAllowsAction\(decision\.confidence\)/);
    assert.match(source, /tradePermissionAuthority: PaperTradePermissionAuthority/);
    assert.equal(source.split("refusePaperTradePermission(this.options.tradePermissionAuthority").length - 1, 5); // the four statistical sites plus the CP4b commissioning probe (singleton "no authority" only; see commissioning-boundary.test.js)
    assert.match(source, /PAPER_TRADE_PERMISSION|refusePaperTradePermission/);
    assert.doesNotMatch(source, /quantity = state\.cash \* investmentPercent/);
  });
});
