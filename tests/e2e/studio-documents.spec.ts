import { test, expect } from "@playwright/test";
import { aboutPage } from "../../sanity/schemas/aboutPage";
import { categoryUmbrella } from "../../sanity/schemas/categoryUmbrella";
import { journalPost } from "../../sanity/schemas/journalPost";
import { portfolioCategory, videoEntry } from "../../sanity/schemas/portfolioCategory";
import { addOn, guide, pkg, serviceCategory } from "../../sanity/schemas/serviceCategory";
import { siteSettings } from "../../sanity/schemas/siteSettings";
import { studioDocuments, type StudioDoc } from "../../scripts/studio-documents";
import { aboutPageFallback } from "../../src/lib/about-data";
import { portfoliosFallback } from "../../src/lib/portfolios-data";
import { services } from "../../src/lib/services-data";
import { siteSettingsFallback } from "../../src/lib/site-settings-data";
import { UMBRELLAS } from "../../src/lib/types";
import type { SanityImageAsset } from "../../src/sanity/types";
import { EDITED, publicStudio, STUDIO_DATASET } from "./public/support/studio";
import type { PublicRead, PublicReadInput } from "./support/read-public-studio";
import { runScript } from "./support/run-script";
import { slugOf } from "./support/studio-docs";

// The code's content as Studio documents (scripts/studio-documents.ts), which
// the seed script uploads, and the public pages' stand-in Studio made from
// them. Every query the site has is run over the stand-in, so one it can't
// answer fails here rather than in the job that builds the site on it. Run
// without a browser or server.

type Fields = Record<string, unknown>;

// Without the fields that hold nothing. Studio's answers give those as null.
const filled = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(filled);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([name, v]) => (v === undefined || v === null ? [] : [[name, filled(v)]])),
  );
};
const without = (doc: Fields, ...names: string[]): Fields =>
  Object.fromEntries(Object.entries(doc).filter(([name]) => !names.includes(name)));
const ofKind = (docs: StudioDoc[], kind: string) => docs.filter((doc) => doc._type === kind);

// ── What the seed script uploads ──

test("the code's content is a document of its own for each part, after the ones it can't be stored without", () => {
  const docs = studioDocuments();
  expect(docs.map((doc) => [doc._id, doc._type])).toEqual([
    ["siteSettings", "siteSettings"],
    ["aboutPage", "aboutPage"],
    ...UMBRELLAS.map((u) => [`umbrella-${u.id}`, "categoryUmbrella"]),
    ...services.map((s) => [`service-${s.slug}`, "serviceCategory"]),
    ...portfoliosFallback.map((p) => [`portfolio-${p.slug}`, "portfolioCategory"]),
  ]);
  // Every document one refers to is among them. The umbrellas come first, since
  // Studio's store refuses a document before the one it needs, and services,
  // which lead to each other, say they can wait (`_weak`).
  type Reference = { _type: "reference"; _ref: string; _weak?: boolean };
  const refersTo = (value: unknown): Reference[] => {
    if (!value || typeof value !== "object") return [];
    if ((value as Reference)._type === "reference") return [value as Reference];
    return Object.values(value).flatMap(refersTo);
  };
  const ids = docs.map((doc) => doc._id);
  docs.forEach((doc, i) => {
    for (const { _ref, _weak } of refersTo(doc)) expect(_weak ? ids : ids.slice(0, i), `${doc._id} to ${_ref}`).toContain(_ref);
  });
  expect(docs.flatMap(refersTo).filter(({ _weak }) => _weak)).toHaveLength(services.flatMap((s) => s.guides ?? []).filter((g) => g.service).length);
});

test("each document holds what the code does, in the shape Studio keeps it", () => {
  const docs = studioDocuments();
  const byId = new Map(docs.map((doc) => [doc._id, doc]));
  const list = (items: Fields[] | undefined, key: string, _type?: string) =>
    items?.map((item, i) => ({ _key: `${key}-${i}`, ...(_type && { _type }), ...item }));
  const place = (slug: string, umbrella: string, order: number) => ({
    slug: { _type: "slug", current: slug },
    umbrella: { _type: "reference", _ref: `umbrella-${umbrella}` },
    order,
  });

  const { "apple-pay": applePay, ...lines } = siteSettingsFallback.paymentInstructions;
  expect(byId.get("siteSettings")).toEqual({
    ...siteSettingsFallback,
    _id: "siteSettings",
    _type: "siteSettings",
    paymentInstructions: { ...lines, applePay },
    testimonials: list(siteSettingsFallback.testimonials, "testimonial"),
  });
  expect(byId.get("aboutPage")).toEqual({ ...aboutPageFallback, _id: "aboutPage", _type: "aboutPage" });
  UMBRELLAS.forEach((u, order) => {
    const _id = `umbrella-${u.id}`;
    expect(byId.get(_id)).toEqual({ ...u, _id, _type: "categoryUmbrella", order });
  });
  services.forEach((s, order) => {
    const _id = `service-${s.slug}`;
    expect(byId.get(_id), _id).toEqual({
      // The noun is the code's alone.
      ...without(s, "noun"),
      ...place(s.slug, s.umbrella, order),
      _id,
      _type: "serviceCategory",
      ...(s.guides && {
        guides: list(s.guides, "guide", "guide")!.map((g) => ({
          ...g,
          ...("service" in g && { service: { _type: "reference", _ref: `service-${g.service}`, _weak: true } }),
        })),
      }),
      packages: list(s.packages, "pkg", "pkg"),
      addOns: list(s.addOns, "addon", "addOn"),
      faqs: list(s.faqs, "faq"),
    });
  });
  portfoliosFallback.forEach((p, order) => {
    const _id = `portfolio-${p.slug}`;
    expect(byId.get(_id), _id).toEqual({
      // The gallery is Studio's or the photo manifest's, never seeded.
      ...without(p, "images"),
      ...place(p.slug, p.umbrella, order),
      _id,
      _type: "portfolioCategory",
      ...(p.videos && { videos: expect.any(Array) }),
    });
  });
  // An empty field is left out, never uploaded as nothing.
  for (const doc of docs) expect(filled(doc), doc._id).toStrictEqual(doc);
});

// ── What the public pages' Studio holds ──

type SchemaField = { name?: string; type?: string; fields?: SchemaField[]; of?: SchemaField[] };
const SCHEMAS = [siteSettings, aboutPage, categoryUmbrella, serviceCategory, portfolioCategory, journalPost, pkg, addOn, guide, videoEntry] as SchemaField[];
// What Studio itself keeps in an image or a piece of writing.
const BUILT_IN: Record<string, string[]> = {
  image: ["asset", "crop", "hotspot"],
  block: ["style", "markDefs", "children", "listItem", "level"],
};

// The fields a value holds that its content type has no place for, by path.
function strays(value: unknown, type: SchemaField, path: string): string[] {
  const own = type.fields ? type : (SCHEMAS.find((s) => s.name === type.type) ?? type);
  if (Array.isArray(value)) {
    return value.flatMap((item, i) => {
      const kind = (item as Fields)?._type;
      const of = own.of?.find((o) => o.type === kind || o.name === kind) ?? own.of?.[0];
      return of ? strays(item, of, `${path}[${i}]`) : [`${path}[${i}]`];
    });
  }
  if (!value || typeof value !== "object" || (!own.fields && !BUILT_IN[own.type ?? ""])) return [];
  return Object.entries(value).flatMap(([name, v]) => {
    if (name.startsWith("_") || BUILT_IN[own.type ?? ""]?.includes(name)) return [];
    const field = own.fields?.find((f) => f.name === name);
    return field ? strays(v, field, `${path}.${name}`) : [`${path}.${name}`];
  });
}

test("every document fits its content type, and every photo's file is there", () => {
  const docs = publicStudio();
  const ids = docs.map((doc) => doc._id);
  expect(new Set(ids).size, "no id twice").toBe(ids.length);
  for (const doc of docs) {
    if (doc._type === "sanity.imageAsset") {
      expect(doc._id).toMatch(/^image-[0-9a-f]{40}-\d+x\d+-jpg$/);
      continue;
    }
    expect(strays(doc, SCHEMAS.find((s) => s.name === doc._type)!, doc._id)).toEqual([]);
    for (const [, ref] of JSON.stringify(doc).matchAll(/"_ref":"([^"]+)"/g)) expect(ids, `${doc._id} refers to`).toContain(ref);
  }
  // The check itself notices a field Studio doesn't have.
  expect(strays({ gallery: [{ _type: "image", credit: "x" }] }, portfolioCategory as SchemaField, "a")).toEqual(["a.gallery[0].credit"]);
});

test("it holds the code's whole content but for a few edits, and what only Studio can add", () => {
  const docs = publicStudio();
  const seed = studioDocuments();
  for (const seeded of seed) {
    const held = docs.find((doc) => doc._id === seeded._id)!;
    const edits = EDITED[seeded._id] ?? {};
    // Studio's films take the place of the code's own list of them.
    expect(held, seeded._id).toMatchObject(without(seeded, "videos", ...Object.keys(edits)));
    // An edit that says what the code does would prove nothing.
    for (const [name, value] of Object.entries(edits)) {
      expect(held[name], `${seeded._id} ${name}`).toEqual(value);
      expect(seeded[name], `${seeded._id} ${name}`).not.toEqual(value);
    }
  }
  expect(seed.map((doc) => doc._id), "each edit is of a document that's there").toEqual(expect.arrayContaining(Object.keys(EDITED)));

  const portfolios = ofKind(docs, "portfolioCategory");
  const photos = (doc: StudioDoc) => (doc.gallery as unknown[] | undefined)?.length;
  expect(portfolios.filter(photos).map((p) => [slugOf(p), photos(p)])).toEqual([
    ["weddings", 4],
    ["family-portraits", 2],
    ["portraiture", 2],
    ["concerts-performances", 40],
  ]);
  expect(portfolios.filter((p) => photos(p) === 0).map(slugOf)).toEqual(["maternity"]);
  const covered = ["weddings", "family-portraits", "family-celebrations", "concerts-performances"];
  expect(portfolios.filter((p) => p.cover).map(slugOf)).toEqual(covered);
  // An emptied list of films, beside photos.
  expect(portfolios.filter((p) => (p.videos as unknown[] | undefined)?.length === 0).map(slugOf)).toEqual(["family-portraits"]);
  const films = portfolios.flatMap((p) => (p.videos ?? []) as { sourceKind: string; hidden?: boolean }[]);
  expect(films.filter((f) => !f.hidden).map((f) => f.sourceKind).sort()).toEqual(["blob", "link", "youtube", "youtube"]);
  expect(films.filter((f) => f.hidden)).toHaveLength(1);
  expect(docs.find((doc) => doc._id === "siteSettings")!.heroImage).toBeDefined();
  expect(ofKind(docs, "serviceCategory").filter((s) => s.heroPhoto)).toHaveLength(1);
  expect(docs.find((doc) => doc._id === "aboutPage")).toMatchObject({ headshotImage: { _type: "image" }, gallery: [{ _type: "image" }] });

  const posts = ofKind(docs, "journalPost") as (StudioDoc & { publishedAt: string; body: Fields[] })[];
  const [out, ahead] = [true, false].map((past) => posts.filter((p) => Date.parse(p.publishedAt) < Date.now() === past));
  expect([out.length, ahead.length]).toEqual([3, 1]);
  expect(posts.every((p) => p.coverImage)).toBe(true);
  expect(out.filter((p) => p.featured)).toHaveLength(1);
  expect(out.filter((p) => p.body.some((part) => part._type === "image"))).toHaveLength(1);
});

test("its dataset has a name of its own, the same one each time", () => {
  expect(STUDIO_DATASET).toMatch(/^e2e-[0-9a-f]{8}$/);
  expect(JSON.stringify(publicStudio())).toBe(JSON.stringify(publicStudio()));
});

// ── What the site reads of it ──

const STAND_IN = "http://localhost:4011";
const SETTINGS = { NEXT_PUBLIC_SANITY_PROJECT_ID: "e2eproject", NEXT_PUBLIC_SANITY_DATASET: STUDIO_DATASET };
const PHOTOS: SanityImageAsset[] = [
  { asset: { url: "https://cdn.sanity.io/images/any/one/abc123-4000x3000.jpg" } },
  {
    asset: { url: "https://cdn.sanity.io/images/any/one/def456-1067x1600.png" },
    crop: { left: 0.1, right: 0.1, top: 0, bottom: 0.2 },
    hotspot: { x: 0.2, y: 0.3, width: 0.3, height: 0.3 },
  },
];
const read = (env: Record<string, string>) =>
  runScript<PublicRead>("read-public-studio", { env: { ...SETTINGS, ...env }, photos: PHOTOS } satisfies PublicReadInput);

// A document as a query hands it over: an address and an umbrella in place of
// the objects Studio keeps them in, a photo with its file's details, and
// nothing of Studio's own. Everything else a document holds should come back,
// so a field a query leaves out shows up here.
function asRead(value: unknown, docs: StudioDoc[]): unknown {
  if (Array.isArray(value)) return value.map((item) => asRead(item, docs));
  if (!value || typeof value !== "object") return value;
  const { _type } = value as Fields;
  const fields = without(value as Fields, "_id", "_key", "_type");
  if (_type === "slug") return fields.current;
  if (_type === "reference") {
    const named = docs.find((doc) => doc._id === fields._ref)!;
    return named.id ?? slugOf(named);
  }
  if (_type === "image") {
    const { url, metadata } = docs.find((doc) => doc._id === (fields.asset as { _ref: string })._ref)!;
    return { ...fields, asset: { url, metadata } };
  }
  return Object.fromEntries(Object.entries(fields).map(([name, v]) => [name, asRead(v, docs)]));
}

test("every query runs over it, and gives back what was put in", async () => {
  const { exported, answers, hosts } = await read({ SANITY_API_HOST: STAND_IN });
  expect(hosts, "every read goes to the stand-in").toEqual(["localhost:4011"]);
  const run = new Set(Object.keys(answers).map((name) => name.split(",")[0]));
  expect([...run].sort(), "every read in queries.ts is run here").toEqual([...exported].sort());

  const docs = publicStudio();
  const all = (kind: string) => ofKind(docs, kind).map((doc) => asRead(doc, docs));
  const { paymentInstructions, ...settings } = all("siteSettings")[0] as Fields;
  const { applePay, ...lines } = paymentInstructions as Fields;
  expect(filled(answers.getSiteSettings)).toEqual({ ...settings, paymentInstructions: { ...lines, "apple-pay": applePay } });
  expect(filled(answers.getAboutPageFromSanity)).toEqual(all("aboutPage")[0]);
  // The list's order is its own; the number behind it isn't read.
  const umbrellas = (all("categoryUmbrella") as (Fields & { order: number })[]).sort((a, b) => a.order - b.order);
  expect(filled(answers.getUmbrellasFromSanity)).toEqual(umbrellas.map((u) => without(u, "order")));
  expect(filled(answers.getServicesFromSanity)).toEqual(all("serviceCategory"));
  expect(filled(answers.getPortfoliosFromSanity)).toEqual(all("portfolioCategory"));
  // The short lists hold every document too, hidden ones among them, and of
  // each only what a list of names is made from.
  const listed = (kind: string) =>
    (all(kind) as Fields[]).map(({ slug, title, umbrella, hidden }) => filled({ slug, title, umbrella, hidden }));
  expect(filled(answers.getServiceNamesFromSanity)).toEqual(listed("serviceCategory"));
  expect(filled(answers.getPortfolioNamesFromSanity)).toEqual(listed("portfolioCategory"));

  const card = (slug: string) => {
    const doc = ofKind(docs, "journalPost").find((d) => slugOf(d) === slug)!;
    return { _id: doc._id, ...without(asRead(doc, docs) as Fields, "body") };
  };
  const [first, second, third] = ["a-barn-in-june", "what-to-bring", "first-snow"].map(card);
  expect(filled(answers.getAllPosts), "newest first, without the one not out yet").toEqual([first, second, third]);
  expect(answers.getPostSlugs).toHaveLength(3);
  expect(filled(answers.getFeaturedPostFromSanity)).toEqual(first);
  expect(filled(answers.getRelatedPosts)).toEqual([second, third]);

  // The body keeps Studio's keys and types, with each photo's file read in.
  const { body } = ofKind(docs, "journalPost").find((d) => slugOf(d) === "a-barn-in-june") as unknown as { body: Fields[] };
  expect(filled(answers.getPostBySlug)).toEqual({
    ...first,
    body: body.map((part) => (part._type === "image" ? { ...part, ...(asRead(part, docs) as Fields) } : part)),
  });
  expect(answers["getPostBySlug, not out yet"]).toBeNull();
  expect(answers["getPostBySlug, no such post"]).toBeNull();
  expect(answers.readForPublish).toBe(Date.parse("2099-01-01T12:00:00.000Z"));
  expect(answers["readForPublish, another kind"]).toBeNull();
});

test("the live site never reads the stand-in, nor does any site one that isn't on this computer", async () => {
  const refused: Record<string, string>[] = [
    { SANITY_API_HOST: STAND_IN, VERCEL_ENV: "production" },
    { SANITY_API_HOST: "https://studio.example.com" },
    { SANITY_API_HOST: "http://localhost.example.com" },
    { SANITY_API_HOST: "" },
  ];
  for (const env of refused) {
    expect((await read(env)).hosts, JSON.stringify(env)).toEqual(["e2eproject.api.sanity.io"]);
  }
});

test("a photo's address is the one it always had, with the stand-in or without", async () => {
  const [plain, standIn] = [await read({}), await read({ SANITY_API_HOST: STAND_IN })];
  // What the builder makes from the client, which reads Sanity itself here.
  expect(plain.addresses).toEqual(plain.fromClient);
  expect(standIn.addresses).toEqual(plain.addresses);
  for (const address of plain.addresses.flat()) expect(address).toContain(`https://cdn.sanity.io/images/e2eproject/${STUDIO_DATASET}/`);
  // Given the client, the builder would have followed it to the stand-in.
  expect(standIn.fromClient.flat().every((address) => address.startsWith(STAND_IN))).toBe(true);
});
