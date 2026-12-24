import { test, expect } from "@playwright/test";
import { createSchema, validateDocument, type DocumentActionComponent, type SchemaTypeDefinition } from "sanity";
import "./support/studio-env";
import studio from "../../sanity.config";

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

test("a film that can't play stops a publish, one with no picture only warns, and a field that isn't shown says neither", async () => {
  const types = schema?.types as SchemaTypeDefinition[];
  // Nothing here is looked up, so the project's client is never asked.
  const client = { withConfig: () => client };
  const workspace = {
    schema: createSchema({ name: "default", types }),
    i18n: { t: (key: string) => key, loadNamespaces: async () => {} },
    getClient: () => client,
  };
  const said = async (film: Record<string, string>) => {
    const found = await validateDocument({
      document: {
        _id: "portfolio-wedding-films",
        _type: "portfolioCategory",
        videos: [{ _key: "a", _type: "videoEntry", id: "a", title: "A Day in June", ...film }],
      },
      workspace,
      getClient: () => client,
    } as never);
    return found.filter((m) => m.path[0] === "videos").map((m) => `${m.level} on ${String(m.path.at(-1))}`);
  };
  const old = { youtubeId: "our film", blobUrl: "files.example.com/film.mp4", linkUrl: "films.example.com" };
  expect(await said({ ...old, sourceKind: "youtube" })).toEqual(["error on youtubeId"]);
  expect(await said({ ...old, sourceKind: "link" })).toEqual(["error on linkUrl", "warning on poster"]);
  expect(await said({ ...old, sourceKind: "blob" })).toEqual(["error on blobUrl", "warning on poster"]);
  expect(await said({ ...old, sourceKind: "blob", blobUrl: "https://example.com/film.mp4", thumbnail: "/a.jpg" })).toEqual([]);
  expect(await said({ sourceKind: "youtube", youtubeId: "https://youtu.be/dQw4w9WgXcQ" })).toEqual([]);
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
