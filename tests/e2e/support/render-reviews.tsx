// Draws the reviews section, both as cards and as the carousel, and prints
// their HTML with what was reported to Sentry on the way. The first argument
// says, as JSON, what Google answers ("google": a status and a body, or no
// status for a call that never gets an answer; left out, no key is set) and
// the reviews typed into Studio ("typed"; left out, the code's own list). Each
// is drawn `times` times, as pages are made again. Nothing leaves this
// computer: fetch and Sentry's client are stand-ins. Run with node --import
// tsx.

import { text } from "node:stream/consumers";
import type { ReactNode } from "react";
import { prerenderToNodeStream } from "react-dom/static";
import * as Sentry from "@sentry/nextjs";

type Input = {
  google?: { status?: number; body?: unknown };
  typed?: { author: string; rating: number; relativeTime: string; text: string }[];
  times?: number;
};

const drawn = async (section: ReactNode) => text((await prerenderToNodeStream(section)).prelude);

async function main() {
  const { google, typed, times = 1 }: Input = JSON.parse(process.argv[2]);
  // Before anything is imported, so the reads take the site as configured.
  process.env.NEXT_PUBLIC_SANITY_PROJECT_ID = typed ? "placeholder" : "";
  process.env.NEXT_PUBLIC_SANITY_DATASET = "production";
  process.env.GOOGLE_PLACES_API_KEY = google ? "a-secret-key" : "";
  process.env.GOOGLE_PLACE_ID = google ? "a-place" : "";

  let asked = 0;
  globalThis.fetch = async () => {
    asked++;
    if (!google?.status) throw new TypeError("fetch failed");
    return new Response(JSON.stringify(google.body ?? {}), { status: google.status });
  };
  const reports: unknown[] = [];
  Sentry.getCurrentScope().setClient({
    captureException: (err: Error, hint: { captureContext?: object }) => {
      reports.push({ message: err.message, cause: String(err.cause ?? ""), ...hint.captureContext });
      return "id";
    },
  } as unknown as Sentry.NodeClient);

  const { sanityClient } = await import("../../../src/sanity/client");
  sanityClient.fetch = (async (query: string) =>
    query.includes('_type == "siteSettings"') ? { testimonials: typed } : null) as typeof sanityClient.fetch;
  const { default: GoogleReviews } = await import("../../../src/components/marketing/GoogleReviews");

  let grid = "";
  let carousel = "";
  for (let i = 0; i < times; i++) {
    grid = await drawn(<GoogleReviews />);
    carousel = await drawn(<GoogleReviews variant="carousel" />);
  }
  process.stdout.write(JSON.stringify({ grid, carousel, asked, reports }));
}

void main();
