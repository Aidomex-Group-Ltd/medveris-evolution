import { useState, type FormEvent } from "react";
import { CONSCIOUSNESS_LEVELS, news2, NEWS2_RISK, validateObservation, type News2Risk } from "@medveris/domain";
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, LoadingState, Notice, Select, Table } from "@medveris/ui";
import { api } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { useAction } from "../../lib/useAction";
import { useQuery } from "../../lib/useQuery";
import { MarkInError } from "./MarkInError";

export interface Observation {
  id: string; takenAt: string; respiratoryRate: string | null; spo2: string | null; spo2Scale: number; onOxygen: boolean | null;
  oxygenFlow: string | null; bpSystolic: string | null; bpDiastolic: string | null; pulseBpm: string | null; consciousness: string | null;
  temperatureC: string | null; painScore: number | null; bloodGlucose: string | null; notes: string | null;
  news2Total: number; news2Risk: News2Risk; news2Complete: boolean; intervalMinutes: number;
  status: string; errorReason: string | null; recordedByName: string;
}
interface Chart { observations: Observation[]; latest: Observation | null; due: { dueAt: string | null; overdue: boolean; minutesOverdue: number | null } }

const RISK_TONE: Record<News2Risk, "success" | "warning" | "danger"> = { low: "success", low_medium: "warning", medium: "danger", high: "danger" };

export function News2Badge({ total, risk, complete = true }: { total: number; risk: News2Risk; complete?: boolean }) {
  return <Badge tone={RISK_TONE[risk]}>NEWS2 {total} · {NEWS2_RISK[risk].label}{complete ? "" : " (incomplete)"}</Badge>;
}

const FIELDS: Array<{ key: string; label: string; step: string }> = [
  { key: "respiratoryRate", label: "Respiratory rate (/min)", step: "1" },
  { key: "spo2", label: "SpO₂ (%)", step: "1" },
  { key: "bpSystolic", label: "Systolic BP", step: "1" },
  { key: "bpDiastolic", label: "Diastolic BP", step: "1" },
  { key: "pulseBpm", label: "Pulse (/min)", step: "1" },
  { key: "temperatureC", label: "Temperature (°C)", step: "0.1" },
  { key: "painScore", label: "Pain (0–10)", step: "1" },
  { key: "bloodGlucose", label: "Blood glucose (mmol/L)", step: "0.1" },
];

const interval = (minutes: number) => (minutes === 15 ? "continuous (15 min)" : minutes === 60 ? "hourly" : minutes === 240 ? "4-hourly" : "12-hourly");

export function ObservationsPanel({ admissionId, active }: { admissionId: string; active: boolean }) {
  const chart = useQuery<Chart>(`/admissions/${admissionId}/observations`);
  const action = useAction();
  const [values, setValues] = useState<Record<string, string>>({});
  const [consciousness, setConsciousness] = useState("");
  const [oxygen, setOxygen] = useState("");
  const [scale, setScale] = useState("1");

  const input = {
    ...Object.fromEntries(Object.entries(values).filter(([, raw]) => raw.trim() !== "").map(([key, raw]) => [key, Number(raw)])),
    consciousness: consciousness || null,
    onOxygen: oxygen === "" ? null : oxygen === "yes",
    spo2Scale: Number(scale),
  };
  const checked = validateObservation(input);
  const touched = Object.values(values).some((raw) => raw.trim() !== "") || consciousness !== "";
  const preview = checked.ok ? news2(checked.value) : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!checked.ok) return;
    const ok = await action.run("observation", async () => {
      const result = await api<{ score: { total: number; label: string; response: string } }>(`/admissions/${admissionId}/observations`, { method: "POST", body: input });
      return `Observations recorded: NEWS2 ${result.score.total} (${result.score.label}). ${result.score.response}`;
    });
    if (ok) {
      setValues({});
      setConsciousness("");
      setOxygen("");
      chart.reload();
    }
  }

  return (
    <div className="mv-stack">
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      {chart.data?.latest ? (
        <Notice tone={chart.data.due.overdue ? "warning" : "info"} title={chart.data.due.overdue ? `Observations overdue by ${chart.data.due.minutesOverdue} min` : `Next observations due ${formatDateTime(chart.data.due.dueAt)}`}>
          <span className="mv-small">Latest <News2Badge total={chart.data.latest.news2Total} risk={chart.data.latest.news2Risk} complete={chart.data.latest.news2Complete} /> — {NEWS2_RISK[chart.data.latest.news2Risk].response} Monitor {interval(chart.data.latest.intervalMinutes)}.</span>
        </Notice>
      ) : chart.data ? <Notice tone="warning">No observations recorded for this admission yet.</Notice> : null}
      {active ? (
        <Card title="Record observations" description="NEWS2 (RCP 2017) is calculated as you type; the server stores the score with the observations.">
          <form className="mv-stack" onSubmit={submit}>
            <div className="mv-form-grid">
              {FIELDS.map((field) => (
                <Field key={field.key} label={field.label} htmlFor={`obs-${field.key}`}>
                  <Input id={`obs-${field.key}`} type="number" inputMode="decimal" step={field.step} value={values[field.key] ?? ""}
                    onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))} />
                </Field>
              ))}
              <Field label="Consciousness (ACVPU)" htmlFor="obs-consciousness">
                <Select id="obs-consciousness" value={consciousness} onChange={(event) => setConsciousness(event.target.value)}>
                  <option value="">Not assessed</option>
                  {CONSCIOUSNESS_LEVELS.map((level) => <option key={level.id} value={level.id}>{level.id} — {level.label}</option>)}
                </Select>
              </Field>
              <Field label="Supplemental oxygen" htmlFor="obs-oxygen">
                <Select id="obs-oxygen" value={oxygen} onChange={(event) => setOxygen(event.target.value)}>
                  <option value="">Not recorded</option><option value="no">Room air</option><option value="yes">On oxygen</option>
                </Select>
              </Field>
              <Field label="SpO₂ scale" htmlFor="obs-scale" hint="Scale 2 only for confirmed hypercapnic respiratory failure.">
                <Select id="obs-scale" value={scale} onChange={(event) => setScale(event.target.value)}><option value="1">Scale 1</option><option value="2">Scale 2</option></Select>
              </Field>
            </div>
            {touched && !checked.ok ? <Notice tone="warning">{checked.error}</Notice> : null}
            {preview ? (
              <Notice tone={preview.risk === "low" ? "info" : "danger"} title={`NEWS2 ${preview.total} — ${preview.label}${preview.complete ? "" : " (incomplete: missing parameters under-estimate risk)"}`}>
                <span className="mv-small">{preview.response} Monitor {interval(preview.intervalMinutes)}.</span>
              </Notice>
            ) : null}
            <Button type="submit" disabled={action.busy !== null || !checked.ok}>{action.busy === "observation" ? "Recording…" : "Record observations"}</Button>
          </form>
        </Card>
      ) : null}
      <Card title="Observation chart">
        {chart.loading ? <LoadingState /> : chart.error ? <ErrorState message={chart.error} onRetry={chart.reload} /> : !chart.data?.observations.length ? (
          <EmptyState title="No observations" description="Recorded observations appear here, newest first." />
        ) : (
          <Table head={["Taken", "RR", "SpO₂", "BP", "Pulse", "ACVPU", "Temp", "NEWS2", "By", ""]} caption="Observation chart">
            {chart.data.observations.map((row) => (
              <tr key={row.id} style={row.status === "recorded" ? undefined : { opacity: 0.55, textDecoration: "line-through" }}>
                <td>{formatDateTime(row.takenAt)}</td>
                <td>{row.respiratoryRate ?? "—"}</td>
                <td>{row.spo2 ?? "—"}{row.onOxygen ? " (O₂)" : ""}</td>
                <td>{row.bpSystolic ? `${row.bpSystolic}/${row.bpDiastolic}` : "—"}</td>
                <td>{row.pulseBpm ?? "—"}</td>
                <td>{row.consciousness ?? "—"}</td>
                <td>{row.temperatureC ?? "—"}</td>
                <td><News2Badge total={row.news2Total} risk={row.news2Risk} complete={row.news2Complete} /></td>
                <td className="mv-small">{row.recordedByName}</td>
                <td>{row.status === "recorded" ? <MarkInError path={`/admissions/${admissionId}/observations/${row.id}/error`} onDone={chart.reload} /> : <span className="mv-small">In error: {row.errorReason}</span>}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}
