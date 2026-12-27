// Every page of the site that has a place on a list: the fixed ones, the
// galleries and services on show, and the journal's published posts, all from
// Studio but the first. The sitemap is the ones marked `listed`, and a publish
// that reaches every page opens them all (src/app/api/sanity-webhook/route.tsx).
//
// Each service's questionnaire is on neither: those pages ask not to be
// indexed, and are drawn on each visit, so they have no copy to refresh.

import { getPostSlugs } from "@/sanity/queries";
import { getPagesWithoutPhotos, getVisiblePortfolios, getVisibleServices } from "./content";

export type SitePage = {
  path: string;
  // Whether search engines should list it. A gallery with nothing on its page
  // isn't, nor is a journal with no post, and each asks to be skipped until it
  // has some.
  listed: boolean;
  // Known only for a post, by its date.
  lastModified?: string;
};

const FIXED = ["/", "/portfolio", "/services", "/about", "/faq", "/inquire", "/book", "/questionnaire"];

export async function sitePages(): Promise<SitePage[]> {
  const [portfolios, withoutPhotos, services, posts] = await Promise.all([
    getVisiblePortfolios(),
    getPagesWithoutPhotos(),
    getVisibleServices(),
    getPostSlugs(),
  ]);
  const skipped = new Set(withoutPhotos.map(({ slug }) => slug));
  return [
    ...FIXED.map((path) => ({ path, listed: true })),
    { path: "/journal", listed: posts.length > 0 },
    ...portfolios.map(({ slug }) => ({ path: `/portfolio/${slug}`, listed: !skipped.has(slug) })),
    ...services.map(({ slug }) => ({ path: `/services/${slug}`, listed: true })),
    ...posts.map(({ slug, publishedAt }) => ({ path: `/journal/${slug}`, listed: true, lastModified: publishedAt })),
  ];
}
