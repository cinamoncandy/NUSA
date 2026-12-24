import { validateMarketStructureSnapshot } from "../../../packages/contracts/src/marketStructure";
import { classifyMarketStructureFreshness } from "../../../packages/contracts/src/marketStructureBuilder";
import { authorizeDashboardReadRequest, dashboardJsonResponse, type DashboardHttpRequest, type DashboardHttpResponse, type DashboardTokenVerifier } from "./mobileDashboardHttp";

export interface MarketStructureHttpDependencies {
  readonly tokenVerifier: DashboardTokenVerifier;
  /** Returns the in-memory snapshot or null. It must never read a database on the request path. */
  readonly loadSnapshot: () => unknown;
  readonly now?: () => number;
}

export function marketStructureSchemaValuesFromUrl(requestUrl: string): readonly string[] {
  try { return Object.freeze(new URL(requestUrl, "http://localhost").searchParams.getAll("schema")); }
  catch { return Object.freeze([""]); }
}

/** Authenticated, GET-only. Missing, invalid or too old data is 503, never an empty success. */
export function handleMarketStructureHttp(
  request: DashboardHttpRequest,
  dependencies: MarketStructureHttpDependencies,
  schemaValues: readonly string[],
): DashboardHttpResponse {
  const authorization = authorizeDashboardReadRequest(request, dependencies.tokenVerifier);
  if (!authorization.ok) return authorization.response;
  if (schemaValues.length !== 1 || schemaValues[0] !== "1") return dashboardJsonResponse(400, { error: "UNSUPPORTED_SCHEMA" });
  try {
    const snapshot = validateMarketStructureSnapshot(dependencies.loadSnapshot());
    const freshness = classifyMarketStructureFreshness(snapshot.asOfMs, (dependencies.now ?? Date.now)());
    if (freshness === "UNAVAILABLE") return dashboardJsonResponse(503, { error: "MARKET_STRUCTURE_UNAVAILABLE" });
    return dashboardJsonResponse(200, freshness === "STALE" ? validateMarketStructureSnapshot({ ...snapshot, status: "STALE" }) : snapshot);
  } catch {
    return dashboardJsonResponse(503, { error: "MARKET_STRUCTURE_UNAVAILABLE" });
  }
}
