import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./support/test";
import {
  closeButton,
  drawBackFirst,
  expectBackLeaves,
  expectShut,
  expectStaysOpen,
  goBack,
  leftToBrowser,
  openAt,
  pastDoubleClick,
  slide,
  swipeBack,
  viewerOn,
} from "./support/viewer";
import { belowMenu } from "../support/menu";
import { expectFitsScreen } from "../support/page-width";

// The films, on their gallery and on their service's page: what each tile says,
// that its words and its play mark never meet, and how a film plays in the
// viewer: alone, with its words and the way to its prices under it, until Back
// shuts it. film-view.spec.ts holds which films show and how a title is read.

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

// YouTube's player, wherever it is on the page.
const youtube = (page: Page) => page.locator('iframe[src*="youtube"]');
// From an open film to what one costs.
const pricesLink = (page: Page, words = "Film packages and pricing") => viewerOn(page).getByRole("link", { name: words, exact: true });

test("a film opens alone, with its words under it, and stops as it's closed", async ({ page }) => {
  await page.goto(GALLERY);
  await openAt(page, tile(page, FIRST));
  const first = slide(page, FIRST);
  await expect(first).toBeInViewport();
  await expect(youtube(page)).toHaveCount(1);
  await expect(youtube(page)).toHaveAttribute("src", /^https:\/\/www\.youtube-nocookie\.com\/embed\/madeUpFilm1\?(?=.*\bautoplay=1\b)(?=.*\bplaysinline=1\b)/);
  await expect(youtube(page)).toHaveAttribute("title", FIRST);
  await expect(first.getByRole("heading")).toHaveText([FIRST]);
  await expect(first.getByRole("paragraph")).toHaveText([
    "Wedding Films",
    "Robin & Sage · Fernhill Barn · 2025 · 6:12",
    "An outdoor ceremony and a long dinner.",
  ]);

  // There's no way from it to another film, or to itself again.
  await expect(viewerOn(page).getByRole("button")).toHaveText(["Close"]);
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(600);
  await expect(first).toBeInViewport({ ratio: 0.99 });
  await expect(youtube(page)).toHaveCount(1);
  // Two fingers across a Mac's trackpad, beside the film, stay its own Back.
  await page.mouse.move(20, 120);
  expect(await leftToBrowser(page, "wheel", () => page.mouse.wheel(-100, 0))).toBe(true);

  await closeButton(page).click();
  await expectShut(page, tile(page, FIRST));
  await expect(youtube(page)).toHaveCount(0);
});

test("a film from a file plays by itself in the browser's own player, and with no description says only the rest", async ({ page }) => {
  await page.goto(GALLERY);
  const pressed = tile(page, "Quinn & Avery");
  await openAt(page, pressed);
  const film = slide(page, "Quinn & Avery");
  const video = film.locator("video");
  await expect(video).toBeVisible();
  await expect(video).toHaveAccessibleName("Quinn & Avery");
  await expect(video).toHaveAttribute("src", "https://abc123.public.blob.vercel-storage.com/wedding-films/quinn-and-avery.mp4");
  await expect(video).toHaveJSProperty("autoplay", true);
  await expect(video).toHaveJSProperty("playsInline", true);
  await expect(video).toHaveJSProperty("controls", true);
  await expect(video).toHaveAttribute("poster", /[?&]w=1200\b/);
  await expect(film.getByRole("paragraph")).toHaveText(["Wedding Films", "The Old Mill · 2025 · 4:15"]);
  await page.keyboard.press("Escape");
  await expectShut(page, pressed);
});

test("a press on a film's title leaves it open, and one beside the film shuts it", async ({ page }) => {
  await page.goto(GALLERY);
  const pressed = tile(page, FIRST);
  await openAt(page, pressed);
  await expect(slide(page, FIRST)).toBeInViewport();
  await pastDoubleClick(page);
  await slide(page, FIRST).getByRole("heading").click();
  await expectStaysOpen(page, FIRST);
  await page.mouse.click(20, 120);
  await expectShut(page, pressed);
});

test("the featured film plays on its service's page, with the rest a link away", async ({ page }) => {
  await page.goto(SERVICE);
  await expect(tiles(page)).toHaveCount(1);
  await openAt(page, tile(page, FIRST));
  await expect(slide(page, FIRST)).toBeInViewport();
  await page.keyboard.press("Escape");
  await expectShut(page, tile(page, FIRST));

  await page.getByRole("link", { name: "View all wedding films →", exact: true }).click();
  // A dev server may have the page to compile first.
  await expect(page).toHaveURL(GALLERY, { timeout: 60_000 });
  await expect(tiles(page)).toHaveCount(3);
});

test("the keyboard meets Close before the film, and goes back to it from inside YouTube's player, where Escape isn't heard", async ({ page }) => {
  await page.goto(GALLERY);
  await openAt(page, tile(page, FIRST));
  await expect(youtube(page)).toHaveCount(1);
  await page.keyboard.press("Tab");
  await expect(closeButton(page)).toBeFocused();
  // Put there and not by Tab, which passes over the empty page the player is
  // here.
  await youtube(page).focus();
  await expect(youtube(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);
  await expect(slide(page, FIRST)).toBeInViewport();
  await page.keyboard.press("Shift+Tab");
  await expect(closeButton(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expectShut(page, tile(page, FIRST));
});

test("on a phone held sideways the whole film is in view under Close, and its words are a scroll away", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto(GALLERY);
  await openAt(page, tile(page, FIRST));
  await expect(youtube(page)).toBeInViewport({ ratio: 0.99 });
  const [close, film] = [(await closeButton(page).boundingBox())!, (await youtube(page).boundingBox())!];
  expect(film.y).toBeGreaterThanOrEqual(close.y + close.height);

  // Beside the film, since YouTube's player keeps what's over it.
  await page.mouse.move(60, 200);
  await page.mouse.wheel(0, 600);
  await expect(pricesLink(page)).toBeInViewport({ ratio: 0.99 });
  await expect(closeButton(page)).toBeInViewport({ ratio: 0.99 });
});

test("on a wide screen a film stands just under the bar with its title in view, and a very low window still shows all of it", async ({ page, isMobile }) => {
  test.skip(isMobile, "it sets the sizes itself");
  await page.goto(GALLERY);
  await openAt(page, tile(page, FIRST));
  const film = async () => (await youtube(page).boundingBox())!;
  for (const [width, height] of [[1280, 720], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    // 8px under it, and it's 72px tall.
    await expect.poll(async () => Math.abs((await film()).y - 80), `at ${width}x${height}`).toBeLessThanOrEqual(1);
    await expect(slide(page, FIRST).getByRole("heading")).toBeInViewport({ ratio: 0.99 });
  }
  // A laptop's window, zoomed far in.
  await page.setViewportSize({ width: 320, height: 180 });
  await expect.poll(async () => (await film()).width).toBeLessThan(320);
  expect((await film()).width).toBeGreaterThan(150);
  await expect(youtube(page)).toBeInViewport({ ratio: 0.99 });
});

test("where a film's title and its prices link don't fit side by side, the link goes under it and the title keeps to its line", async ({ page }) => {
  await page.setViewportSize({ width: 780, height: 280 });
  await page.goto(GALLERY);
  await openAt(page, tile(page, FIRST));
  const title = slide(page, FIRST).getByRole("heading");
  // Beside the link, its long word would be broken in two.
  await title.evaluate((el) => {
    el.textContent = "A Wholly Unexpected Day";
  });
  const line = await title.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
  await expect(async () => {
    const [words, link] = [(await title.boundingBox())!, (await pricesLink(page).boundingBox())!];
    expect(words.height).toBeLessThan(line * 1.5);
    expect(link.y).toBeGreaterThanOrEqual(words.y + words.height);
  }).toPass({ timeout: 10_000 });
});

for (const [path, before] of [[GALLERY, "/portfolio"], [SERVICE, "/services"]] as const) {
  test(`on ${path} Back shuts the film and stays, and the next one leaves`, async ({ page }) => {
    await page.goto(before);
    await page.goto(path);
    await openAt(page, tile(page, FIRST));
    await expect(youtube(page)).toHaveCount(1);

    await goBack(page);
    await expectShut(page, tile(page, FIRST));
    await expect(youtube(page)).toHaveCount(0);
    await expect(page).toHaveURL(path);
    await expectBackLeaves(page, before);
  });
}

test("a swipe back that has drawn the page already shuts a film at once and stops it, and the next Back leaves", async ({ page }) => {
  await drawBackFirst(page);
  await page.goto("/portfolio");
  await page.goto(GALLERY);
  await openAt(page, tile(page, FIRST));
  await expect(youtube(page)).toHaveCount(1);
  expect(await swipeBack(page)).toBe(true);
  await expect(youtube(page)).toHaveCount(0);
  await expect(page.locator("[inert]")).toHaveCount(0);
  await expectShut(page, tile(page, FIRST));
  await expect(page).toHaveURL(GALLERY);
  await expectBackLeaves(page, "/portfolio");
});

test("from the films an open one's prices link goes to their page, and one Back is the films with nothing playing", async ({ page }) => {
  await page.goto("/portfolio");
  await page.goto(GALLERY);
  await openAt(page, tile(page, FIRST));
  await pricesLink(page).click();
  await expect(page).toHaveURL(SERVICE, { timeout: 60_000 });
  // At its top, with nothing over it or held from the visitor.
  await expect(viewerOn(page)).toHaveCount(0);
  await expect(page.locator("[inert]")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);

  await goBack(page);
  await expect(page).toHaveURL(GALLERY);
  await expect(tiles(page)).toHaveCount(3);
  await expect(viewerOn(page)).toHaveCount(0);
  await expect(youtube(page)).toHaveCount(0);
  await expectBackLeaves(page, "/portfolio");
});

test("on their own page it shuts the film and goes to the packages, at the same address, and in a new tab leaves it playing", async ({ page }) => {
  await page.goto("/services");
  await page.goto(SERVICE);
  await openAt(page, tile(page, FIRST));
  const [tab] = await Promise.all([page.context().waitForEvent("page"), pricesLink(page).click({ modifiers: ["ControlOrMeta"] })]);
  await tab.close();
  await expect(youtube(page)).toHaveCount(1);

  await pricesLink(page).click();
  const packages = page.locator("#packages");
  await expectShut(page, packages);
  await expect(youtube(page)).toHaveCount(0);
  await expect(page).toHaveURL(SERVICE);
  // They start just under the menu, and stay there.
  for (const wait of [0, 500]) {
    await page.waitForTimeout(wait);
    await expect.poll(() => belowMenu(page, packages)).toBeGreaterThanOrEqual(0);
    await expect.poll(() => belowMenu(page, packages)).toBeLessThan(60);
  }
  await expectBackLeaves(page, "/services");
});

test("in a gallery of photos an open film's prices link is that gallery's own", async ({ page }) => {
  await page.goto("/portfolio/concerts-performances");
  await openAt(page, tile(page, "One Night in November"));
  await expect(pricesLink(page, "Packages and pricing")).toHaveAttribute("href", "/services/concerts-performances");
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

test("a film YouTube has no large still of shows its smaller one, on its tile and on its gallery's card, without the bands over and under it", async ({ page }) => {
  // The smaller one as YouTube makes it: the picture between two black bands.
  const banded = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360"><rect width="480" height="360"/><rect y="45" width="480" height="270" fill="#a39a8c"/></svg>`;
  await page.route("**/_next/image**", (route) => {
    const address = decodeURIComponent(route.request().url());
    if (address.includes("maxresdefault")) return route.fulfill({ status: 404, body: "" });
    if (address.includes("hqdefault")) return route.fulfill({ contentType: "image/svg+xml", body: banded });
    return route.fallback();
  });
  for (const [path, shown] of [
    [GALLERY, tile(page, FIRST)],
    ["/portfolio", page.getByRole("main").locator(`a[href="${GALLERY}"]`)],
  ] as const) {
    await page.goto(path);
    await shown.scrollIntoViewIfNeeded();
    const still = shown.locator("img");
    await expect(still, path).toHaveAttribute("src", /hqdefault/);
    await expect.poll(() => still.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth), path).toBeGreaterThan(0);
    await expect(shown.getByText("Thumbnail unavailable"), path).toHaveCount(0);
    // The picture's own part of the file, drawn to fill the box and past it.
    const spare = await still.evaluate((img) => {
      const [drawn, box] = [img.getBoundingClientRect(), img.parentElement!.getBoundingClientRect()];
      const scale = Math.max(drawn.width / 480, drawn.height / 360);
      const middle = drawn.top + drawn.height / 2;
      return { over: box.top - (middle - 135 * scale), under: middle + 135 * scale - box.bottom };
    });
    expect(spare.over, path).toBeGreaterThan(0);
    expect(spare.under, path).toBeGreaterThan(0);
  }
});
