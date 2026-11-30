// robots.txt: everything is open except the private pages and the API. The
// private pages are the one list analytics also reads (PRIVATE_PREFIXES in
// src/lib/recording.ts), so a new private top-level route goes there.
import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site-settings-data";
import { PRIVATE_PREFIXES } from "@/lib/recording";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: [...PRIVATE_PREFIXES, "/api/"],
      },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
