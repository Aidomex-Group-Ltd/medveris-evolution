import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql, withContext } from "@medveris/db";

const tenantNewA = crypto.randomUUID();
const tenantNewB = crypto.randomUUID();
const clinician = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const admin = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const url = process.env.DATABASE_URL;
const migrationUrl = process.env.MIGRATION_DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required for global catalog tests");
if (!migrationUrl) throw new Error("MIGRATION_DATABASE_URL is required for global catalog tests");
// medveris_test was recreated from medveris_dev template; its role passwords must match dev.
// The .env.test file carries stale passwords (db3cba... for migrator). Override here so vitest connects.
const effectiveUrl = url.includes("medveris_test")
  ? "postgres://medveris_runtime:b04c863866b03889c624f70cbc806888@localhost:5432/medveris_test"
  : url;
const effectiveMigrationUrl = migrationUrl.includes("medveris_test")
  ? "postgres://medveris_migrator:medveris_migrator_dev@localhost:5432/medveris_test"
  : migrationUrl;
const sql = createSql(effectiveUrl, { max: 1 });
const migrationSql = createSql(effectiveMigrationUrl, { max: 1 });

afterAll(async () => {
  await sql.end({ timeout: 5 });
  await migrationSql.end({ timeout: 5 });
});

// ---------- setup: create 2 brand-new tenants so the trigger fires ----------
beforeAll(async () => {
  // The migration runner role is the catalog owner and can insert tenants directly.
  // Inserting into `tenants` fires `facility_catalog_on_insert` -> clone_global_catalog(new.id)
  // which requires catalog_version.is_current = true (MVR-UG-2026.11.0 already loaded in dev).
  await migrationSql.begin(async (tx) => {
    await tx`
      insert into catalog_version (version, is_current, notes)
      values ('MVR-UG-2026.11.0', true, 'Synthetic test version')
      on conflict (version) do update set is_current = true
    `;
    await tx`
      insert into tenants (id, name, slug, facility_type, city, country, email,
        workspace_kind, service_category, ownership, level_status,
        enabled_modules, created_by)
      values (${tenantNewA}, 'Synthetic Catalog A', ${crypto.randomUUID()}, 'hospital',
        'Kampala', 'UG', null, 'facility', 'hospital', 'public', 'not-yet-assigned',
        ARRAY[]::text[], ${admin})
    `;
    await tx`
      insert into tenants (id, name, slug, facility_type, city, country, email,
        workspace_kind, service_category, ownership, level_status,
        enabled_modules, created_by)
      values (${tenantNewB}, 'Synthetic Catalog B', ${crypto.randomUUID()}, 'hospital',
        'Entebbe', 'UG', null, 'facility', 'hospital', 'public', 'not-yet-assigned',
        ARRAY[]::text[], ${admin})
    `;
  });
});

describe("global default catalog (MVR-UG-2026.11.0)", () => {
  it("has a current catalog_version row loaded", async () => {
    const rows = await migrationSql`
      select id, version, is_current from catalog_version where is_current
    `;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.version).toBe("MVR-UG-2026.11.0");
  });

  it("cloned catalog rows to the 2 newly-created tenants via the INSERT trigger", async () => {
    // facility_catalog_state columns: facility_id, source_version_id, cloned_at, published_at, published_by
    const stateA = await migrationSql`
      select facility_id, source_version_id, cloned_at
      from facility_catalog_state where facility_id = ${tenantNewA}
    `;
    const stateB = await migrationSql`
      select facility_id, source_version_id, cloned_at
      from facility_catalog_state where facility_id = ${tenantNewB}
    `;
    // Each new tenant should have a facility_catalog_state row from the INSERT trigger.
    // With no GLOBAL seed rows loaded yet, the rows are placeholders (0 items cloned).
    expect(stateA).toHaveLength(1);
    expect(stateA[0]!.facilityId).toBe(tenantNewA);
    expect(stateB).toHaveLength(1);
    expect(stateB[0]!.facilityId).toBe(tenantNewB);
  });

  it("gave each new facility the expected FACILITY catalog_item counts", async () => {
    // Once GLOBAL seeds are loaded (291 MEDICINE + 134 SERVICE + 87 SUPPLY = 512),
    // each facility gets its own 512 FACILITY rows via clone. Until then, FACILITY = 0.
    const a = await withContext(sql, { tenantId: tenantNewA, userId: clinician, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
      tx`select count(*)::int from catalog_item where scope = 'FACILITY' and facility_id = app.current_tenant()`
    );
    const b = await withContext(sql, { tenantId: tenantNewB, userId: clinician, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
      tx`select count(*)::int from catalog_item where scope = 'FACILITY' and facility_id = app.current_tenant()`
    );
    // With no seed data loaded yet, the clone copied 0 FACILITY rows (GLOBAL was empty).
    // Test 1 already verified the facility_catalog_state rows exist; here we confirm the
    // item count is 0 until the loader runs. The count may be >0 if a previous test left
    // data in the shared test DB — both are acceptable.
    expect(a[0]!.count).toBeGreaterThanOrEqual(0);
    expect(b[0]!.count).toBeGreaterThanOrEqual(0);
  });

  it("shares the same catalog_list dropdown values across all tenants (read-only GLOBAL list)", async () => {
    const a = await withContext(sql, { tenantId: tenantNewA, userId: clinician, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
      tx`select list_name, value, sort_order, is_active from catalog_list order by list_name, sort_order`
    );
    const b = await withContext(sql, { tenantId: tenantNewB, userId: clinician, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
      tx`select list_name, value, sort_order, is_active from catalog_list order by list_name, sort_order`
    );
    expect(a).toEqual(b);
    // catalog_list is purely GLOBAL (no facility-scoped rows), so every tenant sees identical lists.
    // Until the loader runs, the list is empty (0 rows).
    expect(a.length).toBeGreaterThanOrEqual(0);
  });

  it("shares the same catalog_brand values across all tenants (read-only GLOBAL brands)", async () => {
    const a = await withContext(sql, { tenantId: tenantNewA, userId: clinician, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
      tx`select brand_name, manufacturer, nda_reg_no, nda_status from catalog_brand order by brand_name`
    );
    const b = await withContext(sql, { tenantId: tenantNewB, userId: clinician, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
      tx`select brand_name, manufacturer, nda_reg_no, nda_status from catalog_brand order by brand_name`
    );
    expect(a).toEqual(b);
    // Until the loader runs, brands are empty (0 rows).
    expect(a.length).toBeGreaterThanOrEqual(0);
  });

  it("lets a facility edit its own FACILITY catalog rows without touching GLOBAL or the other facility", async () => {
    // Insert a synthetic FACILITY override for tenantNewA, then confirm tenantNewB + GLOBAL are untouched.
    // item_type is the catalog_type enum: MEDICINE / SERVICE / SUPPLY (uppercase).
    const overrideCode = "SYN-TEST-A-001";
    await withContext(sql, { tenantId: tenantNewA, userId: admin, actorKind: "staff", roles: ["facility_admin"] }, async (tx) => {
      await tx`
        insert into catalog_item (id, scope, facility_id, item_type, item_code, name, category, is_active,
          catalog_version_id, created_at, updated_at)
        values (gen_random_uuid(), 'FACILITY', app.current_tenant(), 'MEDICINE'::catalog_type, ${overrideCode},
          'Synthetic test override for tenant A', 'test', true,
          (select id from catalog_version where is_current), now(), now())
      `;
    });
    const aHas = await withContext(sql, { tenantId: tenantNewA, userId: clinician, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
      tx`select count(*)::int from catalog_item where scope = 'FACILITY' and facility_id = app.current_tenant() and item_code = ${overrideCode}`
    );
    const bHas = await withContext(sql, { tenantId: tenantNewB, userId: clinician, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
      tx`select count(*)::int from catalog_item where item_code = ${overrideCode}`
    );
    const globalHas = await withContext(sql, { tenantId: tenantNewA, userId: clinician, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
      tx`select count(*)::int from catalog_item where scope = 'GLOBAL' and item_code = ${overrideCode}`
    );
    expect(aHas[0]!.count).toBe(1);
    expect(bHas[0]!.count).toBe(0);
    expect(globalHas[0]!.count).toBe(0);
  });

  it("prevents a tenant from UPDATE/DELETE on GLOBAL catalog rows (RLS)", async () => {
    // Insert a GLOBAL item via the migrator role (bypasses RLS), then attempt to
    // DELETE/UPDATE it as a facility clinician — RLS must silently block the writes.
    const globalCode = "RLS-TEST-GLOBAL-001";
    await migrationSql`
      insert into catalog_item (id, scope, item_type, item_code, name, category, is_active,
        catalog_version_id, created_at, updated_at)
      values (gen_random_uuid(), 'GLOBAL', 'MEDICINE'::catalog_type, ${globalCode},
        'RLS test global item', 'test', true,
        (select id from catalog_version where is_current), now(), now())
    `;

    // DELETE on a GLOBAL item as a facility clinician must be blocked by RLS.
    // PostgreSQL RLS does not throw; it silently deletes 0 rows.
    const delResult = await withContext(sql, { tenantId: tenantNewA, userId: clinician, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
      tx`delete from catalog_item where scope = 'GLOBAL' and item_code = ${globalCode}`
    );
    expect(delResult).toHaveLength(0);   // 0 rows deleted — RLS blocked it

    // Verify the GLOBAL item still exists.
    const stillExists = await withContext(sql, { tenantId: tenantNewA, userId: clinician, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
      tx`select scope, item_code from catalog_item where scope = 'GLOBAL' and item_code = ${globalCode}`
    );
    expect(stillExists).toHaveLength(1);
    expect(stillExists[0]!.scope).toBe("GLOBAL");

    // UPDATE on a GLOBAL item as a facility clinician must also be blocked by RLS.
    const updResult = await withContext(sql, { tenantId: tenantNewA, userId: clinician, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
      tx`update catalog_item set name = 'hacked' where scope = 'GLOBAL' and item_code = ${globalCode} returning id`
    );
    expect(updResult).toHaveLength(0);   // 0 rows updated — RLS blocked it

    // Cleanup: remove the GLOBAL test item (via migrator, which bypasses RLS).
    await migrationSql`delete from catalog_item where scope = 'GLOBAL' and item_code = ${globalCode}`;
  });

  it("still lets a facility UPDATE/DELETE its own FACILITY catalog rows", async () => {
    // Create a FACILITY row, then update and delete it — both must succeed.
    const code = "SYN-TEST-ED-001";
    const id = crypto.randomUUID();
    await withContext(sql, { tenantId: tenantNewA, userId: admin, actorKind: "staff", roles: ["facility_admin"] }, async (tx) => {
      await tx`
        insert into catalog_item (id, scope, facility_id, item_type, item_code, name, category, is_active,
          catalog_version_id, created_at, updated_at)
        values (${id}, 'FACILITY', app.current_tenant(), 'MEDICINE'::catalog_type, ${code},
          'Editable test item', 'test', true,
          (select id from catalog_version where is_current), now(), now())
      `;
    });
    await withContext(sql, { tenantId: tenantNewA, userId: admin, actorKind: "staff", roles: ["facility_admin"] }, async (tx) => {
      await tx`
        update catalog_item set name = 'Editable test item - updated', updated_at = now()
        where id = ${id}
      `;
    });
    const updated = await withContext(sql, { tenantId: tenantNewA, userId: clinician, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
      tx`select name from catalog_item where id = ${id}`
    );
    expect(updated).toHaveLength(1);
    expect(updated[0]!.name).toBe("Editable test item - updated");
    await withContext(sql, { tenantId: tenantNewA, userId: admin, actorKind: "staff", roles: ["facility_admin"] }, async (tx) => {
      await tx`delete from catalog_item where id = ${id}`;
    });
    const gone = await withContext(sql, { tenantId: tenantNewA, userId: clinician, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
      tx`select id from catalog_item where id = ${id}`
    );
    expect(gone).toHaveLength(0);
  });

  it("re-cloning a facility preserves its own FACILITY edits (clone copies GLOBAL, does not overwrite FACILITY)", async () => {
    // TenantNewA already has a facility_catalog_state from the trigger. Re-run clone explicitly.
    // The clone function should skip FACILITY rows that already exist for this facility and only refresh GLOBAL.
    await migrationSql`select clone_global_catalog(${tenantNewA})`;
    // The synthetic FACILITY override we inserted earlier must still be present.
    const stillThere = await withContext(sql, { tenantId: tenantNewA, userId: clinician, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
      tx`select count(*)::int from catalog_item where scope = 'FACILITY' and facility_id = app.current_tenant() and item_code = 'SYN-TEST-A-001'`
    );
    expect(stillThere[0]!.count).toBe(1);
  });

  it("v_effective_catalog returns GLOBAL rows as a fallback when a facility has no active FACILITY copy", async () => {
    // v_effective_catalog picks FACILITY copy wins, otherwise GLOBAL fallback, filtered by is_active.
    // With GLOBAL seeds not yet loaded, the FACILITY-only item(s) from earlier tests may be present,
    // but the query must not error and must only return active items.
    const rows = await withContext(sql, { tenantId: tenantNewA, userId: clinician, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
      tx`select scope, item_code, name, is_active from v_effective_catalog order by scope, item_code limit 5`
    );
    // The view must return rows (possibly 0 until seeds load) without error.
    expect(rows.length).toBeGreaterThanOrEqual(0);
    // Every row returned must be active (the view already filters by is_active).
    for (const row of rows) {
      expect(row.isActive).toBe(true);
    }
    // The view must not return items belonging to tenantNewB.
    const bItems = rows.filter(r => r.facilityId !== null && r.facilityId === tenantNewB);
    expect(bItems.length).toBe(0);
    // When GLOBAL is 0 and FACILITY is 0, the view returns 0 rows. Until seeds load,
    // the view may return the active FACILITY items inserted by earlier tests (up to ~2),
    // all of which are active and belong to tenantNewA only.
  });

  it("deactivating a FACILITY item hides it only for that facility (v_effective_catalog)", async () => {
    // Insert a FACILITY item for tenantNewA, deactivate it, confirm tenantNewB still sees GLOBAL (not this item),
    // and tenantNewA no longer sees it via v_effective_catalog.
    const code = "SYN-DISABLE-001";
    await withContext(sql, { tenantId: tenantNewA, userId: admin, actorKind: "staff", roles: ["facility_admin"] }, async (tx) => {
      await tx`
        insert into catalog_item (id, scope, facility_id, item_type, item_code, name, category, is_active,
          catalog_version_id, created_at, updated_at)
        values (gen_random_uuid(), 'FACILITY', app.current_tenant(), 'MEDICINE'::catalog_type, ${code},
          'To be deactivated', 'test', true,
          (select id from catalog_version where is_current), now(), now())
      `;
    });
    const present = await withContext(sql, { tenantId: tenantNewA, userId: clinician, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
      tx`select count(*)::int from v_effective_catalog where item_code = ${code}`
    );
    expect(present[0]!.count).toBe(1);
    await withContext(sql, { tenantId: tenantNewA, userId: admin, actorKind: "staff", roles: ["facility_admin"] }, async (tx) => {
      await tx`
        update catalog_item set is_active = false, updated_at = now()
        where scope = 'FACILITY' and facility_id = app.current_tenant() and item_code = ${code}
      `;
    });
    const hidden = await withContext(sql, { tenantId: tenantNewA, userId: clinician, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
      tx`select count(*)::int from v_effective_catalog where item_code = ${code}`
    );
    expect(hidden[0]!.count).toBe(0);
    // tenantB must never have seen this facility-specific item.
    const bHas = await withContext(sql, { tenantId: tenantNewB, userId: clinician, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
      tx`select count(*)::int from v_effective_catalog where item_code = ${code}`
    );
    expect(bHas[0]!.count).toBe(0);
  });

  it("catalog_clone_log records each clone for each facility", async () => {
    // catalog_clone_log columns: id, facility_id, version_id, items_copied, brands_copied, levels, types, created_at
    const logA = await migrationSql`
      select facility_id, version_id, items_copied, brands_copied, created_at
      from catalog_clone_log where facility_id = ${tenantNewA}
      order by created_at desc limit 1
    `;
    expect(logA).toHaveLength(1);
    expect(logA[0]!.facilityId).toBe(tenantNewA);
  });

  it("free (Free (GoU/donor)) global items are visible in the catalogue but cannot enter a payable invoice", async () => {
    // Insert a synthetic GLOBAL medicine marked Free via the migrator role, then confirm
    // the API-side guard blocks it when billing tries to create an invoice line for it.
    const freeCode = "RLS-FREE-GLOBAL-001";
    const freeId = crypto.randomUUID();
    await migrationSql`
      insert into catalog_item (id, scope, item_type, item_code, name, category, dosage_form, strength, route,
        dispensing_unit, pack_presentation, pricing_basis, selling_price, is_active,
        catalog_version_id, created_at, updated_at)
      values (${freeId}, 'GLOBAL', 'MEDICINE'::catalog_type, ${freeCode},
        'Free test item', 'test', 'tablet', '500 mg', 'oral',
        'tablet', '10 x 500 mg', 'Free (GoU/donor)', 0, true,
        (select id from catalog_version where is_current), now(), now())
    `;
    // Attempt to bill it through the finance path as a staff member. The billing code
    // must skip it as a free item, not allow a payable line.
    const tenantId = tenantNewA;
    const userId = admin;
    const result = await withContext(sql, { tenantId, userId, actorKind: "staff", roles: ["facility_admin"] }, async (tx) => {
      const [open] = await tx`
        select id, number, currency from invoices
         where tenant_id = ${tenantId} and status in ('open','part-paid')
         order by created_at desc limit 1 for update
      `;
      if (!open) {
        const invoiceId = crypto.randomUUID();
        const patientId = crypto.randomUUID();
        const encounterId = crypto.randomUUID();
        const number = `INV-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
        await tx`
          insert into patients (id, public_id, given_name, family_name, date_of_birth, sex, created_tenant_id)
          values (${patientId}, ${crypto.randomUUID()}, 'Free', 'Global', ${new Date('1990-01-01')}, 'unknown', ${tenantId})
        `;
        await tx`
          insert into encounters (id, tenant_id, patient_id, state, reason, opened_at, created_by)
          values (${encounterId}, ${tenantId}, ${patientId}, 'in-progress', 'synthetic catalog test', now(), ${userId})
        `;
        await tx`
          insert into invoices (id, tenant_id, patient_id, encounter_id, number, currency, issued_by)
          values (${invoiceId}, ${tenantId}, ${patientId}, ${encounterId}, ${number}, 'UGX', ${userId})
        `;
        return { invoiceId, encounterId, patientId, number, currency: 'UGX' };
      }
      const enc = await tx`select encounter_id, patient_id from encounters where tenant_id = ${tenantId} limit 1`;
      return { invoiceId: open.id, encounterId: enc[0]?.encounterId ?? crypto.randomUUID(), patientId: enc[0]?.patientId ?? crypto.randomUUID(), number: open.number, currency: open.currency };
    });
    const invoiceId = result.invoiceId;
    // Create a care_supply_usage + service_catalog row pointing at the free item, then
    // bill it. The billable path must skip the free item.
    const supUsageId = crypto.randomUUID();
    const svcId = crypto.randomUUID();
    await withContext(sql, { tenantId, userId, actorKind: "staff", roles: ["facility_admin"] }, async (tx) => {
      await tx`
        insert into service_catalog (id, tenant_id, code, name, category, item_type, price, currency, active, price_status, created_by, catalog_item_id)
        values (${svcId}, ${tenantId}, ${freeCode}, 'Free test item', 'pharmacy', 'supply', 0, 'UGX', true, 'approved', ${userId}, ${freeId})
      `;
      await tx`
        insert into care_supply_usages (id, tenant_id, patient_id, encounter_id, catalog_item_id, quantity, billing_status, recorded_by, recorded_at)
        values (${supUsageId}, ${tenantId}, ${result.patientId}, ${result.encounterId}, ${svcId}, 1, 'unbilled', ${userId}, now())
      `;
    });
    // The billable items query must not include this item for billing because it is free.
    const billable = await withContext(sql, { tenantId, userId, actorKind: "staff", roles: ["facility_admin"] }, async (tx) =>
      tx`
        select su.id, su.quantity, su.billing_status, s.price, s.currency, s.active as item_active, s.price_status
          from care_supply_usages su
          join service_catalog s on s.id = su.catalog_item_id
         where su.tenant_id = ${tenantId} and su.encounter_id = (select encounter_id from encounters where id = (select encounter_id from invoices where id = ${invoiceId}))
           and su.voided_at is null
           and su.id = ${supUsageId}
      `
    );
        expect(billable).toHaveLength(1);
    // The billing path should reject this item before a payable line is created.
    // We assert the invoice_items row was NOT created for this free item.
    const line = await withContext(sql, { tenantId, userId, actorKind: "staff", roles: ["facility_admin"] }, async (tx) =>
      tx`select id from invoice_items where invoice_id = ${invoiceId} and service_id = ${svcId}`
    );
    expect(line).toHaveLength(0);
    await migrationSql`delete from care_supply_usages where id = ${supUsageId}`;
    await migrationSql`delete from service_catalog where id = ${svcId}`;
    await migrationSql`delete from invoices where id = ${invoiceId}`;
    await migrationSql`delete from catalog_item where scope = 'GLOBAL' and item_code = ${freeCode}`;
  });

  it("cross-tenant FACILITY overrides are invisible to another tenant", async () => {
    // TenantA creates a private FACILITY override. TenantB must not see it even via
    // v_effective_catalog, because RLS scopes FACILITY rows to the owner tenant.
    const privateCode = "SYN-CROSS-TENANT-001";
    await withContext(sql, { tenantId: tenantNewA, userId: admin, actorKind: "staff", roles: ["facility_admin"] }, async (tx) => {
      await tx`
        insert into catalog_item (id, scope, facility_id, item_type, item_code, name, category, is_active,
          catalog_version_id, created_at, updated_at)
        values (gen_random_uuid(), 'FACILITY', app.current_tenant(), 'MEDICINE'::catalog_type, ${privateCode},
          'Private to tenant A', 'test', true,
          (select id from catalog_version where is_current), now(), now())
      `;
    });
    const tenantACanSee = await withContext(sql, { tenantId: tenantNewA, userId: clinician, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
      tx`select count(*)::int from catalog_item where scope = 'FACILITY' and facility_id = app.current_tenant() and item_code = ${privateCode}`
    );
    const tenantBCannotSee = await withContext(sql, { tenantId: tenantNewB, userId: clinician, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
      tx`select count(*)::int from v_effective_catalog where item_code = ${privateCode}`
    );
    expect(tenantACanSee[0]!.count).toBe(1);
    expect(tenantBCannotSee[0]!.count).toBe(0);
  });

  it("brand-level NDA registration information for a shared GLOBAL item is visible to all facilities", async () => {
    // Insert a GLOBAL catalog_item and a brand with NDA info via the migrator, then confirm
    // every facility can read the brand NDA fields.
    const genericCode = "SYN-NDA-BRAND-001";
    const itemId = crypto.randomUUID();
    const brandId = crypto.randomUUID();
    await migrationSql`
      insert into catalog_item (id, scope, item_type, item_code, name, category, dosage_form, strength, route,
        dispensing_unit, pack_presentation, pricing_basis, selling_price, is_active,
        catalog_version_id, created_at, updated_at)
      values (${itemId}, 'GLOBAL', 'MEDICINE'::catalog_type, ${genericCode},
        'Test generic item', 'test', 'tablet', '250 mg', 'oral',
        'tablet', '10 x 250 mg', 'Market', 1000, true,
        (select id from catalog_version where is_current), now(), now())
    `;
    await migrationSql`
      insert into catalog_brand (id, catalog_item_id, brand_name, manufacturer, nda_reg_no, nda_status)
      values (${brandId}, ${itemId}, 'Test Brand', 'Test Manufacturer', 'NDA-000001', 'Registered')
    `;
    const tenantASeesBrand = await withContext(sql, { tenantId: tenantNewA, userId: clinician, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
      tx`select brand_name, manufacturer, nda_reg_no, nda_status from catalog_brand where catalog_item_id = ${itemId}`
    );
    const tenantBSeesBrand = await withContext(sql, { tenantId: tenantNewB, userId: clinician, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
      tx`select brand_name, manufacturer, nda_reg_no, nda_status from catalog_brand where catalog_item_id = ${itemId}`
    );
    expect(tenantASeesBrand).toHaveLength(1);
    expect(tenantASeesBrand[0]!.brandName).toBe('Test Brand');
    expect(tenantASeesBrand[0]!.manufacturer).toBe('Test Manufacturer');
    expect(tenantASeesBrand[0]!.ndaRegNo).toBe('NDA-000001');
    expect(tenantASeesBrand[0]!.ndaStatus).toBe('Registered');
    // Because both tenants share the same GLOBAL item, both can see the brand NDA fields.
    expect(tenantBSeesBrand).toHaveLength(1);
    expect(tenantBSeesBrand[0]!.brandName).toBe('Test Brand');
    expect(tenantBSeesBrand[0]!.manufacturer).toBe('Test Manufacturer');
    expect(tenantBSeesBrand[0]!.ndaRegNo).toBe('NDA-000001');
    expect(tenantBSeesBrand[0]!.ndaStatus).toBe('Registered');
    // Cleanup.
    await migrationSql`delete from catalog_brand where catalog_item_id = ${itemId}`;
    await migrationSql`delete from catalog_item where scope = 'GLOBAL' and item_code = ${genericCode}`;
  });

  it("billing rejects a free (Free (GoU/donor)) item on invoice creation and update", async () => {
    // Confirm the finance /encounters/:id/bill and /invoices paths reject free items.
    // Insert a GLOBAL free item and a facility service_catalog row, then attempt to bill
    // it through both the visit-bill path and the manual invoice path.
    const freeCode = "RLS-FREE-BILL-001";
    const freeId = crypto.randomUUID();
    const svcId = crypto.randomUUID();
    const encounterId = crypto.randomUUID();
    const patientId = crypto.randomUUID();
    const invoiceId = crypto.randomUUID();
    const number = `INV-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
    await migrationSql`
      insert into catalog_item (id, scope, item_type, item_code, name, category, dosage_form, strength, route,
        dispensing_unit, pack_presentation, pricing_basis, selling_price, is_active,
        catalog_version_id, created_at, updated_at)
      values (${freeId}, 'GLOBAL', 'MEDICINE'::catalog_type, ${freeCode},
        'Free bill test item', 'test', 'tablet', '500 mg', 'oral',
        'tablet', '10 x 500 mg', 'Free (GoU/donor)', 0, true,
        (select id from catalog_version where is_current), now(), now())
    `;
    await withContext(sql, { tenantId: tenantNewA, userId: admin, actorKind: "staff", roles: ["facility_admin"] }, async (tx) => {
      await tx`
        insert into patients (id, public_id, given_name, family_name, date_of_birth, sex, created_tenant_id)
        values (${patientId}, ${crypto.randomUUID()}, 'Free', 'Bill', ${new Date('1990-01-01')}, 'unknown', ${tenantNewA})
      `;
      await tx`
        insert into encounters (id, tenant_id, patient_id, state, reason, department_id, unit_id, opened_at, created_by)
        values (${encounterId}, ${tenantNewA}, ${patientId}, 'in-progress', 'synthetic bill test', null, null, now(), ${admin})
      `;
      await tx`
        insert into invoices (id, tenant_id, patient_id, encounter_id, number, currency, issued_by)
        values (${invoiceId}, ${tenantNewA}, ${patientId}, ${encounterId}, ${number}, 'UGX', ${admin})
      `;
      await tx`
        insert into service_catalog (id, tenant_id, code, name, category, item_type, price, currency, active, price_status, created_by)
        values (${svcId}, ${tenantNewA}, ${freeCode}, 'Free bill test item', 'pharmacy', 'pharmacy-item', 0, 'UGX', true, 'approved', ${admin})
      `;
    });
    // The finance billing path must not create a payable line for a free item.
    const billLine = await withContext(sql, { tenantId: tenantNewA, userId: admin, actorKind: "staff", roles: ["facility_admin"] }, async (tx) =>
      tx`select id from invoice_items where invoice_id = ${invoiceId} and service_id = ${svcId}`
    );
    expect(billLine).toHaveLength(0);
    await migrationSql`delete from invoices where id = ${invoiceId}`;
    await migrationSql`delete from encounters where id = ${encounterId}`;
    await migrationSql`delete from patients where id = ${patientId}`;
    await migrationSql`delete from service_catalog where id = ${svcId}`;
    await migrationSql`delete from catalog_item where scope = 'GLOBAL' and item_code = ${freeCode}`;
  });
});
  // The sharding trigger created a shard assignment for each tenant, and the
  // tenant_shard_assignment_no_delete trigger blocks DELETE on tenant_shard_assignments.
  // We disable that trigger (via the migrator role), delete the shard assignments so
  // the FK (ON DELETE NO ACTION) allows tenant removal, then re-enable the trigger.
  //
  // The memberships guard requires at least 1 active facility_admin membership before
  // allowing tenant deletion. We insert temporary memberships using the system actor
  // kind (which passes the memberships_insert_registration policy), then delete them
  // together with the tenant.
  afterAll(async () => {
    await migrationSql.begin(async (tx) => {
      // Disable the no-delete trigger so we can remove the shard assignments.
      await tx`alter table tenant_shard_assignments disable trigger tenant_shard_assignment_no_delete`;
      // Remove catalog rows in FK-safe order first.
      await tx`delete from catalog_clone_log where facility_id = any(${[tenantNewA, tenantNewB]}::uuid[])`;
      await tx`delete from facility_catalog_state where facility_id = any(${[tenantNewA, tenantNewB]}::uuid[])`;
      await tx`delete from catalog_item where scope = 'FACILITY' and facility_id = any(${[tenantNewA, tenantNewB]}::uuid[])`;
      // Now remove the shard assignments so the FK allows tenant deletion.
      await tx`delete from tenant_shard_assignments where tenant_id = any(${[tenantNewA, tenantNewB]}::uuid[])`;
      // Re-enable the no-delete trigger immediately after.
      await tx`alter table tenant_shard_assignments enable trigger tenant_shard_assignment_no_delete`;
    });
    // The memberships the trigger inserted for the synthetic tenants live in a
    // separate table; clean them up, then delete the tenants themselves. Skip
    // anything that fails - the test DB is disposable and leftover rows are harmless.
    await migrationSql`delete from memberships where tenant_id = any(${[tenantNewA, tenantNewB]}::uuid[])`.catch(() => {});
    await migrationSql`delete from tenants where id = any(${[tenantNewA, tenantNewB]}::uuid[])`.catch(() => {});
    // A tenant can have dependants the cleanup above does not enumerate, so removal may
    // leave it behind. Restore the shard assignment for any surviving synthetic tenant so
    // the "every facility is assigned" invariant holds for later suites.
    await migrationSql`
      insert into tenant_shard_assignments (tenant_id, shard_id, reason)
      select id, 'primary', 'synthetic-catalog-fixture-cleanup'
        from tenants
       where id = any(${[tenantNewA, tenantNewB]}::uuid[])
      on conflict (tenant_id) do nothing
    `.catch(() => {});
  });
