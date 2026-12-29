import AxeBuilder from "@axe-core/playwright";
import { mergeTests } from "@playwright/test";
import { test as signedIn } from "../support/fixtures";
import { publicStudio } from "./support/studio";
import { test as nothingOutside, expect } from "./support/test";

// The hub's line for the pages with no photos yet, and the galleries whose
// photos it can describe, on the Content page's Website copy tab, and the
// questions its Collections tab says are left off a service's page. It's the one
// hub page opened here: the line is only there with Studio on, and so are the
// photos, and the main suite runs with it off. Signing in needs no database,
// and neither do these tabs. Which pages count is in
// ../studio-read.spec.ts, and the line's own words in
// ../pages-without-photos.spec.ts.

const test = mergeTests(nothingOutside, signedIn);

// The galleries the stand-in Studio shows with no photo, no cover and no film,
// in its order.
const EMPTY = publicStudio()
  .filter((doc) => doc._type === "portfolioCategory" && !doc.hidden && !doc.cover)
  .filter((doc) => ![doc.gallery, doc.videos].some((held) => (held as unknown[])?.length))
  .sort((a, b) => Number(a.order) - Number(b.order))
  .map((doc) => String(doc.title));

test("the Website copy tab counts the pages with no photos, above the drafter, and names them when it's opened", async ({ adminPage: page }) => {
  await page.goto("/admin/content?tab=copy");
  const fold = page.locator("details", { has: page.getByText(/pages have no photos yet/) });
  const summary = fold.locator("summary");
  await expect(summary).toHaveText(
    `${EMPTY.length} pages have no photos yet. Add some in Studio, or hide the page until you have them.`,
  );

  // Studio is a press away under it, with no draft on screen.
  await expect(page.getByRole("paragraph").filter({ hasText: "then publish it in Studio." }).getByRole("link", { name: "Studio" })).toHaveAttribute("href", "/studio");

  // Above the tools, and folded.
  const top = async (of: typeof fold) => (await of.boundingBox())!.y;
  expect(await top(fold)).toBeLessThan(await top(page.getByRole("heading", { name: "Journal posts and page copy" })));
  const names = fold.locator("li");
  await expect(names).toHaveCount(EMPTY.length);
  await expect(names.first()).toBeHidden();

  await summary.click();
  await expect(names.first()).toBeVisible();
  expect(await names.allTextContents()).toEqual(EMPTY);
  // A few by hand, so a mistake in the list above isn't made twice. Portraiture
  // has photos, Family Celebrations a cover alone, Wedding Films has films, and
  // the last two are hidden.
  expect(EMPTY).toContain("Maternity");
  for (const other of ["Portraiture", "Family Celebrations", "Wedding Films", "Cultural Milestones", "Modeling"]) {
    expect(EMPTY).not.toContain(other);
  }

  // Open, it stays within the screen, names and all.
  const width = page.viewportSize()!.width;
  for (const part of [fold.locator("xpath=.."), ...(await names.all())]) {
    const box = (await part.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
  }

  await fold.evaluate((el) => (el.parentElement!.id = "pages-without-photos"));
  const { violations } = await new AxeBuilder({ page }).include("#pages-without-photos").withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(violations).toEqual([]);
});

test("the photo descriptions take in a gallery with a film list for all its photos, and not one with films alone", async ({ adminPage: page }) => {
  await page.goto("/admin/content?tab=copy");
  const galleries = page.getByLabel("Gallery", { exact: true }).locator("option");
  // Its film list is empty, and its cover is one more photo.
  await expect(galleries.filter({ hasText: "Family Portraits" })).toHaveText("Family Portraits (3)");
  await expect(galleries.filter({ hasText: "Concerts & Performances" })).toHaveText("Concerts & Performances (40)");
  await expect(galleries.filter({ hasText: "Wedding Films" })).toHaveCount(0);
});

test("no other tab has the line", async ({ adminPage: page }) => {
  await page.goto("/admin/content");
  await expect(page.getByRole("heading", { name: "Content", level: 1 })).toBeVisible();
  await expect(page.getByText(/no photos yet/)).toHaveCount(0);
});

test("the Collections tab names each question that leads nowhere, and why", async ({ adminPage: page }) => {
  await page.goto("/admin/content?tab=collections");
  const lines = page.locator("section", { has: page.getByRole("heading", { name: "Questions left off a page", exact: true }) }).locator("p.text-danger");
  await expect(lines).toHaveText([
    "On the Portraiture page, “Bringing the dog?” is left off: it leads to Pet Photography, which isn't on the site.",
    "On the Real Estate & Airbnb page, “Bringing the dog?” is left off: it leads to Pet Photography, which isn't on the site.",
  ]);
});
