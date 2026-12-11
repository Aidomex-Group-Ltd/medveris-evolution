import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Session } from "./support.js";

/** Phase 4 universal care billing with FEATURE_UNIVERSAL_BILLING enabled, plus a flags-off control. */
const h = createHarness("universal-billing", { env: { FEATURE_UNIVERSAL_BILLING: "true" } });
const off = createHarness("universal-billing-off");
const run = crypto.randomUUID().slice(0, 8);
const year = new Date().getUTCFullYear();
const today = new Date().toISOString().slice(0, 10);
const future = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);

let admin: Session;
let finance: Session;
let reception: Session;
let pharmacist: Session;
let clinician: Session;
let offFinance: Session;
let patientId: string;
let serviceId: string;

beforeAll(async () => {
  [admin, finance, reception, pharmacist, clinician] = await Promise.all([
    h.login("admin@medveris.local"),
    h.login("finance@medveris.local"),
    h.login("reception@medveris.local"),
    h.login("pharmacist@medveris.local"),
    h.login("clinician@medveris.local"),
  ]);
  offFinance = await off.login("finance@medveris.local");
  patientId = await h.registerPatient(reception, `UniBill${run}`);
  const service = await h.post(admin, "/api/v1/service-catalog", {
    code: `UB-${run}`, name: `Dressing change ${run}`, category: "procedure", price: 30000, currency: "UGX",
  }, 201);
  serviceId = service.service.id;
});

afterAll(async () => {
  await h.sql.end({ timeout: 5 });
  await off.sql.end({ timeout: 5 });
});

describe("canonical invoice numbering and terms", () => {
  let invoiceId: string;
  let paymentId: string;
  let receiptSnapshotId: string;

  it("issues a sequence-numbered invoice with terms, a due date and a service period", async () => {
    const created = await h.post(finance, "/api/v1/invoices", {
      patientId, items: [{ serviceId, description: "Dressing change", quantity: 2 }],
      paymentTermsDays: 30, servicePeriodStart: "2026-11-01", servicePeriodEnd: "2026-11-30", sourceKind: "diagnostics",
    }, 201);
    invoiceId = created.invoice.id;
    expect(created.invoice.number).toMatch(new RegExp(`^INV-${year}-\\d{6}$`));
    const due = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    expect(created.invoice.dueDate).toBe(due);

    const terms = await h.expectOk(await h.call(finance, `/api/v1/invoices/${invoiceId}/terms`));
    expect(terms).toMatchObject({ paymentTermsDays: 30, dueDate: due, sourceKind: "diagnostics", total: 60000, balance: 60000, ageing: { bucket: "current" } });
    expect(terms.servicePeriod).toEqual({ start: "2026-11-01", end: "2026-11-30" });
  });

  it("allocates unique, gap-free numbers under concurrency", async () => {
    const results = await Promise.all(Array.from({ length: 6 }, () => h.post(finance, "/api/v1/invoices", {
      patientId, items: [{ serviceId, description: "Concurrent", quantity: 1 }],
    }, 201)));
    const values = results.map((r) => Number(String(r.invoice.number).slice(-6))).sort((a, b) => a - b);
    expect(new Set(values).size).toBe(6);
    expect(values[5]! - values[0]!).toBe(5);
  });

  it("snapshots the receipt on payment and keeps the snapshot immutable", async () => {
    const paid = await h.post(finance, `/api/v1/invoices/${invoiceId}/payments`, { invoiceId, amount: 20000, method: "cash" }, 201);
    paymentId = paid.payment.id;
    receiptSnapshotId = paid.receiptSnapshot.id;
    expect(paid.receiptSnapshot.sha256).toMatch(/^[0-9a-f]{64}$/);

    const receipt = await h.expectOk(await h.call(finance, `/api/v1/payments/${paymentId}/receipt-snapshot`));
    expect(receipt.snapshot.snapshot).toMatchObject({ kind: "receipt", payment: { amount: 20000, method: "cash" }, totals: { total: 60000, paid: 20000, balance: 40000, status: "part-paid" } });

    // The runtime role holds no UPDATE/DELETE privilege; the table trigger also refuses changes from any role.
    await expect(h.sql`update billing_document_snapshots set snapshot = '{}'::jsonb where id = ${receiptSnapshotId}`).rejects.toThrow();
  });

  it("shares a snapshot through an expiring, revocable link without a session", async () => {
    const link = await h.post(finance, `/api/v1/billing-snapshots/${receiptSnapshotId}/share-links`, { hours: 2 }, 201);
    const shared = await h.app.fetch(new Request(`http://localhost${link.link.path}`));
    expect(shared.status).toBe(200);
    const body = await shared.json() as any;
    expect(body.kind).toBe("receipt");
    expect(body.document.payment.amount).toBe(20000);

    await h.post(finance, `/api/v1/share-links/${link.link.id}/revoke`, {}, 200);
    expect((await h.app.fetch(new Request(`http://localhost${link.link.path}`))).status).toBe(404);
    expect((await h.app.fetch(new Request("http://localhost/api/v1/public/billing-documents/not-a-real-token-but-long-enough-0123456789abc"))).status).toBe(404);
    await expect(h.post(finance, `/api/v1/billing-snapshots/${receiptSnapshotId}/share-links`, { hours: 500 }, 422)).resolves.toBeTruthy();
  });

  it("versions invoice snapshots only when the document changes", async () => {
    const first = await h.post(finance, `/api/v1/invoices/${invoiceId}/snapshots`, {}, 201);
    const again = await h.post(finance, `/api/v1/invoices/${invoiceId}/snapshots`, {}, 201);
    expect(again.snapshot.id).toBe(first.snapshot.id);
    await h.post(finance, `/api/v1/invoices/${invoiceId}/payments`, { invoiceId, amount: 1000, method: "cash" }, 201);
    const changed = await h.post(finance, `/api/v1/invoices/${invoiceId}/snapshots`, {}, 201);
    expect(changed.snapshot.version).toBe(first.snapshot.version + 1);
  });

  it("reports the patient statement, ageing and reconciliation", async () => {
    const statement = await h.expectOk(await h.call(finance, `/api/v1/finance/patients/${patientId}/statement`));
    expect(statement.invoices.some((i: any) => i.id === invoiceId)).toBe(true);
    expect(statement.balances.UGX).toBeGreaterThan(0);

    const later = new Date(Date.now() + 75 * 86_400_000).toISOString().slice(0, 10);
    const ageing = await h.expectOk(await h.call(finance, `/api/v1/finance/ageing?asOf=${later}`));
    const row = ageing.invoices.find((i: any) => i.id === invoiceId);
    expect(row).toMatchObject({ bucket: "31-60", balance: 39000 });

    const recon = await h.expectOk(await h.call(finance, `/api/v1/finance/reconciliation?date=${today}`));
    expect(recon.collections.some((c: any) => c.method === "cash" && c.amount >= 21000)).toBe(true);
  });

  it("keeps statements and ageing away from non-finance roles", async () => {
    expect((await h.call(clinician, `/api/v1/finance/patients/${patientId}/statement`)).status).toBe(403);
    expect((await h.call(clinician, "/api/v1/finance/ageing")).status).toBe(403);
  });
});

describe("recurring-care agreements and reminders", () => {
  it("bills each due period once and records one reminder per ageing bucket", async () => {
    const start = new Date(Date.now() - 70 * 86_400_000).toISOString().slice(0, 10);
    const agreement = await h.post(finance, "/api/v1/care-billing-agreements", {
      patientId, serviceId, description: `Home nursing ${run}`, interval: "monthly", paymentTermsDays: 0, startsOn: start,
    }, 201);
    const first = await h.post(finance, "/api/v1/finance/care-billing/run", {}, 200);
    expect(first.agreementInvoices).toBeGreaterThanOrEqual(3);
    const second = await h.post(finance, "/api/v1/finance/care-billing/run", {}, 200);
    expect(second.agreementInvoices).toBe(0);
    expect(second.reminders).toBe(0);

    const list = await h.expectOk(await h.call(finance, "/api/v1/care-billing-agreements"));
    const row = list.agreements.find((a: any) => a.id === agreement.agreement.id);
    expect(new Date(row.nextPeriodStart).getTime()).toBeGreaterThan(Date.now() - 86_400_000);
  });
});

describe("pharmacy POS produces canonical invoices (DEC-10 A)", () => {
  let locationId: string;
  let itemId: string;

  beforeAll(async () => {
    const location = await h.post(admin, "/api/v1/inventory/locations", { code: `UBPOS-${run}`, name: `UB counter ${run}`, locationType: "department-store" });
    locationId = location.location.id;
    const item = await h.post(admin, "/api/v1/inventory/items", {
      itemCode: `UB-${run}`, name: `UB tablet ${run}`, category: "Pharmacy", classification: "consumable", baseUnit: "tablet",
      criticality: "standard", lotTracked: true, expiryTracked: true, unitCost: 100, currency: "UGX", sellingPrice: 700, taxRate: 0,
      units: [{ unit: "tablet", conversionFactor: 1, isBase: true, purchasingUnit: true, issuingUnit: true }],
    });
    itemId = item.item.id;
    await h.post(pharmacist, "/api/v1/inventory/receipts", {
      locationId, itemId, lotNumber: `UB-LOT-${run}`, expiresOn: future, supplier: "Synthetic wholesaler",
      receiptReference: `GRN-UB-${run}`, quantity: 50, unit: "tablet", reason: "Synthetic universal billing stock",
    });
  });

  it("refuses an anonymous sale", async () => {
    const response = await h.call(pharmacist, "/api/v1/pharmacy/sales", {
      method: "POST", headers: { "idempotency-key": `anon-${run}` },
      body: JSON.stringify({ locationId, currency: "UGX", discount: 0, paymentMethod: "cash", lines: [{ itemId, quantity: 1, discount: 0 }] }),
    });
    expect(response.status).toBe(422);
  });

  it("creates one paid invoice with a receipt snapshot, and voiding the sale voids it", async () => {
    const sale = await h.post(pharmacist, "/api/v1/pharmacy/sales", {
      locationId, patientId, currency: "UGX", discount: 100, paymentMethod: "card", paymentReference: `CARD-${run}`, paymentConfirmed: true,
      lines: [{ itemId, quantity: 3, discount: 0 }],
    }, 201, `ub-sale-${run}`);
    expect(sale.sale.total).toBe(2000);
    expect(sale.sale.invoice.number).toMatch(new RegExp(`^INV-${year}-\\d{6}$`));
    expect(sale.sale.invoice.receiptNumber).toMatch(new RegExp(`^RCT-${year}-\\d{6}$`));

    const invoice = await h.expectOk(await h.call(finance, `/api/v1/invoices/${sale.sale.invoice.id}`));
    expect(invoice.invoice.status).toBe("paid");
    expect(invoice.totals.total).toBe(2000);
    expect(invoice.payments[0].method).toBe("manual");

    const replay = await h.post(pharmacist, "/api/v1/pharmacy/sales", {
      locationId, patientId, currency: "UGX", discount: 100, paymentMethod: "card", paymentReference: `CARD-${run}`, paymentConfirmed: true,
      lines: [{ itemId, quantity: 3, discount: 0 }],
    }, 200, `ub-sale-${run}`);
    expect(replay.replayed).toBe(true);

    await h.post(pharmacist, `/api/v1/pharmacy/sales/${sale.sale.id}/void`, { reason: "Synthetic void of a universal billing sale" }, 200);
    const voided = await h.expectOk(await h.call(finance, `/api/v1/invoices/${sale.sale.invoice.id}`));
    expect(voided.invoice.status).toBe("void");
    expect(voided.payments[0].reversedAt).toBeTruthy();
  });
});

describe("flags off", () => {
  it("rejects Phase 4 terms and keeps the legacy number format", async () => {
    const rejected = await off.call(offFinance, "/api/v1/invoices", {
      method: "POST", body: JSON.stringify({ patientId, items: [{ serviceId, description: "x", quantity: 1 }], paymentTermsDays: 10 }),
    });
    expect(rejected.status).toBe(422);
    const legacy = await off.post(offFinance, "/api/v1/invoices", { patientId, items: [{ serviceId, description: "Legacy", quantity: 1 }] }, 201);
    expect(legacy.invoice.number).toMatch(/^INV-\d{8}-[0-9A-F]{6}$/);
    expect(legacy.invoice.dueDate).toBeNull();
    expect((await off.call(offFinance, "/api/v1/care-billing-agreements", { method: "POST", body: "{}" })).status).toBe(403);
  });
});
