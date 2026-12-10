import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Session } from "./support.js";

/**
 * WS4 financial clearance on the pay-before-service gate: a routine laboratory request that the
 * facility makes wait for full payment can also clear through an insurer authorization, treatment
 * credit, an up-to-date installment plan or a time-limited exception. Limits are consumed by the
 * starts they clear. Blocked starts answer 402 payment_required.
 */
const h = createHarness("financial-clearance", { env: { FEATURE_UNIVERSAL_BILLING: "true" } });
const run = crypto.randomUUID().slice(0, 8);
const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

let admin: Session;
let finance: Session;
let reception: Session;
let lab: Session;
let clinician: Session;
let medicalDirector: Session;
let departmentId = "";
let serviceId = "";
let savedPolicy: any;

async function attempt(session: Session, path: string, body: unknown): Promise<{ status: number; body: any }> {
  const response = await h.call(session, path, { method: "POST", body: JSON.stringify(body) });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

async function patient(label: string): Promise<string> {
  return h.registerPatient(reception, `${label}${run}`);
}

/** A routine laboratory request, accepted by the department, optionally linked to a new invoice of `quantity` × 30,000. */
async function request(patientId: string, quantity: number | null): Promise<{ id: string; version: number; invoiceId: string | null }> {
  const created = await h.post(reception, "/api/v1/department-requests", {
    patientId, departmentId, routingCode: "laboratory", requestKind: "administrative", description: "Full blood count", priority: "routine",
  });
  let version = created.request.version;
  const accepted = await h.post(lab, `/api/v1/department-requests/${created.request.id}/transitions`, { status: "accepted", expectedVersion: version }, 200);
  version = accepted.request.version;
  let invoiceId: string | null = null;
  if (quantity) {
    const invoice = await h.post(finance, "/api/v1/invoices", { patientId, items: [{ serviceId, description: "Blood count", quantity }] }, 201);
    invoiceId = invoice.invoice.id;
    const linked = await h.post(finance, `/api/v1/department-requests/${created.request.id}/invoice`, { invoiceId, expectedVersion: version }, 200);
    version = linked.request.version;
  }
  return { id: created.request.id, version, invoiceId };
}

async function start(item: { id: string; version: number }) {
  return attempt(lab, `/api/v1/department-requests/${item.id}/transitions`, { status: "in-progress", expectedVersion: item.version });
}

async function clearanceOf(id: string): Promise<string> {
  return (await h.expectOk(await h.call(lab, `/api/v1/department-requests/${id}`))).request.payment.clearance;
}

beforeAll(async () => {
  [admin, finance, reception, lab, clinician, medicalDirector] = await Promise.all([
    h.login("admin@medveris.local"),
    h.login("finance@medveris.local"),
    h.login("reception@medveris.local"),
    h.login("lab@medveris.local"),
    h.login("clinician@medveris.local"),
    h.login("md@medveris.local"),
  ]);
  const department = await h.post(admin, "/api/v1/organization/departments", { code: `CLR-${run}`, name: `Clearance ${run}`, departmentType: "patient-access" });
  departmentId = department.department.id;
  const service = await h.post(admin, "/api/v1/service-catalog", { code: `CL-${run}`, name: `Blood count ${run}`, category: "procedure", price: 30000, currency: "UGX" }, 201);
  serviceId = service.service.id;
  savedPolicy = (await h.expectOk(await h.call(admin, "/api/v1/finance/billing-policy"))).policy;
  await h.expectOk(await h.call(admin, "/api/v1/finance/billing-policy", {
    method: "PUT", body: JSON.stringify({ ...savedPolicy, depositPercent: 100, prepaymentRoutingCodes: ["laboratory"] }),
  }));
});

afterAll(async () => {
  await h.call(admin, "/api/v1/finance/billing-policy", { method: "PUT", body: JSON.stringify(savedPolicy) });
  await h.sql.end({ timeout: 5 });
});

describe("insurer authorization", () => {
  it("holds the service while authorization is pending, clears it once authorized, and consumes the limit", async () => {
    const patientId = await patient("Insured");
    const requested = await h.post(reception, `/api/v1/patients/${patientId}/insurance-authorizations`, {
      payerName: "Synthetic Health Insurer", memberNumber: "SHI-001", currency: "UGX", scope: ["laboratory"],
    });
    const first = await request(patientId, 1);
    expect(await clearanceOf(first.id)).toBe("pending-insurance");
    const pending = await start(first);
    expect(pending.status).toBe(402);
    expect(pending.body.error).toMatchObject({ code: "payment_required", details: { clearance: "pending-insurance" } });

    expect((await attempt(reception, `/api/v1/insurance-authorizations/${requested.authorization.id}/decision`, { status: "authorized", coverageLimit: 50000, expectedVersion: 1 })).status).toBe(403);
    expect((await attempt(finance, `/api/v1/insurance-authorizations/${requested.authorization.id}/decision`, { status: "authorized", expectedVersion: 1 })).status).toBe(422);
    await h.post(finance, `/api/v1/insurance-authorizations/${requested.authorization.id}/decision`, {
      status: "authorized", coverageLimit: 50000, authorizationNumber: "AUTH-77", expectedVersion: 1,
    }, 200);
    expect(await clearanceOf(first.id)).toBe("insurance-authorized");
    expect((await start(first)).status).toBe(200);

    // 30,000 of the 50,000 limit is used: a second 30,000 service is not covered.
    const second = await request(patientId, 1);
    const blocked = await start(second);
    expect(blocked.status).toBe(402);
    const overview = await h.expectOk(await h.call(finance, `/api/v1/patients/${patientId}/financial-clearance`));
    expect(Number(overview.insurance[0].usedAmount)).toBe(30000);
    const detail = await h.expectOk(await h.call(lab, `/api/v1/department-requests/${first.id}`));
    expect(detail.events.some((event: any) => event.event === "payment-covered")).toBe(true);
  });

  it("keeps an authorization for another department out of scope", async () => {
    const patientId = await patient("PharmacyOnly");
    const requested = await h.post(finance, `/api/v1/patients/${patientId}/insurance-authorizations`, { payerName: "Synthetic Insurer", currency: "UGX", scope: ["pharmacy"] });
    await h.post(finance, `/api/v1/insurance-authorizations/${requested.authorization.id}/decision`, { status: "authorized", coverageLimit: 500000, expectedVersion: 1 }, 200);
    const item = await request(patientId, 1);
    expect(await clearanceOf(item.id)).toBe("awaiting-payment");
  });
});

describe("payment plans", () => {
  it("clears through treatment credit up to its limit", async () => {
    const patientId = await patient("Credit");
    await h.post(finance, `/api/v1/patients/${patientId}/payment-plans`, { mode: "credit", currency: "UGX", creditLimit: 40000, scope: ["laboratory"], reason: "Staff welfare credit" });
    const first = await request(patientId, 1);
    expect((await start(first)).status).toBe(200);
    expect(await clearanceOf(first.id)).toBe("credit-authorized");
    expect((await start(await request(patientId, 1))).status).toBe(402);
  });

  it("clears an installment plan only while the patient is up to date", async () => {
    const patientId = await patient("Installment");
    const item = await request(patientId, 2);
    const tooMuch = await attempt(finance, `/api/v1/patients/${patientId}/payment-plans`, {
      mode: "installment", invoiceId: item.invoiceId, initialDeposit: 90000, count: 2, firstDueOn: inDays(30), reason: "Hardship plan agreed",
    });
    expect(tooMuch.status).toBe(422);
    const plan = await h.post(finance, `/api/v1/patients/${patientId}/payment-plans`, {
      mode: "installment", invoiceId: item.invoiceId, initialDeposit: 10000, count: 2, firstDueOn: inDays(30), reason: "Hardship plan agreed",
    });
    expect(plan.plan.installments.map((row: any) => row.amount)).toEqual([25000, 25000]);
    expect((await attempt(finance, `/api/v1/patients/${patientId}/payment-plans`, {
      mode: "installment", invoiceId: item.invoiceId, count: 3, firstDueOn: inDays(30), reason: "Second plan for the same invoice",
    })).status).toBe(409);
    expect((await start(item)).status).toBe(402);
    await h.post(finance, `/api/v1/invoices/${item.invoiceId}/payments`, { invoiceId: item.invoiceId, amount: 10000, method: "cash" }, 201);
    expect(await clearanceOf(item.id)).toBe("payment-plan");
    expect((await start(item)).status).toBe(200);
    const overview = await h.expectOk(await h.call(finance, `/api/v1/patients/${patientId}/financial-clearance`));
    expect(overview.plans[0].standing).toMatchObject({ onTrack: true, arrears: 0 });
  });
});

describe("financial exceptions", () => {
  it("lets a clinician grant a 24-hour emergency exception for named departments, but not the medical director or the front desk", async () => {
    const patientId = await patient("Emergency");
    const body = { kind: "emergency", routingCodes: ["laboratory"], reason: "Suspected sepsis, cultures needed now", expiresAt: inHours(6) };
    expect((await attempt(clinician, `/api/v1/patients/${patientId}/financial-exceptions`, { ...body, expiresAt: inHours(30) })).status).toBe(422);
    expect((await attempt(clinician, `/api/v1/patients/${patientId}/financial-exceptions`, { ...body, routingCodes: [] })).status).toBe(422);
    expect((await attempt(medicalDirector, `/api/v1/patients/${patientId}/financial-exceptions`, body)).status).toBe(403);
    expect((await attempt(reception, `/api/v1/patients/${patientId}/financial-exceptions`, body)).status).toBe(403);
    const granted = await h.post(clinician, `/api/v1/patients/${patientId}/financial-exceptions`, body);

    const item = await request(patientId, null);
    expect(await clearanceOf(item.id)).toBe("exception");
    expect((await start(item)).status).toBe(200);

    await h.post(finance, `/api/v1/financial-exceptions/${granted.exception.id}/revoke`, { reason: "Patient stabilised" }, 200);
    const after = await request(patientId, null);
    expect((await start(after)).status).toBe(402);
  });

  it("limits financial exceptions to finance staff and 30 days", async () => {
    const patientId = await patient("Waiver");
    const body = { kind: "financial", routingCodes: [], reason: "Social work assessment pending", expiresAt: inHours(24 * 40) };
    expect((await attempt(finance, `/api/v1/patients/${patientId}/financial-exceptions`, body)).status).toBe(422);
    expect((await attempt(clinician, `/api/v1/patients/${patientId}/financial-exceptions`, { ...body, expiresAt: inHours(48) })).status).toBe(403);
    await h.post(finance, `/api/v1/patients/${patientId}/financial-exceptions`, { ...body, expiresAt: inHours(48) });
    expect((await start(await request(patientId, 1))).status).toBe(200);
  });
});

describe("access", () => {
  it("keeps covers from department staff and shows clinicians only exceptions", async () => {
    const patientId = await patient("Access");
    await h.post(finance, `/api/v1/patients/${patientId}/insurance-authorizations`, { payerName: "Synthetic Insurer", currency: "UGX" });
    expect((await h.call(lab, `/api/v1/patients/${patientId}/financial-clearance`)).status).toBe(403);
    const clinical = await h.expectOk(await h.call(clinician, `/api/v1/patients/${patientId}/financial-clearance`));
    expect(clinical).toMatchObject({ insurance: [], plans: [] });
    const desk = await h.expectOk(await h.call(reception, `/api/v1/patients/${patientId}/financial-clearance`));
    expect(desk.insurance).toHaveLength(1);
  });
});
