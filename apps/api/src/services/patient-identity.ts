import type { Tx } from "@medveris/db";
import { formatPatientNumber } from "@medveris/domain";
import { AppError, ValidationError } from "../lib/errors.js";

export interface PatientNumberAllocation {
  patientNumber: string;
  facilityPrefix: string;
  sequence: number;
}

/**
 * Allocate the next human-readable patient number for one tenant.
 *
 * The upsert takes a row lock and increments in the same transaction as the patient insert. A
 * rollback therefore returns the number to the sequence, and concurrent registrations serialise on
 * the tenant row instead of racing a read-then-write gap. The sequence never decrements, so numbers
 * from archived, deceased, merged or otherwise inactive records are not reused.
 */
export async function allocatePatientNumber(tx: Tx, tenantId: string): Promise<PatientNumberAllocation> {
  const [tenant] = await tx`
    select patient_id_prefix as facility_prefix from tenants where id = ${tenantId}
  `;
  const facilityPrefix = String(tenant?.facilityPrefix ?? "");
  if (!/^[A-Z]{3}$/.test(facilityPrefix)) {
    throw new AppError(
      409,
      "patient_identifier_not_configured",
      "This facility does not have a patient identifier prefix. Ask a platform administrator to configure it before registering patients.",
    );
  }

  const [row] = await tx`
    insert into tenant_patient_sequences (tenant_id, next_value, updated_at)
    values (${tenantId}, 2, now())
    on conflict (tenant_id) do update
      set next_value = tenant_patient_sequences.next_value + 1, updated_at = now()
    returning next_value - 1 as sequence
  `;
  const sequence = Number(row?.sequence);
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    throw new AppError(503, "patient_identifier_unavailable", "A patient identifier could not be allocated");
  }
  return { patientNumber: formatPatientNumber(facilityPrefix, sequence), facilityPrefix, sequence };
}

/**
 * Assign a number to an existing global patient the first time they are linked to a facility.
 * A patient who already has an MVS number keeps it when visiting or transferring to another tenant.
 */
export async function ensurePatientNumber(
  tx: Tx,
  tenantId: string,
  patientId: string,
): Promise<{ patientNumber: string; publicId: string; assigned: boolean }> {
  const [patient] = await tx`
    select id, public_id, patient_number from patients where id = ${patientId} for update
  `;
  if (!patient) throw new AppError(404, "patient_not_found", "Patient not found");
  if (patient.patientNumber) {
    return { patientNumber: String(patient.patientNumber), publicId: String(patient.publicId), assigned: false };
  }

  const allocation = await allocatePatientNumber(tx, tenantId);
  const [updated] = await tx`
    update patients
       set patient_number = ${allocation.patientNumber},
           patient_number_tenant_id = ${tenantId},
           patient_number_assigned_at = now()
     where id = ${patientId} and patient_number is null
    returning patient_number
  `;
  if (!updated) {
    const [current] = await tx`select patient_number from patients where id = ${patientId}`;
    if (!current?.patientNumber) throw new AppError(503, "patient_identifier_unavailable", "A patient identifier could not be assigned");
    return { patientNumber: String(current.patientNumber), publicId: String(patient.publicId), assigned: false };
  }
  return { patientNumber: allocation.patientNumber, publicId: String(patient.publicId), assigned: true };
}

export interface DuplicatePatientCandidate {
  id: string;
  publicId: string;
  patientNumber: string | null;
  givenName: string;
  familyName: string;
  dateOfBirth: string;
  phone: string | null;
}

/**
 * Authorized, facility-scoped duplicate lookup performed before a new identity is created.
 * It uses the existing patient links and RLS; no global patient search is exposed.
 */
export async function findPossibleDuplicates(
  tx: Tx,
  tenantId: string,
  input: { givenName: string; familyName: string; dateOfBirth: string; phone?: string; email?: string },
): Promise<DuplicatePatientCandidate[]> {
  const rows = await tx`
    select p.id, p.public_id, p.patient_number, p.given_name, p.family_name,
           to_char(p.date_of_birth, 'YYYY-MM-DD') as date_of_birth, p.phone
      from patients p
      join tenant_patient_links l on l.patient_id = p.id and l.tenant_id = ${tenantId}
     where p.merged_into is null
       and lower(p.family_name) = lower(${input.familyName})
       and p.date_of_birth = ${input.dateOfBirth}::date
       and (
         lower(p.given_name) = lower(${input.givenName})
         or (${input.phone || null}::text is not null and p.phone = ${input.phone || null})
         or (${input.email || null}::text is not null and lower(p.email) = lower(${input.email || null}))
       )
     order by p.created_at, p.id
     limit 5
  `;
  return rows.map((row) => ({
    id: String(row.id),
    publicId: String(row.publicId),
    patientNumber: row.patientNumber ? String(row.patientNumber) : null,
    givenName: String(row.givenName),
    familyName: String(row.familyName),
    dateOfBirth: String(row.dateOfBirth),
    phone: row.phone ? String(row.phone) : null,
  }));
}

export function assertDuplicateOverrideAllowed(
  candidates: DuplicatePatientCandidate[],
  confirmed: boolean,
  reason: string | undefined,
): void {
  if (!candidates.length) return;
  if (!confirmed) {
    throw new AppError(
      409,
      "possible_duplicate_patient",
      "A patient with the same identity details already exists at this facility. Enrol the existing patient, or review the match and confirm that this is a different person.",
      { candidates },
    );
  }
  if (!reason || reason.trim().length < 3) {
    throw new ValidationError("A short reason is required when registering a patient who may be a duplicate");
  }
}
