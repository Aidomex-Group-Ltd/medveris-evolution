import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql, withContext } from "@medveris/db";
import { createHarness, KAMPALA_TENANT, type Session } from "./support.js";

// WS1 ward nursing: NEWS2 observations, notes, care plans with reviews, SBAR handover with
// acknowledgement by the addressee only, entered-in-error corrections and the ward census.
const h = createHarness("ward-nursing");
const db = (query: (tx: any) => Promise<any[]>): Promise<any[]> =>
  withContext(h.sql, { tenantId: KAMPALA_TENANT, actorKind: "staff", roles: ["clinician", "nurse"] }, query);
const audited = (action: string, resourceId: string): Promise<any[]> =>
  withContext(h.sql, { tenantId: KAMPALA_TENANT, actorKind: "staff", roles: ["auditor"] }, (tx: any): Promise<any[]> =>
    tx`select metadata from audit_events where action = ${action} and resource_id = ${resourceId}`);

let reception: Session;
let clinician: Session;
let nurse: Session;
let wardManager: Session;
let otherFacility: Session;
let nurseUserId = "";
let wardManagerUserId = "";
let admissionId = "";
let wardId = "";

const normal = { respiratoryRate: 16, spo2: 97, onOxygen: false, bpSystolic: 120, bpDiastolic: 78, pulseBpm: 75, consciousness: "A", temperatureC: 37 };

beforeAll(async () => {
  [reception, clinician, nurse, wardManager] = await Promise.all([
    h.login("reception@medveris.local"),
    h.login("clinician@medveris.local"),
    h.login("nurse@medveris.local"),
    h.login("wardmanager@medveris.local"),
  ]);
  otherFacility = await h.login("clinician.b@medveris.local", "22222222-2222-4222-8222-222222222222", { facilitySlug: "entebbe-family" });
  nurseUserId = String((await h.expectOk(await h.call(nurse, "/api/v1/me"))).user.id);
  wardManagerUserId = String((await h.expectOk(await h.call(wardManager, "/api/v1/me"))).user.id);
  const patientId = await h.registerPatient(reception);
  const encounter = await h.post(reception, "/api/v1/encounters", { patientId, type: "walk-in", reason: "Ward nursing integration (synthetic)" });
  const wards = await h.expectOk(await h.call(clinician, "/api/v1/wards"));
  wardId = wards.wards[0].id;
  const bed = await h.post(clinician, `/api/v1/wards/${wardId}/beds`, { label: `N-${Date.now()}` });
  const admission = await h.post(clinician, "/api/v1/admissions", {
    patientId, encounterId: encounter.encounterId, wardType: "general", reason: "Ward nursing integration (synthetic)",
  });
  admissionId = admission.admission.id;
  await h.post(clinician, `/api/v1/admissions/${admissionId}/bed`, { bedId: bed.bed.id, expectedVersion: 1, reason: "Initial allocation" }, 200);
});

afterAll(async () => {
  await h.sql.end({ timeout: 5 });
});

describe("observations and NEWS2", () => {
  let highId = "";

  it("scores normal observations low and 12-hourly", async () => {
    const created = await h.post(nurse, `/api/v1/admissions/${admissionId}/observations`, { ...normal, takenAt: new Date(Date.now() - 60 * 60_000).toISOString() });
    expect(created.score).toMatchObject({ total: 0, risk: "low", complete: true, intervalMinutes: 720 });
  });

  it("scores a deteriorating patient high, publishes an escalation and leads the census", async () => {
    const created = await h.post(nurse, `/api/v1/admissions/${admissionId}/observations`, {
      respiratoryRate: 22, spo2: 95, onOxygen: true, bpSystolic: 105, bpDiastolic: 70, pulseBpm: 105, consciousness: "A", temperatureC: 38.5,
    });
    highId = created.observation.id;
    expect(created.score).toMatchObject({ total: 8, risk: "high", intervalMinutes: 15 });
    const [stored] = await db((tx) => tx`select news2_total, news2_risk from nursing_observations where id = ${highId}`);
    expect(stored).toMatchObject({ news2Total: 8, news2Risk: "high" });
    // The outbox is read by the jobs worker; read it the same way.
    const jobs = createSql(process.env.JOBS_DATABASE_URL!, { max: 1 });
    try {
      const events = await jobs`select payload from outbox_events where event_type = 'nursing.news2.escalation' and aggregate_id = ${admissionId}`;
      expect(events[0]?.payload).toMatchObject({ news2: 8, risk: "high" });
    } finally {
      await jobs.end({ timeout: 5 });
    }
    const census = await h.expectOk(await h.call(nurse, `/api/v1/nursing/census?wardId=${wardId}`));
    const row = census.patients.find((patient: any) => patient.admissionId === admissionId);
    expect(row.news2).toMatchObject({ total: 8, risk: "high", label: "High" });
    expect(row.observationsDue.overdue).toBe(false);
  });

  it("rejects implausible and unpaired values", async () => {
    expect((await h.call(nurse, `/api/v1/admissions/${admissionId}/observations`, { method: "POST", body: JSON.stringify({ bpSystolic: 120 }) })).status).toBe(422);
    expect((await h.call(nurse, `/api/v1/admissions/${admissionId}/observations`, { method: "POST", body: JSON.stringify({}) })).status).toBe(422);
    expect((await h.call(nurse, `/api/v1/admissions/${admissionId}/observations`, {
      method: "POST", body: JSON.stringify({ ...normal, takenAt: new Date(Date.now() + 60 * 60_000).toISOString() }),
    })).status).toBe(422);
  });

  it("marks a wrong observation in error so the earlier one is the latest again", async () => {
    expect((await h.call(nurse, `/api/v1/admissions/${admissionId}/observations/${highId}/error`, { method: "POST", body: JSON.stringify({ reason: "no" }) })).status).toBe(422);
    await h.expectOk(await h.call(nurse, `/api/v1/admissions/${admissionId}/observations/${highId}/error`, {
      method: "POST", body: JSON.stringify({ reason: "Recorded against the wrong bed" }),
    }));
    const chart = await h.expectOk(await h.call(nurse, `/api/v1/admissions/${admissionId}/observations`));
    expect(chart.observations).toHaveLength(2);
    expect(chart.latest.news2Total).toBe(0);
    expect(chart.due.overdue).toBe(false);
  });
});

describe("notes, care plans and fluid corrections", () => {
  it("writes a nursing note that only its author can mark in error", async () => {
    const note = await h.post(nurse, `/api/v1/admissions/${admissionId}/nursing-notes`, { noteType: "progress", shift: "day", body: "Slept well, pain controlled." });
    expect((await h.call(wardManager, `/api/v1/admissions/${admissionId}/nursing-notes/${note.note.id}/error`, {
      method: "POST", body: JSON.stringify({ reason: "Wrong patient" }),
    })).status).toBe(403);
    await h.expectOk(await h.call(nurse, `/api/v1/admissions/${admissionId}/nursing-notes/${note.note.id}/error`, {
      method: "POST", body: JSON.stringify({ reason: "Written on the wrong chart" }),
    }));
    const notes = await h.expectOk(await h.call(nurse, `/api/v1/admissions/${admissionId}/nursing-notes`));
    expect(notes.notes[0]).toMatchObject({ status: "entered-in-error", errorReason: "Written on the wrong chart" });
  });

  it("reviews a care plan with optimistic locking and resolves it when the goal is met", async () => {
    const plan = await h.post(nurse, `/api/v1/admissions/${admissionId}/care-plans`, {
      problem: "Acute pain", goal: "Pain 3/10 or less within 24 hours", interventions: "Assess pain 4-hourly; give prescribed analgesia", priority: "high",
      reviewDue: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10),
    });
    let plans = await h.expectOk(await h.call(nurse, `/api/v1/admissions/${admissionId}/care-plans`));
    expect(plans.carePlans[0]).toMatchObject({ id: plan.carePlan.id, reviewOverdue: true, status: "active" });
    const stale = await h.call(nurse, `/api/v1/admissions/${admissionId}/care-plans/${plan.carePlan.id}/reviews`, {
      method: "POST", body: JSON.stringify({ progress: "improving", evaluation: "Pain 4/10 this morning", expectedVersion: 9 }),
    });
    expect(stale.status).toBe(409);
    await h.post(nurse, `/api/v1/admissions/${admissionId}/care-plans/${plan.carePlan.id}/reviews`, { progress: "improving", evaluation: "Pain 4/10 this morning", expectedVersion: 1 });
    const met = await h.post(nurse, `/api/v1/admissions/${admissionId}/care-plans/${plan.carePlan.id}/reviews`, { progress: "goal_met", evaluation: "Pain 1/10 today", expectedVersion: 2 });
    expect(met.status).toBe("resolved");
    plans = await h.expectOk(await h.call(nurse, `/api/v1/admissions/${admissionId}/care-plans`));
    expect(plans.carePlans[0]).toMatchObject({ status: "resolved", version: 3 });
    expect(plans.carePlans[0].reviews).toHaveLength(2);
    const closed = await h.call(nurse, `/api/v1/admissions/${admissionId}/care-plans/${plan.carePlan.id}/reviews`, {
      method: "POST", body: JSON.stringify({ progress: "unchanged", evaluation: "Reviewed again", expectedVersion: 3 }),
    });
    expect(closed.status).toBe(409);
  });

  it("drops a fluid entry marked in error from the totals", async () => {
    const at = new Date().toISOString();
    await h.post(nurse, `/api/v1/admissions/${admissionId}/fluid-balance`, { occurredAt: at, intakeMl: 800, source: "oral" });
    const wrong = await h.post(nurse, `/api/v1/admissions/${admissionId}/fluid-balance`, { occurredAt: at, outputMl: 900, source: "urine" });
    let fluid = await h.expectOk(await h.call(nurse, `/api/v1/admissions/${admissionId}/fluid-balance`));
    expect(fluid.summary.netBalanceMl).toBe(-100);
    const entryId = wrong.entry?.id ?? fluid.entries.find((entry: any) => Number(entry.outputMl) === 900).id;
    await h.expectOk(await h.call(nurse, `/api/v1/admissions/${admissionId}/fluid-balance/${entryId}/error`, {
      method: "POST", body: JSON.stringify({ reason: "Volume entered twice" }),
    }));
    fluid = await h.expectOk(await h.call(nurse, `/api/v1/admissions/${admissionId}/fluid-balance`));
    expect(fluid.summary).toMatchObject({ totalIntakeMl: 800, totalOutputMl: 0, netBalanceMl: 800 });
    expect(fluid.entries).toHaveLength(2);
  });
});

describe("SBAR handover", () => {
  it("is acknowledged by the addressee only, once", async () => {
    const handoff = await h.post(nurse, `/api/v1/admissions/${admissionId}/handoffs`, {
      toUserId: wardManagerUserId, shift: "day", situation: "Day 2, febrile overnight", background: "Admitted with pneumonia",
      assessment: "NEWS2 0 this morning", recommendation: "Repeat observations 4-hourly", pendingTasks: "Blood cultures result",
    });
    const handoffId = handoff.handoff.id;
    const census = await h.expectOk(await h.call(wardManager, `/api/v1/nursing/census?wardId=${wardId}`));
    expect(census.patients.find((row: any) => row.admissionId === admissionId).handoffsForMe).toBe(1);
    expect((await h.call(nurse, `/api/v1/admissions/${admissionId}/handoffs/${handoffId}/acknowledge`, { method: "POST" })).status).toBe(403);
    await h.expectOk(await h.call(wardManager, `/api/v1/admissions/${admissionId}/handoffs/${handoffId}/acknowledge`, { method: "POST" }));
    expect((await h.call(wardManager, `/api/v1/admissions/${admissionId}/handoffs/${handoffId}/acknowledge`, { method: "POST" })).status).toBe(409);
    const [row] = await db((tx) => tx`select summary, situation, acknowledged_by from nursing_handoffs where id = ${handoffId}`);
    expect(row).toMatchObject({ situation: "Day 2, febrile overnight", summary: "Day 2, febrile overnight — Repeat observations 4-hourly" });
    expect(String(row!.acknowledgedBy)).toBe(wardManagerUserId);
    expect(await audited("nursing.handoff.acknowledge", handoffId)).toHaveLength(1);
  });

  it("refuses a handover to yourself and keeps accepting a plain summary", async () => {
    expect((await h.call(nurse, `/api/v1/admissions/${admissionId}/handoffs`, {
      method: "POST", body: JSON.stringify({ toUserId: nurseUserId, situation: "Stable overnight" }),
    })).status).toBe(422);
    await h.post(nurse, `/api/v1/admissions/${admissionId}/handoffs`, { toUserId: wardManagerUserId, summary: "Stable overnight, no concerns" });
  });
});

describe("access", () => {
  it("hides another facility's ward records and refuses non-ward staff", async () => {
    expect((await h.call(otherFacility, `/api/v1/admissions/${admissionId}/observations`)).status).toBe(404);
    const census = await h.expectOk(await h.call(otherFacility, "/api/v1/nursing/census"));
    expect(census.patients.some((row: any) => row.admissionId === admissionId)).toBe(false);
    expect((await h.call(reception, `/api/v1/admissions/${admissionId}/observations`)).status).toBe(403);
    expect((await h.call(reception, "/api/v1/nursing/census")).status).toBe(403);
  });
});
