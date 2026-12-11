import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql, withContext } from "@medveris/db";
import { createHarness, KAMPALA_TENANT, type Session } from "./support.js";

/**
 * Migration 201 finance integrity: bill lines are released rather than deleted, money facts on
 * invoices, lines and payments cannot be rewritten, the runtime role cannot delete them, the
 * generic payment route is replay-safe and refuses overpayment or unverified mobile money, and
 * auditors and billing officers can read money records without writing them.
 */
const h = createHarness("finance-integrity");
const migrationUrl = process.env.MIGRATION_DATABASE_URL;
if (!migrationUrl) throw new Error("MIGRATION_DATABASE_URL is required for finance integrity tests");
const migrationSql = createSql(migrationUrl, { max: 1 });
const run = crypto.randomUUID().slice(0, 8);

let finance: Session;
let reception: Session;
let financeUserId = "";

/** Runs SQL as the runtime role with the finance desk's context, so RLS admits the row and the triggers decide. */
function asFinance<T>(fn: (tx: any) => Promise<T>): Promise<T> {
  return withContext(h.sql, { tenantId: KAMPALA_TENANT, userId: financeUserId, actorKind: "staff", roles: ["finance"] }, fn);
}

async function attempt(session: Session, path: string, body: unknown, headers: Record<string, string> = {}) {
  const response = await h.call(session, path, { method: "POST", body: JSON.stringify(body), headers });
  return { status: response.status, body: await response.json().catch(() => ({})) as any };
}

async function bill(label: string, lines: Array<{ description: string; quantity: number; unitPrice: number }>) {
  const patientId = await h.registerPatient(reception, `${label}${run}`);
  const created = await h.post(finance, "/api/v1/invoices", { patientId, items: lines }, 201);
  return { patientId, invoiceId: String(created.invoice.id) };
}

beforeAll(async () => {
  [finance, reception] = await Promise.all([
    h.login("finance@medveris.local"),
    h.login("reception@medveris.local"),
  ]);
  const [user] = await migrationSql`select id from users where email = 'finance@medveris.local'`;
  financeUserId = String(user!.id);
});

afterAll(async () => {
  await migrationSql.end();
});

describe("bill lines", () => {
  it("releases a removed line, keeps it as history and drops it from the total", async () => {
    const { invoiceId } = await bill("Release", [
      { description: "Consultation", quantity: 1, unitPrice: 20000 },
      { description: "Dressing", quantity: 1, unitPrice: 5000 },
    ]);
    const detail = await h.expectOk(await h.call(finance, `/api/v1/invoices/${invoiceId}`));
    const dressing = detail.items.find((item: any) => item.description === "Dressing");
    await h.post(finance, `/api/v1/invoices/${invoiceId}/items/${dressing.id}/remove`, { reason: "Not given at this visit" }, 200);

    const after = await h.expectOk(await h.call(finance, `/api/v1/invoices/${invoiceId}`));
    const kept = after.items.find((item: any) => item.id === dressing.id);
    expect(kept.releasedAt).toBeTruthy();
    expect(kept.releaseReason).toBe("Not given at this visit");
    expect(after.totals.total).toBe(20000);
    expect((await attempt(finance, `/api/v1/invoices/${invoiceId}/items/${dressing.id}/remove`, { reason: "Second release attempt" })).status).toBe(404);
  });

  it("refuses to rewrite a line's money facts", async () => {
    const { invoiceId } = await bill("LineFacts", [{ description: "X-ray", quantity: 1, unitPrice: 40000 }]);
    await expect(asFinance((tx) => tx`update invoice_items set amount = 1 where invoice_id = ${invoiceId}`)).rejects.toThrow(/invoice_item_immutable/);
  });

  it("lets a deleted catalogue item null its link on a line without touching the money", async () => {
    // invoice_items.catalog_item_id is ON DELETE SET NULL (155): removing a facility price (for
    // example "Use global") deletes the catalogue row, and Postgres then updates the linked lines.
    const { invoiceId } = await bill("CatalogLink", [{ description: "Paracetamol", quantity: 2, unitPrice: 1500 }]);
    const itemId = crypto.randomUUID();
    const code = `FIN-INT-${run}`;
    await migrationSql`
      insert into catalog_item (id, scope, facility_id, item_type, item_code, name, category,
        selling_price, pricing_basis, is_active, catalog_version_id, created_at, updated_at)
      values (${itemId}, 'FACILITY', ${KAMPALA_TENANT}, 'MEDICINE'::catalog_type, ${code},
        'Finance integrity item', 'test', 1500, 'Market', true,
        (select id from catalog_version where is_current limit 1), now(), now())
    `;
    const linked = await asFinance((tx) => tx`
      update invoice_items set catalog_item_id = ${itemId} where invoice_id = ${invoiceId} returning id
    `);
    expect(linked).toHaveLength(1);
    await migrationSql`delete from catalog_item where id = ${itemId}`;
    const rows = await asFinance<Array<{ catalogItemId: string | null; quantity: string; unitPrice: string; amount: string }>>((tx) => tx`
      select catalog_item_id, quantity, unit_price, amount from invoice_items where invoice_id = ${invoiceId}
    `);
    const line = rows[0]!;
    expect(line).toMatchObject({ catalogItemId: null });
    expect(Number(line.amount)).toBe(3000);
    expect(Number(line.unitPrice)).toBe(1500);
  });
});

describe("payments", () => {
  it("replays a retried payment with the same Idempotency-Key instead of taking it twice", async () => {
    const { invoiceId } = await bill("Replay", [{ description: "Consultation", quantity: 1, unitPrice: 30000 }]);
    const body = { invoiceId, amount: 10000, method: "bank-transfer", reference: `BT-${run}` };
    const key = { "idempotency-key": `other-${crypto.randomUUID()}` };
    const first = await attempt(finance, `/api/v1/invoices/${invoiceId}/payments`, body, key);
    const second = await attempt(finance, `/api/v1/invoices/${invoiceId}/payments`, body, key);
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.payment.id).toBe(first.body.payment.id);
    const detail = await h.expectOk(await h.call(finance, `/api/v1/invoices/${invoiceId}`));
    expect(detail.payments).toHaveLength(1);

    const other = await bill("ReplayOther", [{ description: "Consultation", quantity: 1, unitPrice: 30000 }]);
    expect((await attempt(finance, `/api/v1/invoices/${other.invoiceId}/payments`, { ...body, invoiceId: other.invoiceId }, key)).status).toBe(409);
  });

  it("refuses overpayment and mobile money that no provider confirmed", async () => {
    const { invoiceId } = await bill("Over", [{ description: "Consultation", quantity: 1, unitPrice: 15000 }]);
    expect((await attempt(finance, `/api/v1/invoices/${invoiceId}/payments`, { invoiceId, amount: 15001, method: "cash" })).status).toBe(422);
    expect((await attempt(finance, `/api/v1/invoices/${invoiceId}/payments`, { invoiceId, amount: 5000, method: "mobile-money" })).status).toBe(422);
    expect((await attempt(finance, `/api/v1/invoices/${invoiceId}/payments`, { invoiceId, amount: 15000, method: "cash" })).status).toBe(201);
    expect((await attempt(finance, `/api/v1/invoices/${invoiceId}/payments`, { invoiceId, amount: 1, method: "cash" })).status).toBe(409);
  });

  it("lets only the reversal columns change, once", async () => {
    const { invoiceId } = await bill("Immutable", [{ description: "Consultation", quantity: 1, unitPrice: 10000 }]);
    const paid = await attempt(finance, `/api/v1/invoices/${invoiceId}/payments`, { invoiceId, amount: 10000, method: "cash" });
    const paymentId = paid.body.payment.id;
    await expect(asFinance((tx) => tx`update payments set amount = 1 where id = ${paymentId}`)).rejects.toThrow(/payment_immutable/);
    const reversed = await asFinance((tx) => tx`update payments set reversed_at = now(), reversed_by = ${financeUserId}, reversal_reason = 'Integrity test reversal' where id = ${paymentId} returning id`);
    expect(reversed).toHaveLength(1);
    await expect(asFinance((tx) => tx`update payments set reversed_at = now() + interval '1 minute' where id = ${paymentId}`)).rejects.toThrow(/payment_reversal_is_final/);
    await expect(asFinance((tx) => tx`update invoices set currency = 'USD' where id = ${invoiceId}`)).rejects.toThrow(/invoice_identity_immutable/);
  });
});

describe("database grants and read access", () => {
  it("gives the runtime role no DELETE on bills, lines or payments", async () => {
    const [row] = await migrationSql`
      select has_table_privilege('medveris_runtime', 'invoices', 'DELETE') as invoices,
             has_table_privilege('medveris_runtime', 'invoice_items', 'DELETE') as items,
             has_table_privilege('medveris_runtime', 'payments', 'DELETE') as payments
    `;
    expect(row).toEqual({ invoices: false, items: false, payments: false });
  });

  it("lets auditors and billing officers read money records but not write them", async () => {
    const { invoiceId, patientId } = await bill("Auditor", [{ description: "Consultation", quantity: 1, unitPrice: 8000 }]);
    for (const role of ["auditor", "billing_officer"]) {
      const ctx = { tenantId: KAMPALA_TENANT, userId: financeUserId, actorKind: "staff" as const, roles: [role] };
      const rows = await withContext(h.sql, ctx, (tx) => tx`select id from invoices where id = ${invoiceId}`);
      expect(rows).toHaveLength(1);
      await expect(withContext(h.sql, ctx, (tx) => tx`
        insert into invoices (id, tenant_id, patient_id, number, issued_by)
        values (${crypto.randomUUID()}, ${KAMPALA_TENANT}, ${patientId}, ${`INV-T-${crypto.randomUUID().slice(0, 6)}`}, ${financeUserId})
      `)).rejects.toThrow(/row-level security/);
    }
  });
});
