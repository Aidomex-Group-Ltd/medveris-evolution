import { useState, type FormEvent } from "react";
import { Badge, Button, Card, Field, Input, Notice, Textarea, ErrorState } from "@medveris/ui";
import { api } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { useAction } from "../../lib/useAction";
import { useQuery } from "../../lib/useQuery";

interface Exception { id: string; kind: string; routingCodes: string[]; expiresAt: string; revokedAt: string | null; reason: string; approvedByName: string }

const DEPARTMENTS = [["laboratory", "Laboratory"], ["imaging", "Imaging"], ["pharmacy", "Pharmacy"], ["procedure", "Procedures"], ["theatre", "Theatre"]] as const;

/**
 * A clinician lets urgent work start before payment for up to 24 hours, for the departments named.
 * The exception is audited and finance can revoke it.
 */
export function EmergencyExceptionPanel({ patientId }: { patientId: string }) {
  const exceptions = useQuery<{ exceptions: Exception[] }>(`/patients/${patientId}/financial-clearance`);
  const action = useAction();
  const [open, setOpen] = useState(false);
  const [departments, setDepartments] = useState<string[]>([]);
  const [hours, setHours] = useState("12");
  const [reason, setReason] = useState("");
  const active = (exceptions.data?.exceptions ?? []).filter((row) => row.kind === "emergency" && !row.revokedAt && new Date(row.expiresAt).getTime() > Date.now());

  async function submit(event: FormEvent) {
    event.preventDefault();
    const ok = await action.run("exception", async () => {
      await api(`/patients/${patientId}/financial-exceptions`, {
        method: "POST",
        body: { kind: "emergency", routingCodes: departments, reason, expiresAt: new Date(Date.now() + Number(hours) * 3_600_000).toISOString() },
      });
      return "Emergency exception granted.";
    });
    if (ok) {
      setOpen(false);
      setReason("");
      setDepartments([]);
      exceptions.reload();
    }
  }

  return (
    <Card title="Payment before service" description="When urgent care cannot wait for payment, grant an emergency exception for up to 24 hours.">
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      {active.map((row) => (
        <div key={row.id} className="mv-small"><Badge tone="danger">emergency exception</Badge> {row.routingCodes.join(", ")} until {formatDateTime(row.expiresAt)} ({row.approvedByName})</div>
      ))}
      {!open ? <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>Grant emergency exception</Button> : (
        <form className="mv-stack" onSubmit={submit}>
          <fieldset className="mv-row" style={{ border: 0, padding: 0, flexWrap: "wrap", gap: 10 }}>
            <legend className="mv-field__label">Departments</legend>
            {DEPARTMENTS.map(([code, label]) => (
              <label key={code} className="mv-small" htmlFor={`emergency-${code}`}>
                <input id={`emergency-${code}`} type="checkbox" checked={departments.includes(code)} onChange={(event) => setDepartments(event.target.checked ? [...departments, code] : departments.filter((item) => item !== code))} /> {label}
              </label>
            ))}
          </fieldset>
          <Field label="Hours (at most 24)" htmlFor="emergency-hours"><Input id="emergency-hours" type="number" min={1} max={24} value={hours} onChange={(event) => setHours(event.target.value)} required /></Field>
          <Field label="Clinical reason" htmlFor="emergency-reason"><Textarea id="emergency-reason" value={reason} onChange={(event) => setReason(event.target.value)} required minLength={10} rows={2} /></Field>
          <div className="mv-row">
            <Button type="submit" size="sm" disabled={action.busy !== null || !departments.length || reason.trim().length < 10 || !(Number(hours) >= 1 && Number(hours) <= 24)}>Grant</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </form>
      )}
    </Card>
  );
}
