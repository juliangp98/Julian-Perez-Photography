import { expect, type Page } from "@playwright/test";

// The menu on a phone: its button, and the groups in it once it's open. The
// header holds the desktop's menu too.
export function phoneMenu(page: Page) {
  const header = page.getByRole("banner");
  return {
    header,
    toggle: header.getByRole("button", { name: "Toggle menu", exact: true }),
    groups: header.locator("details"),
  };
}

// Opens it. A press before the page runs its scripts does nothing.
export async function openPhoneMenu(page: Page) {
  const { toggle } = phoneMenu(page);
  await expect(async () => {
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true", { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}
