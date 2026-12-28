import AxeBuilder from "@axe-core/playwright";
import { mergeTests, type Page } from "@playwright/test";
import { ADMIN_SESSION_COOKIE, SESSION_COOKIE, signAdminSessionToken, signSessionToken } from "../../../src/lib/auth";
import { AUTH_SECRET } from "../support/auth-secret";
import { ADMIN_EMAIL, magicLinkFor, test as withFakes } from "../support/fixtures";
import { expectOnTop } from "../support/looks";
import { openPhoneMenu, phoneMenu } from "../support/menu";
import { expectFitsScreen } from "../support/page-width";
import { PHONE } from "../support/phone";
import { test as nothingOutside, expect } from "./support/test";

// What stands around every page of the client portal and of the hub: their own
// header and phone menu (AreaMenu), both sign-in pages, and the missing pages.
// None of it needs the database, so these pages are opened here empty. What needs
// a project (the closing line, printing, where links land) is in
// ../area-pages.spec.ts, and the pages for one that broke in
// ../error-pages.spec.ts.

const test = mergeTests(nothingOutside, withFakes);

const NAME = "Julian Perez Photography";
const PORTAL = { "/portal/dashboard": "Your projects", "/portal/nowhere": null };
const HUB = {
  "/admin/projects": "Projects",
  "/admin/content": "Content",
  "/admin/content?tab=emails": "Content",
  "/admin/links": "Links",
  "/admin/nowhere": null,
};
const SIGN_IN = ["/portal", "/admin"];

// Both sessions, without the emails that start them.
async function signIn(page: Page, baseURL: string) {
  process.env.AUTH_SECRET = AUTH_SECRET;
  await page.context().addCookies([
    { name: SESSION_COOKIE, value: await signSessionToken({ email: "avery@example.com" }), url: baseURL },
    { name: ADMIN_SESSION_COOKIE, value: await signAdminSessionToken(ADMIN_EMAIL), url: baseURL },
  ]);
}

const bar = (page: Page) => page.getByRole("banner");
const barWords = (page: Page) => bar(page).locator("a:visible, button:visible");

test("each page has its area's header, with the page it's on marked, and nothing of the site's", async ({ page, baseURL, isMobile }) => {
  await signIn(page, baseURL!);
  for (const [path, here] of [...Object.entries(PORTAL), ...Object.entries(HUB)]) {
    await page.goto(path);
    await expect(bar(page), path).toHaveCount(1);
    const hub = path.startsWith("/admin");
    const words = isMobile
      ? [NAME, "Menu"]
      : hub
        ? [NAME, "Projects", "Content", "Links", "View the site", "Sign out"]
        : [NAME, "Your projects", "Galleries", "Sign out"];
    await expect(barWords(page), path).toHaveText(words);
    await expect(bar(page).getByRole("link", { name: NAME, exact: true }), path).toHaveAttribute("href", hub ? "/admin/projects" : "/");
    expect((await bar(page).boundingBox())!.height, path).toBe(isMobile ? 60 : 64);
    if (!isMobile) await expect(bar(page).locator("[aria-current]"), path).toHaveText(here ? [here] : []);
    // The site's footer, its menu's words and the chat.
    await expect(page.getByRole("contentinfo"), path).toHaveCount(0);
    await expect(page.locator("[data-chat-corner]"), path).toHaveCount(0);
    for (const word of ["Services", "Portfolio", "Inquire"]) {
      await expect(page.getByRole("link", { name: word, exact: true }), `${word} on ${path}`).toHaveCount(0);
    }
  }
});

test("Galleries opens the photos' own site in a tab of its own, and the hub has a way to the site", async ({ page, baseURL, isMobile }) => {
  await signIn(page, baseURL!);
  const part = async () => {
    if (!isMobile) return bar(page);
    await openPhoneMenu(page);
    return phoneMenu(page).menu;
  };
  await page.goto("/portal/dashboard");
  const galleries = (await part()).getByRole("link", { name: "Galleries", exact: true });
  await expect(galleries).toHaveAttribute("href", /^https:\/\//);
  await expect(galleries).toHaveAttribute("target", "_blank");
  const beside = page.waitForEvent("popup");
  await galleries.click();
  await (await beside).close();
  // The menu it was pressed in is out of the way when they come back.
  if (isMobile) await expect(phoneMenu(page).menu).toHaveCount(0);
  await expect(page).toHaveURL("/portal/dashboard");

  await page.goto("/admin/links");
  await (await part()).getByRole("link", { name: "View the site", exact: true }).click();
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("contentinfo")).toBeVisible();
});

test("Sign out is a form that's sent, and ends that area's session", async ({ page, baseURL, isMobile }) => {
  await signIn(page, baseURL!);
  for (const [path, signInPage] of [["/portal/dashboard", "/portal"], ["/admin/links", "/admin"]]) {
    await page.goto(path);
    if (isMobile) await openPhoneMenu(page);
    const out = page.getByRole("button", { name: "Sign out", exact: true });
    await expect(out).toHaveCount(1);
    expect(await out.evaluate((el: HTMLButtonElement) => [el.form?.method, new URL(el.form!.action).pathname])).toEqual(["post", `${signInPage}/logout`]);
    await out.click();
    await expect(page).toHaveURL(signInPage);
    await page.goto(path);
    await expect(page).toHaveURL(new RegExp(`${signInPage}\\?from=`));
  }
});

test.describe("on a phone", () => {
  test.skip(({ isMobile }) => !isMobile, "a computer shows the words in a row");

  test("Menu fills the screen with the area's pages, then the rest, and Escape and Close come back", async ({ page, baseURL }) => {
    await signIn(page, baseURL!);
    for (const [path, words, here] of [
      ["/portal/dashboard", [NAME, "Close", "Your projects", "Galleries", "Sign out"], "Your projects"],
      ["/admin/content", [NAME, "Close", "Projects", "Content", "Links", "View the site", "Sign out"], "Content"],
    ] as const) {
      await page.goto(path);
      const { toggle, menu, close } = phoneMenu(page);
      await openPhoneMenu(page);
      await expect(menu.locator("a, button")).toHaveText([...words]);
      await expect(menu.locator("[aria-current]")).toHaveText(here);
      const { width, height } = page.viewportSize()!;
      expect(await menu.boundingBox()).toEqual({ x: 0, y: 0, width, height });
      for (const word of await menu.locator("a, button").all()) {
        await expectOnTop(word);
        // The name is as tall as its letters, in a bar a finger can press.
        if ((await word.textContent()) !== NAME) expect((await word.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(toggle).toBeFocused();
      await openPhoneMenu(page);
      await close.click();
      await expect(menu).toHaveCount(0);
      await expect(toggle).toBeFocused();
    }
  });

  test("a page picked in the menu opens with it shut, and Back leaves none open", async ({ page, baseURL }) => {
    await signIn(page, baseURL!);
    await page.goto("/admin/links");
    await openPhoneMenu(page);
    await phoneMenu(page).menu.getByRole("link", { name: "Content", exact: true }).click();
    await expect(page).toHaveURL("/admin/content");
    await expect(phoneMenu(page).menu).toHaveCount(0);
    await openPhoneMenu(page);
    await page.goBack();
    await expect(page).toHaveURL("/admin/links");
    await expect(phoneMenu(page).menu).toHaveCount(0);
  });

  test("on a tablet the words stand in the header, and turning a phone's menu that wide shuts it", async ({ page, baseURL }) => {
    await signIn(page, baseURL!);
    await page.goto("/admin/links");
    await openPhoneMenu(page);
    await page.setViewportSize({ width: 768, height: 1024 });
    await expect(phoneMenu(page).menu).toHaveCount(0);
    await expect(barWords(page)).toHaveText([NAME, "Projects", "Content", "Links", "View the site", "Sign out"]);
    const boxes = await Promise.all((await barWords(page).all()).map(async (word) => (await word.boundingBox())!));
    boxes.slice(1).forEach(({ x }, i) => expect(x).toBeGreaterThan(boxes[i].x + boxes[i].width));
  });

  test("a box to type in or pick from is 16px, so an iPhone doesn't zoom in on it", async ({ page, baseURL }) => {
    await signIn(page, baseURL!);
    let seen = 0;
    for (const path of ["/portal/dashboard", "/admin/projects", "/admin/content", "/admin/content?tab=copy", "/admin/content?tab=emails"]) {
      await page.goto(path);
      if (/dashboard|projects/.test(path)) {
        // A press before the page runs its scripts does nothing.
        await expect(async () => {
          await page.getByRole("button", { name: /^\+ (Start a new|New) project$/ }).click({ timeout: 1_000 });
          await expect(page.getByRole("main").locator("form select")).toBeVisible({ timeout: 1_000 });
        }).toPass({ timeout: 15_000 });
      }
      // The writing box comes in a moment after its page.
      await page.waitForLoadState("networkidle");
      const small = await page.locator("main :is(input, select, textarea, [contenteditable=true]):visible").evaluateAll((all) => ({
        seen: all.length,
        small: all
          .filter((el) => !["checkbox", "radio", "file"].includes((el as HTMLInputElement).type) && parseFloat(getComputedStyle(el).fontSize) < 16)
          .map((el) => el.id || el.outerHTML.slice(0, 80)),
      }));
      expect(small.small, path).toEqual([]);
      seen += small.seen;
    }
    expect(seen).toBeGreaterThan(5);
  });
});

test("it stays at the top while the page scrolls, over what passes under it", async ({ page, baseURL }) => {
  await signIn(page, baseURL!);
  await page.goto("/admin/content");
  await page.evaluate(() => scrollTo(0, 500));
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(300);
  expect((await bar(page).boundingBox())!.y).toBe(0);
  await expectOnTop(bar(page).getByRole("link", { name: NAME, exact: true }));
});

test("the first thing a keyboard reaches leads past the header, to the page", async ({ page, baseURL, isMobile }) => {
  test.skip(isMobile, "a phone has no keyboard to press Tab on");
  await signIn(page, baseURL!);
  for (const path of ["/admin/content", "/portal/dashboard", "/portal"]) {
    if (path === "/portal") await page.context().clearCookies();
    const skip = page.getByRole("link", { name: "Skip to the page", exact: true });
    // A press before the page runs its scripts leads there and leaves the focus.
    await expect(async () => {
      await page.goto(path);
      expect((await skip.boundingBox())!.width, "out of sight until it's reached").toBeLessThan(5);
      await page.keyboard.press("Tab");
      await expect(skip).toBeFocused();
      await expectOnTop(skip);
      await page.keyboard.press("Enter");
      await expect(page.getByRole("main")).toBeFocused({ timeout: 1_000 });
    }).toPass({ timeout: 20_000 });
    await expect(skip).not.toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => !!document.activeElement?.closest("main")), path).toBe(true);
    // Left able to hold the focus, the page would take it at every press beside
    // something.
    await expect(page.getByRole("main")).not.toHaveAttribute("tabindex");
  }
});

test("a sign-in page has the name alone over one column, and says how to reach Julian", async ({ page, isMobile }) => {
  for (const [path, title] of [["/portal", "Sign in"], ["/admin", "Owner sign-in"]]) {
    await page.goto(path);
    await expect(barWords(page), path).toHaveText([NAME]);
    await expect(barWords(page), path).toHaveAttribute("href", "/");
    await expect(page.getByRole("navigation"), path).toHaveCount(0);
    await expect(page.getByRole("contentinfo"), path).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 }), path).toHaveText(title);
    await expect(page.getByRole("alert").filter({ hasText: /\S/ }), path).toHaveCount(0);
    const trouble = page.getByText(/^Trouble signing in\? Write to/);
    await expect(trouble.getByRole("link"), path).toHaveAttribute("href", /^mailto:.+@/);
    const send = page.getByRole("button", { name: "Send my sign-in link", exact: true });
    const [box, button] = [(await page.getByLabel("Email", { exact: true }).boundingBox())!, (await send.boundingBox())!];
    if (isMobile) expect(button.width).toBe(box.width);
    await page.goto(`${path}?error=invalid-link`);
    await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toHaveText("That sign-in link is invalid or has expired. Request a fresh one below.");
    // Any other word in the address says nothing.
    await page.goto(`${path}?error=constructor`);
    await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toHaveCount(0);
  }
  await page.goto("/portal");
  await expect(page.getByText("No project yet? Start an inquiry.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Start an inquiry", exact: true })).toHaveAttribute("href", "/inquire");
  await expect(page.getByText(/studio/i)).toHaveCount(0);
});

test("once the link is on its way, that takes the form's place and the focus", async ({ page }) => {
  await page.goto("/admin?error=invalid-link");
  await expect(page.getByText(/invalid or has expired/)).toBeVisible();
  await expect(async () => {
    await page.getByLabel("Email", { exact: true }).fill(ADMIN_EMAIL);
    await page.getByRole("button", { name: "Send my sign-in link", exact: true }).click();
    await expect(page.getByLabel("Email", { exact: true })).toHaveCount(0, { timeout: 5_000 });
  }).toPass({ timeout: 20_000 });
  await expect(page.locator(":focus")).toContainText("a sign-in link is on its way. It expires in 20 minutes.");
  await expect(page.getByText(/invalid or has expired/), "what was wrong with the last one goes").toHaveCount(0);
  await expect(page.getByText(/^Trouble signing in\?/)).toBeVisible();
  await page.goto(await magicLinkFor(ADMIN_EMAIL));
  await expect(page).toHaveURL("/admin/projects");
});

test("an address no page answers keeps the area's header, says so, and leads back to its first page", async ({ page, baseURL }) => {
  await signIn(page, baseURL!);
  for (const [paths, says, back, to] of [
    [["/portal/nowhere", "/portal/projects", "/portal/bookings/nope/more"], "That page isn’t on your account.", "Your projects", "/portal/dashboard"],
    [["/admin/nowhere", "/admin/projects/p1/nope", "/admin/content/emails"], "That page doesn’t exist.", "Projects", "/admin/projects"],
  ] as const) {
    for (const path of paths) {
      expect((await page.goto(path))?.status(), path).toBe(404);
      await expect(page.getByRole("heading", { level: 1 }), path).toHaveText(says);
      await expect(bar(page), path).toHaveCount(1);
      await expect(page.getByText("This page wandered off."), path).toHaveCount(0);
    }
    await page.getByRole("main").getByRole("link", { name: back, exact: true }).click();
    await expect(page).toHaveURL(to);
  }
  // Signed out, it's the sign-in page as for any other, under the address a
  // sign-in link lands on too.
  await page.context().clearCookies();
  for (const [path, signInPage] of [["/portal/nowhere", "/portal"], ["/portal/verify/nowhere", "/portal"], ["/admin/verify/nowhere", "/admin"]]) {
    await page.goto(path);
    expect(new URL(page.url()).pathname, path).toBe(signInPage);
  }
  // An address that only begins like one is the site's.
  await page.goto("/portals");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("This page wandered off.");
  await expect(page.getByRole("contentinfo")).toBeVisible();
});

test("no page is wider than the screen, on a small phone or with much enlarged text", async ({ page, baseURL, isMobile }) => {
  await signIn(page, baseURL!);
  const pages = [...Object.keys(PORTAL), ...Object.keys(HUB)];
  if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
  for (const path of pages) {
    await page.goto(path);
    await expectFitsScreen(page);
  }
  // The browser's own setting, which widths in rem go by too.
  if (isMobile) await page.setViewportSize(PHONE);
  const browser = await page.context().newCDPSession(page);
  await browser.send("Page.enable");
  await browser.send("Page.setFontSizes", { fontSizes: { standard: 32 } });
  for (const path of ["/portal/dashboard", "/admin/projects"]) {
    await page.goto(path);
    await expect(page.locator("html")).toHaveCSS("font-size", "32px");
    await expectFitsScreen(page);
    const boxes = await Promise.all((await barWords(page).all()).map(async (word) => (await word.boundingBox())!));
    boxes.slice(1).forEach(({ x }, i) => expect(x, path).toBeGreaterThanOrEqual(boxes[i].x + boxes[i].width));
  }
});

test("the frame has no accessibility problems, contrast among them", async ({ page, baseURL, isMobile }) => {
  const problems = async (within?: string) => {
    let scan = new AxeBuilder({ page }).options({
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] },
      rules: { "heading-order": { enabled: true }, "landmark-unique": { enabled: true } },
    });
    if (within) scan = scan.include(within);
    return (await scan.analyze()).violations.flatMap(({ id, nodes }) => nodes.map((node) => `${id} at ${node.target.join(" ")}: ${node.failureSummary}`));
  };
  for (const path of SIGN_IN) {
    await page.goto(`${path}?error=invalid-link`);
    expect(await problems(), path).toEqual([]);
  }
  await signIn(page, baseURL!);
  for (const path of ["/portal/nowhere", "/admin/nowhere", "/portal/dashboard"]) {
    await page.goto(path);
    expect(await problems(), path).toEqual([]);
  }
  // The hub's own pages are scanned with their words' contrast as each is
  // redrawn.
  await page.goto("/admin/content");
  if (isMobile) await openPhoneMenu(page);
  expect(await problems(isMobile ? "dialog" : "header")).toEqual([]);
});

test.describe("with no JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  // A missing page isn't drawn without it, as nowhere on the site.
  test("the header is the area's from the start, never the site's", async ({ page, baseURL, isMobile }) => {
    await signIn(page, baseURL!);
    for (const [path, words] of [
      ["/portal/dashboard", ["Your projects", "Galleries", "Sign out"]],
      ["/admin/projects", ["Projects", "Content", "Links", "View the site", "Sign out"]],
    ] as const) {
      await page.goto(path);
      await expect(barWords(page), path).toHaveText([NAME, ...(isMobile ? ["Menu"] : words)]);
      await expect(page.getByRole("contentinfo"), path).toHaveCount(0);
    }
  });
});
