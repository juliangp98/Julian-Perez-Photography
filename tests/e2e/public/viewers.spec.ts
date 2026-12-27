import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./support/test";
import {
  closeButton,
  drawBackFirst,
  expectBackLeaves,
  expectDarkBehind,
  expectShut,
  expectStaysOpen,
  goBack,
  holdFiles,
  leftToBrowser,
  noIdle,
  openAt,
  pageTime,
  pastDoubleClick,
  refuseFiles,
  scriptsHolding,
  slide,
  swipeBack,
  viewerOn,
} from "./support/viewer";
import { belowMenu } from "../support/menu";

// A gallery's photos in the viewer, and how it's fetched: ahead of a press where
// there's something to open, never where there isn't, and with the screen dark
// from the press when it's late or can't come. Then what stands around a photo,
// which file it comes in, and the browser's Back, which shuts an open photo and
// leaves the gallery only when none is. films.spec.ts plays the films.

const GALLERY = "/portfolio/weddings";
// Forty photos and a film.
const FORTY = "/portfolio/concerts-performances";
// Where the visitor was before it.
const BEFORE = "/portfolio";
// Its five photos, in order, by what each shows. The first is its cover, and the
// last, which nobody has described, goes by the gallery's name.
const COVER = "A couple laughing in the rain";
const VOWS = "A couple saying their vows on a lawn";
const DANCE = "A first dance under string lights";
const PHOTOS = [COVER, VOWS, DANCE, "A long table set for dinner", "Weddings"];
const DIDNT_OPEN = "That didn't open. Reload the page and try again.";
const DIDNT_LOAD = "This photo didn't load.";
// Only in the scripts that bring the viewers' library.
const LIBRARY = "yarl__";

const photo = (page: Page, shows: string) =>
  page.getByRole("main").getByRole("button", { name: `Open photo ${PHOTOS.indexOf(shows) + 1} of 5: ${shows}`, exact: true });
// One of a gallery's, whatever it shows.
const tileOf = (page: Page, place: string) => page.getByRole("main").getByRole("button", { name: new RegExp(`^Open photo ${place}: `) });

const arrow = (page: Page, name: "Previous photo" | "Next photo") => viewerOn(page).getByRole("button", { name, exact: true });
const pictureOf = (page: Page, place: string) => slide(page, place).getByRole("img");

// Opened with nothing left to load but the viewer.
async function openQuiet(page: Page) {
  await noIdle(page);
  await page.goto(GALLERY);
  await page.waitForLoadState("networkidle");
}

// A finger drawn across the middle of the screen, as the browser itself hears
// one. A page is told of a move once a frame, so each has a frame of its own.
async function swipe(page: Page, by: number) {
  const { width, height } = page.viewportSize()!;
  const from = (width - by) / 2;
  const finger = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", x?: number) =>
    finger.send("Input.dispatchTouchEvent", { type, touchPoints: x === undefined ? [] : [{ x, y: height / 2 }] });
  await touch("touchStart", from);
  for (let step = 1; step <= 5; step++) {
    await touch("touchMove", from + (by * step) / 5);
    await page.evaluate(() => new Promise(requestAnimationFrame));
  }
  await touch("touchEnd");
  await finger.detach();
}

test("a photo opens where it was pressed, steps, and closes on the one last seen", async ({ page }) => {
  await page.goto(GALLERY);
  // Each is told from the others by its number, the undescribed one too.
  for (const shows of PHOTOS) await expect(photo(page, shows)).toHaveCount(1);
  const pressed = photo(page, DANCE);
  await openAt(page, pressed);
  await expect(slide(page, "3 of 5")).toBeInViewport();
  await expect(slide(page, "3 of 5").getByRole("img", { name: DANCE })).toBeVisible();
  await arrow(page, "Next photo").click();
  await expect(slide(page, "4 of 5")).toBeInViewport();
  // It stays there while the page behind draws itself again.
  await page.waitForTimeout(1_000);
  await expect(slide(page, "4 of 5")).toBeInViewport();
  await page.keyboard.press("Escape");
  await expectShut(page, tileOf(page, "4 of 5"));

  // By key, and shut by its button. With no other photo seen, the page is as it
  // was left.
  await pressed.focus();
  const scrolled = await page.evaluate(() => scrollY);
  await page.keyboard.press("Enter");
  await expect(slide(page, "3 of 5")).toBeInViewport();
  await closeButton(page).click();
  await expectShut(page, pressed);
  expect(await page.evaluate(() => scrollY)).toBe(scrolled);
});

test("a double click opens a photo and leaves it open, and a press beside it later shuts it", async ({ page }) => {
  await page.goto(GALLERY);
  // The first, since the open photo would cover a tile further in.
  const pressed = photo(page, COVER);
  // Fetched already, so the second click lands on the viewer itself.
  await openAt(page, pressed);
  await expect(slide(page, "1 of 5")).toBeInViewport();
  await page.keyboard.press("Escape");
  await expectShut(page, pressed);

  // The tile's corner, near the top of the screen: the photo is drawn in the
  // middle of it, so that's beside it.
  await pressed.evaluate((el) => window.scrollBy({ top: el.getBoundingClientRect().top - 80, behavior: "instant" }));
  const { x, y } = (await pressed.boundingBox())!;
  await page.mouse.click(x + 5, y + 5);
  await page.waitForTimeout(150);
  // One press, the second of the two: a click counted twice would press twice.
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await pastDoubleClick(page);
  await expect(slide(page, "1 of 5")).toBeInViewport();

  // Nor does a press on the photo shut it, or a drag beside it.
  await pictureOf(page, "1 of 5").click();
  await expectStaysOpen(page, "1 of 5");
  await page.mouse.move(x + 5, y + 5);
  await page.mouse.down();
  await page.mouse.move(x + 5, y + 65);
  await page.mouse.up();
  await expectStaysOpen(page, "1 of 5");

  await page.mouse.click(x + 5, y + 5);
  await expectShut(page, pressed);
});

test("the viewer is fetched before anyone presses, and only where there's something to open", async ({ page }) => {
  const scripts = scriptsHolding(page, LIBRARY);
  for (const path of ["/portfolio/maternity", "/services/weddings", "/portfolio"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(1_000);
    expect(await scripts(), path).toEqual([]);
  }
  await page.goto(GALLERY);
  await expect.poll(async () => (await scripts()).length).toBeGreaterThan(0);
});

test("opened twice, the viewer is fetched once", async ({ page }) => {
  const scripts = scriptsHolding(page, LIBRARY);
  await page.goto(GALLERY);
  for (const name of [VOWS, DANCE]) {
    await openAt(page, photo(page, name));
    await expect(slide(page, name === VOWS ? "2 of 5" : "3 of 5")).toBeInViewport();
    await page.keyboard.press("Escape");
    await expectShut(page, photo(page, name));
  }
  const asked = await scripts();
  expect(asked.length).toBeGreaterThan(0);
  expect(asked).toEqual([...new Set(asked)]);
});

test("pressed before the viewer is there, the screen is dark at once with Close on it, and the photo follows", async ({ page }) => {
  await openQuiet(page);
  const letGo = await holdFiles(page);
  await openAt(page, photo(page, DANCE));
  await expectDarkBehind(page);
  await expect(closeButton(page)).toBeVisible();
  await expect(slide(page, "3 of 5")).toHaveCount(0);

  // The second press of a double click lands on the dark.
  const { width, height } = page.viewportSize()!;
  await page.mouse.click(width / 2, height / 2);
  await expect(viewerOn(page)).toBeVisible();
  // Close is the only stop.
  for (const key of ["Tab", "Tab", "Shift+Tab"]) {
    await page.keyboard.press(key);
    await expect(closeButton(page), key).toBeFocused();
  }

  letGo();
  await expect(slide(page, "3 of 5")).toBeInViewport();
  await expectDarkBehind(page);
  // The viewer's own Close and no other.
  await expect(closeButton(page)).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expectShut(page, photo(page, DANCE));
});

test("closed before the viewer is there, it stays shut when it comes", async ({ page }) => {
  const scripts = scriptsHolding(page, LIBRARY);
  await openQuiet(page);
  const letGo = await holdFiles(page);
  await openAt(page, photo(page, DANCE));
  await page.keyboard.press("Escape");
  await expectShut(page, photo(page, DANCE));
  await openAt(page, photo(page, VOWS));
  await closeButton(page).click();
  await expectShut(page, photo(page, VOWS));

  letGo();
  await expect.poll(async () => (await scripts()).length).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  await expectShut(page, photo(page, VOWS));
});

test("a viewer that can't be loaded says so on the dark, and the next press asks again", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await openQuiet(page);
  const allow = await refuseFiles(page);
  const pressed = photo(page, DANCE);
  await openAt(page, pressed);
  await expect(viewerOn(page).getByRole("alert")).toHaveText(DIDNT_OPEN);
  await expect(closeButton(page)).toBeFocused();
  // Read once it has faded in, since a scan in between reads a paler ground.
  await expect(viewerOn(page)).toHaveCSS("opacity", "1");
  const { violations } = await new AxeBuilder({ page }).include("[role=dialog]").withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(violations).toEqual([]);
  await closeButton(page).click();
  await expectShut(page, pressed);

  await allow();
  await openAt(page, pressed);
  await expect(slide(page, "3 of 5")).toBeInViewport();
  await page.keyboard.press("Escape");
  await expectShut(page, pressed);

  // What the words tell a visitor to do works too.
  await page.reload();
  await openAt(page, pressed);
  await expect(slide(page, "3 of 5")).toBeInViewport();
  expect(errors).toEqual([]);
});

test("with less motion it opens and closes the same, and a photo holds still under the pointer", async ({ page, isMobile }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(GALLERY);
  await openAt(page, photo(page, DANCE));
  await expect(slide(page, "3 of 5")).toBeInViewport();
  await page.keyboard.press("Escape");
  await expectShut(page, photo(page, DANCE));
  if (isMobile) return;

  const picture = photo(page, VOWS).getByRole("img");
  await photo(page, VOWS).hover();
  await expect(picture).toHaveCSS("scale", "none");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(picture).toHaveCSS("scale", "1.02");
});

// ── What's around a photo ──

// The window, and the room drawn around a photo in it: at each side, over it
// and under it.
const ROOMS = [
  { width: 390, height: 844, side: 0, over: 60, under: 96 },
  // Low as well as narrow, which is still laid out as a phone held upright.
  { width: 320, height: 450, side: 0, over: 60, under: 96 },
  { width: 844, height: 390, side: 96, over: 52, under: 12 },
  { width: 640, height: 900, side: 96, over: 72, under: 40 },
  { width: 1280, height: 720, side: 120, over: 72, under: 40 },
  { width: 1920, height: 1080, side: 120, over: 72, under: 40 },
];

test("an open photo fills its room, with the name, the count and Close over it, and the arrows beside it, or under it with the count on a phone held upright", async ({ page, isMobile }) => {
  test.skip(isMobile, "it sets the sizes itself, a phone's among them");
  await page.goto(GALLERY);
  const edges = async (part: Locator) => {
    const { x, y, width, height } = (await part.boundingBox())!;
    return { left: x, top: y, right: x + width, bottom: y + height };
  };
  for (const { width, height, side, over, under } of ROOMS) {
    await page.setViewportSize({ width, height });
    // A wide one and a tall one.
    for (const [shows, place] of [[COVER, "1 of 5"], [DANCE, "3 of 5"]]) {
      await openAt(page, photo(page, shows));
      await expect(slide(page, place)).toBeInViewport();
      const what = `${place} at ${width}x${height}`;
      const words = (text: string) => viewerOn(page).getByText(text, { exact: true });
      await expect(async () => {
        // It has no shape of its own until it's in.
        expect(await pictureOf(page, place).evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth), what).toBeTruthy();
        const [room, picture, name, count, close, previous, next] = await Promise.all(
          [slide(page, place), pictureOf(page, place), words("Weddings"), words(place), closeButton(page), arrow(page, "Previous photo"), arrow(page, "Next photo")].map(edges),
        );
        // To a pixel, since the library rounds.
        const drawn = { left: side, top: over, right: width - side, bottom: height - under };
        for (const edge of ["left", "top", "right", "bottom"] as const) expect(Math.abs(room[edge] - drawn[edge]), `${edge} of ${what}`).toBeLessThanOrEqual(1);
        const [across, down] = [
          Math.max(picture.left - room.left, room.right - picture.right),
          Math.max(picture.top - room.top, room.bottom - picture.bottom),
        ];
        expect(Math.min(across, down), what).toBeLessThanOrEqual(1);
        // The photos on either side are there, and nothing shows of them.
        const showing = await viewerOn(page)
          .locator("img")
          .evaluateAll((imgs: HTMLImageElement[]) =>
            imgs.map((img) => {
              const { left, right } = img.getBoundingClientRect();
              return img.complete && img.naturalWidth ? right > 0 && left < innerWidth : "not in yet";
            }),
          );
        expect(showing, what).toEqual([false, true, false]);
        for (const above of [name, close]) expect(above.bottom, what).toBeLessThanOrEqual(picture.top);
        expect(Math.abs(count.left + count.right - width), what).toBeLessThanOrEqual(2);
        expect(previous.left, what).toBeGreaterThanOrEqual(0);
        expect(next.right, what).toBeLessThanOrEqual(width);
        if (width < 640) {
          for (const below of [previous, count, next]) expect(below.top, what).toBeGreaterThanOrEqual(picture.bottom);
          expect(next.bottom, what).toBeLessThanOrEqual(height);
        } else {
          expect(count.bottom, what).toBeLessThanOrEqual(picture.top);
          expect(name.right, what).toBeLessThan(count.left);
          expect(previous.right, what).toBeLessThanOrEqual(picture.left);
          expect(next.left, what).toBeGreaterThanOrEqual(picture.right);
        }
      }).toPass({ timeout: 10_000 });
      await page.keyboard.press("Escape");
      await expectShut(page, photo(page, shows));
    }
  }
});

test("one photo has no arrows and no count, and neither a key nor a swipe leads anywhere", async ({ page, isMobile }) => {
  await page.goto("/portfolio/family-celebrations");
  const pressed = tileOf(page, "1 of 1");
  await openAt(page, pressed);
  await expect(slide(page, "1 of 1")).toBeInViewport();
  await expect(viewerOn(page).getByRole("button")).toHaveText(["Close"]);
  await expect(viewerOn(page).getByText("1 of 1")).toHaveCount(0);

  // It's drawn once, so there's nothing on either side to go to.
  const pictures = viewerOn(page).locator("img");
  await expect(pictures).toHaveCount(1);
  await page.keyboard.press("ArrowRight");
  if (isMobile) await swipe(page, -200);
  await page.waitForTimeout(600);
  await expect(pictures).toHaveCount(1);
  await expect(slide(page, "1 of 1")).toBeInViewport({ ratio: 0.99 });
  if (isMobile) {
    // In the middle of the screen, with no arrows under it to make room for.
    const { y, height } = (await pictures.boundingBox())!;
    expect(Math.abs(y + height / 2 - page.viewportSize()!.height / 2)).toBeLessThanOrEqual(1);
  }
  await page.keyboard.press("Escape");
  await expectShut(page, pressed);
});

test("a swipe leads to the next photo, and one the other way back", async ({ page, isMobile }) => {
  test.skip(!isMobile, "a desktop has no touch screen");
  await page.goto(GALLERY);
  await openAt(page, photo(page, DANCE));
  // All of it but a rounding, since a photo on its way in is in view already.
  await expect(slide(page, "3 of 5")).toBeInViewport({ ratio: 0.99 });
  // The library counts a double tap from the page's own start, so a touch in
  // its first moment zooms.
  await pageTime(page, 300);
  await swipe(page, -200);
  await expect(slide(page, "4 of 5")).toBeInViewport({ ratio: 0.99 });
  await swipe(page, 200);
  await expect(slide(page, "3 of 5")).toBeInViewport({ ratio: 0.99 });
});

test("a double click zooms in on a photo, and a drag from it to an arrow's side leaves it open", async ({ page, isMobile }) => {
  test.skip(isMobile, "a finger zooms by a double tap");
  await page.goto(GALLERY);
  await openAt(page, photo(page, COVER));
  const picture = pictureOf(page, "1 of 5");
  // It has no shape of its own until it's in.
  await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeTruthy();
  const { x, y, width, height } = (await picture.boundingBox())!;
  const middle = [x + width / 2, y + height / 2] as const;
  const zoomed = async () => (await picture.boundingBox())!.width > width * 1.5;
  await pastDoubleClick(page);
  // Again if the two were too far apart, as on a busy machine.
  await expect(async () => {
    if (!(await zoomed())) await page.mouse.dblclick(...middle);
    await expect.poll(zoomed, { timeout: 2_000 }).toBe(true);
  }).toPass({ timeout: 15_000 });

  const side = (await arrow(page, "Previous photo").boundingBox())!;
  await page.mouse.move(...middle);
  await page.mouse.down();
  await page.mouse.move(side.x + side.width / 2, side.y - 60, { steps: 10 });
  await page.mouse.up();
  await expectStaysOpen(page, "1 of 5");

  // An arrow key moves it about, but with Alt it's the browser's Back.
  const arrowKey = () => leftToBrowser(page, "keydown", () => page.keyboard.press("ArrowLeft"));
  expect(await arrowKey()).toBe(false);
  await page.keyboard.down("Alt");
  expect(await arrowKey()).toBe(true);
  await page.keyboard.up("Alt");
});

test("a photo comes in a file near its screen's own size, with the next one each way and no more", async ({ page }) => {
  // The page's own pictures come through the site.
  const asked = new Set<string>();
  page.on("request", (request) => {
    if (new URL(request.url()).hostname === "cdn.sanity.io") asked.add(request.url());
  });
  await page.goto(GALLERY);
  await openAt(page, photo(page, DANCE));
  await expect.poll(() => asked.size).toBe(3);
  await page.waitForTimeout(500);
  expect(asked.size).toBe(3);
  for (const file of asked) expect(Number(new URL(file).searchParams.get("w")), file).toBeLessThanOrEqual(1200);
});

test("a photo that doesn't load says so in its place, and the arrows still lead past it and back", async ({ page }) => {
  await page.goto(GALLERY);
  const pressed = photo(page, DANCE);
  // The viewer asks for the same file as the tile, by its own address.
  const file = await pressed.getByRole("img").evaluate((img: HTMLImageElement) => new URL(new URL(img.src).searchParams.get("url")!).pathname);
  await page.route((url) => url.hostname === "cdn.sanity.io" && url.pathname === file, (route) => route.abort());
  await openAt(page, pressed);
  await expect(slide(page, "3 of 5").getByText(DIDNT_LOAD, { exact: true })).toBeInViewport({ ratio: 0.99 });

  await arrow(page, "Next photo").click();
  await expect(pictureOf(page, "4 of 5")).toBeInViewport({ ratio: 0.99 });
  await expect(slide(page, "4 of 5").getByText(DIDNT_LOAD)).toHaveCount(0);
  await arrow(page, "Previous photo").click();
  await expect(slide(page, "3 of 5").getByText(DIDNT_LOAD, { exact: true })).toBeInViewport({ ratio: 0.99 });
});

test("an open photo is never counted as a page", async ({ page }) => {
  // What the two counters have been given so far. Neither one's script comes
  // here, so what's queued for it stays.
  const counted = () =>
    page.evaluate(() => {
      const { dataLayer = [], vaq = [] } = window as unknown as { dataLayer?: ArrayLike<unknown>[]; vaq?: ArrayLike<unknown>[] };
      return {
        google: dataLayer.filter((entry) => entry[1] === "page_view").length,
        vercel: vaq.filter((entry) => entry[0] === "pageview").length,
      };
    });
  await page.goto(GALLERY);
  await expect.poll(async () => Object.values(await counted()).every((views) => views > 0)).toBe(true);
  const before = await counted();
  await openAt(page, photo(page, DANCE));
  await expect(slide(page, "3 of 5")).toBeInViewport();
  await arrow(page, "Next photo").click();
  await expect(slide(page, "4 of 5")).toBeInViewport();
  await goBack(page);
  await expectShut(page, tileOf(page, "4 of 5"));
  await page.waitForTimeout(500);
  expect(await counted()).toEqual(before);
});

// ── Back ──

// The gallery, come to from the page before it.
async function openAfter(page: Page, path = GALLERY) {
  await page.goto(BEFORE);
  await page.goto(path);
}

test("Back shuts an open photo and stays in the gallery, and the next one leaves", async ({ page }) => {
  // By its card, as a visitor comes, so the site's router moves between the two.
  await page.goto(BEFORE);
  await page.getByRole("main").getByRole("link").filter({ has: page.getByRole("heading", { name: "Weddings", exact: true }) }).click();
  await expect(page).toHaveURL(GALLERY, { timeout: 60_000 });
  await openAt(page, photo(page, DANCE));
  await expect(slide(page, "3 of 5")).toBeInViewport();
  // Going on to other photos gives Back nothing more to go through.
  for (const name of ["4 of 5", "5 of 5"]) {
    await page.keyboard.press("ArrowRight");
    await expect(slide(page, name)).toBeInViewport();
  }

  await goBack(page);
  await expectShut(page, tileOf(page, "5 of 5"));
  await expect(tileOf(page, "5 of 5")).toBeInViewport({ ratio: 0.99 });
  await expect(page).toHaveURL(GALLERY);
  await expectBackLeaves(page, BEFORE);
});

const SHUTS: Record<string, (page: Page) => Promise<void>> = {
  Escape: (page) => page.keyboard.press("Escape"),
  Close: (page) => closeButton(page).click(),
  "a press beside it": async (page) => {
    await pastDoubleClick(page);
    await page.mouse.click(20, 120);
  },
};
for (const [how, shut] of Object.entries(SHUTS)) {
  test(`a photo shut by ${how} leaves nothing for Back to go through`, async ({ page }) => {
    await openAfter(page);
    // A wide one, which leaves room beside it at both sizes.
    const pressed = photo(page, COVER);
    await openAt(page, pressed);
    await expect(slide(page, "1 of 5")).toBeInViewport();
    await shut(page);
    await expectShut(page, pressed);
    await expect(page).toHaveURL(GALLERY);
    await expectBackLeaves(page, BEFORE);
  });
}

// By the site's own step back, and by the visitor's, after which the browser
// puts the page where it was itself.
for (const [how, shut] of Object.entries({ Escape: SHUTS.Escape, Back: goBack })) {
  // Down the page, and up it, where the menu could cover the photo.
  for (const [from, key, to] of [["1 of 40", "ArrowLeft", "40 of 40"], ["40 of 40", "ArrowRight", "1 of 40"]]) {
    test(`shut by ${how} on photo ${to}, far from the one that was pressed, the page is there, clear of the menu`, async ({ page }) => {
      await openAfter(page, FORTY);
      await openAt(page, tileOf(page, from));
      await expect(slide(page, from)).toBeInViewport();
      await page.keyboard.press(key);
      await expect(slide(page, to)).toBeInViewport();
      await shut(page);
      const last = tileOf(page, to);
      await expectShut(page, last);
      await expect(last).toBeInViewport({ ratio: 0.99 });
      // And stays there.
      await page.waitForTimeout(500);
      await expect(last).toBeInViewport({ ratio: 0.99 });
      expect(await belowMenu(page, last)).toBeGreaterThanOrEqual(0);
      await expectBackLeaves(page, BEFORE);
    });
  }
}

test("Back by keyboard steps to no other photo on its way", async ({ page }) => {
  await page.goto(GALLERY);
  await openAt(page, photo(page, COVER));
  await expect(slide(page, "1 of 5")).toBeInViewport();
  await page.keyboard.press("Alt+ArrowLeft");
  await page.keyboard.press("ArrowRight");
  // Had the first led to the last photo, this would be the first again.
  await expect(slide(page, "2 of 5")).toBeInViewport();
  await goBack(page);
  await expectShut(page, tileOf(page, "2 of 5"));
});

test("a swipe back that has drawn the page already shuts a photo at once, with the last one seen in view, and the next Back leaves", async ({ page }) => {
  await drawBackFirst(page);
  await openAfter(page, FORTY);
  await openAt(page, tileOf(page, "1 of 40"));
  await expect(slide(page, "1 of 40")).toBeInViewport();
  await page.keyboard.press("ArrowLeft");
  const last = tileOf(page, "40 of 40");
  // Once stepped to, and once as the one that was pressed.
  for (const pressed of [false, true]) {
    if (pressed) await openAt(page, last);
    await expect(slide(page, "40 of 40")).toBeInViewport();
    expect(await swipeBack(page)).toBe(true);
    await expect(page.locator("[inert]")).toHaveCount(0);
    await expectShut(page, last);
    await pageTime(page, 500);
    await expect(last).toBeInViewport({ ratio: 0.99 });
  }
  await expect(page).toHaveURL(FORTY);
  await expectBackLeaves(page, BEFORE);
});

test("Forward after a close opens nothing, and one Back still leaves", async ({ page }) => {
  await openAfter(page);
  const pressed = photo(page, DANCE);
  await openAt(page, pressed);
  await expect(slide(page, "3 of 5")).toBeInViewport();
  await goBack(page);
  await expectShut(page, pressed);

  // Onto the photo's entry, and off it again by the site itself.
  await page.evaluate(
    () =>
      new Promise<void>((settled) => {
        let steps = 0;
        addEventListener("popstate", () => {
          if (++steps === 2) settled();
        });
        history.forward();
      }),
  );
  await expect(page).toHaveURL(GALLERY);
  await expectShut(page, pressed);
  await expectBackLeaves(page, BEFORE);
});

// The second has a film as well, and so two viewers that each hear Back.
for (const path of [GALLERY, FORTY]) {
  test(`reloaded with a photo open, ${path} has none open and one Back leaves it`, async ({ page }) => {
    await openAfter(page, path);
    await openAt(page, page.getByRole("main").getByRole("button", { name: /^Open photo 1 of / }));
    await page.reload();
    await expect(viewerOn(page)).toHaveCount(0);
    await expect(page).toHaveURL(path);
    await expectBackLeaves(page, BEFORE);
  });
}

test("shut and opened again before the browser has stepped back, a photo still takes one Back to shut and one to leave", async ({ page }) => {
  await openAfter(page);
  const pressed = photo(page, DANCE);
  // Found first, since an open photo hides the page from roles.
  const tile = (await pressed.elementHandle())!;
  await openAt(page, pressed);
  await expect(slide(page, "3 of 5")).toBeInViewport();
  await tile.evaluate(
    (el) =>
      new Promise<void>((stepped) => {
        addEventListener("popstate", () => stepped(), { once: true });
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        (el as HTMLElement).click();
      }),
  );
  await expect(slide(page, "3 of 5")).toBeInViewport();

  await goBack(page);
  await expectShut(page, pressed);
  await expect(page).toHaveURL(GALLERY);
  await expectBackLeaves(page, BEFORE);
});

test("Back shuts the dark as well, before the viewer is there and when it can't come", async ({ page }) => {
  await page.goto(BEFORE);
  await openQuiet(page);
  const letGo = await holdFiles(page);
  const pressed = photo(page, DANCE);
  await openAt(page, pressed);
  await goBack(page);
  await expectShut(page, pressed);

  letGo("refused");
  await openAt(page, pressed);
  await expect(viewerOn(page).getByRole("alert")).toHaveText(DIDNT_OPEN);
  await goBack(page);
  await expectShut(page, pressed);
  await expect(page).toHaveURL(GALLERY);
  await expectBackLeaves(page, BEFORE);
});
