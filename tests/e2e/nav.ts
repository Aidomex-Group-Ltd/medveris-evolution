import { expect, type Page } from "./fixtures.js";

/**
 * The sidebar is an off-canvas drawer at every viewport and closes on navigation.
 * Open it, expand the collapsed sections, then follow the destination.
 */
export async function openNavItem(page: Page, item: string): Promise<void> {
  const drawer = page.locator("#app-sidebar");
  const target = drawer.getByRole("link", { name: item, exact: true });
  const openButton = page.getByRole("button", { name: "Open navigation" });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      // Let any in-flight close transition settle before (re)opening the drawer.
      await expect(drawer).toBeHidden({ timeout: 1000 }).catch(() => undefined);
      if (!(await drawer.isVisible())) await openButton.click();
      await expect(drawer).toBeVisible({ timeout: 5000 });
      for (let guard = 0; guard < 20; guard += 1) {
        const toggle = drawer.locator("button[aria-expanded='false']").first();
        if ((await toggle.count()) === 0) break;
        const panelId = await toggle.getAttribute("aria-controls");
        await toggle.click();
        if (panelId) await expect(page.locator(`#${panelId}`)).toBeVisible();
      }
      if (await target.isVisible()) break;
    } catch {
      // Transient open/close race; retry the whole open sequence.
    }
  }
  await target.click();
}
