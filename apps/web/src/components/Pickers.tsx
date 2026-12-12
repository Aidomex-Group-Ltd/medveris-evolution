import { useEffect, useState } from "react";
import { Field, Input, Select } from "@medveris/ui";
import { useQuery } from "../lib/useQuery";
import type { PatientSummary, WorklistEncounter } from "../lib/types";

interface Member { id: string; displayName: string; roles: string[] }

/** A row of the tenant-wide registry search; encounter/queue fields describe the plain visit state. */
export interface PatientSearchRow extends PatientSummary {
  localMrn?: string | null;
  phone?: string | null;
  encounterId?: string | null;
  encounterState?: string | null;
  encounterType?: string | null;
  queueStatus?: string | null;
  queueName?: string | null;
}

/**
 * Shared patient search/select for every authorised department. Identity comes from the tenant-wide
 * registry, so a patient registered at reception is selectable by nursing, doctors, laboratory,
 * radiology, pharmacy, billing, cashiers and records without a department-specific patient list.
 * Searching an identity never grants access to that patient's clinical or financial records.
 */
export function PatientSearchSelect({ value, onChange, id = "patient-search", label = "Patient", required = true }: {
  value: string;
  onChange: (value: string) => void;
  id?: string;
  label?: string;
  required?: boolean;
}) {
  const [term, setTerm] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(term.trim()), 250);
    return () => clearTimeout(timer);
  }, [term]);
  const searching = query.length >= 2;
  const results = useQuery<{ patients: PatientSearchRow[]; hasMore: boolean }>(
    searching ? `/patients/search?q=${encodeURIComponent(query)}&limit=50` : null,
  );
  const recent = useQuery<{ patients: PatientSearchRow[] }>(searching ? null : "/patients/recent");
  const rows = searching ? results.data?.patients ?? [] : recent.data?.patients ?? [];
  const loading = searching ? results.loading : recent.loading;
  const error = searching ? results.error : recent.error;
  return (
    <div className="mv-stack">
      <Field label="Find patient" htmlFor={`${id}-query`} hint="PT ID, name, telephone, MRN or date of birth. Searches this facility's whole registry.">
        <Input id={`${id}-query`} value={term} onChange={(event) => setTerm(event.target.value)} placeholder="MVS-FMC-001, name or phone" autoComplete="off" />
      </Field>
      <Field label={label} htmlFor={id} hint={error ?? (searching ? "Matches from the facility registry." : "Recently registered patients at this facility.")}>
        <Select id={id} value={value} onChange={(event) => onChange(event.target.value)} required={required} disabled={loading}>
          <option value="">{loading ? "Loading patients…" : rows.length ? "Select a patient…" : searching ? "No patient matched" : "Select a patient…"}</option>
          {rows.map((patient) => (
            <option key={patient.id} value={patient.id}>
              {patient.familyName}, {patient.givenName} — {patient.patientNumber ?? patient.publicId}
              {patient.encounterState ? ` · ${patient.encounterState} encounter` : ""}
              {patient.queueStatus ? ` · ${patient.queueStatus}` : ""}
            </option>
          ))}
        </Select>
      </Field>
    </div>
  );
}

export function PatientPicker(props: Parameters<typeof PatientSearchSelect>[0]) {
  return <PatientSearchSelect {...props} />;
}

export function EncounterPicker({ value, onChange, patientId, id = "encounter-picker", label = "Active encounter" }: {
  value: string;
  onChange: (value: string) => void;
  patientId?: string;
  id?: string;
  label?: string;
}) {
  const worklist = useQuery<{ encounters: WorklistEncounter[] }>("/encounters/worklist");
  const encounters = (worklist.data?.encounters ?? []).filter((row) => !patientId || row.patientId === patientId);
  return (
    <Field label={label} htmlFor={id} hint={worklist.error ?? "Only arrived, triaged or in-progress encounters are listed."}>
      <Select id={id} value={value} onChange={(event) => onChange(event.target.value)} required disabled={worklist.loading}>
        <option value="">{worklist.loading ? "Loading encounters…" : "Select an active encounter…"}</option>
        {encounters.map((row) => (
          <option key={row.id} value={row.id}>{row.givenName} {row.familyName} — {row.type} · {row.state} · {row.publicId}</option>
        ))}
      </Select>
    </Field>
  );
}

export function MemberPicker({ value, onChange, id = "member-picker", label = "Recipient", required = true }: {
  value: string;
  onChange: (value: string) => void;
  id?: string;
  label?: string;
  required?: boolean;
}) {
  const members = useQuery<{ members: Member[] }>("/directory/clinical-members");
  return (
    <Field label={label} htmlFor={id} hint={members.error ?? undefined}>
      <Select id={id} value={value} onChange={(event) => onChange(event.target.value)} required={required} disabled={members.loading}>
        <option value="">{members.loading ? "Loading members…" : "Select a clinical member…"}</option>
        {members.data?.members.map((member) => (
          <option key={member.id} value={member.id}>{member.displayName} ({member.roles.join(", ")})</option>
        ))}
      </Select>
    </Field>
  );
}

export function PatientContextLink({ patientId, label = "Open patient diagnostics" }: { patientId: string; label?: string }) {
  return <a href={`/diagnostics?patientId=${patientId}`}>{label}</a>;
}
