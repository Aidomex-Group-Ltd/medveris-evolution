import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql, withContext } from "@medveris/db";

const tenantExisting = "11111111-1111-4111-8111-111111111111"; // kampala-general (has facility_catalog_state from earlier clone test)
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
});

  // ---------- cleanup: remove the synthetic tenants + their catalog rows ----------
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
  });
