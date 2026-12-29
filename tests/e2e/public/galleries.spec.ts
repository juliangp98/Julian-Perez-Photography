import type { Locator, Page } from "@playwright/test";
import { sitemapPaths } from "../support/links";
import { expectTall } from "../support/looks";
import { phoneMenu } from "../support/menu";
import { tag } from "../support/page-tags";
import { structured } from "../support/structured-data";
import { SITE_URL } from "../../../src/lib/site-settings-data";
import { publicPaths } from "./support/pages";
import { expectAskedAsDrawn } from "./support/photo-widths";
import { test, expect } from "./support/test";

// A gallery's page with a Studio that has photos: where they stand and how soon
// they come, what fades up, what the keyboard meets, where the page leads, and
// what search engines are told of it. The arithmetic behind the layout, the
// next gallery and the places is in ../gallery-photos.spec.ts. The viewer is in
// viewers.spec.ts, a film's tile in films.spec.ts, a page with nothing on it in
// ../portfolio-placeholder.spec.ts, and what a publish or an outage changes in
// publishing.spec.ts.

// By how many photos the page shows, a cover that isn't one of the gallery's
// own among them (support/studio.ts).
const ONE = "/portfolio/family-celebrations";
const TWO = "/portfolio/portraiture";
const THREE = "/portfolio/family-portraits";
const FIVE = "/portfolio/weddings";
const FORTY = "/portfolio/concerts-performances";
const FILMS = "/portfolio/wedding-films";
const EMPTY = "/portfolio/maternity";
// Its service is hidden.
const NO_SERVICE = "/portfolio/pet";

const photosOn = (page: Page) => page.getByRole("main").getByRole("button", { name: /^Open photo / });

// Opened for a visitor who asks for less motion, so nothing is measured on its
// way up.
async function openStill(page: Page, path: string) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(path);
}

// Where each of these stands on the page, to the pixel, all read at once.
const placesOf = (parts: Locator) =>
  parts.evaluateAll((all) =>
    all.map((part) => {
      const box = part.getBoundingClientRect();
      const [left, top, right, bottom] = [box.left, box.top + scrollY, box.right, box.bottom + scrollY].map(Math.round);
      return { left, top, right, bottom };
    }),
  );

// ── Where the photos stand ──

test("up to three photos share a row of one height, as wide as the page or 640px tall", async ({ page, isMobile }) => {
  test.skip(isMobile, "a phone has one column");
  for (const width of [768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [path, count] of [[ONE, 1], [TWO, 2], [THREE, 3]] as const) {
      const what = `${path} at ${width}`;
      await openStill(page, path);
      const places = await placesOf(photosOn(page));
      expect(places, what).toHaveLength(count);
      const [title] = await placesOf(page.getByRole("main").locator("header"));
      expect(places[0].left, what).toBe(title.left);
      expect(new Set(places.map(({ top }) => top)).size, what).toBe(1);
      const feet = places.map(({ bottom }) => bottom);
      expect(Math.max(...feet) - Math.min(...feet), what).toBeLessThanOrEqual(1);
      places.slice(1).forEach(({ left }, i) => expect(left, what).toBeGreaterThan(places[i].right));

      // Each edge is rounded by itself, so a height can be a pixel off.
      const height = feet[0] - places[0].top;
      expect(height, what).toBeLessThanOrEqual(641);
      if (height < 639) expect(Math.abs(places.at(-1)!.right - title.right), what).toBeLessThanOrEqual(1);
    }
  }
});

test("four photos and up stand in three columns, in two on a tablet and in one on a phone, none above the one before it", async ({ page, isMobile }) => {
  const screens = isMobile ? [[page.viewportSize()!.width, 1]] : [[1280, 3], [768, 2]];
  for (const [width, columns] of screens) {
    await page.setViewportSize({ width, height: 900 });
    for (const [path, count] of [[FIVE, 5], [FORTY, 40]] as const) {
      const what = `${path} at ${width}`;
      await openStill(page, path);
      const places = await placesOf(photosOn(page));
      expect(places, what).toHaveLength(count);
      expect(new Set(places.map(({ left }) => left)).size, what).toBe(columns);
      // Columns within half a pixel of each other count as level.
      places.slice(1).forEach(({ top }, i) => expect(top, `${what}, photo ${i + 2}`).toBeGreaterThanOrEqual(places[i].top - 1));
      // What comes next starts under the longest column.
      const [after] = await placesOf(page.locator("#after-photos"));
      expect(after.top, what).toBeGreaterThan(Math.max(...places.map(({ bottom }) => bottom)));
    }
  }
});

test("no photo is cropped", async ({ page, isMobile }) => {
  const [WIDE, TALL] = [1600 / 1067, 1067 / 1600];
  for (const width of isMobile ? [page.viewportSize()!.width] : [768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [path, shapes] of [
      [ONE, [WIDE]],
      [TWO, [TALL, WIDE]],
      [THREE, [WIDE, WIDE, TALL]],
      [FIVE, [WIDE, WIDE, TALL, WIDE, WIDE]],
    ] as const) {
      await openStill(page, path);
      const places = await placesOf(photosOn(page));
      expect(places, path).toHaveLength(shapes.length);
      places.forEach(({ left, top, right, bottom }, i) =>
        expect((right - left) / (bottom - top), `${path} at ${width}, photo ${i + 1}`).toBeCloseTo(shapes[i], 1),
      );
    }
  }
});

test("a gallery with photos and a film shows both, the film last, and a cover that's one of its photos once", async ({ page }) => {
  await openStill(page, FORTY);
  const photos = photosOn(page);
  await expect(photos).toHaveCount(40);
  await expect(photos.nth(1)).toHaveAccessibleName("Open photo 2 of 40: A band on stage, song 2");
  // The same photo as the first.
  await expect(photos.last()).toHaveAccessibleName("Open photo 40 of 40: A band on stage, song 1");

  const [film, ...others] = await placesOf(page.getByRole("main").getByRole("button", { name: /^Play the film: / }));
  expect(others).toEqual([]);
  expect(film.top).toBeGreaterThan(Math.max(...(await placesOf(photos)).map(({ bottom }) => bottom)));
});

// ── How they come ──

test("the pictures in view as a page opens are asked for at once, the first ahead of everything, and the rest as they come near", async ({ page, isMobile }) => {
  test.skip(isMobile, "the same at every size");
  for (const [path, atOnce] of [[ONE, 1], [FIVE, 3], [FORTY, 3], [FILMS, 1], ["/portfolio", 2]] as const) {
    await page.goto(path);
    const asked = await page.getByRole("main").locator("img").evaluateAll((all) =>
      all.map((img) => [img.getAttribute("loading") === "lazy" ? "later" : "at once", img.getAttribute("fetchpriority")]),
    );
    expect(asked.length, path).toBeGreaterThanOrEqual(atOnce);
    expect(asked, path).toEqual(asked.map((_, i) => [i < atOnce ? "at once" : "later", i === 0 ? "high" : null]));
  }
});

test("each photo is asked for at the width it's drawn", async ({ page, isMobile }) => {
  for (const width of isMobile ? [page.viewportSize()!.width] : [768, 1024, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const path of [ONE, TWO, THREE, FIVE]) {
      await openStill(page, path);
      await expectAskedAsDrawn(photosOn(page).locator("img"), `${path} at ${width}`, 1.25);
    }
  }
});

test("nothing moves as the photos arrive", async ({ page }) => {
  let letGo = () => {};
  const held = new Promise<void>((resolve) => (letGo = resolve));
  await page.route("**/_next/image**", async (route) => {
    await held;
    await route.fallback();
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  // A page isn't loaded while a picture it asked for at once is on its way.
  await page.goto(FIVE, { waitUntil: "domcontentloaded" });
  const photos = photosOn(page);
  // The styles are there.
  await expect(photos.first()).toHaveCSS("cursor", "zoom-in");

  // From the first photo down, since the page's own fonts may still be coming
  // and the title over it is as tall as they make it.
  const standing = async () => {
    const all = [...(await placesOf(photos)), ...(await placesOf(page.locator("#after-photos")))];
    return all.map(({ left, top, right }) => ({ left, right, top: top - all[0].top }));
  };
  const arrived = () =>
    photos.locator("img").evaluateAll((all) => all.filter((img) => (img as HTMLImageElement).naturalWidth > 0).length);
  expect(await arrived()).toBe(0);
  const before = await standing();
  expect(before).toHaveLength(6);
  letGo();
  await expect.poll(arrived).toBeGreaterThanOrEqual(3);
  expect(await standing()).toEqual(before);
});

// ── What fades up ──

// Everything on the page that can't be seen for being clear, by how far below
// the window's edge it starts.
const unseen = (page: Page) =>
  page.getByRole("main").locator("*").evaluateAll((all) =>
    all.filter((el) => getComputedStyle(el).opacity === "0").map((el) => el.getBoundingClientRect().top - innerHeight),
  );

// Keeps, from before the page loads, how far below the window's edge each part
// starts at the moment it's marked to wait, and gives what was kept.
async function marksOf(page: Page) {
  await page.addInitScript(() => {
    const marks: number[] = [];
    Reflect.set(window, "marks", marks);
    new MutationObserver((changes) => {
      for (const { target } of changes) {
        const part = target as HTMLElement;
        if (part.dataset.fadeUp === "below") marks.push(part.getBoundingClientRect().top - innerHeight);
      }
    }).observe(document, { subtree: true, attributeFilter: ["data-fade-up"] });
  });
  return () => page.evaluate(() => Reflect.get(window, "marks") as number[]);
}

// Home's parts, Portfolio's groups and a gallery's photos.
for (const path of ["/", "/portfolio", FORTY]) {
  test(`${path}: what's below the window waits, all of it comes up as it's reached, and nothing on the first screen ever goes`, async ({ page }) => {
    const marks = await marksOf(page);
    await page.goto(path);
    await expect.poll(async () => (await unseen(page)).length).toBeGreaterThan(0);
    for (const below of await unseen(page)) expect(below).toBeGreaterThanOrEqual(0);
    // Half a window at a time, to the end, each step drawn before the next.
    await expect(async () => {
      await page.evaluate(async () => {
        window.scrollBy({ top: innerHeight / 2, behavior: "instant" });
        for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
      });
      expect(await unseen(page)).toEqual([]);
    }).toPass({ intervals: [50], timeout: 20_000 });
    const kept = await marks();
    expect(kept.length).toBeGreaterThan(0);
    for (const below of kept) expect(below).toBeGreaterThanOrEqual(0);
  });

  test(`${path}: nothing waits with less motion, or on paper`, async ({ page }) => {
    await openStill(page, path);
    // Marked, so there is something that could.
    await expect(page.locator("main [data-fade-up]").first()).toBeAttached();
    expect(await unseen(page)).toEqual([]);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    expect((await unseen(page)).length).toBeGreaterThan(0);
    await page.emulateMedia({ reducedMotion: "no-preference", media: "print" });
    expect(await unseen(page)).toEqual([]);
  });
}

test("in a window too short to show the first row, no photo of that row waits", async ({ page, isMobile }) => {
  await openStill(page, FORTY);
  const photos = photosOn(page);
  const [{ top }] = await placesOf(photos);
  const height = Math.floor(top / 2);
  await page.setViewportSize({ width: page.viewportSize()!.width, height });
  await page.reload();
  // The rest are marked by now, all in one go.
  await expect(photos.last()).toHaveAttribute("data-fade-up", "below");
  const places = await placesOf(photos);
  expect(places[0].top).toBeGreaterThan(height);
  const marks = await photos.evaluateAll((all) => all.map((photo) => photo.getAttribute("data-fade-up")));
  expect(marks.filter((_, i) => places[i].top === places[0].top)).toEqual(Array(isMobile ? 1 : 3).fill(null));
});

test("a photo the keyboard reaches before it has come up shows at once", async ({ page }) => {
  await page.goto(FORTY);
  const last = photosOn(page).last();
  await expect(last).toHaveCSS("opacity", "0");
  // It isn't scrolled to, so the focus alone shows it.
  const shown = await last.evaluate((photo: HTMLElement) => {
    photo.focus({ preventScroll: true });
    return getComputedStyle(photo).opacity;
  });
  expect(shown).toBe("1");
});

test.describe("without scripts", () => {
  test.use({ javaScriptEnabled: false });

  test("every photo is there to be seen", async ({ page }) => {
    await page.goto(FORTY);
    const photos = photosOn(page);
    await expect(photos).toHaveCount(40);
    for (const photo of [photos.first(), photos.last()]) await expect(photo).toHaveCSS("opacity", "1");
    await expect(page.locator("main [data-fade-up]")).toHaveCount(0);
  });
});

// ── The keyboard ──

test("the keyboard comes to Skip the photos, then to each photo in the viewer's order", async ({ page }) => {
  await openStill(page, FIVE);
  const main = page.getByRole("main");
  const photos = photosOn(page);
  const skip = main.getByRole("link", { name: "Skip the photos", exact: true });
  const before = await placesOf(photos);

  // The last stop over the photos.
  await main.getByRole("link", { name: "Packages and pricing", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(skip).toBeFocused();
  // On the first photo's corner, with room for a finger, and nothing moved for
  // it.
  await expectTall(skip);
  // It's there a frame after the focus is: with less motion every change still
  // takes a moment (globals.css). Until then it's above the photo, and on a
  // phone already right of its edge.
  await expect.poll(async () => (await placesOf(skip))[0].top).toBeGreaterThanOrEqual(before[0].top);
  const [link] = await placesOf(skip);
  expect(link.left).toBeGreaterThanOrEqual(before[0].left);
  expect(link.right).toBeLessThan(before[0].right);
  expect(link.bottom).toBeLessThan(before[0].bottom);
  expect(await placesOf(photos)).toEqual(before);

  for (const [i, photo] of (await photos.all()).entries()) {
    await page.keyboard.press("Tab");
    await expect(photo).toBeFocused();
    await expect(photo).toHaveAccessibleName(new RegExp(`^Open photo ${i + 1} of 5: `));
  }
});

test("Skip the photos leads past them, clear of the menu", async ({ page }) => {
  await openStill(page, FIVE);
  const main = page.getByRole("main");
  await main.getByRole("link", { name: "Skip the photos", exact: true }).focus();
  await page.keyboard.press("Enter");
  const after = page.locator("#after-photos");
  await expect(after).toBeFocused();
  await expect(after).toBeInViewport();
  const menu = (await phoneMenu(page).header.boundingBox())!;
  expect((await after.boundingBox())!.y).toBeGreaterThanOrEqual(menu.y + menu.height);
  // Pressed again from the top, with the address naming the place already.
  await expect(page).toHaveURL(/#after-photos$/);
  await main.getByRole("link", { name: "Skip the photos", exact: true }).focus();
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(after).not.toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(after).toBeInViewport();
  await expect(after).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(main.getByRole("link", { name: "Start an inquiry", exact: true })).toBeFocused();
});

// ── Where the page leads ──

test("every gallery has one way to write, and leads to its prices, its questions and the next gallery with work", async ({ page, isMobile }) => {
  test.skip(isMobile, "the same links at every size");
  // The next one goes by the order Portfolio lists them in, going round.
  for (const [path, inquire, places] of [
    [FIVE, "/inquire?service=weddings", ["/services/weddings", "/questionnaire/weddings", FILMS]],
    [FILMS, "/inquire?service=wedding-films", ["/services/wedding-films", "/questionnaire/wedding-films", TWO]],
    [EMPTY, "/inquire?service=maternity", ["/services/maternity", "/questionnaire/maternity", THREE]],
    [NO_SERVICE, "/inquire", ["/faq", FORTY]],
    [FORTY, "/inquire?service=concerts-performances", ["/services/concerts-performances", "/questionnaire/concerts-performances", FIVE]],
  ] as const) {
    await page.goto(path);
    const main = page.getByRole("main");
    const write = main.locator('a[href^="/inquire"]');
    await expect(write, path).toHaveText(["Start an inquiry"]);
    await expect(write, path).toHaveAttribute("href", inquire);
    const next = main.getByRole("navigation", { name: "Where to next" }).getByRole("link");
    expect(await next.evaluateAll((links) => links.map((link) => link.getAttribute("href"))), path).toEqual(places);
    // Its prices are at the top too, unless its service is hidden.
    const prices = main.getByRole("link", { name: "Packages and pricing", exact: true });
    await expect(prices, path).toHaveCount(path === NO_SERVICE ? 0 : 1);
  }
});

// ── What search engines are told ──

test("search engines are asked to skip the galleries with nothing on their page, which stay on the site", async ({ request, isMobile }) => {
  test.skip(isMobile, "no page is drawn");
  const read = async (path: string) => {
    const res = await request.get(path);
    expect(res.status(), path).toBe(200);
    return res.text();
  };
  const listed = sitemapPaths(await read("/sitemap.xml"));
  const portfolio = await read("/portfolio");
  const withPhotos = [ONE, TWO, THREE, FIVE, FORTY];
  const galleries = publicPaths().filter((path) => path.startsWith("/portfolio/"));
  expect(galleries).toEqual(expect.arrayContaining([...withPhotos, FILMS, EMPTY, NO_SERVICE]));
  for (const path of galleries) {
    const html = await read(path);
    const hasWork = path === FILMS || withPhotos.includes(path);
    expect.soft(listed.includes(path), `${path} on the sitemap`).toBe(hasWork);
    expect.soft(tag(html, "robots"), path).toBe(hasWork ? "index, follow" : "noindex, follow");
    // Google's own line comes from the layout, and would say to list it.
    expect.soft(tag(html, "googlebot") === undefined, `${path} has no line of Google's own`).toBe(!hasWork);
    expect.soft(portfolio.includes(` href="${path}"`), `${path} linked from Portfolio`).toBe(true);
    const { BreadcrumbList = [], ImageGallery = [] } = structured(html);
    expect.soft(BreadcrumbList, `${path}: the way to it`).toHaveLength(1);
    expect.soft(ImageGallery, `${path}: its photos`).toHaveLength(withPhotos.includes(path) ? 1 : 0);
  }
});

test("search engines are told the way to a gallery and each of its photos, the cover first", async ({ request, isMobile }) => {
  test.skip(isMobile, "no page is drawn");
  const { BreadcrumbList, ImageGallery } = structured(await (await request.get(FIVE)).text());
  expect(BreadcrumbList[0].itemListElement).toEqual([
    { "@type": "ListItem", position: 1, name: "Portfolio", item: `${SITE_URL}/portfolio` },
    { "@type": "ListItem", position: 2, name: "Weddings" },
  ]);
  expect(ImageGallery[0]).toMatchObject({ name: "Weddings Photography", url: `${SITE_URL}${FIVE}` });
  const photos = ImageGallery[0].image as { contentUrl: string; description?: string }[];
  expect(photos.map(({ description }) => description)).toEqual([
    "A couple laughing in the rain",
    "A couple saying their vows on a lawn",
    "A first dance under string lights",
    "A long table set for dinner",
    // Nobody has described this one.
    undefined,
  ]);
  for (const { contentUrl } of photos) expect(contentUrl).toMatch(/^https:\/\/cdn\.sanity\.io\//);
});
