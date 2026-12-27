import { test, expect, type APIRequestContext } from "@playwright/test";
import { portfoliosFallback } from "../../src/lib/portfolios-data";
import { QUESTIONNAIRES } from "../../src/lib/questionnaires";
import { searchedName, services } from "../../src/lib/services-data";
import { SITE_URL } from "../../src/lib/site-settings-data";
import { sitemapPaths } from "./support/links";
import { tag } from "./support/page-tags";
import { structured } from "./support/structured-data";

// What each public page tells search engines and shared links: its own address
// and title, not the home page's. The pages are read as a link preview reads
// them, which gets every tag in the first answer. The test site has no Studio,
// so no page has a photo and none names a picture. Which photo a page is given,
// and how it's cut, is the rule in site-photos.spec.ts, and the picture each kind
// of page names with a Studio that has photos is in public/studio-pages.spec.ts.

const PREVIEW = { "user-agent": "facebookexternalhit/1.1" };
const SITE_NAME = "Julian Perez Photography";

async function read(request: APIRequestContext, path: string) {
  const res = await request.get(path, { headers: PREVIEW });
  return { status: res.status(), html: await res.text() };
}

const pageTitle = (html: string) => html.match(/<title[^>]*>([^<]*)<\/title>/)?.[1];

async function listed(request: APIRequestContext): Promise<string[]> {
  const xml = await (await request.get("/sitemap.xml")).text();
  for (const [, address] of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) expect(address.startsWith(SITE_URL), address).toBe(true);
  return sitemapPaths(xml);
}

test("the sitemap lists no page that asks not to be indexed, the journal among them while it has no post", async ({ request }) => {
  const paths = await listed(request);
  expect(paths).toEqual(expect.arrayContaining(["/", "/questionnaire", "/services/weddings", "/portfolio/weddings"]));
  expect(new Set(paths).size, "each page once").toBe(paths.length);
  // Every gallery is empty here and none is left out: they're the code's own,
  // and only Studio can say that one has nothing (public/galleries.spec.ts).
  const galleries = portfoliosFallback.filter(({ hidden }) => !hidden).map(({ slug }) => `/portfolio/${slug}`);
  expect(paths).toEqual(expect.arrayContaining(galleries));
  for (const service of Object.keys(QUESTIONNAIRES)) expect(paths).not.toContain(`/questionnaire/${service}`);
  expect(paths).not.toContain("/client");
  // With no Studio there's no post, and nothing links to the journal
  // (public/publishing.spec.ts has it both ways). Its page is still there.
  expect(paths).not.toContain("/journal");
  const journal = await read(request, "/journal");
  expect(journal.status).toBe(200);
  expect(tag(journal.html, "robots")).toBe("noindex, follow");
  expect(journal.html).not.toContain('href="/journal"');
  // When a page changed is known only for a journal post (journal-body.spec.ts
  // has some).
  expect(await (await request.get("/sitemap.xml")).text()).not.toContain("<lastmod>");
});

test("every page in the sitemap names its own address and title", async ({ request }) => {
  test.slow(); // Every page of the site, some compiled for the first time.
  const shareTitles = new Map<string, string>();
  for (const path of await listed(request)) {
    const { status, html } = await read(request, path);
    const url = path === "/" ? SITE_URL : `${SITE_URL}${path}`;
    const title = tag(html, "og:title") ?? "";
    expect.soft(status, path).toBe(200);
    expect.soft(tag(html, "canonical"), `${path}: canonical`).toBe(url);
    expect.soft(tag(html, "og:url"), `${path}: share address`).toBe(url);
    expect.soft(title, `${path}: share title`).not.toBe("");
    expect.soft(tag(html, "twitter:title"), `${path}: twitter title`).toBe(title);
    // Home's title holds the site's name already.
    expect.soft(pageTitle(html), `${path}: title`).toBe(path === "/" ? title : `${title} · ${SITE_NAME}`);
    expect.soft(shareTitles.get(title), `${path} shares its title with another page`).toBeUndefined();
    shareTitles.set(title, path);
    expect.soft(tag(html, "og:description"), `${path}: share text`).toBe(tag(html, "description"));
    expect.soft(tag(html, "og:site_name"), `${path}: site name`).toBe(SITE_NAME);
    expect.soft(tag(html, "og:locale"), `${path}: locale`).toBe("en_US");
    expect.soft(tag(html, "og:type"), `${path}: type`).toBe("website");
    expect.soft(tag(html, "robots"), `${path}: robots`).toBe("index, follow");
    // No photo leaves the picture out, in the tags and the business details.
    expect.soft(tag(html, "og:image"), `${path}: picture`).toBeUndefined();
    expect.soft(tag(html, "twitter:image"), `${path}: twitter picture`).toBeUndefined();
    expect.soft(html, `${path}: the missing picture`).not.toContain("/og.jpg");
    // The business once on every page, and the page's own beside it.
    const { LocalBusiness: business = [], Service = [], FAQPage = [], BreadcrumbList = [], ...others } = structured(html);
    expect.soft(business.map((b) => b.url), `${path}: the business`).toEqual([SITE_URL]);
    const service = services.find((s) => path === `/services/${s.slug}`);
    expect.soft(Service.map((b) => b.url), `${path}: the service`).toEqual(service ? [url] : []);
    if (service) expect.soft(Service[0]?.name, `${path}: the service's name`).toBe(searchedName(service));
    expect.soft(FAQPage.length, `${path}: questions`).toBeLessThanOrEqual(1);
    if (path === "/faq" || path === "/services/weddings") expect.soft(FAQPage, `${path}: questions`).toHaveLength(1);
    // A gallery and a service tell of the way to it. With no photo a gallery has
    // none to tell of.
    expect.soft(BreadcrumbList, `${path}: the way to it`).toHaveLength(service || path.startsWith("/portfolio/") ? 1 : 0);
    expect.soft(Object.keys(others), `${path}: nothing else`).toEqual([]);
    // Nothing is left to next/script, which queues a tag for the browser.
    expect.soft(html, `${path}: queued scripts`).not.toMatch(/__next_s[^<]*ld\+json/);
  }
});

test("a search engine is told a service is photography, once, unless it's the films", () => {
  for (const [slug, title, said] of [
    ["weddings", "Weddings", "Weddings Photography"],
    ["real-estate", "Real Estate & Airbnb", "Real Estate & Airbnb Photography"],
    ["pet", "Pet Photography", "Pet Photography"],
    ["corporate-headshots", "Corporate Headshots", "Corporate Headshots"],
    ["wedding-films", "Wedding Films", "Wedding Films"],
  ]) {
    expect(searchedName({ slug, title }), title).toBe(said);
  }
});

test("a service's questionnaire names its own address and asks not to be indexed", async ({ request }) => {
  const { status, html } = await read(request, "/questionnaire/weddings");
  expect(status).toBe(200);
  expect(tag(html, "canonical")).toBe(`${SITE_URL}/questionnaire/weddings`);
  expect(tag(html, "og:url")).toBe(`${SITE_URL}/questionnaire/weddings`);
  expect(tag(html, "robots")).toBe("noindex, follow");
  expect(html).not.toContain("/og.jpg");
});

test("a link's own details stay out of the address a page names", async ({ request }) => {
  const { html } = await read(request, "/inquire?service=weddings&utm_source=ig");
  expect(tag(html, "canonical")).toBe(`${SITE_URL}/inquire`);
});

test("the private pages and a page that isn't there name no address, least of all home's", async ({ request }) => {
  for (const path of ["/portal", "/admin", "/no-such-page"]) {
    const { status, html } = await read(request, path);
    expect(status, path).toBe(path === "/no-such-page" ? 404 : 200);
    expect(pageTitle(html), path).toBeTruthy();
    expect(tag(html, "canonical"), path).toBeUndefined();
    expect(tag(html, "og:url"), path).toBeUndefined();
    expect(html, path).not.toContain("/og.jpg");
  }
  expect(tag((await read(request, "/client")).html, "robots")).toBe("noindex, nofollow");
});
