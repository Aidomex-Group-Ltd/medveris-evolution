import { describe, expect, it } from "vitest";
import { formatMinor, parseMajorInCurrency, prorateUpgradeMinor } from "@medveris/domain";

describe("subscription charge currency", () => {
  it("parses a UGX amount as whole shillings, never as cents", () => {
    expect(parseMajorInCurrency("20000", "UGX")).toBe(20_000);
    expect(parseMajorInCurrency(" 50000 ", "UGX")).toBe(50_000);
    expect(parseMajorInCurrency("100000", "UGX")).toBe(100_000);
  });

  it("parses a two-decimal currency in its own minor units", () => {
    expect(parseMajorInCurrency("15", "USD")).toBe(1_500);
    expect(parseMajorInCurrency("15.5", "USD")).toBe(1_550);
    expect(parseMajorInCurrency("15.50", "USD")).toBe(1_550);
  });

  it("refuses fractional shillings and malformed amounts", () => {
    expect(() => parseMajorInCurrency("20000.50", "UGX")).toThrow();
    expect(() => parseMajorInCurrency("", "UGX")).toThrow();
    expect(() => parseMajorInCurrency("1,000", "UGX")).toThrow();
    expect(() => parseMajorInCurrency("15.555", "USD")).toThrow();
  });

  it("formats UGX without decimals and USD with two places", () => {
    expect(formatMinor(20_000, "UGX")).toBe("UGX 20,000");
    expect(formatMinor(100_000, "UGX")).toBe("UGX 100,000");
    expect(formatMinor(1_500, "USD")).toBe("USD 15.00");
  });

  it("prorates an upgrade in whole shillings without floating point drift", () => {
    const period = { start: new Date("2026-12-01T00:00:00Z"), end: new Date("2027-01-01T00:00:00Z") };
    const at = new Date("2026-12-16T00:00:00Z"); // half the period
    const prorated = prorateUpgradeMinor({ oldMonthlyMinor: 20_000, newMonthlyMinor: 100_000, period, at });
    expect(Number.isInteger(prorated)).toBe(true);
    expect(prorated).toBeGreaterThan(0);
    expect(prorated).toBeLessThanOrEqual(80_000);
  });
});
