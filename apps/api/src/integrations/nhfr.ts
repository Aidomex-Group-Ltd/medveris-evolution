import type { AppConfig } from "../config.js";

export interface NhfrFacility {
  facilityId: string;
  name: string | null;
  status: string | null;
  raw: Record<string, unknown>;
}

export class NhfrError extends Error {
  constructor(public readonly kind: "config" | "network" | "timeout" | "http" | "invalid-response", message: string, public readonly httpStatus?: number) {
    super(message);
  }
}

export function nhfrConfigProblems(config: AppConfig): string[] {
  if (!config.features.nhfr) return [];
  const problems: string[] = [];
  if (!config.nhfr.baseUrl) problems.push("NHFR_BASE_URL is not set");
  if (config.appEnv === "production" && config.nhfr.baseUrl && !config.nhfr.baseUrl.startsWith("https://")) problems.push("NHFR_BASE_URL must use HTTPS in production");
  return problems;
}

/**
 * Looks up a facility by registry identifier using the configured NHFR endpoint.
 * NHFR_BASE_URL may include `{facilityId}` placeholder; otherwise the identifier is appended as a
 * path segment. No endpoint is invented beyond the configured base URL.
 */
export async function lookupNhfrFacility(config: AppConfig, facilityId: string, fetchFn: typeof fetch = fetch): Promise<NhfrFacility> {
  if (!config.nhfr.baseUrl) throw new NhfrError("config", "NHFR_BASE_URL is not configured");
  const template = config.nhfr.baseUrl;
  const url = template.includes("{facilityId}")
    ? template.replaceAll("{facilityId}", encodeURIComponent(facilityId))
    : `${template.replace(/\/+$/, "")}/${encodeURIComponent(facilityId)}`;
  let res: Response;
  try {
    res = await fetchFn(url, {
      headers: { accept: "application/fhir+json, application/json", ...(config.nhfr.token ? { authorization: `Bearer ${config.nhfr.token}` } : {}) },
      signal: AbortSignal.timeout(config.nhfr.timeoutMs),
    });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") throw new NhfrError("timeout", `NHFR did not answer within ${config.nhfr.timeoutMs}ms`);
    throw new NhfrError("network", error instanceof Error ? error.message : "NHFR request failed");
  }
  if (res.status === 404) throw new NhfrError("http", `NHFR facility ${facilityId} was not found`, 404);
  if (!res.ok) throw new NhfrError("http", `NHFR answered HTTP ${res.status}`, res.status);
  let body: unknown;
  try { body = await res.json(); } catch { throw new NhfrError("invalid-response", "NHFR returned invalid JSON"); }
  const raw = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const name = typeof raw.name === "string" ? raw.name : Array.isArray(raw.name) ? String((raw.name[0] as any)?.text ?? "") || null : null;
  return {
    facilityId,
    name,
    status: typeof raw.status === "string" ? raw.status : null,
    raw,
  };
}
