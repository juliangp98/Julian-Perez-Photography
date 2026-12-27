import type { BundleSettings } from "./bundles";
import type { PaymentMethod } from "./labels";

// Top-level umbrella categories that group related services in the nav and on
// the index pages. Order matters — this is the order they render in.
export type Umbrella =
  | "weddings-couples"
  | "family-life"
  | "portraits-pro"
  | "brand-events";

export const UMBRELLAS: { id: Umbrella; title: string; tagline: string }[] = [
  {
    id: "weddings-couples",
    title: "Weddings & Couples",
    tagline: "Your story, from the yes to the I do.",
  },
  {
    id: "family-life",
    title: "Family & Life Events",
    tagline: "The people, milestones, and gatherings that make your story.",
  },
  {
    id: "portraits-pro",
    title: "Personal & Pro Portraits",
    tagline: "Portraits that look like you on a really good day.",
  },
  {
    id: "brand-events",
    title: "Brand & Events",
    tagline: "Photography for businesses, properties, and live events.",
  },
];

export type ServiceSlug =
  | "weddings"
  | "wedding-films"
  | "engagements-couples"
  | "graduation"
  | "portraiture"
  | "modeling"
  | "newborn"
  | "family-portraits"
  | "family-celebrations"
  | "cultural-milestones"
  | "pet"
  | "maternity"
  | "corporate-headshots"
  | "corporate-community-events"
  | "concerts-performances"
  | "brand-commercial"
  | "real-estate";

// A service or a gallery as a list names it: its address and its title.
export type CatalogName = { slug: string; title: string };

// The services or the galleries under one umbrella, as the menu lists them.
export type MenuGroup = { id: string; title: string; items: CatalogName[] };

// Portfolio slugs are 1:1 with service slugs — every service has a
// parallel portfolio category at the same slug. If a future portfolio
// ever needs a slug that doesn't have a matching service, extend this
// type with `| "<slug>"` and set the corresponding portfolioCategory's
// `serviceSlug` field so the cross-link still resolves.
export type PortfolioSlug = ServiceSlug;

export type Package = {
  name: string;
  tagline?: string;
  price: string;
  priceNote?: string;
  // On a project's own copy of the service: the year this price is from, when
  // it isn't today's ("2026"). Set by pricesFor (price-history.ts).
  priceYear?: string;
  duration?: string;
  inclusions: string[];
  featured?: boolean;
  group?: string; // Optional sub-section label (e.g. "Solo" vs "Group" for graduation).
  // Who films, where that's part of the offer: the wedding film tiers
  // ("Julian + 1 partner videographer"), under the price. Photo packages leave
  // it unset.
  crewSize?: string;
  // A short disclosure paragraph rendered beneath the inclusions list,
  // visually distinct from the bullet list. Used to name a tradeoff that
  // the tier's price reflects (e.g. the gear-switch coverage gap on the
  // wedding-films Solo Hybrid tier). Optional everywhere; only populated
  // where transparency about a tradeoff is part of the offering.
  honestyNote?: string;
};

export type AddOn = {
  name: string;
  price: string;
  priceYear?: string; // As on Package.
  description?: string;
};

export type FAQ = { question: string; answer: string };

// A question on a service's page and where it sends a visitor: another service's
// page, or a package on the same one by its name (src/lib/service-guides.ts).
// Studio gives null for the one that isn't picked, and an empty name for a
// service that was picked and is gone.
export type Guide = {
  question: string;
  line: string;
  service?: string | null;
  package?: string | null;
};

export type ServiceCategory = {
  slug: ServiceSlug;
  umbrella: Umbrella;
  title: string;
  noun?: string; // Singular noun for project names ("Wedding", "Pet Session").
  tagline: string;
  description: string;
  intro?: string[]; // Longer-form philosophy paragraphs shown above the packages.
  guides?: Guide[] | null; // "Planning something more?", over the packages.
  // The older note in their place, shown only while a service has no guides. The
  // code's own services have none.
  comboNote?: string;
  heroImage?: string; // Deprecated legacy /public path — superseded by heroPhoto.
  // Resolved, render-ready hero photo uploaded in Studio (absent → card/detail
  // stay text-only). Populated by the service resolver in content.ts.
  heroPhoto?: SiteImage;
  packagesNote?: string; // Beside the packages' heading: what every one comes with.
  packages: Package[];
  addOns?: AddOn[];
  pricingNote?: string;
  faqs?: FAQ[]; // Rendered as FAQPage JSON-LD for Google rich results.
  hidden?: boolean; // If true, excluded from nav/listings/sitemap/static params.
  // Booking terms for this service, set in Studio. The service page doesn't
  // render them; the dataset they live in is public all the same. All optional.
  sampleGalleryUrl?: string; // A full gallery to send a prospect.
  retainerPercent?: number; // Share of the total that reserves the date.
  holdDays?: number; // How long a date is held after a quote.
  turnaroundDays?: number; // Days from the shoot to the gallery, or the full film.
};

// A resolved, render-ready image: a src (Sanity CDN or /public) plus the
// intrinsic dimensions and blur placeholder every `next/image` call site needs.
// Produced by `toSiteImage()` in src/lib/content.ts from a Sanity image asset
// (or from a /public path via the portfolio/about manifests). Shared across the
// home hero, about, portfolio, and service surfaces.
export type SiteImage = {
  src: string;
  alt: string;
  width: number;
  height: number;
  blurDataURL: string;
  // The Studio focus circle as an `object-position`, for the places that crop
  // the photo to a shape. Unset → centered.
  focus?: string;
  // The photo cut for a shared link's picture. Only a Studio photo has one.
  share?: string;
};

// Portfolio gallery images use the same shape.
export type PortfolioImage = SiteImage;

// Discriminated source for a single portfolio video. YouTube entries embed
// via iframe and can pull thumbnails automatically from i.ytimg.com; blob
// entries play through an HTML5 <video> tag against a public Vercel Blob URL;
// link entries open the film's page in a new tab. A blob or link entry has no
// picture of its own: it takes a poster uploaded in Studio, or a thumbnail in
// /public.
export type VideoSource =
  | { kind: "youtube"; videoId: string }
  | { kind: "blob"; url: string }
  | { kind: "link"; url: string };

export type VideoEntry = {
  id: string; // slug-safe identifier; used as the React key + URL anchor
  title: string;
  date?: string; // ISO date "YYYY-MM-DD"; powers the natural-fill sort
  venue?: string;
  description?: string;
  // Null when Studio holds no address for it. What can play, and so what
  // shows, is decided in src/lib/film-view.ts.
  source: VideoSource | null;
  // The film's picture: the poster uploaded in Studio, else a /public path to
  // a manually-exported thumbnail. For YouTube entries both can be omitted —
  // the renderer falls back to
  // https://i.ytimg.com/vi/<videoId>/maxresdefault.jpg.
  thumbnail?: string;
  thumbnailWidth?: number;
  thumbnailHeight?: number;
  thumbnailBlurDataURL?: string; // the poster's blur; a /public path has none
  durationSeconds?: number; // optional — rendered as M:SS overlay on the tile
  featured?: boolean; // pin to the hero tile; lowest order, then latest date, leads
  hidden?: boolean;
  order?: number; // manual ordering in Studio; lower shows first
};

export type PortfolioCategory = {
  slug: PortfolioSlug;
  umbrella: Umbrella;
  title: string;
  description: string;
  coverImage: string;
  // Resolved cover thumbnail for cards/teasers: a Studio-uploaded `cover`
  // when set, else the first gallery image. Populated by the resolver.
  coverPhoto?: SiteImage;
  // The photos the gallery's page shows, in order: `coverPhoto` first when it
  // isn't one of them (galleryPhotos in src/lib/gallery-photos.ts).
  images: PortfolioImage[];
  // Optional films. Photo galleries leave this unset; the wedding-films
  // portfolio populates it. The page shows the ones that can play
  // (`shownFilms`), under its photos when it has both.
  videos?: VideoEntry[];
  // Optional override for the "Packages and pricing" cross-link on the detail
  // page. Defaults to `slug` when unset, which works for every current
  // portfolio (each shares a slug with its matching service). Set
  // explicitly only if a future portfolio's slug intentionally diverges
  // from its service's slug.
  serviceSlug?: ServiceSlug;
  hidden?: boolean;
};

// A single client testimonial. Used as the manual fallback for the
// GoogleReviews component when the Google Places API can't reach the
// business (e.g. service-area profiles without a published address).
// Reviews are sourced directly from the Google Business Profile dashboard
// and pasted in here verbatim with consent.
export type Testimonial = {
  author: string;
  rating: number; // 1–5
  // When it was left: a month and year ("September 2024"), or a day, which
  // shows as its month and year. Anything else ("3 days ago", or nothing
  // when the month isn't known) shows no date (monthYear in field-format.ts).
  relativeTime: string;
  text: string;
  source?: string; // defaults to "Google"
};

// /about page content — singleton doc in Sanity.
// Fields track the editable surface of src/app/about/page.tsx:
//   - `heading`: top headline, e.g. "Hi, I'm Julian."
//   - `bio`: array of plain-text paragraphs (not Portable Text — the
//     copy is 3 plain paragraphs).
//   - `headshot`: optional path to a /public image (Lightroom workflow).
//     Not rendered yet; reserved for the feature landing.
// Cross-page info (coverage area, booking status, contact email) lives
// on `SiteSettings` below — not duplicated here.
export type AboutPage = {
  heading: string;
  bio: string[];
  // Raw fallback/seed fields (Lightroom `/public` paths). `headshot` and
  // `images` feed the seed script and the string fallback; the resolved
  // `headshotPhoto` / `photos` below are what the page renders.
  headshot?: string;
  images?: string[];
  // Resolved, render-ready images: a Studio-uploaded headshot + sidebar
  // gallery when set, else the manifest/string paths. Populated by
  // `getAboutPage()`.
  headshotPhoto?: SiteImage;
  photos?: SiteImage[];
};

export type SiteSettings = {
  siteName: string;
  tagline: string;
  // Optional photo at the top of the home page (uploaded in Studio). Resolved
  // from the Sanity asset by `getSiteSettings()`; absent → the page opens with
  // its words alone.
  heroImage?: SiteImage;
  // Optional picture for a shared link to a page with no photo of its own
  // (uploaded in Studio). Absent → the home photo, then the Weddings cover.
  shareImage?: SiteImage;
  contactEmail: string;
  coverageArea: string;
  bookingStatus: string;
  bookingUrl: string;
  calls: {
    discoveryCall: { label: string; url: string };
    planningCall: { label: string; url: string };
    weddingTimelineCall: { label: string; url: string };
    venueWalkthrough: { label: string; url: string };
  };
  clientGalleryUrl: string; // Pic-Time client delivery portal.
  paymentPreferences: string;
  // The how-to-pay line for each payment method a project can use, shown to
  // the client in their portal and available to emails as
  // {{paymentInstructions}}. Public, like the rest of the dataset.
  paymentInstructions: Record<PaymentMethod, string>;
  // What Studio says each bundle costs and how its card describes it. What it
  // leaves out is the bundle's own (src/lib/bundles.ts); `getBundles()` in
  // src/lib/bundle-catalog.ts puts the two together.
  bundles: BundleSettings;
  social: {
    instagram?: string;
    facebook?: string;
    youtube?: string;
  };
  analytics: {
    ga4Id?: string;
  };
  testimonials: Testimonial[];
  googleProfileUrl?: string; // public link to the GBP for "see all reviews"
};
