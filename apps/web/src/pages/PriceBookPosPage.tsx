import { useMemo, useState } from "react";
import { PRICE_BOOK_PAYMENT_METHODS, priceBookSaleTotals, type PriceBookPaymentMethod } from "@medveris/domain";
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, LoadingState, Notice, PageHeader, Select, Table } from "@medveris/ui";
import { api } from "../lib/api";
import { formatDateTime, formatMoney } from "../lib/format";
import { useAction } from "../lib/useAction";
import { useQuery } from "../lib/useQuery";
import { PatientSearchSelect } from "../components/Pickers";

interface PosItem {
  id: string;
  sku: string;
  name: string;
  genericName: string | null;
  brandName: string | null;
  category: string;
  strength: string | null;
  dosageForm: string | null;
  specification: string | null;
  dispensingUnit: string | null;
  packSize: string | null;
  sellingPrice: number;
  currency: string;
  taxRate: number;
  trackStock: boolean;
  availableStock: number | null;
  lowStock: boolean;
}

interface CartLine {
  item: PosItem;
  quantity: number;
}

interface CompletedSale {
  id: string;
  receiptNumber: string;
  subtotal: number;
  tax: number;
  discount: number;
  total: number;
  amountPaid: number;
  balanceDue: number;
  currency: string;
  paymentMethod: string;
  lines: number;
  createdAt?: string;
}

const PAYMENT_LABELS: Record<PriceBookPaymentMethod, string> = {
  cash: "Cash",
  "mobile-money": "Mobile money",
  "bank-transfer": "Bank transfer",
  card: "Card",
  credit: "Outstanding balance (authorised)",
};

/**
 * Point of sale over the facility price book.
 *
 * Only items with an approved facility selling price, a saleable unit and a complete description
 * are returned by the server. A service item is billed without touching stock; a stock-controlled
 * item is deducted once, inside the sale transaction.
 */
export function PriceBookPosPage() {
  const [patientId, setPatientId] = useState("");
  const [linked, setLinked] = useState(false);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [cart, setCart] = useState<CartLine[]>([]);
  const [discount, setDiscount] = useState("0");
  const [paymentMethod, setPaymentMethod] = useState<PriceBookPaymentMethod>("cash");
  const [paymentReference, setPaymentReference] = useState("");
  const [amountPaid, setAmountPaid] = useState("");
  const [receipt, setReceipt] = useState<CompletedSale | null>(null);
  const action = useAction();

  const categories = useQuery<{ categories: Array<{ name: string }> }>("/price-book/categories");
  const items = useQuery<{ items: PosItem[]; excluded: number }>(
    `/price-book/pos/items?${new URLSearchParams({ ...(search.trim() ? { q: search.trim() } : {}), ...(category ? { category } : {}) }).toString()}`,
  );

  const totals = useMemo(() => {
    try {
      return priceBookSaleTotals(
        cart.map((line) => ({ unitPrice: line.item.sellingPrice, quantity: line.quantity, taxRate: line.item.taxRate })),
        Number(discount || 0),
      );
    } catch {
      return { subtotal: 0, tax: 0, discount: 0, total: 0 };
    }
  }, [cart, discount]);

  const currency = cart[0]?.item.currency ?? "UGX";
  const canSell = cart.length > 0 && action.busy === null;

  function add(item: PosItem) {
    setCart((previous) => {
      const existing = previous.find((line) => line.item.id === item.id);
      if (existing) {
        return previous.map((line) => line.item.id === item.id ? { ...line, quantity: line.quantity + 1 } : line);
      }
      return [...previous, { item, quantity: 1 }];
    });
  }

  function setQuantity(id: string, quantity: number) {
    setCart((previous) => previous
      .map((line) => line.item.id === id ? { ...line, quantity } : line)
      .filter((line) => line.quantity > 0));
  }

  function reset() {
    setCart([]);
    setDiscount("0");
    setAmountPaid("");
    setPaymentReference("");
    setPaymentMethod("cash");
    setPatientId("");
    setLinked(false);
  }

  async function completeSale() {
    const paid = amountPaid === "" ? undefined : Number(amountPaid);
    await action.run("sale", async () => {
      const result = await api<{ sale: CompletedSale }>("/price-book/sales", {
        method: "POST",
        body: {
          patientId: patientId || null,
          lines: cart.map((line) => ({ itemId: line.item.id, quantity: line.quantity })),
          discount: Number(discount || 0),
          paymentMethod,
          paymentReference: paymentReference.trim() || null,
          ...(paid !== undefined ? { amountPaid: paid } : {}),
        },
      });
      setReceipt({ ...result.sale, createdAt: new Date().toISOString() });
      reset();
      return `Receipt ${result.sale.receiptNumber} issued.`;
    });
  }

  if (receipt) {
    return (
      <div className="mv-stack">
        <PageHeader eyebrow="Billing" title="Receipt" description="The sale is complete and stock has been updated where the item is stock-controlled." />
        <Card
          title={`Receipt ${receipt.receiptNumber}`}
          description={formatDateTime(receipt.createdAt ?? null)}
          actions={<Button size="sm" variant="ghost" onClick={() => window.print()}>Print</Button>}
        >
          <div className="mv-small mv-muted">{receipt.lines} line(s) billed</div>
          <div className="mv-stack" style={{ marginTop: 12 }}>
            <div className="mv-spread"><span>Subtotal</span><span>{formatMoney(receipt.subtotal, receipt.currency)}</span></div>
            <div className="mv-spread"><span>Tax</span><span>{formatMoney(receipt.tax, receipt.currency)}</span></div>
            <div className="mv-spread"><span>Discount</span><span>−{formatMoney(receipt.discount, receipt.currency)}</span></div>
            <div className="mv-spread"><strong>Total</strong><strong>{formatMoney(receipt.total, receipt.currency)}</strong></div>
            <div className="mv-spread"><span>Paid</span><span>{formatMoney(receipt.amountPaid, receipt.currency)}</span></div>
            {receipt.balanceDue > 0 ? <div className="mv-spread"><span>Balance due</span><span>{formatMoney(receipt.balanceDue, receipt.currency)}</span></div> : null}
            <div className="mv-small mv-muted">Payment: {PAYMENT_LABELS[receipt.paymentMethod as PriceBookPaymentMethod] ?? receipt.paymentMethod}</div>
          </div>
        </Card>
        <div><Button onClick={() => setReceipt(null)}>New sale</Button></div>
      </div>
    );
  }

  return (
    <div className="mv-stack">
      <PageHeader
        eyebrow="Billing"
        title="Price book till"
        description="Search approved products and services, add them to a sale and take payment. Only this facility's approved selling prices are charged."
      />
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}

      <Card title="Patient" description="Link the sale to a patient when the transaction is patient-related.">
        <label className="mv-check">
          <input type="checkbox" checked={linked} onChange={(event) => { setLinked(event.target.checked); if (!event.target.checked) setPatientId(""); }} />
          <span>This sale is for a patient</span>
        </label>
        {linked ? <PatientSearchSelect value={patientId} onChange={setPatientId} required={false} /> : null}
      </Card>

      <Card
        title="Products and services"
        actions={
          <div className="mv-row">
            <Input aria-label="Search products and services" placeholder="Name, SKU or brand" value={search} onChange={(event) => setSearch(event.target.value)} />
            <Select aria-label="Filter by category" value={category} onChange={(event) => setCategory(event.target.value)}>
              <option value="">All categories</option>
              {(categories.data?.categories ?? []).map((row) => <option key={row.name} value={row.name}>{row.name}</option>)}
            </Select>
          </div>
        }
      >
        {items.loading && !items.data ? <LoadingState /> : items.error ? <ErrorState message={items.error} onRetry={items.reload} /> : !items.data?.items.length ? (
          <EmptyState title="Nothing sellable matches" description="Only active items with an approved price and a saleable unit appear here." />
        ) : (
          <Table head={["Item", "Strength / specification", "Unit", "Stock", "Price", ""]} caption="Sellable items">
            {items.data.items.map((item) => (
              <tr key={item.id}>
                <td>
                  <strong>{item.name}</strong>
                  <div className="mv-small mv-muted mv-id">{item.sku} · {item.category}</div>
                  {item.genericName && item.genericName !== item.name ? <div className="mv-small mv-muted">{item.genericName}</div> : null}
                </td>
                <td className="mv-small">{[item.strength, item.dosageForm, item.specification].filter(Boolean).join(" · ") || "—"}</td>
                <td className="mv-small">{item.dispensingUnit}</td>
                <td className="mv-small">
                  {item.trackStock ? (
                    <><Badge tone={item.lowStock ? "warning" : "neutral"}>{item.availableStock ?? 0}</Badge>{item.lowStock ? <div className="mv-small mv-muted">low</div> : null}</>
                  ) : <span className="mv-muted">service</span>}
                </td>
                <td className="mv-money">{formatMoney(item.sellingPrice, item.currency)}{item.taxRate > 0 ? <div className="mv-small mv-muted">+{item.taxRate}% tax</div> : null}</td>
                <td><Button size="sm" onClick={() => add(item)}>Add</Button></td>
              </tr>
            ))}
          </Table>
        )}
        {items.data?.excluded ? <div className="mv-small mv-muted">{items.data.excluded} item(s) are hidden because their description, unit or price is incomplete.</div> : null}
      </Card>

      <Card title="Sale" description={`${cart.length} line(s)`}>
        {!cart.length ? <EmptyState title="Nothing added yet" description="Add a product or service above." /> : (
          <Table head={["Item", "Unit price", "Qty", "Line total", ""]} caption="Sale lines">
            {cart.map((line) => {
              const lineTotal = priceBookSaleTotals([{ unitPrice: line.item.sellingPrice, quantity: line.quantity, taxRate: line.item.taxRate }]).total;
              return (
                <tr key={line.item.id}>
                  <td><strong>{line.item.name}</strong><div className="mv-small mv-muted">{line.item.dispensingUnit}</div></td>
                  <td className="mv-money">{formatMoney(line.item.sellingPrice, line.item.currency)}</td>
                  <td>
                    <Input
                      aria-label={`Quantity for ${line.item.name}`}
                      type="number"
                      min={1}
                      step={1}
                      value={String(line.quantity)}
                      onChange={(event) => setQuantity(line.item.id, Number(event.target.value))}
                    />
                  </td>
                  <td className="mv-money">{formatMoney(lineTotal, line.item.currency)}</td>
                  <td><Button size="sm" variant="ghost" onClick={() => setQuantity(line.item.id, 0)}>Remove</Button></td>
                </tr>
              );
            })}
          </Table>
        )}

        {cart.length ? (
          <div className="mv-stack" style={{ marginTop: 14 }}>
            <div className="mv-form-grid">
              <Field label="Discount" htmlFor="pos-discount" hint="Finance or facility administration only">
                <Input id="pos-discount" type="number" min={0} step="0.01" value={discount} onChange={(event) => setDiscount(event.target.value)} />
              </Field>
              <Field label="Payment method" htmlFor="pos-method">
                <Select id="pos-method" value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as PriceBookPaymentMethod)}>
                  {PRICE_BOOK_PAYMENT_METHODS.map((method) => <option key={method} value={method}>{PAYMENT_LABELS[method]}</option>)}
                </Select>
              </Field>
              <Field label="Payment reference" htmlFor="pos-reference" hint="Required for mobile money, transfer and card">
                <Input id="pos-reference" value={paymentReference} onChange={(event) => setPaymentReference(event.target.value)} placeholder="Transaction reference" />
              </Field>
              <Field label="Amount paid" htmlFor="pos-paid" hint={`Leave blank to pay the total of ${formatMoney(totals.total, currency)}`}>
                <Input id="pos-paid" type="number" min={0} step="0.01" value={amountPaid} onChange={(event) => setAmountPaid(event.target.value)} />
              </Field>
            </div>
            <div className="mv-stack">
              <div className="mv-spread"><span>Subtotal</span><span>{formatMoney(totals.subtotal, currency)}</span></div>
              <div className="mv-spread"><span>Tax</span><span>{formatMoney(totals.tax, currency)}</span></div>
              <div className="mv-spread"><span>Discount</span><span>−{formatMoney(totals.discount, currency)}</span></div>
              <div className="mv-spread"><strong>Total</strong><strong>{formatMoney(totals.total, currency)}</strong></div>
            </div>
            <div className="mv-row">
              <Button onClick={() => void completeSale()} disabled={!canSell}>{action.busy === "sale" ? "Completing…" : "Complete sale and issue receipt"}</Button>
              <Button variant="ghost" onClick={reset} disabled={action.busy !== null}>Clear</Button>
            </div>
            <div className="mv-small mv-muted">
              Stock-controlled items are deducted once, inside the sale. Service items never move stock. A completed sale cannot be edited; voiding it restores stock through an audited movement.
            </div>
          </div>
        ) : null}
      </Card>
    </div>
  );
}
