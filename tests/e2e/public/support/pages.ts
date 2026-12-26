import { expect, type APIRequestContext, type Page } from "@playwright/test";
import type { StudioDoc } from "../../../../scripts/studio-documents";
import { BESIDE_THE_SITEMAP, everyPage, NOT_A_PAGE } from "../../support/links";
import { slugOf } from "../../support/studio-docs";
import { publicStudio } from "./studio";

// The public pages, as a visitor finds them.

// Every one the running site has.
export async function publicPages(request: APIRequestContext): Promise<string[]> {
  const read = async (path: string) => {
    const res = await request.get(path);
    expect(res.status(), path).toBe(200);
    return res.text();
  };
  return everyPage(await read("/sitemap.xml"), await read("/portfolio"));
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
// has no size and isn't read by a scan. Nor is what waits to fade up, which is
// clear until then, so it's opened for a visitor who asks for less motion.
export async function openUnfolded(page: Page, path: string) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const res = await page.goto(path);
  expect(res?.status(), path).toBe(path === NOT_A_PAGE ? 404 : 200);
  await page.evaluate(() => document.querySelectorAll("details").forEach((fold) => (fold.open = true)));
}
