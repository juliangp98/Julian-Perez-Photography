import { test, expect } from "@playwright/test";

// Smoke coverage for the portfolio pages with nothing in the galleries. A
// gallery's photos come from Studio, else the Lightroom manifest (the resolver
// in src/lib/content.ts), and this suite has neither, so every card is a plain
// one. The cards with photos, and the rows they stand in, are in
// public/session-cards.spec.ts, which has a stand-in Studio.

test("portfolio index: renders collections with category cards", async ({
  page,
}) => {
  await page.goto("/portfolio");

  await expect(
    page.getByRole("heading", { name: "Collections", level: 1 }),
  ).toBeVisible();

  // With no photos every card is plain, offers a gallery, and opens the page
  // that says how to ask for one.
  const main = page.getByRole("main");
  const cards = main.getByRole("link").filter({ has: page.getByRole("heading", { level: 3 }) });
  await expect(cards.filter({ has: page.getByRole("heading", { name: "Weddings", exact: true }) })).toHaveAttribute(
    "href",
    "/portfolio/weddings",
  );
  await expect(cards.filter({ hasNotText: "Ask for a full gallery →" })).toHaveCount(0);
  await expect(main.locator("img")).toHaveCount(0);
});

test("portfolio detail: a photo gallery page renders", async ({ page }) => {
  await page.goto("/portfolio/weddings");

  // H1 only renders when getPortfolio("weddings") resolves and the route
  // doesn't 404. The gallery grid vs. "coming soon" empty-state branch is a
  // downstream concern of the resolver/component; rendering the page is the
  // meaningful smoke signal here.
  await expect(
    page.getByRole("heading", { name: "Weddings", level: 1 }),
  ).toBeVisible();
});
