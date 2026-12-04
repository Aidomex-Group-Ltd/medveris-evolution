import { afterAll, describe, expect, it } from "vitest";
import { createSql, withContext } from "@medveris/db";
import { maybeExpireRbacShadowGrants } from "../../apps/jobs/src/rbac.js";

const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.MIGRATION_DATABASE_URL;
const jobsUrl = process.env.JOBS_DATABASE_URL;
if (!runtimeUrl || !migrationUrl || !jobsUrl) throw new Error("DATABASE_URL, MIGRATION_DATABASE_URL and JOBS_DATABASE_URL are required");

const runtimeSql = createSql(runtimeUrl, { max: 1 });
const migrationSql = createSql(migrationUrl, { max: 1 });
const jobsSql = createSql(jobsUrl, { max: 1 });

afterAll(async () => {
  await runtimeSql.end({ timeout: 5 });
  await migrationSql.end({ timeout: 5 });
  await jobsSql.end({ timeout: 5 });
});

/**
 * Facility prefixes are globally unique and derived from the facility name, so repeated runs with
 * the same synthetic names would exhaust that name's prefix space in a long-lived test database.
 * Each fixture tenant takes an explicit random prefix instead.
 */
async function createTenant(name: string, slug: string, id: string = crypto.randomUUID()): Promise<string> {
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const prefix = [...crypto.randomUUID().replace(/[^a-z]/g, "")]
      .slice(0, 3).join("").toUpperCase().padEnd(3, "Q");
    try {
      await migrationSql`
        insert into tenants (id, name, slug, patient_id_prefix)
        values (${id}, ${name}, ${slug}, ${prefix})
      `;
      return id;
    } catch (error) {
      if ((error as { code?: string }).code !== "23505") throw error;
    }
  }
  throw new Error(`Could not allocate a synthetic facility prefix for ${name}`);
}

describe("responsibility shadow persistence isolation", () => {
  it("backfills shadow rows and restricts runtime reads to the active membership and tenant", async () => {
    const tenantA = crypto.randomUUID();
    const tenantB = crypto.randomUUID();
    const userA = crypto.randomUUID();
    const userB = crypto.randomUUID();
    const membershipA = crypto.randomUUID();
    const membershipB = crypto.randomUUID();

    await createTenant("RBAC Shadow Test A", `rbac-shadow-a-${tenantA}`, tenantA);
    await createTenant("RBAC Shadow Test B", `rbac-shadow-b-${tenantB}`, tenantB);
    await migrationSql`
      insert into users (id, email, password_hash, display_name, given_name, family_name)
      values (${userA}, ${`${userA}@example.test`}, 'test-hash', 'RBAC Test A', 'RBAC', 'Test A'),
             (${userB}, ${`${userB}@example.test`}, 'test-hash', 'RBAC Test B', 'RBAC', 'Test B')
    `;

    for (const [tenantId, userId, membershipId] of [
      [tenantA, userA, membershipA],
      [tenantB, userB, membershipB],
    ] as const) {
      await withContext(migrationSql, { tenantId, userId, actorKind: "system", roles: ["nurse"] }, async (tx) => {
        await tx`
          insert into memberships (id, tenant_id, user_id, roles)
          values (${membershipId}, ${tenantId}, ${userId}, ARRAY['nurse']::text[])
        `;
      });
    }

    await expect(withContext(runtimeSql, {
      tenantId: tenantA,
      userId: userA,
      membershipId: membershipA,
      actorKind: "staff",
      roles: ["facility_admin"],
    }, async (tx) => tx`
      insert into staff_responsibilities (
        id, tenant_id, membership_id, responsibility_code, status, source_kind, requested_by, request_reason
      ) values (
        ${crypto.randomUUID()}, ${tenantB}, ${membershipB}, 'facility_operations', 'requested', 'manual',
        ${userA}, 'Cross-tenant RBAC request must be denied'
      )
    `)).rejects.toThrow();

    const firstBackfill = await migrationSql`select * from app.backfill_shadow_responsibilities()`;
    const secondBackfill = await migrationSql`select * from app.backfill_shadow_responsibilities()`;
    expect(firstBackfill[0]?.expectedMembershipAssignments).toBe(firstBackfill[0]?.actualMembershipAssignments);
    expect(firstBackfill[0]?.expectedRoleGrantAssignments).toBe(firstBackfill[0]?.actualRoleGrantAssignments);
    expect(secondBackfill[0]?.actualMembershipAssignments).toBe(firstBackfill[0]?.actualMembershipAssignments);
    expect(secondBackfill[0]?.actualRoleGrantAssignments).toBe(firstBackfill[0]?.actualRoleGrantAssignments);

    const ownRows = await withContext(runtimeSql, {
      tenantId: tenantA,
      userId: userA,
      membershipId: membershipA,
      actorKind: "staff",
      roles: ["nurse"],
    }, async (tx) => tx`
      select id, tenant_id, membership_id, responsibility_code, status
        from staff_responsibilities
       where tenant_id = ${tenantA}
    `);
    expect(ownRows).toHaveLength(1);
    expect(ownRows[0]).toEqual(expect.objectContaining({
      tenantId: tenantA,
      membershipId: membershipA,
      responsibilityCode: "nursing",
      status: "shadow",
    }));

    const crossTenantRows = await withContext(runtimeSql, {
      tenantId: tenantA,
      userId: userA,
      membershipId: membershipA,
      actorKind: "staff",
      roles: ["nurse"],
    }, async (tx) => tx`
      select id from staff_responsibilities where tenant_id = ${tenantB}
    `);
    expect(crossTenantRows).toEqual([]);

    const events = await withContext(runtimeSql, {
      tenantId: tenantA,
      userId: userA,
      membershipId: membershipA,
      actorKind: "staff",
      roles: ["nurse"],
    }, async (tx) => tx`
      select resource_id, action from access_review_events
       where subject_membership_id = ${membershipA}
    `);
    expect(events).toContainEqual(expect.objectContaining({
      resourceId: ownRows[0]?.id,
      action: "rbac.staff_responsibilities.insert",
    }));
    expect(events).toHaveLength(1);

    const updatedMembership = await withContext(migrationSql, {
      tenantId: tenantA,
      userId: userA,
      membershipId: membershipB,
      actorKind: "staff",
      roles: ["facility_admin"],
    }, async (tx) => tx`
      update memberships
         set roles = ARRAY['clinician']::text[]
       where id = ${membershipA}
      returning roles
    `);
    expect(updatedMembership).toHaveLength(1);
    const changedMembershipRows = await withContext(runtimeSql, {
      tenantId: tenantA,
      userId: userA,
      membershipId: membershipA,
      actorKind: "staff",
      roles: ["clinician"],
    }, async (tx) => tx`
      select responsibility_code, source_legacy_role, status
        from staff_responsibilities
       where membership_id = ${membershipA}
         and source_kind = 'legacy_membership'
    `);
    expect(changedMembershipRows).toContainEqual(expect.objectContaining({
      responsibilityCode: "nursing",
      sourceLegacyRole: "nurse",
      status: "expired",
    }));
    expect(changedMembershipRows).toContainEqual(expect.objectContaining({
      responsibilityCode: "clinical_care",
      sourceLegacyRole: "clinician",
      status: "shadow",
    }));

    const roleGrantId = crypto.randomUUID();
    await withContext(migrationSql, {
      tenantId: tenantA,
      userId: userB,
      actorKind: "staff",
      roles: ["facility_admin"],
    }, async (tx) => tx`
      insert into role_grants (
        id, tenant_id, user_id, role, status, requested_by, approved_by
      ) values (
        ${roleGrantId}, ${tenantA}, ${userA}, 'nurse', 'approved', ${userA}, ${userB}
      )
    `);
    const roleGrantRows = await withContext(runtimeSql, {
      tenantId: tenantA,
      userId: userA,
      membershipId: membershipA,
      actorKind: "staff",
      roles: ["clinician"],
    }, async (tx) => tx`
      select responsibility_code, source_legacy_role, status
        from staff_responsibilities
       where source_role_grant_id = ${roleGrantId}
    `);
    expect(roleGrantRows).toEqual([
      expect.objectContaining({
        responsibilityCode: "nursing",
        sourceLegacyRole: "nurse",
        status: "shadow",
      }),
    ]);

    await withContext(migrationSql, {
      tenantId: tenantA,
      userId: userB,
      actorKind: "staff",
      roles: ["facility_admin"],
    }, async (tx) => tx`
      update role_grants
         set expires_at = now() + interval '1 day'
       where id = ${roleGrantId}
    `);
    const refreshedRoleGrant = await withContext(runtimeSql, {
      tenantId: tenantA,
      userId: userA,
      membershipId: membershipA,
      actorKind: "staff",
      roles: ["clinician"],
    }, async (tx) => tx`
      select expires_at
        from staff_responsibilities
       where source_role_grant_id = ${roleGrantId}
    `);
    expect(refreshedRoleGrant[0]?.expiresAt).toBeInstanceOf(Date);

    await withContext(migrationSql, {
      tenantId: tenantA,
      userId: userB,
      actorKind: "staff",
      roles: ["facility_admin"],
    }, async (tx) => tx`
      update role_grants
         set role = 'clinician'
       where id = ${roleGrantId}
    `);
    const changedRoleGrantRows = await withContext(runtimeSql, {
      tenantId: tenantA,
      userId: userA,
      membershipId: membershipA,
      actorKind: "staff",
      roles: ["clinician"],
    }, async (tx) => tx`
      select responsibility_code, source_legacy_role, status
        from staff_responsibilities
       where source_role_grant_id = ${roleGrantId}
    `);
    expect(changedRoleGrantRows).toContainEqual(expect.objectContaining({
      responsibilityCode: "nursing",
      sourceLegacyRole: "nurse",
      status: "expired",
    }));
    expect(changedRoleGrantRows).toContainEqual(expect.objectContaining({
      responsibilityCode: "clinical_care",
      sourceLegacyRole: "clinician",
      status: "shadow",
    }));

    await withContext(migrationSql, {
      tenantId: tenantA,
      userId: userB,
      actorKind: "staff",
      roles: ["facility_admin"],
    }, async (tx) => tx`
      update role_grants
         set status = 'revoked', revoked_at = now()
       where id = ${roleGrantId}
    `);
    const revokedRoleGrant = await withContext(runtimeSql, {
      tenantId: tenantA,
      userId: userA,
      membershipId: membershipA,
      actorKind: "staff",
      roles: ["clinician"],
    }, async (tx) => tx`
      select status, expired_at
        from staff_responsibilities
       where source_role_grant_id = ${roleGrantId}
    `);
    expect(revokedRoleGrant).toHaveLength(2);
    expect(revokedRoleGrant.every((row) => row.status === "expired" && row.expiredAt instanceof Date)).toBe(true);

    const departmentScope = crypto.randomUUID();
    const otherDepartment = crypto.randomUUID();
    const departmentResults = await withContext(runtimeSql, {
      tenantId: tenantA,
      userId: userA,
      membershipId: membershipA,
      actorKind: "staff",
      roles: ["department_admin"],
      departmentId: departmentScope,
    }, async (tx) => tx`
      select app.rbac_in_scope(${departmentScope}, null) as same_department,
             app.rbac_in_scope(${otherDepartment}, null) as other_department
    `);
    expect(departmentResults[0]).toMatchObject({ sameDepartment: true, otherDepartment: false });

    const unitScope = crypto.randomUUID();
    const unitResults = await withContext(runtimeSql, {
      tenantId: tenantA,
      userId: userA,
      membershipId: membershipA,
      actorKind: "staff",
      roles: ["unit_lead"],
      unitId: unitScope,
    }, async (tx) => tx`
      select app.rbac_in_scope(null, ${unitScope}) as same_unit,
             app.rbac_in_scope(null, ${otherDepartment}) as other_unit
    `);
    expect(unitResults[0]).toMatchObject({ sameUnit: true, otherUnit: false });
  });

  it("expires due shadow records only through the system job actor", async () => {
    const tenantId = crypto.randomUUID();
    const userId = crypto.randomUUID();
    const membershipId = crypto.randomUUID();
    await createTenant("RBAC Expiry Test", `rbac-expiry-${tenantId}`, tenantId);
    await migrationSql`
      insert into users (id, email, password_hash, display_name, given_name, family_name)
      values (${userId}, ${`${userId}@example.test`}, 'test-hash', 'RBAC Expiry', 'RBAC', 'Expiry')
    `;
    await withContext(migrationSql, { tenantId, userId, actorKind: "system", roles: ["facility_admin"] }, async (tx) => {
      await tx`
        insert into memberships (id, tenant_id, user_id, roles)
        values (${membershipId}, ${tenantId}, ${userId}, ARRAY['facility_admin']::text[])
      `;
    });

    const expiredResponsibilityId = crypto.randomUUID();
    const activeResponsibilityId = crypto.randomUUID();
    const expiredGrantId = crypto.randomUUID();
    await withContext(runtimeSql, {
      tenantId, userId, membershipId, actorKind: "staff", roles: ["facility_admin"],
    }, async (tx) => {
      await tx`
        insert into staff_responsibilities (
          id, tenant_id, membership_id, responsibility_code, status, source_kind, requested_by,
          request_reason, starts_at, expires_at
        ) values
          (${expiredResponsibilityId}, ${tenantId}, ${membershipId}, 'facility_operations', 'requested', 'manual',
           ${userId}, 'Synthetic due responsibility for expiry test', now() - interval '2 days', now() - interval '1 day'),
          (${activeResponsibilityId}, ${tenantId}, ${membershipId}, 'facility_governance', 'requested', 'manual',
           ${userId}, 'Synthetic active responsibility for expiry test', now(), now() + interval '1 day')
      `;
      await tx`
        insert into permission_grants (
          id, tenant_id, membership_id, permission_code, effect, status, requested_by,
          request_reason, starts_at, expires_at
        ) values (
          ${expiredGrantId}, ${tenantId}, ${membershipId}, 'clinical.record.read_authorized', 'deny',
          'requested', ${userId}, 'Synthetic due permission grant for expiry test',
          now() - interval '2 days', now() - interval '1 day'
        )
      `;
    });

    const result = await maybeExpireRbacShadowGrants(jobsSql, Date.now() + 10 * 60_000);
    expect(result.error).toBeNull();
    expect(result.responsibilities).toBeGreaterThanOrEqual(1);
    expect(result.permissionGrants).toBeGreaterThanOrEqual(1);

    const state = await withContext(runtimeSql, {
      tenantId, userId, membershipId, actorKind: "staff", roles: ["facility_admin"],
    }, async (tx) => tx`
      select id, status, expired_at from staff_responsibilities
       where membership_id = ${membershipId}
      union all
      select id, status, expired_at from permission_grants
       where membership_id = ${membershipId}
    `);
    expect(state).toContainEqual(expect.objectContaining({ id: expiredResponsibilityId, status: "expired" }));
    expect(state).toContainEqual(expect.objectContaining({ id: expiredGrantId, status: "expired" }));
    expect(state).toContainEqual(expect.objectContaining({ id: activeResponsibilityId, status: "requested" }));
    expect(state.filter((row) => row.status === "expired").every((row) => row.expiredAt)).toBe(true);

    await expect(withContext(runtimeSql, {
      tenantId, userId, membershipId, actorKind: "staff", roles: ["facility_admin"],
    }, async (tx) => tx`
      update staff_responsibilities set status = 'expired', expired_at = now()
       where id = ${activeResponsibilityId}
    `)).rejects.toThrow();
  });
});
