import type { Route } from "@playwright/test";
import { expect, test, type Page } from "./fixtures.js";

const PASSWORD = "Medveris!2026";
const QUOTE_PATH = /\/api\/v1\/billing\/subscription-checkout\/quote/;

const quote = {
  interval: "monthly",
  seats: 1,
  chargeCurrency: "UGX",
  unitChargeMinor: 50000,
  monthlyChargeMinor: 50000,
  unitPriceUsdMinor: 3000,
  amountUsdMinor: 3000,
  amountUgx: 50000,
  fx: {
    base: "USD",
    quote: "UGX",
    rate: 3800,
    source: "provider",
    providerTimestamp: "2026-12-02T06:00:00.000Z",
    recordedAt: "2026-12-02T06:00:00.000Z",
    rounding: "plan-published-price",
  },
  periodStart: "2026-12-02T00:00:00.000Z",
  periodEnd: "2027-01-01T00:00:00.000Z",
  nextRenewalAt: "2027-01-01T00:00:00.000Z",
  renewalMode: "manual",
  product: "Medveris workspace access",
  disclosure: "You will be prompted to pay UGX 50,000 for one month. Renewal is manual.",
  minUgx: 500,
  plan: { id: "plan-standard", code: "standard", name: "Medveris Standard", monthlyPriceMinor: 3000 },
  pricingSource: "plan-published-price",
  roundingLabel: "published fixed Medveris package price",
};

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

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(overflow.scrollWidth, `horizontal overflow: ${JSON.stringify(overflow)}`).toBeLessThanOrEqual(overflow.innerWidth + 1);
}

test.describe("pricing and subscription surfaces on a phone viewport", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("pricing page: canonical UGX prices, stacked cards, working menu, no overflow", async ({ page }) => {
    await page.goto("/pricing");
    await expect(page.getByRole("heading", { name: "One platform, three fixed prices." })).toBeVisible();
    await expect(page.getByText("UGX 20,000 per month")).toBeVisible();
    await expect(page.getByText("UGX 50,000 per month")).toBeVisible();
    await expect(page.getByText("UGX 100,000 per month")).toBeVisible();
    const bodyText = await page.locator("body").innerText();
    expect(bodyText).not.toMatch(/\bUSD\s*\d/);

    // Cards stack in one column on a phone: same x, increasing y, near-full width.
    const lite = page.getByRole("heading", { name: "Medveris Lite" });
    const pro = page.getByRole("heading", { name: "Medveris Pro" });
    const liteBox = await lite.boundingBox();
    const proBox = await pro.boundingBox();
    expect(liteBox).not.toBeNull();
    expect(proBox).not.toBeNull();
    expect(proBox!.y).toBeGreaterThan(liteBox!.y + 100);
    expect(Math.abs(proBox!.x - liteBox!.x)).toBeLessThanOrEqual(2);

    // Mobile menu button must actually open the nav.
    const menuButton = page.getByRole("button", { name: "Open menu" });
    await expect(menuButton).toBeVisible();
    await expect(page.locator("#pricing-nav").getByRole("link", { name: "Contact", exact: true })).toBeHidden();
    await menuButton.tap();
    await expect(page.getByRole("button", { name: "Close menu" })).toBeVisible();
    await expect(page.locator("#pricing-nav").getByRole("link", { name: "Contact", exact: true })).toBeVisible();

    await expectNoHorizontalOverflow(page);
    await page.screenshot({ path: "test-results/mobile-pricing.png", fullPage: true });
  });

  test("help page pricing details: canonical UGX prices, no overflow", async ({ page }) => {
    await page.goto("/help#pricing-details");
    await expect(page.getByText(/Medveris Lite — UGX 20,000\/month/)).toBeVisible();
    await expect(page.getByText(/Medveris Standard — UGX 50,000\/month/)).toBeVisible();
    await expect(page.getByText(/Medveris Pro — UGX 100,000\/month/)).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.getByText("Pricing details").scrollIntoViewIfNeeded();
    await page.screenshot({ path: "test-results/mobile-help-pricing.png", fullPage: true });
  });

  test("subscription checkout on a phone: UGX 50,000 prompt fits the viewport", async ({ page }) => {
    await page.route(QUOTE_PATH, (route) => fulfillJson(route, 200, { quote }));
    await signInStaff(page);
    await page.goto("/subscription");

    const payButton = page.getByRole("button", { name: "Pay UGX 50,000" });
    await expect(payButton).toBeVisible();
    await expect(page.getByText(quote.disclosure)).toBeVisible();
    const box = await payButton.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(391);
    await expectNoHorizontalOverflow(page);
    await page.screenshot({ path: "test-results/mobile-subscription-checkout.png", fullPage: true });
  });
});
