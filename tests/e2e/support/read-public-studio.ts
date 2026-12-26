// Runs every read in src/sanity/queries.ts against the public pages' stand-in
// Studio (tests/e2e/public/support/studio.ts), set up with the settings it's
// given, and prints what each one got, where it was asked, and the addresses
// the site makes for a few photos. Run with node --import tsx.

import "./offline";
import "next/dist/server/node-environment-baseline";
import { createImageUrlBuilder, type SanityImageSource } from "@sanity/image-url";
import type { SanityImageAsset } from "../../../src/sanity/types";
import { publicStudio } from "../public/support/studio";
import { studioStandIn } from "./studio-stand-in";

export type PublicReadInput = {
  // Settings for the run. The ones it's about are unset unless they're here.
  env: Record<string, string>;
  photos: SanityImageAsset[];
};
export type PublicRead = {
  // Every function queries.ts exports, and what each call here gave.
  exported: string[];
  answers: Record<string, unknown>;
  hosts: string[];
  // Each photo's addresses as the site makes them, and as the builder makes
  // them from the client itself.
  addresses: string[][];
  fromClient: string[][];
};

async function main() {
  const { env, photos }: PublicReadInput = JSON.parse(process.argv[2]);
  for (const name of ["SANITY_API_HOST", "VERCEL_ENV"]) delete process.env[name];
  Object.assign(process.env, env);

  const studio = studioStandIn(() => "rows", publicStudio);
  globalThis.fetch = async (input, init) => {
    const res = await studio.answer(input, init);
    if (!res) throw new Error(`Nothing here answers ${String(input)}`);
    return res;
  };

  // Loaded once the settings are in place, since the client reads them then.
  const { sanityClient } = await import("../../../src/sanity/client");
  const { shareUrlFor, SHARE_SIZE, urlFor } = await import("../../../src/sanity/image");
  const queries = await import("../../../src/sanity/queries");

  const answers: Record<string, unknown> = {
    getSiteSettings: await queries.getSiteSettings(),
    getAboutPageFromSanity: await queries.getAboutPageFromSanity(),
    getUmbrellasFromSanity: await queries.getUmbrellasFromSanity(),
    getServicesFromSanity: await queries.getServicesFromSanity(),
    getServiceNamesFromSanity: await queries.getServiceNamesFromSanity(),
    getPortfoliosFromSanity: await queries.getPortfoliosFromSanity(),
    getPortfolioNamesFromSanity: await queries.getPortfolioNamesFromSanity(),
    getAllPosts: await queries.getAllPosts(),
    getPostSlugs: await queries.getPostSlugs(),
    getFeaturedPostFromSanity: await queries.getFeaturedPostFromSanity(),
    getRelatedPosts: await queries.getRelatedPosts("a-barn-in-june"),
    getPostBySlug: await queries.getPostBySlug("a-barn-in-june"),
    "getPostBySlug, not out yet": await queries.getPostBySlug("not-out-yet"),
    "getPostBySlug, no such post": await queries.getPostBySlug("never-a-post"),
    readForPublish: await queries.readForPublish("journalPost", "not-out-yet"),
    "readForPublish, another kind": await queries.readForPublish("siteSettings"),
  };

  const direct = createImageUrlBuilder(sanityClient);
  const made = (image: (source: SanityImageSource) => ReturnType<typeof urlFor>) =>
    photos.map((photo) => [
      image(photo).width(2400).auto("format").url(),
      image(photo).width(900).height(1125).fit("crop").auto("format").url(),
      image(photo).width(1600).fit("max").url(),
    ]);
  const output: PublicRead = {
    exported: Object.keys(queries).filter((name) => typeof queries[name as keyof typeof queries] === "function"),
    answers,
    hosts: [...new Set(studio.asked.map((read) => read.host))],
    addresses: made(urlFor).map((list, i) => [...list, shareUrlFor(photos[i])]),
    fromClient: made((source) => direct.image(source)).map((list, i) => [
      ...list,
      direct.image(photos[i]).width(SHARE_SIZE.width).height(SHARE_SIZE.height).fit("crop").format("jpg").url(),
    ]),
  };
  process.stdout.write(`\n${JSON.stringify(output)}`, () => process.exit(0));
}

void main();
