import { afterAll, describe, expect, it } from "vitest";
import { createSql, withContext } from "@medveris/db";

/**
 * RBAC-REV-09 database enforcement of target-membership scope.
 *
 * The API compares a requested scope with the target membership, but a direct writer used to be
 * able to insert or approve a record scoped wider than that membership. These tests bypass the
 * API on purpose: migration 172 must reject the write inside PostgreSQL.
 */

const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.MIGRATION_DATABASE_URL;
if (!runtimeUrl || !migrationUrl) throw new Error("DATABASE_URL and MIGRATION_DATABASE_URL are required");

const runtimeSql = createSql(runtimeUrl, { max: 1 });
const migrationSql = createSql(migrationUrl, { max: 1 });

afterAll(async () => {
  await runtimeSql.end({ timeout: 5 });
  await migrationSql.end({ timeout: 5 });
});

interface Fixture {
  tenantId: string;
  requesterId: string;
  reviewerId: string;
  targetId: string;
  requesterMembershipId: string;
  targetMembershipId: string;
  departmentA: string;
  departmentB: string;
  unitA1: string;
  unitA2: string;
}

async function fixture(): Promise<Fixture> {
  const tenantId = crypto.randomUUID();
  const requesterId = crypto.randomUUID();
  const reviewerId = crypto.randomUUID();
  const targetId = crypto.randomUUID();
  const requesterMembershipId = crypto.randomUUID();
  const targetMembershipId = crypto.randomUUID();
  const departmentA = crypto.randomUUID();
  const departmentB = crypto.randomUUID();
  const unitA1 = crypto.randomUUID();
  const unitA2 = crypto.randomUUID();

  await migrationSql`
    insert into tenants (id, name, slug)
    values (${tenantId}, ${`RBAC Containment ${tenantId.slice(0, 8)}`}, ${`rbac-containment-${tenantId}`})
  `;
  await migrationSql`
    insert into users (id, email, password_hash, display_name, given_name, family_name)
    values (${requesterId}, ${`${requesterId}@example.test`}, 'test-hash', 'Requester', 'Scope', 'Requester'),
           (${reviewerId}, ${`${reviewerId}@example.test`}, 'test-hash', 'Reviewer', 'Scope', 'Reviewer'),
           (${targetId}, ${`${targetId}@example.test`}, 'test-hash', 'Target', 'Scope', 'Target')
  `;
  await withContext(migrationSql, { tenantId, actorKind: "system", roles: ["facility_admin"] }, async (tx) => {
    await tx`
      insert into departments (id, tenant_id, code, name, department_type)
      values (${departmentA}, ${tenantId}, ${`A-${departmentA.slice(0, 8)}`}, 'Scope Department A', 'outpatient'),
             (${departmentB}, ${tenantId}, ${`B-${departmentB.slice(0, 8)}`}, 'Scope Department B', 'outpatient')
    `;
    await tx`
      insert into units (id, tenant_id, department_id, code, name)
      values (${unitA1}, ${tenantId}, ${departmentA}, ${`U1-${unitA1.slice(0, 8)}`}, 'Scope Unit A1'),
             (${unitA2}, ${tenantId}, ${departmentA}, ${`U2-${unitA2.slice(0, 8)}`}, 'Scope Unit A2')
    `;
  });
  await withContext(migrationSql, { tenantId, userId: requesterId, actorKind: "system", roles: ["nurse"] }, async (tx) => {
    await tx`
      insert into memberships (id, tenant_id, user_id, roles, scope_department_id)
      values (${requesterMembershipId}, ${tenantId}, ${requesterId}, ARRAY['nurse']::text[], ${departmentA})
    `;
  });
  await withContext(migrationSql, { tenantId, userId: targetId, actorKind: "system", roles: ["nurse"] }, async (tx) => {
    await tx`
      insert into memberships (id, tenant_id, user_id, roles, scope_department_id)
      values (${targetMembershipId}, ${tenantId}, ${targetId}, ARRAY['nurse']::text[], ${departmentA})
    `;
  });

  return {
    tenantId, requesterId, reviewerId, targetId,
    requesterMembershipId, targetMembershipId,
    departmentA, departmentB, unitA1, unitA2,
  };
}

function requestResponsibility(
  data: Fixture,
  scope: { departmentId: string | null; unitId: string | null },
  id = crypto.randomUUID(),
  responsibilityCode = "nursing",
) {
  return withContext(runtimeSql, {
    tenantId: data.tenantId,
    userId: data.requesterId,
    membershipId: data.requesterMembershipId,
    actorKind: "staff",
    roles: ["facility_admin"],
    departmentId: data.departmentA,
  }, async (tx) => {
    await tx`
      insert into staff_responsibilities (
        id, tenant_id, membership_id, responsibility_code, scope_department_id, scope_unit_id,
        status, source_kind, requested_by, request_reason
      ) values (
        ${id}, ${data.tenantId}, ${data.targetMembershipId}, ${responsibilityCode}, ${scope.departmentId}, ${scope.unitId},
        'requested', 'manual', ${data.requesterId}, 'Synthetic scope containment request'
      )
    `;
    return id;
  });
}

async function setMembershipScope(
  data: Fixture,
  scope: { departmentId: string | null; unitId: string | null },
): Promise<void> {
  const updated = await withContext(migrationSql, {
    tenantId: data.tenantId,
    userId: data.requesterId,
    membershipId: data.requesterMembershipId,
    actorKind: "system",
    roles: ["facility_admin"],
  }, async (tx) => tx`
    update memberships
       set scope_department_id = ${scope.departmentId}, scope_unit_id = ${scope.unitId}
     where id = ${data.targetMembershipId}
    returning id
  `);
  expect(updated).toHaveLength(1);
}

function approveResponsibility(data: Fixture, id: string) {
  return withContext(runtimeSql, {
    tenantId: data.tenantId,
    userId: data.reviewerId,
    membershipId: data.requesterMembershipId,
    actorKind: "staff",
    roles: ["facility_admin"],
    departmentId: data.departmentA,
  }, async (tx) => tx`
    update staff_responsibilities
       set status = 'approved', approved_by = ${data.reviewerId}, approved_at = now(),
           approval_reason = 'Synthetic independent approval'
     where id = ${id}
  `);
}

describe("RBAC target-membership scope containment", () => {
  it("rejects a direct write scoped outside the target membership department", async () => {
    const data = await fixture();
    await expect(requestResponsibility(data, { departmentId: data.departmentB, unitId: null }))
      .rejects.toThrow(/exceeds the target membership department scope/);
    // An unscoped record would also escape the membership scope, so a non-scoped responsibility
    // must still be rejected by the same containment rule.
    await expect(requestResponsibility(data, { departmentId: null, unitId: null }, crypto.randomUUID(), "clinical_care"))
      .rejects.toThrow(/exceeds the target membership department scope/);
    await expect(requestResponsibility(data, { departmentId: data.departmentA, unitId: null }))
      .resolves.toEqual(expect.any(String));
  });

  it("rejects a direct write scoped to a different unit of the same department", async () => {
    const data = await fixture();
    await setMembershipScope(data, { departmentId: data.departmentA, unitId: data.unitA1 });
    await expect(requestResponsibility(data, { departmentId: data.departmentA, unitId: data.unitA2 }))
      .rejects.toThrow(/exceeds the target membership unit scope/);
    await expect(requestResponsibility(data, { departmentId: data.departmentA, unitId: null }))
      .rejects.toThrow(/exceeds the target membership unit scope/);
    await expect(requestResponsibility(data, { departmentId: data.departmentA, unitId: data.unitA1 }))
      .resolves.toEqual(expect.any(String));
  });

  it("re-checks containment at approval because the target scope can narrow while a request waits", async () => {
    const data = await fixture();
    const id = await requestResponsibility(data, { departmentId: data.departmentA, unitId: null });
    await setMembershipScope(data, { departmentId: data.departmentB, unitId: null });
    await expect(approveResponsibility(data, id))
      .rejects.toThrow(/exceeds the target membership department scope/);

    const containedId = await requestResponsibility(data, { departmentId: data.departmentB, unitId: null });
    await expect(approveResponsibility(data, containedId)).resolves.toBeDefined();
  });
});
