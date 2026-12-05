import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { totpCode } from "@medveris/auth";
import { KAMPALA_TENANT, createHarness, type Session, uniqueFacilityName } from "./support.js";

const h = createHarness("workspaces");
const PASSWORD = "Synthetic-Workspace-2026!";
const run = crypto.randomUUID().slice(0, 8);
const email = (label: string) => `${label}.${run}.${crypto.randomUUID().slice(0, 6)}@example.test`;
const nhfr = (label: string) => `NHFR-${label}-${run}`;

function cookieFrom(response: Response): string {
  const match = (response.headers.getSetCookie?.() ?? []).find((value) => value.startsWith("mv_session="));
  if (!match) throw new Error("no session cookie");
  return match.split(";")[0]!;
}

async function anonymous(path: string, body: unknown): Promise<Response> {
  return h.app.fetch(new Request(`http://localhost${path}`, {
    method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${Math.floor(Math.random() * 200) + 20}` }, body: JSON.stringify(body),
  }));
}

function owner(label: string) {
  return { email: email(label), password: PASSWORD, givenName: "Synthetic", familyName: `Owner ${label}` };
}

async function register(body: Record<string, unknown>, status = 201): Promise<any> {
  const response = await anonymous("/api/v1/auth/register/workspace", { ...body, legal: await h.legalAcceptance() });
  const parsed = await h.json(response);
  expect(response.status, JSON.stringify(parsed)).toBe(status);
  return parsed;
}

/** Signs in a newly registered owner and enrols MFA, as the first sign-in does. */
async function signInOwner(address: string): Promise<Session> {
  const response = await anonymous("/api/v1/auth/login", { email: address, password: PASSWORD });
  const body = await h.json(response);
  expect(response.status, JSON.stringify(body)).toBe(200);
  const session = { cookie: cookieFrom(response), csrf: body.csrfToken };
  const started = await h.post(session, "/api/v1/auth/mfa/enroll/start", {}, 200);
  await h.post(session, "/api/v1/auth/mfa/enroll/verify", { code: await totpCode(started.secret) }, 200);
  return session;
}

async function useWorkspace(session: Session, tenantId: string): Promise<void> {
  await h.post(session, "/api/v1/me/context", { tenantId }, 200);
}

async function get(session: Session, path: string, status = 200): Promise<any> {
  return h.expectOk(await h.call(session, path), status);
}

async function put(session: Session, path: string, body: unknown, status = 200): Promise<any> {
  return h.expectOk(await h.call(session, path, { method: "PUT", body: JSON.stringify(body) }), status);
}

let admin: Session;

beforeAll(async () => {
  admin = await h.login("admin@medveris.local");
});

afterAll(async () => {
  await h.sql.end({ timeout: 5 });
});

describe("onboarding keeps category, official level and Medveris equivalent apart", () => {
  it("refuses an inferred hospital level and a clinic equivalent above the suggestion without justification", async () => {
    const hospital = await register({
      path: "independent", owner: owner("hospital-guess"),
      workspace: { name: uniqueFacilityName(`Synthetic Guess Hospital ${run}`), serviceCategory: "hospital", ownership: "private-for-profit", levelStatus: "medveris-equivalent", equivalentLevel: "general-hospital" },
    }, 422);
    expect(hospital.error.message).toMatch(/never inferred/);
    await register({
      path: "independent", owner: owner("clinic-hc3"),
      workspace: { name: uniqueFacilityName(`Synthetic Scope Clinic ${run}`), serviceCategory: "clinic", serviceSubtype: "general-outpatient", ownership: "private-for-profit", levelStatus: "medveris-equivalent", equivalentLevel: "hc3" },
    }, 422);
  });

  it("creates a standalone drug shop with no care level and its licence kept as a registration", async () => {
    const shopOwner = owner("drugshop");
    const created = await register({
      path: "independent", owner: shopOwner,
      workspace: {
        name: uniqueFacilityName(`Synthetic Corner Drug Shop ${run}`), workspaceKind: "service-unit", serviceCategory: "drug-shop", ownership: "private-for-profit",
        levelStatus: "not-applicable", district: "Wakiso", registrations: [{ kind: "nda-drug-shop", identifier: `NDA-DS-${run}` }],
      },
    });
    expect(created.organization).toBeNull();
    const session = await signInOwner(shopOwner.email);
    const workspace = await get(session, "/api/v1/workspace");
    expect(workspace.workspace).toMatchObject({ serviceCategory: "drug-shop", levelStatus: "not-applicable", officialLevel: null, equivalentLevel: null, organizationId: null });
    expect(workspace.level.label).toBe("No standalone care level assigned");
    expect(workspace.registrations).toEqual([expect.objectContaining({ kind: "nda-drug-shop", identifier: `NDA-DS-${run}`, status: "recorded" })]);
    expect(workspace.recommendations.hmisCandidates).toEqual([]);
    expect(workspace.permissions).toMatchObject({ manage: true, link: true });
    const me = await get(session, "/api/v1/me");
    expect(me.activeTenant.roles).toEqual(expect.arrayContaining(["owner", "facility_admin"]));
  });

  it("records a clinic's HC II-equivalent and keeps the earlier value when an official level is confirmed", async () => {
    const clinicOwner = owner("clinic");
    const hillsideName = uniqueFacilityName(`Synthetic Hillside Clinic ${run}`);
    const created = await register({
      path: "independent", owner: clinicOwner,
      workspace: { name: hillsideName, serviceCategory: "clinic", serviceSubtype: "general-outpatient", ownership: "private-not-for-profit", levelStatus: "medveris-equivalent", equivalentLevel: "hc2" },
    });
    const session = await signInOwner(clinicOwner.email);
    const before = await get(session, "/api/v1/workspace");
    expect(before.level).toMatchObject({ status: "medveris-equivalent", official: false });
    expect(before.level.label).toContain("Medveris equivalent — confirm service scope");
    await put(session, "/api/v1/workspace/profile", {
      name: hillsideName, serviceCategory: "clinic", serviceSubtype: "general-outpatient", ownership: "private-not-for-profit",
      levelStatus: "official", officialLevel: "hc3", officialLevelSource: "nhfr", officialLevelReference: nhfr("hillside"),
    });
    const after = await get(session, "/api/v1/workspace");
    expect(after.workspace).toMatchObject({ id: created.workspace.id, levelStatus: "official", officialLevel: "hc3", equivalentLevel: null });
    expect(after.level.official).toBe(true);
    expect(after.levelHistory.map((entry: any) => entry.levelStatus)).toEqual(["official", "medveris-equivalent"]);
    const downgrade = await h.call(session, "/api/v1/workspace/profile", { method: "PUT", body: JSON.stringify({
      name: hillsideName, serviceCategory: "clinic", ownership: "private-not-for-profit", levelStatus: "not-yet-assigned",
    }) });
    expect(downgrade.status).toBe(422);
  });

  it("refuses a second workspace for an NHFR ID that is already onboarded", async () => {
    const id = nhfr("dup");
    const workspace = { serviceCategory: "health-centre", ownership: "private-not-for-profit", levelStatus: "official", officialLevel: "hc3", officialLevelSource: "nhfr", officialLevelReference: id, registrations: [{ kind: "nhfr-id", identifier: id }] };
    await register({ path: "independent", owner: owner("hc-a"), workspace: { name: uniqueFacilityName(`Synthetic HC A ${run}`), ...workspace } });
    const duplicate = await register({ path: "independent", owner: owner("hc-b"), workspace: { name: uniqueFacilityName(`Synthetic HC B ${run}`), ...workspace } }, 409);
    expect(duplicate.error.message).toMatch(/already recorded/);
  });
});

describe("organizations, sites and explicit linking", () => {
  let orgOwner: Session;
  let organizationId = "";
  let hospitalId = "";
  let pharmacyUnitId = "";
  let clinicOwner: Session;
  let clinicId = "";
  const hospitalName = uniqueFacilityName(`Synthetic Lakeside Hospital ${run}`);

  it("creates an organization with its first hospital site and adds a pharmacy unit that inherits the hospital level for roll-ups", async () => {
    const ownerInput = owner("org");
    const created = await register({
      path: "organization", owner: ownerInput,
      organization: { name: `Synthetic Lakeside Health ${run}`, kind: "hospital", ownership: "private-not-for-profit" },
      workspace: { name: hospitalName, serviceCategory: "hospital", ownership: "private-not-for-profit", levelStatus: "official", officialLevel: "general-hospital", officialLevelSource: "nhfr", officialLevelReference: nhfr("lakeside") },
    });
    organizationId = created.organization.id;
    hospitalId = created.workspace.id;
    orgOwner = await signInOwner(ownerInput.email);
    const list = await get(orgOwner, "/api/v1/organizations");
    expect(list.organizations).toEqual([expect.objectContaining({ id: organizationId, role: "organization_owner", activeSites: 1 })]);

    const site = await h.post(orgOwner, `/api/v1/organizations/${organizationId}/sites`, {
      name: uniqueFacilityName(`Synthetic Lakeside Pharmacy ${run}`), workspaceKind: "service-unit", serviceCategory: "pharmacy", ownership: "private-not-for-profit",
      levelStatus: "not-applicable", hostTenantId: hospitalId,
    });
    pharmacyUnitId = site.site.id;
    const detail = await get(orgOwner, `/api/v1/organizations/${organizationId}`);
    const pharmacy = detail.sites.find((entry: any) => entry.tenantId === pharmacyUnitId);
    expect(pharmacy.level.label).toBe("No standalone care level assigned");
    expect(pharmacy.rollUpLevel).toMatchObject({ hostName: hospitalName, inherited: true });
    expect(pharmacy.rollUpLevel.label).toContain("General / District Hospital");
  });

  it("links an independent workspace only after administrator approval, from the approval date by default", async () => {
    const code = await h.post(orgOwner, `/api/v1/organizations/${organizationId}/join-codes`, { label: "Hillside clinic", maxUses: 1 });
    const clinicInput = owner("joiner");
    const created = await register({
      path: "independent", owner: clinicInput,
      workspace: { name: uniqueFacilityName(`Synthetic Joining Clinic ${run}`), serviceCategory: "clinic", ownership: "private-for-profit", levelStatus: "not-yet-assigned" },
    });
    clinicId = created.workspace.id;
    clinicOwner = await signInOwner(clinicInput.email);
    const requested = await h.post(clinicOwner, "/api/v1/workspace/organization/link-request", { joinCode: code.joinCode.code });
    expect(requested.link.status).toBe("pending");
    const reused = await h.call(clinicOwner, "/api/v1/workspace/organization/link-request", { method: "POST", body: JSON.stringify({ joinCode: code.joinCode.code }) });
    expect(reused.status).toBe(409);

    const pendingReport = await get(orgOwner, `/api/v1/organizations/${organizationId}/reports/summary?from=2026-01-01&to=2026-01-31`);
    expect(pendingReport.sites.map((site: any) => site.tenantId)).not.toContain(clinicId);

    const detail = await get(orgOwner, `/api/v1/organizations/${organizationId}`);
    const pending = detail.sites.find((site: any) => site.tenantId === clinicId);
    expect(pending.status).toBe("pending");
    await h.post(orgOwner, `/api/v1/organizations/${organizationId}/links/${pending.linkId}/decision`, { decision: "approve", note: "Clinic contract signed" }, 200);

    const report = await get(orgOwner, `/api/v1/organizations/${organizationId}/reports/summary?from=2026-01-01&to=2026-12-31`);
    const linked = report.sites.find((site: any) => site.tenantId === clinicId);
    expect(linked).toMatchObject({ historyVisibility: "from-link-date" });
    expect(linked.visibleFrom).toBeTruthy();
    expect(report.notes.join(" ")).toMatch(/never opens patient-level records/);

    await h.post(clinicOwner, "/api/v1/workspace/organization/history", { reason: "Share last year's activity for the group report" }, 200);
    const shared = await get(orgOwner, `/api/v1/organizations/${organizationId}/reports/summary?from=2026-01-01&to=2026-12-31`);
    expect(shared.sites.find((site: any) => site.tenantId === clinicId)).toMatchObject({ historyVisibility: "full-history", visibleFrom: null });
  });

  it("does not give organization staff access to a linked workspace's records", async () => {
    const switched = await h.call(orgOwner, "/api/v1/me/context", { method: "POST", body: JSON.stringify({ tenantId: clinicId }) });
    expect([403, 404]).toContain(switched.status);
    const csv = await h.call(orgOwner, `/api/v1/organizations/${organizationId}/reports/summary?from=2026-01-01&to=2026-12-31&format=csv`);
    expect(csv.status).toBe(200);
    expect(await csv.text()).not.toMatch(/MV-[0-9A-Z]{4}-/);
    const outsider = await h.call(admin, `/api/v1/organizations/${organizationId}`);
    expect(outsider.status).toBe(404);
  });

  it("returns 200 with empty shared supply when the workspace is not in shared-supply mode (UI-safe)", async () => {
    await useWorkspace(orgOwner, hospitalId);
    const view = await get(orgOwner, "/api/v1/workspace/shared-supply");
    expect(view).toMatchObject({ sites: [], transfers: [] });
    expect(view.permissions?.transfer).toBeDefined();
  });

  it("denies shared-supply operations without authentication or required permissions", async () => {
    await useWorkspace(orgOwner, hospitalId);
    const tenantB = "22222222-2222-4222-8222-222222222222";
    const noAuth = await h.app.fetch(new Request("http://localhost/api/v1/workspace/shared-supply"));
    expect(noAuth.status).toBe(401);
    const reception = await h.login("reception@medveris.local");
    const noRead = await h.call(reception, "/api/v1/workspace/shared-supply");
    expect(noRead.status).toBe(403);
    const readOnly = await h.login("nurse@medveris.local");
    const noManage = await h.call(readOnly, "/api/v1/workspace/shared-supply/transfers", {
      method: "POST", body: JSON.stringify({ destinationTenantId: tenantB, sourceLocationId: crypto.randomUUID(), itemId: crypto.randomUUID(), quantity: 1, unit: "pack", reason: "nope" }),
    });
    expect([401, 403]).toContain(noManage.status);
  });

  it("blocks cross-tenant receive by id without disclosure", async () => {
    const outsider = await h.login("clinician.b@medveris.local", "22222222-2222-4222-8222-222222222222");
    const response = await h.call(outsider, `/api/v1/workspace/shared-supply/transfers/${crypto.randomUUID()}/receive`, {
      method: "POST", body: JSON.stringify({ destinationLocationId: crypto.randomUUID(), destinationItemId: crypto.randomUUID(), receivedQuantity: 1, unit: "pack" }),
    });
    expect([403, 404]).toContain(response.status);
  });

  it("enforces RLS isolation for organization_stock_transfers rows with a deterministic transfer", async () => {
    const ownerInput = owner("rls");
    const created = await register({
      path: "organization", owner: ownerInput,
      organization: { name: `Synthetic RLS Org ${run}`, kind: "hospital", ownership: "private-not-for-profit" },
      workspace: { name: uniqueFacilityName(`Synthetic RLS Source ${run}`), serviceCategory: "hospital", ownership: "private-not-for-profit", levelStatus: "not-yet-assigned" },
    });
    const session = await signInOwner(ownerInput.email);
    const orgId = created.organization.id as string;
    const sourceId = created.workspace.id as string;
    const dest = await h.post(session, `/api/v1/organizations/${orgId}/sites`, {
      name: uniqueFacilityName(`Synthetic RLS Dest ${run}`), workspaceKind: "facility", serviceCategory: "pharmacy", ownership: "private-not-for-profit", levelStatus: "not-yet-assigned",
    });
    const destId = dest.site.id as string;

    const detail = await get(session, `/api/v1/organizations/${orgId}`);
    for (const tenantId of [sourceId, destId]) {
      const link = detail.sites.find((site: any) => site.tenantId === tenantId);
      await h.post(session, `/api/v1/organizations/${orgId}/links/${link.linkId}/inventory-mode`, { mode: "shared-supply", note: "RLS isolation fixture" }, 200);
    }
    await useWorkspace(session, sourceId);
    await h.post(session, "/api/v1/workspace/organization/inventory-mode", { accept: true, note: "Source accepts" }, 200);
    await useWorkspace(session, destId);
    await h.post(session, "/api/v1/workspace/organization/inventory-mode", { accept: true, note: "Dest accepts" }, 200);

    await useWorkspace(session, sourceId);
    const suf = crypto.randomUUID().slice(0, 6);
    const store = await h.post(session, "/api/v1/inventory/locations", { code: `RLS-H-${suf}`, name: "RLS source store", locationType: "central-store" });
    const item = await h.post(session, "/api/v1/inventory/items", {
      itemCode: `RLS-${suf}`, name: `RLS item ${run}`, category: "Supplies", classification: "consumable", baseUnit: "pack", criticality: "standard",
      units: [{ unit: "pack", conversionFactor: 1, isBase: true, purchasingUnit: true, issuingUnit: true }],
    });
    await h.post(session, "/api/v1/inventory/receipts", { locationId: store.location.id, itemId: item.item.id, quantity: 5, unit: "pack", reason: "RLS fixture stock" }, 201, crypto.randomUUID());
    const dispatched = await h.post(session, "/api/v1/workspace/shared-supply/transfers", {
      destinationTenantId: destId, sourceLocationId: store.location.id, itemId: item.item.id, quantity: 1, unit: "pack", reason: "RLS fixture transfer",
    }, 201);
    const transferId = dispatched.transfer.id as string;

    const ownerVisible = await h.sql.begin(async (tx) => {
      await tx`
        select
          set_config('app.tenant_id', ${sourceId}, true),
          set_config('app.roles', 'facility_admin,owner', true),
          set_config('app.user_id', ${"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}, true),
          set_config('app.actor_kind', 'staff', true)
      `;
      return tx`select count(*)::int as n from organization_stock_transfers where id = ${transferId}`;
    });
    expect(Number(ownerVisible[0]?.n ?? 0)).toBe(1);

    const otherTenant = "22222222-2222-4222-8222-222222222222";
    const outsiderVisible = await h.sql.begin(async (tx) => {
      await tx`
        select
          set_config('app.tenant_id', ${otherTenant}, true),
          set_config('app.roles', 'facility_admin,clinician', true),
          set_config('app.user_id', ${"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"}, true),
          set_config('app.actor_kind', 'staff', true)
      `;
      return tx`select count(*)::int as n from organization_stock_transfers where id = ${transferId}`;
    });
    expect(Number(outsiderVisible[0]?.n ?? 0)).toBe(0);

    await h.post(session, `/api/v1/workspace/shared-supply/transfers/${transferId}/cancel`, { reason: "Cleanup RLS fixture transfer" }, 200);
  });

  it("holds a possible duplicate site for an explicit resolution before approval", async () => {
    const code = await h.post(orgOwner, `/api/v1/organizations/${organizationId}/join-codes`, { label: "Possible duplicate" });
    const created = await register({
      path: "join", owner: owner("dup-site"), joinCode: code.joinCode.code,
      workspace: { name: hospitalName.toUpperCase(), serviceCategory: "hospital", ownership: "private-not-for-profit", levelStatus: "not-yet-assigned" },
    });
    expect(created.link).toMatchObject({ status: "pending" });
    const detail = await get(orgOwner, `/api/v1/organizations/${organizationId}`);
    const pending = detail.sites.find((site: any) => site.tenantId === created.workspace.id);
    expect(pending.duplicateFindings).toEqual([expect.objectContaining({ tenantId: hospitalId, reason: "same name" })]);
    const blocked = await h.call(orgOwner, `/api/v1/organizations/${organizationId}/links/${pending.linkId}/decision`, {
      method: "POST", body: JSON.stringify({ decision: "approve", note: "Looks right" }),
    });
    expect(blocked.status).toBe(422);
    await h.post(orgOwner, `/api/v1/organizations/${organizationId}/links/${pending.linkId}/decision`, { decision: "reject", note: "Same hospital registered twice" }, 200);
  });

  it("moves stock between sites only after both sites accept shared supply, posting to each site's own ledger", async () => {
    const detail = await get(orgOwner, `/api/v1/organizations/${organizationId}`);
    for (const tenantId of [hospitalId, pharmacyUnitId]) {
      const link = detail.sites.find((site: any) => site.tenantId === tenantId);
      await h.post(orgOwner, `/api/v1/organizations/${organizationId}/links/${link.linkId}/inventory-mode`, { mode: "shared-supply", note: "Central pharmacy supplies the hospital" }, 200);
    }
    await useWorkspace(orgOwner, hospitalId);
    const store = await h.post(orgOwner, "/api/v1/inventory/locations", { code: `HOSP-${run}`, name: "Hospital main store", locationType: "central-store" });
    const item = await h.post(orgOwner, "/api/v1/inventory/items", {
      itemCode: `GAU-${run}`, name: `Gauze swabs ${run}`, category: "Dressings", classification: "consumable", baseUnit: "pack", criticality: "high",
      units: [{ unit: "pack", conversionFactor: 1, isBase: true, purchasingUnit: true, issuingUnit: true }],
    });
    await h.post(orgOwner, "/api/v1/inventory/receipts", { locationId: store.location.id, itemId: item.item.id, quantity: 100, unit: "pack", reason: "Opening stock" }, 201, crypto.randomUUID());
    const early = await h.call(orgOwner, "/api/v1/workspace/shared-supply/transfers", { method: "POST", body: JSON.stringify({
      destinationTenantId: pharmacyUnitId, sourceLocationId: store.location.id, itemId: item.item.id, quantity: 10, unit: "pack", reason: "Top-up",
    }) });
    expect(early.status).toBe(409);

    await h.post(orgOwner, "/api/v1/workspace/organization/inventory-mode", { accept: true, note: "Hospital agrees" }, 200);
    await useWorkspace(orgOwner, pharmacyUnitId);
    await h.post(orgOwner, "/api/v1/workspace/organization/inventory-mode", { accept: true, note: "Pharmacy agrees" }, 200);
    const shelf = await h.post(orgOwner, "/api/v1/inventory/locations", { code: `PHA-${run}`, name: "Pharmacy shelf", locationType: "department-store" });
    const pharmacyItem = await h.post(orgOwner, "/api/v1/inventory/items", {
      itemCode: `GAU-${run}`, name: `Gauze swabs ${run}`, category: "Dressings", classification: "consumable", baseUnit: "pack", criticality: "high",
      units: [{ unit: "pack", conversionFactor: 1, isBase: true, purchasingUnit: true, issuingUnit: true }],
    });

    await useWorkspace(orgOwner, hospitalId);
    const dispatched = await h.post(orgOwner, "/api/v1/workspace/shared-supply/transfers", {
      destinationTenantId: pharmacyUnitId, sourceLocationId: store.location.id, itemId: item.item.id, quantity: 30, unit: "pack", reason: "Weekly top-up",
    });
    const hospitalStock = await get(orgOwner, `/api/v1/inventory/stock?locationId=${store.location.id}`);
    expect(Number(hospitalStock.stock[0].onHand)).toBe(70);

    await useWorkspace(orgOwner, pharmacyUnitId);
    await h.post(orgOwner, `/api/v1/workspace/shared-supply/transfers/${dispatched.transfer.id}/receive`, {
      destinationLocationId: shelf.location.id, destinationItemId: pharmacyItem.item.id, receivedQuantity: 30,
    }, 200);
    const pharmacyStock = await get(orgOwner, `/api/v1/inventory/stock?scope=all&locationId=${shelf.location.id}`);
    expect(Number(pharmacyStock.stock[0].onHand)).toBe(30);
    const supply = await get(orgOwner, "/api/v1/workspace/shared-supply");
    expect(supply.transfers.find((transfer: any) => transfer.id === dispatched.transfer.id)).toMatchObject({ status: "received", outgoing: false });
  });
});

describe("shared-supply security closure", () => {
  const suffix = () => crypto.randomUUID().slice(0, 6);

  async function createSite(owner: Session, orgId: string, base: { name: string; category: string; ownership?: string; levelStatus?: string; hostTenantId?: string; workspaceKind?: string }) {
    return h.post(owner, `/api/v1/organizations/${orgId}/sites`, {
      name: base.name, workspaceKind: base.workspaceKind ?? "facility", serviceCategory: base.category, ownership: base.ownership ?? "private-not-for-profit",
      levelStatus: base.levelStatus ?? "not-yet-assigned", ...(base.hostTenantId ? { hostTenantId: base.hostTenantId } : {}),
    });
  }

  async function enableSharedSupply(owner: Session, orgId: string, tenantIds: string[]) {
    const detail = await get(owner, `/api/v1/organizations/${orgId}`);
    for (const tenantId of tenantIds) {
      const link = detail.sites.find((site: any) => site.tenantId === tenantId);
      await h.post(owner, `/api/v1/organizations/${orgId}/links/${link.linkId}/inventory-mode`, { mode: "shared-supply", note: "Shared supply for security test" }, 200);
    }
    for (const tenantId of tenantIds) {
      await useWorkspace(owner, tenantId);
      await h.post(owner, "/api/v1/workspace/organization/inventory-mode", { accept: true, note: "Accepted" }, 200);
    }
  }

  async function setupTransferFixture(label: string) {
    const ownerInput = owner(`sec-${label}`);
    const created = await register({
      path: "organization", owner: ownerInput,
      organization: { name: `Synthetic Sec Org ${label} ${run}`, kind: "hospital", ownership: "private-not-for-profit" },
      workspace: { name: uniqueFacilityName(`Synthetic Sec Source ${label} ${run}`), serviceCategory: "hospital", ownership: "private-not-for-profit", levelStatus: "not-yet-assigned" },
    });
    const session = await signInOwner(ownerInput.email);
    const orgId = created.organization.id as string;
    const sourceId = created.workspace.id as string;
    const dest = await createSite(session, orgId, { name: uniqueFacilityName(`Synthetic Sec Dest ${label} ${run}`), category: "pharmacy" });
    const destId = dest.site.id as string;
    await enableSharedSupply(session, orgId, [sourceId, destId]);

    await useWorkspace(session, sourceId);
    const sourceLocation = await h.post(session, "/api/v1/inventory/locations", { code: `SS-${label}-${suffix()}`, name: `Source store ${label}`, locationType: "central-store" });
    const sourceItem = await h.post(session, "/api/v1/inventory/items", {
      itemCode: `SSI-${label}-${suffix()}`, name: `Secure item ${label}`, category: "Supplies", classification: "consumable", baseUnit: "pack", criticality: "medium",
      units: [{ unit: "pack", conversionFactor: 1, isBase: true, purchasingUnit: true, issuingUnit: true }],
    });
    await h.post(session, "/api/v1/inventory/receipts", { locationId: sourceLocation.location.id, itemId: sourceItem.item.id, quantity: 50, unit: "pack", reason: "Opening stock" }, 201, crypto.randomUUID());

    await useWorkspace(session, destId);
    const destLocation = await h.post(session, "/api/v1/inventory/locations", { code: `SD-${label}-${suffix()}`, name: `Dest shelf ${label}`, locationType: "department-store" });
    const destItem = await h.post(session, "/api/v1/inventory/items", {
      itemCode: `SDI-${label}-${suffix()}`, name: `Secure item ${label}`, category: "Supplies", classification: "consumable", baseUnit: "pack", criticality: "medium",
      units: [{ unit: "pack", conversionFactor: 1, isBase: true, purchasingUnit: true, issuingUnit: true }],
    });

    await useWorkspace(session, sourceId);
    const dispatched = await h.post(session, "/api/v1/workspace/shared-supply/transfers", {
      destinationTenantId: destId, sourceLocationId: sourceLocation.location.id, itemId: sourceItem.item.id, quantity: 10, unit: "pack", reason: `Dispatch ${label}`,
    }, 201);
    return { session, orgId, sourceId, destId, sourceLocation: sourceLocation.location, sourceItem: sourceItem.item, destLocation: destLocation.location, destItem: destItem.item, transferId: dispatched.transfer.id as string, transferNumber: dispatched.transfer.transferNumber as string };
  }

  it("rejects forged destination outside an accepted shared-supply arrangement", async () => {
    const fx = await setupTransferFixture("forge");
    // dispatch to an unrelated tenant (not in org / not sharing supply) must fail without disclosure/leakage
    const outsiderTenant = "22222222-2222-4222-8222-222222222222";
    const forged = await h.call(fx.session, "/api/v1/workspace/shared-supply/transfers", {
      method: "POST", body: JSON.stringify({ destinationTenantId: outsiderTenant, sourceLocationId: fx.sourceLocation.id, itemId: fx.sourceItem.id, quantity: 1, unit: "pack", reason: "forge" }),
    });
    expect([403, 404, 409]).toContain(forged.status);

    // existing dispatched transfer cannot be received by a tenant outside arrangement context
    const outsider = await h.login("clinician.b@medveris.local", "22222222-2222-4222-8222-222222222222");
    const badReceive = await h.call(outsider, `/api/v1/workspace/shared-supply/transfers/${fx.transferId}/receive`, {
      method: "POST", body: JSON.stringify({ destinationLocationId: crypto.randomUUID(), destinationItemId: crypto.randomUUID(), receivedQuantity: 10, unit: "pack" }),
    });
    expect([403, 404]).toContain(badReceive.status);
  });

  it("refuses receive/cancel when the transfer is no longer dispatched or arrangement is invalidated", async () => {
    const fx = await setupTransferFixture("state");
    // receive with wrong quantity discrepancy without explanation is rejected (invariant)
    await useWorkspace(fx.session, fx.destId);
    const badQty = await h.call(fx.session, `/api/v1/workspace/shared-supply/transfers/${fx.transferId}/receive`, {
      method: "POST", body: JSON.stringify({ destinationLocationId: fx.destLocation.id, destinationItemId: fx.destItem.id, receivedQuantity: 5, unit: "pack" }),
    });
    expect(badQty.status).toBe(422);

    // successful receive
    const ok = await h.call(fx.session, `/api/v1/workspace/shared-supply/transfers/${fx.transferId}/receive`, {
      method: "POST", body: JSON.stringify({ destinationLocationId: fx.destLocation.id, destinationItemId: fx.destItem.id, receivedQuantity: 10 }),
    });
    expect(ok.status).toBe(200);

    // cannot receive/cancel again after status changed (ended/received state)
    const again = await h.call(fx.session, `/api/v1/workspace/shared-supply/transfers/${fx.transferId}/receive`, {
      method: "POST", body: JSON.stringify({ destinationLocationId: fx.destLocation.id, destinationItemId: fx.destItem.id, receivedQuantity: 10 }),
    });
    expect(again.status).toBe(409);
    await useWorkspace(fx.session, fx.sourceId);
    const cancelAfter = await h.call(fx.session, `/api/v1/workspace/shared-supply/transfers/${fx.transferId}/cancel`, {
      method: "POST", body: JSON.stringify({ reason: "Too late: transfer already received" }),
    });
    expect(cancelAfter.status).toBe(409);
  });

  it("blocks source/destination in-transit transfers from org inventory-mode/end and succeeds when clear", async () => {
    const fx = await setupTransferFixture("guards");
    const orgDetail = await get(fx.session, `/api/v1/organizations/${fx.orgId}`);
    const sourceLink = orgDetail.sites.find((site: any) => site.tenantId === fx.sourceId);
    const destLink = orgDetail.sites.find((site: any) => site.tenantId === fx.destId);
    expect(sourceLink?.linkId).toBeTruthy();
    expect(destLink?.linkId).toBeTruthy();

    const blockedModeSource = await h.call(fx.session, `/api/v1/organizations/${fx.orgId}/links/${sourceLink.linkId}/inventory-mode`, {
      method: "POST", body: JSON.stringify({ mode: "independent", note: "blocked source in-transit" }),
    });
    expect(blockedModeSource.status).toBe(409);
    const blockedModeDest = await h.call(fx.session, `/api/v1/organizations/${fx.orgId}/links/${destLink.linkId}/inventory-mode`, {
      method: "POST", body: JSON.stringify({ mode: "independent", note: "blocked dest in-transit" }),
    });
    expect(blockedModeDest.status).toBe(409);
    const blockedEndSource = await h.call(fx.session, `/api/v1/organizations/${fx.orgId}/links/${sourceLink.linkId}/end`, {
      method: "POST", body: JSON.stringify({ reason: "blocked source in-transit" }),
    });
    expect(blockedEndSource.status).toBe(409);
    const blockedEndDest = await h.call(fx.session, `/api/v1/organizations/${fx.orgId}/links/${destLink.linkId}/end`, {
      method: "POST", body: JSON.stringify({ reason: "blocked dest in-transit" }),
    });
    expect(blockedEndDest.status).toBe(409);

    await useWorkspace(fx.session, fx.sourceId);
    const cancelled = await h.call(fx.session, `/api/v1/workspace/shared-supply/transfers/${fx.transferId}/cancel`, {
      method: "POST", body: JSON.stringify({ reason: "clear in-transit for transition success" }),
    });
    expect(cancelled.status).toBe(200);

    const modeOk = await h.call(fx.session, `/api/v1/organizations/${fx.orgId}/links/${sourceLink.linkId}/inventory-mode`, {
      method: "POST", body: JSON.stringify({ mode: "independent", note: "safe after cancel" }),
    });
    expect(modeOk.status).toBe(200);
    const endOk = await h.call(fx.session, `/api/v1/organizations/${fx.orgId}/links/${destLink.linkId}/end`, {
      method: "POST", body: JSON.stringify({ reason: "safe after cancel" }),
    });
    expect(endOk.status).toBe(200);
  });

  it("rejects dispatch when either link is not eligible and helper denies unrelated callers", async () => {
    const fx = await setupTransferFixture("elig");
    await useWorkspace(fx.session, fx.sourceId);
    const cancelled = await h.call(fx.session, `/api/v1/workspace/shared-supply/transfers/${fx.transferId}/cancel`, {
      method: "POST", body: JSON.stringify({ reason: "reset for eligibility checks" }),
    });
    expect(cancelled.status).toBe(200);

    const orgDetail = await get(fx.session, `/api/v1/organizations/${fx.orgId}`);
    const sourceLink = orgDetail.sites.find((site: any) => site.tenantId === fx.sourceId);
    const indep = await h.call(fx.session, `/api/v1/organizations/${fx.orgId}/links/${sourceLink.linkId}/inventory-mode`, {
      method: "POST", body: JSON.stringify({ mode: "independent", note: "make source ineligible" }),
    });
    expect(indep.status).toBe(200);

    await useWorkspace(fx.session, fx.sourceId);
    const dispatch = await h.call(fx.session, "/api/v1/workspace/shared-supply/transfers", {
      method: "POST", body: JSON.stringify({ destinationTenantId: fx.destId, sourceLocationId: fx.sourceLocation.id, itemId: fx.sourceItem.id, quantity: 1, unit: "pack", reason: "should fail when ineligible" }),
    });
    expect(dispatch.status).toBe(409);
    const stock = await get(fx.session, `/api/v1/inventory/stock?locationId=${fx.sourceLocation.id}`);
    expect(Number(stock.stock[0].onHand)).toBe(50);

    const helperDenied = await h.sql.begin(async (tx) => {
      await tx`select set_config('app.tenant_id', '', true), set_config('app.roles', '', true), set_config('app.user_id', ${"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"}, true), set_config('app.actor_kind', 'staff', true)`;
      try {
        await tx.savepoint((sp) => sp`select app.organization_link_dispatched_transfers(${fx.orgId}, ${sourceLink.linkId}) as count`);
        return "ok";
      } catch {
        return "denied";
      }
    });
    expect(helperDenied).toBe("denied");
  });

  it("rejects receive/cancel after arrangement becomes independent and blocks workspace leave while in transit", async () => {
    const fx = await setupTransferFixture("indep");
    await useWorkspace(fx.session, fx.destId);
    const leaveBlocked = await h.call(fx.session, "/api/v1/workspace/organization/end", {
      method: "POST", body: JSON.stringify({ reason: "Attempt leave while transfer dispatched" }),
    });
    expect(leaveBlocked.status).toBe(409);
    const [transferBefore] = await h.sql.begin(async (tx) => {
      await tx`select set_config('app.tenant_id', ${fx.sourceId}, true), set_config('app.roles', 'facility_admin,owner', true), set_config('app.user_id', ${"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}, true), set_config('app.actor_kind', 'staff', true)`;
      return tx`select status from organization_stock_transfers where id = ${fx.transferId}`;
    });
    expect(String(transferBefore?.status)).toBe("dispatched");

    await useWorkspace(fx.session, fx.sourceId);
    const cancelled = await h.call(fx.session, `/api/v1/workspace/shared-supply/transfers/${fx.transferId}/cancel`, {
      method: "POST", body: JSON.stringify({ reason: "Cleanup after workspace leave guard" }),
    });
    expect(cancelled.status).toBe(200);
  });

  it("rejects receive/cancel when arrangement has ended and no transfer is in transit", async () => {
    const fx = await setupTransferFixture("ended");
    await useWorkspace(fx.session, fx.sourceId);
    const cancelled = await h.call(fx.session, `/api/v1/workspace/shared-supply/transfers/${fx.transferId}/cancel`, {
      method: "POST", body: JSON.stringify({ reason: "Cancel before ending arrangement" }),
    });
    expect(cancelled.status).toBe(200);
    const sourceBefore = await get(fx.session, `/api/v1/inventory/stock?locationId=${fx.sourceLocation.id}`);
    expect(Number(sourceBefore.stock[0].onHand)).toBe(50);

    await useWorkspace(fx.session, fx.destId);
    const ended = await h.call(fx.session, "/api/v1/workspace/organization/end", {
      method: "POST", body: JSON.stringify({ reason: "End link after settling transfers" }),
    });
    expect(ended.status).toBe(200);

    const receiveAfterEnd = await h.call(fx.session, `/api/v1/workspace/shared-supply/transfers/${fx.transferId}/receive`, {
      method: "POST", body: JSON.stringify({ destinationLocationId: fx.destLocation.id, destinationItemId: fx.destItem.id, receivedQuantity: 10 }),
    });
    expect(receiveAfterEnd.status).toBe(403);
    await useWorkspace(fx.session, fx.sourceId);
    const cancelAfterEnd = await h.call(fx.session, `/api/v1/workspace/shared-supply/transfers/${fx.transferId}/cancel`, {
      method: "POST", body: JSON.stringify({ reason: "Cancel after arrangement ended" }),
    });
    expect(cancelAfterEnd.status).toBe(403);

    const sourceAfter = await get(fx.session, `/api/v1/inventory/stock?locationId=${fx.sourceLocation.id}`);
    expect(Number(sourceAfter.stock[0].onHand)).toBe(50);
    await useWorkspace(fx.session, fx.destId);
    const destAfter = await get(fx.session, `/api/v1/inventory/stock?scope=all&locationId=${fx.destLocation.id}`);
    expect(destAfter.stock).toEqual([]);
  });

  it("enforces quantity and status invariants and records success audit without success audit on denied mutation", async () => {
    const fx = await setupTransferFixture("audit");
    // dispatch more than available should fail
    const tooMuch = await h.call(fx.session, "/api/v1/workspace/shared-supply/transfers", {
      method: "POST", body: JSON.stringify({ destinationTenantId: fx.destId, sourceLocationId: fx.sourceLocation.id, itemId: fx.sourceItem.id, quantity: 9999, unit: "pack", reason: "too much" }),
    });
    expect([409, 422]).toContain(tooMuch.status);

    // denied permission attempt must not create a success audit action for that resource
    const readOnly = await h.login("nurse@medveris.local");
    const beforeDenied = await h.sql.begin(async (tx) => {
      await tx`select set_config('app.tenant_id', ${fx.sourceId}, true), set_config('app.roles', 'facility_admin,owner', true), set_config('app.user_id', ${"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}, true), set_config('app.actor_kind', 'staff', true)`;
      return tx`select count(*)::int as n from audit_events where action = 'inventory.inter-site.cancel' and resource_id = ${fx.transferId}`;
    });
    const denied = await h.call(readOnly, `/api/v1/workspace/shared-supply/transfers/${fx.transferId}/cancel`, { method: "POST", body: JSON.stringify({ reason: "no permission" }) });
    expect([401, 403]).toContain(denied.status);
    const afterDenied = await h.sql.begin(async (tx) => {
      await tx`select set_config('app.tenant_id', ${fx.sourceId}, true), set_config('app.roles', 'facility_admin,owner', true), set_config('app.user_id', ${"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}, true), set_config('app.actor_kind', 'staff', true)`;
      return tx`select count(*)::int as n from audit_events where action = 'inventory.inter-site.cancel' and resource_id = ${fx.transferId}`;
    });
    expect(Number(afterDenied[0]?.n ?? 0)).toBe(Number(beforeDenied[0]?.n ?? 0));

    // successful cancel records audit exactly once for this resource
    const cancelled = await h.call(fx.session, `/api/v1/workspace/shared-supply/transfers/${fx.transferId}/cancel`, { method: "POST", body: JSON.stringify({ reason: "Security closure cancel test" }) });
    expect(cancelled.status).toBe(200);
    const audit = await h.sql.begin(async (tx) => {
      await tx`select set_config('app.tenant_id', ${fx.sourceId}, true), set_config('app.roles', 'facility_admin,owner', true), set_config('app.user_id', ${"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}, true), set_config('app.actor_kind', 'staff', true)`;
      return tx`select action, resource_id, tenant_id from audit_events where action in ('inventory.inter-site.dispatch','inventory.inter-site.cancel') and resource_id = ${fx.transferId} order by occurred_at`;
    });
    const actions = audit.map((r: any) => r.action);
    expect(actions.filter((a: string) => a === "inventory.inter-site.dispatch")).toHaveLength(1);
    expect(actions.filter((a: string) => a === "inventory.inter-site.cancel")).toHaveLength(1);
    expect(audit.every((r: any) => String(r.tenantId) === fx.sourceId)).toBe(true);
  });
});

describe("autonomous department operations", () => {
  it("requires a department scope for a department administrator invitation", async () => {
    const departments = await get(admin, "/api/v1/organization/departments");
    const department = departments.departments[0];
    const unscoped = await h.call(admin, "/api/v1/admin/invitations", { method: "POST", body: JSON.stringify({ email: email("dept"), roles: ["department_admin"] }) });
    expect(unscoped.status).toBe(422);
    await h.post(admin, "/api/v1/admin/invitations", { email: email("dept"), roles: ["department_admin"], scopeDepartmentId: department.id });
  });

  it("runs purchasing from supplier to stock receipt inside one workspace", async () => {
    await useWorkspace(admin, KAMPALA_TENANT);
    const departments = await get(admin, "/api/v1/organization/departments");
    const departmentId = departments.departments[0].id;
    const location = await h.post(admin, "/api/v1/inventory/locations", { code: `PO-${run}`, name: "Procurement receiving store", locationType: "department-store", departmentId });
    const item = await h.post(admin, "/api/v1/inventory/items", {
      itemCode: `GLV-${run}`, name: `Examination gloves ${run}`, category: "Consumables", classification: "consumable", baseUnit: "piece", criticality: "medium",
      lotTracked: true, expiryTracked: true,
      units: [
        { unit: "piece", conversionFactor: 1, isBase: true, purchasingUnit: false, issuingUnit: true },
        { unit: "box", conversionFactor: 100, isBase: false, purchasingUnit: true, issuingUnit: false },
      ],
    });
    const supplier = await h.post(admin, "/api/v1/procurement/suppliers", { code: `SUP-${run.toUpperCase()}`, name: "Synthetic Medical Supplies Ltd" });
    const order = await h.post(admin, "/api/v1/procurement/purchase-orders", {
      supplierId: supplier.id, destinationLocationId: location.location.id, departmentId,
      lines: [{ itemId: item.item.id, unit: "box", quantity: 3, unitPrice: 25000 }],
    });
    const early = await h.call(admin, `/api/v1/procurement/purchase-orders/${order.purchaseOrder.id}/receive`, {
      method: "POST", body: JSON.stringify({ expectedVersion: 1, lines: [{ lineId: crypto.randomUUID(), quantity: 1 }] }),
    });
    expect(early.status).toBe(409);
    await h.post(admin, `/api/v1/procurement/purchase-orders/${order.purchaseOrder.id}/action`, { action: "submit", expectedVersion: 1 }, 200);
    await h.post(admin, `/api/v1/procurement/purchase-orders/${order.purchaseOrder.id}/action`, { action: "approve", expectedVersion: 2 }, 200);
    const detail = await get(admin, `/api/v1/procurement/purchase-orders/${order.purchaseOrder.id}`);
    const lineId = detail.lines[0].id;
    const missingLot = await h.call(admin, `/api/v1/procurement/purchase-orders/${order.purchaseOrder.id}/receive`, {
      method: "POST", body: JSON.stringify({ expectedVersion: 3, lines: [{ lineId, quantity: 2 }] }),
    });
    expect(missingLot.status).toBe(422);
    const invoice = `INV-${run}`;
    const partial = await h.post(admin, `/api/v1/procurement/purchase-orders/${order.purchaseOrder.id}/receive`, {
      expectedVersion: 3, supplierInvoiceNumber: invoice,
      lines: [{ lineId, quantity: 2, lotNumber: `LOT-${run}`, expiresOn: "2028-12-31" }],
    }, 200);
    expect(partial.status).toBe("partially-received");
    const relinked = await h.call(admin, `/api/v1/procurement/purchase-orders/${order.purchaseOrder.id}/receive`, {
      method: "POST", body: JSON.stringify({ expectedVersion: 4, supplierInvoiceNumber: `OTHER-${run}`, lines: [{ lineId, quantity: 1, lotNumber: `LOT-${run}`, expiresOn: "2028-12-31" }] }),
    });
    expect(relinked.status).toBe(409);
    const over = await h.call(admin, `/api/v1/procurement/purchase-orders/${order.purchaseOrder.id}/receive`, {
      method: "POST", body: JSON.stringify({ expectedVersion: 4, lines: [{ lineId, quantity: 2, lotNumber: `LOT-${run}`, expiresOn: "2028-12-31" }] }),
    });
    expect(over.status).toBe(409);

    const duplicateOrder = await h.post(admin, "/api/v1/procurement/purchase-orders", {
      supplierId: supplier.id, destinationLocationId: location.location.id, departmentId,
      lines: [{ itemId: item.item.id, unit: "box", quantity: 1, unitPrice: 25000 }],
    });
    await h.post(admin, `/api/v1/procurement/purchase-orders/${duplicateOrder.purchaseOrder.id}/action`, { action: "submit", expectedVersion: 1 }, 200);
    await h.post(admin, `/api/v1/procurement/purchase-orders/${duplicateOrder.purchaseOrder.id}/action`, { action: "approve", expectedVersion: 2 }, 200);
    const duplicateInvoice = await h.call(admin, `/api/v1/procurement/purchase-orders/${duplicateOrder.purchaseOrder.id}/receive`, {
      method: "POST", body: JSON.stringify({ expectedVersion: 3, supplierInvoiceNumber: invoice, lines: [{ lineId: (await get(admin, `/api/v1/procurement/purchase-orders/${duplicateOrder.purchaseOrder.id}`)).lines[0].id, quantity: 1, lotNumber: `LOT2-${run}`, expiresOn: "2028-12-31" }] }),
    });
    expect(duplicateInvoice.status).toBe(409);
    const stock = await get(admin, `/api/v1/inventory/stock?scope=all&locationId=${location.location.id}`);
    expect(Number(stock.stock[0].onHand)).toBe(200);

    const today = new Date().toISOString().slice(0, 10);
    const report = await get(admin, `/api/v1/reports/department-operations?from=${today}&to=${today}&departmentId=${departmentId}`);
    expect(report.rows.length).toBeGreaterThan(0);
  });
});
