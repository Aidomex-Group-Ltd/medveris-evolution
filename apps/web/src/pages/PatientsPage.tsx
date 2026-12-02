import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, LoadingState, Notice, PageHeader, Select, Table } from "@medveris/ui";
import { api, ApiError, errorMessage } from "../lib/api";
import { PatientIdentifier } from "../components/PatientIdentifier";
import { useAuth } from "../lib/auth";
import { useQuery } from "../lib/useQuery";
import { departmentLabel, workspaceProfile } from "../lib/workspace";
import type { PatientSummary } from "../lib/types";

interface RecentResponse { patients: PatientSummary[] }
interface RegistrationBilling {
  status: "billed" | "already_billed" | "disabled" | "not_configured" | "unavailable";
  invoiceId?: string;
  amount?: number;
  currency?: string;
  reason?: string;
}
interface RegisterResponse { patient: { patientId: string; publicId: string; patientNumber?: string | null; duplicateReviewQueued: number; registrationBilling?: RegistrationBilling } }
interface DuplicateCandidate { id: string; publicId: string; patientNumber: string | null; givenName: string; familyName: string; dateOfBirth: string; phone: string | null }
interface ResolveResponse { matched: boolean; patient: PatientSummary | null; message?: string }
interface SearchResponse { patients: Array<PatientSummary & { localMrn: string | null }>; hasMore: boolean; offset: number; limit: number }

const SEARCH_PAGE_SIZE = 25;

export function PatientsPage() {
  const navigate = useNavigate();
  const { me } = useAuth();
  const unitDepartment = workspaceProfile(me?.activeTenant).unitDepartment;
  const clinical = (me?.activeTenant?.roles ?? []).some((role) => ["clinician", "nurse"].includes(role));
  const recent = useQuery<RecentResponse>("/patients/recent");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [resolved, setResolved] = useState<PatientSummary | null>(null);
  const [reason, setReason] = useState(unitDepartment ? `${departmentLabel(unitDepartment)} visit` : "Outpatient consultation");
  const [noMatch, setNoMatch] = useState<string | null>(null);
  // Stable per selected patient and reason, so a double click or retry cannot open two encounters.
  const encounterKey = useRef(crypto.randomUUID());
  useEffect(() => {
    encounterKey.current = crypto.randomUUID();
  }, [resolved?.id, reason]);
  const [search, setSearch] = useState<{ q: string; dateOfBirth: string; offset: number } | null>(null);
  const [searchResult, setSearchResult] = useState<SearchResponse | null>(null);
  const [duplicateReview, setDuplicateReview] = useState<{ form: HTMLFormElement; candidates: DuplicateCandidate[] } | null>(null);
  const [duplicateReason, setDuplicateReason] = useState("");

  async function runSearch(next: { q: string; dateOfBirth: string; offset: number }) {
    setBusy("search");
    setError(null);
    try {
      const params = new URLSearchParams({ q: next.q, limit: String(SEARCH_PAGE_SIZE), offset: String(next.offset) });
      if (next.dateOfBirth) params.set("dateOfBirth", next.dateOfBirth);
      setSearchResult(await api<SearchResponse>(`/patients/search?${params.toString()}`));
      setSearch(next);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(null);
    }
  }

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void runSearch({ q: String(data.get("q") ?? "").trim(), dateOfBirth: String(data.get("searchDob") ?? ""), offset: 0 });
  }

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await submitRegistration(event.currentTarget, false);
  }

  async function submitRegistration(form: HTMLFormElement, confirmDuplicate: boolean) {
    setBusy("register");
    setError(null);
    setMessage(null);
    const data = new FormData(form);
    try {
      const response = await api<RegisterResponse>("/reception/patients", {
        method: "POST",
        body: {
          givenName: String(data.get("givenName") ?? ""),
          familyName: String(data.get("familyName") ?? ""),
          dateOfBirth: String(data.get("dateOfBirth") ?? ""),
          sex: String(data.get("sex") ?? "unknown"),
          phone: String(data.get("phone") ?? ""),
          email: String(data.get("email") ?? ""),
          identityConfidence: String(data.get("identityConfidence") ?? "confirmed-verbal"),
          assistedWithoutContactDetails: data.get("assisted") === "on",
          confirmDuplicate,
          ...(confirmDuplicate ? { duplicateReason: duplicateReason.trim() } : {}),
        },
      });
      const billing = response.patient.registrationBilling;
      const billingNote = billing?.status === "billed" ? ` Initial registration charge created (${billing.amount ?? ""} ${billing.currency ?? ""}) and added to billing radar.` : billing?.status === "already_billed" ? " Initial registration charge already exists for this patient at this facility." : billing?.status === "unavailable" || billing?.status === "not_configured" ? ` Initial registration charge not created: ${billing.reason ?? "configuration unavailable"}.` : "";
      const displayId = response.patient.patientNumber ?? response.patient.publicId;
      setMessage(`Registered ${displayId}.${response.patient.duplicateReviewQueued ? ` ${response.patient.duplicateReviewQueued} duplicate candidate(s) queued for manual review; no automatic merge occurred.` : ""}${billingNote}`);
      setResolved({ id: response.patient.patientId, publicId: response.patient.publicId, patientNumber: response.patient.patientNumber, givenName: String(data.get("givenName")), familyName: String(data.get("familyName")), dateOfBirth: String(data.get("dateOfBirth")), sex: String(data.get("sex")) });
      setDuplicateReview(null);
      setDuplicateReason("");
      form.reset();
      recent.reload();
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "possible_duplicate_patient") {
        const details = cause.details as { candidates?: DuplicateCandidate[] } | undefined;
        setDuplicateReview({ form, candidates: details?.candidates ?? [] });
        setError(cause.message);
        return;
      }
      setError(errorMessage(cause));
    } finally {
      setBusy(null);
    }
  }

  async function resolve(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy("resolve");
    setError(null);
    setMessage(null);
    setResolved(null);
    setNoMatch(null);
    const data = new FormData(event.currentTarget);
    try {
      const response = await api<ResolveResponse>("/patients/resolve", {
        method: "POST",
        body: { publicId: String(data.get("publicId") ?? "").trim(), familyName: String(data.get("familyName") ?? ""), dateOfBirth: String(data.get("dateOfBirth") ?? "") },
      });
      if (response.matched && response.patient) setResolved(response.patient);
      else setNoMatch(response.message ?? "No patient matched the supplied details");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(null);
    }
  }

  async function enrollHere() {
    if (!resolved) return;
    setBusy("enroll");
    setError(null);
    setMessage(null);
    try {
      const response = await api<{ ok: boolean; patient: { id: string; publicId: string; patientNumber?: string | null }; alreadyLinked: boolean; registrationBilling?: RegistrationBilling }>("/patients/enroll", {
        method: "POST",
        body: { publicId: resolved.publicId, familyName: resolved.familyName, dateOfBirth: resolved.dateOfBirth },
      });
      const billing = response.registrationBilling;
      const billingNote = billing?.status === "billed" ? ` Initial registration charge created (${billing.amount ?? ""} ${billing.currency ?? ""}).` : billing?.status === "already_billed" ? " Initial registration charge already recorded." : billing?.status === "unavailable" || billing?.status === "not_configured" ? ` Initial registration charge not created: ${billing.reason ?? "configuration unavailable"}.` : "";
      const displayId = response.patient.patientNumber ?? response.patient.publicId;
      setMessage(`${response.alreadyLinked ? "This patient is already registered here" : `${displayId} is now registered at this facility`}. You can start the visit.${billingNote}`);
      setResolved({ ...resolved, publicId: response.patient.publicId, patientNumber: response.patient.patientNumber, linked: true });
      recent.reload();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(null);
    }
  }

  async function startEncounter() {
    if (!resolved) return;
    setBusy("encounter");
    setError(null);
    try {
      const response = await api<{ encounterId: string }>("/encounters", {
        method: "POST",
        body: { patientId: resolved.id, type: "walk-in", reason },
        headers: { "idempotency-key": `walk-in-${resolved.id}-${encounterKey.current}` },
      });
      // A standalone laboratory, imaging centre or pharmacy logs the requested work next; a facility opens the visit chart.
      navigate(unitDepartment && !clinical ? `/visits?encounter=${response.encounterId}` : `/encounters/${response.encounterId}`);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mv-stack">
      <nav className="mv-tabs" aria-label="Patient areas">
        <NavLink className={({ isActive }) => `mv-tab${isActive ? " is-active" : ""}`} end to="/patients">Patients</NavLink>
        <NavLink className={({ isActive }) => `mv-tab${isActive ? " is-active" : ""}`} to="/visits">Visits</NavLink>
        <NavLink className={({ isActive }) => `mv-tab${isActive ? " is-active" : ""}`} to="/queues">Queues</NavLink>
      </nav>
      <PageHeader
        eyebrow="Reception"
        title="Patients"
        description="Register or find a patient, then record the visit. Exact lookup accepts a PT ID or legacy public ID plus identity confirmation; lists show minimum reception data only."
        actions={<Link className="mv-button mv-button--secondary mv-button--md" to="/visits">Today's visits</Link>}
      />
      {error ? <ErrorState message={error} /> : null}
      {message ? <Notice tone="success" title="Patient registered">{message}</Notice> : null}
      {duplicateReview ? (
        <Notice tone="warning" title="Possible duplicate patient">
          <p>This facility already has a patient with matching identity details. Enrol that patient instead, or record why this registration is a different person.</p>
          <ul className="mv-small">
            {duplicateReview.candidates.map((candidate) => (
              <li key={candidate.id}>
                <strong>{candidate.givenName} {candidate.familyName}</strong> · PT ID {candidate.patientNumber ?? "pending"} · DOB {candidate.dateOfBirth}
              </li>
            ))}
          </ul>
          <Field label="Reason this is a different person" htmlFor="duplicate-reason"><Input id="duplicate-reason" value={duplicateReason} onChange={(event) => setDuplicateReason(event.target.value)} placeholder="For example: verified different national ID and address" /></Field>
          <Button variant="secondary" disabled={busy === "register" || duplicateReason.trim().length < 3} onClick={() => void submitRegistration(duplicateReview.form, true)}>{busy === "register" ? "Registering…" : "Register as a distinct patient"}</Button>
        </Notice>
      ) : null}
      {noMatch ? (
        <Notice tone="warning" title="No matching patient">
          {noMatch}. Check the ID on the patient's card, the spelling of the family name and the date of birth, or search this facility's patients below. Register a new patient only if they have never been registered.
        </Notice>
      ) : null}
      {resolved ? (
        <Card title="Patient confirmed" description="A patient ID locates identity; it does not authorize clinical record access.">
          <div className="mv-spread">
            <div>
              <strong>{resolved.givenName} {resolved.familyName}</strong>
              <div className="mv-small mv-muted"><PatientIdentifier patient={resolved} /> · DOB {resolved.dateOfBirth} · {resolved.sex}</div>
              {resolved.mergedFrom ? <div className="mv-small"><Badge tone="warning">{`ID ${resolved.mergedFrom} was merged into this record`}</Badge></div> : null}
            </div>
            {resolved.linked === false ? (
              <div className="mv-stack mv-small">
                <Badge tone="warning">Not yet registered at this facility</Badge>
                <Button variant="secondary" disabled={busy !== null} onClick={() => void enrollHere()}>{busy === "enroll" ? "Adding…" : "Add to this facility"}</Button>
              </div>
            ) : null}
            <div className="mv-form-grid">
              <Field label="Encounter reason" htmlFor="encounter-reason"><Input id="encounter-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Enter the reason" /></Field>
              <div className="mv-field"><span className="mv-field__label" aria-hidden="true">&nbsp;</span><Button onClick={() => void startEncounter()} disabled={busy === "encounter" || busy === "enroll" || !reason.trim()}>{busy === "encounter" ? "Starting…" : "Start walk-in encounter"}</Button></div>
            </div>
          </div>
        </Card>
      ) : null}

      <div className="mv-grid mv-grid--2">
        <Card title="Find or confirm a patient" description="Rate-limited and audited exact lookup.">
          <form className="mv-stack" onSubmit={resolve}>
            <Field label="PT ID or legacy public ID" htmlFor="resolve-id" hint="Formats: MVS-FMC-001 or MV-XXXX-XXXX-XXXX-XXXX"><Input id="resolve-id" name="publicId" required placeholder="MVS-FMC-001" autoComplete="off" /></Field>
            <div className="mv-form-grid">
              <Field label="Family name" htmlFor="resolve-family"><Input id="resolve-family" name="familyName" required /></Field>
              <Field label="Date of birth" htmlFor="resolve-dob"><Input id="resolve-dob" name="dateOfBirth" type="date" required placeholder="Select date of birth" /></Field>
            </div>
            <Button type="submit" disabled={busy === "resolve"}>{busy === "resolve" ? "Checking…" : "Confirm identity"}</Button>
          </form>
        </Card>
        <Card title="Assisted registration" description="A patient may be registered without a phone or national ID. Temporary and uncertain identities stay visibly marked.">
          <form className="mv-stack" onSubmit={register}>
            <div className="mv-form-grid">
              <Field label="Given name" htmlFor="reg-given"><Input id="reg-given" name="givenName" required /></Field>
              <Field label="Family name" htmlFor="reg-family"><Input id="reg-family" name="familyName" required /></Field>
            </div>
            <div className="mv-form-grid">
              <Field label="Date of birth" htmlFor="reg-dob"><Input id="reg-dob" name="dateOfBirth" type="date" required placeholder="Select date of birth" /></Field>
              <Field label="Sex"><Select name="sex" defaultValue="unknown"><option value="female">Female</option><option value="male">Male</option><option value="other">Other</option><option value="unknown">Unknown</option></Select></Field>
            </div>
            <Field label="Identity confidence"><Select name="identityConfidence" defaultValue="confirmed-verbal"><option value="confirmed-document">Confirmed from document</option><option value="confirmed-verbal">Confirmed verbally</option><option value="temporary">Temporary identity</option><option value="uncertain">Uncertain</option></Select></Field>
            <div className="mv-form-grid">
              <Field label="Phone (optional)" htmlFor="reg-phone"><Input id="reg-phone" name="phone" placeholder="Enter phone number" /></Field>
              <Field label="Email (optional)" htmlFor="reg-email"><Input id="reg-email" name="email" type="email" placeholder="Enter your email address" /></Field>
            </div>
            <label className="mv-row mv-small"><input type="checkbox" name="assisted" /> Registered without contact details</label>
            <Button type="submit" disabled={busy === "register"}>{busy === "register" ? "Registering…" : "Register patient"}</Button>
          </form>
        </Card>
      </div>

              <Card title="Search this facility's patients" description="Name, PT ID, legacy public ID or local MRN prefix. Only patients already linked to this facility are searched; searches are audited.">
        <form className="mv-form-grid" onSubmit={submitSearch}>
          <Field label="Name, PT ID, legacy ID or MRN" htmlFor="search-q" hint="At least 2 characters."><Input id="search-q" name="q" minLength={2} maxLength={120} required autoComplete="off" placeholder="Search" /></Field>
          <Field label="Date of birth (optional)" htmlFor="search-dob"><Input id="search-dob" name="searchDob" type="date" placeholder="Search" /></Field>
          <div className="mv-row"><Button type="submit" disabled={busy === "search"}>{busy === "search" ? "Searching…" : "Search"}</Button></div>
        </form>
        {searchResult && search ? (
          !searchResult.patients.length ? <EmptyState title="No patients found" description="No patient linked to this facility matches. Use exact lookup for patients registered elsewhere." /> : (
            <div className="mv-stack" style={{ marginTop: 12 }}>
              <Table head={["Patient", "PT ID", "MRN", "DOB", "Sex", ""]} caption="Facility patient search results">
                {searchResult.patients.map((patient) => (
                  <tr key={patient.id}>
                    <td><strong>{patient.givenName} {patient.familyName}</strong></td>
                    <td><PatientIdentifier patient={patient} /></td>
                    <td>{patient.localMrn ?? "—"}</td>
                    <td>{patient.dateOfBirth}</td>
                    <td>{patient.sex}</td>
                    <td><Button size="sm" variant="secondary" onClick={() => { setResolved(patient); setNoMatch(null); window.scrollTo({ top: 0, behavior: "smooth" }); }}>Select</Button></td>
                  </tr>
                ))}
              </Table>
              <div className="mv-row">
                <Button size="sm" variant="ghost" disabled={busy === "search" || search.offset === 0} onClick={() => void runSearch({ ...search, offset: Math.max(0, search.offset - SEARCH_PAGE_SIZE) })}>Previous</Button>
                <span className="mv-small mv-muted">Results {search.offset + 1}–{search.offset + searchResult.patients.length}</span>
                <Button size="sm" variant="ghost" disabled={busy === "search" || !searchResult.hasMore} onClick={() => void runSearch({ ...search, offset: search.offset + SEARCH_PAGE_SIZE })}>Next</Button>
              </div>
            </div>
          )
        ) : null}
      </Card>

      <Card title="Recently linked patients" description="This facility's local patient links only.">
        {recent.loading ? <LoadingState /> : recent.error ? <ErrorState message={recent.error} onRetry={recent.reload} /> : !recent.data?.patients.length ? <EmptyState title="No linked patients" description="Register a patient or resolve an existing public ID." /> : (
          <Table head={["Patient", "PT ID", "DOB", "Sex", "Release signed records"]} caption="Recent patient links">
            {recent.data.patients.map((patient) => (
              <tr key={patient.id}>
                <td><strong>{patient.givenName} {patient.familyName}</strong></td>
                <td><PatientIdentifier patient={patient} /></td>
                <td>{patient.dateOfBirth}</td>
                <td>{patient.sex}</td>
                <td><Badge tone={patient.releaseSignedRecords ? "success" : "warning"}>{patient.releaseSignedRecords ? "released" : "not released"}</Badge></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}
