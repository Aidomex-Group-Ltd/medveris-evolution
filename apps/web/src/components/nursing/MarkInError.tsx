import { useState, type FormEvent } from "react";
import { Button, Input } from "@medveris/ui";
import { api } from "../../lib/api";
import { useAction } from "../../lib/useAction";

/** Marks a ward record entered in error with a reason. Records are never deleted. */
export function MarkInError({ path, onDone, label = "Mark in error" }: { path: string; onDone: () => void; label?: string }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const action = useAction();

  async function submit(event: FormEvent) {
    event.preventDefault();
    const ok = await action.run("error", async () => {
      await api(path, { method: "POST", body: { reason: reason.trim() } });
    });
    if (ok) {
      setOpen(false);
      setReason("");
      onDone();
    }
  }

  if (!open) return <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>{label}</Button>;
  return (
    <form className="mv-row" onSubmit={submit} style={{ gap: 6, flexWrap: "wrap" }}>
      <Input aria-label="Reason this entry is incorrect" placeholder="Reason (at least 5 characters)" value={reason} onChange={(event) => setReason(event.target.value)} minLength={5} maxLength={500} required />
      <Button type="submit" size="sm" variant="danger" disabled={action.busy !== null || reason.trim().length < 5}>Confirm</Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
      {action.error ? <span className="mv-small" role="alert">{action.error}</span> : null}
    </form>
  );
}
