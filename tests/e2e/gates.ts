import { expect, type Page } from "./fixtures.js";

/**
 * Gates a freshly seeded account meets after sign-in. Specs must clear them explicitly instead of relying on
 * an earlier spec (or an earlier run on the same database) having done so for the same account.
 */

/** The current Terms and Privacy Notice must be accepted once per account before the app loads. */
export async function acceptLegalIfNeeded(page: Page): Promise<void> {
  const accept = page.getByRole("button", { name: /Accept the Terms and acknowledge/ });
  await accept.waitFor({ state: "visible", timeout: 5000 }).catch(() => undefined);
  if (await accept.isVisible().catch(() => false)) {
    await accept.click();
    await accept.waitFor({ state: "hidden" });
  }
}

/** Staff with several facilities (the seeded admin is in Kampala and Entebbe) choose one after sign-in. */
export async function chooseFacilityIfNeeded(page: Page, facility: RegExp = /Kampala Community Clinic/): Promise<void> {
  await page.waitForURL(/\/(facility-staff|dashboard)$/);
  if (page.url().endsWith("/facility-staff")) await page.getByRole("button", { name: facility }).click();
}

/** After MFA verification: choose the facility if asked, land on the dashboard, then clear the legal gate. */
export async function finishStaffSignIn(page: Page): Promise<void> {
  await chooseFacilityIfNeeded(page);
  await expect(page).toHaveURL(/\/dashboard$/);
  await acceptLegalIfNeeded(page);
}
