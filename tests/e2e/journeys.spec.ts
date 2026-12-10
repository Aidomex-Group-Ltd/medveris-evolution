import { expect, test, type Browser, type Page } from "./fixtures.js";
import { acceptLegalIfNeeded, finishStaffSignIn } from "./gates.js";
import { openNavItem } from "./nav.js";

/**
 * Department journeys A–G. Every journey runs in real browser sessions signed in through the UI with MFA.
 * Steps marked "UI" are performed by clicking through the interface; steps marked "session API" call the
 * same /api/v1 endpoints the UI uses from that authenticated browser session (cookie + CSRF), and each
 * journey ends by checking the resulting state in the department's own page.
 */

const PASSWORD = "Medveris!2026";

interface Session {
  page: Page;
  api: <T = any>(method: "GET" | "POST" | "PATCH" | "PUT", path: string, body?: unknown, expected?: number) => Promise<T>;
  close: () => Promise<void>;
}

async function signInStaff(page: Page, email: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Use local development code" }).click();
  await expect(page.getByLabel("Verification code")).toHaveValue(/^\d{6}$/);
  await page.getByRole("button", { name: "Verify and continue" }).click();
  await finishStaffSignIn(page);
}

async function session(browser: Browser, email: string, tenantId?: string): Promise<Session> {
  const context = await browser.newContext({ baseURL: process.env.E2E_BASE_URL ?? "http://127.0.0.1:5174" });
  const page = await context.newPage();
  await signInStaff(page, email);
  let csrf = (await (await page.request.get("/api/v1/me")).json()).csrfToken as string;
  const api: Session["api"] = async (method, path, body, expected) => {
    const response = await page.request.fetch(`/api/v1${path}`, { method, data: body, headers: { "x-medveris-csrf": csrf } });
    const text = await response.text();
    expect(response.status(), `${method} ${path}: ${text.slice(0, 300)}`).toBe(expected ?? (method === "POST" ? 201 : 200));
    return text ? JSON.parse(text) : null;
  };
  if (tenantId) {
    await api("POST", "/me/context", { tenantId }, 200);
    csrf = (await (await page.request.get("/api/v1/me")).json()).csrfToken as string;
    await page.goto("/");
  }
  return { page, api, close: () => context.close() };
}

async function newPatient(reception: Session, label: string) {
  const familyName = `${label}${Date.now()}`;
  const created = await reception.api<{ patient: { patientId: string; publicId: string } }>("POST", "/reception/patients", {
    givenName: "Journey", familyName, dateOfBirth: "1990-05-05", sex: "female", identityConfidence: "confirmed-verbal",
  });
  const encounter = await reception.api<{ encounterId: string }>("POST", "/encounters", { patientId: created.patient.patientId, type: "walk-in", reason: `${label} journey` });
  return { familyName, patientId: created.patient.patientId, publicId: created.patient.publicId, encounterId: encounter.encounterId };
}

test.describe.configure({ mode: "serial", timeout: 180_000 });

test("Journey A — outpatient: registration, walk-in encounter and clinician worklist", async ({ browser }) => {
  const reception = await session(browser, "reception@medveris.local");
  const familyName = `Outpatient${Date.now()}`;
  const page = reception.page;
  await page.goto("/patients");
  await page.getByLabel("Given name").fill("Journey");
  await page.getByLabel("Family name", { exact: true }).last().fill(familyName);
  await page.locator("#reg-dob").fill("1988-03-03");
  await page.getByRole("button", { name: "Register patient" }).click();
  await expect(page.getByText(/Registered MVS-/)).toBeVisible();
  await page.getByLabel("Encounter reason").fill("Journey A walk-in consultation");
  await page.getByRole("button", { name: "Start walk-in encounter" }).click();
  await expect(page).toHaveURL(/\/encounters\/[0-9a-f-]+$/);
  await reception.close();

  const clinician = await session(browser, "clinician@medveris.local");
  await openNavItem(clinician.page, "Clinical worklist");
  const row = clinician.page.getByRole("row", { name: new RegExp(familyName) });
  await expect(row).toBeVisible();
  await row.getByRole("link", { name: "Open" }).click();
  await expect(clinician.page.getByRole("heading", { level: 1 })).toContainText(familyName);
  await clinician.close();
});

test("Journey B — laboratory: order, specimen, result, independent validation, release, clinician review", async ({ browser }) => {
  const reception = await session(browser, "reception@medveris.local");
  const patient = await newPatient(reception, "Lab");
  await reception.close();
  const lab = await session(browser, "lab@medveris.local");
  const clinician = await session(browser, "clinician@medveris.local");
  const tests = await lab.api<{ tests: Array<{ id: string; name: string; specimenType: string }> }>("GET", "/lab-tests");
  const order = await clinician.api<{ order: { id: string } }>("POST", "/diagnostic-orders", {
    patientId: patient.patientId, encounterId: patient.encounterId, orderType: "laboratory", priority: "routine",
    clinicalNote: "Journey B synthetic request.", items: [{ labTestId: tests.tests[0]!.id, name: tests.tests[0]!.name, specimenType: "capillary blood" }],
  });
  const detail = await lab.api<{ items: Array<{ id: string }> }>("GET", `/diagnostic-orders/${order.order.id}`);
  await lab.api("POST", `/diagnostic-orders/${order.order.id}/transitions`, { status: "collected", expectedVersion: 1 }, 200);
  const specimen = await lab.api<{ specimen: { id: string } }>("POST", "/specimens", { orderItemId: detail.items[0]!.id, specimenType: "capillary blood" });
  await lab.api("PATCH", `/specimens/${specimen.specimen.id}`, { status: "received" }, 200);
  const result = await lab.api<{ result: { id: string } }>("POST", "/lab-results", {
    orderItemId: detail.items[0]!.id, valueNum: 101, unitCode: "mg/dL", referenceRange: "70-140 mg/dL", interpretation: "normal", critical: false, status: "preliminary",
  });
  await lab.api("POST", `/lab-results/${result.result.id}/finalize`, { expectedVersion: 1 }, 403);
  await lab.close();
  const validator = await session(browser, "labvalidator@medveris.local");
  await validator.api("POST", `/lab-results/${result.result.id}/finalize`, { expectedVersion: 1, note: "Journey B technical validation" }, 200);
  await validator.close();
  await clinician.api("POST", `/lab-results/${result.result.id}/release`, { releaseNote: "Journey B release" }, 200);

  await clinician.page.goto(`/diagnostics/orders/${order.order.id}`);
  await expect(clinician.page.getByRole("heading", { level: 1 })).toContainText(patient.familyName);
  await expect(clinician.page.getByText(/101/).first()).toBeVisible();
  await expect(clinician.page.getByText(/final/i).first()).toBeVisible();
  await clinician.close();
});

test("Journey C — radiology: order, study, structured report, radiologist sign-off, release, clinician view", async ({ browser }) => {
  const reception = await session(browser, "reception@medveris.local");
  const patient = await newPatient(reception, "Rad");
  await reception.close();
  const clinician = await session(browser, "clinician@medveris.local");
  const order = await clinician.api<{ order: { id: string } }>("POST", "/diagnostic-orders", {
    patientId: patient.patientId, encounterId: patient.encounterId, orderType: "imaging", priority: "urgent",
    clinicalNote: "Journey C synthetic chest imaging.", items: [{ name: "Chest X-ray" }],
  });

  // UI: the radiologist approves the chest X-ray template for the facility if it is not yet approved.
  const radiologist = await session(browser, "radiology@medveris.local");
  await radiologist.page.goto("/radiology");
  await radiologist.page.getByRole("tab", { name: "Templates" }).click();
  const chestRow = radiologist.page.getByRole("row", { name: /Chest X-ray/ });
  // count() does not wait: let the catalogue finish loading before deciding whether approval is needed.
  await expect(chestRow).toBeVisible();
  if (await chestRow.getByText("not approved").count()) {
    await chestRow.getByRole("button", { name: "Review and approve" }).click();
    await radiologist.page.getByLabel("Approval note").fill("Synthetic approval for browser journey testing only.");
    await radiologist.page.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(radiologist.page.getByText("Template approved for this facility.")).toBeVisible();
  }

  // UI: the radiographer registers the study, marks it acquired, starts and drafts the structured report.
  const radiographer = await session(browser, "radiographer@medveris.local");
  const rpage = radiographer.page;
  await rpage.goto("/radiology");
  const row = () => rpage.getByRole("row", { name: new RegExp(patient.familyName) });
  await row().getByRole("button", { name: "Register study" }).click();
  await row().getByLabel("Body site").fill("Chest");
  await row().getByRole("button", { name: "Register", exact: true }).click();
  await row().getByRole("button", { name: "Mark acquired" }).click();
  const templateValue = await row().getByLabel("Template").locator("option", { hasText: "Chest X-ray" }).first().getAttribute("value");
  await row().getByLabel("Template").selectOption(templateValue!);
  await row().getByRole("button", { name: "Start report" }).click();
  await expect(rpage).toHaveURL(/\/radiology\/reports\/[0-9a-f-]+$/);
  const reportUrl = rpage.url();
  await expect(rpage.getByText(/DICOMweb unavailable/)).toBeVisible();
  await rpage.getByLabel("Clinical indication (required)").fill("Journey C: synthetic cough.");
  await rpage.getByLabel("Technique and protocol (required)").fill("PA projection.");
  await rpage.getByLabel("Image quality (required)").selectOption("adequate");
  for (const label of ["Lungs and airways", "Pleura", "Heart and mediastinum", "Bones and soft tissues"]) {
    await rpage.getByLabel(`${label} (required)`).fill(`Journey C synthetic text for ${label.toLowerCase()}.`);
  }
  await rpage.getByLabel("Impression (required)").fill("Journey C synthetic impression.");
  await expect(rpage.getByText("All required sections are complete.")).toBeVisible();
  await expect(rpage.getByText(/^Saved /)).toBeVisible({ timeout: 20_000 });
  await expect(rpage.getByRole("button", { name: "Sign final report" })).toHaveCount(0);
  await radiographer.close();

  // UI: the radiologist reopens the persisted draft, signs it final and releases it.
  const page = radiologist.page;
  await page.goto(reportUrl);
  await expect(page.getByLabel("Impression (required)")).toHaveValue("Journey C synthetic impression.");
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Sign final report" }).click();
  await expect(page.getByRole("heading", { name: "Signed report actions" })).toBeVisible();
  page.once("dialog", (dialog) => void dialog.accept("Released to the requesting clinician (journey C)"));
  await page.getByRole("button", { name: "Release report" }).click();
  await expect(page.getByText(/^Released /)).toBeVisible();
  await radiologist.close();

  // UI: the requesting clinician sees the signed structured report on the order.
  await clinician.page.goto(`/diagnostics/orders/${order.order.id}`);
  await expect(clinician.page.getByText("Journey C synthetic impression.")).toBeVisible();
  await expect(clinician.page.getByText(/Images: unavailable/)).toBeVisible();
  await clinician.close();
});

test("Journey D — pharmacy: order, pharmacist review, dispense with stock update", async ({ browser }) => {
  const reception = await session(browser, "reception@medveris.local");
  const patient = await newPatient(reception, "Pharm");
  await reception.close();
  const pharmacist = await session(browser, "pharmacist@medveris.local");
  const clinician = await session(browser, "clinician@medveris.local");
  const lotNumber = `JRN-${Date.now()}`;
  const medicine = await pharmacist.api<{ medicine: { id: string } }>("POST", "/medicines", { name: `Journey medicine ${Date.now()}`, strength: "5 mg", form: "tablet", route: "oral" });
  const lot = await pharmacist.api<{ lot: { id: string } }>("POST", "/stock/lots", {
    medicineId: medicine.medicine.id, lotNumber, expiresOn: new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10), quantity: 50, location: "Pharmacy main",
  });
  const order = await clinician.api<{ order: { id: string } }>("POST", "/medication-orders", {
    patientId: patient.patientId, encounterId: patient.encounterId, medicineId: medicine.medicine.id, doseText: "5 mg", route: "oral", frequency: "once daily", durationDays: 5,
  });
  await clinician.close();
  await pharmacist.api("POST", "/dispenses", { orderId: order.order.id, lotId: lot.lot.id, quantity: 5 }, 409);
  await pharmacist.api("POST", `/medication-orders/${order.order.id}/review`, { decision: "approved", note: "Journey D synthetic review" }, 200);
  await pharmacist.api("POST", "/dispenses", { orderId: order.order.id, lotId: lot.lot.id, quantity: 5 });

  await openNavItem(pharmacist.page, "Pharmacy");
  await pharmacist.page.getByRole("tab", { name: "Stock", exact: true }).click();
  const lotRow = pharmacist.page.getByRole("row", { name: new RegExp(lotNumber) });
  await expect(lotRow).toBeVisible();
  await expect(lotRow).toContainText("45");
  await pharmacist.close();
});

test("Journey E — inpatient: admission, bed allocation, nursing care, discharge", async ({ browser }) => {
  const reception = await session(browser, "reception@medveris.local");
  const patient = await newPatient(reception, "Ward");
  await reception.close();
  const clinician = await session(browser, "clinician@medveris.local");
  const nurse = await session(browser, "nurse@medveris.local");
  const wards = await clinician.api<{ wards: Array<{ id: string }> }>("GET", "/wards");
  const bedLabel = `J-${Date.now()}`;
  const bed = await clinician.api<{ bed: { id: string } }>("POST", `/wards/${wards.wards[0]!.id}/beds`, { label: bedLabel });
  const admission = await clinician.api<{ admission: { id: string } }>("POST", "/admissions", {
    patientId: patient.patientId, encounterId: patient.encounterId, wardType: "general", reason: "Journey E synthetic observation",
  });
  await clinician.api("POST", `/admissions/${admission.admission.id}/bed`, { bedId: bed.bed.id, expectedVersion: 1, reason: "Initial allocation" }, 200);
  await nurse.api("POST", `/admissions/${admission.admission.id}/assessments`, { shift: "day", notes: "Journey E synthetic nursing assessment.", painScore: 2 });

  await nurse.page.goto(`/wards/admissions/${admission.admission.id}`);
  await expect(nurse.page.getByRole("heading", { level: 1 })).toContainText(patient.familyName);
  await expect(nurse.page.getByText(bedLabel).first()).toBeVisible();
  await expect(nurse.page.getByText("Journey E synthetic nursing assessment.")).toBeVisible();
  await nurse.close();

  await clinician.api("POST", `/admissions/${admission.admission.id}/transition`, { status: "discharged", expectedVersion: 2, summary: "Journey E synthetic discharge." }, 200);
  await clinician.page.goto(`/wards/admissions/${admission.admission.id}`);
  await expect(clinician.page.getByText(/discharged/i).first()).toBeVisible();
  await clinician.close();
});

test("Journey F — maternity: episode, labour observation, delivery and newborn", async ({ browser }) => {
  const reception = await session(browser, "reception@medveris.local");
  const patient = await newPatient(reception, "Mat");
  await reception.close();
  const nurse = await session(browser, "nurse@medveris.local");
  const episode = await nurse.api<{ episode: { id: string } }>("POST", "/maternity/episodes", { patientId: patient.patientId, gravidity: 1, parity: 0, riskLevel: "low", datingBasis: "ultrasound" });
  await nurse.api("POST", `/maternity/episodes/${episode.episode.id}/observations`, {
    templateType: "partograph", clinicalOccurredAt: new Date().toISOString(), maternal: { pulse: 80, systolic: 116, diastolic: 72, cervicalDilationCm: 5 }, fetal: { heartRate: 140, position: "cephalic" },
  });
  await nurse.api("POST", `/maternity/episodes/${episode.episode.id}/delivery`, { deliveredAt: new Date().toISOString(), mode: "spontaneous-vaginal", outcome: "live-birth", bloodLossMl: 200 });
  const babyName = `Baby${Date.now()}`;
  await nurse.api("POST", `/maternity/episodes/${episode.episode.id}/newborns`, { familyName: babyName, sex: "male", weightG: 3200, apgar1: 9, apgar5: 10 });

  await openNavItem(nurse.page, "Maternity");
  await expect(nurse.page.getByRole("heading", { name: "Maternity and labour" })).toBeVisible();
  await expect(nurse.page.getByRole("row", { name: new RegExp(patient.familyName) })).toBeVisible();
  await nurse.close();
});

test("Journey G — finance: invoice, manual payment, no provider-confirmed payment claimed", async ({ browser }) => {
  const reception = await session(browser, "reception@medveris.local");
  const patient = await newPatient(reception, "Fin");
  await reception.close();
  const finance = await session(browser, "finance@medveris.local");
  const invoice = await finance.api<{ invoice: { id: string } }>("POST", "/invoices", {
    patientId: patient.patientId, encounterId: patient.encounterId, items: [{ description: "Journey G consultation fee", quantity: 1, unitPrice: 15000 }],
  });
  await finance.api("POST", `/invoices/${invoice.invoice.id}/payments`, { invoiceId: invoice.invoice.id, amount: 15000, method: "cash", reference: "JRN-G-RECEIPT" });

  await finance.page.goto(`/finance/invoices/${invoice.invoice.id}`);
  await expect(finance.page.getByText("JRN-G-RECEIPT").first()).toBeVisible();
  await expect(finance.page.getByText(/paid/i).first()).toBeVisible();
  await expect(finance.page.getByText("Fully paid")).toBeVisible();
  // A manually recorded payment is shown as received, never as a confirmed mobile money payment.
  await expect(finance.page.getByRole("table", { name: "Payments" }).getByText(/mobile money/i)).toHaveCount(0);

  await finance.page.goto("/reports");
  await finance.page.getByLabel("Report").selectOption({ label: "Billing and payment reconciliation" });
  await finance.page.getByRole("button", { name: "Run report" }).click();
  await expect(finance.page.getByText("Provider-confirmed payments")).toBeVisible();
  await expect(finance.page.getByText(/unavailable/).first()).toBeVisible();
  await finance.close();
});

test("Journey H — ward nursing: NEWS2 observations, census, care plan and acknowledged SBAR handover", async ({ browser }) => {
  const reception = await session(browser, "reception@medveris.local");
  const patient = await newPatient(reception, "Nursing");
  await reception.close();
  const clinician = await session(browser, "clinician@medveris.local");
  const wards = await clinician.api<{ wards: Array<{ id: string }> }>("GET", "/wards");
  const bed = await clinician.api<{ bed: { id: string } }>("POST", `/wards/${wards.wards[0]!.id}/beds`, { label: `H-${Date.now()}` });
  const admission = await clinician.api<{ admission: { id: string } }>("POST", "/admissions", {
    patientId: patient.patientId, encounterId: patient.encounterId, wardType: "general", reason: "Journey H synthetic pneumonia",
  });
  const admissionId = admission.admission.id;
  await clinician.api("POST", `/admissions/${admissionId}/bed`, { bedId: bed.bed.id, expectedVersion: 1, reason: "Initial allocation" }, 200);
  await clinician.close();

  const wardManager = await session(browser, "wardmanager@medveris.local");
  const wardManagerId = (await wardManager.api<{ user: { id: string } }>("GET", "/me")).user.id;
  const nurse = await session(browser, "nurse@medveris.local");
  const scored = await nurse.api<{ score: { total: number; risk: string } }>("POST", `/admissions/${admissionId}/observations`, {
    respiratoryRate: 22, spo2: 95, onOxygen: true, bpSystolic: 105, bpDiastolic: 70, pulseBpm: 105, consciousness: "A", temperatureC: 38.5,
  });
  expect(scored.score).toMatchObject({ total: 8, risk: "high" });
  await nurse.api("POST", `/admissions/${admissionId}/care-plans`, {
    problem: "Hyperthermia / fever", goal: "Temperature returns to 36.1–38.0 °C.", interventions: "Temperature 4-hourly; antipyretics as prescribed", priority: "high",
  });
  await nurse.api("POST", `/admissions/${admissionId}/handoffs`, {
    toUserId: wardManagerId, shift: "day", situation: "Journey H febrile, NEWS2 8", recommendation: "Clinician review now; observations every 15 minutes",
  });

  await nurse.page.goto("/nursing");
  const row = nurse.page.getByRole("row").filter({ hasText: patient.familyName });
  await expect(row.getByText("NEWS2 8 · High")).toBeVisible();
  await row.getByRole("link").click();
  await nurse.page.getByRole("tab", { name: "Observations" }).click();
  await expect(nurse.page.getByText("NEWS2 8 · High").first()).toBeVisible();
  await nurse.page.getByRole("tab", { name: "Care plans" }).click();
  await expect(nurse.page.locator("strong", { hasText: "Hyperthermia / fever" })).toBeVisible();
  await nurse.close();

  await wardManager.page.goto(`/wards/admissions/${admissionId}`);
  await wardManager.page.getByRole("tab", { name: "Handover" }).click();
  await expect(wardManager.page.getByText("Journey H febrile, NEWS2 8")).toBeVisible();
  await wardManager.page.getByRole("button", { name: "Acknowledge" }).click();
  await expect(wardManager.page.getByText("Handover acknowledged.")).toBeVisible();
  await expect(wardManager.page.getByText("acknowledged", { exact: true })).toBeVisible();
  await wardManager.close();
});

test("Journey I — financial clearance: insurer authorization, payment plan, emergency exception", async ({ browser }) => {
  const reception = await session(browser, "reception@medveris.local");
  const patient = await newPatient(reception, "Clearance");
  await reception.api("POST", `/patients/${patient.patientId}/insurance-authorizations`, {
    payerName: "Journey I Insurer", memberNumber: "JI-001", currency: "UGX", scope: ["laboratory"],
  });
  await reception.close();

  const finance = await session(browser, "finance@medveris.local");
  const invoice = await finance.api<{ invoice: { id: string } }>("POST", "/invoices", {
    patientId: patient.patientId, encounterId: patient.encounterId, items: [{ description: "Journey I admission deposit", quantity: 1, unitPrice: 90000 }],
  });
  await finance.page.goto("/finance");
  await finance.page.getByRole("tab", { name: "Clearance" }).click();
  await finance.page.getByLabel("Search patient").fill(patient.familyName);
  const picker = finance.page.locator("select#patient-picker");
  await expect(picker.locator(`option[value="${patient.patientId}"]`)).toBeAttached();
  await picker.selectOption(patient.patientId);
  await expect(finance.page.getByText("Journey I Insurer")).toBeVisible();
  finance.page.once("dialog", (dialog) => void dialog.accept("50000"));
  await finance.page.getByRole("button", { name: "Authorize" }).click();
  await expect(finance.page.getByText("Insurer decision recorded.")).toBeVisible();
  await expect(finance.page.getByRole("table", { name: "Insurer authorizations" }).getByText("authorized")).toBeVisible();

  await finance.page.getByLabel("Invoice").selectOption(invoice.invoice.id);
  await finance.page.getByLabel("Deposit").fill("30000");
  await finance.page.getByLabel("Installments").fill("2");
  await finance.page.getByLabel("First due").fill(new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10));
  await finance.page.getByLabel("Reason", { exact: true }).first().fill("Journey I hardship plan");
  await finance.page.getByRole("button", { name: "Approve plan" }).click();
  await expect(finance.page.getByText("Payment plan approved.")).toBeVisible();
  await expect(finance.page.getByText("Journey I hardship plan")).toBeVisible();
  await finance.close();

  const clinician = await session(browser, "clinician@medveris.local");
  await clinician.page.goto(`/encounters/${patient.encounterId}`);
  await clinician.page.getByRole("button", { name: "Grant emergency exception" }).click();
  await clinician.page.getByLabel("Laboratory").check();
  await clinician.page.getByLabel("Clinical reason").fill("Journey I suspected sepsis, cultures now");
  await clinician.page.getByRole("button", { name: "Grant", exact: true }).click();
  await expect(clinician.page.getByText("Emergency exception granted.")).toBeVisible();
  await expect(clinician.page.getByText("emergency exception", { exact: true })).toBeVisible();
  await clinician.close();
});

test("Journey J — accommodation: ward tier, priced stay, discharge and billing by finance", async ({ browser }) => {
  const admin = await session(browser, "admin@medveris.local");
  await admin.api("POST", "/accommodation/tiers/defaults", {});
  const tiers = await admin.api<{ tiers: Array<{ id: string; code: string }> }>("GET", "/accommodation/tiers");
  const premiumId = tiers.tiers.find((tier) => tier.code === "PREMIUM")!.id;
  const wardName = `Journey J Premium ${Date.now()}`;
  await admin.page.goto("/wards");
  await admin.page.getByRole("tab", { name: "Configure wards" }).click();
  await admin.page.getByLabel("Ward name").fill(wardName);
  const tierSelect = admin.page.getByLabel("Accommodation tier", { exact: true });
  await tierSelect.selectOption(premiumId);
  await admin.page.getByRole("button", { name: "Create ward" }).click();
  await expect(admin.page.getByText("Ward created.")).toBeVisible();
  const wards = await admin.api<{ wards: Array<{ id: string; name: string; tierName: string | null }> }>("GET", "/wards");
  const ward = wards.wards.find((row) => row.name === wardName)!;
  expect(ward.tierName).toBe("Premium");
  await admin.close();

  const reception = await session(browser, "reception@medveris.local");
  const patient = await newPatient(reception, "Stay");
  await reception.close();
  const clinician = await session(browser, "clinician@medveris.local");
  const bed = await clinician.api<{ bed: { id: string } }>("POST", `/wards/${ward.id}/beds`, { label: `J-${Date.now()}` });
  const admission = await clinician.api<{ admission: { id: string } }>("POST", "/admissions", {
    patientId: patient.patientId, encounterId: patient.encounterId, wardType: "general", reason: "Journey J synthetic stay",
  });
  await clinician.api("POST", `/admissions/${admission.admission.id}/bed`, { bedId: bed.bed.id, expectedVersion: 1, reason: "Initial allocation" }, 200);
  await clinician.page.goto(`/wards/admissions/${admission.admission.id}`);
  await expect(clinician.page.getByRole("table", { name: "Accommodation periods" }).getByText("Premium", { exact: true })).toBeVisible();
  await expect(clinician.page.getByText("Running")).toBeVisible();
  await clinician.api("POST", `/admissions/${admission.admission.id}/transition`, { status: "discharged", expectedVersion: 2, summary: "Journey J synthetic discharge." }, 200);
  await clinician.page.reload();
  await expect(clinician.page.getByText("Awaiting billing by finance")).toBeVisible();
  await clinician.close();

  const finance = await session(browser, "finance@medveris.local");
  await finance.page.goto("/finance");
  await finance.page.getByRole("tab", { name: "Accommodation" }).click();
  const row = finance.page.getByRole("row").filter({ hasText: patient.familyName });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Bill" }).click();
  await expect(finance.page.getByText(/Accommodation billed/)).toBeVisible();
  await expect(finance.page.getByRole("row").filter({ hasText: patient.familyName })).toHaveCount(0);
  await finance.close();
});

test("Journey K — maternity care: register risks, ANC danger signs, partograph action line, postnatal contact", async ({ browser }) => {
  const reception = await session(browser, "reception@medveris.local");
  const patient = await newPatient(reception, "Antenatal");
  await reception.close();
  const midwife = await session(browser, "midwife@medveris.local");
  const lmp = new Date(Date.now() - 30 * 7 * 86_400_000).toISOString().slice(0, 10);
  const episode = await midwife.api<{ episode: { id: string } }>("POST", "/maternity/episodes", {
    patientId: patient.patientId, gravidity: 3, parity: 1, previousCaesareans: 1, lmpDate: lmp, rhesus: "negative",
  });
  const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  await midwife.api("POST", `/maternity/episodes/${episode.episode.id}/observations`, { templateType: "partograph", clinicalOccurredAt: at(9), maternal: { cervicalDilationCm: 4 }, fetal: { fetalHeartRate: 140 } });
  await midwife.api("POST", `/maternity/episodes/${episode.episode.id}/observations`, { templateType: "partograph", clinicalOccurredAt: at(1), maternal: { cervicalDilationCm: 5 }, fetal: { fetalHeartRate: 138 } });

  await openNavItem(midwife.page, "Maternity");
  await midwife.page.getByRole("row", { name: new RegExp(patient.familyName) }).getByRole("button", { name: "Open" }).click();
  await expect(midwife.page.getByText("Previous caesarean section")).toBeVisible();
  await expect(midwife.page.getByText("Rhesus negative")).toBeVisible();
  await expect(midwife.page.getByText("Action line crossed")).toBeVisible();

  await midwife.page.getByLabel("Systolic BP").first().fill("165");
  await midwife.page.getByLabel("Diastolic BP").first().fill("112");
  await midwife.page.getByRole("button", { name: "Record contact" }).click();
  await expect(midwife.page.getByText("Contact recorded with alerts.")).toBeVisible();
  await expect(midwife.page.getByText(/Severe hypertension/).first()).toBeVisible();

  await midwife.api("POST", `/maternity/episodes/${episode.episode.id}/delivery`, { deliveredAt: at(2), mode: "spontaneous-vaginal", outcome: "live-birth", bloodLossMl: 250 });
  const detail = await midwife.api<{ episode: { status: string; version: number } }>("GET", `/maternity/episodes/${episode.episode.id}`);
  if (detail.episode.status !== "delivered") {
    await midwife.api("PATCH", `/maternity/episodes/${episode.episode.id}`, { status: "delivered", expectedVersion: detail.episode.version }, 200);
  }
  // Reopen the episode so it shows the delivered state.
  await midwife.page.getByRole("button", { name: "Close", exact: true }).click();
  await midwife.page.getByRole("row", { name: new RegExp(patient.familyName) }).getByRole("button", { name: "Open" }).click();
  await midwife.page.getByLabel("Mother's systolic BP").fill("118");
  await midwife.page.getByLabel("Mother's diastolic BP").fill("76");
  await midwife.page.getByRole("button", { name: "Record contact" }).click();
  await expect(midwife.page.getByText("Postnatal contact recorded.")).toBeVisible();
  await expect(midwife.page.getByText("Within 24 hours: done")).toBeVisible();
  await midwife.close();
});

test("Journey L — consent: four-eyes document approval and a witnessed procedure consent", async ({ browser }) => {
  const admin = await session(browser, "admin@medveris.local");
  const code = `JL-${Date.now().toString().slice(-6)}`;
  const draft = await admin.api<{ document: { id: string } }>("POST", "/consent/documents", {
    code, categoryCode: "procedure", title: "Journey L procedure consent", sections: [{ key: "procedure", heading: "The procedure", text: "A synthetic procedure explained before the decision." }],
  });
  await admin.api("POST", `/consent/documents/${draft.document.id}/actions`, { action: "submit" }, 200);
  await admin.close();

  const director = await session(browser, "md@medveris.local");
  await director.page.goto("/clinical-consent");
  // The medical director is a newer seeded account: clear its first legal acceptance here.
  await acceptLegalIfNeeded(director.page);
  await director.page.getByRole("tab", { name: "Documents" }).click();
  const documentRow = director.page.getByRole("row").filter({ hasText: code });
  await documentRow.getByRole("button", { name: "Approve" }).click();
  await expect(director.page.getByText("Document approved.")).toBeVisible();
  await expect(documentRow.getByText("published")).toBeVisible();
  await director.close();

  const reception = await session(browser, "reception@medveris.local");
  const patient = await newPatient(reception, "Consent");
  await reception.close();
  const clinician = await session(browser, "clinician@medveris.local");
  await clinician.page.goto("/clinical-consent");
  await clinician.page.getByLabel("Search patient").fill(patient.familyName);
  const picker = clinician.page.locator("select#patient-picker");
  await expect(picker.locator(`option[value="${patient.patientId}"]`)).toBeAttached();
  await picker.selectOption(patient.patientId);
  await clinician.page.getByLabel("Procedure code").fill("MED-LP");
  await clinician.page.getByRole("button", { name: "Present", exact: true }).click();
  await expect(clinician.page.getByText("Consent presented.", { exact: false })).toBeVisible();
  await clinician.page.getByRole("button", { name: "Record decision" }).click();
  await clinician.page.getByLabel("How", { exact: true }).selectOption("verbal");
  await clinician.page.getByLabel("Witness", { exact: true }).fill("Sr. Journey Witness");
  await clinician.page.getByLabel("Risks explained").fill("Headache, bleeding, infection");
  await clinician.page.getByLabel("Alternatives explained (including doing nothing)").fill("Imaging only, or no procedure");
  await clinician.page.getByLabel("I explained the information and answered the questions.").check();
  await clinician.page.getByRole("button", { name: "Save decision" }).click();
  await expect(clinician.page.getByRole("table", { name: "Consent records" }).getByText("active")).toBeVisible();
  const check = await clinician.api<{ satisfied: boolean }>("GET", `/patients/${patient.patientId}/consent-check?trigger=procedure&procedureCode=MED-LP`);
  expect(check.satisfied).toBe(true);
  await clinician.close();
});

test("Journey M — procedures: request, central checks, documentation against the procedure form, review", async ({ browser }) => {
  const admin = await session(browser, "admin@medveris.local");
  await admin.api("POST", "/procedures/catalog/standard", {});
  await admin.close();
  const reception = await session(browser, "reception@medveris.local");
  const patient = await newPatient(reception, "Procedure");
  await reception.close();

  const clinician = await session(browser, "clinician@medveris.local");
  await clinician.page.goto("/procedures");
  await clinician.page.getByLabel("Search patient").fill(patient.familyName);
  const picker = clinician.page.locator("select#patient-picker");
  await expect(picker.locator(`option[value="${patient.patientId}"]`)).toBeAttached();
  await picker.selectOption(patient.patientId);
  await clinician.page.getByLabel("Procedure", { exact: true }).selectOption("CLN-ASM");
  await clinician.page.getByLabel("Indication").fill("Journey M abdominal pain");
  await clinician.page.getByRole("button", { name: "Request" }).click();
  await expect(clinician.page.getByText("Procedure requested.")).toBeVisible();
  await clinician.page.getByRole("row").filter({ hasText: "Journey M abdominal pain" }).getByRole("button", { name: "Open" }).click();
  await clinician.page.getByRole("button", { name: "Start" }).click();
  await expect(clinician.page.getByText("Procedure in progress.")).toBeVisible();
  for (const label of ["Patient identity confirmed with two identifiers", "Allergies checked", "Procedure explained and the patient agrees"]) {
    await clinician.page.getByLabel(label).check();
  }
  await clinician.page.getByLabel("Presenting complaint *").fill("Right lower quadrant pain");
  await clinician.page.getByLabel("Examination findings *").fill("Guarding, rebound tenderness");
  await clinician.page.getByLabel("Impression *").fill("Suspected appendicitis");
  await clinician.page.getByLabel("Outcome *").selectOption("Completed as planned");
  await clinician.page.getByLabel("Complications *").selectOption("None");
  await clinician.page.getByRole("button", { name: "Complete procedure" }).click();
  await expect(clinician.page.getByText("Procedure completed.")).toBeVisible();
  await expect(clinician.page.getByText(/Impression: Suspected appendicitis/)).toBeVisible();
  const list = await clinician.api<{ procedures: Array<{ id: string; status: string; indication: string }> }>("GET", `/patients/${patient.patientId}/procedures`);
  const done = list.procedures.find((row) => row.indication === "Journey M abdominal pain")!;
  expect(done.status).toBe("completed");
  await clinician.close();

  const director = await session(browser, "md@medveris.local");
  await director.api("POST", `/procedures/${done.id}/review`, { reason: "Assessment appropriate and well documented" }, 200);
  await director.close();
});

test("Journey N — video consultation: consent, clinician joins, patient joins the same room in the window", async ({ browser }) => {
  // Never reach the public Jitsi server from a test: answer its pages locally.
  const stubJitsi = async (page: Page) => page.context().route("https://meet.jit.si/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>Video room</title>" }));

  const patientContext = await browser.newContext({ baseURL: process.env.E2E_BASE_URL ?? "http://127.0.0.1:5174" });
  const patientPage = await patientContext.newPage();
  await patientPage.goto("/login");
  await patientPage.getByLabel("Email").fill("patient@medveris.local");
  await patientPage.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await patientPage.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(patientPage).toHaveURL(/\/portal$/);
  await acceptLegalIfNeeded(patientPage);
  const me = await (await patientPage.request.get("/api/v1/me/patient")).json() as { patient: { id: string } };

  const clinician = await session(browser, "clinician@medveris.local");
  await stubJitsi(clinician.page);
  const clinicianMe = await clinician.api<{ user: { id: string } }>("GET", "/me");
  const created = await clinician.api<{ session: { id: string } }>("POST", "/telehealth/sessions", {
    patientId: me.patient.id, clinicianUserId: clinicianMe.user.id, scheduledAt: new Date(Date.now() + 5 * 60_000).toISOString(),
  });
  await clinician.page.goto("/telehealth");
  await expect(clinician.page.getByRole("heading", { name: "Video consultations" })).toBeVisible();
  const card = clinician.page.locator(".mv-note").filter({ has: clinician.page.locator(`#consent-${created.session.id}`) }).first();
  await expect(card.getByText("Record the patient's consent to open the video room.")).toBeVisible();
  await card.getByRole("button", { name: "Record consent" }).click();
  await expect(clinician.page.getByText("Consent recorded.")).toBeVisible();
  const joinCard = clinician.page.locator(".mv-note").filter({ has: clinician.page.locator(`#outcome-${created.session.id}`) }).first();
  const [clinicianRoom] = await Promise.all([clinician.page.context().waitForEvent("page"), joinCard.getByRole("button", { name: "Join video" }).click()]);
  await clinicianRoom.waitForURL(/^https:\/\/meet\.jit\.si\/MedverisConsult[0-9a-f]{32}/);
  const roomUrl = clinicianRoom.url().split("#")[0];

  await stubJitsi(patientPage);
  await patientPage.reload();
  const video = patientPage.getByRole("listitem").filter({ has: patientPage.getByRole("button", { name: "Join video consultation" }) }).first();
  const [patientRoom] = await Promise.all([patientContext.waitForEvent("page"), video.getByRole("button", { name: "Join video consultation" }).click()]);
  await patientRoom.waitForURL(/^https:\/\/meet\.jit\.si\//);
  expect(patientRoom.url().split("#")[0]).toBe(roomUrl);

  await clinician.api("POST", `/telehealth/sessions/${created.session.id}/complete`, { connectionStatus: "completed", notes: "Journey N video review" }, 200);
  await clinician.close();
  await patientContext.close();
});

test("Journey O — clinical safety: structured triage suggests priority, and an allergy stops prescribing until a reason is given", async ({ browser }) => {
  const reception = await session(browser, "reception@medveris.local");
  const patient = await newPatient(reception, "Safety");
  await reception.close();

  const clinician = await session(browser, "clinician@medveris.local");
  await clinician.page.goto(`/encounters/${patient.encounterId}`);
  await clinician.page.getByLabel("Presenting complaint").fill("Journey O fever and breathlessness");
  await clinician.page.getByLabel("Urgency").selectOption("routine");
  const vitals: Array<[string, string]> = [["SpO₂ (%)", "86"], ["Pulse (per min)", "125"], ["Temperature (°C)", "38.5"], ["Weight (kg)", "70"], ["Height (cm)", "175"]];
  for (const [label, value] of vitals) await clinician.page.getByLabel(label).fill(value);
  await expect(clinician.page.getByText("BMI 22.9")).toBeVisible();
  await expect(clinician.page.getByText(/Suggested priority: /)).toBeVisible();
  await expect(clinician.page.getByText("The chosen urgency is lower than the danger signs suggest.")).toBeVisible();
  await clinician.page.getByLabel("Urgency").selectOption("emergency");
  await expect(clinician.page.getByText("The chosen urgency is lower than the danger signs suggest.")).toHaveCount(0);
  await clinician.page.getByRole("button", { name: "Save triage" }).click();
  await expect.poll(async () => (await clinician.api<{ encounter: { state: string } }>("GET", `/encounters/${patient.encounterId}`)).encounter.state).toBe("triaged");

  // Record the penicillin allergy (the coded substance picker is covered by component tests).
  await clinician.api("POST", `/encounters/${patient.encounterId}/triage`, {
    complaint: "Journey O allergy history", urgency: "emergency", allergyState: "recorded",
    allergy: { substance: { system: "http://snomed.info/sct", version: "http://snomed.info/sct/version/20240131-medveris-synthetic", code: "372687004", display: "Amoxicillin" }, note: "Rash as a child" },
  }, 200);
  const pharmacist = await session(browser, "pharmacist@medveris.local");
  const medicineName = `Ampicillin JO${Date.now().toString().slice(-6)}`;
  const medicine = await pharmacist.api<{ medicine: { id: string } }>("POST", "/medicines", { name: medicineName, strength: "250 mg", form: "capsule", route: "oral" });
  await pharmacist.close();

  await clinician.page.goto("/pharmacy");
  await clinician.page.getByRole("button", { name: "New prescription" }).click();
  await clinician.page.getByLabel("Search patient").fill(patient.familyName);
  const picker = clinician.page.locator("select#patient-picker");
  await expect(picker.locator(`option[value="${patient.patientId}"]`)).toBeAttached();
  await picker.selectOption(patient.patientId);
  const encounterPicker = clinician.page.locator("select#encounter-picker");
  await expect(encounterPicker.locator(`option[value="${patient.encounterId}"]`)).toBeAttached();
  await encounterPicker.selectOption(patient.encounterId);
  await clinician.page.getByLabel("Medicine").selectOption(medicine.medicine.id);
  await clinician.page.locator("#dose-text").fill("500 mg");
  await clinician.page.locator("#dose-frequency").fill("four times daily");
  await clinician.page.getByRole("button", { name: "Submit order" }).click();
  await expect(clinician.page.getByRole("group", { name: "Allergy conflict" })).toBeVisible();
  await expect(clinician.page.getByText(/amoxicillin/i).first()).toBeVisible();
  const prescribe = clinician.page.getByRole("button", { name: "Prescribe despite allergy" });
  await expect(prescribe).toBeDisabled();
  await clinician.page.getByLabel("Reason to prescribe despite the allergy").fill("Childhood rash only; no alternative available");
  await prescribe.click();
  await expect.poll(async () => {
    const orders = await clinician.api<{ orders: Array<{ medicineName?: string; allergyOverrideReason?: string | null; patientId: string }> }>("GET", "/medication-orders");
    return orders.orders.some((row) => row.patientId === patient.patientId);
  }).toBe(true);
  await clinician.close();
});

test("Journey P — appointment: book, check in at reception, wait on the clinician worklist, visit completes the appointment", async ({ browser }) => {
  const reception = await session(browser, "reception@medveris.local");
  const patient = await newPatient(reception, "Booked");
  const reason = `Journey P booked review ${Date.now().toString().slice(-6)}`;
  await reception.page.goto("/appointments");
  await reception.page.getByRole("button", { name: "New appointment" }).click();
  await reception.page.getByLabel("Search patient").fill(patient.familyName);
  const picker = reception.page.locator("select#patient-picker");
  await expect(picker.locator(`option[value="${patient.patientId}"]`)).toBeAttached();
  await picker.selectOption(patient.patientId);
  await reception.page.getByLabel("Reason").fill(reason);
  await reception.page.getByRole("button", { name: "Schedule appointment" }).click();
  await expect(reception.page.getByText("Appointment scheduled.")).toBeVisible();
  const row = reception.page.getByRole("row").filter({ hasText: reason });
  await expect(row.getByText("scheduled", { exact: true })).toBeVisible();
  await row.getByRole("button", { name: "Check in" }).click();
  await expect(reception.page.getByText(/checked in and waiting for the clinician/)).toBeVisible();
  await expect(row.getByText("arrived", { exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: "Check in" })).toHaveCount(0);
  await reception.close();

  const clinician = await session(browser, "clinician@medveris.local");
  await openNavItem(clinician.page, "Clinical worklist");
  const waiting = clinician.page.getByRole("row").filter({ hasText: reason });
  await expect(waiting).toBeVisible();
  const worklist = await clinician.api<{ encounters: Array<{ id: string; reason: string; version: number }> }>("GET", "/encounters/worklist");
  const visit = worklist.encounters.find((entry) => entry.reason === reason)!;
  await clinician.api("POST", `/encounters/${visit.id}/transitions`, { state: "in-progress", expectedVersion: visit.version }, 200);
  await clinician.api("POST", `/encounters/${visit.id}/transitions`, { state: "completed", expectedVersion: visit.version + 1 }, 200);
  await clinician.close();

  const desk = await session(browser, "reception@medveris.local");
  const list = await desk.api<{ appointments: Array<{ reason: string; status: string }> }>("GET", "/appointments?scope=all&status=all");
  expect(list.appointments.find((entry) => entry.reason === reason)?.status).toBe("completed");
  await desk.close();
});

test("Journey Q — offline: prepare the device, register a walk-in with no connection, upload it once on reconnect", async ({ browser }) => {
  const reception = await session(browser, "reception@medveris.local");
  const familyName = `Offline${Date.now().toString().slice(-8)}`;
  await reception.page.goto("/offline");
  await expect(reception.page.getByText(/^Device dev_/)).toBeVisible();
  await reception.page.getByLabel("Offline PIN (4–8 digits)").fill("2468");
  await reception.page.getByLabel("Confirm offline PIN").fill("2468");
  await reception.page.getByRole("button", { name: "Prepare this device" }).click();
  await expect(reception.page.getByText(/ready for offline work until/)).toBeVisible();

  // Idle past the facility limit: the screen locks (also across a reload) until the offline PIN is entered.
  await reception.page.evaluate(() => localStorage.setItem("medveris-offline-last-activity", String(Date.now() - 60 * 60_000)));
  await reception.page.reload();
  const lock = reception.page.getByRole("dialog", { name: "Locked after inactivity" });
  await expect(lock).toBeVisible();
  await lock.getByLabel("Offline PIN").fill("1357");
  await lock.getByRole("button", { name: "Unlock" }).click();
  await expect(lock.getByText(/Wrong PIN/)).toBeVisible();
  await lock.getByLabel("Offline PIN").fill("2468");
  await lock.getByRole("button", { name: "Unlock" }).click();
  await expect(lock).toBeHidden();

  await reception.page.context().setOffline(true);
  await expect(reception.page.getByText("Offline", { exact: true })).toBeVisible();
  await reception.page.getByLabel("Given name").fill("Queued");
  await reception.page.getByLabel("Family name").fill(familyName);
  await reception.page.getByLabel("Date of birth").fill("1994-04-04");
  await reception.page.getByLabel("Reason for visit").fill("Offline walk-in fever");
  await reception.page.getByRole("button", { name: "Queue registration" }).click();
  await expect(reception.page.getByText(/is queued and will be registered/)).toBeVisible();
  const queued = reception.page.getByRole("row").filter({ hasText: `Register Queued ${familyName}` });
  await expect(queued.getByText("pending", { exact: true })).toBeVisible();

  // Reconnecting uploads the queue: the registration first, then the visit that refers to it.
  await reception.page.context().setOffline(false);
  await expect(queued.getByText("synced", { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(reception.page.getByRole("row").filter({ hasText: `Walk-in visit for Queued ${familyName}` }).getByText("synced", { exact: true })).toBeVisible({ timeout: 20_000 });
  const found = await reception.api<{ patients: Array<{ familyName: string }> }>("GET", `/patients/search?q=${familyName}`);
  expect(found.patients.filter((row) => row.familyName === familyName)).toHaveLength(1);
  const log = await reception.api<{ operations: Array<{ opType: string; status: string }> }>("GET", "/offline/sync-log");
  expect(log.operations.filter((row) => row.status === "applied").map((row) => row.opType)).toEqual(expect.arrayContaining(["patient.register", "encounter.walkin"]));
  await reception.close();
});
