import { expect, type Locator, type Page } from "@playwright/test";

// The menu on a phone: its button in the header, and the menu itself, which
// fills the screen and has a Close of its own.
export function phoneMenu(page: Page) {
  const header = page.getByRole("banner");
  const menu = page.getByRole("dialog", { name: "Menu", exact: true });
  return {
    header,
    toggle: header.getByRole("button", { name: "Menu", exact: true }),
    menu,
    close: menu.getByRole("button", { name: "Close", exact: true }),
  };
}

// Opens it. A press before the page runs its scripts does nothing.
export async function openPhoneMenu(page: Page) {
  const { toggle, menu } = phoneMenu(page);
  await expect(async () => {
    if (!(await menu.isVisible())) await toggle.click({ timeout: 1_000 });
    await expect(menu).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await expect(menu).toHaveCSS("opacity", "1");
}

export const LISTS = ["Portfolio", "Services"] as const;

// One of the two lists in the computer's menu: its word, the arrow beside it,
// and what holds them both and the list while it's open.
export function menuList(page: Page, name: (typeof LISTS)[number]) {
  const word = page.getByRole("banner").getByRole("link", { name, exact: true });
  const part = word.locator("xpath=..");
  return { word, part, arrow: part.getByRole("button", { name: /^Every / }) };
}

// Opens one by resting the mouse on its word. Before the page runs its scripts
// that does nothing.
export async function pointAtList(page: Page, name: (typeof LISTS)[number]) {
  const { word, part, arrow } = menuList(page, name);
  await expect(async () => {
    await page.mouse.move(0, 0);
    await word.hover();
    await expect(arrow).toHaveAttribute("aria-expanded", "true", { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await expect(part.getByRole("link", { name: /^View all/ })).toBeVisible();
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
