import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Session } from "./support.js";

/**
 * Spec §5 department stages and §7 pay before service, with universal care billing switched on,
 * plus a switch-off control. Owner decisions 2026-12-06: the facility deposit percentage applies
 * to the departments it selects; urgent and emergency work always proceeds (audited); finance and
 * facility administrators may override a routine request with a reason.
 */
const h = createHarness("department-workflow-prepayment", { env: { FEATURE_UNIVERSAL_BILLING: "true" } });
const off = createHarness("department-workflow-prepayment-off");
const run = crypto.randomUUID().slice(0, 8);

let admin: Session;
let finance: Session;
let reception: Session;
let lab: Session;
let offLab: Session;
let offReception: Session;
let departmentId: string;
let patientId: string;
let otherPatientId: string;
let serviceId: string;
let savedPolicy: any;

async function get(session: Session, path: string, harness = h): Promise<any> {
  return harness.expectOk(await harness.call(session, path));
}

async function attempt(session: Session, path: string, body: unknown, harness = h): Promise<{ status: number; body: any }> {
  const response = await harness.call(session, path, { method: "POST", body: JSON.stringify(body) });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

async function labRequest(priority: "routine" | "urgent" | "emergency", session = reception, harness = h): Promise<{ id: string; version: number }> {
  const created = await harness.post(session, "/api/v1/department-requests", {
    patientId, departmentId, routingCode: "laboratory", requestKind: "administrative",
    description: `Collect a sample (${priority})`, priority,
  });
  return { id: created.request.id, version: created.request.version };
}

beforeAll(async () => {
  [admin, finance, reception, lab] = await Promise.all([
    h.login("admin@medveris.local"),
    h.login("finance@medveris.local"),
    h.login("reception@medveris.local"),
    h.login("lab@medveris.local"),
  ]);
  [offLab, offReception] = await Promise.all([off.login("lab@medveris.local"), off.login("reception@medveris.local")]);
  const department = await h.post(admin, "/api/v1/organization/departments", {
    code: `PAY-${run}`, name: `Prepayment ${run}`, departmentType: "patient-access",
  });
  departmentId = department.department.id;
  patientId = await h.registerPatient(reception, `Prepay${run}`);
  otherPatientId = await h.registerPatient(reception, `PrepayOther${run}`);
  const service = await h.post(admin, "/api/v1/service-catalog", {
    code: `PP-${run}`, name: `Blood count ${run}`, category: "procedure", price: 30000, currency: "UGX",
  }, 201);
  serviceId = service.service.id;
  savedPolicy = (await get(admin, "/api/v1/finance/billing-policy")).policy;
  // Only facility administrators may write the policy under RLS (035), although the route also admits finance.
  await h.expectOk(await h.call(admin, "/api/v1/finance/billing-policy", {
    method: "PUT",
    body: JSON.stringify({ ...savedPolicy, depositPercent: 50, prepaymentRoutingCodes: ["laboratory"] }),
  }));
});

afterAll(async () => {
  await h.call(admin, "/api/v1/finance/billing-policy", { method: "PUT", body: JSON.stringify(savedPolicy) });
  await h.sql.end({ timeout: 5 });
  await off.sql.end({ timeout: 5 });
});

async function invoiceFor(patient: string, quantity = 2): Promise<string> {
  const created = await h.post(finance, "/api/v1/invoices", {
    patientId: patient, items: [{ serviceId, description: "Blood count", quantity }],
  }, 201);
  return created.invoice.id;
}

describe("pay before service", () => {
  let request: { id: string; version: number };
  let invoiceId: string;

  it("stores the departments that require payment in the facility policy", async () => {
    const policy = (await get(finance, "/api/v1/finance/billing-policy")).policy;
    expect(policy).toMatchObject({ depositPercent: 50, prepaymentRoutingCodes: ["laboratory"] });
  });

  it("shows the department that a routine request is not cleared, with its stages", async () => {
    request = await labRequest("routine");
    const detail = await get(lab, `/api/v1/department-requests/${request.id}`);
    expect(detail.request.payment).toMatchObject({ clearance: "no-invoice", blocksStart: true });
    expect(detail.request.stageLabel).toBe("Request pending");
    expect(detail.request.stages.map((stage: any) => stage.code)).toEqual(["sample-collected", "processing"]);
  });

  it("lets the department accept the request but not start it before payment", async () => {
    const accepted = await h.post(lab, `/api/v1/department-requests/${request.id}/transitions`, {
      status: "accepted", expectedVersion: request.version,
    }, 200);
    request.version = accepted.request.version;
    const started = await attempt(lab, `/api/v1/department-requests/${request.id}/transitions`, {
      status: "in-progress", expectedVersion: request.version,
    });
    expect(started.status).toBe(402);
    expect(started.body.error).toMatchObject({ code: "payment_required", details: { clearance: "no-invoice" } });
    expect(JSON.stringify(started.body)).toMatch(/50% deposit/);
    const staged = await attempt(lab, `/api/v1/department-requests/${request.id}/stage`, {
      stage: "sample-collected", expectedVersion: request.version,
    });
    expect(staged.status).toBe(402);
    const completed = await attempt(lab, `/api/v1/department-requests/${request.id}/transitions`, {
      status: "completed", expectedVersion: request.version,
    });
    expect(completed.status).toBe(402);
  });

  it("refuses invoice links from department staff and invoices of another patient", async () => {
    invoiceId = await invoiceFor(patientId);
    const byLab = await attempt(lab, `/api/v1/department-requests/${request.id}/invoice`, { invoiceId, expectedVersion: request.version });
    expect(byLab.status).toBe(403);
    const otherInvoice = await invoiceFor(otherPatientId);
    const mismatch = await attempt(finance, `/api/v1/department-requests/${request.id}/invoice`, {
      invoiceId: otherInvoice, expectedVersion: request.version,
    });
    expect(mismatch.status).toBe(422);
  });

  it("clears the request once the deposit on the linked invoice is paid, without showing amounts to the department", async () => {
    const linked = await h.post(finance, `/api/v1/department-requests/${request.id}/invoice`, { invoiceId, expectedVersion: request.version }, 200);
    request.version = linked.request.version;

    const awaiting = await get(lab, `/api/v1/department-requests/${request.id}`);
    expect(awaiting.request.payment).toMatchObject({ clearance: "awaiting-payment", blocksStart: true });
    expect(JSON.stringify(awaiting.request.payment)).not.toMatch(/60000|30000/);

    await h.post(finance, `/api/v1/invoices/${invoiceId}/payments`, { invoiceId, amount: 29999, method: "cash" }, 201);
    expect((await get(lab, `/api/v1/department-requests/${request.id}`)).request.payment.clearance).toBe("awaiting-payment");
    await h.post(finance, `/api/v1/invoices/${invoiceId}/payments`, { invoiceId, amount: 1, method: "cash" }, 201);
    expect((await get(lab, `/api/v1/department-requests/${request.id}`)).request.payment.clearance).toBe("cleared");
  });

  it("records the laboratory stage and moves the request to in progress", async () => {
    const staged = await h.post(lab, `/api/v1/department-requests/${request.id}/stage`, {
      stage: "sample-collected", expectedVersion: request.version,
    }, 200);
    expect(staged.request).toMatchObject({ status: "in-progress", stage: "sample-collected", stageLabel: "Sample collected" });
    request.version = staged.request.version;

    const unknown = await attempt(lab, `/api/v1/department-requests/${request.id}/stage`, {
      stage: "results-verified", expectedVersion: request.version,
    });
    expect(unknown.status).toBe(422);

    const detail = await get(lab, `/api/v1/department-requests/${request.id}`);
    expect(detail.request.stageLabel).toBe("Sample collected");
    expect(detail.events.map((event: any) => event.event)).toEqual(expect.arrayContaining(["invoice-linked", "stage-changed"]));

    const completed = await h.post(lab, `/api/v1/department-requests/${request.id}/transitions`, {
      status: "completed", expectedVersion: request.version,
    }, 200);
    expect(completed.request.status).toBe("completed");
    const done = await get(lab, `/api/v1/department-requests/${request.id}`);
    expect(done.request).toMatchObject({ stage: null, stageLabel: "Completed" });
  });
});

describe("overrides and urgent work", () => {
  it("lets finance, but not the department, override a routine request with a reason", async () => {
    const request = await labRequest("routine");
    const byLab = await attempt(lab, `/api/v1/department-requests/${request.id}/payment-override`, {
      reason: "Patient will pay at discharge", expectedVersion: request.version,
    });
    expect(byLab.status).toBe(403);
    const noReason = await attempt(finance, `/api/v1/department-requests/${request.id}/payment-override`, {
      reason: "", expectedVersion: request.version,
    });
    expect(noReason.status).toBe(422);

    const overridden = await h.post(finance, `/api/v1/department-requests/${request.id}/payment-override`, {
      reason: "Patient will pay at discharge", expectedVersion: request.version,
    }, 200);
    const started = await h.post(lab, `/api/v1/department-requests/${request.id}/transitions`, {
      status: "in-progress", expectedVersion: overridden.request.version,
    }, 200);
    expect(started.request.status).toBe("in-progress");
    const detail = await get(lab, `/api/v1/department-requests/${request.id}`);
    expect(detail.request.payment).toMatchObject({ clearance: "overridden", note: "Patient will pay at discharge" });
    expect(detail.events.some((event: any) => event.event === "payment-overridden")).toBe(true);
  });

  it("lets a facility administrator override, and refuses an override that is not needed", async () => {
    const request = await labRequest("routine");
    const overridden = await h.post(admin, `/api/v1/department-requests/${request.id}/payment-override`, {
      reason: "Charity waiver approved", expectedVersion: request.version,
    }, 200);
    const again = await attempt(finance, `/api/v1/department-requests/${request.id}/payment-override`, {
      reason: "Second override", expectedVersion: overridden.request.version,
    });
    expect(again.status).toBe(422);
  });

  for (const priority of ["urgent", "emergency"] as const) {
    it(`never holds ${priority} work for payment, and records the bypass`, async () => {
      const request = await labRequest(priority);
      const started = await h.post(lab, `/api/v1/department-requests/${request.id}/transitions`, {
        status: "in-progress", expectedVersion: request.version,
      }, 200);
      expect(started.request.status).toBe("in-progress");
      const detail = await get(lab, `/api/v1/department-requests/${request.id}`);
      expect(detail.request.payment.clearance).toBe("urgent-bypass");
      expect(detail.request.payment.clearedAt).toBeTruthy();
      expect(detail.events.filter((event: any) => event.event === "payment-bypassed")).toHaveLength(1);
    });
  }
});

describe("with universal care billing switched off", () => {
  it("never holds a request for payment, whatever the stored policy says", async () => {
    const request = await labRequest("routine", offReception, off);
    const response = await off.call(offLab, `/api/v1/department-requests/${request.id}/transitions`, {
      method: "POST", body: JSON.stringify({ status: "in-progress", expectedVersion: request.version }),
    });
    expect(response.status).toBe(200);
    const detail = await get(offLab, `/api/v1/department-requests/${request.id}`, off);
    expect(detail.request.payment.clearance).toBe("not-required");
  });
});
