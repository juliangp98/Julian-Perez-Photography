import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { test, expect } from "./support/test";
import {
  closeButton,
  expectDarkBehind,
  expectShut,
  holdFiles,
  noIdle,
  openAt,
  refuseFiles,
  scriptsHolding,
  slide,
  viewerOn,
} from "./support/viewer";

// A gallery's photos in the viewer, and how it's fetched: ahead of a press where
// there's something to open, never where there isn't, and with the screen dark
// from the press when it's late or can't come. films.spec.ts plays the films.

const GALLERY = "/portfolio/weddings";
// Its five photos, in order, by what each shows. The first is its cover, and the
// last, which nobody has described, goes by the gallery's name.
const COVER = "A couple laughing in the rain";
const VOWS = "A couple saying their vows on a lawn";
const DANCE = "A first dance under string lights";
const PHOTOS = [COVER, VOWS, DANCE, "A long table set for dinner", "Weddings"];
const DIDNT_OPEN = "That didn't open. Reload the page and try again.";
// Only in the scripts that bring the viewers' library.
const LIBRARY = "yarl__";

const photo = (page: Page, shows: string) =>
  page.getByRole("main").getByRole("button", { name: `Open photo ${PHOTOS.indexOf(shows) + 1} of 5: ${shows}`, exact: true });

// Opened with nothing left to load but the viewer.
async function openQuiet(page: Page) {
  await noIdle(page);
  await page.goto(GALLERY);
  await page.waitForLoadState("networkidle");
}

test("a photo opens where it was pressed, steps, and closes back to it", async ({ page }) => {
  await page.goto(GALLERY);
  // Each is told from the others by its number, the undescribed one too.
  for (const shows of PHOTOS) await expect(photo(page, shows)).toHaveCount(1);
  const pressed = photo(page, DANCE);
  await openAt(page, pressed);
  await expect(slide(page, "3 of 5")).toBeInViewport();
  await expect(slide(page, "3 of 5").getByRole("img", { name: DANCE })).toBeVisible();
  await viewerOn(page).getByRole("button", { name: "Next", exact: true }).click();
  await expect(slide(page, "4 of 5")).toBeInViewport();
  // It stays there while the page behind draws itself again.
  await page.waitForTimeout(1_000);
  await expect(slide(page, "4 of 5")).toBeInViewport();
  await page.keyboard.press("Escape");
  await expectShut(page, pressed);

  // By key, and shut by its button.
  await pressed.press("Enter");
  await expect(slide(page, "3 of 5")).toBeInViewport();
  await closeButton(page).click();
  await expectShut(page, pressed);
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
  await page.waitForTimeout(1_000);
  await expect(slide(page, "1 of 5")).toBeInViewport();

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
