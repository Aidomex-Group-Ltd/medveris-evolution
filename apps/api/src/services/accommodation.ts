import type { Tx } from "@medveris/db";
import { ConflictError } from "../lib/errors.js";

export interface WardTier { tierId: string; tierName: string; nightlyRate: number; currency: string }

/** The accommodation tier of a ward, or null when the ward has none (or its tier was withdrawn). */
export async function wardTier(tx: Tx, tenantId: string, wardId: string): Promise<WardTier | null> {
  const [row] = await tx`
    select t.id, t.name, t.nightly_rate::float8 as nightly_rate, t.currency, t.active
      from wards w join accommodation_tiers t on t.id = w.tier_id and t.tenant_id = w.tenant_id
     where w.id = ${wardId} and w.tenant_id = ${tenantId}
  `;
  if (!row || !row.active) return null;
  return { tierId: String(row.id), tierName: String(row.name), nightlyRate: Number(row.nightlyRate), currency: String(row.currency) };
}

/**
 * With universal care billing on, a patient is only placed on a ward that has an accommodation tier,
 * so every night of the stay has a rate. With it off, wards without a tier keep today's behaviour.
 */
export async function requireWardTier(tx: Tx, tenantId: string, wardId: string, universalBilling: boolean): Promise<WardTier | null> {
  const tier = await wardTier(tx, tenantId, wardId);
  if (!tier && universalBilling) {
    throw new ConflictError("Put this ward on an accommodation tier before placing patients in it");
  }
  return tier;
}

/**
 * Records where the stay is billed from: the first bed opens a period at the ward's nightly rate; a
 * move to a ward on another tier closes the period at the old rate and opens one at the new rate.
 * A move within the same tier keeps the period.
 */
export async function syncStayPeriod(tx: Tx, input: { tenantId: string; admissionId: string; patientId: string; wardId: string; tier: WardTier | null; at: Date; userId: string }): Promise<"opened" | "changed" | "kept" | "none"> {
  if (!input.tier) return "none";
  const [open] = await tx`
    select id, tier_id, nightly_rate::float8 as nightly_rate from admission_stay_periods
     where admission_id = ${input.admissionId} and ended_at is null for update
  `;
  if (open && String(open.tierId) === input.tier.tierId) return "kept";
  if (open) {
    await tx`update admission_stay_periods set ended_at = ${input.at}, end_reason = 'category-change' where id = ${open.id}`;
  }
  await tx`
    insert into admission_stay_periods (id, tenant_id, admission_id, patient_id, ward_id, tier_id, tier_name, nightly_rate, currency, started_at, created_by)
    values (${crypto.randomUUID()}, ${input.tenantId}, ${input.admissionId}, ${input.patientId}, ${input.wardId}, ${input.tier.tierId},
      ${input.tier.tierName}, ${input.tier.nightlyRate}, ${input.tier.currency}, ${input.at}, ${input.userId})
  `;
  return open ? "changed" : "opened";
}

/** Closes the open stay period when the admission ends. */
export async function closeStayPeriod(tx: Tx, admissionId: string, at: Date, reason: "discharged" | "transferred-out" | "deceased" | "cancelled"): Promise<void> {
  await tx`
    update admission_stay_periods set ended_at = greatest(${at}::timestamptz, started_at), end_reason = ${reason}
     where admission_id = ${admissionId} and ended_at is null
  `;
}
