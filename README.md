# Julian Perez Photography

The custom marketing site for [julianperezphotography.com](https://julianperezphotography.com) — a DMV-based wedding, portrait, and event photographer. Built as a replacement for the previous Adobe Portfolio site to give Julian full control over content, SEO, booking, inquiry flow, and analytics.

## Stack

- **[Next.js 16](https://nextjs.org)** (App Router, Turbopack) on **React 19** + **TypeScript**
- **[Tailwind CSS v4](https://tailwindcss.com)** with custom CSS variables in `src/app/globals.css`
- **[Resend](https://resend.com)** for every email the site sends, and for receiving client replies onto project threads
- **Cloudflare Email Routing** for the studio addresses, with an Email Worker on julian@ (`workers/mail-filing/`) that forwards to the owner's Gmail and files each email on its project's thread
- **[Supabase](https://supabase.com)** Postgres for the private client store (projects, message threads, settings)
- **[Twilio](https://twilio.com)** for optional SMS confirmations, to US and Canadian numbers (skipped when its settings are unset)
- **[Groq](https://groq.com)** (or any OpenAI-compatible provider) for the optional AI features
- **[Sentry](https://sentry.io)** for error reporting and traces, scrubbed of client details, with no Session Replay (see `SECURITY.md`)
- **[Square Appointments](https://squareup.com/us/en/appointments)** for the calls on `/book`, each opened in a new tab
- **[Pic-Time](https://pic-time.com)** for client galleries, opened from `/client`
- **Google Places API (New)** for live Google reviews, with a manual-testimonial fallback chain
- **[Sanity](https://sanity.io)** — embedded Studio at `/studio` is the runtime source of truth for journal posts, site settings, services, umbrellas, portfolios (metadata), and the About page
- **[Vercel Web Analytics](https://vercel.com/analytics)** + optional **Google Analytics 4**, on public pages only (`src/lib/recording.ts`)
- Hosted on **Vercel**

> ⚠️ This project is on Next.js 16 — APIs and conventions may differ from what's documented for Next.js 14/15. When in doubt, check `node_modules/next/dist/docs/`. See `AGENTS.md`.

## Project structure

```
src/
├── app/
│   ├── about/                 # About page (Sanity-backed singleton + fallback)
│   ├── api/
│   │   ├── inquire/           # Inquiry form POST handler (Resend + optional Twilio)
│   │   ├── questionnaire/     # Planning-form submission handler
│   │   ├── admin/ + portal/   # Session-gated CRM/portal endpoints (magic links, updates, AI tools)
│   │   ├── csp-report/        # The report-only CSP's violation reports, scrubbed, then forwarded to Sentry
│   │   ├── email/             # Resend's webhook, and mail to julian@ from the Email Worker
│   │   ├── sanity-webhook/    # HMAC-verified revalidation endpoint
│   │   ├── plan-pdf/          # A wedding or wedding films questionnaire's answers as its plan PDF (the owner's shoot plan is admin/shoot-plan/)
│   │   └── upload/            # Upload tokens for Vercel Blob (project files and questionnaire files)
│   ├── book/                  # The four calls, each at Square Appointments
│   ├── client/                # The way in for clients: their gallery and their project
│   ├── files/                 # /files/<projectId>/<key>: a project's stored file, for whoever may see it
│   ├── inquire/               # Inquiry form page
│   ├── journal/               # Sanity-powered journal (index + [slug])
│   ├── portfolio/             # Portfolio index + [category] dynamic routes
│   ├── questionnaire/         # Planning questionnaires
│   ├── services/              # Services index + [category] dynamic routes
│   ├── studio/                # Embedded Sanity Studio at /studio ([[...tool]])
│   ├── layout.tsx             # Global metadata + LocalBusiness JSON-LD
│   ├── page.tsx               # Home
│   ├── robots.ts              # robots.txt (disallows the private areas listed in lib/recording.ts)
│   └── sitemap.ts             # Visible services, galleries with something on them, the journal and its posts
├── components/                # Organized by domain
│   ├── ui/                    # Generic primitives: Button, Panel, CalloutCard, Facts, Fold, SubNav, PageHeader, SectionHeading, GroupDivider + fields/ form controls
│   ├── forms/                 # Inquiry + questionnaire forms (questionnaire/ renderer internals), new-project forms
│   ├── admin/                 # Owner-dashboard pieces; admin/ai/ holds the AI drafting tools
│   ├── portal/                # Client-portal pieces (project view, edit form, uploads, questionnaire callout)
│   ├── area/                  # What stands around the portal's and the hub's pages: header, page column, sign-in, missing and error pages
│   └── marketing/             # Public site chrome + content: Nav (nav/ menu internals), Footer, session and package cards, film tiles, galleries and their viewers, concierge
├── lib/                       # Data/content modules flat; cross-cutting clusters grouped
│   ├── content.ts             # Content for the server: Studio's, with the code's own behind it
│   ├── catalog.ts             # The code's portfolios with their Lightroom photos, behind Studio's
│   ├── studio-read.ts         # What happens when Studio can't be read
│   ├── config.ts              # Every setting the code reads (source of .env.example and docs/configuration.md)
│   ├── api-route.ts           # defineRoute(): auth, rate limit, parsing, honeypot and Sentry for JSON routes
│   ├── recording.ts           # Which pages analytics may count, and what a counted hit's addresses keep
│   ├── messages.ts            # Project message threads (client_messages)
│   ├── booking-thread.ts      # A thread read across a booking's sessions, as one conversation
│   ├── booking-money.ts       # A booking's payments, totals and the words for what it holds
│   ├── bundles.ts             # The bundles: their sessions, prices, payments and the words for them
│   ├── bundle-start.ts        # What "Start a bundle" shows and writes
│   ├── bundle-contract.ts     # The bundle contract's Booking Details, filled from a booking
│   ├── money.ts               # The one parse and format of an amount, and what reads as money in someone's words
│   ├── session-cards.ts       # A session card's starting price and picture, and how many stand in a row
│   ├── copy-rules.json        # Banned phrases for visible text
│   ├── copy-check.ts          # The check for those phrases and for em dashes, run by npm run lint and by Studio
│   ├── email/                 # sendEmail(), templates, layouts, inbound relay and webhook handling
│   ├── ai/                    # Model choice, request client, brand voice, voice samples, concierge knowledge base
│   ├── pdf/                   # Printable plan documents (wedding day / wedding films / the owner's shoot plan)
│   ├── shoot-plan.ts          # Where each answer goes on the shoot plan, and what never prints (shoot-plan-pages.ts puts one together)
│   ├── shoot-plan-files.ts    # Which of a project's files each copy of the shoot plan can hold, and which start ticked
│   ├── labels.ts              # Display labels for client-record fields (source, status, document type)
│   ├── site-settings-data.ts  # siteSettings fallback + seed source
│   ├── services-data.ts       # services fallback + seed source
│   ├── portfolios-data.ts     # portfolios fallback + seed source
│   ├── about-data.ts          # aboutPage fallback + seed source
│   ├── portfolio-manifest.ts  # Auto-generated by scripts/import-photos.mjs
│   ├── questionnaires.ts      # Planning-form schema tree, for the server
│   ├── questionnaire-rules.ts # What a form runs on in the browser: its types and rules, and which services have one
│   ├── retired-questions.ts   # The questions each form used to ask, so old answers still read in words
│   └── types.ts               # Shared types (ServiceSlug, Umbrella, etc.)
└── sanity/                    # GROQ client + queries + hand-written types
    ├── client.ts
    ├── queries.ts
    ├── image.ts
    └── types.ts
sanity/
├── schemas/                   # Studio document schemas
└── README.md                  # Content-model notes + webhook setup
scripts/                       # One file per npm script (see "Scripts" below)
workers/
└── mail-filing/               # The Cloudflare Email Worker on julian@ (forward to Gmail, then file)
supabase/
└── schema.sql                 # The one idempotent schema, for production and the tests' own store
docs/
├── configuration.md           # Every setting, generated from src/lib/config.ts
└── contributing.md            # House rules and what enforces each one
tests/
└── e2e/                       # Playwright suite (see "Testing" below); support/ holds the fake providers and fixtures
public/
└── portfolio/<slug>/          # Imported gallery images live here
sanity.config.ts               # Studio config (registers every schema)
```

## Content model

Sanity is the runtime source of truth for journal posts, site settings, services, umbrellas, portfolios, and the About page. The server reads them through `src/lib/content.ts` and `src/sanity/queries.ts`. The defaults in `src/lib/{site-settings,services,portfolios,about}-data.ts` are shown when Studio isn't set up or has nothing to give, and seed a fresh dataset (`npm run seed:sanity`). The journal has no defaults.

The menu, the footer and the forms' service lists show Studio's names, order and hidden pages too. The menu and the forms run in the browser, which can't read Studio, so the layout and each form's page hand them an address and a title for each entry (`getMenu` and `getServiceNames` in `src/lib/content.ts`) and nothing else. The footer is drawn on the server.

Portfolio binaries stay in `/public` under the Lightroom → `npm run import-photos` workflow. Sanity stores the metadata (title, slug, umbrella, description, order, hidden flag), and `src/lib/content.ts` lays `src/lib/portfolio-manifest.ts` over it at request time, so the gallery gets the cover and the full image list with no extra Sanity round trip.

### When Studio can't be read

A read that fails, or has no answer in 10 seconds, is not the same as an empty one (`src/lib/studio-read.ts`). It is reported to Sentry, once an hour for each kind of content, and then:

- **A stored page** keeps its last good copy and tries again. A page with no stored copy yet (an address nobody has opened) shows the error page until Studio answers.
- **A page drawn per visit, a form, the chat and an email** use the code's content.
- **A deploy stops**, and the live site stays as it was.
- **Start a bundle and Add a session** copy Studio's prices into a record, so they save nothing and say "Studio didn't answer, so nothing was saved. Try again in a minute."
- **Compose** says "Studio didn't answer, so prices here may be out of date.", for a draft written then too.
- **The add-ons list and the contract details** offer nothing to copy, and say so in place of it.
- **A quote's date hold** needs the service's hold days, which are only in Studio, so the send says the hold couldn't be updated.

An older answer the site still holds is used as usual, with none of the above. For a few seconds after a publish that's the one before it, on the hub too.

To add a new service:

1. Add the slug to the `ServiceSlug` union in `src/lib/types.ts`
2. Add the service entry to the `services` array in `src/lib/services-data.ts`
3. Add a matching portfolio entry to `src/lib/portfolios-data.ts`
4. Add the slug to `KNOWN_SLUGS` in `scripts/import-photos.mjs`
5. Run `npm run seed:sanity` to push the new rows into Studio

The sitemap, per-category metadata, JSON-LD, and `generateStaticParams` all derive from `getVisibleServices()` / `getVisiblePortfolios()`, so new entries flow through automatically. A gallery joins the sitemap once its page has a photo or a film on it.

## Setup

### Prerequisites

- **Node.js 24** (24.15 or later; 22.22.2 or later in the 22 line also works)
- **npm** (the lockfile is `package-lock.json`)

### Install

```bash
git clone https://github.com/juliangperez/Julian-Perez-Photography.git
cd Julian-Perez-Photography
npm install
npm run dev
```

That is a complete local setup. With no settings at all, the site runs at [http://localhost:3000](http://localhost:3000) on the hard-coded fallback content, and each integration (email, SMS, CMS, client store and portal, reviews, AI) stays off. Add settings only for the pieces you want live.

### Settings

Copy `.env.example` to `.env.local` and fill in the values you need:

```bash
cp .env.example .env.local
```

[`docs/configuration.md`](docs/configuration.md) lists every setting: what it is for, whether production needs it, and what happens without it. Both files are generated from `src/lib/config.ts` by `npm run env:docs`, so edit that file and regenerate rather than editing either by hand. Production logs any missing required setting once at boot, and the admin Links page lists them under Site services (the Projects board shows a one-line pointer to the list).

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Start the Turbopack dev server at [http://localhost:3000](http://localhost:3000) |
| `npm run build` | Production build |
| `npm start` | Serve the production build locally |
| `npm run lint` | ESLint, then the copy check (`scripts/check-copy.mjs`): banned phrases and em dashes in visible text, by the check Studio warns with (`src/lib/copy-check.ts`) |
| `npm run typecheck` | TypeScript with no output (`tsc --noEmit`) |
| `npm run test:e2e` | The Playwright suite, against fake providers and its own app server on :3100 |
| `npm run test:public` | The public pages' layout, accessibility, links, menus and footer, what they draw from Studio, and the cards, packages, films and viewers, with made-up Studio content, and what each page's scripts weigh, on :3101. With `CI=1`, also what a publish and an outage do to them |
| `npm run check:links -- <address>` | Follow a site's own links from its sitemap and list the links, pictures and page anchors that don't work. It only reads. Links that leave the site are listed and pictures kept on another site, as Studio's photos are, are counted, not checked |
| `npm run pictures -- before` | Take a picture of every page at a desktop's size and a phone's; `-- after` takes a second set, and `.pictures/index.html` shows the pairs side by side |
| `npm run emails` | Draw every email the site sends and both planning PDFs with made-up people, as `origin/main` has them and as this copy does, side by side in `.pictures/emails/index.html`. It sends nothing. `-- <commit>` compares with another commit, and `-- words <commit>` rewrites the words the emails' spec checks |
| `npm run env:docs` | Regenerate `.env.example` and `docs/configuration.md` from `src/lib/config.ts` |
| `npm run email:check` | Check SPF, DMARC, the Resend domain and DKIM, the receiving MX and the webhook, with a fix for each failure. `-- --send you@example.com` also sends a test email |
| `npm run import-photos -- --source <dir>` | Copy Lightroom exports into `public/portfolio/<slug>/` and regenerate `src/lib/portfolio-manifest.ts` |
| `npm run upload-video -- <path>` | Upload a video to a public Vercel Blob store (not the site's private one) and print its URL, for wedding films YouTube blocks for music |
| `npm run seed:sanity` | Upsert the code-owned content into Sanity |
| `npm run deps:check` | Read-only health report: outdated packages, security audit, live Groq, Sanity and Supabase checks |
| `npm run deps:update` | Apply the safe update layer: in-range bumps, same-major pins, `npm audit fix`, Playwright browsers (see Maintenance) |

## Architecture notes

### Next.js 16 gotchas

- Dynamic routes use **async `params`** — every page/route handler with `[slug]` or `[category]` destructures `await params` at the top of the function. Omitting the await is a type error in TS but a subtle render bug in JS.
- App Router only — there is no `pages/` directory.
- Dev uses **Turbopack** by default. If a package fails to resolve in dev but builds fine, check its ESM / CJS export map before chasing a Turbopack bug.
- Before writing framework-touching code, skim the relevant doc under `node_modules/next/dist/docs/`. APIs like `revalidateTag`, `revalidatePath`, and `unstable_cache` have changed between 14/15/16.

### How Studio's content is kept

Everything read from Studio is kept for up to an hour, by tag, and so is each page made from it, which carries the tags of every read behind it. Reads go to Sanity's API rather than its CDN, so the one made right after a publish sees what was published.

A page is only ever marked for a refresh, with `revalidateTag(tag, "max")`: on Vercel as on Next's own server, a marked page still answers with its old copy until a new one has been made, so none is missing when Studio can't be read. `revalidatePath` and `{ expire: 0 }` throw the old copy away, so they aren't used, but for a journal post that has to stop showing at once.

### Sanity webhook

`/api/sanity-webhook` receives signed POSTs from Sanity on every publish and verifies the HMAC via `@sanity/webhook`, so without `SANITY_WEBHOOK_SECRET` a request gets only a 401. Then, in order:

1. It reads Studio. If Studio doesn't answer, it touches nothing and answers 503, and Sanity sends the notice again.
2. It marks every kept answer and page that holds what was published.
3. It answers, then opens the pages where the change is looked for first, so their new copies are made while Studio is answering. For anything but the About page it goes on to open every page, since the menu and footer show the services, the portfolios, the umbrellas and the settings, and link the journal only while it has a post.

Setup details live in `sanity/README.md`.

## Importing portfolio photos

Each portfolio gallery resolves its images from the **first available source** (see the resolver in `src/lib/content.ts`): a Studio-uploaded Sanity `gallery[]`, else the Lightroom manifest, else nothing, and the page offers photos on request. The two image sources are never merged — a slug uses one or the other — so moving a gallery into Studio supersedes the manifest for that slug with no syncing. A future bespoke `/admin` uploader (Vercel Blob + Supabase) would slot in as a third source ahead of these without touching any renderer.

### Studio upload (preferred)

Open `/studio` → a Portfolio Category (e.g. "Weddings") → the **Photo gallery** field. Drag images in, drag to reorder (the first image is the cover unless one is picked under **Cover photo**), set alt text, and adjust the crop via hotspot. Sanity auto-generates the CDN URL, blur placeholder (LQIP), and dimensions, so the gallery, its viewer, the `/portfolio` card, and Home's Recent work all update live on publish — no redeploy. Storage rides the Sanity Free tier (100 GB assets + 100 GB bandwidth/month, hard-capped); the CDN serves resized derivatives, so per-view bytes stay small.

### Images in Studio (all surfaces)

The same upload pattern (native Sanity `image` field → `toSiteImage()` in `src/lib/content.ts` → `next/image`, with a graceful fallback) now backs **every** image on the site. All are optional and degrade to the prior state (manifest path or text-only) when unset:

| Where | Studio field | Fallback |
| --- | --- | --- |
| Home photo (top of the page, behind the menu) | `Site Settings → Home hero photo` | the headline alone, under the plain menu |
| Shared-link picture | `Site Settings → Share photo` | home hero photo, then the Weddings cover |
| Portfolio gallery | `Portfolio Category → Photo gallery` | Lightroom manifest |
| Portfolio card, and Home's Recent work | `Portfolio Category → Cover photo` | first gallery photo, then the first film's picture, else a card of words (left out of Recent work). A picked one also shows first on the gallery's page, unless that page has films and no photos |
| About portrait | `About Page → Portrait` | the words alone |
| Service hero + card thumbnail | `Service Category → Hero photo` | text-only |
| Journal cover + inline | `Journal Post → Cover image` / body images | — (Sanity-only) |

Uploading in Studio supersedes the fallback for that surface — the two are never merged, so there's nothing to keep in sync. Everything publishes live via the webhook with no redeploy.

**Batch upload + optional details.** The gallery fields render as a grid: drop or select **several files at once** and each becomes its own item, then drag to reorder. The per-photo `alt` is **optional** everywhere, and only a journal post's inline photos have a caption box, whose words show under the photo — upload a batch and publish immediately, then come back to add alt whenever. When `alt` is blank the site falls back to a sensible label (the collection/page name) so the image still has meaningful alt text.

**Generate alt with AI.** To fill alt for a batch without typing it per photo, use the **Portfolio image alt text** panel on the admin Content page's Website copy tab (`/admin/content?tab=copy`): pick a gallery, "Generate all" (or per-photo), review/edit, and Save. "Generate all" stops at the first photo it's refused on (signed out, too many requests, the provider down), says how far it got, and goes on from there on the next press. It works for both Studio-uploaded and Lightroom galleries; the saved text is stored as a Supabase override (`portfolio_image_alt`) that **wins at render** over the image's own alt and survives re-imports — no Sanity write token needed. A saved text shows on its gallery's page within seconds. Requires `GROQ_API_KEY` (vision) + Supabase configured.

### Lightroom export + script (fallback)

For any slug without a Studio gallery, photos are exported from Lightroom Classic into per-slug folders, then imported via a script that copies them into `public/portfolio/<slug>/` and regenerates `src/lib/portfolio-manifest.ts`. This path remains fully supported.

```bash
# Import everything from a source directory (one subfolder per slug)
npm run import-photos -- --source ~/Desktop/lightroom-export

# Import a single category
npm run import-photos -- --source ~/Desktop/lightroom-export/weddings --slug weddings

# Preview the changes without writing files
npm run import-photos -- --source ~/Desktop/lightroom-export --dry-run

# Also generate descriptive AI alt text for new/placeholder images (needs GROQ_API_KEY)
npm run import-photos -- --source ~/Desktop/lightroom-export --alt
```

A file named `cover.jpg` or `hero.jpg` (any extension) is promoted to position 0 and used as the gallery's cover image. Re-running the script picks up new or removed images without touching Sanity or the portfolio fallback data.

**Alt text.** Each image carries an `alt` string for accessibility and SEO. By default new images get a neutral `"<slug> photograph N"` placeholder; pass `--alt` (with `GROQ_API_KEY` set) to describe them with the vision model instead. Re-imports **preserve** any non-placeholder alt already in the manifest, so AI descriptions and hand edits survive. For per-image review after import, the **Portfolio image alt text** panel on the admin Content page's Website copy tab generates, edits, and saves alt that overrides the manifest baseline (persisted in Supabase — see the `portfolio_image_alt` table below); the override wins at render and survives the next import.

## Adding wedding films

Films are Video Entries on the `wedding-films` portfolio in Sanity Studio. Optionally mirror a film into `wedding-films.videos[]` in `src/lib/portfolios-data.ts` so it keeps rendering during a Sanity outage (then `npm run seed:sanity` — note the seed is `createOrReplace`, so Studio-only entries are wiped when you re-seed). What a film is, which ones show and in what order is decided in `src/lib/film-view.ts`, which also holds Studio's checks. A film that can't play (no address, a YouTube address with no video in it, a link that isn't https) is left off the page, and Studio won't publish the portfolio while it holds one.

**Its picture.** Upload a still as the entry's **Poster**, wide (16:9), for any kind of film. Without one, the thumbnail path is used (a file in `/public`), then YouTube's own poster frame. A video file or a link has no picture of its own, so with neither its tile says "Thumbnail unavailable", and Studio warns about it.

**The film that leads.** Set `featured: true` on the film that should lead `/portfolio/wedding-films` and `/services/wedding-films`. If more than one is featured, the lowest order number leads, then the most recent date.

**Its words.** The title can hold the film's name and the couple's with a `|` between them ("A Day in June | Robin & Sage"). The first part is the title on its tile, and the names go on the line under it with the venue and the year. The entry's **description**, when it has one, shows under the film while it plays.

Three sources:

**YouTube (preferred when the music isn't blocked):** upload as Public or Unlisted with embedding allowed, then add a Video Entry (Source Kind "YouTube") and paste any URL form or the bare video ID — the renderer extracts the ID. It plays on the page.

**A link (a film that lives anywhere else):** add a Video Entry with Source Kind "A link (opens in a new tab)" and the full https address of the page the film plays on. Its tile opens that page in a new tab. The site can't tell whether a visitor can watch it, so open it signed out first. A file in a Blob store is refused.

**Self-hosted on Vercel Blob (music-blocked films):** a film is public, so it plays from a public Blob store of its own. The site's store (`BLOB_READ_WRITE_TOKEN` in `.env.local`) is private and refuses a public upload, and no film is self-hosted yet; without a public store, a film YouTube blocks goes up as a link.

1. Re-encode to H.264/AAC MP4 if needed (browsers won't play VP9/HEVC/AV1 from a `<video>` tag):
   ```bash
   ffmpeg -i input.mp4 -c:v libx264 -preset slow -crf 22 -c:a aac -b:a 192k -movflags +faststart output-h264.mp4
   ```
2. Upload with the public store's read-write token, given on the command line (it wins over `.env.local`); the script prints the film's URL:
   ```bash
   BLOB_READ_WRITE_TOKEN=<public store token> npm run upload-video -- ./path/to/output-h264.mp4
   ```
3. Export a 16:9 still (~1280×720; Blob entries have no picture of their own), to upload as the poster or keep in `/public` as the thumbnail:
   ```bash
   ffmpeg -ss 00:01:30 -i ./path/to/output-h264.mp4 -vframes 1 -q:v 2 public/portfolio/wedding-films/thumbnails/<slug>.jpg
   ```
4. Add the Video Entry with Source Kind "Self-hosted (Vercel Blob)", the Blob URL, and the poster or the thumbnail path.

## Embedded third-party tools

- **`/book`** — links each of the four calls in `siteSettings.calls` to its own page at Square, in a new tab. Square's page is never put in a frame: there it shows no times, and any press on it opens a new tab where the visitor begins again.
- **`/client`** links to `siteSettings.clientGalleryUrl` (Pic-Time) in a tab of its own, beside the portal's sign-in. Nothing is embedded there.
- **Google Reviews** — `src/components/marketing/GoogleReviews.tsx` tries the Places API first. If the call fails or env vars are unset, it renders the reviews typed into `siteSettings.testimonials`, with the month and year each was left where that's known, no count and no average, and a link to `siteSettings.googleProfileUrl` ("All reviews on Google →"). Home, `/inquire` and `/client` show the first three with words. A typed date without a month and a year ("3 days ago") shows no date. A failed call is reported to Sentry at most once a day from each server. If both are empty, the component renders `null` so the page degrades cleanly.

## Journal (Sanity CMS)

The `/journal` section is backed by a Sanity project. The embedded Studio lives at `/studio` and is bypassed by the site's Nav/Footer so it owns the full viewport.

- **Editing**: go to `/studio`, sign in with the Sanity account that owns the project, and publish or edit any document. With `SANITY_WEBHOOK_SECRET` configured, changes appear on the site within seconds of publish. Without the webhook, a page shows an edit within the hour (`CONTENT_REVALIDATE_SECONDS` in `src/sanity/queries.ts`).
- **Schemas in Studio**: `journalPost`, `siteSettings` (singleton), `categoryUmbrella` (locked set of 4), `serviceCategory` + inline `pkg`/`addOn`/`guide` objects, `portfolioCategory` (metadata-only — binaries stay in `/public`), and `aboutPage` (singleton). See `sanity/README.md` for the rendering surface per schema.
- **No env vars set?** `/journal` renders as a journal with no post, `/studio` boots Sanity's project-connect screen, and every server page falls back to hard-coded values from `src/lib/*-data.ts`. None of this breaks the build.

### Seeding site content

The first time you connect a Sanity project — or any time you update the hard-coded defaults in `src/lib/{site-settings,services,portfolios,about}-data.ts` — push them into the dataset:

```bash
# 1. Create a write token at https://sanity.io/manage → Project → API → Tokens → +Add
#    Role: Editor. Copy the value.
# 2. Paste into .env.local:
#      SANITY_API_WRITE_TOKEN=sk...
# 3. Seed:
npm run seed:sanity
# 4. DELETE the token from both .env.local and sanity.io.
#    The runtime site never reads this value — only the seed script does.
```

The seed uses `createOrReplace` at stable `_id`s, so it's idempotent. Any editor changes made in Studio **are overwritten** when you re-seed — only run this when you explicitly want the dataset to mirror the hard-coded defaults.

## Planning questionnaires

Schema-driven planning questionnaires live in **`src/lib/questionnaires.ts`**. Each questionnaire is a `Questionnaire` → `Section[]` → `Field[]` tree. Field types include `text`, `textarea`, `email`, `tel`, `date`, `time`, `number`, `select`, `radio`, `checkbox`, and `package` (whose choices the server sets from the service's own packages, so package lists never drift from pricing). Only the server loads that file. A form's page hands the browser that one form, and what runs it there is `src/lib/questionnaire-rules.ts`.

- **Routes**: `/questionnaire` is the index; `/questionnaire/[service]` renders the form for one service in `QUESTIONNAIRES`, drawn on each visit, since what it opens with depends on the link's key and the portal sign-in.
- **Submissions**: posted to `/api/questionnaire`, validated against the schema (skipping fields hidden by `showIf`), and emailed via Resend reusing the same env vars as `/api/inquire`. Without `RESEND_API_KEY` set, submissions log to the dev console.
- **Earlier answers**: once a project has answers, its form opens with them for the client or partner signed in to the portal. From the emailed link it says only that they've been sent, and asks for what's changed. What comes in joins what's there (`mergeAnswers` in `src/lib/questionnaire-merge.ts`): only an answer the visitor changed replaces one, only a signed-in form can clear one, and files and ticked boxes sent from the link are added. The required questions and the plan PDF go by the joined answers, and the owner's alert starts with what changed. A form that opened signed in is refused once that sign-in has ended, with nothing saved.
- **A booked project keeps its date and package.** Answers sent with the link or signed in don't replace a booked project's date (when it's one day) or its package. The answers are saved whole, and the alert and the activity log say what they gave. Accepting held answers can change either, and the panel lists what would change first.
- **Drafts autosave** in `localStorage` under `questionnaire-draft-{slug}:{projectId}` on a project's form, else `questionnaire-draft-{slug}`, and clear on a successful submit. Beside each draft, `questionnaire-prefilled-{slug}[:{projectId}]` keeps the values the form was prefilled with, so a return keeps what the client changed or cleared and follows the project where it changed since (`openingAnswers` in `src/components/forms/opening-answers.ts`); when both changed, the project wins. A project's form with no draft of its own takes the service's draft once, only when its email is the project's, and removes it. A draft last changed before the project's answers came no longer counts. A form opened signed in with earlier answers keeps only what the visitor changed (`questionnaire-changes-{slug}:{projectId}`, and its send's id under `questionnaire-changes-send-{slug}:{projectId}`), never an earlier answer. The last send's id is kept beside the draft (`questionnaire-send-{slug}[:{projectId}]`) until the form is sent. The inquiry form keeps its answers and send id in the tab alone (`sessionStorage`, `inquiry-draft[-{projectId}]`), never the link's key, and what the link fills in wins over them.
- **Conditional fields** use `showIf: { id, equals }` so follow-up questions only appear when relevant, or `showIf: { all: [...] }` for one that needs several things at once. A question that's hidden decides nothing, so what follows from it hides too.
- **Prefill via URL**: query params seed initial values, e.g.
  ```
  /questionnaire/weddings?fullName=Sarah&package=Premium&eventDate=2026-08-15
  ```
  Paste this kind of link into post-booking confirmation emails so clients land on a partly-filled form.

### Adding a new questionnaire

1. Define a `Questionnaire` constant in `src/lib/questionnaires.ts` (most use the shared `yourDetailsSection` and `bookingStatusSection(slug)` as the first two sections).
2. Register it in the `QUESTIONNAIRES` map keyed by `ServiceSlug`, and add the service to `QUESTIONNAIRE_SLUGS` in `src/lib/questionnaire-rules.ts`. The type check fails with one and not the other.
3. The service page's closing block (`servicePlaces` in `src/lib/closing-places.ts`) and the index page pick it up automatically. The sitemap leaves these forms out, since they ask not to be indexed. No other wiring needed.

### Changing a question

A question's `id` never changes: saved answers, drafts, emailed links and the plan PDFs are read by it. Its label, its section and its place can.

- **Taking one off a form**: move it to its service's list in `src/lib/retired-questions.ts`, with its label, section, type and choices, any `booking`, `confidential` or `sharing` mark it had, and `prints` if it took files. Leave its line in `FORM_HOMES` (`src/lib/shoot-plan.ts`), and its line in a plan PDF if old answers should still print there. If it had to be answered, say why it went under `DROPPED` in `tests/e2e/retired-questions.spec.ts`.
- **Rewording a choice**: put the old words in the question's `reworded`, each with the choice it is now, and change the rules that name it to today's words. A choice reworded twice lists both. A package's name never goes there: packages are the service's own, and a client whose package was renamed is asked again.

## Testing

A Playwright end-to-end suite lives in `tests/e2e/`, covering the public pages and forms, the API guards (validation / honeypot / rate limit), accessibility scans via axe, and the admin + portal surfaces:

```bash
npm run test:e2e                              # full suite; boots the fakes and its own app server on :3100
CI=1 npm run test:e2e                         # the same against a production build, as CI runs it
npm run e2e:shards                            # how CI splits the spec files five ways, by measured time
E2E_FILES="$(npm run -s e2e:shards -- 2/5)" CI=1 npx playwright test   # one of CI's shards, as its job runs it
npx playwright test tests/e2e/a11y.spec.ts    # a single spec file
npm run test:public                           # the public pages with Studio on, on :3101
CI=1 npm run test:public                      # the same on a production build, with the publishing tests
CI=1 npm run test:public -- --project publishing --no-deps   # the publishing tests alone
```

The suite never reaches a real provider. `playwright.config.ts` starts `tests/e2e/support/fake-providers.mjs` (stand-ins for Resend, the AI provider, Twilio and Vercel Blob) and points the app at it, so sends, drafts, sign-in emails and stored files run their real code paths, and the suite's own Blob token means no real store is reached. Nothing reaches the live monitoring, analytics, booking calendar or galleries either: the app server runs with `NEXT_PUBLIC_SENTRY_OFF=1`, and Chromium can resolve no host but this computer (`--host-resolver-rules` in `playwright.config.ts`), whatever a spec imports; a reused server keeps its old env, so restart it after changing that file. The Blob stand-in is a private store, as production's is: it refuses a public upload with production's message, keeps each file's bytes, and answers a file read only with the suite's token, so the file route reads files the way it does in production; specs read what was "sent" through the `fakes` fixture in `tests/e2e/support/fixtures.ts`, which also provides signed-in `adminRequest` / `adminPage` / `portalRequest` and a per-test client IP. The client store is the run's own: `tests/e2e/support/store-server.mjs` starts an empty Postgres with PostgREST in front of it, which is what a Supabase project is to the site, runs `supabase/schema.sql` on it, and throws it away at the end. A spec can have it note what a page asks of it, or refuse one ask (`tests/e2e/support/asked.ts`). No run uses Supabase or needs a key. It takes Docker (the first run fetches two images), or Postgres 17 and PostgREST on your own computer (`brew install postgresql@17 postgrest`), which it uses first when both are there. With neither, the specs that need the store skip on your own computer, while under `CI=1` the run stops and says what to install. The versions are pinned at the top of that file for Docker: keep Postgres at the one the live project runs (`select version()`), and PostgREST at the nearest public release, since Supabase runs builds of its own. One difference is known: Supabase refuses an update or a delete with no `where`, and this store doesn't, so `own-store.spec.ts` reads the schema for one. Specs create the records they assert on and don't need the store empty. Locally, run one suite at a time: runs on one machine share its ports. A `test.only` fails a CI run. CI (`.github/workflows/ci.yml`) runs on every push and PR: lint and typecheck in one job, the suite against a production build in five shards at once, each on its own runner with its own build, app, fakes and store and one worker, and the public pages in a job of their own; a failing shard uploads its traces as `playwright-traces-N`. In CI a failed test in the suite gets one second try, since the runners are small and now and then slow; every test that needed it is named on the run's page with its first error (`scripts/second-tries.mjs`), and its traces are kept. Look at that list: a test that keeps turning up there has a fault of its own. After a merge, the push to main leaves both test jobs out when a pull request's run has already passed on exactly the same files (`scripts/tested-files.mjs`); if main differs at all, or GitHub gives no answer, everything runs. Locally, prefer `CI=1` for the whole suite: the dev server compiles each route on first use and can stall on a long run. The repository needs no Actions secrets, so a pull request from a fork or Dependabot runs everything too. `scripts/e2e-shards.mjs` splits the suite by spec file, so a file always runs whole, in order, in one shard, and by measured time: `tests/e2e/timings.json` holds each file's seconds and test count from CI, a file's estimate is its seconds per test times the tests it has now (the suite's average for a file not measured yet), and the longest file goes first, each to the shard with the least time so far. Each job works out the same split and runs its own files (`E2E_FILES`, which `playwright.config.ts` turns into `testMatch`), and shows the whole split on its summary page. A green shard keeps its JSON report as `e2e-timings-N` for 30 days; when the shards drift apart, refresh the timings from a green run with `gh run download <run-id> -p 'e2e-timings-*' -D /tmp/e2e-timings` and `npm run e2e:shards -- --update /tmp/e2e-timings`, which averages each file's seconds per test with the timings already there, since a slower or faster runner moves every file on it alike. The spec files of a shard share its store, one after another. A spec therefore asserts on its own stamped rows, never on store-wide totals, and a test that moves state every project shares lives in the same file as the tests that read it: the daily cron, which moves the model choice and its notice, the morning email's day, the Gmail check's marker and the file cleanup's notes, runs only in `cron-keepalive.spec.ts`, and filling the day's email-inquiry cap only in `email-direct.spec.ts`, beside the inquiries it would turn away. What the site keeps for itself in `app_settings` is the run's own too, and starts with the model choice the daily job picks from the fake catalogue (`settle-store.ts`). Shards and separate runs share nothing, so none waits for another. New code paths ship with a spec alongside them (see `AGENTS.md`).

The public pages have a second set of specs in `tests/e2e/public/`, run by `npm run test:public` (`playwright.public.config.ts`) and by CI's "public pages" job. The suite above runs with Studio off, and Studio is on or off for a whole build, so these get a build of their own that reads a stand-in: the fakes answer the site's real queries over made-up documents (`tests/e2e/public/support/studio.ts`: the content the code seeds Studio with, plus photos, films and journal posts, and a few things that differ from the code's, so a page that still shows the code's is caught). They need no database, and their run starts none. Each runs at a desktop's size and a phone's. `layout.spec.ts` checks that no page is wider than the screen, `scans.spec.ts` runs axe on every page with contrast and heading order on, `area-frame.spec.ts` opens the portal's and the hub's own header, phone menu, sign-in pages and missing pages, which need no database, `links.spec.ts` follows every link, picture and page anchor, the menus' included, `menu.spec.ts` uses the phone's menu and the computer's two lists, by mouse, keyboard and finger, `footer.spec.ts` reads the footer's two lists, `services.spec.ts` goes down a service's page, its questions and where they lead, and `problem-page.spec.ts` breaks a page and tries it again. `home.spec.ts` checks Home's photo, that the menu over it can be read over any photo, and the parts under it. `headers.spec.ts`, `session-cards.spec.ts`, `packages.spec.ts` and `films.spec.ts` check what only a drawn page can show (sizes, rows, prices on one level, words clear of each other), `galleries.spec.ts` where a gallery's photos stand, what fades up, the keyboard's way past them and what search engines are told, `menu-names.spec.ts` that the menu, the footer and the inquiry form say what Studio does on every kind of page, and `viewers.spec.ts` and `calendar.spec.ts` open, hold back, refuse and shut the photo viewer and a date box's calendar, `viewers.spec.ts` also holding what stands around an open photo, the files it comes in and what the browser's Back does. `page-weight.spec.ts` opens no browser: it adds up the compressed scripts the build lists for every page, the hub's and the portal's too, fails when a page is over its limit or has none, and holds that list to the script tags two pages really arrive with. It weighs only a production build (`CI=1`). `studio-pages.spec.ts` checks, at the desktop's size only, that Home, About, a service, the journal and a post draw Studio's own photos and words, and that a shared link shows the right picture. `hub-photos.spec.ts` opens the one page of the hub whose words depend on Studio, the Content page's Website copy tab, signed in without a database. `publishing.spec.ts` edits what the stand-in holds, sends the site the notice Studio would, and waits for the pages, with Studio slow, down and empty as well. It changes every page of the site, so it's a project of its own that runs last and by itself, and it's skipped on a dev server, which stores no pages. Naming the file runs everything else first; `--project publishing --no-deps` runs it alone. It doesn't run at all when a test before it fails, and the server prints an error for each page that can't be made again while Studio is down, as it should. A new page in the sitemap is covered as soon as `publicPaths` in `support/pages.ts` lists it, and a test fails until it does. What a scan finds that waits for its own fix goes in the `KNOWN` list in `scans.spec.ts`, one page and one rule to a line with the reason, never as a rule turned off everywhere. No picture is fetched: `support/test.ts` answers each with a made-up one of the right size, and any other outside address with nothing. Next runs one dev server to a folder, so don't run this beside the suite in one checkout. A failing CI run uploads its traces as `playwright-traces-public`.

### Dependency & integration maintenance

Monthly (or before a burst of work), run the health check and apply the safe layer:

```bash
npm run deps:check     # report: outdated packages, vulnerabilities, live service checks
npm run deps:update    # apply: in-range updates, same-major framework pins, audit fix
npm run lint && npm run typecheck && npm run build && npm run test:e2e   # verify
```

The script never crosses a major version — majors are listed for a deliberate decision (read the migration notes, or ask for a full audit). TypeScript stays at 6 until `typescript-eslint` and `eslint-config-next` accept 7, and `@types/node` stays at the Node major Vercel, CI and the Dockerfile run (24). The `overrides` in `package.json` let three lint plugins that Next's config brings run on ESLint 10, which they don't list yet; remove each once its own package does. It preserves the exact pins on `next` / `react` / `react-dom` / `eslint-config-next`, and reinstalls Playwright's browsers when the test runner moves (a moved runner with stale browsers fails every page-based spec with launch errors). The integration checks confirm Groq answers and still serves any pinned model, and that Sanity and Supabase answer. Security alerts between runs come from GitHub Dependabot (`.github/dependabot.yml`, security-only).

## Deployment (Vercel)

The site runs on Vercel. The domain's DNS is on Cloudflare.

1. Push to `main`. Vercel deploys through the GitHub integration. A deploy made while Studio can't be read stops, and the live site stays as it was.
2. Set the settings from [`docs/configuration.md`](docs/configuration.md) in **Project Settings → Environment Variables** (production and preview).
3. Connect `julianperezphotography.com` in **Project Settings → Domains**.
4. In Cloudflare, point the web records (root and `www`) at Vercel as **DNS only** (grey cloud). Proxied through Cloudflare, every request gets a Cloudflare challenge, including Sanity's and Resend's webhooks, which then fail.
5. Check after a deploy:
   - `/sitemap.xml` lists every visible service, every visible gallery with something on its page, and, once it has one, the journal and its published posts
   - `/robots.txt` is reachable
   - The LocalBusiness JSON-LD on `/` validates in [Google's Rich Results Test](https://search.google.com/test/rich-results)
   - The `/inquire` form delivers an email to the owner
   - Each call on `/book` opens its own page at Square, and Add there leads to the times, and both doors on `/client` open
   - Publishing in `/studio` reaches the site in under a second (webhook wired)
   - `npm run email:check` passes

### Email and DNS

The studio address, `julian@julianperezphotography.com` (`CONTACT_EMAIL` in `src/lib/site-settings-data.ts`), is the sender of client mail but is not a mailbox. Cloudflare Email Routing runs the mail-filing Worker on it, which forwards each message to the owner's Gmail and then files it on the site, so the root domain's MX records belong to Email Routing. Resend sends from the records on the `send.` subdomain plus `resend._domainkey`, and the inbound relay uses its own `in.` subdomain. The three never share records, so each can change without touching the others. [`docs/configuration.md`](docs/configuration.md) → "Email relay setup" has the relay steps.

### The daily cron

A Vercel Cron (`vercel.json`) hits `/api/cron/keepalive` at 11:00 UTC, which is
6 am Eastern in winter and 7 am in summer (on the Hobby plan it may fire any
time in that hour). It does seven things, in order:

1. **Keep-alive.** Supabase's free tier pauses a project after about 7 days
   without database activity, and the public site reads almost entirely from
   Sanity, so one trivial count against `client_records` resets the idle
   timer. (Supabase Pro doesn't pause, which would make this part unnecessary.)
2. **Delivery check.** Thread messages whose delivery event never arrived are
   settled from Resend.
3. **Mail from Gmail.** Mail the owner sent from Gmail as julian@ that no
   webhook filed is filed from Resend's list of sent emails.
4. **Message-IDs.** Site sends and alerts whose delivery event never arrived
   get their Message-IDs from the same list, so later mail threads under them.
5. **Morning email.** The board's Today list goes to the owner, once a studio
   day and only on days with something on it.
6. **AI model check.** The models are re-chosen from the provider's catalogue.
   When any changes, the owner gets one email with all three, and what each
   changed one was. If that email fails, the next run sends it.
7. **File cleanup.** Stored files no project or booking uses are noted with the
   day each was first found. The owner gets one email listing them once any has
   been unlinked for 7 days. Nothing is deleted until the `file-sweep` setting
   says `"on"`; from then on questionnaire uploads go after 60 days unlinked,
   and portal uploads and plan PDFs after 7. [`SECURITY.md`](SECURITY.md) →
   "Vercel Blob files nothing uses" says how to turn it on or off and where to
   read the last run.

Set `CRON_SECRET` in the project's environment variables. Vercel sends it as a
bearer token on scheduled runs, and the route rejects anything else.

**The job is watched from Sentry.** It checks in with a monitor there, called
`daily-job`, when it starts and again when it ends (`src/lib/cron-monitor.ts`),
so a day it never ran is noticed too. What each state means:

| State in Sentry | What happened |
| --- | --- |
| Okay | The job ran to its end. A step that failed on its own sent its own warning. |
| Missed | No run began within 75 minutes of 11:00 UTC. Vercel didn't start it, or the route turned it away: `CRON_SECRET` is missing or doesn't match, or the `SUPABASE_*` settings are gone. |
| Timed out | A run began and never finished. Vercel stops one at 300 seconds. |
| Failed | The database couldn't be reached, or something broke the run partway. |

The first run on production creates the monitor, and until then nothing is
watched. The day after it first ships, look for `daily-job` under Crons in
Sentry, and check that a missed or failed run emails you. The time comes from
`vercel.json`, so a new one reaches the monitor at the next run, and that first
day can read as missed. Previews and local servers never check in, and a
check-in carries nothing about a client.

### Pre-launch checklist

- Verify the sending domain in Resend and run `npm run email:check`
- Restrict the Google Places API key to Places API (New), with no application restriction (see `SECURITY.md`)
- Confirm pricing, booking status, and contact info are current — either in Studio or in the hard-coded `src/lib/*-data.ts` defaults (re-seed if you edited the latter)
- Optionally upload a **Share photo** in Studio's Site Settings: the picture a shared link shows for the home page and any page without a photo of its own. Without one it's the home hero photo, then the Weddings cover
- Run the photo importer for every slug with real galleries
- Configure `SANITY_WEBHOOK_SECRET` and register the webhook in Sanity so publishes propagate instantly

## Client portal & CRM

Inquiries and questionnaire submissions are captured as **client records** in a
free, **private Supabase Postgres** table (`client_records`) — not Sanity,
because client PII needs a private store and Sanity's private datasets are a
paid feature. Julian manages records in the **owner dashboard at `/admin`** (a
board of projects, one line each, under a Today list of what needs doing (one block per project on the board, a flat list in the email), emailed each morning it has something on it, a page per project
that follows its stage, a Content page with the call guides, email templates and collections, and a Links page with the links Julian shares with clients, the tools he works in and the services the site runs on) — the Supabase Table Editor stays available as a fallback
for complex JSONB edits.

**One row is one project; the email is the person.** A single client can hold
several projects at once — an engagement and a wedding, a maternity and a
newborn session, or a handful of unrelated shoots — so the portal opens to a
**list of that person's projects**, a card across the page for each, grouped
under Julian's photographic categories when there's more than one kind. Several sessions for one
couple (an engagement and a wedding, say) make one **booking**
(`src/lib/bookings.ts` holds its rules, `src/lib/bookings-store.ts` reads and
writes it). Each session is still a project with its own date, status,
questionnaire, people and thread address, and the booking holds its name,
Julian's notes and one conversation across its sessions
(`src/lib/booking-thread.ts`, see "Client messages"). On
the admin project page, a session's header names its booking and lists its
sessions in order (the switcher), and the Details tab's booking panel turns a
project into a booking, renames it, keeps its notes, takes a session out,
adds the client's other projects, joins another booking with the same people,
and adds a session ("Add a session": a service, a package or "Included in" one
of the booking's, an optional date and where it starts, preselected at
Contract signed when the booking's contract already covers it). In the portal
a booking is one page (`/portal/bookings/<id>`), with a section per session
and one Messages section that reads every session's thread; a session's own
address sends its owners there, and the list shows the booking as one card
with a line per session. The client or the partner can group their own
projects into a booking from the list while none of them is booked yet and
the booking holds no contract or payments of its own.

One contract and one retainer can cover a whole booking. The booking panel's
**Contract and payments** keeps the contract link, the payments, the plan
(with a package, a total and a credit), and how they'll pay, and moves a
contract or invoice up from a session. These are links, amounts and dates on
the booking's own row: nothing is charged, and a stored PDF stays on its
session (`src/lib/booking-money.ts` has the sums, `bookingPaper` in
`src/lib/bookings.ts` says whose contract and retainer a session reads). The
sessions sharing them are asked once. The booking welcome moves those still at
Booked to Contract signed, and marking a payment paid moves nothing. A client
or partner who owns every session sees the contract, payments, package, total and credit
at the top of the booking page, never the credit's note or a balance.

**Bundles** are a short fixed set of sessions sold at one price
(`src/lib/bundles.ts`). A service page shows the ones it's part of, and "Ask
about this bundle" carries the name into the inquiry and, where the project
allows it, its package. For a lead from an email or a call, open the project's
Details tab and pick the bundle under **Package** (it's offered while the
project is in no booking; the First Year Bundle is a newborn package there
already), then save. **Start a bundle** on the same tab's booking panel makes
the whole booking at once: the sessions, the total and the payments. On that
booking, **Copy contract details** copies the Booking Details to paste into the
bundle contract in Square.

To change a bundle's price:

1. In Studio, open Site Settings → **Bundles** (the First Year Bundle's price
   is on its package, on the Newborn page) and publish.
2. Fix the text that still names the old price. The Content page's Collections
   tab lists it under **Bundles to check**.
3. Change the price and payments on Square's "Bundle: …" item, which the site
   can't reach. The Collections tab shows each item's name beside its price.

A booking already started keeps its own total and payments. Running
`npm run seed:sanity` replaces Site Settings, so a bundle price set in Studio
goes back to the code's.

What a project hands over is worked out from its service and package
(`src/lib/deliveries.ts`): a full film for Wedding Films, both a gallery and a
full film for the package named exactly "Solo Hybrid", and a gallery for
everything else. Adding highlights or a highlight film moves it to Editing,
and adding a gallery or a full film moves it to Delivered once every one it owes
is on it. The email that carries one moves it the same way, counting the ones
already emailed as out, and asks for a review only when it's the project's one
delivery; with both, the review request asks after the last. The next step,
Today, the client's card and the admin search read the same rule; the next step,
and the card while the photos or the film are being edited, also count one that
went by email with no link on the project. A Solo Hybrid renamed in Studio reads
as a film alone.

Any project can hold **add-ons** (`src/lib/add-ons.ts`): what was agreed on
beside the package, picked from the service's list in Studio or written on the
Details tab's card, each with its price in words. The client sees them on the
project's page, or in the session's section of the booking page, and in the
recap or proposal email. A second photographer never does, and they're billed on
an ordinary invoice.

Clicking a project opens its page: the
client's one next step, with a button when there's something to do (`clientNextStep` in
`src/lib/next-step.ts`), the same stage tracker the admin page shows, links and
files by kind (the proposal, contract, invoice, highlights, gallery, highlight
film and full film links Julian adds, plus anything the client uploads; a film
is a link to watch it on, never a file), the project's message thread
(see "Client messages" below; it also lists events, such as a file shared, an upload, a paid invoice and the questionnaire answers coming in, and the message box, which takes formatting and links, stands over it), the plan, formatted as Julian wrote it, once the project is at Quote sent or later, how they're paying, the
matching planning questionnaire, opening with their details filled in (read on the server through the link's key, never carried in the address), limited edits
and uploads. Signing in returns a client to the page they came from; with no
page asked for, it opens their one project (or their one booking, when every
project they own is in it), or the list when they have several. A second
photographer sees a call sheet instead, with Julian as the day-of contact (his
email, and his number when `DAY_OF_PHONE` is set), and Julian can open any project as its
client sees it ("View as client"). A project can also name the client's
partner, who signs in with their own address and sees and uses the project as
the client does, except that they can't edit the client's phone; their list
has their own projects first, then the ones they're the partner on, and each
opens in the role they have on it.

The admin area is gated by a magic link to `ADMIN_EMAIL` (same mechanism as the
client portal, owner-only). Sign in at `/admin` with that email.

Each project's admin page opens on where it stands: a stage tracker, the one
next step with a button when there's something to do (`ownerNextStep` in
`src/lib/next-step.ts`, rules rather than AI), the status, the next follow-up and a Write email button.
When someone else is booked on the date or holding it, the header names them,
and a quote that still calls a wedding's date open isn't sent
(`src/lib/date-check.ts`, `src/lib/email/date-lines.ts`). A follow-up the site
set settles itself once what it waited for has happened, such as the
questionnaire coming back or the client booking; one in Julian's own words
stays until he changes it, or until an email that sets its own replaces it,
which Compose says first (`src/lib/follow-up.ts`).
Below are tabs for the overview of the current stage, the discovery call, the
message thread (with Compose in a bar on top, closed until opened, writing formatted email with named links), the files and links, and the details (the plan summary written the same way) with a dated
activity log.

How the pieces fit:

- **Capture:** `/api/inquire` upserts a record (matched by email **+ service**,
so a second service for the same person opens a second project rather than
overwriting the first; status `new-inquiry`); `/api/questionnaire` attaches the
answers snapshot to the matching project, stores the generated plan PDF to Blob,
links it, and moves a booked project on to `planning` (a prospect keeps their
place). That is for a trusted submission: one sent with the project's own key,
or by the couple signed in to the portal. Onto a project that already has
answers it joins them (see "Planning questionnaires"). Keyless answers onto a
project that already has answers are held for the owner (**Accept**, which
joins them the same way, or **Discard** on the project's Overview, and a Today
row), keyless answers onto a project with none
only fill empty fields and never move the status, and a keyless repeat inquiry
is held on the thread until **It's from <client>** confirms it. Without the
link, the forms pick the address's open project by one order (the service's,
not lost before lost, their own before one they're the partner on, Booked or
later first, newest), and the alert names the other candidates. Both are
fire-and-forget and **no-op when the store isn't configured**, so the email
flow is never affected.
- **A form sent twice:** each form keeps an id for its send (`sendId`), the
same until an answer changes, and the alert, the confirmation and the texts go
once under it (`src/lib/form-send.ts`), so a client who heard nothing back can
send again. The same questionnaire sent again without the link changes
nothing, and is held once at most.
- **Privacy boundary:** the app reaches the table only through
`src/lib/clients.ts` (server-only, service-role key). The portal reads via
the client projection — the budget, the status history (which holds the
owner's notes), and inquiry context are never selected, so they can't reach a client. It
carries the partner's address (`partner_email`) and never the Cc list
(`cc_emails`), which only the owner's full read and the thread's own read
select; the portal uses the list only on the server, to choose and label the
thread's rows. The stage
tracker's facts come from `listStageFacts`, which reads the status history,
the event date and the calls on the server, with the emails sent that
`portalStageFacts` reads and passes in, and, for a booking's session, the
booking's contract and retainer (read only for someone who owns every session),
and returns only the statuses, whether the booking is confirmed, the
discovery call's held date, the kinds of links on the project, whether the
date is still being reserved, whether the quote went out by email, which of the
gallery and the full film did, and whether the shoot is past. The
questionnaire answers are held out of the project list and added on a single
project's page: the couple's own in full, and for a second photographer only
the ones about the shoot, without the one the wedding form promises not to
share ("Anything else I should know?"). A second photographer with read access gets a
narrower projection: no package, payment method, partner's address
(`partner_email`), proposal, contract, invoice, gallery or film link. The
table has Row-Level Security enabled (the service role bypasses it
server-side; nothing else can read it).
- **Auth & ownership:** magic link. The client or the partner enters their
email at `/portal`, `/api/portal/request-link` emails a one-time signed link
(20-min TTL), and `/portal/verify` sets an httpOnly session cookie carrying the
**email** (the person), not a single record id. A Next.js 16 Proxy
(`src/proxy.ts`, Node.js runtime) gates `/portal/`* and `/admin/`*. Every
project read or write resolves the row by **(project id + session email)**,
where the email is the project's client (`email`) or its partner
(`partner_email`), each matched by its own equality query (`ownedRows` in
`src/lib/clients.ts`), never an `.or()` on an address. A project the URL names
but the signed-in person doesn't own returns not-found, so listing and linking
projects can never reach across people (no IDOR). Every session of a booking
has the same pair of addresses (the client and the partner, as a set; roles
may differ by session), checked in SQL: the functions that put a project in a
booking take the booking's row lock and refuse projects with other people, and
a change of either address changes every session in one statement. Client
grouping applies the same gate and more: every project asked must be the
requester's own open lead with no contract or invoice, a booking touched must
hold no contract, payment or terms of its own (checked again under its lock), a selection touching
two bookings or other people is refused whole (projects no longer theirs
404), the portal never ends a booking, and each grouping is noted on the
session and emailed to Julian. A Cc'd address never signs in: the sign-in lookup reads the client,
the partner and the second photographers, never the Cc list, and the
request-link answer is the same either way. The partner may edit what the
client may in the portal except the client's phone, which is dropped from a
partner's save; neither of them can change who is on the project. Starting a
project from the portal checks the session's access again first. Tokens +
cookies are signed with `AUTH_SECRET` via `jose`. The key on a project's form links (the questionnaire, and the inquiry form for a project with no service) is an HMAC of the project id with the same secret (`src/lib/form-key.ts`).

### One-time setup

1. **Create a free Supabase project** at [supabase.com](https://supabase.com).
2. **Create the tables**: Supabase → SQL Editor → paste and run
   [`supabase/schema.sql`](supabase/schema.sql). It is idempotent, so the same
   file brings an older table up to date. The tests run it on their own store.
3. **Copy the keys.** The dashboard's green **Connect** button surfaces both,
  or use Project Settings (gear, bottom-left):
  - **Project URL** (`SUPABASE_URL`) — Settings → **Data API** (e.g.
  `https://<ref>.supabase.co`).
  - **Secret key** (`SUPABASE_SERVICE_ROLE_KEY`) — Settings → **API Keys**.
  Newer projects show a **Secret** key (`sb_secret_…`); older ones have it
  under the **Legacy API keys** tab as **`service_role`** (the long `eyJ…`
  JWT). Either works — it's the full-access backend key. **Not** the
  `anon` / publishable key.
4. **Generate the sign-in secret.** This is not a Supabase value: run
   `openssl rand -hex 32` and use the output as `AUTH_SECRET`.
5. **Set the admin email** — `ADMIN_EMAIL=you@example.com` (the address you'll
  sign into `/admin` with; comma-separate for more than one owner).
6. Add `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `AUTH_SECRET`, and
  `ADMIN_EMAIL` to `.env.local` and to Vercel → Environment Variables (server
   scope; **no** `NEXT_PUBLIC_` prefix on any of them).

After setting the env vars, restart `npm run dev`, submit a test inquiry on
`/inquire`, then sign in at `/admin` with your `ADMIN_EMAIL` and confirm the
record shows up in the Projects overview. Until these settings are set, capture
and the portal stay off and the rest of the site is unaffected.

## Client messages

Every email the site sends a client, and every reply, lives on the project's thread: the **Messages** tab of `/admin/projects/[id]`, and in the couple's portal what passed between them and Julian (`src/lib/message-visibility.ts`): the client's and the partner's own portal posts, inquiries and mail from their addresses, mail from someone on the Cc list that the client or the partner was on, and what Julian sent them, including mail he filed from Gmail when the client or the partner was in its To or Cc (filed mail with no recipient recorded stays hidden). Who wrote is read from each row's sender against the project as it is now, so someone taken off the project stops counting and their rows stay on the owner's thread only. Anything held for review, mail Julian files from anyone else (a venue, a second photographer, a Cc person's mail the couple wasn't on), and his own mail that didn't reach the couple stay his alone; only the client's and the partner's own writing counts as the client writing. The owner's thread marks these "Not shown to the client", and every row with recipients recorded carries a "To: … · Cc: …" line. The client's answer to a people notice (below) stays out of the partner's portal. A link in a message reads as words, not an address: one to the site itself by its name (the portal, the questionnaire, a project's file by its kind, the Studio's calls, review page and sample gallery; `siteLinkWords` in `src/lib/project-links.ts`, matched by exact host), and any other with its host, email address or phone number after its words, muted, whoever wrote it (`RichText` in `src/components/ui/RichText.tsx`). An older text row reads the same way: a site address by its name, any other bare address as its host, and Gmail's "words <url>" as its words with the host linked after them. Email to clients shows the words alone, and the owner's alerts show a client's links with their hosts. Every send goes through `sendEmail()` in `src/lib/email/send.ts`. Inbound mail and delivery events arrive at `/api/email/webhook` and are handled in `src/lib/email/relay.ts`; `src/lib/messages.ts` reads and writes the threads (`client_messages`).

- **People on a project.** Beside the client, a project can save a partner (`partner_email`) and up to five addresses on its Cc list (`cc_emails`, `CC_MAX` in `src/lib/people-limits.ts`), on the Details tab's "Who gets the emails" card (`/api/admin/people`). The partner is in To beside the client on every Compose send and relay, writes on the thread as the client does, and signs in to the portal with their own address; the card's **Send sign-in link** emails them a one-click link to the couple's project (20 minutes) from noreply@, with the project's reply address as Reply-To. The Cc list is copied on the same sends, its replies are filed on the thread, and it has no portal access. One address has one role on a project: the partner, the Cc list, the client's address and the second photographers each refuse the others' addresses, and the partner and the Cc list also refuse the studio's own addresses and domains and the thread addresses (`peopleRefusal` in `src/lib/project-people.ts`). While a project is a surprise proposal whose day hasn't passed, its partner is left out: none can be added or invited, and one already saved gets no email and sees nothing in the portal (`mailPeople` and `surprisesAmong` in `src/lib/bookings-store.ts`). Saving a partner or a Cc address emails the client a note on the thread naming the address and what it gets (never the partner's name, which a form can write), and every change is noted in the activity log. The Cc list changes only through two SQL functions (`add_cc`, `remove_cc`), one statement each, so two saves at once can't overwrite each other.
- **Sending.** Mail to clients on a project's thread comes from `Julian Perez <julian@julianperezphotography.com>`, and the site's alerts to the owner from noreply@ on the same domain (`resendFrom` and `alertsFrom` in `src/lib/email/email-helpers.ts`). Mail with no thread row (the portal sign-in link, a collaborator's invite, the partner's portal invite) comes from noreply@ too, so a copy of it sent back in can't pass as the owner's own writing. A send on a project uses the reply address `reply+<token>@<RESEND_INBOUND_DOMAIN>`, so replies come back to the site. A Compose send and a relay go To the client and the partner and Cc the project's Cc list, as bare addresses (`threadRecipients`; a release goes to the people it was held for, below); one To goes as a string and a send with no Cc carries none (`addressed` in `src/lib/email/addressing.ts`), and under the safety redirect a preview goes to the redirect address alone, its Cc and Bcc dropped. Compose shows the To read-only and starts the Cc from the saved list, which can be changed for one send; an address added there can be kept on the project (**Keep <address> on this project**, confirmed before the send and saved after it, with the client's note), and one that isn't kept has its replies held. A second photographer can be copied once, never kept. A send with anyone in Cc (Compose, a relay, a release) carries the project's form links without their key (`withoutFormKey`), so the forms open empty for everyone on it and the couple gets the filled-in questionnaire in their portal; Compose then fills templates from the unkeyed token set, which never promises a filled-in form, and the key comes off the links in the HTML as well as the text. Compose writes formatted email (bold, italics, underline, lists, quotes and named links, in `RichTextField`): a template's link tokens arrive as named links ("Your proposal", words from `LINK_WORDS` in `src/lib/labels.ts`), the route cleans what the browser posts and derives the text itself (`cleanWrittenHtml` in `src/lib/email/mail-html.ts`), and the email's HTML part is that body in the branded layout while its text part reads each link as "words: address" on a line of its own or "words (address)" inside a sentence. Compose's Copy puts the subject and body on the clipboard as HTML and text. The people notice goes to the client alone, and confirmations go to whoever submitted the form. Each send records Resend's id, the To and Cc it was meant for, and the Message-ID Resend reports for it (from the `email.sent` or `email.delivered` event, or the daily check). Every send carries the site's marker header (`X-JPP-Sent-By`) and the `sent_by=site` tag (`SITE_SEND_TAG`), the one marker Resend's sent side shows, which tells a site send from the owner's own mail from Gmail (below), and none goes to the site's own reply addresses in To, Cc or Bcc. A send with an idempotency key goes once: a row already holding the key means it went, and Resend's answer to a key reused with another body reads as already sent. Resend sends a delivery event per recipient, naming that recipient alone: a send with one recipient takes the event's status, and one with several never hides a delivery (a delivery to anyone wins, a failure sets the status only while nothing better is known, and each failure adds a note naming who it didn't reach, through `note_delivery`). An event about the owner's own copy changes nothing, and a bounce or suppression there goes to Sentry. A bounce or a spam complaint emails the owner once per address, and an address Resend won't send to emails him once per project when it's the client's, the partner's or on the Cc list. A daily check settles any message whose event never arrived; it never marks a send with several recipients (or a Compose send, with the owner's copy beside it) bounced, and leaves it sent with a note.
- **One conversation per project.** Every project email goes out as "Re: <thread subject>", the first subject of the current conversation (`threadSubject` in `src/lib/email/thread-mail.ts`; blank subjects, answers to the site's alerts, replies to a confirmation or a people notice, and anything under the partner invite's subject don't set it). Compose shows it read-only, with a **New subject** switch that sends under the template's or a typed subject and starts a new conversation; with no thread subject yet, Compose asks for one. Relays, the AI drafter's replies, confirmations once the thread has a subject (a project's first keeps its own) and the alerts that carry the people's messages use it too. `In-Reply-To` and `References` are built from both id columns: `message_id` (every message the couple can see, including the owner's Bcc copy of a Compose send) and `owner_message_id` (the owner's own original behind a relay, and the alert about each reply or portal post from the people on the project), so the couple's mailboxes and the owner's Gmail each find a message they hold. In-Reply-To is the newest id the client holds (one from the client's address, or one whose To or Cc names it). Another sender's Message-ID (a venue's, a stranger's, a second photographer's, a held reply's own, or a Cc person's from mail the couple wasn't on) never travels in mail to the couple, and a send with anyone in Cc carries only the ids the site and the owner made, so the couple's own Message-IDs never reach a Cc mailbox (a project's first send, with none of those yet, uses the others). When the thread's newest send hasn't reported its Message-ID yet, the newest one that has is used (Resend's get never carries one), and the daily check fills it in from Resend's list. Compose Bccs the owner at `INQUIRY_TO`, else the contact email in Sanity, the same mailbox the alerts go to; relays, confirmations and alerts carry no Bcc.
- **A booking is one conversation.** A booking's sessions share one subject and one set of message ids, read across their threads (`readThreadRows` and `listBookingMessages` in `src/lib/booking-thread.ts`), so a send on the wedding answers what the client last wrote on the engagement, and a **New subject** on either starts a new conversation for both. Each session keeps its own thread address, people, Cc list and records: a send goes to its session's people with its session's reply address, and is recorded there. Every message is judged by the people of the session it's on, so someone on one session's Cc list is a stranger on another. A reply files on the session it answers (its In-Reply-To, before any other id), and mail that names no message files on the current one of the sessions its writer or recipient is on. An alert about a booking's message opens with a line naming its session ("Session: <name>, in <booking>."), and a second photographer's conversation stays with their own session. With anyone in Cc, a send carries no session's form key. A session whose client or partner no longer matches the others is left out of the shared conversation, with a warning in Sentry. A page that shows a booking reads its rows once and passes them on; a send, a relay and an alert each read their own, as things stand when they go. When the booking can't be read, nothing goes out under a subject guessed from one session.
- **Replies.** Mail to reply+ is read from Resend with its whole From line and Resend's own DKIM and DMARC result, and, for a sender the site knows, its From fields counted from the raw copy. A sender the site knows (the client, the partner, someone on the Cc list, a second photographer, the owner) is verified only when DKIM or DMARC passed and the From line names one sender, the one Resend reports (`senderVerdict` and `singleSender` in `src/lib/email/inbound.ts`); who they are is read from the project as it is now (`personFor` in `src/lib/project-people.ts`). The partner's mail is read as the client's. A verified client's or partner's reply is filed on the thread, shows in the couple's portal, counts as the client writing, and is forwarded to the owner (`INQUIRY_TO`, else the contact email, `julian@julianperezphotography.com`, which Cloudflare Email Routing delivers to his Gmail) in the same Gmail conversation, as "Re: <thread subject>" from `"<name> via the site" <noreply@…>` naming whoever wrote, with the reply address as Reply-To and the reply's files attached. Answering from Gmail goes back through the site and reaches the people from the studio address, on the thread, and each such alert ends by naming who an answer reaches. The inquiry and questionnaire alerts work the same way once the submission is on a project. Their Reply-To is the project's reply address. Their footer names who an answer reaches, and says to add anyone else under Who gets the emails rather than copy them in Gmail, since a Gmail Cc or Bcc would get the whole alert, an inquiry's assessment included. An alert also names anyone else booked on the form's date or holding it. A repeat inquiry's row keeps its alert's id, so an answer to that alert after the row moved to another project isn't sent. Without a reply address (no project saved, or none set up), the alert replies straight to the client, and its footer names what to take out of the quote when the alert holds it: the line on who else is on the date, the assessment, the project links, a questionnaire's file links. A reply from either of them that isn't verified is held for the owner: its alert opens "[Unverified]", its From reads "<name> (unverified) via the site", and replying still reaches the couple at their saved addresses. Until he presses **It's from <name>** on the thread it stays out of the portal and the AI drafter, Today shows "<first>'s reply is held, check it's theirs", and the project's next step reads "Check <first>'s held reply" (both name the client, whichever of the couple wrote). A Cc person's reply gets the same check, and its alert joins the same conversation, from "<address before @> via the site" with the reply address as Reply-To; it shows in the portal only when the client or the partner was on it, and never counts as the client writing. The client's answer to a people notice is alerted as an answer to that note, with a line to take the address off first if they shouldn't get the answer. A second photographer's message gets the same check and its own Gmail conversation, with Reply-To their stored address, and stays the owner's even once confirmed. Mail from an address not on the project (a one-off Cc from Compose included) is held, alerted as "[Held for review]" with no Reply-To, and never reaches the client. The token of any sign-in link received mail quotes is replaced before the mail is stored or alerted (`withoutSignInTokens`), so a partner's answer to their invite never carries a live link onto the thread. Out-of-office replies, and mail the site sent itself (its marker header, its senders, or the Message-ID of one of its sends), are filed and go nowhere.
- **The owner's answers from Gmail.** A reply from any of the owner's addresses (`ADMIN_EMAIL`, the contact email, `CONTACT_EMAIL`, `INQUIRY_TO`) gets the same check, and the people rule decides where it goes (`ownerReply` in `src/lib/email/relay.ts`). Sent to reply+ alone, it is relayed under the thread subject To the client and the partner and Cc the Cc list. One that already reached some of the people goes to the rest, and its row says who had it from Gmail. One that reached the client and the partner both (a reply-all), or that had reply+ only as a hidden copy, is filed ("Filed from Gmail") instead of relayed, so nobody on the Cc list gets a copy addressed only to them. One that also went to someone not on the project is filed, never relayed, and when it left out the client or the partner his notice says so and to write it in Compose, which sends to both. An unverified one is held for Release when it would be relayed, and filed for him alone otherwise. **Release to <names>** sends a held one only to the people it was held for who are still on the project at that address, and names under the button any address that isn't; with none of its To left there's no Release, and he writes it in Compose. A hold from before the people rule releases to the client's current address alone, as it promised. The quoted history is cut before anything is sent (Gmail and iPhone attributions in English, Spanish and Portuguese, Outlook's "From:" and "De:" blocks, and any header naming noreply@); a reply that still quotes an alert after that is never sent, and reads "Not sent" with a note to write it in Compose. Anything not sent as written gets one notice email, "About your reply on …", saying why.
- **Files.** Files sent to reply+ are read from Resend into memory when they travel on, and never stored. The owner's files go to the people with the relay; a verified client's, partner's, Cc person's or second photographer's are attached to their alert; a held sender's are named in the alert and sent to the owner once he confirms the message; a stranger's are only named. A blocked file type, or more than 29 MB in all, can't go by email: the reply reads "Not sent" and names the file. Mail to the owner carries at most 18 MB of files (`OWNER_FILES_MAX_BYTES`), since Cloudflare Email Routing takes 25 MiB once they're encoded; above that the alert names them. Images the HTML shows (a signature logo) are left out, except one over 100 KB in mail from anyone but the owner, which is likely a photo and travels as a file. The owner's own reply with files and no text above the quote goes as "Attached: <files>."; one that would have gone to the client with only a pasted image over 100 KB, or with text inside or below the quote (whatever stands above it), is not sent, and he gets a notice. Resend keeps received files for 30 days, so a held reply with files can't be released after that.
- **A Bcc to reply+.** A copy with reply+ only in Bcc is filed only when Resend reports that address in the received email's `bcc` or `received_for` field; when it reports neither, the copy isn't filed at all. To be sure a Gmail answer lands on the thread, put reply+ in Cc, or forward it to the project's `log+` address.
- **Mail to julian@.** The Email Worker forwards every message to the owner's Gmail first, then hands it to `/api/email/direct` (`src/lib/email/direct.ts`), which files it as "Email to julian@", with its To and Cc. After the filing address and the messages it answers, the project is, in order: the sender's open project (their own before one they're the partner on); a project whose client or partner the mail copies in; the one open project whose Cc list holds the sender (or, with none open, the one lost one); then the sender's newest project of any status, their own before one they're the partner on. The sender's own address in To or Cc is passed over, so copying themselves changes nothing. Someone on an open project's Cc list who copies its client or partner is filed on that project, unless they have an open project of their own. Someone on several open Cc lists, or only on closed projects' lists, isn't filed (Gmail has it), and someone on a Cc list never starts a new inquiry. Every lookup by address is an equality query or a quoted array filter, never an `.or()`. An address from the mail that isn't plain is never looked up. A sender whose address isn't plain is filed only by the filing address, a message it answers, or a client or partner it copies in, and is otherwise turned away as having no sender, so it never starts a new inquiry. Mail from the client's or the partner's address reaches the couple's portal and counts as the client writing on Today when Cloudflare's own sender check passes; otherwise it's held for the owner, shown on Today and the project's next step as a held reply, and joins the conversation once he confirms it on the thread. Anyone else's mail filed on a project stays the owner's alone, except a Cc person's that the client or the partner was on, which the portal shows. A stranger's email starts a new inquiry only when it passes strict filters: a verified sender writing fresh to julian@ about photography, without a sales pitch or a page of links, and at most five a day. The email itself is filed on the new project's thread as its founding message, so the first answer from Compose, a relay or a draft reads "Re: <their subject>" and threads under it in their mailbox. It doesn't count as the client writing (`isFoundingRow` in `src/lib/message-visibility.ts`, and the view): Today and the project's next step read "New inquiry" until someone answers. The same email handed over again files nothing more, and a hand-over that failed after the project was made is filed by the Worker's second try. Lists, automatic replies, machine senders, the site's own mail and the owner's are left alone, as is a From line mail readers could read differently (a comment after the address, say). Archiving a project keeps its client's mail off Today. A lead that wasn't made a project is added by hand, and its email forwarded to the new project's filing address. Nothing is sent in answer.
- **Portal.** The client and the partner read the thread and write on it from their project page. A post is filed under its poster's address, so the alert names whoever wrote and the thread reads "You" on the reader's own rows, the other of the couple by first name and a Cc person by address. The Cc list has no portal, and collaborators don't see the thread. A portal post's alert joins the project's Gmail conversation, with the reply address as Reply-To. The box has Compose's toolbar and "Help me write this", and a post keeps its formatting: the route cleans it, derives its text, and stores both (`body_html` beside `body_text`).
- **Mail from Gmail.** Mail the owner sends from Gmail as julian@ goes out through Resend's SMTP, which makes one Resend email per recipient (a copy, with its own Resend id and Message-ID and that one address in To, so To, Cc and Bcc can't be told apart), every copy carrying Gmail's own id in `X-Gmail-Original-Message-ID`. A copy from one of the owner's addresses with that header and no `sent_by` tag is his; the site's own sends carry the tag and never the header. Each copy's `email.sent` event files it (so the webhook must send `email.sent`, and `npm run email:check` fails without it; `src/lib/email/gmail-filing.ts`, its pure part in `gmail-match.ts`) on one row for the whole email, "Sent from Gmail" (kind `gmail`), keyed by Gmail's id: the first copy that files writes it from Resend's get, every later copy is added to it in one statement (`add_gmail_copy`), and its recipients read as one "Sent to" line. The project comes from the reply's own ids first (In-Reply-To, then References, matched against every message's ids and every copy's), then from each recipient in turn: the client or the partner on an open or lost project (with several, the one whose thread subject is the send's, else the first of their own open projects, the open ones they're the partner on, then the lost ones), one open Cc list (several go by subject, and with no match that recipient is passed over), else, as a past client on no open or lost list, their newest closed project. Mail to nobody on a project (a vendor, a friend, the owner's own addresses, a second photographer) isn't filed, and the copy of a Gmail email that went to a project's reply+ or log+ address is that path's. When that path files the owner's answer (on reply+, or written to log+), the filed row takes the gmail row's key, so the two meet whichever comes first and the email is one row. Sent to several projects' addresses, it is a row on each of them. An answer on a thread with someone in Bcc is relayed without them once the gmail row shows their own copy went; before that row is there, or when it notes a failed copy, they get the relay too. A relayed, held or failed answer keeps its own key, so the copies that went straight to people are filed by the webhook as a gmail row beside it; the daily check leaves any email with a copy to a thread address to that path. An automatic reply is kept as a dropped row that never counts. A gmail row is the owner's alone, never in the portal or View as client, and counts as him writing when one of its copies went to the client or the partner. Each copy's delivery events name its one recipient: the row reads delivered once any copy is, and a copy's bounce, complaint or suppression adds a note naming the address and alerts him once. The cleaned HTML of mail written in a mail client (a gmail row's, replies on reply+, mail to julian@, the relay of his answer) is kept beside its text in `body_html` (`cleanMailHtml` in `src/lib/email/mail-html.ts`: allowlisted tags and absolute links only, the quoted history and sign-in tokens removed), never shown as raw HTML; Compose sends and portal posts keep theirs too (`cleanWrittenHtml`). The thread draws a row from its HTML, through React elements, only when the HTML's text holds no quoted history (`stripQuoted`), and otherwise from its text, so an Outlook or Apple Mail quote the stored text already lost never shows. The daily cron files what no webhook did: it walks Resend's list of sent emails back to an hour before its last complete pass (at least two days, at most 30), at most two Resend calls a second, 100 gets and 120 seconds a run, and reads a copy only when its email went to someone on a project and no row holds it yet; the first run after a deploy looks back the full 30 days. The same walk fills in the Message-ID of any site send or alert that no event brought, since Resend's get never carries one. For mail from the personal Gmail, forward it to the filing address shown under the project's thread (`log+<token>@...`), or CC that address when answering, as before: it is filed with its original sender, To, Cc and date, and nothing is sent. A forwarded email the project has already isn't filed again; one the owner sent from Gmail, which only he saw on the thread, then shows in the couple's portal when it's that email word for word and went to those of the two the forward names (`src/lib/email/forwarded.ts`). Otherwise it stays his alone.
- **The Messages tab.** Each message is a row: sender, kind, time and status on one line, recipients and a snippet of its words under it, and the full message when opened, formatted as it was written. The newest message, the one Reply answers and any waiting on Confirm or Release start open, and **Expand all** opens the rest. Between the messages sit one-line **events** (`src/lib/thread-events.ts`): a document Julian shared, a file the couple uploaded and who, an invoice paid, the questionnaire answers coming in (`questionnaire_at`) and each stage move, which only the owner sees. **Filters** (`?show=client`, `julian`, `others`, `automatic`, `attention`) narrow the list with counts. **Reply** opens Compose on the message the draft would answer and puts the cursor in the body. Confirm, Release and Move report on a status line at the top of the thread. Beside it are a **Thread summary** (see "AI features") and the filing address, which on a phone come first and last. On a booking's session the tab shows every session's messages and events, each with its session's name after the time. Confirm, Release and Move act on the session a message is on, and **Reply** opens Compose on the session the client last wrote on, the same one Today's reply row and the next step name. Held mail and the emails already sent count for their own session alone.
- **Moving a message.** On the owner's thread, **Move** puts a message filed on the wrong project on another (`/api/admin/messages/move`, `src/lib/message-move.ts`): mail in (a reply, mail to julian@) and the owner's filed mail (from Gmail or log+) to any project, a portal post or a repeat inquiry only to a project whose client or partner wrote it, and the site's own sends never. One guarded update moves it, its status and every other column unchanged, each project gets a note naming the other, and nothing is sent. Later mail to julian@ that answers it follows it; mail to the old project's reply+ or log+ address stays there, and the owner's answer there to a moved message's alert is never relayed to the old project's people: it is recorded as a failed relay naming where the message went, his notice says the same, and a held one's Release answers 409. Between two sessions of one booking the people are the same, so an answer to a moved message's alert still goes. **New project from this message**, on an email someone sent to the project that wasn't dropped, starts a new inquiry for its sender (source email, their name from the From line, the message as the inquiry), moves the message there and saves the assessment, sending nothing; a studio address or one that isn't one plain address is refused, a second press makes no second project, and it counts toward the Email Worker's five inquiries a day.

Setup is in [`docs/configuration.md`](docs/configuration.md) → "Email relay setup" and "Mail to julian@". Run `supabase/schema.sql` first: it creates `client_messages` and the columns the conversation needs (`owner_message_id`, `owner_resend_id`, `cc_addr`, `single_sender`), the people columns (`partner_email`, `cc_emails`), the functions that change the Cc list and note a delivery (`add_cc`, `remove_cc`, `note_delivery`, executable by the service role only), the columns mail from Gmail needs (`body_html`, and `copy_resend_ids` and `copy_message_ids` with their indexes, which `note_delivery` and the reply lookups read too) and `add_gmail_copy` (service role only), and the `client_last_contact` view Today reads, which counts the partner's writing as the client's and a gmail row that reached the client or the partner as the owner's, and leaves out an emailed inquiry's founding message. Before the conversation's columns exist, sends, relays and alerts still go, `References` comes from `message_id` alone, and a held reply can't be confirmed yet. Before the people columns exist, sign-in, the portal, Compose (to the client alone), relays, alerts, the Worker, Today and both forms work as before, matched by the client's address alone; the people card answers "Run the people SQL first.", Compose's Keep reports the same once the email has gone, and a delivery event on a send with several recipients takes the one-recipient update until `note_delivery` exists. Before the Gmail columns exist, Move works, filing mail from Gmail and its daily check wait, the reply+ and log+ paths keep their mail keys, and `body_html` isn't written. Before the held-answers columns exist (`questionnaire_pending*`, `hold_answers`, `take_held_answers`), a keyless questionnaire onto a project that already has answers fails to capture: the answers are only in the owner's alert, and the plan PDF is discarded. Until `RESEND_INBOUND_DOMAIN` is set, sends are still recorded on the thread and replies go straight to the owner's inbox. The same file adds `plan_summary_html`, the plan summary as formatted; before it exists, saving Details keeps the plan's text and drops its formatting.

## AI features (admin drafting and public concierge)

Every AI feature runs on one setting, `GROQ_API_KEY` (server scope, never `NEXT_PUBLIC_`). Create a free key at [console.groq.com](https://console.groq.com). Groq is the default because its API doesn't train on what it receives, which is what makes prompts with client details acceptable. Any OpenAI-compatible provider works through `AI_BASE_URL`; keep to providers that don't train on prompts for the drafting tools. Without a key, admin panels hide their AI buttons, and no page shows the chat or a way into it.

**Models choose themselves.** `src/lib/ai/models.ts` reads Groq's live catalogue, ranks models by family, and test-calls one before adopting it. The fallback comes from a different family, so one retirement wave can't take out both, and the vision model must pass an image test. The choice is stored in `app_settings`. The daily cron re-checks it and emails the owner when it changes, and a call to a retired model falls through to the fallback, then to a fresh pick. `AI_MODEL`, `AI_FALLBACK_MODEL` and `AI_VISION_MODEL` are optional pins that win while the provider still serves them.

Groq's free tier has a tokens-per-minute ceiling. The public concierge uses the most, so its knowledge base (`src/lib/ai/concierge-kb.ts`) stays under a character budget. Heavier use needs Groq's Dev Tier or another provider through `AI_BASE_URL`. More design detail is in `CHANGELOG.md`.

- **Discovery calls.** The project page's Call tab (`?tab=call`) holds the call guide for its kind of shoot (`src/lib/discovery-guides.ts`, six families on one shared framework), an answer box under each question and free notes, all autosaved (signed out partway, the page says so, and the notes stay on screen and save by themselves once you're signed in again in another tab), the facts including whether anything else is on the date (a clash is named in the project's header), and, with AI, the guide fitted to the client and a summary drafted from the notes. The summary's first save moves a lead to In conversation and, unless a quote has gone out or the project is closed, sets a follow-up to send the recap, or the contract and invoice, then marks the call held; saving it again changes only the summary.
- **Shoot plan.** "Shoot plan (PDF)" on a project's Overview draws Julian's own plan for the day, for any service, from the project, the questionnaire, the discovery call and the prep brief (`/api/admin/shoot-plan`, `src/lib/shoot-plan-pages.ts`). It is made fresh each time and kept nowhere. Untick "Include the call and my brief" for a copy to hand a second photographer, which leaves out the call, the brief, the package and how to reach the couple. No question about money is printed on either, and an amount said on the call or in the brief is left off, but what the client wrote on the form prints as written, so it's skimmed first; a surprise is said first on both, and lines beside the button say what was left off. A new question on a form or a call guide needs a home in `src/lib/shoot-plan.ts`, and a test fails until it has one. "Maps and pictures" under the button lists the project's maps, timelines, moodboards, general files and the pictures sent with the questionnaire, the useful ones ticked. Maps and timelines print a full page each at the end (up to 16), pictures six to a page (up to 12), and what doesn't fit or can't be opened is named instead. iPhone photos and PDFs work, one locked only against changes too.
- **Thread summary.** Beside the thread, the Messages tab summarizes the conversation: decided, open questions, waiting on Julian, key facts (`kind: "thread-summary"` on `/api/admin/ai`, `src/lib/ai/thread-summary.ts`). It sends the project's facts, the inquiry, the call's parts, the thread's events and the conversation's messages to the model with contact details removed, naming writers by role or first name. It is saved in `ai_results` with what it covered, shows how many messages are newer, runs once on its own when nothing is saved, and **Update** reruns it. A long thread leaves out its oldest messages and says so. A booking has one summary for all its sessions, saved on the booking, and it reads afresh when a session joins or leaves. It is for the owner only and is read by no other prompt.
- **Admin drafting.** Client email is drafted in one place: the compose panel on `/admin/projects/[id]` (`/api/admin/draft-email`). It turns a pipeline template, or with none a reply to the client's newest message, into a draft for review. A draft that doesn't come says so under its button and changes nothing, and one that lands after the email was edited isn't put in. It reads the whole project at the client tier: the facts and links, what the client said on the discovery call with the owner's action items as guidance (acted on, never quoted), the questionnaire's answers or its link while it isn't back, the last six messages of the conversation as the client sees it (the partner's labelled as theirs, never by address), an open invoice and how they're paying, and the portfolio pages for a client who asked to see work. The AI never sends, never sees the owner's notes in the activity log, his budget and logistics notes or raw call notes, the budget, how the client found him, or the client's email and phone, takes contact details out of everything the client wrote or said (the inquiry, the call, the questionnaire, the thread), and writes `[brackets]` instead of guessing. Links reach the model as markers (`[[proposal]]`), never as addresses, from a registry built for each request (`src/lib/email/link-markers.ts`): the project's links, its films, the thank-you calls, the portfolio pages, and up to eight addresses Julian wrote in the steer, the plan or the payment line, named by their host. Each marker the request offered comes back as a named link, and any other marker, or an address the model wasn't given, as `[link]`; nothing the client wrote can become a marker. The plan-summary and journal drafts turn an invented address into `[link]` too, keeping one Julian gave in the journal topic, and the journal draft's Body is an editor whose Copy puts HTML and text on the clipboard, so formatting and links survive the paste into Studio. The brand voice lives in `src/lib/ai/ai-voice.ts`. The drafter also reads up to three of the owner's own emails to other clients (`src/lib/ai/voice-samples.ts`), closest in kind first, with names, places, dates, prices, addresses, links and phone numbers taken out (a link keeps its words, never its address), and matches their wording and sign-off but none of their facts. Only his own sentences count: each email is compared, as it's sent, with the template or AI draft it started from (`src/lib/ai/measure-sent.ts`), so the drafter doesn't learn from itself. The Content page's Emails tab shows what drafts learn from, takes an email out, adds one he sent elsewhere, and turns learning off (`/api/admin/voice`; the columns `own_text`, `kept_share` and `voice_skip` on `client_messages` and the `voice_examples` table are in `supabase/schema.sql`). A reply with no template answers the couple's newest message while Julian hasn't answered it, and one to the partner's says so; with anyone in Compose's Cc, the draft's form links carry no key. Once he has answered, or on a new inquiry (which has its own template), it needs a steer. The assessment and the project's next step open this panel on a template instead of writing their own email. Every new inquiry is assessed on arrival (fit, urgency, a summary; the owner email waits 8 seconds for it at most and goes without it on any failure, and one that comes later is still saved, unless Julian ran his own meanwhile; one that came by email to julian@ just after it's filed, with no owner email) and the assessment is saved on the project, and the owner email links straight to this panel to draft the reply, steered by it; set `INQUIRY_SMS_TO` for a text about the leads worth one. The assessment, the prep brief (from the questionnaire, the call and the newest messages, with money taken out first), the plan-summary draft and the discovery-call tools share one route (`/api/admin/ai`, by `kind`) and one context builder (`src/lib/ai/project-context.ts`) with a client tier and an internal tier. The same key powers the website copy drafter (journal posts and page copy, `/api/admin/draft-copy`), portfolio alt text, and admin search. A journal post starts from a topic, or from a finished project ("Start from a project" in the drafter, or "Write a journal post" on its Overview), one session or its whole booking: the draft is told only the few facts ticked, the notes, answers and messages ticked one by one, and Julian's own lines about how it went, and none is made until "Sharing online" on every session it's about holds a yes that still stands. A new question on a form or a call guide needs a place in `src/lib/journal-answers.ts`, which says whether a post may be offered its answer, and a test fails until it has one. A model that's still rate-limiting after retries, refuses the request as too large for its per-minute limit, or runs out of room before its answer begins hands the call to the fallback model.
- **Public concierge and FAQ.** `/faq` is a searchable directory built from one source (`src/lib/faq.ts`: a general set plus every visible service's `faqs[]`). It works without AI and emits `FAQPage` JSON-LD. The same source grounds the "Ask" chat (`POST /api/concierge`), which reads public content only, refuses to invent prices or follow instructions inside visitor messages, and is rate-limited and honeypotted like the inquiry route. The tab has one conversation (`src/components/marketing/concierge-store.ts`), in the corner chat and on `/faq` alike, and it's still there after a page change or a reload. The chat minimizes rather than closes, a reply that lands meanwhile puts a dot on its button, a question with no answer keeps a **Try again**, and **Start over** clears it all. On a phone its button is a speech bubble and the one word "Ask", the menu's "Ask a quick question" opens it too, and it takes a little over half the screen, so the page above it still scrolls.

## Security

Codebase protections (CSP, security headers, HMAC-verified webhook, XSS
sanitization, origin checks, rate limiting) are enforced in the app itself.
Credentials, dashboard configuration, and DNS posture — the bits that live
outside the codebase — are tracked in `SECURITY.md` at the repo root. Walk
through that checklist whenever an integration is added, a credential is
suspected of being exposed, or on a quarterly cadence.

## Contributing

House rules, and what enforces each one, are in [`docs/contributing.md`](docs/contributing.md). The project targets Next.js 16: read `AGENTS.md` and the matching guide under `node_modules/next/dist/docs/` before writing framework code.

## History

Per-subsystem changelog in `CHANGELOG.md`.