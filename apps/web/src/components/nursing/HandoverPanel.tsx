import { useState, type FormEvent } from "react";
import { NURSING_SHIFTS, shiftFor } from "@medveris/domain";
import { Badge, Button, Card, EmptyState, Field, Notice, Select, Textarea, ErrorState } from "@medveris/ui";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { formatDateTime } from "../../lib/format";
import { useAction } from "../../lib/useAction";
import { MemberPicker } from "../Pickers";

export interface Handoff {
  id: string; summary: string; fromName: string; toName: string; toUserId: string; createdAt: string;
  shift: string | null; situation: string | null; background: string | null; assessment: string | null; recommendation: string | null;
  pendingTasks: string | null; acknowledgedAt: string | null;
}

/** SBAR shift handover. Only the member of staff it is addressed to can acknowledge it. */
export function HandoverPanel({ admissionId, active, handoffs, onChanged }: { admissionId: string; active: boolean; handoffs: Handoff[]; onChanged: () => void }) {
  const { me } = useAuth();
  const action = useAction();
  const [to, setTo] = useState("");
  const [shift, setShift] = useState<string>(shiftFor(new Date().getHours()));
  const [sbar, setSbar] = useState({ situation: "", background: "", assessment: "", recommendation: "", pendingTasks: "" });
  const set = (key: keyof typeof sbar) => (value: string) => setSbar((current) => ({ ...current, [key]: value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    const ok = await action.run("handoff", async () => {
      await api(`/admissions/${admissionId}/handoffs`, { method: "POST", body: { toUserId: to, shift, ...sbar } });
      return "Handover sent.";
    });
    if (ok) {
      setSbar({ situation: "", background: "", assessment: "", recommendation: "", pendingTasks: "" });
      onChanged();
    }
  }

  async function acknowledge(handoffId: string) {
    await action.run(`ack-${handoffId}`, async () => {
      await api(`/admissions/${admissionId}/handoffs/${handoffId}/acknowledge`, { method: "POST" });
      onChanged();
      return "Handover acknowledged.";
    });
  }

  const fields: Array<[keyof typeof sbar, string, boolean]> = [
    ["situation", "Situation", true], ["background", "Background", false], ["assessment", "Assessment", false],
    ["recommendation", "Recommendation", false], ["pendingTasks", "Pending tasks", false],
  ];

  return (
    <div className="mv-stack">
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      {active ? (
        <Card title="Hand over (SBAR)" description="The receiving nurse acknowledges the handover; until then it shows on their census.">
          <form className="mv-stack" onSubmit={submit}>
            <div className="mv-form-grid">
              <MemberPicker value={to} onChange={setTo} label="Handing over to" />
              <Field label="Shift" htmlFor="handoff-shift"><Select id="handoff-shift" value={shift} onChange={(event) => setShift(event.target.value)}>{NURSING_SHIFTS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</Select></Field>
            </div>
            {fields.map(([key, label, required]) => (
              <Field key={key} label={label} htmlFor={`sbar-${key}`}>
                <Textarea id={`sbar-${key}`} value={sbar[key]} onChange={(event) => set(key)(event.target.value)} required={required} minLength={required ? 3 : undefined} maxLength={1000} rows={2} />
              </Field>
            ))}
            <Button type="submit" disabled={action.busy !== null || !to || sbar.situation.trim().length < 3 || to === me?.user.id}>{action.busy === "handoff" ? "Sending…" : "Send handover"}</Button>
          </form>
        </Card>
      ) : null}
      <Card title="Handovers">
        {!handoffs.length ? <EmptyState title="No handovers" description="Handovers appear here with sender, recipient and acknowledgement." /> : (
          <div className="mv-stack">
            {handoffs.map((row) => (
              <div key={row.id} className="mv-note">
                <div className="mv-spread">
                  <span><strong>{row.fromName} → {row.toName}</strong>{row.shift ? <> <Badge tone="neutral">{row.shift} shift</Badge></> : null} {row.acknowledgedAt ? <Badge tone="success">acknowledged</Badge> : <Badge tone="warning">awaiting acknowledgement</Badge>}</span>
                  <span className="mv-small mv-muted">{formatDateTime(row.createdAt)}</span>
                </div>
                {row.situation ? (
                  <dl className="mv-small" style={{ margin: "6px 0" }}>
                    {[["S", row.situation], ["B", row.background], ["A", row.assessment], ["R", row.recommendation], ["Pending", row.pendingTasks]].filter(([, value]) => value).map(([label, value]) => (
                      <div key={label}><strong>{label}:</strong> {value}</div>
                    ))}
                  </dl>
                ) : <p>{row.summary}</p>}
                {!row.acknowledgedAt && row.toUserId === me?.user.id ? <Button size="sm" onClick={() => void acknowledge(row.id)} disabled={action.busy !== null}>Acknowledge</Button> : null}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
