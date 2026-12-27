import type { Page } from "@playwright/test";
import { productionBuild } from "../support/fixtures";
import { test, expect } from "./support/test";

// A page that breaks (src/app/error.tsx): here, one gone to from another, whose
// own scripts never came, as on a phone that lost its signal on the way. What it
// says in full is in ../error-pages.spec.ts.

test.skip(!productionBuild, "a dev server covers a page that broke with its own");

const scriptsOf = async (page: Page, path: string) => {
  const html = await (await page.request.get(path)).text();
  return new Set([...html.matchAll(/\/_next\/static\/[^"\\ ?]+\.js/g)].map(([address]) => address));
};

test("a page that broke offers another try, which asks for it again and brings it", async ({ page }) => {
  const [others, own] = [await scriptsOf(page, "/about"), await scriptsOf(page, "/faq")];
  const alone = [...own].filter((address) => !others.has(address));
  expect(alone.length).toBeGreaterThan(0);
  let down = true;
  await page.route(
    (url) => alone.includes(url.pathname),
    (route) => (down ? route.abort() : route.continue()),
  );
  await page.goto("/about");
  await page.getByRole("contentinfo").getByRole("link", { name: "Common questions", exact: true }).click();
  const title = page.getByRole("main").getByRole("heading", { level: 1 });
  await expect(title).toHaveText("Something went wrong here.");
  // The site around it is still there.
  await expect(page.getByRole("contentinfo")).toBeVisible();
  await expect(page.getByRole("link", { name: "Send me a note", exact: true })).toHaveAttribute("href", "/inquire");

  down = false;
  const asked = page.waitForRequest((request) => new URL(request.url()).pathname === "/faq");
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await asked;
  await expect(title).toHaveText("Common questions");
});
