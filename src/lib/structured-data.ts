// What search engines are told of a page beside its tags (schema.org), as the
// objects JsonLd writes into it. Pure, and it imports by relative path only, so
// a spec reads it without the site. The kit's page header reads it too, and the
// error page takes the title's look from there in the browser, so nothing here
// may import a list of prices.

import type { Crumb } from "../components/ui/Breadcrumb";
import { SITE_URL } from "./site-settings-data";
import type { PortfolioCategory } from "./types";

const absolute = (address: string) => new URL(address, SITE_URL).href;

// The way to a page, one step for each crumb. The page itself comes last and
// needs no address there.
export const breadcrumbList = (crumbs: Crumb[]) => ({
  "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  itemListElement: crumbs.map(({ label, href }, i) => ({
    "@type": "ListItem",
    position: i + 1,
    name: label,
    item: href && absolute(href),
  })),
});

// A gallery with photos on its page, and each of them. `name` is the one search
// engines know its service by (`searchedName` in services-data.ts).
export const imageGallery = (
  { slug, title, description, images }: Pick<PortfolioCategory, "slug" | "title" | "description" | "images">,
  name: string,
) => ({
  "@context": "https://schema.org",
  "@type": "ImageGallery",
  name,
  description,
  url: absolute(`/portfolio/${slug}`),
  image: images.map(({ src, alt }) => ({
    "@type": "ImageObject",
    contentUrl: absolute(src),
    // A photo nobody has described has the gallery's title for its words, which
    // would say the same of every one.
    description: alt === title ? undefined : alt || undefined,
    creator: { "@type": "Person", name: "Julian Perez" },
  })),
});
