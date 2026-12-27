// Portfolio category — one per /portfolio/<slug> page. Mirrors the
// `PortfolioCategory` TS type in src/lib/types.ts; keep them in lockstep
// when extending either side. Seeded from src/lib/portfolios-data.ts via
// `npm run seed:sanity`.
//
//   Galleries resolve from the first available source (see the resolver
//   in src/lib/content.ts):
//     1. `gallery[]` below — photos uploaded directly in Studio. When this
//        has any images it is the source of truth for the slug, and the
//        first image is the cover unless one is picked in `cover`.
//     2. The Lightroom manifest (src/lib/portfolio-manifest.ts, written by
//        `npm run import-photos`) — used when `gallery[]` is empty.
//     3. Nothing otherwise, and the page offers photos on request.
//   The two sources are never merged: a slug uses one or the other, so
//   uploading in Studio supersedes the manifest for that slug without any
//   syncing. A picked `cover` shows on the page beside either
//   (src/lib/gallery-photos.ts). Sanity also stores the metadata — title,
//   slug, umbrella, description, ordering, and the visibility flag.
//
// Notes on field choices:
//   - `umbrella` reference mirrors `serviceCategory` — same locked-set
//     of 4 umbrellas; editors can reassign a portfolio to a different
//     umbrella without a code change.
//   - `coverImage` is a plain string path (same pattern as `heroImage`
//     on services), from before photos were kept here. No page draws it.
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
        "A short name no other film on the page has, e.g. 'sarah-marco-2024'. Visitors never see it.",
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
        "The wedding's date. Films with no order number show newest first.",
    }),
    defineField({
      name: "venue",
      type: "string",
      description: "The venue and where it is, e.g. 'Goodstone Inn, Middleburg VA'.",
    }),
    defineField({
      name: "description",
      type: "text",
      rows: 2,
      description: "A sentence or two, shown under the film while it plays.",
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
        "The film's address on YouTube, or only its 11-character ID, e.g. 'dQw4w9WgXcQ'. The video must be Public or Unlisted: a Private one can't play here.",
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
        "The path of a picture in the site's own files, e.g. '/portfolio/wedding-films/thumbnails/sarah-marco.jpg'. It's used when there's no poster above. A YouTube film can go without either.",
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
        "Shows this film first, and larger than the rest when the page has three or more. If more than one is featured, the lowest order number leads, then the most recent date.",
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
        "Lower numbers show first. Films without one come after, newest first.",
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
        "The end of the page's address, after /portfolio/. Changing it breaks every link to the gallery, and parts it from its Lightroom photos and its service.",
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
      description: "The group it's listed under, in the menu and on the Portfolio page.",
      validation: (r) => r.required(),
    }),
    defineField({
      name: "description",
      type: "text",
      rows: 2,
      description:
        "One short line about the gallery. It shows under the title, on its card, wherever another gallery offers it next, and in search results.",
      validation: (r) => r.required(),
    }),
    defineField({
      name: "coverImage",
      type: "string",
      description:
        "The site doesn't show this one. Pick a cover under 'Cover photo' below.",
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
                "What's in the photo, for screen readers and search engines. Just what's visible, with no 'photo of'. You can add it later: until then the photo is read out by its number and the gallery's name.",
            },
          ],
        },
      ],
      description:
        "Drop or select several photos at once, then drag them into the order the page shows them. The first one is the cover unless you pick another below. With any photo here, the ones imported from Lightroom aren't used.",
    }),
    defineField({
      name: "cover",
      title: "Cover photo (optional)",
      type: "image",
      options: { hotspot: true },
      description:
        "The photo that stands for this gallery wherever it's listed. It also shows first on the gallery's own page, unless it's already one of the photos there, or the page has films and no photos. Leave empty to use the first photo, or the first film's picture.",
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
        "Films for this page. With photos too, the photos come first and the films under them. Each film opens over the page when it's pressed, or in a new tab if it's a link.",
    }),
    defineField({
      name: "serviceSlug",
      type: "string",
      description:
        "Where 'Packages and pricing' leads on the gallery's page: the end of the service's address, after /services/. Leave blank when it's the same as the gallery's own.",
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
        "Where it stands in its group. Lower numbers show first.",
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
