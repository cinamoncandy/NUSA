import type { ControlCommandRequest, ControlCommandResult, ControlRuntimeSnapshot } from "../../../packages/contracts/src/controlPlane";
import { SqliteControlPlaneStore } from "../../../packages/storage/src/controlPlaneStore";
import { appendControlAuditEvent, replayControlAuditLedger } from "./controlAuditLedger";
import { processControlCommand } from "./controlCommandProcessor";

export class TransactionalControlCommandService {
  public constructor(
    private readonly store: SqliteControlPlaneStore,
    private readonly readRuntimeHealth?: () => { readonly healthy: boolean; readonly observedAt: number },
  ) {}

  // The persisted health bit can veto, but cannot by itself authorize a resume.
  private sampleHealth(request: ControlCommandRequest) {
    if (request.type !== "RESUME_PAPER") return undefined;
    try { return this.readRuntimeHealth?.(); }
    catch { return undefined; }
  }

  public initialize(runtime: ControlRuntimeSnapshot): "VERIFIED" | "EMERGENCY_STOP_ONLY" {
    this.store.initialize(runtime);
    const { replayed } = this.verifiedState("INITIALIZE");
    return replayed.lastAcceptedCommandAt === null ? "EMERGENCY_STOP_ONLY" : "VERIFIED";
  }

  public execute(now: number, request: ControlCommandRequest): ControlCommandResult {
    return this.store.transaction(() => {
      const { persisted, records, replayed } = this.verifiedState(request);

      const result = processControlCommand({
        now,
        request,
        runtimeHealth: this.sampleHealth(request),
        state: {
          runtime: persisted.runtime,
          processedCommandIds: replayed.processedCommandIds
        }
      });

      if (replayed.lastAcceptedCommandAt === null && (result.status !== "ACCEPTED"
        || result.audit.type !== "EMERGENCY_STOP" || !result.runtime.killSwitchActive || result.runtime.mode !== "STOPPED")) {
        throw new Error("legacy control requires an accepted emergency stop");
      }
      const nextRecords = appendControlAuditEvent(records, result.audit);
      const nextRecord = nextRecords[nextRecords.length - 1];
      this.store.appendAndSave(nextRecord, result.runtime);
      return result;
    });
  }

  public verifyPersistedState(): ControlRuntimeSnapshot {
    return this.verifiedState().persisted.runtime;
  }

  private verifiedState(request?: ControlCommandRequest | "INITIALIZE") {
    const persisted = this.store.load();
    if (persisted == null) throw new Error("control plane is not initialized");
    const records = this.store.listAuditRecords();
    const replayed = replayControlAuditLedger(records);
    if (replayed.ledgerHash !== persisted.ledgerHash) throw new Error("control audit ledger hash does not match runtime state");
    if (replayed.mode !== persisted.runtime.mode) throw new Error("control audit mode does not match runtime state");
    if (replayed.killSwitchActive !== persisted.runtime.killSwitchActive) throw new Error("control audit kill-switch state does not match runtime state");
    const stored = persisted.runtime.lastAcceptedCommandAt;
    if (replayed.lastAcceptedCommandAt === null) {
      // No snapshot is trusted for reads or resume. Only a fresh stop may
      // append to an otherwise verified legacy chain, inside execute's transaction.
      if (replayed.lastDecidedAt === undefined || stored === undefined || stored > replayed.lastDecidedAt
        || (request !== "INITIALIZE" && (request?.type !== "EMERGENCY_STOP" || request.issuedAt <= replayed.lastDecidedAt))) {
        throw new Error("legacy command timestamp unverifiable");
      }
    } else if (replayed.lastAcceptedCommandAt !== stored) {
      throw new Error("control audit command timestamp unverifiable or inconsistent with runtime state");
    }
    return { persisted, records, replayed };
  }
}
