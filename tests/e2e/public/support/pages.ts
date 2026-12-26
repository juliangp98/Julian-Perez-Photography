import { expect, type APIRequestContext, type Page } from "@playwright/test";
import type { StudioDoc } from "../../../../scripts/studio-documents";
import { BESIDE_THE_SITEMAP, NOT_A_PAGE, sitemapPaths } from "../../support/links";
import { slugOf } from "../../support/studio-docs";
import { publicStudio } from "./studio";

// The public pages, as a visitor finds them.

// Every one the running site has: the ones its sitemap lists, and the few it
// leaves out.
export async function publicPages(request: APIRequestContext): Promise<string[]> {
  const res = await request.get("/sitemap.xml");
  expect(res.status(), "the sitemap").toBe(200);
  return [...sitemapPaths(await res.text()), ...BESIDE_THE_SITEMAP];
}

// The same list before the site is running, for a test to each page: worked
// out from what the stand-in Studio holds. layout.spec.ts holds the two
// together.
export function publicPaths(): string[] {
  const docs = publicStudio();
  const under = (section: string, type: string, shown: (doc: StudioDoc) => boolean) =>
    docs.filter((doc) => doc._type === type && shown(doc)).map((doc) => `${section}/${slugOf(doc)}`);
  return [
    "/",
    "/portfolio",
    "/services",
    "/about",
    "/faq",
    "/inquire",
    "/book",
    "/questionnaire",
    "/journal",
    ...under("/portfolio", "portfolioCategory", (doc) => !doc.hidden),
    ...under("/services", "serviceCategory", (doc) => !doc.hidden),
    ...under("/journal", "journalPost", (doc) => Date.parse(String(doc.publishedAt)) < Date.now()),
    ...BESIDE_THE_SITEMAP,
  ];
}

// Opens a page with every folded answer on it unfolded, since what's folded
// has no size and isn't read by a scan.
export async function openUnfolded(page: Page, path: string) {
  const res = await page.goto(path);
  expect(res?.status(), path).toBe(path === NOT_A_PAGE ? 404 : 200);
  await page.evaluate(() => document.querySelectorAll("details").forEach((fold) => (fold.open = true)));
}

// The menu on a phone: its button, and the groups in it once it's open.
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
  }).toPass();
}
