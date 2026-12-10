import { useState, type FormEvent } from "react";
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, LoadingState, Notice, PageHeader, Select, Table, Tabs, Textarea } from "@medveris/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { formatDateTime } from "../lib/format";
import { useAction } from "../lib/useAction";
import { useQuery } from "../lib/useQuery";
import { PatientPicker } from "../components/Pickers";
import { SignaturePad } from "../components/consent/SignaturePad";

interface Category { code: string; name: string; kind: string; witnessRequired: boolean; signatureRequired: boolean; defaultValidityDays: number }
interface ConsentRow { id: string; reference: string; categoryCode: string; categoryName: string; procedureCode: string | null; status: string; state: string; decision: string | null; method: string | null; expiresAt: string | null; obtainedByName: string; createdAt: string; version: number }
interface Representative { id: string; name: string; relationship: string; authorityBasis: string; status: string }
interface DocumentVersion { id: string; code: string; version: number; categoryCode: string; language: string; title: string; status: string; authorName: string; createdAt: string }
interface ConsentException { id: string; reference: string; trigger: string; procedureCode: string | null; emergency: string; intervention: string; expiresAt: string; reviewedAt: string | null; reviewOutcome: string | null; givenName: string; familyName: string; createdByName: string }

const STATE_TONE: Record<string, "success" | "warning" | "danger" | "neutral" | "info"> = { active: "success", verified: "success", signed: "info", presented: "warning", pending_signature: "warning", declined: "danger", withdrawn: "danger", expired: "neutral", voided: "neutral", deferred: "warning", superseded: "neutral" };

export function ConsentCentrePage() {
  const { me } = useAuth();
  const roles = me?.activeTenant?.roles ?? [];
  const governs = roles.some((role) => ["medical_director", "facility_admin"].includes(role));
  const [tab, setTab] = useState<"patient" | "documents" | "exceptions">("patient");
  return (
    <div className="mv-stack">
      <PageHeader eyebrow="Clinical governance" title="Consent" description="Informed consent to care: what was explained, who decided, how it was signed, and its history. Records are never deleted." />
      <Tabs label="Consent sections" value={tab} onChange={setTab} options={[
        { value: "patient", label: "Patient consent" },
        ...(governs ? [{ value: "documents" as const, label: "Documents" }] : []),
        { value: "exceptions", label: "Emergency exceptions" },
      ]} />
      {tab === "patient" ? <PatientConsent /> : null}
      {tab === "documents" && governs ? <Documents /> : null}
      {tab === "exceptions" ? <Exceptions canReview={roles.includes("medical_director")} /> : null}
    </div>
  );
}

function PatientConsent() {
  const [patientId, setPatientId] = useState("");
  const categories = useQuery<{ categories: Category[] }>("/consent/categories");
  const consents = useQuery<{ consents: ConsentRow[] }>(patientId ? `/patients/${patientId}/clinical-consents` : null);
  const representatives = useQuery<{ representatives: Representative[] }>(patientId ? `/patients/${patientId}/consent-representatives` : null);
  const action = useAction();
  const [categoryCode, setCategoryCode] = useState("procedure");
  const [procedureCode, setProcedureCode] = useState("");
  const [deciding, setDeciding] = useState<ConsentRow | null>(null);
  const [rep, setRep] = useState<Record<string, string>>({});

  async function present(event: FormEvent) {
    event.preventDefault();
    const ok = await action.run("present", async () => {
      await api(`/patients/${patientId}/clinical-consents`, { method: "POST", body: { categoryCode, procedureCode: categoryCode === "procedure" ? procedureCode : null } });
      return "Consent presented. Record the decision below.";
    });
    if (ok) consents.reload();
  }

  async function addRepresentative(event: FormEvent) {
    event.preventDefault();
    const ok = await action.run("rep", async () => {
      await api(`/patients/${patientId}/consent-representatives`, { method: "POST", body: { name: rep.name, relationship: rep.relationship, authorityBasis: rep.basis || "clinical_next_of_kin", verificationMethod: rep.verification } });
      return "Representative recorded.";
    });
    if (ok) { setRep({}); representatives.reload(); }
  }

  async function withdraw(row: ConsentRow) {
    const requester = window.prompt("Who is withdrawing consent? (name)");
    if (!requester) return;
    const verification = window.prompt("How was their identity confirmed?");
    if (!verification) return;
    await action.run(`withdraw-${row.id}`, async () => {
      await api(`/clinical-consents/${row.id}/withdraw`, { method: "POST", body: { scope: "full", requestedBy: "patient", requesterName: requester, verificationMethod: verification } });
      consents.reload();
      return "Consent withdrawn.";
    });
  }

  return (
    <div className="mv-stack">
      <Card title="Patient"><PatientPicker value={patientId} onChange={(value) => { setPatientId(value); setDeciding(null); }} /></Card>
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      {patientId ? (
        <>
          <Card title="Present a consent">
            <form className="mv-stack" onSubmit={present}>
              <div className="mv-form-grid">
                <Field label="Consent for" htmlFor="consent-category"><Select id="consent-category" value={categoryCode} onChange={(event) => setCategoryCode(event.target.value)}>{(categories.data?.categories ?? []).map((category) => <option key={category.code} value={category.code}>{category.name}</option>)}</Select></Field>
                {categoryCode === "procedure" ? <Field label="Procedure code" htmlFor="consent-procedure" hint="For example MED-LP"><Input id="consent-procedure" value={procedureCode} onChange={(event) => setProcedureCode(event.target.value.toUpperCase())} required /></Field> : null}
              </div>
              <Button type="submit" disabled={action.busy !== null || (categoryCode === "procedure" && !procedureCode)}>Present</Button>
            </form>
          </Card>
          {deciding ? <DecisionForm consent={deciding} category={categories.data?.categories.find((category) => category.code === deciding.categoryCode)} representatives={representatives.data?.representatives ?? []} onDone={() => { setDeciding(null); consents.reload(); }} /> : null}
          <Card title="Consent records">
            {consents.loading ? <LoadingState /> : consents.error ? <ErrorState message={consents.error} onRetry={consents.reload} /> : !consents.data?.consents.length ? <EmptyState title="No consent recorded" description="Present a consent above." /> : (
              <Table head={["Reference", "For", "State", "Expires", "Obtained by", ""]} caption="Consent records">
                {consents.data.consents.map((row) => (
                  <tr key={row.id}>
                    <td className="mv-small">{row.reference}</td>
                    <td>{row.categoryName}{row.procedureCode ? <div className="mv-small mv-muted">{row.procedureCode}</div> : null}</td>
                    <td><Badge tone={STATE_TONE[row.state] ?? "neutral"}>{row.state.replace(/_/g, " ")}</Badge></td>
                    <td className="mv-small">{row.expiresAt ? formatDateTime(row.expiresAt) : "—"}</td>
                    <td className="mv-small">{row.obtainedByName}</td>
                    <td>
                      {["presented", "pending_signature"].includes(row.status) ? <Button size="sm" onClick={() => setDeciding(row)}>Record decision</Button> : null}
                      {["active", "verified", "signed"].includes(row.status) ? <Button size="sm" variant="ghost" onClick={() => void withdraw(row)} disabled={action.busy !== null}>Withdraw</Button> : null}
                    </td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>
          <Card title="Representatives" description="People with authority to decide for the patient when the patient cannot.">
            {(representatives.data?.representatives ?? []).map((row) => <div key={row.id} className="mv-small">{row.name} — {row.relationship} ({row.authorityBasis.replace(/_/g, " ")}) <Badge tone={row.status === "active" ? "success" : "neutral"}>{row.status}</Badge></div>)}
            <form className="mv-stack" onSubmit={addRepresentative} style={{ marginTop: 8 }}>
              <div className="mv-form-grid">
                <Field label="Name" htmlFor="rep-name"><Input id="rep-name" value={rep.name ?? ""} onChange={(event) => setRep({ ...rep, name: event.target.value })} required minLength={3} /></Field>
                <Field label="Relationship" htmlFor="rep-relationship"><Input id="rep-relationship" value={rep.relationship ?? ""} onChange={(event) => setRep({ ...rep, relationship: event.target.value })} required minLength={3} /></Field>
                <Field label="Authority" htmlFor="rep-basis"><Select id="rep-basis" value={rep.basis ?? "clinical_next_of_kin"} onChange={(event) => setRep({ ...rep, basis: event.target.value })}><option value="clinical_next_of_kin">Next of kin</option><option value="parent_of_minor">Parent of a minor</option></Select></Field>
                <Field label="How it was checked" htmlFor="rep-verification"><Input id="rep-verification" value={rep.verification ?? ""} onChange={(event) => setRep({ ...rep, verification: event.target.value })} required minLength={3} /></Field>
              </div>
              <Button type="submit" variant="secondary" size="sm" disabled={action.busy !== null}>Record representative</Button>
            </form>
          </Card>
        </>
      ) : null}
    </div>
  );
}

function DecisionForm({ consent, category, representatives, onDone }: { consent: ConsentRow; category?: Category; representatives: Representative[]; onDone: () => void }) {
  const action = useAction();
  const [values, setValues] = useState<Record<string, string>>({ decision: "agree", signerType: "patient", capacity: "has_capacity", method: "digital" });
  const [signature, setSignature] = useState<string | null>(null);
  const [witnessSignature, setWitnessSignature] = useState<string | null>(null);
  const [attests, setAttests] = useState(false);
  const set = (key: string) => (event: { target: { value: string } }) => setValues((current) => ({ ...current, [key]: event.target.value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    const ok = await action.run("decide", async () => {
      const result = await api<{ status: string }>(`/clinical-consents/${consent.id}/decision`, {
        method: "POST",
        body: {
          decision: values.decision, signerType: values.signerType, signerName: values.signerName ?? "", representativeId: values.representativeId || null,
          capacity: values.capacity, method: values.method, signature, witnessName: values.witnessName ?? "", witnessSignature,
          risksExplained: values.risks ?? "", benefitsExplained: values.benefits ?? "", alternativesExplained: values.alternatives ?? "",
          decisionNote: values.note ?? "", clinicianAttests: attests, expectedVersion: consent.version,
        },
      });
      return `Decision recorded: ${result.status}.`;
    });
    if (ok) onDone();
  }

  return (
    <Card title={`Decision — ${consent.categoryName}${consent.procedureCode ? ` (${consent.procedureCode})` : ""}`} description={category?.witnessRequired ? "This consent needs a witness." : undefined}>
      {action.error ? <ErrorState message={action.error} /> : null}
      <form className="mv-stack" onSubmit={submit}>
        <div className="mv-form-grid">
          <Field label="Decision" htmlFor="d-decision"><Select id="d-decision" value={values.decision} onChange={set("decision")}><option value="agree">Agrees</option><option value="decline">Declines</option><option value="defer">Wants more time</option></Select></Field>
          <Field label="Who decides" htmlFor="d-signer"><Select id="d-signer" value={values.signerType} onChange={set("signerType")}><option value="patient">The patient</option><option value="representative">A representative</option></Select></Field>
          <Field label="Capacity" htmlFor="d-capacity"><Select id="d-capacity" value={values.capacity} onChange={set("capacity")}><option value="has_capacity">Has capacity</option><option value="lacks_capacity">Lacks capacity</option><option value="minor">Minor</option></Select></Field>
          <Field label="How" htmlFor="d-method"><Select id="d-method" value={values.method} onChange={set("method")}><option value="digital">Signed on screen</option><option value="verbal">Verbal (with witness)</option></Select></Field>
          {values.signerType === "representative" ? <Field label="Representative" htmlFor="d-rep"><Select id="d-rep" value={values.representativeId ?? ""} onChange={set("representativeId")}><option value="">Choose…</option>{representatives.filter((row) => row.status === "active").map((row) => <option key={row.id} value={row.id}>{row.name} ({row.relationship})</option>)}</Select></Field> : null}
          <Field label="Name of the person signing" htmlFor="d-signer-name"><Input id="d-signer-name" value={values.signerName ?? ""} onChange={set("signerName")} /></Field>
          <Field label="Witness" htmlFor="d-witness"><Input id="d-witness" value={values.witnessName ?? ""} onChange={set("witnessName")} /></Field>
        </div>
        {values.decision === "agree" && category?.kind === "clinical" && category.code !== "general_treatment" ? (
          <>
            <Field label="Risks explained" htmlFor="d-risks"><Textarea id="d-risks" value={values.risks ?? ""} onChange={set("risks")} rows={2} /></Field>
            <Field label="Alternatives explained (including doing nothing)" htmlFor="d-alternatives"><Textarea id="d-alternatives" value={values.alternatives ?? ""} onChange={set("alternatives")} rows={2} /></Field>
          </>
        ) : null}
        <Field label="Note" htmlFor="d-note"><Input id="d-note" value={values.note ?? ""} onChange={set("note")} /></Field>
        {values.method === "digital" && values.decision === "agree" ? <SignaturePad label="Signature" onChange={setSignature} /> : null}
        {values.method === "digital" && values.witnessName ? <SignaturePad label="Witness signature" onChange={setWitnessSignature} /> : null}
        <label className="mv-row"><input type="checkbox" checked={attests} onChange={(event) => setAttests(event.target.checked)} /> I explained the information and answered the questions.</label>
        <Button type="submit" disabled={action.busy !== null || !attests}>{action.busy === "decide" ? "Saving…" : "Save decision"}</Button>
      </form>
    </Card>
  );
}

function Documents() {
  const documents = useQuery<{ documents: DocumentVersion[] }>("/consent/documents");
  const action = useAction();
  async function act(document: DocumentVersion, verb: "submit" | "approve" | "reject" | "retire") {
    await action.run(`${verb}-${document.id}`, async () => {
      await api(`/consent/documents/${document.id}/actions`, { method: "POST", body: { action: verb } });
      documents.reload();
      return `Document ${verb === "submit" ? "submitted" : verb === "approve" ? "approved" : verb === "reject" ? "rejected" : "retired"}.`;
    });
  }
  return (
    <Card title="Consent documents" description="A document is approved by someone other than the person who wrote or submitted it.">
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      {documents.loading ? <LoadingState /> : !documents.data?.documents.length ? <EmptyState title="No consent documents" description="Documents are written by the medical director or a facility administrator." /> : (
        <Table head={["Document", "Version", "Status", "Author", ""]} caption="Consent documents">
          {documents.data.documents.map((row) => (
            <tr key={row.id}>
              <td><strong>{row.title}</strong><div className="mv-small mv-muted">{row.code} · {row.categoryCode} · {row.language}</div></td>
              <td>{row.version}</td>
              <td><Badge tone={row.status === "published" ? "success" : row.status === "submitted" ? "warning" : "neutral"}>{row.status}</Badge></td>
              <td className="mv-small">{row.authorName}</td>
              <td>
                {["draft", "rejected"].includes(row.status) ? <Button size="sm" variant="secondary" onClick={() => void act(row, "submit")}>Submit</Button> : null}
                {row.status === "submitted" ? <><Button size="sm" onClick={() => void act(row, "approve")}>Approve</Button> <Button size="sm" variant="ghost" onClick={() => void act(row, "reject")}>Reject</Button></> : null}
                {row.status === "published" ? <Button size="sm" variant="ghost" onClick={() => void act(row, "retire")}>Retire</Button> : null}
              </td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

function Exceptions({ canReview }: { canReview: boolean }) {
  const exceptions = useQuery<{ exceptions: ConsentException[] }>("/consent-exceptions");
  const action = useAction();
  async function review(row: ConsentException, outcome: "appropriate" | "concerns") {
    const note = window.prompt("Review note (at least 5 characters)");
    if (!note || note.trim().length < 5) return;
    await action.run(`review-${row.id}`, async () => {
      await api(`/consent-exceptions/${row.id}/review`, { method: "POST", body: { outcome, note: note.trim() } });
      exceptions.reload();
      return "Exception reviewed.";
    });
  }
  return (
    <Card title="Emergency consent exceptions" description="Treatment given without consent in an emergency, for at most 24 hours. The medical director reviews each one.">
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      {exceptions.loading ? <LoadingState /> : !exceptions.data?.exceptions.length ? <EmptyState title="No exceptions" description="Emergency exceptions appear here for review." /> : (
        <Table head={["Reference", "Patient", "For", "Emergency", "Review", ""]} caption="Emergency consent exceptions">
          {exceptions.data.exceptions.map((row) => (
            <tr key={row.id}>
              <td className="mv-small">{row.reference}<div className="mv-muted">{row.createdByName}</div></td>
              <td>{row.givenName} {row.familyName}</td>
              <td className="mv-small">{row.trigger}{row.procedureCode ? ` · ${row.procedureCode}` : ""}<div>{row.intervention}</div></td>
              <td className="mv-small">{row.emergency}</td>
              <td>{row.reviewedAt ? <Badge tone={row.reviewOutcome === "appropriate" ? "success" : "warning"}>{row.reviewOutcome}</Badge> : <Badge tone="warning">awaiting review</Badge>}</td>
              <td>{canReview && !row.reviewedAt ? <><Button size="sm" onClick={() => void review(row, "appropriate")}>Appropriate</Button> <Button size="sm" variant="ghost" onClick={() => void review(row, "concerns")}>Concerns</Button></> : null}</td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}
