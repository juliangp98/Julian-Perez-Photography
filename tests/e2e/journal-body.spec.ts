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
    // In development next/image asks for a photo's host to be in the config,
    // which it can't see here.
    { timeout: 30_000, env: { ...process.env, NODE_ENV: "production" } },
  );
  return stdout;
}

test("a list that starts indented has no bullet or number beside an empty line", async () => {
  for (const kind of ["bullet", "number"] as const) {
    const html = await drawn([item("Indented", 2, kind), item("Plain", 1, kind)]);
    expect(html, kind).toMatch(/^<(ul|ol)[^>]*><li class="list-none"><(ul|ol)/);
    expect(html.match(/list-none/g), kind).toHaveLength(1);
    for (const text of ["Indented", "Plain"]) expect(html, kind).toContain(`<li>${text}`);
  }
});

test("an item with a list under it keeps its own marker", async () => {
  const html = await drawn([item("Outer", 1), item("Inner", 2)]);
  expect(html).not.toContain("list-none");
  expect(html).toMatch(/<li>Outer<ul/);
});

test("a photo in a post shows the caption typed in Studio, and never its description", async () => {
  const photo = (fields: object) => ({
    _type: "image",
    _key: "photo",
    // The photo's own address, which the ones drawn are made from.
    asset: { url: "https://cdn.sanity.io/images/e2eproject/made-up/0123456789abcdef0123456789abcdef01234567-1600x1000.jpg" },
    alt: "Two people crossing a field",
    ...fields,
  });
  const [captioned, blank, plain] = await Promise.all([{ caption: "The hour before dinner" }, { caption: "  " }, {}].map((fields) => drawn([photo(fields)])));
  expect(captioned).toMatch(/<figcaption[^>]*>The hour before dinner<\/figcaption>/);
  for (const html of [captioned, blank, plain]) expect(html).toContain('alt="Two people crossing a field"');
  for (const html of [blank, plain]) expect(html).not.toContain("figcaption");

  // The room it's given is the shape Studio's crop leaves of it.
  const metadata = { dimensions: { width: 1600, height: 1000 } };
  const [whole, cut] = await Promise.all(
    [{}, { crop: { left: 0.5, right: 0, top: 0, bottom: 0 } }].map((fields) => drawn([photo({ asset: { ...photo({}).asset, metadata }, ...fields })])),
  );
  expect(whole).toContain('width="1600" height="1000"');
  expect(cut).toContain('width="800" height="1000"');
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
    post("ahead", new Date(Date.now() + hour / 2).toISOString()),
    post("undated"),
    // Two at one address, the later one first.
    post("shared", new Date(Date.now() + hour).toISOString(), "shared-ahead"),
    post("shared", new Date(Date.now() - 2 * hour).toISOString(), "shared-out"),
  ];
  const read = async (of: typeof posts) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["--import", "tsx", "tests/e2e/support/read-journal.ts", JSON.stringify(of)],
      { timeout: 30_000 },
    );
    return JSON.parse(stdout);
  };
  const { journal, ...answers } = await read(posts);
  // Which post is next, then the list, kept no longer than until that one's out,
  // and a minute from then.
  const [[next, until], after] = journal.map(({ lives }: { lives: number[] }) => lives);
  expect(next).toBe(3600);
  expect(until).toBeGreaterThan(1700);
  expect(until).toBeLessThanOrEqual(1800);
  expect(after).toEqual([3600, 60]);
  expect(journal[0].slugs).toEqual(["out", "shared"]);
  // With none waiting, for the usual hour.
  expect((await read([posts[0], posts[2]])).journal[0].lives).toEqual([3600, 3600]);
  expect(answers).toEqual({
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
