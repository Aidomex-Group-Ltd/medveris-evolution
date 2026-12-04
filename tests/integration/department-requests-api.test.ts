import { beforeAll, describe, expect, it } from "vitest";
import { KAMPALA_TENANT, createHarness, type Session } from "./support.js";

const h = createHarness("department-requests-api");
const run = crypto.randomUUID().slice(0, 8);

let admin: Session;
let clinician: Session;
let reception: Session;
let lab: Session;
let departmentId: string;
let patientId: string;
let clinicianUserId: string;

async function get(session: Session, path: string, status = 200): Promise<any> {
  return h.expectOk(await h.call(session, path), status);
}

beforeAll(async () => {
  [admin, clinician, reception, lab] = await Promise.all([
    h.login("admin@medveris.local"),
    h.login("clinician@medveris.local"),
    h.login("reception@medveris.local"),
    h.login("lab@medveris.local"),
  ]);
  const department = await h.post(admin, "/api/v1/organization/departments", {
    code: `REQ-${run}`,
    name: `Requests ${run}`,
    departmentType: "patient-access",
  });
  departmentId = department.department.id;
  patientId = await h.registerPatient(reception, `DeptRequest${run}`);
  const me = await get(clinician, "/api/v1/me");
  clinicianUserId = me.user.id;
});

describe("departmental request lifecycle", () => {
  let requestId: string;
  let version: number;

  it("creates a patient-level standalone administrative request without fabricating an encounter", async () => {
    const body = await h.post(reception, "/api/v1/department-requests", {
      patientId,
      departmentId,
      routingCode: "records",
      requestKind: "administrative",
      description: "Prepare a certified copy of the patient record",
      priority: "urgent",
      dueAt: new Date(Date.now() - 60_000).toISOString(),
    });
    requestId = body.request.id;
    version = body.request.version;
    expect(body.request).toMatchObject({
      patientId,
      encounterId: null,
      departmentId,
      routingCode: "records",
      requestKind: "administrative",
      status: "requested",
      priority: "urgent",
      overdue: true,
    });
  });

  it("replays an identical request with the same Idempotency-Key", async () => {
    const key = `dept-${crypto.randomUUID()}`;
    const payload = {
      patientId,
      departmentId,
      routingCode: "records",
      requestKind: "administrative",
      description: "Prepare a discharge summary copy",
    };
    const first = await h.post(reception, "/api/v1/department-requests", payload, 201, key);
    const replay = await h.post(reception, "/api/v1/department-requests", payload, 200, key);
    expect(replay.replayed).toBe(true);
    expect(replay.request.id).toBe(first.request.id);
  });

  it("rejects a clinical request without a canonical record", async () => {
    const response = await h.call(clinician, "/api/v1/department-requests", {
      method: "POST",
      body: JSON.stringify({
        patientId,
        departmentId,
        routingCode: "laboratory",
        requestKind: "clinical-order",
        description: "Full blood count",
        authorizingClinicianId: clinicianUserId,
        authorizationBasis: "Clinician authorised this request",
      }),
    });
    expect(response.status).toBe(422);
  });

  it("hides records requests from staff of another department", async () => {
    const response = await h.call(lab, `/api/v1/department-requests/${requestId}`);
    expect(response.status).toBe(403);
    const transition = await h.call(lab, `/api/v1/department-requests/${requestId}/transitions`, {
      method: "POST",
      body: JSON.stringify({ status: "accepted", expectedVersion: version }),
    });
    expect(transition.status).toBe(403);
  });

  it("assigns a request to active staff and records the event", async () => {
    const assigned = await h.post(admin, `/api/v1/department-requests/${requestId}/assign`, {
      expectedVersion: version,
      assigneeUserId: clinicianUserId,
      note: "Please prepare this today",
    }, 200);
    version = assigned.request.version;
    const detail = await get(admin, `/api/v1/department-requests/${requestId}`);
    expect(detail.request.assignedTo).toBe(clinicianUserId);
    expect(detail.events.some((event: any) => event.event === "assigned")).toBe(true);
  });

  it("accepts, starts and completes the request with optimistic version checks", async () => {
    const accepted = await h.post(admin, `/api/v1/department-requests/${requestId}/transitions`, {
      status: "accepted", expectedVersion: version,
    }, 200);
    version = accepted.request.version;
    const started = await h.post(admin, `/api/v1/department-requests/${requestId}/transitions`, {
      status: "in-progress", expectedVersion: version,
    }, 200);
    version = started.request.version;

    const stale = await h.call(admin, `/api/v1/department-requests/${requestId}/transitions`, {
      method: "POST",
      body: JSON.stringify({ status: "completed", expectedVersion: version - 1 }),
    });
    expect(stale.status).toBe(409);

    const completed = await h.post(admin, `/api/v1/department-requests/${requestId}/transitions`, {
      status: "completed", expectedVersion: version, note: "Copy prepared and collected",
    }, 200);
    const detail = await get(admin, `/api/v1/department-requests/${requestId}`);
    expect(detail.request.status).toBe("completed");
    expect(detail.request.overdue).toBe(false);
    expect(detail.request.version).toBe(completed.request.version);
    const statuses = detail.events
      .filter((event: any) => event.event === "status-changed")
      .map((event: any) => `${event.fromStatus}->${event.toStatus}`);
    expect(statuses).toEqual(["requested->accepted", "accepted->in-progress", "in-progress->completed"]);
  });

  it("refuses to change a terminal request", async () => {
    const response = await h.call(admin, `/api/v1/department-requests/${requestId}`, {
      method: "PATCH",
      body: JSON.stringify({ expectedVersion: version + 2, priority: "routine" }),
    });
    expect(response.status).toBe(409);
  });
});

describe("department queues", () => {
  it("lists and reads a department queue with its requests", async () => {
    const created = await h.post(admin, "/api/v1/department-requests", {
      patientId,
      departmentId,
      routingCode: "records",
      requestKind: "administrative",
      description: "File the paper record",
    });
    const overview = await get(admin, "/api/v1/department-queues");
    const entry = overview.departments.find((row: any) => row.departmentId === departmentId);
    expect(entry).toMatchObject({ departmentId, open: expect.any(Number) });
    expect(entry.open).toBeGreaterThanOrEqual(1);

    const queue = await get(admin, `/api/v1/department-queues/${departmentId}`);
    expect(queue.items.map((item: any) => item.id)).toContain(created.request.id);
  });

  it("keeps /work-queues/:department compatible for laboratory requests", async () => {
    const created = await h.post(admin, "/api/v1/department-requests", {
      patientId,
      departmentId,
      routingCode: "laboratory",
      requestKind: "administrative",
      description: "Collect a specimen for the lab",
    });
    const queue = await get(lab, "/api/v1/work-queues/laboratory");
    expect(queue.requests.map((item: any) => item.id)).toContain(created.request.id);
  });

  it("does not expose another tenant's request after a facility switch", async () => {
    const created = await h.post(admin, "/api/v1/department-requests", {
      patientId,
      departmentId,
      routingCode: "records",
      requestKind: "administrative",
      description: "Cross-tenant isolation probe",
    });
    const facilities = await get(admin, "/api/v1/me/facilities");
    const other = facilities.facilities.find((facility: any) => facility.tenantId !== KAMPALA_TENANT);
    expect(other).toBeTruthy();
    await h.post(admin, "/api/v1/me/context", { tenantId: other.tenantId }, 200);
    const hidden = await h.call(admin, `/api/v1/department-requests/${created.request.id}`);
    expect(hidden.status).toBe(404);
    await h.post(admin, "/api/v1/me/context", { tenantId: KAMPALA_TENANT }, 200);
  });
});
