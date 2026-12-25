// The services and portfolios as the code has them, grouped as the menu shows
// them. The menu, the footer and the forms run in the browser and can't read
// Studio, so they take these: what Julian changes in Studio reaches them at the
// next deploy. Nothing here may import Studio's client, Sentry or Next, which
// would put them in every page's scripts (style-system.spec.ts holds every
// browser file to that). A server component reads src/lib/content.ts instead.

import { portfolioManifest } from "./portfolio-manifest";
import { portfoliosFallback } from "./portfolios-data";
import { services } from "./services-data";
import { UMBRELLAS, type PortfolioCategory, type SiteImage } from "./types";

// Hidden services stay in the list, so an existing project still finds its
// terms, and out of everything a visitor sees.
export const visibleServices = services.filter((s) => !s.hidden);

// A portfolio with the photos exported from Lightroom, when its slug has some.
// A cover picked in Studio (`cover`) wins over the first of them, and lights up
// a portfolio that has none.
export function withManifest(portfolio: PortfolioCategory, cover?: SiteImage | null): PortfolioCategory {
  const exported = portfolioManifest[portfolio.slug];
  if (!exported) return cover ? { ...portfolio, coverPhoto: cover, coverImage: cover.src } : portfolio;
  const coverPhoto = cover ?? exported.images[0];
  return {
    ...portfolio,
    coverPhoto,
    coverImage: coverPhoto?.src ?? exported.coverImage,
    images: exported.images,
  };
}

export const portfolios: PortfolioCategory[] = portfoliosFallback.map((p) => withManifest(p));

const grouped = <T extends { umbrella: string }>(items: T[]) =>
  UMBRELLAS.map((u) => ({ ...u, items: items.filter((item) => item.umbrella === u.id) }));

export const serviceGroups = grouped(visibleServices);
export const portfolioGroups = grouped(portfolios.filter((p) => !p.hidden));
