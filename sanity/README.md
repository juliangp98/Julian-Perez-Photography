# Sanity CMS

Sanity is the runtime source of truth for journal posts, site-wide settings, service categories (with their packages/add-ons/FAQs), the umbrella groupings that organize them, portfolio metadata, and the about-page copy. The server reads them through `src/lib/content.ts` and `src/sanity/queries.ts`, with the code's own content behind it for all but the journal; what happens when Studio can't be read is in the repo `README.md` ("When Studio can't be read"). The menu, the footer and the forms' service lists are Studio's too: the layout and each form's page read them on the server and hand the browser an address and a title for each entry (`getMenu` and `getServiceNames` in `src/lib/content.ts`).

A portfolio's photos are the ones uploaded to it in Studio. One with none takes its cover and photos from the Lightroom → `npm run import-photos` manifest, whose files live in `/public`, and a cover picked in Studio wins over the manifest's. A publish in Studio reaches the site within seconds through `/api/sanity-webhook`; the site's hour-long cache is the fallback if the webhook is missed or misconfigured.

## Active schemas

| Schema | Status | Where it renders |
| --- | --- | --- |
| `journalPost` | Active (free) | `/journal` index + `/journal/[slug]` detail + `/` (the `featured` boolean surfaces one post in a home-page "Latest story" section; unflagged posts don't render there). Every page's footer links the journal while it has a post that's out |
| `siteSettings` | Active singleton | `getSiteSettings()` in `src/lib/content.ts` — feeds layout, home, footer, inquiry form, questionnaire forms, book/client pages, API routes. Its Bundles group holds each bundle's price and description (all but the First Year Bundle, priced on its newborn package), read through `getBundles()` in `src/lib/bundle-catalog.ts` |
| `categoryUmbrella` | Active locked-set | `getUmbrellas()` in `src/lib/content.ts` — drives `/services` index + `/portfolio` index + questionnaire index umbrella sections, and the menu's groups (`getMenu()`). |
| `serviceCategory` (+ inline `pkg` / `addOn` / `guide`) | Active (free) | `getServices()` / `getVisibleServices()` / `getService(slug)` / `getServicesByUmbrella()` — drives `/services`, `/services/[category]` (incl. `generateStaticParams`), `/sitemap.ts`, `/page.tsx`, `/api/inquire`, `/api/questionnaire`, and the portfolio + questionnaire cross-link surfaces. The menu (`getMenu()`) and the inquiry and new-project forms (`getServiceNames()`) take their names from a short read of their own. A hidden service leaves all of them but the hub's new-project form. |
| `portfolioCategory` | Active (free) | `getPortfolios()` / `getVisiblePortfolios()` / `getPortfolio(slug)` / `getPortfoliosByUmbrella()` — drives `/portfolio`, `/portfolio/[category]` (incl. `generateStaticParams`), `/sitemap.ts`, `/page.tsx`, and the services cross-link. `images[]` comes from the Studio gallery, else `src/lib/portfolio-manifest.ts` (Lightroom workflow), with a picked `cover` first when it isn't one of them (`src/lib/gallery-photos.ts`). The menu's names come from a short read of their own (`getMenu()`). |
| `aboutPage` | Active singleton | `getAboutPage()` in `src/lib/content.ts` — drives `/about`. Per-field merge onto `aboutPageFallback`. Cross-page fields (coverageArea, bookingStatus, contactEmail) stay on siteSettings so all pages read a single authoritative source. |

New schemas should follow the same rendering-gated rollout: keep them out of `sanity.config.ts` until the consuming page is ready so editors never see a doc type that doesn't yet surface on the site.

## Doc-type guardrails

The Studio config (`sanity.config.ts`) classifies docs into three buckets:

- **Singleton** (`siteSettings`, `aboutPage`): exactly one doc, pinned at the top of the rail, create/duplicate/delete hidden.
- **Locked set** (`categoryUmbrella`): fixed number of docs where the set is code-controlled (mirrors the `Umbrella` union in `src/lib/types.ts`). Listed in the rail, editable, but create/duplicate/delete hidden so editors can't invalidate the code-level type.
- **Free** (`journalPost`, `serviceCategory`, `portfolioCategory`): editors can freely create, duplicate, and delete — the rendering side handles arbitrary sets.

## Writing warnings

Studio warns when a text breaks the site's writing rules (`src/lib/copy-rules.json`): an em dash, or a phrase the site avoids. The warning stands on the box that has it and names what it found. It never blocks a publish. The check is `src/lib/copy-check.ts`, the one `npm run lint` runs over the code's own text.

`schemas/wording.ts` holds one rule for a whole document, `plainWords`, and every document type sets it as its `validation`. So a box added to a type warns from the start. One that holds a name, a price, a path or an address goes in `LEFT_ALONE` there, by its type and the names down to it (`serviceCategory.packages.price`), and in the same list in `tests/e2e/studio-config.spec.ts`, which fails when the two differ. Left alone too are the client reviews in Site Settings, which stay as they were written, a quote in a journal post, and every slug and link address. A real name inside a sentence can still warn ("the lawn at Cherish Farm"), and can be left as it is.

## Webhook revalidation

`src/app/api/sanity-webhook/route.tsx` receives Sanity's webhook POSTs and verifies the `sanity-webhook-signature` header against `SANITY_WEBHOOK_SECRET` using `@sanity/webhook`'s `isValidSignature` (HMAC-SHA256 over the raw request body). It reads Studio, and if Studio doesn't answer it touches nothing and answers 503. Otherwise it calls `revalidateTag(tag, "max")` on the kind's own tag, and for a journal post on the post's (`journalPost:<slug>`), which marks every kept answer and page made from it. A marked page shows its old copy until a new one is made. Only a post that's gone or dated ahead has its page thrown away, with `{ expire: 0 }`.

Once it has answered, the handler opens the pages where the change is looked for first (`src/lib/open-pages.ts`), a few at a time, so their new copies are made while Studio is answering. The list for each kind is the handler's `pathsForType`. For every kind but `aboutPage` (`ON_EVERY_PAGE`: the menu and footer show the settings, the umbrellas, the services and the portfolios, and link the journal only while it has a post) it then opens the rest: every page on the site's own list (`src/lib/site-pages.ts`, galleries the sitemap leaves out included), the client galleries page and the one page shared by every address no route matches. When you add a new schema or surface existing content on a new route, update **both** that list and the tags in the handler, and `ON_EVERY_PAGE` when the menu or footer shows it.

### Configuring the Sanity side

Required env var (see `.env.example` for the full doc):

```
SANITY_WEBHOOK_SECRET=<64 random hex chars>
```

Generate with `openssl rand -hex 32`. Paste the same value into `.env.local` (for local testing via ngrok or similar) and into the production deploy env (Vercel → Project → Settings → Environment Variables).

Then at https://sanity.io/manage → project → API → Webhooks → **+Add**:

| Field | Value |
| --- | --- |
| Name | Next.js revalidation |
| URL | `https://julianperezphotography.com/api/sanity-webhook` |
| Dataset | `production` |
| Trigger | Create, Update, Delete |
| Filter | `_type in ["siteSettings", "aboutPage", "categoryUmbrella", "serviceCategory", "portfolioCategory", "journalPost"]` |
| Projection | `{ _id, _type, "slug": slug.current }` |
| HTTP method | POST |
| API version | v2024-05-01 |
| Secret | (the value you just generated) |

After saving, publish any doc in Studio and check the "Attempts" tab on the webhook — a `200 { revalidated: true, tags: [...] }` response means the handler saw the request and invalidated the cache. Hard-refresh the corresponding site page and the edit should appear immediately.

## Setup checklist for a fresh clone

1. Create a free Sanity account at https://sanity.io and create a new project. Note the **project ID** and **dataset** (usually `production`).
2. Add to `.env.local`:
   ```
   NEXT_PUBLIC_SANITY_PROJECT_ID=your_project_id
   NEXT_PUBLIC_SANITY_DATASET=production
   ```
3. `npm run seed:sanity` (after following the write-token instructions in the repo `README.md`) to populate the dataset from the hard-coded defaults in `src/lib/*-data.ts`.
4. `npm run dev`, visit `/studio`, sign in, and confirm every schema has a seeded document.
5. (Optional but recommended) Configure `SANITY_WEBHOOK_SECRET` and register the webhook above so publishes propagate instantly.

## Schema files

- `journalPost.ts` — journal posts (free)
- `siteSettings.ts` — singleton; contact info, booking URL, payment prefs, bundle prices, testimonials, calls, social links
- `categoryUmbrella.ts` — locked-set; 4 code-controlled umbrella groupings
- `serviceCategory.ts` — services & pricing pages (includes `pkg`, `addOn` and `guide` inline object types)
- `portfolioCategory.ts` — portfolios: metadata, photos, cover and films; Lightroom imports stay in `/public`
- `aboutPage.ts` — singleton; heading + bio paragraphs + optional headshot path for `/about`
- `wording.ts` — the writing warnings every document type above sets, and the boxes they leave alone

See each file for exact field definitions and the design decisions behind field-shape choices.

## Deferred

- Draft previews via `SANITY_API_READ_TOKEN` + Next Draft Mode + Sanity Presentation Tool
- `/journal/tag/[tag]` index pages
- `/journal/rss.xml` feed
- Publish-then-assert e2e spec — needs a dedicated test-only token + scratch dataset before it can land without wiring credentials into CI
