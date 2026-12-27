// The code's own content as Studio documents: what the seed script uploads
// (scripts/seed-sanity.ts), and what the tests' stand-in for Studio starts from
// (tests/e2e/public/support/studio.ts).
//
//   - 1 × siteSettings      → _id "siteSettings"
//   - 1 × aboutPage         → _id "aboutPage"
//   - 4 × categoryUmbrella  → _id "umbrella-<id>"     (from UMBRELLAS)
//   - N × serviceCategory   → _id "service-<slug>"    (from services)
//   - N × portfolioCategory → _id "portfolio-<slug>"  (from portfoliosFallback)
//
// Imports come from the pure-data modules (`site-settings-data`,
// `services-data`, `types`) rather than `@/lib/content` so tsx doesn't try to
// resolve React, Next, or the Sanity runtime client just to read the fallback
// objects. Keep those modules import-free.

import { siteSettingsFallback } from "../src/lib/site-settings-data";
import { services } from "../src/lib/services-data";
import { portfoliosFallback } from "../src/lib/portfolios-data";
import { aboutPageFallback } from "../src/lib/about-data";
import { UMBRELLAS } from "../src/lib/types";

export type StudioDoc = { _id: string; _type: string } & Record<string, unknown>;

// Remove keys whose value is `undefined`. Sanity treats explicit `undefined`
// inconsistently depending on the field type, and an optional TS field should
// never land in the dataset as a literal null: better to just omit it so the
// field is "not set."
function omitUndefined<T extends Record<string, unknown>>(obj: T): T {
  return Object.fromEntries(
    Object.entries(obj).filter(([, v]) => v !== undefined),
  ) as T;
}

function siteSettingsDocument(): StudioDoc {
  // Testimonials are an array of objects — Sanity requires a `_key` on
  // each. Index-based keys are fine because `createOrReplace` replaces
  // the whole array every run; there's no incremental diff to preserve.
  // Studio field names can't carry a hyphen, so the Apple Pay line is stored as
  // `applePay` (the site-settings query maps it back to the "apple-pay" method).
  const { "apple-pay": applePay, ...paymentLines } =
    siteSettingsFallback.paymentInstructions;
  return {
    _id: "siteSettings",
    _type: "siteSettings",
    ...siteSettingsFallback,
    paymentInstructions: { ...paymentLines, applePay },
    testimonials: siteSettingsFallback.testimonials.map((t, i) => ({
      _key: `testimonial-${i}`,
      ...t,
    })),
  };
}

function aboutPageDocument(): StudioDoc {
  // Singleton at _id "aboutPage" (matches SINGLETON_IDS in
  // sanity.config.ts). `bio` is a plain string[] — no objects inside,
  // so no `_key` decoration needed. Headshot is optional; strip it if
  // undefined so Sanity doesn't persist a literal null.
  return omitUndefined({
    _id: "aboutPage",
    _type: "aboutPage",
    heading: aboutPageFallback.heading,
    bio: aboutPageFallback.bio,
    headshot: aboutPageFallback.headshot,
  });
}

function umbrellaDocuments(): StudioDoc[] {
  // UMBRELLAS array order IS the display order — encode it as the `order`
  // field so the Studio rail can sort by it, and editors can drag-sort
  // without renaming ids.
  return UMBRELLAS.map((u, i) => ({
    _id: `umbrella-${u.id}`,
    _type: "categoryUmbrella",
    id: u.id,
    title: u.title,
    tagline: u.tagline,
    order: i,
  }));
}

function serviceDocuments(): StudioDoc[] {
  return services.map((s, i) =>
    omitUndefined({
      _id: `service-${s.slug}`,
      _type: "serviceCategory",
      // Sanity's `slug` field type wraps the string in an object.
      slug: { _type: "slug", current: s.slug },
      title: s.title,
      // Reference to the seeded umbrella doc at `umbrella-<id>`.
      umbrella: {
        _type: "reference",
        _ref: `umbrella-${s.umbrella}`,
      },
      tagline: s.tagline,
      description: s.description,
      // Primitives in an array (strings) don't need explicit _keys — the
      // Sanity client handles that. Objects do (packages, addOns, faqs).
      intro: s.intro,
      guides: s.guides?.map((g, idx) =>
        omitUndefined({
          _key: `guide-${idx}`,
          _type: "guide",
          question: g.question,
          line: g.line,
          // Weak, as the schema has it: services lead to each other, so some
          // are uploaded before the one they name.
          service: g.service ? { _type: "reference", _ref: `service-${g.service}`, _weak: true } : undefined,
          package: g.package ?? undefined,
        }),
      ),
      packagesNote: s.packagesNote,
      heroImage: s.heroImage,
      packages: s.packages.map((p, idx) =>
        omitUndefined({
          _key: `pkg-${idx}`,
          _type: "pkg",
          name: p.name,
          tagline: p.tagline,
          price: p.price,
          priceNote: p.priceNote,
          duration: p.duration,
          featured: p.featured,
          group: p.group,
          inclusions: p.inclusions,
          // Optional video-specific fields. Wedding-video tiers populate
          // them; photo packages leave them undefined and `omitUndefined`
          // strips them before upsert so the dataset stays clean.
          crewSize: p.crewSize,
          honestyNote: p.honestyNote,
        }),
      ),
      addOns: s.addOns?.map((a, idx) =>
        omitUndefined({
          _key: `addon-${idx}`,
          _type: "addOn",
          name: a.name,
          price: a.price,
          description: a.description,
        }),
      ),
      pricingNote: s.pricingNote,
      faqs: s.faqs?.map((f, idx) => ({
        _key: `faq-${idx}`,
        question: f.question,
        answer: f.answer,
      })),
      hidden: s.hidden,
      order: i,
    }),
  );
}

function portfolioDocuments(): StudioDoc[] {
  // Parallel to serviceDocuments: one doc per portfolio entry, stable
  // `_id` at "portfolio-<slug>", array position seeds the `order`
  // field. `images[]` is intentionally NOT seeded — the manifest
  // owns that shape (see src/lib/portfolios-data.ts header comment).
  // `videos[]` IS seeded when present — wedding-films starts empty
  // and is populated through Studio after seeding. Each video's
  // discriminated `source` is unpacked back into the flat
  // sourceKind+youtubeId/blobUrl/linkUrl fields the schema expects.
  return portfoliosFallback.map((p, i) =>
    omitUndefined({
      _id: `portfolio-${p.slug}`,
      _type: "portfolioCategory",
      slug: { _type: "slug", current: p.slug },
      title: p.title,
      umbrella: {
        _type: "reference",
        _ref: `umbrella-${p.umbrella}`,
      },
      description: p.description,
      coverImage: p.coverImage,
      videos: p.videos?.map((v, idx) =>
        omitUndefined({
          _key: `video-${idx}`,
          _type: "videoEntry",
          id: v.id,
          title: v.title,
          date: v.date,
          venue: v.venue,
          description: v.description,
          // Reverse the runtime discriminated union into the flat
          // editor-friendly Studio fields. filmSource (in
          // src/lib/film-view.ts) does the inverse on read.
          sourceKind: v.source?.kind,
          youtubeId:
            v.source?.kind === "youtube" ? v.source.videoId : undefined,
          blobUrl: v.source?.kind === "blob" ? v.source.url : undefined,
          linkUrl: v.source?.kind === "link" ? v.source.url : undefined,
          thumbnail: v.thumbnail,
          durationSeconds: v.durationSeconds,
          featured: v.featured,
          hidden: v.hidden,
          order: v.order,
        }),
      ),
      serviceSlug: p.serviceSlug,
      hidden: p.hidden,
      order: i,
    }),
  );
}

// Every document, each one after the ones it can't be stored without.
export function studioDocuments(): StudioDoc[] {
  return [
    siteSettingsDocument(),
    aboutPageDocument(),
    ...umbrellaDocuments(),
    ...serviceDocuments(),
    ...portfolioDocuments(),
  ];
}
