import { useState, type FormEvent } from "react";
import { Badge, Button, Card, Dialog, EmptyState, ErrorState, Field, Input, LoadingState, Notice, Select, Table, Textarea } from "@medveris/ui";
import { api } from "../../lib/api";
import { formatDateTime, formatMoney } from "../../lib/format";
import { useAction } from "../../lib/useAction";
import { useQuery } from "../../lib/useQuery";
import { PAYMENT_METHODS } from "./posCart";
import { downloadReceipt, paymentMethodLabel, ReceiptView, type ReceiptData } from "./PosReceipt";

interface SaleRow {
  id: string; saleNumber: string; status: string; currency: string; total: number; discount: number;
  paymentMethod: string; paymentReference: string | null; createdAt: string; voidReason: string | null;
  givenName: string | null; familyName: string | null; cashierName: string; cashierId: string; locationName: string;
  lineCount: number; refunded: number;
}
interface Location { id: string; name: string; status: string }

export function PosHistory({ canVoid, canReturn }: { canVoid: boolean; canReturn: boolean }) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("all");
  const [method, setMethod] = useState("");
  const [locationId, setLocationId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const locations = useQuery<{ counters: Location[] }>("/pharmacy/pos/counters");
  const params = new URLSearchParams({ status });
  if (q.trim()) params.set("q", q.trim());
  if (method) params.set("paymentMethod", method);
  if (locationId) params.set("locationId", locationId);
  if (from) params.set("from", from);
  if (to) params.set("to", to);
  const sales = useQuery<{ sales: SaleRow[]; ownSalesOnly: boolean }>(`/pharmacy/sales?${params.toString()}`);

  return (
    <div className="mv-stack">
      <Card title="Sales history" description={sales.data?.ownSalesOnly ? "Your own sales. A manager sees every operator's sales." : "Every sale records who sold it, at which counter, and which batches were used. Voids and returns keep the original sale."}>
        <div className="mv-form-grid">
          <Field label="Receipt or product" htmlFor="sale-q"><Input id="sale-q" type="search" value={q} onChange={(event) => setQ(event.target.value)} placeholder="SALE-2026-00012 or product" /></Field>
          <Field label="Status" htmlFor="sale-status">
            <Select id="sale-status" value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="all">All</option><option value="completed">Completed</option><option value="voided">Voided</option>
            </Select>
          </Field>
          <Field label="Payment method" htmlFor="sale-method">
            <Select id="sale-method" value={method} onChange={(event) => setMethod(event.target.value)}>
              <option value="">Any</option>
              {PAYMENT_METHODS.map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
            </Select>
          </Field>
          <Field label="Counter" htmlFor="sale-location">
            <Select id="sale-location" value={locationId} onChange={(event) => setLocationId(event.target.value)}>
              <option value="">Any</option>
              {(locations.data?.counters ?? []).map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
            </Select>
          </Field>
          <Field label="From" htmlFor="sale-from"><Input id="sale-from" type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></Field>
          <Field label="To" htmlFor="sale-to"><Input id="sale-to" type="date" value={to} onChange={(event) => setTo(event.target.value)} /></Field>
        </div>
        {sales.loading && !sales.data ? <LoadingState /> : sales.error ? <ErrorState message={sales.error} onRetry={sales.reload} /> : !sales.data?.sales.length ? (
          <EmptyState title="No sales found" description="Completed sales appear here at once. Try a wider date range or another filter." />
        ) : (
          <Table head={["Receipt", "Customer", "Items", "Total", "Payment", "Operator", "Counter", "Status", ""]} caption="Sales">
            {sales.data.sales.map((row) => (
              <tr key={row.id}>
                <td><span className="mv-id">{row.saleNumber}</span><div className="mv-small mv-muted">{formatDateTime(row.createdAt)}</div></td>
                <td className="mv-small">{row.givenName ? `${row.givenName} ${row.familyName}` : "Walk-in"}</td>
                <td>{row.lineCount}</td>
                <td>{formatMoney(row.total, row.currency)}{row.refunded ? <div className="mv-small mv-muted">refunded −{formatMoney(row.refunded, row.currency)}</div> : null}</td>
                <td className="mv-small">{paymentMethodLabel(row.paymentMethod)}{row.paymentReference ? <div className="mv-muted">{row.paymentReference}</div> : null}</td>
                <td className="mv-small">{row.cashierName}</td>
                <td className="mv-small">{row.locationName}</td>
                <td><Badge tone={row.status === "voided" ? "danger" : row.refunded ? "warning" : "success"}>{row.status === "voided" ? "Voided" : row.refunded ? "Part returned" : "Completed"}</Badge></td>
                <td><Button size="sm" variant="secondary" onClick={() => setOpenId(row.id)}>View</Button></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {openId ? <SaleDialog saleId={openId} canVoid={canVoid} canReturn={canReturn} onClose={() => setOpenId(null)} onChanged={sales.reload} /> : null}
    </div>
  );
}

function SaleDialog({ saleId, canVoid, canReturn, onClose, onChanged }: { saleId: string; canVoid: boolean; canReturn: boolean; onClose: () => void; onChanged: () => void }) {
  const receipt = useQuery<{ receipt: ReceiptData }>(`/pharmacy/sales/${saleId}/receipt`);
  const [mode, setMode] = useState<"view" | "return">("view");
  const [notice, setNotice] = useState<string | null>(null);
  const action = useAction();
  const data = receipt.data?.receipt;

  async function voidSale() {
    if (!data) return;
    const reason = window.prompt(`Why is sale ${data.sale.saleNumber} voided? All its stock goes back and the payment is reversed. (at least 5 characters)`);
    if (!reason || reason.trim().length < 5) return;
    if (await action.run("void", async () => {
      await api(`/pharmacy/sales/${saleId}/void`, { method: "POST", body: { reason: reason.trim() } });
      return `Sale ${data.sale.saleNumber} voided and its stock returned.`;
    })) { receipt.reload(); onChanged(); }
  }

  return (
    <Dialog open onClose={onClose} title={data ? `Sale ${data.sale.saleNumber}` : "Sale"} className="mv-receipt-dialog">
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      {notice ? <Notice tone="success">{notice}</Notice> : null}
      {receipt.loading && !data ? <LoadingState rows={3} /> : receipt.error ? <ErrorState message={receipt.error} onRetry={receipt.reload} /> : data ? (
        mode === "return" ? (
          <ReturnForm receipt={data} onCancel={() => setMode("view")} onDone={(message) => { setMode("view"); setNotice(message); receipt.reload(); onChanged(); action.reset(); }} />
        ) : (
          <>
            <ReceiptView receipt={data} />
            <div className="mv-row mv-receipt__actions">
              <Button onClick={() => window.print()}>Print</Button>
              <Button variant="secondary" onClick={() => downloadReceipt(data)}>Download</Button>
              {canReturn && data.sale.status === "completed" ? <Button variant="secondary" onClick={() => setMode("return")}>Return items</Button> : null}
              {canVoid && data.sale.status === "completed" && !data.sale.returns?.length ? <Button variant="danger" busy={action.busy === "void"} onClick={() => void voidSale()}>Void sale</Button> : null}
            </div>
          </>
        )
      ) : null}
    </Dialog>
  );
}

function ReturnForm({ receipt, onCancel, onDone }: { receipt: ReceiptData; onCancel: () => void; onDone: (message: string) => void }) {
  const { sale } = receipt;
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [conditions, setConditions] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  // An invoiced sale is refunded in Finance against its original payment, so the return records no refund here.
  const invoiced = Boolean(sale.invoiceId);
  const [refundMethod, setRefundMethod] = useState(invoiced ? "none" : sale.paymentMethod === "manual" ? "cash" : sale.paymentMethod);
  const [refundReference, setRefundReference] = useState("");
  const [key] = useState(() => crypto.randomUUID());
  const action = useAction();
  const lines = sale.lines.map((line) => ({ line, remaining: Number(line.quantity) - Number(line.returnedQuantity ?? 0) }));
  const chosen = lines.filter(({ line }) => Number(quantities[line.id] ?? 0) > 0);
  const tooMany = chosen.some(({ line, remaining }) => Number(quantities[line.id]) > remaining + 0.00005);
  const electronic = ["mobile-money", "bank-transfer", "card"].includes(refundMethod);
  const ready = chosen.length > 0 && !tooMany && reason.trim().length >= 5 && (!electronic || refundReference.trim());

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready) return;
    await action.run("return", async () => {
      const result = await api<{ return: { returnNumber: string; refundAmount: number; restockedQuantity: number } }>(`/pharmacy/sales/${sale.id}/returns`, {
        method: "POST",
        headers: { "idempotency-key": key },
        body: {
          reason: reason.trim(), refundMethod, refundReference: refundReference.trim() || undefined,
          lines: chosen.map(({ line }) => ({ saleLineId: line.id, quantity: Number(quantities[line.id]), condition: conditions[line.id] ?? "resaleable" })),
        },
      });
      onDone(`Return ${result.return.returnNumber} recorded. Refund ${formatMoney(result.return.refundAmount, sale.currency)}; ${result.return.restockedQuantity} unit(s) back in stock.`);
    });
  }

  return (
    <form className="mv-stack" onSubmit={submit}>
      <p>Return against receipt <strong>{receipt.receiptNumber}</strong>. Only resaleable goods from an in-date batch go back on the shelf.</p>
      {action.error ? <ErrorState message={action.error} /> : null}
      <Table head={["Item", "Sold", "Can return", "Return", "Condition"]} caption="Items to return">
        {lines.map(({ line, remaining }) => (
          <tr key={line.id}>
            <td>{line.description}</td>
            <td>{line.quantity}</td>
            <td>{remaining}</td>
            <td><Input aria-label={`Quantity of ${line.description} to return`} type="number" min="0" max={remaining} step="any" disabled={remaining <= 0}
              value={quantities[line.id] ?? ""} onChange={(event) => setQuantities({ ...quantities, [line.id]: event.target.value })} /></td>
            <td>
              <Select aria-label={`Condition of ${line.description}`} value={conditions[line.id] ?? "resaleable"} onChange={(event) => setConditions({ ...conditions, [line.id]: event.target.value })}>
                <option value="resaleable">Sealed, resaleable</option><option value="damaged">Damaged or opened</option><option value="expired">Expired</option>
              </Select>
            </td>
          </tr>
        ))}
      </Table>
      {tooMany ? <Notice tone="danger">A quantity is more than can still be returned.</Notice> : null}
      {invoiced ? <Notice tone="info">This sale was invoiced. Record the return here, then refund the payment in Finance.</Notice> : null}
      <Field label="Reason" htmlFor="return-reason"><Textarea id="return-reason" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1000} /></Field>
      <div className="mv-form-grid">
        <Field label="Refund by" htmlFor="return-method">
          <Select id="return-method" value={refundMethod} disabled={invoiced} onChange={(event) => setRefundMethod(event.target.value)}>
            {PAYMENT_METHODS.map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
            <option value="none">No refund (exchange)</option>
          </Select>
        </Field>
        {electronic ? <Field label="Refund reference" htmlFor="return-reference"><Input id="return-reference" value={refundReference} onChange={(event) => setRefundReference(event.target.value)} /></Field> : null}
      </div>
      <div className="mv-row">
        <Button type="submit" busy={action.busy === "return"} disabled={!ready}>Record return</Button>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
