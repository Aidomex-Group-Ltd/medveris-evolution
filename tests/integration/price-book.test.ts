import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql } from "@medveris/db";
import { createHarness, KAMPALA_TENANT, type Session } from "./support.js";

const h = createHarness("price-book");
const migrationUrl = process.env.MIGRATION_DATABASE_URL;
const migrationSql = migrationUrl ? createSql(migrationUrl, { max: 2 }) : null;

const stamp = Date.now();
const future = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);

let admin: Session;
let finance: Session;
let pharmacist: Session;
let clinician: Session;

let locationId = "";
let inventoryItemId = "";
let medicineItemId = "";
let serviceItemId = "";
let unpricedItemId = "";

async function createPriceBookItem(body: Record<string, unknown>): Promise<string> {
  const created = await h.post(admin, "/api/v1/price-book/items", body);
  return created.item.id as string;
}

async function priceBookItem(id: string): Promise<any> {
  return (await h.expectOk(await h.call(admin, `/api/v1/price-book/items/${id}`))).item;
}

beforeAll(async () => {
  [admin, finance, pharmacist, clinician] = await Promise.all([
    h.login("admin@medveris.local"),
    h.login("finance@medveris.local"),
    h.login("pharmacist@medveris.local"),
    h.login("clinician@medveris.local"),
  ]);

  const location = await h.post(admin, "/api/v1/inventory/locations", {
    code: `PBT-${stamp}`,
    name: "Price book counter",
    locationType: "department-store",
  });
  locationId = location.location.id;

  const product = await h.post(admin, "/api/v1/inventory/items", {
    itemCode: `PBT-INV-${stamp}`,
    name: `Price book stock ${stamp}`,
    category: "Pharmacy",
    classification: "consumable",
    baseUnit: "tablet",
    criticality: "standard",
    lotTracked: true,
    expiryTracked: true,
    unitCost: 300,
    currency: "UGX",
    sellingPrice: 0,
    taxRate: 0,
    units: [{ unit: "tablet", conversionFactor: 1, isBase: true, purchasingUnit: true, issuingUnit: true }],
  });
  inventoryItemId = product.item.id;

  await h.post(pharmacist, "/api/v1/inventory/receipts", {
    locationId,
    itemId: inventoryItemId,
    lotNumber: `PBT-LOT-${stamp}`,
    expiresOn: future,
    supplier: "Synthetic wholesaler",
    receiptReference: `GRN-PBT-${stamp}`,
    quantity: 20,
    unit: "tablet",
    reason: "Synthetic price-book stock",
  });
});

afterAll(async () => {
  if (migrationSql) {
    await migrationSql`delete from pos_sale_lines where tenant_id = ${KAMPALA_TENANT}`;
    await migrationSql`delete from pos_sales where tenant_id = ${KAMPALA_TENANT}`;
    await migrationSql`delete from facility_price_book_items where tenant_id = ${KAMPALA_TENANT} and sku like ${`PBT-%`}`;
    await migrationSql`delete from catalog_item where scope = 'GLOBAL' and item_code = ${`PBT-CAT-${stamp}`}`;
    await migrationSql.end({ timeout: 5 });
  }
  await h.sql.end({ timeout: 5 });
});

describe("facility product and service price book", () => {
  it("stores cost, reference price and the approved selling price as separate values", async () => {
    medicineItemId = await createPriceBookItem({
      sku: `PBT-MED-${stamp}`,
      name: "Amoxicillin 500 mg capsule",
      genericName: "Amoxicillin",
      category: "Medicines",
      strength: "500 mg",
      dosageForm: "capsule",
      dispensingUnit: "capsule",
      packSize: "box of 100",
      saleableUnitsPerPack: 100,
      packCost: 50_000,
      marketReferencePrice: 800,
      sellingPrice: 700,
      taxRate: 0,
      trackStock: true,
      inventoryItemId,
    });

    const item = await priceBookItem(medicineItemId);
    expect(item).toMatchObject({
      unitAcquisitionCost: 500,
      marketReferencePrice: 800,
      sellingPrice: 700,
      grossProfit: 200,
      profitMargin: 28.57,
      status: "draft",
      sellable: false,
    });
    // A draft is priced but not yet approved, so it cannot be sold.
    expect(item.issues.map((issue: any) => issue.field)).toContain("status");
    expect(item.availableStock).toBe(20);
  });

  it("bills a service per test without any stock movement", async () => {
    serviceItemId = await createPriceBookItem({
      sku: `PBT-LAB-${stamp}`,
      name: "Full blood count",
      category: "Laboratory Tests",
      specification: "EDTA whole blood, haematology analyser",
      dispensingUnit: "test",
      sellingPrice: 15_000,
      trackStock: false,
    });
    await h.post(admin, `/api/v1/price-book/items/${serviceItemId}/approve`, {}, 200);
    const item = await priceBookItem(serviceItemId);
    expect(item.kind).toBe("service");
    expect(item.trackStock).toBe(false);
    expect(item.sellable).toBe(true);
  });

  it("refuses an unpriced item at the till", async () => {
    unpricedItemId = await createPriceBookItem({
      sku: `PBT-DRAFT-${stamp}`,
      name: "Unpriced dressing pack",
      category: "Medical Consumables",
      dispensingUnit: "pack",
      sellingPrice: null,
    });
    const search = await h.expectOk(await h.call(pharmacist, `/api/v1/price-book/pos/items?q=${encodeURIComponent("Unpriced dressing pack")}`));
    expect(search.items.map((row: any) => row.id)).not.toContain(unpricedItemId);

    const refused = await h.call(pharmacist, "/api/v1/price-book/sales", {
      method: "POST",
      body: JSON.stringify({
        locationId,
        lines: [{ itemId: unpricedItemId, quantity: 1 }],
        paymentMethod: "cash",
      }),
    });
    expect(refused.status).toBe(422);
  });

  it("approves an item and sells it at the approved facility price", async () => {
    await h.post(admin, `/api/v1/price-book/items/${medicineItemId}/approve`, {}, 200);
    const approved = await priceBookItem(medicineItemId);
    expect(approved.status).toBe("active");
    expect(approved.approvedAt).toBeTruthy();

    const before = await h.expectOk(await h.call(admin, `/api/v1/inventory/stock?scope=all&itemId=${inventoryItemId}`));
    const stockBefore = before.stock.reduce((sum: number, row: any) => sum + Number(row.available ?? 0), 0);

    const sale = await h.post(pharmacist, "/api/v1/price-book/sales", {
      locationId,
      lines: [{ itemId: medicineItemId, quantity: 3 }],
      paymentMethod: "cash",
      amountPaid: 2100,
    });
    expect(sale.sale).toMatchObject({ status: "completed", subtotal: 2100, total: 2100, balanceDue: 0 });
    expect(sale.sale.receiptNumber).toMatch(new RegExp(`^RCPT-\\d{4}-\\d{5}$`));

    const after = await h.expectOk(await h.call(admin, `/api/v1/inventory/stock?scope=all&itemId=${inventoryItemId}`));
    const stockAfter = after.stock.reduce((sum: number, row: any) => sum + Number(row.available ?? 0), 0);
    expect(stockBefore - stockAfter).toBe(3);

    const detail = await h.expectOk(await h.call(pharmacist, `/api/v1/price-book/sales/${sale.sale.id}`));
    expect(detail.sale.lines).toHaveLength(1);
    expect(detail.sale.lines[0]).toMatchObject({ unitPrice: 700, quantity: 3, stockDeducted: true });

    const itemAfter = await priceBookItem(medicineItemId);
    expect(itemAfter.quantitySold).toBe(3);
  });

  it("does not deduct stock twice for a replayed sale", async () => {
    const key = `pbt-idem-${stamp}`;
    const body = JSON.stringify({
      locationId,
      lines: [{ itemId: medicineItemId, quantity: 2 }],
      paymentMethod: "cash",
      amountPaid: 1400,
    });
    const first = await h.expectOk(await h.call(pharmacist, "/api/v1/price-book/sales", {
      method: "POST", body, idempotencyKey: key,
    }), 201);
    const second = await h.expectOk(await h.call(pharmacist, "/api/v1/price-book/sales", {
      method: "POST", body, idempotencyKey: key,
    }), 200);
    expect(second.replayed).toBe(true);
    expect(second.sale.receiptNumber).toBe(first.sale.receiptNumber);

    const stock = await h.expectOk(await h.call(admin, `/api/v1/inventory/stock?scope=all&itemId=${inventoryItemId}`));
    const available = stock.stock.reduce((sum: number, row: any) => sum + Number(row.available ?? 0), 0);
    expect(available).toBe(15);
  });

  it("sells a service without moving stock", async () => {
    const sale = await h.post(pharmacist, "/api/v1/price-book/sales", {
      lines: [{ itemId: serviceItemId, quantity: 1 }],
      paymentMethod: "cash",
      amountPaid: 15_000,
    });
    const detail = await h.expectOk(await h.call(pharmacist, `/api/v1/price-book/sales/${sale.sale.id}`));
    expect(detail.sale.lines[0]).toMatchObject({ unitPrice: 15_000, stockDeducted: false });
  });

  it("records every price change in the item history", async () => {
    await h.expectOk(await h.call(finance, `/api/v1/price-book/prices`, {
      method: "POST",
      body: JSON.stringify({ reason: "Annual tariff review", items: [{ id: serviceItemId, sellingPrice: 18_000 }] }),
    }));
    const history = await h.expectOk(await h.call(finance, `/api/v1/price-book/items/${serviceItemId}/history`));
    expect(history.history.length).toBeGreaterThanOrEqual(1);
    expect(Number(history.history[0].newPrice)).toBe(18_000);
    const updated = await priceBookItem(serviceItemId);
    expect(updated.sellingPrice).toBe(18_000);
  });

  it("imports a global catalogue item as an unpriced draft", async () => {
    if (!migrationSql) return;
    await migrationSql`
      insert into catalog_item (id, scope, item_type, item_code, name, category, dosage_form, strength,
        dispensing_unit, pack_presentation, selling_price, pricing_basis, is_active, created_at, updated_at)
      values (${crypto.randomUUID()}, 'GLOBAL', 'MEDICINE', ${`PBT-CAT-${stamp}`}, ${`Imported amoxicillin ${stamp}`},
        'Antibacterials', 'capsule', '250 mg', 'capsule', 'box of 100', 900, 'Market', true, now(), now())
    `;
    const result = await h.post(admin, "/api/v1/price-book/import", { q: `PBT-CAT-${stamp}` }, 200);
    expect(result.imported).toBe(1);

    const listed = await h.expectOk(await h.call(admin, `/api/v1/price-book?q=${encodeURIComponent(`PBT-CAT-${stamp}`)}`));
    const imported = listed.items.find((row: any) => row.sourceItemCode === `PBT-CAT-${stamp}`);
    expect(imported).toMatchObject({ status: "draft", sellingPrice: null, sellable: false });
    expect(imported.marketReferencePrice).toBe(900);
    expect(imported.reviewFlags).toContain("price-missing");
  });

  it("scopes the price book to the facility and to authorised roles", async () => {
    const denied = await h.call(clinician, "/api/v1/price-book");
    expect(denied.status).toBe(403);

    const crossTenant = await h.call(admin, "/api/v1/price-book/items/00000000-0000-4000-8000-000000000000");
    expect(crossTenant.status).toBe(404);
  });

  it("refuses a discount from a role that may not grant one", async () => {
    const refused = await h.call(pharmacist, "/api/v1/price-book/sales", {
      method: "POST",
      body: JSON.stringify({
        lines: [{ itemId: serviceItemId, quantity: 1 }],
        discount: 100,
        paymentMethod: "cash",
        amountPaid: 17_900,
      }),
    });
    expect(refused.status).toBe(403);
  });
});
