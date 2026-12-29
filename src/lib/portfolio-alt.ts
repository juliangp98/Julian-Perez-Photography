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
import { unstable_cache } from "next/cache";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import * as Sentry from "@sentry/nextjs";
import { reportHourly } from "./report-rarely";
import { settleOrThrow } from "./settle-within";
import { willBeStored } from "./studio-read";

const TABLE = "portfolio_image_alt";
const url = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

// On every page made with these texts, for a save to mark (admin/save-alt).
export const PHOTO_TEXT_TAG = "photoText";

// How long the store has to answer, as Studio has: well inside the minute Next
// gives a page, after which a deploy would stop.
const ANSWER_WITHIN_MS = 10_000;
// How long an answer is kept to fall back on before a newer one takes its
// place: as long as a page is.
const KEPT_SECONDS = 60 * 60;
// How long a page made while the store couldn't be read is kept.
const AGAIN_SECONDS = 60;

type Texts = Record<string, string>;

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

async function readTexts(): Promise<Texts> {
  const stop = new AbortController();
  const { data, error } = await settleOrThrow(
    Promise.resolve(db().from(TABLE).select("src, alt").abortSignal(stop.signal)),
    ANSWER_WITHIN_MS,
    () => stop.abort(),
  );
  if (error) throw error;
  const map: Texts = {};
  for (const row of data ?? []) {
    const src = (row as { src?: string }).src;
    const alt = (row as { alt?: string }).alt;
    if (src && alt) map[src] = alt;
  }
  return map;
}

// The last answer a page about to be stored was made with, which Next keeps
// beside the pages, for every server. Given a `fresh` one, that is kept in its
// place once the last is an hour old or a save has marked it. Given none, the
// store can't be read: the last one is handed over, null when there's none, and
// the page that asks is kept for a minute only, so it's made again soon after
// the store is back.
async function lastTexts(fresh?: Texts): Promise<Texts | null> {
  const keep = async () => {
    if (!fresh) throw new Error("The store didn't answer, so its last answer stays");
    return fresh;
  };
  // Next finds an answer by the text of the function that made it, which each
  // build may write another way, and this one is to outlive a deploy.
  keep.toString = () => "the last photo descriptions";
  try {
    return await unstable_cache(keep, ["portfolio-alt"], {
      tags: [PHOTO_TEXT_TAG],
      revalidate: fresh ? KEPT_SECONDS : AGAIN_SECONDS,
    })();
  } catch {
    // None kept, or nowhere to keep one (a script).
    return null;
  }
}

// All alt overrides as { src → alt }, read once a request, and {} when the store
// isn't configured. A read that fails, or has no answer in time, is reported,
// once an hour, and never stops a page or a deploy. A page about to be stored is
// made with the last answer in its place, so one that had the descriptions
// keeps them, for visitors and search engines alike, and a gallery opened for
// the first time has them too. Next doesn't tell a page whether an older copy of
// it exists (on Vercel it isn't told itself), so with no answer kept the page
// goes without, each photo described as it came, for a minute at a time.
// Anything drawn for one visit goes without as well.
export const getPortfolioAltOverrides = cache(async (): Promise<Texts> => {
  if (!isPortfolioAltStoreConfigured()) return {};
  const stored = willBeStored();
  try {
    const texts = await readTexts();
    if (stored) await lastTexts(texts);
    return texts;
  } catch (err) {
    await reportHourly("The saved photo descriptions couldn't be read", {
      tags: { route: "portfolio-alt", stage: "read" },
      cause: err,
    });
    return (stored && (await lastTexts())) || {};
  }
});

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
