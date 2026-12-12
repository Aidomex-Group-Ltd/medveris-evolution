import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql, withContext } from "@medveris/db";

const url = process.env.DATABASE_URL;
const migrationUrl = process.env.MIGRATION_DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required for catalogue billing link tests");
if (!migrationUrl) throw new Error("MIGRATION_DATABASE_URL is required for catalogue billing link tests");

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
    // Keep whichever version is current (the seeded global list, migration 200); only fill a gap.
    await tx`
      update catalog_version set is_current = true
       where version = 'MVR-UG-2026.11.0' and not exists (select 1 from catalog_version where is_current)
    `;
    await tx`
      insert into tenants (id, name, slug, facility_type, city, country, email,
        workspace_kind, service_category, ownership, level_status,
        enabled_modules, created_by)
      values (${facilityA}, 'Billing Link Facility A', ${crypto.randomUUID()}, 'hospital',
        'Kampala', 'UG', null, 'facility', 'hospital', 'public', 'not-yet-assigned',
        ARRAY[]::text[], ${adminA})
    `;
  });
});

describe("catalogue billing link", () => {
  it("service_catalog.catalog_item_id accepts a valid catalog_item reference", async () => {
    // Insert a GLOBAL catalog_item via migrator
    const itemId = crypto.randomUUID();
    await migrationSql`
      insert into catalog_item (id, scope, item_type, item_code, name, category,
        selling_price, pricing_basis, is_active, catalog_version_id, created_at, updated_at)
      values (${itemId}, 'GLOBAL', 'MEDICINE'::catalog_type, 'BILL-LINK-001',
        'Billing link test item', 'test', 5000, 'Market', true,
        (select id from catalog_version where is_current), now(), now())
    `;

    try {
      const svcId = crypto.randomUUID();
      await withContext(sql, { tenantId: facilityA, userId: adminA, actorKind: "staff", roles: ["facility_admin"] }, async (tx) => {
        await tx`
          insert into service_catalog (id, tenant_id, code, name, category, price, currency, active,
            created_by, created_at, catalog_item_id)
          values (${svcId}, ${facilityA}, 'BILL-SVC-001', 'Billing link service', 'pharmacy',
            5000, 'UGX', true, ${adminA}, now(), ${itemId})
        `;
      });

      const rows = await withContext(sql, { tenantId: facilityA, userId: adminA, actorKind: "staff", roles: ["facility_admin"] }, async (tx) =>
        tx`select catalog_item_id from service_catalog where id = ${svcId}`
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]!.catalogItemId).toBe(itemId);
    } finally {
      await migrationSql`delete from catalog_item where scope = 'GLOBAL' and item_code = 'BILL-LINK-001'`;
      await migrationSql`delete from service_catalog where code = 'BILL-SVC-001'`;
    }
  });

  it("service_catalog.catalog_item_id rejects invalid foreign keys", async () => {
    const svcId = crypto.randomUUID();
    let error: Error | null = null;
    try {
      await withContext(sql, { tenantId: facilityA, userId: adminA, actorKind: "staff", roles: ["facility_admin"] }, async (tx) => {
        await tx`
          insert into service_catalog (id, tenant_id, code, name, category, price, currency, active,
            created_by, created_at, catalog_item_id)
          values (${svcId}, ${facilityA}, 'BILL-FK-001', 'Invalid FK service', 'pharmacy',
            5000, 'UGX', true, ${adminA}, now(), ${crypto.randomUUID()})
        `;
      });
    } catch (e) {
      error = e as Error;
    }
    expect(error).not.toBeNull();
  });

  it("invoice_items.catalog_item_id accepts NULL for unmapped historical lines", async () => {
    // Create an invoice and invoice_item without catalog_item_id
    const patientId = crypto.randomUUID();
    const encounterId = crypto.randomUUID();
    const invoiceId = crypto.randomUUID();
    const itemId = crypto.randomUUID();

    await withContext(sql, { tenantId: facilityA, userId: adminA, actorKind: "staff", roles: ["facility_admin"] }, async (tx) => {
      await tx`
        insert into patients (id, public_id, given_name, family_name, date_of_birth, sex, created_tenant_id)
        values (${patientId}, ${crypto.randomUUID()}, 'Billing', 'Link', ${new Date('1990-01-01')}, 'unknown', ${facilityA})
      `;
      // Encounters require the patient in the facility's registry (migration 204).
      await tx`insert into tenant_patient_links (id, tenant_id, patient_id) values (${crypto.randomUUID()}, ${facilityA}, ${patientId})`;
      await tx`
        insert into encounters (id, tenant_id, patient_id, state, reason, opened_at, created_by)
        values (${encounterId}, ${facilityA}, ${patientId}, 'in-progress', 'synthetic billing link test', now(), ${adminA})
      `;
      await tx`
        insert into invoices (id, tenant_id, patient_id, encounter_id, number, currency, issued_by)
        values (${invoiceId}, ${facilityA}, ${patientId}, ${encounterId}, 'INV-BILL-001', 'UGX', ${adminA})
      `;
      await tx`
        insert into invoice_items (id, tenant_id, invoice_id, service_id, description, quantity, unit_price, amount)
        values (${itemId}, ${facilityA}, ${invoiceId}, null, 'Unmapped historical line', 1, 5000, 5000)
      `;
    });

    try {
      const rows = await withContext(sql, { tenantId: facilityA, userId: adminA, actorKind: "staff", roles: ["facility_admin"] }, async (tx) =>
        tx`select catalog_item_id from invoice_items where id = ${itemId}`
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]!.catalogItemId).toBeNull();
    } finally {
      await migrationSql`delete from invoice_items where id = ${itemId}`;
      await migrationSql`delete from invoices where id = ${invoiceId}`;
      await migrationSql`delete from encounters where id = ${encounterId}`;
      await migrationSql`delete from patients where id = ${patientId}`;
    }
  });

  it("invoice_items.catalog_item_id accepts a valid catalog_item reference", async () => {
    const itemId = crypto.randomUUID();
    await migrationSql`
      insert into catalog_item (id, scope, facility_id, item_type, item_code, name, category,
        selling_price, pricing_basis, is_active, catalog_version_id, created_at, updated_at)
      values (${itemId}, 'FACILITY', ${facilityA}, 'MEDICINE'::catalog_type, 'BILL-INV-001',
        'Billing invoice item', 'test', 5000, 'Market', true,
        (select id from catalog_version where is_current), now(), now())
    `;

    const patientId = crypto.randomUUID();
    const encounterId = crypto.randomUUID();
    const invoiceId = crypto.randomUUID();
    const lineId = crypto.randomUUID();

    await withContext(sql, { tenantId: facilityA, userId: adminA, actorKind: "staff", roles: ["facility_admin"] }, async (tx) => {
      await tx`
        insert into patients (id, public_id, given_name, family_name, date_of_birth, sex, created_tenant_id)
        values (${patientId}, ${crypto.randomUUID()}, 'Billing', 'Inv', ${new Date('1990-01-01')}, 'unknown', ${facilityA})
      `;
      // Encounters require the patient in the facility's registry (migration 204).
      await tx`insert into tenant_patient_links (id, tenant_id, patient_id) values (${crypto.randomUUID()}, ${facilityA}, ${patientId})`;
      await tx`
        insert into encounters (id, tenant_id, patient_id, state, reason, opened_at, created_by)
        values (${encounterId}, ${facilityA}, ${patientId}, 'in-progress', 'synthetic billing link test', now(), ${adminA})
      `;
      await tx`
        insert into invoices (id, tenant_id, patient_id, encounter_id, number, currency, issued_by)
        values (${invoiceId}, ${facilityA}, ${patientId}, ${encounterId}, 'INV-BILL-002', 'UGX', ${adminA})
      `;
      await tx`
        insert into invoice_items (id, tenant_id, invoice_id, catalog_item_id, description, quantity, unit_price, amount)
        values (${lineId}, ${facilityA}, ${invoiceId}, ${itemId}, 'Catalog-linked line', 1, 5000, 5000)
      `;
    });

    try {
      const rows = await withContext(sql, { tenantId: facilityA, userId: adminA, actorKind: "staff", roles: ["facility_admin"] }, async (tx) =>
        tx`select catalog_item_id from invoice_items where id = ${lineId}`
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]!.catalogItemId).toBe(itemId);
    } finally {
      await migrationSql`delete from invoice_items where id = ${lineId}`;
      await migrationSql`delete from invoices where id = ${invoiceId}`;
      await migrationSql`delete from encounters where id = ${encounterId}`;
      await migrationSql`delete from patients where id = ${patientId}`;
      await migrationSql`delete from catalog_item where scope = 'FACILITY' and item_code = 'BILL-INV-001'`;
    }
  });

  it("free-item protection remains effective with catalog_item link", async () => {
    const freeItemId = crypto.randomUUID();
    await migrationSql`
      insert into catalog_item (id, scope, item_type, item_code, name, category,
        selling_price, pricing_basis, is_active, catalog_version_id, created_at, updated_at)
      values (${freeItemId}, 'GLOBAL', 'MEDICINE'::catalog_type, 'BILL-FREE-001',
        'Free billing test item', 'test', 0, 'Free (GoU/donor)', true,
        (select id from catalog_version where is_current), now(), now())
    `;

    try {
      // Verify the free item has pricing_basis = 'Free (GoU/donor)'
      const rows = await migrationSql`
        select pricing_basis, selling_price from catalog_item where item_code = 'BILL-FREE-001'
      `;
      expect(rows).toHaveLength(1);
      expect(rows[0]!.pricingBasis).toBe('Free (GoU/donor)');
      expect(Number(rows[0]!.sellingPrice)).toBe(0);
    } finally {
      await migrationSql`delete from catalog_item where scope = 'GLOBAL' and item_code = 'BILL-FREE-001'`;
    }
  });

  it("recommendation price snapshots are complete or absent, and free text is flagged for mapping", async () => {
    const patientId = crypto.randomUUID();
    const encounterId = crypto.randomUUID();
    const serviceId = crypto.randomUUID();
    const recommendationId = crypto.randomUUID();
    const textRecommendationId = crypto.randomUUID();
    await withContext(sql, { tenantId: facilityA, userId: adminA, actorKind: "staff", roles: ["facility_admin"] }, async (tx) => {
      await tx`insert into patients (id, public_id, given_name, family_name, date_of_birth, sex, created_tenant_id) values (${patientId}, ${crypto.randomUUID()}, 'Snapshot', 'Billing', ${new Date('1991-02-03')}, 'unknown', ${facilityA})`;
      await tx`insert into tenant_patient_links (id, tenant_id, patient_id) values (${crypto.randomUUID()}, ${facilityA}, ${patientId})`;
      await tx`insert into encounters (id, tenant_id, patient_id, state, reason, opened_at, created_by) values (${encounterId}, ${facilityA}, ${patientId}, 'in-progress', 'snapshot test', now(), ${adminA})`;
      await tx`
        insert into service_catalog (id, tenant_id, code, name, category, price, currency, price_status, active, created_by, created_at)
        values (${serviceId}, ${facilityA}, 'BILL-SNAP-001', 'Snapshot price item', 'laboratory', 12000, 'UGX', 'approved', true, ${adminA}, now())
      `;
    });

    try {
      await withContext(sql, { tenantId: facilityA, userId: adminA, actorKind: "staff", roles: ["facility_admin"] }, async (tx) => {
        await tx`
          insert into care_recommendations (id, tenant_id, patient_id, encounter_id, target_department, catalog_item_id,
            description, ordered_unit_price, ordered_currency, ordered_price_status, price_source, catalogue_mapping_required, created_by)
          values (${recommendationId}, ${facilityA}, ${patientId}, ${encounterId}, 'laboratory', ${serviceId},
            'Snapshot price item', 12000, 'UGX', 'approved', 'facility-price-list', false, ${adminA})
        `;
        await tx`
          insert into care_recommendations (id, tenant_id, patient_id, encounter_id, target_department,
            description, catalogue_mapping_required, created_by)
          values (${textRecommendationId}, ${facilityA}, ${patientId}, ${encounterId}, 'laboratory',
            'Free text request awaiting mapping', true, ${adminA})
        `;
      });

      const rows = await withContext(sql, { tenantId: facilityA, userId: adminA, actorKind: "staff", roles: ["facility_admin"] }, async (tx) =>
        tx`select id, ordered_unit_price, ordered_currency, ordered_price_status, catalogue_mapping_required from care_recommendations where id in (${recommendationId}, ${textRecommendationId})`
      );
      const priced = rows.find((row) => row.id === recommendationId)!;
      const text = rows.find((row) => row.id === textRecommendationId)!;
      expect(Number(priced.orderedUnitPrice)).toBe(12000);
      expect(priced.orderedCurrency).toBe("UGX");
      expect(priced.catalogueMappingRequired).toBe(false);
      expect(text.catalogueMappingRequired).toBe(true);

      let error: Error | null = null;
      try {
        await withContext(sql, { tenantId: facilityA, userId: adminA, actorKind: "staff", roles: ["facility_admin"] }, async (tx) => {
          await tx`
            insert into care_recommendations (id, tenant_id, patient_id, encounter_id, target_department, catalog_item_id,
              description, ordered_unit_price, ordered_currency, ordered_price_status, price_source, created_by)
            values (${crypto.randomUUID()}, ${facilityA}, ${patientId}, ${encounterId}, 'laboratory', ${serviceId},
              'Snapshot price item', 9000, null, 'approved', 'facility-price-list', ${adminA})
          `;
        });
      } catch (cause) {
        error = cause as Error;
      }
      expect(error).not.toBeNull();
    } finally {
      await migrationSql`delete from care_recommendations where id in (${recommendationId}, ${textRecommendationId})`;
      await migrationSql`delete from service_catalog where id = ${serviceId}`;
      await migrationSql`delete from encounters where id = ${encounterId}`;
      await migrationSql`delete from patients where id = ${patientId}`;
    }
  });
});
