import type { Page } from "@playwright/test";
import { menuList, pointAtList } from "../../support/menu";

// What the computer's menu lists under Services and Portfolio, and what those two
// pages do, each read as a visitor sees it, for a spec to hold against the
// other. A phone's menu links the two pages and lists nothing.

export type Section = "/services" | "/portfolio";
export type Group = { title: string; names: string[] };

const NAMED = { "/services": "Services", "/portfolio": "Portfolio" } as const;

// The names in a part of the menu, under the group each stands in.
export async function menuGroups(page: Page, section: Section): Promise<Group[]> {
  await pointAtList(page, NAMED[section]);
  return menuList(page, NAMED[section]).part.evaluate((from, section) => {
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
