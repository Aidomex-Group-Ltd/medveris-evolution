import { useState } from "react";

export interface PatientIdentifierValue {
  publicId?: string | null;
  patientNumber?: string | null;
}

export function patientDisplayId(patient: PatientIdentifierValue | null | undefined): string | null {
  return patient?.patientNumber ?? patient?.publicId ?? null;
}

/**
 * The staff/patient-facing PT ID. The legacy public id is retained in the tooltip so an older card
 * can still be looked up, but the visible identifier is the one printed on documents and quoted.
 */
export function PatientIdentifier({
  patient,
  label = "PT ID",
  className,
}: {
  patient: PatientIdentifierValue | null | undefined;
  label?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const value = patientDisplayId(patient);
  if (!value) return <span className="mv-muted">PT ID pending</span>;
  const legacy = patient?.patientNumber && patient.publicId ? ` Legacy ID: ${patient.publicId}` : "";
  return (
    <button
      type="button"
      className={className ?? "mv-id"}
      title={`Copy PT ID: ${value}.${legacy}`}
      style={{ background: "none", border: 0, padding: 0, font: "inherit", color: "inherit", cursor: "pointer", textAlign: "left" }}
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {label}: {value}{copied ? " (copied)" : ""}
    </button>
  );
}
