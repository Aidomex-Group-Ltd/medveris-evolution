import { useState, type FormEvent } from "react";
import { Badge, Button, Card, DataList, EmptyState, ErrorState, Field, Input, LoadingState, Notice, PageHeader, Select, Textarea } from "@medveris/ui";
import { api } from "../lib/api";
import { formatDateTime, futureIso } from "../lib/format";
import { useAction } from "../lib/useAction";
import { useQuery } from "../lib/useQuery";
import { MemberPicker, PatientPicker } from "../components/Pickers";

interface Adapter { configured: boolean; provider: string; mode: string; label: string; reason: string }
interface Session { id: string; patientId: string; appointmentId: string | null; clinicianUserId: string; scheduledAt: string; status: string; version: number; connectionStatus: string | null; notes: string | null; publicId: string; patientNumber?: string | null; givenName: string; familyName: string; clinicianName: string; latestConsent: boolean | null }

export function TelehealthPage() {
  const sessions = useQuery<{ sessions: Session[]; adapter: Adapter }>("/telehealth/sessions");
  const adapter = sessions.data?.adapter ?? null;
  const [showForm, setShowForm] = useState(false);
  const [patientId, setPatientId] = useState("");
  const [clinicianId, setClinicianId] = useState("");
  const [scheduledAt, setScheduledAt] = useState(futureIso(1).slice(0, 16));
  const action = useAction();

  async function create(event: FormEvent) {
    event.preventDefault();
    await action.run("create", async () => {
      await api("/telehealth/sessions", { method: "POST", body: { patientId, clinicianUserId: clinicianId, scheduledAt: new Date(scheduledAt).toISOString() } });
      setShowForm(false);
      sessions.reload();
      return "Telehealth session scheduled.";
    });
  }

  return (
    <div className="mv-stack">
      <PageHeader eyebrow="Telehealth" title="Video consultations" description="Schedule a session, record the patient's consent, then join the video room. Each session has its own private room; the patient can join from 15 minutes before the appointment." />
      {adapter && !adapter.configured ? <Notice tone="warning">Video is not available in this environment: {adapter.reason} Scheduling, consent and outcome records still work.</Notice> : null}
      {adapter?.configured && adapter.mode === "sandbox" ? <Notice tone="info">{adapter.label}</Notice> : null}
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      <div className="mv-row" style={{ justifyContent: "flex-end" }}><Button onClick={() => setShowForm((prev) => !prev)}>{showForm ? "Close form" : "Schedule session"}</Button></div>
      {showForm ? (
        <Card title="Schedule a telehealth session">
          <form className="mv-stack" onSubmit={create}>
            <div className="mv-form-grid">
              <PatientPicker value={patientId} onChange={setPatientId} />
              <MemberPicker value={clinicianId} onChange={setClinicianId} label="Clinician" />
              <Field label="Scheduled at" htmlFor="telehealth-time"><Input id="telehealth-time" type="datetime-local" value={scheduledAt} onChange={(event) => setScheduledAt(event.target.value)} required /></Field>
            </div>
            <Button type="submit" disabled={action.busy !== null || !patientId || !clinicianId}>{action.busy === "create" ? "Scheduling…" : "Schedule session"}</Button>
          </form>
        </Card>
      ) : null}
      <Card title="Sessions">
        {sessions.loading && !sessions.data ? <LoadingState /> : sessions.error && !sessions.data ? <ErrorState message={sessions.error} onRetry={sessions.reload} /> : !sessions.data?.sessions.length ? <EmptyState title="No sessions" description="Schedule a telehealth session for a linked patient." /> : (
          <div className="mv-stack">
            {sessions.data.sessions.map((session) => <SessionCard key={session.id} session={session} mediaReady={Boolean(adapter?.configured)} onDone={sessions.reload} />)}
          </div>
        )}
      </Card>
    </div>
  );
}

function SessionCard({ session, mediaReady, onDone }: { session: Session; mediaReady: boolean; onDone: () => void }) {
  const [consent, setConsent] = useState("true");
  const [consentNotes, setConsentNotes] = useState("");
  const [outcome, setOutcome] = useState("completed");
  const [notes, setNotes] = useState("");
  const action = useAction();

  async function recordConsent(event: FormEvent) {
    event.preventDefault();
    await action.run("consent", async () => {
      await api(`/telehealth/sessions/${session.id}/consent`, { method: "POST", body: { consent: consent === "true", notes: consentNotes } });
      onDone();
      return "Consent recorded.";
    });
  }

  async function join() {
    // Open the tab synchronously so pop-up blockers allow it, then point it at the room.
    const tab = window.open("", "_blank");
    const ok = await action.run("join", async () => {
      const result = await api<{ media: { joinUrl: string } }>(`/telehealth/sessions/${session.id}/join`, { method: "POST", body: {} });
      if (tab) { tab.opener = null; tab.location.href = result.media.joinUrl; } else window.location.assign(result.media.joinUrl);
      onDone();
      return "Video room opened in a new tab.";
    });
    if (!ok) tab?.close();
  }

  async function complete(event: FormEvent) {
    event.preventDefault();
    await action.run("complete", async () => {
      await api(`/telehealth/sessions/${session.id}/complete`, { method: "POST", body: { connectionStatus: outcome, notes } });
      onDone();
      return "Session closed.";
    });
  }

  return (
    <div className="mv-note">
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      <div className="mv-spread">
        <div><strong>{session.givenName} {session.familyName}</strong> <span className="mv-small mv-muted mv-id">{session.publicId}</span><div className="mv-small">Clinician: {session.clinicianName}</div></div>
        <Badge tone={session.status === "completed" ? "success" : session.status === "failed" ? "danger" : session.status === "in-progress" ? "info" : "warning"}>{session.status}</Badge>
      </div>
      <DataList items={[
        { label: "Scheduled", value: formatDateTime(session.scheduledAt) },
        { label: "Consent", value: session.latestConsent === true ? "Recorded" : session.latestConsent === false ? "Declined" : "Not recorded" },
        { label: "Connection", value: session.connectionStatus ?? "Not started" },
        { label: "Outcome notes", value: session.notes ?? "—" },
      ]} />
      {["scheduled", "consented"].includes(session.status) ? (
        <form className="mv-stack mv-note" onSubmit={recordConsent} style={{ marginTop: 8 }}>
          <div className="mv-form-grid">
            <Field label="Patient consent"><Select value={consent} onChange={(event) => setConsent(event.target.value)}><option value="true">Consent given</option><option value="false">Consent declined</option></Select></Field>
            <Field label="Consent notes" htmlFor={`consent-${session.id}`}><Input id={`consent-${session.id}`} value={consentNotes} onChange={(event) => setConsentNotes(event.target.value)} /></Field>
          </div>
          <Button size="sm" type="submit" disabled={action.busy !== null}>{action.busy === "consent" ? "Recording…" : "Record consent"}</Button>
        </form>
      ) : null}
      {["in-progress", "consented"].includes(session.status) ? (
        <form className="mv-stack mv-note" onSubmit={complete} style={{ marginTop: 8 }}>
          <Field label="Outcome"><Select value={outcome} onChange={(event) => setOutcome(event.target.value)}><option value="completed">Completed</option><option value="failed">Failed / no connection</option></Select></Field>
          <Field label="Notes" htmlFor={`outcome-${session.id}`}><Textarea id={`outcome-${session.id}`} value={notes} onChange={(event) => setNotes(event.target.value)} /></Field>
          <Button size="sm" variant="secondary" type="submit" disabled={action.busy !== null}>{action.busy === "complete" ? "Closing…" : "Close session"}</Button>
        </form>
      ) : null}
      {["consented", "in-progress"].includes(session.status) ? (
        mediaReady
          ? <div className="mv-row" style={{ marginTop: 8 }}><Button size="sm" onClick={() => void join()} disabled={action.busy !== null}>{action.busy === "join" ? "Opening…" : session.status === "in-progress" ? "Rejoin video" : "Join video"}</Button></div>
          : <div className="mv-small mv-muted" style={{ marginTop: 8 }}>Joining is unavailable because video is not set up in this environment.</div>
      ) : session.status === "scheduled" ? <div className="mv-small mv-muted" style={{ marginTop: 8 }}>Record the patient's consent to open the video room.</div> : null}
    </div>
  );
}
