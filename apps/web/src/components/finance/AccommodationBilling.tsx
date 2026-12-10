import { Button, Card, EmptyState, ErrorState, LoadingState, Notice, Table } from "@medveris/ui";
import { api } from "../../lib/api";
import { formatDateTime, formatMoney } from "../../lib/format";
import { useAction } from "../../lib/useAction";
import { useQuery } from "../../lib/useQuery";

interface PendingStay { admissionId: string; givenName: string | null; familyName: string | null; status: string; dischargedAt: string | null; nights: number; total: number; currency: string | null }

/** Closed inpatient stays waiting for their accommodation invoice. Billing is once per stay. */
export function AccommodationBilling() {
  const pending = useQuery<{ stays: PendingStay[] }>("/finance/accommodation/pending");
  const action = useAction();

  async function bill(stay: PendingStay) {
    await action.run(stay.admissionId, async () => {
      const result = await api<{ invoice: { number?: string } }>(`/admissions/${stay.admissionId}/accommodation/invoice`, { method: "POST" });
      pending.reload();
      return `Accommodation billed${result.invoice.number ? ` on ${result.invoice.number}` : ""}.`;
    });
  }

  return (
    <div className="mv-stack">
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      <Card title="Accommodation to bill" description="Stays that ended by discharge, transfer out or death, priced per started night at each ward's tier rate.">
        {pending.loading ? <LoadingState /> : pending.error ? <ErrorState message={pending.error} onRetry={pending.reload} /> : !pending.data?.stays.length ? (
          <EmptyState title="Nothing to bill" description="Closed stays appear here until their accommodation invoice is issued." />
        ) : (
          <Table head={["Patient", "Left", "Nights", "Charge", ""]} caption="Accommodation to bill">
            {pending.data.stays.map((stay) => (
              <tr key={stay.admissionId}>
                <td>{stay.givenName} {stay.familyName}<div className="mv-small mv-muted">{stay.status}</div></td>
                <td>{formatDateTime(stay.dischargedAt)}</td>
                <td>{stay.nights}</td>
                <td>{formatMoney(stay.total, stay.currency ?? "UGX")}</td>
                <td><Button size="sm" onClick={() => void bill(stay)} disabled={action.busy !== null}>{action.busy === stay.admissionId ? "Billing…" : "Bill"}</Button></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}
