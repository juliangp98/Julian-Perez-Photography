import { expect, type Page } from "@playwright/test";
import { PHONE } from "./phone";

// Whether a page scrolls sideways, for the public pages (public/layout.spec.ts)
// and the signed-in ones.

// How wide the page is, and what sticks out past the screen when it's wider: a
// few of the elements whose right edge is past it, widest first, leaving out
// what a box around it cuts off or scrolls. A phone zooms out to fit a page
// that's too wide, which stretches the window's own width with it, so the
// screen's is passed in.
const measure = (page: Page, screen: number) =>
  page.evaluate((screen) => {
    const wide = document.documentElement.scrollWidth;
    if (wide <= screen) return { wide, past: [] };
    const contained = (el: Element) => {
      for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
        if (getComputedStyle(box).overflowX !== "visible") return true;
      }
      return false;
    };
    const past = [...document.body.querySelectorAll("*")]
      .map((el) => ({ el, right: Math.round(el.getBoundingClientRect().right + window.scrollX) }))
      .filter(({ el, right }) => right > screen && !contained(el))
      .sort((a, b) => b.right - a.right)
      .slice(0, 5)
      .map(({ el, right }) => `${el.tagName.toLowerCase()} "${(el.textContent ?? "").trim().slice(0, 40)}" ends at ${right}`);
    return { wide, past };
  }, screen);

export async function expectFitsScreen(page: Page) {
  const screen = page.viewportSize()!.width;
  await expect(async () => {
    const { wide, past } = await measure(page, screen);
    expect(wide, ["wider than the screen", ...past].join("\n")).toBeLessThanOrEqual(screen);
  }).toPass({ timeout: 5_000 });
}

// The same at a phone's size, for a spec that runs at a desktop's. The size is
// put back afterwards.
export async function expectFitsPhone(page: Page) {
  const before = page.viewportSize();
  await page.setViewportSize(PHONE);
  await expectFitsScreen(page);
  if (before) await page.setViewportSize(before);
}
