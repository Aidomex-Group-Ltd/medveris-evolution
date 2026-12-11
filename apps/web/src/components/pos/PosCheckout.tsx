import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, LoadingState, Notice, Select } from "@medveris/ui";
import { api, ApiError, errorMessage } from "../../lib/api";
import { formatDate, formatMoney } from "../../lib/format";
import { useQuery } from "../../lib/useQuery";
import { patientDisplayId } from "../PatientIdentifier";
import { ALLERGY_CONFLICT_MESSAGE, allergyConflictsOf, type AllergyConflict } from "../AllergyConflictPanel";
import {
  PAYMENT_METHODS,
  LINE_ISSUE_TEXT,
  cartReducer,
  cartTotals,
  changeDue,
  checkoutBlockers,
  exactCodeMatch,
  lineIssues,
  lineTotals,
  loadDraft,
  newDraft,
  priceListKeyOf,
  priceListParams,
  saveDraft,
  unitPriceOf,
  type CartLine,
  type PosDraft,
  type PosProduct,
} from "./posCart";
import { PosReceiptDialog } from "./PosReceipt";

interface Location { id: string; name: string; locationType: string; status: string }
interface PriceListOption { basis: "item" | "global" | "list"; id: string | null; name: string; description: string; effectiveFrom: string | null; effectiveTo: string | null }
interface PatientRow { id: string; publicId: string; patientNumber?: string | null; givenName: string; familyName: string; dateOfBirth: string | null; sex: string; localMrn: string | null }
interface Prescription { id: string; reference: string; issuedOn: string; expiresOn: string | null; givenName: string; familyName: string; items: Array<{ itemId: string }> | null }
interface Lot { id: string; lotNumber: string; expiresOn: string | null; available: number }

type SaleState = "building" | "ready" | "submitting" | "unconfirmed" | "completed";

const SALE_STATE_TEXT: Record<SaleState, { label: string; tone: "neutral" | "info" | "success" | "warning" }> = {
  building: { label: "Building sale", tone: "neutral" },
  ready: { label: "Ready to complete", tone: "info" },
  submitting: { label: "Recording sale…", tone: "info" },
  unconfirmed: { label: "Not confirmed: retry", tone: "warning" },
  completed: { label: "Sale completed", tone: "success" },
};

const FREQUENT_KEY = "medveris.pos.frequent.v1";

function storage(): Storage | undefined {
  return typeof window === "undefined" ? undefined : window.sessionStorage;
}

function frequentIds(tenantId: string): string[] {
  try {
    const counts = JSON.parse(window.localStorage.getItem(`${FREQUENT_KEY}:${tenantId}`) ?? "{}") as Record<string, number>;
    return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([id]) => id);
  } catch {
    return [];
  }
}

function countFrequent(tenantId: string, ids: string[]): void {
  try {
    const key = `${FREQUENT_KEY}:${tenantId}`;
    const counts = JSON.parse(window.localStorage.getItem(key) ?? "{}") as Record<string, number>;
    for (const id of ids) counts[id] = (counts[id] ?? 0) + 1;
    window.localStorage.setItem(key, JSON.stringify(counts));
  } catch {
    // Quick-add is a convenience; losing it changes nothing else.
  }
}

/** A failure after which the server may or may not have recorded the sale: retry with the same key. */
function outcomeUnknown(error: unknown): boolean {
  return !(error instanceof ApiError) || error.status >= 500 || error.status === 408;
}

function parseAmount(value: string): number | null {
  if (value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export interface PosCheckoutProps {
  tenantId: string;
  shopName: string;
  operatorName: string;
  isDrugshop: boolean;
  canManagePrices: boolean;
}

export function PosCheckout({ tenantId, shopName, operatorName, isDrugshop, canManagePrices }: PosCheckoutProps) {
  const initial = useMemo(() => loadDraft(storage(), tenantId), [tenantId]);
  const [draft, setDraft] = useState<PosDraft>(initial);
  const [cart, dispatch] = useReducer(cartReducer, initial.cart);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [patientQuery, setPatientQuery] = useState("");
  const [patientId, setPatientId] = useState("");
  const [prescriptionId, setPrescriptionId] = useState("");
  const [cashText, setCashText] = useState("");
  const [paymentConfirmed, setPaymentConfirmed] = useState(false);
  const [saleState, setSaleState] = useState<SaleState>(initial.pending ? "unconfirmed" : "building");
  const [error, setError] = useState<string | null>(initial.pending ? "The last sale was sent but no answer arrived. Complete it again: it will not be recorded twice." : null);
  const [allergyConflicts, setAllergyConflicts] = useState<AllergyConflict[] | null>(null);
  const [completed, setCompleted] = useState<{ id: string; saleNumber: string } | null>(null);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  // The counters a sale accepts for this operator, not the Stock page's "my locations" view.
  const locations = useQuery<{ counters: Location[] }>("/pharmacy/pos/counters");
  const priceLists = useQuery<{ priceLists: PriceListOption[]; canOverridePrice: boolean }>("/pharmacy/pos/price-lists");
  const counters = locations.data?.counters ?? [];
  const lists = priceLists.data?.priceLists ?? [];
  const canOverride = canManagePrices && (priceLists.data?.canOverridePrice ?? false);

  // Keep the draft (and its idempotency key) across reloads until the sale completes or is cleared.
  useEffect(() => { saveDraft(storage(), tenantId, { ...draft, cart }); }, [draft, cart, tenantId]);
  // Default to the only counter, and to the shop's own retail price.
  useEffect(() => {
    if (!draft.locationId && counters.length === 1) setDraft((current) => ({ ...current, locationId: counters[0]!.id }));
  }, [counters, draft.locationId]);
  useEffect(() => {
    if (!draft.priceListKey && lists.length) setDraft((current) => ({ ...current, priceListKey: priceListKeyOf(lists[0]!) }));
  }, [lists, draft.priceListKey]);

  const priceParams = draft.priceListKey ? priceListParams(draft.priceListKey) : null;
  const catalogPath = draft.locationId && priceParams
    ? `/pharmacy/pos/catalog?${new URLSearchParams({
      locationId: draft.locationId,
      priceBasis: priceParams.priceBasis,
      ...(priceParams.priceListId ? { priceListId: priceParams.priceListId } : {}),
    }).toString()}`
    : null;
  const catalog = useQuery<{ items: PosProduct[]; categories: string[] }>(catalogPath);
  const products = catalog.data?.items ?? [];
  const inCategory = category ? products.filter((product) => product.category === category) : [];

  // A new counter or price list re-prices the cart from the server's answer; stock is re-read too.
  const lastCatalog = useRef<PosProduct[] | null>(null);
  useEffect(() => {
    if (!catalog.data || catalog.data.items === lastCatalog.current) return;
    lastCatalog.current = catalog.data.items;
    if (cart.length) dispatch({ type: "reprice", products: catalog.data.items });
    // Only the catalogue answer drives a reprice.
  }, [catalog.data]);

  const patients = useQuery<{ patients: PatientRow[] }>(patientQuery.trim().length >= 2 ? `/pharmacy/pos/patients?q=${encodeURIComponent(patientQuery.trim())}` : null);
  const needsPrescription = !isDrugshop && cart.some((line) => line.product.prescriptionOnly);
  const prescriptions = useQuery<{ prescriptions: Prescription[] }>(
    needsPrescription && patientId ? `/pharmacy/prescriptions?status=issued&patientId=${patientId}` : null,
  );

  const matches = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return [];
    return (category ? inCategory : products).filter((product) => [product.name, product.genericName, product.brandName, product.itemCode, product.barcode]
      .some((value) => value?.toLowerCase().includes(term))).slice(0, 12);
  }, [products, inCategory, category, query]);
  const quickAdd = useMemo(() => {
    const ids = frequentIds(tenantId);
    return ids.map((id) => products.find((product) => product.id === id)).filter((product): product is PosProduct => Boolean(product));
  }, [products, tenantId, completed]);

  const totals = cartTotals(cart, draft.saleDiscount);
  const cashReceived = parseAmount(cashText);
  const method = PAYMENT_METHODS.find((entry) => entry.value === draft.paymentMethod) ?? PAYMENT_METHODS[0];
  const blockers = checkoutBlockers({
    locationId: draft.locationId,
    priceListKey: draft.priceListKey,
    cart,
    saleDiscount: draft.saleDiscount,
    paymentMethod: draft.paymentMethod,
    paymentReference: draft.paymentReference,
    paymentConfirmed,
    amountTendered: cashReceived,
    needsPrescription,
    prescriptionId,
    isDrugshop,
  });
  const busy = saleState === "submitting";
  const displayState: SaleState = busy || saleState === "unconfirmed" || saleState === "completed"
    ? saleState
    : blockers.length ? "building" : "ready";
  const counterName = counters.find((counter) => counter.id === draft.locationId)?.name ?? "No counter";
  const currency = cart[0]?.product.currency ?? products[0]?.currency ?? "UGX";

  const add = useCallback((product: PosProduct) => {
    if (completed) { setCompleted(null); setReceiptOpen(false); }
    if (saleState === "completed") setSaleState("building");
    dispatch({ type: "add", product });
    setQuery("");
    searchRef.current?.focus();
  }, [completed, saleState]);

  function onSearchKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    // A barcode scanner types the code and presses Enter: an exact code adds the product at once.
    const exact = exactCodeMatch(products, query);
    if (exact) return add(exact);
    if (matches.length === 1) add(matches[0]!);
  }

  // Keyboard: "/" or F2 jumps to search, Ctrl+Enter completes the sale when it is ready.
  useEffect(() => {
    function onKey(event: globalThis.KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const typing = target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
      if (event.key === "F2" || (event.key === "/" && !typing)) {
        event.preventDefault();
        searchRef.current?.focus();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function clearSale() {
    dispatch({ type: "clear" });
    setDraft((current) => ({ ...newDraft(), locationId: current.locationId, priceListKey: current.priceListKey }));
    setCashText("");
    setPaymentConfirmed(false);
    setPrescriptionId("");
    setPatientId("");
    setPatientQuery("");
    setError(null);
    setAllergyConflicts(null);
    setSaleState("building");
  }

  async function complete(event?: FormEvent) {
    event?.preventDefault();
    if (blockers.length || busy || !priceParams) return;
    setError(null);
    setAllergyConflicts(null);
    setSaleState("submitting");
    const pendingDraft = { ...draft, cart, pending: true };
    setDraft(pendingDraft);
    saveDraft(storage(), tenantId, pendingDraft);
    try {
      const result = await api<{ sale: { id: string; saleNumber: string } }>("/pharmacy/sales", {
        method: "POST",
        headers: { "idempotency-key": draft.key },
        body: {
          locationId: draft.locationId,
          patientId: patientId || undefined,
          prescriptionId: prescriptionId || undefined,
          currency,
          discount: draft.saleDiscount,
          ...priceParams,
          paymentMethod: draft.paymentMethod,
          paymentReference: method.electronic ? draft.paymentReference.trim() : undefined,
          paymentConfirmed: method.electronic ? paymentConfirmed : undefined,
          amountTendered: method.electronic ? undefined : cashReceived ?? undefined,
          lines: cart.map((line) => ({
            itemId: line.product.id,
            quantity: line.quantity,
            discount: line.discount,
            ...(line.overridePrice !== null ? { unitPrice: line.overridePrice, priceOverrideReason: line.overrideReason.trim() } : {}),
          })),
        },
      });
      countFrequent(tenantId, cart.map((line) => line.product.id));
      setCompleted({ id: result.sale.id, saleNumber: result.sale.saleNumber });
      setReceiptOpen(true);
      dispatch({ type: "clear" });
      setDraft((current) => ({ ...newDraft(), locationId: current.locationId, priceListKey: current.priceListKey }));
      setCashText("");
      setPaymentConfirmed(false);
      setPrescriptionId("");
      setSaleState("completed");
      catalog.reload();
    } catch (cause) {
      const conflicts = allergyConflictsOf(cause);
      if (conflicts) setAllergyConflicts(conflicts);
      if (outcomeUnknown(cause)) {
        // The sale may have been recorded: keep the same key so a retry replays it, never sells twice.
        setSaleState("unconfirmed");
        setError(`${errorMessage(cause)} The sale was not confirmed. Check the connection and press Complete again: it will not be recorded twice.`);
      } else {
        setDraft((current) => ({ ...current, pending: false }));
        setSaleState("building");
        setError(conflicts ? ALLERGY_CONFLICT_MESSAGE : errorMessage(cause));
      }
    }
  }

  if (locations.loading && !locations.data) return <LoadingState label="Loading counters" />;
  if (locations.error) return <ErrorState message={locations.error} onRetry={locations.reload} />;
  if (!counters.length) return <EmptyState title="No counter yet" description="No active stock location is available to you. Create one for your counter in Stock (or ask a manager to), receive products into it, then come back to sell." />;

  const state = SALE_STATE_TEXT[displayState];

  return (
    <form className="mv-pos" onSubmit={complete} aria-label="Point of sale checkout">
      <header className="mv-pos__header" aria-label="Sale status">
        <div><span className="mv-pos__label">Shop</span><strong>{shopName}</strong></div>
        <div><span className="mv-pos__label">Counter</span><strong>{counterName}</strong></div>
        <div><span className="mv-pos__label">Operator</span><strong>{operatorName}</strong></div>
        <div><span className="mv-pos__label">Session</span><Badge tone="success">Open</Badge></div>
        <div><span className="mv-pos__label">Transaction</span><span aria-live="polite"><Badge tone={state.tone}>{state.label}</Badge></span></div>
      </header>

      {error ? <Notice tone={saleState === "unconfirmed" ? "warning" : "danger"} title={saleState === "unconfirmed" ? "Sale not confirmed" : "Sale not completed"}>{error}</Notice> : null}
      {allergyConflicts ? (
        // Only a prescriber can accept an allergy risk, on a prescription; the counter cannot override it.
        <Notice tone="danger" title="Recorded allergy">
          <ul>{allergyConflicts.map((conflict) => <li key={`${conflict.allergy}-${conflict.reason}`}><strong>{conflict.allergy}</strong>: {conflict.reason}</li>)}</ul>
        </Notice>
      ) : null}
      {completed ? (
        <Notice tone="success" title={`Sale ${completed.saleNumber} completed`}>
          Stock was deducted from the earliest-expiring batches and the payment was recorded.
        </Notice>
      ) : null}

      <div className="mv-pos__config">
        <Field label="Counter" htmlFor="pos-counter">
          <Select id="pos-counter" value={draft.locationId} disabled={busy}
            onChange={(event) => setDraft((current) => ({ ...current, locationId: event.target.value }))}>
            <option value="">Choose the counter</option>
            {counters.map((counter) => <option key={counter.id} value={counter.id}>{counter.name}</option>)}
          </Select>
        </Field>
        <Field label="Price list" htmlFor="pos-price-list" hint={lists.find((list) => priceListKeyOf(list) === draft.priceListKey)?.description}>
          {priceLists.error ? <ErrorState message={priceLists.error} onRetry={priceLists.reload} /> : (
            <Select id="pos-price-list" value={draft.priceListKey} disabled={busy}
              onChange={(event) => setDraft((current) => ({ ...current, priceListKey: event.target.value }))}>
              {!lists.length ? <option value="">Loading price lists…</option> : null}
              {lists.map((list) => (
                <option key={priceListKeyOf(list)} value={priceListKeyOf(list)}>
                  {list.name}{list.effectiveTo ? ` (until ${formatDate(list.effectiveTo)})` : ""}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Customer (optional)" htmlFor="pos-patient" hint="Name, patient ID or MRN. Ordinary retail needs no customer.">
          <Input id="pos-patient" value={patientQuery} disabled={busy} onChange={(event) => { setPatientQuery(event.target.value); setPatientId(""); }} placeholder="Search customer" />
        </Field>
      </div>
      {patientQuery.trim().length >= 2 && !patientId ? (
        <div className="mv-pos__results" role="listbox" aria-label="Customers">
          {patients.loading ? <LoadingState label="Searching customers" rows={1} /> : patients.data?.patients.length ? patients.data.patients.map((patient) => (
            <button key={patient.id} type="button" role="option" aria-selected={false} className="mv-pos__result"
              onClick={() => { setPatientId(patient.id); setPatientQuery(`${patient.givenName} ${patient.familyName}`); }}>
              <strong>{patient.givenName} {patient.familyName}</strong> <span className="mv-muted">{patientDisplayId(patient) ?? "PT ID pending"}</span>
            </button>
          )) : <p className="mv-muted">No customer found. You can sell without one.</p>}
        </div>
      ) : null}
      {needsPrescription ? (
        <Card title="Prescription" description="Prescription-only medicines need a valid, unexpired prescription for this customer.">
          {!patientId ? <Notice tone="warning">Choose the customer the prescription belongs to.</Notice> : prescriptions.loading ? <LoadingState label="Loading prescriptions" rows={1} /> : (
            <Field label="Prescription" htmlFor="pos-prescription">
              <Select id="pos-prescription" value={prescriptionId} onChange={(event) => setPrescriptionId(event.target.value)}>
                <option value="">Choose the prescription</option>
                {prescriptions.data?.prescriptions.map((prescription) => (
                  <option key={prescription.id} value={prescription.id}>{prescription.reference} · issued {formatDate(prescription.issuedOn)}{prescription.expiresOn ? ` · valid to ${formatDate(prescription.expiresOn)}` : ""}</option>
                ))}
              </Select>
            </Field>
          )}
        </Card>
      ) : null}

      <div className="mv-pos__body">
        <section className="mv-pos__products" aria-label="Products">
          <div className="mv-pos__search">
            <Field label="Find product" htmlFor="pos-search" hint="Name, generic, brand, code or scan a barcode, then Enter. Press / or F2 to come back here.">
              <Input id="pos-search" ref={searchRef} value={query} autoComplete="off" disabled={!catalogPath || busy}
                onChange={(event) => setQuery(event.target.value)} onKeyDown={onSearchKey}
                placeholder={catalogPath ? "Search or scan" : "Choose the counter and price list first"} aria-controls="pos-matches" />
            </Field>
            <Field label="Category" htmlFor="pos-category">
              <Select id="pos-category" value={category} onChange={(event) => setCategory(event.target.value)} disabled={!catalogPath}>
                <option value="">All categories</option>
                {(catalog.data?.categories ?? []).map((name) => <option key={name} value={name}>{name}</option>)}
              </Select>
            </Field>
          </div>
          {catalog.error ? <ErrorState message={catalog.error} onRetry={catalog.reload} /> : null}
          {catalog.loading && !catalog.data ? <LoadingState label="Loading products" rows={2} /> : null}
          {query.trim() ? (
            <ul id="pos-matches" className="mv-pos__results" role="listbox" aria-label="Matching products">
              {matches.length ? matches.map((product) => <ProductOption key={product.id} product={product} isDrugshop={isDrugshop} onAdd={add} />) : (
                <li className="mv-muted">No product matches “{query}” at this counter.</li>
              )}
            </ul>
          ) : category ? (
            <ul className="mv-pos__results" role="listbox" aria-label={`Products in ${category}`}>
              {!inCategory.length ? <li className="mv-muted">No products in {category} at this counter.</li> : null}
              {inCategory.slice(0, 30).map((product) => <ProductOption key={product.id} product={product} isDrugshop={isDrugshop} onAdd={add} />)}
            </ul>
          ) : null}
          {quickAdd.length ? (
            <div className="mv-pos__quick" aria-label="Quick add">
              <span className="mv-pos__label">Quick add</span>
              {quickAdd.map((product) => (
                <Button key={product.id} size="sm" variant="secondary" disabled={busy} onClick={() => add(product)}>{product.name}</Button>
              ))}
            </div>
          ) : null}

          {!cart.length ? (
            <EmptyState title="The cart is empty" description="Search or scan a product to start the sale. Nothing leaves stock until the sale is completed." />
          ) : (
            <div className="mv-table-wrap mv-table-wrap--responsive">
              <table className="mv-table mv-pos__cart">
                <caption className="mv-sr-only">Cart</caption>
                <thead>
                  <tr><th scope="col">Product</th><th scope="col">Batch / availability</th><th scope="col">Unit price</th><th scope="col">Quantity</th><th scope="col">Discount</th><th scope="col">Line total</th><th scope="col"><span className="mv-sr-only">Action</span></th></tr>
                </thead>
                <tbody>
                  {cart.map((line) => (
                    <CartRow key={line.product.id} line={line} locationId={draft.locationId} isDrugshop={isDrugshop}
                      canOverride={canOverride} busy={busy} dispatch={dispatch} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <aside className="mv-pos__side" aria-label="Totals and payment">
          <Card title="Summary">
            <dl className="mv-pos__totals">
              <div><dt>Items</dt><dd>{totals.itemCount}</dd></div>
              <div><dt>Subtotal</dt><dd>{formatMoney(totals.subtotal, currency)}</dd></div>
              {totals.lineDiscounts > 0 ? <div><dt>Line discounts (included)</dt><dd>−{formatMoney(totals.lineDiscounts, currency)}</dd></div> : null}
              <div><dt>Tax</dt><dd>{formatMoney(totals.tax, currency)}</dd></div>
              {canOverride ? (
                <div>
                  <dt><label htmlFor="pos-sale-discount">Sale discount</label></dt>
                  <dd><Input id="pos-sale-discount" type="number" min="0" step="any" inputMode="decimal" value={draft.saleDiscount || ""} disabled={busy}
                    onChange={(event) => setDraft((current) => ({ ...current, saleDiscount: Math.max(0, Number(event.target.value) || 0) }))} /></dd>
                </div>
              ) : totals.saleDiscount > 0 ? <div><dt>Sale discount</dt><dd>−{formatMoney(totals.saleDiscount, currency)}</dd></div> : null}
              <div className="mv-pos__total"><dt>Total payable</dt><dd>{formatMoney(totals.total, currency)}</dd></div>
            </dl>
          </Card>
          <Card title="Payment">
            <fieldset className="mv-pos__methods" disabled={busy}>
              <legend className="mv-sr-only">Payment method</legend>
              {PAYMENT_METHODS.map((entry) => (
                <label key={entry.value} className={`mv-pos__method${draft.paymentMethod === entry.value ? " is-active" : ""}`}>
                  <input type="radio" name="pos-method" value={entry.value} checked={draft.paymentMethod === entry.value}
                    onChange={() => { setDraft((current) => ({ ...current, paymentMethod: entry.value })); setPaymentConfirmed(false); }} />
                  {entry.label}
                </label>
              ))}
            </fieldset>
            {method.electronic ? (
              <>
                <Field label={`${method.label} transaction reference`} htmlFor="pos-reference">
                  <Input id="pos-reference" value={draft.paymentReference} autoComplete="off" disabled={busy}
                    onChange={(event) => { setDraft((current) => ({ ...current, paymentReference: event.target.value })); setPaymentConfirmed(false); }} />
                </Field>
                <label className="mv-pos__confirm">
                  <input type="checkbox" checked={paymentConfirmed} disabled={busy || !draft.paymentReference.trim()} onChange={(event) => setPaymentConfirmed(event.target.checked)} />
                  I have seen the {method.label} confirmation for {formatMoney(totals.total, currency)} with this reference.
                </label>
                <p className="mv-muted">Payment status: {paymentConfirmed ? "confirmed by you" : "waiting for confirmation"}</p>
              </>
            ) : (
              <>
                <Field label="Cash received" htmlFor="pos-cash">
                  <Input id="pos-cash" type="number" min="0" step="any" inputMode="decimal" value={cashText} disabled={busy} onChange={(event) => setCashText(event.target.value)} />
                </Field>
                <div className="mv-row">
                  <Button size="sm" variant="ghost" disabled={busy || !totals.total} onClick={() => setCashText(String(totals.total))}>Exact amount</Button>
                  {[1000, 5000, 10000, 20000, 50000].filter((note) => note > totals.total).slice(0, 2).map((note) => (
                    <Button key={note} size="sm" variant="ghost" disabled={busy} onClick={() => setCashText(String(note))}>{formatMoney(note, currency)}</Button>
                  ))}
                </div>
                <p className="mv-pos__change" aria-live="polite">
                  Change: <strong>{changeDue(totals.total, cashReceived) === null ? "—" : formatMoney(changeDue(totals.total, cashReceived)!, currency)}</strong>
                </p>
              </>
            )}
          </Card>
          {blockers.length && cart.length ? (
            <div className="mv-pos__blockers" role="status" aria-live="polite">
              <strong>Before completing:</strong>
              <ul>{blockers.slice(0, 6).map((blocker) => <li key={blocker}>{blocker}</li>)}</ul>
            </div>
          ) : null}
          <Button type="submit" busy={busy} disabled={Boolean(blockers.length) || busy} className="mv-pos__complete">
            {saleState === "unconfirmed" ? "Retry: Complete Sale & Issue Receipt" : "Complete Sale & Issue Receipt"}
          </Button>
          <Button variant="ghost" disabled={busy || (!cart.length && !error)} onClick={clearSale}>Clear sale</Button>
          {completed ? <Button variant="secondary" onClick={() => setReceiptOpen(true)}>Show receipt {completed.saleNumber}</Button> : null}
        </aside>
      </div>
      {completed && receiptOpen ? <PosReceiptDialog saleId={completed.id} onClose={() => { setReceiptOpen(false); searchRef.current?.focus(); }} /> : null}
    </form>
  );
}

function ProductOption({ product, isDrugshop, onAdd }: { product: PosProduct; isDrugshop: boolean; onAdd: (product: PosProduct) => void }) {
  const blocked = isDrugshop && product.prescriptionOnly;
  return (
    <li>
      <button type="button" role="option" aria-selected={false} className="mv-pos__result" disabled={blocked} onClick={() => onAdd(product)}>
        <span className="mv-pos__result-name">
          <strong>{product.name}</strong>
          <span className="mv-muted">{[product.genericName, product.brandName, product.strength, product.form].filter(Boolean).join(" · ")}</span>
        </span>
        <span>{product.availableQuantity > 0 ? `${product.availableQuantity} ${product.baseUnit} in stock` : <Badge tone="danger">Out of stock</Badge>}</span>
        <span>{product.price === null ? <Badge tone="warning">No price</Badge> : formatMoney(product.price, product.currency)}</span>
        {product.prescriptionOnly ? <Badge tone={blocked ? "danger" : "warning"}>{blocked ? "Rx only: not sellable here" : "Prescription only"}</Badge> : null}
      </button>
    </li>
  );
}

function CartRow({ line, locationId, isDrugshop, canOverride, busy, dispatch }: {
  line: CartLine; locationId: string; isDrugshop: boolean; canOverride: boolean; busy: boolean;
  dispatch: (action: Parameters<typeof cartReducer>[1]) => void;
}) {
  const [editingPrice, setEditingPrice] = useState(line.overridePrice !== null);
  const lots = useQuery<{ lots: Lot[] }>(line.product.lotTracked && locationId ? `/pharmacy/pos/items/${line.product.id}/lots?locationId=${locationId}` : null);
  const issues = lineIssues(line, isDrugshop);
  const price = unitPriceOf(line);
  const totals = lineTotals(line);
  const firstLot = lots.data?.lots[0];
  const id = line.product.id;
  return (
    <tr className={issues.length ? "mv-pos__row--issue" : undefined}>
      <td data-label="Product">
        <strong>{line.product.name}</strong>
        <div className="mv-muted">{[line.product.strength, line.product.form, line.product.itemCode].filter(Boolean).join(" · ")}</div>
        {line.product.prescriptionOnly ? <Badge tone={isDrugshop ? "danger" : "warning"}>Prescription only</Badge> : null}
        {issues.map((issue) => <div key={issue} className="mv-pos__issue" role="alert">{LINE_ISSUE_TEXT[issue]}</div>)}
      </td>
      <td data-label="Batch / availability">
        <div>{line.product.availableQuantity} {line.product.baseUnit} available</div>
        {firstLot ? <div className="mv-muted">Next batch {firstLot.lotNumber}{firstLot.expiresOn ? `, expires ${formatDate(firstLot.expiresOn)}` : ""}</div> : null}
      </td>
      <td data-label="Unit price">
        {price === null ? <Badge tone="warning">{line.product.priceMissingReason ?? "No price"}</Badge> : <div className="mv-pos__money">{formatMoney(price, line.product.currency)}</div>}
        {line.overridePrice !== null ? <div className="mv-muted">List: {line.product.price === null ? "none" : formatMoney(line.product.price, line.product.currency)}</div> : null}
        {canOverride ? (
          editingPrice ? (
            <div className="mv-pos__override">
              <Input aria-label={`New price for ${line.product.name}`} type="number" min="0" step="any" value={line.overridePrice ?? ""} disabled={busy}
                onChange={(event) => dispatch({ type: "override", productId: id, price: event.target.value === "" ? null : Number(event.target.value), reason: line.overrideReason })} />
              <Input aria-label={`Reason for the price change of ${line.product.name}`} placeholder="Reason" value={line.overrideReason} disabled={busy}
                onChange={(event) => dispatch({ type: "override", productId: id, price: line.overridePrice, reason: event.target.value })} />
              <Button size="sm" variant="ghost" onClick={() => { dispatch({ type: "override", productId: id, price: null, reason: "" }); setEditingPrice(false); }}>Use list price</Button>
            </div>
          ) : <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditingPrice(true)}>Change price</Button>
        ) : null}
      </td>
      <td data-label="Quantity">
        <div className="mv-pos__qty">
          <Button size="sm" variant="secondary" aria-label={`One less ${line.product.name}`} disabled={busy || line.quantity <= 1}
            onClick={() => dispatch({ type: "quantity", productId: id, quantity: line.quantity - 1 })}>−</Button>
          <Input aria-label={`Quantity of ${line.product.name}`} type="number" min="0" step="any" inputMode="decimal" value={line.quantity} disabled={busy}
            onChange={(event) => dispatch({ type: "quantity", productId: id, quantity: Number(event.target.value) || 0 })} />
          <Button size="sm" variant="secondary" aria-label={`One more ${line.product.name}`} disabled={busy}
            onClick={() => dispatch({ type: "quantity", productId: id, quantity: line.quantity + 1 })}>+</Button>
        </div>
      </td>
      <td data-label="Discount">
        {canOverride ? (
          <Input aria-label={`Discount for ${line.product.name}`} type="number" min="0" step="any" inputMode="decimal" value={line.discount || ""} disabled={busy}
            onChange={(event) => dispatch({ type: "discount", productId: id, discount: Number(event.target.value) || 0 })} />
        ) : line.discount ? formatMoney(line.discount, line.product.currency) : "—"}
      </td>
      <td data-label="Line total"><strong>{formatMoney(totals.total, line.product.currency)}</strong></td>
      <td data-label="Action">
        <Button size="sm" variant="ghost" className="mv-pos__remove" aria-label={`Remove ${line.product.name}`} title="Remove" disabled={busy} onClick={() => dispatch({ type: "remove", productId: id })}><span aria-hidden="true">✕</span></Button>
      </td>
    </tr>
  );
}
