// Which of the site's pages analytics may count, and what a counted hit's
// addresses may carry. GA4, Vercel Analytics, Speed Insights, the router hook
// in instrumentation-client.ts, robots.txt and the specs all read this one
// rule. Pure, so the browser, the server and the specs share it.
//
// Private pages (the admin, the client portal, file links, the CMS studio and
// the client gallery) are never counted, and robots.txt disallows them: a new
// private top-level route goes in PRIVATE_PREFIXES. A form page is counted
// only when its query holds nothing a visitor typed or was sent: the service a
// service page's Inquire button names, the bundle its "Ask about this bundle"
// link names beside it, campaign tags and ad click ids. A keyed or prefilled
// link (a project key, an email, a sibling form's answers) isn't.
// A counted hit's address keeps the origin and path plus the campaign tags,
// and a referrer never names a private page or carries a query.

import type { BeforeSendEvent } from "@vercel/analytics";
import type { BeforeSendMiddleware } from "@vercel/speed-insights";
import { canonicalFileUrl } from "./uploads";

// Top-level routes that are never counted. A path is under one when it equals
// it or continues with "/".
export const PRIVATE_PREFIXES = ["/admin", "/portal", "/files", "/studio", "/client"] as const;

// Form pages, counted only when every query key is in FORM_SAFE_KEYS.
export const FORM_PREFIXES = ["/questionnaire", "/inquire"] as const;

// The campaign tags a counted address keeps, in the order it writes them.
const CAMPAIGN_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "utm_id"] as const;

// The click ids an ad's link carries. Facebook and Instagram put theirs on every
// link, ad or not. Google's newer `gbraid` and `wbraid` aren't here: a key in
// this list also counts the form pages that carry it.
const AD_CLICK_KEYS = ["fbclid", "gclid"] as const;

// What a service page's links tell the inquiry form, each a slug: the service,
// and the bundle asked about.
const INQUIRY_KEYS = ["service", "bundle"];
const INQUIRY_PAGE = "/inquire";
const SLUG = /^[a-z0-9-]{1,60}$/;

// The query keys a form page may carry and still be counted: `service` and
// `bundle` (on /inquire only, each a slug), the campaign tags and ad click ids.
export const FORM_SAFE_KEYS: readonly string[] = [...INQUIRY_KEYS, ...CAMPAIGN_KEYS, ...AD_CLICK_KEYS];

const SAFE_KEYS = new Set(FORM_SAFE_KEYS);

function under(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

// An absolute address, or null for anything that doesn't parse as one (a
// relative string among them).
function parse(url: string | URL | null | undefined): URL | null {
  if (url == null) return null;
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

// Whether analytics may count a page at this address. False when it doesn't
// parse, on a private path, and on a form path with any query key outside
// FORM_SAFE_KEYS or a `service` or `bundle` that isn't a slug on /inquire. The
// path is matched decoded, so an escaped spelling of a private or form path is
// held to the same rule (and one that can't be decoded isn't counted).
export function recordable(url: string | URL | null | undefined): boolean {
  const u = parse(url);
  if (!u) return false;
  let path: string;
  try {
    path = decodeURIComponent(u.pathname);
  } catch {
    return false;
  }
  if (PRIVATE_PREFIXES.some((prefix) => under(path, prefix))) return false;
  const form = FORM_PREFIXES.find((prefix) => under(path, prefix));
  if (!form) return true;
  for (const [key, value] of u.searchParams) {
    if (!SAFE_KEYS.has(key)) return false;
    if (INQUIRY_KEYS.includes(key) && (form !== INQUIRY_PAGE || !SLUG.test(value))) return false;
  }
  return true;
}

// Whether a visitor arrived by a link with an ad click id. Google's script reads
// the id from the live address, since a counted hit's leaves it out, and the
// first move to another page drops it, so the script can't wait there. Campaign
// tags can: a counted address keeps them.
export function fromAd(url: string | URL | null | undefined): boolean {
  const u = parse(url);
  return !!u && AD_CLICK_KEYS.some((key) => u.searchParams.get(key));
}

// The address a router transition is heading to: the raw href resolved
// against the current address, or null when it can't be.
export function transitionTarget(href: string, current: string): URL | null {
  try {
    return new URL(href, current);
  } catch {
    return null;
  }
}

// gtag's off switch for one GA4 property: while `window[gaSwitch(id)]` is
// true, gtag sends nothing for it.
export function gaSwitch(id: string): `ga-disable-${string}` {
  return `ga-disable-${id}`;
}

// An address cut to its origin and path.
export function addressOnly(url: string | URL): string {
  return canonicalFileUrl(String(url));
}

// An address cut to its origin and path, then only the campaign tags that
// have a value: exact-case keys, each once, in a fixed order. The fragment
// goes too.
export function campaignAddress(url: string | URL): string {
  const u = parse(url);
  if (!u || (u.protocol !== "https:" && u.protocol !== "http:")) return addressOnly(url);
  const tags = new URLSearchParams();
  for (const key of CAMPAIGN_KEYS) {
    const value = u.searchParams.get(key);
    if (value) tags.set(key, value);
  }
  const query = tags.toString();
  return `${u.origin}${u.pathname}${query ? `?${query}` : ""}`;
}

// The referrer a hit may carry: none stays none, another site's address is
// cut to its origin and path, and one of the site's own pages keeps its path
// only when that page may be counted; otherwise it's the site's origin.
export function safeReferrer(ref: string, origin: string): string {
  if (ref === "") return "";
  const u = parse(ref);
  if (!u) return "";
  const site = parse(origin)?.origin ?? origin;
  if (u.origin !== site) return addressOnly(ref);
  return recordable(u) ? addressOnly(ref) : site;
}

export type SpeedInsightsEvent = Parameters<BeforeSendMiddleware>[0];

// Vercel Analytics' beforeSend: no event from a page that isn't counted, and
// the campaign address on one that is.
export function vercelAnalyticsEvent(e: BeforeSendEvent): BeforeSendEvent | null {
  return recordable(e.url) ? { ...e, url: campaignAddress(e.url) } : null;
}

// Speed Insights' beforeSend: no event from a page that isn't counted, and the
// origin and path on one that is.
export function speedInsightsEvent(e: SpeedInsightsEvent): SpeedInsightsEvent | null {
  return recordable(e.url) ? { ...e, url: addressOnly(e.url) } : null;
}
