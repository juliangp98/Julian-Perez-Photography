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
    const links = html.match(/<a .*?<\/a>/g)!;
    expect(links, `${name}: the only link`).toHaveLength(1);
    expect(links[0], name).toContain(`href="${googleProfileUrl}"`);
    expect(words(links[0]).trim()).toBe(name === "grid" ? "All reviews on Google →" : "See all reviews on Google");
    expect(text, name).not.toMatch(/\d+ reviews?\b/);
    expect(text, name).not.toMatch(/★ \d/);
    expect(text, name).not.toMatch(/\bago\b|Powered by Google/);
    // Read out as a rating and not as five stars, one by one.
    expect(html, name).toContain('role="img" aria-label="5 out of 5 stars"');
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

test("Google's own reviews keep its words, its reviewers' photos, its average, its count and its credit", async () => {
  const { grid, reports } = await drawn({
    google: {
      status: 200,
      body: {
        displayName: { text: "Example Studio" },
        rating: 4.9,
        userRatingCount: 31,
        googleMapsUri: "https://maps.example.com/studio",
        reviews: [
          { rating: 5, text: { text: "Lovely." }, relativePublishTimeDescription: "a month ago", authorAttribution: { displayName: "Sam Reed", photoUri: "https://photos.example.com/sam.jpg" } },
          { rating: 5, text: { text: "Great." }, authorAttribution: { displayName: "Kit Moss" } },
        ],
      },
    },
  });
  const text = words(grid);
  expect(text).toContain("Sam Reed a month ago");
  expect(grid.match(/<img [^>]*>/g)).toEqual([expect.stringContaining('src="https://photos.example.com/sam.jpg" alt="Sam Reed profile photo"')]);
  expect(text).toMatch(/★ 4\.9 · 31 reviews on Google/);
  expect(text).toContain("Powered by Google · See all reviews for Example Studio");
  // The average stands where the typed-in list has its link.
  expect(text).not.toContain("All reviews on Google");
  expect(text).not.toContain(testimonials[0].author);
  expect(reports).toEqual([]);
});

test("Home passes over a review that's stars alone for the next with words, and with none it has no reviews, while the average stays Google's", async () => {
  const from = (reviews: [author: string, text?: string][]) => ({
    google: {
      status: 200,
      body: {
        rating: 4.8,
        userRatingCount: 12,
        reviews: reviews.map(([displayName, text]) => ({ rating: 5, ...(text && { text: { text } }), authorAttribution: { displayName } })),
      },
    },
  });
  const some = await drawn(from([["Stars Alone"], ["Sam Reed", "Lovely."], ["Blank Page", " "], ["Kit Moss", "Great."], ["Ash Lane", "Kind."], ["Rowan Pike", "Quick."]]));
  expect([...some.grid.matchAll(/<blockquote[^>]*>([^<]*)/g)].map(([, text]) => text)).toEqual(["Lovely.", "Great.", "Kind."]);
  expect(words(some.grid)).toMatch(/★ 4\.8 · 12 reviews on Google/);
  // The carousel holds every one of them.
  expect(words(some.carousel)).toContain("Stars Alone");

  const none = await drawn(from([["Stars Alone"], ["Blank Page", " "]]));
  expect(none.grid).toBe("");
  expect(words(none.carousel)).toContain("Stars Alone");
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
    expect(words(grid)).toContain("All reviews on Google →");
    expect(JSON.stringify(reports)).not.toContain("a-secret-key");
  }
});

// The suite's site has no key and no Studio, so it shows the typed-in list.
test("on the site: home, the inquiry page and the client page show the typed-in list", async ({ request }) => {
  for (const path of ["/", "/inquire", "/client"]) {
    const res = await request.get(path);
    expect(res.status(), path).toBe(200);
    const section = (await res.text()).match(/<section[^>]*>(?:(?!<section)[\s\S])*?[Aa]ll reviews on Google[\s\S]*?<\/section>/)?.[0] ?? "";
    expect(section, path).toContain(`href="${googleProfileUrl}"`);
    expectDated(section, testimonials[0], path);
    expect(words(section), path).not.toMatch(/\bago\b|\d+ reviews?\b|★ \d/);
  }
});
