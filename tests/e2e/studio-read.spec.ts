import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "@playwright/test";
import { aboutPageFallback } from "../../src/lib/about-data";
import { portfoliosFallback } from "../../src/lib/portfolios-data";
import { services } from "../../src/lib/services-data";
import { SITE_URL, siteSettingsFallback } from "../../src/lib/site-settings-data";
import type { SitePage } from "../../src/lib/site-pages";
import type { StudioKind } from "../../src/lib/studio-unread";
import { UMBRELLAS, type SiteSettings } from "../../src/lib/types";
import type { Asker, Getter, ReadInput, ReadResult, ReadStep } from "./support/read-studio";
import { runScript } from "./support/run-script";
import { STUDIO_DOCS, type StudioDoc } from "./support/studio-docs";
import type { StudioAnswer } from "./support/studio-stand-in";

// What the site does when Studio can't be read (src/lib/studio-read.ts): what
// each getter gives, or throws, for each way Studio can answer and each kind of
// page that asks, and what's reported. The site's own code in a process of its
// own (support/read-studio.ts), with Studio's answers made up there, so nothing
// reaches the network. Run without a browser or server.

const read = (steps: ReadStep[], input: Omit<ReadInput, "steps"> = {}) =>
  runScript<ReadResult[]>("read-studio", { ...input, steps } satisfies ReadInput);

// Each kind, and the name its one document in the stand-in Studio has.
const KINDS: Record<StudioKind, string> = {
  siteSettings: "Studio's name for the site",
  aboutPage: "Studio's heading",
  categoryUmbrella: "Studio's umbrella",
  serviceCategory: "Studio's service",
  portfolioCategory: "Studio's portfolio",
  journalPost: "Studio's post",
};
const kinds = Object.keys(KINDS) as StudioKind[];
const ASKERS: Asker[] = ["stored", "visit", "none"];

const unread = (kind: StudioKind) => ({
  name: "StudioUnread",
  digest: "StudioUnread",
  message: `Studio's ${kind} couldn't be read`,
});
const reportOf = (kind: StudioKind, ...cause: unknown[]) => ({
  level: "warning",
  tags: { route: "studio-read", stage: kind },
  errors: [`Error: Studio's ${kind} couldn't be read`, ...cause],
});

// Every step an hour after the last, so each failure has a report of its own.
const spaced = (steps: ReadStep[]) => steps.map((step) => ({ ...step, hoursLater: 1 }));
const each = (studio: StudioAnswer, of: StudioKind[] = kinds): (ReadStep & { get: StudioKind; asker: Asker })[] =>
  of.flatMap((get) => ASKERS.map((asker) => ({ get, studio, asker })));
const label = ({ get, studio, asker }: ReadStep) => `${get}, ${studio}, ${asker}`;

test("what Studio holds is used, and an emptied Studio gives the code's own content, with nothing reported", async () => {
  const steps = [...each("rows"), ...each("empty")];
  const results = await read(spaced(steps));
  results.forEach((result, i) => {
    const step = steps[i];
    expect(result, label(step)).toMatchObject({ threw: null, codes: step.studio === "empty", reports: [] });
    if (step.studio === "rows") expect(result.names, label(step)).toEqual([KINDS[step.get]]);
    // One read, of Studio itself and never its CDN's copy, kept an hour under
    // the kind's own tag.
    expect(result.asked, label(step)).toEqual([
      { kind: step.get, host: "placeholder.api.sanity.io", next: { revalidate: 3600, tags: [step.get] } },
    ]);
  });
});

test("with Studio not set up, the code's own content is used, nothing is asked for and nothing reported", async () => {
  const steps = [...each("500"), ...(["posts", "post", "slugs", "related", "pricesToKeep"] as const).map((get): ReadStep => ({ get, studio: "500" }))];
  const results = await read(steps, { configured: false });
  results.forEach((result, i) => {
    expect(result, label(steps[i])).toMatchObject({ threw: null, codes: true, asked: [], reports: [] });
  });
});

// Each way a read fails, how often the client asks, and the cause under the
// report. The client asks again when the connection or a gateway fails it, not
// when Studio itself says no.
const FAILURES: { studio: StudioAnswer; tries: number; of?: StudioKind[]; cause: (kind: StudioKind) => unknown[] }[] = [
  { studio: "500", tries: 1, cause: () => ["Error: Internal Server Error - Studio broke"] },
  { studio: "dropped", tries: 3, cause: () => ["TypeError: fetch failed", "Error: read ECONNRESET"] },
  { studio: "gateway", tries: 3, cause: () => [expect.stringMatching(/^Error: GET-request to .* resulted in HTTP 502 /)] },
  // The client's own limit and the site's are both ten seconds.
  { studio: "silent", tries: 1, cause: () => [expect.stringMatching(/^(TimeoutError|DeadlineError): /)] },
  // Rows, and not one of them with an address and an umbrella.
  {
    studio: "unusable",
    tries: 1,
    of: ["serviceCategory", "portfolioCategory"],
    cause: (kind) => [`Error: No ${kind === "serviceCategory" ? "service" : "portfolio"} in Studio has a slug and an umbrella.`],
  },
];

for (const { studio, tries, of, cause } of FAILURES) {
  test(`a failed read (${studio}) throws for a page about to be stored, and gives anyone else the code's content, each reported`, async () => {
    const steps = each(studio, of);
    const results = await read(spaced(steps));
    results.forEach((result, i) => {
      const { get, asker } = steps[i];
      const at = label(steps[i]);
      if (asker === "stored") expect(result, at).toMatchObject({ threw: unread(get), names: null });
      else expect(result, at).toMatchObject({ threw: null, codes: true });
      expect(result.asked, at).toHaveLength(tries);
      expect(result.reports, at).toHaveLength(1);
      expect(result.reports[0], at).toMatchObject(reportOf(get, ...cause(get)));
      // The kind and the cause, and nothing about who asked.
      expect(Object.keys(result.reports[0].tags as object).sort(), at).toEqual(["route", "stage"]);
      expect(result.reports[0].extra, at).toBeUndefined();
      // Nor the query that was sent, which a gateway's error quotes.
      expect(result.reports[0].text, at).not.toContain("query=");
      const event = JSON.parse(result.reports[0].text) as Record<string, unknown>;
      for (const field of ["request", "user", "breadcrumbs"]) expect(event[field], `${at}: ${field}`).toBeUndefined();
    });
  });
}

test("ten seconds is the whole wait, tries included, whether Studio never answers or a gateway fails slowly", async () => {
  const [silent, late, stored] = await read(
    spaced([
      { get: "siteSettings", studio: "silent" },
      // Three tries of four seconds each are more than ten.
      { get: "siteSettings", studio: "late" },
      { get: "siteSettings", studio: "late", asker: "stored" },
    ]),
  );
  for (const result of [silent, late, stored]) expect(result.waited).toBeGreaterThan(9.9);
  // Cut off at ten: the third try's own failure would have come after twelve.
  for (const result of [late, stored]) expect(result.reports).toMatchObject([reportOf("siteSettings", "DeadlineError: No answer within 10000 ms.")]);
  expect(late.codes).toBe(true);
  expect(stored.threw).toEqual(unread("siteSettings"));
});

test("each kind is reported once an hour, whoever asks and however it fails", async () => {
  const counts = async (steps: ReadStep[]) => (await read(steps)).map((r) => r.reports.map((report) => (report.tags as { stage: string }).stage));
  expect(
    await counts([
      { get: "siteSettings", studio: "500" },
      { get: "siteSettings", studio: "dropped", asker: "visit" },
      // A stored page asks again every few seconds.
      { get: "siteSettings", studio: "500", asker: "stored" },
      { get: "siteSettings", studio: "500", asker: "stored" },
      // Another kind has a report of its own.
      { get: "aboutPage", studio: "500" },
      { get: "aboutPage", studio: "500" },
      // An answer in between doesn't start the hour again.
      { get: "siteSettings", studio: "rows", hoursLater: 0.9 },
      { get: "siteSettings", studio: "500" },
      { get: "siteSettings", studio: "500", hoursLater: 0.1 },
      { get: "siteSettings", studio: "500" },
    ]),
  ).toEqual([["siteSettings"], [], [], [], ["aboutPage"], [], [], [], ["siteSettings"], []]);
});

test("the journal's own reads have no stand-in, so a failed one throws whoever asks", async () => {
  const gets: Getter[] = ["posts", "post", "slugs", "related"];
  const steps = gets.flatMap((get) => [
    ...ASKERS.map((asker): ReadStep => ({ get, studio: "500", asker })),
    { get, studio: "rows" as const },
    { get, studio: "empty" as const },
  ]);
  const results = await read(spaced(steps));
  results.forEach((result, i) => {
    const at = label(steps[i]);
    if (steps[i].studio === "500") {
      expect(result.threw, at).toEqual(unread("journalPost"));
      expect(result.reports, at).toMatchObject([reportOf("journalPost", "Error: Internal Server Error - Studio broke")]);
    } else {
      expect(result, at).toMatchObject({ threw: null, reports: [], codes: steps[i].studio === "empty" });
    }
  });
});

test("an address that was never a post's is answered from the one kept list, with no read of its own", async () => {
  const [none, post] = await read([
    { get: "noPost", studio: "rows" },
    { get: "post", studio: "rows" },
  ]);
  const list = { next: { revalidate: 3600, tags: ["journalPost"] } };
  expect(none).toMatchObject({ codes: true, asked: [list] });
  expect(post).toMatchObject({ codes: false, asked: [list, { next: { revalidate: 3600, tags: ["journalPost:studio-post", "journalPost"] } }] });
});

test("a price to be kept in a record is Studio's or nothing, and a page knows when the ones it shows aren't", async () => {
  const cases: { only?: StudioKind[]; studio: StudioAnswer; kept: StudioKind | null; unread: boolean }[] = [
    { studio: "rows", kept: null, unread: false },
    // Studio answered that it has none, so the code's are the prices.
    { studio: "empty", kept: null, unread: false },
    { studio: "500", only: ["serviceCategory"], kept: "serviceCategory", unread: true },
    { studio: "500", only: ["siteSettings"], kept: "siteSettings", unread: true },
    { studio: "unusable", only: ["serviceCategory"], kept: "serviceCategory", unread: true },
    // Nothing else on the page has a price.
    { studio: "500", only: ["aboutPage", "categoryUmbrella", "portfolioCategory", "journalPost"], kept: null, unread: false },
  ];
  const results = await read(cases.flatMap(({ studio, only }): ReadStep[] => [
    { get: "pricesToKeep", studio, only },
    { get: "pricesUnread", studio, only },
  ]));
  cases.forEach((c, i) => {
    const [kept, shown] = results.slice(i * 2, i * 2 + 2);
    expect(kept.threw, `case ${i}`).toEqual(c.kept && unread(c.kept));
    expect(shown.names, `case ${i}`).toEqual([c.unread]);
  });
  expect(results[0].names).toEqual([KINDS.siteSettings, KINDS.serviceCategory]);
  expect(results[2].codes).toBe(true);
});

// ── The settings, with boxes left empty ──

const settingsDoc = (fields: Record<string, unknown>): StudioDoc[] => [{ _id: "siteSettings", _type: "siteSettings", ...fields }];

test("a box left empty in the settings gives the code's value, whichever way it's empty, and what's filled is Studio's", async () => {
  const [{ names, reports }] = await read([
    {
      get: "settings",
      studio: "rows",
      docs: settingsDoc({
        siteName: "Studio's name for the site",
        // Emptied, blanked, and never there.
        tagline: "",
        bookingStatus: "  ",
        googleProfileUrl: null,
        // One box of several, and one inside another.
        calls: { discoveryCall: { label: "Studio's call" }, planningCall: { label: "", url: "https://example.com/planning" } },
        analytics: {},
        paymentInstructions: { cash: "Studio's cash line", venmo: " " },
        bundles: { firstOne: { price: 900 } },
        testimonials: [],
      }),
    },
  ]);
  const { calls, paymentInstructions, ...code } = siteSettingsFallback;
  expect(reports).toEqual([]);
  expect(names).toEqual([
    {
      ...code,
      siteName: "Studio's name for the site",
      calls: {
        ...calls,
        discoveryCall: { label: "Studio's call", url: calls.discoveryCall.url },
        planningCall: { label: calls.planningCall.label, url: "https://example.com/planning" },
      },
      paymentInstructions: { ...paymentInstructions, cash: "Studio's cash line" },
      bundles: { firstOne: { price: 900 } },
      // A list with nothing in it is Studio's all the same.
      testimonials: [],
      social: {},
    },
  ]);
});

test("a social link cleared in Studio is gone, all three of them included, and only without Studio's settings are they the code's", async () => {
  const instagram = "https://instagram.com/studios-own";
  const { social } = siteSettingsFallback;
  const cases: [Omit<ReadStep, "get">, SiteSettings["social"]][] = [
    // Studio keeps no `social` at all once its last box is cleared.
    [{ studio: "rows", docs: settingsDoc({}) }, {}],
    [{ studio: "rows", docs: settingsDoc({ social: {} }) }, {}],
    [{ studio: "rows", docs: settingsDoc({ social: { instagram, facebook: "" } }) }, { instagram }],
    [{ studio: "empty" }, social],
    [{ studio: "500" }, social],
  ];
  const results = await read(cases.map(([step]) => ({ get: "settings" as const, ...step })));
  results.forEach(({ names }, i) => {
    const links = (names![0] as { social: Record<string, string | null> }).social;
    expect(Object.fromEntries(Object.entries(links).filter(([, link]) => link)), `case ${i}`).toEqual(cases[i][1]);
  });
});

// ── The menu's names, and the forms' ──

const umbrella = (id: string, title: string, order: number): StudioDoc => ({ _id: id, _type: "categoryUmbrella", id, title, tagline: "", order });
const entry = (_type: StudioKind, slug: string, title: string, under: string, order: number, more = {}): StudioDoc => ({
  _id: `${_type}-${slug}`,
  _type,
  slug: { _type: "slug", current: slug },
  title,
  umbrella: { _type: "reference", _ref: under },
  order,
  // What a list of names has no use for.
  description: "More than a list needs.",
  ...more,
});
// In no order of their own, with what should be left out among them: a hidden
// one of each, a group with nothing to show, and what only an edit made outside
// Studio can leave, a service with no group and one with no address.
const MENU_DOCS: StudioDoc[] = [
  umbrella("family-life", "Studio's second group", 1),
  umbrella("portraits-pro", "Studio's empty group", 2),
  umbrella("brand-events", "Studio's first group", 0),
  entry("serviceCategory", "pet", "Studio's pets", "family-life", 2),
  entry("serviceCategory", "newborn", "Studio's newborns", "family-life", 0),
  entry("serviceCategory", "concerts-performances", "Studio's concerts", "brand-events", 1, { hidden: false }),
  entry("serviceCategory", "modeling", "Studio's modeling", "portraits-pro", 3, { hidden: true }),
  entry("serviceCategory", "graduation", "Studio's lost service", "no-such-group", 4),
  entry("serviceCategory", "maternity", "Studio's service with no page", "family-life", 5, { slug: undefined }),
  entry("portfolioCategory", "weddings", "Studio's hidden gallery", "brand-events", 0, { hidden: true }),
  entry("portfolioCategory", "newborn", "Studio's newborn gallery", "family-life", 1),
];
const STUDIO_MENU = {
  services: [
    { id: "brand-events", title: "Studio's first group", items: [{ slug: "concerts-performances", title: "Studio's concerts" }] },
    {
      id: "family-life",
      title: "Studio's second group",
      items: [
        { slug: "newborn", title: "Studio's newborns" },
        { slug: "pet", title: "Studio's pets" },
      ],
    },
  ],
  portfolios: [
    { id: "family-life", title: "Studio's second group", items: [{ slug: "newborn", title: "Studio's newborn gallery" }] },
  ],
};
// The code's list under these groups, as the menu has it.
const codesUnder = (groups: { id: string; title: string }[], list: { slug: string; title: string; umbrella: string; hidden?: boolean }[]) =>
  groups
    .map(({ id, title }) => ({
      id,
      title,
      items: list.filter((item) => item.umbrella === id && !item.hidden).map(({ slug, title }) => ({ slug, title })),
    }))
    .filter((group) => group.items.length > 0);
const STUDIO_GROUPS = [
  { id: "brand-events", title: "Studio's first group" },
  { id: "family-life", title: "Studio's second group" },
  { id: "portraits-pro", title: "Studio's empty group" },
];

test("the menu is handed an address and a title for each entry and nothing else, in Studio's order, without what's hidden or an empty group", async () => {
  // It's written into every page, so a field more here is a field more on each.
  const [menu, names, fromCode] = await read([
    { get: "menu", studio: "rows", docs: MENU_DOCS },
    { get: "serviceNames", studio: "rows", docs: MENU_DOCS },
    { get: "menu", studio: "empty" },
  ]);
  expect(menu).toMatchObject({ threw: null, reports: [] });
  expect(menu.names).toEqual([STUDIO_MENU]);
  // Three reads, each kept an hour under the tag its kind is published by.
  const byKind = (a: { kind: string }, b: { kind: string }) => a.kind.localeCompare(b.kind);
  expect([...menu.asked].sort(byKind)).toEqual(
    ["categoryUmbrella", "portfolioCategory", "serviceCategory"].map((kind) => ({
      kind,
      host: "placeholder.api.sanity.io",
      next: { revalidate: 3600, tags: [kind] },
    })),
  );
  // A form offers the same services, in the same order.
  expect(names.names).toEqual(STUDIO_MENU.services.flatMap((group) => group.items));

  // The code's own lists hold whole services, and give up no more of them.
  expect(fromCode.names).toEqual([{ services: codesUnder(UMBRELLAS, services), portfolios: codesUnder(UMBRELLAS, portfoliosFallback) }]);
  // Both have a hidden one to leave out, or that says less than it seems to.
  for (const list of [services, portfoliosFallback]) expect(list.some((item) => item.hidden)).toBe(true);
});

test("a list that's all hidden leaves the menu without one, and only a list with nothing in it gives the code's", async () => {
  const allHidden = MENU_DOCS.map((doc) => (doc._type === "serviceCategory" ? { ...doc, hidden: true } : doc));
  const [hidden, none, noNames] = await read([
    { get: "menu", studio: "rows", docs: allHidden },
    { get: "menu", studio: "empty", only: ["serviceCategory"], docs: MENU_DOCS },
    { get: "serviceNames", studio: "rows", docs: allHidden },
  ]);
  expect(hidden.names).toEqual([{ ...STUDIO_MENU, services: [] }]);
  expect(none.names).toEqual([{ ...STUDIO_MENU, services: codesUnder(STUDIO_GROUPS, services) }]);
  expect(noNames.names).toEqual([]);
});

test("one list that can't be read keeps a page from being stored, and on a visit only that one is the code's", async () => {
  const results = await read(
    spaced([
      { get: "menu", studio: "500", only: ["serviceCategory"], asker: "stored", docs: MENU_DOCS },
      { get: "menu", studio: "500", only: ["serviceCategory"], asker: "visit", docs: MENU_DOCS },
      { get: "menu", studio: "500", only: ["portfolioCategory"], asker: "visit", docs: MENU_DOCS },
      { get: "menu", studio: "500", only: ["categoryUmbrella"], asker: "stored", docs: MENU_DOCS },
      // Rows, and not one of them with an address and a group.
      { get: "menu", studio: "unusable", only: ["portfolioCategory"], asker: "stored", docs: MENU_DOCS },
    ]),
  );
  const [stored, visit, galleries, groups, unusable] = results;
  const down = "Error: Internal Server Error - Studio broke";
  expect(stored).toMatchObject({ threw: unread("serviceCategory"), names: null, reports: [reportOf("serviceCategory", down)] });
  expect(visit).toMatchObject({ threw: null, reports: [reportOf("serviceCategory", down)] });
  expect(visit.names).toEqual([{ ...STUDIO_MENU, services: codesUnder(STUDIO_GROUPS, services) }]);
  expect(galleries.names).toEqual([{ ...STUDIO_MENU, portfolios: codesUnder(STUDIO_GROUPS, portfoliosFallback) }]);
  expect(groups.threw).toEqual(unread("categoryUmbrella"));
  expect(unusable).toMatchObject({
    threw: unread("portfolioCategory"),
    reports: [reportOf("portfolioCategory", "Error: No portfolio in Studio has a slug and an umbrella.")],
  });
});

test("a service hidden since a link to it was sent still has its name, Studio's or the code's, and one nobody has is none", async () => {
  const [studios, codes, gone] = await read(
    spaced([
      { get: "serviceName", studio: "rows", docs: MENU_DOCS },
      { get: "serviceName", studio: "500", docs: MENU_DOCS },
      // Studio has services, and this isn't one of them.
      { get: "serviceName", studio: "rows" },
    ]),
  );
  expect(studios.names).toEqual([{ slug: "modeling", title: "Studio's modeling" }]);
  expect(codes.names).toEqual([{ slug: "modeling", title: "Modeling" }]);
  expect(gone.names).toEqual([]);
});

// ── Whether the journal is linked ──

// A post that's out, or one with another date.
const postDated = (publishedAt?: string) =>
  STUDIO_DOCS.map((doc) => (doc._type === "journalPost" ? { ...doc, publishedAt } : doc));

test("the journal is linked while it has a post that's out, and only Studio's own answer takes the link away", async () => {
  const answers = async (steps: ReadStep[], input?: Parameters<typeof read>[1]) => (await read(spaced(steps), input)).map(({ names }) => names?.[0]);
  const get = "journalLinked" as const;
  const rows = ASKERS.map((asker): ReadStep => ({ get, studio: "rows", asker }));
  expect(await answers(rows)).toEqual([true, true, true]);
  expect(await answers(ASKERS.map((asker) => ({ get, studio: "empty", asker })))).toEqual([false, false, false]);
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
  expect(await answers([postDated(tomorrow), postDated()].map((docs) => ({ get, studio: "rows", docs })))).toEqual([false, false]);
  expect(await answers(rows, { configured: false })).toEqual([false, false, false]);

  const failed = (["500", "dropped", "silent"] as const).flatMap((studio) => ASKERS.map((asker): ReadStep => ({ get, studio, asker })));
  (await read(spaced(failed))).forEach((result, i) => {
    const at = label(failed[i]);
    if (failed[i].asker === "stored") expect(result, at).toMatchObject({ threw: unread("journalPost"), names: null });
    else expect(result, at).toMatchObject({ threw: null, names: [true] });
    expect(result.reports, at).toMatchObject([{ level: "warning", tags: { route: "studio-read", stage: "journalPost" } }]);
  });
});

// ── The galleries with nothing on their page, for the hub and the sitemap ──

const PHOTO: StudioDoc = {
  _id: `image-${"a".repeat(40)}-1600x1067-jpg`,
  _type: "sanity.imageAsset",
  url: `https://cdn.sanity.io/images/placeholder/production/${"a".repeat(40)}-1600x1067.jpg`,
  metadata: { lqip: "", dimensions: { width: 1600, height: 1067, aspectRatio: 1600 / 1067 } },
};
const pictureOf = (_ref: string) => ({ _key: _ref, _type: "image", asset: { _type: "reference", _ref } });
const photo = pictureOf(PHOTO._id);
const film = { _key: "film", _type: "videoEntry", id: "film", title: "A Film", sourceKind: "youtube", youtubeId: "madeUpFilm1" };

// A gallery of each kind there can be, and whether the hub names it. Listed
// from the last to the first in Studio's order.
const GALLERIES: { title: string; holds?: Record<string, unknown>; named: false | { films: boolean } }[] = [
  { title: "Films that can't play", holds: { videos: [{ ...film, youtubeId: "our film" }] }, named: { films: true } },
  { title: "Every film hidden", holds: { videos: [{ ...film, hidden: true }] }, named: { films: true } },
  { title: "A films page with none", holds: { videos: [] }, named: { films: true } },
  { title: "Photos whose files are gone", holds: { gallery: [pictureOf("image-gone-1600x1067-jpg")] }, named: { films: false } },
  // The path a gallery had before covers were picked, which is no photo.
  { title: "Only the old placeholder", holds: { coverImage: "/portfolio/placeholder.svg" }, named: { films: false } },
  { title: "Every photo taken out", holds: { gallery: [] }, named: { films: false } },
  { title: "Never had a photo", named: { films: false } },
  { title: "Hidden, with nothing on it", holds: { hidden: true }, named: false },
  { title: "Hidden films page", holds: { hidden: true, videos: [] }, named: false },
  // A cover is on its page.
  { title: "Only a cover", holds: { cover: photo }, named: false },
  { title: "Only a cover, on a films page with none", holds: { videos: [], cover: photo }, named: false },
  { title: "A film that plays", holds: { videos: [{ ...film, _key: "off", hidden: true }, film] }, named: false },
  { title: "A photo", holds: { gallery: [photo] }, named: false },
];
const slugFor = (title: string) => title.toLowerCase().replace(/[^a-z]+/g, "-");
const galleryDocs = (galleries: typeof GALLERIES): StudioDoc[] => [
  umbrella("family-life", "Studio's group", 0),
  PHOTO,
  ...galleries.map(({ title, holds }, i) => entry("portfolioCategory", slugFor(title), title, "family-life", galleries.length - i, holds)),
];

test("the hub is told of each gallery on the site with nothing on its page, in Studio's order, and which of them need a film", async () => {
  const [each, none] = await read([
    { get: "noPhotos", studio: "rows", docs: galleryDocs(GALLERIES) },
    { get: "noPhotos", studio: "rows", docs: galleryDocs(GALLERIES.filter(({ named }) => !named)) },
  ]);
  expect(each).toMatchObject({ threw: null, reports: [] });
  expect(each.names).toEqual(
    GALLERIES.toReversed().flatMap(({ title, named }) => (named ? [{ slug: slugFor(title), title, films: named.films }] : [])),
  );
  // The read the rest of the hub's page makes, and no other.
  expect(each.asked).toMatchObject([{ kind: "portfolioCategory", next: { revalidate: 3600, tags: ["portfolioCategory"] } }]);
  expect(none).toMatchObject({ threw: null, names: [] });
});

test("while the code's own galleries stand in, the hub is told of none, though they have no photos", async () => {
  const ways: StudioAnswer[] = ["empty", "500", "silent", "unusable"];
  const [off] = await read([{ get: "noPhotos", studio: "rows" }], { configured: false });
  const results = await read(spaced(ways.map((studio) => ({ get: "noPhotos", studio, asker: "visit" }))));
  expect(off).toMatchObject({ threw: null, names: [], asked: [] });
  ways.forEach((studio, i) => {
    expect(results[i], studio).toMatchObject({ threw: null, names: [] });
    // The read itself says when it failed.
    expect(results[i].reports, studio).toHaveLength(studio === "empty" ? 0 : 1);
  });
});

// The galleries on a list of the site's pages, and those in its sitemap.
const galleriesOf = (names: unknown[] | null) => (names as SitePage[]).filter(({ path }) => path.startsWith("/portfolio/"));
const galleriesIn = (names: unknown[] | null) => (names as string[]).filter((url) => url.startsWith(`${SITE_URL}/portfolio/`));

test("the list of pages has every gallery on the site, and the sitemap leaves out the ones with nothing on their page", async () => {
  const docs = galleryDocs(GALLERIES);
  const [pages, sitemap] = await read([
    { get: "sitePages", studio: "rows", docs },
    { get: "sitemap", studio: "rows", docs },
  ]);
  const shown = GALLERIES.toReversed().filter(({ holds }) => !holds?.hidden);
  expect(galleriesOf(pages.names)).toEqual(shown.map(({ title, named }) => ({ path: `/portfolio/${slugFor(title)}`, listed: !named })));
  expect(galleriesIn(sitemap.names)).toEqual(
    shown.flatMap(({ title, named }) => (named ? [] : [`${SITE_URL}/portfolio/${slugFor(title)}`])),
  );
  // Nothing else is left out but the journal, which has no post here, and home's
  // address has no slash after it.
  const others = (pages.names as SitePage[]).filter(({ path }) => !path.startsWith("/portfolio/"));
  expect(others.filter(({ listed }) => !listed).map(({ path }) => path)).toEqual(["/journal"]);
  expect(sitemap.names?.[0]).toBe(SITE_URL);
});

// A gallery left out of the sitemap asks to be skipped, and search engines can
// take weeks to list one again, so only Studio's own answer may say it's empty.
test("no failed read of Studio leaves a gallery out: a page or sitemap to be stored isn't made, and a visit's has them all", async () => {
  const gets = ["noPhotos", "sitePages", "sitemap"] as const;
  const ways: StudioAnswer[] = ["500", "dropped", "gateway", "silent", "unusable"];
  const only: StudioKind[] = ["portfolioCategory"];
  const stored = ways.flatMap((studio) => gets.map((get): ReadStep => ({ get, studio, only, asker: "stored" })));
  (await read(spaced(stored))).forEach((result, i) => {
    expect(result, label(stored[i])).toMatchObject({ threw: unread("portfolioCategory"), names: null });
  });

  // The code's own galleries stand in, and none of them has a photo. They do
  // for an emptied Studio too, whoever asks, and with Studio not set up.
  const codes = portfoliosFallback.filter(({ hidden }) => !hidden).map(({ slug }) => `/portfolio/${slug}`);
  const lists = ({ studio, asker }: Pick<ReadStep, "studio" | "asker">): ReadStep[] =>
    (["sitePages", "sitemap"] as const).map((get) => ({ get, studio, only, asker }));
  const visits = [...ways.map((studio) => ({ studio, asker: "visit" as const })), ...ASKERS.map((asker) => ({ studio: "empty" as const, asker }))];
  const drawn = visits.flatMap(lists);
  const results = [
    ...(await read(spaced(drawn))),
    ...(await read(ASKERS.flatMap((asker) => lists({ studio: "rows", asker })), { configured: false })),
  ];
  for (let i = 0; i < results.length; i += 2) {
    const at = drawn[i] ? label(drawn[i]) : "not set up";
    const [pages, sitemap] = results.slice(i, i + 2);
    const inOrder = (paths: string[]) => paths.toSorted();
    expect(inOrder(galleriesOf(pages.names).map(({ path }) => path)), at).toEqual(inOrder(codes));
    // With no Studio there's no journal post either.
    const left = (pages.names as SitePage[]).filter(({ listed }) => !listed).map(({ path }) => path);
    expect(left, at).toEqual(drawn[i] ? [] : ["/journal"]);
    expect(inOrder(galleriesIn(sitemap.names)), at).toEqual(inOrder(codes.map((path) => SITE_URL + path)));
  }
});

test("a failed Studio read isn't reported again as the page's error, and any other error still is", async () => {
  expect(await runScript("request-errors")).toEqual({
    thrown: [],
    named: [],
    digested: [],
    photoText: [],
    other: ["Error: Something else broke"],
    otherDigest: ["Error: Something else broke too"],
    nothing: [expect.any(String)],
  });
});

// Next's own test for a page it will store isn't part of its public interface.
// Without it a failed read is made into a page from the code's content and kept
// for an hour over a good one, and nothing else would say so.
test("Next still answers whether a page will be stored, where studio-read.ts asks it", () => {
  const ROOT = join(__dirname, "..", "..");
  const look = (what: string) =>
    `${what} Next has changed how it marks a page it will store. Look at willBeStored in src/lib/studio-read.ts, and at who calls willConsumerServerCache in node_modules/next/dist/server.`;
  const source = readFileSync(join(ROOT, "src/lib/studio-read.ts"), "utf8");
  const from = /import \{ willConsumerServerCache, workUnitAsyncStorage \} from "([^"]+)";/.exec(source)?.[1];
  expect(from, "studio-read.ts takes both from one module of Next's.").toBeDefined();

  let internals: { willConsumerServerCache?: (store: unknown) => unknown; workUnitAsyncStorage?: { getStore?: unknown } } = {};
  try {
    internals = createRequire(__filename)(from!);
  } catch {
    // Said below.
  }
  const { willConsumerServerCache: willStore, workUnitAsyncStorage: storage } = internals;
  expect(typeof willStore, look(`${from} has no willConsumerServerCache.`)).toBe("function");
  expect(typeof storage?.getStore, look(`${from} has no workUnitAsyncStorage.`)).toBe("function");
  expect(willStore!({ type: "prerender-legacy" }), look("A page made to be stored no longer counts as one.")).toBe(true);
  expect(willStore!({ type: "request" }), look("A page drawn for a visit counts as stored.")).toBe(false);
  expect(willStore!(undefined), look("Work outside any page counts as stored.")).toBe(false);

  // Where Next makes that store for a page and for a route such as the
  // sitemap: its source, and the bundles of it that a deploy runs.
  const NEXT = join(ROOT, "node_modules/next/dist");
  for (const path of [
    "server/app-render/app-render.js",
    "server/route-modules/app-route/module.js",
    "compiled/next-server/app-page-turbo.runtime.prod.js",
    "compiled/next-server/app-route-turbo.runtime.prod.js",
  ]) {
    const code = existsSync(join(NEXT, path)) ? readFileSync(join(NEXT, path), "utf8") : "";
    expect(/type: ?["']prerender-legacy["']/.test(code), look(`${path} no longer makes a "prerender-legacy" store.`)).toBe(true);
    expect(/work-unit-async-storage\.external/.test(code), look(`${path} no longer keeps its store in ${from}.`)).toBe(true);
  }
});

// ── About ──

test("About's portrait is the one uploaded, or else the path typed for it, read out by its description or as him, and a box left blank is the code's own", async () => {
  const about = (fields: object): StudioDoc[] => [PHOTO, { _id: "aboutPage", _type: "aboutPage", heading: "Studio's heading", ...fields }];
  const uploaded = { headshotImage: photo };
  const cases: [fields: object, names: string[]][] = [
    [{ headshotImage: { ...photo, alt: "A photographer on a hill" }, headshot: "/about/me.jpg" }, [PHOTO.url as string, "A photographer on a hill"]],
    [uploaded, [PHOTO.url as string, "Julian Perez"]],
    [{ headshotImage: null, headshot: "/about/me.jpg" }, ["/about/me.jpg", "Julian Perez"]],
    [{ headshotImage: null, headshot: " " }, []],
  ];
  const results = await read(cases.map(([fields]) => ({ get: "portrait", studio: "rows", docs: about(fields), hoursLater: 2 })));
  results.forEach((result, i) => expect(result.names, JSON.stringify(cases[i][0])).toEqual(cases[i][1]));

  const [blank] = await read([{ get: "aboutPage", studio: "rows", docs: about({ heading: "  " }) }]);
  expect(blank.names).toEqual([aboutPageFallback.heading]);
});

// ── What a build keeps ──

test("a build forgets the answers Studio gave the one before it, and nothing else that was kept", () => {
  const folder = mkdtempSync(join(tmpdir(), "kept-answers-"));
  try {
    const keep = (name: string, body: unknown) => writeFileSync(join(folder, name), typeof body === "string" ? body : JSON.stringify(body));
    // As Next writes them.
    const answer = (url: string, tags: string[]) => ({ kind: "FETCH", data: { headers: {}, body: "e30=", status: 200, url }, revalidate: 3600, tags });
    keep("galleries", answer("https://abc123.api.sanity.io/v2024-05-01/data/query/production?query=*%5B_type%5D", ["portfolioCategory"]));
    keep("settings", answer("http://localhost:4011/v2024-05-01/data/query/e2e-1?query=x", ["siteSettings"]));
    keep("reviews", answer("https://places.googleapis.com/v1/places/abc", []));
    keep("note", answer("", []));
    keep("broken", "{");
    const forget = (from: string) => execFileSync(process.execPath, ["scripts/forget-studio-answers.mjs", from]);
    forget(folder);
    expect(readdirSync(folder).sort()).toEqual(["broken", "note", "reviews"]);
    // The first build on a computer has kept none.
    forget(join(folder, "none"));
  } finally {
    rmSync(folder, { recursive: true });
  }
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
  expect(scripts.build, "every build runs it first").toBe("node scripts/forget-studio-answers.mjs && next build");
});
