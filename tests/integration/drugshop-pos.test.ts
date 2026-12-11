import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { totpCode } from "@medveris/auth";
import { createSql, withContext } from "@medveris/db";
import { createHarness, type Session, uniqueFacilityName } from "./support.js";

/**
 * Drugshop point of sale, end to end against the real API: price lists, cart arithmetic, FEFO,
 * payment evidence, duplicate and concurrent checkout, receipts, history, returns, tenant isolation
 * and roles. A synthetic Drugshop is registered through the real workspace flow for each run.
 */
const h = createHarness("drugshop-pos");
const migrationSql = createSql(process.env.MIGRATION_DATABASE_URL!, { max: 1 });
const PASSWORD = "Synthetic-Drugshop-2026!";
const run = crypto.randomUUID().slice(0, 8);
const ownerEmail = `drugshop.pos.${run}@example.test`;
const today = new Date().toISOString().slice(0, 10);
const soon = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
const later = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);

let owner: Session;
let operator: Session;
let auditor: Session;
let otherTenantPharmacist: Session;
let tenantId = "";
let tenantSlug = "";
let ownerId = "";
let operatorId = "";
let locationId = "";
let paracetamolId = "";
let orsId = "";
let unpricedId = "";
let scarceId = "";
let priceListId = "";

async function anonymous(path: string, body: unknown): Promise<Response> {
  return h.app.fetch(new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${Math.floor(Math.random() * 200) + 20}` },
    body: JSON.stringify(body),
  }));
}

function cookieFrom(response: Response): string {
  const match = (response.headers.getSetCookie?.() ?? []).find((value) => value.startsWith("mv_session="));
  if (!match) throw new Error("no session cookie");
  return match.split(";")[0]!;
}

async function signInOwner(address: string): Promise<Session> {
  const response = await anonymous("/api/v1/auth/login", { email: address, password: PASSWORD });
  const body = await h.json(response);
  expect(response.status, JSON.stringify(body)).toBe(200);
  const created = { cookie: cookieFrom(response), csrf: body.csrfToken };
  const started = await h.post(created, "/api/v1/auth/mfa/enroll/start", {}, 200);
  await h.post(created, "/api/v1/auth/mfa/enroll/verify", { code: await totpCode(started.secret) }, 200);
  return created;
}

async function asOwner<T>(fn: (tx: any) => Promise<T>): Promise<T> {
  return withContext(migrationSql, { tenantId, userId: ownerId, actorKind: "staff", roles: ["facility_admin"] }, fn);
}

/** Adds a seeded account to this Drugshop with the given roles and signs it in there. */
async function addStaff(email: string, roles: string[]): Promise<{ session: Session; userId: string }> {
  const [user] = await migrationSql`select id from users where email = ${email}`;
  const userId = String(user!.id);
  await withContext(migrationSql, { tenantId, actorKind: "system", roles: ["facility_admin"] }, async (tx) => {
    await tx`insert into memberships (id, tenant_id, user_id, roles) values (${crypto.randomUUID()}, ${tenantId}, ${userId}, ${roles})`;
  });
  return { session: await h.login(email, tenantId, { facilitySlug: tenantSlug }), userId };
}

async function createProduct(suffix: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const created = await h.post(owner, "/api/v1/inventory/items", {
    itemCode: `DSP-${suffix}-${run}`,
    name: `Drugshop ${suffix} ${run}`,
    category: suffix.startsWith("ORS") ? "Rehydration" : "Analgesics",
    classification: "consumable",
    baseUnit: "tablet",
    criticality: "standard",
    lotTracked: true,
    expiryTracked: true,
    unitCost: 100,
    currency: "UGX",
    sellingPrice: 500,
    taxRate: 0,
    dispensingScope: "otc",
    barcode: `600${run}${suffix}`,
    units: [{ unit: "tablet", conversionFactor: 1, isBase: true, purchasingUnit: true, issuingUnit: true }],
    ...overrides,
  });
  return created.item.id as string;
}

async function receive(itemId: string, lotNumber: string, quantity: number, expiresOn = later): Promise<void> {
  await h.post(owner, "/api/v1/inventory/receipts", {
    locationId, itemId, lotNumber, expiresOn, supplier: "Synthetic wholesaler",
    receiptReference: `GRN-${lotNumber}`, quantity, unit: "tablet", reason: "Synthetic Drugshop POS stock",
  });
}

async function available(itemId: string): Promise<number> {
  const catalog = await h.expectOk(await h.call(owner, `/api/v1/pharmacy/pos/catalog?locationId=${locationId}&q=${encodeURIComponent(`DSP-`)}`));
  return Number(catalog.items.find((item: any) => item.id === itemId)?.availableQuantity ?? 0);
}

async function sell(session: Session, body: Record<string, unknown>, status = 201, key = crypto.randomUUID()): Promise<any> {
  return h.post(session, "/api/v1/pharmacy/sales", {
    locationId, currency: "UGX", discount: 0, priceBasis: "item", paymentMethod: "cash", amountTendered: 100_000, ...body,
  }, status, key);
}

beforeAll(async () => {
  const registered = await anonymous("/api/v1/auth/register/workspace", {
    path: "independent",
    owner: { email: ownerEmail, password: PASSWORD, givenName: "Synthetic", familyName: "POS Owner" },
    workspace: {
      name: uniqueFacilityName(`Synthetic POS Drugshop ${run}`),
      workspaceKind: "service-unit",
      serviceCategory: "drug-shop",
      ownership: "private-for-profit",
      levelStatus: "not-applicable",
      district: "Wakiso",
      registrations: [{ kind: "nda-drug-shop", identifier: `NDA-POS-${run}` }],
    },
    legal: await h.legalAcceptance(),
  });
  const body = await h.json(registered);
  expect(registered.status, JSON.stringify(body)).toBe(201);
  tenantId = body.workspace.id;
  owner = await signInOwner(ownerEmail);
  ownerId = (await h.expectOk(await h.call(owner, "/api/v1/me"))).user.id;
  const workspace = await h.expectOk(await h.call(owner, "/api/v1/workspace"));
  await asOwner(async (tx) => {
    await tx`update facility_registrations set status = 'verified', verified_by = ${ownerId}, verified_at = now() where id = ${workspace.registrations[0].id}`;
  });
  const [tenant] = await migrationSql`select slug from tenants where id = ${tenantId}`;
  tenantSlug = String(tenant!.slug);
  const op = await addStaff("pharmacist@medveris.local", ["pharmacist"]);
  operator = op.session;
  operatorId = op.userId;
  auditor = (await addStaff("finance@medveris.local", ["auditor"])).session;
  otherTenantPharmacist = await h.login("pharmacist@medveris.local");

  const location = await h.post(owner, "/api/v1/inventory/locations", { code: `DSP-${run}`, name: "Front counter", locationType: "department-store" });
  locationId = location.location.id;
  paracetamolId = await createProduct("PARA", { catalogueCode: `PARA-${run}` });
  orsId = await createProduct("ORS", { sellingPrice: 1200, catalogueCode: `ORS-${run}` });
  unpricedId = await createProduct("FREE", { sellingPrice: 0 });
  scarceId = await createProduct("SCARCE", { sellingPrice: 2000 });
  // Two lots of paracetamol: the one expiring sooner must leave the shelf first.
  await receive(paracetamolId, `PARA-LATE-${run}`, 50, later);
  await receive(paracetamolId, `PARA-SOON-${run}`, 10, soon);
  await receive(orsId, `ORS-${run}`, 40);
  await receive(unpricedId, `FREE-${run}`, 10);
  await receive(scarceId, `SCARCE-${run}`, 5);

  // A published facility price list that prices both coded products differently from the shop price.
  const list = await h.post(owner, "/api/v1/global-catalogue/lists", {
    code: `DSP-RETAIL-${run}`, name: `Counter retail ${run}`, effectiveFrom: today,
    items: [
      { masterPriceCode: `PARA-${run}`, name: "Paracetamol", category: "Pharmacy", price: 600, currency: "UGX" },
      { masterPriceCode: `ORS-${run}`, name: "ORS", category: "Pharmacy", price: 1500, currency: "UGX" },
    ],
  });
  priceListId = list.list.id;
  for (const action of ["validate", "submit", "approve", "publish"] as const) {
    await h.post(owner, `/api/v1/global-catalogue/lists/${priceListId}/transition`, { action }, 200);
  }
});

afterAll(async () => {
  await migrationSql.end({ timeout: 5 });
  await h.sql.end({ timeout: 5 });
});

describe("Drugshop POS counters", () => {
  it("offers a plain counter to the owner and operator even though Stock's own list hides it", async () => {
    // A department store with no department or custodian is outside the Stock page's "my locations" view.
    const stock = await h.expectOk(await h.call(owner, "/api/v1/inventory/locations"));
    expect(stock.locations.map((location: { id: string }) => location.id)).not.toContain(locationId);
    for (const session of [owner, operator]) {
      const { counters } = await h.expectOk(await h.call(session, "/api/v1/pharmacy/pos/counters"));
      expect(counters).toEqual(expect.arrayContaining([expect.objectContaining({ id: locationId, name: "Front counter", status: "active" })]));
    }
    // Another workspace never sees it.
    const foreign = await h.expectOk(await h.call(otherTenantPharmacist, "/api/v1/pharmacy/pos/counters"));
    expect(foreign.counters.map((location: { id: string }) => location.id)).not.toContain(locationId);
  });
});

describe("Drugshop POS price lists", () => {
  it("offers the shop price, the global catalogue and the published list, and prices products from the chosen one (1, 2, 3)", async () => {
    const lists = await h.expectOk(await h.call(operator, "/api/v1/pharmacy/pos/price-lists"));
    expect(lists.priceLists.map((list: any) => list.basis)).toEqual(expect.arrayContaining(["item", "global", "list"]));
    expect(lists.priceLists.find((list: any) => list.id === priceListId)).toMatchObject({ name: `Counter retail ${run}` });
    expect(lists.canOverridePrice).toBe(false);

    const shop = await h.expectOk(await h.call(operator, `/api/v1/pharmacy/pos/catalog?locationId=${locationId}&priceBasis=item&q=DSP-`));
    const listed = await h.expectOk(await h.call(operator, `/api/v1/pharmacy/pos/catalog?locationId=${locationId}&priceBasis=list&priceListId=${priceListId}&q=DSP-`));
    const global = await h.expectOk(await h.call(operator, `/api/v1/pharmacy/pos/catalog?locationId=${locationId}&priceBasis=global&q=DSP-`));
    const price = (body: any, id: string) => body.items.find((item: any) => item.id === id);
    expect(price(shop, paracetamolId)).toMatchObject({ price: 500, priceSource: "item" });
    expect(price(listed, paracetamolId)).toMatchObject({ price: 600, priceSource: "list" });
    expect(price(listed, orsId)).toMatchObject({ price: 1500, priceSource: "list" });
    // No global catalogue entry exists for these synthetic codes: the price is missing, never invented.
    expect(price(global, paracetamolId)).toMatchObject({ price: null });
    expect(price(global, paracetamolId).priceMissingReason).toMatch(/No price/);
    expect(price(shop, unpricedId)).toMatchObject({ price: null, priceMissingReason: "No selling price set for this product" });
    expect(price(listed, scarceId).priceMissingReason).toMatch(/no catalogue code/);
    expect(shop.categories).toEqual(expect.arrayContaining(["Analgesics", "Rehydration"]));

    const byBarcode = await h.expectOk(await h.call(operator, `/api/v1/pharmacy/pos/catalog?locationId=${locationId}&q=600${run}PARA`));
    expect(byBarcode.items.map((item: any) => item.id)).toEqual([paracetamolId]);
  });

  it("refuses an unpublished or foreign price list", async () => {
    const response = await h.call(operator, `/api/v1/pharmacy/pos/catalog?locationId=${locationId}&priceBasis=list&priceListId=${crypto.randomUUID()}`);
    expect(response.status).toBe(422);
  });

  it("snapshots the list price on a multi-item sale and computes every total (3, 4, 5)", async () => {
    const sale = await sell(operator, {
      priceBasis: "list", priceListId, amountTendered: 5000,
      lines: [{ itemId: paracetamolId, quantity: 3, discount: 0 }, { itemId: orsId, quantity: 2, discount: 0 }],
    });
    expect(sale.sale).toMatchObject({ subtotal: 4800, total: 4800, amountTendered: 5000, change: 200, priceListName: `Counter retail ${run}` });
    const detail = await h.expectOk(await h.call(owner, `/api/v1/pharmacy/sales/${sale.sale.id}`));
    expect(detail.sale.priceBasis).toBe("list");
    expect(detail.sale.priceListId).toBe(priceListId);
    const para = detail.sale.lines.find((line: any) => line.itemId === paracetamolId);
    expect(para).toMatchObject({ unitPrice: 600, listUnitPrice: 600, priceSource: "list", lineTotal: 1800, catalogueCode: `PARA-${run}` });
  });

  it("lets only a manager give a discount at a Drugshop", async () => {
    const lineDiscount = await sell(operator, { lines: [{ itemId: orsId, quantity: 1, discount: 100 }] }, 403);
    expect(lineDiscount.error.message).toMatch(/Only a manager may give a discount/);
    await sell(operator, { discount: 100, lines: [{ itemId: orsId, quantity: 1 }] }, 403);
    const sale = await sell(owner, { discount: 100, lines: [{ itemId: orsId, quantity: 1, discount: 200 }] });
    expect(sale.sale).toMatchObject({ subtotal: 1000, discount: 100, total: 900 });
  });

  it("refuses a product with no selling price instead of selling it at zero", async () => {
    const refused = await sell(operator, { lines: [{ itemId: unpricedId, quantity: 1 }] }, 422);
    expect(refused.error.message).toMatch(/No selling price set/);
  });

  it("lets only a manager change a price, and only with a reason (17)", async () => {
    const byOperator = await sell(operator, { lines: [{ itemId: orsId, quantity: 1, unitPrice: 900, priceOverrideReason: "Loyal customer price" }] }, 403);
    expect(byOperator.error.message).toMatch(/Only a manager/);
    const noReason = await sell(owner, { lines: [{ itemId: orsId, quantity: 1, unitPrice: 900 }] }, 422);
    expect(noReason.error.message).toMatch(/reason/);
    const sale = await sell(owner, { lines: [{ itemId: orsId, quantity: 1, unitPrice: 900, priceOverrideReason: "Damaged packaging, owner approved" }] });
    const detail = await h.expectOk(await h.call(owner, `/api/v1/pharmacy/sales/${sale.sale.id}`));
    expect(detail.sale.lines[0]).toMatchObject({ unitPrice: 900, listUnitPrice: 1200, priceSource: "override", priceOverrideReason: "Damaged packaging, owner approved" });
  });
});

describe("Drugshop POS stock", () => {
  it("sells the lot that expires first and deducts it exactly once (10, 18)", async () => {
    const before = await available(paracetamolId);
    const sale = await sell(operator, { lines: [{ itemId: paracetamolId, quantity: 4 }] });
    expect(await available(paracetamolId)).toBe(before - 4);
    const detail = await h.expectOk(await h.call(owner, `/api/v1/pharmacy/sales/${sale.sale.id}`));
    expect(detail.sale.lines[0].allocations).toEqual([expect.objectContaining({ lotNumber: `PARA-SOON-${run}`, quantity: 4 })]);
    const movements = await asOwner<any[]>((tx) => tx`
      select count(*)::int as n, sum(quantity)::float8 as quantity from inventory_movements where reference_id = ${sale.sale.saleNumber}
    `);
    expect(movements[0]).toMatchObject({ n: 1, quantity: 4 });
  });

  it("refuses more than the counter holds (8)", async () => {
    const refused = await sell(operator, { lines: [{ itemId: scarceId, quantity: 6 }] }, 409);
    expect(refused.error.message).toMatch(/Insufficient available stock/);
  });

  it("never sells an expired lot (9)", async () => {
    const expiredItem = await createProduct("EXP", { sellingPrice: 300 });
    await receive(expiredItem, `EXP-${run}`, 10);
    await asOwner((tx) => tx`update inventory_lots set expires_on = current_date - 1 where lot_number = ${`EXP-${run}`} and tenant_id = ${tenantId}`);
    expect(await available(expiredItem)).toBe(0);
    await sell(operator, { lines: [{ itemId: expiredItem, quantity: 1 }] }, 409);
  });

  it("lets exactly one of two concurrent sales take the last units (16)", async () => {
    const item = await createProduct("RACE", { sellingPrice: 100 });
    await receive(item, `RACE-${run}`, 5);
    const attempt = () => h.call(operator, "/api/v1/pharmacy/sales", {
      method: "POST", idempotencyKey: crypto.randomUUID(),
      body: JSON.stringify({ locationId, currency: "UGX", priceBasis: "item", paymentMethod: "cash", amountTendered: 1000, lines: [{ itemId: item, quantity: 3 }] }),
    });
    const statuses = (await Promise.all([attempt(), attempt()])).map((response) => response.status).sort();
    expect(statuses).toEqual([201, 409]);
    expect(await available(item)).toBe(2);
  });
});

describe("Drugshop POS payment", () => {
  it("records cash received and change, and refuses underpayment (13)", async () => {
    const sale = await sell(operator, { amountTendered: 2000, lines: [{ itemId: orsId, quantity: 1 }] });
    expect(sale.sale).toMatchObject({ total: 1200, amountTendered: 2000, change: 800 });
    const short = await sell(operator, { amountTendered: 1000, lines: [{ itemId: orsId, quantity: 1 }] }, 422);
    expect(short.error.message).toMatch(/less than the total/);
    const missing = await sell(operator, { amountTendered: undefined, lines: [{ itemId: orsId, quantity: 1 }] }, 422);
    expect(missing.error.message).toMatch(/cash received/);
  });

  it("requires a confirmed, unused reference for Mobile Money (14)", async () => {
    const reference = `MM-${run}`;
    const unconfirmed = await sell(operator, { paymentMethod: "mobile-money", paymentReference: reference, amountTendered: undefined, lines: [{ itemId: orsId, quantity: 1 }] }, 422);
    expect(unconfirmed.error.message).toMatch(/Confirm that the payment was received/);
    await sell(operator, { paymentMethod: "mobile-money", paymentConfirmed: true, amountTendered: undefined, lines: [{ itemId: orsId, quantity: 1 }] }, 422);
    const sale = await sell(operator, { paymentMethod: "mobile-money", paymentReference: reference, paymentConfirmed: true, amountTendered: undefined, lines: [{ itemId: orsId, quantity: 1 }] });
    const detail = await h.expectOk(await h.call(owner, `/api/v1/pharmacy/sales/${sale.sale.id}`));
    expect(detail.sale.paymentConfirmedBy).toBe(operatorId);
    const reused = await sell(operator, { paymentMethod: "mobile-money", paymentReference: ` ${reference.toLowerCase()} `, paymentConfirmed: true, amountTendered: undefined, lines: [{ itemId: orsId, quantity: 1 }] }, 409);
    expect(reused.error.message).toMatch(/already used/);
  });

  it("replays a retried checkout instead of selling twice (15, 25)", async () => {
    const key = crypto.randomUUID();
    const before = await available(orsId);
    const first = await sell(operator, { lines: [{ itemId: orsId, quantity: 2 }] }, 201, key);
    // The same submit sent again, as after a lost response or a page reload.
    const retry = await sell(operator, { lines: [{ itemId: orsId, quantity: 2 }] }, 200, key);
    expect(retry.replayed).toBe(true);
    expect(retry.sale.id).toBe(first.sale.id);
    expect(await available(orsId)).toBe(before - 2);
  });
});

describe("Drugshop POS receipts, history and returns", () => {
  let saleId = "";
  let saleNumber = "";

  it("issues a receipt with the shop's details, items and payment (19)", async () => {
    const sale = await sell(operator, { amountTendered: 3000, lines: [{ itemId: paracetamolId, quantity: 2 }, { itemId: orsId, quantity: 1 }] });
    saleId = sale.sale.id;
    saleNumber = sale.sale.saleNumber;
    const { receipt } = await h.expectOk(await h.call(operator, `/api/v1/pharmacy/sales/${saleId}/receipt`));
    expect(receipt.facility.name).toMatch(/Synthetic POS Drugshop/);
    expect(receipt.facility.licence).toBe(`NDA-POS-${run}`);
    expect(receipt.receiptNumber).toBe(saleNumber);
    expect(receipt.sale).toMatchObject({ saleNumber, paymentMethod: "cash", cashierName: expect.any(String), locationName: "Front counter" });
    expect(Number(receipt.sale.amountTendered)).toBe(3000);
    expect(Number(receipt.sale.changeGiven)).toBe(800);
    expect(receipt.sale.lines).toHaveLength(2);
  });

  it("finds sales by receipt number, product and payment method, and limits an operator to their own (20)", async () => {
    const byNumber = await h.expectOk(await h.call(owner, `/api/v1/pharmacy/sales?q=${saleNumber}`));
    expect(byNumber.sales.map((sale: any) => sale.id)).toEqual([saleId]);
    const byProduct = await h.expectOk(await h.call(owner, `/api/v1/pharmacy/sales?q=${encodeURIComponent(`DSP-PARA-${run}`.toLowerCase())}`));
    expect(byProduct.sales.some((sale: any) => sale.id === saleId)).toBe(true);
    const byMethod = await h.expectOk(await h.call(owner, "/api/v1/pharmacy/sales?paymentMethod=mobile-money"));
    expect(byMethod.sales.every((sale: any) => sale.paymentMethod === "mobile-money")).toBe(true);

    const ownerSale = await sell(owner, { lines: [{ itemId: orsId, quantity: 1 }] });
    const operatorView = await h.expectOk(await h.call(operator, "/api/v1/pharmacy/sales"));
    expect(operatorView.ownSalesOnly).toBe(true);
    expect(operatorView.sales.some((sale: any) => sale.id === ownerSale.sale.id)).toBe(false);
    expect((await h.call(operator, `/api/v1/pharmacy/sales/${ownerSale.sale.id}`)).status).toBe(404);
    const auditorView = await h.expectOk(await h.call(auditor, "/api/v1/pharmacy/sales"));
    expect(auditorView.ownSalesOnly).toBe(false);
    expect(auditorView.sales.some((sale: any) => sale.id === ownerSale.sale.id)).toBe(true);
  });

  it("returns part of a sale, restocking only resaleable goods, and refunds in proportion (21)", async () => {
    const detail = await h.expectOk(await h.call(owner, `/api/v1/pharmacy/sales/${saleId}`));
    const para = detail.sale.lines.find((line: any) => line.itemId === paracetamolId);
    const ors = detail.sale.lines.find((line: any) => line.itemId === orsId);
    const paraBefore = await available(paracetamolId);
    const orsBefore = await available(orsId);

    const key = crypto.randomUUID();
    const returned = await h.post(operator, `/api/v1/pharmacy/sales/${saleId}/returns`, {
      reason: "Customer bought the wrong pack", refundMethod: "cash",
      lines: [{ saleLineId: para.id, quantity: 1, condition: "resaleable" }, { saleLineId: ors.id, quantity: 1, condition: "damaged" }],
    }, 201, key);
    expect(returned.return.refundAmount).toBe(1700);
    expect(await available(paracetamolId)).toBe(paraBefore + 1);
    expect(await available(orsId)).toBe(orsBefore);
    const replay = await h.post(operator, `/api/v1/pharmacy/sales/${saleId}/returns`, {
      reason: "Customer bought the wrong pack", refundMethod: "cash", lines: [{ saleLineId: para.id, quantity: 1, condition: "resaleable" }],
    }, 200, key);
    expect(replay.replayed).toBe(true);

    const tooMany = await h.post(operator, `/api/v1/pharmacy/sales/${saleId}/returns`, {
      reason: "Second return attempt", refundMethod: "cash", lines: [{ saleLineId: para.id, quantity: 2, condition: "resaleable" }],
    }, 409);
    expect(tooMany.error.message).toMatch(/only 1 can still be returned/);

    const voided = await h.post(owner, `/api/v1/pharmacy/sales/${saleId}/void`, { reason: "Attempt to void after a return" }, 409);
    expect(voided.error.message).toMatch(/already returned/);

    const after = await h.expectOk(await h.call(owner, `/api/v1/pharmacy/sales/${saleId}`));
    expect(after.sale.status).toBe("completed");
    expect(after.sale.returns).toHaveLength(1);
    expect(after.sale.lines.find((line: any) => line.id === para.id).returnedQuantity).toBe(1);
  });

  it("refuses a return from a role that may not accept one (23)", async () => {
    await h.post(auditor, `/api/v1/pharmacy/sales/${saleId}/returns`, {
      reason: "Auditor should not do this", refundMethod: "none", lines: [{ saleLineId: crypto.randomUUID(), quantity: 1, condition: "resaleable" }],
    }, 403);
    await sell(auditor, { lines: [{ itemId: orsId, quantity: 1 }] }, 403);
  });

  it("reports gross and net sales, returns, operators, methods and categories", async () => {
    const report = await h.expectOk(await h.call(owner, "/api/v1/pharmacy/reports/sales"));
    expect(report.totals.returns).toBe(1700);
    expect(report.totals.netAfterReturns).toBe(report.totals.netSales - 1700);
    expect(report.byOperator.length).toBeGreaterThanOrEqual(2);
    expect(report.byPaymentMethod.map((row: any) => row.paymentMethod)).toEqual(expect.arrayContaining(["cash", "mobile-money"]));
    expect(report.byCategory.map((row: any) => row.category)).toEqual(expect.arrayContaining(["Analgesics", "Rehydration"]));
    expect(report.movement.find((row: any) => row.itemCode === `DSP-PARA-${run}`).restocked).toBe(1);
    const operatorReport = await h.expectOk(await h.call(operator, "/api/v1/pharmacy/reports/sales"));
    expect(operatorReport.ownSalesOnly).toBe(true);
    expect(operatorReport.byOperator).toHaveLength(1);
  });

  it("keeps one Drugshop's sales out of another workspace (22)", async () => {
    expect((await h.call(otherTenantPharmacist, `/api/v1/pharmacy/sales/${saleId}`)).status).toBe(404);
    expect((await h.call(otherTenantPharmacist, `/api/v1/pharmacy/sales/${saleId}/receipt`)).status).toBe(404);
    const list = await h.expectOk(await h.call(otherTenantPharmacist, `/api/v1/pharmacy/sales?q=${saleNumber}`));
    expect(list.sales.some((sale: any) => sale.id === saleId)).toBe(false);
    await h.post(otherTenantPharmacist, `/api/v1/pharmacy/sales/${saleId}/returns`, {
      reason: "Cross-tenant return attempt", refundMethod: "none", lines: [{ saleLineId: crypto.randomUUID(), quantity: 1, condition: "resaleable" }],
    }, 404);
  });
});

describe("prescription controls are unchanged", () => {
  it("still refuses a prescription-only product at a Drugshop (11)", async () => {
    const rx = await createProduct("RX", { prescriptionOnly: true, dispensingScope: "prescription-only", sellingPrice: 900 });
    await receive(rx, `RX-${run}`, 5);
    const refused = await sell(owner, { lines: [{ itemId: rx, quantity: 1 }] }, 403);
    expect(refused.error.code).toBe("dispensing_not_permitted");
  });

  it("requires a prescription and the patient for a prescription-only sale in a pharmacy (11, 12)", async () => {
    const admin = await h.login("admin@medveris.local");
    const location = await h.post(admin, "/api/v1/inventory/locations", { code: `RXP-${run}`, name: "Pharmacy counter", locationType: "department-store" });
    const item = await h.post(admin, "/api/v1/inventory/items", {
      itemCode: `RXP-${run}`, name: `Pharmacy Rx ${run}`, category: "Pharmacy", classification: "consumable", baseUnit: "tablet",
      criticality: "standard", lotTracked: true, expiryTracked: true, unitCost: 100, currency: "UGX", sellingPrice: 1000, taxRate: 0,
      prescriptionOnly: true, units: [{ unit: "tablet", conversionFactor: 1, isBase: true, purchasingUnit: true, issuingUnit: true }],
    });
    await h.post(otherTenantPharmacist, "/api/v1/inventory/receipts", {
      locationId: location.location.id, itemId: item.item.id, lotNumber: `RXP-${run}`, expiresOn: later, supplier: "Synthetic wholesaler",
      receiptReference: `GRN-RXP-${run}`, quantity: 10, unit: "tablet", reason: "Synthetic pharmacy stock",
    });
    const base = { locationId: location.location.id, currency: "UGX", priceBasis: "item", paymentMethod: "cash", amountTendered: 5000, lines: [{ itemId: item.item.id, quantity: 1 }] };
    const noPrescription = await h.post(otherTenantPharmacist, "/api/v1/pharmacy/sales", base, 422, crypto.randomUUID());
    expect(noPrescription.error.message).toMatch(/requires a valid prescription/);
    const unknownReference = await h.post(otherTenantPharmacist, "/api/v1/pharmacy/sales", { ...base, prescriptionReference: `RX-NOPE-${run}` }, 422, crypto.randomUUID());
    expect(unknownReference.error.message).toMatch(/prescription reference was not found/);
  });
});
