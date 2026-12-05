import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Badge, Button, Card, DataList, EmptyState, ErrorState, Field, Input, LoadingState, Notice, PageHeader, Select, Table } from "@medveris/ui";
import { PatientIdentifier } from "../components/PatientIdentifier";
import { formatDateTime } from "../lib/format";
import { useQuery } from "../lib/useQuery";

interface WorkspacePatient {
  id: string;
  publicId: string;
  patientNumber: string | null;
  givenName: string;
  familyName: string;
  dateOfBirth: string | null;
  sex: string | null;
  localMrn: string | null;
}

interface WorkspaceResponse {
  redirect?: { publicId: string; id: string };
  mergedFrom?: string;
  sections?: string[];
  patient?: WorkspacePatient;
  mergedIdentities?: Array<{ id: string; publicId: string; patientNumber: string | null }>;
  encounters?: Array<{ id: string; type: string; state: string; reason: string | null; openedAt: string }>;
  departmentRequests?: Array<{ id: string; routingCode: string; description: string; priority: string; status: string; dueAt: string | null }>;
  invoices?: Array<{ id: string; number: string; status: string; currency: string; total: string | number; paid: string | number }>;
  emergencyOverrides?: Array<{ id: string; reason: string; startedAt: string; expiresAt: string; reviewStatus: string }>;
}

/**
 * One patient's composed workspace (Phase 3). The key is the public ID or record UUID; a merged
 * identity is replaced in the address bar by its survivor so bookmarks and old links keep working.
 * Sections come from the server's visibility matrix; a section the role may not see is not rendered.
 */
export function PatientWorkspacePage() {
  const { key = "" } = useParams();
  const navigate = useNavigate();
  const workspace = useQuery<WorkspaceResponse>(key ? `/patients/${encodeURIComponent(key)}/workspace` : null);
  const redirect = workspace.data?.redirect;

  useEffect(() => {
    if (redirect) navigate(`/patients/${encodeURIComponent(redirect.publicId)}/workspace?mergedFrom=${encodeURIComponent(workspace.data?.mergedFrom ?? "")}`, { replace: true });
  }, [redirect, navigate, workspace.data?.mergedFrom]);

  if (workspace.loading || redirect) return <LoadingState label="Opening patient workspace" />;
  if (workspace.error) return <ErrorState message={workspace.error} />;
  const data = workspace.data;
  if (!data?.patient) return <EmptyState title="Patient not found" description="This patient is not linked to your facility." />;
  const patient = data.patient;
  const mergedFrom = new URLSearchParams(window.location.search).get("mergedFrom");

  return (
    <div className="mv-stack">
      <PageHeader
        eyebrow="Patient workspace"
        title={`${patient.givenName} ${patient.familyName}`}
        actions={<Link to="/patients/discover"><Button variant="secondary">Find another patient</Button></Link>}
      />
      {mergedFrom ? <Notice title="Merged record">Record {mergedFrom} was merged into this patient. You have been redirected to the surviving record.</Notice> : null}
      <Card title="Identity">
        <DataList items={[
          { label: "PT ID", value: <PatientIdentifier patient={patient} /> },
          { label: "Date of birth", value: patient.dateOfBirth ?? "Not recorded" },
          { label: "Sex", value: patient.sex ?? "Not recorded" },
          { label: "Local MRN", value: patient.localMrn ?? "None" },
          ...(data.mergedIdentities?.length ? [{ label: "Merged records", value: data.mergedIdentities.map((m) => m.patientNumber ?? m.publicId).join(", ") }] : []),
        ]} />
      </Card>
      {data.encounters ? (
        <Card title="Visits">
          {data.encounters.length ? (
            <Table head={["Opened", "Type", "State", "Reason"]}>
              {data.encounters.map((e) => (
                <tr key={e.id}>
                  <td><Link to={`/encounters/${e.id}`}>{formatDateTime(e.openedAt)}</Link></td>
                  <td>{e.type}</td>
                  <td><Badge>{e.state}</Badge></td>
                  <td>{e.reason ?? ""}</td>
                </tr>
              ))}
            </Table>
          ) : <EmptyState title="No visits" description="This patient has no visits at this facility." />}
        </Card>
      ) : null}
      {data.departmentRequests ? (
        <Card title="Department requests">
          {data.departmentRequests.length ? (
            <Table head={["Department", "Request", "Priority", "Status", "Due"]}>
              {data.departmentRequests.map((r) => (
                <tr key={r.id}>
                  <td>{r.routingCode}</td>
                  <td>{r.description}</td>
                  <td>{r.priority}</td>
                  <td><Badge>{r.status}</Badge></td>
                  <td>{r.dueAt ? formatDateTime(r.dueAt) : ""}</td>
                </tr>
              ))}
            </Table>
          ) : <EmptyState title="No requests" description="No department requests for this patient." />}
        </Card>
      ) : null}
      {data.invoices ? (
        <Card title="Bills">
          {data.invoices.length ? (
            <Table head={["Number", "Status", "Total", "Paid"]}>
              {data.invoices.map((i) => (
                <tr key={i.id}>
                  <td><Link to={`/finance/invoices/${i.id}`}>{i.number}</Link></td>
                  <td><Badge>{i.status}</Badge></td>
                  <td>{Number(i.total).toLocaleString()} {i.currency}</td>
                  <td>{Number(i.paid).toLocaleString()} {i.currency}</td>
                </tr>
              ))}
            </Table>
          ) : <EmptyState title="No bills" description="No bills for this patient." />}
        </Card>
      ) : null}
      {data.emergencyOverrides?.length ? (
        <Card title="Emergency access">
          <Table head={["Started", "Expires", "Review", "Reason"]}>
            {data.emergencyOverrides.map((o) => (
              <tr key={o.id}>
                <td>{formatDateTime(o.startedAt)}</td>
                <td>{formatDateTime(o.expiresAt)}</td>
                <td><Badge>{o.reviewStatus}</Badge></td>
                <td>{o.reason}</td>
              </tr>
            ))}
          </Table>
        </Card>
      ) : null}
    </div>
  );
}

const PURPOSE_LABELS: Record<string, string> = {
  registration: "Registration",
  care: "Care",
  billing: "Billing",
  records: "Records",
  "department-request": "Department request",
};

interface DiscoverResult {
  id: string;
  publicId: string;
  patientNumber: string | null;
  givenName: string;
  familyName: string;
  dateOfBirth?: string | null;
}

/** Purpose-bound patient search: the caller says why they are searching, and the result fields follow. */
export function PatientDiscoverPage() {
  const purposes = useQuery<{ purposes: string[] }>("/patients/discover/purposes");
  const [purpose, setPurpose] = useState("");
  const [term, setTerm] = useState("");
  const [submitted, setSubmitted] = useState<string | null>(null);
  const available = purposes.data?.purposes ?? [];
  const chosen = purpose || available[0] || "";
  const results = useQuery<{ patients: DiscoverResult[] }>(submitted);

  function search(event: FormEvent) {
    event.preventDefault();
    if (term.trim().length < 2 || !chosen) return;
    setSubmitted(`/patients/discover?purpose=${encodeURIComponent(chosen)}&q=${encodeURIComponent(term.trim())}`);
  }

  if (purposes.loading) return <LoadingState label="Loading search" />;
  if (!available.length) return <EmptyState title="Patient search is not available" description="Your role does not search for patients." />;

  return (
    <div className="mv-stack">
      <PageHeader eyebrow="Patients" title="Find a patient" description="Search patients registered at this facility. Every search records its purpose." />
      <Card>
        <form className="mv-form-row" onSubmit={search}>
          <Field label="Purpose">
            <Select value={chosen} onChange={(e) => setPurpose(e.target.value)}>
              {available.map((p) => <option key={p} value={p}>{PURPOSE_LABELS[p] ?? p}</option>)}
            </Select>
          </Field>
          <Field label="Name, PT ID or MRN">
            <Input value={term} minLength={2} onChange={(e) => setTerm(e.target.value)} />
          </Field>
          <Button type="submit">Search</Button>
        </form>
      </Card>
      {results.error ? <ErrorState message={results.error} /> : null}
      {results.data ? (
        results.data.patients.length ? (
          <Table head={["Patient", "PT ID", "Date of birth"]}>
            {results.data.patients.map((p) => (
              <tr key={p.id}>
                <td><Link to={`/patients/${encodeURIComponent(p.publicId)}/workspace`}>{p.givenName} {p.familyName}</Link></td>
                <td><PatientIdentifier patient={p} /></td>
                <td>{p.dateOfBirth ?? ""}</td>
              </tr>
            ))}
          </Table>
        ) : <EmptyState title="No matches" description="No patient at this facility matches that search." />
      ) : null}
    </div>
  );
}
