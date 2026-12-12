import { describe, expect, it } from "vitest";
import { resolveAdapterLifecycle, type AdapterLifecycleInput } from "@medveris/domain";

const now = Date.parse("2026-12-12T10:00:00.000Z");
const day = 86_400_000;

function input(overrides: Partial<AdapterLifecycleInput> = {}): AdapterLifecycleInput {
  return {
    requested: true,
    mode: "live",
    adapterImplemented: true,
    configurationProblems: [],
    requiresVerification: true,
    availableWhenConfigured: false,
    facilityScoped: false,
    disabledByOperator: false,
    verification: null,
    verificationMaxAgeMs: 30 * day,
    hadPriorSuccess: false,
    nowMs: now,
    ...overrides,
  };
}

describe("resolveAdapterLifecycle", () => {
  it("is DISABLED when an operator disabled it, before any other state", () => {
    const lifecycle = resolveAdapterLifecycle(input({ disabledByOperator: true }));
    expect(lifecycle.state).toBe("DISABLED");
    expect(lifecycle.operational).toBe(false);
  });

  it("is NOT_CONFIGURED when the feature flag is off", () => {
    expect(resolveAdapterLifecycle(input({ requested: false })).state).toBe("NOT_CONFIGURED");
  });

  it("is NOT_CONFIGURED when configuration is incomplete", () => {
    const lifecycle = resolveAdapterLifecycle(input({ configurationProblems: ["DICOMWEB_BASE_URL is missing"] }));
    expect(lifecycle.state).toBe("NOT_CONFIGURED");
    expect(lifecycle.missingPreconditions).toContain("DICOMWEB_BASE_URL is missing");
  });

  it("is AVAILABLE for sandbox and never operational", () => {
    const lifecycle = resolveAdapterLifecycle(input({ mode: "sandbox" }));
    expect(lifecycle.state).toBe("AVAILABLE");
    expect(lifecycle.operational).toBe(false);
  });

  it("is CONFIGURED_NOT_VERIFIED with no passing run", () => {
    expect(resolveAdapterLifecycle(input()).state).toBe("CONFIGURED_NOT_VERIFIED");
  });

  it("is OPERATIONAL only for a fresh passing live run", () => {
    const lifecycle = resolveAdapterLifecycle(input({
      verification: { outcome: "passed", finishedAt: "2026-12-10T10:00:00.000Z", mode: "live" },
    }));
    expect(lifecycle.state).toBe("OPERATIONAL");
    expect(lifecycle.operational).toBe(true);
    expect(lifecycle.verified).toBe(true);
  });

  it("is DEGRADED, not OPERATIONAL, when the passing run has expired", () => {
    const lifecycle = resolveAdapterLifecycle(input({
      verification: { outcome: "passed", finishedAt: "2026-10-01T10:00:00.000Z", mode: "live" },
    }));
    expect(lifecycle.state).toBe("DEGRADED");
    expect(lifecycle.operational).toBe(false);
  });

  it("reports VERIFICATION_FAILED with no prior success and DEGRADED with one", () => {
    const failed = { outcome: "failed" as const, finishedAt: "2026-12-11T10:00:00.000Z", mode: "live" as const, failure: "QIDO-RS returned 503" };
    expect(resolveAdapterLifecycle(input({ verification: failed })).state).toBe("VERIFICATION_FAILED");
    expect(resolveAdapterLifecycle(input({ verification: failed, hadPriorSuccess: true })).state).toBe("DEGRADED");
  });

  it("never treats a sandbox pass as a live verification", () => {
    const lifecycle = resolveAdapterLifecycle(input({
      verification: { outcome: "passed", finishedAt: "2026-12-10T10:00:00.000Z", mode: "sandbox" },
    }));
    expect(lifecycle.state).not.toBe("OPERATIONAL");
    expect(lifecycle.operational).toBe(false);
  });

  it("keeps facility-scoped connectors AVAILABLE until the facility proves its own connection", () => {
    const lifecycle = resolveAdapterLifecycle(input({ requiresVerification: false, facilityScoped: true }));
    expect(lifecycle.state).toBe("AVAILABLE");
    expect(lifecycle.operational).toBe(false);
  });
});
