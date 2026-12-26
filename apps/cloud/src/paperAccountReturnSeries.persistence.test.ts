import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SqliteDatabase } from "../../../packages/storage/src/index";
import { PaperTradingExecutionLoop, SqliteCloudPaperAccountRepository } from "./paperTradingExecutionLoop";
import { buildPaperAccountReturnObservation, PaperAccountReturnSeriesError, type PaperAccountReturnSeriesContract } from "./paperAccountReturnSeries";
import { SqlitePaperMarketObservationRepository } from "../../../packages/storage/src/paperMarketObservationRepository";
import type { PaperAccountState, PaperFillRecord } from "./paperTradingExecutionLoop";

const contract: PaperAccountReturnSeriesContract = Object.freeze({ schemaVersion: 1, seriesId: "synthetic-series", accountId: "paper-default", initialCapital: 1_000, anchorAt: 0, intervalMs: 1_000, maximumAvailabilityDelayMs: 200, maximumMarkAgeMs: 300 });

test("account-return observations persist idempotently under the canonical writer lease and reject gaps", () => {
  const database = new SqliteDatabase(":memory:");
  const repository = new SqliteCloudPaperAccountRepository(database, { accountId: contract.accountId, now: () => 10_000 });
  const execution = new PaperTradingExecutionLoop({ initialCapital: contract.initialCapital, repository });
  try {
    const first = execution.recordAccountReturnObservation({ contract, intervalIndex: 0, availableAt: 1_100, marks: [] });
    assert.equal(first.status, "RECORDED");
    assert.equal(execution.recordAccountReturnObservation({ contract, intervalIndex: 0, availableAt: 1_100, marks: [] }).status, "DUPLICATE");
    assert.throws(() => execution.recordAccountReturnObservation({ contract, intervalIndex: 0, availableAt: 1_101, marks: [] }), (error: unknown) => error instanceof PaperAccountReturnSeriesError && error.code === "OBSERVATION_IDENTITY_CONFLICT");
    assert.deepEqual(repository.loadAccountReturnObservations(contract.seriesId).map((item) => item.intervalIndex), [0]);
    assert.throws(() => execution.recordAccountReturnObservation({ contract, intervalIndex: 2, availableAt: 3_100, marks: [] }), (error: unknown) => error instanceof PaperAccountReturnSeriesError && error.code === "OBSERVATION_SEQUENCE_GAP");

    const nonWriter = new SqliteCloudPaperAccountRepository(database, { accountId: contract.accountId, ownerId: "non-writer", now: () => 10_000, deferWriterLease: true });
    try {
      assert.throws(() => nonWriter.loadAccountReturnObservations(contract.seriesId), /PAPER_WRITER_LEASE/);
    } finally {
      nonWriter.close();
    }
  } finally {
    repository.close();
    database.close();
  }
});

test("position marks require canonical public observation provenance before account-series append", () => {
  const database = new SqliteDatabase(":memory:");
  const repository = new SqliteCloudPaperAccountRepository(database, { accountId: contract.accountId, now: () => 10_000 });
  try {
    const fill: PaperFillRecord = Object.freeze({
      id: "synthetic-fill", orderId: "synthetic-order", market: "KRW-BTC", side: "BUY", quantity: 1, price: 100, fee: 0.05, filledAt: 500,
      executionCostAttribution: Object.freeze({ schemaVersion: 1, source: "PAPER_EXECUTION_BOUNDARY", evidenceKind: "OBSERVED", evidenceId: "cost-1", evidenceFingerprintSha256: "a".repeat(64), candidateId: "candidate-1", quotePrice: 100, fillPrice: 100, feeAmount: 0.05, spreadAmount: 0, slippageAmount: 0 }),
    });
    const account: PaperAccountState = Object.freeze({ version: 1, initialCapital: 1_000, cash: 899.95, equity: 999.95, realizedPnL: 0, unrealizedPnL: -0.05,
      positions: Object.freeze([Object.freeze({ market: "KRW-BTC", quantity: 1, averageEntryPrice: 100.05, realizedPnL: 0, unrealizedPnL: -0.05, markPrice: 100 })]),
      orders: Object.freeze([]), fills: Object.freeze([fill]), processedIdempotencyKeys: Object.freeze([]), updatedAt: 900 });
    const observation = buildPaperAccountReturnObservation({ contract, intervalIndex: 0, availableAt: 1_100, account, fills: [fill], marks: [{ market: "KRW-BTC", price: 100, observedAt: 900, sourceFingerprintSha256: "b".repeat(64) }] });
    assert.throws(() => repository.appendAccountReturnObservation(observation), (error: unknown) => error instanceof PaperAccountReturnSeriesError && error.code === "POSITION_MARK_SOURCE_UNAVAILABLE");
    const market = new SqlitePaperMarketObservationRepository(database);
    market.append({ market: "KRW-BTC", observedAt: 900, price: 100 });
    const source = market.readWindow("KRW-BTC", 900, 900)[0]!;
    const complete = buildPaperAccountReturnObservation({ contract, intervalIndex: 0, availableAt: 1_100, account, fills: [fill], marks: [{ market: source.market, price: source.price, observedAt: source.observedAt, sourceFingerprintSha256: source.evidenceFingerprintSha256 }] });
    assert.equal(repository.appendAccountReturnObservation(complete), "RECORDED");
    assert.deepEqual(repository.loadAccountReturnObservations(contract.seriesId).map((item) => item.intervalIndex), [0]);
  } finally {
    repository.close();
    database.close();
  }
});

test("account-return evidence survives database reopen and remains append-only", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "nusa-account-return-restart-"));
  const filename = path.join(directory, "state.sqlite");
  try {
    const initialDb = new SqliteDatabase(filename);
    const initialRepository = new SqliteCloudPaperAccountRepository(initialDb, { accountId: contract.accountId, now: () => 10_000 });
    const initialExecution = new PaperTradingExecutionLoop({ initialCapital: contract.initialCapital, repository: initialRepository });
    initialExecution.recordAccountReturnObservation({ contract, intervalIndex: 0, availableAt: 1_100, marks: [] });
    initialRepository.clear();
    initialRepository.close();
    initialDb.close();

    const reopenedDb = new SqliteDatabase(filename);
    const reopenedRepository = new SqliteCloudPaperAccountRepository(reopenedDb, { accountId: contract.accountId, now: () => 10_001 });
    try {
      assert.deepEqual(reopenedRepository.loadAccountReturnObservations(contract.seriesId).map((item) => item.intervalIndex), [0]);
      assert.throws(() => reopenedDb.connection.prepare("DELETE FROM cloud_paper_account_return_observations WHERE account_id = ?").run(contract.accountId), /immutable/);
    } finally {
      reopenedRepository.close();
      reopenedDb.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
