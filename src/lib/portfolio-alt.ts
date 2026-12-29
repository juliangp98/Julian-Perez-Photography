// Persistent per-image alt-text overrides for portfolio galleries. The
// auto-generated manifest (`portfolio-manifest.ts`) supplies a baseline alt;
// these overrides, set on the admin Content page's Website copy tab and stored
// in Supabase, win at render and survive photo re-imports. Server-only
// (service-role key).
//
// It reuses the same Supabase project as the client store but is a deliberately
// separate, self-contained module so the public portfolio path doesn't depend on
// the CRM code. It no-ops cleanly when Supabase isn't configured, so portfolios
// render fine without it.

import { cache } from "react";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import * as Sentry from "@sentry/nextjs";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { reportHourly } from "./report-rarely";
import { willBeStored } from "./studio-read";
import { PhotoTextUnread } from "./studio-unread";

const TABLE = "portfolio_image_alt";
const url = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

// On every page made with these texts, for a save to mark (admin/save-alt).
export const PHOTO_TEXT_TAG = "photoText";

let cached: SupabaseClient | null = null;
function db(): SupabaseClient {
  if (!cached) {
    cached = createClient(url as string, serviceKey as string, {
      auth: { persistSession: false, autoRefreshToken: false },
      // The tag goes on the page and nothing else is asked of Next, so the
      // answer itself isn't kept: with a `revalidate` here, the hub would show
      // the old text once more after a save.
      global: { fetch: (input, init) => fetch(input, { ...init, next: { tags: [PHOTO_TEXT_TAG] } }) },
    });
  }
  return cached;
}

export function isPortfolioAltStoreConfigured(): boolean {
  return !!url && !!serviceKey;
}

// All alt overrides as { src → alt }, read once a request, and {} when the store
// isn't configured. A read that fails is reported, once an hour, and then it
// depends on who asked, as with a read of Studio (src/lib/studio-read.ts). A
// page about to be stored throws, so the last good one stays, for visitors and
// search engines alike, rather than one without the descriptions. A deploy is
// never stopped for them: its pages, and anything drawn for one visit, go
// without, each photo described as it came.
export const getPortfolioAltOverrides = cache(
  async (): Promise<Record<string, string>> => {
    if (!isPortfolioAltStoreConfigured()) return {};
    try {
      const { data, error } = await db().from(TABLE).select("src, alt");
      if (error) throw error;
      const map: Record<string, string> = {};
      for (const row of data ?? []) {
        const src = (row as { src?: string }).src;
        const alt = (row as { alt?: string }).alt;
        if (src && alt) map[src] = alt;
      }
      return map;
    } catch (err) {
      await reportHourly("The saved photo descriptions couldn't be read", {
        tags: { route: "portfolio-alt", stage: "read" },
        cause: err,
      });
      if (willBeStored() && process.env.NEXT_PHASE !== PHASE_PRODUCTION_BUILD) throw new PhotoTextUnread(err);
      return {};
    }
  },
);

// Upsert one image's alt override. Returns true on a real write, false on a
// no-op (store unconfigured) or error.
export async function setPortfolioAlt(
  src: string,
  alt: string,
): Promise<boolean> {
  if (!isPortfolioAltStoreConfigured()) return false;
  try {
    const { error } = await db()
      .from(TABLE)
      .upsert({ src, alt, updated_at: new Date().toISOString() });
    if (error) throw error;
    return true;
  } catch (err) {
    Sentry.captureException(err, {
      tags: { lib: "portfolio-alt", stage: "write" },
    });
    return false;
  }
}
