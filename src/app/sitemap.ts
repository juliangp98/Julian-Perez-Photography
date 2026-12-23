import type { MetadataRoute } from "next";
import { getVisiblePortfolios, getVisibleServices } from "@/lib/content";
import { SITE_URL } from "@/lib/site-settings-data";
import { getPostSlugs } from "@/sanity/queries";

// Every page search engines should list. Services, portfolios and the journal's
// published posts come from Sanity. Each service's questionnaire is left out:
// those pages ask not to be indexed.
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const now = new Date();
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
  ].map((path) => ({
    url: `${SITE_URL}${path}`,
    lastModified: now,
  }));
  const [portfolios, services, postSlugs] = await Promise.all([
    getVisiblePortfolios(),
    getVisibleServices(),
    getPostSlugs(),
  ]);
  const portfolioRoutes = portfolios.map((p) => ({
    url: `${SITE_URL}/portfolio/${p.slug}`,
    lastModified: now,
  }));
  const serviceRoutes = services.map((s) => ({
    url: `${SITE_URL}/services/${s.slug}`,
    lastModified: now,
  }));
  const journalRoutes = postSlugs.map((slug) => ({
    url: `${SITE_URL}/journal/${slug}`,
    lastModified: now,
  }));
  return [
    ...staticRoutes,
    ...portfolioRoutes,
    ...serviceRoutes,
    ...journalRoutes,
  ];
}
