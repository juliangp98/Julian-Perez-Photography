// Runs the site's own getters of Studio's content (src/lib/content.ts and
// src/sanity/queries.ts), and the lists of its pages made from them, against a
// Studio that answers as each step says, and prints what each gave or threw,
// how long it waited, and what Sentry would have been sent. Timers run fast, so
// a wait of ten seconds takes a moment. Run with node --import tsx.

import "./offline";
import "next/dist/server/node-environment-baseline";
import { isDeepStrictEqual } from "node:util";
import type { StudioKind } from "../../../src/lib/studio-unread";
import { STUDIO_DOCS, type StudioDoc } from "./studio-docs";
import { keptReports, studioStandIn, type Asked, type Report, type StudioAnswer } from "./studio-stand-in";

export type Getter =
  | StudioKind
  // The journal's own reads, which have nothing of the code's behind them.
  | "posts"
  | "post"
  // An address no post has.
  | "noPost"
  | "slugs"
  | "related"
  // Whether it's linked from every page.
  | "journalLinked"
  // The services and settings for a record that copies a price, and whether
  // what a page shows of them is the code's.
  | "pricesToKeep"
  | "pricesUnread"
  // About's portrait: the file it's drawn from and how it's read out.
  | "portrait"
  // Every one of the settings, in `names`.
  | "settings"
  // What the menu lists, the services a visitor's form offers, and the name of
  // one service (HIDDEN_SERVICE) for a form opened by a link to it. `names`
  // holds the whole answer.
  | "menu"
  | "serviceNames"
  | "serviceName"
  // The galleries with nothing on their page, the site's own list of its pages,
  // and the addresses in its sitemap. `names` holds the whole answer.
  | "noPhotos"
  | "sitePages"
  | "sitemap";

// A service the code hides.
export const HIDDEN_SERVICE = "modeling";

// Who asks: a page about to be stored, one drawn for a visit, or neither (a
// form, an email, the chat).
export type Asker = "stored" | "visit" | "none";

export type ReadStep = {
  get: Getter;
  studio: StudioAnswer;
  asker?: Asker;
  // The kinds `studio` is about. The rest answer from their documents.
  only?: StudioKind[];
  // The documents in Studio, in place of the stand-in's own.
  docs?: StudioDoc[];
  // How far the clock moves on before it.
  hoursLater?: number;
};
export type ReadInput = { configured?: boolean; steps: ReadStep[] };
export type ReadResult = {
  // The names in what the getter gave, and whether it's what the code holds.
  names: unknown[] | null;
  codes: boolean;
  threw: { name: string; message: string; digest: unknown } | null;
  // In seconds, as a visitor would have waited.
  waited: number;
  asked: Asked[];
  reports: Report[];
};

const SPEED = 50;

async function main() {
  const { configured = true, steps }: ReadInput = JSON.parse(process.argv[2]);
  delete process.env.NEXT_PUBLIC_SANITY_PROJECT_ID;
  process.env.NEXT_PUBLIC_SANITY_DATASET = "production";
  if (configured) await import("./studio-env");

  // A server outlives any one read, and the client's own timer doesn't keep a
  // process going.
  setInterval(() => {}, 60_000);
  const { reports, flush } = keptReports();
  let step: ReadStep = steps[0];
  const studio = studioStandIn(
    (kind) => (!step.only || step.only.includes(kind) ? step.studio : "rows"),
    () => step.docs ?? STUDIO_DOCS,
  );
  globalThis.fetch = async (input, init) => {
    const res = await studio.answer(input, init);
    if (!res) throw new Error(`Nothing here answers ${String(input)}`);
    return res;
  };

  const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external");
  const content = await import("../../../src/lib/content");
  const queries = await import("../../../src/sanity/queries");
  const { sitePages } = await import("../../../src/lib/site-pages");
  const { default: sitemap } = await import("../../../src/app/sitemap");
  const { portfolios } = await import("../../../src/lib/catalog");
  const { services } = await import("../../../src/lib/services-data");
  const { siteSettingsFallback } = await import("../../../src/lib/site-settings-data");
  const { aboutPageFallback } = await import("../../../src/lib/about-data");
  const { UMBRELLAS } = await import("../../../src/lib/types");

  const titles = (list: { title: string }[]) => list.map((item) => item.title);
  // Each getter, the names in its answer, and what the code has in its place.
  type Read = () => Promise<{ value: unknown; names: unknown[]; code?: unknown }>;
  const list = <T extends { title: string }>(get: () => Promise<T[]>, code: T[]): Read => async () => {
    const value = await get();
    return { value, names: titles(value), code };
  };
  const getters: Record<Getter, Read> = {
    siteSettings: async () => {
      const value = await content.getSiteSettings();
      return { value, names: [value.siteName], code: siteSettingsFallback };
    },
    aboutPage: async () => {
      const value = await content.getAboutPage();
      // The code's page with its pictures worked out, which aren't words.
      const { heading, bio } = value;
      return {
        value: { heading, bio },
        names: [heading],
        code: { heading: aboutPageFallback.heading, bio: aboutPageFallback.bio },
      };
    },
    categoryUmbrella: list(content.getUmbrellas, UMBRELLAS),
    serviceCategory: list(content.getServices, services),
    portfolioCategory: list(content.getPortfolios, portfolios),
    journalPost: async () => {
      const value = await content.getFeaturedPost();
      return { value, names: value ? [value.title] : [], code: null };
    },
    posts: list(queries.getAllPosts, []),
    post: async () => {
      const value = await queries.getPostBySlug("studio-post");
      return { value, names: value ? [value.title] : [], code: null };
    },
    noPost: async () => {
      const value = await queries.getPostBySlug("never-a-post");
      return { value, names: value ? [value.title] : [], code: null };
    },
    slugs: async () => {
      const value = await queries.getPostSlugs();
      return { value, names: value.map((p) => p.slug), code: [] };
    },
    related: list(() => queries.getRelatedPosts("another"), []),
    journalLinked: async () => {
      const value = await content.journalHasPost();
      return { value, names: [value] };
    },
    pricesToKeep: async () => {
      const value = await content.getPricesToKeep();
      return {
        value,
        names: [value.settings.siteName, ...titles(value.services)],
        code: { services, settings: siteSettingsFallback },
      };
    },
    pricesUnread: async () => {
      const value = !!(await content.getPrices()).unread;
      return { value, names: [value] };
    },
    portrait: async () => {
      const value = (await content.getAboutPage()).headshotPhoto ?? null;
      return { value, names: value ? [value.src.split("?")[0], value.alt] : [] };
    },
    settings: async () => {
      const value = await content.getSiteSettings();
      return { value, names: [value], code: siteSettingsFallback };
    },
    menu: async () => {
      const value = await content.getMenu();
      return { value, names: [value] };
    },
    serviceNames: async () => {
      const value = await content.getServiceNames();
      return { value, names: value };
    },
    serviceName: async () => {
      const value = await content.getServiceName(HIDDEN_SERVICE);
      return { value, names: value ? [value] : [] };
    },
    noPhotos: async () => {
      const value = await content.getPagesWithoutPhotos();
      return { value, names: value };
    },
    sitePages: async () => {
      const value = await sitePages();
      return { value, names: value };
    },
    sitemap: async () => {
      const value = await sitemap();
      return { value, names: value.map(({ url }) => url) };
    },
  };

  // The store Next makes for a page it will keep, and for one it won't.
  const STORES: Record<Exclude<Asker, "none">, { type: string }> = {
    stored: { type: "prerender-legacy" },
    visit: { type: "request" },
  };
  const as = <T>(asker: Asker, work: () => T): T =>
    asker === "none" ? work() : workUnitAsyncStorage.run(STORES[asker] as never, work);

  const clock = Date.now;
  let hours = 0;
  Date.now = () => clock() + hours * 3_600_000;
  const timer = globalThis.setTimeout;
  const results: ReadResult[] = [];
  for (step of steps) {
    hours += step.hoursLater ?? 0;
    reports.length = 0;
    studio.asked.length = 0;
    globalThis.setTimeout = ((fn: () => void, ms = 0, ...rest: []) => timer(fn, ms / SPEED, ...rest)) as typeof setTimeout;
    const began = performance.now();
    let names: unknown[] | null = null;
    let codes = false;
    let threw: ReadResult["threw"] = null;
    try {
      const read = await as(step.asker ?? "none", getters[step.get]);
      names = read.names;
      codes = isDeepStrictEqual(read.value, read.code);
    } catch (err) {
      const { name, message, digest } = err as Error & { digest?: unknown };
      threw = { name, message, digest };
    }
    const waited = ((performance.now() - began) * SPEED) / 1000;
    globalThis.setTimeout = timer;
    await flush();
    results.push({ names, codes, threw, waited, asked: [...studio.asked], reports: [...reports] });
  }
  process.stdout.write(`\n${JSON.stringify(results)}`, () => process.exit(0));
}

void main();
