import { validateAlphaLabStatusSnapshot } from "../../../packages/contracts/src/alphaLabStatus";
import { validateAlphaLabStatusSnapshotV2 } from "../../../packages/contracts/src/alphaLabStatusV2";
import { loadAlphaLabStatusV2FromPublishedSource } from "./alphaLabStatusV2Source";
import { authorizeDashboardReadRequest, dashboardJsonResponse, type DashboardHttpRequest, type DashboardHttpResponse, type DashboardTokenVerifier } from "./mobileDashboardHttp";

export interface AlphaLabStatusHttpDependencies {
  readonly tokenVerifier: DashboardTokenVerifier;
  readonly loadSnapshot: () => unknown;
  readonly loadSnapshotV2?: () => unknown | Promise<unknown>;
}

/** Extract only the schema selector; malformed URLs fail as an unsupported selector, never default to v1. */
export function alphaLabStatusSchemaValuesFromUrl(requestUrl: string): readonly string[] {
  try { return Object.freeze(new URL(requestUrl, "http://localhost").searchParams.getAll("schema")); }
  catch { return Object.freeze([""]); }
}

/** Authenticated, GET-only status projection. Failures never become an empty/successful registry. */
export async function handleAlphaLabStatusHttp(
  request: DashboardHttpRequest,
  dependencies: AlphaLabStatusHttpDependencies,
  schemaValues: readonly string[] = [],
): Promise<DashboardHttpResponse> {
  const authorization = authorizeDashboardReadRequest(request, dependencies.tokenVerifier);
  if (!authorization.ok) return authorization.response;

  // No schema parameter deliberately keeps the existing v1 path and response shape. A schema
  // parameter is opt-in and must be exactly one value; ambiguity never selects a representation.
  if (schemaValues.length === 0) {
    try {
      return dashboardJsonResponse(200, validateAlphaLabStatusSnapshot(dependencies.loadSnapshot()));
    } catch {
      return dashboardJsonResponse(503, { error: "ALPHA_LAB_STATUS_UNAVAILABLE" });
    }
  }
  if (schemaValues.length !== 1 || schemaValues[0] !== "2") {
    return dashboardJsonResponse(400, { error: "UNSUPPORTED_SCHEMA" });
  }

  try {
    const loadSnapshot = dependencies.loadSnapshotV2 ?? loadAlphaLabStatusV2FromPublishedSource;
    return dashboardJsonResponse(200, validateAlphaLabStatusSnapshotV2(await loadSnapshot()));
  } catch {
    return dashboardJsonResponse(503, { error: "ALPHA_LAB_STATUS_UNAVAILABLE" });
  }
}
