import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site-settings-data";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/client", "/portal", "/admin", "/studio", "/api/", "/files"],
      },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
