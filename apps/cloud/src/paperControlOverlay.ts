import { SqliteControlPlaneStore, type ControlPlaneDatabase } from "../../../packages/storage/src/controlPlaneStore";
import type { MobileDashboardApiInput } from "./mobileDashboardApi";
import { TransactionalControlCommandService } from "./transactionalControlCommandService";

/** Read-only veto. A control record can never open a closed market or Risk gate. */
export function createPaperControlOverlay(db: ControlPlaneDatabase) {
  const store = new SqliteControlPlaneStore(db, "existing");
  const service = new TransactionalControlCommandService(store);
  let observed = false;
  return (state: MobileDashboardApiInput): MobileDashboardApiInput => {
    let mode: "STOPPED" | "FAULTED" = "FAULTED";
    let reason = "CONTROL_UNVERIFIABLE";
    try {
      // Older PAPER installations have no command store. Never provision one from a market tick.
      const row = db.connection.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('control_runtime_state','control_audit_records')").get();
      if (!observed && row?.n === 0) return state;
      observed = true;
      if (row?.n !== 2) throw new Error("incomplete control schema");
      const control = service.verifyPersistedState();
      if (control.mode === "PAPER" && control.healthy && !control.killSwitchActive) return state;
      mode = state.mode === "FAULTED" || !control.healthy || control.mode === "FAULTED" ? "FAULTED" : "STOPPED";
      reason = control.killSwitchActive ? "CONTROL_EMERGENCY_STOP" : mode === "STOPPED" ? "CONTROL_PAUSED" : "CONTROL_FAULT";
    } catch {
      observed = true;
    }
    return Object.freeze({ ...state, mode, killSwitchActive: true, overallHealth: "DOWN" as const,
      headline: reason, issues: Object.freeze([...state.issues, reason]) });
  };
}
