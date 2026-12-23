// What a public page tells search engines and shared links about itself: its
// own address, title and description, and the picture a link to it shows. Next
// replaces `openGraph` and `twitter` whole rather than merging them with the
// root layout's, so `pageMetadata` returns both complete. The private pages
// (admin, portal, Studio) don't use it, and name no address.

import type { Metadata } from "next";
import { SHARE_SIZE } from "@/sanity/image";
import { getPortfolio, getSiteSettings } from "./content";
import { SITE_URL } from "./site-settings-data";
import type { SiteImage, SiteSettings } from "./types";

type Photo = SiteImage | null | undefined;

// Which photo stands for a page: its own, else the Share photo from Studio's
// site settings, else the home photo, else the Weddings cover. The cover is
// read only when it's needed: a page that reads the portfolios is rebuilt each
// time one is published, and most pages never get that far.
export async function pickSharePhoto(
  own: Photo,
  settings: Pick<SiteSettings, "shareImage" | "heroImage">,
  weddingsCover: () => Promise<Photo>,
): Promise<SiteImage | undefined> {
  return own ?? settings.shareImage ?? settings.heroImage ?? (await weddingsCover()) ?? undefined;
}

// The photo as a shared link's picture, with its full address. A photo from
// /public has no cut of its own, so it goes as it is, with no size named.
export function sharePicture(photo: SiteImage) {
  const alt = photo.alt || undefined;
  return photo.share
    ? { url: photo.share, ...SHARE_SIZE, alt }
    : { url: new URL(photo.src, SITE_URL).href, alt };
}

// The picture for a page, or for the business itself when no photo is given.
// Undefined when the site has no photo at all.
export async function getSharePicture(own?: Photo) {
  const photo = await pickSharePhoto(
    own,
    await getSiteSettings(),
    async () => (await getPortfolio("weddings"))?.coverPhoto,
  );
  return photo && sharePicture(photo);
}

// The part of `openGraph` every page shares, the private ones included.
export function siteOpenGraph({ siteName }: Pick<SiteSettings, "siteName">) {
  return { siteName, locale: "en_US", type: "website" } as const;
}

type PublicPage = Pick<Metadata, "robots"> & {
  path: string; // "/" for the home page, else "/faq"
  title: string; // Without the site's name, which the layout's template adds.
  description: string;
  image?: Photo; // The page's own photo, when it has one.
  article?: { publishedTime: string }; // For a journal post.
};

export async function pageMetadata({
  path,
  title,
  description,
  image,
  article,
  ...extras
}: PublicPage): Promise<Metadata> {
  const [settings, picture] = await Promise.all([getSiteSettings(), getSharePicture(image)]);
  const url = path === "/" ? SITE_URL : `${SITE_URL}${path}`;
  const shared = { title, description, ...(picture && { images: [picture] }) };
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      ...siteOpenGraph(settings),
      ...shared,
      url,
      ...(article && { type: "article", ...article }),
    },
    twitter: { card: picture ? "summary_large_image" : "summary", ...shared },
    ...extras,
  };
}
