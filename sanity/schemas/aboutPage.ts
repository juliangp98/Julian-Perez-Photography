// About page — a singleton document. There should be exactly one instance
// in the dataset (seeded from src/lib/about-data.ts via `npm run
// seed:sanity`). The Studio config in sanity.config.ts hides "create new"
// and "delete" for this type so editors can only edit the seeded doc at
// the stable id `aboutPage`.
//
// Shape mirrors `AboutPage` in src/lib/types.ts; keep them in lockstep
// when extending either side. The runtime consumer is `getAboutPage()`
// in src/lib/content.ts, which merges remote values on top of the
// fallback object so a partial doc (e.g. editor cleared the heading)
// still renders the page.
//
// Scope decisions:
//   - Coverage area, booking status and contact email live on `siteSettings`,
//     since the footer shows them on every page.
//   - `headshot` is a plain string path (same pattern as `heroImage` on
//     services and `coverImage` on portfolios), used while no portrait is
//     uploaded.
//   - Bio is `string[]` (plain paragraphs) rather than Portable Text, which
//     would need a serializer layer for a field with no formatting.

import { defineField, defineType } from "sanity";
import { plainWords } from "./wording";

export const aboutPage = defineType({
  name: "aboutPage",
  title: "About Page",
  type: "document",
  validation: plainWords,
  fields: [
    defineField({
      name: "heading",
      type: "string",
      description: "Top headline on /about (e.g. \"Hi, I'm Julian.\").",
      validation: (r) => r.required().max(120),
    }),
    defineField({
      name: "bio",
      type: "array",
      of: [{ type: "text", rows: 4 }],
      description:
        "What the page says about you, one paragraph to an item. Plain text: a link or bold doesn't work here.",
      validation: (r) => r.required().min(1),
    }),
    defineField({
      name: "headshot",
      type: "string",
      description:
        "The path of a photo in the site's own files, e.g. '/about/julian.jpg'. It's used when there's no photo uploaded below. Leave blank for none.",
    }),
    defineField({
      name: "headshotImage",
      title: "Portrait",
      type: "image",
      options: { hotspot: true },
      description:
        "A photo of you, beside the words on the About page. It's cut to a tall 4 by 5 shape around the focus circle, so a tall one at least 1600 pixels wide works best. Leave it empty and the page is the words alone.",
      fields: [
        {
          name: "alt",
          type: "string",
          title: "Alt text (optional)",
          description: "Describe the photo for screen readers. Left blank, it's read out as Julian Perez.",
        },
      ],
    }),
  ],
  preview: {
    prepare: () => ({ title: "About Page" }),
  },
});
