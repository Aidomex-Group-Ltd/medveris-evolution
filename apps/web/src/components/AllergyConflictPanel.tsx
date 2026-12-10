import { Field, Notice, Textarea } from "@medveris/ui";
import { ApiError } from "../lib/api";

export interface AllergyConflict {
  allergy: string;
  reason: string;
  drugClass: string | null;
}

/** The allergy conflicts carried by an `allergy_conflict` API error, or null for any other error. */
export function allergyConflictsOf(error: unknown): AllergyConflict[] | null {
  if (!(error instanceof ApiError) || error.code !== "allergy_conflict") return null;
  const conflicts = (error.details as { conflicts?: AllergyConflict[] } | undefined)?.conflicts;
  return Array.isArray(conflicts) && conflicts.length ? conflicts : null;
}

export const ALLERGY_CONFLICT_MESSAGE = "This medicine conflicts with the patient's recorded allergies. Review them and document a clinical reason to proceed.";

export const ALLERGY_OVERRIDE_MIN_LENGTH = 10;

/**
 * Shown after the server refuses a prescription for a recorded allergy. The prescriber either
 * changes the medicine or documents why it is still given; the reason is kept on the order and audited.
 */
export function AllergyConflictPanel({ conflicts, reason, onReasonChange, id = "allergy-override-reason" }: {
  conflicts: AllergyConflict[];
  reason: string;
  onReasonChange: (value: string) => void;
  id?: string;
}) {
  return (
    <div className="mv-stack" role="group" aria-label="Allergy conflict">
      <Notice tone="danger" title="Allergy conflict">
        <ul className="mv-small" style={{ margin: 0, paddingLeft: 18 }}>
          {conflicts.map((conflict) => <li key={`${conflict.allergy}-${conflict.reason}`}>{conflict.reason}</li>)}
        </ul>
      </Notice>
      <Field label="Reason to prescribe despite the allergy" htmlFor={id} hint={`At least ${ALLERGY_OVERRIDE_MIN_LENGTH} characters. Recorded on the order and in the audit trail.`}>
        <Textarea id={id} value={reason} onChange={(event) => onReasonChange(event.target.value)} rows={2} required minLength={ALLERGY_OVERRIDE_MIN_LENGTH} />
      </Field>
    </div>
  );
}
