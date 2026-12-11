import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql } from "@medveris/db";

// Tenant prefixes are the name's initials and must be unique; test leftovers can exhaust a fixed
// name's prefixes, so each run starts tenant names with three random initials.
const initials = () => Array.from({ length: 3 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26)) + "x").join(" ");

const url = process.env.DATABASE_URL;
const migrationUrl = process.env.MIGRATION_DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required for catalogue effective date tests");
if (!migrationUrl) throw new Error("MIGRATION_DATABASE_URL is required for catalogue effective date tests");

const sql = createSql(url, { max: 1 });
const migrationSql = createSql(migrationUrl, { max: 1 });

const facilityA = crypto.randomUUID();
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
    // Keep whichever version is current (the seeded global list, migration 197); only fill a gap.
    await tx`
      update catalog_version set is_current = true
       where version = 'MVR-UG-2026.11.0' and not exists (select 1 from catalog_version where is_current)
    `;
    await tx`
      insert into tenants (id, name, slug, facility_type, city, country, email,
        workspace_kind, service_category, ownership, level_status,
        enabled_modules, created_by)
      values (${facilityA}, ${`${initials()} Effective Date Facility A`}, ${crypto.randomUUID()}, 'hospital',
        'Kampala', 'UG', null, 'facility', 'hospital', 'public', 'not-yet-assigned',
        ARRAY[]::text[], ${adminA})
    `;
  });
});

describe("catalogue effective dates", () => {
  it("valid effective periods are accepted on catalog_item", async () => {
    const itemId = crypto.randomUUID();
    const from = new Date('2026-01-01T00:00:00Z');
    const to = new Date('2026-12-31T23:59:59Z');

    await migrationSql`
      insert into catalog_item (id, scope, facility_id, item_type, item_code, name, category,
        effective_from, effective_to, selling_price, pricing_basis, is_active,
        catalog_version_id, created_at, updated_at)
      values (${itemId}, 'FACILITY', ${facilityA}, 'MEDICINE'::catalog_type, 'EFF-VALID-001',
        'Valid effective date item', 'test',
        ${from}, ${to}, 5000, 'Market', true,
        (select id from catalog_version where is_current), now(), now())
    `;

    try {
      const rows = await migrationSql`
        select item_code, effective_from, effective_to from catalog_item where item_code = 'EFF-VALID-001'
      `;
      expect(rows).toHaveLength(1);
      expect(new Date(rows[0]!.effectiveFrom).getTime()).toBe(from.getTime());
      expect(new Date(rows[0]!.effectiveTo).getTime()).toBe(to.getTime());
    } finally {
      await migrationSql`delete from catalog_item where scope = 'FACILITY' and item_code = 'EFF-VALID-001'`;
    }
  });

  it("effective_to without effective_from is accepted (open-ended future)", async () => {
    const itemId = crypto.randomUUID();
    const from = new Date('2026-01-01T00:00:00Z');

    await migrationSql`
      insert into catalog_item (id, scope, facility_id, item_type, item_code, name, category,
        effective_from, effective_to, selling_price, pricing_basis, is_active,
        catalog_version_id, created_at, updated_at)
      values (${itemId}, 'FACILITY', ${facilityA}, 'MEDICINE'::catalog_type, 'EFF-OPEN-001',
        'Open-ended effective item', 'test',
        ${from}, null, 5000, 'Market', true,
        (select id from catalog_version where is_current), now(), now())
    `;

    try {
      const rows = await migrationSql`
        select item_code, effective_from, effective_to from catalog_item where item_code = 'EFF-OPEN-001'
      `;
      expect(rows).toHaveLength(1);
      expect(rows[0]!.effectiveTo).toBeNull();
    } finally {
      await migrationSql`delete from catalog_item where scope = 'FACILITY' and item_code = 'EFF-OPEN-001'`;
    }
  });

  it("effective_to before effective_from is rejected", async () => {
    const from = new Date('2026-12-31T23:59:59Z');
    const to = new Date('2026-01-01T00:00:00Z');

    // Should fail with check constraint violation
    let error: Error | null = null;
    try {
      await migrationSql`
        insert into catalog_item (id, scope, facility_id, item_type, item_code, name, category,
          effective_from, effective_to, selling_price, pricing_basis, is_active,
          catalog_version_id, created_at, updated_at)
        values (${crypto.randomUUID()}, 'FACILITY', ${facilityA}, 'MEDICINE'::catalog_type, 'EFF-INVALID-001',
          'Invalid effective date item', 'test',
          ${from}, ${to}, 5000, 'Market', true,
          (select id from catalog_version where is_current), now(), now())
      `;
    } catch (e) {
      error = e as Error;
    }
    expect(error).not.toBeNull();
    expect((error as Error).message).toContain('catalog_item_effective_range_ck');
  });

  it("effective_from equal to effective_to is accepted (single instant)", async () => {
    const itemId = crypto.randomUUID();
    const instant = new Date('2026-06-15T12:00:00Z');

    await migrationSql`
      insert into catalog_item (id, scope, facility_id, item_type, item_code, name, category,
        effective_from, effective_to, selling_price, pricing_basis, is_active,
        catalog_version_id, created_at, updated_at)
      values (${itemId}, 'FACILITY', ${facilityA}, 'MEDICINE'::catalog_type, 'EFF-INSTANT-001',
        'Single instant item', 'test',
        ${instant}, ${instant}, 5000, 'Market', true,
        (select id from catalog_version where is_current), now(), now())
    `;

    try {
      const rows = await migrationSql`
        select item_code from catalog_item where item_code = 'EFF-INSTANT-001'
      `;
      expect(rows).toHaveLength(1);
    } finally {
      await migrationSql`delete from catalog_item where scope = 'FACILITY' and item_code = 'EFF-INSTANT-001'`;
    }
  });

  it("existing rows get safe default effective_from (now) and null effective_to", async () => {
    // Insert a row without specifying effective dates
    const itemId = crypto.randomUUID();
    await migrationSql`
      insert into catalog_item (id, scope, facility_id, item_type, item_code, name, category,
        selling_price, pricing_basis, is_active, catalog_version_id, created_at, updated_at)
      values (${itemId}, 'FACILITY', ${facilityA}, 'MEDICINE'::catalog_type, 'EFF-DEFAULT-001',
        'Default effective dates item', 'test',
        5000, 'Market', true,
        (select id from catalog_version where is_current), now(), now())
    `;

    try {
      const rows = await migrationSql`
        select effective_from, effective_to from catalog_item where item_code = 'EFF-DEFAULT-001'
      `;
      expect(rows).toHaveLength(1);
      expect(rows[0]!.effectiveFrom).not.toBeNull();
      expect(rows[0]!.effectiveTo).toBeNull();
    } finally {
      await migrationSql`delete from catalog_item where scope = 'FACILITY' and item_code = 'EFF-DEFAULT-001'`;
    }
  });
});
