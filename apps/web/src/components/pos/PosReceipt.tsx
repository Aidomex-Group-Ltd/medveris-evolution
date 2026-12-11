import { Button, Dialog, ErrorState, LoadingState } from "@medveris/ui";
import { formatDateTime, formatMoney } from "../../lib/format";
import { useQuery } from "../../lib/useQuery";

export interface ReceiptLine {
  id: string;
  description: string;
  itemCode: string;
  quantity: number;
  unitPrice: number;
  discount: number;
  tax: number;
  lineTotal: number;
  returnedQuantity?: number;
  allocations: Array<{ lotNumber: string | null; quantity: number; expiresOn: string | null }> | null;
}

export interface ReceiptData {
  facility: { name: string; address: string | null; phone: string | null; email: string | null; licence: string | null; experience: string };
  receiptNumber: string;
  sale: {
    id: string;
    saleNumber: string;
    status: string;
    currency: string;
    subtotal: number | string;
    discount: number | string;
    tax: number | string;
    total: number | string;
    paymentMethod: string;
    paymentReference: string | null;
    amountTendered: number | string | null;
    changeGiven: number | string | null;
    priceListName: string | null;
    invoiceId: string | null;
    createdAt: string;
    cashierName: string;
    locationName: string;
    givenName: string | null;
    familyName: string | null;
    lines: ReceiptLine[];
    returns: Array<{ returnNumber: string; refundAmount: number; createdAt: string; reason: string }>;
  };
}

const METHOD_LABELS: Record<string, string> = {
  cash: "Cash", "mobile-money": "Mobile Money", card: "Card", "bank-transfer": "Bank transfer", manual: "Recorded offline",
};

export function paymentMethodLabel(method: string): string {
  return METHOD_LABELS[method] ?? method;
}

function n(value: number | string | null | undefined): number {
  return value === null || value === undefined ? 0 : Number(value);
}

/** The receipt as one self-contained HTML document, for download, sharing or printing elsewhere. */
export function receiptHtml(receipt: ReceiptData): string {
  const esc = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
  const { facility, sale } = receipt;
  const money = (value: number | string | null) => esc(formatMoney(n(value), sale.currency));
  const rows = sale.lines.map((line) => `<tr><td>${esc(line.description)}${line.allocations?.length ? `<br><small>Batch ${line.allocations.map((a) => esc(a.lotNumber ?? "untracked")).join(", ")}</small>` : ""}</td>`
    + `<td class="r">${esc(line.quantity)}</td><td class="r">${money(line.unitPrice)}</td><td class="r">${line.discount ? money(line.discount) : ""}</td><td class="r">${money(line.lineTotal)}</td></tr>`).join("");
  const cash = sale.paymentMethod === "cash" && sale.amountTendered !== null
    ? `<tr><td>Amount received</td><td class="r">${money(sale.amountTendered)}</td></tr><tr><td>Change</td><td class="r">${money(sale.changeGiven)}</td></tr>` : "";
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Receipt ${esc(receipt.receiptNumber)}</title>
<style>body{font:14px system-ui,sans-serif;max-width:380px;margin:16px auto;color:#111}h1{font-size:18px;margin:0}p{margin:2px 0}table{width:100%;border-collapse:collapse;margin-top:8px}td,th{padding:3px 0;border-bottom:1px dashed #bbb;text-align:left;vertical-align:top}.r{text-align:right;white-space:nowrap;padding-left:8px}th{white-space:nowrap}.t td{font-weight:700;border-bottom:0}small{color:#555}</style></head><body>
<h1>${esc(facility.name)}</h1>${facility.address ? `<p>${esc(facility.address)}</p>` : ""}${facility.phone || facility.email ? `<p>${esc([facility.phone, facility.email].filter(Boolean).join(" · "))}</p>` : ""}${facility.licence ? `<p>Licence ${esc(facility.licence)}</p>` : ""}
<p><strong>Receipt ${esc(receipt.receiptNumber)}</strong>${receipt.receiptNumber !== sale.saleNumber ? ` · Sale ${esc(sale.saleNumber)}` : ""}</p>
<p>${esc(formatDateTime(sale.createdAt))} · ${esc(sale.locationName)} · Served by ${esc(sale.cashierName)}</p>
${sale.givenName ? `<p>Customer: ${esc(`${sale.givenName} ${sale.familyName ?? ""}`)}</p>` : ""}
<table><thead><tr><th>Item</th><th class="r">Qty</th><th class="r">Price</th><th class="r">Disc.</th><th class="r">Total</th></tr></thead><tbody>${rows}</tbody></table>
<table><tr><td>Subtotal</td><td class="r">${money(sale.subtotal)}</td></tr>${n(sale.discount) ? `<tr><td>Discount</td><td class="r">−${money(sale.discount)}</td></tr>` : ""}<tr><td>Tax</td><td class="r">${money(sale.tax)}</td></tr>
<tr class="t"><td>Total</td><td class="r">${money(sale.total)}</td></tr><tr><td>Paid by</td><td class="r">${esc(paymentMethodLabel(sale.paymentMethod))}</td></tr>${sale.paymentReference ? `<tr><td>Reference</td><td class="r">${esc(sale.paymentReference)}</td></tr>` : ""}${cash}</table>
${sale.status === "voided" ? "<p><strong>VOIDED</strong></p>" : ""}${sale.returns?.length ? `<p>Returns: ${sale.returns.map((r) => `${esc(r.returnNumber)} (${money(r.refundAmount)})`).join(", ")}</p>` : ""}
<p><small>Transaction ${esc(sale.id)}</small></p></body></html>`;
}

export function downloadReceipt(receipt: ReceiptData): void {
  const blob = new Blob([receiptHtml(receipt)], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `receipt-${receipt.receiptNumber}.html`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ReceiptView({ receipt }: { receipt: ReceiptData }) {
  const { facility, sale } = receipt;
  const money = (value: number | string | null) => formatMoney(n(value), sale.currency);
  return (
    <article className="mv-receipt" aria-label={`Receipt ${receipt.receiptNumber}`}>
      <header>
        <strong className="mv-receipt__shop">{facility.name}</strong>
        {facility.address ? <div>{facility.address}</div> : null}
        {facility.phone || facility.email ? <div>{[facility.phone, facility.email].filter(Boolean).join(" · ")}</div> : null}
        {facility.licence ? <div>Licence {facility.licence}</div> : null}
      </header>
      <p><strong>Receipt {receipt.receiptNumber}</strong>{receipt.receiptNumber !== sale.saleNumber ? ` · Sale ${sale.saleNumber}` : ""}</p>
      <p className="mv-muted">{formatDateTime(sale.createdAt)} · {sale.locationName} · Served by {sale.cashierName}</p>
      {sale.givenName ? <p>Customer: {sale.givenName} {sale.familyName}</p> : null}
      <table className="mv-receipt__lines">
        <thead><tr><th scope="col">Item</th><th scope="col">Qty</th><th scope="col">Price</th><th scope="col">Disc.</th><th scope="col">Total</th></tr></thead>
        <tbody>
          {sale.lines.map((line) => (
            <tr key={line.id}>
              <td>{line.description}{line.allocations?.length ? <div className="mv-muted">Batch {line.allocations.map((allocation) => allocation.lotNumber ?? "untracked").join(", ")}</div> : null}</td>
              <td>{line.quantity}</td>
              <td>{money(line.unitPrice)}</td>
              <td>{line.discount ? money(line.discount) : ""}</td>
              <td>{money(line.lineTotal)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="mv-receipt__totals">
        <div><dt>Subtotal</dt><dd>{money(sale.subtotal)}</dd></div>
        {n(sale.discount) ? <div><dt>Discount</dt><dd>−{money(sale.discount)}</dd></div> : null}
        <div><dt>Tax</dt><dd>{money(sale.tax)}</dd></div>
        <div className="mv-receipt__total"><dt>Total</dt><dd>{money(sale.total)}</dd></div>
        <div><dt>Paid by</dt><dd>{paymentMethodLabel(sale.paymentMethod)}</dd></div>
        {sale.paymentReference ? <div><dt>Reference</dt><dd>{sale.paymentReference}</dd></div> : null}
        {sale.paymentMethod === "cash" && sale.amountTendered !== null ? (
          <>
            <div><dt>Amount received</dt><dd>{money(sale.amountTendered)}</dd></div>
            <div><dt>Change</dt><dd>{money(sale.changeGiven)}</dd></div>
          </>
        ) : null}
      </dl>
      {sale.status === "voided" ? <p><strong>Voided</strong></p> : null}
      {sale.returns?.length ? <p className="mv-muted">Returns: {sale.returns.map((entry) => `${entry.returnNumber} (${money(entry.refundAmount)})`).join(", ")}</p> : null}
      <p className="mv-muted mv-small">Transaction {sale.id}</p>
    </article>
  );
}

export function PosReceiptDialog({ saleId, onClose }: { saleId: string; onClose: () => void }) {
  const receipt = useQuery<{ receipt: ReceiptData }>(`/pharmacy/sales/${saleId}/receipt`);
  return (
    <Dialog open onClose={onClose} title="Receipt" className="mv-receipt-dialog">
      {receipt.loading && !receipt.data ? <LoadingState label="Preparing receipt" rows={3} /> : receipt.error ? (
        <ErrorState message={receipt.error} onRetry={receipt.reload} />
      ) : receipt.data ? (
        <>
          <ReceiptView receipt={receipt.data.receipt} />
          <div className="mv-row mv-receipt__actions">
            <Button onClick={() => window.print()}>Print receipt</Button>
            <Button variant="secondary" onClick={() => downloadReceipt(receipt.data!.receipt)}>Download</Button>
            <Button variant="ghost" onClick={onClose}>New sale</Button>
          </div>
        </>
      ) : null}
    </Dialog>
  );
}
