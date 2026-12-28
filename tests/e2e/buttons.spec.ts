import { test, expect, type Locator } from "@playwright/test";
import { askInMenu, chatOn, openChat } from "./support/chat";
import { expectLook, expectOnTop, expectTall, looksIn } from "./support/looks";
import { openPhoneMenu, phoneMenu } from "./support/menu";
import { PHONE } from "./support/phone";

// The kit's buttons as a visitor sees them (src/components/ui/Button.tsx): one
// outlined action beside quiet ones, a filled one that sends, a filter with a
// line under it while it's on, and room for a finger on each. Also the menu, whose one
// button is Inquire. style-system.spec.ts checks that nothing outside the kit
// draws a button, and the portal's specs look at the one that pays.

test("Inquire is the one button in the menu, on a computer and on a phone, and Book is in neither", async ({ page }) => {
  await page.goto("/");
  const { header, menu } = phoneMenu(page);
  const drawn = async (where: Locator) => (await looksIn(where)).filter(([, look]) => look !== "words");
  const inquireIn = (where: Locator) => where.getByRole("link", { name: "Inquire", exact: true });
  const bookIn = (where: Locator) => where.locator('a[href^="/book"]');

  await expect(inquireIn(header)).toHaveAttribute("href", "/inquire");
  expect(await drawn(header)).toEqual([["Inquire", "outlined"]]);
  await expectTall(inquireIn(header));
  await expect(bookIn(header)).toHaveCount(0);

  // At the narrowest width that shows it all, no name takes a second line.
  const heights = () => header.locator("nav a:visible").evaluateAll((links) => links.map((a) => Math.round(a.getBoundingClientRect().height)));
  const wide = await heights();
  expect(wide).toHaveLength(5);
  await page.setViewportSize({ width: 1024, height: 768 });
  expect(await heights()).toEqual(wide);

  // The page stays, and the footer still leads to it.
  await expect(page.getByRole("contentinfo").getByRole("link", { name: "Book a call", exact: true })).toHaveAttribute("href", "/book");

  await page.setViewportSize(PHONE);
  await openPhoneMenu(page);
  const inquire = inquireIn(menu);
  expect(await drawn(menu)).toEqual([["Inquire", "outlined"]]);
  await expectLook(askInMenu(page), "words");
  await expectTall(inquire);
  await expect(bookIn(menu)).toHaveCount(0);
  await expectOnTop(inquire);
  await inquire.click();
  // A dev server may have the page to compile first.
  await expect(page).toHaveURL("/inquire", { timeout: 60_000 });
  await expect(menu).toHaveCount(0);
});

test("a page's last box asks for one thing: an inquiry is outlined, and the choices beside it are words", async ({ page }) => {
  const boxOf = (name: string) => page.getByRole("main").getByRole("link", { name, exact: true }).locator("xpath=..");

  await page.goto("/");
  expect(await looksIn(boxOf("Start an inquiry"))).toEqual([
    ["Start an inquiry", "outlined"],
    ["Schedule a discovery call", "words"],
  ]);

  await page.goto("/services/weddings");
  expect(await looksIn(boxOf("Start an inquiry"))).toEqual([
    ["Start an inquiry", "outlined"],
    ["Schedule a discovery call", "words"],
  ]);

  await page.goto("/book");
  expect(await looksIn(boxOf("Start an inquiry"))).toEqual([
    ["Start an inquiry", "outlined"],
    ["Schedule a discovery call", "words"],
  ]);
});

test("a button that sends is filled", async ({ page }) => {
  for (const [path, name] of [
    ["/inquire", "Send to Julian"],
    ["/portal", "Send my sign-in link"],
  ]) {
    await page.goto(path);
    const send = page.getByRole("button", { name, exact: true });
    await expectLook(send, "filled", name);
    await expectTall(send, name);
  }
});

test("a filter on Common questions is words over a bronze line while it's on, and the others have no line", async ({ page }) => {
  await page.goto("/faq");
  const filters = page.getByRole("group", { name: "Show", exact: true });
  const [all, general] = ["All", "General"].map((name) => filters.getByRole("button", { name, exact: true }));
  const lined = (filter: Locator) =>
    filter.evaluate((el) => {
      const { borderBottomWidth, borderBottomColor } = getComputedStyle(el);
      return parseFloat(borderBottomWidth) > 0 && borderBottomColor !== "rgba(0, 0, 0, 0)";
    });
  await expect.poll(() => lined(all)).toBe(true);
  await expect.poll(() => lined(general)).toBe(false);
  // A press before the page runs its scripts does nothing.
  await expect(async () => {
    await general.click();
    await expect(general).toHaveAttribute("aria-pressed", "true", { timeout: 1_000 });
  }).toPass();
  await expect.poll(() => lined(general)).toBe(true);
  await expect.poll(() => lined(all)).toBe(false);
  for (const filter of await filters.getByRole("button").all()) await expectTall(filter);
});

test("Remove, inside the sentence that names a bundle, adds nothing to the height of its line", async ({ page }) => {
  await page.goto("/inquire?service=maternity&bundle=maternity-newborn");
  const remove = page.getByRole("button", { name: "Remove Maternity + Newborn", exact: true });
  await expectLook(remove, "words");
  const { button, line } = await remove.evaluate((el) => ({
    button: el.getBoundingClientRect().height,
    line: parseFloat(getComputedStyle(el.parentElement!).lineHeight),
  }));
  expect(button).toBeLessThanOrEqual(line + 0.5);
});

test("an icon on its own is a circle a finger can press, with a name, and Ask lets nothing show through it", async ({ page }) => {
  await page.goto("/inquire");
  const { corner, minimize } = chatOn(page);
  const footer = page.getByRole("contentinfo");
  const icons = ["Instagram", "Facebook", "YouTube"].map((name) => footer.getByRole("link", { name, exact: true }));
  const round = (icon: (typeof icons)[number]) =>
    icon.evaluate((el) => {
      const { width, height } = el.getBoundingClientRect();
      return [Math.round(width), Math.round(height)];
    });
  for (const icon of icons) expect(await round(icon), String(icon)).toEqual([44, 44]);

  const groundOf = (el: Element) => getComputedStyle(el).backgroundColor;
  expect(await corner.evaluate(groundOf)).toBe(await page.locator("body").evaluate(groundOf));
  await openChat(page);
  await expectTall(minimize, "Minimize");
});
