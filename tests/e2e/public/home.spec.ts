import type { Page, Route } from "@playwright/test";
import { expectTall } from "../support/looks";
import { LISTS, belowMenu, openPhoneMenu, phoneMenu, pointAtList } from "../support/menu";
import { painted, readContrast, tooFaint } from "./support/contrast";
import { menuGroups, pageGroups } from "./support/menu-names";
import { fileOf, publicStudio, type Photo } from "./support/studio";
import { test, expect } from "./support/test";
import { siteSettingsFallback } from "../../../src/lib/site-settings-data";

// The photo Home opens on, and the menu, which is glass over it: where the photo
// stands and how it comes, that the menu can be read over any photo at all, and
// when it's solid instead. Then the parts under it. Which file a screen asks for
// and where the focus circle comes to are worked out in ../home-photo.spec.ts,
// and Home with no photo is in ../site-images.spec.ts and, with recent work to
// show, in publishing.spec.ts. Its recent work is in session-cards.spec.ts, its
// journal post in studio-pages.spec.ts, and what fades up in galleries.spec.ts.

const HOME = publicStudio().find((doc) => doc._id === "siteSettings")!.heroImage as Photo;
const [, WIDTH, HEIGHT] = /-(\d+)x(\d+)$/.exec(fileOf(HOME))!.map(Number);
const isHomePhoto = (url: URL) => url.href.includes(fileOf(HOME));

const photoOn = (page: Page) => page.locator("[data-home-photo]");
const headline = (page: Page) => page.getByRole("heading", { level: 1 });
// Its words, and not the arrows beside two of them.
const menuWords = (page: Page) => page.getByRole("banner").locator("a:visible, button:visible").filter({ hasText: /\S/ });
// The part of the page under this title.
const partOf = (page: Page, title: string) =>
  page.getByRole("main").locator("section").filter({ has: page.getByRole("heading", { level: 2, name: title, exact: true }) });

// ── Photos to read the menu over ──

const drawing = (inside: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" width="${WIDTH}" height="${HEIGHT}">${inside}</svg>`;
const all = (fill: string) => `<rect width="100%" height="100%" fill="${fill}"/>`;

// Nothing is darker than black, so what reads over it reads over any photo.
const PHOTOS = {
  black: drawing(all("#000")),
  white: drawing(all("#fff")),
  striped: drawing(
    `<pattern id="stripes" width="40" height="40" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">${all("#fff")}<rect width="20" height="40"/></pattern>${all("url(#stripes)")}`,
  ),
};

const hang = (page: Page, photo: string) =>
  page.route(isHomePhoto, (route) => route.fulfill({ contentType: "image/svg+xml", body: photo }));

// Keeps the photo waiting until it's let go, and then does this with it.
async function hold(page: Page, then: (route: Route) => Promise<void>) {
  let letGo = () => {};
  const held = new Promise<void>((resolve) => (letGo = resolve));
  await page.route(isHomePhoto, async (route) => {
    await held;
    await then(route);
  });
  return letGo;
}

const hasCome = (page: Page) => photoOn(page).locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth > 0);

// Opened for a visitor who asks for less motion, so nothing is read on its way.
async function openHome(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect.poll(() => hasCome(page)).toBe(true);
}

// A desktop's window with room under the photo for the whole headline. In a
// lower one its last line's box runs just past the window's foot.
const ROOM_FOR_HEADLINE = { width: 1280, height: 1080 };

// How the bar is drawn: `glass` over the photo, `solid` with its line, or
// `plain`, as on every other page.
const barOn = (page: Page) =>
  page.getByRole("banner").evaluate((bar) => {
    const { backgroundColor, borderBottomColor } = getComputedStyle(bar);
    const { display, opacity } = getComputedStyle(bar.querySelector(".menu-glass")!);
    const clear = "rgba(0, 0, 0, 0)";
    const shows = display !== "none" && opacity !== "0";
    if (shows) return backgroundColor === clear && borderBottomColor === clear ? "glass" : "between two";
    if (backgroundColor === getComputedStyle(document.body).backgroundColor && borderBottomColor !== clear) return "solid";
    return display === "none" ? "plain" : "between two";
  });
const expectBar = (page: Page, look: "glass" | "solid" | "plain", message?: string) =>
  expect.poll(() => barOn(page), { message }).toBe(look);

// The page as it's drawn by a browser that doesn't know this line of a style,
// nor says it does when it's asked.
const without = (page: Page, line: string) =>
  page.route(/\.css(?:\?|$)/, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replaceAll(line, `no-${line}`) });
  });

// ── The menu can be read ──

for (const [name, photo] of Object.entries(PHOTOS)) {
  const past = name === "black" ? "down the whole page" : "until the photo has gone";
  test(`the menu can be read over a ${name} photo, ${past}`, async ({ page }) => {
    await hang(page, photo);
    await openHome(page);
    await expectBar(page, "glass");
    const { height } = (await photoOn(page).boundingBox())!;
    const last = name === "black" ? await page.evaluate(() => document.documentElement.scrollHeight - innerHeight) : height;
    const faint: string[] = [];
    for (let down = 0; down < last + 60; down += 60) {
      await page.evaluate((top) => window.scrollTo({ top, behavior: "instant" }), down);
      faint.push(...(await tooFaint(menuWords(page), `${down}px down`)));
    }
    expect(faint).toEqual([]);
  });
}

test("a tenth less of the page's color and the site's name is too faint over black, which the reading tells", async ({ page }) => {
  await hang(page, PHOTOS.black);
  await openHome(page);
  await page.addStyleTag({ content: ".menu-glass:nth-child(4) { opacity: 0.8 !important; }" });
  const [name] = await readContrast(menuWords(page));
  expect(name.contrast).toBeLessThan(4.5);
});

test("words the glass is painted over are refused by the reading", async ({ page }) => {
  await openHome(page);
  await page.addStyleTag({ content: "[data-menu] > :not(.menu-glass) { position: static !important; }" });
  await expect(readContrast(menuWords(page))).rejects.toThrow("Something lies over");
});

test("stripes are blurred to gray behind the menu", async ({ page }) => {
  // Left sharp, the darkest of them would be as dark as an all-black photo.
  const nameOver = async (photo: string) => {
    await hang(page, photo);
    await openHome(page);
    return (await readContrast(menuWords(page)))[0].contrast;
  };
  const black = await nameOver(PHOTOS.black);
  expect(await nameOver(PHOTOS.striped)).toBeGreaterThan(black * 1.4);
});

test("the headline can be read where it lies on a black photo", async ({ page, isMobile }) => {
  if (!isMobile) await page.setViewportSize(ROOM_FOR_HEADLINE);
  await hang(page, PHOTOS.black);
  await openHome(page);
  expect((await headline(page).boundingBox())!.y).toBeLessThan((await photoOn(page).boundingBox())!.height);
  expect(await tooFaint(headline(page), "as the page opens")).toEqual([]);
});

for (const [line, look] of [
  ["backdrop-filter", "glass"],
  ["mask-image", "solid"],
] as const) {
  test(`in a browser with no ${line} the menu is ${look}, and it and the headline can still be read`, async ({ page, isMobile }) => {
    if (!isMobile) await page.setViewportSize(ROOM_FOR_HEADLINE);
    await without(page, line);
    await hang(page, PHOTOS.black);
    await openHome(page);
    await expectBar(page, look);
    // With no blur the page's color is all there is, and there's more of it.
    if (look === "glass") await expect(page.locator(".menu-glass").nth(3)).toHaveCSS("opacity", "1");
    expect(await tooFaint(menuWords(page), "as the page opens")).toEqual([]);
    expect(await tooFaint(headline(page), "as the page opens")).toEqual([]);
  });
}

test("with the browser's text at twice its size the menu can be read, its words keep apart, and the page isn't wider", async ({ page, isMobile }) => {
  // The browser's own setting, which the styles' widths in rem go by too.
  const browser = await page.context().newCDPSession(page);
  await browser.send("Page.enable");
  await browser.send("Page.setFontSizes", { fontSizes: { standard: 32 } });
  await hang(page, PHOTOS.black);
  await openHome(page);
  await expect(page.locator("html")).toHaveCSS("font-size", "32px");
  // On a phone the site's name takes a second line, which would lie too low in
  // the glass.
  await expectBar(page, isMobile ? "solid" : "glass");
  const [name, menu, ...others] = await Promise.all((await menuWords(page).all()).map(async (word) => (await word.boundingBox())!));
  expect(others).toEqual([]);
  expect(name.x + name.width).toBeLessThan(menu.x);
  const { width } = page.viewportSize()!;
  expect(menu.x + menu.width).toBeLessThanOrEqual(width);
  expect(await page.getByRole("main").evaluate((main) => main.scrollWidth)).toBeLessThanOrEqual(width);
  expect(await tooFaint(menuWords(page), "as the page opens")).toEqual([]);
});

test("on a phone the site's name is whole on one line, and a longer one from Studio is cut short there, with Menu where it was", async ({ page, isMobile }) => {
  test.skip(!isMobile, "a wider bar has room for it");
  await openHome(page);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expectBar(page, "glass", `${width} wide`);
    // Both read at once, before the page can put its own name back.
    const [now, longer] = await page.getByRole("banner").evaluate(async (bar) => {
      await document.fonts.ready;
      const name = bar.querySelector<HTMLElement>('a[href="/"]')!;
      const menu = bar.querySelector('button[aria-haspopup="dialog"]')!;
      const own = name.textContent;
      const read = (words: string | null) => {
        name.textContent = words;
        const [line, press] = [name.getBoundingClientRect(), menu.getBoundingClientRect()];
        return {
          tall: line.height,
          places: [line.top, line.bottom, press.left, press.right, bar.getBoundingClientRect().height],
          cut: name.scrollWidth - name.clientWidth,
        };
      };
      const both = [read(own), read(`${own}, Films and Everything After`)];
      name.textContent = own;
      return both;
    });
    expect(now.tall, `${width} wide`).toBeLessThan(30);
    expect(now.cut, `${width} wide`).toBe(0);
    expect(Math.max(...longer.places.map((place, i) => Math.abs(place - now.places[i]))), `${width} wide`).toBeLessThan(0.5);
    expect(longer.cut, `${width} wide`).toBeGreaterThan(20);
  }
});

// ── When it's solid, and when it's plain ──

test("a menu that opens makes the bar solid, and it's glass again once that shuts", async ({ page, isMobile }) => {
  await openHome(page);
  const { close } = phoneMenu(page);
  await expectBar(page, "glass");
  if (isMobile) {
    await openPhoneMenu(page);
    await expectBar(page, "solid");
    await close.click();
    await expectBar(page, "glass");
    return;
  }
  for (const name of LISTS) {
    await pointAtList(page, name);
    await expectBar(page, "solid", name);
    await page.mouse.move(0, 0);
    await expectBar(page, "glass");
  }
});

test("in the glass Inquire still fills under the pointer, and a word's fine line is bronze", async ({ page, isMobile }) => {
  test.skip(isMobile, "a phone has no pointer");
  await openHome(page);
  const inquire = page.getByRole("banner").getByRole("link", { name: "Inquire", exact: true });
  const bronze = await inquire.evaluate((el) => getComputedStyle(el).borderTopColor);
  await inquire.hover();
  await expect(inquire).toHaveCSS("background-color", bronze);
  await expectBar(page, "glass");
  const line = page.locator(".nav-link").first();
  expect(await line.evaluate((el) => getComputedStyle(el, "::after").backgroundColor)).toBe(bronze);
});

test("the bar is solid for a visitor who asks for more contrast, or for less transparency", async ({ page }) => {
  await openHome(page);
  await expectBar(page, "glass");
  await page.emulateMedia({ contrast: "more" });
  await expectBar(page, "solid");
  await page.emulateMedia({ contrast: "no-preference" });
  await expectBar(page, "glass");

  const browser = await page.context().newCDPSession(page);
  await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: "reduce" }] });
  expect(await page.evaluate(() => matchMedia("(prefers-reduced-transparency: reduce)").matches)).toBe(true);
  await expectBar(page, "solid");
});

test("only Home has the glass: the next page is plain, and Back and the site's name bring it again", async ({ page }) => {
  await openHome(page);
  await expectBar(page, "glass");
  await page.getByRole("main").getByRole("link", { name: "See the portfolio", exact: true }).click();
  // A dev server may have the page to compile first.
  await expect(page).toHaveURL("/portfolio", { timeout: 60_000 });
  await expect(headline(page)).toHaveText("Portfolio");
  await expectBar(page, "plain");
  await page.goBack();
  await expect(page).toHaveURL("/");
  await expectBar(page, "glass");
  await page.goForward();
  await expect(page).toHaveURL("/portfolio");
  await expectBar(page, "plain");
  await page.getByRole("banner").locator('a[href="/"]').click();
  await expect(page).toHaveURL("/");
  await expectBar(page, "glass");
});

test("the menu is one height on every page, and the page starts at its foot", async ({ page, isMobile }) => {
  const tall = isMobile ? 60 : 72;
  for (const path of ["/", "/portfolio", "/services", "/inquire"]) {
    await page.goto(path);
    const bar = (await page.getByRole("banner").boundingBox())!;
    expect([bar.y, bar.height], path).toEqual([0, tall]);
    expect(await belowMenu(page, page.getByRole("main")), path).toBe(0);
  }
});

// ── The photo ──

test("the photo starts at the top of the window, and leaves the headline a place in it", async ({ page, isMobile }) => {
  // Under about 1,100px wide Inquire is under the headline and not beside it, so
  // on a phone the first screen has the headline's start.
  const screens = isMobile
    ? [[390, 844, 600], [375, 553, 509], [844, 390, 320]]
    : [[1280, 650, 480], [1440, 789, 619], [1920, 1080, 832], [2560, 1300, 832]];
  for (const [width, height, tall] of screens) {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    const what = `${width} by ${height}`;
    expect(await photoOn(page).boundingBox(), what).toEqual({ x: 0, y: 0, width, height: tall });
    const inquire = (await page.getByRole("main").getByRole("link", { name: "Inquire", exact: true }).boundingBox())!;
    const shown = isMobile ? (await headline(page).boundingBox())!.y : inquire.y + inquire.height;
    expect(shown, what).toBeLessThanOrEqual(height);
  }
});

test("the photo is asked for once, ahead of everything, at the width it's drawn or more", async ({ page }) => {
  const asked: URL[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (isHomePhoto(url)) asked.push(url);
  });
  await openHome(page);
  await page.waitForLoadState("networkidle");
  await expect(page.locator(`link[rel="preload"][as="image"][imagesrcset*="${fileOf(HOME)}"]`)).toHaveAttribute("fetchpriority", "high");
  expect(asked).toHaveLength(1);
  const { width, height } = (await photoOn(page).boundingBox())!;
  const drawn = Math.max(width, (height * WIDTH) / HEIGHT) * (await page.evaluate(() => devicePixelRatio));
  expect(Number(asked[0].searchParams.get("w"))).toBeGreaterThanOrEqual(drawn);
});

test("the point the photo is kept on comes clear of the menu", async ({ page, isMobile }) => {
  test.skip(isMobile, "a wide photo has no height to spare on a phone");
  const { x, y } = HOME.hotspot!;
  await hang(page, drawing(`${all("#fff")}<circle cx="${x * WIDTH}" cy="${y * HEIGHT}" r="12" fill="#f00"/>`));
  await openHome(page);
  const { width, height } = (await photoOn(page).boundingBox())!;
  const seen = await painted(page, { x: 0, y: 0, width, height });
  // The first row with any of the dot in it, or -1.
  const top = await seen.evaluate((on) => {
    const { data, width } = on.getImageData(0, 0, on.canvas.width, on.canvas.height);
    return Math.floor(data.findIndex((part, i) => i % 4 === 0 && part - data[i + 1] > 100) / 4 / width);
  });
  expect(top).toBeGreaterThanOrEqual((await page.getByRole("banner").boundingBox())!.height);
});

test("while the photo is on its way the menu and the headline are there, and nothing moves as it comes", async ({ page }) => {
  const letGo = await hold(page, (route) => route.fallback());
  // A page isn't loaded while a picture it asked for at once is on its way.
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expectBar(page, "glass");
  await expect(headline(page)).toBeInViewport();
  expect(await hasCome(page)).toBe(false);
  // The blur in its place is cut to fill the box, as the photo is, and not
  // squeezed into it.
  await expect(photoOn(page).locator("img")).toHaveCSS("background-image", /xMidYMid(?: |%20)slice/);
  const standing = async () => [await photoOn(page).boundingBox(), (await headline(page).boundingBox())!.y];
  const before = await standing();
  letGo();
  await expect.poll(() => hasCome(page)).toBe(true);
  expect(await standing()).toEqual(before);
});

test("a photo that can't be loaded leaves the page as it is with none", async ({ page, isMobile }) => {
  await page.route(isHomePhoto, (route) => route.abort());
  await page.goto("/");
  await expect(photoOn(page)).toHaveCount(0);
  await expectBar(page, "plain");
  expect(await belowMenu(page, headline(page))).toBe(isMobile ? 32 : 64);
});

test("a photo that fails after the window changed which file it wants leaves the page as it is with none, too", async ({ page, isMobile }) => {
  test.skip(isMobile, "a phone wants the largest file whichever way it's held");
  // Says on the photo that the page has begun to wait for it.
  await page.addInitScript(() => {
    const { decode } = HTMLImageElement.prototype;
    HTMLImageElement.prototype.decode = function () {
      this.dataset.waitedFor = "";
      return decode.call(this);
    };
  });
  const letGo = await hold(page, (route) => route.abort());
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(photoOn(page).locator("img")).toHaveAttribute("data-waited-for");
  const larger = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return isHomePhoto(url) && Number(url.searchParams.get("w")) >= 2000;
  });
  await page.setViewportSize({ width: 2000, height: 1000 });
  await larger;
  await expectBar(page, "glass");
  letGo();
  await expect(photoOn(page)).toHaveCount(0);
  await expectBar(page, "plain");
});

test("a browser that can't say when a photo is ready still gets Home, with its photo", async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(HTMLImageElement.prototype, "decode");
  });
  await page.goto("/");
  await expect.poll(() => hasCome(page)).toBe(true);
  await expect(headline(page)).toBeVisible();
});

test("on paper the photo starts under the menu, and the headline under the photo", async ({ page }) => {
  await openHome(page);
  await page.emulateMedia({ media: "print" });
  await expectBar(page, "plain");
  // Its place takes a frame to change, even with less motion asked for.
  await expect.poll(() => belowMenu(page, photoOn(page))).toBe(0);
  const photo = (await photoOn(page).boundingBox())!;
  expect((await headline(page).boundingBox())!.y).toBeGreaterThan(photo.y + photo.height);
});

test.describe("without scripts", () => {
  test.use({ javaScriptEnabled: false });

  test("the photo, the glass over it and the headline are all there", async ({ page }) => {
    await page.goto("/");
    expect((await photoOn(page).boundingBox())!.y).toBe(0);
    await expect(photoOn(page).locator("img")).toBeVisible();
    await expect(page.getByRole("banner")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(page.locator(".menu-glass").first()).toBeVisible();
    await expect(headline(page)).toBeInViewport();
    await expect(partOf(page, "What I photograph")).toHaveCSS("opacity", "1");
  });
});

// ── Under it ──

test("each part of the page comes in its order, with its link across from its title", async ({ page }) => {
  await openHome(page);
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { level: 2 })).toHaveText([
    "Recent work",
    "What I photograph",
    "Latest story",
    "What clients say",
    "Tell me what you’re planning.",
  ]);
  for (const [title, link, href] of [
    ["Recent work", "All galleries", "/portfolio"],
    ["What I photograph", "Services and pricing", "/services"],
    ["Latest story", "Read more stories", "/journal"],
    ["What clients say", "All reviews on Google", siteSettingsFallback.googleProfileUrl!],
  ]) {
    await expect(partOf(page, title).getByRole("link", { name: link, exact: true })).toHaveAttribute("href", href);
  }
  // A row with no title of its own.
  const tops = await Promise.all(
    [partOf(page, "What clients say"), main.getByText("Featured in", { exact: true }), partOf(page, "Tell me what you’re planning.")].map(
      async (part) => (await part.boundingBox())!.y,
    ),
  );
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  await expect(main.getByRole("navigation", { name: "Where to next" }).getByRole("link")).toHaveText([
    /^Services and pricing/,
    /^Plan your session/,
    /^Common questions/,
  ]);
  // Prices are for the pages that explain them.
  expect(await main.innerText()).not.toMatch(/\$\s?\d/);
});

test("a white card for each group names every session on the menu, and those in a row have their lists level", async ({ page, isMobile }) => {
  await openHome(page);
  const part = partOf(page, "What I photograph");
  const groups = await part.getByRole("heading", { level: 3 }).evaluateAll((titles) =>
    titles.map((title) => ({
      title: title.textContent!,
      names: [...title.parentElement!.querySelectorAll("a")].map((link) => link.textContent!),
    })),
  );
  const lists = await part.getByRole("list").evaluateAll((all) => all.map((list) => list.getBoundingClientRect().top));
  expect(new Set(lists).size).toBe(isMobile ? 4 : 1);
  if (isMobile) for (const link of await part.getByRole("listitem").getByRole("link").all()) await expectTall(link);
  // Studio's names in its order (menu-names.spec.ts), with nothing hidden there.
  // A phone's menu has no list, and Services has the same one.
  if (isMobile) await page.goto("/services");
  expect(groups).toEqual(isMobile ? await pageGroups(page, "/services") : await menuGroups(page, "/services"));
});

test("reviews stand three in a row, two on a tablet and one on a phone", async ({ page, isMobile }) => {
  await openHome(page);
  const reviews = partOf(page, "What clients say").locator("figure:visible");
  for (const [width, shown] of isMobile ? [[390, 1]] : [[1280, 3], [768, 2]]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(reviews, `${width} wide`).toHaveCount(shown);
    const tops = await reviews.evaluateAll((all) => all.map((review) => review.getBoundingClientRect().top));
    expect(new Set(tops).size, `${width} wide`).toBe(1);
  }
});
