import { test, expect } from "@playwright/test";
import { createSchema, validateDocument, type DocumentActionComponent, type SchemaTypeDefinition } from "sanity";
import "./support/studio-env";
import studio from "../../sanity.config";
import { LEFT_ALONE } from "../../sanity/schemas/wording";
import { studioDocuments } from "../../scripts/studio-documents";
import { STUDIO_BUNDLES, studioField } from "../../src/lib/bundles";

// The Studio's setup, read with the installed version of Sanity. The suite
// runs without a Sanity project, so the Studio page itself can't open here;
// this catches a content type or a rule that a new version no longer accepts.

if (Array.isArray(studio) || !("schema" in studio)) throw new Error("The Studio has one workspace");
const { schema, document } = studio;

// What Sanity says is wrong with a set of content types, each with its path.
const problems = (types: SchemaTypeDefinition[]) =>
  (createSchema({ name: "default", types })._validation ?? []).map((group) => ({
    path: group.path.map((part) => ("name" in part ? part.name : part.kind)).join(" > "),
    messages: group.problems.map((p) => `${p.severity}: ${p.message}`),
  }));

test("every content type is one Sanity accepts, with no error or warning", () => {
  const types = schema?.types as SchemaTypeDefinition[];
  expect(types.map((t) => t.name).sort()).toEqual([
    "aboutPage",
    "addOn",
    "categoryUmbrella",
    "guide",
    "journalPost",
    "pkg",
    "portfolioCategory",
    "serviceCategory",
    "siteSettings",
    "videoEntry",
  ]);
  expect(problems(types)).toEqual([]);
  // The check itself notices a type that doesn't exist.
  const broken = { name: "broken", type: "document", fields: [{ name: "a", type: "no-such-type" }] };
  expect(problems([broken as SchemaTypeDefinition])).not.toEqual([]);
});

// What the Studio says about a document as it's edited.
async function validated(doc: Record<string, unknown>) {
  // The one thing asked of the project is whether another document has the same
  // slug, and none does.
  const client = { withConfig: () => client, fetch: async () => true };
  const workspace = {
    schema: createSchema({ name: "default", types: schema?.types as SchemaTypeDefinition[] }),
    i18n: { t: (key: string) => key, loadNamespaces: async () => {} },
    getClient: () => client,
  };
  return validateDocument({
    document: doc,
    workspace,
    getClient: () => client,
    // Nor is it asked for the umbrella a service or a gallery names.
    getDocumentExists: async () => true,
    validateReferenceTypes: false,
  } as never);
}

test("a film that can't play stops a publish, one with no picture only warns, and a field that isn't shown says neither", async () => {
  const said = async (film: Record<string, string>) => {
    const found = await validated({
      _id: "portfolio-wedding-films",
      _type: "portfolioCategory",
      videos: [{ _key: "a", _type: "videoEntry", id: "a", title: "A Day in June", ...film }],
    });
    return found.filter((m) => m.path[0] === "videos").map((m) => `${m.level} on ${String(m.path.at(-1))}`);
  };
  const old = { youtubeId: "our film", blobUrl: "files.example.com/film.mp4", linkUrl: "films.example.com" };
  expect(await said({ ...old, sourceKind: "youtube" })).toEqual(["error on youtubeId"]);
  expect(await said({ ...old, sourceKind: "link" })).toEqual(["error on linkUrl", "warning on poster"]);
  expect(await said({ ...old, sourceKind: "blob" })).toEqual(["error on blobUrl", "warning on poster"]);
  expect(await said({ ...old, sourceKind: "blob", blobUrl: "https://example.com/film.mp4", thumbnail: "/a.jpg" })).toEqual([]);
  expect(await said({ sourceKind: "youtube", youtubeId: "https://youtu.be/dQw4w9WgXcQ" })).toEqual([]);
});

test("a question has to lead somewhere, and only one place, and a package's name that isn't on the page only warns", async () => {
  const said = async (guide: Record<string, unknown>) => {
    const found = await validated({
      _id: "service-real-estate",
      _type: "serviceCategory",
      packages: [{ _key: "p", _type: "pkg", name: "Listing + Twilight", price: "$500", inclusions: ["Photos"] }],
      guides: [{ _key: "a", _type: "guide", question: "Selling at dusk?", line: "One package has both.", ...guide }],
    });
    return found.filter((m) => m.path[0] === "guides").map((m) => `${m.level} on ${m.path.length > 2 ? String(m.path.at(-1)) : "the question"}: ${m.message}`);
  };
  const service = { _type: "reference", _ref: "service-weddings", _weak: true };
  expect(await said({ service })).toEqual([]);
  expect(await said({ package: "Listing + Twilight" })).toEqual([]);
  // As the page finds it, whatever stands between the words.
  expect(await said({ package: " listing & twilight" })).toEqual([]);
  expect(await said({})).toEqual(["error on the question: Pick where it goes: a service, or a package on this page."]);
  expect(await said({ package: "  " })).toEqual(["error on the question: Pick where it goes: a service, or a package on this page."]);
  expect(await said({ service, package: "Listing + Twilight" })).toEqual(["error on the question: Pick one: a service or a package."]);
  expect(await said({ package: "Twilight" })).toEqual([
    "warning on package: No package here has this name, so the question is left off the page.",
  ]);
  expect(await said({ service, question: undefined, line: undefined })).toEqual([
    expect.stringMatching(/^error on question: /),
    expect.stringMatching(/^error on line: /),
  ]);
});

test("a gallery's photo has one box, its description, since the site shows no captions there", () => {
  type Entry = { name: string; title?: string; fields?: Entry[]; of?: Entry[] };
  const gallery = (schema?.types as Entry[]).find((t) => t.name === "portfolioCategory")!.fields!.find((f) => f.name === "gallery")!;
  expect(gallery.of![0].fields!.map((f) => [f.name, f.title])).toEqual([["alt", "Alt text (optional)"]]);
});

test("a film's description says where visitors read it", () => {
  type Entry = { name: string; description?: string; fields?: Entry[] };
  const film = (schema?.types as Entry[]).find((t) => t.name === "videoEntry")!;
  expect(film.fields!.find((f) => f.name === "description")!.description).toBe("A sentence or two, shown under the film while it plays.");
});

test("a review's date asks for a month and year, and only warns about one the site can't show", async () => {
  const said = async (relativeTime?: string) => {
    const found = await validated({
      _id: "siteSettings",
      _type: "siteSettings",
      testimonials: [{ _key: "a", author: "Casey Vale", rating: 5, text: "Lovely.", ...(relativeTime !== undefined && { relativeTime }) }],
    });
    return found.filter((m) => m.path[0] === "testimonials").map((m) => `${m.level} on ${String(m.path.at(-1))}: ${m.message}`);
  };
  const note = "warning on relativeTime: There's no month and year here, so the site shows no date for this review. Write them out, e.g. September 2024.";
  for (const read of ["September 2024", "Sep 24, 2023"]) expect(await said(read), read).toEqual([]);
  for (const unread of ["3 days ago", "a month ago"]) expect(await said(unread), unread).toEqual([note]);
  expect(await said()).toEqual([expect.stringMatching(/^error on relativeTime: /)]);

  type Entry = { name: string; fields?: Entry[]; of?: Entry[] };
  const settings = (schema?.types as Entry[]).find((t) => t.name === "siteSettings")!;
  const review = settings.fields!.find((f) => f.name === "testimonials")!.of![0];
  expect(review.fields!.find((f) => f.name === "relativeTime")).toMatchObject({
    title: "Date",
    description: "Month and year, e.g. September 2024",
  });
});

type StudioFieldOf = { name: string; title?: string; type: string; description?: string; placeholder?: string; fields?: StudioFieldOf[] };

test("the home photo's help asks for room under the menu, and says nothing of words on the photo", () => {
  const settings = (schema?.types as StudioFieldOf[]).find((t) => t.name === "siteSettings")!;
  const { description } = settings.fields!.find((f) => f.name === "heroImage")!;
  expect(description).toContain("choose one with clear space above people's heads");
  expect(description).not.toMatch(/tagline|button|gradient/i);
});

test("each bundle but First Year has its price and description in Site settings, with the code's in gray", () => {
  const settings = (schema?.types as StudioFieldOf[]).find((t) => t.name === "siteSettings")!;
  const names = settings.fields!.map((f) => f.name);
  expect(names[names.indexOf("bundles") - 1]).toBe("paymentInstructions");
  const group = settings.fields!.find((f) => f.name === "bundles")!;
  expect(group.title).toBe("Bundles");
  expect(group.description).toBe(
    "The price and one-line description of each bundle on the site. An empty box uses the one shown in gray. The First Year Bundle isn't here: its price is on its package, on the Newborn page. If a page's FAQs name a bundle's price, change them too. The Collections tab on the hub's Content page lists any that don't match.",
  );
  expect(group.fields!.map((f) => [f.name, f.title])).toEqual([
    ["maternityNewborn", "Maternity + Newborn"],
    ["maternityFirstYear", "Maternity + First Year"],
    ["proposalEngagement", "Proposal + Engagement"],
    ["familyTwiceAYear", "Family Twice a Year"],
  ]);
  for (const bundle of STUDIO_BUNDLES) {
    const part = group.fields!.find((f) => f.name === studioField(bundle.id))!;
    expect(part.fields, bundle.name).toMatchObject([
      {
        name: "price",
        title: "Price, in whole dollars",
        type: "number",
        description:
          "Payments work themselves out from this price. Square's 'Bundle: ...' item doesn't change by itself, so change its price and payments there too.",
        placeholder: String(bundle.price),
      },
      {
        name: "description",
        title: "One-line description",
        type: "string",
        description: "Shown under the bundle's name on its card.",
        placeholder: bundle.description,
      },
    ]);
  }
});

test("a bundle's price that isn't whole dollars stops a publish, and one that splits unevenly is only noted", async () => {
  const said = async (price: number | undefined) => {
    const found = await validated({ _id: "siteSettings", _type: "siteSettings", bundles: { maternityNewborn: { price } } });
    return found.filter((m) => m.path[0] === "bundles").map((m) => `${m.level} on ${m.path.slice(1).join(".")}: ${m.message}`);
  };
  expect(await said(1225)).toEqual([
    "warning on maternityNewborn.price: That isn't a multiple of $50. The payments would be $625 and $600.",
  ]);
  for (const price of [0, -50, 1199.5]) {
    expect(await said(price), String(price)).toEqual(["error on maternityNewborn.price: Enter a price in whole dollars, above zero."]);
  }
  expect(await said(1_000_001)).toEqual(["error on maternityNewborn.price: That's over $1,000,000. Check the amount."]);
  for (const price of [undefined, 1250, 1300, 1350]) expect(await said(price), String(price)).toEqual([]);
});

test("the one-of-a-kind pages and the fixed groups can't be duplicated, deleted, unpublished or made again", () => {
  const actions = ["publish", "duplicate", "unpublish", "delete", "discardChanges"].map((action) =>
    Object.assign(() => null, { action }) as DocumentActionComponent,
  );
  if (typeof document?.actions !== "function") throw new Error("The Studio sets no document actions");
  const left = (schemaType: string) =>
    (document.actions as Extract<typeof document.actions, (...args: never[]) => unknown>)(actions, { schemaType } as never)
      .map((a) => a.action);
  for (const type of ["siteSettings", "aboutPage", "categoryUmbrella"]) {
    expect(left(type), type).toEqual(["publish", "discardChanges"]);
  }
  expect(left("serviceCategory")).toEqual(actions.map((a) => a.action));

  const offered = (type: "global" | "structure") =>
    document.newDocumentOptions?.(
      ["siteSettings", "aboutPage", "categoryUmbrella", "serviceCategory", "journalPost"].map((templateId) => ({ templateId })) as never,
      { creationContext: { type } } as never,
    ).map((item) => item.templateId);
  expect(offered("global")).toEqual(["serviceCategory", "journalPost"]);
});

test("a journal photo's file name isn't kept with it, for the cover and the ones in the post", () => {
  type Photo = { name?: string; type?: string; options?: { hotspot?: boolean; storeOriginalFilename?: boolean }; of?: Photo[] };
  const post = (schema?.types as (SchemaTypeDefinition & { fields?: Photo[] })[]).find((t) => t.name === "journalPost");
  const photos = (post?.fields ?? []).flatMap((f) => [f, ...(f.of ?? [])]).filter((f) => f.type === "image");
  expect(photos).toHaveLength(2);
  for (const photo of photos) expect(photo.options).toEqual({ hotspot: true, storeOriginalFilename: false });
});

// ── Writing warnings ──
//
// The site's writing rules as Studio reads them (sanity/schemas/wording.ts).
// What they say of a text is held in copy-check.spec.ts, and here where they
// say it, and what they leave alone.

type PathPart = string | number | { _key: string };
const placeOf = (path: readonly unknown[]) =>
  (path as PathPart[])
    .map((part) => (typeof part === "object" ? `[${part._key}]` : typeof part === "number" ? `[${part}]` : `.${part}`))
    .join("")
    .slice(1);

// What the writing rules alone say of a document, and on which box: the
// made-up text here breaks other rules too. A check that throws comes back as
// an error in Studio's words, and is counted with them.
async function wording(doc: Record<string, unknown>) {
  const found = await validated(doc);
  return found
    .filter((m) => /em dash|the site avoids|Exception occurred/.test(m.message))
    .map((m) => ({ level: m.level, on: placeOf(m.path), says: m.message }));
}
const remarksOn = async (doc: Record<string, unknown>) => (await wording(doc)).map((m) => `${m.level} on ${m.on}: ${m.says}`);

const DASH = "This has an em dash. Use a comma, a colon or a full stop.";
const uses = (phrase: string) => `This uses "${phrase}", which the site avoids.`;
const span = (text: string, ...marks: string[]) => ({ _type: "span", _key: text, text, marks });
const block = (_key: string, children: unknown, more = {}) => ({ _key, _type: "block", style: "normal", markDefs: [], children, ...more });

// Every box that says nothing about its words, by its document and the names
// down to it: LEFT_ALONE, box by box.
const QUIET = [
  "siteSettings.siteName",
  "siteSettings.contactEmail",
  "siteSettings.analytics.ga4Id",
  "siteSettings.testimonials.author",
  "siteSettings.testimonials.relativeTime",
  "siteSettings.testimonials.text",
  "siteSettings.testimonials.source",
  "aboutPage.headshot",
  "categoryUmbrella.id",
  "serviceCategory.heroImage",
  "serviceCategory.packages.price",
  "serviceCategory.addOns.price",
  "portfolioCategory.coverImage",
  "portfolioCategory.serviceSlug",
  "portfolioCategory.videos.id",
  "portfolioCategory.videos.venue",
  "portfolioCategory.videos.sourceKind",
  "portfolioCategory.videos.youtubeId",
  "portfolioCategory.videos.blobUrl",
  "portfolioCategory.videos.linkUrl",
  "portfolioCategory.videos.thumbnail",
  "journalPost.tags",
];

test("every box that takes words warns about them, on that box and never as an error, but for the ones listed", async () => {
  type Type = { name?: string; type: string; fields?: Type[]; of?: Type[] };
  const types = schema?.types as Type[];
  // What a document would hold with an em dash in every box, and each box: its
  // name as LEFT_ALONE has it, and where it is.
  let boxes: { box: string; on: string }[] = [];
  const filled = (type: Type, box: string, on: string): unknown => {
    const fields = (of: Type[] = []) => Object.fromEntries(of.map((f) => [f.name, filled(f, `${box}.${f.name}`, on ? `${on}.${f.name}` : f.name!)]));
    const named = types.find((t) => t.name === type.type);
    if (named) return { _type: named.name, ...fields(named.fields) };
    switch (type.type) {
      case "string":
      case "text":
        boxes.push({ box, on });
        return "One — two";
      case "block":
        boxes.push({ box, on });
        return block("", [span("One —"), span(" two", "strong")]);
      case "array":
        return type.of!.map((entry, i) => {
          const isText = /^(string|text)$/.test(entry.type);
          const held = filled(entry, box, `${on}[${isText ? i : `entry-${i}`}]`);
          return isText ? held : { ...(held as object), _key: `entry-${i}` };
        });
      case "object":
      case "document":
        return fields(type.fields);
      case "image":
        return { _type: "image", ...fields(type.fields) };
      // An address isn't words.
      case "url":
        return "https://example.com/one—two";
      case "slug":
        return { _type: "slug", current: "one—two" };
      case "number":
      case "boolean":
      case "date":
      case "datetime":
      case "reference":
        return undefined;
    }
    throw new Error(`${box} is a ${type.type}, which this test doesn't know. Say here whether it holds words.`);
  };

  const quiet: string[] = [];
  for (const type of types.filter((t) => t.type === "document")) {
    boxes = [];
    const doc = { _id: "filled", _type: type.name, ...(filled(type, type.name!, "") as object) };
    const found = await wording(doc);
    const left = boxes.filter(({ on }) => !found.some((m) => m.on === on));
    quiet.push(...left.map(({ box }) => box));
    // Each of the rest is told once, on the box itself.
    const rest = boxes.filter((one) => !left.includes(one));
    expect(rest.length, type.name).toBeGreaterThan(0);
    const byPlace = (a: { on: string }, b: { on: string }) => a.on.localeCompare(b.on);
    expect(found.sort(byPlace), type.name).toEqual(rest.map(({ on }) => ({ level: "warning", on, says: DASH })).sort(byPlace));
  }
  expect(quiet.sort()).toEqual([...QUIET].sort());
  // And no name in LEFT_ALONE is of a box that's gone.
  for (const name of LEFT_ALONE) expect(QUIET.some((box) => box === name || box.startsWith(`${name}.`)), name).toBe(true);
});

test("a client's review is left as it was written, and the words beside it aren't", async () => {
  expect(
    await remarksOn({
      _id: "siteSettings",
      _type: "siteSettings",
      tagline: "Thrilled to meet you — truly",
      testimonials: [{ _key: "a", author: "Casey — Vale", rating: 5, relativeTime: "May 2024", text: "We were thrilled — truly." }],
    }),
  ).toEqual([`warning on tagline: ${DASH}`, `warning on tagline: ${uses("Thrilled")}`]);
});

test("a film's title warns about an em dash, and not about the | the site reads", async () => {
  const titled = (title: string) => remarksOn({ _id: "films", _type: "portfolioCategory", videos: [{ _key: "a", _type: "videoEntry", title }] });
  expect(await titled("A Day in June — Robin & Sage")).toEqual([`warning on videos[a].title: ${DASH}`]);
  expect(await titled("A Day in June | Robin & Sage")).toEqual([]);
});

test("a journal post's paragraph is read whole, bold and all, and neither a quote nor a link's address is", async () => {
  const link = { markDefs: [{ _key: "to", _type: "link", href: "https://example.com/curated—list" }] };
  expect(
    await remarksOn({
      _id: "post",
      _type: "journalPost",
      body: [
        block("bold", [span("I was so "), span("thrilled", "strong"), span(".")]),
        block("split", [span("can't "), span("wait", "em")]),
        block("quote", [span("One — two, and thrilled")], { style: "blockquote" }),
        block("link", [span("The "), span("full list", "to")], link),
      ],
    }),
  ).toEqual([`warning on body[bold]: ${uses("thrilled")}`, `warning on body[split]: ${uses("can't wait")}`]);
});

test("a document in no shape Studio makes is walked without a word, since a check that throws would stop a publish", async () => {
  const shapes: Record<string, unknown>[] = [
    {
      _type: "journalPost",
      title: null,
      excerpt: 4,
      tags: [null],
      body: [null, 7, block("none", undefined), block("null", null), block("text", "words"), block("spans", [null, 3, { _key: "n", _type: "span", text: 5 }])],
    },
    { _type: "siteSettings", tagline: 12, calls: null, bundles: [null], testimonials: null },
    { _type: "serviceCategory", intro: [null, 3], packages: [null, { _key: "a", _type: "pkg", name: null, inclusions: [null] }], faqs: 1 },
    { _type: "portfolioCategory", videos: [null, { _key: "a", _type: "videoEntry", title: 9 }], gallery: "none" },
  ];
  for (const shape of shapes) expect(await remarksOn({ _id: "odd", ...shape }), String(shape._type)).toEqual([]);
});

test("the code's own content, as the seed script uploads it, has no writing warning", async () => {
  const docs = studioDocuments();
  expect(docs.length).toBeGreaterThan(30);
  for (const doc of docs) expect(await remarksOn(doc), doc._id).toEqual([]);
});
