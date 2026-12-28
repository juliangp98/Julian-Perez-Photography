// Studio's notice of a publish. What the site reads from Studio is kept for up
// to an hour, and so is each page made from it. This handler, in order:
//
//   1. Reads Studio, past everything kept. If it doesn't answer, neither would
//      it for the pages: nothing is touched, and Studio is answered 503 and
//      sends the notice again.
//   2. Marks for a refresh every kept answer and page that holds what was
//      published, by its tag (`revalidateTag` with "max"). A marked page still
//      answers with its old copy until a new one has been made, so none is ever
//      missing when Studio can't be read, however long until its next visit.
//   3. Answers, then opens the pages that show it (src/lib/open-pages.ts), which
//      is what makes their new copies. Any other is refreshed by its next
//      visitor, who sees the old copy that once.
//
// Two publishes a few seconds apart can leave a page made between them with the
// first one's content. The hourly refresh puts that right.
//
// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------
// 1. Generate a secret:  `openssl rand -hex 32`
// 2. Add `SANITY_WEBHOOK_SECRET=<value>` to:
//      - .env.local (for `npm run dev` + ngrok testing)
//      - the production deploy env (Vercel → Project → Settings → Env Vars)
// 3. In Sanity manage (https://sanity.io/manage → project → API → Webhooks),
//    create a webhook with:
//      - Name:        Next.js revalidation
//      - URL:         https://julianperezphotography.com/api/sanity-webhook
//      - Dataset:     production
//      - Trigger:     Create + Update + Delete
//      - Filter:      _type in [
//                       "siteSettings", "aboutPage", "categoryUmbrella",
//                       "serviceCategory", "portfolioCategory", "journalPost"
//                     ]
//      - Projection:  { _id, _type, "slug": slug.current }
//      - HTTP method: POST
//      - API version: v2024-05-01
//      - Secret:      (the value from step 1)
//
// ---------------------------------------------------------------------------
// Security
// ---------------------------------------------------------------------------
// Every request is signature-verified via `@sanity/webhook`'s `isValidSignature`.
// An attacker with the endpoint URL but without the secret can't force
// revalidation of arbitrary tags — the worst they can do is trigger 401s.
// `revalidateTag` itself is idempotent + a no-op for tags nothing is keyed
// on, so even a valid-but-spurious type (someone adds a new schema to
// Sanity before the allowlist below is updated) falls through harmlessly.
//
// ---------------------------------------------------------------------------
// Tag strategy — keep in sync with src/sanity/queries.ts
// ---------------------------------------------------------------------------
// Every GROQ fetch in queries.ts tags its result with the doc-type name. Only a
// journal post is read by itself, and that read has the post's own tag too,
// `journalPost:<slug>`.
//
// A page carries the tags of every read it was made from, so a kind's own tag
// reaches each page that shows any of it. The menu and footer show the settings,
// the services, the portfolios and the umbrellas, and the footer links to the
// journal only while it has a post, so every kind but the About page reaches
// every page.
//
// ---------------------------------------------------------------------------
// Pages opened again
// ---------------------------------------------------------------------------
// First the pages where a change is looked for first, from a hand-maintained
// map of doc-type → pages (pathsForType):
//   - serviceCategory  → also the pages of the services it shares a bundle
//                        with, whose cards show its packages' prices
// Then, for a kind every page shows (ON_EVERY_PAGE), all the rest: the site's
// own list of them (src/lib/site-pages.ts), which has the galleries the sitemap
// leaves out, and the two stored ones that aren't on it, the client galleries
// page and the one for an address no route matches. Each service's
// questionnaire is drawn on every visit, so it has no copy to refresh and is
// never opened.
//
// When you add a new schema or surface existing content on a new route, update
// this map and the tags above.

export const runtime = "nodejs";

import { NextResponse, after } from "next/server";
import { revalidateTag } from "next/cache";
import { isValidSignature, SIGNATURE_HEADER_NAME } from "@sanity/webhook";
import { originOf } from "@/lib/api-route";
import { servicesSharingBundles } from "@/lib/bundles";
import { openPages } from "@/lib/open-pages";
import { sitePages } from "@/lib/site-pages";
import type { StudioKind } from "@/lib/studio-unread";
import { readForPublish } from "@/sanity/queries";

// Doc types accepted for revalidation — mirrors the filter set on the
// Sanity side but also acts as a defensive allowlist: a typo in the
// Sanity filter (or a new schema that hasn't been wired up here yet)
// shows up as a 400 in the Sanity webhook log rather than silently
// no-op'ing.
const KNOWN_TYPES = new Set<string>([
  "siteSettings",
  "aboutPage",
  "categoryUmbrella",
  "serviceCategory",
  "portfolioCategory",
  "journalPost",
] satisfies StudioKind[]);

// The kinds the menu and footer are made from, so a change to one is on every
// page.
const ON_EVERY_PAGE = new Set<string>([
  "siteSettings",
  "categoryUmbrella",
  "serviceCategory",
  "portfolioCategory",
  "journalPost",
] satisfies StudioKind[]);

// Stored, on no list of pages: the client galleries, and an address no route
// matches, for the one page all such addresses share. A wrong one under a route
// that takes a name, such as /services, has a stored page of its own, which is
// refreshed as it's visited.
const BESIDE_THE_LIST = ["/client", "/not-a-page"];

// The pages opened first after a publish of each kind. The settings have none
// of their own.
function pathsForType(type: string, slug?: string): string[] {
  switch (type) {
    case "aboutPage":
      return ["/about"];
    case "categoryUmbrella":
      return [
        "/",
        "/services",
        "/portfolio",
        "/questionnaire",
        "/faq",
        "/sitemap.xml",
      ];
    case "serviceCategory":
      return [
        "/",
        "/services",
        "/questionnaire",
        "/faq",
        "/sitemap.xml",
        ...(slug
          ? [`/services/${slug}`, ...servicesSharingBundles(slug).map((s) => `/services/${s}`)]
          : []),
      ];
    case "portfolioCategory":
      return [
        "/",
        "/portfolio",
        "/sitemap.xml",
        ...(slug ? [`/portfolio/${slug}`] : []),
      ];
    case "journalPost":
      // `/` shows the post flagged `featured` (getFeaturedPost in
      // src/lib/content.ts), so it changes when the flag does.
      return [
        "/",
        "/journal",
        "/sitemap.xml",
        ...(slug ? [`/journal/${slug}`] : []),
      ];
    default:
      return [];
  }
}

type WebhookPayload = {
  _id?: string;
  _type?: string;
  // Projected via `"slug": slug.current` in the Sanity webhook config —
  // flat string, not the nested `{_type: "slug", current: string}` shape.
  slug?: string;
};

export async function POST(req: Request) {
  const secret = process.env.SANITY_WEBHOOK_SECRET;
  if (!secret) {
    // Deploy misconfigured. Return 500 so Sanity's retry logic + the
    // webhook attempt log both surface this loudly.
    return NextResponse.json(
      { error: "SANITY_WEBHOOK_SECRET is not configured on the server." },
      { status: 500 },
    );
  }

  const signature = req.headers.get(SIGNATURE_HEADER_NAME);
  if (!signature) {
    return NextResponse.json(
      { error: "Missing signature header." },
      { status: 401 },
    );
  }

  // Read the body as raw text BEFORE parsing. HMAC verification has to run
  // against the exact bytes Sanity signed — re-encoding through
  // JSON.parse + JSON.stringify can drop whitespace or reorder keys and
  // invalidate the signature.
  const rawBody = await req.text();

  const valid = await isValidSignature(rawBody, signature, secret);
  if (!valid) {
    return NextResponse.json(
      { error: "Invalid signature." },
      { status: 401 },
    );
  }

  let body: WebhookPayload;
  try {
    body = JSON.parse(rawBody) as WebhookPayload;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON body." },
      { status: 400 },
    );
  }

  const { _type, slug } = body;
  if (!_type || typeof _type !== "string") {
    return NextResponse.json(
      { error: "Missing or invalid `_type` in payload." },
      { status: 400 },
    );
  }

  if (!KNOWN_TYPES.has(_type)) {
    // Loud failure on a type the handler can't revalidate. Most likely
    // cause: a new schema landed in Studio without the corresponding
    // handler + queries.ts update. Log so Vercel runtime logs surface it.
    console.warn(
      `[sanity-webhook] Received unknown _type "${_type}". Add it to KNOWN_TYPES or remove it from the Sanity webhook filter.`,
    );
    return NextResponse.json(
      { error: `Unknown _type: ${_type}` },
      { status: 400 },
    );
  }

  // Studio has to answer before anything is marked.
  let published: number | null;
  try {
    published = await readForPublish(_type as StudioKind, slug);
  } catch {
    // Reported where it's read (studio-read.ts).
    return NextResponse.json({ error: "Studio didn't answer, so nothing was refreshed." }, { status: 503 });
  }

  // A post that's out keeps its old copy like any page. One that's gone, or
  // dated ahead, has to stop showing at once.
  const out = _type !== "journalPost" || (published !== null && published <= Date.now());
  const tags: string[] = [_type];
  revalidateTag(_type, "max");
  if (_type === "journalPost" && typeof slug === "string" && slug.length > 0) {
    tags.push(`journalPost:${slug}`);
    revalidateTag(`journalPost:${slug}`, out ? "max" : { expire: 0 });
  }

  // Opened once Studio has its answer, so a slow page never makes it send the
  // notice again. A post that isn't out has no page to open.
  const post = `/journal/${slug}`;
  const everywhere = ON_EVERY_PAGE.has(_type);
  const paths = pathsForType(_type, slug).filter((path) => out || path !== post);
  const origin = originOf(req);
  after(async () => {
    // The kind's own pages stay in front: a service just hidden is gone from the
    // list, and its page is there to be opened, which is what takes it down.
    // A list that can't be read, reported where it's read (studio-read.ts),
    // holds up none of them.
    const rest = everywhere ? await sitePages().catch(() => []) : [];
    await openPages(
      origin,
      [...paths, ...rest.map(({ path }) => path), ...(everywhere ? BESIDE_THE_LIST : [])],
      "sanity-webhook",
    );
  });

  return NextResponse.json({
    revalidated: true,
    tags,
    // What's opened, for Sanity's log of the attempt.
    paths: everywhere ? ["every page"] : paths,
    now: Date.now(),
  });
}
