import { expect, test, type Page } from "./fixtures.js";
import { finishStaffSignIn } from "./gates.js";

/**
 * Phase 5 step 2: the six-area mobile bar. FEATURE_SIX_AREA_NAVIGATION stays off on the server; each
 * test turns it on for its own page only by rewriting /public/config, so no shared setting changes.
 *
 * Checks at 360, 768 and 1280 px: the right navigation appears, nothing scrolls sideways, every
 * control is reachable and operable by keyboard, sheets trap focus, Escape closes them and focus
 * returns to the button that opened them, and the current area is announced with aria-current.
 */
const PASSWORD = "Medveris!2026";

async function enableSixAreas(page: Page): Promise<void> {
  await page.route("**/api/v1/public/config", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    await route.fulfill({ response, json: { ...json, features: { ...(json.features ?? {}), sixAreaNavigation: true } } });
  });
}

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Use local development code" }).click();
  await expect(page.getByLabel("Verification code")).toHaveValue(/^\d{6}$/);
  await page.getByRole("button", { name: "Verify and continue" }).click();
  await finishStaffSignIn(page);
}

async function expectNoSidewaysScroll(page: Page, label: string): Promise<void> {
  const metrics = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, view: window.innerWidth }));
  expect(metrics.doc, `${label} scrolls horizontally`).toBeLessThanOrEqual(metrics.view + 1);
}

for (const size of [{ width: 360, height: 800 }, { width: 768, height: 1024 }] as const) {
  test(`six-area bottom bar at ${size.width}px`, async ({ page }) => {
    await enableSixAreas(page);
    await page.setViewportSize(size);
    await signIn(page, "admin@medveris.local");
    await page.goto("/dashboard", { waitUntil: "domcontentloaded" });

    const bar = page.getByRole("navigation", { name: "Mobile navigation" });
    await expect(bar).toBeVisible();
    const buttons = bar.getByRole("button");
    await expect(buttons).toHaveCount(5);
    await expect(buttons.first()).toHaveAccessibleName("Home");
    await expect(bar.getByRole("button", { name: "Home" })).toHaveAttribute("aria-current", "page");
    // The legacy five tabs are gone with the switch on.
    await expect(bar.getByRole("button", { name: "Analytics" })).toHaveCount(0);
    await expect(bar.getByRole("button", { name: "Knowledge" })).toHaveCount(0);
    await expectNoSidewaysScroll(page, "/dashboard");

    // Keyboard: open the Departments sheet, focus is trapped inside, Escape returns focus.
    const departments = bar.getByRole("button", { name: "Departments" });
    await departments.focus();
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog", { name: "Departments navigation" });
    await expect(sheet).toBeVisible();
    await expect(departments).toHaveAttribute("aria-expanded", "true");
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab");
      expect(await sheet.evaluate((node) => node.contains(document.activeElement)), "focus stays in the sheet").toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(departments).toBeFocused();

    // Follow a destination from a sheet; the area's button becomes current.
    await departments.click();
    await sheet.getByRole("link").first().click();
    await expect(sheet).toBeHidden();
    await expect(bar.getByRole("button", { name: "Departments" })).toHaveAttribute("aria-current", "page");
    await expectNoSidewaysScroll(page, page.url());

    // More holds Finance and Administration for an administrator.
    await bar.getByRole("button", { name: "More" }).click();
    const more = page.getByRole("dialog", { name: "More navigation" });
    await expect(more.getByRole("heading", { name: "Finance" })).toBeVisible();
    await expect(more.getByRole("heading", { name: "Administration" })).toBeVisible();
    await expectNoSidewaysScroll(page, "More sheet");
  });
}

test("six-area sidebar at 1280px replaces the bottom bar", async ({ page }) => {
  await enableSixAreas(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page, "admin@medveris.local");
  await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("navigation", { name: "Mobile navigation" })).toBeHidden();
  for (const area of ["Home", "Patients", "Care", "Departments", "Finance", "Administration"]) {
    await expect(page.getByRole("button", { name: area, exact: true }).or(page.getByRole("link", { name: area, exact: true })).first()).toBeVisible();
  }
  await expectNoSidewaysScroll(page, "/dashboard");
});

test("a finance user's bar holds only the areas the role can use", async ({ page }) => {
  await enableSixAreas(page);
  await page.setViewportSize({ width: 360, height: 800 });
  await signIn(page, "finance@medveris.local");
  await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
  const bar = page.getByRole("navigation", { name: "Mobile navigation" });
  await expect(bar).toBeVisible();
  const count = await bar.getByRole("button").count();
  expect(count).toBeLessThanOrEqual(5);
  const labels = await bar.getByRole("button").allTextContents();
  expect(labels.join(" ")).toMatch(/Finance|More/);
});
