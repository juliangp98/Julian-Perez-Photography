import { test, expect } from "@playwright/test";
import { createSchema, validateDocument, type DocumentActionComponent, type SchemaTypeDefinition } from "sanity";
import "./support/studio-env";
import studio from "../../sanity.config";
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
  // Nothing here is looked up, so the project's client is never asked.
  const client = { withConfig: () => client };
  const workspace = {
    schema: createSchema({ name: "default", types: schema?.types as SchemaTypeDefinition[] }),
    i18n: { t: (key: string) => key, loadNamespaces: async () => {} },
    getClient: () => client,
  };
  return validateDocument({ document: doc, workspace, getClient: () => client } as never);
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
