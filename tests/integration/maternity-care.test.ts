import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withContext } from "@medveris/db";
import { createHarness, KAMPALA_TENANT, type Session } from "./support.js";

// WS3 maternity: pregnancy register with derived risks, ANC danger signs that raise (never lower)
// risk, the partograph alert/action lines, and WHO postnatal contacts after delivery.
const h = createHarness("maternity-care");
const db = (query: (tx: any) => Promise<any[]>): Promise<any[]> =>
  withContext(h.sql, { tenantId: KAMPALA_TENANT, actorKind: "staff", roles: ["clinician", "nurse"] }, query);
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

let reception: Session;
let midwife: Session;
let otherFacility: Session;
let episodeId = "";

beforeAll(async () => {
  [reception, midwife] = await Promise.all([h.login("reception@medveris.local"), h.login("midwife@medveris.local")]);
  otherFacility = await h.login("clinician.b@medveris.local", "22222222-2222-4222-8222-222222222222", { facilitySlug: "entebbe-family" });
});

afterAll(async () => {
  await h.sql.end({ timeout: 5 });
});

describe("pregnancy register", () => {
  it("dates the pregnancy from the LMP and derives risk factors", async () => {
    const patientId = await h.registerPatient(reception);
    const created = await h.post(midwife, "/api/v1/maternity/episodes", {
      patientId, gravidity: 4, parity: 2, abortions: 1, previousCaesareans: 1, lmpDate: daysAgo(30 * 7), rhesus: "negative", hbGdl: 9.5,
    });
    episodeId = created.episode.id;
    const summary = await h.expectOk(await h.call(midwife, `/api/v1/maternity/episodes/${episodeId}/summary`));
    expect(summary.gestation).toMatchObject({ weeks: 30 });
    expect(summary).toMatchObject({ trimester: 3, nextContactWeek: 34, datingBasis: "lmp", riskLevel: "moderate" });
    expect(summary.riskFactors).toEqual(expect.arrayContaining(["Previous caesarean section", "Rhesus negative", "Anaemia (Hb 9.5)"]));
  });

  it("refuses inconsistent history and impossible dates", async () => {
    const patientId = await h.registerPatient(reception);
    const attempt = (body: object) => h.call(midwife, "/api/v1/maternity/episodes", { method: "POST", body: JSON.stringify({ patientId, ...body }) });
    expect((await attempt({ gravidity: 2, parity: 1, abortions: 1 })).status).toBe(422);
    expect((await attempt({ gravidity: 1, lmpDate: daysAgo(50 * 7) })).status).toBe(422);
    expect((await attempt({ gravidity: 1, lmpDate: new Date(Date.now() + 86_400_000 * 3).toISOString().slice(0, 10) })).status).toBe(422);
  });
});

describe("antenatal contacts", () => {
  it("flags danger signs, raises the risk to high and never lowers it", async () => {
    const visit = await h.post(midwife, `/api/v1/maternity/episodes/${episodeId}/antenatal-visits`, {
      episodeId, occurredAt: new Date().toISOString(), bloodPressureSystolic: 150, bloodPressureDiastolic: 95, urineProtein: "++",
      fetalHeartRate: 100, fundalHeightCm: 30, fetalMovements: "reduced",
    });
    const texts = visit.alerts.map((alert: any) => alert.text);
    expect(texts.some((text: string) => /pre-eclampsia/.test(text))).toBe(true);
    expect(texts.some((text: string) => /Reduced fetal movements/.test(text))).toBe(true);
    let [episode] = await db((tx) => tx`select risk_level from maternity_episodes where id = ${episodeId}`);
    expect(episode!.riskLevel).toBe("high");
    await h.post(midwife, `/api/v1/maternity/episodes/${episodeId}/antenatal-visits`, {
      episodeId, occurredAt: new Date().toISOString(), bloodPressureSystolic: 118, bloodPressureDiastolic: 74, riskLevel: "low",
    });
    [episode] = await db((tx) => tx`select risk_level from maternity_episodes where id = ${episodeId}`);
    expect(episode!.riskLevel).toBe("high");
    const summary = await h.expectOk(await h.call(midwife, `/api/v1/maternity/episodes/${episodeId}/summary`));
    expect(summary.antenatal.contacts).toBe(2);
  });
});

describe("labour and postnatal care", () => {
  it("shows the action line crossed from the labour record", async () => {
    for (const [hours, maternal, fetal] of [
      [9, { cervicalDilationCm: 4, bpSystolic: 120, bpDiastolic: 80 }, { fetalHeartRate: 140, liquor: "C" }],
      [1, { cervicalDilationCm: 5, systolic: 124, diastolic: 82 }, { heartRate: 100, liquor: "M" }],
    ] as const) {
      await h.post(midwife, `/api/v1/maternity/episodes/${episodeId}/observations`, { templateType: "partograph", clinicalOccurredAt: hoursAgo(hours), maternal, fetal });
    }
    const alerts = await h.expectOk(await h.call(midwife, `/api/v1/maternity/episodes/${episodeId}/alerts`));
    expect(alerts.partographStatus).toBe("action");
    const texts = alerts.computed.map((alert: any) => alert.alert);
    expect(texts).toEqual(expect.arrayContaining(["Action line crossed: obstetric review now", "FHR 100", "Meconium-stained liquor"]));
  });

  it("records each WHO postnatal contact once, after delivery only", async () => {
    const contact = { contact: "within_24h", bpSystolic: 120, bpDiastolic: 80, lochia: "heavy", temperatureC: 38.4 };
    expect((await h.call(midwife, `/api/v1/maternity/episodes/${episodeId}/postnatal-visits`, { method: "POST", body: JSON.stringify(contact) })).status).toBe(409);
    await h.post(midwife, `/api/v1/maternity/episodes/${episodeId}/delivery`, {
      deliveredAt: hoursAgo(3), mode: "spontaneous-vaginal", outcome: "live-birth", bloodLossMl: 300,
    });
    const [episode] = await db((tx) => tx`select status from maternity_episodes where id = ${episodeId}`);
    if (episode!.status !== "delivered") {
      const [version] = await db((tx) => tx`select version from maternity_episodes where id = ${episodeId}`);
      await h.expectOk(await h.call(midwife, `/api/v1/maternity/episodes/${episodeId}`, { method: "PATCH", body: JSON.stringify({ status: "delivered", expectedVersion: Number(version!.version) }) }));
    }
    const visit = await h.post(midwife, `/api/v1/maternity/episodes/${episodeId}/postnatal-visits`, contact);
    expect(visit.alerts.filter((alert: any) => alert.level === "red").length).toBe(2);
    expect((await h.call(midwife, `/api/v1/maternity/episodes/${episodeId}/postnatal-visits`, { method: "POST", body: JSON.stringify(contact) })).status).toBe(409);
    const summary = await h.expectOk(await h.call(midwife, `/api/v1/maternity/episodes/${episodeId}/summary`));
    expect(summary.postnatal.map((row: any) => row.state)).toEqual(["done", "upcoming", "upcoming", "upcoming"]);
  });

  it("hides the episode from another facility", async () => {
    expect((await h.call(otherFacility, `/api/v1/maternity/episodes/${episodeId}/summary`)).status).toBe(404);
  });
});
