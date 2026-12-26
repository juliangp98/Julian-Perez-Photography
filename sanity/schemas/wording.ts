// The site's writing rules as Studio reads them: a warning on each box whose
// words break one, and never an error, so nothing here can stop a publish. The
// check itself is src/lib/copy-check.ts, which the lint runs over the code's
// own strings.
//
// It's one rule for a whole document, set on each document type, so a box added
// to a type later is covered without anyone remembering to. A box that holds
// something other than Julian's own words goes in LEFT_ALONE. Studio turns a
// check that throws into an error, which would stop a publish, so the walk
// takes whatever shape a document has.

import type { DocumentRule, Path, ValidationError } from "sanity";
import { copyCheck } from "../../src/lib/copy-check";
import copyRules from "../../src/lib/copy-rules.json";

const problemsIn = copyCheck(copyRules);

// The boxes no writing rule fits, each by its document's type and the names
// down to it, without the places in a list. Naming a list or an object leaves
// out all of it.
export const LEFT_ALONE = new Set([
  // Names, addresses and ids.
  "siteSettings.siteName",
  "siteSettings.contactEmail",
  "siteSettings.analytics",
  "categoryUmbrella.id",
  "portfolioCategory.serviceSlug",
  "portfolioCategory.videos.id",
  "portfolioCategory.videos.venue",
  "portfolioCategory.videos.sourceKind",
  "portfolioCategory.videos.youtubeId",
  "portfolioCategory.videos.blobUrl",
  "portfolioCategory.videos.linkUrl",
  // Real clients' reviews, as they wrote them.
  "siteSettings.testimonials",
  // Paths of files in /public.
  "aboutPage.headshot",
  "aboutPage.images",
  "serviceCategory.heroImage",
  "portfolioCategory.coverImage",
  "portfolioCategory.videos.thumbnail",
  // Prices.
  "serviceCategory.packages.price",
  "serviceCategory.addOns.price",
  // Keywords, often a place's name.
  "journalPost.tags",
]);

type Box = { text: string; path: Path };

// Every text held in a value, with where it is. `box` is its name as
// LEFT_ALONE has it, and `path` the way Studio finds it: an entry in a list by
// its key, or by its place where it has none.
function boxesIn(value: unknown, box: string, path: Path): Box[] {
  if (LEFT_ALONE.has(box)) return [];
  if (typeof value === "string") return [{ text: value, path }];
  if (Array.isArray(value)) {
    return value.flatMap((item, i) => {
      const { _key } = (item ?? {}) as { _key?: string };
      return boxesIn(item, box, [...path, _key ? { _key } : i]);
    });
  }
  if (!value || typeof value !== "object") return [];
  const { _type, style, children } = value as { _type?: unknown; style?: unknown; children?: unknown };
  if (_type === "slug") return [];
  if (_type === "block") {
    // A quote is usually someone else's words. Any other block is read as one
    // text, so a phrase half in bold is found, and a link's address never is.
    if (style === "blockquote" || !Array.isArray(children)) return [];
    return [{ text: children.map((part) => (part as { text?: unknown } | null)?.text ?? "").join(""), path }];
  }
  return Object.entries(value).flatMap(([name, held]) =>
    name.startsWith("_") ? [] : boxesIn(held, `${box}.${name}`, [...path, name]),
  );
}

// The rule, for a document type's `validation`. Studio puts each message on the
// box its path names.
export const plainWords = (r: DocumentRule) =>
  r
    .custom((doc): true | ValidationError[] => {
      const found = doc
        ? boxesIn(doc, doc._type, []).flatMap(({ text, path }) => problemsIn(text).map((message) => ({ message, path })))
        : [];
      return found.length ? found : true;
    })
    .warning();
