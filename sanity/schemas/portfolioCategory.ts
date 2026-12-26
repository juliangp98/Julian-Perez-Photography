// Portfolio category — one per /portfolio/<slug> page. Mirrors the
// `PortfolioCategory` TS type in src/lib/types.ts; keep them in lockstep
// when extending either side. Seeded from src/lib/portfolios-data.ts via
// `npm run seed:sanity`.
//
//   Galleries resolve from the first available source (see the resolver
//   in src/lib/content.ts):
//     1. `gallery[]` below — photos uploaded directly in Studio. When this
//        has any images it is the source of truth for the slug, and the
//        first image is the cover.
//     2. The Lightroom manifest (src/lib/portfolio-manifest.ts, written by
//        `npm run import-photos`) — used when `gallery[]` is empty.
//     3. The placeholder `coverImage` path / "coming soon" state otherwise.
//   The two sources are never merged: a slug uses one or the other, so
//   uploading in Studio supersedes the manifest for that slug without any
//   syncing. `coverImage` (string) remains as the manifest/placeholder
//   fallback. Sanity also stores the metadata — title, slug, umbrella,
//   description, ordering, and the visibility flag.
//
// Notes on field choices:
//   - `umbrella` reference mirrors `serviceCategory` — same locked-set
//     of 4 umbrellas; editors can reassign a portfolio to a different
//     umbrella without a code change.
//   - `coverImage` is a plain string path (same pattern as `heroImage`
//     on services). Leave blank to use `/portfolio/placeholder.svg`.
//   - `hidden` mirrors the TS flag — hides the category from nav,
//     listings, sitemap, and static-param generation without deleting.

import { defineField, defineType } from "sanity";
import {
  fileProblem,
  linkProblem,
  pictureWarning,
  youtubeProblem,
  type FilmDraft,
} from "../../src/lib/film-view";
import { plainWords } from "./wording";

// The film a field belongs to, for a rule that reads its other fields.
const filmOf = ({ parent }: { parent?: unknown }) =>
  parent as FilmDraft | undefined;

// Per-video entry used inside `portfolioCategory.videos[]`. Mirrors the
// `VideoEntry` TS type. The `sourceKind` radio drives conditional visibility
// of the YouTube, blob URL and link fields so Studio editors only see the
// relevant input. The runtime query (src/sanity/queries.ts) hands the plain
// fields over and `filmSource` (src/lib/film-view.ts) builds the
// discriminated `source` object that matches the TS shape. The same file
// holds each check's rule and words: an error for a film that can never play,
// since one stops the whole portfolio being published, and a warning for the
// rest. Studio runs the checks of hidden fields too, so each speaks only when
// its own source is chosen, and the link is a plain string with its own check
// rather than Studio's `url` type, whose check would run regardless.
export const videoEntry = defineType({
  name: "videoEntry",
  title: "Video Entry",
  type: "object",
  fields: [
    defineField({
      name: "id",
      type: "string",
      validation: (r) => r.required(),
      description:
        "Slug-safe identifier (e.g., 'sarah-marco-2024'). Used as the React key and URL anchor — keep it stable across edits so deep-links don't break.",
    }),
    defineField({
      name: "title",
      type: "string",
      validation: (r) => r.required(),
      description:
        "Couple's names or film title, or both with a | between them: 'A Day in June | Sarah & Marco'.",
    }),
    defineField({
      name: "date",
      type: "date",
      description:
        "Wedding date. Drives the natural-fill sort (newest first) when no manual order is set.",
    }),
    defineField({
      name: "venue",
      type: "string",
      description: "Location or venue name — e.g., 'Goodstone Inn, Middleburg VA'.",
    }),
    defineField({
      name: "description",
      type: "text",
      rows: 2,
      description: "1–2 sentence note shown beneath the title.",
    }),
    defineField({
      name: "sourceKind",
      type: "string",
      options: {
        list: [
          { title: "YouTube", value: "youtube" },
          { title: "Self-hosted (Vercel Blob)", value: "blob" },
          { title: "A link (opens in a new tab)", value: "link" },
        ],
        layout: "radio",
      },
      validation: (r) => r.required(),
      initialValue: "youtube",
      description:
        "YouTube plays on the page. A link opens the film in a new tab, wherever it lives. Self-hosted is a video file in a public Blob store: `npm run upload-video` prints the address for the Blob URL field below.",
    }),
    defineField({
      name: "youtubeId",
      type: "string",
      description:
        "Either the bare 11-character video ID (e.g. 'dQw4w9WgXcQ') or a full YouTube URL (watch, share, embed, or shorts) — the renderer extracts the ID automatically. The video must be Public or Unlisted; Private videos can't be embedded.",
      hidden: (context) => filmOf(context)?.sourceKind !== "youtube",
      validation: (r) =>
        r.custom((_, context) => youtubeProblem(filmOf(context)) ?? true),
    }),
    defineField({
      name: "blobUrl",
      // Not a url type: its own check runs while the field is hidden too.
      type: "string",
      description:
        "Vercel Blob URL printed by `npm run upload-video <path>`, from a public Blob store (the site's own store is private, so a film can't play from it). Should start with https://...public.blob.vercel-storage.com.",
      hidden: (context) => filmOf(context)?.sourceKind !== "blob",
      validation: (r) =>
        r.custom((_, context) => fileProblem(filmOf(context)) ?? true),
    }),
    defineField({
      name: "linkUrl",
      title: "Link to the film",
      type: "string",
      description:
        "The full address of the page the film plays on. Open it signed out first, to make sure anyone can watch it.",
      hidden: (context) => filmOf(context)?.sourceKind !== "link",
      validation: (r) =>
        r.custom((_, context) => linkProblem(filmOf(context)) ?? true),
    }),
    defineField({
      name: "poster",
      type: "image",
      description:
        "A still from the film, wide (16:9). It's used first, for any kind of film. Without one, the thumbnail path below is used, then YouTube's own picture.",
      validation: (r) =>
        r
          .custom((_, context) => pictureWarning(filmOf(context)) ?? true)
          .warning(),
    }),
    defineField({
      name: "thumbnail",
      type: "string",
      description:
        "Path to a thumbnail in /public (e.g., '/portfolio/wedding-films/thumbnails/sarah-marco.jpg'). YouTube entries can leave this blank — the renderer falls back to maxresdefault.jpg from i.ytimg.com.",
    }),
    defineField({
      name: "durationSeconds",
      type: "number",
      description:
        "Optional duration in seconds. Displayed as M:SS overlay on the tile.",
    }),
    defineField({
      name: "featured",
      type: "boolean",
      initialValue: false,
      description:
        "Pin to the top of the page as the hero tile. If more than one is featured, the lowest order number leads, then the most recent date.",
    }),
    defineField({
      name: "hidden",
      type: "boolean",
      initialValue: false,
      description: "Hide from the portfolio page without deleting.",
    }),
    defineField({
      name: "order",
      type: "number",
      description:
        "Manual sort order (lower shows first). Leave blank for natural-fill sorting by date.",
    }),
  ],
  preview: {
    select: {
      title: "title",
      subtitle: "venue",
      featured: "featured",
      hidden: "hidden",
    },
    prepare({ title, subtitle, featured, hidden }) {
      const flags = [
        featured ? "★" : null,
        hidden ? "(hidden)" : null,
      ]
        .filter(Boolean)
        .join(" ");
      return {
        title: flags ? `${title} ${flags}` : title,
        subtitle,
      };
    },
  },
});

export const portfolioCategory = defineType({
  name: "portfolioCategory",
  title: "Portfolio Category",
  type: "document",
  validation: plainWords,
  fields: [
    defineField({
      name: "slug",
      type: "slug",
      options: { source: "title", maxLength: 60 },
      description:
        "URL slug — must match the `PortfolioSlug` union in src/lib/types.ts. Changing this breaks /portfolio/<slug> URLs AND the portfolio-manifest key lookup.",
      validation: (r) => r.required(),
    }),
    defineField({
      name: "title",
      type: "string",
      validation: (r) => r.required(),
    }),
    defineField({
      name: "umbrella",
      type: "reference",
      to: [{ type: "categoryUmbrella" }],
      description: "Top-level grouping — controls nav megamenu placement.",
      validation: (r) => r.required(),
    }),
    defineField({
      name: "description",
      type: "text",
      rows: 2,
      description: "Short blurb shown under the page title (muted color).",
      validation: (r) => r.required(),
    }),
    defineField({
      name: "coverImage",
      type: "string",
      description:
        "Fallback cover path in /public (e.g. '/portfolio/weddings/cover.jpg'), used only when neither the gallery below nor the Lightroom manifest has images. Leave blank to use '/portfolio/placeholder.svg'.",
    }),
    defineField({
      name: "gallery",
      title: "Photo gallery",
      type: "array",
      // Grid layout renders the multi-image asset input: drop or select many
      // files at once and each becomes its own item.
      options: { layout: "grid" },
      of: [
        {
          type: "image",
          options: { hotspot: true },
          fields: [
            {
              name: "alt",
              type: "string",
              title: "Alt text (optional)",
              description:
                "Optional — describe the photo for screen readers and SEO (no 'photo of', just what's visible). Leave blank to fill in later; the site falls back to the collection name.",
            },
            { name: "caption", type: "string", title: "Caption (optional)" },
          ],
        },
      ],
      description:
        "Upload photos here in Studio — drop or select several at once, then drag to reorder (the first image is the cover) and add alt/captions whenever. When this has any images it becomes the source of truth for the slug, superseding the Lightroom `import-photos` manifest. Leave empty to keep using the manifest.",
    }),
    defineField({
      name: "cover",
      title: "Cover photo (optional)",
      type: "image",
      options: { hotspot: true },
      description:
        "The thumbnail that represents this collection on the portfolio index and home teaser. Leave empty to use the first photo, or the first film's picture.",
      fields: [
        {
          name: "alt",
          type: "string",
          title: "Alt text (optional)",
        },
      ],
    }),
    defineField({
      name: "videos",
      type: "array",
      of: [{ type: "videoEntry" }],
      description:
        "Films for this page, shown in place of photos. Each one opens over the page when it's pressed, or in a new tab if it's a link. Leave this empty for a photo gallery.",
    }),
    defineField({
      name: "serviceSlug",
      type: "string",
      description:
        "Optional override for the 'View pricing' cross-link on the detail page. Defaults to the portfolio's own slug, which works for every current portfolio (each shares a slug with its matching service). Set this only if a future portfolio's slug intentionally diverges from its service's slug.",
    }),
    defineField({
      name: "hidden",
      type: "boolean",
      initialValue: false,
      description:
        "Turn this on to take the gallery off the site: the menu, every list and its own page. Nothing is deleted, and turning it off brings it back.",
    }),
    defineField({
      name: "order",
      type: "number",
      description:
        "Sort order within its umbrella (lower shows first). Defaults to the array position from src/lib/portfolios-data.ts when seeded.",
    }),
  ],
  orderings: [
    {
      title: "Display order",
      name: "orderAsc",
      by: [{ field: "order", direction: "asc" }],
    },
    {
      title: "Title A–Z",
      name: "titleAsc",
      by: [{ field: "title", direction: "asc" }],
    },
  ],
  preview: {
    select: {
      title: "title",
      subtitle: "umbrella.title",
      hidden: "hidden",
      media: "gallery.0",
    },
    prepare({ title, subtitle, hidden, media }) {
      return {
        title: hidden ? `${title} (hidden)` : title,
        subtitle,
        media,
      };
    },
  },
});
