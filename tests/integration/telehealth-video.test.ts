import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Session } from "./support.js";

// WS8 video consultations with telemedicine in sandbox mode (public Jitsi rooms with unguessable names).
const h = createHarness("telehealth-video", { env: { FEATURE_TELEMEDICINE: "true", TELEMEDICINE_MODE: "sandbox" } });

let clinician: Session;
let patient: Session;
let clinicianId = "";
let patientId = "";

const ROOM_URL = /^https:\/\/meet\.jit\.si\/MedverisConsult[0-9a-f]{32}#config\.prejoinPageEnabled=true/;

async function schedule(offsetMs: number) {
  const created = await h.expectOk(await h.call(clinician, "/api/v1/telehealth/sessions", {
    method: "POST", body: JSON.stringify({ patientId, clinicianUserId: clinicianId, scheduledAt: new Date(Date.now() + offsetMs).toISOString() }),
  }), 201);
  return String(created.session.id);
}

async function consent(id: string) {
  await h.expectOk(await h.call(clinician, `/api/v1/telehealth/sessions/${id}/consent`, { method: "POST", body: JSON.stringify({ consent: true, notes: "Consent for a video consultation" }) }));
}

beforeAll(async () => {
  [clinician, patient] = await Promise.all([h.login("clinician@medveris.local"), h.login("patient@medveris.local")]);
  clinicianId = String((await h.expectOk(await h.call(clinician, "/api/v1/me"))).user.id);
  patientId = String((await h.expectOk(await h.call(patient, "/api/v1/me/patient"))).patient.id);
});

afterAll(async () => {
  await h.sql.end({ timeout: 5 });
});

describe("staff join", () => {
  it("needs consent, then returns a private room link and lets the clinician rejoin the same room", async () => {
    const id = await schedule(5 * 60_000);
    const early = await h.call(clinician, `/api/v1/telehealth/sessions/${id}/join`, { method: "POST", body: "{}" });
    expect(early.status).toBe(409);
    expect((await h.json(early)).error.details.reason).toBe("consent_required");
    await consent(id);
    const joined = await h.expectOk(await h.call(clinician, `/api/v1/telehealth/sessions/${id}/join`, { method: "POST", body: "{}" }));
    expect(joined.media.joinUrl).toMatch(ROOM_URL);
    // The public sandbox server takes no tokens: the link carries none.
    expect(joined.media).toMatchObject({ auth: "none", role: "moderator", tokenExpiresAt: null });
    expect(new URL(joined.media.joinUrl).searchParams.has("jwt")).toBe(false);
    const again = await h.expectOk(await h.call(clinician, `/api/v1/telehealth/sessions/${id}/join`, { method: "POST", body: "{}" }));
    expect(again.media.joinUrl.split("#")[0]).toBe(joined.media.joinUrl.split("#")[0]);
    const list = await h.expectOk(await h.call(clinician, "/api/v1/telehealth/sessions"));
    expect(list.adapter).toMatchObject({ configured: true, provider: "jitsi", mode: "sandbox" });
    await h.expectOk(await h.call(clinician, `/api/v1/telehealth/sessions/${id}/complete`, { method: "POST", body: JSON.stringify({ connectionStatus: "completed", notes: "Reviewed by video" }) }));
    const ended = await h.call(clinician, `/api/v1/telehealth/sessions/${id}/join`, { method: "POST", body: "{}" });
    expect((await h.json(ended)).error.details.reason).toBe("ended");
  });

  it("gives every session its own room", async () => {
    const first = await schedule(5 * 60_000);
    const second = await schedule(5 * 60_000);
    await Promise.all([consent(first), consent(second)]);
    const a = await h.expectOk(await h.call(clinician, `/api/v1/telehealth/sessions/${first}/join`, { method: "POST", body: "{}" }));
    const b = await h.expectOk(await h.call(clinician, `/api/v1/telehealth/sessions/${second}/join`, { method: "POST", body: "{}" }));
    expect(a.media.joinUrl.split("#")[0]).not.toBe(b.media.joinUrl.split("#")[0]);
  });
});

describe("patient join", () => {
  it("joins inside the window, the same room as the clinician", async () => {
    const id = await schedule(5 * 60_000);
    await consent(id);
    const mine = await h.expectOk(await h.call(patient, "/api/v1/me/telehealth"));
    expect(mine.available).toBe(true);
    expect(mine.sessions.find((row: any) => row.id === id)).toMatchObject({ canJoin: true, reason: null });
    const joined = await h.expectOk(await h.call(patient, `/api/v1/me/telehealth/${id}/join`, { method: "POST", body: "{}" }));
    expect(joined.media.joinUrl).toMatch(ROOM_URL);
    const staff = await h.expectOk(await h.call(clinician, `/api/v1/telehealth/sessions/${id}/join`, { method: "POST", body: "{}" }));
    expect(staff.media.joinUrl.split("#")[0]).toBe(joined.media.joinUrl.split("#")[0]);
  });

  it("is refused before the window opens and before consent", async () => {
    const tomorrow = await schedule(24 * 3_600_000);
    await consent(tomorrow);
    const early = await h.call(patient, `/api/v1/me/telehealth/${tomorrow}/join`, { method: "POST", body: "{}" });
    expect(early.status).toBe(409);
    expect((await h.json(early)).error.details.reason).toBe("too_early");
    const unconsented = await schedule(5 * 60_000);
    const refused = await h.call(patient, `/api/v1/me/telehealth/${unconsented}/join`, { method: "POST", body: "{}" });
    expect((await h.json(refused)).error.details.reason).toBe("consent_required");
  });

  it("never issues another patient's link", async () => {
    const reception = await h.login("reception@medveris.local");
    const strangerId = await h.registerPatient(reception);
    const created = await h.expectOk(await h.call(clinician, "/api/v1/telehealth/sessions", {
      method: "POST", body: JSON.stringify({ patientId: strangerId, clinicianUserId: clinicianId, scheduledAt: new Date(Date.now() + 5 * 60_000).toISOString() }),
    }), 201);
    await consent(String(created.session.id));
    expect((await h.call(patient, `/api/v1/me/telehealth/${created.session.id}/join`, { method: "POST", body: "{}" })).status).toBe(404);
    const mine = await h.expectOk(await h.call(patient, "/api/v1/me/telehealth"));
    expect(mine.sessions.some((row: any) => row.id === created.session.id)).toBe(false);
    // A staff session is not a patient account; the patient endpoint refuses it outright.
    expect((await h.call(clinician, `/api/v1/me/telehealth/${created.session.id}/join`, { method: "POST", body: "{}" })).status).toBe(403);
  });
});
