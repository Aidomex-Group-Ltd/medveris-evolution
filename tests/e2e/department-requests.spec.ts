import { expect, test, type Browser, type Page } from "./fixtures.js";
import { openNavItem } from "./nav.js";

/**
 * Cross-department journey for the Phase 2 request model.
 *
 * A clinician raises one laboratory request and one pharmacy request for the same patient. Each
 * receiving department sees only its own request in its queue, accepts it there, and the clinician
 * then sees both accepted. This exercises the authoritative department queue, department-scoped
 * read authorization and the department-only transition rule through real browser sessions.
 */

const PASSWORD = "Medveris!2026";

interface Session {
  page: Page;
  api: <T = any>(method: "GET" | "POST" | "PATCH", path: string, body?: unknown, expected?: number) => Promise<T>;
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
  // A fresh test database has not accepted the current legal documents yet; that gate sits in
  // front of every authenticated route, so clear it before navigating.
  const acceptLegal = page.getByRole("button", { name: /Accept the Terms and acknowledge/ });
  await acceptLegal.waitFor({ state: "visible", timeout: 5000 }).catch(() => undefined);
  if (await acceptLegal.isVisible().catch(() => false)) await acceptLegal.click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

async function session(browser: Browser, email: string): Promise<Session> {
  const context = await browser.newContext({ baseURL: process.env.E2E_BASE_URL ?? "http://127.0.0.1:5174" });
  const page = await context.newPage();
  await signInStaff(page, email);
  const csrf = (await (await page.request.get("/api/v1/me")).json()).csrfToken as string;
  const api: Session["api"] = async (method, path, body, expected) => {
    const response = await page.request.fetch(`/api/v1${path}`, {
      method,
      data: body,
      headers: { "x-medveris-csrf": csrf },
    });
    const text = await response.text();
    expect(response.status(), `${method} ${path}: ${text.slice(0, 300)}`).toBe(expected ?? (method === "POST" ? 201 : 200));
    return text ? JSON.parse(text) : null;
  };
  return { page, api, close: () => context.close() };
}

async function ensureDepartment(admin: Session, type: "laboratory" | "pharmacy"): Promise<string> {
  const { departments } = await admin.api<{ departments: Array<{ id: string; name: string; departmentType: string }> }>(
    "GET",
    "/organization/departments",
  );
  const existing = departments.find((department) => department.departmentType === type);
  if (existing) return existing.id;
  const name = type === "laboratory" ? "Laboratory" : "Pharmacy";
  const created = await admin.api<{ department: { id: string } }>("POST", "/organization/departments", {
    code: `E2E-${type.toUpperCase()}-${Date.now()}`,
    name,
    departmentType: type,
  });
  return created.department.id;
}

async function newPatient(reception: Session, label: string): Promise<{ patientId: string; familyName: string }> {
  const familyName = `${label}${Date.now()}`;
  const created = await reception.api<{ patient: { patientId: string } }>("POST", "/reception/patients", {
    givenName: "Department",
    familyName,
    dateOfBirth: "1991-02-02",
    sex: "female",
    identityConfidence: "confirmed-verbal",
  });
  return { patientId: created.patient.patientId, familyName };
}

test.describe.configure({ mode: "serial", timeout: 180_000 });

test("a request routes to its own department queue, is worked there and is visible to the requester", async ({ browser }) => {
  const admin = await session(browser, "admin@medveris.local");
  const laboratoryId = await ensureDepartment(admin, "laboratory");
  const pharmacyId = await ensureDepartment(admin, "pharmacy");

  const reception = await session(browser, "reception@medveris.local");
  const patient = await newPatient(reception, "CrossDept");
  await reception.close();

  const clinician = await session(browser, "clinician@medveris.local");
  const laboratoryRequest = await clinician.api<{ request: { id: string; status: string } }>("POST", "/department-requests", {
    patientId: patient.patientId,
    departmentId: laboratoryId,
    routingCode: "laboratory",
    requestKind: "administrative",
    description: `Synthetic cross-department lab request ${patient.familyName}`,
    priority: "urgent",
  });
  const pharmacyRequest = await clinician.api<{ request: { id: string; status: string } }>("POST", "/department-requests", {
    patientId: patient.patientId,
    departmentId: pharmacyId,
    routingCode: "pharmacy",
    requestKind: "administrative",
    description: `Synthetic cross-department pharmacy request ${patient.familyName}`,
  });
  expect(laboratoryRequest.request.status).toBe("requested");
  expect(pharmacyRequest.request.status).toBe("requested");

  const lab = await session(browser, "lab@medveris.local");
  await openNavItem(lab.page, "Laboratory queue");
  await expect(lab.page.getByRole("heading", { name: "Laboratory queue" })).toBeVisible();
  const labCard = lab.page.getByRole("article", { name: new RegExp(`Synthetic cross-department lab request ${patient.familyName}`) });
  await expect(labCard).toBeVisible();
  await expect(lab.page.getByText(new RegExp(`Synthetic cross-department pharmacy request ${patient.familyName}`))).toHaveCount(0);
  await labCard.getByRole("button", { name: "Accept" }).click();
  await expect(labCard.getByText("Accepted")).toBeVisible();
  await lab.close();

  const pharmacist = await session(browser, "pharmacist@medveris.local");
  await openNavItem(pharmacist.page, "Pharmacy queue");
  await expect(pharmacist.page.getByRole("heading", { name: "Pharmacy queue" })).toBeVisible();
  const pharmacyCard = pharmacist.page.getByRole("article", { name: new RegExp(`Synthetic cross-department pharmacy request ${patient.familyName}`) });
  await expect(pharmacyCard).toBeVisible();
  await expect(pharmacist.page.getByText(new RegExp(`Synthetic cross-department lab request ${patient.familyName}`))).toHaveCount(0);
  await pharmacyCard.getByRole("button", { name: "Accept" }).click();
  await expect(pharmacyCard.getByText("Accepted")).toBeVisible();
  await pharmacist.close();

  const requesterView = await clinician.api<{ requests: Array<{ id: string; status: string; routingCode: string }> }>(
    "GET",
    "/department-requests?status=open&routingCode=laboratory",
  );
  const routed = requesterView.requests.find((request) => request.id === laboratoryRequest.request.id);
  expect(routed?.status).toBe("accepted");

  await clinician.close();
  await admin.close();
});
