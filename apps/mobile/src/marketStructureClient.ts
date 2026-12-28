import { validateMarketStructureSnapshot, type MarketStructureSnapshot } from "../../../packages/contracts/src/marketStructure";
import { getConfiguredPaperEndpoint, isPaperConnectionVerified } from "./paperConnectionSession";
import type { DashboardCredentialProvider } from "./personalPaperOperationsClient";
import { REDIRECTED_COPY, requestFailureCopy } from "./serverErrorCopy";

export type MarketStructureLoadResult =
  | { readonly status: "READY"; readonly snapshot: MarketStructureSnapshot }
  | { readonly status: "NOT_CONFIGURED"; readonly reason: string }
  | { readonly status: "UNAVAILABLE"; readonly reason: string };

export interface MarketStructureClientOptions {
  readonly baseUrl: string;
  readonly credentialProvider: DashboardCredentialProvider;
  readonly request?: typeof fetch;
  readonly timeoutMs?: number;
}

function secure(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    if (url.username || url.password) return false;
    if (url.protocol === "https:") return true;
    if (url.protocol !== "http:") return false;
    return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname.toLowerCase());
  } catch { return false; }
}

/** Authenticated read of the market structure projection. It never invents data: any problem is NOT_CONFIGURED or UNAVAILABLE. */
export async function loadMarketStructure(options: MarketStructureClientOptions): Promise<MarketStructureLoadResult> {
  const configured = getConfiguredPaperEndpoint();
  const requested = options.baseUrl.trim().replace(/\/+$/, "");
  if (configured == null || requested !== configured || !isPaperConnectionVerified(configured)) {
    return Object.freeze({ status: "NOT_CONFIGURED", reason: "서버 연결을 확인한 뒤 시장 구조를 불러올 수 있습니다." });
  }
  if (!secure(configured)) return Object.freeze({ status: "UNAVAILABLE", reason: "보안 연결이 아닌 서버에는 인증 정보를 보내지 않습니다." });
  const timeoutMs = options.timeoutMs ?? 10_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 30_000) {
    return Object.freeze({ status: "UNAVAILABLE", reason: "시장 구조 요청 시간이 올바르지 않습니다." });
  }
  let token: string | null;
  try { token = await options.credentialProvider(); }
  catch { return Object.freeze({ status: "UNAVAILABLE", reason: "보안 세션을 확인할 수 없습니다." }); }
  if (token == null || !token.trim()) return Object.freeze({ status: "NOT_CONFIGURED", reason: "보안 세션을 확인할 수 없습니다." });
  const requestToken = token.trim();
  const endpoint = new URL(`${configured}/api/market-structure?schema=1`).href;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const operation = (async () => {
      const response = await (options.request ?? fetch)(endpoint, {
        method: "GET",
        redirect: "error",
        signal: controller.signal,
        headers: { authorization: `Bearer ${requestToken}`, accept: "application/json" },
      });
      if (response.redirected === true || (response.url && new URL(response.url).href !== endpoint)) throw new Error(REDIRECTED_COPY);
      return response;
    })();
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error("Market structure request timed out.")); }, timeoutMs);
    });
    const response = await Promise.race([operation, timeout]);
    if (!response.ok) return Object.freeze({ status: "UNAVAILABLE", reason: response.status === 503 ? "서버에 아직 시장 구조 값이 없습니다." : response.status === 404 ? "서버에서 아직 시장 구조를 켜지 않았어요." : `시장 구조를 불러오지 못했습니다 (${response.status}).` });
    const payload: unknown = await response.json();
    const currentToken = await options.credentialProvider();
    if (getConfiguredPaperEndpoint() !== configured || !isPaperConnectionVerified(configured) || currentToken == null || currentToken.trim() !== requestToken) {
      return Object.freeze({ status: "UNAVAILABLE", reason: "요청 중 서버 연결이나 보안 세션이 바뀌었습니다." });
    }
    try { return Object.freeze({ status: "READY", snapshot: validateMarketStructureSnapshot(payload) }); }
    catch { return Object.freeze({ status: "UNAVAILABLE", reason: "서버의 시장 구조 형식이 올바르지 않습니다." }); }
  } catch (error) {
    return Object.freeze({ status: "UNAVAILABLE", reason: requestFailureCopy(error, controller.signal.aborted) });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
