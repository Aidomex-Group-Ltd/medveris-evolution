import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql } from "@medveris/db";
import { createHarness, type Session } from "./support.js";

/**
 * Bulk price-list import (migration 203): chunked rows, preview, commit into a DRAFT list, the four
 * import modes, the reference/operational split, billing visibility, and tenant isolation.
 *
 * One synthetic GLOBAL item (catalog_item + master_prices, written by the migration role) proves
 * that an imported row with a catalogue code is linked to it and, once published and approved,
 * prices that item for this facility only. Lists created here are archived afterwards.
 */
const ENTEBBE_TENANT = "22222222-2222-4222-8222-222222222222";
const ENTEBBE_SLUG = "entebbe-family";

const migrationUrl = process.env.MIGRATION_DATABASE_URL;
if (!migrationUrl) throw new Error("MIGRATION_DATABASE_URL is required for price-list import tests");
const migrationSql = createSql(migrationUrl, { max: 1 });
const h = createHarness("price-list-import");

const run = crypto.randomUUID().slice(0, 8).toUpperCase();
const globalCode = `T203-GLB-${run}`;
const today = new Date().toISOString().slice(0, 10);

let admin: Session;
let finance: Session;
let pharmacist: Session;
let entebbeAdmin: Session;
let adminUserId: string;
const createdLists: string[] = [];

function rows(values: Record<string, unknown>[], start = 2) {
  return values.map((value, index) => ({ rowNumber: start + index, values: value }));
}

const FILE_ROWS = rows([
  { code: globalCode, name: `Synthetic consultation ${run}`, category: "Outpatient", unit: "Visit", price: "25,000" },
  { code: `LAB-${run}`, name: "Malaria RDT", category: "Laboratory", unit: "Test", price: 5000 },
  { code: `LAB2-${run}`, name: "Full blood count", category: "Laboratory", unit: "Test", price: "" },
  { code: `lab-${run.toLowerCase()}`, name: "Malaria RDT (repeat)", category: "Laboratory", unit: "Test", price: 6000 },
  { code: `IMG-${run}`, name: "=HYPERLINK(\"http://x\")", category: "Imaging", unit: "Film", price: "12,5" },
]);

async function start(session: Session, body: Record<string, unknown>, status = 201) {
  return h.post(session, "/api/v1/global-catalogue/imports", {
    effectiveFrom: today,
    currency: "UGX",
    idempotencyKey: `t203-${crypto.randomUUID()}`,
    fileName: "tariff.xlsx",
    sheetName: "Prices",
    ...body,
  }, status);
}

async function upload(session: Session, importId: string, chunk: unknown[], status = 200) {
  return h.post(session, `/api/v1/global-catalogue/imports/${importId}/rows`, { rows: chunk }, status);
}

async function validate(session: Session, importId: string, status = 200) {
  return h.post(session, `/api/v1/global-catalogue/imports/${importId}/validate`, {}, status);
}

async function commit(session: Session, importId: string, body: Record<string, unknown> = {}, status = 200) {
  return h.post(session, `/api/v1/global-catalogue/imports/${importId}/commit`, body, status);
}

async function list(session: Session, id: string) {
  return h.expectOk(await h.call(session, `/api/v1/global-catalogue/lists/${id}`));
}

async function publish(session: Session, id: string) {
  for (const action of ["validate", "submit", "approve", "publish"] as const) {
    await h.post(session, `/api/v1/global-catalogue/lists/${id}/transition`, { action }, 200);
  }
}

/** Import FILE_ROWS as a new list and commit, leaving out the two problem rows. */
async function importNewList(code: string) {
  const started = await start(admin, { mode: "create", listCode: code, listName: `Imported ${code}`, expectedRows: FILE_ROWS.length });
  await upload(admin, started.import.id, FILE_ROWS.slice(0, 3));
  await upload(admin, started.import.id, FILE_ROWS.slice(3));
  await validate(admin, started.import.id);
  const done = await commit(admin, started.import.id, { skipProblemRows: true });
  createdLists.push(done.import.resultPriceListId);
  return done.import;
}

/**
 * master_prices is FORCE RLS and its write policy needs a platform operator, which the migration
 * role is not on CI or hosted databases. Like migration 200, write as the table owner: lift FORCE
 * inside one transaction and restore it before commit.
 */
async function asMasterPricesOwner(work: (tx: typeof migrationSql) => Promise<unknown>) {
  await migrationSql.begin(async (tx) => {
    await tx`alter table master_prices no force row level security`;
    await work(tx as unknown as typeof migrationSql);
    await tx`alter table master_prices force row level security`;
  });
}

beforeAll(async () => {
  admin = await h.login("admin@medveris.local");
  finance = await h.login("finance@medveris.local");
  pharmacist = await h.login("pharmacist@medveris.local");
  entebbeAdmin = await h.login("admin@medveris.local", ENTEBBE_TENANT, { facilitySlug: ENTEBBE_SLUG });
  adminUserId = (await h.expectOk(await h.call(admin, "/api/v1/me"))).user.id;
  await migrationSql`
    insert into catalog_item (scope, item_type, item_code, name, category, dispensing_unit, pricing_basis, selling_price, needs_pricing)
    values ('GLOBAL', 'SERVICE', ${globalCode}, ${`Synthetic consultation ${run}`}, 'Consultation', 'Per visit', 'Market', 20000, false)
  `;
  await asMasterPricesOwner((tx) => tx`
    insert into master_prices (code, name, category, base_price, currency, created_by)
    values (${globalCode}, ${`Synthetic consultation ${run}`}, 'Consultation', 20000, 'UGX', ${adminUserId})
  `);
});

afterAll(async () => {
  for (const id of createdLists) {
    const current = await h.json(await h.call(admin, `/api/v1/global-catalogue/lists/${id}`));
    if (current?.list && current.list.status !== "ARCHIVED") {
      await h.call(admin, `/api/v1/global-catalogue/lists/${id}/transition`, { method: "POST", body: JSON.stringify({ action: "archive" }) });
    }
  }
  await asMasterPricesOwner((tx) => tx`delete from master_prices where code = ${globalCode}`).catch(() => undefined);
  await migrationSql`delete from catalog_item where item_code = ${globalCode}`;
  await migrationSql.end({ timeout: 5 });
  await h.sql.end({ timeout: 5 });
});

describe("import batches", () => {
  it("accepts rows in chunks, ignores a retried chunk, and previews outcomes before writing", async () => {
    const started = await start(admin, { mode: "create", listCode: `T203-A-${run}`, listName: "Preview only", expectedRows: FILE_ROWS.length });
    const id = started.import.id;
    expect(started.import).toMatchObject({ status: "uploading", expectedRows: 5, receivedRows: 0 });
    await upload(admin, id, FILE_ROWS.slice(0, 3));
    // Validating before every row has arrived is refused.
    await validate(admin, id, 409);
    const retried = await upload(admin, id, FILE_ROWS.slice(0, 3));
    expect(retried.import.receivedRows).toBe(3);
    await upload(admin, id, FILE_ROWS.slice(3));

    const preview = await validate(admin, id);
    expect(preview.import.summary).toMatchObject({ total: 5, valid: 3, invalid: 1, duplicates: 1, missingPrice: 1, new: 3 });
    const byRow = new Map(preview.issues.map((issue: { rowNumber: number }) => [issue.rowNumber, issue]));
    expect(byRow.get(5)).toMatchObject({ outcome: "duplicate" });
    expect(byRow.get(6)).toMatchObject({ outcome: "invalid" });
    expect(JSON.stringify(byRow.get(6))).toMatch(/ambiguous/);

    // Problem rows block the commit until the user confirms they are left out; nothing was written.
    const refused = await commit(admin, id, {}, 422);
    expect(JSON.stringify(refused)).toMatch(/invalid or duplicated/);
    const lists = await h.expectOk(await h.call(admin, "/api/v1/global-catalogue/lists"));
    expect(lists.lists.some((row: { code: string }) => row.code === `T203-A-${run}`)).toBe(false);
    await h.post(admin, `/api/v1/global-catalogue/imports/${id}/cancel`, {}, 200);
    await commit(admin, id, { skipProblemRows: true }, 409);
  });

  it("returns the same batch for a repeated start with the same idempotency key", async () => {
    const key = `t203-key-${run}`;
    const first = await start(admin, { mode: "create", listCode: `T203-K-${run}`, listName: "Key", expectedRows: 1, idempotencyKey: key });
    const second = await start(admin, { mode: "create", listCode: `T203-K-${run}`, listName: "Key", expectedRows: 1, idempotencyKey: key }, 200);
    expect(second.import.id).toBe(first.import.id);
  });

  it("commits into a DRAFT list with reference lines for unpriced rows and links catalogue codes", async () => {
    const done = await importNewList(`T203-B-${run}`);
    expect(done).toMatchObject({ status: "committed", summary: expect.objectContaining({ new: 3, problemRowsSkipped: 2 }) });
    const { list: created, items } = await list(admin, done.resultPriceListId);
    expect(created).toMatchObject({ status: "DRAFT", sourceType: "import" });
    expect(items).toHaveLength(3);
    const byCode = new Map(items.map((item: { sourceItemCode: string }) => [item.sourceItemCode, item]));
    expect(byCode.get(globalCode)).toMatchObject({ masterPriceCode: globalCode, price: "25000.00", pricingClass: "approved_operational", approvalStatus: "pending" });
    expect(byCode.get(`LAB2-${run}`)).toMatchObject({ masterPriceCode: null, price: "0.00", pricingClass: "indicative_reference" });

    // A second commit is a replay, not a second list.
    const again = await commit(admin, done.id);
    expect(again).toMatchObject({ replay: true, import: { resultPriceListId: done.resultPriceListId } });

    // The error report keeps the problem rows and neutralises formula-like cells.
    const report = await h.call(admin, `/api/v1/global-catalogue/imports/${done.id}/report?outcome=invalid`);
    expect(report.headers.get("content-type")).toMatch(/text\/csv/);
    const csv = await report.text();
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).not.toMatch(/(^|,)=HYPERLINK/m);

    const history = await h.expectOk(await h.call(finance, "/api/v1/global-catalogue/imports"));
    expect(history.imports.map((row: { id: string }) => row.id)).toContain(done.id);
  });

  it("publishing approves operational lines only, and the published price reaches billing for this facility", async () => {
    const done = await importNewList(`T203-C-${run}`);
    const listId = done.resultPriceListId;
    await publish(admin, listId);
    const { items } = await list(admin, listId);
    const byCode = new Map(items.map((item: { sourceItemCode: string }) => [item.sourceItemCode, item]));
    expect(byCode.get(globalCode)).toMatchObject({ approvalStatus: "approved" });
    expect(byCode.get(`LAB2-${run}`)).toMatchObject({ approvalStatus: "pending", pricingClass: "indicative_reference" });

    const kampala = (await h.expectOk(await h.call(admin, `/api/v1/global-catalogue/items/${globalCode}`))).item;
    expect(kampala).toMatchObject({ price: 25000, priceSource: "price_list" });
    const entebbe = (await h.expectOk(await h.call(entebbeAdmin, `/api/v1/global-catalogue/items/${globalCode}`))).item;
    expect(entebbe).toMatchObject({ price: 20000, priceSource: "global" });

    // A published list is never changed in place by an import.
    await start(admin, { mode: "update_matching", targetPriceListId: listId, expectedRows: 1 }).then(async (batch) => {
      await upload(admin, batch.import.id, rows([{ code: globalCode, name: `Synthetic consultation ${run}`, category: "Outpatient", unit: "Visit", price: 1 }]));
      await validate(admin, batch.import.id, 409);
    });

    // A new version copies the published list into a draft, applies the file, and leaves the original alone.
    const version = await start(admin, { mode: "new_version", targetPriceListId: listId, listCode: `T203-C2-${run}`, listName: "Version 2", expectedRows: 2 });
    await upload(admin, version.import.id, rows([
      { code: globalCode, name: `Synthetic consultation ${run}`, category: "Outpatient", unit: "Visit", price: 30000 },
      { code: `NEW-${run}`, name: "Physiotherapy session", category: "Rehabilitation", unit: "Session", price: 40000 },
    ]));
    const versionPreview = await validate(admin, version.import.id);
    expect(versionPreview.import.summary).toMatchObject({ updated: 1, new: 1 });
    const versionDone = await commit(admin, version.import.id);
    createdLists.push(versionDone.import.resultPriceListId);
    const next = await list(admin, versionDone.import.resultPriceListId);
    expect(next.list).toMatchObject({ status: "DRAFT", supersedesPriceListId: listId });
    expect(next.items).toHaveLength(4);
    const nextByCode = new Map(next.items.map((item: { sourceItemCode: string }) => [item.sourceItemCode, item]));
    expect(nextByCode.get(globalCode)).toMatchObject({ price: "30000.00", approvalStatus: "pending" });
    const original = await list(admin, listId);
    expect(original.list.status).toBe("PUBLISHED");
    expect(original.items.find((item: { sourceItemCode: string }) => item.sourceItemCode === globalCode).price).toBe("25000.00");
    expect((await h.expectOk(await h.call(admin, `/api/v1/global-catalogue/items/${globalCode}`))).item.price).toBe(25000);
  });

  it("adds missing items to a draft without touching lines it already has", async () => {
    const done = await importNewList(`T203-D-${run}`);
    const batch = await start(admin, { mode: "add_missing", targetPriceListId: done.resultPriceListId, expectedRows: 2 });
    await upload(admin, batch.import.id, rows([
      { code: `LAB-${run}`, name: "Malaria RDT", category: "Laboratory", unit: "Test", price: 9999 },
      { code: `XR-${run}`, name: "Chest X-ray", category: "Imaging", unit: "Film", price: 35000 },
    ]));
    expect((await validate(admin, batch.import.id)).import.summary).toMatchObject({ new: 1, skipped: 1 });
    await commit(admin, batch.import.id);
    const { items } = await list(admin, done.resultPriceListId);
    expect(items).toHaveLength(4);
    expect(items.find((item: { sourceItemCode: string }) => item.sourceItemCode === `LAB-${run}`).price).toBe("5000.00");
  });
});

describe("access", () => {
  it("keeps imports inside the facility and away from roles that do not maintain prices", async () => {
    const started = await start(admin, { mode: "create", listCode: `T203-E-${run}`, listName: "Private", expectedRows: 1 });
    expect((await h.call(entebbeAdmin, `/api/v1/global-catalogue/imports/${started.import.id}`)).status).toBe(404);
    const entebbeHistory = await h.expectOk(await h.call(entebbeAdmin, "/api/v1/global-catalogue/imports"));
    expect(entebbeHistory.imports.map((row: { id: string }) => row.id)).not.toContain(started.import.id);
    await upload(entebbeAdmin, started.import.id, rows([{ name: "X", category: "Y", price: 1 }]), 404);
    expect((await h.call(pharmacist, "/api/v1/global-catalogue/imports")).status).toBe(403);
    await start(pharmacist, { mode: "create", listCode: `T203-F-${run}`, listName: "No", expectedRows: 1 }, 403);
  });
});
