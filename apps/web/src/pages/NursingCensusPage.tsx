import { useState } from "react";
import { Link } from "react-router-dom";
import type { News2Risk } from "@medveris/domain";
import { Badge, Card, DataList, EmptyState, ErrorState, Field, LoadingState, PageHeader, Select, Table } from "@medveris/ui";
import { useQuery } from "../lib/useQuery";
import { formatDateTime } from "../lib/format";
import { News2Badge } from "../components/nursing/ObservationsPanel";

interface CensusRow {
  admissionId: string;
  patient: { id: string; givenName: string; familyName: string; publicId: string; patientNumber: string | null };
  ward: { id: string; name: string } | null;
  bedLabel: string | null;
  admittedAt: string;
  news2: { total: number; risk: News2Risk; complete: boolean; takenAt: string; label: string; response: string } | null;
  observationsDue: { dueAt: string | null; overdue: boolean; minutesOverdue: number | null };
  fluid24h: { intakeMl: number; outputMl: number; balanceMl: number };
  openTasks: number;
  activeCarePlans: number;
  carePlansOverdue: number;
  handoffsForMe: number;
}
interface Census { patients: CensusRow[]; summary: { admitted: number; highRisk: number; observationsOverdue: number; handoffsForMe: number } }

/** The nurse in charge's view of the ward: sickest first, with what is overdue or waiting. */
export function NursingCensusPage() {
  const wards = useQuery<{ wards: Array<{ id: string; name: string }> }>("/wards");
  const [wardId, setWardId] = useState("");
  const census = useQuery<Census>(`/nursing/census${wardId ? `?wardId=${wardId}` : ""}`);

  return (
    <div className="mv-stack">
      <PageHeader eyebrow="Inpatient" title="Nursing census" description="Admitted patients, highest early-warning score first." />
      <div className="mv-form-grid">
        <Field label="Ward" htmlFor="census-ward">
          <Select id="census-ward" value={wardId} onChange={(event) => setWardId(event.target.value)}>
            <option value="">All wards</option>
            {(wards.data?.wards ?? []).map((ward) => <option key={ward.id} value={ward.id}>{ward.name}</option>)}
          </Select>
        </Field>
      </div>
      {census.loading ? <LoadingState label="Loading census" /> : census.error ? <ErrorState message={census.error} onRetry={census.reload} /> : census.data ? (
        <>
          <Card title="Summary">
            <DataList items={[
              { label: "Admitted", value: census.data.summary.admitted },
              { label: "Medium or high NEWS2", value: <Badge tone={census.data.summary.highRisk ? "danger" : "neutral"}>{census.data.summary.highRisk}</Badge> },
              { label: "Observations overdue", value: <Badge tone={census.data.summary.observationsOverdue ? "warning" : "neutral"}>{census.data.summary.observationsOverdue}</Badge> },
              { label: "Handovers for me", value: <Badge tone={census.data.summary.handoffsForMe ? "info" : "neutral"}>{census.data.summary.handoffsForMe}</Badge> },
            ]} />
          </Card>
          {!census.data.patients.length ? <EmptyState title="No admitted patients" description="Admitted patients on the selected ward appear here." /> : (
            <Table head={["Patient", "Ward / bed", "NEWS2", "Observations", "Fluid 24 h", "Tasks", "Care plans", "Handover"]} caption="Nursing census">
              {census.data.patients.map((row) => (
                <tr key={row.admissionId}>
                  <td><Link to={`/wards/admissions/${row.admissionId}`}><strong>{row.patient.givenName} {row.patient.familyName}</strong></Link><div className="mv-small mv-muted">{row.patient.patientNumber ?? row.patient.publicId}</div></td>
                  <td>{row.ward?.name ?? "—"}{row.bedLabel ? ` · ${row.bedLabel}` : ""}</td>
                  <td>{row.news2 ? <span title={row.news2.response}><News2Badge total={row.news2.total} risk={row.news2.risk} complete={row.news2.complete} /></span> : <span className="mv-small mv-muted">None yet</span>}</td>
                  <td>{row.observationsDue.overdue
                    ? <Badge tone="warning">{row.observationsDue.minutesOverdue === null ? "Not started" : `Overdue ${row.observationsDue.minutesOverdue} min`}</Badge>
                    : <span className="mv-small">Due {formatDateTime(row.observationsDue.dueAt)}</span>}</td>
                  <td className="mv-small">{row.fluid24h.intakeMl} in / {row.fluid24h.outputMl} out ({row.fluid24h.balanceMl > 0 ? "+" : ""}{row.fluid24h.balanceMl})</td>
                  <td>{row.openTasks ? <Badge tone="info">{row.openTasks} open</Badge> : "—"}</td>
                  <td>{row.activeCarePlans}{row.carePlansOverdue ? <> <Badge tone="danger">{row.carePlansOverdue} review overdue</Badge></> : null}</td>
                  <td>{row.handoffsForMe ? <Badge tone="info">{row.handoffsForMe} to acknowledge</Badge> : "—"}</td>
                </tr>
              ))}
            </Table>
          )}
        </>
      ) : null}
    </div>
  );
}
