import type { Route } from "@playwright/test";
import { expect, test, type Page } from "./fixtures.js";

const PASSWORD = "Medveris!2026";
const QUOTE_PATH = /\/api\/v1\/billing\/subscription-checkout\/quote/;
const CREATE_PATH = /\/api\/v1\/billing\/subscription-checkout$/;
const STATUS_PATH = /\/api\/v1\/billing\/subscription-checkout\/checkout-1$/;
const CHECK_PATH = /\/api\/v1\/billing\/subscription-checkout\/checkout-1\/check$/;

const quote = {
  interval: "monthly",
  seats: 1,
  chargeCurrency: "UGX",
  unitChargeMinor: 50000,
  monthlyChargeMinor: 50000,
  unitPriceUsdMinor: 3000,
  amountUsdMinor: 3000,
  amountUgx: 120000,
  fx: {
    base: "USD",
    quote: "UGX",
    rate: 3800,
    source: "provider",
    providerTimestamp: "2026-12-02T06:00:00.000Z",
    recordedAt: "2026-12-02T06:00:00.000Z",
    rounding: "up-100",
  },
  periodStart: "2026-12-02T00:00:00.000Z",
  periodEnd: "2027-01-01T00:00:00.000Z",
  nextRenewalAt: "2027-01-01T00:00:00.000Z",
  renewalMode: "manual",
  product: "Medveris workspace access",
  disclosure: "You will be prompted to pay UGX 120,000 for one month. Renewal is manual.",
  minUgx: 500,
  plan: { id: "plan-standard", code: "standard", name: "Medveris Standard", monthlyPriceMinor: 3000 },
  pricingSource: "plan-published-price",
  roundingLabel: "published fixed Medveris package price",
};

function checkout(status: string) {
  return {
    id: "checkout-1",
    status,
    planId: "plan-standard",
    pricingSource: "fx",
    interval: "monthly",
    seats: 1,
    amountUgx: 120000,
    amountUsdMinor: 3000,
    periodStart: "2026-12-02T00:00:00.000Z",
    periodEnd: "2027-01-01T00:00:00.000Z",
    nextRenewalAt: "2027-01-01T00:00:00.000Z",
    msisdn: "772123456",
    statusDetail: null,
    failureReason: null,
    canCancel: true,
    disclosure: quote.disclosure,
    provider: "livepay",
    providerMode: "live",
  };
}

async function fulfillJson(route: Route, status: number, body: unknown): Promise<void> {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

async function signInStaff(page: Page): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill("admin@medveris.local");
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText("Two-step verification")).toBeVisible();
  await page.getByRole("button", { name: "Use local development code" }).click();
  await expect(page.getByLabel("Verification code")).toHaveValue(/^\d{6}$/);
  await page.getByRole("button", { name: "Verify and continue" }).click();
  await page.waitForURL(/\/(facility-staff|dashboard)$/);
  if (page.url().endsWith("/facility-staff")) {
    await page.getByRole("button", { name: /Kampala Community Clinic/ }).click();
  }
  await expect(page).toHaveURL(/\/dashboard$/);
  const acceptLegal = page.getByRole("button", { name: /Accept the Terms and acknowledge/ });
  if (await acceptLegal.isVisible().catch(() => false)) await acceptLegal.click();
}

test.describe("subscription checkout", () => {
  test("discloses the server-computed UGX price and never charges automatically", async ({ page }) => {
    await page.route(QUOTE_PATH, (route) => fulfillJson(route, 200, { quote }));
    await signInStaff(page);
    await page.goto("/subscription");

    await expect(page.getByRole("heading", { name: "Checkout" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Pay UGX 120,000" })).toBeVisible();
    await expect(page.getByText(quote.disclosure)).toBeVisible();
    await expect(page.getByText(/Renewal is manual on/i)).toBeVisible();
    await expect(page.getByText("Payment status")).toHaveCount(0);
  });

  test("fails closed with no payment prompt when the UGX price is unavailable", async ({ page }) => {
    await page.route(QUOTE_PATH, (route) => fulfillJson(route, 503, {
      error: {
        code: "exchange_rate_unavailable",
        message: "The exchange rate provider could not be reached",
        correlationId: "11111111-1111-4111-8111-111111111111",
      },
    }));
    await signInStaff(page);
    await page.goto("/subscription");

    await expect(page.getByText("The UGX price cannot be shown right now")).toBeVisible();
    await expect(page.getByText(/No payment prompt has been sent/i)).toBeVisible();
    await expect(page.getByRole("button", { name: /^Pay UGX/ })).toHaveCount(0);
  });

  test("treats a sent prompt as pending and only settles after an explicit status check", async ({ page }) => {
    await page.route(QUOTE_PATH, (route) => fulfillJson(route, 200, { quote }));
    await page.route(CREATE_PATH, (route) => fulfillJson(route, 201, { checkout: checkout("pending") }));
    await page.route(STATUS_PATH, (route) => fulfillJson(route, 200, { checkout: checkout("pending") }));
    await page.route(CHECK_PATH, (route) => fulfillJson(route, 200, { checkout: checkout("succeeded") }));

    await signInStaff(page);
    await page.goto("/subscription");

    await page.getByLabel("Mobile money number").fill("772123456");
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Pay UGX 120,000" }).click();

    await expect(page.getByText("Payment status")).toBeVisible();
    await expect(page.getByText("pending", { exact: true })).toBeVisible();
    await expect(page.getByText("succeeded", { exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: "Check status" }).click();
    await expect(page.getByText("succeeded", { exact: true })).toBeVisible();
    await expect(page.getByText("Payment confirmed by LivePay.")).toBeVisible();
  });
});
