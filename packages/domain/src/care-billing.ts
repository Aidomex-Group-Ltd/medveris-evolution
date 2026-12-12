import { currencyMinorDigits, roundToCurrency } from "./currency.js";
import { DomainError } from "./errors.js";

/**
 * Facility-care billing rules (ENHANCEMENTS Phase 4; DEC-05 A, DEC-09 B, DEC-10 A).
 *
 * Pure, deterministic functions shared by the API, jobs and tests. Platform SaaS subscription billing
 * lives in `billing.ts` and is deliberately separate (DEC-05). All amounts are in a currency's major
 * unit and are rounded half away from zero to that currency's precision; any rounding remainder is
 * placed on the final line so a split always sums exactly to the whole.
 */

export const INVOICE_SOURCE_KINDS = ["care", "pharmacy-pos", "diagnostics", "registration", "agreement", "accommodation", "other"] as const;
export type InvoiceSourceKind = (typeof INVOICE_SOURCE_KINDS)[number];

export const DOCUMENT_KINDS = ["invoice", "receipt", "refund", "pos-sale"] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

const DOCUMENT_PREFIX: Record<DocumentKind, string> = { invoice: "INV", receipt: "RCT", refund: "RFD", "pos-sale": "POS" };

export const AGEING_BUCKETS = ["current", "1-30", "31-60", "61-90", "90+"] as const;
export type AgeingBucket = (typeof AGEING_BUCKETS)[number];

export const AGREEMENT_INTERVALS = ["weekly", "monthly", "quarterly"] as const;
export type AgreementInterval = (typeof AGREEMENT_INTERVALS)[number];

const DAY_MS = 86_400_000;
export const MAX_PAYMENT_TERMS_DAYS = 365;
export const MAX_SHARE_LINK_HOURS = 168;

function toUtcDate(value: Date | string): Date {
  const date = typeof value === "string" ? new Date(`${value.slice(0, 10)}T00:00:00Z`) : new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
  if (Number.isNaN(date.getTime())) throw new DomainError("Invalid date");
  return date;
}

export function isoDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

/** Due date = issue date + terms (calendar days, UTC). Terms of 0 mean due on issue. */
export function dueDateFor(issuedAt: Date | string, termsDays: number): string {
  if (!Number.isInteger(termsDays) || termsDays < 0 || termsDays > MAX_PAYMENT_TERMS_DAYS) {
    throw new DomainError(`Payment terms must be a whole number of days between 0 and ${MAX_PAYMENT_TERMS_DAYS}`);
  }
  return isoDate(new Date(toUtcDate(issuedAt).getTime() + termsDays * DAY_MS));
}

/** Whole days an unpaid balance is past due on `asOf` (0 when not yet due). */
export function daysPastDue(dueDate: Date | string, asOf: Date | string): number {
  const diff = Math.round((toUtcDate(asOf).getTime() - toUtcDate(dueDate).getTime()) / DAY_MS);
  return Math.max(0, diff);
}

export function ageingBucket(dueDate: Date | string, asOf: Date | string): AgeingBucket {
  const days = daysPastDue(dueDate, asOf);
  if (days === 0) return "current";
  if (days <= 30) return "1-30";
  if (days <= 60) return "31-60";
  if (days <= 90) return "61-90";
  return "90+";
}

/** Inclusive day count of a service period. */
export function servicePeriodDays(start: Date | string, end: Date | string): number {
  const days = Math.round((toUtcDate(end).getTime() - toUtcDate(start).getTime()) / DAY_MS) + 1;
  if (days < 1) throw new DomainError("A service period must end on or after its start");
  return days;
}

/**
 * Prorates a period charge by days used (inclusive). Used days outside the period are clipped; the
 * result is rounded to the currency.
 */
export function prorate(amount: number, period: { start: string; end: string }, used: { start: string; end: string }, currency: string): number {
  if (amount < 0) throw new DomainError("A prorated amount cannot be negative");
  const total = servicePeriodDays(period.start, period.end);
  const startMs = Math.max(toUtcDate(period.start).getTime(), toUtcDate(used.start).getTime());
  const endMs = Math.min(toUtcDate(period.end).getTime(), toUtcDate(used.end).getTime());
  if (endMs < startMs) return 0;
  const usedDays = Math.round((endMs - startMs) / DAY_MS) + 1;
  return roundToCurrency((amount * usedDays) / total, currency);
}

/**
 * Splits a total into `count` instalments in the currency's minor unit. Every instalment but the last
 * is the floored even share; the last absorbs the remainder, so the parts always sum to the total.
 */
export function instalmentSchedule(total: number, count: number, currency: string): number[] {
  if (!Number.isInteger(count) || count < 1 || count > 60) throw new DomainError("Instalments must be between 1 and 60");
  if (total < 0) throw new DomainError("An instalment total cannot be negative");
  const scale = 10 ** currencyMinorDigits(currency);
  const minor = Math.round(total * scale);
  const share = Math.floor(minor / count);
  const parts = Array.from({ length: count }, (_, index) => (index === count - 1 ? minor - share * (count - 1) : share));
  return parts.map((part) => part / scale);
}

/** Minimum deposit for a total under a facility deposit percentage, rounded up to the currency unit. */
export function depositRequired(total: number, percent: number, currency: string): number {
  if (percent < 0 || percent > 100) throw new DomainError("A deposit percentage must be between 0 and 100");
  const scale = 10 ** currencyMinorDigits(currency);
  return Math.ceil(Math.round(total * percent * scale) / 100 - 1e-9) / scale;
}

/** Status of a care invoice from its total and net paid; `void` is terminal and never recomputed. */
export function careInvoiceStatus(total: number, netPaid: number): "open" | "part-paid" | "paid" {
  if (total > 0 && netPaid >= total) return "paid";
  if (netPaid > 0) return "part-paid";
  return "open";
}

/** Next period start for a recurring-care agreement. Month arithmetic clamps to the last day. */
export function nextAgreementPeriodStart(start: string, interval: AgreementInterval): string {
  const date = toUtcDate(start);
  if (interval === "weekly") return isoDate(new Date(date.getTime() + 7 * DAY_MS));
  const months = interval === "monthly" ? 1 : 3;
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(date.getUTCDate(), lastDay));
  return isoDate(target);
}

/** The inclusive service period an agreement bills for, starting at `start`. */
export function agreementPeriod(start: string, interval: AgreementInterval): { start: string; end: string } {
  const next = toUtcDate(nextAgreementPeriodStart(start, interval));
  return { start, end: isoDate(new Date(next.getTime() - DAY_MS)) };
}

/** Formats a sequence value as a document number: PREFIX-YYYY-000123. */
export function formatDocumentNumber(kind: DocumentKind, year: number, value: number): string {
  if (!Number.isInteger(value) || value < 1) throw new DomainError("A document sequence value must be a positive integer");
  return `${DOCUMENT_PREFIX[kind]}-${year}-${String(value).padStart(6, "0")}`;
}

export function documentPrefix(kind: DocumentKind): string {
  return DOCUMENT_PREFIX[kind];
}

/** Maps a POS payment method to the canonical payment method vocabulary. */
export function canonicalPaymentMethod(method: string): "cash" | "bank-transfer" | "mobile-money" | "manual" {
  if (method === "cash" || method === "bank-transfer" || method === "mobile-money") return method;
  return "manual";
}

// ---------------------------------------------------------------- order-time price snapshots

export type OrderPriceSource = "facility-price-list" | "unpriced";
export type OrderPriceStatus = "approved" | "test";

export interface OrderPriceSnapshot {
  unitPrice: number | null;
  currency: string | null;
  priceStatus: OrderPriceStatus | null;
  priceSource: OrderPriceSource;
}

/**
 * Captures the facility price at the moment an item is ordered. The snapshot — not the current
 * catalogue row — is what the bill uses, so a later price edit cannot silently change what the
 * patient was quoted. A missing or invalid price yields an unpriced snapshot, never a guessed zero.
 */
export function orderPriceSnapshot(item: { price?: unknown; currency?: unknown; priceStatus?: unknown } | null | undefined): OrderPriceSnapshot {
  if (!item || item.price == null || item.price === "" || !item.currency) {
    return { unitPrice: null, currency: null, priceStatus: null, priceSource: "unpriced" };
  }
  const unitPrice = Number(item.price);
  const currency = String(item.currency).trim().toUpperCase();
  if (!Number.isFinite(unitPrice) || unitPrice < 0 || !/^[A-Z]{3}$/.test(currency)) {
    return { unitPrice: null, currency: null, priceStatus: null, priceSource: "unpriced" };
  }
  return {
    unitPrice,
    currency,
    priceStatus: item.priceStatus === "approved" ? "approved" : "test",
    priceSource: "facility-price-list",
  };
}

/** True only when a snapshot may be put on a patient bill. */
export function orderPriceBillable(snapshot: Pick<OrderPriceSnapshot, "unitPrice" | "currency" | "priceStatus">): boolean {
  return snapshot.unitPrice != null && snapshot.currency != null && snapshot.priceStatus === "approved";
}
