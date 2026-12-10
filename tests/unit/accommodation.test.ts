import { describe, expect, it } from "vitest";
import { accommodationCharge, bedStatusNeedsReason, calculateNights, DEFAULT_ACCOMMODATION_TIERS, stayCharges } from "@medveris/domain";

// Cases carried over from the HMS accommodation_math tests.
describe("nights and charges", () => {
  it("bills any started night, with a one-night minimum", () => {
    const admitted = new Date("2026-12-01T10:00:00Z");
    expect(calculateNights(admitted, new Date("2026-12-01T18:00:00Z"))).toBe(1);
    expect(calculateNights(admitted, new Date("2026-12-02T09:59:00Z"))).toBe(1);
    expect(calculateNights(admitted, new Date("2026-12-02T10:01:00Z"))).toBe(2);
    expect(calculateNights(admitted, new Date("2026-12-04T10:00:00Z"))).toBe(3);
    expect(calculateNights(admitted, admitted)).toBe(1);
    expect(calculateNights(admitted, new Date("2026-11-30T10:00:00Z"))).toBe(1);
    expect(calculateNights(null, new Date())).toBe(0);
    expect(calculateNights("2026-12-04 12:00:00", "2026-12-05 12:00:01")).toBe(2);
  });

  it("multiplies the nightly rate by whole nights", () => {
    expect(accommodationCharge(30000, 3)).toBe(90000);
    expect(accommodationCharge(100000, 2)).toBe(200000);
    expect(accommodationCharge(30000, 0)).toBe(0);
    expect(accommodationCharge(0, 3)).toBe(0);
  });

  it("offers the three HMS tiers", () => {
    expect(DEFAULT_ACCOMMODATION_TIERS.map((tier) => [tier.code, tier.nightlyRate])).toEqual([["BASIC", 30000], ["STANDARD", 40000], ["PREMIUM", 100000]]);
  });
});

describe("stay periods", () => {
  it("bills the old rate for nights before a category change", () => {
    const stay = stayCharges([
      { startedAt: "2026-12-01T10:00:00Z", endedAt: "2026-12-03T10:00:00Z", nightlyRate: 30000 },
      { startedAt: "2026-12-03T10:00:00Z", endedAt: "2026-12-03T18:00:00Z", nightlyRate: 100000 },
    ]);
    expect(stay.periods.map((row) => [row.nights, row.amount])).toEqual([[2, 60000], [1, 100000]]);
    expect(stay).toMatchObject({ nights: 3, total: 160000 });
  });

  it("does not bill a second night for a same-night move to another tier", () => {
    const stay = stayCharges([
      { startedAt: "2026-12-01T10:00:00Z", endedAt: "2026-12-01T14:00:00Z", nightlyRate: 30000 },
      { startedAt: "2026-12-01T14:00:00Z", endedAt: "2026-12-01T20:00:00Z", nightlyRate: 40000 },
    ]);
    expect(stay).toMatchObject({ nights: 1, total: 30000 });
  });

  it("runs an open period to the quote time", () => {
    const stay = stayCharges([{ startedAt: "2026-12-01T10:00:00Z", endedAt: null, nightlyRate: 40000 }], new Date("2026-12-03T11:00:00Z"));
    expect(stay).toMatchObject({ nights: 3, total: 120000 });
  });
});

describe("beds", () => {
  it("needs a reason to take a bed out of use", () => {
    expect(bedStatusNeedsReason("unavailable")).toBe(true);
    expect(bedStatusNeedsReason("available")).toBe(false);
  });
});
