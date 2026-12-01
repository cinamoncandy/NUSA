import { validateAlphaLabStatusSnapshot } from "../../../packages/contracts/src/alphaLabStatus";
import { authorizeDashboardReadRequest, dashboardJsonResponse, type DashboardHttpRequest, type DashboardHttpResponse, type DashboardTokenVerifier } from "./mobileDashboardHttp";

export interface AlphaLabStatusHttpDependencies {
  readonly tokenVerifier: DashboardTokenVerifier;
  readonly loadSnapshot: () => unknown;
}

/** Authenticated, GET-only status projection. Failures never become an empty/successful registry. */
export function handleAlphaLabStatusHttp(request: DashboardHttpRequest, dependencies: AlphaLabStatusHttpDependencies): DashboardHttpResponse {
  const authorization = authorizeDashboardReadRequest(request, dependencies.tokenVerifier);
  if (!authorization.ok) return authorization.response;
  try {
    return dashboardJsonResponse(200, validateAlphaLabStatusSnapshot(dependencies.loadSnapshot()));
  } catch {
    return dashboardJsonResponse(503, { error: "ALPHA_LAB_STATUS_UNAVAILABLE" });
  }
}
