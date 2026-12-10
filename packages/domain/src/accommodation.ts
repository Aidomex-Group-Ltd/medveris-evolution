/**
 * Accommodation billing and ward set-up rules ported from the HMS accommodation math and ward rules.
 * A stay is billed per started night at the nightly rate of the ward's accommodation tier, snapshotted
 * when the patient moves into a bed. A move to a ward on another tier closes the period at the old rate.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** The three HMS tiers, offered as a facility's starting point (rates in the facility currency). */
export const DEFAULT_ACCOMMODATION_TIERS = Object.freeze([
  { code: "BASIC", name: "Basic", nightlyRate: 30000, includedServices: ["Shared ward bed", "Meals", "Routine nursing care"] },
  { code: "STANDARD", name: "Standard", nightlyRate: 40000, includedServices: ["Semi-private room", "Meals", "Routine nursing care"] },
  { code: "PREMIUM", name: "Premium", nightlyRate: 100000, includedServices: ["Private room", "Meals", "Routine nursing care", "Private bathroom"] },
] as const);

function toDate(value: string | Date | null | undefined): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (value === null || value === undefined || value === "") return null;
  const raw = String(value).trim();
  const sqlUtc = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(raw);
  const parsed = new Date(sqlUtc ? `${raw.replace(" ", "T")}Z` : raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Billable nights for a period: any started night is billable (ceil), and a stay always incurs at
 * least one night. 0 only when the start is missing.
 */
export function calculateNights(start: string | Date | null | undefined, end: string | Date | null | undefined = new Date()): number {
  const from = toDate(start);
  if (!from) return 0;
  const to = toDate(end);
  if (!to) return 1;
  const elapsed = to.getTime() - from.getTime();
  if (elapsed <= 0) return 1;
  return Math.max(1, Math.ceil(elapsed / DAY_MS));
}

/** Nightly rate × whole nights, rounded to the currency's whole unit. */
export function accommodationCharge(nightlyRate: number | string, nights: number): number {
  const rate = Number(nightlyRate);
  const count = Math.floor(Number(nights));
  if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(count) || count <= 0) return 0;
  return Math.round(rate * count);
}

export interface StayPeriod {
  startedAt: string | Date;
  endedAt: string | Date | null;
  nightlyRate: number | string;
  tierName?: string | null;
}

/**
 * The charge for each period of a stay and the total. An open period runs to `asOf`. The first night
 * minimum applies to the stay, not to each period: a same-day move to another tier does not bill an
 * extra night at both rates, so a later period that adds no started night costs nothing.
 */
export function stayCharges(periods: readonly StayPeriod[], asOf: Date = new Date()): { periods: Array<StayPeriod & { nights: number; amount: number }>; nights: number; total: number } {
  const ordered = [...periods].sort((a, b) => new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime());
  if (!ordered.length) return { periods: [], nights: 0, total: 0 };
  const stayStart = new Date(ordered[0]!.startedAt);
  let billedNights = 0;
  const rows = ordered.map((period) => {
    const end = period.endedAt ? new Date(period.endedAt) : asOf;
    // Nights are counted on the stay's clock: this period bills the nights it adds to the stay so far.
    const cumulative = calculateNights(stayStart, end);
    const nights = Math.max(0, cumulative - billedNights);
    billedNights += nights;
    return { ...period, nights, amount: accommodationCharge(period.nightlyRate, nights) };
  });
  return { periods: rows, nights: billedNights, total: rows.reduce((sum, row) => sum + row.amount, 0) };
}

// ---------------------------------------------------------------- beds

/** Bed states staff set by hand. Occupied comes only from an admission. */
export const BED_SETTABLE_STATUSES = ["available", "cleaning", "unavailable", "reserved"] as const;

/** Taking a bed out of use needs a reason. */
export function bedStatusNeedsReason(status: string): boolean {
  return status === "unavailable" || status === "reserved";
}
