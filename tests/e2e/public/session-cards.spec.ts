import type { Locator, Page } from "@playwright/test";
import { expectAskedAsDrawn } from "./support/photo-widths";
import { test, expect } from "./support/test";

// The session cards (components/marketing/SessionCards) on the four pages that
// list kinds of session, with a Studio that has a few photos: six galleries
// have a picture, for Wedding Films a film's still, and the Weddings service has
// a photo of its own. How rows of every length are made up, what a card's
// picture is and where a price starts are checked as pure functions in
// ../session-cards.spec.ts, and the pages with no photo at all in
// ../portfolio-gallery.spec.ts and ../site-images.spec.ts.
//
// Home's parts and Portfolio's groups fade up as they're reached
// (galleries.spec.ts), so these ask for less motion, and no card is measured on
// its way up.

test.beforeEach(({ page }) => page.emulateMedia({ reducedMotion: "reduce" }));

const cardsIn = (place: Locator, page: Page) =>
  place.getByRole("link").filter({ has: page.getByRole("heading", { level: 3 }) });
const cardsOn = (page: Page) => cardsIn(page.getByRole("main"), page);
const card = (page: Page, name: string) =>
  cardsOn(page).filter({ has: page.getByRole("heading", { name, level: 3, exact: true }) });

// Where something stands on the page, to the pixel.
async function place(of: Locator) {
  const { x, y, width, height } = (await of.boundingBox())!;
  const round = Math.round;
  return { left: round(x), top: round(y), width: round(width), right: round(x + width), bottom: round(y + height) };
}

test("a gallery with a picture is a photo card, and one without offers a full gallery", async ({ page }) => {
  await page.goto("/portfolio");
  const withPhoto = cardsOn(page).filter({ has: page.locator("img") });
  await expect(withPhoto.getByRole("heading")).toHaveText([
    "Weddings",
    "Wedding Films",
    "Portraiture",
    "Family Portraits",
    "Family Celebrations",
    "Concerts & Performances",
  ]);
  await expect(withPhoto.filter({ hasText: "Ask for a full gallery" })).toHaveCount(0);
  const plain = cardsOn(page).filter({ hasNot: page.locator("img") });
  expect(await plain.count()).toBeGreaterThan(5);
  await expect(plain.filter({ hasNotText: "Ask for a full gallery →" })).toHaveCount(0);
});

test("Portfolio's rows on a wide screen: photos first, and one alone has the plain cards beside it", async ({ page, isMobile }) => {
  test.skip(isMobile, "a phone has one column");
  await page.goto("/portfolio");
  const [weddings, films, engagements] = await Promise.all(
    ["Weddings", "Wedding Films", "Engagements & Couples"].map((name) => place(card(page, name))),
  );
  // Two photos share the row, and the plain card takes the next one whole.
  expect(films.top).toBe(weddings.top);
  expect(films.width).toBe(weddings.width);
  expect(engagements.top).toBeGreaterThan(weddings.bottom);
  expect([engagements.left, engagements.right]).toEqual([weddings.left, films.right]);

  const [portraiture, graduation, headshots] = await Promise.all(
    ["Portraiture", "Graduation", "Corporate Headshots"].map((name) => place(card(page, name))),
  );
  expect(portraiture.width).toBe(graduation.width);
  expect(graduation.left).toBeGreaterThan(portraiture.right);
  expect(headshots.left).toBe(graduation.left);
  // As tall together as the photo card.
  expect(graduation.top).toBe(portraiture.top);
  expect(headshots.top).toBeGreaterThan(graduation.bottom);
  expect(Math.abs(headshots.bottom - portraiture.bottom)).toBeLessThanOrEqual(1);
});

test("on a phone every card has the same edge and the same width", async ({ page, isMobile }) => {
  test.skip(!isMobile, "a wide screen has rows");
  for (const path of ["/portfolio", "/services", "/questionnaire"]) {
    await page.goto(path);
    const places = await Promise.all((await cardsOn(page).all()).map(place));
    expect(places.length, path).toBeGreaterThan(5);
    expect(new Set(places.map(({ left, width }) => `${left} ${width}`)).size, path).toBe(1);
  }
});

test("Tab goes from card to card in the order they're seen", async ({ page }) => {
  await page.goto("/portfolio");
  const cards = await cardsOn(page).all();
  await cards[0].focus();
  for (const next of cards.slice(1)) {
    await page.keyboard.press("Tab");
    await expect(next).toBeFocused();
  }
  // Each stands lower than the one before it, or to its right.
  const places = await page.evaluate(() =>
    [...document.querySelectorAll("main a:has(h3)")].map((a) => {
      const { left, top } = a.getBoundingClientRect();
      return { left, top };
    }),
  );
  expect(places).toHaveLength(cards.length);
  places.slice(1).forEach(({ left, top }, i) => {
    expect(top > places[i].top + 1 || left > places[i].left + 1, `card ${i + 2}`).toBe(true);
  });
});

test("no card has its name over its photo", async ({ page }) => {
  for (const path of ["/", "/portfolio", "/services"]) {
    await page.goto(path);
    const { cards, over } = await page.evaluate(() => {
      const cards = [...document.querySelectorAll("main a:has(h3)")].filter((a) => a.querySelector("img"));
      const over = cards.filter((a) => {
        const [name, photo] = ["h3", "img"].map((part) => a.querySelector(part)!.getBoundingClientRect());
        return name.left < photo.right && name.right > photo.left && name.top < photo.bottom && name.bottom > photo.top;
      });
      return { cards: cards.length, over: over.map((a) => a.querySelector("h3")!.textContent) };
    });
    expect(cards, path).toBeGreaterThan(0);
    expect(over, path).toEqual([]);
  }
});

test("each photo is asked for at the width it's drawn, in a row of three, of two and alone", async ({ page, isMobile }) => {
  // Between a phone and a wide screen the cards stand in twos.
  const widths = isMobile ? [page.viewportSize()!.width] : [768, 1280];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    for (const path of ["/", "/portfolio", "/services"]) {
      await page.goto(path);
      // The journal's story on Home isn't one of these cards. A tall photo in a
      // row of three is asked for wider than its card, as it keeps only the
      // middle of its width.
      const photos = page.locator("main a:not([href^='/journal']):has(h3) img");
      await expectAskedAsDrawn(photos, `${path} at ${width}`, 1.6);
    }
  }
});

test("Recent work on Home holds only the galleries with a picture, each with its own line", async ({ page }) => {
  await page.goto("/");
  const section = page.locator("section").filter({ has: page.getByRole("heading", { name: "Recent work", level: 2 }) });
  const cards = cardsIn(section, page);
  // In Studio's order of the galleries, where Portfolio's goes by their groups.
  await expect(cards.getByRole("heading")).toHaveText([
    "Weddings",
    "Family Portraits",
    "Family Celebrations",
    "Portraiture",
    "Concerts & Performances",
    "Wedding Films",
  ]);
  for (const each of await cards.all()) {
    await expect(each.locator("img")).toHaveCount(1);
    await expect(each.locator("p")).not.toBeEmpty();
  }
  await expect(section.getByRole("link", { name: "All galleries", exact: true })).toHaveAttribute("href", "/portfolio");
});

test("Services: a card with a photo and the two without it have their feet on one line", async ({ page, isMobile }) => {
  test.skip(isMobile, "a phone has one column");
  await page.goto("/services");
  await expect(card(page, "Weddings").locator("img")).toHaveCount(1);
  const feet = await Promise.all(
    ["Weddings", "Engagements & Couples", "Wedding Films"].map(async (name) => {
      await expect(card(page, name).locator("img"), name).toHaveCount(name === "Weddings" ? 1 : 0);
      return place(card(page, name).getByText("View pricing →"));
    }),
  );
  expect(new Set(feet.map(({ bottom }) => bottom)).size).toBe(1);
});

test("Plan your session is a list of forms, with no photo on any card", async ({ page }) => {
  await page.goto("/questionnaire");
  await expect(card(page, "Weddings")).toContainText("Your whole day, told honestly.");
  await expect(page.getByRole("main").locator("img")).toHaveCount(0);
  await expect(page.getByText("Booked and prospective")).toHaveCount(0);
});
