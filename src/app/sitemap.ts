import type { MetadataRoute } from "next";
import { getVisiblePortfolios, getVisibleServices } from "@/lib/content";
import { SITE_URL } from "@/lib/site-settings-data";
import { getPostSlugs } from "@/sanity/queries";

// Every page search engines should list. Services, portfolios and the journal's
// published posts come from Sanity. Each service's questionnaire is left out:
// those pages ask not to be indexed. Only a post says when it changed, since
// its date is the only one known: a made-up date on the rest would teach search
// engines to trust none of them.
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const staticRoutes = [
    "",
    "/portfolio",
    "/services",
    "/about",
    "/faq",
    "/inquire",
    "/book",
    "/questionnaire",
    "/journal",
  ].map((path) => ({ url: `${SITE_URL}${path}` }));
  const [portfolios, services, posts] = await Promise.all([
    getVisiblePortfolios(),
    getVisibleServices(),
    getPostSlugs(),
  ]);
  const portfolioRoutes = portfolios.map((p) => ({
    url: `${SITE_URL}/portfolio/${p.slug}`,
  }));
  const serviceRoutes = services.map((s) => ({
    url: `${SITE_URL}/services/${s.slug}`,
  }));
  const journalRoutes = posts.map(({ slug, publishedAt }) => ({
    url: `${SITE_URL}/journal/${slug}`,
    lastModified: publishedAt,
  }));
  return [
    ...staticRoutes,
    ...portfolioRoutes,
    ...serviceRoutes,
    ...journalRoutes,
  ];
}
