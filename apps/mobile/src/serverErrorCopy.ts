/**
 * Plain Korean for a failed PAPER server request. App.tsx appends the evidence as `[CATEGORY route HTTP 502 @ ISO time]`; people get the
 * cause first and the evidence stays, on its own line and in Korean time. A text without that evidence is returned unchanged.
 */
const KST_OFFSET_MS = 9 * 3_600_000;

export function kstDateTime(ms: number): string | null {
  if (!Number.isFinite(ms) || Math.abs(ms) > 8.64e15 - KST_OFFSET_MS) return null;
  const iso = new Date(ms + KST_OFFSET_MS).toISOString();
  return `${iso.slice(5, 10)} ${iso.slice(11, 16)} KST`;
}

const CAUSES: Readonly<Record<string, string>> = Object.freeze({
  AUTH_REJECTED: "서버가 이 휴대폰의 연결을 받아들이지 않았습니다. 설정에서 다시 연결하세요.",
  ROUTE_MISSING: "서버에 이 기능의 주소가 없습니다. 앱과 서버의 버전이 다를 수 있습니다.",
  RATE_LIMITED: "서버가 요청이 너무 많다고 답했습니다. 잠시 뒤 다시 시도하세요.",
  BACKEND_FAILURE: "서버에 문제가 생겨 답하지 못했습니다. 잠시 뒤 다시 시도하세요.",
  TIMEOUT: "서버가 제시간에 답하지 않았습니다. 인터넷 연결을 확인하고 다시 시도하세요.",
  TRANSPORT_FAILURE: "서버에 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 시도하세요.",
  CONNECTION_REPLACED: "확인하는 동안 연결이 바뀌었습니다. 다시 시도하세요.",
  INSECURE_ENDPOINT: "서버 주소가 안전하지 않아 연결 정보를 보내지 않았습니다. 설정에서 주소를 확인하세요.",
});

/** Plain cause of a request that threw. A Korean text written by the app is kept; any other text (English, from the phone or a library) is not shown. */
export function requestFailureCopy(error: unknown, timedOut: boolean): string {
  if (timedOut) return CAUSES.TIMEOUT!;
  const message = error instanceof Error ? error.message : "";
  return /[가-힣]/.test(message) ? message : CAUSES.TRANSPORT_FAILURE!;
}
export const REDIRECTED_COPY = "서버가 다른 주소로 답해서 받지 않았습니다. 설정에서 서버 주소를 확인하세요.";

/** A settings error in plain Korean; an unknown technical text stays, on its own line. */
export function settingsErrorCopy(error: string): string {
  if (/[가-힣]/.test(error)) return error;
  if (error.includes("investmentPercent")) return "투자 비율은 0부터 100 사이의 숫자로 넣어 주세요.";
  if (/^paperEndpoint/.test(error)) return "서버 주소가 올바르지 않습니다. https://로 시작하는 주소를 넣어 주세요.";
  return `설정을 처리하지 못했습니다. 다시 시도해 주세요.\n기술 정보: ${error}`;
}

const EVIDENCE = /^([\s\S]*?)\s*\[([A-Z_]+) (\S+)(?: HTTP (\d{3}))? @ ([^\]]+)\]$/;

export function serverErrorCopy(error: string): string {
  const match = EVIDENCE.exec(error);
  if (match == null) return error;
  const [, reason, category, route, http, at] = match;
  const when = kstDateTime(Date.parse(at!));
  const evidence = `기술 정보: ${category} ${route}${http == null ? "" : ` HTTP ${http}`}${when == null ? "" : ` · ${when}`}`;
  // A reason that is already Korean says more than the category (for example a clock difference), so it is kept.
  const cause = /[가-힣]/.test(reason!) ? reason! : CAUSES[category!] ?? reason!;
  return `${cause}\n${evidence}`;
}
