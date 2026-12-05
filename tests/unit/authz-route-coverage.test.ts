import { describe, expect, it } from "vitest";
import { resolveRouteBinding, canonicalRoutePath } from "@medveris/authz";
import { createApp } from "../../apps/api/src/app";
import { loadConfig } from "../../apps/api/src/config";
import { canonicalDecision, parseAuthzEnforcement, shadowDivergence } from "../../apps/api/src/auth/canonical-authorization";

function appRoutes() {
  const config = loadConfig({ ...process.env, APP_ENV: "test", APP_ORIGIN: "http://localhost:5173" });
  const app = createApp({ config, sql: {} as never } as never);
  const seen = new Set<string>();
  return app.routes
    .filter((r) => r.method !== "ALL" && !r.path.endsWith("*"))
    .map((r) => ({ method: r.method, path: r.path }))
    .filter((r) => (seen.has(`${r.method} ${r.path}`) ? false : (seen.add(`${r.method} ${r.path}`), true)));
}

describe("canonical route coverage (Phase 6)", () => {
  const routes = appRoutes();

  it("discovers the full route table", () => {
    expect(routes.length).toBeGreaterThan(700);
  });

  it("binds every mutating route to a matrix action or a documented exemption", () => {
    const unmapped = routes
      .filter((r) => !["GET", "HEAD", "OPTIONS"].includes(r.method))
      .filter((r) => resolveRouteBinding(r.method, r.path).kind === "unmapped")
      .map((r) => `${r.method} ${r.path}`);
    expect(unmapped).toEqual([]);
  });

  it("binds every read route too", () => {
    const unmapped = routes
      .filter((r) => resolveRouteBinding(r.method, r.path).kind === "unmapped")
      .map((r) => `${r.method} ${r.path}`);
    expect(unmapped).toEqual([]);
  });
});

describe("route resolver", () => {
  it("strips the API prefix and trailing slashes", () => {
    expect(canonicalRoutePath("/api/v1/patients/")).toBe("/patients");
    expect(canonicalRoutePath("/fhir/r4/Patient")).toBe("/fhir/r4/Patient");
  });

  it("prefers literal segments over parameters", () => {
    const discover = resolveRouteBinding("GET", "/api/v1/patients/discover");
    expect(discover.kind === "action" && discover.entry.key).toBe("patient.discover");
    const workspace = resolveRouteBinding("GET", "/api/v1/patients/PT-1/workspace");
    expect(workspace.kind === "action" && workspace.entry.key).toBe("patient.workspace.read");
  });

  it("prefers a specific FHIR binding over the wildcard", () => {
    const audit = resolveRouteBinding("GET", "/fhir/r4/AuditEvent/123");
    expect(audit.kind === "action" && audit.entry.permission).toBe("integration.r4.auditevent.read");
  });

  it("resolves exemptions and reports unknown routes", () => {
    expect(resolveRouteBinding("GET", "/api/v1/public/billing-documents/abc").kind).toBe("exempt");
    expect(resolveRouteBinding("POST", "/api/v1/not-a-route").kind).toBe("unmapped");
  });
});

describe("enforcement modes", () => {
  it("defaults to off for anything but shadow or enforce", () => {
    expect(parseAuthzEnforcement(undefined)).toBe("off");
    expect(parseAuthzEnforcement("ENFORCE")).toBe("off");
    expect(parseAuthzEnforcement("shadow")).toBe("shadow");
    expect(parseAuthzEnforcement("enforce")).toBe("enforce");
  });

  it("loads off by default from config", () => {
    expect(loadConfig({ ...process.env, APP_ENV: "test", APP_ORIGIN: "http://localhost:5173", AUTHZ_ENFORCEMENT: "" }).authzEnforcement).toBe("off");
  });

  it("classifies shadow divergence without affecting outcome", () => {
    const anonymous = canonicalDecision("PUT", "/api/v1/finance/billing-policy", null);
    expect(anonymous.kind).toBe("decided");
    expect(shadowDivergence(anonymous, 200)).toBe("canonical-stricter");
    expect(shadowDivergence(anonymous, 401)).toBe("none");
    expect(shadowDivergence({ kind: "unmapped" }, 404)).toBe("unmapped");
    expect(shadowDivergence(canonicalDecision("GET", "/api/health", null), 200)).toBe("none");
  });
});
