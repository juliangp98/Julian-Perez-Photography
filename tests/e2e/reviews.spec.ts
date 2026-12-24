import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";
import { monthYear } from "../../src/lib/field-format";
import { siteSettingsFallback } from "../../src/lib/site-settings-data";

// The reviews section (components/marketing/GoogleReviews): Google's own while
// its key works, and the list typed into Studio while it doesn't, which says
// nothing that would read as Google's. All but the last test draw the section
// in a process of its own, with Google and Studio played by the script.

type Report = { message: string; cause: string; tags?: object; extra?: object; level?: string };
type Drawn = { grid: string; carousel: string; asked: number; reports: Report[] };

async function drawn(input: object = {}): Promise<Drawn> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "tests/e2e/support/render-reviews.tsx", JSON.stringify(input)],
    { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 },
  );
  return JSON.parse(stdout) as Drawn;
}

// The text on the page, without the tags and React's own comments.
const words = (html: string) => html.replace(/<!--.*?-->/g, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const review = (author: string, relativeTime: string) => ({ author, rating: 5, relativeTime, text: `Words from ${author}.` });

const { testimonials, googleProfileUrl } = siteSettingsFallback;

// A review's name has its month and year under it, or stands alone, with no
// empty line under it, when it has none.
function expectDated(html: string, { author, relativeTime }: { author: string; relativeTime: string }, where: string) {
  const when = monthYear(relativeTime);
  if (when) expect(words(html), `${where}: ${author}`).toContain(`${author} ${when}`);
  else expect(html, `${where}: ${author}`).toContain(`>${author}</div></div>`);
}

test("every typed-in review in the code says the month and year it was left, or has an empty date when that isn't known", () => {
  expect(testimonials.length).toBeGreaterThan(0);
  const unread = testimonials.filter((t) => t.relativeTime !== "" && !monthYear(t.relativeTime));
  expect(unread.map((t) => `${t.author}: ${t.relativeTime}`)).toEqual([]);
});

test("the typed-in list shows the months that are known, no count and no average, and a link to all of them on Google", async () => {
  const { grid, carousel, asked, reports } = await drawn();
  for (const [name, html] of Object.entries({ grid, carousel })) {
    const text = words(html);
    expect(html, name).toMatch(new RegExp(`<a href="${googleProfileUrl}"[^>]*>See all reviews on Google</a>`));
    expect(html.match(/<a /g), `${name}: the only link`).toHaveLength(1);
    expect(text, name).not.toMatch(/\d+ reviews?\b/);
    expect(text, name).not.toMatch(/★ \d/);
    expect(text, name).not.toMatch(/\bago\b|Powered by Google/);
  }
  for (const t of testimonials.slice(0, 3)) expectDated(grid, t, "grid");
  for (const t of testimonials) expectDated(carousel, t, "carousel");
  // No key is no failure.
  expect({ asked, reports }).toEqual({ asked: 0, reports: [] });
});

test("a day typed in Studio shows its month and year, and a date that was only true once, or an empty one, shows nothing", async () => {
  const typed = [review("Casey Vale", "Sep 24, 2023"), review("Rowan Pike", "3 days ago"), review("Ash Lane", "")];
  const { grid, carousel } = await drawn({ typed });
  for (const [name, html] of Object.entries({ grid, carousel })) {
    const text = words(html);
    expect(text, name).toContain("Casey Vale September 2023");
    expect(text, name).not.toMatch(/Sep 24|\bago\b/);
    for (const t of typed) expectDated(html, t, name);
  }
});

test("Google's own reviews keep its words, its average, its count and its credit", async () => {
  const { grid, reports } = await drawn({
    google: {
      status: 200,
      body: {
        displayName: { text: "Example Studio" },
        rating: 4.9,
        userRatingCount: 31,
        googleMapsUri: "https://maps.example.com/studio",
        reviews: [
          { rating: 5, text: { text: "Lovely." }, relativePublishTimeDescription: "a month ago", authorAttribution: { displayName: "Sam Reed" } },
          { rating: 5, text: { text: "Great." }, authorAttribution: { displayName: "Kit Moss" } },
        ],
      },
    },
  });
  const text = words(grid);
  expect(text).toContain("Sam Reed a month ago");
  expect(text).toMatch(/★ 4\.9 · 31 reviews on Google/);
  expect(text).toContain("Powered by Google · See all reviews for Example Studio");
  expect(text).not.toContain(testimonials[0].author);
  expect(reports).toEqual([]);
});

test("a call Google refuses, or never answers, shows the typed-in list and is reported once a day, without the key", async () => {
  const message = "Google's reviews couldn't be read";
  const report = { message, tags: { route: "google-reviews", stage: "fetch" }, level: "warning", fingerprint: [message] };
  const refused = await drawn({ google: { status: 403, body: { error: { message: "a-secret-key is blocked" } } }, times: 3 });
  expect(refused.asked, "every page asks again").toBe(6);
  expect(refused.reports).toEqual([{ ...report, cause: "", extra: { status: 403 } }]);
  const silent = await drawn({ google: {}, times: 2 });
  expect(silent.reports).toEqual([{ ...report, cause: "TypeError: fetch failed" }]);
  for (const { grid, reports } of [refused, silent]) {
    expect(words(grid)).toContain("See all reviews on Google");
    expect(JSON.stringify(reports)).not.toContain("a-secret-key");
  }
});

// The suite's site has no key and no Studio, so it shows the typed-in list.
test("on the site: home, the inquiry page and the client page show the typed-in list", async ({ request }) => {
  for (const path of ["/", "/inquire", "/client"]) {
    const res = await request.get(path);
    expect(res.status(), path).toBe(200);
    const section = (await res.text()).match(/<section[^>]*>(?:(?!<section)[\s\S])*?See all reviews on Google[\s\S]*?<\/section>/)?.[0] ?? "";
    expect(section, path).toContain(`href="${googleProfileUrl}"`);
    expectDated(section, testimonials[0], path);
    expect(words(section), path).not.toMatch(/\bago\b|\d+ reviews?\b|★ \d/);
  }
});
