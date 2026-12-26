import { test, expect } from "./support/test";
import { openUnfolded, publicPages, publicPaths } from "./support/pages";
import { expectFitsScreen } from "../support/page-width";
import { PUBLIC_ROUTES, onRoute } from "../support/pictures";

// No public page scrolls sideways, at a desktop's size or a phone's.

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
