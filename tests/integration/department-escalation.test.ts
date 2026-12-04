import { afterAll, describe, expect, it } from "vitest";
import { createSql, withContext } from "@medveris/db";
import { maybeEscalateDepartmentRequests } from "../../apps/jobs/src/department-escalation.js";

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

interface Fixture {
  tenantId: string;
  userId: string;
  membershipId: string;
  patientId: string;
  departmentId: string;
  overdueRequestId: string;
  upcomingRequestId: string;
  completedRequestId: string;
}

async function fixture(): Promise<Fixture> {
  const tenantId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const membershipId = crypto.randomUUID();
  const patientId = crypto.randomUUID();
  const departmentId = crypto.randomUUID();
  const overdueRequestId = crypto.randomUUID();
  const upcomingRequestId = crypto.randomUUID();
  const completedRequestId = crypto.randomUUID();

  await migrationSql`
    insert into tenants (id, name, slug)
    values (${tenantId}, ${`Escalation ${tenantId.slice(0, 8)}`}, ${`escalation-${tenantId}`})
  `;
  await migrationSql`
    insert into users (id, email, password_hash, display_name, given_name, family_name)
    values (${userId}, ${`${userId}@example.test`}, 'test-hash', 'Escalation Test', 'Escalation', 'Test')
  `;
  await withContext(migrationSql, {
    tenantId, userId, membershipId, actorKind: "staff", roles: ["facility_admin"],
  }, async (tx) => {
    await tx`
      insert into patients (id, public_id, given_name, family_name, date_of_birth, created_tenant_id)
      values (${patientId}, ${`ESC-${patientId}`}, 'Synthetic', 'Escalation', '1990-01-01', ${tenantId})
    `;
  });
  await withContext(migrationSql, { tenantId, actorKind: "system", roles: ["facility_admin"] }, async (tx) => {
    await tx`insert into memberships (id, tenant_id, user_id, roles) values (${membershipId}, ${tenantId}, ${userId}, ARRAY['nurse']::text[])`;
    await tx`insert into tenant_patient_links (id, tenant_id, patient_id) values (${crypto.randomUUID()}, ${tenantId}, ${patientId})`;
    await tx`
      insert into departments (id, tenant_id, code, name, department_type)
      values (${departmentId}, ${tenantId}, ${`ESC-${departmentId.slice(0, 8)}`}, 'Escalation Nursing', 'outpatient')
    `;
  });
  await withContext(migrationSql, {
    tenantId, userId, membershipId, actorKind: "staff", roles: ["nurse"], departmentId,
  }, async (tx) => {
    await tx`
      insert into department_requests (
        id, tenant_id, patient_id, department_id, routing_code, request_kind, description,
        priority, status, due_at, source, requested_by, completed_at
      ) values
        (${overdueRequestId}, ${tenantId}, ${patientId}, ${departmentId}, 'nursing', 'administrative',
         'Overdue escalation fixture', 'urgent', 'requested', now() - interval '2 hours', 'staff', ${userId}, null),
        (${upcomingRequestId}, ${tenantId}, ${patientId}, ${departmentId}, 'nursing', 'administrative',
         'Upcoming escalation fixture', 'routine', 'accepted', now() + interval '7 days', 'staff', ${userId}, null),
        (${completedRequestId}, ${tenantId}, ${patientId}, ${departmentId}, 'nursing', 'administrative',
         'Completed escalation fixture', 'routine', 'completed', now() - interval '2 hours', 'staff', ${userId}, now() - interval '1 hour')
    `;
  });

  return { tenantId, userId, membershipId, patientId, departmentId, overdueRequestId, upcomingRequestId, completedRequestId };
}

function escalatedEvents(tenantId: string, requestId: string) {
  return withContext(migrationSql, { tenantId, actorKind: "system" }, async (tx) => tx`
    select event, changes, actor_user_id, actor_roles
      from department_request_events
     where request_id = ${requestId}
  `);
}

describe("department escalation sweep", () => {
  it("escalates only open requests whose escalation window has arrived, once per due date", async () => {
    const data = await fixture();
    const now = Date.now();

    const first = await maybeEscalateDepartmentRequests(jobsSql, now);
    expect(first.error).toBeNull();
    expect(first.escalated).toBeGreaterThanOrEqual(1);

    const overdue = await escalatedEvents(data.tenantId, data.overdueRequestId);
    expect(overdue).toHaveLength(1);
    expect(overdue[0]).toMatchObject({ event: "escalated", actorUserId: null, actorRoles: [] });
    expect(overdue[0]?.changes).toMatchObject({
      routingCode: "nursing",
      priority: "urgent",
      source: "jobs.department-escalation",
    });
    expect(await escalatedEvents(data.tenantId, data.upcomingRequestId)).toEqual([]);
    expect(await escalatedEvents(data.tenantId, data.completedRequestId)).toEqual([]);

    const outbox = await jobsSql`
      select event_type, aggregate_id, payload
        from outbox_events
       where tenant_id = ${data.tenantId} and event_type = 'department.request.escalated'
    `;
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ aggregateId: data.overdueRequestId });

    // A later sweep must not duplicate the escalation for an unchanged due date.
    const second = await maybeEscalateDepartmentRequests(jobsSql, now + 6 * 60_000);
    expect(second.error).toBeNull();
    expect(second.escalated).toBe(0);
    expect(await escalatedEvents(data.tenantId, data.overdueRequestId)).toHaveLength(1);

    // A moved due date is a new escalation obligation.
    const moved = await withContext(migrationSql, {
      tenantId: data.tenantId, userId: data.userId, membershipId: data.membershipId,
      actorKind: "staff", roles: ["nurse"], departmentId: data.departmentId,
    }, async (tx) => tx`
      update department_requests set due_at = now() - interval '3 hours'
       where id = ${data.overdueRequestId}
      returning id
    `);
    expect(moved).toHaveLength(1);
    const third = await maybeEscalateDepartmentRequests(jobsSql, now + 12 * 60_000);
    expect(third.error).toBeNull();
    expect(third.escalated).toBeGreaterThanOrEqual(1);
    expect(await escalatedEvents(data.tenantId, data.overdueRequestId)).toHaveLength(2);
  });
});
