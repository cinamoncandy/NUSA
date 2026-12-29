import type { UpbitReadOnlyMonitorStatus, UpbitReadOnlyState } from "./upbitReadOnlyAccount";

/** Plain Korean for the read-only Upbit account connection. Presentation only: it changes no connection, request or permission. */
const WORD: Readonly<Record<UpbitReadOnlyMonitorStatus, string>> = Object.freeze({ CONNECTED: "연결됨", STALE: "마지막 값 표시 중", AUTH_ERROR: "인증 실패", RELAY_ERROR: "서버의 업비트 조회 오류", OFFLINE: "연결 안 됨" });
const CAUSE: Readonly<Record<Exclude<UpbitReadOnlyMonitorStatus, "CONNECTED">, string>> = Object.freeze({
  STALE: "새 값을 받지 못했습니다. 30초마다 다시 확인합니다.",
  AUTH_ERROR: "서버가 계좌 조회를 받아들이지 않아 자동 갱신을 멈췄습니다. 설정에서 이 휴대폰의 연결을 확인한 뒤 다시 시도하세요.",
  RELAY_ERROR: "서버가 업비트 계좌를 조회하지 못했습니다. 30초마다 다시 확인합니다.",
  OFFLINE: "서버에 연결하지 못했습니다. 30초마다 다시 확인합니다.",
});
const HANGUL = /[가-힣]/;

/** A Korean reason written by the app is shown as it is; a raw code follows the plain cause on its own line, as in serverErrorCopy. */
export function upbitErrorCopy(status: UpbitReadOnlyMonitorStatus, error: string | null): string {
  if (error != null && HANGUL.test(error)) return error;
  const cause = CAUSE[status === "CONNECTED" ? "STALE" : status];
  return error == null || error.trim() === "" ? cause : `${cause}\n기술 정보: ${error.replace(/\s+/g, " ").trim().slice(0, 160)}`;
}

export function upbitPanelCopy(state: Pick<UpbitReadOnlyState, "status" | "monitorStatus" | "snapshot" | "error">): { readonly label: string; readonly detail: string; readonly tone: "info" | "success" | "danger" | "warning" } {
  if (state.status === "LOADING") return { label: "확인 중", detail: "읽기 전용 계좌 연결을 확인하고 있습니다.", tone: "info" };
  if (state.status === "DISCONNECTED") return { label: "연결 필요", detail: "아직 업비트 계좌 조회를 연결하지 않았습니다.", tone: "warning" };
  if (state.status === "READY" && state.monitorStatus === "CONNECTED" && state.snapshot != null) return { label: WORD.CONNECTED, detail: `읽기 전용 · 원화와 코인 ${state.snapshot.assets.length}종 · 30초마다 자동 갱신`, tone: "success" };
  // Anything that is not a current value is never called connected, also when the two states do not fit together.
  const shown = state.monitorStatus !== "CONNECTED" ? state.monitorStatus : state.snapshot == null ? "OFFLINE" : "STALE";
  return { label: WORD[shown], detail: upbitErrorCopy(shown, state.error), tone: shown === "AUTH_ERROR" || shown === "RELAY_ERROR" ? "danger" : "warning" };
}
