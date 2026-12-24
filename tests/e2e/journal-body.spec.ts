import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";
import { SITE_URL } from "../../src/lib/site-settings-data";

// A journal post's body as it's drawn (components/marketing/PortableText),
// and which posts the site's queries find and the sitemap dates, run without a
// browser or server: the suite has no Sanity posts to open.

const item = (text: string, level: number, listItem: "bullet" | "number" = "bullet") => ({
  _type: "block",
  _key: text,
  style: "normal",
  listItem,
  level,
  markDefs: [],
  children: [{ _type: "span", _key: "span", text, marks: [] }],
});

async function drawn(body: unknown[]): Promise<string> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "tests/e2e/support/render-portable-text.tsx", JSON.stringify(body)],
    { timeout: 30_000 },
  );
  return stdout;
}

test("a list that starts indented has no bullet or number beside an empty line", async () => {
  for (const kind of ["bullet", "number"] as const) {
    const html = await drawn([item("Indented", 2, kind), item("Plain", 1, kind)]);
    expect(html, kind).toMatch(/^<(ul|ol)[^>]*><li class="list-none"><(ul|ol)/);
    expect(html.match(/list-none/g), kind).toHaveLength(1);
    for (const text of ["Indented", "Plain"]) expect(html, kind).toContain(`<li class="leading-relaxed">${text}`);
  }
});

test("an item with a list under it keeps its own marker", async () => {
  const html = await drawn([item("Outer", 1), item("Inner", 2)]);
  expect(html).not.toContain("list-none");
  expect(html).toMatch(/<li class="leading-relaxed">Outer<ul/);
});

test("a post dated ahead, or with no date, is at no address and on no list, and opens once its time comes", async () => {
  const post = (slug: string, publishedAt?: string, id = slug) => ({
    _id: id,
    _type: "journalPost",
    title: slug,
    slug: { current: slug },
    featured: true,
    ...(publishedAt ? { publishedAt } : {}),
  });
  const hour = 3_600_000;
  const posts = [
    post("out", new Date(Date.now() - hour).toISOString()),
    post("ahead", new Date(Date.now() + hour).toISOString()),
    post("undated"),
    // Two at one address, the later one first.
    post("shared", new Date(Date.now() + hour).toISOString(), "shared-ahead"),
    post("shared", new Date(Date.now() - 2 * hour).toISOString(), "shared-out"),
  ];
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "tests/e2e/support/read-journal.ts", JSON.stringify(posts)],
    { timeout: 30_000 },
  );
  expect(JSON.parse(stdout)).toEqual({
    now: {
      found: { out: "out", ahead: null, undated: null, shared: "shared-out" },
      // The list of addresses, then the post at it, if it's one. Only the page
      // that finds a post ahead of its time is kept for a minute.
      kept: { out: [3600, 3600], ahead: [3600, 3600, 60], undated: [3600], shared: [3600, 3600] },
    },
    // The same answers, read once the time has come.
    later: {
      found: { out: "out", ahead: "ahead", undated: null, shared: "shared-out" },
      kept: { out: [3600, 3600], ahead: [3600, 3600], undated: [3600], shared: [3600, 3600] },
    },
    listed: ["out", "shared"],
    // With the date each was published, for the sitemap.
    addresses: [
      ["out", posts[0].publishedAt],
      ["shared", posts[4].publishedAt],
    ],
    featured: "out",
    related: ["out", "shared"],
    // The sitemap says when a page changed only where that's known: a post, by
    // its own date.
    dated: [
      { url: `${SITE_URL}/journal/out`, lastModified: posts[0].publishedAt },
      { url: `${SITE_URL}/journal/shared`, lastModified: posts[4].publishedAt },
    ],
  });
});
