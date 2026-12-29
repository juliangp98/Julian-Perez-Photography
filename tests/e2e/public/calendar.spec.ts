import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./support/test";
import { holdFiles, refuseFiles, scriptsHolding } from "./support/viewer";
import { calendarButton, dateBox, dayIn, openCalendar } from "../support/calendar";
import { expectFitsScreen } from "../support/page-width";
import { satisfyVisible } from "../support/questionnaire";

// A date box's calendar (components/ui/fields/DateField.tsx), and how it's
// fetched: once the box is reached and never with the page, into a box that
// opens at full size at once, with a line that says to type the date when it
// can't come. Its fade is in tests/e2e/base-styles.spec.ts.

const INQUIRE = "/inquire";
const EVENT = "Event date (if known)";
const MATERNITY = "/questionnaire/maternity";
const SESSION = "Date of your event / session";
const DIDNT_OPEN = "The calendar didn't open. Type the date as MM/DD/YYYY.";
const HALF_DATE = "Enter the full date, like 06/07/2027, or leave it blank.";
// Only in the scripts that bring the calendar.
const LIBRARY = "Go to the Next Month";

const failure = (page: Page) => page.getByRole("alert").filter({ hasText: DIDNT_OPEN });
const holdsFocus = (box: Locator) => box.evaluate((el) => el.contains(document.activeElement));

// Opened with nothing left to load but the calendar.
async function openQuiet(page: Page, path = INQUIRE) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
}

// The questionnaire's second section, which asks for the session's date.
async function openSecondSection(page: Page) {
  const about = new URLSearchParams({ fullName: "E2E Calendar", email: "calendar@example.com", phone: "(703) 555-0148" });
  await openQuiet(page, `${MATERNITY}?${about}`);
  await expect(page.getByText("Your answers autosave in this browser.")).toBeVisible();
  await page.getByRole("button", { name: "Next →" }).click();
  await expect(dateBox(page, SESSION)).toBeVisible();
}

// What the page has given Sentry from here on. Sentry is off in a run, so its
// client is there and sends nothing.
async function reportsOf(page: Page): Promise<() => Promise<unknown[]>> {
  type Client = { captureException: (err: unknown, hint: { captureContext?: unknown }) => string };
  type Sentry = Record<string, { defaultCurrentScope: { getClient(): Client } }> & { version: string };
  await page.evaluate(() => {
    const seen: unknown[] = [];
    const { __SENTRY__: sentry } = window as unknown as { __SENTRY__: Sentry };
    sentry[sentry.version].defaultCurrentScope.getClient().captureException = (_err, { captureContext }) => {
      seen.push(captureContext);
      return "";
    };
    Object.assign(window, { seen });
  });
  return () => page.evaluate(() => (window as unknown as { seen: unknown[] }).seen);
}

test("the calendar comes with no page, and pointing at a date box or reaching it by key brings it", async ({ page }) => {
  const scripts = scriptsHolding(page, LIBRARY);
  for (const path of [MATERNITY, INQUIRE]) {
    await openQuiet(page, path);
    await page.waitForTimeout(1_000);
    expect(await scripts(), path).toEqual([]);
  }
  await dateBox(page, EVENT).hover();
  await expect.poll(async () => (await scripts()).length).toBeGreaterThan(0);

  const before = (await scripts()).length;
  await openQuiet(page);
  await dateBox(page, EVENT).focus();
  await expect.poll(async () => (await scripts()).length).toBeGreaterThan(before);
  // Fetched, and not opened.
  await expect(calendarButton(page, EVENT)).toHaveAccessibleName(`Open calendar ${EVENT}`);
  await expect(page.getByRole("grid")).toHaveCount(0);
});

test("pressed before the calendar is there, its box opens at full size at once, and the calendar fills it", async ({ page }) => {
  const button = calendarButton(page, EVENT);
  // This month, then one of four weeks and one of six.
  for (const typed of ["", "02/10/2026", "05/10/2027"]) {
    await openQuiet(page);
    // Before the box is filled, since reaching it asks for the calendar.
    const letGo = await holdFiles(page);
    await dateBox(page, EVENT).fill(typed);
    const box = await openCalendar(button);
    await expect(button).toHaveAccessibleName(`Close calendar ${EVENT}`);
    await expect(button).toBeFocused();
    await expect(box.getByRole("grid")).toHaveCount(0);
    const empty = (await box.boundingBox())!;
    await expectFitsScreen(page);

    letGo();
    await expect(box.getByRole("grid")).toBeVisible();
    await expect(button).toBeFocused();
    const full = (await box.boundingBox())!;
    for (const side of ["x", "y", "width", "height"] as const) {
      expect(Math.abs(full[side] - empty[side]), `${side}, ${typed || "this month"}`).toBeLessThanOrEqual(1);
    }
    await expectFitsScreen(page);
  }
});

test("shut before the calendar arrives, it stays shut when it comes", async ({ page }) => {
  const scripts = scriptsHolding(page, LIBRARY);
  await openQuiet(page);
  const letGo = await holdFiles(page);
  const button = calendarButton(page, EVENT);
  for (const [how, shut] of [
    ["its button", () => button.click()],
    ["Escape", () => page.keyboard.press("Escape")],
    ["a press outside", () => page.getByRole("heading", { level: 1 }).click()],
  ] as const) {
    const box = await openCalendar(button);
    await shut();
    await expect(box, how).toHaveCount(0);
    await expect(button, how).toHaveAttribute("aria-expanded", "false");
  }

  letGo();
  await expect.poll(async () => (await scripts()).length).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("grid")).toHaveCount(0);
  const box = await openCalendar(button);
  await expect(box.getByRole("grid")).toBeVisible();
});

test("opened twice, the calendar is fetched once", async ({ page }) => {
  const scripts = scriptsHolding(page, LIBRARY);
  await page.goto(INQUIRE);
  const button = calendarButton(page, EVENT);
  for (const time of ["first", "second"]) {
    const box = await openCalendar(button);
    await expect(box.getByRole("grid"), time).toBeVisible();
    await button.click();
    await expect(box, time).toHaveCount(0);
  }
  const asked = await scripts();
  expect(asked.length).toBeGreaterThan(0);
  expect(asked).toEqual([...new Set(asked)]);
});

test("a calendar that can't be loaded shuts its box and says to type the date, and the next press asks again", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await openQuiet(page);
  const allow = await refuseFiles(page);
  const button = calendarButton(page, EVENT);
  const pressed = () =>
    expect(async () => {
      if (!(await failure(page).count())) await button.click();
      await expect(failure(page)).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
  await pressed();
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await expect(button).toBeFocused();
  await expectFitsScreen(page);
  const { violations } = await new AxeBuilder({ page }).include("main form").withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(violations).toEqual([]);

  // A date typed still counts, and the line goes.
  await dateBox(page, EVENT).fill("06/07/2027");
  await expect(failure(page)).toHaveCount(0);
  await expect(dateBox(page, EVENT)).toHaveValue("06/07/2027");
  await pressed();

  await allow();
  const box = await openCalendar(button);
  await expect(box.getByRole("grid", { name: "June 2027" })).toBeVisible();
  await expect(failure(page)).toHaveCount(0);
  await expect(dateBox(page, EVENT)).toHaveValue("06/07/2027");
  expect(errors).toEqual([]);
});

test("a failed load is said and reported once, by the last press still open, and never after its box is shut or left", async ({ page }) => {
  // Refuses what's held, and waits for the page to have heard.
  const refused = async (letGo: (how?: "refused") => void) => {
    const heard = page.waitForEvent("requestfailed", (req) => req.url().includes("/_next/static/"));
    letGo("refused");
    await heard;
    await page.waitForTimeout(500);
  };
  await openQuiet(page);
  const reports = await reportsOf(page);
  const button = calendarButton(page, EVENT);

  let letGo = await holdFiles(page);
  await openCalendar(button);
  await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await openCalendar(button);
  await refused(letGo);
  await expect(failure(page)).toHaveCount(1);
  expect(await reports()).toEqual([{ level: "warning", tags: { boundary: "calendar" } }]);

  letGo = await holdFiles(page);
  await openCalendar(button);
  await page.keyboard.press("Escape");
  await refused(letGo);
  await expect(failure(page)).toHaveCount(0);
  expect(await reports()).toHaveLength(1);

  // Left with its section, by key: a press of the mouse would shut it first.
  await page.unrouteAll();
  await openSecondSection(page);
  const later = await reportsOf(page);
  // Held first, since filling the section in reaches its date box, which asks
  // for the calendar ahead of a press.
  letGo = await holdFiles(page);
  await satisfyVisible(page);
  await openCalendar(calendarButton(page, SESSION));
  await page.getByRole("button", { name: "Next →" }).press("Enter");
  await expect(dateBox(page, SESSION)).toHaveCount(0);
  await refused(letGo);
  await expect(failure(page)).toHaveCount(0);
  expect(await later()).toEqual([]);
});

test("by key, a day is chosen and the focus comes back to the calendar's button, as it does after Escape", async ({ page }) => {
  await openQuiet(page);
  const button = calendarButton(page, EVENT);
  await dateBox(page, EVENT).focus();
  await page.keyboard.press("Tab");
  await expect(button).toBeFocused();
  let box = await openCalendar(button, () => page.keyboard.press("Enter"));
  await expect(box.getByRole("grid")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect.poll(() => holdsFocus(box)).toBe(true);
  await dayIn(box, "15th").press("Enter");
  await expect(box).toHaveCount(0);
  await expect(button).toBeFocused();
  await expect(dateBox(page, EVENT)).toHaveValue(/^\d\d\/15\/\d{4}$/);

  // The day that's already chosen, chosen again.
  box = await openCalendar(button, () => page.keyboard.press("Enter"));
  await dayIn(box, "15th").press("Enter");
  await expect(box).toHaveCount(0);
  await expect(button).toBeFocused();
  await expect(dateBox(page, EVENT)).toHaveValue(/^\d\d\/15\/\d{4}$/);

  box = await openCalendar(button, () => page.keyboard.press("Enter"));
  await page.keyboard.press("Tab");
  await expect.poll(() => holdsFocus(box)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
  await expect(button).toBeFocused();
});

test("tabbed out of either way, the calendar shuts and the focus goes on", async ({ page }) => {
  await openQuiet(page);
  const button = calendarButton(page, EVENT);
  for (const key of ["Tab", "Shift+Tab"]) {
    await button.focus();
    const box = await openCalendar(button, () => page.keyboard.press("Enter"));
    await expect(box.getByRole("grid")).toBeVisible();
    await page.keyboard.press("Tab");
    await expect.poll(() => holdsFocus(box)).toBe(true);
    // Still open among its own controls, the box and the button before it.
    for (let presses = 0; presses < 10 && (await box.count()); presses++) await page.keyboard.press(key);
    await expect(box, key).toHaveCount(0);
    await expect(button, key).toHaveAttribute("aria-expanded", "false");
    await expect(button, key).not.toBeFocused();
    await expect(page.locator("main :focus"), key).toHaveCount(1);
  }
});

test("on a narrow phone the calendar is whole on the screen, its days as big as anywhere", async ({ page }) => {
  for (const width of [320, 351, 352, 375]) {
    await page.setViewportSize({ width, height: 664 });
    await openQuiet(page);
    const box = await openCalendar(calendarButton(page, EVENT));
    await expect(box.getByRole("grid")).toBeVisible();
    const { x, width: wide } = (await box.boundingBox())!;
    expect(x, `${width}`).toBeGreaterThanOrEqual(0);
    expect(x + wide, `${width}`).toBeLessThanOrEqual(width);
    const day = (await box.getByRole("gridcell").first().boundingBox())!;
    expect(Math.round(day.width), `${width}`).toBeGreaterThanOrEqual(44);
    await expectFitsScreen(page);
  }
});

test("with half a date typed the calendar still opens, and a day picked clears the line about it", async ({ page }) => {
  await openQuiet(page);
  await dateBox(page, EVENT).fill("06/07");
  const box = await openCalendar(calendarButton(page, EVENT));
  await expect(page.getByText(HALF_DATE)).toBeVisible();
  await dayIn(box, "15th").click();
  await expect(box).toHaveCount(0);
  await expect(page.getByText(HALF_DATE)).toHaveCount(0);
  await expect(dateBox(page, EVENT)).toHaveValue(/^\d\d\/15\/\d{4}$/);
});

test("a day picked in a questionnaire is still there after Next and Previous", async ({ page }) => {
  await openSecondSection(page);
  const box = await openCalendar(calendarButton(page, SESSION));
  await dayIn(box, "15th").click();
  await expect(box).toHaveCount(0);
  const picked = await dateBox(page, SESSION).inputValue();
  expect(picked).toMatch(/^\d\d\/15\/\d{4}$/);
  await satisfyVisible(page);
  await page.getByRole("button", { name: "Next →" }).click();
  await expect(dateBox(page, SESSION)).toHaveCount(0);
  await page.getByRole("button", { name: "← Previous" }).click();
  await expect(dateBox(page, SESSION)).toHaveValue(picked);
});

test("the arrows to another month are as big as any button, and the longest month's name and the year stand clear of them, on a small phone and with large text", async ({ page }) => {
  const browser = await page.context().newCDPSession(page);
  await browser.send("Page.enable");
  await page.setViewportSize({ width: 320, height: 664 });
  for (const size of [16, 24, 32]) {
    await browser.send("Page.setFontSizes", { fontSizes: { standard: size } });
    await openQuiet(page);
    await dateBox(page, EVENT).fill("09/09/2026");
    const box = await openCalendar(calendarButton(page, EVENT));
    await expect(box.getByRole("grid", { name: "September 2026" })).toBeVisible();
    const at = async (of: Locator) => (await of.boundingBox())!;
    const arrows = await Promise.all((await box.getByRole("button", { name: /Month$/ }).all()).map(at));
    expect(arrows).toHaveLength(2);
    for (const { width, height } of arrows) expect(Math.min(width, height), `an arrow at ${size}px text`).toBeGreaterThanOrEqual(44);
    const left = Math.min(...arrows.map(({ x }) => x));
    const [month, year, grid] = await Promise.all([box.getByRole("combobox").first(), box.getByRole("combobox").last(), box.getByRole("grid")].map(at));
    for (const [name, shown] of Object.entries({ month, year })) {
      expect(shown.x + shown.width, `the ${name} at ${size}px text`).toBeLessThanOrEqual(left + 0.5);
      expect(shown.y + shown.height, `the ${name} at ${size}px text`).toBeLessThanOrEqual(grid.y + 0.5);
    }
    expect(year.x >= month.x + month.width || year.y >= month.y + month.height - 0.5, `the month and the year keep apart at ${size}px text`).toBe(true);
    await expectFitsScreen(page);
  }
});
