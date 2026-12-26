// The code's own portfolios with the photos exported from Lightroom, for the
// server: src/lib/content.ts lays the same photos over Studio's portfolios, and
// has these behind them. Everything else reads the portfolios there.

import { portfolioManifest } from "./portfolio-manifest";
import { portfoliosFallback } from "./portfolios-data";
import type { PortfolioCategory, SiteImage } from "./types";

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
