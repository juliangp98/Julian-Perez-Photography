import { test, expect } from "@playwright/test";

// Smoke coverage for the portfolio pages with nothing in the galleries. A
// gallery's photos come from Studio, else the Lightroom manifest (the resolver
// in src/lib/content.ts), and this suite has neither, so every card is a plain
// one. The cards with photos, and the rows they stand in, are in
// public/session-cards.spec.ts, which has a stand-in Studio.

test("portfolio index: every kind of session is a card, and the page ends with one way to write", async ({ page }) => {
  await page.goto("/portfolio");

  await expect(page.getByRole("heading", { name: "Portfolio", level: 1 })).toBeVisible();
  await expect(page.getByText("Real clients and real sessions, all around the DMV.")).toBeVisible();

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
  // Each group says how many it holds.
  const groups = main.getByRole("heading", { level: 2 }).filter({ hasNotText: "Tell me what" });
  const notes = main.getByText(/^(?:1 kind|\d+ kinds) of session$/);
  await expect(notes).toHaveCount(await groups.count());
  const counted = await notes.evaluateAll((all) =>
    all.map((note) => {
      let group = note.parentElement!;
      while (!group.querySelector("h3")) group = group.parentElement!;
      return { says: parseInt(note.textContent!), holds: group.querySelectorAll("h3").length };
    }),
  );
  for (const { says, holds } of counted) expect(says).toBe(holds);

  await expect(main.locator('a[href^="/inquire"]')).toHaveText(["Start an inquiry"]);
  await expect(main.getByRole("link", { name: "Schedule a discovery call" })).toBeVisible();
});

test("portfolio detail: a photo gallery page renders", async ({ page }) => {
  await page.goto("/portfolio/weddings");

  // H1 only renders when getPortfolio("weddings") resolves and the route
  // doesn't 404. What the page shows with nothing in it is in
  // portfolio-placeholder.spec.ts, and with photos in the public run.
  await expect(
    page.getByRole("heading", { name: "Weddings", level: 1 }),
  ).toBeVisible();
});
