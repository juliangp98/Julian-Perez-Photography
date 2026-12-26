import { expect, type APIRequestContext } from "@playwright/test";
import { encodeSignatureHeader, SIGNATURE_HEADER_NAME } from "@sanity/webhook";
import type { StudioDoc } from "../../../../scripts/studio-documents";
import type { StudioKind } from "../../../../src/lib/studio-unread";
import { FAKE_PROVIDERS_URL } from "../../support/fixtures";
import { BESIDE_THE_SITEMAP, sitemapPaths } from "../../support/links";
import { publicStudio, STUDIO_SECRET, writeStudio } from "./studio";

// Changes what the stand-in Studio holds while the built site runs, tells the
// site so as Studio would, and waits for its pages. Every page of the site can
// change at once, so only publishing.spec.ts, which runs alone, uses this.
//
// A stored page is answered from its copy, and a notice only marks the copy.
// The next visit still gets it (Next's own server says STALE) while a new one
// is made, and once that's done, or has failed, the page says HIT. A page being
// made while a notice arrives is stored as new with what it had already read.
// So nothing here sends a notice before the pages of the one before it are made,
// and a spec that sends one itself calls `settled` first.

// What a document's fields become, by its _id. Null takes the document out, and
// an _id Studio doesn't have adds one.
export type Edits = Record<string, Record<string, unknown> | null>;

// Puts the made-up content in Studio with these edits and no others: each call
// starts from the content as built.
export function studioHolds(edits: Edits) {
  const docs = new Map(publicStudio().map((doc) => [doc._id, doc]));
  for (const [_id, fields] of Object.entries(edits)) {
    // A mistyped _id would change nothing, and the test would wait for nothing.
    if (!docs.has(_id) && !fields?._type) throw new Error(`Studio has no "${_id}" to edit, and a new document needs a _type.`);
    if (fields) docs.set(_id, { ...docs.get(_id), ...fields, _id } as StudioDoc);
    else docs.delete(_id);
  }
  writeStudio([...docs.values()]);
}

// How Studio answers from here on. What each one does is in
// support/fake-providers.mjs.
export async function steerStudio(knobs: {
  studioDown?: "" | "500" | "dropped";
  studioDelayMs?: number;
  studioPagesOnly?: boolean;
}) {
  const res = await fetch(`${FAKE_PROVIDERS_URL}/__script`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(knobs),
  });
  expect(res.ok, "the stand-in took the script").toBe(true);
}

// Next closes a connection left idle for 5 seconds, and a request sent at that
// moment is cut off.
const SENT_AGAIN = { maxRetries: 2 };

// Tells the site something of this kind was published, as Studio does: signed,
// and with a null address for a document that has none. Gives the answer's
// status.
export async function notify(request: APIRequestContext, kind: StudioKind, slug: string | null = null): Promise<number> {
  const body = JSON.stringify({ _id: "an-id", _type: kind, slug });
  const res = await request.post("/api/sanity-webhook", {
    ...SENT_AGAIN,
    headers: {
      "content-type": "application/json",
      [SIGNATURE_HEADER_NAME]: await encodeSignatureHeader(body, Date.now(), STUDIO_SECRET),
    },
    data: body,
  });
  return res.status();
}

export type SitePage = {
  status: number;
  html: string;
  // Answered from a copy, where the others are drawn on each visit.
  stored: boolean;
};

const AT_ONCE = 4;
const ASK_AGAIN_MS = 100;
const MADE_WITHIN_MS = 60_000;

// Waits until no page that shows this kind is waiting to be made, and gives each
// one as it then is, by its path. Which pages those are follows from the kind,
// so none is left half made behind a test's back. `also` is for an address the
// sitemap no longer has.
export async function settled(
  request: APIRequestContext,
  kind: StudioKind,
  { also = [] }: { also?: string[] } = {},
): Promise<Record<string, SitePage>> {
  const pages: Record<string, SitePage> = {};
  const perVisit: string[] = [];
  const until = Date.now() + MADE_WITHIN_MS;

  const open = async (path: string) => {
    const res = await request.get(path, SENT_AGAIN);
    // An error page has no copy either, and would pass for one drawn per visit.
    if (res.status() >= 500) throw new Error(`${path} answered ${res.status()}.`);
    const copy = res.headers()["x-nextjs-cache"] as string | undefined;
    return { copy, page: { status: res.status(), html: await res.text(), stored: copy !== undefined } };
  };

  const untilMade = async (paths: string[]) => {
    const waiting = new Set(paths);
    const next = paths.values();
    const makeEach = async () => {
      for (const path of next) {
        for (;;) {
          const { copy, page } = await open(path);
          if (!copy) perVisit.push(path);
          if (copy === "HIT") pages[path] = page;
          if (!copy || copy === "HIT") break;
          if (Date.now() > until) throw new Error(`Still waiting to be made: ${[...waiting].join(", ")}.`);
          await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN_MS));
        }
        waiting.delete(path);
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, makeEach));
  };

  let paths = ["/about"];
  if (kind !== "aboutPage") {
    // First, and alone: the list of the rest comes from it.
    await untilMade(["/sitemap.xml"]);
    const listed = sitemapPaths(pages["/sitemap.xml"].html);
    paths =
      kind === "journalPost"
        ? ["/", "/journal", ...listed.filter((path) => path.startsWith("/journal/"))]
        : [...listed, ...BESIDE_THE_SITEMAP];
  }
  await untilMade([...new Set([...paths, ...also])]);
  // Drawn from answers the stored pages share, so only now are they new.
  for (const path of perVisit) pages[path] = (await open(path)).page;
  return pages;
}

export type Notice = { kind: StudioKind; slug?: string };

// Publishes: Studio holds the edits, and the site is told of each kind in turn,
// its pages made before the next. Gives the pages as the last notice left them.
export async function publish(
  request: APIRequestContext,
  edits: Edits,
  notices: [Notice, ...Notice[]],
  { also }: { also?: string[] } = {},
): Promise<Record<string, SitePage>> {
  studioHolds(edits);
  let pages: Record<string, SitePage> = {};
  for (const { kind, slug } of notices) {
    expect(await notify(request, kind, slug), `the notice of a ${kind}`).toBe(200);
    pages = await settled(request, kind, { also });
  }
  return pages;
}
