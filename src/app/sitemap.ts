import type { MetadataRoute } from "next";
import { sitePages } from "@/lib/site-pages";
import { SITE_URL } from "@/lib/site-settings-data";

// The pages search engines should list. Only a post says when it changed, since
// its date is the only one known: a made-up date on the rest would teach search
// engines to trust none of them. Nor does a gallery name its photos: Next writes
// a picture's address here as it is, and the "&" in Studio's would break the
// file.
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  return (await sitePages())
    .filter(({ listed }) => listed)
    .map(({ path, lastModified }) => ({ url: `${SITE_URL}${path === "/" ? "" : path}`, lastModified }));
}
