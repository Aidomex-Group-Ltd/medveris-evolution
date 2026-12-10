import { useCallback, useEffect, useState, type FormEvent } from "react";
import { canQueueOffline } from "@medveris/domain";
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, LoadingState, Notice, PageHeader, Select, Table, Textarea } from "@medveris/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { formatDateTime } from "../lib/format";
import {
  clearSynced, deviceId, discard, enqueue, expireIfStale, isExhausted, listQueued, newLocalId, onOfflineChange, prepareDevice, provisioned,
  syncNow, type Provisioned, type QueuedOp,
} from "../lib/offline-queue";
import { useAction } from "../lib/useAction";
import { useQuery } from "../lib/useQuery";

interface Policy { enabled: boolean; maxOfflineHours: number; inactivityLockMinutes: number; allowOfflinePayments: boolean; version: number }
interface Device { id: string; userName: string; label: string | null; status: string; lastSeenAt: string; lastSyncAt: string | null; revokeReason: string | null; operations: number }
interface WorklistRow { id: string; patientId: string; state: string; reason: string | null }
interface PatientRow { id: string; givenName: string; familyName: string; patientNumber: string | null }

const STATUS_TONE: Record<string, "neutral" | "info" | "success" | "warning" | "danger"> = {
  pending: "info", syncing: "info", synced: "success", failed: "warning", conflict: "danger", rejected: "danger", blocked: "danger",
};

/** Offline operation (HMS parity): prepare this device, record work without a connection, upload it once. */
export function OfflinePage() {
  const { me } = useAuth();
  const roles = me?.activeTenant?.roles ?? [];
  const admin = roles.includes("facility_admin");
  const action = useAction();
  const policy = useQuery<{ policy: Policy }>("/offline/policy");
  const [online, setOnline] = useState(() => navigator.onLine);
  const [queue, setQueue] = useState<QueuedOp[]>([]);
  const [snapshot, setSnapshot] = useState<Provisioned | null>(null);
  const [myDevice, setMyDevice] = useState("");
  const [storageError, setStorageError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      await expireIfStale();
      const [ops, data, id] = await Promise.all([listQueued(), provisioned(), deviceId()]);
      setQueue(ops);
      setSnapshot(data ?? null);
      setMyDevice(id);
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : "Offline storage is unavailable.");
    }
  }, []);

  useEffect(() => {
    void reload();
    const stop = onOfflineChange(() => void reload());
    const up = () => { setOnline(true); void syncNow().catch(() => undefined); };
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => { stop(); window.removeEventListener("online", up); window.removeEventListener("offline", down); };
  }, [reload]);

  const waiting = queue.filter((op) => op.status !== "synced").length;

  const prepare = () => action.run("prepare", async () => {
    const data = await prepareDevice(`${me?.user.displayName ?? "Staff"} — ${navigator.platform || "browser"}`);
    return `This device is ready for offline work until ${formatDateTime(data.offlineUntil)}.`;
  });

  const upload = () => action.run("sync", async () => {
    const result = await syncNow();
    if (result.revoked) return "This device was revoked: its offline data has been removed.";
    const parts = [`${result.applied} uploaded`];
    if (result.retry) parts.push(`${result.retry} will retry`);
    if (result.conflict + result.rejected) parts.push(`${result.conflict + result.rejected} need review`);
    if (result.blocked) parts.push(`${result.blocked} blocked`);
    return `Sync finished: ${parts.join(", ")}.`;
  });

  return (
    <div className="mv-stack">
      <PageHeader eyebrow="Administration" title="Offline work" description="Prepare this device, keep working when the connection drops, and upload the work once it returns. Every item is checked again by the server when it is uploaded." />
      {storageError ? <ErrorState title="Offline storage unavailable" message={storageError} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      {action.error ? <Notice tone="danger">{action.error}</Notice> : null}

      <Card title="This device">
        <p>
          <Badge tone={online ? "success" : "warning"}>{online ? "Online" : "Offline"}</Badge>{" "}
          {snapshot ? <>Prepared {formatDateTime(snapshot.generatedAt)}; offline work allowed until {formatDateTime(snapshot.offlineUntil)}.</> : "Not prepared for offline work."}
        </p>
        <p className="mv-small">Device {myDevice || "…"} · {waiting} item(s) waiting to upload</p>
        {policy.data && !policy.data.policy.enabled ? <Notice tone="warning">Offline work is switched off for this facility.</Notice> : null}
        <div className="mv-row">
          <Button onClick={prepare} disabled={!online || action.busy !== null || policy.data?.policy.enabled === false}>{snapshot ? "Refresh offline data" : "Prepare this device"}</Button>
          <Button variant="secondary" onClick={upload} disabled={!online || action.busy !== null || !waiting}>Sync now</Button>
          <Button variant="ghost" onClick={() => void clearSynced()} disabled={!queue.some((op) => op.status === "synced")}>Clear uploaded</Button>
        </div>
      </Card>

      {canQueueOffline("patient.register", roles) ? <WalkInForm roles={roles} onDone={action.setMessage} /> : null}
      {canQueueOffline("triage.record", roles) && snapshot ? <TriageForm roles={roles} snapshot={snapshot} onDone={action.setMessage} /> : null}

      <Card title="Queued work">
        {!queue.length ? <EmptyState title="Nothing queued" description="Work recorded offline appears here until it is uploaded." /> : (
          <Table head={["Item", "Status", "Recorded", "Message", ""]} caption="Queued work">
            {queue.map((op) => (
              <tr key={op.opId}>
                <td>{op.label}</td>
                <td><Badge tone={STATUS_TONE[op.status] ?? "neutral"}>{isExhausted(op) ? "gave up" : op.status}</Badge></td>
                <td>{formatDateTime(op.clientCreatedAt)}</td>
                <td>{op.message ?? ""}</td>
                <td>{["conflict", "rejected", "blocked"].includes(op.status) || isExhausted(op) ? <Button size="sm" variant="ghost" onClick={() => void discard(op.opId)}>Discard</Button> : null}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      {admin ? <AdminDevices /> : null}
      {admin && policy.data ? <PolicyForm policy={policy.data.policy} onSaved={policy.reload} /> : null}
    </div>
  );
}

function WalkInForm({ roles, onDone }: { roles: readonly string[]; onDone: (message: string) => void }) {
  const action = useAction();
  const [givenName, setGivenName] = useState("");
  const [familyName, setFamilyName] = useState("");
  const [dateOfBirth, setDateOfBirth] = useState("");
  const [sex, setSex] = useState("female");
  const [reason, setReason] = useState("");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action.run("walkin", async () => {
      const localId = newLocalId();
      const name = `${givenName.trim()} ${familyName.trim()}`;
      await enqueue("patient.register", { givenName: givenName.trim(), familyName: familyName.trim(), dateOfBirth, sex, identityConfidence: "confirmed-verbal" }, `Register ${name}`, roles, localId);
      if (reason.trim()) await enqueue("encounter.walkin", { patientId: localId, reason: reason.trim() }, `Walk-in visit for ${name}`, roles);
      setGivenName(""); setFamilyName(""); setDateOfBirth(""); setReason("");
      onDone(`${name} is queued and will be registered when the device is back online.`);
    });
  };

  return (
    <Card title="Register a walk-in offline" description="The patient is registered, and the visit opened, when the device next synchronises. Search first when online: offline registration cannot check for duplicates.">
      {action.error ? <Notice tone="danger">{action.error}</Notice> : null}
      <form className="mv-form-grid" onSubmit={submit}>
        <Field label="Given name" htmlFor="offline-given"><Input id="offline-given" value={givenName} onChange={(event) => setGivenName(event.target.value)} required /></Field>
        <Field label="Family name" htmlFor="offline-family"><Input id="offline-family" value={familyName} onChange={(event) => setFamilyName(event.target.value)} required /></Field>
        <Field label="Date of birth" htmlFor="offline-dob"><Input id="offline-dob" type="date" value={dateOfBirth} onChange={(event) => setDateOfBirth(event.target.value)} required /></Field>
        <Field label="Sex" htmlFor="offline-sex"><Select id="offline-sex" value={sex} onChange={(event) => setSex(event.target.value)}><option value="female">Female</option><option value="male">Male</option></Select></Field>
        <Field label="Reason for visit" htmlFor="offline-reason"><Input id="offline-reason" value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Leave empty to register only" /></Field>
        <Button type="submit" disabled={action.busy !== null}>Queue registration</Button>
      </form>
    </Card>
  );
}

function TriageForm({ roles, snapshot, onDone }: { roles: readonly string[]; snapshot: Provisioned; onDone: (message: string) => void }) {
  const action = useAction();
  const worklist = (snapshot.worklist ?? []) as WorklistRow[];
  const patients = new Map(((snapshot.patients ?? []) as PatientRow[]).map((row) => [row.id, row]));
  const [encounterId, setEncounterId] = useState("");
  const [complaint, setComplaint] = useState("");
  const [urgency, setUrgency] = useState("routine");
  const name = (row: WorklistRow) => { const p = patients.get(row.patientId); return p ? `${p.givenName} ${p.familyName}` : "Patient"; };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const row = worklist.find((item) => item.id === encounterId);
    void action.run("triage", async () => {
      await enqueue("triage.record", { encounterId, complaint: complaint.trim(), urgency, allergyState: "unknown" }, `Triage for ${row ? name(row) : "patient"}`, roles);
      setComplaint(""); setEncounterId("");
      onDone("Triage queued for upload.");
    });
  };

  if (!worklist.length) return null;
  return (
    <Card title="Triage offline" description="From today's worklist downloaded when this device was prepared.">
      {action.error ? <Notice tone="danger">{action.error}</Notice> : null}
      <form className="mv-form-grid" onSubmit={submit}>
        <Field label="Visit" htmlFor="offline-encounter"><Select id="offline-encounter" value={encounterId} onChange={(event) => setEncounterId(event.target.value)} required><option value="">Choose…</option>{worklist.map((row) => <option key={row.id} value={row.id}>{name(row)}{row.reason ? ` — ${row.reason}` : ""}</option>)}</Select></Field>
        <Field label="Urgency" htmlFor="offline-urgency"><Select id="offline-urgency" value={urgency} onChange={(event) => setUrgency(event.target.value)}><option value="routine">Routine</option><option value="urgent">Urgent</option><option value="emergency">Emergency</option></Select></Field>
        <Field label="Presenting complaint" htmlFor="offline-complaint"><Textarea id="offline-complaint" value={complaint} onChange={(event) => setComplaint(event.target.value)} required /></Field>
        <Button type="submit" disabled={action.busy !== null || !encounterId}>Queue triage</Button>
      </form>
    </Card>
  );
}

function AdminDevices() {
  const devices = useQuery<{ devices: Device[] }>("/offline/devices?all=1");
  const action = useAction();
  const revoke = (device: Device) => {
    const reason = window.prompt(`Why revoke ${device.label ?? device.id}? Its offline data will be removed the next time it connects.`);
    if (!reason || reason.trim().length < 5) return;
    void action.run(`revoke-${device.id}`, async () => {
      await api(`/offline/devices/${device.id}/revoke`, { method: "POST", body: { reason: reason.trim() } });
      devices.reload();
      return "Device revoked.";
    });
  };
  return (
    <Card title="Facility devices" description="Every browser prepared for offline work in this facility.">
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      {action.error ? <Notice tone="danger">{action.error}</Notice> : null}
      {devices.loading && !devices.data ? <LoadingState /> : devices.error ? <ErrorState title="Devices unavailable" message={devices.error} onRetry={devices.reload} /> : !devices.data?.devices.length ? <EmptyState title="No devices" description="Devices appear when staff prepare them for offline work." /> : (
        <Table head={["Device", "User", "Status", "Last sync", "Uploads", ""]} caption="Facility devices">
          {devices.data.devices.map((device) => (
            <tr key={device.id}>
              <td>{device.label ?? device.id}</td>
              <td>{device.userName}</td>
              <td><Badge tone={device.status === "active" ? "success" : "danger"}>{device.status}</Badge>{device.revokeReason ? ` ${device.revokeReason}` : ""}</td>
              <td>{device.lastSyncAt ? formatDateTime(device.lastSyncAt) : "Never"}</td>
              <td>{device.operations}</td>
              <td>{device.status === "active" ? <Button size="sm" variant="danger" onClick={() => revoke(device)} disabled={action.busy !== null}>Revoke</Button> : null}</td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

function PolicyForm({ policy, onSaved }: { policy: Policy; onSaved: () => void }) {
  const action = useAction();
  const [enabled, setEnabled] = useState(policy.enabled);
  const [hours, setHours] = useState(String(policy.maxOfflineHours));
  const [lock, setLock] = useState(String(policy.inactivityLockMinutes));
  const [payments, setPayments] = useState(policy.allowOfflinePayments);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action.run("policy", async () => {
      await api("/offline/policy", { method: "PUT", body: { enabled, maxOfflineHours: Number(hours), inactivityLockMinutes: Number(lock), allowOfflinePayments: payments, expectedVersion: policy.version } });
      onSaved();
      return "Offline policy saved.";
    });
  };
  return (
    <Card title="Offline policy" description="Applies to every device in this facility.">
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      {action.error ? <Notice tone="danger">{action.error}</Notice> : null}
      <form className="mv-form-grid" onSubmit={submit}>
        <Field label="Offline work" htmlFor="policy-enabled"><Select id="policy-enabled" value={enabled ? "on" : "off"} onChange={(event) => setEnabled(event.target.value === "on")}><option value="on">Allowed</option><option value="off">Switched off</option></Select></Field>
        <Field label="Maximum hours offline (1–168)" htmlFor="policy-hours"><Input id="policy-hours" type="number" min={1} max={168} value={hours} onChange={(event) => setHours(event.target.value)} required /></Field>
        <Field label="Lock after inactivity, minutes (1–240)" htmlFor="policy-lock"><Input id="policy-lock" type="number" min={1} max={240} value={lock} onChange={(event) => setLock(event.target.value)} required /></Field>
        <Field label="Cash payments offline" htmlFor="policy-payments"><Select id="policy-payments" value={payments ? "on" : "off"} onChange={(event) => setPayments(event.target.value === "on")}><option value="off">Not allowed</option><option value="on">Allowed</option></Select></Field>
        <Button type="submit" disabled={action.busy !== null}>Save policy</Button>
      </form>
    </Card>
  );
}
