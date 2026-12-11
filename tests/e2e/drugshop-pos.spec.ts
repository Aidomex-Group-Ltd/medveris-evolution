import { mkdir } from "node:fs/promises";
import { type Browser, type Page, expect, test } from "./fixtures.js";
import { finishStaffSignIn } from "./gates.js";
import { uniqueFacilityName } from "./names.js";
import { totpCode } from "../../packages/auth/src/index.js";

/**
 * Drugshop POS journey on a newly registered synthetic Drugshop: counter, price list, products,
 * quantities, totals, cash payment, completion, receipt and history, then the same checkout on a
 * tablet and a phone. Screenshots go to docs/drugshop-pos/screenshots for the review.
 */

const SHOTS = "docs/drugshop-pos/screenshots";
const STAFF_PASSWORD = "Medveris!2026";

type Api = <T = any>(method: "GET" | "POST" | "PATCH" | "PUT", path: string, body?: unknown, expected?: number) => Promise<T>;

async function apiFor(page: Page): Promise<Api> {
  const csrf = (await (await page.request.get("/api/v1/me")).json()).csrfToken as string;
  return async (method, path, body, expected) => {
    const response = await page.request.fetch(`/api/v1${path}`, { method, data: body, headers: { "x-medveris-csrf": csrf } });
    const text = await response.text();
    expect(response.status(), `${method} ${path}: ${text.slice(0, 300)}`).toBe(expected ?? (method === "POST" ? 201 : 200));
    return text ? JSON.parse(text) : null;
  };
}

async function registerDrugshop(page: Page, facilityName: string): Promise<void> {
  const password = "Synthetic-Drugshop-POS-2026!";
  await page.goto("/register?type=facility");
  await page.locator("#ws-path").selectOption("independent");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.locator("#ws-unit-type").selectOption("drug-shop");
  await page.locator("#ws-unit-name").fill(facilityName);
  await page.locator("#ws-unit-city").fill("Kampala");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.locator("#ws-given").fill("Synthetic");
  await page.locator("#ws-family").fill("ShopOwner");
  await page.locator("#ws-email").fill(`drugshop.pos.${Date.now()}@example.test`);
  await page.locator("#ws-password").fill(password);
  await page.locator("#ws-confirm").fill(password);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Create workspace", exact: true }).click();
  // Creating a workspace provisions roles, numbering and settings: allow for a slow shared test machine.
  await expect(page).toHaveURL(/\/mfa-setup(?:\?welcome=1)?$/, { timeout: 60_000 });
  await page.getByRole("button", { name: "Set up authenticator" }).click();
  const secret = (await page.getByLabel("Setup key").inputValue()).replace(/\s/g, "");
  await page.getByLabel("Verification code").fill(await totpCode(secret));
  await page.getByRole("button", { name: "Verify and turn on" }).click();
  await page.getByRole("button", { name: /I have saved my codes/ }).click();
  await expect(page).not.toHaveURL(/mfa-setup/);
}

async function staffPage(browser: Browser, email: string): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({ baseURL: process.env.E2E_BASE_URL ?? "http://127.0.0.1:5174" });
  const page = await context.newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(STAFF_PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Use local development code" }).click();
  await expect(page.getByLabel("Verification code")).toHaveValue(/^\d{6}$/);
  await page.getByRole("button", { name: "Verify and continue" }).click();
  await finishStaffSignIn(page);
  return { page, close: () => context.close() };
}

function daysFromNow(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

async function noHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test.describe.configure({ mode: "serial", timeout: 300_000 });

test("a drug shop sells from its price list, takes cash, issues a receipt and keeps stock in step", async ({ browser }) => {
  await mkdir(SHOTS, { recursive: true });
  const stamp = Date.now();
  const facilityName = uniqueFacilityName("Synthetic POS Drugshop");
  const context = await browser.newContext({ baseURL: process.env.E2E_BASE_URL ?? "http://127.0.0.1:5174", viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();
  await registerDrugshop(page, facilityName);
  const api = await apiFor(page);

  // A recorded licence, verified by the platform reviewer: a Drugshop sells medicines only with one.
  await api("POST", "/workspace/registrations", { kind: "nda-drug-shop", identifier: `NDA-E2E-${stamp}`, issuer: "National Drug Authority", validUntil: daysFromNow(365) });
  const workspace = await api<{ registrations: Array<{ id: string; kind: string }> }>("GET", "/workspace");
  const licence = workspace.registrations.find((entry) => entry.kind === "nda-drug-shop")!;
  const reviewer = await staffPage(browser, "reviewer@medveris.local");
  await (await apiFor(reviewer.page))("POST", `/facility-licences/${licence.id}/decision`, { decision: "verified", notes: "Synthetic E2E licence check" }, 200);
  await reviewer.close();

  const location = await api<{ location: { id: string } }>("POST", "/inventory/locations", { code: `FC-${stamp}`, name: "Front counter", locationType: "department-store" });
  const locationId = location.location.id;
  const product = async (name: string, code: string, price: number) => (await api<{ item: { id: string } }>("POST", "/inventory/items", {
    itemCode: `${code}-${stamp}`, name, category: "Analgesics", classification: "consumable", baseUnit: "tablet", criticality: "standard",
    lotTracked: true, expiryTracked: true, unitCost: 100, currency: "UGX", sellingPrice: price, taxRate: 0, dispensingScope: "otc",
    catalogueCode: `${code}-${stamp}`, barcode: `69${stamp}${code}`,
    units: [{ unit: "tablet", conversionFactor: 1, isBase: true, purchasingUnit: true, issuingUnit: true }],
  })).item.id;
  const paraName = `Paracetamol 500 mg ${stamp}`;
  const orsName = `ORS sachet ${stamp}`;
  const paraId = await product(paraName, "PARA", 500);
  const orsId = await product(orsName, "ORSX", 1200);
  for (const [itemId, lot, expires, quantity] of [[paraId, `PARA-SOON-${stamp}`, daysFromNow(45), 6], [paraId, `PARA-LATE-${stamp}`, daysFromNow(400), 40], [orsId, `ORS-${stamp}`, daysFromNow(300), 30]] as const) {
    await api("POST", "/inventory/receipts", { locationId, itemId, lotNumber: lot, expiresOn: expires, supplier: "Synthetic wholesaler", receiptReference: `GRN-${lot}`, quantity, unit: "tablet", reason: "Synthetic Drugshop POS E2E stock" });
  }
  const list = await api<{ list: { id: string } }>("POST", "/global-catalogue/lists", {
    code: `RETAIL-${stamp}`, name: "Counter retail", effectiveFrom: daysFromNow(0),
    items: [
      { masterPriceCode: `PARA-${stamp}`, name: "Paracetamol", category: "Pharmacy", price: 600, currency: "UGX" },
      { masterPriceCode: `ORSX-${stamp}`, name: "ORS", category: "Pharmacy", price: 1500, currency: "UGX" },
    ],
  });
  for (const action of ["validate", "submit", "approve", "publish"]) await api("POST", `/global-catalogue/lists/${list.list.id}/transition`, { action }, 200);

  // The checkout itself, in the browser.
  await page.goto("/pharmacy-pos");
  await expect(page.getByRole("heading", { name: "Drugshop Point of Sale" })).toBeVisible();
  await page.getByLabel("Counter", { exact: true }).selectOption({ label: "Front counter" });
  await page.getByLabel("Price list").selectOption({ label: "Counter retail" });
  const search = page.getByLabel("Find product");
  await search.fill(paraName);
  await page.getByRole("option", { name: new RegExp(paraName) }).click();
  await search.fill(`69${stamp}ORSX`);
  await search.press("Enter");
  await expect(page.getByLabel(`Quantity of ${orsName}`)).toHaveValue("1");
  await page.getByLabel(`Quantity of ${paraName}`).fill("8");
  await expect(page.getByText("Next batch").first()).toBeVisible();
  // 8 x 600 + 1 x 1500 = 6,300 from the chosen list, not the shop's own prices.
  await expect(page.locator(".mv-pos__total dd")).toHaveText(/6,300/);
  const complete = page.getByRole("button", { name: "Complete Sale & Issue Receipt" });
  await expect(complete).toBeDisabled();
  await expect(page.getByText("Enter the cash received")).toBeVisible();
  await page.getByLabel("Cash received").fill("10000");
  await expect(page.locator(".mv-pos__change")).toHaveText(/3,700/);
  await page.screenshot({ path: `${SHOTS}/01-checkout-desktop.png`, fullPage: true });
  await complete.click();

  const receipt = page.getByRole("dialog");
  await expect(receipt.getByText(/^Receipt SALE-/)).toBeVisible();
  await expect(receipt.getByText(facilityName)).toBeVisible();
  await expect(receipt.getByText(`Licence NDA-E2E-${stamp}`)).toBeVisible();
  await expect(receipt.getByText("Amount received")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/02-receipt.png` });
  const saleNumber = ((await receipt.getByText(/^Receipt SALE-/).textContent()) ?? "").replace("Receipt ", "").trim();
  const download = page.waitForEvent("download");
  await receipt.getByRole("button", { name: "Download" }).click();
  expect((await download).suggestedFilename()).toBe(`receipt-${saleNumber}.html`);
  await receipt.getByRole("button", { name: "New sale" }).click();

  // Records: list price snapshot, FEFO across both paracetamol lots, cash and change, stock deducted once.
  const sales = await api<{ sales: Array<{ id: string; saleNumber: string }> }>("GET", `/pharmacy/sales?q=${saleNumber}`);
  const detail = await api<{ sale: any }>("GET", `/pharmacy/sales/${sales.sales[0]!.id}`);
  expect(Number(detail.sale.total)).toBe(6300);
  expect(Number(detail.sale.amountTendered)).toBe(10000);
  expect(Number(detail.sale.changeGiven)).toBe(3700);
  const paraLine = detail.sale.lines.find((line: any) => line.itemId === paraId);
  expect(paraLine).toMatchObject({ priceSource: "list", unitPrice: 600 });
  expect(paraLine.allocations.map((allocation: any) => [allocation.lotNumber, allocation.quantity])).toEqual([[`PARA-SOON-${stamp}`, 6], [`PARA-LATE-${stamp}`, 2]]);
  const catalog = await api<{ items: Array<{ id: string; availableQuantity: number }> }>("GET", `/pharmacy/pos/catalog?locationId=${locationId}`);
  expect(catalog.items.find((item) => item.id === paraId)!.availableQuantity).toBe(38);
  expect(catalog.items.find((item) => item.id === orsId)!.availableQuantity).toBe(29);

  // History: find the sale by its receipt number and open it.
  await page.getByRole("tab", { name: "Drugshop Sales" }).click();
  await page.getByLabel("Receipt or product").fill(saleNumber);
  await expect(page.getByRole("cell", { name: new RegExp(saleNumber) })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/03-history.png`, fullPage: true });
  await page.getByRole("tab", { name: "Reports" }).click();
  await expect(page.getByText("Net after returns")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/04-reports.png`, fullPage: true });

  // Tablet and phone: the same checkout, no sideways scrolling, payment reachable.
  for (const [name, viewport] of [["tablet", { width: 820, height: 1180 }], ["mobile", { width: 390, height: 844 }]] as const) {
    await page.setViewportSize(viewport);
    await page.goto("/pharmacy-pos");
    await expect(page.getByRole("heading", { name: "Drugshop Point of Sale" })).toBeVisible();
    await page.getByLabel("Counter", { exact: true }).selectOption({ label: "Front counter" });
    await page.getByLabel("Find product").fill(orsName);
    await page.getByRole("option", { name: new RegExp(orsName) }).click();
    await expect(page.getByLabel(`Quantity of ${orsName}`)).toBeVisible();
    await page.getByLabel("Cash received").scrollIntoViewIfNeeded();
    await expect(page.getByRole("button", { name: "Complete Sale & Issue Receipt" })).toBeVisible();
    await noHorizontalOverflow(page);
    await page.screenshot({ path: `${SHOTS}/05-checkout-${name}.png`, fullPage: true });
    await page.getByRole("button", { name: "Clear sale" }).click();
  }

  await context.close();
});
