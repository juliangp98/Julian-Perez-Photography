import type { Page } from "@playwright/test";
import { test, expect } from "./support/test";
import { openPhoneMenu, phoneMenu } from "../support/menu";

// The menu on a phone (components/marketing/nav/MobileDrawer.tsx). The desktop's
// open by pointing at them, which links.spec.ts does.

test.skip(({ isMobile }) => !isMobile, "a desktop has no menu button");

const GROUPS = ["Portfolio", "Services & Pricing", "About", "Clients"];
const group = (page: Page, name: string) =>
  phoneMenu(page).groups.filter({ has: page.locator("summary", { hasText: new RegExp(`^${name}$`) }) });

// Turns the wheel over the page below the menu, and says how far down it went.
async function scrollBehind(page: Page) {
  const { width, height } = page.viewportSize()!;
  await page.mouse.move(width / 2, height - 20);
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(300);
  return page.evaluate(() => window.scrollY);
}

async function expectClosed(page: Page) {
  const { toggle, groups } = phoneMenu(page);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toHaveText("Menu");
  await expect(groups).toHaveCount(0);
  await expect.poll(() => scrollBehind(page), { message: "the page behind scrolls again" }).toBeGreaterThan(0);
}

test("it opens, and each group unfolds to its links", async ({ page }) => {
  await page.goto("/");
  const { toggle, groups } = phoneMenu(page);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await openPhoneMenu(page);
  await expect(toggle).toHaveText("Close");
  await expect(groups).toHaveCount(GROUPS.length);
  for (const name of GROUPS) {
    const links = group(page, name).locator("a");
    await expect(links.first(), name).toBeHidden();
    await group(page, name).locator("summary").click();
    for (const link of await links.all()) await expect(link, name).toBeVisible();
  }
});

test("a link in it goes there and closes it", async ({ page }) => {
  await page.goto("/");
  await openPhoneMenu(page);
  await group(page, "Services & Pricing").locator("summary").click();
  await group(page, "Services & Pricing").getByRole("link", { name: "Weddings", exact: true }).click();
  // A dev server may have the page to compile first.
  await expect(page).toHaveURL("/services/weddings", { timeout: 60_000 });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Weddings");
  await expectClosed(page);
});

test("Close closes it, and the page behind, held still while it was open, scrolls again", async ({ page }) => {
  await page.goto("/");
  await openPhoneMenu(page);
  expect(await scrollBehind(page), "the page behind stays where it was").toBe(0);
  await phoneMenu(page).toggle.click();
  await expectClosed(page);
});
