import { useState, type FormEvent } from "react";
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, LoadingState, Notice, PageHeader, Select, Table, Tabs, Textarea } from "@medveris/ui";
import { ApiError, api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { formatDateTime } from "../lib/format";
import { useAction } from "../lib/useAction";
import { useQuery } from "../lib/useQuery";
import { MemberPicker, PatientPicker } from "../components/Pickers";

interface FormField { key: string; label: string; type: "text" | "textarea" | "number" | "select" | "boolean" | "datetime"; required?: boolean; options?: string[]; unit?: string; min?: number; max?: number }
interface ProcedureForm { checks: Array<{ key: string; label: string }>; fields: FormField[] }
interface CatalogEntry { id: string; code: string; name: string; discipline: string; riskClass: string; supervision: string; requiresApproval: boolean; requiresConsent: boolean; requiresOrder: boolean; status: string; version: number; eligibleRoles: string[] }
interface ProcedureRow { id: string; reference: string; code: string; name: string; status: string; indication: string; requestedByName: string; performerName: string | null; supervisorName: string | null; countersignRequired: boolean; countersignedAt: string | null; createdAt: string; version: number; givenName: string; familyName: string; summary: string | null }
interface Detail { record: ProcedureRow; form: ProcedureForm; events: Array<{ action: string; reason: string | null; createdAt: string; actorName: string }> }

const STATUS_TONE: Record<string, "success" | "warning" | "danger" | "neutral" | "info"> = { requested: "warning", approved: "info", scheduled: "info", in_progress: "info", completed: "success", reviewed: "success", cancelled: "neutral", deferred: "warning" };

/** The reasons a procedure action was refused, from the server's central decision. */
function refusalReasons(error: unknown): string[] | null {
  if (!(error instanceof ApiError) || error.code !== "procedure_not_permitted") return null;
  const reasons = (error.details as { reasons?: string[] } | undefined)?.reasons;
  return Array.isArray(reasons) ? reasons : null;
}

export function ProceduresPage() {
  const { me } = useAuth();
  const roles = me?.activeTenant?.roles ?? [];
  const manages = roles.some((role) => ["medical_director", "facility_admin"].includes(role));
  const [tab, setTab] = useState<"patient" | "countersign" | "catalogue">("patient");
  return (
    <div className="mv-stack">
      <PageHeader eyebrow="Clinical care" title="Procedures" description="Each procedure is checked before it starts: your role and privileges, approval, order, consent and supervision. Documentation follows the procedure's own form." />
      <Tabs label="Procedure sections" value={tab} onChange={setTab} options={[
        { value: "patient", label: "Patient procedures" },
        { value: "countersign", label: "To countersign" },
        { value: "catalogue", label: "Catalogue" },
      ]} />
      {tab === "patient" ? <PatientProcedures /> : null}
      {tab === "countersign" ? <CountersignQueue /> : null}
      {tab === "catalogue" ? <Catalogue manages={manages} /> : null}
    </div>
  );
}

function PatientProcedures() {
  const [patientId, setPatientId] = useState("");
  const catalog = useQuery<{ catalog: CatalogEntry[] }>("/procedures/catalog");
  const procedures = useQuery<{ procedures: ProcedureRow[] }>(patientId ? `/patients/${patientId}/procedures` : null);
  const action = useAction();
  const [code, setCode] = useState("");
  const [indication, setIndication] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);

  async function request(event: FormEvent) {
    event.preventDefault();
    const ok = await action.run("request", async () => {
      await api(`/patients/${patientId}/procedures`, { method: "POST", body: { code, indication } });
      return "Procedure requested.";
    });
    if (ok) { setIndication(""); procedures.reload(); }
  }

  const active = (catalog.data?.catalog ?? []).filter((entry) => entry.status === "active");
  return (
    <div className="mv-stack">
      <Card title="Patient"><PatientPicker value={patientId} onChange={(value) => { setPatientId(value); setOpenId(null); }} /></Card>
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      {patientId ? (
        <>
          <Card title="Request a procedure">
            {!active.length ? <EmptyState title="No catalogue yet" description="The medical director or a facility administrator loads the standard catalogue." /> : (
              <form className="mv-stack" onSubmit={request}>
                <div className="mv-form-grid">
                  <Field label="Procedure" htmlFor="proc-code"><Select id="proc-code" value={code} onChange={(event) => setCode(event.target.value)} required><option value="">Choose…</option>{active.map((entry) => <option key={entry.code} value={entry.code}>{entry.name} ({entry.code})</option>)}</Select></Field>
                  <Field label="Indication" htmlFor="proc-indication"><Input id="proc-indication" value={indication} onChange={(event) => setIndication(event.target.value)} required minLength={3} /></Field>
                </div>
                <Button type="submit" disabled={action.busy !== null || !code || indication.trim().length < 3}>Request</Button>
              </form>
            )}
          </Card>
          <Card title="Procedures">
            {procedures.loading ? <LoadingState /> : !procedures.data?.procedures.length ? <EmptyState title="No procedures" description="Requested and performed procedures appear here." /> : (
              <Table head={["Procedure", "Status", "Requested", "Performer", ""]} caption="Procedures">
                {procedures.data.procedures.map((row) => (
                  <tr key={row.id}>
                    <td><strong>{row.name}</strong><div className="mv-small mv-muted">{row.reference} · {row.indication}</div></td>
                    <td><Badge tone={STATUS_TONE[row.status] ?? "neutral"}>{row.status.replace("_", " ")}</Badge>{row.countersignRequired && !row.countersignedAt ? <> <Badge tone="warning">awaiting countersign</Badge></> : null}</td>
                    <td className="mv-small">{row.requestedByName}<div className="mv-muted">{formatDateTime(row.createdAt)}</div></td>
                    <td className="mv-small">{row.performerName ?? "—"}{row.supervisorName ? <div className="mv-muted">supervised by {row.supervisorName}</div> : null}</td>
                    <td><Button size="sm" variant="secondary" onClick={() => setOpenId(row.id)}>Open</Button></td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>
          {openId ? <ProcedureDetail id={openId} onChanged={procedures.reload} /> : null}
        </>
      ) : null}
    </div>
  );
}

function ProcedureDetail({ id, onChanged }: { id: string; onChanged: () => void }) {
  const detail = useQuery<Detail>(`/procedures/${id}`);
  const action = useAction();
  const [reasons, setReasons] = useState<string[] | null>(null);
  const [supervisorId, setSupervisorId] = useState("");
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  const [values, setValues] = useState<Record<string, string | boolean>>({});

  if (detail.loading && !detail.data) return <LoadingState />;
  if (!detail.data) return detail.error ? <ErrorState message={detail.error} /> : null;
  const { record, form, events } = detail.data;

  async function run(key: string, work: () => Promise<unknown>, message: string) {
    setReasons(null);
    const ok = await action.run(key, async () => {
      try {
        await work();
      } catch (cause) {
        const refused = refusalReasons(cause);
        if (refused) { setReasons(refused); throw new Error("This procedure cannot go ahead yet."); }
        throw cause;
      }
      return message;
    });
    if (ok) { detail.reload(); onChanged(); }
  }

  const transition = (to: string, extra: Record<string, unknown> = {}) => run(to, () => api(`/procedures/${id}/transition`, { method: "POST", body: { to, expectedVersion: record.version, ...extra } }), `Procedure ${to.replace("_", " ")}.`);
  const document = (mode: "draft" | "final") => run(mode, () => api(`/procedures/${id}/documentation`, {
    method: "POST",
    body: { mode, checks, values: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, form.fields.find((field) => field.key === key)?.type === "number" && value !== "" ? Number(value) : value])), expectedVersion: record.version },
  }), mode === "final" ? "Procedure completed." : "Draft saved.");

  return (
    <Card title={`${record.name} — ${record.reference}`} description={record.indication}>
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      {reasons ? <Notice tone="warning" title="Before this procedure can go ahead"><ul className="mv-small" style={{ margin: 0, paddingLeft: 18 }}>{reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul></Notice> : null}
      <div className="mv-row" style={{ gap: 6, flexWrap: "wrap" }}>
        {record.status === "requested" ? <Button size="sm" variant="secondary" onClick={() => void transition("approved")}>Approve</Button> : null}
        {["requested", "approved", "scheduled", "deferred"].includes(record.status) ? (
          <>
            <MemberPicker value={supervisorId} onChange={setSupervisorId} label="Supervisor (if required)" />
            <Button size="sm" onClick={() => void transition("in_progress", supervisorId ? { supervisorId } : {})}>Start</Button>
            <Button size="sm" variant="ghost" onClick={() => { const reason = window.prompt("Why is it cancelled?"); if (reason) void transition("cancelled", { reason }); }}>Cancel</Button>
          </>
        ) : null}
      </div>
      {record.status === "in_progress" ? (
        <form className="mv-stack" onSubmit={(event) => { event.preventDefault(); void document("final"); }} style={{ marginTop: 12 }}>
          <fieldset className="mv-stack" style={{ border: 0, padding: 0, gap: 4 }}>
            <legend className="mv-field__label">Safety checks</legend>
            {form.checks.map((check) => <label key={check.key} className="mv-row"><input type="checkbox" checked={Boolean(checks[check.key])} onChange={(event) => setChecks({ ...checks, [check.key]: event.target.checked })} /> {check.label}</label>)}
          </fieldset>
          <div className="mv-form-grid">
            {form.fields.map((field) => (
              <Field key={field.key} label={`${field.label}${field.unit ? ` (${field.unit})` : ""}${field.required ? " *" : ""}`} htmlFor={`pf-${field.key}`}>
                {field.type === "select" ? <Select id={`pf-${field.key}`} value={String(values[field.key] ?? "")} onChange={(event) => setValues({ ...values, [field.key]: event.target.value })}><option value="">Choose…</option>{field.options?.map((option) => <option key={option} value={option}>{option}</option>)}</Select>
                  : field.type === "boolean" ? <input id={`pf-${field.key}`} type="checkbox" checked={values[field.key] === true} onChange={(event) => setValues({ ...values, [field.key]: event.target.checked })} />
                  : field.type === "textarea" ? <Textarea id={`pf-${field.key}`} value={String(values[field.key] ?? "")} onChange={(event) => setValues({ ...values, [field.key]: event.target.value })} rows={2} />
                  : <Input id={`pf-${field.key}`} type={field.type === "number" ? "number" : field.type === "datetime" ? "datetime-local" : "text"} min={field.min} max={field.max} value={String(values[field.key] ?? "")} onChange={(event) => setValues({ ...values, [field.key]: event.target.value })} />}
              </Field>
            ))}
          </div>
          <div className="mv-row">
            <Button type="button" variant="secondary" onClick={() => void document("draft")} disabled={action.busy !== null}>Save draft</Button>
            <Button type="submit" disabled={action.busy !== null}>Complete procedure</Button>
          </div>
        </form>
      ) : null}
      {record.summary ? <pre className="mv-small" style={{ whiteSpace: "pre-wrap", marginTop: 12 }}>{record.summary}</pre> : null}
      <ul className="mv-small" style={{ marginTop: 12 }}>{events.map((event) => <li key={`${event.action}-${event.createdAt}`}>{formatDateTime(event.createdAt)} — {event.action.replace("transition.", "").replace("_", " ")} by {event.actorName}{event.reason ? ` (${event.reason})` : ""}</li>)}</ul>
    </Card>
  );
}

function CountersignQueue() {
  const queue = useQuery<{ procedures: ProcedureRow[] }>("/procedures/countersign-queue");
  const action = useAction();
  async function countersign(row: ProcedureRow) {
    await action.run(row.id, async () => {
      await api(`/procedures/${row.id}/countersign`, { method: "POST" });
      queue.reload();
      return "Countersigned.";
    });
  }
  return (
    <Card title="Procedures to countersign" description="Supervised procedures where you are the named supervisor.">
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      {queue.loading ? <LoadingState /> : !queue.data?.procedures.length ? <EmptyState title="Nothing to countersign" description="Supervised procedures appear here once completed." /> : (
        <Table head={["Procedure", "Patient", "Performer", ""]} caption="Procedures to countersign">
          {queue.data.procedures.map((row) => (
            <tr key={row.id}>
              <td><strong>{row.name}</strong><div className="mv-small mv-muted">{row.reference}</div>{row.summary ? <pre className="mv-small" style={{ whiteSpace: "pre-wrap" }}>{row.summary}</pre> : null}</td>
              <td>{row.givenName} {row.familyName}</td>
              <td className="mv-small">{row.performerName}</td>
              <td><Button size="sm" onClick={() => void countersign(row)} disabled={action.busy !== null}>Countersign</Button></td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

function Catalogue({ manages }: { manages: boolean }) {
  const catalog = useQuery<{ catalog: CatalogEntry[] }>("/procedures/catalog");
  const action = useAction();
  async function loadStandard() {
    await action.run("standard", async () => {
      const result = await api<{ added: string[] }>("/procedures/catalog/standard", { method: "POST", body: {} });
      catalog.reload();
      return `${result.added.length} standard procedures added.`;
    });
  }
  return (
    <Card title="Procedures catalogue" description="Who may perform each procedure and what it needs first. The medical director edits entries; every change keeps a version.">
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      {manages ? <Button size="sm" variant="secondary" onClick={() => void loadStandard()} disabled={action.busy !== null}>Load the standard catalogue</Button> : null}
      {catalog.loading ? <LoadingState /> : !catalog.data?.catalog.length ? <EmptyState title="No procedures" description="Load the standard catalogue to start." /> : (
        <Table head={["Procedure", "Discipline", "Risk", "Needs", "Status"]} caption="Procedures catalogue">
          {catalog.data.catalog.map((entry) => (
            <tr key={entry.id}>
              <td><strong>{entry.name}</strong><div className="mv-small mv-muted">{entry.code} · v{entry.version} · {entry.eligibleRoles.join(", ")}</div></td>
              <td>{entry.discipline}</td>
              <td><Badge tone={entry.riskClass === "high" ? "danger" : entry.riskClass === "moderate" ? "warning" : "neutral"}>{entry.riskClass}</Badge></td>
              <td className="mv-small">{[entry.requiresApproval && "approval", entry.requiresOrder && "order", entry.requiresConsent && "consent", entry.supervision !== "none" && `${entry.supervision} supervision`].filter(Boolean).join(", ") || "—"}</td>
              <td><Badge tone={entry.status === "active" ? "success" : "neutral"}>{entry.status}</Badge></td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}
