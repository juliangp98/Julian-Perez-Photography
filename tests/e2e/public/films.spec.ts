import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./support/test";
import { expectShut, openAt, slide, viewerOn } from "./support/viewer";
import { expectFitsScreen } from "../support/page-width";

// The films, on their gallery and on their service's page: what each tile says,
// that its words and its play mark never meet, and that a film plays in the
// viewer. film-view.spec.ts holds which films show and how a title is read.

const GALLERY = "/portfolio/wedding-films";
const SERVICE = "/services/wedding-films";
const FIRST = "A Day in June";

const tiles = (page: Page) => page.getByRole("main").locator("a, button").filter({ hasText: /^\s*(?:Thumbnail unavailable)?(?:Play|Watch) the film: / });
const tile = (page: Page, title: string) => tiles(page).filter({ has: page.getByText(title, { exact: true }) });

test("each tile says what its film is, whose, where and when", async ({ page }) => {
  await page.goto(GALLERY);
  await expect(tiles(page)).toHaveCount(3);
  await expect(page.getByText("A Hidden Film")).toHaveCount(0);

  await expect(tile(page, FIRST)).toHaveAccessibleName("Play the film: A Day in June Robin & Sage · Fernhill Barn · 2025 6:12");
  await expect(tile(page, FIRST).getByText("Robin & Sage · Fernhill Barn · 2025", { exact: true })).toBeVisible();
  await expect(tile(page, "Quinn & Avery")).toHaveAccessibleName("Play the film: Quinn & Avery The Old Mill · 2025 4:15");
  await expect(page.getByRole("main")).not.toContainText("|");

  // No place and no length, and it's a link.
  const link = tile(page, "Jules & Remy");
  await expect(link).toHaveAccessibleName("Watch the film: Jules & Remy 2024 (opens in a new tab)");
  await expect(link).toHaveAttribute("href", "https://films.example.com/jules-and-remy");
  await expect(link).toHaveAttribute("target", "_blank");
});

test("the films play one at a time, and closing goes back to the one pressed", async ({ page }) => {
  await page.goto(GALLERY);
  const frames = page.locator('iframe[src*="youtube"]');
  await openAt(page, tile(page, FIRST));
  // The link film isn't counted.
  await expect(slide(page, "1 of 2")).toBeInViewport();
  await expect(frames).toHaveCount(1);
  await expect(frames).toHaveAttribute("src", /^https:\/\/www\.youtube-nocookie\.com\/embed\/madeUpFilm1\?/);

  await viewerOn(page).getByRole("button", { name: "Next", exact: true }).click();
  await expect(slide(page, "2 of 2")).toBeInViewport();
  await expect(slide(page, "2 of 2").locator("video")).toBeVisible();
  await expect(frames).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expectShut(page, tile(page, FIRST));

  // Closed while YouTube's is the one in view, nothing is left playing.
  await openAt(page, tile(page, FIRST));
  await expect(frames).toHaveCount(1);
  await viewerOn(page).getByRole("button", { name: "Close", exact: true }).click();
  await expectShut(page, tile(page, FIRST));
  await expect(frames).toHaveCount(0);
});

test("the featured film plays on its service's page, with the rest a link away", async ({ page }) => {
  await page.goto(SERVICE);
  await expect(tiles(page)).toHaveCount(1);
  await openAt(page, tile(page, FIRST));
  await expect(slide(page, "1 of 1")).toBeInViewport();
  await page.keyboard.press("Escape");
  await expectShut(page, tile(page, FIRST));

  await page.getByRole("link", { name: "View all wedding films →", exact: true }).click();
  // A dev server may have the page to compile first.
  await expect(page).toHaveURL(GALLERY, { timeout: 60_000 });
  await expect(tiles(page)).toHaveCount(3);
});

// ── Where the words stand ──

// Words to put on a tile in place of its own.
const WORDS: Record<string, { title: string; line: string } | undefined> = {
  "its own words": undefined,
  "a title and a line that wrap": {
    title: "The Long Weekend We All Walked Down to the River and Stayed Until the Lanterns Went Out",
    line: "Alexandria & Christopher · The Old Stone Mill and Gardens at Fernhill, Upper Marlborough, Maryland · 2025",
  },
  "one long word": { title: "A".repeat(40), line: "b".repeat(40) },
};

// What's wrong with where a tile's words, play mark and length stand.
const misplaced = (one: Locator, words: { title: string; line: string } | undefined) =>
  one.evaluate((el, words) => {
    const spans = [...el.querySelectorAll("span")];
    const said = spans.find((span) => /^(?:Play|Watch) the film: $/.test(span.textContent!))!;
    const title = said.nextElementSibling!;
    const line = title.nextElementSibling;
    if (words) {
      title.textContent = words.title;
      if (line) line.textContent = words.line;
    }
    // Text can stick out of its own box, so its words are measured.
    const inked = (of: Element) => {
      const range = document.createRange();
      range.selectNodeContents(of);
      return range.getBoundingClientRect();
    };
    const box = el.getBoundingClientRect();
    const play = el.querySelector("svg")!.parentElement!.getBoundingClientRect();
    const length = spans.find((span) => /^\d+:\d\d$/.test(span.textContent!))?.getBoundingClientRect();
    const shade = [...el.querySelectorAll("*")].find((part) => getComputedStyle(part).backgroundImage.includes("gradient("))!.getBoundingClientRect();
    const meet = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    const inside = (a: DOMRect) => a.left >= box.left && a.right <= box.right + 0.5 && a.top >= box.top && a.bottom <= box.bottom + 0.5;

    const wrong: string[] = [];
    for (const [name, rect] of [["title", inked(title)] as const, ...(line ? [["line", inked(line)] as const] : [])]) {
      if (meet(rect, play)) wrong.push(`the ${name} meets the play mark`);
      if (length && meet(rect, length)) wrong.push(`the ${name} meets the length`);
      if (!inside(rect)) wrong.push(`the ${name} leaves the tile`);
      if (rect.top < shade.top + 40 || rect.bottom > shade.bottom) wrong.push(`the ${name} isn't on the shade`);
    }
    if (!inside(play)) wrong.push("the play mark leaves the tile");
    if (box.height < (box.width * 9) / 16 - 1) wrong.push("the tile is shorter than 16:9");
    return wrong;
  }, words);

test("a tile's words, play mark and length never meet, at any width", async ({ page, isMobile }) => {
  test.skip(isMobile, "it sets the widths itself, a phone's among them");
  for (const path of [GALLERY, SERVICE]) {
    for (const [what, words] of Object.entries(WORDS)) {
      await page.goto(path);
      await expect(tiles(page).first()).toBeVisible();
      for (const width of [320, 390, 768, 1024, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        for (const [i, one] of (await tiles(page).all()).entries()) {
          expect(await misplaced(one, words), `${path}, film ${i + 1}, ${what}, at ${width}px`).toEqual([]);
        }
        await expectFitsScreen(page);
      }
    }
  }
});

test("on a wide screen the featured film is as tall as the two beside it", async ({ page, isMobile }) => {
  test.skip(isMobile, "a phone has them one under another");
  await page.goto(GALLERY);
  const [first, second, third] = await Promise.all((await tiles(page).all()).map((one) => one.boundingBox()));
  expect(first!.width).toBeGreaterThan(second!.width * 1.9);
  expect(Math.abs(first!.y - second!.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(first!.y + first!.height - (third!.y + third!.height))).toBeLessThanOrEqual(1);
});

test("the words stand in front of their shade", async ({ page }) => {
  // No scan can tell: axe doesn't judge words over a picture.
  await page.goto(GALLERY);
  for (const one of await tiles(page).all()) {
    await one.scrollIntoViewIfNeeded();
    const order = await one.evaluate((el) => {
      const [title, line] = [...el.querySelectorAll("span")].filter((span) => /^(?:Play|Watch) the film: $/.test(span.textContent!)).flatMap((said) => [said.nextElementSibling!, said.nextElementSibling!.nextElementSibling!]);
      const play = el.querySelector("svg")!.parentElement!;
      return [title, line, play].map((part) => {
        const { left, top, width, height } = part.getBoundingClientRect();
        const here = document.elementsFromPoint(left + width / 2, top + height / 2);
        const at = here.findIndex((found) => part.contains(found));
        const shade = here.findIndex((found) => getComputedStyle(found).backgroundImage.includes("gradient("));
        return at >= 0 && shade > at;
      });
    });
    expect(order, await one.innerText()).toEqual([true, true, true]);
  }
});

test("a picture that can't be loaded leaves words in its place, clear of the title", async ({ page }) => {
  await page.route("**/_next/image**", (route) => route.abort());
  await page.goto(GALLERY);
  for (const title of [FIRST, "Quinn & Avery", "Jules & Remy"]) {
    const one = tile(page, title);
    await one.scrollIntoViewIfNeeded();
    const missing = one.getByText("Thumbnail unavailable", { exact: true });
    await expect(missing, title).toBeVisible();
    await expect(one.locator("img"), title).toHaveCount(0);
    const [above, below] = [await missing.boundingBox(), await one.getByText(title, { exact: true }).boundingBox()];
    expect(above!.y + above!.height, title).toBeLessThanOrEqual(below!.y);
  }
});
