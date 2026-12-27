import { expect, type Locator, type Page } from "@playwright/test";

// The photo and film viewers (components/marketing/useViewer.tsx), found by
// their role and what's in them by its own name, a photo's place ("2 of 5") or
// a film's title, so they can be redrawn without a change here. The last part,
// on files a page asks for later, serves the calendar too.

// The one dialog on the page: the dark that shows at once, then the viewer
// that opens over it.
export const viewerOn = (page: Page) => page.getByRole("dialog");
export const slide = (page: Page, name: string) => viewerOn(page).getByRole("group", { name, exact: true });
export const closeButton = (page: Page) => page.getByRole("button", { name: "Close", exact: true });

// Presses a tile until its dialog shows. A press before the page runs its
// scripts does nothing.
export async function openAt(page: Page, tile: Locator) {
  await expect(async () => {
    if (!(await viewerOn(page).count())) await tile.click();
    await expect(viewerOn(page)).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}

// Waits by the page's own clock. A busy machine holds that back along with the
// viewer's timers, so whatever was due sooner has happened by then.
export const pageTime = (page: Page, ms: number) => page.evaluate((ms) => new Promise<void>((done) => void setTimeout(done, ms)), ms);

// Past the time in which a press beside what's open is taken for a double
// click's second, and does nothing.
export const pastDoubleClick = (page: Page) => pageTime(page, 1_000);

// Still open once a close would have been over, and long enough after a press
// for the next not to make it a double click.
export async function expectStaysOpen(page: Page, name: string) {
  await pageTime(page, 700);
  await expect(slide(page, name)).toBeInViewport();
}

// Whether a key or a turn of the wheel is the browser's to act on, once
// everything on the page has heard it.
export async function leftToBrowser(page: Page, type: "keydown" | "wheel", send: () => Promise<void>) {
  const heard = await page.evaluateHandle(
    (type) => ({
      left: new Promise<boolean>((tell) =>
        addEventListener(type, (event) => setTimeout(() => tell(!event.defaultPrevented)), { capture: true, once: true }),
      ),
    }),
    type,
  );
  await send();
  return heard.evaluate(({ left }) => left);
}

// The page is out of sight behind an open photo or film: something fixed over
// the whole screen, fully faded in, of a dark and nearly solid color. It's
// found by that alone, since the dark has no name once the viewer is there.
export const expectDarkBehind = (page: Page) =>
  expect
    .poll(
      () =>
        page.evaluate(() => {
          const pen = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
          return [...document.body.children].some((el) => {
            const { position, opacity, backgroundColor } = getComputedStyle(el);
            const { width, height } = el.getBoundingClientRect();
            if (position !== "fixed" || opacity !== "1" || width < innerWidth || height < innerHeight) return false;
            pen.clearRect(0, 0, 1, 1);
            pen.fillStyle = backgroundColor;
            pen.fillRect(0, 0, 1, 1);
            const [r, g, b, solid] = pen.getImageData(0, 0, 1, 1).data;
            return Math.max(r, g, b) < 40 && solid > 200;
          });
        }),
      { message: "dark over the whole screen" },
    )
    .toBe(true);

// Shut, with the focus on the tile that was pressed or, once others have been
// seen, on the last one.
export async function expectShut(page: Page, tile: Locator) {
  await expect(viewerOn(page)).toHaveCount(0);
  await expect(tile).toBeFocused();
}

// How far down its own window something starts, under the menu that stays over
// the page: less than nothing while the menu covers it.
export async function belowMenu(page: Page, el: Locator) {
  const [menu, box] = [(await page.getByRole("banner").boundingBox())!, (await el.boundingBox())!];
  return Math.round(box.y - (menu.y + menu.height));
}

// Back, as the browser's own button goes. Done at once, whether or not it
// leaves the page.
export const goBack = (page: Page) => page.evaluate(() => history.back());

// Has each Back come as a swipe from an iPhone's edge does: the browser has
// drawn the page behind by the time the site hears of it. Before the page opens.
export const drawBackFirst = (page: Page) =>
  page.addInitScript(() => {
    Object.defineProperty(PopStateEvent.prototype, "hasUAVisualTransition", { get: () => true });
  });

// Such a Back, and whether what was open had gone as soon as the site had heard
// it, with no fade. A moment later the page is at its top, as if the browser had
// put it there late.
export const swipeBack = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<boolean>((gone) => {
        // Heard after the site's own, which was there first.
        addEventListener(
          "popstate",
          () => {
            setTimeout(() => scrollTo({ top: 0, behavior: "instant" }), 50);
            gone(!document.querySelector("[role=dialog]"));
          },
          { once: true },
        );
        history.back();
      }),
  );

// One Back leaves the page for the one before it. An open photo or film stands
// on a history entry of its own (components/ui/use-back-shuts.ts), and the site
// takes itself off it unseen, so that's waited for: a Back pressed before then
// could be taken together with it.
export async function expectBackLeaves(page: Page, before: string) {
  await expect
    .poll(() => page.evaluate(() => "overPage" in (history.state ?? {})), { message: "off the entry of what was open" })
    .toBe(false);
  await goBack(page);
  // A dev server may have the page to compile first.
  await expect(page).toHaveURL(before, { timeout: 60_000 });
}

// Which of the scripts the page has asked for so far hold this text. They're
// told by what's in them, since a build renames its files.
export function scriptsHolding(page: Page, text: string): () => Promise<string[]> {
  const asked: Promise<string | undefined>[] = [];
  page.on("response", (res) => {
    const { pathname } = new URL(res.url());
    if (!/^\/_next\/.*\.js$/.test(pathname)) return;
    asked.push(
      res.text().then(
        (script) => (script.includes(text) ? pathname : undefined),
        () => undefined,
      ),
    );
  });
  return async () => (await Promise.all(asked)).filter((path) => path !== undefined);
}

// Keeps the page from asking for a viewer ahead of a press by itself. Pointing
// at a tile still does.
export const noIdle = (page: Page) =>
  page.addInitScript(() => {
    window.requestIdleCallback = () => 0;
  });

// A viewer's or the calendar's files are the only ones asked for once a page
// has loaded, so what happens to them is settled then.
const LATER_FILES = "**/_next/static/**";

// Holds them until the function it gives back is called, which lets them
// through or, told to, refuses them.
export async function holdFiles(page: Page): Promise<(how?: "refused") => void> {
  let letGo: (how?: "refused") => void = () => {};
  const held = new Promise<"refused" | undefined>((resolve) => (letGo = resolve));
  await page.route(LATER_FILES, async (route) => {
    if ((await held) === "refused") await route.abort();
    else await route.continue();
  });
  return (how) => letGo(how);
}

// Refuses them, until the function it gives back is called.
export async function refuseFiles(page: Page): Promise<() => Promise<void>> {
  await page.route(LATER_FILES, (route) => route.abort());
  return () => page.unroute(LATER_FILES);
}
