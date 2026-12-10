/**
 * Financial clearance rules ported from the HMS finance rules. A clearance never moves money: it
 * reads verified invoice payments, insurer authorizations, payment plans and exceptions and returns
 * a decision. Department requests use it as the second step of the pay-before-service gate.
 */

const EPS = 0.005;
const round2 = (value: unknown) => Math.round((Number(value) || 0) * 100) / 100;
const max0 = (value: unknown) => Math.max(Number(value) || 0, 0);

export type ClearanceStatus =
  | "UNBILLED" | "AWAITING_PAYMENT" | "PARTIALLY_PAID" | "PENDING_INSURANCE_AUTHORIZATION" | "INSURANCE_AUTHORIZED"
  | "PAYMENT_PENDING_VERIFICATION" | "CLEARED" | "ON_APPROVED_PAYMENT_PLAN" | "CREDIT_AUTHORIZED" | "REFUNDED" | "CANCELLED";

export const CLEARED_STATUSES: readonly ClearanceStatus[] = ["CLEARED", "INSURANCE_AUTHORIZED", "CREDIT_AUTHORIZED", "ON_APPROVED_PAYMENT_PLAN"];

export interface InsuranceCover {
  status: string;
  coverageLimit: number | string;
  usedAmount: number | string;
  /** Department routing codes the authorization covers; empty covers every department. */
  scope: readonly string[];
  validUntil?: string | Date | null;
}

export interface CreditCover {
  status: string;
  creditLimit: number | string;
  usedAmount: number | string;
  scope: readonly string[];
}

export interface ClearanceException {
  kind: "emergency" | "financial";
  /** Null covers the whole outstanding balance. */
  amount: number | string | null;
  expiresAt: string | Date;
  revokedAt?: string | Date | null;
}

export interface ClearanceInput {
  hasInvoice: boolean;
  invoiceStatus?: string | null;
  /** The amount that must be covered before the service starts (the deposit). */
  total: number;
  /** Verified net paid on the invoice. */
  paid: number;
  /** Payments recorded but not yet confirmed (for example a pending mobile money prompt). */
  unverified?: number;
  serviceType?: string | null;
  insurance?: InsuranceCover | null;
  credit?: CreditCover | null;
  /** An installment plan on this invoice that is up to date. */
  planOnTrack?: boolean;
  exception?: ClearanceException | null;
  now?: Date;
}

export interface ClearanceDecision {
  status: ClearanceStatus;
  decision: "cleared" | "blocked";
  amountDue: number;
  amountInsured: number;
  amountCredit: number;
  reason: string;
}

function inScope(scope: readonly string[], serviceType?: string | null): boolean {
  return !scope.length || !serviceType || scope.includes(serviceType);
}

/** Whether a recorded exception is still in force. */
export function exceptionActive(exception: ClearanceException | null | undefined, now: Date = new Date()): boolean {
  if (!exception || exception.revokedAt) return false;
  const until = new Date(exception.expiresAt).getTime();
  return Number.isFinite(until) && until > now.getTime();
}

function insuranceRemaining(cover: InsuranceCover | null | undefined, serviceType: string | null | undefined, now: Date): number {
  if (!cover || !["authorized", "partially_authorized"].includes(cover.status)) return 0;
  if (cover.validUntil && new Date(cover.validUntil).getTime() < now.getTime()) return 0;
  if (!inScope(cover.scope, serviceType)) return 0;
  return max0(max0(cover.coverageLimit) - max0(cover.usedAmount));
}

function creditRemaining(cover: CreditCover | null | undefined, serviceType?: string | null): number {
  if (!cover || cover.status !== "active" || !inScope(cover.scope, serviceType)) return 0;
  return max0(max0(cover.creditLimit) - max0(cover.usedAmount));
}

function blocked(status: ClearanceStatus, amountDue: number, reason: string, extra: Partial<ClearanceDecision> = {}): ClearanceDecision {
  return { status, decision: "blocked", amountDue: round2(max0(amountDue)), amountInsured: 0, amountCredit: 0, reason, ...extra };
}

/** One service's financial position, in the HMS evaluation order. */
export function evaluateClearance(input: ClearanceInput): ClearanceDecision {
  const now = input.now ?? new Date();
  const total = round2(max0(input.total));
  const paid = round2(Math.min(max0(input.paid), total));
  const invoiceStatus = String(input.invoiceStatus ?? "").toLowerCase();

  if (invoiceStatus === "void" || invoiceStatus === "cancelled") return blocked("CANCELLED", total, "The invoice was cancelled.");
  if (invoiceStatus === "refunded") return blocked("REFUNDED", total, "The invoice was refunded.");

  // An exception can clear a service that has not been billed yet: that is when waiting for a bill
  // would delay stabilisation.
  if (exceptionActive(input.exception, now)) {
    const outstanding = round2(max0(total - paid));
    const amount = input.exception!.amount;
    const covered = amount === null || amount === undefined ? outstanding : Math.min(round2(max0(amount)), outstanding);
    if (covered >= outstanding - EPS) {
      return {
        status: "CLEARED", decision: "cleared", amountDue: 0, amountInsured: 0, amountCredit: 0,
        reason: input.exception!.kind === "emergency" ? "Emergency financial exception approved." : "Financial exception approved.",
      };
    }
    return blocked("PARTIALLY_PAID", outstanding - covered, "The exception covers only part of the balance.");
  }

  if (!input.hasInvoice) return blocked("UNBILLED", total, "No bill has been issued for this service.");

  const outstanding = round2(max0(total - paid));
  const insured = round2(Math.min(outstanding, insuranceRemaining(input.insurance, input.serviceType, now)));
  const afterInsurance = round2(max0(outstanding - insured));
  const credit = afterInsurance > EPS ? round2(Math.min(afterInsurance, creditRemaining(input.credit, input.serviceType))) : 0;
  const due = round2(max0(afterInsurance - credit));

  if (due <= EPS) {
    const status: ClearanceStatus = insured > EPS ? "INSURANCE_AUTHORIZED" : credit > EPS ? "CREDIT_AUTHORIZED" : "CLEARED";
    return {
      status, decision: "cleared", amountDue: 0, amountInsured: insured, amountCredit: credit,
      reason: status === "INSURANCE_AUTHORIZED" ? "Covered by the insurer authorization." : status === "CREDIT_AUTHORIZED" ? "Covered by approved treatment credit." : "Paid in full.",
    };
  }
  if (input.planOnTrack) {
    return { status: "ON_APPROVED_PAYMENT_PLAN", decision: "cleared", amountDue: 0, amountInsured: insured, amountCredit: credit, reason: "Covered by an approved payment plan that is up to date." };
  }
  // Money is missing. Say why, so the patient is sent to the right desk.
  if (paid > EPS || insured > EPS || credit > EPS) return blocked("PARTIALLY_PAID", due, `Balance outstanding: ${due}.`, { amountInsured: insured, amountCredit: credit });
  if (max0(input.unverified) > EPS) return blocked("PAYMENT_PENDING_VERIFICATION", due, "A payment is recorded but not yet verified.");
  if (input.insurance && ["requested", "eligibility_verified"].includes(input.insurance.status)) {
    return blocked("PENDING_INSURANCE_AUTHORIZATION", due, "Awaiting insurer authorization.");
  }
  return blocked("AWAITING_PAYMENT", due, "Payment has not been confirmed.");
}

// ---------------------------------------------------------------- payment plans

export type PlanFrequency = "weekly" | "monthly" | "custom";

export interface PlanInstallment { sequence: number; dueOn: string; amount: number }

export type PlanSchedule =
  | { ok: true; deposit: number; outstanding: number; installments: PlanInstallment[]; finalDueOn: string }
  | { ok: false; error: string };

/** An installment schedule; the last installment absorbs rounding so the sum equals the outstanding amount. */
export function planSchedule(input: { total: number; initialDeposit?: number; count: number; firstDueOn: string; frequency?: PlanFrequency; intervalDays?: number | null }): PlanSchedule {
  const totalAmount = round2(input.total);
  const deposit = round2(input.initialDeposit ?? 0);
  const count = Math.trunc(Number(input.count) || 0);
  if (!(totalAmount > 0)) return { ok: false, error: "The plan total must be greater than zero." };
  if (deposit < 0 || deposit > totalAmount) return { ok: false, error: "The deposit cannot be negative or greater than the total." };
  if (!(count >= 1) || count > 60) return { ok: false, error: "The number of installments must be between 1 and 60." };
  const start = new Date(`${String(input.firstDueOn).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(start.getTime())) return { ok: false, error: "Choose a valid first payment date." };
  const outstanding = round2(totalAmount - deposit);
  if (outstanding <= EPS) return { ok: false, error: "The deposit already covers the full amount; no plan is needed." };
  const base = round2(outstanding / count);
  const installments: PlanInstallment[] = [];
  for (let index = 0; index < count; index += 1) {
    const due = new Date(start.getTime());
    if (input.frequency === "weekly") due.setUTCDate(due.getUTCDate() + index * 7);
    else if (input.frequency === "custom") due.setUTCDate(due.getUTCDate() + index * Math.max(1, Math.trunc(Number(input.intervalDays) || 30)));
    else due.setUTCMonth(due.getUTCMonth() + index);
    const amount = index === count - 1 ? round2(outstanding - base * (count - 1)) : base;
    installments.push({ sequence: index + 1, dueOn: due.toISOString().slice(0, 10), amount });
  }
  return { ok: true, deposit, outstanding, installments, finalDueOn: installments[installments.length - 1]!.dueOn };
}

export interface PlanStanding {
  /** Paid against each installment, in order, after the deposit. */
  installments: Array<PlanInstallment & { paid: number; status: "paid" | "due" | "overdue" | "upcoming" }>;
  arrears: number;
  onTrack: boolean;
  completed: boolean;
}

/**
 * Where a plan stands, from the invoice's verified net paid. Payments are ordinary invoice payments:
 * the deposit is satisfied first, then installments in order. A plan is on track when everything due
 * on or before today is paid.
 */
export function planStanding(input: { deposit: number; installments: readonly PlanInstallment[]; netPaid: number; today: string }): PlanStanding {
  let available = round2(max0(input.netPaid) - max0(input.deposit));
  const depositShort = available < -EPS ? round2(-available) : 0;
  available = max0(available);
  const today = input.today.slice(0, 10);
  let arrears = depositShort;
  const rows = input.installments.map((installment) => {
    const paid = round2(Math.min(available, installment.amount));
    available = round2(available - paid);
    const settled = paid >= installment.amount - EPS;
    const due = installment.dueOn <= today;
    if (!settled && due) arrears = round2(arrears + installment.amount - paid);
    const status: "paid" | "due" | "overdue" | "upcoming" = settled ? "paid" : installment.dueOn < today ? "overdue" : due ? "due" : "upcoming";
    return { ...installment, paid, status };
  });
  return { installments: rows, arrears, onTrack: arrears <= EPS, completed: rows.every((row) => row.status === "paid") && depositShort <= EPS };
}

// ---------------------------------------------------------------- exceptions

/** Longest an exception may last: emergency 24 hours (clinicians), financial 30 days (finance). */
export const EXCEPTION_MAX_HOURS = Object.freeze({ emergency: 24, financial: 24 * 30 });

/** The problem with a requested exception expiry, or null when it is within the allowed window. */
export function validateExceptionExpiry(kind: "emergency" | "financial", expiresAt: string | Date, now: Date = new Date()): string | null {
  const until = new Date(expiresAt).getTime();
  if (!Number.isFinite(until)) return "Choose a valid expiry.";
  if (until <= now.getTime()) return "The expiry must be in the future.";
  const maxHours = EXCEPTION_MAX_HOURS[kind];
  if (until - now.getTime() > maxHours * 3_600_000 + 60_000) {
    return kind === "emergency" ? "An emergency exception lasts at most 24 hours." : "A financial exception lasts at most 30 days.";
  }
  return null;
}
