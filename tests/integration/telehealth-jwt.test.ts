import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Session } from "./support.js";
import { verifyJitsiToken } from "../../apps/api/src/integrations/jitsi-token.js";

// Video consultations in live mode on a self-hosted Jitsi server with token authentication: every join
// link carries a short-lived, server-signed token bound to the session's room and the holder's role.
const SECRET = "jitsi-test-secret-".padEnd(48, "x");
const h = createHarness("telehealth-jwt", {
  env: {
    FEATURE_TELEMEDICINE: "true", TELEMEDICINE_MODE: "live", JITSI_BASE_URL: "https://video.medveris.test",
    JITSI_APP_ID: "medveris", JITSI_APP_SECRET: SECRET, JITSI_JWT_SUBJECT: "meet.jitsi", JITSI_JWT_TTL_SECONDS: "300",
  },
});
const unsigned = createHarness("telehealth-jwt-unsigned", {
  env: { FEATURE_TELEMEDICINE: "true", TELEMEDICINE_MODE: "live", JITSI_BASE_URL: "https://video.medveris.test" },
});
const jwt = h.config.telemedicine.jwt!;

let clinician: Session;
let nurse: Session;
let patient: Session;
let clinicianId = "";
let patientId = "";

async function consentedSession(): Promise<string> {
  const created = await h.expectOk(await h.call(clinician, "/api/v1/telehealth/sessions", {
    method: "POST", body: JSON.stringify({ patientId, clinicianUserId: clinicianId, scheduledAt: new Date(Date.now() + 5 * 60_000).toISOString() }),
  }), 201);
  const id = String(created.session.id);
  await h.expectOk(await h.call(clinician, `/api/v1/telehealth/sessions/${id}/consent`, { method: "POST", body: JSON.stringify({ consent: true, notes: "Consent for a video consultation" }) }));
  return id;
}

/** Reads rows under forced tenant RLS as clinical staff of the session's facility. */
async function asFacility<T>(tenantId: string, read: (tx: any) => Promise<T>): Promise<T> {
  return h.sql.begin(async (tx) => {
    await tx`select set_config('app.tenant_id', ${tenantId}, true), set_config('app.roles', 'clinician,nurse,facility_admin', true), set_config('app.user_id', ${clinicianId}, true), set_config('app.actor_kind', 'staff', true)`;
    return read(tx);
  }) as Promise<T>;
}

async function tenantOf(id: string): Promise<string> {
  return String((await h.expectOk(await h.call(clinician, `/api/v1/telehealth/sessions/${id}`))).session.tenantId);
}

function parse(joinUrl: string) {
  const url = new URL(joinUrl);
  return { origin: url.origin, room: decodeURIComponent(url.pathname.slice(1)), token: url.searchParams.get("jwt"), fragment: url.hash };
}

beforeAll(async () => {
  [clinician, nurse, patient] = await Promise.all([h.login("clinician@medveris.local"), h.login("nurse@medveris.local"), h.login("patient@medveris.local")]);
  clinicianId = String((await h.expectOk(await h.call(clinician, "/api/v1/me"))).user.id);
  patientId = String((await h.expectOk(await h.call(patient, "/api/v1/me/patient"))).patient.id);
});

afterAll(async () => {
  await Promise.all([h.sql.end({ timeout: 5 }), unsigned.sql.end({ timeout: 5 })]);
});

describe("live Jitsi with server-signed tokens", () => {
  it("gives the clinician a short-lived moderator token bound to the session's room", async () => {
    const id = await consentedSession();
    const before = Math.floor(Date.now() / 1000);
    const joined = await h.expectOk(await h.call(clinician, `/api/v1/telehealth/sessions/${id}/join`, { method: "POST", body: "{}" }));
    expect(joined.media).toMatchObject({ mode: "live", auth: "jwt", role: "moderator" });
    const link = parse(joined.media.joinUrl);
    expect(link.origin).toBe("https://video.medveris.test");
    expect(link.room).toMatch(/^MedverisConsult[0-9a-f]{32}$/);
    expect(link.fragment).toContain("config.prejoinPageEnabled=true");
    const claims = await verifyJitsiToken(jwt, link.token!, { room: link.room });
    expect(claims).toMatchObject({ iss: "medveris", aud: "jitsi", sub: "meet.jitsi", room: link.room.toLowerCase() });
    expect(claims.context.user).toMatchObject({ id: clinicianId, moderator: true, affiliation: "owner" });
    expect(claims.exp - before).toBeGreaterThanOrEqual(299);
    expect(claims.exp - before).toBeLessThanOrEqual(301);
    expect(Date.parse(joined.media.tokenExpiresAt)).toBe(claims.exp * 1000);

    // The token is useless for any other room.
    const other = parse((await h.expectOk(await h.call(clinician, `/api/v1/telehealth/sessions/${await consentedSession()}/join`, { method: "POST", body: "{}" }))).media.joinUrl);
    await expect(verifyJitsiToken(jwt, link.token!, { room: other.room })).rejects.toMatchObject({ code: "bad_room" });

    // A rejoin gets a fresh token for the same room.
    const again = parse((await h.expectOk(await h.call(clinician, `/api/v1/telehealth/sessions/${id}/join`, { method: "POST", body: "{}" }))).media.joinUrl);
    expect(again.room).toBe(link.room);
    expect(again.token).not.toBe(link.token);

    // Audit records the token id and expiry, never the token.
    const audits = await asFacility(await tenantOf(id), (tx) => tx`
      select metadata from audit_events where resource_id = ${id} and action in ('telehealth.session.join', 'telehealth.session.rejoin') order by occurred_at
    `) as Array<{ metadata: Record<string, unknown> }>;
    expect(audits.length).toBe(2);
    expect(audits[0]!.metadata).toMatchObject({ mediaAuth: "jwt", jitsiRole: "moderator", tokenId: claims.jti });
    expect(JSON.stringify(audits.map((row) => row.metadata))).not.toContain(link.token!);
  });

  it("makes other clinical staff of the facility moderators too", async () => {
    // Staff without a clinical role are participants; the rule is covered in tests/unit/telehealth.test.ts.
    const id = await consentedSession();
    const asNurse = await h.expectOk(await h.call(nurse, `/api/v1/telehealth/sessions/${id}/join`, { method: "POST", body: "{}" }));
    expect(asNurse.media.role).toBe("moderator");
    const link = parse(asNurse.media.joinUrl);
    expect((await verifyJitsiToken(jwt, link.token!, { room: link.room })).context.user).toMatchObject({ moderator: true, affiliation: "owner" });
  });

  it("gives the patient a participant token for the same room, never a moderator one", async () => {
    const id = await consentedSession();
    const joined = await h.expectOk(await h.call(patient, `/api/v1/me/telehealth/${id}/join`, { method: "POST", body: "{}" }));
    expect(joined.media).toMatchObject({ provider: "jitsi", auth: "jwt", role: "participant" });
    const link = parse(joined.media.joinUrl);
    const claims = await verifyJitsiToken(jwt, link.token!, { room: link.room });
    expect(claims.context.user).toMatchObject({ moderator: false, affiliation: "member" });
    const staff = parse((await h.expectOk(await h.call(clinician, `/api/v1/telehealth/sessions/${id}/join`, { method: "POST", body: "{}" }))).media.joinUrl);
    expect(staff.room).toBe(link.room);
  });

  it("issues no token or room before consent", async () => {
    const created = await h.expectOk(await h.call(clinician, "/api/v1/telehealth/sessions", {
      method: "POST", body: JSON.stringify({ patientId, clinicianUserId: clinicianId, scheduledAt: new Date(Date.now() + 5 * 60_000).toISOString() }),
    }), 201);
    const refused = await h.call(clinician, `/api/v1/telehealth/sessions/${created.session.id}/join`, { method: "POST", body: "{}" });
    expect(refused.status).toBe(409);
    const detail = await h.expectOk(await h.call(clinician, `/api/v1/telehealth/sessions/${created.session.id}`));
    expect(detail.session.mediaRoom).toBeNull();
  });

  it("refuses every join in live mode until token signing is configured", async () => {
    const [clinicianOnUnsigned, patientOnUnsigned] = await Promise.all([unsigned.login("clinician@medveris.local"), unsigned.login("patient@medveris.local")]);
    const id = await consentedSession();
    expect((await unsigned.call(clinicianOnUnsigned, `/api/v1/telehealth/sessions/${id}/join`, { method: "POST", body: "{}" })).status).toBe(503);
    expect((await unsigned.call(patientOnUnsigned, `/api/v1/me/telehealth/${id}/join`, { method: "POST", body: "{}" })).status).toBe(503);
    const list = await unsigned.expectOk(await unsigned.call(clinicianOnUnsigned, "/api/v1/telehealth/sessions"));
    expect(list.adapter).toMatchObject({ configured: false, mode: "live" });
    expect(list.adapter.reason).toMatch(/JITSI_APP_ID/);
  });
});
