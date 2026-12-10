import { Badge, Card, ErrorState, LoadingState, Table } from "@medveris/ui";
import { formatDateTime, formatMoney } from "../lib/format";
import { useQuery } from "../lib/useQuery";

interface Period { id: string; wardName: string; tierName: string; nightlyRate: number; currency: string; startedAt: string; endedAt: string | null; endReason: string | null; nights: number; amount: number }
interface Stay { periods: Period[]; nights: number; total: number; currency: string | null; invoice: { id: string; number: string; status: string } | null; closed: boolean }

/** The stay's accommodation: each period at the rate fixed when the patient moved in, and the running charge. */
export function AccommodationCard({ admissionId }: { admissionId: string }) {
  const stay = useQuery<Stay>(`/admissions/${admissionId}/accommodation`);
  return (
    <Card title="Accommodation" description="Nights are billed at the ward's tier rate, fixed when the patient moves into a bed.">
      {stay.loading ? <LoadingState /> : stay.error ? <ErrorState message={stay.error} onRetry={stay.reload} /> : !stay.data?.periods.length ? (
        <p className="mv-small mv-muted">No priced stay yet. The stay is priced once the patient is in a bed on a ward with an accommodation tier.</p>
      ) : (
        <div className="mv-stack">
          <Table head={["Ward", "Tier", "Rate", "From", "To", "Nights", "Charge"]} caption="Accommodation periods">
            {stay.data.periods.map((period) => (
              <tr key={period.id}>
                <td>{period.wardName}</td>
                <td>{period.tierName}</td>
                <td>{formatMoney(period.nightlyRate, period.currency)}</td>
                <td>{formatDateTime(period.startedAt)}</td>
                <td>{period.endedAt ? formatDateTime(period.endedAt) : "Now"}</td>
                <td>{period.nights}</td>
                <td>{formatMoney(period.amount, period.currency)}</td>
              </tr>
            ))}
          </Table>
          <div className="mv-spread">
            <strong>{stay.data.nights} night{stay.data.nights === 1 ? "" : "s"} · {formatMoney(stay.data.total, stay.data.currency ?? "UGX")}{stay.data.closed ? "" : " so far"}</strong>
            {stay.data.invoice
              ? <Badge tone="success">Billed on {stay.data.invoice.number}</Badge>
              : stay.data.closed ? <Badge tone="warning">Awaiting billing by finance</Badge> : <Badge tone="info">Running</Badge>}
          </div>
        </div>
      )}
    </Card>
  );
}
