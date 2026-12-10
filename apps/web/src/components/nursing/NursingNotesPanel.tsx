import { useState, type FormEvent } from "react";
import { NURSING_NOTE_TYPES, NURSING_SHIFTS, shiftFor } from "@medveris/domain";
import { Badge, Button, Card, EmptyState, ErrorState, Field, LoadingState, Notice, Select, Textarea } from "@medveris/ui";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { formatDateTime } from "../../lib/format";
import { useAction } from "../../lib/useAction";
import { useQuery } from "../../lib/useQuery";
import { MarkInError } from "./MarkInError";

interface Note { id: string; noteType: string; shift: string; body: string; status: string; errorReason: string | null; authorId: string; authorName: string; createdAt: string }

const typeLabel = (id: string) => NURSING_NOTE_TYPES.find((type) => type.id === id)?.label ?? id;

export function NursingNotesPanel({ admissionId, active }: { admissionId: string; active: boolean }) {
  const { me } = useAuth();
  const notes = useQuery<{ notes: Note[] }>(`/admissions/${admissionId}/nursing-notes`);
  const action = useAction();
  const [noteType, setNoteType] = useState("progress");
  const [shift, setShift] = useState<string>(shiftFor(new Date().getHours()));
  const [body, setBody] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    const ok = await action.run("note", async () => {
      await api(`/admissions/${admissionId}/nursing-notes`, { method: "POST", body: { noteType, shift, body } });
      return "Nursing note saved.";
    });
    if (ok) {
      setBody("");
      notes.reload();
    }
  }

  return (
    <div className="mv-stack">
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      {active ? (
        <Card title="Write a nursing note">
          <form className="mv-stack" onSubmit={submit}>
            <div className="mv-form-grid">
              <Field label="Note type" htmlFor="note-type"><Select id="note-type" value={noteType} onChange={(event) => setNoteType(event.target.value)}>{NURSING_NOTE_TYPES.map((type) => <option key={type.id} value={type.id}>{type.label}</option>)}</Select></Field>
              <Field label="Shift" htmlFor="note-shift"><Select id="note-shift" value={shift} onChange={(event) => setShift(event.target.value)}>{NURSING_SHIFTS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</Select></Field>
            </div>
            <Field label="Note" htmlFor="note-body"><Textarea id="note-body" value={body} onChange={(event) => setBody(event.target.value)} required minLength={5} maxLength={4000} rows={4} /></Field>
            <Button type="submit" disabled={action.busy !== null || body.trim().length < 5}>{action.busy === "note" ? "Saving…" : "Save note"}</Button>
          </form>
        </Card>
      ) : null}
      <Card title="Nursing notes">
        {notes.loading ? <LoadingState /> : notes.error ? <ErrorState message={notes.error} onRetry={notes.reload} /> : !notes.data?.notes.length ? (
          <EmptyState title="No nursing notes" description="Notes appear here with their author, shift and time." />
        ) : (
          <div className="mv-stack">
            {notes.data.notes.map((note) => (
              <div key={note.id} className="mv-note" style={note.status === "recorded" ? undefined : { opacity: 0.6 }}>
                <div className="mv-spread">
                  <span><strong>{typeLabel(note.noteType)}</strong> <Badge tone="neutral">{note.shift} shift</Badge>{note.status !== "recorded" ? <> <Badge tone="danger">entered in error</Badge></> : null}</span>
                  <span className="mv-small mv-muted">{note.authorName} · {formatDateTime(note.createdAt)}</span>
                </div>
                <p style={note.status === "recorded" ? undefined : { textDecoration: "line-through" }}>{note.body}</p>
                {note.status !== "recorded" ? <div className="mv-small">Reason: {note.errorReason}</div> : null}
                {note.status === "recorded" && note.authorId === me?.user.id ? <MarkInError path={`/admissions/${admissionId}/nursing-notes/${note.id}/error`} onDone={notes.reload} /> : null}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
