import { SqliteControlPlaneStore, type ControlPlaneDatabase } from "../../../packages/storage/src/controlPlaneStore";
import type { MobileDashboardApiInput } from "./mobileDashboardApi";
import type { ControlUnverifiableStage } from "./healthControlState";
import { TransactionalControlCommandService } from "./transactionalControlCommandService";

/** Read-only veto. A control record can never open a closed market or Risk gate. */
export function createPaperControlOverlay(db: ControlPlaneDatabase, policy: "required" | "legacy" = "required") {
  const store = new SqliteControlPlaneStore(db, "existing");
  const service = new TransactionalControlCommandService(store);
  let observed = policy !== "legacy";
  // Cache only audit replay, never market health. Both local and external writes invalidate it.
  let cached: { key: string; control: ReturnType<typeof service.verifyPersistedState> } | undefined;
  let lastStage: ControlUnverifiableStage = "NONE";
  function revision(): string {
    const row = db.connection.prepare("SELECT total_changes() AS writes, data_version AS external, schema_version AS schema FROM pragma_data_version, pragma_schema_version").get();
    if (!row) throw new Error("control revision unavailable");
    return [row.writes, row.external, row.schema].join("/");
  }
  const overlay = (state: MobileDashboardApiInput): MobileDashboardApiInput => {
    let mode: "STOPPED" | "FAULTED" = "FAULTED";
    let reason = "CONTROL_UNVERIFIABLE";
    let stage: ControlUnverifiableStage = "REVISION_READ";
    try {
      const key = revision();
      if (!cached || cached.key !== key || db.connection.isTransaction) {
        cached = undefined;
        stage = "TABLE_QUERY";
        const row = db.connection.prepare(`SELECT count(*) AS n,
          count(*) FILTER (WHERE name != 'control_plane_required_v1') AS tablesPresent
          FROM sqlite_schema WHERE type='table' AND name IN
          ('control_runtime_state','control_audit_records','control_plane_required_v1')`).get();
        if (!observed && row?.n === 0) return state;
        observed = true;
        if (row?.tablesPresent !== 2) { stage = "TABLES_MISSING"; throw new Error("control unverifiable"); }
        if (db.connection.isTransaction) { stage = "IN_TRANSACTION"; throw new Error("control unverifiable"); }
        stage = "VERIFY_PERSISTED_STATE";
        const verified = service.verifyPersistedState();
        if (revision() !== key) { stage = "CONCURRENT_CHANGE"; throw new Error("concurrent control change"); }
        cached = { key, control: verified };
      }
      const control = cached.control;
      lastStage = "NONE";
      if (control.mode === "PAPER" && control.healthy && !control.killSwitchActive) return state;
      mode = state.mode === "FAULTED" || !control.healthy || control.mode === "FAULTED" ? "FAULTED" : "STOPPED";
      reason = control.killSwitchActive ? "CONTROL_EMERGENCY_STOP" : mode === "STOPPED" ? "CONTROL_PAUSED" : "CONTROL_FAULT";
    } catch {
      cached = undefined;
      observed = true;
      lastStage = stage;
    }
    return Object.freeze({ ...state, mode, killSwitchActive: true, overallHealth: "DOWN" as const,
      headline: reason, issues: Object.freeze([...state.issues, reason]) });
  };
  return Object.assign(overlay, { lastUnverifiableStage: (): ControlUnverifiableStage => lastStage });
}
