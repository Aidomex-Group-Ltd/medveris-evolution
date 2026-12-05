import { expect, test, type Page } from "./fixtures.js";

/**
 * Phase 3/5 surfaces at the three required widths (360, 768, 1280): each page renders its heading,
 * never scrolls horizontally, and its first destination is reachable by keyboard.
 */
const PASSWORD = "Medveris!2026";
const WIDTHS = [
  { width: 360, height: 800 },
  { width: 768, height: 1024 },
  { width: 1280, height: 800 },
] as const;
const ROUTES = ["/areas/patients", "/areas/departments", "/areas/finance", "/areas/administration", "/patients/discover"] as const;

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Use local development code" }).click();
  await expect(page.getByLabel("Verification code")).toHaveValue(/^\d{6}$/);
  await page.getByRole("button", { name: "Verify and continue" }).click();
  await expect(page).toHaveURL(/\/(dashboard)?$/);
  const acceptLegal = page.getByRole("button", { name: /Accept the Terms and acknowledge/ });
  await acceptLegal.waitFor({ state: "visible", timeout: 3000 }).catch(() => undefined);
  if (await acceptLegal.isVisible().catch(() => false)) await acceptLegal.click();
}

for (const size of WIDTHS) {
  test(`six-area and patient surfaces at ${size.width}px`, async ({ page }) => {
    await page.setViewportSize(size);
    await signIn(page, "admin@medveris.local");
    for (const route of ROUTES) {
      await page.goto(route, { waitUntil: "domcontentloaded" });
      await expect(page.locator("h1").first(), route).toBeVisible();
      const metrics = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, view: window.innerWidth }));
      expect(metrics.doc, `${route} scrolls horizontally at ${size.width}px`).toBeLessThanOrEqual(metrics.view + 1);
    }
    await page.goto("/areas/administration", { waitUntil: "domcontentloaded" });
    const firstLink = page.getByRole("navigation", { name: "Administration destinations" }).getByRole("link").first();
    await firstLink.focus();
    await expect(firstLink).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).not.toHaveURL(/\/areas\/administration$/);
  });
}
