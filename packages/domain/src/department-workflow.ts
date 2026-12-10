import { depositRequired } from "./care-billing.js";
import { evaluateClearance, planStanding, type ClearanceException, type CreditCover, type InsuranceCover, type PlanInstallment } from "./clearance.js";
import { DomainError } from "./errors.js";
import type { DepartmentRequestRoutingCode, DepartmentRequestStatus } from "./workflow.js";

/**
 * Department-specific stages on top of the shared request lifecycle (spec §5).
 *
 * The coarse status (requested → accepted → in-progress → completed) stays authoritative for
 * queues, escalation and reporting. A stage adds the department's own wording for the operational
 * steps that have no clinical record of their own ("patient received", "sample collected").
 *
 * Stages that are clinical facts are never settable here: "report verified" comes only from a
 * final radiology report and "results verified" only from a final lab result. Letting a queue
 * click claim them would create a second source of truth and bypass professional sign-off.
 *
 * Consultation is the encounter workflow (arrived → triaged → in-progress → completed, plus
 * follow-ups), not a department request, so it has no stages here.
 */

export interface DepartmentStage {
  code: string;
  label: string;
  /** The coarse status this stage belongs to; setting the stage moves the request there. */
  status: Extract<DepartmentRequestStatus, "accepted" | "in-progress">;
}

export const DEPARTMENT_STAGES: Partial<Record<DepartmentRequestRoutingCode, readonly DepartmentStage[]>> = {
  imaging: [
    { code: "patient-received", label: "Patient received", status: "accepted" },
    { code: "examination-in-progress", label: "Examination in progress", status: "in-progress" },
  ],
  laboratory: [
    { code: "sample-collected", label: "Sample collected", status: "in-progress" },
    { code: "processing", label: "Processing", status: "in-progress" },
  ],
  pharmacy: [
    { code: "processing", label: "Processing", status: "accepted" },
    { code: "dispensing", label: "Dispensing", status: "in-progress" },
  ],
};

/** The department's own words for the coarse statuses (spec §5 workflow lists). */
const STATUS_LABELS: Partial<Record<DepartmentRequestRoutingCode, Partial<Record<DepartmentRequestStatus, string>>>> = {
  imaging: { requested: "Request pending", accepted: "Accepted", "in-progress": "Examination in progress", completed: "Examination completed" },
  laboratory: { requested: "Request pending", accepted: "Accepted", "in-progress": "Processing", completed: "Completed" },
  pharmacy: { requested: "Dispensing request", accepted: "Processing", "in-progress": "Dispensing", completed: "Dispensed" },
};

const GENERIC_STATUS_LABELS: Record<DepartmentRequestStatus, string> = {
  requested: "Requested", accepted: "Accepted", "in-progress": "In progress", completed: "Completed", declined: "Declined", cancelled: "Cancelled",
};

export function stagesFor(routingCode: string): readonly DepartmentStage[] {
  return DEPARTMENT_STAGES[routingCode as DepartmentRequestRoutingCode] ?? [];
}

/** The stage definition, or a domain error that names the stages the department does have. */
export function resolveStage(routingCode: string, code: string): DepartmentStage {
  const stage = stagesFor(routingCode).find((candidate) => candidate.code === code);
  if (!stage) {
    const options = stagesFor(routingCode).map((candidate) => candidate.code);
    throw new DomainError(options.length
      ? `This department's stages are: ${options.join(", ")}`
      : "This department has no separate stages; use the request status");
  }
  return stage;
}

/** Facts read from the canonical clinical records linked to a request, when there are any. */
export interface ClinicalProgress {
  /** service_orders.status for the linked order. */
  orderStatus?: string | null;
  /** Most advanced radiology report status for the linked order. */
  reportStatus?: string | null;
  /** True when every result on the linked order is final (verified). */
  resultsFinal?: boolean | null;
}

/**
 * The single label a queue shows. Terminal statuses win; then a verified clinical fact; then the
 * operational stage; then the department's wording for the status.
 */
export function departmentStageLabel(input: {
  routingCode: string;
  status: DepartmentRequestStatus | string;
  stage?: string | null;
  clinical?: ClinicalProgress | null;
}): string {
  const status = input.status as DepartmentRequestStatus;
  if (status === "declined" || status === "cancelled") return GENERIC_STATUS_LABELS[status];
  const clinical = input.clinical ?? {};
  if (input.routingCode === "imaging" && clinical.reportStatus) {
    if (clinical.reportStatus === "final" || clinical.reportStatus === "corrected") return "Report verified";
    if (clinical.reportStatus === "draft" || clinical.reportStatus === "preliminary") return "Report pending verification";
  }
  if (input.routingCode === "laboratory") {
    if (clinical.resultsFinal) return "Results verified";
    if (clinical.orderStatus === "resulted") return "Results available";
  }
  if (status !== "completed" && input.stage) {
    const stage = stagesFor(input.routingCode).find((candidate) => candidate.code === input.stage);
    if (stage) return stage.label;
  }
  return STATUS_LABELS[input.routingCode as DepartmentRequestRoutingCode]?.[status] ?? GENERIC_STATUS_LABELS[status] ?? String(status);
}

// ---------------------------------------------------------------- pay before service (spec §7)

/** Priorities that never wait for payment (owner decision 2026-12-06); each bypass is audited. */
export const PREPAYMENT_BYPASS_PRIORITIES = ["urgent", "emergency"] as const;

export type PaymentClearance =
  | "not-required"
  | "cleared"
  | "awaiting-payment"
  | "no-invoice"
  | "pending-insurance"
  | "urgent-bypass"
  | "overridden"
  | "insurance-authorized"
  | "credit-authorized"
  | "payment-plan"
  | "exception";

/** Clearances recorded on the request when a cover (rather than payment) let the service start. */
export const COVER_CLEARANCES = ["insurance-authorized", "credit-authorized", "payment-plan", "exception"] as const;

export interface PaymentClearanceInput {
  routingCode: string;
  priority: string;
  /** Departments where the facility requires payment before service. */
  prepaymentRoutingCodes: readonly string[];
  /** The facility deposit percentage; 100 means full payment. */
  depositPercent: number;
  /** Linked invoice total and net paid, or null when no invoice is linked. */
  invoice: { total: number; paid: number; currency: string } | null;
  /** A recorded finance/administrator override for this request. */
  overridden: boolean;
}

/**
 * Whether a request may start. Payment is required only when the facility switched it on for this
 * department with a deposit above zero. Urgent and emergency work always proceeds; a recorded
 * override clears a routine request; otherwise the linked invoice must have at least the deposit paid.
 */
export function paymentClearance(input: PaymentClearanceInput): PaymentClearance {
  const required = input.prepaymentRoutingCodes.includes(input.routingCode) && input.depositPercent > 0;
  if (!required) return "not-required";
  if (input.overridden) return "overridden";
  if ((PREPAYMENT_BYPASS_PRIORITIES as readonly string[]).includes(input.priority)) return "urgent-bypass";
  if (!input.invoice) return "no-invoice";
  const due = depositRequired(input.invoice.total, input.depositPercent, input.invoice.currency);
  return input.invoice.paid + 1e-9 >= due ? "cleared" : "awaiting-payment";
}

export function paymentClearanceBlocksStart(clearance: PaymentClearance): boolean {
  return clearance === "awaiting-payment" || clearance === "no-invoice" || clearance === "pending-insurance";
}

/** Covers that can clear a request beyond its invoice payments (from app.department_request_cover_facts). */
export interface ClearanceCoverFacts {
  insurance: (InsuranceCover & { id: string }) | null;
  credit: (CreditCover & { id: string }) | null;
  exception: (ClearanceException & { id: string }) | null;
  plan: { id: string; deposit: number; installments: PlanInstallment[] } | null;
}

export interface ResolvedClearance {
  clearance: PaymentClearance;
  /** The cover to record on the request when it starts, if one cleared it. */
  cover: { kind: "insurance" | "credit" | "plan" | "exception"; id: string; amount: number } | null;
}

/**
 * The pay-before-service decision with every way a request can clear (HMS evaluation order). The
 * deposit rule from paymentClearance() decides first; a request it blocks may still clear through an
 * active exception, an insurer authorization, treatment credit or an up-to-date installment plan.
 * One request records one cover: insurance and credit are not split across a single request.
 */
export function resolvePaymentClearance(input: PaymentClearanceInput & { recorded?: string | null; covers?: ClearanceCoverFacts | null; today?: string; now?: Date }): ResolvedClearance {
  if (input.recorded && (COVER_CLEARANCES as readonly string[]).includes(input.recorded)) {
    return { clearance: input.recorded as PaymentClearance, cover: null };
  }
  const base = paymentClearance(input);
  if (!paymentClearanceBlocksStart(base) || !input.covers) return { clearance: base, cover: null };
  const covers = input.covers;
  const now = input.now ?? new Date();
  const required = input.invoice ? depositRequired(input.invoice.total, input.depositPercent, input.invoice.currency) : 0;
  const common = { hasInvoice: input.invoice !== null, total: required, paid: input.invoice?.paid ?? 0, serviceType: input.routingCode, now };

  if (covers.exception) {
    const decision = evaluateClearance({ ...common, exception: covers.exception });
    if (decision.decision === "cleared") {
      return { clearance: "exception", cover: { kind: "exception", id: covers.exception.id, amount: Math.max(required - (input.invoice?.paid ?? 0), 0) } };
    }
  }
  if (covers.insurance) {
    const decision = evaluateClearance({ ...common, insurance: covers.insurance });
    if (decision.decision === "cleared") return { clearance: "insurance-authorized", cover: { kind: "insurance", id: covers.insurance.id, amount: decision.amountInsured } };
  }
  if (covers.credit) {
    const decision = evaluateClearance({ ...common, credit: covers.credit });
    if (decision.decision === "cleared") return { clearance: "credit-authorized", cover: { kind: "credit", id: covers.credit.id, amount: decision.amountCredit } };
  }
  if (covers.plan && input.invoice) {
    const standing = planStanding({
      deposit: covers.plan.deposit, installments: covers.plan.installments, netPaid: input.invoice.paid,
      today: input.today ?? now.toISOString().slice(0, 10),
    });
    if (standing.onTrack) return { clearance: "payment-plan", cover: { kind: "plan", id: covers.plan.id, amount: 0 } };
  }
  if (covers.insurance && ["requested", "eligibility_verified"].includes(covers.insurance.status)) return { clearance: "pending-insurance", cover: null };
  return { clearance: base, cover: null };
}

/** The message a department sees when it tries to start work that is not cleared. */
export function paymentClearanceMessage(clearance: PaymentClearance, depositPercent: number): string {
  const amount = depositPercent >= 100 ? "full payment" : `a ${depositPercent}% deposit`;
  if (clearance === "no-invoice") return `This department needs ${amount} before the service starts. Link the patient's invoice to this request first.`;
  if (clearance === "awaiting-payment") return `This department needs ${amount} before the service starts. Take the payment, or ask finance to record an override.`;
  if (clearance === "pending-insurance") return `This department needs ${amount} before the service starts. The insurer has not authorized it yet; finance can record the decision.`;
  return "";
}

/** Statuses that start or deliver the service, so they need payment clearance. */
export const SERVICE_START_STATUSES: readonly DepartmentRequestStatus[] = ["in-progress", "completed"];
