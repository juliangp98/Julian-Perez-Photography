import { test, expect } from "./support/test";
import { openUnfolded, publicPages, publicPaths } from "./support/pages";
import { expectFitsScreen } from "../support/page-width";
import { PUBLIC_ROUTES, onRoute } from "../support/pictures";

// No public page scrolls sideways, at a desktop's size or a phone's, nor with the
// visitor's own text size doubled.

test("the pages tested one by one are all the public pages the site has", async ({ request }) => {
  expect(publicPaths().sort()).toEqual((await publicPages(request)).sort());
  // A page the sitemap forgot is missing from both of those, so each public
  // route in src/app has to have one too.
  for (const route of PUBLIC_ROUTES) expect(publicPaths().some((path) => onRoute(route, path)), route).toBe(true);
});

for (const path of publicPaths()) {
  test(`${path} is no wider than the screen`, async ({ page }) => {
    await openUnfolded(page, path);
    await expectFitsScreen(page);
  });
}

test("no page is wider than the screen with the browser's text at twice its size", async ({ page }) => {
  test.setTimeout(5 * 60_000);
  // The browser's own setting, which the styles' widths in rem go by too.
  const browser = await page.context().newCDPSession(page);
  await browser.send("Page.enable");
  await browser.send("Page.setFontSizes", { fontSizes: { standard: 32 } });
  for (const path of [...publicPaths(), "/questionnaire/weddings"]) {
    await openUnfolded(page, path);
    await expect(page.locator("html"), path).toHaveCSS("font-size", "32px");
    await expectFitsScreen(page).catch((err: Error) => expect.soft(err.message, path).toBe(""));
  }
});
