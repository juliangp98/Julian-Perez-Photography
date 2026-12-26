// POST /api/admin/save-alt: owner-only. Saves a reviewed alt-text override for
// one portfolio image, which overlays the image's own at render and survives
// re-imports, and has the gallery it's in show it within seconds. Answers
// `saved: false` when the override store isn't configured.

export const runtime = "nodejs";

import { after } from "next/server";
import { revalidateTag } from "next/cache";
import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import { defineRoute, originOf } from "@/lib/api-route";
import { openPages } from "@/lib/open-pages";
import { PHOTO_TEXT_TAG, setPortfolioAlt } from "@/lib/portfolio-alt";

const ROUTE = "admin/save-alt";

const schema = z.object({
  // The gallery it's in. A hub page open since before it was sent has none.
  slug: z.string().min(1).max(100).optional(),
  src: z.string().min(1).max(300),
  alt: z.string().min(1).max(500),
});

// Marks every page made with the saved texts, then opens this gallery's, which
// is what makes its new copy. The old one answers until then, so the page is
// never missing, Studio down or not. The text is saved by now, so a failure is
// reported and not answered: it shows within the hour all the same.
function showOnPage(origin: string, slug?: string) {
  try {
    revalidateTag(PHOTO_TEXT_TAG, "max");
    if (slug) after(() => openPages(origin, [`/portfolio/${slug}`], ROUTE));
  } catch (err) {
    Sentry.captureException(err, { tags: { route: ROUTE, stage: "refresh" }, level: "warning" });
  }
}

export const POST = defineRoute({
  route: ROUTE,
  auth: "admin",
  schema,
  rateLimit: { max: 60, windowMs: 60_000 },
  failure: { status: 500, error: "Couldn't save. Try again." },
  run: async ({ slug, src, alt }, { req }) => {
    const saved = await setPortfolioAlt(src, alt.trim());
    if (saved) showOnPage(originOf(req), slug);
    return { ok: true, saved };
  },
});
