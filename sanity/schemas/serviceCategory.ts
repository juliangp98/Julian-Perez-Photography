// Service category — one per /services/<slug> page. Mirrors the
// `ServiceCategory` TS type in src/lib/types.ts; keep them in lockstep
// when extending either side. Seeded from src/lib/services-data.ts via
// `npm run seed:sanity`.
//
// Notes on field choices:
//   - `umbrella` is a reference to `categoryUmbrella` so
//     restructuring the umbrella set is an editor action, not a code
//     change. The referenced doc's `id` must still match the `Umbrella`
//     union in types.ts — code still keys off that id.
//   - `heroImage` is a plain string (path to /public/<slug>/...)
//     rather than a Sanity image asset. This keeps the Lightroom →
//     public/ import workflow intact; editors uploading
//     hero images in Studio would diverge from the Lightroom-exported
//     source of truth.
//   - `intro`, `comboNote`, and `faqs[].answer` allow markdown-flavored
//     strings (used sparingly — e.g. one inline link in comboNote). The
//     render layer (src/app/services/[category]/page.tsx) already parses
//     a narrow markdown subset. Not promoted to Portable Text here
//     because the existing content is 99% plain paragraphs and
//     Portable Text is the wrong shape for "5–6 paragraphs + 1 link."
//   - `hidden` mirrors the TS flag — hides the category from nav,
//     listings, sitemap, and static-param generation without deleting.

import { defineField, defineType } from "sanity";
import { plainWords } from "./wording";

// Re-usable validation callback — the param is typed narrowly by Sanity
// based on the field's `type`, so don't annotate it as the generic `Rule`
// (that collides with the per-field narrowing and breaks the build).
// Matches the pattern in siteSettings.ts.

export const pkg = defineType({
  name: "pkg",
  title: "Package",
  type: "object",
  fields: [
    defineField({
      name: "name",
      type: "string",
      validation: (r) => r.required(),
    }),
    defineField({
      name: "tagline",
      type: "string",
      description:
        "Short one-liner under the package name (e.g. 'The top choice for an all-in-one experience').",
    }),
    defineField({
      name: "price",
      type: "string",
      description: "Free-form — e.g. '$3,600' or 'Starting at $1,200'.",
      validation: (r) => r.required(),
    }),
    defineField({
      name: "priceNote",
      type: "string",
      description:
        "Small muted note rendered next to the price. Write \"minimum\" for a minimum order, so its price isn't shown as where the service starts.",
    }),
    defineField({
      name: "duration",
      type: "string",
      description: "E.g. 'Full day (prep → sendoff)' or '2 hours'.",
    }),
    defineField({
      name: "featured",
      type: "boolean",
      initialValue: false,
      description:
        "Highlight this package on the service page (accent border / badge).",
    }),
    defineField({
      name: "group",
      type: "string",
      description:
        "Optional sub-section label — e.g. 'Solo' vs 'Group' for graduation packages, or 'Hybrid Photo + Video' vs 'Solo' for wedding-films tiers. Leave blank for most services.",
    }),
    defineField({
      name: "inclusions",
      type: "array",
      of: [{ type: "string" }],
      validation: (r) => r.required().min(1),
    }),
    defineField({
      name: "crewSize",
      type: "string",
      description:
        "Crew configuration for service categories where shooter count is part of the offer. Used by wedding-films tiers (e.g. 'Julian + 1 partner videographer'). Rendered as a small caption under the package name. Leave blank for photo packages where it does not apply.",
    }),
    defineField({
      name: "honestyNote",
      type: "text",
      rows: 3,
      description:
        "Short disclosure paragraph rendered beneath the inclusions list, visually distinct from the bullet list. Used to name a tradeoff that the tier's price reflects (e.g. the gear-switch coverage gap on the wedding-films Solo Hybrid tier). Leave blank unless a tradeoff is worth disclosing publicly.",
    }),
  ],
  preview: {
    select: { title: "name", subtitle: "price" },
  },
});

export const addOn = defineType({
  name: "addOn",
  title: "Add-on",
  type: "object",
  fields: [
    defineField({
      name: "name",
      type: "string",
      validation: (r) => r.required(),
    }),
    defineField({
      name: "price",
      type: "string",
      validation: (r) => r.required(),
    }),
    defineField({
      name: "description",
      type: "string",
    }),
  ],
  preview: {
    select: { title: "name", subtitle: "price" },
  },
});

// FAQ object used for the `faqs` array. Each entry drives a Q/A block on
// the service page and a FAQPage JSON-LD entry for Google rich results.
const faqFields = [
  defineField({
    name: "question",
    type: "string",
    validation: (r) => r.required(),
  }),
  defineField({
    name: "answer",
    type: "text",
    rows: 3,
    description:
      "Plain text — markdown is not rendered here. Keep to 2–3 sentences.",
    validation: (r) => r.required(),
  }),
];

export const serviceCategory = defineType({
  name: "serviceCategory",
  title: "Service Category",
  type: "document",
  validation: plainWords,
  fields: [
    defineField({
      name: "slug",
      type: "slug",
      options: { source: "title", maxLength: 60 },
      description:
        "URL slug — must match the `ServiceSlug` union in src/lib/types.ts. Changing this breaks /services/<slug> URLs.",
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
      name: "tagline",
      type: "string",
      description:
        "Hero subtitle, e.g. 'Your whole day, told honestly.'",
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
      name: "intro",
      type: "array",
      of: [{ type: "text", rows: 3 }],
      description:
        "Long-form philosophy paragraphs shown above the packages grid. Each item is one paragraph.",
    }),
    defineField({
      name: "comboNote",
      type: "text",
      rows: 3,
      description:
        "Optional upsell / cross-link note rendered between the intro and the packages. Supports a narrow markdown subset (inline links only).",
    }),
    defineField({
      name: "heroImage",
      type: "string",
      hidden: true,
      description:
        "Deprecated legacy /public path — superseded by the Hero photo upload below. Left hidden to avoid confusion; safe to ignore.",
    }),
    defineField({
      name: "heroPhoto",
      title: "Hero photo",
      type: "image",
      options: { hotspot: true },
      description:
        "Optional photo shown as a banner on this service's detail page and as the thumbnail on the services cards. Leave empty to keep the text-only treatment.",
      fields: [
        {
          name: "alt",
          type: "string",
          title: "Alt text (optional)",
        },
      ],
    }),
    defineField({
      name: "packages",
      type: "array",
      of: [{ type: "pkg" }],
      description:
        "Ordered most-expensive → least-expensive by convention. The Studio array ordering is the render ordering.",
      validation: (r) => r.required().min(1),
    }),
    defineField({
      name: "addOns",
      type: "array",
      of: [{ type: "addOn" }],
    }),
    defineField({
      name: "pricingNote",
      type: "text",
      rows: 2,
      description:
        "Footnote under the packages grid — typically a travel/custom-quote mention.",
    }),
    defineField({
      name: "faqs",
      type: "array",
      of: [{ type: "object", fields: faqFields }],
      description:
        "Drives both the on-page Q/A section and a FAQPage JSON-LD block for Google rich results.",
    }),
    defineField({
      name: "sampleGalleryUrl",
      title: "Sample gallery link",
      type: "url",
      description:
        "A full gallery for this service to send a prospect with a quote. The service page doesn't show it, but like everything in this dataset it isn't private.",
    }),
    defineField({
      name: "retainerPercent",
      title: "Retainer (%)",
      type: "number",
      description:
        "Share of the total that reserves the date, e.g. 30.",
      validation: (r) => r.min(0).max(100),
    }),
    defineField({
      name: "holdDays",
      title: "Date hold (days)",
      type: "number",
      description:
        "How many days a date is held after a quote goes out, e.g. 7.",
      validation: (r) => r.min(0).max(365).integer(),
    }),
    defineField({
      name: "turnaroundDays",
      title: "Turnaround (days)",
      type: "number",
      description:
        "Days from the shoot to the gallery, or to the full film on Wedding Films, e.g. 28.",
      validation: (r) => r.min(0).max(365).integer(),
    }),
    defineField({
      name: "hidden",
      type: "boolean",
      initialValue: false,
      description:
        "Turn this on to take the service off the site: the menu, every list and its own page. Nothing is deleted, and turning it off brings it back.",
    }),
    defineField({
      name: "order",
      type: "number",
      description:
        "Sort order within its umbrella (lower shows first). Defaults to the array position from src/lib/services-data.ts when seeded.",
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
    },
    prepare({ title, subtitle, hidden }) {
      return {
        title: hidden ? `${title} (hidden)` : title,
        subtitle,
      };
    },
  },
});
