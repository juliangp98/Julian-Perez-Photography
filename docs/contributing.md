# Contributing

The house rules for this site, and what enforces each one. `AGENTS.md` covers the process (plans, the CHANGELOG, tests and Sentry on every new surface).

## One definition per thing

Shared logic lives in `src/lib`, shared UI in `src/components/ui`. Before writing a helper, a label map, a formatter or a component, look for the one that exists. Labels come from `src/lib/labels.ts` and `src/lib/client-status.ts`, dates and phone numbers from `src/lib/field-format.ts`, service names and nouns from `src/lib/services-data.ts`, the site's own address (`SITE_URL`) from `src/lib/site-settings-data.ts`, and the words a link reads as from `LINK_WORDS` in `labels.ts`. Formatted writing is handled by `src/lib/rich-text.ts`: parsing HTML, its text form, text to HTML, comparing two values, and the one link rule (`isSafeHref`) that the editor, the server's cleaner and the renderer share. A booking's rules live in `src/lib/bookings.ts`: its terms (closed, live, open lead, paperwork, the pair, the same booking), session order, the current and the review session, coverage, the asks across the booking and the anniversary, with sessions named by `sessionName` and `sessionNames` in `src/lib/project-name.ts`. `src/lib/bookings-store.ts` is the only reader and writer of the `bookings` table and its SQL functions; it imports `clients.ts`, never the reverse, and portal code reads a booking only through `getBooking`, `listBookings` and `getBookingSessionsForEmail`, never `bookingOf`.

## The UI kit first

- Buttons and button-styled links: `Button` (variants `primary`, `secondary`, `ghost`, `danger`, `text`; `loading` for in-flight states; `size="icon"` for a square icon button, and `pressed` for a toggle, the only way to set `aria-pressed`).
- The line after an action: `FormStatus`. Every action confirms itself there rather than counting on the refreshed page to show it worked. Copying: `CopyButton` (given `html`, it copies HTML and text together) or `CopyField`. Stored writing (a message, the plan) is drawn by `RichText`, never as raw HTML. Status chips: `Badge`.
- Boxes: `Panel` (with `tone`), `CalloutCard`, `RailCard`.
- Form controls: the `fields/` components; every dropdown is `Select` or `SelectField`, and every box that takes formatting is `RichTextField`.
- Colors come from the theme tokens (`text-muted`, `border-border`, `text-accent`, `text-danger`, ...), never hex values or `[var(--...)]` classes.

`tests/e2e/style-system.spec.ts` fails on a raw `<select>`, hard-coded colors, `[var(--...)]` color classes, retired pieces and columns (in `src/` and `supabase/schema.sql`), the site's address written outside `site-settings-data.ts`, an em dash in what the AI is told (`src/lib/ai/` and the routes under `src/app/api/admin/`, `assist/` and `concierge/`), a constant-time compare outside `src/lib/secret-match.ts`, Authentication-Results read outside `src/lib/email/inbound.ts`, a private Blob store's host spelled outside `src/lib/uploads.ts`, an upload with `access: "public"` anywhere in `src/`, a stored file's address put straight into a link (`href={doc.url}` and its usual names; a file is linked through `fileHref`, which opens it at `/files/<projectId>/<key>`), any route `loading.tsx` (on this Next version a loading boundary makes `router.refresh()` drop updates after an action), `@tiptap` imported outside `fields/RichTextEditor.tsx`, `dangerouslySetInnerHTML` anywhere but around `JSON.stringify` (JSON-LD), `sanitize-html` outside `src/lib/email/mail-html.ts`, `htmlparser2` outside `src/lib/rich-text.ts`, `mail-html` or `inbound` imported under `src/components` or from a `"use client"` file, a writing surface (Compose, the portal's message box, the project form, the journal draft) without `RichTextField`, a `<textarea>` in Compose or the project form, the portal's box importing `AssistedTextarea`, the `bookings` table or its functions named outside `bookings-store.ts`, `clients.ts` importing `bookings-store.ts`, `bookingOf` under `src/app/portal` or `src/components/portal`, and the retired bundle routes and helpers (`/api/admin/bundle`, `/api/portal/bundle`, `PortalBundles`, `setBundleAdmin`, `setBundleForEmail`).

## One feature, one job

Each feature does one thing, and nothing else does that thing. Client email is drafted only by the compose panel's "Draft with AI" (`/api/admin/draft-email`), from a template or, with none, as a reply in the conversation; the assessment and the project's next step hand off to it rather than writing their own. Website copy (a journal post, or a service or portfolio page's copy) is drafted only on the Content page's Website copy tab (`/api/admin/draft-copy`). Every email goes through `sendEmail()` in `src/lib/email/send.ts`. JSON API routes are declared with `defineRoute()` in `src/lib/api-route.ts`; the two routes that take a raw body (`/api/email/webhook` and `/api/email/direct`) are plain handlers that check their own signature or secret, and `/files/<projectId>/<key>` is a plain GET handler that checks its own session.

## Writing

Visible text is plain and specific: short sentences, one idea each, in Julian's first person where he's speaking. No em dashes (use a comma, a colon or a full stop), none of the phrases in `src/lib/copy-rules.json`, and at most two exclamation marks in an email, never two together. FAQ answers start with the fact. `npm run lint` runs `scripts/check-copy.mjs`, which enforces this on string literals and JSX text (comments and AI prompts are skipped; `style-system.spec.ts` keeps em dashes out of the prompts, and they carry the writing rules to the model as `AVOID_LINE` and `NO_EM_DASHES`). Keep facts exact when rewriting: prices, durations, names, `{{tokens}}` and `[placeholders]`.

## Settings

Every setting the code reads is listed in `src/lib/config.ts` with what goes without it. Add a new one there, then run `npm run env:docs` to regenerate `.env.example` and `docs/configuration.md`. `tests/e2e/config.spec.ts` fails when a setting is missing from the list or the generated files are stale. The admin Links page names settings from this list for its badges and its Setup list, and `tests/e2e/links-page.spec.ts` fails on a name the list doesn't have.

## Email on the domain

Addresses on the site's domains are Cloudflare Email Routing rules forwarding to the owner's inbox, not paid mailboxes; julian@'s rule runs the Email Worker in `workers/mail-filing/`, which forwards first and then files the email on the site. Mail on a project's thread comes from julian@, and sign-in links, invites and the site's alerts from noreply@, all through Resend, which sends from its own subdomain records and receives client replies on the `in.` subdomain, so the root MX stays with Email Routing. Web records stay DNS only (grey cloud) when the site is on Vercel.

## Tests and errors

Every new route, page or data flow gets a Playwright spec in `tests/e2e/`, built on `tests/e2e/support/fixtures.ts` (signed-in requests, the `fakes` fixture for provider calls). Specs never reach a real provider. A spec that writes in a `RichTextField` uses `tests/e2e/support/rich-text.ts`: it finds the box by its role, edits a filled body in place (`appendRich`, `replaceInRich`) and reads it as the text the server stores (`richText`), never with `fill`, `toHaveValue` or `getByPlaceholder`. Catch blocks on server paths call `Sentry.captureException(err, { tags: { route, stage } })`, at `level: "warning"` for side effects that don't fail the request.

## Commits

Subject: "Area: what changed, in plain words", under about 72 characters, saying the outcome ("Messages: client replies land on the project's thread"). Not "Enhance X", "improve Y" or "for improved Z". Body: two to five lines on why.
