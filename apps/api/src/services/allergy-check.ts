import type { Tx } from "@medveris/db";
import { allergyConflicts, validateAllergyOverride, type AllergyConflict } from "@medveris/domain";
import { AppError, ValidationError } from "../lib/errors.js";

/** 409 with code `allergy_conflict`: the client shows the conflicts and may resend with a documented reason. */
export class AllergyConflictError extends AppError {
  /** `prescribe`: the caller may resend with a reason. `supply`: only the prescriber can accept the risk. */
  constructor(medicine: string, conflicts: AllergyConflict[], stage: "prescribe" | "supply" = "prescribe") {
    super(409, "allergy_conflict", stage === "prescribe"
      ? `${medicine} conflicts with the patient's recorded allergies. Document a clinical reason to proceed.`
      : `${medicine} conflicts with the patient's recorded allergies and has no prescriber override. Refer it back to the prescriber.`,
    { conflicts, stage });
  }
}

/**
 * Names of the patient's active recorded allergies in this facility. Read through
 * app.patient_active_allergy_names() so pharmacists and point-of-sale staff, who cannot read
 * allergy records under RLS, still get the safety check without seeing the clinical detail.
 */
export async function activeAllergyNames(tx: Tx, patientId: string): Promise<string[]> {
  const rows = await tx`select name from app.patient_active_allergy_names(${patientId})`;
  return rows.map((row) => String(row.name));
}

/** A medicine's label for matching: its name and strength, e.g. "Amoxicillin 500 mg". */
export async function medicineLabel(tx: Tx, tenantId: string, medicineId: string): Promise<string> {
  const [row] = await tx`select name, strength from medicines where id = ${medicineId} and tenant_id = ${tenantId}`;
  return row ? [row.name, row.strength].filter(Boolean).join(" ") : "";
}

export interface AllergyDecision {
  conflicts: AllergyConflict[];
  /** Set when conflicts exist and the prescriber documented why the medicine is still given. */
  overrideReason: string | null;
}

/**
 * Checks a medicine against the patient's active allergies. With conflicts, a documented override
 * reason lets the order proceed (the caller records it on the order and in the audit trail);
 * without one, the request is refused with `allergy_conflict`.
 */
export async function checkAllergies(
  tx: Tx,
  input: { tenantId: string; patientId: string; medicine: string; overrideReason?: string | null; stage?: "prescribe" | "supply" },
): Promise<AllergyDecision> {
  const conflicts = allergyConflicts(await activeAllergyNames(tx, input.patientId), input.medicine);
  if (!conflicts.length) return { conflicts, overrideReason: null };
  const reason = input.stage === "supply" ? "" : input.overrideReason?.trim() ?? "";
  if (!reason) throw new AllergyConflictError(input.medicine, conflicts, input.stage ?? "prescribe");
  const problem = validateAllergyOverride(reason);
  if (problem) throw new ValidationError(problem, { conflicts });
  return { conflicts, overrideReason: reason };
}
