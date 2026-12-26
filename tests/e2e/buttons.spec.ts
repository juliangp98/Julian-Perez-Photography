import { test, expect } from "@playwright/test";
import { chatOn, openChat } from "./support/chat";
import { expectLook, expectTall, looksIn } from "./support/looks";
import { openPhoneMenu, phoneMenu } from "./support/menu";
import { PHONE } from "./support/phone";

// The kit's buttons as a visitor sees them (src/components/ui/Button.tsx): one
// outlined action beside quiet ones, a filled one that sends, a filter that's
// filled while it's on, and room for a finger on each. Also the menu, whose one
// button is Inquire. style-system.spec.ts checks that nothing outside the kit
// draws a button, and the portal's specs look at the one that pays.

test("Inquire is the one button in the menu, on a computer and on a phone, and Book is in neither", async ({ page }) => {
  await page.goto("/");
  const { header, toggle, groups } = phoneMenu(page);
  const drawn = async () => (await looksIn(header)).filter(([, look]) => look !== "words");
  const inquire = header.getByRole("link", { name: "Inquire", exact: true });
  const book = header.locator('a[href^="/book"]');

  await expect(inquire).toHaveAttribute("href", "/inquire");
  expect(await drawn()).toEqual([["Inquire", "outlined"]]);
  await expectTall(inquire);
  await expect(book).toHaveCount(0);

  // At the narrowest width that shows it all, no name takes a second line.
  const heights = () => header.locator("nav a:visible").evaluateAll((links) => links.map((a) => Math.round(a.getBoundingClientRect().height)));
  const wide = await heights();
  expect(wide).toHaveLength(5);
  await page.setViewportSize({ width: 1024, height: 768 });
  expect(await heights()).toEqual(wide);

  // The page stays, and the footer still leads to it.
  await expect(page.getByRole("contentinfo").getByRole("link", { name: "Book", exact: true })).toHaveAttribute("href", "/book");

  await page.setViewportSize(PHONE);
  await openPhoneMenu(page);
  expect(await drawn()).toEqual([["Inquire", "outlined"]]);
  await expectTall(inquire);
  await expect(book).toHaveCount(0);
  await inquire.click();
  // A dev server may have the page to compile first.
  await expect(page).toHaveURL("/inquire", { timeout: 60_000 });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(groups).toHaveCount(0);
});

test("a page's last box asks for one thing: an inquiry is outlined, and the choices beside it are words", async ({ page }) => {
  const boxOf = (name: string) => page.getByRole("main").getByRole("link", { name, exact: true }).locator("xpath=..");

  await page.goto("/");
  expect(await looksIn(boxOf("Book a call"))).toEqual([
    ["Start an inquiry", "outlined"],
    ["Plan your session", "words"],
    ["Book a call", "words"],
  ]);

  // The questionnaire's own link is in the box above the row.
  await page.goto("/services/weddings");
  expect(await looksIn(boxOf("Schedule a discovery call").locator("xpath=.."))).toEqual([
    ["Start the questionnaire →", "words"],
    ["Inquire", "outlined"],
    ["View portfolio", "words"],
    ["Schedule a discovery call", "words"],
  ]);

  await page.goto("/book");
  expect(await looksIn(boxOf("Email me directly"))).toEqual([
    ["Inquire", "outlined"],
    ["Email me directly", "words"],
  ]);
});

test("a button that sends is filled", async ({ page }) => {
  for (const [path, name] of [
    ["/inquire", "Send inquiry"],
    ["/portal", "Send my sign-in link"],
  ]) {
    await page.goto(path);
    const send = page.getByRole("button", { name, exact: true });
    await expectLook(send, "filled", name);
    await expectTall(send, name);
  }
});

test("a filter on the FAQ is filled while it's on, and the others aren't", async ({ page }) => {
  await page.goto("/faq");
  const filters = page.getByRole("group", { name: "Filter by collection" });
  const [all, general] = ["All", "General"].map((name) => filters.getByRole("button", { name, exact: true }));
  await expectLook(all, "filled");
  await expectLook(general, "faint");
  // A press before the page runs its scripts does nothing.
  await expect(async () => {
    await general.click();
    await expect(general).toHaveAttribute("aria-pressed", "true", { timeout: 1_000 });
  }).toPass();
  await expectLook(general, "filled");
  await expectLook(all, "faint");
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
  const icons = [
    ...["Instagram", "Facebook", "YouTube"].map((name) => footer.getByRole("link", { name, exact: true })),
    page.getByRole("button", { name: "Previous review", exact: true }),
    page.getByRole("button", { name: "Next review", exact: true }),
  ];
  const round = (icon: (typeof icons)[number]) =>
    icon.evaluate((el) => {
      const { width, height } = el.getBoundingClientRect();
      return [Math.round(width), Math.round(height)];
    });
  for (const icon of icons) expect(await round(icon), String(icon)).toEqual([44, 44]);

  const groundOf = (el: Element) => getComputedStyle(el).backgroundColor;
  expect(await corner.evaluate(groundOf)).toBe(await page.locator("body").evaluate(groundOf));
  await openChat(page);
  expect(await round(minimize), "Minimize chat").toEqual([44, 44]);
});
