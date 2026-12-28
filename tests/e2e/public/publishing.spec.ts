import type { APIRequestContext } from "@playwright/test";
import { portfoliosFallback } from "../../../src/lib/portfolios-data";
import { services } from "../../../src/lib/services-data";
import { FAKE_PROVIDERS_URL, productionBuild, type FakeCall } from "../support/fixtures";
import { NOT_A_PAGE, sitemapPaths } from "../support/links";
import { tag } from "../support/page-tags";
import { menuGroups, names, pageGroups } from "./support/menu-names";
import { notify, publish, settled, steerStudio, studioHolds, type Edits, type SitePage } from "./support/publishing";
import { publicStudio } from "./support/studio";
import { test, expect } from "./support/test";

// What the built site does when something is published in Studio, and when
// Studio is slow, down or empty. These change every page of the site, so they
// run after everything else and one at a time (the "publishing" project in
// playwright.public.config.ts), and any new test that does the same goes here.
//
// - Each test publishes its own starting point or reads it off the page, never
//   counting on the one before it, so the file can run twice on one site.
// - No notice is sent while a page is still being made. `publish` sees to that,
//   and a notice sent by itself has a `settled` before the next one.
// - Nothing is put back at the end: nothing runs after this, and the next run
//   starts from a new file and a new build.
//
// What a notice reads, marks, answers and opens is in ../sanity-webhook.spec.ts,
// and which way each kind of failed read goes in ../studio-read.spec.ts.

test.skip(!productionBuild, "a dev server stores no pages");
// Most of these have every page made again, one of them several times.
test.describe.configure({ timeout: 4 * 60_000 });

// Studio answering as usual, and an empty record of its reads: the record holds
// the whole build's by the first test.
test.beforeEach(async ({ request }) => {
  expect((await request.delete(`${FAKE_PROVIDERS_URL}/__calls`)).ok()).toBe(true);
});

const inStudio = (_id: string) => publicStudio().find((doc) => doc._id === _id)!;
const read = async (request: APIRequestContext, path: string) => (await request.get(path, { maxRetries: 2 })).text();

// ── What a page says, read from its HTML ──

const heading = (html: string) => /<h1[^>]*>([^<]*)<\/h1>/.exec(html)?.[1];
const prices = (html: string) => [...html.matchAll(/ data-price="true"[^>]*>([^<]+)/g)].map(([, price]) => price);

// The words of the card that leads to a page.
const card = (html: string, path: string) =>
  [...html.matchAll(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)]
    .find(([, href, inside]) => href === path && inside.includes("<h3"))?.[2]
    .replace(/<[^>]+>/g, "");

// The page's data for the browser comes after its HTML in pieces, cut anywhere,
// so it's joined up before anything is looked for in it.
const joined = (html: string) => html.replaceAll(/"\]\)<\/script><script>self\.__next_f\.push\(\[1,"/g, "");

// Whether the menu a page hands the browser has this name. The menu's names are
// in no page's HTML until it's opened, and the services are named in every
// page's structured data too, which would hide a menu that kept the old ones.
const inMenu = (html: string, name: string) => joined(html).includes(`\\"title\\":\\"${name}\\"`);

// ── One page ──

// Either of two, so a second run on the same site changes the heading as well.
const HEADINGS = ["A camera and a notebook", "Two cameras and a notebook"];
const anotherThan = (now: string | undefined) => HEADINGS.find((other) => other !== now)!;

test("the site opens an edited page itself, before anyone visits it", async ({ request }) => {
  const before = (await settled(request, "aboutPage"))["/about"];
  const edited = anotherThan(heading(before.html));
  // The notice's own read names its kind as a parameter, so this is a page's.
  const reads = async () => {
    const calls = (await (await request.get(`${FAKE_PROVIDERS_URL}/__calls?provider=studio`)).json()) as FakeCall[];
    return calls.filter(
      ({ status, query, body }) => status === 200 && String(query.query ?? body?.query).includes('_type == "aboutPage"'),
    ).length;
  };
  const already = await reads();

  studioHolds({ aboutPage: { heading: edited } });
  expect(await notify(request, "aboutPage")).toBe(200);
  await expect.poll(reads, { message: "About read again with nobody visiting it" }).toBeGreaterThan(already);
  expect(heading((await settled(request, "aboutPage"))["/about"].html)).toBe(edited);
});

test("with Studio slow, a visitor gets the old page at once, and the new one after", async ({ request }) => {
  const old = heading((await settled(request, "aboutPage"))["/about"].html);
  const edited = anotherThan(old);
  await steerStudio({ studioDelayMs: 3_000, studioPagesOnly: true });
  studioHolds({ aboutPage: { heading: edited } });
  expect(await notify(request, "aboutPage")).toBe(200);

  const visit = await request.get("/about", { maxRetries: 2 });
  expect(visit.headers()["x-nextjs-cache"]).toBe("STALE");
  expect(heading(await visit.text())).toBe(old);
  expect(heading((await settled(request, "aboutPage"))["/about"].html)).toBe(edited);
});

test("with the home photo taken out, Home opens with its words under the plain menu, and its recent work doesn't wait to be near", async ({ page, request }) => {
  await publish(request, { siteSettings: { heroImage: null } }, [{ kind: "siteSettings" }]);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator("[data-home-photo]")).toHaveCount(0);
  await expect(page.locator(".menu-glass").first()).toBeHidden();
  const recent = page.getByRole("main").locator("section").filter({ has: page.getByRole("heading", { name: "Recent work", level: 2, exact: true }) });
  const waits = await recent.locator("img").evaluateAll((all) => all.map((picture) => (picture as HTMLImageElement).loading));
  expect(waits).toEqual(["eager", "eager", "eager", "lazy", "lazy", "lazy"]);
});

// ── Every page ──

test("a service renamed, a whole group hidden and another booking line are on every page", async ({ page, request }) => {
  const NAME = "Window Light Portraits";
  const LINE = "Booking one season at a time";
  const HIDDEN = ["corporate-community-events", "concerts-performances", "brand-commercial", "real-estate"];
  const gone = "/services/real-estate";
  const pages = await publish(
    request,
    {
      "service-portraiture": { title: NAME },
      siteSettings: { bookingStatus: LINE },
      ...Object.fromEntries(HIDDEN.map((slug) => [`service-${slug}`, { hidden: true }])),
    },
    // The journal too, and first: the last test here leaves it with other posts,
    // and a list of posts is kept until something in the journal is published.
    [{ kind: "journalPost" }, { kind: "serviceCategory", slug: "real-estate" }, { kind: "siteSettings" }],
    { also: [gone] },
  );

  const { "/sitemap.xml": sitemap, ...withWords } = pages;
  expect(Object.keys(withWords)).toEqual(
    expect.arrayContaining(["/", "/services/portraiture", "/portfolio/weddings", "/journal/first-snow", "/inquire", "/client", NOT_A_PAGE, gone]),
  );
  const lacks = (html: string) => !inMenu(html, NAME) || !joined(html).includes(LINE);
  const old = Object.entries(withWords).filter(([, { html }]) => lacks(html));
  expect(old.filter(([, { stored }]) => stored).map(([path]) => path), "stored pages with the old words").toEqual([]);
  // One drawn on each visit may have been handed the answer kept before this,
  // once, while the new one was on its way.
  for (const [path] of old) {
    await expect.poll(async () => lacks(await read(request, path)), { message: `${path} has the old words`, timeout: 10_000 }).toBe(false);
  }

  expect(pages[gone].status).toBe(404);
  const listed = sitemapPaths(sitemap.html);
  expect(listed).toContain("/services/portraiture");
  expect(listed.filter((path) => HIDDEN.some((slug) => path === `/services/${slug}`))).toEqual([]);

  // A group with none of its services on the site has no questions to filter to.
  expect(pages["/faq"].html).toContain("Family &amp; Life Events");
  expect(pages["/faq"].html).not.toContain("Business &amp; Shows");

  await page.goto("/about");
  const menu = await menuGroups(page, "/services");
  expect(names(menu)).toContain(NAME);
  expect(menu.map((group) => group.title)).toEqual(["Weddings & Couples", "Personal & Pro Portraits", "Family & Life Events"]);
  // A gallery has its own switch, so the group stays there.
  expect((await menuGroups(page, "/portfolio")).map((group) => group.title)).toContain("Business & Shows");
  await expect(page.getByRole("contentinfo").getByText(LINE, { exact: true })).toBeVisible();

  // The cards say nothing of a group with none, so its line is looked for too.
  await page.goto("/services");
  expect(await pageGroups(page, "/services")).toEqual(menu);
  await expect(page.getByRole("main").getByText("Family & Life Events", { exact: true })).toBeVisible();
  await expect(page.getByRole("main").getByText("Business & Shows")).toHaveCount(0);

  // Nor has Home a card of names for it.
  await page.goto("/");
  await expect(page.getByRole("main").getByText("Family & Life Events", { exact: true })).toBeVisible();
  await expect(page.getByRole("main").getByText("Business & Shows")).toHaveCount(0);
});

// Drawn on each visit, so there's no copy of them to keep.
const PER_VISIT = ["/inquire", "/portal", "/admin", "/questionnaire/weddings"];

test("with Studio down after an edit, every page stays as it was, and has the edit once Studio is back", async ({ request }) => {
  // What tells Studio's content from the code's, on every page.
  const MARKER = "Quiet Portraits";
  const packages = inStudio("service-weddings").packages as { name: string }[];
  const miniAt = (price: string): Edits => ({
    "service-weddings": { packages: packages.map((p) => (p.name === "Mini" ? { ...p, price } : p)) },
    "service-portraiture": { title: MARKER },
  });
  const weddings = { kind: "serviceCategory", slug: "weddings" } as const;

  // Never looked for in a whole page: an answer in its questions names a price.
  const before = await publish(request, miniAt("$950"), [weddings]);
  expect(prices(before["/services/weddings"].html)).toContain("$950");
  expect(card(before["/services"].html, "/services/weddings")).toContain("from $950");

  // Down for the pages alone, so the notice marks them all and each one fails.
  await steerStudio({ studioDown: "dropped", studioPagesOnly: true });
  studioHolds(miniAt("$975"));
  expect(await notify(request, weddings.kind, weddings.slug)).toBe(200);
  const after = await settled(request, weddings.kind);
  // By path: two whole pages side by side would be megabytes of a failure.
  const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (path) => !PER_VISIT.includes(path) && (before[path]?.status !== after[path]?.status || before[path]?.html !== after[path]?.html),
  );
  expect(changed, "pages that changed with Studio down").toEqual([]);
  for (const path of PER_VISIT) {
    expect(after[path].status, path).toBe(200);
    expect(inMenu(after[path].html, MARKER), `${path} has Studio's names`).toBe(true);
  }

  // Down for the notice too. Waiting here also lets the last failed try end: one
  // still going when Studio is back would leave its page looking new.
  await steerStudio({ studioDown: "500", studioPagesOnly: false });
  expect(await notify(request, weddings.kind, weddings.slug)).toBe(503);
  expect(prices((await settled(request, weddings.kind))["/services/weddings"].html)).toContain("$950");

  await steerStudio({ studioDown: "" });
  expect(await notify(request, weddings.kind, weddings.slug)).toBe(200);
  const back = await settled(request, weddings.kind);
  expect(prices(back["/services/weddings"].html)).toContain("$975");
  expect(card(back["/services"].html, "/services/weddings")).toContain("from $975");
});

test("with no service left in Studio, the code's own are listed, under Studio's groups", async ({ page, request }) => {
  const studio = publicStudio();
  const none = studio.filter((doc) => doc._type === "serviceCategory").map((doc) => [doc._id, null]);
  const pages = await publish(request, Object.fromEntries(none), [{ kind: "serviceCategory" }], { also: ["/services/pet"] });
  // Hidden in Studio, and not in the code.
  expect(pages["/services/pet"].status).toBe(200);

  const expected = studio
    .filter((doc) => doc._type === "categoryUmbrella")
    .sort((a, b) => Number(a.order) - Number(b.order))
    .map(({ id, title }) => ({
      title,
      names: services.filter((service) => !service.hidden && service.umbrella === id).map((service) => service.title),
    }));
  await page.goto("/services");
  const listed = await pageGroups(page, "/services");
  expect(listed).toEqual(expected);
  expect(await menuGroups(page, "/services")).toEqual(expected);
  expect(names(listed)).toContain("Graduation");
  expect(names(listed)).not.toContain("Caps & Gowns");
});

// ── What search engines are asked to skip ──

// What search engines are told of some galleries, by their pages and by the
// sitemap.
const LISTED = "index, follow, and on the sitemap";
const SKIPPED = "noindex, follow, and off the sitemap";
const told = (pages: Record<string, SitePage>, slugs: string[]) => {
  const listed = sitemapPaths(pages["/sitemap.xml"].html);
  return Object.fromEntries(
    slugs.map((slug) => {
      const path = `/portfolio/${slug}`;
      return [slug, `${tag(pages[path].html, "robots")}, and ${listed.includes(path) ? "on" : "off"} the sitemap`];
    }),
  );
};

test("a gallery's first photo puts it on the sitemap, and with its last one taken out search engines are asked to skip it", async ({ request }) => {
  const slugs = ["weddings", "portraiture", "maternity"];
  const notice = { kind: "portfolioCategory", slug: "maternity" } as const;
  const asBuilt = await publish(request, {}, [notice]);
  expect(told(asBuilt, slugs)).toEqual({ weddings: LISTED, portraiture: LISTED, maternity: SKIPPED });

  const [aPhoto] = inStudio("portfolio-portraiture").gallery as Record<string, unknown>[];
  // Studio can leave an empty film list behind too.
  const edits = { "portfolio-maternity": { gallery: [aPhoto] }, "portfolio-portraiture": { gallery: [], videos: [] } };
  const swapped = await publish(request, edits, [notice]);
  expect(told(swapped, slugs)).toEqual({ weddings: LISTED, portraiture: SKIPPED, maternity: LISTED });
  // Skipped, it's still on the site, and offers photos and not films.
  expect(swapped["/portfolio/portraiture"].status).toBe(200);
  expect(swapped["/portfolio/portraiture"].html).toContain("Ask and I’ll send you photos from a session like yours.");
  expect(swapped["/portfolio/portraiture"].html).not.toContain("Ask and I’ll send you films");
  expect(card(swapped["/portfolio"].html, "/portfolio/portraiture")).toContain("Ask for a full gallery");
});

test("with Studio down search engines are asked to skip no more galleries than before, and to skip one emptied meanwhile once it's back", async ({ request }) => {
  const slugs = ["weddings", "portraiture", "maternity"];
  // The galleries' own kind, so it's their read that fails.
  const notice = { kind: "portfolioCategory", slug: "portraiture" } as const;
  const before = { weddings: LISTED, portraiture: LISTED, maternity: SKIPPED };
  expect(told(await publish(request, {}, [notice]), slugs)).toEqual(before);

  // Down for the pages alone, so the notice marks them all and each one fails.
  await steerStudio({ studioDown: "dropped", studioPagesOnly: true });
  studioHolds({ "portfolio-portraiture": { gallery: [] } });
  expect(await notify(request, notice.kind, notice.slug)).toBe(200);
  expect(told(await settled(request, notice.kind), slugs)).toEqual(before);

  // Down for the notice too, which marks nothing. Waiting once more lets the
  // last failed try end, as in the test of every page above.
  await steerStudio({ studioDown: "500", studioPagesOnly: false });
  expect(await notify(request, notice.kind, notice.slug)).toBe(503);
  expect(told(await settled(request, notice.kind), slugs)).toEqual(before);

  await steerStudio({ studioDown: "" });
  expect(await notify(request, notice.kind, notice.slug)).toBe(200);
  expect(told(await settled(request, notice.kind), slugs)).toEqual({ ...before, portraiture: SKIPPED });
});

test("with no gallery left in Studio, search engines are asked to skip none of the code's own, though all of them are empty", async ({ request }) => {
  const none = publicStudio().filter((doc) => doc._type === "portfolioCategory").map((doc) => [doc._id, null]);
  const pages = await publish(request, Object.fromEntries(none), [{ kind: "portfolioCategory" }]);
  const slugs = portfoliosFallback.filter(({ hidden }) => !hidden).map(({ slug }) => slug);
  // Hidden in Studio, and not in the code.
  expect(slugs).toContain("cultural-milestones");
  expect(told(pages, slugs)).toEqual(Object.fromEntries(slugs.map((slug) => [slug, LISTED])));
  expect(pages["/portfolio/weddings"].html).toContain("Ask and I’ll send you photos from a session like yours.");
});

test("a question on a service's page follows the page it leads to: its new name, and off the page once that's hidden", async ({ request }) => {
  const NAME = "Newborns at Home";
  const pages = await publish(
    request,
    { "service-newborn": { title: NAME }, "service-family-celebrations": { hidden: true } },
    [{ kind: "serviceCategory", slug: "newborn" }],
    { also: ["/services/family-celebrations"] },
  );
  const { html } = pages["/services/maternity"];
  const [, more] = /Planning something more\?<\/h2>([\s\S]*?)<\/section>/.exec(html)!;
  expect(more).toContain(NAME);
  expect(more).toContain("Planning ahead for the baby?");
  expect(more).not.toContain("Throwing a baby shower");
});

// ── The journal ──

test("a post published is at its address and first on the list, one taken down is gone at once, and with none the journal says so", async ({ request }) => {
  const added = "/journal/a-walk-after-the-rain";
  const taken = "/journal/what-to-bring";
  const options = { also: [added, taken] };
  // The slug a notice names, from a page's address.
  const about = (path: string) => ({ kind: "journalPost", slug: path.slice("/journal/".length) }) as const;
  const newPost: Edits = {
    "post-a-walk-after-the-rain": {
      ...inStudio("post-first-snow"),
      title: "A Walk After the Rain",
      slug: { _type: "slug", current: about(added).slug },
      publishedAt: "2026-07-01T14:00:00.000Z",
    },
  };
  const posts = (html: string) => [...html.matchAll(/ href="(\/journal\/[^"]+)"/g)].map(([, path]) => path);
  // What a page that isn't the journal's says of it, in its footer.
  const linked = (pages: Record<string, SitePage>) =>
    ["/about", "/client", "/services/weddings", NOT_A_PAGE].map((path) => pages[path].html.includes('href="/journal"'));

  // Looked for before there was a post, so its "not found" is what's kept.
  const asBuilt = await publish(request, {}, [about(taken)], options);
  expect(asBuilt[added].status).toBe(404);
  expect(asBuilt[taken].status).toBe(200);
  expect(asBuilt["/"].html).toContain("Latest story");
  expect(linked(asBuilt)).toEqual([true, true, true, true]);

  const published = await publish(request, newPost, [about(added)], options);
  expect(published[added].status).toBe(200);
  expect(heading(published[added].html)).toBe("A Walk After the Rain");
  expect(posts(published["/journal"].html)).toEqual([added, "/journal/a-barn-in-june", taken, "/journal/first-snow", "/journal/open-house"]);
  expect(sitemapPaths(published["/sitemap.xml"].html)).toContain(added);

  studioHolds({ ...newPost, "post-what-to-bring": null });
  expect(await notify(request, "journalPost", about(taken).slug)).toBe(200);
  expect((await request.get(taken, { maxRetries: 2 })).status(), "the very next visit").toBe(404);
  const without = await settled(request, "journalPost", options);
  expect(posts(without["/journal"].html)).toEqual([added, "/journal/a-barn-in-june", "/journal/first-snow", "/journal/open-house"]);

  const none = publicStudio().filter((doc) => doc._type === "journalPost").map((doc) => [doc._id, null]);
  const empty = await publish(request, Object.fromEntries(none), [about(added)], options);
  expect(empty[added].status).toBe(404);
  expect(heading(empty["/journal"].html)).toBe("First story is in the works");
  expect(tag(empty["/journal"].html, "robots")).toBe("noindex, follow");
  expect(linked(empty), "nothing leads to it").toEqual([false, false, false, false]);
  expect(sitemapPaths(empty["/sitemap.xml"].html)).not.toContain("/journal");

  // The first post brings them all back. It has no cover, which only a post made
  // outside Studio can lack, and it's whole without one, and with no others.
  const [only] = Object.entries(newPost);
  const first = await publish(request, { ...Object.fromEntries(none), [only[0]]: { ...only[1], coverImage: undefined } }, [about(added)], options);
  expect(linked(first)).toEqual([true, true, true, true]);
  expect(posts(first["/journal"].html)).toEqual([added]);
  for (const path of ["/journal", added]) {
    const [, main] = /<main[^>]*>([\s\S]*)<\/main>/.exec(first[path].html)!;
    expect(main, path).toContain("A Walk After the Rain");
    expect(main, path).not.toMatch(/<img|More stories/);
  }
  expect(tag(first["/journal"].html, "robots")).toBe("index, follow");
  expect(sitemapPaths(first["/sitemap.xml"].html)).toEqual(expect.arrayContaining(["/journal", added]));
  expect(empty["/"].html).not.toContain("Latest story");
  expect(sitemapPaths(empty["/sitemap.xml"].html).filter((path) => path.startsWith("/journal/"))).toEqual([]);
});
