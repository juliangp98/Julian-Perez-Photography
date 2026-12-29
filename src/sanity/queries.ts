// GROQ queries for journal content. Two things worth noting:
//
// 1. LQIP + dimensions are projected INLINE via `asset->{ url, metadata { lqip, dimensions } }`
//    so the callsite gets everything it needs to render a blur placeholder
//    and set explicit width/height on <Image>. Without this, Next.js
//    would request intrinsic sizes client-side (layout shift) and there
//    would be no base64 available for `blurDataURL`.
//
// 2. Every query goes through `read`, which keeps Studio's answer under its
//    kind's tag and says when Studio couldn't be read. The webhook at
//    /api/sanity-webhook marks the tag on publish, so a Studio edit shows up
//    within seconds. The time window (CONTENT_REVALIDATE_SECONDS) is only a
//    safety net for a missed notice.
//
// Every list of posts goes through PUBLISHED_POST, which keeps out one with
// no date or dated ahead. A post's own address reads it by its date
// (getPostBySlug), so it has no page until the moment it's dated.

import { ANSWER_WITHIN_MS, sanityClient, isSanityConfigured } from "./client";
import type { JournalPost, JournalPostCard, SanityImageAsset } from "./types";
import type { StudioFilm } from "@/lib/film-view";
import { settleOrThrow } from "@/lib/settle-within";
import { studioRead } from "@/lib/studio-read";
import type { StudioKind } from "@/lib/studio-unread";
import type {
  AboutPage,
  PortfolioCategory,
  ServiceCategory,
  SiteSettings,
  Umbrella,
} from "@/lib/types";

// Portfolio docs in Sanity carry metadata plus an OPTIONAL Studio-uploaded
// `gallery[]` and `cover`, returned here as raw assets. The resolver in
// src/lib/content.ts makes `images[]` and `coverPhoto` of them: the Sanity
// gallery's photos, else the ones in the Lightroom-generated
// src/lib/portfolio-manifest.ts, else none. Films come as Studio stores them,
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

// The shortest an answer is kept that a post's time will change, in seconds.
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

// One read of Studio, kept by Next under the kind's own tag, which the webhook
// marks for a refresh on publish, and under any `tags` beside it. A read that fails, or has
// no answer in time, is StudioUnread (src/lib/studio-read.ts). The time is kept
// here as well as by the client, since Next drops the client's signal to stop
// while it refreshes an answer. With no project set there's nothing to read,
// so each caller asks isSanityConfigured first.
function read<T>(
  kind: StudioKind,
  query: string,
  params: Record<string, string> = {},
  { tags = [], revalidate = CONTENT_REVALIDATE_SECONDS }: { tags?: string[]; revalidate?: number } = {},
): Promise<T> {
  return studioRead(kind, () =>
    settleOrThrow(
      sanityClient.fetch<T>(query, params, { next: { revalidate, tags: [...tags, kind] } }),
      ANSWER_WITHIN_MS,
    ),
  );
}

// How long a list of the posts may be kept: until the next one dated ahead is
// out, never under a minute or over the usual hour. Which one is next is itself
// kept for that hour, so for what's left of it once its time has come, the list
// is read again each minute, and has the post.
async function untilNextPost(): Promise<number> {
  const next = await read<string | null>(
    "journalPost",
    `*[${DATED_POST} && publishedAt >= now()] | order(publishedAt asc)[0].publishedAt`,
  );
  if (!next) return CONTENT_REVALIDATE_SECONDS;
  const wait = Math.ceil((Date.parse(next) - Date.now()) / 1000);
  return Math.min(CONTENT_REVALIDATE_SECONDS, Math.max(NOT_YET_REVALIDATE_SECONDS, wait));
}

// Every post that's out, for the journal's own page. A page is kept as long as
// its shortest read, so with a post waiting this one is made again at its time,
// and the footer's link never leads to a journal that says it has none.
export async function getAllPosts(): Promise<JournalPostCard[]> {
  if (!isSanityConfigured()) return [];
  return read<JournalPostCard[]>(
    "journalPost",
    `*[${PUBLISHED_POST}]
      | order(publishedAt desc) { ${POST_CARD_FIELDS} }`,
    {},
    { revalidate: await untilNextPost() },
  );
}

// The post at an address, or null when there's none or its time hasn't come.
// Anyone can ask for any address, so it's looked for first among the ones there
// are, a single answer kept for them all: one that was never a post's costs no
// read of its own.
// The read is kept for the usual hour, so the time is checked here, on each
// render, and never kept with it. A page is kept as long as its shortest read,
// so for a post dated ahead one small read with a short life has the "not
// found" page made again within a minute of the post's time, rather than an
// hour after someone looked. Two posts at one address: the earlier one.
export async function getPostBySlug(slug: string): Promise<JournalPost | null> {
  if (!isSanityConfigured()) return null;
  const addresses = await read<string[]>("journalPost", `*[${DATED_POST}].slug.current`);
  if (!addresses.includes(slug)) return null;
  const tags = [`journalPost:${slug}`];
  const post = await read<JournalPost | null>(
    "journalPost",
    `*[${DATED_POST} && slug.current == $slug] | order(publishedAt asc)[0] { ${POST_FULL_FIELDS} }`,
    { slug },
    { tags },
  );
  if (!post || Date.parse(post.publishedAt) < Date.now()) return post;
  await read<number>(
    "journalPost",
    `count(*[${PUBLISHED_POST} && slug.current == $slug])`,
    { slug },
    { tags, revalidate: NOT_YET_REVALIDATE_SECONDS },
  );
  return null;
}

// Each published post's slug and date: `generateStaticParams` for
// /journal/[slug] takes the slugs, the sitemap both, and every page's footer
// whether there are any.
export async function getPostSlugs(): Promise<{ slug: string; publishedAt: string }[]> {
  if (!isSanityConfigured()) return [];
  return read<{ slug: string; publishedAt: string }[]>(
    "journalPost",
    `*[${PUBLISHED_POST}] { "slug": slug.current, publishedAt }`,
  );
}

// Asks Studio, past everything kept, about a document that was just published:
// when a post is dated (null for no such post, or another kind), and that
// Studio answers at all, which is StudioUnread when it doesn't.
export async function readForPublish(kind: StudioKind, slug = ""): Promise<number | null> {
  if (!isSanityConfigured()) return null;
  const date = await read<string | null>(
    kind,
    `*[_type == $kind && slug.current == $slug] | order(publishedAt asc)[0].publishedAt`,
    { kind, slug },
    { revalidate: 0 },
  );
  return date ? Date.parse(date) : null;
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
// object per-key, so missing fields collapse to the hard-coded defaults, all
// but `social`: a link that isn't here is one taken off the site.
// `bundles` comes back whole, as Studio saves it (`BundleSettings` in
// src/lib/bundles.ts), so the bundles aren't listed a second time here.
const SITE_SETTINGS_FIELDS = `
  siteName,
  tagline,
  contactEmail,
  coverageArea,
  bookingStatus,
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
  return read<SiteSettingsRemote | null>(
    "siteSettings",
    `*[_type == "siteSettings" && _id == $id][0] { ${SITE_SETTINGS_FIELDS} }`,
    { id: SITE_SETTINGS_ID },
  );
}

// Used by the home page to surface a single editor-flagged post in a
// featured slot between the session names and the reviews. Returns
// the MOST RECENTLY published post that has `featured == true` — if
// Julian flags several (e.g. he forgot to un-feature the last one),
// the newest wins rather than requiring him to hunt down old flags.
// The section is silently hidden when this returns null, so an empty
// `featured` set is a valid steady state.
//
// Same `JournalPostCard` shape as the journal index so the rendering
// component can share the LQIP / dims / tags plumbing — no new type
// needed. Tagged `journalPost`, so the webhook refreshes it with the rest
// of the journal.
export async function getFeaturedPostFromSanity(): Promise<JournalPostCard | null> {
  if (!isSanityConfigured()) return null;
  return read<JournalPostCard | null>(
    "journalPost",
    `*[${PUBLISHED_POST} && featured == true]
      | order(publishedAt desc)[0] { ${POST_CARD_FIELDS} }`,
  );
}

// Used by /journal/[slug] to show "more stories" after the post body.
// Simple "3 most recent other posts" — richer relatedness deferred.
export async function getRelatedPosts(
  currentSlug: string,
): Promise<JournalPostCard[]> {
  if (!isSanityConfigured()) return [];
  return read<JournalPostCard[]>(
    "journalPost",
    `*[${PUBLISHED_POST} && slug.current != $currentSlug]
      | order(publishedAt desc)[0...3] { ${POST_CARD_FIELDS} }`,
    { currentSlug },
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
  guides[] { question, line, "service": select(defined(service) => coalesce(service->slug.current, "")), package },
  comboNote,
  packagesNote,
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

export async function getServicesFromSanity(): Promise<ServiceCategoryRemote[] | null> {
  if (!isSanityConfigured()) return null;
  return read<ServiceCategoryRemote[]>(
    "serviceCategory",
    `*[_type == "serviceCategory"] | order(order asc) { ${SERVICE_FIELDS} }`,
  );
}

// A service or a gallery as a list names it, for the menu and the forms, which
// need none of the rest. Hidden ones come too: what reads this leaves them out,
// so a list that's all hidden is told from an empty one.
export type ListedRemote = {
  slug: string;
  title: string;
  umbrella: Umbrella;
  hidden?: boolean | null;
};

const LISTED_FIELDS = `"slug": slug.current, title, "umbrella": umbrella->id, hidden`;

export async function getServiceNamesFromSanity(): Promise<ListedRemote[] | null> {
  if (!isSanityConfigured()) return null;
  return read<ListedRemote[]>(
    "serviceCategory",
    `*[_type == "serviceCategory"] | order(order asc) { ${LISTED_FIELDS} }`,
  );
}

export async function getUmbrellasFromSanity(): Promise<UmbrellaDoc[] | null> {
  if (!isSanityConfigured()) return null;
  return read<UmbrellaDoc[]>(
    "categoryUmbrella",
    `*[_type == "categoryUmbrella"] | order(order asc) {
      id,
      title,
      tagline
    }`,
  );
}

// ---------------------------------------------------------------------------
// Portfolio categories
//
// Parallels the services projection above, with two differences:
//   1. `gallery[]` holds the photos uploaded in Studio. A portfolio with none
//      takes the Lightroom-generated portfolio-manifest.ts at runtime.
//   2. `coverImage` is a plain string path from before covers were uploaded;
//      `cover` is the hand-picked one.
//
// src/lib/content.ts resolves these into `images` and `coverPhoto` before
// exposing a full `PortfolioCategory`. All-or-nothing fallback policy matches
// services: if Sanity returns any docs, trust the list wholesale.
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
  // Optional hand-picked cover, for cards and the page itself; resolver
  // falls back to gallery[0] when unset.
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

export async function getPortfoliosFromSanity(): Promise<PortfolioMetadata[] | null> {
  if (!isSanityConfigured()) return null;
  return read<PortfolioMetadata[]>(
    "portfolioCategory",
    `*[_type == "portfolioCategory"] | order(order asc) { ${PORTFOLIO_FIELDS} }`,
  );
}

export async function getPortfolioNamesFromSanity(): Promise<ListedRemote[] | null> {
  if (!isSanityConfigured()) return null;
  return read<ListedRemote[]>(
    "portfolioCategory",
    `*[_type == "portfolioCategory"] | order(order asc) { ${LISTED_FIELDS} }`,
  );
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
  headshotImage { ${IMAGE_FIELDS} }
`;

// Remote shape: the About doc's editable fields plus the raw Studio-uploaded
// portrait, which `getAboutPage()` (content.ts) resolves into the render-ready
// `headshotPhoto` on `AboutPage`.
export type AboutPageRemote = Partial<AboutPage> & {
  headshotImage?: SanityImageAsset;
};

export async function getAboutPageFromSanity(): Promise<AboutPageRemote | null> {
  if (!isSanityConfigured()) return null;
  return read<AboutPageRemote | null>(
    "aboutPage",
    `*[_type == "aboutPage" && _id == $id][0] { ${ABOUT_PAGE_FIELDS} }`,
    { id: ABOUT_PAGE_ID },
  );
}
