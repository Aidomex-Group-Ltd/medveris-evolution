import { useEffect, useMemo, useState } from "react";
import { Field, Input, Select } from "@medveris/ui";
import { ApiError } from "../lib/api";
import { useQuery } from "../lib/useQuery";
import type { PatientSummary } from "../lib/types";

interface Member { id: string; displayName: string; roles: string[] }

export type PickerPurpose = "care" | "billing" | "registration" | "records" | "department-request";

/** Preference order when the caller's preferred discovery purpose is not one their role may use. */
const PURPOSE_FALLBACK: readonly PickerPurpose[] = ["care", "department-request", "billing", "registration", "records"];

/** Picks the discovery purpose to search with: the preferred one if allowed, else the first allowed. */
export function choosePickerPurpose(preferred: PickerPurpose, allowed: readonly string[]): PickerPurpose | null {
  if (allowed.includes(preferred)) return preferred;
  return PURPOSE_FALLBACK.find((purpose) => allowed.includes(purpose)) ?? null;
}

interface PickerPatient { id: string; publicId: string; patientNumber?: string | null; givenName: string; familyName: string }

function patientLabel(patient: PickerPatient): string {
  return `${patient.familyName}, ${patient.givenName} — ${patient.patientNumber || patient.publicId}`;
}

/**
 * Patient picker for every department.
 *
 * Front-desk and clinical roles see the facility's recently linked patients straight away. Every role
 * that may discover patients can also search all facility-linked patients by name, patient number,
 * public ID or MRN through the purpose-bound, audited `/patients/discover`. Roles that may not list
 * recent patients (radiographer, laboratory, pharmacist, finance) therefore still find patients
 * registered at reception instead of getting a permission error.
 */
export function PatientPicker({ value, onChange, id = "patient-picker", label = "Patient", required = true, purpose = "care" }: {
  value: string;
  onChange: (value: string) => void;
  id?: string;
  label?: string;
  required?: boolean;
  /** Why the caller is looking for a patient; falls back to a purpose the role may use. */
  purpose?: PickerPurpose;
}) {
  const recent = useQuery<{ patients: PatientSummary[] }>("/patients/recent");
  const purposes = useQuery<{ purposes: string[] }>("/patients/discover/purposes");
  const searchPurpose = purposes.data ? choosePickerPurpose(purpose, purposes.data.purposes) : null;
  const [term, setTerm] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const handle = setTimeout(() => setDebounced(term.trim()), 250);
    return () => clearTimeout(handle);
  }, [term]);
  const searchPath = searchPurpose && debounced.length >= 2
    ? `/patients/discover?q=${encodeURIComponent(debounced)}&purpose=${searchPurpose}&limit=25`
    : null;
  const search = useQuery<{ patients: PickerPatient[] }>(searchPath);

  // Remember every patient seen so the selected one stays listed when the search changes.
  const [known, setKnown] = useState<Map<string, PickerPatient>>(() => new Map());
  useEffect(() => {
    const incoming = [...(recent.data?.patients ?? []), ...(search.data?.patients ?? [])];
    if (incoming.length === 0) return;
    setKnown((current) => {
      const next = new Map(current);
      for (const patient of incoming) next.set(patient.id, patient);
      return next;
    });
  }, [recent.data, search.data]);

  const options = useMemo(() => {
    const listed = searchPath ? (search.data?.patients ?? []) : (recent.data?.patients ?? []);
    const rows = [...listed];
    const selected = value ? known.get(value) : undefined;
    if (selected && !rows.some((row) => row.id === selected.id)) rows.unshift(selected);
    return rows;
  }, [searchPath, search.data, recent.data, value, known]);

  // A 403 on the recent list is expected for departmental roles: they search instead.
  const recentDenied = recent.cause instanceof ApiError && recent.cause.status === 403;
  const loading = searchPath ? search.loading : recent.loading && !recentDenied;
  let hint: string | undefined;
  if (searchPath && search.error) hint = search.error;
  else if (searchPath && search.data && search.data.patients.length === 0) hint = "No patients at this facility match that search.";
  else if (!searchPath && recent.error && !recentDenied) hint = recent.error;
  else if (!searchPath && recentDenied && searchPurpose) hint = "Type at least two characters of a name, patient number or MRN to find a patient.";
  else if (!searchPurpose && purposes.data) hint = "Your role may not search for patients.";
  let placeholder = "Select a patient…";
  if (loading) placeholder = searchPath ? "Searching patients…" : "Loading patients…";
  else if (searchPath) placeholder = `Select a patient (${search.data?.patients.length ?? 0} found)…`;

  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <div className="mv-patient-picker">
        {searchPurpose ? (
          <Input
            id={`${id}-search`}
            type="search"
            aria-label={`Search ${label.toLowerCase()}`}
            placeholder="Search by name, patient number or MRN"
            value={term}
            onChange={(event) => setTerm(event.target.value)}
            autoComplete="off"
          />
        ) : null}
        <Select id={id} value={value} onChange={(event) => onChange(event.target.value)} required={required} disabled={loading && options.length === 0}>
          <option value="">{placeholder}</option>
          {options.map((patient) => (
            <option key={patient.id} value={patient.id}>{patientLabel(patient)}</option>
          ))}
        </Select>
      </div>
    </Field>
  );
}

interface PatientEncounter { id: string; patientId: string; type: string; state: string; reason: string | null; openedAt: string; closedAt: string | null }

const ACTIVE_ENCOUNTER_STATES = new Set(["arrived", "triaged", "in-progress"]);

/**
 * Encounter picker scoped to the selected patient.
 *
 * Clinical forms list only active encounters. Billing passes `includeClosed` so completed visits, the
 * usual ones to invoice, are listed, and `required={false}` so an invoice can be raised without one.
 */
export function EncounterPicker({ value, onChange, patientId, id = "encounter-picker", label = "Active encounter", required = true, includeClosed = false }: {
  value: string;
  onChange: (value: string) => void;
  patientId?: string;
  id?: string;
  label?: string;
  required?: boolean;
  includeClosed?: boolean;
}) {
  const list = useQuery<{ encounters: PatientEncounter[] }>(patientId ? `/patients/${encodeURIComponent(patientId)}/encounters` : null);
  const encounters = (list.data?.encounters ?? []).filter((row) => includeClosed || ACTIVE_ENCOUNTER_STATES.has(row.state));
  const scopeHint = includeClosed ? "All of this patient's encounters, newest first." : "Only arrived, triaged or in-progress encounters are listed.";
  let placeholder = includeClosed ? "No encounter" : "Select an active encounter…";
  if (!patientId) placeholder = "Select a patient first…";
  else if (list.loading) placeholder = "Loading encounters…";
  else if (list.data && encounters.length === 0) placeholder = includeClosed ? "No encounters for this patient" : "No active encounters for this patient";
  return (
    <Field label={label} htmlFor={id} hint={list.error ?? scopeHint}>
      <Select id={id} value={value} onChange={(event) => onChange(event.target.value)} required={required} disabled={!patientId || list.loading}>
        <option value="">{placeholder}</option>
        {encounters.map((row) => (
          <option key={row.id} value={row.id}>{row.type} · {row.state} · {new Date(row.openedAt).toLocaleDateString()}{row.reason ? ` — ${row.reason}` : ""}</option>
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
