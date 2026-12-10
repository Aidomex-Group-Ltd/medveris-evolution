import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Session } from "./support.js";

// WS9: booking -> check-in -> waiting on the clinician worklist -> visit completed -> appointment completed.
const h = createHarness("appointment-checkin");

let reception: Session;
let clinician: Session;
let clinicianId = "";

async function book(patientId: string, reason: string) {
  const created = await h.post(reception, "/api/v1/appointments", {
    patientId, clinicianUserId: clinicianId, startAt: new Date(Date.now() + 30 * 60_000).toISOString(), durationMinutes: 20, reason,
  });
  return String(created.appointmentId);
}

async function appointment(id: string) {
  const list = await h.expectOk(await h.call(reception, "/api/v1/appointments?scope=all&status=all"));
  return list.appointments.find((row: any) => row.id === id);
}

beforeAll(async () => {
  [reception, clinician] = await Promise.all([h.login("reception@medveris.local"), h.login("clinician@medveris.local")]);
  clinicianId = String((await h.expectOk(await h.call(clinician, "/api/v1/me"))).user.id);
});

afterAll(async () => {
  await h.sql.end({ timeout: 5 });
});

describe("appointment check-in", () => {
  it("opens the visit for the booked clinician, shows it on the worklist and completes the appointment with the visit", async () => {
    const patientId = await h.registerPatient(reception);
    const id = await book(patientId, "Booked review of blood pressure");
    const before = await appointment(id);
    const encounter = await h.post(reception, "/api/v1/encounters", { patientId, appointmentId: id, type: "scheduled", reason: "Booked review of blood pressure" });
    const after = await appointment(id);
    expect(after.status).toBe("arrived");
    expect(after.version).toBe(before.version + 1);

    const worklist = await h.expectOk(await h.call(clinician, "/api/v1/encounters/worklist"));
    const waiting = worklist.encounters.find((row: any) => row.id === encounter.encounterId);
    expect(waiting).toMatchObject({ state: "arrived", type: "scheduled", reason: "Booked review of blood pressure" });

    let version = Number(waiting.version);
    for (const state of ["in-progress", "completed"]) {
      await h.expectOk(await h.call(clinician, `/api/v1/encounters/${encounter.encounterId}/transitions`, { method: "POST", body: JSON.stringify({ state, expectedVersion: version }) }));
      version += 1;
    }
    const done = await appointment(id);
    expect(done.status).toBe("completed");
    expect(done.version).toBe(after.version + 1);
  });

  it("refuses to check in a cancelled appointment or another patient's appointment", async () => {
    const patientId = await h.registerPatient(reception);
    const otherId = await h.registerPatient(reception);
    const cancelled = await book(patientId, "Appointment that will be cancelled");
    const current = await appointment(cancelled);
    await h.expectOk(await h.call(reception, `/api/v1/appointments/${cancelled}/status`, { method: "POST", body: JSON.stringify({ status: "cancelled", note: "Patient called to cancel", expectedVersion: current.version }) }));
    const late = await h.call(reception, "/api/v1/encounters", { method: "POST", body: JSON.stringify({ patientId, appointmentId: cancelled, type: "scheduled", reason: "Late arrival" }) });
    expect(late.status).toBe(409);

    const booked = await book(patientId, "Appointment for the first patient");
    const wrong = await h.call(reception, "/api/v1/encounters", { method: "POST", body: JSON.stringify({ patientId: otherId, appointmentId: booked, type: "scheduled", reason: "Wrong patient" }) });
    expect(wrong.status).toBe(422);
    expect((await appointment(booked)).status).toBe("scheduled");
  });
});
