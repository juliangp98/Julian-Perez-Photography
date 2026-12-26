import { test, expect } from "@playwright/test";
import { portfolios, withManifest } from "../../src/lib/catalog";
import { portfolioManifest } from "../../src/lib/portfolio-manifest";
import { portfoliosFallback } from "../../src/lib/portfolios-data";
import type { PortfolioCategory, SiteImage } from "../../src/lib/types";

// The code's own portfolios (src/lib/catalog.ts), and what photos exported from
// Lightroom do to one. What the menu makes of the lists is in
// studio-read.spec.ts. Pure, so run without a browser or server.

const photo = (name: string): SiteImage => ({
  src: `/portfolio/example/${name}.jpg`,
  alt: name,
  width: 1200,
  height: 800,
  blurDataURL: "",
});
const portfolio: PortfolioCategory = {
  // No service's own, so no photos are ever exported for it.
  slug: "example" as PortfolioCategory["slug"],
  title: "An example",
  umbrella: "family-life",
  description: "",
  coverImage: "/a-placeholder.jpg",
  images: [],
};

// Runs `work` with these photos exported for the example, as the import script
// writes them.
function exported(names: string[], work: () => void) {
  portfolioManifest[portfolio.slug] = { coverImage: "/portfolio/example/cover.jpg", images: names.map(photo) };
  try {
    work();
  } finally {
    delete portfolioManifest[portfolio.slug];
  }
}

test("with no exported photos a portfolio stays as it is, unless a cover was picked", () => {
  expect(withManifest(portfolio)).toEqual(portfolio);
  expect(withManifest(portfolio, null)).toEqual(portfolio);
  const cover = photo("picked");
  expect(withManifest(portfolio, cover)).toEqual({ ...portfolio, coverPhoto: cover, coverImage: cover.src });
});

test("with exported photos a portfolio has them, the first as its cover, and a picked cover wins", () => {
  exported(["first", "second"], () => {
    const images = [photo("first"), photo("second")];
    expect(withManifest(portfolio)).toEqual({ ...portfolio, images, coverPhoto: images[0], coverImage: images[0].src });
    const cover = photo("picked");
    expect(withManifest(portfolio, cover)).toEqual({ ...portfolio, images, coverPhoto: cover, coverImage: cover.src });
  });
  // An export that kept only its cover's address.
  exported([], () => {
    expect(withManifest(portfolio)).toMatchObject({ images: [], coverPhoto: undefined, coverImage: "/portfolio/example/cover.jpg" });
  });
  // What was given is left alone.
  expect(portfolio).toMatchObject({ coverImage: "/a-placeholder.jpg", images: [] });
});

test("the code's list holds every portfolio, the hidden one included", () => {
  expect(portfolios.map((p) => p.slug)).toEqual(portfoliosFallback.map((p) => p.slug));
  expect(portfolios.some((p) => p.hidden)).toBe(true);
});
