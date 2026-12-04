import { Link } from "react-router-dom";
import { Badge, Card, EmptyState, ErrorState, LoadingState, PageHeader, Table } from "@medveris/ui";
import { useQuery } from "../lib/useQuery";
import type { WorklistEncounter } from "../lib/types";
import { PatientIdentifier } from "../components/PatientIdentifier";

const tone = (state: string) => (state === "triaged" ? "warning" : state === "in-progress" ? "info" : "neutral");

export function WorklistPage() {
  const worklist = useQuery<{ encounters: WorklistEncounter[] }>("/encounters/worklist");
  return (
    <div className="mv-stack">
      <PageHeader eyebrow="Clinical" title="Clinical worklist" description="Assigned encounters awaiting triage or documentation. Opening a chart is audited and responses are no-store." />
      <Card title="Active encounters" description="Triaged patients are prioritised ahead of in-progress and arrived patients.">
        {worklist.loading ? <LoadingState /> : worklist.error ? <ErrorState message={worklist.error} onRetry={worklist.reload} /> : !worklist.data?.encounters.length ? <EmptyState title="Worklist is clear" description="No arrived, triaged or in-progress encounters for this facility." /> : (
          <Table head={["Patient", "State", "Reason", "Draft notes", "Signed notes", "Opened", ""]} caption="Active clinical encounters">
            {worklist.data.encounters.map((encounter) => (
              <tr key={encounter.id}>
                <td data-label="Patient"><strong>{encounter.givenName} {encounter.familyName}</strong><div className="mv-small mv-muted"><PatientIdentifier patient={encounter} /> · DOB {encounter.dateOfBirth}</div></td>
                <td data-label="State"><Badge tone={tone(encounter.state)}>{encounter.state}</Badge></td>
                <td data-label="Reason">{encounter.reason}</td>
                <td data-label="Draft notes">{encounter.draftNotes}</td>
                <td data-label="Signed notes">{encounter.signedNotes}</td>
                <td data-label="Opened">{new Date(encounter.openedAt).toLocaleString()}</td>
                <td data-label=""><Link className="mv-button mv-button--secondary mv-button--sm" to={`/encounters/${encounter.id}`}>Open</Link></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}
