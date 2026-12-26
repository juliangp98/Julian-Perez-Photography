// What the stand-in Studio holds (studio-stand-in.ts), for a spec to name.

import type { StudioDoc } from "../../../scripts/studio-documents";

export type { StudioDoc };

const reference = (_ref: string) => ({ _type: "reference", _ref });
const slug = (current: string) => ({ _type: "slug", current });

// A document's own address, for one that has a page.
export const slugOf = (doc: StudioDoc) => (doc.slug as { current: string } | undefined)?.current;

// One document of each kind, none of them worded as the code's own are.
export const STUDIO_DOCS: StudioDoc[] = [
  { _id: "siteSettings", _type: "siteSettings", siteName: "Studio's name for the site" },
  { _id: "aboutPage", _type: "aboutPage", heading: "Studio's heading" },
  { _id: "umbrella", _type: "categoryUmbrella", id: "family-life", title: "Studio's umbrella", tagline: "" },
  {
    _id: "service",
    _type: "serviceCategory",
    slug: slug("studio-service"),
    title: "Studio's service",
    umbrella: reference("umbrella"),
    packages: [],
  },
  {
    _id: "portfolio",
    _type: "portfolioCategory",
    slug: slug("studio-portfolio"),
    title: "Studio's portfolio",
    umbrella: reference("umbrella"),
  },
  {
    _id: "post",
    _type: "journalPost",
    slug: slug("studio-post"),
    title: "Studio's post",
    publishedAt: "2026-01-05T12:00:00.000Z",
    featured: true,
  },
];
