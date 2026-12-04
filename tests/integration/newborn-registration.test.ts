import { afterAll, describe, expect, it } from "vitest";
import { KAMPALA_TENANT } from "./support.js";
import { createHarness } from "./support.js";

const h = createHarness("newborn-registration");

afterAll(async () => {
  await h.sql.end({ timeout: 5 });
});

describe("newborn patient registration", () => {
  it("creates an independent patient identity, facility link and audit event", async () => {
    const reception = await h.login("reception@medveris.local");
    const motherId = await h.registerPatient(reception, `Mother${Date.now()}`);
    const midwife = await h.login("midwife@medveris.local");

    const episode = await h.post(midwife, "/api/v1/maternity/episodes", {
      patientId: motherId,
      riskLevel: "low",
    });
    const episodeId = episode.episode.id as string;

    const newborn = await h.post(midwife, `/api/v1/maternity/episodes/${episodeId}/newborns`, {
      givenName: "Baby",
      familyName: `Newborn${Date.now()}`,
      sex: "female",
    });
    const newbornId = newborn.newborn.id as string;

    const result = await h.post(midwife, `/api/v1/maternity/newborns/${newbornId}/patient`, {
      episodeId,
      familyName: `Newborn${Date.now()}`,
      dateOfBirth: "2026-01-02",
      sex: "female",
      identityConfidence: "confirmed-verbal",
    });

    expect(result.patientId).toMatch(/^[0-9a-f-]{36}$/);

    const patientRows = await h.sql.begin(async (tx) => {
      await tx`select set_config('app.tenant_id', ${KAMPALA_TENANT}, true), set_config('app.roles', 'facility_admin,midwife,receptionist,nurse,clinician', true), set_config('app.user_id', ${'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}, true), set_config('app.actor_kind', 'staff', true), set_config('app.user_id', ${'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}, true), set_config('app.actor_kind', 'staff', true)`;
      return tx`select public_id, created_tenant_id from patients where id = ${result.patientId}`;
    });
    expect(patientRows[0]!.publicId).toMatch(/^MV-/);
    expect(patientRows[0]!.publicId).not.toBe("");

    const linkRows = await h.sql.begin(async (tx) => {
      await tx`select set_config('app.tenant_id', ${KAMPALA_TENANT}, true), set_config('app.roles', 'facility_admin,midwife,receptionist,nurse,clinician', true), set_config('app.user_id', ${'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}, true), set_config('app.actor_kind', 'staff', true)`;
      return tx`select local_mrn from tenant_patient_links where patient_id = ${result.patientId}`;
    });
    expect(linkRows[0]!.localMrn).toMatch(/^MRN-/);

    const recordRows = await h.sql.begin(async (tx) => {
      await tx`select set_config('app.tenant_id', ${KAMPALA_TENANT}, true), set_config('app.roles', 'facility_admin,midwife,receptionist,nurse,clinician', true), set_config('app.user_id', ${'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}, true), set_config('app.actor_kind', 'staff', true)`;
      return tx`select patient_id from newborn_records where id = ${newbornId}`;
    });
    expect(String(recordRows[0]!.patientId)).toBe(result.patientId);

    const auditRows = await h.sql.begin(async (tx) => {
      await tx`select set_config('app.tenant_id', ${KAMPALA_TENANT}, true), set_config('app.roles', 'facility_admin,midwife,receptionist,nurse,clinician', true), set_config('app.user_id', ${'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}, true), set_config('app.actor_kind', 'staff', true)`;
      return tx`select 1 from audit_events where action = 'maternity.newborn.patient.create' and resource_id = ${result.patientId}`;
    });
    expect(auditRows.length).toBe(1);
  });

  it("rejects a duplicate registration with a conflict", async () => {
    const reception = await h.login("reception@medveris.local");
    const motherId = await h.registerPatient(reception, `Mother${Date.now()}`);
    const midwife = await h.login("midwife@medveris.local");

    const episode = await h.post(midwife, "/api/v1/maternity/episodes", {
      patientId: motherId,
      riskLevel: "low",
    });
    const episodeId = episode.episode.id as string;

    const newborn = await h.post(midwife, `/api/v1/maternity/episodes/${episodeId}/newborns`, {
      givenName: "Baby",
      familyName: `Newborn${Date.now()}`,
      sex: "female",
    });
    const newbornId = newborn.newborn.id as string;

    const first = await h.post(midwife, `/api/v1/maternity/newborns/${newbornId}/patient`, {
      episodeId,
      familyName: `Newborn${Date.now()}`,
      dateOfBirth: "2026-01-02",
      sex: "female",
      identityConfidence: "confirmed-verbal",
    });
    const firstPatientId = first.patientId as string;

    const response = await h.call(midwife, `/api/v1/maternity/newborns/${newbornId}/patient`, {
      method: "POST",
      body: JSON.stringify({
        episodeId,
        familyName: `Newborn${Date.now()}`,
        dateOfBirth: "2026-01-02",
        sex: "female",
        identityConfidence: "confirmed-verbal",
      }),
    });
    expect(response.status).toBe(409);

    const recordRows = await h.sql.begin(async (tx) => {
      await tx`select set_config('app.tenant_id', ${KAMPALA_TENANT}, true), set_config('app.roles', 'facility_admin,midwife,receptionist,nurse,clinician', true), set_config('app.user_id', ${'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}, true), set_config('app.actor_kind', 'staff', true)`;
      return tx`select patient_id from newborn_records where id = ${newbornId}`;
    });
    expect(String(recordRows[0]!.patientId)).toBe(firstPatientId);
  });
});

describe("emergency registration", () => {
  it("creates a valid public ID and facility link", async () => {
    const nurse = await h.login("nurse@medveris.local");
    const created = await h.post(nurse, "/api/v1/emergency/cases", {
      temporaryPatient: {
        givenName: "Unidentified",
        familyName: `Emergency${Date.now()}`,
        dateOfBirth: "1990-01-01",
        sex: "unknown",
      },
      reason: "Collapsed at home (synthetic)",
      arrivalMode: "ambulance",
    });
    expect(created.case.publicId).toMatch(/^MV-/);
    const patientId = created.case.patientId as string;
    const linkRows = await h.sql.begin(async (tx) => {
      await tx`select set_config('app.tenant_id', ${KAMPALA_TENANT}, true), set_config('app.roles', 'facility_admin,midwife,receptionist,nurse,clinician', true), set_config('app.user_id', ${'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}, true), set_config('app.actor_kind', 'staff', true)`;
      return tx`select local_mrn from tenant_patient_links where patient_id = ${patientId}`;
    });
    expect(linkRows[0]!.localMrn).toMatch(/^MRN-/);
  });
});
