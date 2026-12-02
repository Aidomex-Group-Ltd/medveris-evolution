import { describe, expect, it } from "vitest";
import {
  addBillingInterval,
  BILLING_INTERVALS,
  billingIntervalPeriod,
  checkoutDisclosure,
  exchangeRateIsStaleHours,
  roundUgx,
  SEAT_PRICE_USD_MINOR,
  seatAmountUsdMinor,
  ugxRoundingLabel,
  usdMinorToUgx,
} from "@medveris/domain";

describe("subscription billing intervals", () => {
  it("offers exactly the five advertised intervals", () => {
    expect([...BILLING_INTERVALS]).toEqual(["daily", "weekly", "monthly", "quarterly", "annually"]);
  });

  it("advances each interval by its calendar length", () => {
    const start = new Date("2026-01-31T10:00:00.000Z");
    expect(addBillingInterval(start, "daily").toISOString()).toBe("2026-02-01T10:00:00.000Z");
    expect(addBillingInterval(start, "weekly").toISOString()).toBe("2026-02-07T10:00:00.000Z");
    expect(addBillingInterval(start, "monthly").toISOString()).toBe("2026-02-28T10:00:00.000Z");
    expect(addBillingInterval(start, "quarterly").toISOString()).toBe("2026-04-30T10:00:00.000Z");
    expect(addBillingInterval(start, "annually").toISOString()).toBe("2027-01-31T10:00:00.000Z");
  });

  it("builds a strictly increasing period for every interval", () => {
    for (const interval of BILLING_INTERVALS) {
      const period = billingIntervalPeriod(new Date("2026-03-01T00:00:00.000Z"), interval);
      expect(period.end.getTime()).toBeGreaterThan(period.start.getTime());
    }
  });

  it("charges USD 0.50 per active user and rejects an empty account", () => {
    expect(SEAT_PRICE_USD_MINOR).toBe(50);
    expect(seatAmountUsdMinor(1)).toBe(50);
    expect(seatAmountUsdMinor(6)).toBe(300);
    expect(() => seatAmountUsdMinor(0)).toThrow(/at least one active user/);
    expect(() => seatAmountUsdMinor(2.5)).toThrow();
  });

  it("converts to payable shillings, rounding up to the nearest UGX 100 by default", () => {
    expect(usdMinorToUgx(300, 3800)).toBe(11_400);
    expect(usdMinorToUgx(50, 3811.37)).toBe(2_000);
    expect(() => usdMinorToUgx(50, 0)).toThrow();
    expect(() => usdMinorToUgx(0, 3800)).toThrow();
    expect(() => usdMinorToUgx(-50, 3800)).toThrow();
  });

  it("supports whole-shilling and nearest-step rounding", () => {
    expect(usdMinorToUgx(50, 3811.37, { mode: "up", step: 1 })).toBe(1_906);
    expect(usdMinorToUgx(50, 3811.37, { mode: "nearest", step: 100 })).toBe(1_900);
    expect(roundUgx(1_901, { mode: "up", step: 100 })).toBe(2_000);
    expect(roundUgx(1_949, { mode: "nearest", step: 100 })).toBe(1_900);
    expect(roundUgx(1_950, { mode: "nearest", step: 100 })).toBe(2_000);
    expect(ugxRoundingLabel({ mode: "up", step: 100 })).toBe("rounded up to the nearest UGX 100");
    expect(ugxRoundingLabel({ mode: "nearest", step: 1 })).toBe("rounded to the nearest shilling");
  });

  it("treats a rate older than FX_MAX_AGE_HOURS as stale at the boundary", () => {
    const now = new Date("2026-10-30T12:00:00.000Z");
    expect(exchangeRateIsStaleHours(new Date("2026-10-30T11:59:59.000Z"), now, 24)).toBe(false);
    expect(exchangeRateIsStaleHours(new Date("2026-10-29T12:00:00.000Z"), now, 24)).toBe(false);
    expect(exchangeRateIsStaleHours(new Date("2026-10-29T11:59:59.999Z"), now, 24)).toBe(true);
    expect(exchangeRateIsStaleHours(now, now, 0)).toBe(true);
  });

  it("discloses the UGX amount, interval, dates, manual renewal and minimum before payment", () => {
    const disclosure = checkoutDisclosure({
      product: "Medveris workspace access",
      seats: 4,
      interval: "quarterly",
      amountUgx: 22_800,
      amountUsdMinor: 200,
      periodStart: new Date("2026-11-01T00:00:00.000Z"),
      periodEnd: new Date("2027-02-01T00:00:00.000Z"),
      rate: 3800,
      rateSource: "openexchangerates",
      rateTimestamp: new Date("2026-10-30T10:00:00.000Z"),
      minUgx: 500,
    });
    expect(disclosure).toContain("4 active users");
    expect(disclosure).toContain("UGX 22,800");
    expect(disclosure).toContain("USD 2.00");
    expect(disclosure).toContain("2026-11-01 to 2027-02-01");
    expect(disclosure).toContain("Renewal is manual");
    expect(disclosure).toContain("never charge your phone automatically");
    expect(disclosure).toContain("UGX 500");
  });
});
