import { afterAll, describe, expect, it } from "vitest";
import { createSql, withContext } from "@medveris/db";
import { maybeEscalateDepartmentRequests } from "../../apps/jobs/src/department-escalation.js";
import { outboxDispatch } from "../../apps/jobs/src/dispatch.js";
import { loadOutboxEvent, type OutboxEvent } from "../../apps/jobs/src/outbox.js";
import { consumeJobBatch, toJobMessage, type QueueMessage } from "../../apps/jobs/src/queue.js";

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

interface StaffMember {
  userId: string;
  membershipId: string;
}

interface Fixture {
  tenantId: string;
  lead: StaffMember | null;
  admin: StaffMember;
  departmentId: string;
  requestId: string;
}

async function staff(tenantId: string, roles: string[], withDepartment?: string): Promise<StaffMember> {
  const userId = crypto.randomUUID();
  const membershipId = crypto.randomUUID();
  await migrationSql`
    insert into users (id, email, password_hash, display_name, given_name, family_name)
    values (${userId}, ${`${userId}@example.test`}, 'test-hash', 'Escalation Recipient', 'Escalation', 'Recipient')
  `;
  await withContext(migrationSql, { tenantId, actorKind: "system", roles: ["facility_admin"] }, async (tx) => {
    await tx`insert into memberships (id, tenant_id, user_id, roles) values (${membershipId}, ${tenantId}, ${userId}, ${roles})`;
  });
  if (!withDepartment) return { userId, membershipId };

  const staffPersonId = crypto.randomUUID();
  const engagementId = crypto.randomUUID();
  await withContext(migrationSql, { tenantId, actorKind: "system", roles: ["facility_admin"] }, async (tx) => {
    await tx`
      insert into staff_persons (id, staff_ref, user_id, given_name, family_name)
      values (${staffPersonId}, ${`ESC-${staffPersonId}`}, ${userId}, 'Escalation', 'Lead')
    `;
    await tx`
      insert into engagements (id, tenant_id, staff_person_id, engagement_type, start_date, status, approved_by, approved_at)
      values (${engagementId}, ${tenantId}, ${staffPersonId}, 'employee', current_date, 'active', ${userId}, now())
    `;
    await tx`
      insert into department_assignments (id, tenant_id, engagement_id, department_id, is_primary, starts_on, created_by)
      values (${crypto.randomUUID()}, ${tenantId}, ${engagementId}, ${withDepartment}, true, current_date, ${userId})
    `;
  });
  return { userId, membershipId };
}

async function fixture(withLead: boolean): Promise<Fixture> {
  const tenantId = crypto.randomUUID();
  const patientId = crypto.randomUUID();
  const departmentId = crypto.randomUUID();
  const requestId = crypto.randomUUID();

  await migrationSql`
    insert into tenants (id, name, slug)
    values (${tenantId}, ${`Escalation delivery ${tenantId.slice(0, 8)}`}, ${`escalation-delivery-${tenantId}`})
  `;
  const admin = await staff(tenantId, ["facility_admin"]);

  await withContext(migrationSql, {
    tenantId, userId: admin.userId, membershipId: admin.membershipId, actorKind: "staff", roles: ["facility_admin"],
  }, async (tx) => {
    await tx`
      insert into departments (id, tenant_id, code, name, department_type)
      values (${departmentId}, ${tenantId}, ${`ESCN-${departmentId.slice(0, 8)}`}, 'Escalation Delivery', 'outpatient')
    `;
  });

  const lead = withLead ? await staff(tenantId, ["nurse", "department_lead"], departmentId) : null;

  await withContext(migrationSql, {
    tenantId, userId: admin.userId, membershipId: admin.membershipId, actorKind: "staff", roles: ["facility_admin"],
  }, async (tx) => {
    await tx`
      insert into patients (id, public_id, given_name, family_name, date_of_birth, created_tenant_id)
      values (${patientId}, ${`ESCN-${patientId}`}, 'Synthetic', 'Notify', '1990-01-01', ${tenantId})
    `;
    await tx`insert into tenant_patient_links (id, tenant_id, patient_id) values (${crypto.randomUUID()}, ${tenantId}, ${patientId})`;
    await tx`
      insert into department_requests (
        id, tenant_id, patient_id, department_id, routing_code, request_kind, description,
        priority, status, due_at, source, requested_by
      ) values (
        ${requestId}, ${tenantId}, ${patientId}, ${departmentId}, 'nursing', 'administrative',
        'Escalation delivery fixture', 'urgent', 'requested', now() - interval '2 hours', 'staff', ${admin.userId}
      )
    `;
  });

  return { tenantId, lead, admin, departmentId, requestId };
}

async function escalatedEvent(tenantId: string, requestId: string): Promise<OutboxEvent> {
  const rows = await jobsSql`
    select id from outbox_events
     where tenant_id = ${tenantId} and aggregate_id = ${requestId} and event_type = 'department.request.escalated'
  `;
  expect(rows).toHaveLength(1);
  const event = await loadOutboxEvent(jobsSql, String(rows[0]!.id));
  if (!event) throw new Error("escalation outbox event missing");
  return event;
}

function messageFor(event: OutboxEvent): QueueMessage {
  return { id: event.id, body: toJobMessage(event), attempts: 1, ack: () => undefined, retry: () => undefined };
}

async function deliver(event: OutboxEvent): Promise<Record<string, number>> {
  return consumeJobBatch(
    { queue: "medveris-jobs", messages: [messageFor(event)] },
    { sql: jobsSql, dlq: null, realtime: null, realtimeEventTypes: [], dispatch: outboxDispatch(jobsSql, undefined) },
  );
}

async function inbox(tenantId: string, member: StaffMember): Promise<Array<Record<string, unknown>>> {
  return withContext(runtimeSql, {
    tenantId, userId: member.userId, membershipId: member.membershipId, actorKind: "staff", roles: ["nurse"],
  }, async (tx) => tx`
    select kind, title, body, resource_type, resource_id, dedupe_key
      from notifications
  `);
}

describe("department escalation notification delivery", () => {
  it("notifies the department lead through the outbox consumer and never notifies the tenant admin", async () => {
    const data = await fixture(true);
    const sweep = await maybeEscalateDepartmentRequests(jobsSql, Date.now() + 30 * 60_000);
    expect(sweep.error).toBeNull();

    const event = await escalatedEvent(data.tenantId, data.requestId);
    const counts = await deliver(event);
    expect(counts.processed).toBe(1);

    const leadInbox = await inbox(data.tenantId, data.lead!);
    expect(leadInbox).toHaveLength(1);
    expect(leadInbox[0]).toMatchObject({
      kind: "department-escalation",
      title: "Overdue nursing request",
      resourceType: "department-request",
      resourceId: data.requestId,
    });
    expect(String(leadInbox[0]!.body)).toContain("urgent request in the nursing queue passed its due time");
    expect(String(leadInbox[0]!.body)).not.toContain("Synthetic");

    expect(await inbox(data.tenantId, data.admin)).toEqual([]);

    const processed = await jobsSql`select status, last_error from outbox_events where id = ${event.id}`;
    expect(processed[0]).toMatchObject({ status: "processed", lastError: "department-escalation-notified:1" });

    // Redelivery of the same event is deduplicated by the consumer and again by the inbox key.
    const redelivered = await deliver(event);
    expect(redelivered.deduplicated).toBe(1);
    expect(await inbox(data.tenantId, data.lead!)).toHaveLength(1);

    // A replayed outbox row (new event id, same request and due date) must not notify twice either.
    const replayId = crypto.randomUUID();
    await jobsSql`
      insert into outbox_events (id, tenant_id, event_type, aggregate_id, payload, idempotency_key)
      values (${replayId}, ${data.tenantId}, 'department.request.escalated', ${data.requestId},
              ${jobsSql.json(event.payload as never)}, ${`department-escalation-replay:${replayId}`})
    `;
    const replay = await loadOutboxEvent(jobsSql, replayId);
    const replayed = await deliver(replay!);
    expect(replayed.processed).toBe(1);
    expect(await inbox(data.tenantId, data.lead!)).toHaveLength(1);
    const replayRow = await jobsSql`select last_error from outbox_events where id = ${replayId}`;
    expect(replayRow[0]?.lastError).toBe("department-escalation-no-new-recipients");
  });

  it("falls back to facility administrators when the receiving department has no lead", async () => {
    const data = await fixture(false);
    const sweep = await maybeEscalateDepartmentRequests(jobsSql, Date.now() + 60 * 60_000);
    expect(sweep.error).toBeNull();

    const event = await escalatedEvent(data.tenantId, data.requestId);
    const counts = await deliver(event);
    expect(counts.processed).toBe(1);

    const adminInbox = await inbox(data.tenantId, data.admin);
    expect(adminInbox).toHaveLength(1);
    expect(adminInbox[0]).toMatchObject({ kind: "department-escalation", resourceId: data.requestId });
  });
});
