import { expect, type Locator, type Page } from "@playwright/test";

// The photo and film viewers (components/marketing/useViewer.tsx), found by
// their role and a slide by its own name, so they can be redrawn without a
// change here. The last part, on files a page asks for later, serves the
// calendar too.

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

// Shut, with the focus back on the tile that was pressed.
export async function expectShut(page: Page, tile: Locator) {
  await expect(viewerOn(page)).toHaveCount(0);
  await expect(tile).toBeFocused();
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
