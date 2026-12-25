import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test, expect } from "@playwright/test";
import type { StudioKind } from "../../src/lib/studio-unread";
import type { Asker, Getter, ReadInput, ReadResult, ReadStep } from "./support/read-studio";
import { runScript } from "./support/run-script";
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

test("a failed Studio read isn't reported again as the page's error, and any other error still is", async () => {
  expect(await runScript("request-errors")).toEqual({
    thrown: [],
    named: [],
    digested: [],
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
