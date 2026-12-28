import { test, expect } from "@playwright/test";
import { belowMenu } from "./support/menu";

// Smoke coverage for the surfaces whose photos come from Studio: Home's photo
// and its recent work, the session cards on Services and Plan your session, and
// About's portrait. This suite has no Studio, so each one shows what it does
// without a photo. The same surfaces with photos, from a stand-in Studio, are in
// public/studio-pages.spec.ts, Home's in public/home.spec.ts, and the cards in
// public/session-cards.spec.ts. How a photo's crop and focus circle carry over
// is in site-photos.spec.ts, and public/scans.spec.ts scans these pages for
// accessibility violations.

test("home: with no photo the menu is the plain one, and the headline has the page's own space over it", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("[data-home-photo]")).toHaveCount(0);
  await expect(page.locator(".menu-glass").first()).toBeHidden();
  expect(await belowMenu(page, page.getByRole("heading", { level: 1 }))).toBe(64);
});

test("home: the services are named, and recent work is left out with nothing to show", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "What I photograph", level: 2 })).toBeVisible();
  await expect(page.getByRole("main").getByRole("link", { name: "Weddings", exact: true })).toHaveAttribute(
    "href",
    "/services/weddings",
  );
  // No gallery has a photo or a film here, so there's no section, and no link
  // to more of it.
  await expect(page.getByRole("heading", { name: "Recent work" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "All galleries", exact: true })).toHaveCount(0);
});

test("services index: each card says where its price starts", async ({
  page,
}) => {
  await page.goto("/services");
  await expect(
    page.getByRole("heading", { name: "Services and pricing", level: 1 }),
  ).toBeVisible();
  await expect(page.getByText("View pricing →").first()).toBeVisible();
  // The lowest price he sells by itself. Headshots and Real Estate have a lower
  // one, for a minimum order.
  const cards = page.getByRole("main").getByRole("link").filter({ has: page.getByRole("heading", { level: 3 }) });
  for (const [name, from] of [
    ["Weddings", "from $900"],
    ["Corporate Headshots", "from $250"],
    ["Real Estate & Airbnb", "from $250"],
  ]) {
    const card = cards.filter({ has: page.getByRole("heading", { name, level: 3, exact: true }) });
    await expect(card, name).toContainText(from);
  }
  // Every service has a price to start from, and none counts its packages.
  await expect(cards.filter({ hasNotText: /from \$\d/ })).toHaveCount(0);
  await expect(cards.filter({ hasText: /\bpackages\b/ })).toHaveCount(0);
});

test("plan your session: a card has its service's own line, the minutes and the sections", async ({ page }) => {
  await page.goto("/questionnaire");
  const cards = page.getByRole("main").getByRole("link").filter({ has: page.getByRole("heading", { level: 3 }) });
  const weddings = cards.filter({ has: page.getByRole("heading", { name: "Weddings", level: 3, exact: true }) });
  await expect(weddings).toContainText("Your whole day, told honestly.");
  await expect(weddings).toContainText("Get started →");
  await expect(weddings).toContainText(/~\d+ min · \d+ sections/);
  // Who a form is for was a note to himself.
  await expect(page.getByText("Booked and prospective")).toHaveCount(0);
});

test("about: with no portrait the words have one column that reads well, and nothing stands in for the photo", async ({ page }) => {
  await page.goto("/about");
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(main.locator("img")).toHaveCount(0);
  const { left, width, size } = await main.getByText("the missing piece: storytelling").evaluate((el) => ({
    left: Math.round(el.getBoundingClientRect().left),
    width: el.getBoundingClientRect().width,
    size: parseFloat(getComputedStyle(el).fontSize),
  }));
  // Once squeezed into the first of three columns.
  expect(Math.round(width / size)).toBe(34);
  expect(left, "level with the title").toBe(Math.round((await main.getByRole("heading", { level: 1 }).boundingBox())!.x));
  // The footer has his email, his area and the years he's booking.
  await expect(main.locator('a[href^="mailto:"]')).toHaveCount(0);
});
