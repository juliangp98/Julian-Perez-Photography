import { test, expect } from "@playwright/test";
import { portfolioGroups, portfolios, serviceGroups, visibleServices, withManifest } from "../../src/lib/catalog";
import { portfolioManifest } from "../../src/lib/portfolio-manifest";
import { portfoliosFallback } from "../../src/lib/portfolios-data";
import { services } from "../../src/lib/services-data";
import { UMBRELLAS, type PortfolioCategory, type SiteImage } from "../../src/lib/types";

// The code's own services and portfolios, as the menu, the footer and the forms
// take them (src/lib/catalog.ts), and what photos exported from Lightroom do to
// a portfolio. Pure, so run without a browser or server.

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

test("the menu's groups hold every visible service and portfolio once, and no hidden one", () => {
  const slugs = (groups: { items: { slug: string }[] }[]) => groups.flatMap((g) => g.items.map((item) => item.slug)).sort();
  const shown = (list: { slug: string; hidden?: boolean }[]) => list.filter((item) => !item.hidden).map((item) => item.slug).sort();
  expect(slugs(serviceGroups)).toEqual(shown(services));
  expect(slugs(portfolioGroups)).toEqual(shown(portfoliosFallback));
  // Both lists have a hidden one to leave out, or the check above says less
  // than it seems to.
  for (const list of [services, portfoliosFallback]) expect(list.some((item) => item.hidden)).toBe(true);
  expect(visibleServices.map((s) => s.slug).sort()).toEqual(shown(services));
  // A hidden portfolio is still in the whole list.
  expect(portfolios.map((p) => p.slug)).toEqual(portfoliosFallback.map((p) => p.slug));
  // Under the umbrella each names, in the umbrellas' order.
  for (const groups of [serviceGroups, portfolioGroups]) {
    expect(groups.map(({ id, title }) => ({ id, title }))).toEqual(UMBRELLAS.map(({ id, title }) => ({ id, title })));
    for (const group of groups) for (const item of group.items) expect(item.umbrella, item.slug).toBe(group.id);
  }
});
