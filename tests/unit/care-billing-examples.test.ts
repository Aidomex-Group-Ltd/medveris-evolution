import { describe, expect, it } from "vitest";
import {
  ageingBucket,
  agreementPeriod,
  canonicalPaymentMethod,
  careInvoiceStatus,
  daysPastDue,
  depositRequired,
  dueDateFor,
  formatDocumentNumber,
  instalmentSchedule,
  nextAgreementPeriodStart,
  orderPriceBillable,
  orderPriceSnapshot,
  prorate,
} from "@medveris/domain";

/** Executable form of docs/finance/BILLING_EXAMPLES.md. */
describe("BILL-EX normative examples", () => {
  it("BILL-EX-01 cash visit due on issue and paid", () => {
    expect(dueDateFor("2026-03-10", 0)).toBe("2026-03-10");
    expect(careInvoiceStatus(50_000, 50_000)).toBe("paid");
  });
  it("BILL-EX-02 net-30", () => expect(dueDateFor("2026-01-15", 30)).toBe("2026-02-14"));
  it("BILL-EX-03 partial payment", () => {
    expect(careInvoiceStatus(120_000, 50_000)).toBe("part-paid");
    expect(120_000 - 50_000).toBe(70_000);
  });
  it("BILL-EX-04 deposit", () => expect(depositRequired(250_000, 30, "UGX")).toBe(75_000));
  it("BILL-EX-05 deposit rounds up", () => expect(depositRequired(100_001, 33, "UGX")).toBe(33_001));
  it("BILL-EX-06 UGX instalments", () => expect(instalmentSchedule(100_000, 3, "UGX")).toEqual([33_333, 33_333, 33_334]));
  it("BILL-EX-07 USD instalments", () => expect(instalmentSchedule(100, 3, "USD")).toEqual([33.33, 33.33, 33.34]));
  it("BILL-EX-08 proration", () => {
    expect(prorate(300_000, { start: "2026-04-01", end: "2026-04-30" }, { start: "2026-04-11", end: "2026-04-30" }, "UGX")).toBe(200_000);
  });
  it("BILL-EX-09 proration clipped", () => {
    expect(prorate(300_000, { start: "2026-04-01", end: "2026-04-30" }, { start: "2026-03-15", end: "2026-05-15" }, "UGX")).toBe(300_000);
  });
  it("BILL-EX-10 ageing buckets", () => {
    expect(daysPastDue("2026-03-01", "2026-03-31")).toBe(30);
    expect(ageingBucket("2026-03-01", "2026-03-31")).toBe("1-30");
    expect(daysPastDue("2026-03-01", "2026-05-01")).toBe(61);
    expect(ageingBucket("2026-03-01", "2026-05-01")).toBe("61-90");
  });
  it("BILL-EX-11 not yet due", () => {
    expect(daysPastDue("2026-03-01", "2026-02-20")).toBe(0);
    expect(ageingBucket("2026-03-01", "2026-02-20")).toBe("current");
  });
  it("BILL-EX-12 month-end agreement", () => {
    expect(agreementPeriod("2026-01-31", "monthly")).toEqual({ start: "2026-01-31", end: "2026-02-27" });
    expect(nextAgreementPeriodStart("2026-01-31", "monthly")).toBe("2026-02-28");
  });
  it("BILL-EX-13 refund", () => expect(careInvoiceStatus(50_000, 30_000)).toBe("part-paid"));
  it("BILL-EX-14 reversed payment", () => expect(careInvoiceStatus(50_000, 0)).toBe("open"));
  it("BILL-EX-15 POS document", () => {
    expect(formatDocumentNumber("invoice", 2026, 42)).toBe("INV-2026-000042");
    expect(canonicalPaymentMethod("card")).toBe("manual");
  });
});

describe("care billing guards", () => {
  it("rejects invalid terms, instalments, deposits and periods", () => {
    expect(() => dueDateFor("2026-01-01", 366)).toThrow();
    expect(() => dueDateFor("2026-01-01", 1.5)).toThrow();
    expect(() => instalmentSchedule(100, 0, "UGX")).toThrow();
    expect(() => depositRequired(100, 101, "UGX")).toThrow();
    expect(() => prorate(100, { start: "2026-02-01", end: "2026-01-01" }, { start: "2026-01-01", end: "2026-01-02" }, "UGX")).toThrow();
    expect(() => formatDocumentNumber("receipt", 2026, 0)).toThrow();
  });
  it("prorates zero when the used window misses the period", () => {
    expect(prorate(1000, { start: "2026-04-01", end: "2026-04-30" }, { start: "2026-05-01", end: "2026-05-10" }, "UGX")).toBe(0);
  });
  it("splits always sum to the total", () => {
    for (const [total, count] of [[1, 3], [999_999, 7], [10, 60]] as const) {
      expect(instalmentSchedule(total, count, "UGX").reduce((a, b) => a + b, 0)).toBe(total);
    }
  });
  it("adds quarterly periods with month-end clamping", () => expect(nextAgreementPeriodStart("2026-11-30", "quarterly")).toBe("2027-02-28"));
  it("ages 90+ beyond ninety days", () => expect(ageingBucket("2026-01-01", "2026-06-01")).toBe("90+"));
});

describe("order-time price snapshots", () => {
  it("captures an approved facility price with its currency", () => {
    expect(orderPriceSnapshot({ price: "12000.50", currency: "ugx", priceStatus: "approved" })).toEqual({
      unitPrice: 12000.5, currency: "UGX", priceStatus: "approved", priceSource: "facility-price-list",
    });
  });

  it("marks a test price as non-approved without hiding it", () => {
    const snapshot = orderPriceSnapshot({ price: 5000, currency: "UGX", priceStatus: "test" });
    expect(snapshot.priceStatus).toBe("test");
    expect(orderPriceBillable(snapshot)).toBe(false);
  });

  it("never invents a price for an unpriced or invalid item", () => {
    expect(orderPriceSnapshot(null)).toEqual({ unitPrice: null, currency: null, priceStatus: null, priceSource: "unpriced" });
    expect(orderPriceSnapshot({ price: "", currency: "UGX", priceStatus: "approved" }).unitPrice).toBeNull();
    expect(orderPriceSnapshot({ price: -1, currency: "UGX", priceStatus: "approved" }).unitPrice).toBeNull();
    expect(orderPriceSnapshot({ price: 100, currency: "US", priceStatus: "approved" }).unitPrice).toBeNull();
  });

  it("bills only an approved, complete snapshot", () => {
    expect(orderPriceBillable(orderPriceSnapshot({ price: 100, currency: "UGX", priceStatus: "approved" }))).toBe(true);
    expect(orderPriceBillable(orderPriceSnapshot({ price: 100, currency: "UGX", priceStatus: "test" }))).toBe(false);
    expect(orderPriceBillable(orderPriceSnapshot(null))).toBe(false);
  });
});
