import { describe, expect, it } from "vitest";
import {
  addBillingDuration,
  addBillingInterval,
  assertIntervalCount,
  BILLING_INTERVALS,
  billingDurationLabel,
  billingDurationPeriod,
  checkoutDisclosure,
  CUSTOMER_BILLING_INTERVALS,
  DomainError,
  MAX_INTERVAL_COUNT,
  planAmountUsdMinor,
  planDurationAmountUsdMinor,
  seatAmountUsdMinor,
  seatDurationAmountUsdMinor,
  usdMinorToUgx,
} from "@medveris/domain";

/** Spec §8: N days, weeks, months or years, priced as the unit rate times N. */
describe("flexible subscription durations", () => {
  const iso = (value: Date) => value.toISOString();

  describe("periods", () => {
    it("adds whole days and weeks as exact 24-hour multiples", () => {
      const start = new Date("2026-12-06T09:30:00.000Z");
      expect(iso(addBillingDuration(start, "daily", 1))).toBe("2026-12-07T09:30:00.000Z");
      expect(iso(addBillingDuration(start, "daily", 10))).toBe("2026-12-16T09:30:00.000Z");
      expect(iso(addBillingDuration(start, "weekly", 3))).toBe("2026-12-27T09:30:00.000Z");
      expect(iso(addBillingDuration(start, "daily", 366))).toBe("2027-12-07T09:30:00.000Z");
    });

    it("crosses year boundaries and leap days by the calendar", () => {
      expect(iso(addBillingDuration(new Date("2027-12-20T00:00:00Z"), "daily", 20))).toBe("2028-01-09T00:00:00.000Z");
      // 2028 is a leap year: 28 Feb + 1 day is 29 Feb.
      expect(iso(addBillingDuration(new Date("2028-02-28T00:00:00Z"), "daily", 1))).toBe("2028-02-29T00:00:00.000Z");
    });

    it("applies months once for the whole duration, so a month-end start keeps its day where it can", () => {
      const jan31 = new Date("2026-01-31T10:00:00.000Z");
      // Stepping month by month would give 28 March; adding two months at once gives 31 March.
      expect(iso(addBillingDuration(jan31, "monthly", 2))).toBe("2026-03-31T10:00:00.000Z");
      expect(iso(addBillingDuration(jan31, "monthly", 1))).toBe("2026-02-28T10:00:00.000Z");
      expect(iso(addBillingDuration(jan31, "monthly", 13))).toBe("2027-02-28T10:00:00.000Z");
      expect(iso(addBillingDuration(new Date("2027-01-31T00:00:00Z"), "monthly", 13))).toBe("2028-02-29T00:00:00.000Z");
    });

    it("treats years as twelve calendar months and clamps 29 February", () => {
      const leap = new Date("2028-02-29T00:00:00.000Z");
      expect(iso(addBillingDuration(leap, "annually", 1))).toBe("2029-02-28T00:00:00.000Z");
      expect(iso(addBillingDuration(leap, "annually", 4))).toBe("2032-02-29T00:00:00.000Z");
      expect(iso(addBillingDuration(new Date("2026-12-06T00:00:00Z"), "annually", 2))).toBe("2028-12-06T00:00:00.000Z");
    });

    it("keeps quarterly as three months per count for existing callers", () => {
      const start = new Date("2026-01-31T00:00:00.000Z");
      expect(iso(addBillingDuration(start, "quarterly", 2))).toBe(iso(addBillingDuration(start, "monthly", 6)));
    });

    it("is identical to the single-interval functions when the count is one", () => {
      const start = new Date("2026-05-31T23:00:00.000Z");
      for (const interval of BILLING_INTERVALS) {
        expect(iso(addBillingDuration(start, interval))).toBe(iso(addBillingInterval(start, interval)));
      }
    });

    it("renews back to back without gaps or overlaps", () => {
      // Two consecutive 10-day periods end where one 20-day period ends.
      const start = new Date("2026-12-06T00:00:00.000Z");
      const first = billingDurationPeriod(start, "daily", 10);
      const second = billingDurationPeriod(first.end, "daily", 10);
      expect(iso(second.start)).toBe(iso(first.end));
      expect(iso(second.end)).toBe(iso(addBillingDuration(start, "daily", 20)));
    });
  });

  describe("counts", () => {
    it("accepts every whole count from 1 to the interval maximum", () => {
      for (const interval of BILLING_INTERVALS) {
        expect(assertIntervalCount(interval, 1)).toBe(1);
        expect(assertIntervalCount(interval, MAX_INTERVAL_COUNT[interval])).toBe(MAX_INTERVAL_COUNT[interval]);
      }
    });

    it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])("rejects %s", (count) => {
      expect(() => assertIntervalCount("daily", count)).toThrow(DomainError);
      expect(() => addBillingDuration(new Date(), "monthly", count)).toThrow(DomainError);
    });

    it("rejects a count above the interval maximum with a usable message", () => {
      expect(() => assertIntervalCount("annually", 6)).toThrow("Choose between 1 and 5 years");
      expect(() => assertIntervalCount("monthly", 37)).toThrow("Choose between 1 and 36 months");
    });

    it("keeps every maximum inside the database check (1..366)", () => {
      for (const interval of BILLING_INTERVALS) expect(MAX_INTERVAL_COUNT[interval]).toBeLessThanOrEqual(366);
    });

    it("offers customers days, weeks, months and years", () => {
      expect([...CUSTOMER_BILLING_INTERVALS]).toEqual(["daily", "weekly", "monthly", "annually"]);
    });
  });

  describe("amounts: unit rate times count", () => {
    it("multiplies the one-interval plan amount, with no extra rounding", () => {
      // Standard plan, USD 30.00 a month: the daily rate rounds up once (98.63 -> 99 cents), then x10.
      expect(planAmountUsdMinor(3000, "daily")).toBe(99);
      expect(planDurationAmountUsdMinor(3000, "daily", 10)).toBe(990);
      expect(planDurationAmountUsdMinor(3000, "weekly", 3)).toBe(planAmountUsdMinor(3000, "weekly") * 3);
      expect(planDurationAmountUsdMinor(3000, "monthly", 6)).toBe(18000);
      expect(planDurationAmountUsdMinor(3000, "annually", 2)).toBe(72000);
      expect(planDurationAmountUsdMinor(3000, "quarterly", 2)).toBe(planDurationAmountUsdMinor(3000, "monthly", 6));
    });

    it("multiplies the per-seat product the same way", () => {
      expect(seatDurationAmountUsdMinor(12, "weekly", 4)).toBe(seatAmountUsdMinor(12) * 4);
    });

    it("equals the single-interval amount when the count is one", () => {
      for (const interval of BILLING_INTERVALS) {
        expect(planDurationAmountUsdMinor(3000, interval, 1)).toBe(planAmountUsdMinor(3000, interval));
      }
    });

    it("rounds the converted UGX total once, never per unit", () => {
      const total = planDurationAmountUsdMinor(3000, "daily", 10); // USD 9.90
      expect(usdMinorToUgx(total, 3712.5)).toBe(36800); // 36,753.75 rounded up to the next UGX 100
      // Rounding each day separately would overcharge: 10 x ceil(3,675.38 / 100) x 100 = 37,000.
      expect(10 * usdMinorToUgx(99, 3712.5)).toBe(37000);
    });

    it("refuses an invalid count before pricing", () => {
      expect(() => planDurationAmountUsdMinor(3000, "annually", 6)).toThrow(DomainError);
    });
  });

  describe("wording shown before payment", () => {
    it("labels durations in words", () => {
      expect(billingDurationLabel("daily", 1)).toBe("1 day");
      expect(billingDurationLabel("daily", 10)).toBe("10 days");
      expect(billingDurationLabel("weekly", 3)).toBe("3 weeks");
      expect(billingDurationLabel("annually", 2)).toBe("2 years");
    });

    const base = {
      product: "Medveris workspace access", seats: 5, amountUsdMinor: 990, amountUgx: 36800,
      periodStart: new Date("2026-12-06T00:00:00Z"), periodEnd: new Date("2026-12-16T00:00:00Z"),
      rate: 3712.5, rateSource: "provider", rateTimestamp: null, minUgx: 500, planName: "Standard",
    } as const;

    it("states the duration, the total and the unit rate times the count", () => {
      const text = checkoutDisclosure({ ...base, interval: "daily", count: 10, unitAmountUsdMinor: 99 });
      expect(text).toContain("Standard plan for 10 days.");
      expect(text).toContain("UGX 36,800 for 10 days");
      expect(text).toContain("USD 0.99 per day × 10");
      expect(text).toContain("2026-12-06 to 2026-12-16");
    });

    it("states the local unit price when an administrator price applies", () => {
      const text = checkoutDisclosure({
        ...base, interval: "monthly", count: 3, amountUgx: 330000, amountUsdMinor: 9000,
        rateSource: "plan-local-price", unitAmountUsdMinor: 3000, unitAmountUgx: 110000,
      });
      expect(text).toContain("UGX 330,000 for 3 months");
      expect(text).toContain("UGX 110,000 per month × 3");
    });

    it("keeps the single-interval wording unchanged", () => {
      const text = checkoutDisclosure({ ...base, interval: "monthly" });
      expect(text).toContain("Standard plan for one month.");
      expect(text).not.toContain("×");
    });
  });
});
