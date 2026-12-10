import { useState, type FormEvent } from "react";
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, LoadingState, Notice, Select, Table, Textarea } from "@medveris/ui";
import { api } from "../../lib/api";
import { formatDate, formatDateTime, formatMoney } from "../../lib/format";
import { useAction } from "../../lib/useAction";
import { useQuery } from "../../lib/useQuery";
import { PatientPicker } from "../Pickers";

interface Authorization {
  id: string; payerName: string; memberNumber: string | null; authorizationNumber: string | null; status: string; currency: string;
  coverageLimit: string; usedAmount: string; scope: string[]; validUntil: string | null; version: number; createdAt: string;
}
interface Installment { sequence: number; dueOn: string; amount: number; paid: number; status: string }
interface Plan {
  id: string; mode: "installment" | "credit"; status: string; currency: string; total: string; deposit: string; creditLimit: string; usedAmount: string;
  scope: string[]; reason: string; version: number; createdAt: string; standing: { installments: Installment[]; arrears: number; onTrack: boolean; completed: boolean } | null;
}
interface Exception { id: string; kind: string; routingCodes: string[]; amount: string | null; reason: string; expiresAt: string; revokedAt: string | null; approvedByName: string }
interface Overview { insurance: Authorization[]; plans: Plan[]; exceptions: Exception[] }

const DEPARTMENTS = [["laboratory", "Laboratory"], ["imaging", "Imaging"], ["pharmacy", "Pharmacy"], ["procedure", "Procedures"], ["theatre", "Theatre"], ["nursing", "Nursing"], ["maternity", "Maternity"]] as const;
const scopeText = (scope: string[]) => (scope.length ? scope.join(", ") : "All departments");
const money = (value: string | number, currency: string) => formatMoney(Number(value), currency);

function ScopePicker({ value, onChange, idPrefix }: { value: string[]; onChange: (next: string[]) => void; idPrefix: string }) {
  return (
    <fieldset className="mv-row" style={{ border: 0, padding: 0, flexWrap: "wrap", gap: 10 }}>
      <legend className="mv-field__label">Departments covered (none ticked covers all)</legend>
      {DEPARTMENTS.map(([code, label]) => (
        <label key={code} className="mv-small" htmlFor={`${idPrefix}-${code}`}>
          <input id={`${idPrefix}-${code}`} type="checkbox" checked={value.includes(code)} onChange={(event) => onChange(event.target.checked ? [...value, code] : value.filter((item) => item !== code))} /> {label}
        </label>
      ))}
    </fieldset>
  );
}

/**
 * Financial clearance for one patient: insurer authorizations, payment plans and exceptions. These are
 * the covers the pay-before-service gate reads; installment payments are taken as ordinary invoice payments.
 */
export function ClearancePanel() {
  const [patientId, setPatientId] = useState("");
  const overview = useQuery<Overview>(patientId ? `/patients/${patientId}/financial-clearance` : null);
  const action = useAction();

  const [payer, setPayer] = useState("");
  const [member, setMember] = useState("");
  const [authScope, setAuthScope] = useState<string[]>([]);
  const [planMode, setPlanMode] = useState<"installment" | "credit">("installment");
  const [invoiceId, setInvoiceId] = useState("");
  const [deposit, setDeposit] = useState("0");
  const [count, setCount] = useState("3");
  const [firstDue, setFirstDue] = useState("");
  const [frequency, setFrequency] = useState("monthly");
  const [creditLimit, setCreditLimit] = useState("");
  const [planScope, setPlanScope] = useState<string[]>([]);
  const [planReason, setPlanReason] = useState("");
  const [exceptionReason, setExceptionReason] = useState("");
  const [exceptionDays, setExceptionDays] = useState("7");
  const [exceptionScope, setExceptionScope] = useState<string[]>([]);

  const invoices = useQuery<{ invoices: Array<{ id: string; number: string; status: string; total: string; paid: string; currency: string }> }>(patientId ? `/invoices?patientId=${patientId}` : null);

  async function run(key: string, work: () => Promise<unknown>, message: string) {
    const ok = await action.run(key, async () => { await work(); return message; });
    if (ok) overview.reload();
    return ok;
  }

  async function requestAuthorization(event: FormEvent) {
    event.preventDefault();
    const ok = await run("auth", () => api(`/patients/${patientId}/insurance-authorizations`, { method: "POST", body: { payerName: payer, memberNumber: member, currency: "UGX", scope: authScope } }), "Insurer authorization requested.");
    if (ok) { setPayer(""); setMember(""); setAuthScope([]); }
  }

  async function decide(row: Authorization, status: string) {
    let coverageLimit: number | null = null;
    if (status === "authorized" || status === "partially_authorized") {
      const entered = window.prompt(`Amount ${row.payerName} covers (${row.currency})`);
      if (!entered) return;
      coverageLimit = Number(entered);
      if (!(coverageLimit > 0)) return;
    }
    await run(`decide-${row.id}`, () => api(`/insurance-authorizations/${row.id}/decision`, { method: "POST", body: { status, coverageLimit, expectedVersion: row.version } }), "Insurer decision recorded.");
  }

  async function createPlan(event: FormEvent) {
    event.preventDefault();
    const body = planMode === "installment"
      ? { mode: "installment", invoiceId, initialDeposit: Number(deposit), count: Number(count), firstDueOn: firstDue, frequency, reason: planReason }
      : { mode: "credit", currency: "UGX", creditLimit: Number(creditLimit), scope: planScope, reason: planReason };
    const ok = await run("plan", () => api(`/patients/${patientId}/payment-plans`, { method: "POST", body }), "Payment plan approved.");
    if (ok) setPlanReason("");
  }

  async function cancelPlan(plan: Plan) {
    const reason = window.prompt("Why is this plan being cancelled? (at least 5 characters)");
    if (!reason || reason.trim().length < 5) return;
    await run(`cancel-${plan.id}`, () => api(`/payment-plans/${plan.id}/cancel`, { method: "POST", body: { reason: reason.trim(), expectedVersion: plan.version } }), "Payment plan cancelled.");
  }

  async function grantException(event: FormEvent) {
    event.preventDefault();
    const expiresAt = new Date(Date.now() + Number(exceptionDays) * 86_400_000).toISOString();
    const ok = await run("exception", () => api(`/patients/${patientId}/financial-exceptions`, { method: "POST", body: { kind: "financial", routingCodes: exceptionScope, reason: exceptionReason, expiresAt } }), "Financial exception granted.");
    if (ok) setExceptionReason("");
  }

  async function revoke(row: Exception) {
    const reason = window.prompt("Why is this exception being revoked? (at least 5 characters)");
    if (!reason || reason.trim().length < 5) return;
    await run(`revoke-${row.id}`, () => api(`/financial-exceptions/${row.id}/revoke`, { method: "POST", body: { reason: reason.trim() } }), "Exception revoked.");
  }

  const openInvoices = (invoices.data?.invoices ?? []).filter((invoice) => invoice.status !== "void" && Number(invoice.paid) < Number(invoice.total));

  return (
    <div className="mv-stack">
      <Card title="Patient" description="Covers let a department start a service the facility otherwise holds for payment.">
        <PatientPicker value={patientId} onChange={setPatientId} purpose="billing" />
      </Card>
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      {!patientId ? null : overview.loading ? <LoadingState /> : overview.error ? <ErrorState message={overview.error} onRetry={overview.reload} /> : overview.data ? (
        <>
          <Card title="Insurer authorizations">
            {overview.data.insurance.length ? (
              <Table head={["Payer", "Status", "Covered", "Used", "Departments", ""]} caption="Insurer authorizations">
                {overview.data.insurance.map((row) => (
                  <tr key={row.id}>
                    <td>{row.payerName}{row.authorizationNumber ? <div className="mv-small mv-muted">{row.authorizationNumber}</div> : null}</td>
                    <td><Badge tone={row.status.includes("authorized") ? "success" : row.status === "denied" ? "danger" : "warning"}>{row.status.replace(/_/g, " ")}</Badge></td>
                    <td>{Number(row.coverageLimit) ? money(row.coverageLimit, row.currency) : "—"}</td>
                    <td>{money(row.usedAmount, row.currency)}</td>
                    <td className="mv-small">{scopeText(row.scope)}{row.validUntil ? ` · until ${formatDate(row.validUntil)}` : ""}</td>
                    <td>{["requested", "eligibility_verified"].includes(row.status) ? (
                      <div className="mv-row" style={{ gap: 4 }}>
                        <Button size="sm" onClick={() => void decide(row, "authorized")} disabled={action.busy !== null}>Authorize</Button>
                        <Button size="sm" variant="ghost" onClick={() => void decide(row, "denied")} disabled={action.busy !== null}>Deny</Button>
                      </div>
                    ) : null}</td>
                  </tr>
                ))}
              </Table>
            ) : <EmptyState title="No insurer authorizations" description="Request one when the patient presents an insurance card." />}
            <form className="mv-stack" onSubmit={requestAuthorization} style={{ marginTop: 12 }}>
              <div className="mv-form-grid">
                <Field label="Payer" htmlFor="auth-payer"><Input id="auth-payer" value={payer} onChange={(event) => setPayer(event.target.value)} required minLength={2} /></Field>
                <Field label="Member number" htmlFor="auth-member"><Input id="auth-member" value={member} onChange={(event) => setMember(event.target.value)} /></Field>
              </div>
              <ScopePicker value={authScope} onChange={setAuthScope} idPrefix="auth-scope" />
              <Button type="submit" variant="secondary" disabled={action.busy !== null || payer.trim().length < 2}>Request authorization</Button>
            </form>
          </Card>

          <Card title="Payment plans">
            {overview.data.plans.length ? (
              <div className="mv-stack">
                {overview.data.plans.map((plan) => (
                  <div key={plan.id} className="mv-note">
                    <div className="mv-spread">
                      <span><strong>{plan.mode === "installment" ? `Installments on ${money(plan.total, plan.currency)}` : `Treatment credit up to ${money(plan.creditLimit, plan.currency)}`}</strong> <Badge tone={plan.status === "active" ? "info" : "neutral"}>{plan.status}</Badge>
                        {plan.standing ? <> <Badge tone={plan.standing.onTrack ? "success" : "danger"}>{plan.standing.onTrack ? "up to date" : `arrears ${money(plan.standing.arrears, plan.currency)}`}</Badge></> : null}</span>
                      <span className="mv-small mv-muted">{formatDateTime(plan.createdAt)}</span>
                    </div>
                    <div className="mv-small">{plan.reason}</div>
                    {plan.mode === "credit" ? <div className="mv-small">Used {money(plan.usedAmount, plan.currency)} · {scopeText(plan.scope)}</div> : null}
                    {plan.standing ? (
                      <ul className="mv-small">
                        <li>Deposit {money(plan.deposit, plan.currency)}</li>
                        {plan.standing.installments.map((row) => <li key={row.sequence}>{formatDate(row.dueOn)} — {money(row.amount, plan.currency)} ({row.status}{row.paid && row.status !== "paid" ? `, ${money(row.paid, plan.currency)} paid` : ""})</li>)}
                      </ul>
                    ) : null}
                    {plan.status === "active" ? <Button size="sm" variant="ghost" onClick={() => void cancelPlan(plan)} disabled={action.busy !== null}>Cancel plan</Button> : null}
                  </div>
                ))}
              </div>
            ) : <EmptyState title="No payment plans" description="Agree installments on an invoice, or approve treatment credit." />}
            <form className="mv-stack" onSubmit={createPlan} style={{ marginTop: 12 }}>
              <Field label="Plan type" htmlFor="plan-mode"><Select id="plan-mode" value={planMode} onChange={(event) => setPlanMode(event.target.value as "installment" | "credit")}><option value="installment">Installments on an invoice</option><option value="credit">Treatment credit</option></Select></Field>
              {planMode === "installment" ? (
                <div className="mv-form-grid">
                  <Field label="Invoice" htmlFor="plan-invoice"><Select id="plan-invoice" value={invoiceId} onChange={(event) => setInvoiceId(event.target.value)} required><option value="">Choose an open invoice…</option>{openInvoices.map((invoice) => <option key={invoice.id} value={invoice.id}>{invoice.number} — {money(invoice.total, invoice.currency)} (paid {money(invoice.paid, invoice.currency)})</option>)}</Select></Field>
                  <Field label="Deposit" htmlFor="plan-deposit"><Input id="plan-deposit" type="number" min={0} value={deposit} onChange={(event) => setDeposit(event.target.value)} /></Field>
                  <Field label="Installments" htmlFor="plan-count"><Input id="plan-count" type="number" min={1} max={60} value={count} onChange={(event) => setCount(event.target.value)} required /></Field>
                  <Field label="First due" htmlFor="plan-first"><Input id="plan-first" type="date" value={firstDue} onChange={(event) => setFirstDue(event.target.value)} required /></Field>
                  <Field label="Frequency" htmlFor="plan-frequency"><Select id="plan-frequency" value={frequency} onChange={(event) => setFrequency(event.target.value)}><option value="monthly">Monthly</option><option value="weekly">Weekly</option></Select></Field>
                </div>
              ) : (
                <>
                  <Field label="Credit limit (UGX)" htmlFor="plan-credit"><Input id="plan-credit" type="number" min={1} value={creditLimit} onChange={(event) => setCreditLimit(event.target.value)} required /></Field>
                  <ScopePicker value={planScope} onChange={setPlanScope} idPrefix="plan-scope" />
                </>
              )}
              <Field label="Reason" htmlFor="plan-reason"><Textarea id="plan-reason" value={planReason} onChange={(event) => setPlanReason(event.target.value)} required minLength={5} rows={2} /></Field>
              <Button type="submit" variant="secondary" disabled={action.busy !== null || planReason.trim().length < 5 || (planMode === "installment" ? !invoiceId || !firstDue : !(Number(creditLimit) > 0))}>Approve plan</Button>
            </form>
          </Card>

          <Card title="Financial exceptions" description="Clinicians grant emergency exceptions (24 hours) from the encounter; finance grants financial ones here (up to 30 days).">
            {overview.data.exceptions.length ? (
              <Table head={["Kind", "Departments", "Expires", "Reason", "By", ""]} caption="Financial exceptions">
                {overview.data.exceptions.map((row) => {
                  const active = !row.revokedAt && new Date(row.expiresAt).getTime() > Date.now();
                  return (
                    <tr key={row.id}>
                      <td><Badge tone={row.kind === "emergency" ? "danger" : "info"}>{row.kind}</Badge>{active ? null : <> <Badge tone="neutral">{row.revokedAt ? "revoked" : "expired"}</Badge></>}</td>
                      <td className="mv-small">{scopeText(row.routingCodes)}</td>
                      <td>{formatDateTime(row.expiresAt)}</td>
                      <td className="mv-small">{row.reason}</td>
                      <td className="mv-small">{row.approvedByName}</td>
                      <td>{active ? <Button size="sm" variant="ghost" onClick={() => void revoke(row)} disabled={action.busy !== null}>Revoke</Button> : null}</td>
                    </tr>
                  );
                })}
              </Table>
            ) : <EmptyState title="No exceptions" description="Exceptions appear here with who granted them and when they end." />}
            <form className="mv-stack" onSubmit={grantException} style={{ marginTop: 12 }}>
              <Field label="Valid for (days, at most 30)" htmlFor="exception-days"><Input id="exception-days" type="number" min={1} max={30} value={exceptionDays} onChange={(event) => setExceptionDays(event.target.value)} required /></Field>
              <ScopePicker value={exceptionScope} onChange={setExceptionScope} idPrefix="exception-scope" />
              <Field label="Reason" htmlFor="exception-reason"><Textarea id="exception-reason" value={exceptionReason} onChange={(event) => setExceptionReason(event.target.value)} required minLength={10} rows={2} /></Field>
              <Button type="submit" variant="secondary" disabled={action.busy !== null || exceptionReason.trim().length < 10 || !(Number(exceptionDays) >= 1 && Number(exceptionDays) <= 30)}>Grant financial exception</Button>
            </form>
          </Card>
        </>
      ) : null}
    </div>
  );
}
