import { useState, type FormEvent } from "react";
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, LoadingState, Notice, Select, Table } from "@medveris/ui";
import { api } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { useAction } from "../../lib/useAction";
import { useQuery } from "../../lib/useQuery";

interface Order { id: string; medicineName: string; strength: string | null; doseText: string; route: string; frequency: string; durationDays: number | null; status: string; dispensed: boolean; createdAt: string }
interface Dose { id: string; orderId: string; doseText: string; administeredAt: string; status: string; reason: string | null; administeredByName: string }
interface MedicationRecord { orders: Order[]; administrations: Dose[] }

const OUTCOMES = [["administered", "Given"], ["held", "Held (clinical reason)"], ["refused", "Refused by patient"], ["omitted", "Omitted (other)"]] as const;

/**
 * Ward medication administration record (eMAR). Doses are recorded only against orders a pharmacist
 * approved; a dose marked given also needs the medicine dispensed. Not giving a dose needs a reason.
 */
export function MedicationRecordPanel({ admissionId, active }: { admissionId: string; active: boolean }) {
  const record = useQuery<MedicationRecord>(`/admissions/${admissionId}/medications`);
  const action = useAction();
  const [orderId, setOrderId] = useState("");
  const [outcome, setOutcome] = useState("administered");
  const [dose, setDose] = useState("");
  const [reason, setReason] = useState("");

  const recordable = (record.data?.orders ?? []).filter((order) => order.status === "approved" || order.status === "active");
  const selected = recordable.find((order) => order.id === orderId);
  const needsReason = outcome !== "administered";
  const blockedGiven = outcome === "administered" && selected !== undefined && !selected.dispensed;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const ok = await action.run("dose", async () => {
      await api(`/admissions/${admissionId}/administrations`, {
        method: "POST",
        body: { orderId, doseText: dose, administeredAt: new Date().toISOString(), status: outcome, reason: needsReason ? reason : "" },
      });
      return "Dose recorded.";
    });
    if (ok) {
      setDose("");
      setReason("");
      record.reload();
    }
  }

  async function correct(doseId: string) {
    const correction = window.prompt("Why is this dose being corrected to omitted? (at least 5 characters)");
    if (!correction || correction.trim().length < 5) return;
    await action.run(`omit-${doseId}`, async () => {
      await api(`/admissions/${admissionId}/administrations/${doseId}/omit`, { method: "POST", body: { reason: correction.trim() } });
      record.reload();
      return "Dose corrected to omitted.";
    });
  }

  const orderName = (id: string) => {
    const order = record.data?.orders.find((row) => row.id === id);
    return order ? `${order.medicineName}${order.strength ? ` ${order.strength}` : ""}` : "Medicine";
  };

  return (
    <div className="mv-stack">
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      <Card title="Medication orders" description="Prescribers order from Pharmacy; a pharmacist reviews each order before doses can be recorded.">
        {record.loading ? <LoadingState /> : record.error ? <ErrorState message={record.error} onRetry={record.reload} /> : !record.data?.orders.length ? (
          <EmptyState title="No medication orders" description="Orders for this admission appear here." />
        ) : (
          <Table head={["Medicine", "Dose", "Route", "Frequency", "Status", "Dispensed"]} caption="Medication orders">
            {record.data.orders.map((order) => (
              <tr key={order.id}>
                <td>{order.medicineName}{order.strength ? ` ${order.strength}` : ""}</td>
                <td>{order.doseText}</td>
                <td>{order.route}</td>
                <td>{order.frequency}{order.durationDays ? ` · ${order.durationDays} days` : ""}</td>
                <td><Badge tone={order.status === "active" || order.status === "approved" ? "success" : order.status === "rejected" ? "danger" : "warning"}>{order.status}</Badge></td>
                <td>{order.dispensed ? "Yes" : "No"}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {active && recordable.length ? (
        <Card title="Record a dose">
          <form className="mv-stack" onSubmit={submit}>
            <div className="mv-form-grid">
              <Field label="Medicine" htmlFor="mar-order">
                <Select id="mar-order" value={orderId} onChange={(event) => { setOrderId(event.target.value); const order = recordable.find((row) => row.id === event.target.value); setDose(order?.doseText ?? ""); }} required>
                  <option value="">Choose an order…</option>
                  {recordable.map((order) => <option key={order.id} value={order.id}>{order.medicineName} {order.strength ?? ""} — {order.doseText} {order.frequency}</option>)}
                </Select>
              </Field>
              <Field label="Outcome" htmlFor="mar-outcome">
                <Select id="mar-outcome" value={outcome} onChange={(event) => setOutcome(event.target.value)}>{OUTCOMES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</Select>
              </Field>
              <Field label="Dose" htmlFor="mar-dose"><Input id="mar-dose" value={dose} onChange={(event) => setDose(event.target.value)} required maxLength={300} /></Field>
              {needsReason ? <Field label="Reason the dose was not given" htmlFor="mar-reason"><Input id="mar-reason" value={reason} onChange={(event) => setReason(event.target.value)} required minLength={3} maxLength={2000} /></Field> : null}
            </div>
            {blockedGiven ? <Notice tone="warning">This medicine has not been dispensed yet, so the dose cannot be recorded as given.</Notice> : null}
            <Button type="submit" disabled={action.busy !== null || !orderId || !dose.trim() || (needsReason && reason.trim().length < 3) || blockedGiven}>{action.busy === "dose" ? "Recording…" : "Record dose"}</Button>
          </form>
        </Card>
      ) : null}
      <Card title="Administration record">
        {!record.data?.administrations.length ? <EmptyState title="No doses recorded" description="Given, held, refused and omitted doses appear here." /> : (
          <Table head={["Time", "Medicine", "Dose", "Outcome", "By", ""]} caption="Administration record">
            {record.data.administrations.map((row) => (
              <tr key={row.id}>
                <td>{formatDateTime(row.administeredAt)}</td>
                <td>{orderName(row.orderId)}</td>
                <td>{row.doseText}</td>
                <td><Badge tone={row.status === "administered" ? "success" : "warning"}>{row.status === "administered" ? "given" : row.status}</Badge>{row.reason ? <span className="mv-small mv-muted"> — {row.reason}</span> : null}</td>
                <td className="mv-small">{row.administeredByName}</td>
                <td>{row.status === "administered" && active ? <Button size="sm" variant="ghost" disabled={action.busy !== null} onClick={() => void correct(row.id)}>Correct to omitted</Button> : null}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}
