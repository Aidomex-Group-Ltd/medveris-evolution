import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withContext } from "@medveris/db";
import { createHarness, KAMPALA_TENANT, type Session } from "./support.js";

/**
 * WS5 ward accommodation (universal billing on): wards are priced by tier, the nightly rate is
 * snapshotted when the patient moves into a bed, a move to another tier opens a new period, discharge
 * closes the stay, and finance bills it once as an accommodation invoice.
 */
const h = createHarness("ward-accommodation", { env: { FEATURE_UNIVERSAL_BILLING: "true" } });
const run = crypto.randomUUID().slice(0, 6);
const db = (query: (tx: any) => Promise<any[]>): Promise<any[]> =>
  withContext(h.sql, { tenantId: KAMPALA_TENANT, actorKind: "staff", roles: ["clinician", "nurse", "finance"] }, query);

let admin: Session;
let reception: Session;
let clinician: Session;
let finance: Session;
let tiers: Record<string, { id: string; version: number; nightlyRate: string }> = {};
const wards: Record<string, string> = {};

async function bed(wardId: string): Promise<string> {
  return (await h.post(clinician, `/api/v1/wards/${wardId}/beds`, { label: `AC-${crypto.randomUUID().slice(0, 6)}` })).bed.id;
}

async function admit(): Promise<{ id: string; patientId: string }> {
  const patientId = await h.registerPatient(reception);
  const encounter = await h.post(reception, "/api/v1/encounters", { patientId, type: "walk-in", reason: "Accommodation integration (synthetic)" });
  const admission = await h.post(clinician, "/api/v1/admissions", { patientId, encounterId: encounter.encounterId, wardType: "general", reason: "Accommodation integration" });
  return { id: admission.admission.id, patientId };
}

async function version(admissionId: string): Promise<number> {
  const [row] = await db((tx) => tx`select version from admissions where id = ${admissionId}`);
  return Number(row!.version);
}

async function moveTo(admissionId: string, bedId: string): Promise<Response> {
  return h.call(clinician, `/api/v1/admissions/${admissionId}/bed`, {
    method: "POST", body: JSON.stringify({ bedId, expectedVersion: await version(admissionId), reason: "Bed move" }),
  });
}

beforeAll(async () => {
  [admin, reception, clinician, finance] = await Promise.all([
    h.login("admin@medveris.local"), h.login("reception@medveris.local"), h.login("clinician@medveris.local"), h.login("finance@medveris.local"),
  ]);
  await h.post(admin, "/api/v1/accommodation/tiers/defaults", {});
  const list = await h.expectOk(await h.call(clinician, "/api/v1/accommodation/tiers"));
  tiers = Object.fromEntries(list.tiers.map((tier: any) => [tier.code, { id: tier.id, version: tier.version, nightlyRate: tier.nightlyRate }]));
  for (const [key, tier] of [["basic", "BASIC"], ["premium", "PREMIUM"], ["none", null]] as const) {
    const created = await h.post(admin, "/api/v1/wards", { name: `Accommodation ${key} ${run}`, wardType: "general", ...(tier ? { tierId: tiers[tier]!.id } : {}) });
    wards[key] = created.ward.id;
  }
});

afterAll(async () => {
  await h.sql.end({ timeout: 5 });
});

describe("accommodation tiers", () => {
  it("creates the three HMS tiers once, and only administrators manage them", async () => {
    expect(Object.keys(tiers)).toEqual(expect.arrayContaining(["BASIC", "STANDARD", "PREMIUM"]));
    expect(Number(tiers.BASIC!.nightlyRate)).toBe(30000);
    const again = await h.post(admin, "/api/v1/accommodation/tiers/defaults", {});
    expect(again.created).toEqual([]);
    expect((await h.call(clinician, "/api/v1/accommodation/tiers", { method: "POST", body: JSON.stringify({ code: "VIP", name: "VIP", nightlyRate: 1, currency: "UGX" }) })).status).toBe(403);
    const wardList = await h.expectOk(await h.call(clinician, "/api/v1/wards"));
    expect(wardList.wards.find((ward: any) => ward.id === wards.premium)).toMatchObject({ tierName: "Premium" });
  });
});

describe("stays", () => {
  let admissionId = "";

  it("refuses a bed on a ward without a tier while universal billing is on", async () => {
    const admission = await admit();
    admissionId = admission.id;
    const refused = await moveTo(admissionId, await bed(wards.none!));
    expect(refused.status).toBe(409);
  });

  it("snapshots the rate, keeps the period within a tier and splits it on a tier change", async () => {
    expect((await moveTo(admissionId, await bed(wards.basic!))).status).toBe(200);
    expect((await moveTo(admissionId, await bed(wards.basic!))).status).toBe(200);
    let periods = await db((tx) => tx`select tier_name, nightly_rate, ended_at from admission_stay_periods where admission_id = ${admissionId} order by started_at`);
    expect(periods).toHaveLength(1);
    expect(Number(periods[0]!.nightlyRate)).toBe(30000);
    expect((await moveTo(admissionId, await bed(wards.premium!))).status).toBe(200);
    periods = await db((tx) => tx`select tier_name, end_reason from admission_stay_periods where admission_id = ${admissionId} order by started_at`);
    expect(periods.map((row) => [row.tierName, row.endReason])).toEqual([["Basic", "category-change"], ["Premium", null]]);
    const quote = await h.expectOk(await h.call(clinician, `/api/v1/admissions/${admissionId}/accommodation`));
    // A same-day move does not bill a night at both rates.
    expect(quote).toMatchObject({ nights: 1, total: 30000, currency: "UGX", invoice: null });
  });

  it("bills a closed stay once, through finance only", async () => {
    expect((await h.call(finance, `/api/v1/admissions/${admissionId}/accommodation/invoice`, { method: "POST" })).status).toBe(409);
    await h.expectOk(await h.call(clinician, `/api/v1/admissions/${admissionId}/transition`, {
      method: "POST", body: JSON.stringify({ status: "discharged", expectedVersion: await version(admissionId), summary: "Synthetic discharge" }),
    }));
    const [open] = await db((tx) => tx`select count(*)::int as n from admission_stay_periods where admission_id = ${admissionId} and ended_at is null`);
    expect(open!.n).toBe(0);
    const pending = await h.expectOk(await h.call(finance, "/api/v1/finance/accommodation/pending"));
    expect(pending.stays.find((row: any) => row.admissionId === admissionId)).toMatchObject({ nights: 1, total: 30000 });
    expect((await h.call(clinician, `/api/v1/admissions/${admissionId}/accommodation/invoice`, { method: "POST" })).status).toBe(403);
    const billed = await h.post(finance, `/api/v1/admissions/${admissionId}/accommodation/invoice`, {});
    expect(billed).toMatchObject({ replayed: false, invoice: { total: 30000 } });
    const replay = await h.expectOk(await h.call(finance, `/api/v1/admissions/${admissionId}/accommodation/invoice`, { method: "POST" }));
    expect(replay).toMatchObject({ replayed: true, invoice: { id: billed.invoice.id } });
    const after = await h.expectOk(await h.call(finance, "/api/v1/finance/accommodation/pending"));
    expect(after.stays.some((row: any) => row.admissionId === admissionId)).toBe(false);
  });

  it("keeps a running stay on its snapshotted rate when the tier price changes", async () => {
    const admission = await admit();
    expect((await moveTo(admission.id, await bed(wards.basic!))).status).toBe(200);
    const [tier] = await db((tx) => tx`select version from accommodation_tiers where id = ${tiers.BASIC!.id}`);
    await h.expectOk(await h.call(admin, `/api/v1/accommodation/tiers/${tiers.BASIC!.id}`, {
      method: "PATCH", body: JSON.stringify({ nightlyRate: 35000, expectedVersion: Number(tier!.version) }),
    }));
    const quote = await h.expectOk(await h.call(clinician, `/api/v1/admissions/${admission.id}/accommodation`));
    expect(quote.periods[0]).toMatchObject({ nightlyRate: 30000 });
    await h.expectOk(await h.call(admin, `/api/v1/accommodation/tiers/${tiers.BASIC!.id}`, {
      method: "PATCH", body: JSON.stringify({ nightlyRate: 30000, expectedVersion: Number(tier!.version) + 1 }),
    }));
  });
});

describe("beds", () => {
  it("needs a reason to take a bed out of use and never marks it occupied by hand", async () => {
    const bedId = await bed(wards.basic!);
    const call = (body: unknown) => h.call(clinician, `/api/v1/beds/${bedId}/status`, { method: "PATCH", body: JSON.stringify(body) });
    expect((await call({ status: "occupied" })).status).toBe(422);
    expect((await call({ status: "unavailable" })).status).toBe(422);
    expect((await call({ status: "unavailable", reason: "Mattress replacement" })).status).toBe(200);
  });
});
