import { test as plain, type Page } from "@playwright/test";
import { test, expect } from "./support/test";
import { publicPaths } from "./support/pages";
import { crawl } from "../support/links";
import { openPhoneMenu, phoneMenu } from "../support/menu";
import { PHONE } from "../support/phone";

// Every link, picture and page anchor on the public pages works. The crawler
// (support/links.ts) reads the pages as they're sent, and the menus' links,
// which aren't in a page until it's opened, are gathered here in the browser.

// Every link in the header, with each of the desktop's menus opened in turn and
// then the phone's.
async function menuLinks(page: Page): Promise<string[]> {
  const { header } = phoneMenu(page);
  const found = new Set<string>();
  const gather = async () => {
    for (const href of await header.locator("a").evaluateAll((links) => links.map((link) => link.getAttribute("href") ?? ""))) {
      found.add(href);
    }
  };

  await page.goto("/");
  const triggers = header.getByRole("link", { name: /▾$/ });
  await expect(triggers).toHaveCount(4);
  for (const trigger of await triggers.all()) {
    // Pointing at it before the page runs its scripts opens nothing.
    await expect(async () => {
      await page.mouse.move(0, 0);
      await trigger.hover();
      await expect(trigger.locator("xpath=..").locator("a").nth(1)).toBeVisible({ timeout: 1_000 });
    }).toPass();
    await gather();
  }

  await page.setViewportSize(PHONE);
  await openPhoneMenu(page);
  await gather();
  return [...found];
}

test("every link and picture answers, with no redirect, and every page anchor has its place", async ({ page, baseURL, isMobile }) => {
  test.skip(isMobile, "the pages hold the same links at both sizes, and this opens both menus");
  // Every page of the site, each one compiled the first time on a dev server.
  test.setTimeout(10 * 60_000);
  const menu = await menuLinks(page);
  expect(menu).toEqual(expect.arrayContaining(["/services/weddings", "/portfolio/weddings", "/journal", "/portal"]));

  const { asked, broken, outside } = await crawl(baseURL!, { also: { "the menu": menu } });
  console.log(`Links that leave the site, not checked:\n${outside.map((line) => `  ${line}`).join("\n")}`);
  expect(asked).toBeGreaterThan(publicPaths().length);
  expect(broken).toEqual([]);
});

plain("the crawler names what doesn't work and where it was found, and asks nothing of another site", async () => {
  const html = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });
  const pages: Record<string, () => Response> = {
    "/sitemap.xml": () =>
      new Response("<urlset><url><loc>https://julianperezphotography.com/one</loc></url></urlset>", {
        headers: { "content-type": "application/xml" },
      }),
    "/one": () =>
      html(`
        <link rel="canonical" href="https://julianperezphotography.com/one"><h2 id="here">Here</h2>
        <a href="#here">Fine</a> <a href="#top">Fine</a> <a href="/two?a=1&amp;b=2#there">Fine</a>
        <a href="#nowhere">No such place</a> <a href="/two#nowhere">No such place</a>
        <a href="/old">Moved</a> <a href="/gone">Gone</a> <a href="/late">Never answers</a> <a href="http://[">Not one</a>
        <a href="mailto:someone@example.com">Mail</a> <a href="/api/data">Data</a> <a href="/files/1/a">A file</a>
        <a href="/portal/logout">Sign out</a> <a href="https://elsewhere.example.com/page">Elsewhere</a>
        <img src="/_next/image?url=%2Fmissing.png&amp;w=640&amp;q=75"
          srcset="/_next/image?url=%2Fsmall.png&amp;w=640&amp;q=75 640w, /_next/image?url=%2Fsmall.png&amp;w=750&amp;q=75 750w">
        <img src="/_next/image?url=https%3A%2F%2Fpictures.example.com%2Fa.jpg&amp;w=640&amp;q=75">`),
    "/two?a=1&b=2": () => html('<a name="there">There</a><iframe src="https://calendar.example.com/"></iframe>'),
    "/two": () => html("Two"),
    "/old": () => new Response(null, { status: 308, headers: { location: "/two" } }),
    "/small.png": () => new Response("", { headers: { "content-type": "image/png" } }),
    "/menu-only": () => html("In the menu"),
    "/client": () => html("Galleries"),
    "/portal": () => html("Sign in"),
    "/admin": () => html("Sign in"),
    "/questionnaire/weddings": () => html("Questions"),
    "/not-a-page": () => html('<a href="/from-the-missing-page">Home</a>', 404),
  };
  const asked: string[] = [];
  const ask = (async (input: string) => {
    const { origin, pathname, search } = new URL(input);
    asked.push(origin === "http://site.test" ? pathname + search : input);
    if (pathname === "/late") throw new Error("timed out");
    return pages[pathname + search]?.() ?? html("Nothing here", 404);
  }) as typeof fetch;

  const result = await crawl("http://site.test/anything", { ask, also: { "the menu": ["/menu-only", "/menu-gone"] } });
  expect(result.broken).toEqual([
    '"http://[" (on /one): not an address',
    "/from-the-missing-page (on /not-a-page): 404",
    "/gone (on /one): 404",
    "/late (on /one): no answer (timed out)",
    "/menu-gone (on the menu): 404",
    "/missing.png (on /one): 404",
    "/old (on /one): 308, to /two",
    "/one#nowhere (on /one): the page has nothing by that name",
    "/two#nowhere (on /one): the page has nothing by that name",
  ]);
  expect(result.outside).toEqual(["https://calendar.example.com/ (on /two?a=1&b=2)", "https://elsewhere.example.com/page (on /one)"]);
  expect(result.picturesElsewhere, "the photo on pictures.example.com").toBe(1);
  // Each address once, all of them the site's own, and none of those left alone.
  expect(new Set(asked).size).toBe(asked.length);
  expect(asked.filter((address) => !address.startsWith("/") || /^\/api|^\/files|logout/.test(address))).toEqual([]);
  expect(result.asked).toBe(asked.length - 1);
});
