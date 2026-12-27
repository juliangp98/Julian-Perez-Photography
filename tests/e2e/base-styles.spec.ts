import { test, expect, type Page } from "@playwright/test";
import { calendarButton, openCalendar } from "./support/calendar";

// What globals.css and src/lib/motion.ts settle for every page: level numerals,
// an example in an empty box that can be read, a menu or a list that fades in
// as it opens, and nothing that moves for a visitor who asks for less motion.
// Also that the suite's own browser reaches
// no host but this computer (playwright.config.ts).

const styleOf = (page: Page, selector: string, property: string, pseudo?: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((el, [name, part]) => getComputedStyle(el, part).getPropertyValue(name!), [property, pseudo] as const);

const seconds = (value: string) => Math.max(...value.split(",").map((v) => (v.trim().endsWith("ms") ? 0.001 : 1) * parseFloat(v)));

test("prices and years in the serif sit level, and an empty box's example is as dark as the site's quiet text", async ({ page }) => {
  await page.goto("/services/weddings");
  expect(await styleOf(page, ".font-serif", "font-variant-numeric")).toBe("lining-nums");

  await page.goto("/inquire");
  const box = "input[placeholder], textarea[placeholder]";
  expect(await styleOf(page, box, "opacity", "::placeholder")).toBe("1");
  const quiet = await page.evaluate(() => {
    const el = document.body.appendChild(document.createElement("p"));
    el.className = "text-muted";
    const { color } = getComputedStyle(el);
    el.remove();
    return color;
  });
  expect(await styleOf(page, box, "color", "::placeholder")).toBe(quiet);
});

test("for a visitor who asks for less motion, nothing slides or fades, and a form goes straight to what it needs", async ({ page }) => {
  await page.goto("/services");
  expect(seconds(await styleOf(page, ".nav-link", "transition-duration", "::after"))).toBeGreaterThan(0.1);
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [selector, part] of [["main a", undefined], [".nav-link", "::after"]] as const) {
    expect(seconds(await styleOf(page, selector, "transition-duration", part)), selector).toBeLessThan(0.001);
  }

  // Sending an empty form goes back up to its first question. Two frames after
  // the press, and where it comes to rest: a smooth scroll has hardly set off by
  // the first. A press before the page is listening moves nothing, so it's
  // pressed again until one does.
  await page.goto("/inquire");
  const press = () =>
    page.getByRole("button", { name: "Send to Julian", exact: true }).evaluate(async (send: HTMLButtonElement) => {
      const frames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      window.scrollTo(0, document.body.scrollHeight);
      await frames();
      const from = window.scrollY;
      send.click();
      await frames();
      const soon = window.scrollY;
      await new Promise((done) => setTimeout(done, 700));
      return { from, soon, rest: window.scrollY };
    });
  let moved = { from: 0, soon: 0, rest: 0 };
  await expect(async () => {
    moved = await press();
    expect(moved.rest).toBeLessThan(moved.from - 100);
  }).toPass();
  expect(moved.soon).toBe(moved.rest);
});

test("a dropdown is as tall as the box beside it, with the site's own arrow", async ({ page }) => {
  await page.goto("/inquire");
  // Safari on a Mac keeps the browser's own height for as long as its look is on.
  expect(await styleOf(page, "#inq-service", "appearance")).toBe("none");
  expect(await styleOf(page, "#inq-service", "background-image")).toContain("svg");
  const tall = async (id: string) => Math.round((await page.locator(id).boundingBox())!.height);
  expect(await tall("#inq-service")).toBe(await tall("#inq-phone"));
});

// The menus, the chat's panel, the place list and the link box share the fade
// (`fade-in`), so the calendar stands for them all. What's read is the fade as
// it runs: a box with the class and no start to fade from runs none. It's the
// box that fades, since the calendar may come into it later.
test("the calendar fades in as it opens, and shows at once for a visitor who asks for less motion", async ({ page }) => {
  await page.goto("/inquire");
  await page.evaluate(() =>
    document.addEventListener("transitionrun", (e) => {
      const box = e.target as Element;
      if (e.propertyName !== "opacity" || !box.id || !document.querySelector(`button[aria-controls="${box.id}"]`)) return;
      document.body.dataset.faded = getComputedStyle(box).transitionDuration;
    }),
  );
  const faded = async () => seconds((await page.locator("body").getAttribute("data-faded")) ?? "0s");
  const button = calendarButton(page, "Event date (if known)");
  const box = await openCalendar(button);
  await expect.poll(faded).toBeCloseTo(0.15);
  await expect(box.getByRole("grid")).toBeVisible();

  await button.click();
  await expect(box).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openCalendar(button);
  await expect(box.getByRole("grid")).toBeVisible();
  await expect.poll(faded).toBeLessThan(0.001);
});

test("the suite's browser reaches no host but this computer", async ({ page }) => {
  await page.goto("/");
  const reached = (url: string) =>
    page.evaluate((to) => fetch(to, { mode: "no-cors", cache: "no-store" }).then(() => true, () => false), url);
  expect(await reached("https://example.com/")).toBe(false);
  expect(await reached("/robots.txt")).toBe(true);
});
