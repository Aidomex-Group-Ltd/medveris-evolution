import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql } from "@medveris/db";
import { createHarness, type Session } from "./support.js";

/**
 * Bulk stock import: a facility adds global catalogue items (or its own CSV rows) to its stock items
 * in one request, with optional opening quantities. Re-running never duplicates, one bad row saves
 * nothing, and another tenant is never affected.
 */
const ENTEBBE_TENANT = "22222222-2222-4222-8222-222222222222"; // admin@ is facility_admin here too
const ENTEBBE_SLUG = "entebbe-family";

const migrationUrl = process.env.MIGRATION_DATABASE_URL;
if (!migrationUrl) throw new Error("MIGRATION_DATABASE_URL is required for inventory import tests");
const migrationSql = createSql(migrationUrl, { max: 1 });
const h = createHarness("inventory-import");

const suffix = crypto.randomUUID().slice(0, 8).toUpperCase();
const medicine = `T202-MED-${suffix}`;
const supply = `T202-SUP-${suffix}`;
const unpriced = `T202-UNP-${suffix}`;
const service = `T202-SRV-${suffix}`;
const ownCode = `OWN-${suffix}`;

let admin: Session;
let entebbeAdmin: Session;
let nurse: Session;
let locationId: string;

async function importItems(session: Session, body: Record<string, unknown>) {
  return h.call(session, "/api/v1/inventory/items/import", { method: "POST", body: JSON.stringify(body) });
}

interface ItemRow { itemCode: string; catalogueCode: string | null; classification: string; sellingPrice: number; medicineName: string | null; dispensingScope: string }

/** This test's stock items as the tenant sees them (RLS hides them from the migration role). */
async function tenantItems(session: Session): Promise<ItemRow[]> {
  const body = await h.expectOk(await h.call(session, `/api/v1/inventory/items?q=${suffix.toLowerCase()}`));
  return (body.items as ItemRow[]).filter((row) => row.itemCode.endsWith(suffix)).sort((a, b) => a.itemCode.localeCompare(b.itemCode));
}

beforeAll(async () => {
  await migrationSql`
    insert into catalog_item (scope, item_type, item_code, name, category, dosage_form, strength, dispensing_unit,
                              pricing_basis, selling_price, needs_pricing)
    values ('GLOBAL', 'MEDICINE', ${medicine}, ${`Synthetic paracetamol ${suffix}`}, ${`Import test ${suffix}`}, 'Tablet', '500 mg', 'Tablet', 'Market', 200, false),
           ('GLOBAL', 'SUPPLY', ${supply}, ${`Synthetic gauze ${suffix}`}, ${`Import test ${suffix}`}, null, '10 cm', 'Roll', 'Market', 2500, false),
           ('GLOBAL', 'MEDICINE', ${unpriced}, ${`Synthetic unpriced tablet ${suffix}`}, ${`Import test ${suffix}`}, 'Tablet', '5 mg', 'Tablet', 'Market', 0, true),
           ('GLOBAL', 'SERVICE', ${service}, ${`Synthetic consultation ${suffix}`}, ${`Import test ${suffix}`}, null, null, 'Per visit', 'Market', 20000, false)
  `;
  admin = await h.login("admin@medveris.local");
  entebbeAdmin = await h.login("admin@medveris.local", ENTEBBE_TENANT, { facilitySlug: ENTEBBE_SLUG });
  nurse = await h.login("nurse@medveris.local");
  const location = await h.post(admin, "/api/v1/inventory/locations", { code: `IMP-${suffix}`, name: `Import store ${suffix}`, locationType: "central-store" });
  locationId = location.location.id;
});

afterAll(async () => {
  await migrationSql`delete from catalog_item where item_code in (${medicine}, ${supply}, ${unpriced}, ${service})`;
  await migrationSql.end({ timeout: 5 });
  await h.sql.end({ timeout: 5 });
});

describe("bulk stock import", () => {
  it("previews a whole-catalogue import without writing anything", async () => {
    const preview = await h.expectOk(await importItems(admin, {
      source: "catalogue", catalogue: { types: ["MEDICINE", "SUPPLY"], category: `Import test ${suffix}` }, dryRun: true,
    }));
    expect(preview).toMatchObject({ dryRun: true, requested: 3, toCreate: 3, skippedExisting: 0, created: 0, unpriced: 1, errorCount: 0 });
    expect(await tenantItems(admin)).toHaveLength(0);
  });

  it("refuses the whole file when one row is invalid, and says which", async () => {
    const response = await importItems(admin, {
      source: "rows", rows: [{ catalogueCode: medicine }, { catalogueCode: service }, { catalogueCode: `MISSING-${suffix}` }],
    });
    expect(response.status).toBe(422);
    const body = await response.json() as { error: { details: { errors: { row: number; message: string }[] } } };
    expect(body.error.details.errors.map((row) => row.row)).toEqual([2, 3]);
    expect(await tenantItems(admin)).toHaveLength(0);
  });

  it("creates catalogue and own items with prices, medicine records and opening stock in one request", async () => {
    const result = await h.expectOk(await importItems(admin, {
      source: "rows", locationId,
      rows: [
        { catalogueCode: medicine, openingQuantity: 100 },
        { catalogueCode: supply },
        { itemCode: ownCode, name: `Own syringe ${suffix}`, category: "Syringes", baseUnit: "piece", sellingPrice: 500, openingQuantity: 40 },
      ],
    }), 201);
    expect(result).toMatchObject({ created: 3, withOpeningStock: 2, skippedExisting: 0 });

    const rows = await tenantItems(admin);
    expect(rows.map((row) => row.itemCode)).toEqual([ownCode, medicine, supply].sort());
    const byCode = Object.fromEntries(rows.map((row) => [row.itemCode, row]));
    expect(byCode[medicine]).toMatchObject({ catalogueCode: medicine, classification: "medicine", dispensingScope: "unverified" });
    expect(Number(byCode[medicine]!.sellingPrice)).toBe(200);
    expect(byCode[medicine]!.medicineName).toBe(`Synthetic paracetamol ${suffix}`);
    expect(byCode[supply]).toMatchObject({ classification: "consumable", medicineName: null });
    expect(Number(byCode[ownCode]!.sellingPrice)).toBe(500);

    const stock = await h.expectOk(await h.call(admin, `/api/v1/inventory/stock?locationId=${locationId}`));
    const onHand = Object.fromEntries(stock.stock.map((row: { itemCode: string; onHand: number }) => [row.itemCode, Number(row.onHand)]));
    expect(onHand[medicine]).toBe(100);
    expect(onHand[ownCode]).toBe(40);
  });

  it("skips items the facility already holds, so a second run creates nothing", async () => {
    const again = await h.expectOk(await importItems(admin, {
      source: "catalogue", catalogue: { types: ["MEDICINE", "SUPPLY"], category: `Import test ${suffix}` },
    }), 201);
    expect(again).toMatchObject({ created: 1, skippedExisting: 2 });
    expect((await tenantItems(admin)).map((row) => row.itemCode)).toContain(unpriced);
    const third = await h.expectOk(await importItems(admin, {
      source: "catalogue", catalogue: { types: ["MEDICINE", "SUPPLY"], category: `Import test ${suffix}` },
    }));
    expect(third).toMatchObject({ created: 0, skippedExisting: 3 });
  });

  it("never touches another tenant, which imports its own copy independently", async () => {
    expect(await tenantItems(entebbeAdmin)).toHaveLength(0);
    const result = await h.expectOk(await importItems(entebbeAdmin, { source: "rows", rows: [{ catalogueCode: supply }] }), 201);
    expect(result.created).toBe(1);
    expect((await tenantItems(entebbeAdmin)).map((row) => row.itemCode)).toEqual([supply]);
    expect(await tenantItems(admin)).toHaveLength(4);
  });

  it("requires the catalogue-manage permission", async () => {
    const response = await importItems(nurse, { source: "rows", rows: [{ catalogueCode: medicine }], dryRun: true });
    expect(response.status).toBe(403);
  });
});
