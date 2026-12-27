import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./support/test";
import { askInMenu } from "../support/chat";
import { expectOnTop, expectTall } from "../support/looks";
import { menuList, openPhoneMenu, phoneMenu, pointAtList } from "../support/menu";

// The site's menu: a phone's, which fills the screen (nav/PhoneMenu.tsx), and
// the computer's two lists (nav/menus.tsx). What the lists hold is in
// menu-names.spec.ts, that every link in either works in links.spec.ts, and how
// they look over Home's photo in home.spec.ts.

const PLACES = [
  ["Portfolio", "/portfolio"],
  ["Services and pricing", "/services"],
  ["About", "/about"],
  ["Common questions", "/faq"],
  ["Client portal", "/client"],
] as const;

const focused = (page: Page) =>
  page.evaluate(() => (document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent || "").trim());

// The fine line under a word runs its whole width.
const expectLined = (word: Locator, message: string) =>
  expect
    .poll(() => word.locator(".nav-link").evaluate((el) => Math.abs(parseFloat(getComputedStyle(el, "::after").width) - el.getBoundingClientRect().width)), {
      message,
    })
    .toBeLessThan(1);

test.describe("on a phone", () => {
  test.skip(({ isMobile }) => !isMobile, "a computer has no menu button");

  // Turns the wheel over the page, and says how far down it is after.
  async function scrollPage(page: Page) {
    const { width, height } = page.viewportSize()!;
    await page.mouse.move(width / 2, height - 20);
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(300);
    return page.evaluate(() => window.scrollY);
  }

  async function expectShut(page: Page) {
    const { toggle, menu } = phoneMenu(page);
    await expect(menu).toHaveCount(0);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect.poll(() => scrollPage(page), { message: "the page scrolls again" }).toBeGreaterThan(0);
  }

  test("it fills the screen with five places, and Inquire and a quick question under them with nothing over either", async ({ page }) => {
    await page.goto("/about");
    const { menu, close } = phoneMenu(page);
    for (const size of [{ width: 390, height: 844 }, { width: 320, height: 568 }, { width: 844, height: 390 }]) {
      const at = `${size.width} by ${size.height}`;
      await page.setViewportSize(size);
      await openPhoneMenu(page);
      expect(await menu.boundingBox(), at).toEqual({ x: 0, y: 0, ...size });
      expect(await menu.evaluate((el) => el.scrollWidth - el.clientWidth), at).toBe(0);

      const places = menu.getByRole("navigation", { name: "Main" }).getByRole("link");
      await expect(places).toHaveCount(PLACES.length);
      for (const [i, [name, href]] of PLACES.entries()) {
        await expect(places.nth(i), at).toHaveAttribute("href", href);
        await expect(places.nth(i), at).toContainText(name);
        await expectTall(places.nth(i), `${name}, ${at}`);
      }
      await expect(places.last()).toContainText("For booked clients");
      // Where the visitor is, by a line under it and not by its color alone.
      await expect(menu.locator("[aria-current]")).toHaveText(["About"]);
      await expectLined(menu.locator("[aria-current]"), at);

      const inquire = menu.getByRole("link", { name: "Inquire", exact: true });
      await inquire.scrollIntoViewIfNeeded();
      await expectOnTop(inquire, at);
      const ask = askInMenu(page);
      await ask.scrollIntoViewIfNeeded();
      await expectOnTop(ask, at);
      await expectTall(ask, at);
      await expectTall(close, at);
      await close.click();
      await expect(menu).toHaveCount(0);
    }
  });

  test("Escape and Close shut it, the focus goes back to Menu, and the page behind stays where it was until then", async ({ page }) => {
    await page.goto("/about");
    const { toggle, close } = phoneMenu(page);
    for (const shut of [() => page.keyboard.press("Escape"), () => close.click()]) {
      await page.evaluate(() => scrollTo(0, 0));
      await openPhoneMenu(page);
      await expect(close).toBeFocused();
      expect(await scrollPage(page), "the page behind").toBe(0);
      await shut();
      await expect(toggle).toBeFocused();
      await expectShut(page);
    }
  });

  test("the keyboard goes round inside it, and never to the page behind", async ({ page }) => {
    await page.goto("/about");
    const { menu } = phoneMenu(page);
    await openPhoneMenu(page);
    const reached: string[] = [];
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab");
      // Past the last one the browser has the focus itself, and the page none.
      const inside = await menu.evaluate((el) => (document.activeElement === document.body ? null : el.contains(document.activeElement)));
      expect(inside).not.toBe(false);
      if (inside) reached.push(await focused(page));
    }
    expect(new Set(reached)).toEqual(
      new Set(["Julian Perez Photography", "Close", "Inquire", "Ask a quick question", ...PLACES.map(([name]) => (name === "Client portal" ? "Client portalFor booked clients" : name))]),
    );
  });

  test("in a low window the keyboard brings each place out from under the menu's own bar", async ({ page }) => {
    await page.setViewportSize({ width: 720, height: 390 });
    await page.goto("/about");
    const { menu } = phoneMenu(page);
    await openPhoneMenu(page);
    await menu.getByRole("link", { name: "Inquire", exact: true }).focus();
    for (const [name] of PLACES.toReversed()) {
      await page.keyboard.press("Shift+Tab");
      const place = menu.getByRole("link", { name: new RegExp(`^${name}`) });
      await expect(place).toBeFocused();
      await expectOnTop(place, name);
    }
  });

  test("a link in it goes there and shuts it, and one to the page it's on only shuts it", async ({ page }) => {
    await page.goto("/about");
    const { toggle, menu } = phoneMenu(page);
    await openPhoneMenu(page);
    await menu.getByRole("link", { name: "About", exact: true }).click();
    await expect(toggle).toBeFocused();
    await expectShut(page);
    await expect(page).toHaveURL("/about");

    await openPhoneMenu(page);
    await menu.getByRole("link", { name: "Common questions", exact: true }).click();
    // A dev server may have the page to compile first.
    await expect(page).toHaveURL("/faq", { timeout: 60_000 });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Common questions");
    await expectShut(page);
  });

  test("Back shuts it on the way, between two pages and within one", async ({ page }) => {
    await page.goto("/about");
    await openPhoneMenu(page);
    await phoneMenu(page).menu.getByRole("link", { name: "Portfolio", exact: true }).click();
    await expect(page).toHaveURL("/portfolio", { timeout: 60_000 });
    await openPhoneMenu(page);
    await page.goBack();
    await expect(page).toHaveURL("/about");
    await expectShut(page);

    // The same page at two addresses: no change of path says so.
    await page.goto("/inquire?service=maternity");
    await page.evaluate(() => history.pushState(history.state, "", "/inquire?service=weddings"));
    await openPhoneMenu(page);
    await page.goBack();
    await expect(page).toHaveURL("/inquire?service=maternity");
    await expect(phoneMenu(page).menu).toHaveCount(0);
  });

  test("it shuts when the window grows wide enough for the other menu, as on a tablet turned sideways", async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 1180 });
    await page.goto("/about");
    const { header, menu } = phoneMenu(page);
    await openPhoneMenu(page);
    await page.setViewportSize({ width: 1180, height: 820 });
    await expect(header.getByRole("navigation", { name: "Main" })).toBeVisible();
    await expect(header.getByRole("link", { name: "Julian Perez Photography", exact: true })).toBeFocused();
    await expect(menu).toHaveCount(0);
    await expect.poll(() => scrollPage(page), { message: "the page scrolls again" }).toBeGreaterThan(0);
  });

  test("on a tablet a finger opens a list by its arrow, and a word goes to its page with no list on the way", async ({ page }) => {
    await page.setViewportSize({ width: 1180, height: 820 });
    await page.goto("/about");
    const { word, part, arrow } = menuList(page, "Services");
    const all = part.getByRole("link", { name: /^View all/ });
    await expect(async () => {
      if ((await arrow.getAttribute("aria-expanded")) !== "true") await arrow.tap();
      await expect(all).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    await arrow.tap();
    await expect(all).toHaveCount(0);
    await arrow.tap();
    await expect(all).toBeVisible();
    await page.touchscreen.tap(5, 600);
    await expect(all).toHaveCount(0);

    // The list never shows, not even on the way.
    await part.evaluate((el) => {
      const seen = window as { listSeen?: boolean };
      seen.listSeen = false;
      new MutationObserver(() => (seen.listSeen ||= el.querySelectorAll("a").length > 1)).observe(el, { childList: true, subtree: true });
    });
    await word.tap();
    await expect(page).toHaveURL("/services", { timeout: 60_000 });
    await expect(all).toHaveCount(0);
    expect(await page.evaluate(() => (window as { listSeen?: boolean }).listSeen)).toBe(false);
  });
});

test.describe("on a computer", () => {
  test.skip(({ isMobile }) => isMobile, "a phone has another menu");

  test("the words are Portfolio, Services, About and Client portal, and the one for this part of the site stands out", async ({ page }) => {
    const nav = page.getByRole("banner").getByRole("navigation", { name: "Main" });
    const here: Record<string, [string, string] | null> = {
      "/": null,
      "/about": ["About", "page"],
      "/services": ["Services", "page"],
      "/services/weddings": ["Services", "true"],
      "/portfolio/weddings": ["Portfolio", "true"],
      "/client": ["Client portal", "page"],
      "/portal": ["Client portal", "true"],
      "/faq": null,
    };
    for (const [path, expected] of Object.entries(here)) {
      await page.goto(path);
      await expect(nav.getByRole("link"), path).toHaveText(["Portfolio", "Services", "About", "Client portal", "Inquire"]);
      const current = nav.locator("[aria-current]");
      await expect(current, path).toHaveCount(expected ? 1 : 0);
      if (!expected) continue;
      await expect(current, path).toHaveText(expected[0]);
      await expect(current, path).toHaveAttribute("aria-current", expected[1]);
      // By a line under it too, and not by its color alone.
      await expectLined(current, path);
    }
  });

  test("the keyboard opens a list by the arrow beside its word, goes through it, and Escape comes back", async ({ page }) => {
    await page.goto("/about");
    const { word, part, arrow } = menuList(page, "Portfolio");
    const links = part.getByRole("link");
    await word.focus();
    await expect(links).toHaveCount(1);
    await page.keyboard.press("Tab");
    await expect(arrow).toBeFocused();
    await expect(arrow).toHaveAccessibleName("Every gallery");
    // A press before the page runs its scripts does nothing.
    await expect(async () => {
      if ((await arrow.getAttribute("aria-expanded")) !== "true") await page.keyboard.press("Enter");
      await expect(arrow).toHaveAttribute("aria-expanded", "true", { timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    await page.keyboard.press("Tab");
    await expect(links.nth(1)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(arrow).toBeFocused();
    await expect(links).toHaveCount(1);

    // On past its last link, it shuts behind.
    await page.keyboard.press("Enter");
    await links.last().focus();
    await page.keyboard.press("Tab");
    await expect(menuList(page, "Services").word).toBeFocused();
    await expect(links).toHaveCount(1);
  });

  test("a mouse opens a list by resting on its word and shuts it by leaving, and a press on the arrow keeps it", async ({ page }) => {
    await page.goto("/about");
    const { part, arrow } = menuList(page, "Services");
    const links = part.getByRole("link");
    await pointAtList(page, "Services");
    await page.mouse.move(5, 600);
    await expect(links).toHaveCount(1);

    await pointAtList(page, "Services");
    await arrow.click();
    await page.mouse.move(5, 600);
    await page.waitForTimeout(200);
    await expect(arrow).toHaveAttribute("aria-expanded", "true");
    // Until a press elsewhere, on the page's bare edge.
    await page.mouse.click(5, 600);
    await expect(links).toHaveCount(1);
  });

  test("a mouse gone before a list is drawn leaves none behind, and one crossing the other word leaves a kept list alone", async ({ page }) => {
    await page.goto("/about");
    const [portfolio, services] = [menuList(page, "Portfolio"), menuList(page, "Services")];
    await pointAtList(page, "Services");
    await page.mouse.move(5, 600);
    await expect(services.arrow).toHaveAttribute("aria-expanded", "false");
    // On and off in one go, with no time between for the page to draw.
    await services.part.evaluate((el) => {
      for (const type of ["pointerover", "pointerout"]) {
        el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse", relatedTarget: document.body }));
      }
    });
    await page.waitForTimeout(300);
    await expect(services.arrow).toHaveAttribute("aria-expanded", "false");

    await services.arrow.click();
    await portfolio.word.hover();
    await page.mouse.move(5, 600);
    await page.waitForTimeout(200);
    await expect(services.arrow).toHaveAttribute("aria-expanded", "true");
    await expect(portfolio.arrow).toHaveAttribute("aria-expanded", "false");
  });

  test("a press in somebody else's frame shuts a kept list, and so does a window grown too narrow for it", async ({ page }) => {
    await page.goto("/about");
    // No page has one of its own until a film is open.
    await page.evaluate(() => {
      const frame = document.createElement("iframe");
      Object.assign(frame.style, { position: "fixed", inset: "500px 0 0 0", width: "300px", height: "300px" });
      document.body.append(frame);
    });
    const { arrow } = menuList(page, "Portfolio");
    await pointAtList(page, "Portfolio");
    await arrow.click();
    await page.mouse.move(5, 500);
    await expect(arrow).toHaveAttribute("aria-expanded", "true");
    await page.locator("iframe").click({ position: { x: 40, y: 200 } });
    await expect(arrow).toHaveAttribute("aria-expanded", "false");

    await page.evaluate(() => scrollTo(0, 0));
    await arrow.click();
    await expect(arrow).toHaveAttribute("aria-expanded", "true");
    await page.setViewportSize({ width: 900, height: 1200 });
    await expect(page.getByRole("banner")).not.toHaveAttribute("data-open");
  });

  test("a link opened in a tab of its own leaves the list open", async ({ page, context }) => {
    await page.goto("/about");
    const { part, arrow } = menuList(page, "Services");
    await pointAtList(page, "Services");
    const beside = context.waitForEvent("page");
    await part.getByRole("link", { name: "Weddings", exact: true }).click({ modifiers: ["ControlOrMeta"] });
    await (await beside).close();
    await expect(arrow).toHaveAttribute("aria-expanded", "true");
    await expect(page).toHaveURL("/about");
  });

  test("in a low window the keyboard brings a list's last link into view, and the page behind stays", async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 480 });
    await page.goto("/about");
    const { part, arrow } = menuList(page, "Services");
    await pointAtList(page, "Services");
    await arrow.focus();
    const last = part.getByRole("link").last();
    await last.focus();
    await expect(last).toBeInViewport({ ratio: 1 });
    await expectOnTop(last);
    expect(await page.evaluate(() => scrollY)).toBe(0);
  });

  test("a mouse on its way from the word down to a link keeps the list open", async ({ page }) => {
    await page.goto("/about");
    const { part, arrow } = menuList(page, "Services");
    await pointAtList(page, "Services");
    const link = part.getByRole("link", { name: "Weddings", exact: true });
    const [from, to] = [(await arrow.boundingBox())!, (await link.boundingBox())!];
    // Straight down off the word, across the gap under it, and over to the link.
    await page.mouse.move(from.x, from.y + from.height / 2);
    await page.mouse.move(from.x, to.y, { steps: 25 });
    await page.mouse.move(to.x + 5, to.y + to.height / 2, { steps: 10 });
    await expect(arrow).toHaveAttribute("aria-expanded", "true");
    await page.mouse.down();
    await page.mouse.up();
    await expect(page).toHaveURL("/services/weddings", { timeout: 60_000 });
  });

  test("a site name longer than the room it has is cut short, and the words beside it keep to one line", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto("/about");
    const [now, longer] = await page.getByRole("banner").evaluate(async (bar) => {
      await document.fonts.ready;
      const name = bar.querySelector<HTMLElement>('a[href="/"]')!;
      const own = name.textContent;
      const read = (words: string | null) => {
        name.textContent = words;
        return [...bar.querySelectorAll("nav a, nav button")].map((el) => {
          const { x, width, height } = el.getBoundingClientRect();
          return [x, width, height].map(Math.round);
        });
      };
      const both = [read(own), read(`${own}, Films and Everything After`)];
      name.textContent = own;
      return both;
    });
    expect(longer).toEqual(now);
  });

  test("a press on a link lands, though the focus was in the other list, and the list is gone on the page it leads to", async ({ page }) => {
    await page.goto("/about");
    // Escape leaves the focus on Portfolio's arrow, and the press takes it away.
    await pointAtList(page, "Portfolio");
    await menuList(page, "Portfolio").arrow.focus();
    await page.keyboard.press("Escape");
    await pointAtList(page, "Services");
    const { part } = menuList(page, "Services");
    await part.getByRole("link", { name: "Maternity", exact: true }).click();
    await expect(page).toHaveURL("/services/maternity", { timeout: 60_000 });
    await expect(part.getByRole("link")).toHaveCount(1);
  });
});
