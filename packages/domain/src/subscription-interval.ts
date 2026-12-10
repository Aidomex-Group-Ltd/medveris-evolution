import { DomainError } from "./errors.js";
import { addMonths, type BillingPeriod } from "./billing.js";
import { PACKAGES, canonicalPackage, type PackageCode } from "./packages.js";

/**
 * Self-service subscription periods. A seat is one active user on the billing account's workspaces,
 * and every period costs the same per seat. There is no automatic charge: the customer pays each
 * period with an explicit mobile-money prompt, so `addInterval` defines the paid period and its
 * renewal date rather than a recurring mandate.
 */
export const BILLING_INTERVALS = ["daily", "weekly", "monthly", "quarterly", "annually"] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

export const BILLING_INTERVAL_LABELS: Record<BillingInterval, { singular: string; plural: string; per: string }> = {
  daily: { singular: "day", plural: "days", per: "per day" },
  weekly: { singular: "week", plural: "weeks", per: "per week" },
  monthly: { singular: "month", plural: "months", per: "per month" },
  quarterly: { singular: "quarter", plural: "quarters", per: "per quarter" },
  annually: { singular: "year", plural: "years", per: "per year" },
};

/** USD 0.50 per user per billing period, charged in its UGX equivalent. */
export const SEAT_PRICE_USD_MINOR = 50;

/**
 * Package tiers for checkout cards. The canonical definitions (names, UGX prices, seat limits and
 * entitlements) live in `packages.ts`; this shaped view is kept for the existing checkout UI.
 */
export interface PackageTier {
  code: PackageCode;
  name: string;
  monthlyPriceUgx: number;
  staffLimit: number;
  storageGb: number;
  description: string;
  features: readonly string[];
  includedStorage: string;
}

export const PACKAGE_TIERS: Readonly<Record<PackageCode, PackageTier>> = Object.freeze(
  Object.fromEntries(PACKAGES.map((entry) => [entry.code, {
    code: entry.code,
    name: entry.name,
    monthlyPriceUgx: entry.monthlyPriceUgx,
    staffLimit: entry.seatLimit,
    storageGb: entry.storageGb,
    description: `${entry.targetMarket}. ${entry.description}`,
    features: entry.features,
    includedStorage: `${entry.storageGb} GB`,
  }])) as Record<PackageCode, PackageTier>,
);

/** Return the package tier for a given plan code, or undefined. */
export function getPackageTier(code: string): PackageTier | undefined {
  return PACKAGE_TIERS[code as PackageCode];
}

/** Staff limit for a given plan code. */
export function staffLimitForPlan(planCode: string): number | undefined {
  return getPackageTier(planCode)?.staffLimit;
}

/** Storage in GB for a given plan code. */
export function storageGbForPlan(planCode: string): number | undefined {
  return getPackageTier(planCode)?.storageGb;
}

/** Published monthly package price in whole UGX, or undefined for a non-package code. */
export function monthlyPriceUgxForPlan(planCode: string): number | undefined {
  return getPackageTier(planCode)?.monthlyPriceUgx;
}

/** Human-readable staff limit label. */
export function staffLimitLabel(staffLimit: number | null): string {
  if (staffLimit === null) return "Negotiated";
  if (staffLimit >= 250) return "250+";
  return `${staffLimit}`;
}

/** Human-readable storage label. */
export function storageLabel(storageGb: number | null): string {
  if (storageGb === null) return "Configurable";
  return `${storageGb} GB`;
}

export function isBillingInterval(value: unknown): value is BillingInterval {
  return typeof value === "string" && (BILLING_INTERVALS as readonly string[]).includes(value);
}

/**
 * Flexible durations (spec §8): a customer pays for N units of one interval, such as 10 days, 3 weeks,
 * 6 months or 2 years. The price is the configured rate for one unit multiplied by N (owner decision
 * 2026-12-06); `quarterly` stays accepted for existing callers and equals three months.
 *
 * Upper bounds keep a single mobile-money prompt to a sensible prepayment and stay below the schema
 * check (`interval_count BETWEEN 1 AND 366`, migration 180).
 */
export const MAX_INTERVAL_COUNT: Record<BillingInterval, number> = {
  daily: 366,
  weekly: 104,
  monthly: 36,
  quarterly: 12,
  annually: 5,
};

/** The interval choices shown to customers; `quarterly` is kept for API compatibility only. */
export const CUSTOMER_BILLING_INTERVALS = ["daily", "weekly", "monthly", "annually"] as const satisfies readonly BillingInterval[];

/** Validates a count of intervals: a whole number from 1 to the interval's maximum. */
export function assertIntervalCount(interval: BillingInterval, count: number): number {
  const max = MAX_INTERVAL_COUNT[interval];
  if (max === undefined) throw new DomainError("Unsupported billing interval");
  if (!Number.isInteger(count) || count < 1 || count > max) {
    throw new DomainError(`Choose between 1 and ${max} ${BILLING_INTERVAL_LABELS[interval].plural}`);
  }
  return count;
}

/** "1 month", "10 days", "2 years". */
export function billingDurationLabel(interval: BillingInterval, count = 1): string {
  const label = BILLING_INTERVAL_LABELS[interval];
  if (!label) throw new DomainError("Unsupported billing interval");
  return `${count} ${count === 1 ? label.singular : label.plural}`;
}

/**
 * The end of a period of `count` intervals starting at `start`. Days and weeks are exact 24-hour
 * multiples. Months and years are calendar arithmetic applied once for the whole duration, so
 * 31 January + 2 months is 31 March (not 28 March, which stepping one month at a time would give),
 * and a month-end start clamps to the last day of a shorter target month.
 */
export function addBillingDuration(start: Date, interval: BillingInterval, count = 1): Date {
  assertIntervalCount(interval, count);
  const at = new Date(start.getTime());
  const day = 24 * 60 * 60 * 1000;
  switch (interval) {
    case "daily":
      return new Date(at.getTime() + count * day);
    case "weekly":
      return new Date(at.getTime() + count * 7 * day);
    case "monthly":
      return addMonths(at, count);
    case "quarterly":
      return addMonths(at, 3 * count);
    case "annually":
      return addMonths(at, 12 * count);
    default:
      throw new DomainError("Unsupported billing interval");
  }
}

/** The end of the period that starts at `start`. Calendar months respect month length; days are exact hours. */
export function addBillingInterval(start: Date, interval: BillingInterval): Date {
  return addBillingDuration(start, interval, 1);
}

export function billingDurationPeriod(start: Date, interval: BillingInterval, count = 1): BillingPeriod {
  const end = addBillingDuration(start, interval, count);
  if (!(end > start)) throw new DomainError("The billing period must end after it starts");
  return { start: new Date(start.getTime()), end };
}

export function billingIntervalPeriod(start: Date, interval: BillingInterval): BillingPeriod {
  return billingDurationPeriod(start, interval, 1);
}

/**
 * The USD amount for `count` intervals of a plan: the one-interval amount times the count. The
 * one-interval amount is already a whole number of cents, so the product is exact.
 */
export function planDurationAmountUsdMinor(monthlyPriceMinor: number, interval: BillingInterval, count = 1): number {
  assertIntervalCount(interval, count);
  return planAmountUsdMinor(monthlyPriceMinor, interval) * count;
}

/** The legacy per-seat product for `count` intervals: USD 0.50 per seat per interval. */
export function seatDurationAmountUsdMinor(seats: number, interval: BillingInterval, count = 1): number {
  assertIntervalCount(interval, count);
  return seatAmountUsdMinor(seats) * count;
}

/** What a checkout records about how its amount was produced, so the price can be reproduced later. */
export interface DurationPricingBasis {
  rule: "unit-rate-times-count";
  interval: BillingInterval;
  count: number;
  /** USD cents for one interval for this account (plan amount, or seats × per-seat price). */
  unitAmountUsdMinor: number;
  /** Whole shillings for one interval when an administrator-configured local price applied. */
  unitAmountUgx: number | null;
  localPriceId: string | null;
  seats: number;
}

/** 50 cents per seat, in minor units, so the amount never depends on floating point money. */
export function seatAmountUsdMinor(seats: number): number {
  if (!Number.isInteger(seats) || seats < 1) throw new DomainError("A billing account needs at least one active user");
  return seats * SEAT_PRICE_USD_MINOR;
}

/**
 * The USD amount a plan's approved monthly price implies for one billing interval. Monthly,
 * quarterly and annual periods are exact multiples; daily and weekly periods use the same
 * calendar convention as the plan's monthly price and round up to the next cent so the period is
 * never undercharged.
 */
export function planAmountUsdMinor(monthlyPriceMinor: number, interval: BillingInterval): number {
  if (!Number.isInteger(monthlyPriceMinor) || monthlyPriceMinor < 0) throw new DomainError("A plan needs a non-negative monthly price in cents");
  switch (interval) {
    case "daily": return Math.max(1, Math.ceil((monthlyPriceMinor * 12) / 365));
    case "weekly": return Math.max(1, Math.ceil((monthlyPriceMinor * 12) / 52));
    case "monthly": return monthlyPriceMinor;
    case "quarterly": return monthlyPriceMinor * 3;
    case "annually": return monthlyPriceMinor * 12;
    default: throw new DomainError("Unsupported billing interval");
  }
}

/**
 * The published whole-shilling amount a package's fixed monthly UGX price implies for one billing
 * interval. Daily and weekly periods use the same calendar convention as USD plan pricing and round up
 * to a whole shilling so a period is never undercharged.
 */
export function planAmountUgx(monthlyPriceUgx: number, interval: BillingInterval): number {
  if (!Number.isInteger(monthlyPriceUgx) || monthlyPriceUgx < 0) throw new DomainError("A package needs a non-negative whole-shilling monthly price");
  switch (interval) {
    case "daily": return Math.max(1, Math.ceil((monthlyPriceUgx * 12) / 365));
    case "weekly": return Math.max(1, Math.ceil((monthlyPriceUgx * 12) / 52));
    case "monthly": return monthlyPriceUgx;
    case "quarterly": return monthlyPriceUgx * 3;
    case "annually": return monthlyPriceUgx * 12;
    default: throw new DomainError("Unsupported billing interval");
  }
}

/**
 * The whole-shilling amount one interval of a commercial package costs, priced only from the
 * canonical catalogue. The monthly amount comes from `packages.ts`; persisted plan rows and
 * exchange rates never determine a package price.
 */
export function packageAmountUgx(code: string, interval: BillingInterval, count = 1): number {
  assertIntervalCount(interval, count);
  const pkg = canonicalPackage(code);
  if (!pkg) throw new DomainError(`${code} is not a Medveris commercial package`);
  return planAmountUgx(pkg.monthlyPriceUgx, interval) * count;
}

export type UgxRoundingMode = "up" | "nearest";

/** How a converted UGX amount is rounded before it is disclosed and collected. */
export interface UgxRounding {
  mode: UgxRoundingMode;
  /** Round to a multiple of this many shillings. `1` keeps whole-shilling rounding. */
  step: number;
}

/** Operators are prompted to collect round amounts, so the default rounds up to the nearest UGX 100. */
export const DEFAULT_UGX_ROUNDING: UgxRounding = { mode: "up", step: 100 };

/**
 * Rounds a positive UGX amount to the configured step. Rounding up never collects less than the
 * converted price; `nearest` is available for operators who prefer a familiar round number.
 */
export function roundUgx(amount: number, rounding: UgxRounding = DEFAULT_UGX_ROUNDING): number {
  if (!Number.isFinite(amount) || amount <= 0) throw new DomainError("The UGX amount must be a positive number");
  if (!Number.isInteger(rounding.step) || rounding.step < 1) throw new DomainError("The UGX rounding step must be a positive whole number");
  const units = amount / rounding.step;
  return (rounding.mode === "nearest" ? Math.round(units) : Math.ceil(units)) * rounding.step;
}

/** Human wording for the rounding applied to a disclosed amount. */
export function ugxRoundingLabel(rounding: UgxRounding = DEFAULT_UGX_ROUNDING): string {
  if (rounding.step === 1) {
    return rounding.mode === "nearest" ? "rounded to the nearest shilling" : "rounded up to whole shillings";
  }
  return `rounded ${rounding.mode === "nearest" ? "to the nearest" : "up to the nearest"} UGX ${rounding.step.toLocaleString("en-UG")}`;
}

/**
 * The single place USD minor amounts become payable Ugandan shillings. Mobile money collects whole
 * shillings; the default rounds up to the nearest UGX 100 so the collected amount is never below
 * the disclosed price.
 */
export function usdMinorToUgx(amountUsdMinor: number, ugxPerUsd: number, rounding: UgxRounding = DEFAULT_UGX_ROUNDING): number {
  if (!Number.isInteger(amountUsdMinor) || amountUsdMinor <= 0) throw new DomainError("The USD amount must be a positive number of cents");
  if (!Number.isFinite(ugxPerUsd) || ugxPerUsd <= 0) throw new DomainError("A positive USD/UGX exchange rate is required");
  return roundUgx((amountUsdMinor / 100) * ugxPerUsd, rounding);
}

/** @deprecated use `usdMinorToUgx` (kept for compatibility). */
export function usdMinorToUgxMinor(amountUsdMinor: number, ugxPerUsd: number): number {
  return usdMinorToUgx(amountUsdMinor, ugxPerUsd);
}

/** A market rate older than the configured age is not used; a stale price would be a false disclosure. */
export function exchangeRateIsStale(providerTimestamp: Date, now: Date, maxAgeMinutes: number): boolean {
  if (!Number.isFinite(maxAgeMinutes) || maxAgeMinutes <= 0) return true;
  const ageMs = now.getTime() - providerTimestamp.getTime();
  return ageMs > maxAgeMinutes * 60 * 1000;
}

/** Staleness check in hours. */
export function exchangeRateIsStaleHours(referenceTime: Date, now: Date, maxAgeHours: number): boolean {
  if (!Number.isFinite(maxAgeHours) || maxAgeHours <= 0) return true;
  const ageMs = now.getTime() - referenceTime.getTime();
  return ageMs > maxAgeHours * 60 * 60 * 1000;
}

export const SUBSCRIPTION_RENEWAL_MODE = "manual" as const;

/**
 * The exact terms shown before the payment prompt. The amount, interval, period, renewal date and
 * cancellation behaviour are all stated; nothing renews without a new prompt.
 */
/**
 * The customer-facing terms for a commercial package. Unlike `checkoutDisclosure` it never mentions
 * a USD amount, an exchange rate or a converted result: the published UGX package price is the price.
 */
export function packageCheckoutDisclosure(input: {
  product: string;
  planName: string;
  interval: BillingInterval;
  count?: number;
  unitAmountUgx: number;
  amountUgx: number;
  periodStart: Date;
  periodEnd: Date;
  minUgx: number;
}): string {
  const label = BILLING_INTERVAL_LABELS[input.interval];
  const count = input.count ?? 1;
  const duration = count === 1 ? `one ${label.singular}` : billingDurationLabel(input.interval, count);
  const unitLine = count > 1
    ? ` That is UGX ${input.unitAmountUgx.toLocaleString("en-UG")} ${label.per} × ${count}.`
    : "";
  return [
    `${input.planName} package for ${duration}.`,
    `You will be prompted to pay UGX ${input.amountUgx.toLocaleString("en-UG")} for ${duration}, the published fixed Medveris package price.${unitLine}`,
    `The paid period runs ${input.periodStart.toISOString().slice(0, 10)} to ${input.periodEnd.toISOString().slice(0, 10)} and ends on that date.`,
    "Renewal is manual: we never charge your phone automatically. We remind you before the period ends and you approve a new payment prompt when you are ready.",
    "You can stop at any time by not paying the next period; access continues to the end of the paid period and clinical records are never deleted. A pending prompt can be cancelled before it is approved.",
    `The minimum we collect is UGX ${input.minUgx.toLocaleString("en-UG")}.`,
  ].join(" ");
}

export function checkoutDisclosure(input: {
  product: string;
  seats: number;
  interval: BillingInterval;
  amountUgx: number;
  amountUsdMinor: number;
  periodStart: Date;
  periodEnd: Date;
  rate: number;
  rateSource: string;
  rateTimestamp: Date | null;
  minUgx: number;
  /** Set when the customer chose a named plan rather than the legacy per-seat product. */
  planName?: string | null;
  /** Human wording for the rounding applied to `amountUgx`; defaults to whole shillings. */
  roundingLabel?: string | null;
  /** Number of intervals paid for; defaults to one. */
  count?: number;
  /** USD cents for one interval, shown when more than one interval is bought. */
  unitAmountUsdMinor?: number | null;
  /** Local shillings for one interval when an administrator price applied. */
  unitAmountUgx?: number | null;
}): string {
  const label = BILLING_INTERVAL_LABELS[input.interval];
  const count = input.count ?? 1;
  const duration = count === 1 ? `one ${label.singular}` : billingDurationLabel(input.interval, count);
  const usd = `USD ${(input.amountUsdMinor / 100).toFixed(2)}`;
  const rateAt = input.rateTimestamp ? ` published ${input.rateTimestamp.toISOString().slice(0, 16).replace("T", " ")} UTC` : " set by the operator";
  const localPrice = input.rateSource === "plan-local-price";
  const publishedPrice = input.rateSource === "plan-published-price";
  const fixedPrice = localPrice || publishedPrice;
  const unitLine = count > 1 && input.unitAmountUsdMinor
    ? ` That is ${fixedPrice && input.unitAmountUgx ? `UGX ${input.unitAmountUgx.toLocaleString("en-UG")}` : `USD ${(input.unitAmountUsdMinor / 100).toFixed(2)}`} ${label.per} × ${count}.`
    : "";
  const priceLine = localPrice
    ? `You will be prompted to pay UGX ${input.amountUgx.toLocaleString("en-UG")} for ${duration}, the administrator-configured local price for this plan (list price ${usd}).${unitLine}`
    : publishedPrice
      ? `You will be prompted to pay UGX ${input.amountUgx.toLocaleString("en-UG")} for ${duration}, the published Medveris package price for this plan (reference price ${usd}).${unitLine}`
      : `You will be prompted to pay UGX ${input.amountUgx.toLocaleString("en-UG")} for ${duration}, the equivalent of ${usd} at ${input.rate.toLocaleString("en-US", { maximumFractionDigits: 4 })} UGX per USD (${input.rateSource}${rateAt}, ${input.roundingLabel ?? "rounded up to whole shillings"}).${unitLine}`;
  return [
    input.planName
      ? `${input.planName} plan for ${duration}.`
      : `${input.product} for ${input.seats} active user${input.seats === 1 ? "" : "s"} at USD 0.50 per user ${label.per}${count > 1 ? `, for ${duration}` : ""}.`,
    priceLine,
    `The paid period runs ${input.periodStart.toISOString().slice(0, 10)} to ${input.periodEnd.toISOString().slice(0, 10)} and ends on that date.`,
    "Renewal is manual: we never charge your phone automatically. We remind you before the period ends and you approve a new payment prompt when you are ready.",
    "You can stop at any time by not paying the next period; access continues to the end of the paid period and clinical records are never deleted. A pending prompt can be cancelled before it is approved.",
    `The minimum we collect is UGX ${input.minUgx.toLocaleString("en-UG")}.`,
  ].join(" ");
}
