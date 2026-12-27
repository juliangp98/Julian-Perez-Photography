import { expect, type Locator, type Page } from "@playwright/test";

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

// How far down its own window something starts, under the menu that stays over
// the page: less than nothing while the menu covers it.
export async function belowMenu(page: Page, el: Locator) {
  const [menu, box] = [(await page.getByRole("banner").boundingBox())!, (await el.boundingBox())!];
  return Math.round(box.y - (menu.y + menu.height));
}

// A link to a part of the page brings it up to the menu, and not behind it.
// Until the page has moved, the part is further down.
export async function expectLandsUnderMenu(page: Page, el: Locator, message?: string) {
  await expect.poll(() => belowMenu(page, el), { message }).toBeLessThan(60);
  expect(await belowMenu(page, el), message).toBeGreaterThan(0);
}
