import { expect, type Locator, type Page } from "@playwright/test";
import { openPhoneMenu, phoneMenu } from "../../support/menu";

// What the menu lists under Services and Portfolio, and what those two pages
// do, each read as a visitor sees it, for a spec to hold against the other.

export type Section = "/services" | "/portfolio";
export type Group = { title: string; names: string[] };

const NAMED: Record<Section, string> = { "/services": "Services & Pricing", "/portfolio": "Portfolio" };

// One part of the menu, opened: under the pointer on a desktop, unfolded on a
// phone.
async function openPart(page: Page, section: Section, isMobile: boolean): Promise<Locator> {
  const { header, groups } = phoneMenu(page);
  if (isMobile) {
    await openPhoneMenu(page);
    const part = groups.filter({ has: page.locator("summary", { hasText: new RegExp(`^${NAMED[section]}$`) }) });
    await part.locator("summary").click();
    await expect(part.locator("a").first()).toBeVisible();
    return part;
  }
  const trigger = header.getByRole("link", { name: `${NAMED[section]} ▾`, exact: true });
  const part = trigger.locator("xpath=..");
  // Pointing at it before the page runs its scripts opens nothing.
  await expect(async () => {
    await page.mouse.move(0, 0);
    await trigger.hover();
    await expect(part.locator("a").nth(1)).toBeVisible({ timeout: 1_000 });
  }).toPass();
  return part;
}

// The names in a part of the menu, under the group each stands in.
export async function menuGroups(page: Page, section: Section, isMobile: boolean): Promise<Group[]> {
  const part = await openPart(page, section, isMobile);
  return part.evaluate((from, section) => {
    const groups: { title: string; names: string[] }[] = [];
    for (const link of from.querySelectorAll(`a[href^="${section}/"]`)) {
      // A group is its title, then its links.
      let group = link.parentElement!;
      while (group.firstElementChild!.matches("a")) group = group.parentElement!;
      const title = group.firstElementChild!.textContent!;
      if (groups.at(-1)?.title !== title) groups.push({ title, names: [] });
      groups.at(-1)!.names.push(link.textContent!);
    }
    return groups;
  }, section);
}

// The same, as the page that lists them has it: a line above each group of
// cards, and a card's name.
export const pageGroups = (page: Page, section: Section): Promise<Group[]> =>
  page.evaluate((section) => {
    const groups: { title: string; names: string[] }[] = [];
    for (const card of document.querySelectorAll(`main a[href^="${section}/"]:has(h3)`)) {
      let group = card.parentElement!;
      while (!group.querySelector("h2")) group = group.parentElement!;
      const title = group.querySelector("h2")!.previousElementSibling!.textContent!;
      if (groups.at(-1)?.title !== title) groups.push({ title, names: [] });
      groups.at(-1)!.names.push(card.querySelector("h3")!.textContent!);
    }
    return groups;
  }, section);

export const names = (groups: Group[]) => groups.flatMap((group) => group.names);
