import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql, withContext } from "@medveris/db";
import { createHarness, KAMPALA_TENANT, type Session } from "./support.js";

/**
 * Global catalogue as every tenant's price fallback, with tenant-only overrides (migration 199).
 *
 * Kampala and Entebbe are two tenants; admin@medveris.local is facility_admin in both, so one
 * account drives each side. Test items are synthetic GLOBAL rows with unique codes, written by the
 * migration role (tenants cannot write GLOBAL rows) and removed afterwards.
 */
const ENTEBBE_TENANT = "22222222-2222-4222-8222-222222222222";
const ENTEBBE_SLUG = "entebbe-family";

const migrationUrl = process.env.MIGRATION_DATABASE_URL;
if (!migrationUrl) throw new Error("MIGRATION_DATABASE_URL is required for catalogue tenant price tests");
const migrationSql = createSql(migrationUrl, { max: 1 });
const h = createHarness("catalog-tenant-prices");

const suffix = crypto.randomUUID().slice(0, 8).toUpperCase();
const overridden = `T199-OVR-${suffix}`;
const untouched = `T199-GLB-${suffix}`;
const freeItem = `T199-FREE-${suffix}`;
const GLOBAL_PRICE = 5000;

let kampalaAdmin: Session;
let entebbeAdmin: Session;
let kampalaFinance: Session;
let kampalaPharmacist: Session;
let adminUserId: string;

async function item(session: Session, code: string) {
  return (await h.expectOk(await h.call(session, `/api/v1/global-catalogue/items/${code}`))).item;
}

async function setPrice(session: Session, code: string, price: number) {
  return h.call(session, `/api/v1/global-catalogue/items/${code}/facility-price`, {
    method: "PUT",
    body: JSON.stringify({ price, reason: "integration test" }),
  });
}

beforeAll(async () => {
  await migrationSql`
    insert into catalog_item (scope, item_type, item_code, name, category, dosage_form, strength, dispensing_unit,
                              min_level, ven, pricing_basis, selling_price, needs_pricing)
    values ('GLOBAL', 'MEDICINE', ${overridden}, ${`Synthetic amoxicillin ${suffix}`}, 'Anti Infective Medicines', 'Capsule', '250 mg', 'Capsule', 'HC II', 'V', 'Market', ${GLOBAL_PRICE}, false),
           ('GLOBAL', 'SERVICE', ${untouched}, ${`Synthetic consultation ${suffix}`}, 'Consultation', null, null, 'Per visit', null, null, 'Market', 20000, false),
           ('GLOBAL', 'MEDICINE', ${freeItem}, ${`Synthetic donated ARV ${suffix}`}, 'Antiretrovirals', 'Tablet', '300 mg', 'Tablet', 'HC III', 'V', 'Free (GoU/donor)', 0, false)
  `;
  kampalaAdmin = await h.login("admin@medveris.local");
  entebbeAdmin = await h.login("admin@medveris.local", ENTEBBE_TENANT, { facilitySlug: ENTEBBE_SLUG });
  kampalaFinance = await h.login("finance@medveris.local");
  kampalaPharmacist = await h.login("pharmacist@medveris.local");
  adminUserId = (await h.expectOk(await h.call(kampalaAdmin, "/api/v1/me"))).user.id;
});

afterAll(async () => {
  await migrationSql`delete from catalog_item where item_code in (${overridden}, ${untouched}, ${freeItem})`;
  await migrationSql.end({ timeout: 5 });
  await h.sql.end({ timeout: 5 });
});

describe("global fallback", () => {
  it("shows every tenant the global price when it has none of its own", async () => {
    for (const session of [kampalaAdmin, entebbeAdmin, kampalaPharmacist]) {
      const row = await item(session, untouched);
      expect(row).toMatchObject({ code: untouched, price: 20000, globalPrice: 20000, priceSource: "global", currency: "UGX" });
    }
  });

  it("lists global items in search and in the medicine picker", async () => {
    const search = await h.expectOk(await h.call(kampalaPharmacist, `/api/v1/global-catalogue/search?q=${suffix}&type=MEDICINE`));
    expect(search.items.map((row: { code: string }) => row.code).sort()).toEqual([freeItem, overridden].sort());
    expect(search.total).toBe(2);
    // Every row comes from the same view the picker joins; the picker lists master_prices codes only.
    const categories = await h.expectOk(await h.call(kampalaPharmacist, "/api/v1/global-catalogue/categories?type=MEDICINE"));
    expect(categories.categories.some((row: { category: string }) => row.category === "Anti Infective Medicines")).toBe(true);
  });
});

describe("seeded global price list (migration 200)", () => {
  it("fills the medicine picker and the catalogue search for every tenant", async () => {
    for (const session of [kampalaPharmacist, entebbeAdmin]) {
      const picker = await h.expectOk(await h.call(session, "/api/v1/global-medicines/search?q=Paracetamol"));
      expect(picker.total).toBeGreaterThan(0);
      expect(picker.medicines[0]).toMatchObject({ priceSource: "global", currency: "UGX" });
      const catalogue = await h.expectOk(await h.call(session, "/api/v1/global-catalogue/search?q=Paracetamol&type=MEDICINE"));
      expect(catalogue.items.some((row: { code: string; minLevel: string | null }) => row.code.startsWith("PHM-") && row.minLevel)).toBe(true);
    }
  });

  it("prices seeded procedures and marks unpriced items as needing a price", async () => {
    const procedures = await h.expectOk(await h.call(kampalaPharmacist, "/api/v1/global-catalogue/search?type=SERVICE&needsPricing=false&limit=5"));
    expect(procedures.total).toBeGreaterThan(0);
    for (const row of procedures.items) expect(row.price).toBeGreaterThan(0);
    const unpriced = await h.expectOk(await h.call(kampalaPharmacist, "/api/v1/global-catalogue/search?type=MEDICINE&needsPricing=true&limit=5"));
    expect(unpriced.total).toBeGreaterThan(0);
  });
});

describe("tenant override", () => {
  it("applies a facility price to that facility only", async () => {
    const saved = await h.expectOk(await setPrice(kampalaAdmin, overridden, 6500));
    expect(saved.item).toMatchObject({ code: overridden, price: 6500, globalPrice: GLOBAL_PRICE, priceSource: "facility" });

    expect(await item(kampalaPharmacist, overridden)).toMatchObject({ price: 6500, priceSource: "facility" });
    expect(await item(entebbeAdmin, overridden)).toMatchObject({ price: GLOBAL_PRICE, priceSource: "global" });

    const global = await migrationSql`select selling_price from catalog_item where scope = 'GLOBAL' and item_code = ${overridden}`;
    expect(Number(global[0]!.sellingPrice)).toBe(GLOBAL_PRICE);
  });

  it("lets finance update the facility price and keeps one facility row per item", async () => {
    await h.expectOk(await setPrice(kampalaFinance, overridden, 7000));
    expect(await item(kampalaAdmin, overridden)).toMatchObject({ price: 7000, priceSource: "facility" });
    const rows = await migrationSql`select count(*)::int as n from catalog_item where scope = 'FACILITY' and facility_id = ${KAMPALA_TENANT} and item_code = ${overridden}`;
    expect(rows[0]!.n).toBe(1);
  });

  it("gives a second tenant an independent override", async () => {
    await h.expectOk(await setPrice(entebbeAdmin, overridden, 4500));
    expect(await item(entebbeAdmin, overridden)).toMatchObject({ price: 4500, priceSource: "facility" });
    expect(await item(kampalaAdmin, overridden)).toMatchObject({ price: 7000, priceSource: "facility" });
  });

  it("reverts to the global price for that tenant only", async () => {
    const reverted = await h.expectOk(await h.call(entebbeAdmin, `/api/v1/global-catalogue/items/${overridden}/facility-price`, { method: "DELETE" }));
    expect(reverted.item).toMatchObject({ price: GLOBAL_PRICE, priceSource: "global" });
    expect(await item(kampalaAdmin, overridden)).toMatchObject({ price: 7000, priceSource: "facility" });
    const again = await h.call(entebbeAdmin, `/api/v1/global-catalogue/items/${overridden}/facility-price`, { method: "DELETE" });
    expect(again.status).toBe(404);
  });

  it("prices several codes at once for this tenant", async () => {
    const batch = await h.expectOk(await h.call(kampalaPharmacist, `/api/v1/global-catalogue/prices?codes=${overridden},${untouched},NOPE-${suffix}`));
    const byCode = Object.fromEntries(batch.items.map((row: { code: string }) => [row.code, row]));
    expect(byCode[overridden]).toMatchObject({ price: 7000, priceSource: "facility" });
    expect(byCode[untouched]).toMatchObject({ price: 20000, priceSource: "global" });
    expect(batch.missing).toEqual([`NOPE-${suffix}`]);
  });

  it("refuses roles that may only read prices", async () => {
    const response = await setPrice(kampalaPharmacist, overridden, 1);
    expect(response.status).toBe(403);
    expect(await item(kampalaAdmin, overridden)).toMatchObject({ price: 7000 });
  });

  it("refuses to price a free (GoU/donor) item", async () => {
    const response = await setPrice(kampalaAdmin, freeItem, 1000);
    expect(response.status).toBe(422);
    expect(await item(kampalaAdmin, freeItem)).toMatchObject({ price: 0, isFreeItem: true, priceSource: "global" });
  });
});

describe("cross-tenant isolation (database RLS)", () => {
  const asEntebbeAdmin = <T>(fn: Parameters<typeof withContext<T>>[2]) =>
    withContext(h.sql, { tenantId: ENTEBBE_TENANT, userId: adminUserId, actorKind: "staff", roles: ["facility_admin"] }, fn);

  it("hides another tenant's facility price rows", async () => {
    const rows = await asEntebbeAdmin((tx) => tx`
      select item_code, scope from catalog_item where item_code = ${overridden}
    `);
    expect(rows.map((row) => row.scope)).toEqual(["GLOBAL"]);
  });

  it("cannot change another tenant's facility price", async () => {
    const updated = await asEntebbeAdmin((tx) => tx`
      update catalog_item set selling_price = 1 where scope = 'FACILITY' and facility_id = ${KAMPALA_TENANT} and item_code = ${overridden}
      returning id
    `);
    expect(updated).toHaveLength(0);
    const deleted = await asEntebbeAdmin((tx) => tx`
      delete from catalog_item where scope = 'FACILITY' and facility_id = ${KAMPALA_TENANT} and item_code = ${overridden} returning id
    `);
    expect(deleted).toHaveLength(0);
    expect(await item(kampalaAdmin, overridden)).toMatchObject({ price: 7000 });
  });

  it("cannot write a facility row for another tenant", async () => {
    await expect(asEntebbeAdmin((tx) => tx`
      insert into catalog_item (scope, facility_id, item_type, item_code, name, selling_price)
      values ('FACILITY', ${KAMPALA_TENANT}, 'MEDICINE', ${untouched}, 'Injected', 1)
    `)).rejects.toThrow(/row-level security/);
  });

  it("cannot change a global row", async () => {
    const updated = await asEntebbeAdmin((tx) => tx`
      update catalog_item set selling_price = 1 where scope = 'GLOBAL' and item_code = ${untouched} returning id
    `);
    expect(updated).toHaveLength(0);
    const rows = await migrationSql`select selling_price from catalog_item where scope = 'GLOBAL' and item_code = ${untouched}`;
    expect(Number(rows[0]!.sellingPrice)).toBe(20000);
  });

  it("refuses facility writes from a member without a price-maintaining role", async () => {
    const pharmacistId = (await h.expectOk(await h.call(kampalaPharmacist, "/api/v1/me"))).user.id;
    await expect(withContext(h.sql, { tenantId: KAMPALA_TENANT, userId: pharmacistId, actorKind: "staff", roles: ["pharmacist"] }, (tx) => tx`
      insert into catalog_item (scope, facility_id, item_type, item_code, name, selling_price)
      values ('FACILITY', ${KAMPALA_TENANT}, 'SERVICE', ${untouched}, 'Pharmacist price', 1)
    `)).rejects.toThrow(/row-level security/);
  });

  it("never shows another tenant's override through the effective price view", async () => {
    const rows = await asEntebbeAdmin((tx) => tx`
      select item_code, effective_price, price_source from v_effective_catalog_price where item_code = ${overridden}
    `);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ priceSource: "global" });
    expect(Number(rows[0]!.effectivePrice)).toBe(GLOBAL_PRICE);
  });
});
