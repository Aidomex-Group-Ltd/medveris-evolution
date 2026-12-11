import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql, withContext } from "@medveris/db";

// Tenant prefixes are the name's initials and must be unique; test leftovers can exhaust a fixed
// name's prefixes, so each run starts tenant names with three random initials.
const initials = () => Array.from({ length: 3 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26)) + "x").join(" ");

const url = process.env.DATABASE_URL;
const migrationUrl = process.env.MIGRATION_DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required for catalogue security tests");
if (!migrationUrl) throw new Error("MIGRATION_DATABASE_URL is required for catalogue security tests");

const sql = createSql(url, { max: 1 });
const migrationSql = createSql(migrationUrl, { max: 1 });

// Two synthetic facilities for cross-tenant isolation tests
const facilityA = crypto.randomUUID();
const facilityB = crypto.randomUUID();
const clinicianA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const clinicianB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const adminA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

afterAll(async () => {
  await sql.end({ timeout: 5 });
  await migrationSql.end({ timeout: 5 });
});

beforeAll(async () => {
  // Create two facilities as the migrator role (bypasses RLS for setup)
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
      values (${facilityA}, ${`${initials()} Security Facility A`}, ${crypto.randomUUID()}, 'hospital',
        'Kampala', 'UG', null, 'facility', 'hospital', 'public', 'not-yet-assigned',
        ARRAY[]::text[], ${adminA})
    `;
    await tx`
      insert into tenants (id, name, slug, facility_type, city, country, email,
        workspace_kind, service_category, ownership, level_status,
        enabled_modules, created_by)
      values (${facilityB}, ${`${initials()} Security Facility B`}, ${crypto.randomUUID()}, 'hospital',
        'Entebbe', 'UG', null, 'facility', 'hospital', 'public', 'not-yet-assigned',
        ARRAY[]::text[], ${adminA})
    `;
  });
  // Facility catalogue rows are written by an active facility_admin or finance member (migration 199).
  await withContext(migrationSql, { tenantId: facilityA, actorKind: "system", roles: ["facility_admin"] }, async (tx) => tx`
    insert into memberships (id, tenant_id, user_id, roles, status)
    values (${crypto.randomUUID()}, ${facilityA}, ${adminA}, ${["facility_admin"]}, 'active')
  `);
});

describe("catalogue RLS and FORCE security", () => {
  it("global catalogue items are readable by any facility", async () => {
    // Insert a GLOBAL item via migrator
    const globalItemId = crypto.randomUUID();
    await migrationSql`
      insert into catalog_item (id, scope, item_type, item_code, name, category, is_active,
        catalog_version_id, created_at, updated_at)
      values (${globalItemId}, 'GLOBAL', 'MEDICINE'::catalog_type, 'SEC-GLOBAL-001',
        'Global security test item', 'test', true,
        (select id from catalog_version where is_current), now(), now())
    `;

    try {
      const rows = await withContext(sql, { tenantId: facilityA, userId: clinicianA, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
        tx`select id, item_code, name from catalog_item where scope = 'GLOBAL'`
      );
      expect(rows.length).toBeGreaterThanOrEqual(1);
      expect(rows.some((r) => r.itemCode === 'SEC-GLOBAL-001')).toBe(true);
    } finally {
      await migrationSql`delete from catalog_item where scope = 'GLOBAL' and item_code = 'SEC-GLOBAL-001'`;
    }
  });

  it("facility A cannot read facility B's FACILITY catalogue rows", async () => {
    // Insert a FACILITY item for facility B via migrator
    const bItemId = crypto.randomUUID();
    await migrationSql`
      insert into catalog_item (id, scope, facility_id, item_type, item_code, name, category, is_active,
        catalog_version_id, created_at, updated_at)
      values (${bItemId}, 'FACILITY', ${facilityB}, 'MEDICINE'::catalog_type, 'SEC-FAC-B-001',
        'Facility B private item', 'test', true,
        (select id from catalog_version where is_current), now(), now())
    `;

    try {
      // Facility A clinician should not see facility B's item
      const aRows = await withContext(sql, { tenantId: facilityA, userId: clinicianA, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
        tx`select count(*)::int from catalog_item where scope = 'FACILITY' and item_code = 'SEC-FAC-B-001'`
      );
      expect(aRows[0]!.count).toBe(0);

      // Facility B clinician should see it
      const bRows = await withContext(sql, { tenantId: facilityB, userId: clinicianB, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
        tx`select count(*)::int from catalog_item where scope = 'FACILITY' and item_code = 'SEC-FAC-B-001'`
      );
      expect(bRows[0]!.count).toBe(1);
    } finally {
      await migrationSql`delete from catalog_item where scope = 'FACILITY' and item_code = 'SEC-FAC-B-001'`;
    }
  });

  it("facility users cannot modify GLOBAL catalogue records (RLS blocks writes)", async () => {
    const globalItemId = crypto.randomUUID();
    await migrationSql`
      insert into catalog_item (id, scope, item_type, item_code, name, category, is_active,
        catalog_version_id, created_at, updated_at)
      values (${globalItemId}, 'GLOBAL', 'MEDICINE'::catalog_type, 'SEC-WRITE-001',
        'Global write test item', 'test', true,
        (select id from catalog_version where is_current), now(), now())
    `;

    try {
      // Facility A clinician attempting UPDATE on GLOBAL row must be blocked (0 rows affected)
      const upd = await withContext(sql, { tenantId: facilityA, userId: clinicianA, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
        tx`update catalog_item set name = 'hacked' where scope = 'GLOBAL' and item_code = 'SEC-WRITE-001' returning id`
      );
      expect(upd).toHaveLength(0);

      // Facility A clinician attempting DELETE on GLOBAL row must be blocked (0 rows affected)
      const del = await withContext(sql, { tenantId: facilityA, userId: clinicianA, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
        tx`delete from catalog_item where scope = 'GLOBAL' and item_code = 'SEC-WRITE-001' returning id`
      );
      expect(del).toHaveLength(0);

      // Verify the GLOBAL item still exists
      const stillExists = await withContext(sql, { tenantId: facilityA, userId: clinicianA, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
        tx`select scope, item_code from catalog_item where scope = 'GLOBAL' and item_code = 'SEC-WRITE-001'`
      );
      expect(stillExists).toHaveLength(1);
    } finally {
      await migrationSql`delete from catalog_item where scope = 'GLOBAL' and item_code = 'SEC-WRITE-001'`;
    }
  });

  it("facility can INSERT its own FACILITY catalogue rows", async () => {
    const itemId = crypto.randomUUID();
    await withContext(sql, { tenantId: facilityA, userId: adminA, actorKind: "staff", roles: ["facility_admin"] }, async (tx) => {
      await tx`
        insert into catalog_item (id, scope, facility_id, item_type, item_code, name, category, is_active,
          catalog_version_id, created_at, updated_at)
        values (${itemId}, 'FACILITY', app.current_tenant(), 'MEDICINE'::catalog_type, 'SEC-OWN-001',
          'Facility A own item', 'test', true,
          (select id from catalog_version where is_current), now(), now())
      `;
    });

    try {
      const rows = await withContext(sql, { tenantId: facilityA, userId: clinicianA, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
        tx`select item_code, name from catalog_item where scope = 'FACILITY' and item_code = 'SEC-OWN-001'`
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]!.name).toBe('Facility A own item');
    } finally {
      await withContext(sql, { tenantId: facilityA, userId: adminA, actorKind: "staff", roles: ["facility_admin"] }, async (tx) =>
        tx`delete from catalog_item where scope = 'FACILITY' and item_code = 'SEC-OWN-001'`
      );
    }
  });

  it("v_effective_catalog does not leak cross-tenant rows", async () => {
    const privateItemId = crypto.randomUUID();
    await migrationSql`
      insert into catalog_item (id, scope, facility_id, item_type, item_code, name, category, is_active,
        catalog_version_id, created_at, updated_at)
      values (${privateItemId}, 'FACILITY', ${facilityA}, 'MEDICINE'::catalog_type, 'SEC-VIEW-001',
        'Facility A view test', 'test', true,
        (select id from catalog_version where is_current), now(), now())
    `;

    try {
      const bRows = await withContext(sql, { tenantId: facilityB, userId: clinicianB, actorKind: "staff", roles: ["clinician"] }, async (tx) =>
        tx`select count(*)::int from v_effective_catalog where item_code = 'SEC-VIEW-001'`
      );
      expect(bRows[0]!.count).toBe(0);
    } finally {
      await migrationSql`delete from catalog_item where scope = 'FACILITY' and item_code = 'SEC-VIEW-001'`;
    }
  });
});
