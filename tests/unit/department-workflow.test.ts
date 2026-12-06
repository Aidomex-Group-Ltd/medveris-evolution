import { describe, expect, it } from "vitest";
import {
  departmentStageLabel,
  paymentClearance,
  paymentClearanceBlocksStart,
  paymentClearanceMessage,
  resolveStage,
  stagesFor,
  type PaymentClearanceInput,
} from "@medveris/domain";

describe("department stages (spec §5)", () => {
  it("offers only operational stages; verified results and reports are never settable", () => {
    const codes = ["imaging", "laboratory", "pharmacy"].flatMap((code) => stagesFor(code).map((stage) => stage.code));
    expect(codes).not.toContain("report-verified");
    expect(codes).not.toContain("results-verified");
    expect(() => resolveStage("laboratory", "results-verified")).toThrow(/sample-collected, processing/);
    expect(() => resolveStage("nursing", "anything")).toThrow(/no separate stages/);
  });

  it("maps each stage to the coarse status queues and escalation already use", () => {
    expect(resolveStage("imaging", "patient-received").status).toBe("accepted");
    expect(resolveStage("laboratory", "sample-collected").status).toBe("in-progress");
    expect(resolveStage("pharmacy", "dispensing").status).toBe("in-progress");
  });

  it("labels the queue in the department's own words", () => {
    expect(departmentStageLabel({ routingCode: "imaging", status: "requested" })).toBe("Request pending");
    expect(departmentStageLabel({ routingCode: "laboratory", status: "in-progress", stage: "sample-collected" })).toBe("Sample collected");
    expect(departmentStageLabel({ routingCode: "pharmacy", status: "completed" })).toBe("Dispensed");
    expect(departmentStageLabel({ routingCode: "nursing", status: "in-progress" })).toBe("In progress");
  });

  it("reads verification from the canonical records, not from a stage", () => {
    expect(departmentStageLabel({ routingCode: "imaging", status: "in-progress", stage: "examination-in-progress", clinical: { reportStatus: "draft" } }))
      .toBe("Report pending verification");
    expect(departmentStageLabel({ routingCode: "imaging", status: "completed", clinical: { reportStatus: "final" } })).toBe("Report verified");
    expect(departmentStageLabel({ routingCode: "laboratory", status: "in-progress", clinical: { orderStatus: "resulted", resultsFinal: false } }))
      .toBe("Results available");
    expect(departmentStageLabel({ routingCode: "laboratory", status: "completed", clinical: { resultsFinal: true } })).toBe("Results verified");
  });

  it("never dresses a declined or cancelled request as progress", () => {
    expect(departmentStageLabel({ routingCode: "imaging", status: "declined", clinical: { reportStatus: "final" } })).toBe("Declined");
    expect(departmentStageLabel({ routingCode: "laboratory", status: "cancelled", stage: "processing" })).toBe("Cancelled");
  });
});

describe("pay before service (spec §7, owner decisions 2026-12-06)", () => {
  const base: PaymentClearanceInput = {
    routingCode: "imaging", priority: "routine", prepaymentRoutingCodes: ["imaging", "laboratory"],
    depositPercent: 50, invoice: { total: 100000, paid: 0, currency: "UGX" }, overridden: false,
  };

  it("requires nothing when the department is not on the facility's list or the deposit is zero", () => {
    expect(paymentClearance({ ...base, routingCode: "nursing" })).toBe("not-required");
    expect(paymentClearance({ ...base, depositPercent: 0 })).toBe("not-required");
    expect(paymentClearance({ ...base, prepaymentRoutingCodes: [] })).toBe("not-required");
  });

  it("clears at the deposit percentage of the linked invoice", () => {
    expect(paymentClearance({ ...base, invoice: { total: 100000, paid: 49999, currency: "UGX" } })).toBe("awaiting-payment");
    expect(paymentClearance({ ...base, invoice: { total: 100000, paid: 50000, currency: "UGX" } })).toBe("cleared");
    expect(paymentClearance({ ...base, depositPercent: 100, invoice: { total: 100000, paid: 99999, currency: "UGX" } })).toBe("awaiting-payment");
    expect(paymentClearance({ ...base, depositPercent: 100, invoice: { total: 100000, paid: 100000, currency: "UGX" } })).toBe("cleared");
  });

  it("blocks a routine request with no linked invoice", () => {
    const clearance = paymentClearance({ ...base, invoice: null });
    expect(clearance).toBe("no-invoice");
    expect(paymentClearanceBlocksStart(clearance)).toBe(true);
    expect(paymentClearanceMessage(clearance, 50)).toMatch(/50% deposit.*Link the patient's invoice/);
    expect(paymentClearanceMessage("awaiting-payment", 100)).toMatch(/full payment/);
  });

  it("never holds urgent or emergency work for payment", () => {
    for (const priority of ["urgent", "emergency"]) {
      const clearance = paymentClearance({ ...base, priority, invoice: null });
      expect(clearance).toBe("urgent-bypass");
      expect(paymentClearanceBlocksStart(clearance)).toBe(false);
    }
  });

  it("lets a recorded override clear a routine request", () => {
    expect(paymentClearance({ ...base, invoice: null, overridden: true })).toBe("overridden");
    expect(paymentClearanceBlocksStart("overridden")).toBe(false);
  });
});
