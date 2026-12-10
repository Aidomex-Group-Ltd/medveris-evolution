import { useState, type FormEvent } from "react";
import { Badge, Button, Card, DataList, EmptyState, ErrorState, Field, Input, LoadingState, Notice, Select, Table, Tabs } from "@medveris/ui";
import { api } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { useAction } from "../../lib/useAction";
import { useQuery } from "../../lib/useQuery";
import { MarkInError } from "./MarkInError";

interface FluidEntry { id: string; occurredAt: string; intakeMl: string | null; outputMl: string | null; source: string; notes: string | null; status: string; errorReason: string | null; recordedByName: string }
interface FluidData { entries: FluidEntry[]; summary: { totalIntakeMl: number; totalOutputMl: number; netBalanceMl: number; periodStart: string } }

const INTAKE_SOURCES = [["oral", "Oral"], ["intravenous", "Intravenous"], ["other", "Other (NG / enteral / blood)"]] as const;
const OUTPUT_SOURCES = [["urine", "Urine"], ["drain", "Drain"], ["vomit", "Vomit"], ["stool", "Stool"], ["other", "Other (NG aspirate / blood loss)"]] as const;

export function FluidBalancePanel({ admissionId, active }: { admissionId: string; active: boolean }) {
  const [window, setWindow] = useState<"24h" | "7d" | "all">("24h");
  const fluid = useQuery<FluidData>(`/admissions/${admissionId}/fluid-balance?window=${window}`);
  const action = useAction();
  const [direction, setDirection] = useState<"intake" | "output">("intake");
  const [source, setSource] = useState("oral");
  const [volume, setVolume] = useState("");
  const [notes, setNotes] = useState("");
  const volumeMl = Number(volume);
  const validVolume = volume !== "" && volumeMl > 0 && volumeMl <= 10000;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const ok = await action.run("fluid", async () => {
      await api(`/admissions/${admissionId}/fluid-balance`, {
        method: "POST",
        body: { occurredAt: new Date().toISOString(), source, notes, ...(direction === "intake" ? { intakeMl: volumeMl } : { outputMl: volumeMl }) },
      });
      return `${direction === "intake" ? "Intake" : "Output"} of ${volumeMl} ml recorded.`;
    });
    if (ok) {
      setVolume("");
      setNotes("");
      fluid.reload();
    }
  }

  const summary = fluid.data?.summary;
  return (
    <div className="mv-stack">
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      <Tabs label="Fluid balance period" value={window} onChange={setWindow} options={[{ value: "24h", label: "Last 24 hours" }, { value: "7d", label: "7 days" }, { value: "all", label: "Whole stay" }]} />
      {summary ? (
        <Card title="Balance">
          <DataList items={[
            { label: "Intake", value: `${summary.totalIntakeMl} ml` },
            { label: "Output", value: `${summary.totalOutputMl} ml` },
            { label: "Balance", value: <Badge tone={summary.netBalanceMl < 0 ? "warning" : "neutral"}>{summary.netBalanceMl > 0 ? "+" : ""}{summary.netBalanceMl} ml</Badge> },
          ]} />
        </Card>
      ) : null}
      {active ? (
        <Card title="Record intake or output">
          <form className="mv-stack" onSubmit={submit}>
            <div className="mv-form-grid">
              <Field label="Direction" htmlFor="fluid-direction">
                <Select id="fluid-direction" value={direction} onChange={(event) => { const next = event.target.value as "intake" | "output"; setDirection(next); setSource(next === "intake" ? "oral" : "urine"); }}>
                  <option value="intake">Intake</option><option value="output">Output</option>
                </Select>
              </Field>
              <Field label="Route" htmlFor="fluid-source">
                <Select id="fluid-source" value={source} onChange={(event) => setSource(event.target.value)}>
                  {(direction === "intake" ? INTAKE_SOURCES : OUTPUT_SOURCES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </Select>
              </Field>
              <Field label="Volume (ml)" htmlFor="fluid-volume" hint="1–10,000 ml">
                <Input id="fluid-volume" type="number" min={1} max={10000} value={volume} onChange={(event) => setVolume(event.target.value)} required />
              </Field>
              <Field label="Notes (optional)" htmlFor="fluid-notes"><Input id="fluid-notes" value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={2000} /></Field>
            </div>
            <Button type="submit" disabled={action.busy !== null || !validVolume}>{action.busy === "fluid" ? "Recording…" : "Record"}</Button>
          </form>
        </Card>
      ) : null}
      <Card title="Fluid chart">
        {fluid.loading ? <LoadingState /> : fluid.error ? <ErrorState message={fluid.error} onRetry={fluid.reload} /> : !fluid.data?.entries.length ? (
          <EmptyState title="No fluid entries" description="Intake and output entries for the period appear here." />
        ) : (
          <Table head={["Time", "Intake", "Output", "Route", "By", ""]} caption="Fluid chart">
            {fluid.data.entries.map((entry) => (
              <tr key={entry.id} style={entry.status === "recorded" ? undefined : { opacity: 0.55, textDecoration: "line-through" }}>
                <td>{formatDateTime(entry.occurredAt)}</td>
                <td>{entry.intakeMl ? `${Number(entry.intakeMl)} ml` : "—"}</td>
                <td>{entry.outputMl ? `${Number(entry.outputMl)} ml` : "—"}</td>
                <td>{entry.source}</td>
                <td className="mv-small">{entry.recordedByName}</td>
                <td>{entry.status === "recorded" ? <MarkInError path={`/admissions/${admissionId}/fluid-balance/${entry.id}/error`} onDone={fluid.reload} /> : <span className="mv-small">In error: {entry.errorReason}</span>}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}
