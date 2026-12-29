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
//   - `intro`, `comboNote` and `pricingNote` take a link typed as
//     [words](/services/weddings), which src/lib/inline.tsx draws. Not
//     promoted to Portable Text here because the existing content is 99%
//     plain paragraphs and Portable Text is the wrong shape for that.
//   - `guides` took the place of `comboNote`, whose links were typed into
//     its sentences. The old note shows only while `guides` is empty.
//   - `hidden` mirrors the TS flag — hides the category from nav,
//     listings, sitemap, and static-param generation without deleting.

import { defineField, defineType } from "sanity";
import { packageId } from "../../src/lib/service-guides";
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
      description: "The price in words or an amount, e.g. '$3,600' or 'Starting at $1,200'.",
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
        "A heading over some of the packages, e.g. 'Solo' and 'Group' for graduation, or 'Hybrid Photo + Video' and 'Solo' for wedding films. Leave blank for most services.",
    }),
    defineField({
      name: "inclusions",
      type: "array",
      of: [{ type: "string" }],
      validation: (r) => r.required().min(1),
    }),
    defineField({
      name: "crewSize",
      title: "Who films",
      type: "string",
      description:
        "On a wedding film package, who comes to film, e.g. 'Julian + 1 partner videographer'. It shows under the price. Leave blank on photo packages.",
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

// A question over the packages and where it sends a visitor. The site reads the
// link's words from the page or the package picked here, and leaves out a row
// that leads nowhere (src/lib/service-guides.ts), which the hub names.
type GuideRow = { service?: unknown; package?: string } | undefined;
type WithPackages = { packages?: { name?: string }[] } | undefined;

export const guide = defineType({
  name: "guide",
  title: "Question",
  type: "object",
  fields: [
    defineField({
      name: "question",
      type: "string",
      description: "E.g. 'Renewing your vows?'",
      validation: (r) => r.required(),
    }),
    defineField({
      name: "line",
      title: "Answer",
      type: "text",
      rows: 2,
      description: "A sentence or two under it. No link here: the one below comes after it by itself.",
      validation: (r) => r.required(),
    }),
    defineField({
      name: "service",
      title: "Goes to this service",
      type: "reference",
      to: [{ type: "serviceCategory" }],
      // So a service another one leads to can still be unpublished or deleted.
      weak: true,
      description:
        "The link says that service's name. While the service is hidden, this question is left off the page, and it comes back with it.",
    }),
    defineField({
      name: "package",
      title: "Or to this package, on the same page",
      type: "string",
      description: "The package's name as it's written below, e.g. 'Vow Renewal & Anniversary'.",
      validation: (r) =>
        r
          .custom((name, { document }) => {
            if (!name?.trim()) return true;
            // As the page looks for it.
            const names = ((document as WithPackages)?.packages ?? []).map((p) => packageId(p.name ?? ""));
            return names.includes(packageId(name)) || "No package here has this name, so the question is left off the page.";
          })
          .warning(),
    }),
  ],
  validation: (r) =>
    r.custom((row) => {
      const { service, package: name } = (row as GuideRow) ?? {};
      if (!service && !name?.trim()) return "Pick where it goes: a service, or a package on this page.";
      return service && name?.trim() ? "Pick one: a service or a package." : true;
    }),
  preview: {
    select: { title: "question", service: "service.title", name: "package" },
    prepare: ({ title, service, name }) => ({ title, subtitle: service ?? name }),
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
      "Plain text, in two or three sentences. A link or bold doesn't work here.",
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
        "The end of the page's address, after /services/. Don't change it: every link to the page would break, and the site knows the service's gallery, questionnaire and projects by it.",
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
      description: "The group it's listed under, in the menu and on the Services page.",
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
        "A few paragraphs over the packages, one to an item. On a computer two or more stand in two columns, down the first and then the second. On Wedding Films they stand beside the film.",
    }),
    defineField({
      name: "guides",
      title: "Planning something more?",
      type: "array",
      of: [{ type: "guide" }],
      description:
        "Questions over the packages that send people to the right page, each with one link. In the order here.",
    }),
    defineField({
      name: "comboNote",
      title: "Old guiding note",
      type: "text",
      rows: 3,
      description:
        "Shown only while the list above is empty, so clear it if you empty that list on purpose. A link is typed as [words](/services/weddings).",
    }),
    defineField({
      name: "packagesNote",
      title: "Note beside Packages",
      type: "text",
      rows: 2,
      description:
        "What every package comes with, in a sentence or two beside the Packages heading. On a page with groups it stands by the first one. No links here. Leave blank for none.",
    }),
    defineField({
      name: "heroImage",
      type: "string",
      hidden: true,
      description:
        "The site doesn't use this one. The Hero photo below took its place.",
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
        "A small line under the prices, usually about travel or a custom quote. A link is typed as [words](/services/weddings).",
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
