import { describe, expect, it } from "vitest";
import {
  TRIAL_DAYS,
  PACKAGES,
  PACKAGE_BY_CODE,
  formatUgx,
  hasPackageEntitlement,
  minimumPackageFor,
  packageForPlanCode,
  planEntitlements,
  seatLimitLabel,
  trialWindow,
  DAY_MS,
} from "@medveris/domain";

describe("Medveris package catalogue", () => {
  it("publishes exactly three packages with the fixed UGX prices and account limits", () => {
    expect(PACKAGES.map((entry) => [entry.code, entry.name, entry.monthlyPriceUgx, entry.seatLimit])).toEqual([
      ["basic", "Medveris Lite", 20_000, 4],
      ["standard", "Medveris Standard", 50_000, 10],
      ["advanced", "Medveris Pro", 100_000, 30],
    ]);
    expect(PACKAGES).toHaveLength(3);
  });

  it("keeps internal plan codes mapped to the commercial packages", () => {
    expect(packageForPlanCode("trial")?.name).toBe("Medveris Lite");
    expect(PACKAGE_BY_CODE.basic.name).toBe("Medveris Lite");
    expect(PACKAGE_BY_CODE.standard.name).toBe("Medveris Standard");
    expect(PACKAGE_BY_CODE.advanced.name).toBe("Medveris Pro");
    expect(packageForPlanCode("enterprise")).toBeNull();
  });

  it("makes entitlements cumulative from Lite to Pro", () => {
    const lite = new Set(planEntitlements("basic"));
    const standard = new Set(planEntitlements("standard"));
    const pro = new Set(planEntitlements("advanced"));
    for (const entitlement of lite) expect(standard.has(entitlement)).toBe(true);
    for (const entitlement of standard) expect(pro.has(entitlement)).toBe(true);

    expect(hasPackageEntitlement("basic", "patients")).toBe(true);
    expect(hasPackageEntitlement("basic", "dental")).toBe(false);
    expect(hasPackageEntitlement("standard", "dental")).toBe(true);
    expect(hasPackageEntitlement("standard", "management-dashboards")).toBe(false);
    expect(hasPackageEntitlement("advanced", "management-dashboards")).toBe(true);
    expect(hasPackageEntitlement("advanced", "priority-support")).toBe(true);
  });

  it("names the cheapest package that unlocks a capability", () => {
    expect(minimumPackageFor("dental")?.name).toBe("Medveris Standard");
    expect(minimumPackageFor("advanced-diagnostics")?.name).toBe("Medveris Standard");
    expect(minimumPackageFor("finance-expanded")?.name).toBe("Medveris Standard");
    expect(minimumPackageFor("hospital-workflows")?.name).toBe("Medveris Pro");
    expect(minimumPackageFor("management-dashboards")?.name).toBe("Medveris Pro");
  });

  it("formats prices in whole shillings and account limits in words", () => {
    expect(formatUgx(20_000)).toBe("UGX 20,000");
    expect(formatUgx(100_000)).toBe("UGX 100,000");
    expect(seatLimitLabel(4)).toBe("4 user accounts");
    expect(seatLimitLabel(1)).toBe("1 user account");
  });
});

describe("free trial policy", () => {
  it("runs for fourteen days from activation", () => {
    expect(TRIAL_DAYS).toBe(14);
    const start = new Date("2026-12-01T08:00:00Z");
    const window = trialWindow(start);
    expect(window.start).toEqual(start);
    expect(window.end.getTime() - window.start.getTime()).toBe(14 * DAY_MS);
  });

  it("gives the trial the Lite capability set", () => {
    expect(planEntitlements("trial")).toEqual(planEntitlements("basic"));
  });
});
