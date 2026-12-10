import { describe, expect, it } from "vitest";
import { evaluateClearance, planSchedule, planStanding, validateExceptionExpiry } from "@medveris/domain";

// Cases carried over from the HMS finance_rules tests, thresholds unchanged.
const inHour = () => new Date(Date.now() + 3_600_000).toISOString();
const hourAgo = () => new Date(Date.now() - 3_600_000).toISOString();

describe("evaluateClearance", () => {
  it("blocks an unbilled service and clears a fully paid one", () => {
    expect(evaluateClearance({ hasInvoice: false, total: 0, paid: 0 })).toMatchObject({ status: "UNBILLED", decision: "blocked" });
    expect(evaluateClearance({ hasInvoice: true, total: 20000, paid: 20000 })).toMatchObject({ status: "CLEARED", decision: "cleared", amountDue: 0 });
  });

  it("keeps the exact balance on a partial payment, and an unverified payment is not clearance", () => {
    expect(evaluateClearance({ hasInvoice: true, total: 20000, paid: 5000 })).toMatchObject({ status: "PARTIALLY_PAID", amountDue: 15000, decision: "blocked" });
    expect(evaluateClearance({ hasInvoice: true, total: 20000, paid: 0, unverified: 20000 })).toMatchObject({ status: "PAYMENT_PENDING_VERIFICATION", amountDue: 20000 });
    expect(evaluateClearance({ hasInvoice: true, total: 20000, paid: 4000, unverified: 16000 })).toMatchObject({ status: "PARTIALLY_PAID", amountDue: 16000 });
  });

  it("applies insurer authorizations within their scope and limit", () => {
    expect(evaluateClearance({
      hasInvoice: true, total: 30000, paid: 0, serviceType: "laboratory",
      insurance: { status: "authorized", coverageLimit: 50000, usedAmount: 0, scope: ["laboratory"] },
    })).toMatchObject({ status: "INSURANCE_AUTHORIZED", decision: "cleared", amountInsured: 30000 });
    expect(evaluateClearance({
      hasInvoice: true, total: 30000, paid: 5000, serviceType: "procedure",
      insurance: { status: "authorized", coverageLimit: 10000, usedAmount: 0, scope: [] },
    })).toMatchObject({ status: "PARTIALLY_PAID", amountInsured: 10000, amountDue: 15000, decision: "blocked" });
    expect(evaluateClearance({
      hasInvoice: true, total: 8000, paid: 0, serviceType: "pharmacy",
      insurance: { status: "authorized", coverageLimit: 50000, usedAmount: 0, scope: ["laboratory"] },
    }).status).toBe("AWAITING_PAYMENT");
    expect(evaluateClearance({
      hasInvoice: true, total: 8000, paid: 0, serviceType: "imaging",
      insurance: { status: "requested", coverageLimit: 50000, usedAmount: 0, scope: [] },
    }).status).toBe("PENDING_INSURANCE_AUTHORIZATION");
    expect(evaluateClearance({
      hasInvoice: true, total: 8000, paid: 0, serviceType: "imaging",
      insurance: { status: "authorized", coverageLimit: 50000, usedAmount: 0, scope: [], validUntil: hourAgo() },
    }).status).toBe("AWAITING_PAYMENT");
  });

  it("applies treatment credit within its remaining limit", () => {
    expect(evaluateClearance({
      hasInvoice: true, total: 45000, paid: 0, serviceType: "procedure",
      credit: { status: "active", creditLimit: 100000, usedAmount: 20000, scope: ["procedure"] },
    })).toMatchObject({ status: "CREDIT_AUTHORIZED", amountCredit: 45000, decision: "cleared" });
    expect(evaluateClearance({
      hasInvoice: true, total: 45000, paid: 0, serviceType: "procedure",
      credit: { status: "active", creditLimit: 50000, usedAmount: 40000, scope: [] },
    })).toMatchObject({ amountCredit: 10000, amountDue: 35000, decision: "blocked" });
    expect(evaluateClearance({
      hasInvoice: true, total: 12000, paid: 0, serviceType: "imaging",
      credit: { status: "active", creditLimit: 50000, usedAmount: 0, scope: ["pharmacy"] },
    }).status).toBe("AWAITING_PAYMENT");
  });

  it("clears on an active exception, partially on a capped one, and not once expired or revoked", () => {
    expect(evaluateClearance({ hasInvoice: false, total: 0, paid: 0, exception: { kind: "emergency", amount: null, expiresAt: inHour() } }))
      .toMatchObject({ status: "CLEARED", decision: "cleared" });
    expect(evaluateClearance({ hasInvoice: true, total: 10000, paid: 0, exception: { kind: "financial", amount: 4000, expiresAt: inHour() } }))
      .toMatchObject({ status: "PARTIALLY_PAID", amountDue: 6000 });
    expect(evaluateClearance({ hasInvoice: true, total: 9000, paid: 0, exception: { kind: "financial", amount: null, expiresAt: hourAgo() } }).status).toBe("AWAITING_PAYMENT");
    expect(evaluateClearance({ hasInvoice: true, total: 9000, paid: 0, exception: { kind: "financial", amount: null, expiresAt: inHour(), revokedAt: new Date().toISOString() } }).status).toBe("AWAITING_PAYMENT");
  });

  it("clears on a payment plan that is up to date and never clears a void invoice", () => {
    expect(evaluateClearance({ hasInvoice: true, total: 9000, paid: 1000, planOnTrack: true }).status).toBe("ON_APPROVED_PAYMENT_PLAN");
    expect(evaluateClearance({ hasInvoice: true, invoiceStatus: "void", total: 9000, paid: 9000 }).status).toBe("CANCELLED");
  });
});

describe("payment plans", () => {
  it("builds a schedule that sums exactly to the outstanding balance", () => {
    const plan = planSchedule({ total: 100000, initialDeposit: 10000, count: 3, firstDueOn: "2026-01-10", frequency: "monthly" });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.outstanding).toBe(90000);
    expect(plan.installments.map((row) => row.dueOn)).toEqual(["2026-01-10", "2026-02-10", "2026-03-10"]);
    expect(plan.installments.reduce((sum, row) => sum + row.amount, 0)).toBe(90000);
    const uneven = planSchedule({ total: 100000, count: 3, firstDueOn: "2026-01-10" });
    if (uneven.ok) expect(uneven.installments.map((row) => row.amount)).toEqual([33333.33, 33333.33, 33333.34]);
  });

  it("refuses a deposit above the total and impossible counts", () => {
    expect(planSchedule({ total: 5000, initialDeposit: 6000, count: 2, firstDueOn: "2026-01-10" })).toMatchObject({ ok: false, error: expect.stringMatching(/deposit/i) });
    expect(planSchedule({ total: 5000, count: 0, firstDueOn: "2026-01-10" })).toMatchObject({ ok: false, error: expect.stringMatching(/installments/i) });
    expect(planSchedule({ total: 5000, initialDeposit: 5000, count: 2, firstDueOn: "2026-01-10" })).toMatchObject({ ok: false });
  });

  it("allocates invoice payments to the deposit then installments, and finds arrears", () => {
    const installments = [{ sequence: 1, dueOn: "2026-01-10", amount: 30000 }, { sequence: 2, dueOn: "2026-02-10", amount: 30000 }, { sequence: 3, dueOn: "2026-03-10", amount: 30000 }];
    const onTrack = planStanding({ deposit: 10000, installments, netPaid: 40000, today: "2026-02-01" });
    expect(onTrack).toMatchObject({ onTrack: true, arrears: 0, completed: false });
    expect(onTrack.installments.map((row) => row.status)).toEqual(["paid", "upcoming", "upcoming"]);
    const behind = planStanding({ deposit: 10000, installments, netPaid: 45000, today: "2026-02-15" });
    expect(behind).toMatchObject({ onTrack: false, arrears: 25000 });
    expect(behind.installments[1]).toMatchObject({ paid: 5000, status: "overdue" });
    expect(planStanding({ deposit: 10000, installments, netPaid: 100000, today: "2026-01-01" }).completed).toBe(true);
    expect(planStanding({ deposit: 10000, installments, netPaid: 0, today: "2026-01-01" })).toMatchObject({ onTrack: false, arrears: 10000 });
  });
});

describe("exception expiry", () => {
  it("limits emergency exceptions to 24 hours and financial ones to 30 days", () => {
    const now = new Date("2026-12-10T08:00:00Z");
    expect(validateExceptionExpiry("emergency", "2026-12-11T08:00:00Z", now)).toBeNull();
    expect(validateExceptionExpiry("emergency", "2026-12-11T09:00:00Z", now)).toMatch(/24 hours/);
    expect(validateExceptionExpiry("financial", "2027-01-09T08:00:00Z", now)).toBeNull();
    expect(validateExceptionExpiry("financial", "2027-01-10T09:00:00Z", now)).toMatch(/30 days/);
    expect(validateExceptionExpiry("financial", "2026-12-10T07:00:00Z", now)).toMatch(/future/);
  });
});
