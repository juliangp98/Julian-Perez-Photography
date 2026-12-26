import { NOT_A_PAGE } from "../support/links";
import { expectFitsScreen } from "../support/page-width";
import { test, expect } from "./support/test";

// The top of a public page (components/ui/PageHeader): one title, at one size
// everywhere, with the page's line under it. Home and a questionnaire's own
// page have tops of their own.

const PAGES = [
  "/services",
  "/services/weddings",
  "/portfolio",
  "/portfolio/weddings",
  "/questionnaire",
  "/about",
  "/journal",
  "/journal/a-barn-in-june",
  "/client",
  "/book",
  "/faq",
  "/inquire",
  NOT_A_PAGE,
  "/journal/not-a-story",
];

test("every page has one title, all of them one size", async ({ page, isMobile }) => {
  test.slow();
  for (const path of PAGES) {
    await page.goto(path);
    const title = page.getByRole("heading", { level: 1 });
    await expect(title, path).toHaveCount(1);
    await expect(title, path).toHaveCSS("font-size", isMobile ? "42px" : "56px");
  }
});

test("a service's tagline stands under its name, and the description under that", async ({ page }) => {
  await page.goto("/services/weddings");
  const header = page.getByRole("main").locator("header");
  await expect(header.locator("h1, p")).toHaveText([
    "Weddings",
    "Your whole day, told honestly.",
    /\w{3}/,
  ]);
  const tops = await header.locator("h1, p").evaluateAll((parts) => parts.map((part) => part.getBoundingClientRect().top));
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
});

test("the longest titles fit the narrowest phone, with no word cut in two", async ({ page, isMobile }) => {
  test.skip(!isMobile, "a phone's width");
  await page.setViewportSize({ width: 320, height: 640 });
  for (const path of [
    "/questionnaire",
    "/faq",
    "/services/corporate-community-events",
    "/portfolio/corporate-community-events",
    "/services/concerts-performances",
  ]) {
    await page.goto(path);
    await expectFitsScreen(page);
    const cut = await page.getByRole("heading", { level: 1 }).evaluate((title) => {
      const text = title.firstChild as Text;
      return [...text.data.matchAll(/\S+/g)]
        .filter((word) => {
          const range = document.createRange();
          range.setStart(text, word.index);
          range.setEnd(text, word.index + word[0].length);
          return range.getClientRects().length > 1;
        })
        .map((word) => word[0]);
    });
    expect(cut, path).toEqual([]);
  }
});
