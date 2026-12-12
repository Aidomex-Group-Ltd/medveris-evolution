/**
 * End-to-end patient journey across departments, against the synthetic test database.
 *
 * Reception -> registration -> encounter/check-in -> triage -> doctor -> laboratory and radiology
 * -> results review -> pharmacy -> billing/cashier -> discharge -> medical records, with the
 * cross-department visibility, tenant isolation, journey events and database guards that the
 * journey relies on. Every patient and value here is synthetic and created by this test.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql, withContext } from "@medveris/db";
import { JOURNEY_EVENTS } from "@medveris/domain";
import { KAMPALA_TENANT, createHarness, type Session } from "./support.js";

const h = createHarness("patient-journey");
const ENTEBBE_TENANT = "22222222-2222-4222-8222-222222222222";
const ADMIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const run = crypto.randomUUID().slice(0, 8);
// Synthetic number in a range no subscriber uses; unique per run so phone search is exact.
const phone = `+256 700 ${run.replace(/\D/g, "").padEnd(6, "0").slice(0, 3)} ${String(Date.now()).slice(-3)}`;
const familyName = `Journey${run}`;

/** Reads the outbox as the jobs role, which owns delivery; the runtime role may only insert. */
const jobsSql = createSql(process.env.JOBS_DATABASE_URL ?? process.env.DATABASE_URL!, { max: 2 });

let reception: Session;
let nurse: Session;
let clinician: Session;
let lab: Session;
let labValidator: Session;
let radiographer: Session;
let radiologist: Session;
let pharmacist: Session;
let finance: Session;
let records: Session;
let porter: Session;
let entebbe: Session;

const journey = {
  patientId: "", publicId: "", patientNumber: "", encounterId: "",
  labOrderId: "", labResultId: "", imagingOrderId: "", reportId: "",
  prescriptionId: "", dispenseId: "", lotId: "", invoiceId: "",
};

beforeAll(async () => {
  [reception, nurse, clinician, lab, labValidator, radiographer, radiologist, pharmacist, finance, records, porter] = await Promise.all([
    h.login("reception@medveris.local"),
    h.login("nurse@medveris.local"),
    h.login("clinician@medveris.local"),
    h.login("lab@medveris.local"),
    h.login("labvalidator@medveris.local"),
    h.login("radiographer@medveris.local"),
    h.login("radiology@medveris.local"),
    h.login("pharmacist@medveris.local"),
    h.login("finance@medveris.local"),
    h.login("records@medveris.local"),
    h.login("porter@medveris.local"),
  ]);
  entebbe = await h.login("clinician.b@medveris.local", ENTEBBE_TENANT, { facilitySlug: "entebbe-family" });
});

afterAll(async () => {
  await jobsSql.end({ timeout: 5 });
  await h.sql.end({ timeout: 5 });
});

async function discover(session: Session, q: string, purpose: string) {
  const body = await h.expectOk(await h.call(session, `/api/v1/patients/discover?q=${encodeURIComponent(q)}&purpose=${purpose}`));
  return body.patients as Array<Record<string, any>>;
}

async function encounterVersion(): Promise<number> {
  const body = await h.expectOk(await h.call(clinician, `/api/v1/encounters/${journey.encounterId}`));
  return Number(body.encounter.version);
}

async function journeyEvents(aggregateIds: string[]) {
  return jobsSql`
    select event_type, aggregate_id, payload, idempotency_key from outbox_events
     where tenant_id = ${KAMPALA_TENANT} and aggregate_id = any(${aggregateIds}::uuid[])
       and event_type = any(${[...JOURNEY_EVENTS]}::text[])
     order by occurred_at, event_type
  `;
}

describe("reception and the shared registry", () => {
  it("registers a patient once and publishes patient.registered with identifiers only", async () => {
    const created = await h.post(reception, "/api/v1/reception/patients", {
      givenName: "Synthetic", familyName, dateOfBirth: "1990-02-03", sex: "female", phone, identityConfidence: "confirmed-verbal",
    });
    journey.patientId = created.patient.patientId;
    journey.publicId = created.patient.publicId;
    journey.patientNumber = created.patient.patientNumber;
    expect(journey.patientNumber).toBeTruthy();

    const [event] = await journeyEvents([journey.patientId]);
    expect(event).toMatchObject({ eventType: "patient.registered", aggregateId: journey.patientId });
    expect(event!.payload).toEqual({ patientId: journey.patientId, source: "reception" });
  });

  it("lets every clinical, diagnostic, pharmacy, billing and records role find the same patient", async () => {
    const searches: Array<[Session, string, string]> = [
      [nurse, journey.patientNumber, "care"],
      [clinician, familyName, "care"],
      [lab, journey.patientNumber, "care"],
      [radiographer, familyName, "care"],
      [pharmacist, journey.patientNumber, "care"],
      [finance, journey.patientNumber, "billing"],
      [records, familyName, "records"],
      [reception, journey.publicId, "registration"],
    ];
    for (const [session, q, purpose] of searches) {
      const found = await discover(session, q, purpose);
      expect(found.map((row) => row.id), `${purpose} search for ${q}`).toContain(journey.patientId);
    }
  });

  it("finds the patient by telephone number in local or international form, without returning the number", async () => {
    const digits = phone.replace(/\D/g, "");
    const local = `0${digits.slice(3)}`;
    for (const q of [phone, local]) {
      const found = await discover(nurse, q, "care");
      expect(found.map((row) => row.id)).toEqual([journey.patientId]);
      expect(JSON.stringify(found)).not.toContain(digits.slice(-6));
    }
  });

  it("refuses discovery to a role with no discovery purpose", async () => {
    expect((await h.call(porter, `/api/v1/patients/discover?q=${familyName}&purpose=care`)).status).toBe(403);
  });
});

describe("encounter, triage and consultation", () => {
  it("opens the encounter at reception as a check-in and shows it as the active visit", async () => {
    const encounter = await h.post(reception, "/api/v1/encounters", { patientId: journey.patientId, type: "walk-in", reason: "Synthetic journey visit" });
    journey.encounterId = encounter.encounterId;
    const [found] = await discover(nurse, journey.patientNumber, "care");
    expect(found!.activeEncounter).toMatchObject({ id: journey.encounterId, state: "arrived" });
    expect(found!.activeEncounter).not.toHaveProperty("reason");
    // Encounter-ID search lands on the same patient for any department.
    const byEncounter = await discover(lab, journey.encounterId, "care");
    expect(byEncounter.map((row) => row.id)).toEqual([journey.patientId]);
  });

  it("records nursing triage and hands the patient to the doctor", async () => {
    await h.post(nurse, `/api/v1/encounters/${journey.encounterId}/triage`, {
      complaint: "Synthetic complaint for the journey test", urgency: "urgent",
      vitals: { temperatureC: 38.2, pulseBpm: 96 }, allergyState: "none",
    }, 200);
    await h.post(nurse, `/api/v1/encounters/${journey.encounterId}/triage/complete`, {
      complaint: "Synthetic complaint for the journey test", urgency: "urgent",
    }, 200);
    const [found] = await discover(clinician, journey.patientNumber, "care");
    expect(found!.activeEncounter.state).toBe("in-progress");
  });

  it("lets the doctor order laboratory and imaging work and prescribe", async () => {
    const tests = await h.expectOk(await h.call(lab, "/api/v1/lab-tests"));
    const labOrder = await h.post(clinician, "/api/v1/diagnostic-orders", {
      patientId: journey.patientId, encounterId: journey.encounterId, orderType: "laboratory", priority: "urgent",
      clinicalNote: "Synthetic laboratory request.", items: [{ labTestId: tests.tests[0].id, name: "Synthetic panel", specimenType: "venous blood" }],
    });
    journey.labOrderId = labOrder.order.id;
    const imagingOrder = await h.post(clinician, "/api/v1/diagnostic-orders", {
      patientId: journey.patientId, encounterId: journey.encounterId, orderType: "imaging", priority: "routine",
      clinicalNote: "Synthetic imaging request.", items: [{ name: "Chest X-ray" }],
    });
    journey.imagingOrderId = imagingOrder.order.id;

    const medicine = await h.post(pharmacist, "/api/v1/medicines", { name: `Synthetic medicine ${run}`, strength: "5 mg", form: "tablet", route: "oral" });
    const lot = await h.post(pharmacist, "/api/v1/stock/lots", {
      medicineId: medicine.medicine.id, lotNumber: `JOURNEY-${run}`,
      expiresOn: new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10), quantity: 20, location: "Pharmacy main",
    });
    journey.lotId = lot.lot.id;
    const order = await h.post(clinician, "/api/v1/medication-orders", {
      patientId: journey.patientId, encounterId: journey.encounterId, medicineId: medicine.medicine.id,
      doseText: "5 mg", route: "oral", frequency: "once daily", durationDays: 3,
    });
    journey.prescriptionId = order.order.id;
  });
});

describe("laboratory and radiology", () => {
  it("collects, results and verifies the laboratory order with a second person", async () => {
    const detail = await h.expectOk(await h.call(lab, `/api/v1/diagnostic-orders/${journey.labOrderId}`));
    const itemId = detail.items[0].id;
    await h.post(lab, `/api/v1/diagnostic-orders/${journey.labOrderId}/transitions`, { status: "collected", expectedVersion: 1 }, 200);
    const specimen = await h.post(lab, "/api/v1/specimens", { orderItemId: itemId, specimenType: "venous blood" });
    await h.expectOk(await h.call(lab, `/api/v1/specimens/${specimen.specimen.id}`, { method: "PATCH", body: JSON.stringify({ status: "received" }) }));
    const result = await h.post(lab, "/api/v1/lab-results", {
      orderItemId: itemId, valueNum: 5.4, unitCode: "mmol/L", referenceRange: "3.9-7.8 mmol/L", interpretation: "normal", critical: false, status: "preliminary",
    });
    journey.labResultId = result.result.id;
    // The person who entered the result cannot verify it.
    expect((await h.call(lab, `/api/v1/lab-results/${journey.labResultId}/finalize`, {
      method: "POST", body: JSON.stringify({ expectedVersion: 1, note: "Self-verification attempt" }),
    })).status).toBe(403);
    await h.post(labValidator, `/api/v1/lab-results/${journey.labResultId}/finalize`, { expectedVersion: 1, note: "Synthetic verification" }, 200);
  });

  it("registers, reports and signs the imaging study", async () => {
    const detail = await h.expectOk(await h.call(radiographer, `/api/v1/diagnostic-orders/${journey.imagingOrderId}`));
    const study = await h.post(radiographer, "/api/v1/radiology/studies", { orderItemId: detail.items[0].id, modality: "XR", bodySite: "Chest", protocol: "PA" });
    await h.post(radiographer, `/api/v1/radiology/studies/${study.study.id}/acquisition`, { status: "acquired", expectedVersion: 1 }, 200);
    const templates = await h.expectOk(await h.call(radiographer, "/api/v1/radiology/templates"));
    let template = templates.templates.find((row: any) => row.definition?.code === "chest-xray");
    if (!template) {
      template = (await h.post(radiologist, "/api/v1/radiology/templates", { code: "chest-xray", approvalNote: "Synthetic approval for automated testing only" })).template;
    }
    const report = await h.post(radiographer, "/api/v1/radiology/reports", { studyId: study.study.id, templateId: template.id });
    journey.reportId = report.report.id;
    const saved = await h.expectOk(await h.call(radiographer, `/api/v1/radiology/reports/${journey.reportId}/draft`, {
      method: "PUT", body: JSON.stringify({
        content: {
          fields: {
            indication: "Synthetic indication.", technique: "PA projection.", imageQuality: "adequate",
            lungs: "Synthetic lungs text.", pleura: "Synthetic pleura text.", heartMediastinum: "Synthetic mediastinum text.",
            bonesSoftTissues: "Synthetic bones text.", impression: "Synthetic impression.",
          },
          measurements: [],
        },
        urgency: "routine", expectedVersion: 1,
      }),
    }));
    await h.post(radiologist, `/api/v1/radiology/reports/${journey.reportId}/sign`, { kind: "final", expectedVersion: saved.draftVersion, attest: true }, 200);
  });

  it("shows the verified results to the doctor on review", async () => {
    const labView = await h.expectOk(await h.call(clinician, `/api/v1/diagnostic-orders/${journey.labOrderId}`));
    expect(labView.items[0].latestResult).toMatchObject({ status: "final" });
    const report = await h.expectOk(await h.call(clinician, `/api/v1/radiology/reports/${journey.reportId}`));
    expect(report.report.status).toBe("final");
  });
});

describe("pharmacy", () => {
  it("reviews and dispenses once, even when the dispense request is retried", async () => {
    await h.post(pharmacist, `/api/v1/medication-orders/${journey.prescriptionId}/review`, { decision: "approved", note: "Synthetic review" }, 200);
    const key = `journey-dispense-${run}`;
    const first = await h.post(pharmacist, "/api/v1/dispenses", { orderId: journey.prescriptionId, lotId: journey.lotId, quantity: 3 }, 201, key);
    const retried = await h.post(pharmacist, "/api/v1/dispenses", { orderId: journey.prescriptionId, lotId: journey.lotId, quantity: 3 }, 200, key);
    journey.dispenseId = first.dispense.id;
    expect(retried).toMatchObject({ replayed: true, dispense: { id: journey.dispenseId } });
    const lots = await h.expectOk(await h.call(pharmacist, "/api/v1/stock/lots"));
    const lot = lots.lots.find((row: any) => row.id === journey.lotId);
    expect(Number(lot.quantity)).toBe(17);
  });
});

describe("billing and cashier", () => {
  it("charges only approved selling prices, once, and takes payment", async () => {
    const approved = await h.post(finance, "/api/v1/service-catalog", {
      code: `JRN-OK-${run}`, name: "Synthetic dressing", category: "supply", itemType: "supply", price: 3000, currency: "UGX", unitOfMeasure: "piece",
    });
    const unverified = await h.post(finance, "/api/v1/service-catalog", {
      code: `JRN-TEST-${run}`, name: "Synthetic unverified price", category: "supply", itemType: "supply", price: 9000, currency: "UGX", unitOfMeasure: "piece", priceStatus: "test",
    });
    const used = await h.post(nurse, `/api/v1/encounters/${journey.encounterId}/supplies`, { catalogItemId: approved.service.id, quantity: 2 });
    const usedUnverified = await h.post(nurse, `/api/v1/encounters/${journey.encounterId}/supplies`, { catalogItemId: unverified.service.id, quantity: 1 });

    const bill = await h.post(finance, `/api/v1/encounters/${journey.encounterId}/bill`, { supplyUsageIds: [used.supply.id, usedUnverified.supply.id] });
    journey.invoiceId = bill.invoice.id;
    expect(bill.added).toBe(1);
    expect(bill.skipped).toEqual([expect.objectContaining({ id: usedUnverified.supply.id, reason: expect.stringContaining("not approved") })]);
    const again = await h.post(finance, `/api/v1/encounters/${journey.encounterId}/bill`, { supplyUsageIds: [used.supply.id] }, 200);
    expect(again.added).toBe(0);

    const invoice = await h.expectOk(await h.call(finance, `/api/v1/invoices/${journey.invoiceId}`));
    const lines = invoice.items.filter((item: any) => !item.releasedAt);
    expect(lines).toHaveLength(1);
    expect(Number(lines[0].unitPrice)).toBe(3000);
    expect(Number(lines[0].amount)).toBe(6000);

    const key = `journey-cash-${run}`;
    await h.post(finance, `/api/v1/invoices/${journey.invoiceId}/cash`, { amount: 6000, amountTendered: 6000 }, 201, key);
    const replay = await h.post(finance, `/api/v1/invoices/${journey.invoiceId}/cash`, { amount: 6000, amountTendered: 6000 }, 200, key);
    expect(replay.replayed).toBe(true);
    const paid = await h.expectOk(await h.call(finance, `/api/v1/invoices/${journey.invoiceId}`));
    expect(paid.invoice.status).toBe("paid");
    expect(paid.payments.filter((payment: any) => !payment.reversedAt)).toHaveLength(1);
  });
});

describe("discharge and medical records", () => {
  it("completes the encounter, which ends the consultation and discharges the patient", async () => {
    await h.post(clinician, `/api/v1/encounters/${journey.encounterId}/transitions`, { state: "completed", expectedVersion: await encounterVersion() }, 200);
    const [found] = await discover(records, journey.patientNumber, "records");
    expect(found!.activeEncounter).toBeNull();
    const reopen = await h.call(clinician, `/api/v1/encounters/${journey.encounterId}/transitions`, {
      method: "POST", body: JSON.stringify({ state: "in-progress", expectedVersion: await encounterVersion() }),
    });
    expect(reopen.status).toBe(409);
  });

  it("gives records the encounter history and keeps finance out of the clinical record", async () => {
    const workspace = await h.expectOk(await h.call(records, `/api/v1/patients/${journey.publicId}/workspace`));
    expect(workspace.encounters.map((row: any) => row.id)).toContain(journey.encounterId);
    expect(workspace).not.toHaveProperty("invoices");

    const financeWorkspace = await h.expectOk(await h.call(finance, `/api/v1/patients/${journey.publicId}/workspace`));
    expect(financeWorkspace).not.toHaveProperty("encounters");
    expect((await h.call(finance, `/api/v1/encounters/${journey.encounterId}/timeline`)).status).toBe(403);
    expect((await h.call(finance, `/api/v1/diagnostic-orders/${journey.labOrderId}`)).status).toBe(403);
  });

  it("keeps billing out of reach of the departments that only searched for the patient", async () => {
    for (const session of [lab, radiographer, nurse]) {
      expect((await h.call(session, `/api/v1/invoices/${journey.invoiceId}`)).status).toBe(403);
      expect((await h.call(session, `/api/v1/encounters/${journey.encounterId}/billable`)).status).toBe(403);
    }
  });
});

describe("journey events", () => {
  it("published each journey event once, after commit, with identifiers only", async () => {
    const events = await journeyEvents([
      journey.patientId, journey.encounterId, journey.labOrderId, journey.labResultId, journey.imagingOrderId,
      journey.reportId, journey.prescriptionId, journey.dispenseId,
    ]);
    const names = events.map((row) => String(row.eventType));
    for (const name of [
      "patient.registered", "encounter.checked_in", "triage.completed", "consultation.started", "lab.order.created",
      "lab.result.verified", "radiology.order.created", "radiology.report.verified", "prescription.created",
      "prescription.dispensed", "consultation.completed", "encounter.discharged",
    ]) {
      expect(names, name).toContain(name);
    }
    // One dispense, one discharge: the retried dispense and the refused reopen wrote nothing.
    expect(names.filter((name) => name === "prescription.dispensed")).toHaveLength(1);
    expect(names.filter((name) => name === "encounter.discharged")).toHaveLength(1);
    expect(new Set(events.map((row) => row.idempotencyKey)).size).toBe(events.length);

    const allowed = new Set(["patientId", "encounterId", "orderId", "resultId", "reportId", "prescriptionId", "dispenseId", "invoiceId", "paymentId", "source", "state"]);
    for (const row of events) {
      for (const key of Object.keys(row.payload as object)) expect(allowed.has(key), `${row.eventType} carries ${key}`).toBe(true);
      const text = JSON.stringify(row.payload);
      expect(text).not.toContain(familyName);
      expect(text).not.toContain(phone.replace(/\D/g, "").slice(-6));
    }

    // Invoice and payment keep their existing event names.
    const [invoiceEvents] = await jobsSql`
      select count(*)::int as count from outbox_events where aggregate_id = ${journey.invoiceId}::uuid and event_type = 'invoice.created'
    `;
    expect(invoiceEvents!.count).toBe(1);
  });
});

describe("tenant isolation", () => {
  it("gives another facility nothing for this facility's real patient and encounter IDs", async () => {
    expect((await h.call(entebbe, `/api/v1/encounters/${journey.encounterId}`)).status).toBe(404);
    expect((await h.call(entebbe, `/api/v1/patients/${journey.patientId}/workspace`)).status).toBe(404);
    expect((await h.call(entebbe, `/api/v1/patients/${journey.publicId}/encounters`)).status).toBe(404);
    expect((await h.call(entebbe, `/api/v1/diagnostic-orders/${journey.labOrderId}`)).status).toBe(404);
    expect(await discover(entebbe, journey.encounterId, "care")).toEqual([]);
    expect(await discover(entebbe, journey.patientNumber, "care")).toEqual([]);
    expect(await discover(entebbe, phone, "care")).toEqual([]);
  });

  it("ignores a tenant named by the client", async () => {
    const response = await h.call(entebbe, `/api/v1/encounters/${journey.encounterId}`, { headers: { "x-medveris-tenant": KAMPALA_TENANT } });
    expect(response.status).toBe(404);
  });
});

describe("database guards (migration 204)", () => {
  const asAdmin = <T>(fn: (tx: any) => Promise<T>) =>
    withContext(h.sql, { tenantId: KAMPALA_TENANT, userId: ADMIN_ID, actorKind: "staff", roles: ["facility_admin"] }, fn);

  it("keeps a completed encounter closed even for a direct writer", async () => {
    await expect(asAdmin((tx) => tx`update encounters set state = 'in-progress' where id = ${journey.encounterId}`))
      .rejects.toThrow(/encounter_state_transition_invalid/);
  });

  it("refuses an encounter for a patient outside the facility's registry", async () => {
    // A real patient registered only at the other facility, so it has no Kampala registry link.
    const patientId = await h.registerPatient(entebbe, `Elsewhere${run}`);
    await expect(asAdmin((tx) => tx`
      insert into encounters (id, tenant_id, patient_id, state, reason, opened_at, created_by)
      values (${crypto.randomUUID()}, ${KAMPALA_TENANT}, ${patientId}, 'arrived', 'Synthetic cross-tenant attempt', now(), ${ADMIN_ID})
    `)).rejects.toThrow(/encounter_patient_not_linked/);
  });
});
