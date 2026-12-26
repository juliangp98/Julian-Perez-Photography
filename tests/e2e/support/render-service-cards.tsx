// Draws the home and services pages with a group of three services from Studio,
// the first with a photo, and prints their HTML as JSON: the test site has no
// Studio, so its cards have no photos. Run with node --import tsx and NODE_ENV=production, since in
// development next/image asks for the host to be in the config it can't see.

import { text } from "node:stream/consumers";
import type { ReactNode } from "react";
import { prerenderToNodeStream } from "react-dom/static";

// Waits for the parts of a page that read for themselves.
const drawn = async (page: ReactNode) => text((await prerenderToNodeStream(page)).prelude);

async function main() {
  // Before the client is imported, so the reads take the site as configured.
  process.env.NEXT_PUBLIC_SANITY_PROJECT_ID = "placeholder";
  process.env.NEXT_PUBLIC_SANITY_DATASET = "production";
  const { sanityClient } = await import("../../../src/sanity/client");
  const { services } = await import("../../../src/lib/services-data");
  const heroPhoto = {
    asset: {
      url: "https://cdn.sanity.io/images/example/production/abc123-4000x3000.jpg",
      metadata: { lqip: "data:image/jpeg;base64,AAAA", dimensions: { width: 4000, height: 3000, aspectRatio: 4 / 3 } },
    },
  };
  // Three, as a group really has, so the card stands in a row of three.
  const group = services.filter((s) => s.umbrella === services[0].umbrella);
  sanityClient.fetch = (async (query: string) =>
    query.includes('_type == "serviceCategory"')
      ? group.map((s, i) => (i === 0 ? { ...s, heroPhoto } : s))
      : null) as typeof sanityClient.fetch;
  const { default: HomePage } = await import("../../../src/app/page");
  const { default: ServicesIndex } = await import("../../../src/app/services/page");
  process.stdout.write(
    JSON.stringify({ home: await drawn(await HomePage()), services: await drawn(await ServicesIndex()) }),
  );
}

void main();
