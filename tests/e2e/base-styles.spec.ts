import { test, expect, type Page } from "@playwright/test";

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

test("for a visitor who asks for less motion, nothing slides or fades, and the reviews go straight to the next card", async ({ page }) => {
  await page.goto("/services");
  expect(seconds(await styleOf(page, ".nav-link", "transition-duration", "::after"))).toBeGreaterThan(0.1);
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [selector, part] of [["main a", undefined], [".nav-link", "::after"]] as const) {
    expect(seconds(await styleOf(page, selector, "transition-duration", part)), selector).toBeLessThan(0.001);
  }

  await page.goto("/inquire");
  const rail = page.getByRole("region", { name: "Client reviews carousel" });
  await rail.scrollIntoViewIfNeeded();
  expect(await rail.evaluate((el) => getComputedStyle(el).scrollBehavior)).toBe("auto");
  // Two frames after the press, and where it comes to rest. A smooth scroll has
  // hardly set off by the first. A press before the page is listening moves
  // nothing, so it's pressed again until one does.
  const press = () =>
    rail.evaluate(async (el) => {
      const frames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const from = el.scrollLeft;
      document.querySelector<HTMLButtonElement>('button[aria-label="Next review"]')!.click();
      await frames();
      const soon = el.scrollLeft;
      await new Promise((done) => setTimeout(done, 700));
      return { from, soon, rest: el.scrollLeft };
    });
  let moved = { from: 0, soon: 0, rest: 0 };
  await expect(async () => {
    moved = await press();
    expect(moved.rest).toBeGreaterThan(moved.from + 100);
  }).toPass();
  expect(moved.soon).toBe(moved.rest);
});

// The menus, the chat's panel, the place list and the link box share the fade
// (`fade-in`), so the calendar stands for them all. What's read is the fade as
// it runs: a box with the class and no start to fade from runs none.
test("the calendar fades in as it opens, and shows at once for a visitor who asks for less motion", async ({ page }) => {
  await page.goto("/inquire");
  await page.evaluate(() =>
    document.addEventListener("transitionrun", (e) => {
      const box = e.target as Element;
      if (e.propertyName !== "opacity" || !box.querySelector('[role="grid"]')) return;
      document.body.dataset.faded = getComputedStyle(box).transitionDuration;
    }),
  );
  const faded = async () => seconds((await page.locator("body").getAttribute("data-faded")) ?? "0s");
  const button = page.getByRole("button", { name: /^(?:Open|Close) calendar$/ });
  const calendar = page.getByRole("grid");
  // A press before the page runs its scripts does nothing.
  await expect(async () => {
    if (!(await calendar.isVisible())) await button.click();
    await expect(calendar).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await expect.poll(faded).toBeCloseTo(0.15);

  await button.click();
  await expect(calendar).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await button.click();
  await expect(calendar).toBeVisible();
  await expect.poll(faded).toBeLessThan(0.001);
});

test("the suite's browser reaches no host but this computer", async ({ page }) => {
  await page.goto("/");
  const reached = (url: string) =>
    page.evaluate((to) => fetch(to, { mode: "no-cors", cache: "no-store" }).then(() => true, () => false), url);
  expect(await reached("https://example.com/")).toBe(false);
  expect(await reached("/robots.txt")).toBe(true);
});
