import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql, withContext } from "@medveris/db";

// Tenant prefixes are the name's initials and must be unique; test leftovers can exhaust a fixed
// name's prefixes, so each run starts tenant names with three random initials.
const initials = () => Array.from({ length: 3 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26)) + "x").join(" ");

const url = process.env.DATABASE_URL;
const migrationUrl = process.env.MIGRATION_DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required for catalogue price history tests");
if (!migrationUrl) throw new Error("MIGRATION_DATABASE_URL is required for catalogue price history tests");

const sql = createSql(url, { max: 1 });
const migrationSql = createSql(migrationUrl, { max: 1 });

const facilityA = crypto.randomUUID();
const clinicianA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const adminA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

afterAll(async () => {
  await sql.end({ timeout: 5 });
  await migrationSql.end({ timeout: 5 });
});

beforeAll(async () => {
  await migrationSql.begin(async (tx) => {
    await tx`
      insert into catalog_version (version, is_current, notes)
      values ('MVR-UG-2026.11.0', false, 'Synthetic test version')
      on conflict (version) do nothing
    `;
    // Keep whichever version is current (the seeded global list, migration 200); only fill a gap.
    await tx`
      update catalog_version set is_current = true
       where version = 'MVR-UG-2026.11.0' and not exists (select 1 from catalog_version where is_current)
    `;
    await tx`
      insert into tenants (id, name, slug, facility_type, city, country, email,
        workspace_kind, service_category, ownership, level_status,
        enabled_modules, created_by)
      values (${facilityA}, ${`${initials()} Price History Facility A`}, ${crypto.randomUUID()}, 'hospital',
        'Kampala', 'UG', null, 'facility', 'hospital', 'public', 'not-yet-assigned',
        ARRAY[]::text[], ${adminA})
    `;
  });
  // Facility catalogue rows are written by an active facility_admin or finance member (migration 199).
  await withContext(migrationSql, { tenantId: facilityA, actorKind: "system", roles: ["facility_admin"] }, async (tx) => tx`
    insert into memberships (id, tenant_id, user_id, roles, status)
    values (${crypto.randomUUID()}, ${facilityA}, ${adminA}, ${["facility_admin"]}, 'active')
  `);
});

describe("catalog_price_history", () => {
  it("a price change on a FACILITY catalogue row creates a history record", async () => {
    const itemId = crypto.randomUUID();
    await migrationSql`
      insert into catalog_item (id, scope, facility_id, item_type, item_code, name, category,
        selling_price, pricing_basis, is_active, catalog_version_id, created_at, updated_at)
      values (${itemId}, 'FACILITY', ${facilityA}, 'MEDICINE'::catalog_type, 'HIST-001',
        'Price history test item', 'test', 5000, 'Market', true,
        (select id from catalog_version where is_current), now(), now())
    `;

    try {
      // Change the price
      await withContext(sql, { tenantId: facilityA, userId: adminA, actorKind: "staff", roles: ["facility_admin"] }, async (tx) => {
        await tx`select set_config('app.user_id', ${adminA}, true)`;
        return await tx`
          update catalog_item set selling_price = 7500, updated_at = now()
          where id = ${itemId} returning id, selling_price
        `;
      });

      const history = await migrationSql`
        select catalog_item_id, facility_id, previous_price, new_price, previous_pricing_basis, new_pricing_basis, changed_by, change_source
        from catalog_price_history
        where catalog_item_id = ${itemId}
        order by changed_at desc
      `;
      expect(history).toHaveLength(1);
      expect(Number(history[0]!.previousPrice)).toBe(5000);
      expect(Number(history[0]!.newPrice)).toBe(7500);
      expect(history[0]!.newPricingBasis).toBe('Market');
      expect(history[0]!.facilityId).toBe(facilityA);
    } finally {
      await migrationSql`delete from catalog_item where scope = 'FACILITY' and item_code = 'HIST-001'`;
    }
  });

  it("a pricing_basis change on a GLOBAL catalogue row creates a history record", async () => {
    const itemId = crypto.randomUUID();
    await migrationSql`
      insert into catalog_item (id, scope, facility_id, item_type, item_code, name, category,
        selling_price, pricing_basis, is_active, catalog_version_id, created_at, updated_at)
      values (${itemId}, 'GLOBAL', null, 'MEDICINE'::catalog_type, 'HIST-GLOBAL-001',
        'Global price history item', 'test', 0, 'Market', true,
        (select id from catalog_version where is_current), now(), now())
    `;

    try {
      await migrationSql`
        update catalog_item set pricing_basis = 'Free (GoU/donor)', selling_price = 0, updated_at = now()
        where id = ${itemId}
      `;

      const history = await migrationSql`
        select catalog_item_id, facility_id, previous_price, new_price, previous_pricing_basis, new_pricing_basis
        from catalog_price_history
        where catalog_item_id = ${itemId}
        order by changed_at desc
      `;
      expect(history).toHaveLength(1);
      expect(Number(history[0]!.previousPrice)).toBe(0);
      expect(Number(history[0]!.newPrice)).toBe(0);
      expect(history[0]!.previousPricingBasis).toBe('Market');
      expect(history[0]!.newPricingBasis).toBe('Free (GoU/donor)');
      expect(history[0]!.facilityId).toBeNull();
    } finally {
      await migrationSql`delete from catalog_item where scope = 'GLOBAL' and item_code = 'HIST-GLOBAL-001'`;
    }
  });

  it("a change that does not affect selling_price or pricing_basis creates no history record", async () => {
    const itemId = crypto.randomUUID();
    await migrationSql`
      insert into catalog_item (id, scope, facility_id, item_type, item_code, name, category,
        selling_price, pricing_basis, is_active, catalog_version_id, created_at, updated_at)
      values (${itemId}, 'FACILITY', ${facilityA}, 'MEDICINE'::catalog_type, 'HIST-NO-001',
        'No history test item', 'test', 5000, 'Market', true,
        (select id from catalog_version where is_current), now(), now())
    `;

    try {
      await withContext(sql, { tenantId: facilityA, userId: adminA, actorKind: "staff", roles: ["facility_admin"] }, async (tx) => {
        await tx`
          update catalog_item set name = 'renamed only', updated_at = now()
          where id = ${itemId}
        `;
      });

      const history = await migrationSql`
        select count(*)::int from catalog_price_history where catalog_item_id = ${itemId}
      `;
      expect(history[0]!.count).toBe(0);
    } finally {
      await migrationSql`delete from catalog_item where scope = 'FACILITY' and item_code = 'HIST-NO-001'`;
    }
  });

  it("ordinary facility users cannot UPDATE historical price records", async () => {
    const itemId = crypto.randomUUID();
    await migrationSql`
      insert into catalog_item (id, scope, facility_id, item_type, item_code, name, category,
        selling_price, pricing_basis, is_active, catalog_version_id, created_at, updated_at)
      values (${itemId}, 'FACILITY', ${facilityA}, 'MEDICINE'::catalog_type, 'HIST-LOCK-001',
        'History lock test item', 'test', 5000, 'Market', true,
        (select id from catalog_version where is_current), now(), now())
    `;

    // Create a history record first
    await migrationSql`
      update catalog_item set selling_price = 8000, updated_at = now() where id = ${itemId}
    `;

    try {
      const [historyId] = await migrationSql`
        select id from catalog_price_history where catalog_item_id = ${itemId} order by changed_at desc limit 1
      `;

      // Facility clinician should not be able to update price_history (no UPDATE policy exists)
      const upd = await withContext(sql, { tenantId: facilityA, userId: clinicianA, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
        tx`update catalog_price_history set new_price = 99999 where id = ${historyId!.id} returning id`
      );
      expect(upd).toHaveLength(0);

      // Facility clinician should not be able to DELETE price_history (no DELETE policy exists)
      const del = await withContext(sql, { tenantId: facilityA, userId: clinicianA, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
        tx`delete from catalog_price_history where id = ${historyId!.id} returning id`
      );
      expect(del).toHaveLength(0);

      // Verify the history record still exists
      const stillExists = await migrationSql`
        select count(*)::int from catalog_price_history where id = ${historyId!.id}
      `;
      expect(stillExists[0]!.count).toBe(1);
    } finally {
      await migrationSql`delete from catalog_item where scope = 'FACILITY' and item_code = 'HIST-LOCK-001'`;
    }
  });

  it("price history distinguishes GLOBAL scope from FACILITY scope", async () => {
    const globalItemId = crypto.randomUUID();
    const facilityItemId = crypto.randomUUID();
    await migrationSql`
      insert into catalog_item (id, scope, facility_id, item_type, item_code, name, category,
        selling_price, pricing_basis, is_active, catalog_version_id, created_at, updated_at)
      values (${globalItemId}, 'GLOBAL', null, 'MEDICINE'::catalog_type, 'HIST-SCOPE-001',
        'Global scope item', 'test', 1000, 'Market', true,
        (select id from catalog_version where is_current), now(), now()),
      (${facilityItemId}, 'FACILITY', ${facilityA}, 'MEDICINE'::catalog_type, 'HIST-SCOPE-002',
        'Facility scope item', 'test', 2000, 'Market', true,
        (select id from catalog_version where is_current), now(), now())
    `;

    try {
      await migrationSql`update catalog_item set selling_price = 1500 where id = ${globalItemId}`;
      await migrationSql`update catalog_item set selling_price = 2500 where id = ${facilityItemId}`;

      const globalHist = await migrationSql`
        select facility_id from catalog_price_history where catalog_item_id = ${globalItemId} order by changed_at desc limit 1
      `;
      expect(globalHist[0]!.facilityId).toBeNull();

      const facilityHist = await migrationSql`
        select facility_id from catalog_price_history where catalog_item_id = ${facilityItemId} order by changed_at desc limit 1
      `;
      expect(facilityHist[0]!.facilityId).toBe(facilityA);
    } finally {
      await migrationSql`delete from catalog_item where item_code like 'HIST-SCOPE-%'`;
    }
  });
});
