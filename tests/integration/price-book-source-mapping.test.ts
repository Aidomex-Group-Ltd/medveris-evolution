import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createSql } from "@medveris/db";
import { createHarness, KAMPALA_TENANT, type Session } from "./support.js";

/**
 * Regression tests for the price-book insert mapping.
 *
 * The INSERT statement once bound `source_scope` to the catalogue UUID and `catalog_item_id` to the
 * source code. A UUID in `source_scope` broke any report or export that grouped rows by source scope,
 * and the code/UUID pair was swapped in the other direction. These tests read the stored row and
 * assert the three columns independently.
 *
 * The API's own connections run under row-level security, so the row is read with the harness pool and
 * the tenant context the app sets, not with the migration role.
 */
const h = createHarness("price-book-source-mapping");
const ownerSql = createSql(process.env.MIGRATION_DATABASE_URL!, { max: 2 });
const stamp = Date.now();

let admin: Session;
let catalogItemId = "";
let catalogCode = "";
let importCode = "";
let importCatalogItemId = "";

beforeAll(async () => {
  admin = await h.login("admin@medveris.local");
  // Insert a fresh GLOBAL catalogue item so the import assertions are deterministic and do not
  // depend on rows another test may already have imported.
  catalogCode = `PBXCAT-${stamp}`;
  importCode = `PBXIMP-${stamp}`;
  const inserted = await ownerSql`
    insert into catalog_item
      (id, scope, item_type, category, item_code, name, min_level, dosage_form, strength,
       dispensing_unit, pack_presentation, selling_price, pricing_basis, is_active,
       catalog_version_id, effective_from, effective_to)
    values
      (${randomUUID()}, 'GLOBAL', 'MEDICINE', 'Medicines', ${catalogCode},
       ${`Import probe medicine ${stamp}`}, 'HC IV', 'tablet', '500 mg', 'tablet', '1',
       500, 'Market', true,
       (select id from catalog_version where is_current order by released_at desc limit 1),
       current_date, null)
    returning id
  `;
  catalogItemId = String(inserted[0]!.id);
  const inserted2 = await ownerSql`
    insert into catalog_item
      (id, scope, item_type, category, item_code, name, min_level, dosage_form, strength,
       dispensing_unit, pack_presentation, selling_price, pricing_basis, is_active,
       catalog_version_id, effective_from, effective_to)
    values
      (${randomUUID()}, 'GLOBAL', 'MEDICINE', 'Medicines', ${importCode},
       ${`Import probe medicine ${stamp}`}, 'HC IV', 'tablet', '500 mg', 'tablet', '1',
       500, 'Market', true,
       (select id from catalog_version where is_current order by released_at desc limit 1),
       current_date, null)
    returning id
  `;
  importCatalogItemId = String(inserted2[0]!.id);
});

afterAll(async () => {
  await ownerSql`delete from facility_price_book_items where tenant_id = ${KAMPALA_TENANT} and sku like ${`PBX-%`}`;
  await ownerSql`delete from catalog_item where item_code = ${catalogCode} or id = ${catalogItemId}`;
  await ownerSql`delete from facility_price_book_items where tenant_id = ${KAMPALA_TENANT} and catalog_item_id = ${importCatalogItemId}`;
  await ownerSql`delete from catalog_item where item_code = ${importCode} or id = ${importCatalogItemId}`;
  await ownerSql.end({ timeout: 5 });
  await h.sql.end({ timeout: 5 });
});

async function findItem(sku: string) {
  const listed = await h.expectOk(await h.call(admin, `/api/v1/price-book?q=${encodeURIComponent(sku)}`));
  const row = listed.items.find((candidate: { sku: string }) => candidate.sku === sku);
  expect(row).toBeDefined();
  return {
    sourceScope: row.sourceScope as string | null,
    sourceItemCode: row.sourceItemCode as string | null,
    catalogItemId: row.catalogItemId as string | null,
  };
}

describe("price book insert source mapping", () => {
  it("stores the scope, the source code and the catalogue UUID in their own columns", async () => {
    await h.post(admin, "/api/v1/price-book/items", {
      sku: `PBX-CAT-${stamp}`,
      name: `Source mapping medicine ${stamp}`,
      category: "Medicines",
      dispensingUnit: "tablet",
      strength: "500 mg",
      dosageForm: "tablet",
      sellingPrice: 1000,
      catalogItemId,
      sourceItemCode: catalogCode,
    });

    const row = await findItem(`PBX-CAT-${stamp}`);
    expect(row.sourceScope).toBe("GLOBAL");
    expect(row.sourceItemCode).toBe(catalogCode);
    expect(row.catalogItemId).toBe(catalogItemId);
  });

  it("never puts a catalogue UUID in source_scope for a linked item", async () => {
    const row = await findItem(`PBX-CAT-${stamp}`);
    expect(row.sourceScope).not.toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-/i);
    expect(row.catalogItemId).not.toBe(row.sourceItemCode);
  });

  it("leaves a facility-only item with empty source columns", async () => {
    await h.post(admin, "/api/v1/price-book/items", {
      sku: `PBX-LOCAL-${stamp}`,
      name: `Facility only item ${stamp}`,
      category: "Other Facility Services",
      sellingPrice: 250,
    });

    const row = await findItem(`PBX-LOCAL-${stamp}`);
    expect(row.sourceScope).toBeNull();
    expect(row.sourceItemCode).toBeNull();
    expect(row.catalogItemId).toBeNull();
  });

  it("imports a global catalogue item with the scope, code and UUID intact", async () => {
    const importTerm = `Import probe medicine ${stamp}`;
    const result = await h.expectOk(await h.call(admin, "/api/v1/price-book/import", { method: "POST", body: JSON.stringify({ q: importTerm, limit: 50 }) }));
    expect(result.imported).toBe(1);

    const listed = await h.expectOk(await h.call(admin, `/api/v1/price-book?q=${encodeURIComponent(importTerm)}`));
    const imported = listed.items.find((row: { sourceItemCode: string }) => row.sourceItemCode === importCode);
    expect(imported).toBeDefined();
    expect(imported.sourceScope).toBe("GLOBAL");
    expect(imported.catalogItemId).toBe(importCatalogItemId);
    expect(imported.status).toBe("draft");
    expect(imported.sellingPrice).toBeNull();
  });

  it("does not duplicate an item when the same catalogue item is imported twice", async () => {
    const second = await h.expectOk(await h.call(admin, "/api/v1/price-book/import", { method: "POST", body: JSON.stringify({ q: importCode, limit: 50 }) }));
    expect(second.imported).toBe(0);
    const rows = await ownerSql<Array<{ n: number }>>`
      select count(*)::int as n from facility_price_book_items
       where tenant_id = ${KAMPALA_TENANT} and catalog_item_id = ${importCatalogItemId}
    `;
    expect(rows[0]!.n).toBe(1);
  });
});
