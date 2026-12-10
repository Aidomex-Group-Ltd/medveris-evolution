import { useState, type FormEvent } from "react";
import { Badge, Button, Card, ErrorState, Field, Input, LoadingState, Notice, Select, Textarea } from "@medveris/ui";
import { api } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { useAction } from "../../lib/useAction";
import { useQuery } from "../../lib/useQuery";

interface Flag { level: "red" | "amber"; text: string }
interface PostnatalContact { id: string; label: string; state: "done" | "due" | "overdue" | "upcoming"; dueAt: string }
export interface MaternitySummary {
  status: string; riskLevel: string; riskFactors: string[]; edd: string | null; datingBasis: string | null;
  gestation: { weeks: number; days: number; label: string } | null; trimester: number | null; nextContactWeek: number | null;
  antenatal: { contacts: number; lastContactAt: string | null; latestAlerts: Flag[] };
  partograph: { status: "latent" | "on_track" | "alert" | "action"; activeFrom: string | null; observations: number };
  newborns: Array<{ id: string; givenName: string; status: string; flags: Flag[] }>;
  postnatal: PostnatalContact[] | null;
}

const PARTOGRAPH_TEXT = { latent: "Latent phase", on_track: "On track", alert: "Alert line crossed", action: "Action line crossed" } as const;

export function FlagList({ flags }: { flags: Flag[] }) {
  if (!flags.length) return null;
  return (
    <ul className="mv-small" style={{ margin: "4px 0", paddingLeft: 18 }}>
      {flags.map((flag) => <li key={flag.text}><Badge tone={flag.level === "red" ? "danger" : "warning"}>{flag.level}</Badge> {flag.text}</li>)}
    </ul>
  );
}

/** Dating, risk, the latest antenatal alerts, the partograph status, newborn flags and the postnatal schedule. */
export function MaternitySummaryCard({ episodeId, refreshKey }: { episodeId: string; refreshKey: number }) {
  const summary = useQuery<MaternitySummary>(`/maternity/episodes/${episodeId}/summary?v=${refreshKey}`);
  if (summary.loading && !summary.data) return <LoadingState />;
  if (summary.error) return <ErrorState message={summary.error} onRetry={summary.reload} />;
  const data = summary.data;
  if (!data) return null;
  return (
    <Card title="Pregnancy summary">
      <div className="mv-grid mv-grid--3">
        <div><span className="mv-small mv-muted">Gestation</span><div>{data.gestation ? `${data.gestation.label} (trimester ${data.trimester})` : "—"}</div></div>
        <div><span className="mv-small mv-muted">EDD</span><div>{data.edd ?? "—"}{data.datingBasis ? <span className="mv-small mv-muted"> ({data.datingBasis})</span> : null}</div></div>
        <div><span className="mv-small mv-muted">Next WHO contact</span><div>{data.nextContactWeek ? `${data.nextContactWeek} weeks` : "—"}</div></div>
        <div><span className="mv-small mv-muted">Risk</span><div><Badge tone={data.riskLevel === "high" ? "danger" : data.riskLevel === "moderate" ? "warning" : "info"}>{data.riskLevel}</Badge></div></div>
        <div><span className="mv-small mv-muted">Antenatal contacts</span><div>{data.antenatal.contacts}{data.antenatal.lastContactAt ? <span className="mv-small mv-muted"> · last {formatDateTime(data.antenatal.lastContactAt)}</span> : null}</div></div>
        <div><span className="mv-small mv-muted">Labour</span><div>{data.partograph.observations ? <Badge tone={data.partograph.status === "action" ? "danger" : data.partograph.status === "alert" ? "warning" : "info"}>{PARTOGRAPH_TEXT[data.partograph.status]}</Badge> : "—"}</div></div>
      </div>
      {data.riskFactors.length ? <div style={{ marginTop: 8 }}><strong className="mv-small">Risk factors</strong><ul className="mv-small" style={{ margin: 0, paddingLeft: 18 }}>{data.riskFactors.map((risk) => <li key={risk}>{risk}</li>)}</ul></div> : null}
      {data.antenatal.latestAlerts.length ? <div style={{ marginTop: 8 }}><strong className="mv-small">Latest antenatal alerts</strong><FlagList flags={data.antenatal.latestAlerts} /></div> : null}
      {data.newborns.map((baby) => baby.flags.length ? <div key={baby.id} style={{ marginTop: 8 }}><strong className="mv-small">{baby.givenName}</strong><FlagList flags={baby.flags} /></div> : null)}
      {data.postnatal ? (
        <div style={{ marginTop: 8 }}>
          <strong className="mv-small">Postnatal contacts (WHO)</strong>
          <div className="mv-row" style={{ gap: 6, flexWrap: "wrap" }}>
            {data.postnatal.map((contact) => <Badge key={contact.id} tone={contact.state === "done" ? "success" : contact.state === "overdue" ? "danger" : contact.state === "due" ? "warning" : "neutral"}>{contact.label}: {contact.state}</Badge>)}
          </div>
        </div>
      ) : null}
    </Card>
  );
}

const optionalNumber = (value: string) => (value.trim() === "" ? null : Number(value));

/** An antenatal contact: blood pressure is required; the danger signs come back from the server. */
export function AntenatalContactForm({ episodeId, onSaved }: { episodeId: string; onSaved: () => void }) {
  const action = useAction();
  const [values, setValues] = useState<Record<string, string>>({});
  const [flags, setFlags] = useState<Flag[] | null>(null);
  const set = (key: string) => (event: { target: { value: string } }) => setValues((current) => ({ ...current, [key]: event.target.value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    const ok = await action.run("anc", async () => {
      const result = await api<{ alerts: Flag[] }>(`/maternity/episodes/${episodeId}/antenatal-visits`, {
        method: "POST",
        body: {
          episodeId, occurredAt: new Date().toISOString(),
          bloodPressureSystolic: optionalNumber(values.systolic ?? ""), bloodPressureDiastolic: optionalNumber(values.diastolic ?? ""),
          fetalHeartRate: optionalNumber(values.fhr ?? ""), fundalHeightCm: optionalNumber(values.fundal ?? ""), hemoglobinGdl: optionalNumber(values.hb ?? ""),
          weightKg: optionalNumber(values.weight ?? ""), urineProtein: values.protein || null, presentation: values.presentation || null,
          fetalMovements: values.movements || null, dangerSigns: values.danger ?? "", notes: values.notes ?? "",
        },
      });
      setFlags(result.alerts);
      return result.alerts.length ? "Contact recorded with alerts." : "Contact recorded. No danger signs.";
    });
    if (ok) { setValues({}); onSaved(); }
  }

  const bpReady = Boolean(values.systolic && values.diastolic && Number(values.diastolic) < Number(values.systolic));
  return (
    <Card title="Antenatal contact" description="Blood pressure is required at every contact.">
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone={flags?.length ? "warning" : "success"}>{action.message}</Notice> : null}
      {flags?.length ? <FlagList flags={flags} /> : null}
      <form className="mv-stack" onSubmit={submit}>
        <div className="mv-form-grid">
          <Field label="Systolic BP" htmlFor="anc-sys"><Input id="anc-sys" type="number" value={values.systolic ?? ""} onChange={set("systolic")} required /></Field>
          <Field label="Diastolic BP" htmlFor="anc-dia"><Input id="anc-dia" type="number" value={values.diastolic ?? ""} onChange={set("diastolic")} required /></Field>
          <Field label="Fetal heart rate" htmlFor="anc-fhr"><Input id="anc-fhr" type="number" value={values.fhr ?? ""} onChange={set("fhr")} /></Field>
          <Field label="Fundal height (cm)" htmlFor="anc-fundal"><Input id="anc-fundal" type="number" value={values.fundal ?? ""} onChange={set("fundal")} /></Field>
          <Field label="Hb (g/dl)" htmlFor="anc-hb"><Input id="anc-hb" type="number" step="0.1" value={values.hb ?? ""} onChange={set("hb")} /></Field>
          <Field label="Weight (kg)" htmlFor="anc-weight"><Input id="anc-weight" type="number" step="0.1" value={values.weight ?? ""} onChange={set("weight")} /></Field>
          <Field label="Urine protein" htmlFor="anc-protein"><Select id="anc-protein" value={values.protein ?? ""} onChange={set("protein")}><option value="">Not tested</option>{["nil", "trace", "+", "++", "+++"].map((level) => <option key={level} value={level}>{level}</option>)}</Select></Field>
          <Field label="Presentation" htmlFor="anc-presentation"><Select id="anc-presentation" value={values.presentation ?? ""} onChange={set("presentation")}><option value="">Not determined</option>{["cephalic", "breech", "transverse", "oblique"].map((value) => <option key={value} value={value}>{value}</option>)}</Select></Field>
          <Field label="Fetal movements" htmlFor="anc-movements"><Select id="anc-movements" value={values.movements ?? ""} onChange={set("movements")}><option value="">Not asked</option><option value="present">Present</option><option value="reduced">Reduced</option><option value="not_yet">Not yet felt</option></Select></Field>
        </div>
        <Field label="Danger signs reported" htmlFor="anc-danger"><Input id="anc-danger" value={values.danger ?? ""} onChange={set("danger")} maxLength={500} placeholder="Bleeding, headache, blurred vision, fits…" /></Field>
        <Field label="Notes" htmlFor="anc-notes"><Textarea id="anc-notes" value={values.notes ?? ""} onChange={set("notes")} rows={2} /></Field>
        <Button type="submit" disabled={action.busy !== null || !bpReady}>{action.busy === "anc" ? "Saving…" : "Record contact"}</Button>
      </form>
    </Card>
  );
}

/** A structured partograph entry; the fetal heart rate is required at every entry. */
export function PartographForm({ episodeId, onSaved }: { episodeId: string; onSaved: () => void }) {
  const action = useAction();
  const [occurredAt, setOccurredAt] = useState(() => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16));
  const [values, setValues] = useState<Record<string, string>>({});
  const [lateEntry, setLateEntry] = useState(false);
  const set = (key: string) => (event: { target: { value: string } }) => setValues((current) => ({ ...current, [key]: event.target.value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    const ok = await action.run("partograph", async () => {
      await api(`/maternity/episodes/${episodeId}/observations`, {
        method: "POST",
        body: {
          templateType: "partograph", clinicalOccurredAt: new Date(occurredAt).toISOString(), lateEntry,
          maternal: {
            cervicalDilationCm: optionalNumber(values.dilation ?? ""), descentFifths: optionalNumber(values.descent ?? ""),
            contractionsPer10: optionalNumber(values.contractions ?? ""), bpSystolic: optionalNumber(values.systolic ?? ""),
            bpDiastolic: optionalNumber(values.diastolic ?? ""), pulseBpm: optionalNumber(values.pulse ?? ""), temperatureC: optionalNumber(values.temperature ?? ""),
          },
          fetal: { fetalHeartRate: optionalNumber(values.fhr ?? ""), liquor: values.liquor || null, moulding: values.moulding || null },
        },
      });
      return "Partograph entry charted.";
    });
    if (ok) { setValues({}); onSaved(); }
  }

  return (
    <Card title="Partograph entry" description="Progress is plotted against the alert line (1 cm an hour from 4 cm) and the action line 4 hours to its right.">
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      <form className="mv-stack" onSubmit={submit}>
        <div className="mv-form-grid">
          <Field label="Occurred at" htmlFor="pg-at"><Input id="pg-at" type="datetime-local" value={occurredAt} onChange={(event) => setOccurredAt(event.target.value)} required /></Field>
          <Field label="Fetal heart rate" htmlFor="pg-fhr"><Input id="pg-fhr" type="number" value={values.fhr ?? ""} onChange={set("fhr")} required /></Field>
          <Field label="Cervical dilation (cm)" htmlFor="pg-dilation"><Input id="pg-dilation" type="number" min={0} max={10} value={values.dilation ?? ""} onChange={set("dilation")} /></Field>
          <Field label="Descent (fifths)" htmlFor="pg-descent"><Input id="pg-descent" type="number" min={0} max={5} value={values.descent ?? ""} onChange={set("descent")} /></Field>
          <Field label="Contractions per 10 min" htmlFor="pg-contractions"><Input id="pg-contractions" type="number" min={0} max={8} value={values.contractions ?? ""} onChange={set("contractions")} /></Field>
          <Field label="Liquor" htmlFor="pg-liquor"><Select id="pg-liquor" value={values.liquor ?? ""} onChange={set("liquor")}><option value="">Not recorded</option><option value="I">I – intact</option><option value="C">C – clear</option><option value="M">M – meconium</option><option value="B">B – blood stained</option><option value="A">A – absent</option></Select></Field>
          <Field label="Moulding" htmlFor="pg-moulding"><Select id="pg-moulding" value={values.moulding ?? ""} onChange={set("moulding")}><option value="">Not recorded</option>{["0", "+", "++", "+++"].map((value) => <option key={value} value={value}>{value}</option>)}</Select></Field>
          <Field label="Systolic BP" htmlFor="pg-sys"><Input id="pg-sys" type="number" value={values.systolic ?? ""} onChange={set("systolic")} /></Field>
          <Field label="Diastolic BP" htmlFor="pg-dia"><Input id="pg-dia" type="number" value={values.diastolic ?? ""} onChange={set("diastolic")} /></Field>
          <Field label="Pulse" htmlFor="pg-pulse"><Input id="pg-pulse" type="number" value={values.pulse ?? ""} onChange={set("pulse")} /></Field>
          <Field label="Temperature (°C)" htmlFor="pg-temp"><Input id="pg-temp" type="number" step="0.1" value={values.temperature ?? ""} onChange={set("temperature")} /></Field>
        </div>
        <label className="mv-row"><input type="checkbox" checked={lateEntry} onChange={(event) => setLateEntry(event.target.checked)} /> Late entry</label>
        <Button type="submit" disabled={action.busy !== null || !values.fhr}>{action.busy === "partograph" ? "Charting…" : "Chart entry"}</Button>
      </form>
    </Card>
  );
}

const CONTACTS = [["within_24h", "Within 24 hours"], ["day_3", "Day 3"], ["day_7_14", "Days 7–14"], ["week_6", "6 weeks"]] as const;

/** A WHO postnatal contact for mother and baby, recorded once each after delivery. */
export function PostnatalContactForm({ episodeId, onSaved }: { episodeId: string; onSaved: () => void }) {
  const action = useAction();
  const [values, setValues] = useState<Record<string, string>>({ contact: "within_24h" });
  const [flags, setFlags] = useState<Flag[] | null>(null);
  const set = (key: string) => (event: { target: { value: string } }) => setValues((current) => ({ ...current, [key]: event.target.value }));
  const choice = (key: string) => values[key] || null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const ok = await action.run("pnc", async () => {
      const result = await api<{ alerts: Flag[] }>(`/maternity/episodes/${episodeId}/postnatal-visits`, {
        method: "POST",
        body: {
          contact: values.contact ?? "within_24h", bpSystolic: Number(values.systolic), bpDiastolic: Number(values.diastolic),
          temperatureC: optionalNumber(values.temperature ?? ""), babyTemperatureC: optionalNumber(values.babyTemperature ?? ""),
          lochia: choice("lochia"), uterus: choice("uterus"), mood: choice("mood"), babyFeeding: choice("feeding"), cord: choice("cord"), jaundice: choice("jaundice"),
          dangerSigns: values.danger ?? "", notes: values.notes ?? "",
        },
      });
      setFlags(result.alerts);
      return result.alerts.length ? "Postnatal contact recorded with alerts." : "Postnatal contact recorded.";
    });
    if (ok) { setValues({ contact: values.contact ?? "within_24h" }); onSaved(); }
  }

  const select = (key: string, label: string, options: readonly string[]) => (
    <Field label={label} htmlFor={`pnc-${key}`}><Select id={`pnc-${key}`} value={values[key] ?? ""} onChange={set(key)}><option value="">Not assessed</option>{options.map((value) => <option key={value} value={value}>{value.replace(/_/g, " ")}</option>)}</Select></Field>
  );
  return (
    <Card title="Postnatal contact" description="Mother and baby, at the WHO contacts: within 24 hours, day 3, days 7–14 and 6 weeks.">
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone={flags?.length ? "warning" : "success"}>{action.message}</Notice> : null}
      {flags?.length ? <FlagList flags={flags} /> : null}
      <form className="mv-stack" onSubmit={submit}>
        <div className="mv-form-grid">
          <Field label="Contact" htmlFor="pnc-contact"><Select id="pnc-contact" value={values.contact} onChange={set("contact")}>{CONTACTS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</Select></Field>
          <Field label="Mother's systolic BP" htmlFor="pnc-sys"><Input id="pnc-sys" type="number" value={values.systolic ?? ""} onChange={set("systolic")} required /></Field>
          <Field label="Mother's diastolic BP" htmlFor="pnc-dia"><Input id="pnc-dia" type="number" value={values.diastolic ?? ""} onChange={set("diastolic")} required /></Field>
          <Field label="Mother's temperature (°C)" htmlFor="pnc-temp"><Input id="pnc-temp" type="number" step="0.1" value={values.temperature ?? ""} onChange={set("temperature")} /></Field>
          {select("uterus", "Uterus", ["contracted", "boggy", "not_palpable"])}
          {select("lochia", "Lochia", ["normal", "heavy", "offensive"])}
          {select("mood", "Mood", ["well", "concern"])}
          <Field label="Baby's temperature (°C)" htmlFor="pnc-baby-temp"><Input id="pnc-baby-temp" type="number" step="0.1" value={values.babyTemperature ?? ""} onChange={set("babyTemperature")} /></Field>
          {select("feeding", "Baby feeding", ["exclusive_breastfeeding", "mixed", "replacement", "poor"])}
          {select("cord", "Cord", ["clean", "infected", "separated"])}
          {select("jaundice", "Jaundice", ["no", "yes"])}
        </div>
        <Field label="Danger signs" htmlFor="pnc-danger"><Input id="pnc-danger" value={values.danger ?? ""} onChange={set("danger")} maxLength={500} /></Field>
        <Button type="submit" disabled={action.busy !== null || !values.systolic || !values.diastolic}>{action.busy === "pnc" ? "Saving…" : "Record contact"}</Button>
      </form>
    </Card>
  );
}
