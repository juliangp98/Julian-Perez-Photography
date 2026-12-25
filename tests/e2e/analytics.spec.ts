import { test as plainTest, type Locator, type Page, type Request } from "@playwright/test";
import { test, expect, hasTestStore, productionBuild } from "./support/fixtures";
import { formKeyFor } from "./support/auth-secret";
import { newProject } from "./support/test-store";
import { siteSettingsFallback } from "../../src/lib/site-settings-data";

// What the site's analytics and monitoring record, seen from the browser
// (src/lib/recording.ts says which pages may be counted, and
// src/components/SiteAnalytics.tsx acts on it). GA4 counts public pages and
// form pages without a key or prefill: each counted path sends one page_view,
// whose addresses keep the origin and path plus campaign tags, and never name
// a private page. A page that isn't counted always arrives as a full load,
// where gtag.js never loads. Google's analytics hosts don't resolve in the
// suite's Chromium (playwright.config.ts), so nothing reaches GA: the page's
// own window.dataLayer holds what gtag.js would have been told, and counts are
// read from it after each step with expect.poll. Also the report-only CSP's
// report-uri, and, on the production build, that the suite's browser sends
// nothing to Sentry and that its bundle carries no Session Replay.

const GA4_ID = siteSettingsFallback.analytics.ga4Id;

// Google's tag and analytics hosts, as playwright.config.ts blocks them.
const GOOGLE_HOST = /(^|\.)(googletagmanager\.com|google-analytics\.com|analytics\.google\.com|doubleclick\.net)$/;
const isGtag = (request: Request) => {
  const url = new URL(request.url());
  return url.hostname === "www.googletagmanager.com" && url.pathname === "/gtag/js";
};

// Every address the page asks for from now on, whatever the host.
function watchRequests(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (request) => seen.push(request.url()));
  return seen;
}
const toGoogle = (urls: string[]) => urls.filter((url) => /^https?:/.test(url) && GOOGLE_HOST.test(new URL(url).hostname));
// The addresses asked for from other hosts, decoded, so a page address
// carried inside a parameter reads as it is.
const offSite = (urls: string[], origin: string) =>
  urls
    .filter((url) => /^https?:/.test(url) && new URL(url).origin !== origin)
    .map((url) => {
      try {
        return decodeURIComponent(url);
      } catch {
        return url;
      }
    });

type Command = unknown[];

// window.dataLayer as the page holds it, each entry as an array, or null
// before GA4 is set up. gtag.js runs only an entry that is an Arguments object
// (it ignores an array), so the page first checks that every entry is one.
async function gaQueue(page: Page): Promise<Command[] | null> {
  return page.evaluate(() => {
    const dl = window.dataLayer;
    if (dl === undefined) return null;
    dl.forEach((entry, i) => {
      const kind = Object.prototype.toString.call(entry);
      if (kind !== "[object Arguments]") {
        throw new Error(`dataLayer[${i}] is ${kind}, not an Arguments object, so gtag.js would ignore it`);
      }
    });
    return dl.map((entry) => Array.from(entry as ArrayLike<unknown>));
  });
}

type Params = Record<string, unknown>;
const pageViewsIn = (queue: Command[] | null) =>
  (queue ?? []).filter((c) => c[0] === "event" && c[1] === "page_view").map((c) => c[2] as Params);
const pageViews = async (page: Page) => pageViewsIn(await gaQueue(page));

// A full load of a page GA4 counts, once its page_view is queued. SiteAnalytics
// queues all of a page's commands in one effect, ending with the page_view, so
// the queue is then complete.
async function loadCounted(page: Page, path: string, options?: { referer?: string }) {
  await page.goto(path, options);
  await expect.poll(async () => (await pageViews(page)).length).toBe(1);
}

// The root layout's analytics have run for the page as it loaded. Vercel
// Analytics adds its script in the same pass of effects as SiteAnalytics, or a
// later one, so once the script is there SiteAnalytics has made its choice.
async function analyticsRan(page: Page) {
  await expect(page.locator('script[data-sdkn="@vercel/analytics/next"]')).toBeAttached();
}

// A soft navigation through one of the site's own links. 30s: under next dev
// the first visit to a route waits on its compile.
async function follow(page: Page, link: Locator, path: string) {
  await link.click();
  await expect(page).toHaveURL(path, { timeout: 30_000 });
}
const footerLink = (page: Page, href: string) => page.getByRole("contentinfo").locator(`a[href="${href}"]`).first();
const homeLink = (page: Page) => page.getByRole("banner").locator('a[href="/"]').first();

test.describe("GA4", () => {
  test("a full load of the home page sets the address, configures without a page_view, then sends one", async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL!).origin;
    await loadCounted(page, "/");
    const queue = (await gaQueue(page)) ?? [];
    const set = queue.findIndex((c) => c[0] === "set");
    const config = queue.findIndex((c) => c[0] === "config");
    expect(queue[set]).toEqual(["set", { page_location: `${origin}/`, page_referrer: "" }]);
    expect(set).toBeLessThan(config);
    // The address is never given in config, where it would outrank every later set.
    expect(queue[config]).toEqual(["config", GA4_ID, { send_page_view: false }]);
    await expect.poll(() => pageViews(page)).toEqual([
      { page_location: `${origin}/`, page_referrer: "", page_title: expect.any(String) },
    ]);
  });

  test("a soft navigation sends one page_view for the new path, referred by the last", async ({ page, baseURL }) => {
    const origin = new URL(baseURL!).origin;
    await loadCounted(page, "/");
    await follow(page, footerLink(page, "/portfolio"), "/portfolio");
    await expect.poll(async () => (await pageViews(page)).length).toBe(2);
    expect((await pageViews(page))[1]).toEqual({
      page_location: `${origin}/portfolio`,
      page_referrer: `${origin}/`,
      page_title: expect.any(String),
    });
  });

  test("campaign tags stay on the landing page's address and never travel on into a referrer", async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL!).origin;
    await loadCounted(page, "/?utm_source=ig");
    await expect.poll(() => pageViews(page)).toEqual([
      { page_location: `${origin}/?utm_source=ig`, page_referrer: "", page_title: expect.any(String) },
    ]);
    await follow(page, footerLink(page, "/portfolio"), "/portfolio");
    await expect.poll(async () => (await pageViews(page)).length).toBe(2);
    expect((await pageViews(page))[1]).toEqual({
      page_location: `${origin}/portfolio`,
      page_referrer: `${origin}/`,
      page_title: expect.any(String),
    });
  });

  test("anything in the address beside campaign tags is left out", async ({ page, baseURL }) => {
    const origin = new URL(baseURL!).origin;
    await loadCounted(page, "/?utm_source=ig&email=a%40b.c");
    const queue = await gaQueue(page);
    expect(pageViewsIn(queue)[0].page_location).toBe(`${origin}/?utm_source=ig`);
    for (const text of ["email", "a%40b.c", "a@b.c"]) expect(JSON.stringify(queue)).not.toContain(text);
  });

  test("a service page's Inquire button is counted, at /inquire", async ({ page, baseURL }) => {
    const origin = new URL(baseURL!).origin;
    await loadCounted(page, "/services/weddings");
    await follow(page, page.locator('main a[href="/inquire?service=weddings"]').first(), "/inquire?service=weddings");
    await expect.poll(async () => (await pageViews(page)).map((v) => v.page_location)).toEqual([
      `${origin}/services/weddings`,
      `${origin}/inquire`,
    ]);
  });

  test("a service page's link about a bundle is counted, at /inquire", async ({ page, baseURL }) => {
    const origin = new URL(baseURL!).origin;
    const href = "/inquire?service=maternity&bundle=maternity-newborn";
    await loadCounted(page, "/services/maternity");
    await follow(page, page.locator(`main a[href="${href}"]`), href);
    await expect.poll(async () => (await pageViews(page)).map((v) => v.page_location)).toEqual([
      `${origin}/services/maternity`,
      `${origin}/inquire`,
    ]);
  });

  test("a referrer from a private page is cut to the site's origin", async ({ page, baseURL }) => {
    const origin = new URL(baseURL!).origin;
    await loadCounted(page, "/portfolio", { referer: `${origin}/portal/projects/x` });
    expect(await page.evaluate(() => document.referrer)).toBe(`${origin}/portal/projects/x`);
    await expect.poll(() => pageViews(page)).toEqual([
      { page_location: `${origin}/portfolio`, page_referrer: origin, page_title: expect.any(String) },
    ]);
  });

  test("the footer's Project portal reloads the portal as a full load, without GA4", async ({ page }) => {
    const requests = watchRequests(page);
    await loadCounted(page, "/");
    await expect.poll(() => toGoogle(requests).length).toBe(1);
    const googleBefore = toGoogle(requests).length;

    // The reload's load event; the soft navigation before it may wait on the
    // portal page's compile under next dev.
    const reloaded = page.waitForEvent("load", { timeout: 60_000 });
    await footerLink(page, "/portal").click();
    await reloaded;
    await expect(page).toHaveURL("/portal");
    await analyticsRan(page);
    expect(
      await page.evaluate(() => (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming).type),
    ).toBe("reload");
    expect(await gaQueue(page)).toBeNull();
    expect(toGoogle(requests)).toHaveLength(googleBefore);
  });

  test("the board's search, signed in, is never counted", async ({ adminPage: page, baseURL }) => {
    const origin = new URL(baseURL!).origin;
    const search = "e2e-board-search";
    const requests = watchRequests(page);
    await page.goto(`/admin/projects?q=${search}`);
    await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
    await analyticsRan(page);
    expect(toGoogle(requests)).toEqual([]);
    expect(await gaQueue(page)).toBeNull();
    for (const url of offSite(requests, origin)) expect(url).not.toContain(search);
  });

  test.describe("against the test store", () => {
    test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

    test("a keyed questionnaire link is never counted", async ({ adminRequest, page, baseURL }) => {
      const origin = new URL(baseURL!).origin;
      const p = await newProject(adminRequest, `Analytics ${Date.now()}`);
      const key = formKeyFor(p.id);
      const requests = watchRequests(page);
      await page.goto(`/questionnaire/weddings?project=${p.id}&key=${key}`);
      await expect(page.getByLabel("Email address")).toHaveValue(p.email);
      await analyticsRan(page);
      expect(toGoogle(requests)).toEqual([]);
      expect(await gaQueue(page)).toBeNull();
      for (const url of offSite(requests, origin)) {
        expect(url).not.toContain(key);
        expect(url).not.toContain(p.id);
      }
    });

    test("signed in to the portal, GA4 loads only on reaching a public page, and no entry names the portal", async ({
      adminRequest,
      portalPage,
      baseURL,
    }) => {
      const origin = new URL(baseURL!).origin;
      const p = await newProject(adminRequest, `Analytics portal ${Date.now()}`);
      const page = await portalPage(p.email);
      const requests = watchRequests(page);
      await page.goto("/portal");
      await expect(page).toHaveURL(/\/portal\/(dashboard|projects\/)/);
      await analyticsRan(page);
      expect(toGoogle(requests)).toEqual([]);
      expect(await gaQueue(page)).toBeNull();

      await follow(page, homeLink(page), "/");
      await expect.poll(() => toGoogle(requests).map((url) => new URL(url).pathname)).toEqual(["/gtag/js"]);
      // The page before was the site's own and isn't counted, so the referrer
      // is the site's origin (safeReferrer's rule for such a page).
      await expect.poll(() => pageViews(page)).toEqual([
        { page_location: `${origin}/`, page_referrer: origin, page_title: expect.any(String) },
      ]);
      expect(JSON.stringify(await gaQueue(page))).not.toContain("/portal");
    });
  });
});

test.describe("what the suite's browser can reach", () => {
  async function expectGtagUnresolved(page: Page) {
    const failures: string[] = [];
    page.on("requestfailed", (request) => {
      if (isGtag(request)) failures.push(request.failure()?.errorText ?? "");
    });
    await page.goto("/");
    await expect.poll(() => failures).toEqual(["net::ERR_NAME_NOT_RESOLVED"]);
  }

  test("Google's analytics hosts don't resolve", async ({ page }) => {
    await expectGtagUnresolved(page);
  });

  // The block is the browser's own (playwright.config.ts), not a fixture, so a
  // spec on @playwright/test's own `test` gets it too.
  plainTest("Google's analytics hosts don't resolve for a spec on @playwright/test's own test", async ({ page }) => {
    await expectGtagUnresolved(page);
  });

  test("nothing goes to Sentry while loading and moving between pages", async ({ page, baseURL }) => {
    test.skip(!productionBuild, "the browser's Sentry runs only in a production build");
    const origin = new URL(baseURL!).origin;
    const requests = watchRequests(page);
    await page.goto("/");
    // An uncaught error, which Sentry would send at once were it on.
    const thrown = page.waitForEvent("pageerror");
    await page.evaluate(() => {
      setTimeout(() => {
        throw new Error("An error from the e2e suite, which Sentry must not send.");
      });
    });
    await thrown;
    await follow(page, footerLink(page, "/portfolio"), "/portfolio");
    await follow(page, homeLink(page), "/");
    const toSentry = requests.filter((url) => {
      if (!/^https?:/.test(url)) return false;
      const u = new URL(url);
      return (u.origin === origin && u.pathname === "/monitoring") || /(^|\.)sentry\.io$/.test(u.hostname);
    });
    expect(toSentry).toEqual([]);
  });

  test("the browser bundle carries no Session Replay", async ({ page, baseURL }) => {
    test.skip(!productionBuild, "the scan reads the production build's chunks");
    const origin = new URL(baseURL!).origin;
    await page.goto("/");
    const chunks = (await page.evaluate(() => performance.getEntriesByType("resource").map((e) => e.name))).filter(
      (url) => {
        const u = new URL(url);
        return u.origin === origin && u.pathname.startsWith("/_next/static/chunks/") && u.pathname.endsWith(".js");
      },
    );
    expect(chunks.length).toBeGreaterThan(0);
    const bodies = await Promise.all(chunks.map(async (url) => (await page.request.get(url)).text()));
    bodies.forEach((body, i) => {
      expect(body, chunks[i]).not.toContain("replaysSessionSampleRate");
      expect(body, chunks[i]).not.toContain("replaysOnErrorSampleRate");
    });
    // The scan read the real bundle: Sentry's tracing is in it.
    expect(bodies.some((body) => body.includes("sentry-trace"))).toBe(true);
  });
});

test("the report-only CSP sends its reports to the site's own route", async ({ request }) => {
  const res = await request.get("/");
  const directives = (res.headers()["content-security-policy-report-only"] ?? "")
    .split(";")
    .map((d) => d.trim())
    .filter(Boolean);
  const named = (name: string) => directives.filter((d) => d.split(/\s+/)[0] === name);
  expect(named("report-uri")).toEqual(["report-uri /api/csp-report"]);
  expect(named("report-to")).toEqual([]);
  // connect-src keeps Sentry's hosts, as the browser's errors still reach Sentry.
  expect(named("connect-src")).toEqual([
    "connect-src 'self' https://*.sanity.io https://www.google-analytics.com https://analytics.google.com https://stats.g.doubleclick.net https://*.vercel-insights.com https://*.vercel-scripts.com https://vercel.com/api/blob/ https://*.sentry.io https://*.ingest.sentry.io",
  ]);
});
