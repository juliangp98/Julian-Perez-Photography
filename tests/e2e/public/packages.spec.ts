import type { Page } from "@playwright/test";
import { expectFitsScreen } from "../support/page-width";
import { publicPaths } from "./support/pages";
import { test, expect } from "./support/test";

// The package cards on the service pages (components/marketing/PackageCard):
// prices that stand level across a row, prices with words around them, and
// lists that are read out as what they say. What a bundle's card holds is in
// ../bundle-pages.spec.ts.

const SERVICES = publicPaths().filter((path) => path.startsWith("/services/"));
const CARDS = "main div.rounded-lg:has([data-price])";

// The top of each card's price, for the cards that share a row.
const pricesByRow = (page: Page) =>
  page.evaluate((cards) => {
    const rows = new Map<number, number[]>();
    for (const card of document.querySelectorAll(cards)) {
      const top = Math.round(card.getBoundingClientRect().top);
      const price = card.querySelector("[data-price]")!.getBoundingClientRect().top;
      rows.set(top, [...(rows.get(top) ?? []), price]);
    }
    return [...rows.values()];
  }, CARDS);

function expectLevel(rows: number[][], where: string) {
  expect(rows.length, where).toBeGreaterThan(0);
  for (const row of rows) expect(Math.max(...row) - Math.min(...row), where).toBeLessThanOrEqual(1);
}

test("the prices in a row stand level, on every service page", async ({ page, isMobile }) => {
  test.skip(isMobile, "a phone has one card to a row");
  test.slow();
  for (const path of SERVICES) {
    await page.goto(path);
    for (const [width, most] of [[768, 2], [1280, 3]]) {
      await page.setViewportSize({ width, height: 900 });
      const rows = await pricesByRow(page);
      expectLevel(rows, `${path} at ${width}`);
      expect(Math.max(...rows.map((row) => row.length)), `${path} at ${width}`).toBeLessThanOrEqual(most);
    }
  }
});

test("they stay level when a tagline runs long, or there's none", async ({ page, isMobile }) => {
  test.skip(isMobile, "a phone has one card to a row");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/services/weddings");
  const taglines = page.locator(CARDS).locator("p.italic");
  const [first] = await pricesByRow(page);
  expect(first.length).toBe(3);

  await taglines.nth(0).evaluate((p) => (p.textContent = "A tagline that goes on and on. ".repeat(8)));
  const [longer] = await pricesByRow(page);
  expectLevel([longer], "one long tagline");
  expect(longer[0]).toBeGreaterThan(first[0] + 20);

  await taglines.nth(1).evaluate((p) => p.remove());
  expectLevel([(await pricesByRow(page))[0]], "one card with no tagline");
});

test("a price with words around it is still the whole price, and only its amount is large", async ({ page }) => {
  await page.goto("/services/wedding-films");
  const price = (part: string) => page.locator("[data-price]", { hasText: part });
  await expect(price("$2,500")).toHaveText("Starting at $2,500");
  const added = price("+$2,400");
  await expect(added).toHaveText("+$2,400 added to your photo package");
  await expect(added).toHaveCSS("font-size", "36px");
  await expect(added.getByText("added to your photo package")).toHaveCSS("font-size", "15px");
  // Words alone are as large as an amount.
  const inquiry = price("By Inquiry");
  await expect(inquiry).toHaveCSS("font-size", "36px");
  await expect(inquiry.locator("span")).toHaveCount(0);
});

test("a package's list is read out as what's in it, with no dash on each line", async ({ page }) => {
  for (const path of ["/services/weddings", "/services/maternity"]) {
    await page.goto(path);
    const items = page.locator(CARDS).getByRole("listitem");
    expect(await items.count(), path).toBeGreaterThan(5);
    for (const said of await items.allTextContents()) expect(said, path).not.toMatch(/^\s*[\u2014\u2013-]/);
  }
});

test("a bundle alone in its group is no wider than a card in a full row", async ({ page, isMobile }) => {
  test.skip(isMobile, "a phone has one card to a row");
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const [path, name] of [
    ["/services/engagements-couples", "Proposal + Engagement"],
    ["/services/family-portraits", "Family Twice a Year"],
  ]) {
    await page.goto(path);
    const wide = async (title: string | RegExp) =>
      (await page
        .locator(CARDS)
        .filter({ has: page.getByRole("heading", { name: title, level: 3 }) })
        .first()
        .boundingBox())!.width;
    expect(Math.round(await wide(name)), path).toBe(Math.round(await wide(/./)));
  }
});

test("the longest prices fit the narrowest phone", async ({ page, isMobile }) => {
  test.skip(!isMobile, "a phone's width");
  await page.setViewportSize({ width: 320, height: 640 });
  for (const path of ["/services/wedding-films", "/services/real-estate", "/services/concerts-performances"]) {
    await page.goto(path);
    await expectFitsScreen(page);
  }
});
