import { describe, expect, it } from "vitest";
import {
  PACKAGES,
  canonicalPackage,
  packageAmountUgx,
  packageCatalogueIssues,
  packageCheckoutDisclosure,
  publishedPackagePriceUgx,
} from "@medveris/domain";

/**
 * The canonical catalogue is the single source of commercial package pricing. These tests pin the
 * exact published prices and prove that persisted plan rows which disagree fail safely.
 */
describe("package price single source of truth", () => {
  it("publishes exactly three packages at the fixed UGX prices and account limits", () => {
    expect(PACKAGES.map((entry) => [entry.code, entry.monthlyPriceUgx, entry.seatLimit])).toEqual([
      ["basic", 20_000, 4],
      ["standard", 50_000, 10],
      ["advanced", 100_000, 30],
    ]);
  });

  it("resolves package codes, including the Professional alias, and rejects non-packages", () => {
    expect(canonicalPackage("basic")?.name).toBe("Medveris Lite");
    expect(canonicalPackage("standard")?.monthlyPriceUgx).toBe(50_000);
    expect(canonicalPackage("advanced")?.name).toBe("Medveris Pro");
    expect(canonicalPackage("professional")?.code).toBe("advanced");
    expect(canonicalPackage("trial")).toBeNull();
    expect(canonicalPackage("enterprise")).toBeNull();
    expect(canonicalPackage(null)).toBeNull();
  });

  it("returns the canonical price and refuses unknown codes", () => {
    expect(publishedPackagePriceUgx("basic")).toBe(20_000);
    expect(publishedPackagePriceUgx("professional")).toBe(100_000);
    expect(() => publishedPackagePriceUgx("enterprise")).toThrow(/commercial package/);
  });

  it("detects a missing, mismatched, misnamed or duplicated persisted package", () => {
    const good = [
      { code: "basic", name: "Medveris Lite", monthlyPriceUgx: 20_000 },
      { code: "standard", name: "Medveris Standard", monthlyPriceUgx: 50_000 },
      { code: "advanced", name: "Medveris Pro", monthlyPriceUgx: 100_000 },
    ];
    expect(packageCatalogueIssues(good)).toEqual([]);

    expect(packageCatalogueIssues(good.slice(1)).join(" ")).toMatch(/Lite.*no approved/);

    const wrongPrice = good.map((row) => row.code === "standard" ? { ...row, monthlyPriceUgx: 30_000 } : row);
    expect(packageCatalogueIssues(wrongPrice).join(" ")).toMatch(/Standard.*30000.*50000/);

    const missingPrice = good.map((row) => row.code === "advanced" ? { ...row, monthlyPriceUgx: null } : row);
    expect(packageCatalogueIssues(missingPrice).join(" ")).toMatch(/Pro.*no price/);

    const wrongName = good.map((row) => row.code === "basic" ? { ...row, name: "Basic" } : row);
    expect(packageCatalogueIssues(wrongName).join(" ")).toMatch(/published as "Basic"/);

    const duplicated = [...good, { code: "standard", name: "Medveris Standard", monthlyPriceUgx: 50_000 }];
    expect(packageCatalogueIssues(duplicated).join(" ")).toMatch(/Standard.*2 approved/);
  });

  it("prices durations with integer whole-shilling arithmetic from the catalogue", () => {
    expect(packageAmountUgx("basic", "monthly")).toBe(20_000);
    expect(packageAmountUgx("standard", "monthly", 3)).toBe(150_000);
    expect(packageAmountUgx("advanced", "quarterly")).toBe(300_000);
    expect(packageAmountUgx("advanced", "annually")).toBe(1_200_000);
    expect(packageAmountUgx("standard", "monthly", 2)).toBe(100_000);
    for (const amount of [packageAmountUgx("basic", "daily"), packageAmountUgx("basic", "weekly")]) {
      expect(Number.isInteger(amount)).toBe(true);
      expect(amount).toBeGreaterThan(0);
    }
    expect(() => packageAmountUgx("enterprise", "monthly")).toThrow(/commercial package/);
  });

  it("discloses a package only in UGX, without a USD amount or exchange rate", () => {
    const disclosure = packageCheckoutDisclosure({
      product: "Medveris workspace access",
      planName: "Medveris Standard",
      interval: "monthly",
      count: 2,
      unitAmountUgx: 50_000,
      amountUgx: 100_000,
      periodStart: new Date("2026-12-10T00:00:00Z"),
      periodEnd: new Date("2027-02-10T00:00:00Z"),
      minUgx: 500,
    });
    expect(disclosure).toContain("UGX 100,000");
    expect(disclosure).toContain("UGX 50,000 per month × 2");
    expect(disclosure).not.toMatch(/USD|exchange rate|converted/i);
  });
});
