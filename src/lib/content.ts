import { cache } from "react";
import {
  UMBRELLAS,
  type AboutPage,
  type CatalogName,
  type MenuGroup,
  type PortfolioCategory,
  type PortfolioImage,
  type ServiceCategory,
  type SiteImage,
  type SiteSettings,
  type Umbrella,
} from "./types";
import { portfolios, withManifest } from "./catalog";
import { fromStudio } from "./studio-read";
import { StudioUnread, type StudioKind } from "./studio-unread";
import { shareUrlFor, urlFor } from "@/sanity/image";
import type { SanityImageAsset } from "@/sanity/types";
import { filmEntry } from "./film-view";
import { galleryPhotos } from "./gallery-photos";
import { PHOTO_WIDTH } from "./photo-address";
import { croppedSize, focusInCrop } from "./photo-crop";
import { aboutImages } from "./about-manifest";
import { siteSettingsFallback } from "./site-settings-data";
import { services, showsWork } from "./services-data";
import { aboutPageFallback } from "./about-data";
import {
  getSiteSettings as fetchSiteSettingsFromSanity,
  getServiceNamesFromSanity,
  getServicesFromSanity,
  getUmbrellasFromSanity,
  getPortfolioNamesFromSanity,
  getPortfoliosFromSanity,
  getAboutPageFromSanity,
  getFeaturedPostFromSanity,
  getPostSlugs,
  type ListedRemote,
  type PortfolioMetadata,
  type SiteSettingsRemote,
  type ServiceCategoryRemote,
  type AboutPageRemote,
} from "@/sanity/queries";
import type { JournalPostCard } from "@/sanity/types";

// Studio's content with the code's own behind it, for the server. Each getter
// reads Studio through fromStudio (src/lib/studio-read.ts), which says what
// happens when that fails, and gives the code's content when Studio isn't set
// up or has nothing: a list emptied in Studio shows the code's list. Never
// imported in the browser, which is handed the names it needs by its page
// (getMenu, getServiceNames).

// ---------------------------------------------------------------------------
// Site-wide settings
//
// Studio holds them; `siteSettingsFallback` (site-settings-data.ts) fills in
// for each one Studio leaves blank but the social links, and is what
// `scripts/seed-sanity.ts` seeds a new dataset with. Keep its shape in step
// with `SiteSettings` in ./types.ts and the schema at
// `sanity/schemas/siteSettings.ts`: a field missing from the query falls back
// to the code's value without a word.
// ---------------------------------------------------------------------------

// What Studio holds, with the code's value for each box left empty there: one
// with no value, or with text that says nothing. An object is gone through box
// by box, so one cleared call link leaves the rest as they are. A list is
// Studio's whole, even with nothing in it.
function filled<T>(code: T, studio: unknown): T {
  if (studio == null || (typeof studio === "string" && !studio.trim())) return code;
  if (typeof studio !== "object" || Array.isArray(studio)) return studio as T;
  const codes = (code ?? {}) as Record<string, unknown>;
  return {
    ...codes,
    ...Object.fromEntries(Object.entries(studio).map(([box, value]) => [box, filled(codes[box], value)])),
  } as T;
}

function mergeWithFallback({ heroImage, shareImage, social, ...rest }: SiteSettingsRemote): SiteSettings {
  const settings = filled(siteSettingsFallback, rest);
  return {
    ...settings,
    // The hero and share photos arrive as raw Sanity assets. One that's absent
    // or can't be read is undefined, so the home page opens with its words
    // alone, and a shared link falls to the next picture.
    heroImage: toSiteImage(heroImage, settings.siteName) ?? undefined,
    shareImage: toSiteImage(shareImage, settings.siteName) ?? undefined,
    // The links are Studio's alone: one that's empty was taken off the site.
    // With all three cleared Studio keeps no `social` at all.
    social: social ?? {},
  };
}

const readSettings = fromStudio<SiteSettings>(
  "siteSettings",
  async () => {
    const remote = await fetchSiteSettingsFromSanity();
    return remote ? mergeWithFallback(remote) : null;
  },
  siteSettingsFallback,
);

export const getSiteSettings = async (): Promise<SiteSettings> => (await readSettings()).value;

// ---------------------------------------------------------------------------
// Service categories + umbrellas
//
// Studio holds the services and the names of the four umbrellas they're grouped
// under. If it returns any services they're the whole list, so one more or one
// fewer than the code's is Julian's doing. The code's own (`services`,
// `UMBRELLAS`) stand in otherwise, and seed a new dataset.
// ---------------------------------------------------------------------------

type UmbrellaGroup = {
  id: Umbrella;
  title: string;
  tagline: string;
};

// The services or the portfolios Studio holds, trusted wholesale once there are
// any, and null when there are none. One whose umbrella reference leads nowhere,
// or that has no slug, is left out: only an edit made outside Studio can leave
// one so, and it has no group to stand in or no page to link to. A list with
// nothing else in it is a failed read.
function usable<T extends { slug: string; umbrella: Umbrella }>(
  rows: T[] | null,
  kind: "service" | "portfolio",
): T[] | null {
  if (!rows?.length) return null;
  const valid = rows.filter((row) => !!row.umbrella && !!row.slug);
  if (!valid.length) throw new Error(`No ${kind} in Studio has a slug and an umbrella.`);
  return valid;
}

// Each service with its Studio hero photo made a SiteImage. Without one its
// card and its page stay text alone.
function normalizeRemoteServices(
  remote: ServiceCategoryRemote[] | null,
): ServiceCategory[] | null {
  return (
    usable(remote, "service")?.map(({ heroPhoto, ...s }) => ({
      ...s,
      heroPhoto: toSiteImage(heroPhoto, s.title) ?? undefined,
    })) ?? null
  );
}

const readServices = fromStudio<ServiceCategory[]>(
  "serviceCategory",
  async () => normalizeRemoteServices(await getServicesFromSanity()),
  services,
);

// Every service, hidden ones included.
export const getServices = async (): Promise<ServiceCategory[]> => (await readServices()).value;

// The services and the settings, which hold the bundles, with whether either is
// only the code's because Studio couldn't be read. On one page it's the same
// read its other prices came from. A route handler reads anew each time it
// asks, so there the flag goes with these figures alone. `unread` names the
// one that couldn't be.
export async function getPrices(): Promise<{ services: ServiceCategory[]; settings: SiteSettings; unread?: StudioKind }> {
  const [catalog, settings] = await Promise.all([readServices(), readSettings()]);
  const unread = catalog.unread ? "serviceCategory" : settings.unread ? "siteSettings" : undefined;
  return { services: catalog.value, settings: settings.value, unread };
}

// The same for a record that copies a price or a package: StudioUnread when
// either is only the code's.
export async function getPricesToKeep(): Promise<{ services: ServiceCategory[]; settings: SiteSettings }> {
  const { services, settings, unread } = await getPrices();
  if (unread) throw new StudioUnread(unread);
  return { services, settings };
}

export const getVisibleServices = cache(
  async (): Promise<ServiceCategory[]> => {
    const all = await getServices();
    return all.filter((s) => !s.hidden);
  },
);

/**
 * Look up one service by slug — respects the `hidden` flag so hidden
 * categories 404 for anonymous visitors.
 */
export async function getService(
  slug: string,
): Promise<ServiceCategory | undefined> {
  const visible = await getVisibleServices();
  return visible.find((s) => s.slug === slug);
}

// One service from the whole catalog, hidden ones included: for owner-side
// work on existing projects (email tokens, what sending a template does), which
// needs a service's terms even after it's hidden from the public site.
export async function getAnyService(
  slug: string,
): Promise<ServiceCategory | undefined> {
  return (await getServices()).find((s) => s.slug === slug);
}

/**
 * The four code-controlled umbrella groupings. Sanity-backed (editors
 * can rename the title/tagline without a deploy), with the hard-coded
 * `UMBRELLAS` array as the fallback + seed source.
 *
 * The `id` field of each umbrella must still match the `Umbrella` union
 * in src/lib/types.ts — that's why the locked-set Studio config blocks
 * create/delete for this doc type.
 */
const readUmbrellas = fromStudio<UmbrellaGroup[]>(
  "categoryUmbrella",
  async () => {
    const remote = await getUmbrellasFromSanity();
    return remote?.length ? remote : null;
  },
  UMBRELLAS,
);

export const getUmbrellas = async (): Promise<UmbrellaGroup[]> => (await readUmbrellas()).value;

// Services grouped by umbrella, for the /services index.
export const getServicesByUmbrella = cache(async () => {
  const [umbrellas, visible] = await Promise.all([
    getUmbrellas(),
    getVisibleServices(),
  ]);
  return umbrellas.map((u) => ({
    ...u,
    items: visible.filter((s) => s.umbrella === u.id),
  }));
});

// ---------------------------------------------------------------------------
// Portfolio categories
//
// Sanity is the runtime source of truth for portfolio METADATA (title,
// description, umbrella, ordering, hidden flag). Gallery IMAGES resolve
// from the first available source (see `withPhotos` below): a
// Studio-uploaded Sanity `gallery[]`, else the Lightroom-generated
// `portfolio-manifest.ts` (slug → {coverImage, images[]} with real
// dimensions + LQIP), else nothing, and the page offers photos on
// request. The two image sources are never merged — a slug uses one or
// the other — so uploading in Studio supersedes the manifest for that
// slug with no syncing.
//
// If Studio returns any portfolios they're the whole list; the code's own
// (`portfolios` in catalog.ts) stand in otherwise.
// ---------------------------------------------------------------------------

// Map one Studio-uploaded Sanity image asset (dereferenced url + metadata) to
// the render-ready `SiteImage` shape every consumer expects. Uses `urlFor` for
// a width-capped, auto-format CDN url (matching the ~2400px Lightroom export
// target), the asset's dimensions less its Studio crop for explicit
// width/height, and its LQIP for the blur placeholder — the same plumbing the
// journal images use. `src` must stay as built: reviewed alt text is stored by
// it (src/lib/portfolio-alt.ts). Returns null for a malformed/missing asset so
// callers can skip it, degrading to a fallback rather than throwing. Shared
// across the home hero, about, portfolio gallery/cover, film poster, and
// service surfaces, and the journal's shared-link pictures.
export function toSiteImage(
  img?: SanityImageAsset | null,
  fallbackAlt = "",
): SiteImage | null {
  const dims = img?.asset?.metadata?.dimensions;
  if (!img?.asset?.url || !dims) return null;
  return {
    src: urlFor(img).width(PHOTO_WIDTH).auto("format").url(),
    // Alt is optional in Studio; when blank, fall back to a caller-supplied
    // label (e.g. the collection/page name) so a skipped photo still has a
    // meaningful alt rather than an empty string.
    alt: img.alt || fallbackAlt,
    ...croppedSize(dims, img.crop),
    blurDataURL: img.asset.metadata?.lqip ?? "",
    focus: focusInCrop(img.hotspot, img.crop),
    share: shareUrlFor(img),
  };
}

// Wrap a /public image path (Lightroom manifest or a legacy string field) as a
// SiteImage. These carry no intrinsic dimensions or LQIP; the surfaces that use
// them render with `fill`, so the aspect defaults here are only a placeholder.
function pathToSiteImage(src: string, alt = ""): SiteImage {
  return { src, alt, width: 1000, height: 1250, blurDataURL: "" };
}

function galleryToImages(
  gallery?: SanityImageAsset[],
  fallbackAlt = "",
): PortfolioImage[] {
  if (!gallery?.length) return [];
  return gallery.flatMap((img) => {
    const mapped = toSiteImage(img, fallbackAlt);
    return mapped ? [mapped] : [];
  });
}

// A Studio portfolio with its films as the players read them: each one's plain
// source fields built into its source, and its poster, when it has one, as its
// picture. A photo portfolio has no films (Sanity answers null for them).
type ResolvedPortfolio = Omit<PortfolioMetadata, "videos"> &
  Pick<PortfolioCategory, "videos">;

function withFilms({ videos, ...portfolio }: PortfolioMetadata): ResolvedPortfolio {
  if (!videos) return portfolio;
  return {
    ...portfolio,
    videos: videos.map(({ poster, ...film }) =>
      filmEntry(film, toSiteImage(poster, film.title)),
    ),
  };
}

// Resolve a portfolio's gallery from the first available source — the seam
// that keeps the render layer source-agnostic:
//   1. Sanity `gallery[]` uploaded in Studio (cover = first image).
//   2. The Lightroom manifest (src/lib/portfolio-manifest.ts).
//   3. Nothing otherwise, and the page offers photos on request.
// The two image sources are never merged: a slug uses one or the other, so
// uploading in Studio supersedes the manifest for that slug with no syncing.
// Whichever it is, `images` is what the gallery's page shows, a picked cover
// among them (galleryPhotos), so whatever asks if a gallery has photos goes by
// its page.
function withPhotos({ gallery, cover, ...rest }: ResolvedPortfolio): PortfolioCategory {
  const base: PortfolioCategory = { ...rest, images: [] };
  // A hand-picked Studio cover wins for the card/teaser thumbnail; otherwise
  // the first gallery photo is the cover. The category title is the alt
  // fallback for any photo whose alt was left blank in Studio.
  const pickedCover = toSiteImage(cover, base.title);
  const images = galleryToImages(gallery, base.title);
  const coverPhoto = pickedCover ?? images[0];
  const portfolio = images.length
    ? { ...base, coverPhoto, coverImage: coverPhoto.src, images }
    : withManifest(base, pickedCover);
  return { ...portfolio, images: galleryPhotos(portfolio) };
}

function normalizeRemotePortfolios(
  remote: PortfolioMetadata[] | null,
): PortfolioCategory[] | null {
  return usable(remote, "portfolio")?.map((p) => withPhotos(withFilms(p))) ?? null;
}

const readPortfolios = fromStudio<PortfolioCategory[]>(
  "portfolioCategory",
  async () => normalizeRemotePortfolios(await getPortfoliosFromSanity()),
  portfolios,
);

// Every portfolio, hidden ones included.
export const getPortfolios = async (): Promise<PortfolioCategory[]> => (await readPortfolios()).value;

export const getVisiblePortfolios = cache(
  async (): Promise<PortfolioCategory[]> => {
    const all = await getPortfolios();
    return all.filter((p) => !p.hidden);
  },
);

export type PageWithoutPhotos = { slug: string; title: string; films: boolean };

// The galleries on the site with nothing on their own page, in Studio's order:
// the ones the hub says still need work, and the ones search engines are asked
// to skip. `films` marks one that shows films, so it's a film it needs.
//
// None while the code's own list stands in (Studio off, unread, or holding no
// gallery). It has no photos, so every page would be named, and an outage would
// tell search engines to drop the full ones. A page or a sitemap about to be
// stored gets no list then: the failed read throws, and the last good copy
// stays.
export async function getPagesWithoutPhotos(): Promise<PageWithoutPhotos[]> {
  const { value } = await readPortfolios();
  if (value === portfolios) return [];
  return value.flatMap((p) =>
    p.hidden || showsWork(p) ? [] : [{ slug: p.slug, title: p.title, films: Array.isArray(p.videos) }],
  );
}

/**
 * Look up one portfolio by slug — respects the `hidden` flag so hidden
 * categories 404 for anonymous visitors.
 */
export async function getPortfolio(
  slug: string,
): Promise<PortfolioCategory | undefined> {
  const visible = await getVisiblePortfolios();
  return visible.find((p) => p.slug === slug);
}

// Portfolios grouped by umbrella, for the /portfolio index.
export const getPortfoliosByUmbrella = cache(async () => {
  const [umbrellas, visible] = await Promise.all([
    getUmbrellas(),
    getVisiblePortfolios(),
  ]);
  return umbrellas.map((u) => ({
    ...u,
    items: visible.filter((p) => p.umbrella === u.id),
  }));
});

// ---------------------------------------------------------------------------
// The menu's names, and the forms'
//
// The menu is on every page and runs in the browser, so what it's handed is
// written into every page. It gets an address and a title for each entry and
// nothing else, from short reads of their own. They follow the same rules as
// the full ones above, so what the menu lists is what /services and /portfolio
// do.
// ---------------------------------------------------------------------------

const readServiceNames = fromStudio<ListedRemote[]>(
  "serviceCategory",
  async () => usable(await getServiceNamesFromSanity(), "service"),
  services,
);

const readPortfolioNames = fromStudio<ListedRemote[]>(
  "portfolioCategory",
  async () => usable(await getPortfolioNamesFromSanity(), "portfolio"),
  portfolios,
);

// The code's lists, which stand in, hold whole services and galleries, so each
// name is built from its two fields rather than passed along.
const nameOf = ({ slug, title }: ListedRemote): CatalogName => ({ slug, title });

// The names under each umbrella, less the hidden ones and any group that
// leaves with none.
const menuGroups = (umbrellas: UmbrellaGroup[], listed: ListedRemote[]): MenuGroup[] =>
  umbrellas.flatMap(({ id, title }) => {
    const items = listed.filter((entry) => entry.umbrella === id && !entry.hidden).map(nameOf);
    return items.length ? [{ id, title, items }] : [];
  });

// What the menu lists, in the order and under the names Studio gives them.
export const getMenu = cache(async (): Promise<{ services: MenuGroup[]; portfolios: MenuGroup[] }> => {
  const [umbrellas, serviceNames, portfolioNames] = await Promise.all([
    getUmbrellas(),
    readServiceNames(),
    readPortfolioNames(),
  ]);
  return {
    services: menuGroups(umbrellas, serviceNames.value),
    portfolios: menuGroups(umbrellas, portfolioNames.value),
  };
});

// The services a visitor's or a client's form offers: the menu's, in the
// menu's order.
export async function getServiceNames(): Promise<CatalogName[]> {
  return (await getMenu()).services.flatMap((group) => group.items);
}

// One service's name, hidden or not, for a form opened by a link that names it.
export async function getServiceName(slug: string): Promise<CatalogName | undefined> {
  const found = (await readServiceNames()).value.find((service) => service.slug === slug);
  return found && nameOf(found);
}

// ---------------------------------------------------------------------------
// About page
//
// Sanity is the runtime source of truth for the editable /about surface:
// `heading` + `bio` paragraphs + optional `headshot` path. Cross-page
// info (coverageArea, bookingStatus, contactEmail) continues to live on
// siteSettings so the About, Inquire, and Footer pages all read a single
// authoritative source.
//
// Same dual role + singleton pattern as siteSettings:
//   1. **Fallback** — `/about/page.tsx` calls `getAboutPage()` below,
//      which fetches from Sanity when configured and returns the hard-
//      coded `aboutPageFallback` otherwise. Per-field merge so a
//      partially-filled Studio doc (editor cleared `headshot` but not
//      `bio`) still renders.
//   2. **Seed source** — `scripts/seed-sanity.ts` reads `aboutPageFallback`
//      directly and upserts at `_id: "aboutPage"`.
//
// The literal lives in `./about-data.ts` (pure-data module, no runtime
// imports) so the seed script can import it under `tsx` without dragging
// React, Next, or the Sanity client into scope. Everyday call sites keep
// importing it from here via the re-export below.
//
// Headshot is a string path (Lightroom → `/public`), not a Sanity image
// asset — parallel to `heroImage` on services and `coverImage` on
// portfolios. Image binaries never round-trip through Sanity.
// ---------------------------------------------------------------------------

// Per-field merge: remote Sanity values overlay the fallback, but a
// missing or null remote `bio` collapses to the hard-coded paragraphs
// rather than rendering an empty block. The raw Studio image fields
// (`gallery`, `headshotImage`) are stripped here — they're resolved
// separately by `resolveAboutImages` — so they never leak onto `AboutPage`.
function mergeAboutWithFallback(remote: AboutPageRemote): AboutPage {
  const { gallery, headshotImage, ...rest } = remote;
  void gallery; // resolved separately in resolveAboutImages
  void headshotImage;
  return {
    ...aboutPageFallback,
    ...rest,
    bio: rest.bio ?? aboutPageFallback.bio,
  };
}

// Resolve the About page's render-ready images from the first available
// source, mirroring the portfolio resolver:
//   1. Studio uploads — Sanity `gallery` / `headshotImage` (with LQIP).
//   2. The Lightroom `about/` manifest + string `headshot`/`images` paths.
//   3. Nothing (the sidebar simply doesn't render).
// The two sources are never merged — a Studio gallery supersedes the manifest.
function resolveAboutImages(base: AboutPage, remote?: AboutPageRemote): AboutPage {
  const sanityPhotos = galleryToImages(remote?.gallery, base.heading);
  const fallbackPaths = aboutImages.length ? aboutImages : base.images ?? [];
  const photos =
    sanityPhotos.length > 0
      ? sanityPhotos
      : fallbackPaths.map((src) => pathToSiteImage(src));

  const headshotPhoto =
    toSiteImage(remote?.headshotImage, base.heading) ??
    (base.headshot ? pathToSiteImage(base.headshot) : undefined);

  return { ...base, photos, headshotPhoto };
}

const readAboutPage = fromStudio<AboutPage>(
  "aboutPage",
  async () => {
    const remote = await getAboutPageFromSanity();
    return remote && resolveAboutImages(mergeAboutWithFallback(remote), remote);
  },
  resolveAboutImages(aboutPageFallback),
);

export const getAboutPage = async (): Promise<AboutPage> => (await readAboutPage()).value;

// ---------------------------------------------------------------------------
// Featured journal post (home-page surfacing)
//
// Nothing of the code's stands behind it: with no post flagged `featured`, the
// home page leaves the section out.
// ---------------------------------------------------------------------------

const readFeaturedPost = fromStudio<JournalPostCard | null>("journalPost", getFeaturedPostFromSanity, null);

export const getFeaturedPost = async (): Promise<JournalPostCard | null> => (await readFeaturedPost()).value;

// ---------------------------------------------------------------------------
// Whether the journal is linked
//
// It is while it has a post that's out, which every page asks for its footer.
// Read from the short list the sitemap is made from (src/lib/site-pages.ts), so
// the two agree. Only Studio's answer takes the link away: when the read fails,
// the journal is taken to have a post.
// ---------------------------------------------------------------------------

const readJournalHasPost = fromStudio<boolean>("journalPost", async () => (await getPostSlugs()).length > 0, true);

export const journalHasPost = async (): Promise<boolean> => (await readJournalHasPost()).value;
