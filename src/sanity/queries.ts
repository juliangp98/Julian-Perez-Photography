// GROQ queries for journal content. Two things worth noting:
//
// 1. LQIP + dimensions are projected INLINE via `asset->{ url, metadata { lqip, dimensions } }`
//    so the callsite gets everything it needs to render a blur placeholder
//    and set explicit width/height on <Image>. Without this, Next.js
//    would request intrinsic sizes client-side (layout shift) and there
//    would be no base64 available for `blurDataURL`.
//
// 2. Every query passes `next: { revalidate: CONTENT_REVALIDATE_SECONDS,
//    tags: [...] }` to Next's fetch. The Sanity webhook at
//    /api/sanity-webhook calls `revalidateTag("journalPost")` on publish,
//    so that tag invalidation is the primary path and a Studio edit shows
//    up within seconds. The time window is a long safety net for a missed
//    webhook rather than the freshness mechanism — see the constant below.
//
// Every list of posts goes through PUBLISHED_POST, which keeps out one with
// no date or dated ahead. A post's own address reads it by its date
// (getPostBySlug), so it has no page until the moment it's dated.

import { sanityClient, isSanityConfigured } from "./client";
import type { JournalPost, JournalPostCard, SanityImageAsset } from "./types";
import type { StudioFilm } from "@/lib/film-view";
import type {
  AboutPage,
  PortfolioCategory,
  ServiceCategory,
  SiteSettings,
  Umbrella,
} from "@/lib/types";

// Portfolio docs in Sanity carry metadata plus an OPTIONAL Studio-uploaded
// `gallery[]`. The runtime `images[]` (and resolved coverImage) are produced
// by the resolver in src/lib/content.ts, which prefers the Sanity gallery,
// then the Lightroom-generated src/lib/portfolio-manifest.ts, then a
// placeholder. So GROQ returns the metadata + the raw Sanity gallery; it
// never returns the resolved `images[]`. Films come as Studio stores them,
// each with its plain source fields and its raw poster; the resolver builds
// their `source` and picture. `videos` is null for a photo portfolio.
export type PortfolioMetadata = Omit<
  PortfolioCategory,
  "images" | "coverPhoto" | "videos"
> & {
  gallery?: SanityImageAsset[];
  cover?: SanityImageAsset;
  videos?: (StudioFilm & { poster?: SanityImageAsset | null })[] | null;
};

// Time-based revalidation window for all content fetches below. The Sanity
// webhook at /api/sanity-webhook is the PRIMARY freshness path — it calls
// `revalidateTag(...)` on publish, so a Studio edit propagates within
// seconds regardless of this value. This window is only the safety net for
// a missed webhook delivery, so it's set generously: content here (journal,
// services, portfolios, about, site settings) changes on a cadence of days,
// not minutes, and a long window keeps ISR cache writes from accumulating
// for pages that haven't actually changed.
const CONTENT_REVALIDATE_SECONDS = 3600;

// Shared image projection: dereference the asset for its CDN url + LQIP +
// dimensions and carry alt/hotspot/crop — everything `toSiteImage` (content.ts)
// needs to build a render-ready image. Reused by every Studio-uploadable
// surface (home hero, about, portfolio gallery/cover, service hero).
const IMAGE_FIELDS = `asset->{ url, metadata { lqip, dimensions } }, "alt": alt, hotspot, crop`;

// A journal post with a date, come or not.
const DATED_POST = `_type == "journalPost" && defined(publishedAt)`;

// A journal post whose date and time have come.
const PUBLISHED_POST = `${DATED_POST} && publishedAt < now()`;

// How long the answer that a post isn't out yet is kept, in seconds.
const NOT_YET_REVALIDATE_SECONDS = 60;

const POST_CARD_FIELDS = `
  _id,
  title,
  "slug": slug.current,
  publishedAt,
  excerpt,
  tags,
  featured,
  coverImage {
    asset->{ url, metadata { lqip, dimensions } },
    "alt": alt,
    hotspot,
    crop
  }
`;

const POST_FULL_FIELDS = `
  ${POST_CARD_FIELDS},
  body[] {
    ...,
    _type == "image" => {
      asset->{ url, metadata { lqip, dimensions } },
      "alt": alt,
      hotspot,
      crop
    }
  }
`;

// Guard every fetch — fresh clones without env should render the
// "coming soon" placeholder, not crash the route.
function guard<T>(fallback: T): Promise<T> {
  return Promise.resolve(fallback);
}

export async function getAllPosts(): Promise<JournalPostCard[]> {
  if (!isSanityConfigured()) return guard<JournalPostCard[]>([]);
  return sanityClient.fetch<JournalPostCard[]>(
    `*[${PUBLISHED_POST}]
      | order(publishedAt desc) { ${POST_CARD_FIELDS} }`,
    {},
    { next: { revalidate: CONTENT_REVALIDATE_SECONDS, tags: ["journalPost"] } },
  );
}

// The post at an address, or null when there's none or its time hasn't come.
// The read is kept for the usual hour, so the time is checked here, on each
// render, and never kept with it. A page is kept as long as its shortest read,
// so for a post dated ahead one small read with a short life has the "not
// found" page made again within a minute of the post's time, rather than an
// hour after someone looked. Two posts at one address: the earlier one.
export async function getPostBySlug(slug: string): Promise<JournalPost | null> {
  if (!isSanityConfigured()) return guard<JournalPost | null>(null);
  const tags = [`journalPost:${slug}`, "journalPost"];
  const post = await sanityClient.fetch<JournalPost | null>(
    `*[${DATED_POST} && slug.current == $slug] | order(publishedAt asc)[0] { ${POST_FULL_FIELDS} }`,
    { slug },
    { next: { revalidate: CONTENT_REVALIDATE_SECONDS, tags } },
  );
  if (!post || Date.parse(post.publishedAt) < Date.now()) return post;
  await sanityClient.fetch<number>(
    `count(*[${PUBLISHED_POST} && slug.current == $slug])`,
    { slug },
    { next: { revalidate: NOT_YET_REVALIDATE_SECONDS, tags } },
  );
  return null;
}

// Each published post's slug and date: `generateStaticParams` for
// /journal/[slug] takes the slugs, and the sitemap both. On a fresh clone
// this returns [] so the build doesn't try to prerender anything — the
// route still exists and renders on demand once Julian publishes.
export async function getPostSlugs(): Promise<{ slug: string; publishedAt: string }[]> {
  if (!isSanityConfigured()) return [];
  try {
    return await sanityClient.fetch<{ slug: string; publishedAt: string }[]>(
      `*[${PUBLISHED_POST}] { "slug": slug.current, publishedAt }`,
      {},
      {
        next: { revalidate: CONTENT_REVALIDATE_SECONDS, tags: ["journalPost"] },
      },
    );
  } catch {
    // Network hiccup at build time shouldn't break the whole build — the
    // pages will render on demand in that case.
    return [];
  }
}

// ---------------------------------------------------------------------------
// Site settings
//
// Singleton document: there should only ever be one `siteSettings` doc in
// the dataset, pinned to id `siteSettings` by the Studio config + seed
// script. Reading uses the same `CONTENT_REVALIDATE_SECONDS` window as the
// journal; the webhook at /api/sanity-webhook invalidates on publish, so
// edits surface within seconds rather than waiting out the window.
// ---------------------------------------------------------------------------

const SITE_SETTINGS_ID = "siteSettings";

// GROQ projection kept flat so the returned shape matches the
// `SiteSettings` TS type in src/lib/types.ts 1:1. If the two ever drift
// the consumer code at `getSiteSettings()` (src/lib/content.ts) will
// catch it via `mergeWithFallback` — remote fields overlay the fallback
// object per-key, so missing fields collapse to the hard-coded defaults.
// `bundles` comes back whole, as Studio saves it (`BundleSettings` in
// src/lib/bundles.ts), so the bundles aren't listed a second time here.
const SITE_SETTINGS_FIELDS = `
  siteName,
  tagline,
  contactEmail,
  coverageArea,
  bookingStatus,
  bookingUrl,
  calls {
    discoveryCall       { label, url },
    planningCall        { label, url },
    weddingTimelineCall { label, url },
    venueWalkthrough    { label, url }
  },
  clientGalleryUrl,
  paymentPreferences,
  paymentInstructions { square, cash, zelle, venmo, "apple-pay": applePay },
  bundles,
  social    { instagram, facebook, youtube },
  analytics { ga4Id },
  googleProfileUrl,
  testimonials[] { author, rating, relativeTime, text, source },
  heroImage { ${IMAGE_FIELDS} },
  shareImage { ${IMAGE_FIELDS} }
`;

// Remote shape: everything on `SiteSettings` except the resolved `heroImage`
// and `shareImage`, which arrive as raw Sanity assets and are turned into
// `SiteImage`s by `getSiteSettings()` in content.ts.
export type SiteSettingsRemote = Omit<
  Partial<SiteSettings>,
  "heroImage" | "shareImage"
> & {
  heroImage?: SanityImageAsset;
  shareImage?: SanityImageAsset;
};

export async function getSiteSettings(): Promise<SiteSettingsRemote | null> {
  if (!isSanityConfigured()) return null;
  return sanityClient.fetch<SiteSettingsRemote | null>(
    `*[_type == "siteSettings" && _id == $id][0] { ${SITE_SETTINGS_FIELDS} }`,
    { id: SITE_SETTINGS_ID },
    {
      next: { revalidate: CONTENT_REVALIDATE_SECONDS, tags: ["siteSettings"] },
    },
  );
}

// Used by the home page to surface a single editor-flagged post in a
// featured slot between the portfolio teaser and testimonials. Returns
// the MOST RECENTLY published post that has `featured == true` — if
// Julian flags several (e.g. he forgot to un-feature the last one),
// the newest wins rather than requiring him to hunt down old flags.
// The section is silently hidden when this returns null, so an empty
// `featured` set is a valid steady state.
//
// Same `JournalPostCard` shape as the journal index so the rendering
// component can share the LQIP / dims / tags plumbing — no new type
// needed. Tagged `journalPost` so the webhook's existing
// `revalidateTag("journalPost")` + `revalidatePath("/")` combo covers it
// without any new wiring.
export async function getFeaturedPostFromSanity(): Promise<JournalPostCard | null> {
  if (!isSanityConfigured()) return null;
  try {
    return await sanityClient.fetch<JournalPostCard | null>(
      `*[${PUBLISHED_POST} && featured == true]
        | order(publishedAt desc)[0] { ${POST_CARD_FIELDS} }`,
      {},
      {
        next: { revalidate: CONTENT_REVALIDATE_SECONDS, tags: ["journalPost"] },
      },
    );
  } catch {
    return null;
  }
}

// Used by /journal/[slug] to show "more stories" after the post body.
// Simple "3 most recent other posts" — richer relatedness deferred.
export async function getRelatedPosts(
  currentSlug: string,
): Promise<JournalPostCard[]> {
  if (!isSanityConfigured()) return [];
  return sanityClient.fetch<JournalPostCard[]>(
    `*[${PUBLISHED_POST} && slug.current != $currentSlug]
      | order(publishedAt desc)[0...3] { ${POST_CARD_FIELDS} }`,
    { currentSlug },
    { next: { revalidate: CONTENT_REVALIDATE_SECONDS, tags: ["journalPost"] } },
  );
}

// ---------------------------------------------------------------------------
// Service categories + umbrellas
//
// Projection strategy:
//   - `slug` is unwrapped from the Sanity `{_type, current}` shape so the
//     returned object matches the `ServiceCategory` TS type 1:1 — consumers
//     read `s.slug`, not `s.slug.current`.
//   - `umbrella` is flattened from the reference doc down to its `id`
//     string (e.g. "weddings-couples"). The code keys off that id, not
//     the title — renaming an umbrella title in Studio is cosmetic;
//     changing the id requires a deploy because it lives in the
//     `Umbrella` union in src/lib/types.ts.
//   - Array objects (`packages`, `addOns`, `faqs`) are projected
//     field-by-field so Sanity's `_key`/`_type` system fields don't leak
//     through into the runtime type. The shape mirrors the `Package`,
//     `AddOn`, and `FAQ` types.
//
// Consumers in `src/lib/content.ts` merge the remote list into the
// hard-coded `services` fallback (all-or-nothing: if remote has any
// docs, use them; otherwise fall back entirely). The
// `CONTENT_REVALIDATE_SECONDS` window + `serviceCategory` tag keep Studio
// edits flowing through; the webhook invalidates the tag on publish.
// ---------------------------------------------------------------------------

type UmbrellaDoc = { id: Umbrella; title: string; tagline: string };

// Remote shape: everything on `ServiceCategory` except the resolved
// `heroPhoto`, which arrives as a raw Sanity asset and is turned into a
// `SiteImage` by `normalizeRemoteServices()` in content.ts.
export type ServiceCategoryRemote = Omit<ServiceCategory, "heroPhoto"> & {
  heroPhoto?: SanityImageAsset;
};

const SERVICE_FIELDS = `
  "slug": slug.current,
  title,
  "umbrella": umbrella->id,
  tagline,
  description,
  intro,
  comboNote,
  heroImage,
  heroPhoto { ${IMAGE_FIELDS} },
  packages[] {
    name,
    tagline,
    price,
    priceNote,
    duration,
    featured,
    group,
    inclusions,
    crewSize,
    honestyNote
  },
  addOns[] {
    name,
    price,
    description
  },
  pricingNote,
  faqs[] { question, answer },
  hidden,
  order,
  sampleGalleryUrl,
  retainerPercent,
  holdDays,
  turnaroundDays
`;

export async function getServicesFromSanity(): Promise<
  ServiceCategoryRemote[] | null
> {
  if (!isSanityConfigured()) return null;
  try {
    const rows = await sanityClient.fetch<ServiceCategoryRemote[]>(
      `*[_type == "serviceCategory"] | order(order asc) { ${SERVICE_FIELDS} }`,
      {},
      {
        next: {
          revalidate: CONTENT_REVALIDATE_SECONDS,
          tags: ["serviceCategory"],
        },
      },
    );
    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
}

// Individual fetch kept separate from `getServicesFromSanity()` so the
// detail page doesn't pay to pull all 16 services just to render one.
// Same projection, per-slug cache tag so a publish on a single service
// only invalidates that page.
export async function getServiceBySlugFromSanity(
  slug: string,
): Promise<ServiceCategoryRemote | null> {
  if (!isSanityConfigured()) return null;
  try {
    return await sanityClient.fetch<ServiceCategoryRemote | null>(
      `*[_type == "serviceCategory" && slug.current == $slug][0] {
        ${SERVICE_FIELDS}
      }`,
      { slug },
      {
        next: {
          revalidate: CONTENT_REVALIDATE_SECONDS,
          tags: [`serviceCategory:${slug}`, "serviceCategory"],
        },
      },
    );
  } catch {
    return null;
  }
}

// Drives `generateStaticParams` for /services/[category]. Parallels
// `getPostSlugs()` above — a network hiccup at build time returns an
// empty array so the build stays green and pages render on demand.
export async function getServiceSlugsFromSanity(): Promise<string[] | null> {
  if (!isSanityConfigured()) return null;
  try {
    const rows = await sanityClient.fetch<string[]>(
      `*[_type == "serviceCategory" && hidden != true].slug.current`,
      {},
      {
        next: {
          revalidate: CONTENT_REVALIDATE_SECONDS,
          tags: ["serviceCategory"],
        },
      },
    );
    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
}

export async function getUmbrellasFromSanity(): Promise<UmbrellaDoc[] | null> {
  if (!isSanityConfigured()) return null;
  try {
    const rows = await sanityClient.fetch<UmbrellaDoc[]>(
      `*[_type == "categoryUmbrella"] | order(order asc) {
        id,
        title,
        tagline
      }`,
      {},
      {
        next: {
          revalidate: CONTENT_REVALIDATE_SECONDS,
          tags: ["categoryUmbrella"],
        },
      },
    );
    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Portfolio categories
//
// Parallels the services projection above, with two differences:
//   1. No `images[]` — the gallery comes from the Lightroom-generated
//      portfolio-manifest.ts at runtime. GROQ returns metadata only.
//   2. `coverImage` is a plain string path; the manifest overrides it
//      when an export exists for the slug.
//
// Consumers in src/lib/content.ts union the remote metadata with the
// manifest (coverImage + images[] spliced in) before exposing a full
// `PortfolioCategory`. All-or-nothing fallback policy matches services:
// if Sanity returns any docs, trust the list wholesale.
// ---------------------------------------------------------------------------

const PORTFOLIO_FIELDS = `
  "slug": slug.current,
  title,
  "umbrella": umbrella->id,
  description,
  coverImage,
  // Studio-uploaded gallery. Same asset projection as journal images so the
  // resolver gets the CDN url + LQIP + dimensions in one round-trip. Empty
  // for galleries still sourced from the Lightroom manifest.
  gallery[] {
    asset->{ url, metadata { lqip, dimensions } },
    "alt": alt,
    hotspot,
    crop
  },
  // Optional hand-picked cover for cards/teasers; resolver falls back to
  // gallery[0] when unset.
  cover { ${IMAGE_FIELDS} },
  // The plain source fields, handed over as they are: filmSource
  // (src/lib/film-view.ts) turns them into the discriminated VideoSource
  // the renderer expects, so an old entry with no sourceKind is read there.
  videos[] {
    id,
    title,
    date,
    venue,
    description,
    sourceKind,
    youtubeId,
    blobUrl,
    linkUrl,
    poster { ${IMAGE_FIELDS} },
    thumbnail,
    durationSeconds,
    featured,
    hidden,
    order
  },
  serviceSlug,
  hidden,
  order
`;

export async function getPortfoliosFromSanity(): Promise<
  PortfolioMetadata[] | null
> {
  if (!isSanityConfigured()) return null;
  try {
    const rows = await sanityClient.fetch<PortfolioMetadata[]>(
      `*[_type == "portfolioCategory"] | order(order asc) { ${PORTFOLIO_FIELDS} }`,
      {},
      {
        next: {
          revalidate: CONTENT_REVALIDATE_SECONDS,
          tags: ["portfolioCategory"],
        },
      },
    );
    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
}

// Individual fetch for the detail page — same pattern as
// getServiceBySlugFromSanity. Per-slug cache tag so a publish on a
// single portfolio only invalidates that page.
export async function getPortfolioBySlugFromSanity(
  slug: string,
): Promise<PortfolioMetadata | null> {
  if (!isSanityConfigured()) return null;
  try {
    return await sanityClient.fetch<PortfolioMetadata | null>(
      `*[_type == "portfolioCategory" && slug.current == $slug][0] {
        ${PORTFOLIO_FIELDS}
      }`,
      { slug },
      {
        next: {
          revalidate: CONTENT_REVALIDATE_SECONDS,
          tags: [`portfolioCategory:${slug}`, "portfolioCategory"],
        },
      },
    );
  } catch {
    return null;
  }
}

// Drives `generateStaticParams` for /portfolio/[category].
export async function getPortfolioSlugsFromSanity(): Promise<string[] | null> {
  if (!isSanityConfigured()) return null;
  try {
    const rows = await sanityClient.fetch<string[]>(
      `*[_type == "portfolioCategory" && hidden != true].slug.current`,
      {},
      {
        next: {
          revalidate: CONTENT_REVALIDATE_SECONDS,
          tags: ["portfolioCategory"],
        },
      },
    );
    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// About page
//
// Singleton document at `_id: "aboutPage"`. Same pattern as siteSettings —
// partial result merged per-field on top of `aboutPageFallback` in
// src/lib/content.ts so a half-edited doc (editor cleared the heading)
// still renders with the hard-coded default.
// ---------------------------------------------------------------------------

const ABOUT_PAGE_ID = "aboutPage";

const ABOUT_PAGE_FIELDS = `
  heading,
  bio,
  headshot,
  headshotImage { ${IMAGE_FIELDS} },
  gallery[] { ${IMAGE_FIELDS} }
`;

// Remote shape: the About doc's editable fields plus the raw Studio-uploaded
// headshot + gallery assets, which `getAboutPage()` (content.ts) resolves into
// the render-ready `headshotPhoto` / `photos` on `AboutPage`.
export type AboutPageRemote = Partial<AboutPage> & {
  headshotImage?: SanityImageAsset;
  gallery?: SanityImageAsset[];
};

export async function getAboutPageFromSanity(): Promise<AboutPageRemote | null> {
  if (!isSanityConfigured()) return null;
  return sanityClient.fetch<AboutPageRemote | null>(
    `*[_type == "aboutPage" && _id == $id][0] { ${ABOUT_PAGE_FIELDS} }`,
    { id: ABOUT_PAGE_ID },
    { next: { revalidate: CONTENT_REVALIDATE_SECONDS, tags: ["aboutPage"] } },
  );
}
