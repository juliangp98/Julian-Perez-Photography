// Journal post — the editorial/behind-the-lens stories I publish from
// Sanity Studio. Intentionally minimal: title, slug, date, excerpt, cover,
// body, tags, and a `featured` flag that surfaces one post on the home page.
//
// Images (cover + inline body images) use `hotspot: true` so I can
// re-crop in Studio without re-uploading, and carry a required `alt` subfield
// for accessibility — the rendering layer relies on this for <Image alt="…">.

import { defineField, defineType } from "sanity";
import { plainWords } from "./wording";

export const journalPost = defineType({
  name: "journalPost",
  title: "Journal Post",
  type: "document",
  validation: plainWords,
  fields: [
    defineField({
      name: "title",
      type: "string",
      validation: (r) => r.required().max(120),
    }),
    defineField({
      name: "slug",
      type: "slug",
      options: { source: "title", maxLength: 80 },
      validation: (r) => r.required(),
    }),
    defineField({
      name: "publishedAt",
      title: "Published at",
      type: "datetime",
      validation: (r) => r.required(),
      description:
        "The public publish date. Posts with a future publishedAt are hidden from /journal until the date arrives.",
    }),
    defineField({
      name: "excerpt",
      type: "text",
      rows: 3,
      validation: (r) => r.required().max(280),
      description: "Short teaser shown on the journal index and in OG cards.",
    }),
    defineField({
      name: "coverImage",
      title: "Cover image",
      type: "image",
      options: { hotspot: true },
      fields: [
        {
          name: "alt",
          type: "string",
          title: "Alt text (optional)",
          description:
            "Optional. Describe the photo for screen readers and search engines. Left blank, the post's title is read out in its place.",
        },
      ],
      validation: (r) => r.required(),
    }),
    defineField({
      name: "body",
      title: "Body",
      type: "array",
      of: [
        { type: "block" },
        {
          type: "image",
          options: { hotspot: true },
          fields: [
            {
              name: "alt",
              type: "string",
              title: "Alt text (optional)",
              description: "Describes the photo for screen readers. It isn't shown.",
            },
            {
              name: "caption",
              type: "string",
              title: "Caption (optional)",
              description: "Shown under the photo.",
            },
          ],
        },
      ],
      validation: (r) => r.required(),
    }),
    defineField({
      name: "tags",
      type: "array",
      of: [{ type: "string" }],
      options: { layout: "tags" },
      description:
        "Loose keywords (e.g. weddings, DMV, behind-the-scenes), for search engines. They aren't shown on the site.",
    }),
    defineField({
      name: "featured",
      type: "boolean",
      initialValue: false,
      description: "Shows this post on the home page, under Latest story. With several on, the newest shows.",
    }),
  ],
  orderings: [
    {
      title: "Published, newest first",
      name: "publishedAtDesc",
      by: [{ field: "publishedAt", direction: "desc" }],
    },
  ],
  preview: {
    select: {
      title: "title",
      media: "coverImage",
      subtitle: "publishedAt",
    },
    prepare: ({ title, media, subtitle }) => ({
      title,
      media,
      subtitle: subtitle
        ? new Date(subtitle as string).toLocaleDateString("en-US", {
            year: "numeric",
            month: "short",
            day: "numeric",
          })
        : "Unscheduled",
    }),
  },
});
