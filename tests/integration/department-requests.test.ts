import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql, withContext } from "@medveris/db";
import { KAMPALA_TENANT } from "./support.js";

const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.MIGRATION_DATABASE_URL;
if (!runtimeUrl || !migrationUrl) throw new Error("DATABASE_URL and MIGRATION_DATABASE_URL are required");
const sql = createSql(runtimeUrl, { max: 2 });
const migrationSql = createSql(migrationUrl, { max: 1 });
const ADMIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const actor = { tenantId: KAMPALA_TENANT, userId: ADMIN_ID, actorKind: "staff" as const, roles: ["facility_admin"] };
const run = crypto.randomUUID();

let patientId: string;
let otherPatientId: string;
let otherPatientEncounterId: string;
let departmentId: string;

beforeAll(async () => {
  patientId = crypto.randomUUID();
  otherPatientId = crypto.randomUUID();
  otherPatientEncounterId = crypto.randomUUID();
  departmentId = crypto.randomUUID();
  await withContext(migrationSql, actor, async (tx) => {
    await tx`
      insert into patients (id, public_id, given_name, family_name, date_of_birth, sex, created_tenant_id)
      values
        (${patientId}, ${`MV-${crypto.randomUUID()}`}, 'Synthetic', ${`DepartmentRequest${run}`}, '1990-01-01', 'unknown', ${KAMPALA_TENANT}),
        (${otherPatientId}, ${`MV-${crypto.randomUUID()}`}, 'Synthetic', ${`DepartmentRequestOther${run}`}, '1990-01-01', 'unknown', ${KAMPALA_TENANT})
    `;
    await tx`
      insert into tenant_patient_links (id, tenant_id, patient_id)
      values
        (${crypto.randomUUID()}, ${KAMPALA_TENANT}, ${patientId}),
        (${crypto.randomUUID()}, ${KAMPALA_TENANT}, ${otherPatientId})
    `;
    await tx`
      insert into encounters (id, tenant_id, patient_id, state, reason, opened_at, created_by)
      values (${otherPatientEncounterId}, ${KAMPALA_TENANT}, ${otherPatientId}, 'in-progress', 'Synthetic request integrity test', now(), ${ADMIN_ID})
    `;
    await tx`
      insert into departments (id, tenant_id, code, name, department_type, created_by)
      values (${departmentId}, ${KAMPALA_TENANT}, ${`REQ-${run.slice(0, 8)}`}, ${`Request test ${run.slice(0, 8)}`}, 'other', ${ADMIN_ID})
    `;
  });
});

afterAll(async () => {
  await sql.end({ timeout: 5 });
  await migrationSql.end({ timeout: 5 });
});

describe("department request persistence", () => {
  it("supports patient-level standalone administrative requests and immutable events", async () => {
    const requestId = crypto.randomUUID();
    await withContext(sql, actor, async (tx) => {
      await tx`
        insert into department_requests (
          id, tenant_id, patient_id, department_id, routing_code, request_kind, description, requested_by
        ) values (
          ${requestId}, ${KAMPALA_TENANT}, ${patientId}, ${departmentId}, 'records', 'administrative',
          'Prepare a copy of the patient record', ${ADMIN_ID}
        )
      `;
      await tx`
        insert into department_request_events (id, tenant_id, request_id, event, to_status, actor_user_id, actor_roles)
        values (${crypto.randomUUID()}, ${KAMPALA_TENANT}, ${requestId}, 'created', 'requested', ${ADMIN_ID}, ${["facility_admin"]})
      `;
    });

    const rows = await withContext(sql, actor, async (tx) => tx`
      select patient_id, encounter_id, request_kind, department_id, status
        from department_requests where id = ${requestId}
    `);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      patientId,
      encounterId: null,
      requestKind: "administrative",
      departmentId,
      status: "requested",
    });

    await expect(withContext(sql, actor, async (tx) => tx`
      update department_request_events set note = 'mutated' where request_id = ${requestId}
    `)).rejects.toThrow(/permission denied/i);
    const events = await withContext(sql, actor, async (tx) => tx`
      select note from department_request_events where request_id = ${requestId}
    `);
    expect(events[0]?.note).toBeNull();
  });

  it("rejects an encounter belonging to another patient", async () => {
    await expect(withContext(sql, actor, async (tx) => tx`
      insert into department_requests (
        id, tenant_id, patient_id, encounter_id, department_id, routing_code, request_kind, description, requested_by
      ) values (
        ${crypto.randomUUID()}, ${KAMPALA_TENANT}, ${patientId}, ${otherPatientEncounterId}, ${departmentId},
        'records', 'administrative', 'Prepare a copy of the patient record', ${ADMIN_ID}
      )
    `)).rejects.toThrow(/department_request_encounter_mismatch/);
  });

  it("requires canonical records and an authorization basis for clinical request kinds", async () => {
    await expect(withContext(sql, actor, async (tx) => tx`
      insert into department_requests (
        id, tenant_id, patient_id, department_id, routing_code, request_kind, description,
        authorizing_clinician_id, authorization_basis, requested_by
      ) values (
        ${crypto.randomUUID()}, ${KAMPALA_TENANT}, ${patientId}, ${departmentId}, 'laboratory',
        'clinical-order', 'Request a laboratory order', ${ADMIN_ID}, 'Clinician authorised this request', ${ADMIN_ID}
      )
    `)).rejects.toThrow();
  });
});
