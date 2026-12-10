import { useState, type FormEvent } from "react";
import { Badge, Button, Field, Input, Select } from "@medveris/ui";
import { api } from "../lib/api";
import { useAction } from "../lib/useAction";
import type { Coding } from "../lib/types";

export interface AllergyRecord {
  id: string;
  state: string;
  substanceCoding: Coding | null;
  reactionCoding?: Coding | null;
  severity: string;
  status?: string | null;
  statusReason?: string | null;
}

/**
 * One allergy on the encounter record. A clinician can inactivate an active recorded allergy, or
 * mark it entered in error, with a reason; it stays on the record but stops blocking prescribing.
 */
export function AllergyItem({ allergy, canEdit, onChanged }: { allergy: AllergyRecord; canEdit: boolean; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("inactive");
  const [reason, setReason] = useState("");
  const action = useAction();
  const active = (allergy.status ?? "active") === "active";
  const label = allergy.state === "recorded"
    ? `${allergy.substanceCoding?.display ?? "Recorded substance"}${allergy.reactionCoding ? ` → ${allergy.reactionCoding.display}` : ""} (${allergy.severity})`
    : allergy.state === "none" ? "No known allergies" : "Allergy status unknown";

  async function submit(event: FormEvent) {
    event.preventDefault();
    const ok = await action.run("status", async () => {
      await api(`/allergies/${allergy.id}/status`, { method: "POST", body: { status, reason: reason.trim() } });
    });
    if (ok) {
      setOpen(false);
      setReason("");
      onChanged();
    }
  }

  return (
    <li>
      <span style={active ? undefined : { textDecoration: "line-through" }}>{label}</span>
      {!active ? <> <Badge tone="neutral">{allergy.status === "entered-in-error" ? "entered in error" : "inactive"}</Badge>{allergy.statusReason ? <span className="mv-muted"> — {allergy.statusReason}</span> : null}</> : null}
      {canEdit && active && allergy.state === "recorded" && !open ? <> <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Inactivate</Button></> : null}
      {open ? (
        <form className="mv-stack mv-note" onSubmit={submit} style={{ marginTop: 6 }}>
          {action.error ? <span className="mv-small" role="alert">{action.error}</span> : null}
          <div className="mv-form-grid">
            <Field label="Change to" htmlFor={`allergy-status-${allergy.id}`}>
              <Select id={`allergy-status-${allergy.id}`} value={status} onChange={(event) => setStatus(event.target.value)}>
                <option value="inactive">Inactive (no longer applies)</option>
                <option value="entered-in-error">Entered in error</option>
              </Select>
            </Field>
            <Field label="Reason" htmlFor={`allergy-reason-${allergy.id}`} hint="At least 5 characters.">
              <Input id={`allergy-reason-${allergy.id}`} value={reason} onChange={(event) => setReason(event.target.value)} minLength={5} maxLength={2000} required />
            </Field>
          </div>
          <div className="mv-row">
            <Button type="submit" size="sm" disabled={action.busy !== null || reason.trim().length < 5}>{action.busy ? "Saving…" : "Save"}</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </form>
      ) : null}
    </li>
  );
}
