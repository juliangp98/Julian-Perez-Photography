# Security

The Next.js app enforces its own protections: security headers, a
Content-Security-Policy in report-only mode, origin checks, a per-instance
rate limit, signed webhooks, and a shared secret on the endpoint the julian@
Email Worker files mail through. The regular test and review cycle covers
them. This document lists what the code can't do on its own: credentials,
dashboard settings, and DNS. Julian owns these. It also states what the
code does and doesn't promise, so each item can be checked against it.

Walk through it whenever a new integration is added, when credentials are
suspected of being exposed, and as part of a quarterly audit.

## Credentials & rotation

- [ ] Rotate the **Resend API key** after any broad agent-assisted debugging
      session where the key value could have been read into a tool output.
- [ ] Confirm `SANITY_API_WRITE_TOKEN` is **not** in Vercel env — it is only
      needed during `npm run seed:sanity` and must be deleted from both
      `.env.local` and sanity.io after each seed.
- [ ] Rotate `SANITY_WEBHOOK_SECRET` if it has been shared out-of-band or
      not rotated in more than 12 months. Generate via `openssl rand -hex 32`;
      update both the Sanity webhook config and the Vercel env var together.
- [ ] `SUPABASE_SERVICE_ROLE_KEY` (client-records CRM) is **server env only**
      (no `NEXT_PUBLIC_`) — it grants full DB access and bypasses Row-Level
      Security. Never expose it client-side. Rotate at Supabase → Settings →
      API if it leaks. The `client_records` table has RLS enabled so nothing
      but the service role can read it.
- [ ] `AUTH_SECRET` (portal and admin magic links and sessions, and the key on
      project form links) is at least 32 hex chars and server env only.
      Rotating it ends every active session, and form links already sent stop
      opening with the client's details. Their answers then arrive keyless:
      held for the owner on a project that already has answers, or only
      filling empty fields, until the couple signs in to the portal or gets
      a fresh link. Without it nothing is trusted and nobody can sign in.
      Rotate if exposed.
- [ ] A project's form links carry only the project id and its key, never
      the client's email or phone. The form reads their details on the
      server when the key matches. Without it, all it reads is the day the
      project was created, which picks the prices its help lines name. The key
      never changes, so on a surprise whose partner may hold it, the form
      reads less (see the surprise item below).
- [ ] `RESEND_WEBHOOK_SECRET` verifies Resend's signed events at
      `/api/email/webhook`. Without it the route refuses every event. Rotate
      it in the Resend webhook settings and the Vercel env var together; a
      mismatch drops delivery status and client replies until both match.
- [ ] `MAIL_FILING_SECRET` (in Vercel) and the Email Worker's `FILING_SECRET`
      (in Cloudflare) hold the same value, at least 32 characters
      (`openssl rand -hex 32`, generated in your own terminal). Without it,
      `/api/email/direct` refuses everything: mail to julian@ still reaches
      Gmail but isn't filed. Rotate both together; a mismatch only stops
      filing.
- [ ] `RESEND_INBOUND_DOMAIN` names the receiving subdomain for project
      addresses (`reply+<token>@` and `log+<token>@`). Its MX record must
      point at Resend and nowhere else. `npm run email:check` reports it.
- [ ] `CRON_SECRET` is set in production. The daily cron answers 503 in
      production without it, and 401 to any caller without the matching
      `Authorization: Bearer` header.
- [ ] `ADMIN_EMAIL` is set to only the owner address(es). The `/admin`
      dashboard (full record read/edit) is gated to these emails; the allowlist
      is re-checked on every token verify, so removing an address revokes access
      even on an unexpired session.
- [ ] 2FA enabled on every account: Vercel, Sanity, Resend, Twilio, Google
      Cloud, GitHub, Supabase, Sentry, Groq, Cloudflare, domain registrar.
- [ ] Passwords stored in a password manager (1Password, Bitwarden, Apple
      Keychain). No reused passwords across vendors.

## Vercel

- [ ] Project Settings → **Environment Variables** — production and preview
      scoped separately. Confirm `RESEND_API_KEY`, `RESEND_FROM` (client mail
      comes from it: julian@, or unset for that default), the three
      `TWILIO_*`, `GOOGLE_PLACES_API_KEY`, `GOOGLE_PLACE_ID`,
      `SANITY_WEBHOOK_SECRET`, `BLOB_READ_WRITE_TOKEN`, `SUPABASE_URL`,
      `SUPABASE_SERVICE_ROLE_KEY`, and `AUTH_SECRET` are all present in
      production (server scope; the latter three carry no `NEXT_PUBLIC_` prefix).
      Also confirm `ADMIN_EMAIL`, `CRON_SECRET`, `RESEND_WEBHOOK_SECRET`,
      `RESEND_INBOUND_DOMAIN` and `MAIL_FILING_SECRET`. `src/lib/config.ts` lists every setting; the
      admin Links page lists any that are missing under Site services.
- [ ] Settings → **Deployment Protection** — enable Vercel Authentication
      on Preview deployments so preview URLs aren't publicly crawlable.
      Previews share env vars with production, which makes them leak-prone
      if they're reachable anonymously.
- [ ] Settings → **Firewall** → the **"Public forms and sign-in rate limit"**
      rule allows 20 requests a minute per IP (fixed window, then 429) across
      the public endpoints that send email, spend AI tokens, issue upload
      tokens or build PDFs: `/api/inquire`, `/api/questionnaire`,
      `/api/upload`, `/api/portal/request-link`, `/api/admin/request-link`,
      `/api/concierge`, `/api/assist/draft` and `/api/plan-pdf`. Portal and
      admin uploads get their tokens from `/api/upload` too, so they come
      under the rule. Add a new public route of that kind to the rule's path
      list. A retired path that only redirects to a listed one (see
      `next.config.ts`) stays off it. The app's own limiter
      (`src/lib/request-guard.ts`) keeps its counters in memory on each
      serverless instance, so it slows one client on one warm instance but not
      a burst spread across instances; only the firewall rule limits across
      all of them. Address autocomplete is left out on purpose: it
      fires on every keystroke. The file route (`/files/<projectId>/<key>`)
      is off the rule too. It sends no email and spends no AI tokens. A
      visitor with no session only has a cookie checked and is sent to sign
      in, so only the owner, the project's client or partner, or a second
      photographer can make it read a file; its cost is Blob transfer and
      function time, up to 15 MB a file. A page can link several files, and
      the route has its own limit in the app (120 requests in 10 minutes per
      IP, per instance).
- [ ] Settings → **Firewall** → keep **Attack Challenge Mode** ready to turn
      on when traffic looks hostile. It also challenges the julian@ Email
      Worker: mail arriving while it's on reaches Gmail but isn't filed, so
      forward anything important to its project's filing address.
- [ ] Settings → **Logs** — confirm Log Retention meets your needs (1 day
      on the free tier, longer on paid). Consider a Log Drain to Axiom or
      Datadog if persistent debugging history becomes valuable.
- [ ] Settings → **Members** — audit access. Only Julian should hold the
      Owner role.
- [ ] Upload tokens. One route, `/api/upload`, issues them, and only to a
      page on this site: the request's `Origin` must be the address the
      request reached (`originOf`), so no other site, another `*.vercel.app`
      one included, gets a token. The path picks the kind (`UPLOAD_KINDS` in
      `src/lib/uploads.ts`), and any other path is refused. A project file
      (`portal/<projectId>/`, images or PDFs up to 15 MB) needs the owner's
      admin session, or the portal session of that project's client or
      partner: signed out answers 401, and anyone else, a second
      photographer or a partner since removed included, gets the same 404 as
      for a project that isn't there. A questionnaire file
      (`questionnaires/<slug>/`, images, GIFs or PDFs up to 10 MB) needs
      neither. Each kind has its own rate limit, a token carries no client
      details, and no upload asks Vercel to call the site back. Every
      upload, and every stored plan PDF, is private: the store refuses a
      public one, and a stored file opens only with the store's token,
      through the site's file route.
- [ ] **Vercel Blob** lifecycle. A project's stored files (its uploads under
      `portal/` and its plan PDFs under `client-plans/`) are deleted when
      their entry or their project is, and the uploads its questionnaire
      answers list go with the project (see "Client portal & CRM" below).
      A plan PDF is stored only when there is a project to link it on, and
      deleted again when that capture fails. A held set's PDF
      (`questionnaire_pending_pdf`) counts as linked: it is deleted when the
      set is discarded or replaced, and with its project. The portfolio films
      aren't in this store: a film is public, so it needs a public store of
      its own, or YouTube. Blob contents are PII (client names, venue
      floorplans, schedules) and should not accumulate forever.
- [ ] **Vercel Blob** files nothing uses. The daily job's file cleanup
      (`src/lib/file-sweep.ts`) finds stored files no project or booking
      names, and keeps the day it first found each. Once it is on, a
      questionnaire upload (`questionnaires/`) goes after 60 days unlinked,
      and a portal upload or a plan PDF after 7, at most 50 files a day.
      Until then it deletes nothing: once any file has been unlinked for 7
      days it emails Julian one list of what's unlinked, up to 100 files,
      with the day each would go. Save anything wanted from it, then turn the
      cleanup on in Supabase's SQL editor:
      `insert into app_settings (key, value) values ('file-sweep', '"on"')
      on conflict (key) do update set value = excluded.value;`
      With `'"off"'` it stops looking, and with `'"report"'` it looks and
      deletes nothing. To read the last run:
      `select key, value from app_settings where key like 'file-sweep%';`
      `file-sweep:last` has its day and its counts (or `"failed"`, with the
      reason in Sentry), and `file-sweep:gone` the last 200 paths it deleted,
      with `unsure` on one whose delete failed or didn't answer, so the file
      may still be there. With more than 10 files stored and none of them
      linked, it deletes nothing and says so in Sentry, since the wrong
      database would look the same: `due` counts files and `deleted` stays 0
      until a project or a booking holds a stored file.
      `kept` counts files with no random part in their name, which the site
      didn't make and the cleanup never deletes: remove those by hand. It
      runs only on the live site, so a laptop or a preview holding the
      store's token deletes nothing through it.

## Sanity

- [ ] sanity.io/manage → project → **API** → **CORS Origins** — only
      `https://julianperezphotography.com`, `http://localhost:3000`, and
      `http://localhost:3333` (Studio dev). Remove any wildcards.
- [ ] sanity.io/manage → project → **API** → **Tokens** — list every token,
      revoke any that are unused. The seed script's write token should be
      revoked after every successful seed.
- [ ] sanity.io/manage → project → **API** → **Webhooks** — confirm the
      revalidation webhook is pointed at
      `https://julianperezphotography.com/api/sanity-webhook`, filters
      `_type in ["siteSettings","aboutPage","categoryUmbrella","serviceCategory","portfolioCategory","journalPost"]`,
      and its secret matches `SANITY_WEBHOOK_SECRET` in Vercel.
- [ ] sanity.io/manage → project → **Members** — only Julian as Admin.
- [ ] Dataset visibility. `production` is a public dataset. That is the
      correct setting (read-only public queries; no secrets stored in
      Sanity) but confirm it periodically.

## Client portal & CRM

- [ ] Client PII lives only in the private Supabase `client_records` table,
      reached server-side via `src/lib/clients.ts` with the service-role key.
      RLS is enabled on the table; confirm it stays on (Supabase → Auth →
      Policies / table settings) so the anon key can't read it.
- [ ] The portal reads the client projection (`safeSelect()` in
      `src/lib/clients.ts`) — the budget, the status history (which holds the
      owner's notes), and inquiry context are never selected, so no stage
      move's time or note reaches the portal (the thread's stage-move events
      are built from the owner's own read only; the stage tracker gets bare
      statuses from `listStageFacts`). The one-project read the portal uses
      (`projectForOwnerSelect()`) adds the questionnaire snapshot and
      `questionnaire_at`, the time the answers came in, for the thread's
      event; the project list and the second photographer's read never
      select `questionnaire_at`. It and the owner's one-project read
      (`detailSelect()`) are the only reads of `plan_summary_html`, the
      plan as written in the editor; the list, the board and the second
      photographer's read never select it, and either side uses it only
      while its text matches `plan_summary` (`planHtmlOf` in
      `src/lib/rich-text.ts`), so a plan saved by older code shows its text,
      never stale HTML. It carries the partner's address
      (`partner_email`) and never the Cc list (`cc_emails`), which only the
      owner's full read (`fullSelect()`) and the thread's own read
      (`threadSelect()` in `src/lib/messages.ts`) select; the portal uses
      the list only on the server, to choose and label the thread's rows,
      so it never reaches a browser. The thread summary is saved in
      `ai_results`, which only the owner's one-project read
      (`detailSelect()`) selects: it is never in the portal's projection,
      the project list or the second photographer's read, and the summary
      is not read into any other prompt. A booking's summary is saved in
      the booking's own `ai_results`, which only the owner's read of a
      booking (`bookingOf`) asks for; the portal's `getBooking` never
      selects it. The questionnaire snapshot is held
      out of the project list and added by the
      single-project reads: the couple's own answers in full, and for a second
      photographer only the answers about the shoot (`shootAnswers()`). A
      second photographer reads a narrower projection
      (`collaboratorSelect()`): no package, add-ons (`add_ons`), payment
      method or partner's address (`partner_email`), and only the links and files whose kind is
      marked for them in `DOCUMENT_TYPES`. Keep internal-only columns out of
      both when adding fields, mark a new link kind `collaborator: false`
      unless a second photographer needs it, and
      mark a new questionnaire field `booking: true` when it is about the
      tier, an add-on or another session, or `confidential: true` when the
      question promises the answer isn't shared. What is withheld is the package the client
      chose and their add-ons; the planning answers still describe the
      coverage, so the tier can sometimes be worked out from them.
- [ ] The shoot plan (`/api/admin/shoot-plan`) puts the discovery call, the
      prep brief and the couple's contact details on one PDF, so only
      `ADMIN_EMAIL`'s sign-in gets one: a client, a partner, a second
      photographer and someone signed out all get a 401. It's drawn on
      request, answered with `no-store`, and never stored, emailed or listed.
      The file's name and hidden fields name nobody, and a failure is
      reported without the error's own words, which could quote an answer.
      Without the call (`full: false`) it's the copy Julian hands a second
      photographer. That one is built from an allow-list of its own: the
      homes in `src/lib/shoot-plan.ts` not marked `his`, never a `booking` or
      `confidential` field, and never the call, the brief, the package,
      another session of the booking or a way to reach the couple. Mark a new
      question's home `his` unless a second photographer needs it. A paper
      copy outlives the access given on the project, so Julian decides who
      has it. The couple's own two PDFs are made before he can read them, so
      `renderPlanPdf` is given their answers and nothing else: never pass it
      the project, the call or the plan summary.
- [ ] The shoot plan's maps and pictures are the one place the server opens
      a file a client sent. A request names a file only by its key in the
      file links, and the key is looked up in that project's own list
      (`src/lib/shoot-plan-files.ts`), so an address in a request is refused
      and another project's key, a contract's or a held answer's opens
      nothing. The copy to hand over looks in the list a second
      photographer's own page goes by (`collaboratorDocuments` and
      `shootAnswers`), names nobody as the sender, and leaves the pictures
      from the questionnaire unticked. What a file is comes from its first
      bytes: only a JPEG, PNG, WebP, GIF, HEIC or PDF is opened. Reading
      stops at 15 MB, a picture over 60 megapixels is refused from its
      header, files are opened one at a time, and none is started after 40
      seconds. A picture is redrawn, so where it was taken never comes
      with it. From another PDF come the page's drawing and the marks on it,
      never a link, a script, an attached file, a form's button or what the
      page carries for the program that made it (`src/lib/pdf/files.ts`);
      what's inside that PDF's own pictures stays as it is. A PDF that asks
      for a password isn't opened; one locked only against changes is, as
      it is anywhere. One made to swell is left off before it fills the
      server's memory: what it unpacks to, a drawing each time it's named
      and the lists it keeps its objects in, comes under one ceiling of 100
      MB, measured as it's unpacked (`src/lib/pdf/ceiling.ts`). The library
      unpacks those lists itself, so that file stands in for two of its
      readers: `shoot-plan-files.spec.ts` opens a PDF of each sort, and an
      update of `@cantoo/pdf-lib` waits for it to pass. Nothing is kept, and
      a failure is reported by the kind of file, never its name or address. Keep `sharp`, `@cantoo/pdf-lib` and `heic-decode` current:
      they read what strangers can send through a form.
- [ ] A project's add-ons (`client_records.add_ons`) carry prices, so they're
      read only by the owner and by the client's or partner's one-project
      read (`projectForOwnerSelect()`), never by the list (`safeSelect()`) or a
      second photographer. They're written only through the owner's
      `/api/admin/update`, by `add_add_on` and `remove_add_on`, which the
      service role alone may execute.
- [ ] Whether a client is OK with a journal post
      (`client_records.online_sharing`, with Julian's note about it) is the
      owner's alone. It's read only by the owner's one-project read
      (`detailSelect()`), `listSharingNear` and, for the journal's drafter,
      `withSessionSharing`, never by the lists, the
      client's or partner's read, a second photographer's or an AI prompt,
      and written only through `/api/admin/update`. A yes says nothing on its
      own: `sharingView` holds it while the client's own words, here or on a
      session beside it, say no or name a limit he hasn't said he checked,
      and leaves it out once either first name on the project is another
      one. Read the answer through it, never off the column.
      Mark a new form question about sharing photos `sharing: true`.
- [ ] A journal post started from a project goes to the AI provider, then on
      the public site, so what it may hold is worked out on the server alone
      (`src/lib/journal-offer.ts`, from the read in `src/lib/journal-read.ts`)
      and never taken from the page. With nothing private ticked, the AI is
      sent the kind of session, its season and year, what was made, the town
      and the lines Julian typed. A post about a whole booking is the same
      for every session, each held to every rule by itself: one that fails
      any stops them all. A question written for one client can name a
      child outright, so one with anyone's name in it goes without its
      words. A private thing goes only when he ticks it,
      with emails, phone numbers, handles, links, street addresses and
      amounts taken out as far as their shape tells, which the page says he
      should read for; his own lines and the town go as typed. The page
      posts a key and a fingerprint for each tick, and the route reads the
      project again and refuses (409) when his yes no longer stands, when
      answers about sharing wait for review, when the kids aren't spoken for,
      while a surprise in the booking may still be one, or when ticked words
      have changed. Never offered, and never on the page: contact details,
      addresses, the budget and prices, how they found him, files and their
      names, held answers, a second photographer's or a Cc person's mail, his
      mail, the booking's name, a session not written about, and any question
      that asks for, or whose own example or usual answer holds, a child's
      name or age or a place. A new source of words goes in by hand, and a
      form's or a call guide's question by its place in
      `src/lib/journal-answers.ts`: one without a place is never offered. Failures there are reported
      through `plainError()` (`src/lib/plain-error.ts`), which drops the
      error's own message, since a provider's can repeat the prompt.
      `journal-offer.spec.ts` plants a word in every private place and
      follows each one. The draft's title is kept in the project's activity
      log (`status_history`), which stays the owner's.
- [ ] Bookings (`src/lib/bookings-store.ts`, the only reader and writer of
      the `bookings` table). The table has RLS on and no policies, and its
      functions (`booking_pair`, `backfill_bookings`, `join_booking`,
      `leave_booking`, `dissolve_booking`, `merge_bookings`,
      `rename_booking`, `add_booking_session`, `replace_booking_address`,
      `save_booking_ai_result`, `booking_holds_money`,
      `join_booking_as_client`, `set_booking_contract`,
      `add_booking_payment`, `patch_booking_payment`,
      `remove_booking_payment`, `set_booking_terms`,
      `set_booking_payment_method`, `move_to_booking`,
      `confirm_booking_sessions`, `start_bundle_booking`) are executable by the
      service role alone. `start_bundle_booking` is called only by the owner's
      `/api/admin/booking`: it joins through `join_booking`, with its locks and
      refusals, and any later step that refuses rolls all of it back. A project is a booking's
      session only when its `bundle_id` names a `bookings` row; a
      `bundle_id` with no row (a group older code made, which may hold two
      clients) is read as a one-off everywhere, so a group with mixed people
      is never read as one. Every session of a booking has the same pair of
      addresses: the functions that put a project in a booking take the
      booking's row lock and refuse or copy so the pair holds, a change of
      either address goes through `replace_booking_address` on every session
      at once, and a one-off's own address writes compare the `bundle_id`
      they read, so a project that joined a booking meanwhile is never
      written the one-off way. A read across sessions that picks one for
      another (where held answers go, a keyed sibling link, the anniversary
      clearing) re-checks each session's pair (`sameBooking`) and leaves out
      one that differs, with a warning, and so does the thread read across
      sessions (below). The booking page
      (`/portal/bookings/<id>`) reads only the sessions the signed-in person
      owns (`getBookingSessionsForEmail`, through `ownedRows`) and answers
      anyone else, a second photographer included, 404, so it says nothing
      about whether a booking exists. Second photographers never read a
      booking: their projection (`collaboratorSelect()`) carries no
      `bundle_id`, `bundle_label` or `included_in`, and their page runs no
      booking read. Client grouping (`/api/portal/booking`) is limited to the
      requester's own open leads with no contract or invoice, refused whole
      when any asked project fails a check, never ends a booking, and is
      noted on each session it changes and emailed to the owner.
- [ ] A booking's contract, payments and terms (columns on `bookings`) are
      written only through the owner's `/api/admin/booking`, each by one SQL
      function that takes the booking's row lock first. It takes web links
      alone (`webUrl`), never a stored file (`isStoredFileLink`). Money is
      read only when a read asks for it, and the portal asks as `"client"`,
      which never selects `credit_note`. The portal's pages read and show none
      of it unless the reader owns every session of the booking, as its client or
      partner (`ownsEverySession` in `src/lib/portal-view.ts`), and sends the
      page finished words, not the row: no balance and no plan name. No
      booking money goes into an email on a session whose booking has other
      people on it (`emailMoney`). Second photographers read no booking.
      Grouping a booking that holds money is refused on the route's own read
      (made only to check that) and again under the lock (`join_booking_as_client`, `leave_booking`).
- [ ] A client or partner can file an upload only as a timeline, a map or
      floor plan, a moodboard or a general file, and only an upload: `/api/portal/attach-document`
      accepts only an address in the site's own Blob store under that
      project's own folder, `portal/<projectId>/`, with no query or
      fragment, on a project they own as its client or partner, and stores
      it by its canonical address in one spelling (`normalFileUrl`), so
      another percent-encoding of a file another project lists still counts
      as listed. An address another project already lists is refused, so a
      leaked address can neither open that file through the client's own
      project nor keep it from being deleted with its entry; an unlisted
      stored file in the project's own folder (never attached, or one whose
      delete failed) can still be attached by its address, and one anywhere
      else can't. The store is pinned from `BLOB_READ_WRITE_TOKEN`, so an
      address in any other store is refused, and never sent to Blob on
      removal or project delete. Proposals, contracts, invoices and
      galleries are added by the owner (`/api/admin/update`), and an
      owner-added link must be an `http(s)` address. The Postgres functions
      that change the `documents` array (`add_document`, `remove_document`,
      `patch_document`) are executable by the service role only.
- [ ] Magic links are signed tokens that expire after 20 minutes. They are
      not single-use: the verify routes (`/portal/verify`, `/admin/verify`)
      don't record used tokens, so a link works again until it expires. Anyone
      who gets a forwarded or leaked link inside that window can sign in.
      A portal link goes only to an address that is a project's client or
      partner (`partner_email`) or one of its second photographers; a Cc'd
      address, like an unknown one, gets the same answer and no link, since
      the sign-in lookup never reads `cc_emails`. The request-link endpoints
      return the same response whether or not the address has an account,
      and carry the per-instance rate limit. A link's
      address comes from the URL the request reached (`originOf` in
      `src/lib/api-route.ts`), never the `Origin` header, so a forged header
      can't point a real sign-in email at another site. Session
      cookies are httpOnly, Secure and SameSite, signed with `AUTH_SECRET`.
- [ ] A sign-in link may carry the page to open once signed in, and only
      a page from an allowlist in `src/lib/auth.ts`. The portal's
      (`portalReturnPath`) is the projects list, one project's page, one
      booking's page or a file link. The studio's (`adminReturnPath`) is the board, a project
      (with its tab, Compose template, link entry and thread filter, an
      unknown filter dropped), View as client,
      Content (with its tab and guide service), Links, or a file link; its
      query is rebuilt from those keys alone, so a board search or any other
      query text never rides in a sign-in link or a redirect. The proxy
      drops the original query when it sends a signed-out visitor to sign
      in. An expired link keeps its page for the fresh one only at its own
      verify route (a portal link at `/portal/verify`, a studio link at
      `/admin/verify`) and only when the site signed it.
- [ ] The people beside the client (`src/lib/project-people.ts`). The
      partner (`partner_email`) signs in with their own address and reads
      and writes the project as the client does, except the client's phone:
      a phone in a partner's portal save is dropped before anything is
      written, compared or listed. Their mail is verified, shown and counted
      as the client's, and they are in To beside the client on Compose sends
      and relays. The Cc list (`cc_emails`, at most five) is copied on those
      sends and its replies are filed on the thread, but it never signs in,
      never owns a project and is never read as the client: the sign-in
      lookup, the ownership filter and the forms don't read it. Neither the
      client nor the partner can change the people from the portal; only the
      owner can: on the Details tab (`/api/admin/people`) or with Keep in
      Compose (`/api/admin/send-email`), both through `savePeople`
      (`src/lib/email/people-change.ts`), each change confirmed in the
      browser and noted in the activity log. One address
      has one role on a project: the partner and the Cc list refuse anything
      that isn't one plain address (`plainAddress` in
      `src/lib/email/inbound.ts`), the client's address, each other's, a
      second photographer's on the project, a studio address, any address on
      a studio domain and the inbound domain (`peopleRefusal`), and the
      client's email in Details and a new second photographer refuse theirs
      in turn. An address copied for one send in Compose may be a second
      photographer's, whose replies stay owner-only, but it is never kept.
      Taking someone off ends their portal access and their mail's place in
      the portal at their next request; a removed partner's page left open
      gets no upload token, and can't attach a file already sent, since both
      check ownership.
- [ ] A surprise proposal's partner learns nothing from the site until the
      day after it (`isSurprise` in `src/lib/bundles.ts`). A project is
      one while it, or a session of its booking, is a Surprise Proposal
      whose day hasn't passed (no date, or a date in words, hasn't) and
      that was never shot (a closed one goes by the last stage it
      reached). One called off, Lost or Declined, keeps its booking's
      partner out until its day, or until its package and name are
      changed: the couple may only have put it off. Until then a partner
      isn't its partner to any read made for a person: the sign-in lookup,
      the portal's list, project and booking pages, the thread, `/files`,
      uploads, the forms and starting a project all pass `surprisesAmong`
      (`src/lib/bookings-store.ts`) to `src/lib/clients.ts`, whose
      parameter for it is required. Compose, the drafter, relayed answers,
      Release and the answers to form alerts take their recipients from
      `mailPeople`, which drops the partner's address from Cc too. Saving
      a partner or sending their invite is refused with 422, a verified
      email from them is filed for the owner alone, and neither form sends
      its confirmation text, which a shared phone could show. An inquiry
      about Proposal + Engagement joins only a project that is a surprise
      already, or one with no partner that takes the bundle as its package
      from that same trusted submit; otherwise it starts its own, so
      adding a partner to the project that holds it is refused until its
      day has passed. The check fails closed: a read that fails is tried
      once more, and while the project or its booking can't be read the
      partner is left out and Sentry gets a warning. What they send
      through the project's own link is then held on it for the owner,
      untrusted. Who is left out is each session's own partner, and a
      booking's sessions may name the couple either way round, so a surprise
      is kept out of a booking where its partner is the client on another
      session (`givesAwaySurprise` in `src/lib/bundles.ts`): they'd read the
      booking's name and the bundle's there. Adding a project, joining two
      bookings, adding a session, typing the booking's package, and a save of
      a session's package, included package, name, date or status are refused
      with 422 before anything is written. Grouping them in the portal is
      refused in the words for different people, which say nothing of a
      surprise. A booking already that way says so in red on every session,
      in "Who gets the emails" and in Compose.
- [ ] A surprise's questionnaire link may be in the partner's hands from
      before it was one, with the client's address filled in. While a surprise
      has a partner, or its activity log says one was taken off, the link's
      key opens the form short for everyone but its client signed in
      (`openForm` in `src/lib/form-key.ts`): the couple's names, the client's
      email and phone, the day the project was created and the key. No date,
      no package, no booking, and one line that's the same whether or not
      there are answers. A project that can't be read opens the form empty.
      The inquiry form's link gives only the client's name, email and phone,
      whatever the project. The thank-you after a questionnaire links to a
      surprise only for its client signed in (`siblingLinks` in the same
      file), since a form trusted by its key may be the partner's. For the
      same reason, where the surprise has or had a partner, the answer after
      a send says the project is in a booking, and links to its sessions,
      only for its client signed in (`mayTell` in `src/lib/clients.ts`).
      Answers sent on any surprise without its client's sign-in can't change
      its package or a date that is a single day, and picking another package
      takes none of the earlier answers away (`keepsSurprise` in
      `src/lib/clients.ts`). The alert says what they wrote. A surprise check
      that can't be read, after two tries, counts as a surprise for both.
      Where the project has or had a partner, such a send is never refused
      for a question left blank, whether the form opened short or was left
      open since before: the refusal would name a question about the
      proposal.
- [ ] What the surprise rules don't cover. What the partner already read or
      was emailed can't be taken back. The full form still opens for a
      forwarded link, for an address that used to be the client's, and where
      the note of a partner taken off failed to save; none of them can change
      the package or a set date. Two changes in the same second, or a row
      edited by hand, can still name the couple both ways round in one
      booking, and in one that is that way already a rename in the portal, a
      form's date or accepted held answers can make a surprise: it's open
      until Julian acts on the red line. The site can't tell when the person
      being proposed to is the client on the proposal itself, or on a session
      taken out of the booking that keeps the bundle's name as its package.
      The client signed in can still pick another package before Booked, which
      ends the surprise, and the alert says so. With no single day on the
      project, a date sent on the form becomes its date. A request written by
      hand with the link's key could learn the package from an error message.
- [ ] Mail to and about the people beside the client. Saving a partner or a
      Cc address emails the client at their saved address alone (no Cc, no
      Bcc, never the new address), on the thread from julian@, naming the
      address (never `partner_name`, which a form can write) and what it
      gets: the partner sees the whole project, earlier messages included,
      and a Cc address gets the site's emails and their links but no portal
      and no filled-in questionnaire. The client can answer to object; that
      answer stays out of the partner's portal, and the owner's alert about
      it says to take the address off first. The partner's portal invite is
      its own confirmed click on the Details tab: a 20-minute sign-in link
      minted for the partner saved at that moment (the address posted is
      only compared with it), sent to them alone from the alerts sender,
      with the project's reply address as Reply-To, and never recorded on
      the thread. Received mail that quotes any sign-in link
      (`/portal/verify` or `/admin/verify`, plain or percent-encoded inside
      a wrapper such as Outlook's Safe Links) is stored and alerted with its
      token replaced (`withoutSignInTokens` in `src/lib/email/inbound.ts`),
      so a live link never reaches the thread, the portal, a relay or the
      drafter. A project's form key, which opens the questionnaire filled in
      with the client's details, goes only to the couple: a send with anyone
      in Cc (Compose, a relay, a release) carries the form links without it
      (`withoutFormKey` in `src/lib/project-links.ts`, on Compose's cleaned
      HTML as well as its text, so an `&amp;key=` in an href can't slip
      past), since a key sent to a Cc address could never be taken back. On
      a booking's session every session's key comes off
      (`withoutSessionKeys` in `src/lib/email/booking-mail.ts`), and Compose
      sends nothing with a Cc when the sessions can't be read.
      The drafter's prompt carries the questionnaire as a marker
      (`[[questionnaire]]`), never the form's address; the address it
      resolves to is chosen for the request, keyed only with no Cc. The
      form routes check the key (`keyFor` in `src/lib/form-key.ts`), and a
      key trusts only the project it was made for. So does a portal session
      whose address is the project's client or partner. A submission trusted
      neither way is keyless: questionnaire answers onto a project that
      already has answers are held for the owner to accept or discard
      (`questionnaire_pending`, read only by the owner's detail read, never by
      the portal, View as client or the AI), answers onto a project with none
      only fill empty fields and never move its status, and a repeat inquiry
      is recorded held, for the owner only, until he confirms it. Whoever
      posts answers without the link is told only that Julian will add them,
      whether they were held, filled an empty project or started a new one, so
      the answer never says whether the address has a project; a held set's
      confirmation carries no PDF and stays off the thread. The same answers
      sent again without the link get the same words, and only the owner's
      alert says they were there already.
- [ ] Julian's own number (`DAY_OF_PHONE`, server scope) reaches one page: the
      call sheet a second photographer signs in to see. It's read only while
      that page is built (`src/lib/portal-view.ts`), as its own prop, so the
      client's and partner's pages, View as client, emails and AI prompts
      never hold it. Anyone given second-photographer access to a project can
      read it, so remove access that's no longer wanted.
- [ ] An inquiry or questionnaire alert to Julian can name another client:
      the line that starts "This date" gives the project booked on the same
      date, or the first name of the lead holding it. It goes into the alert
      alone, never into anything the sender of the form gets. An answer to
      the alert that still quotes the line is never sent (`quotesAlert`).
      Where the alert replies straight to the client, nothing can check the
      answer, so the line says only that someone else is on the date
      (`formDateLine`).
      The drafter is told only that a date is free or taken, never whose.
- [ ] The questionnaire answers a project already has are shown to its client
      or partner signed in to the portal, and to the owner, and to nobody
      else. `openForm` (`src/lib/form-key.ts`) decides it on the server at
      each visit; the partner of a surprise proposal, a second photographer
      and the studio's own sign-in don't count. Answers held for review
      never reach a form.
      - The emailed link opens the form with the project's details (the
        names, email, phone, date and guest count), and of the answers
        shows none. It does open the ids of answered and open questions:
        that there are answers and when they came, which required questions
        are answered, and which sections and follow-up questions the answers
        open (`KeptOpen` in `src/lib/questionnaire-merge.ts`). An open
        section can hint at the answer behind it, such as the package, and a
        value added to the link's address is left out for a question that's
        answered, so whoever holds the link can find out that one is. Keep
        it to ids: nothing typed, picked or uploaded belongs there.
      - Without the key or that sign-in, the page says nothing of them.
      - The submit's answer and its errors never carry one, or say which
        question was changed by someone else.
      - They leave by email in two places alone: the owner's alert (what each
        changed answer was), and the plan PDF, which goes on the
        confirmation only when its address is the project's client's or
        partner's. The link's form offers no preview or download once there
        are answers, and `/api/plan-pdf` draws only what it's sent.
      - The browser may be shared, so a form opened signed in keeps only what
        the visitor changed there (`localStorage`), with a short fingerprint
        of the answer it replaces. A fingerprint is no secret: one of a
        question with a few choices can be guessed.
      - Whoever holds the link can add to the answers or replace one, never
        read or clear one, and the alert shows the owner what each was.
      - A form that says it opened signed in is believed only while the
        sign-in it's sent with is that project's client's or partner's.
        Without it the submit is refused with 409 and nothing is written, in
        the same words whether or not the project has answers
        (`attachQuestionnaire` in `src/lib/clients.ts`).
      - The link's form under an address the project doesn't have, with a
        required question left blank, hears that the email isn't the
        project's when the project has answers. The link's own page says
        already that it has some; without the key the missing question is
        named instead. A surprise's partner hears what a stranger does.
      - No Sentry event carries an answer.
- [ ] What the inquiry form keeps stays in the visitor's own tab
      (`sessionStorage`), gone with the tab or once it's sent, since the
      browser may be shared: the answers and the send id, never the link's
      key or the honeypot.
- [ ] What the "Ask" chat keeps stays there too (`sessionStorage`, under
      `concierge-chat`): its last 40 messages, up to 40,000 characters, what
      was typed and not sent, whether it's open and whether a reply is unread.
      It goes with the tab, or when the visitor presses Start over, and
      nothing is written until the chat is used. The site stores no copy: a
      question goes to the AI provider with the 7 messages before it, and
      nowhere else (`src/components/marketing/concierge-store.ts`).
- [ ] The email drafter's examples come from other clients' mail, so
      nothing naming one of them may reach a prompt or the Content page
      through an example: every example goes through `redactForStyle()`
      (`src/lib/ai/voice-samples.ts`), and an email pasted on the
      Content page is saved to `voice_examples` only after it, never as
      pasted. An email that mentions a password, a code or a login
      teaches nothing (`givesWayIn`), since no rule can tell a password
      from any other word, and the Content page refuses one. The table
      has RLS on and no policies, and is read and written only by
      `src/lib/ai/voice-store.ts`, for the owner. Nothing ties an added
      example to a project, so deleting a project leaves it: it's
      removed by hand on the Content page. A sent email's `own_text`,
      `kept_share` and `voice_skip` are selected by the drafter's and
      the Content page's reads alone, never by the thread's
      (`threadSelect()`) or the portal's, and go with their row. A
      project's last three AI drafts (`ai_results.drafts`) are read by
      `readKeptDrafts()` and `keepDraft()` in `src/lib/clients.ts`, on
      the server only.
- [ ] `client_messages` holds the body of every email and portal message on
      each project's thread, including client replies, and the cleaned HTML
      (`body_html`) of mail written in a mail client, Compose sends and
      portal posts, drawn only through React elements (`RichText`). RLS is
      on and no policy grants access, so only the service role can read it.
      Confirm RLS stays on, as for `client_records`. The client portal shows
      only sent, delivered, delayed and received messages, and of those only
      what passed between the couple (the client and the partner) and Julian
      (`src/lib/message-visibility.ts`): mail Julian files from others (a Cc
      person's shows only when the client or the partner was on it), his own
      filed mail that wasn't to either of them in To or Cc, or that names no
      recipient, and held messages stay admin-only. Who wrote is read from
      each row's sender against the project as it is now, so someone taken
      off the project stops being shown. Delivery events change a row with
      several recipients through `note_delivery`, and the Cc list changes
      only through `add_cc` and `remove_cc`; each is one statement and
      executable by the service role only.
- [ ] Formatted writing (Compose, the portal's message box, the plan
      summary) is trusted no further than the server's own cleaning. Every
      HTML field a browser sends is cleaned on the server to the allowlist
      (paragraphs, line breaks, bold, italics, underline, lists, quotes and
      links, `href` the only attribute kept; `cleanWrittenHtml` in
      `src/lib/email/mail-html.ts`), and its text is derived there, never
      taken from the post. Each has a raw length cap checked before anything
      parses it (Compose 100,000 characters, the portal 40,000, the plan
      80,000; `RICH_LIMITS` in `src/lib/rich-text.ts`), Compose's send and
      the portal's post read at most 640 KB and 256 KB (`maxBytes`), and a
      link whose address the allowlist would drop is refused with a 422
      naming its words, nothing saved or sent. No page sets HTML with
      `dangerouslySetInnerHTML` except `src/components/JsonLd.tsx`, which
      writes every `<` in the structured data as its code, so no text can
      close the tag (`style-system.spec.ts` fails on any other): stored
      writing is drawn by `RichText` as React elements, which checks every
      tag and href again (`parseRich`, `isSafeHref`). On the site, every link that isn't
      the site's own shows its host after its words (an email or phone link
      its address or number), whoever wrote it, unless the words already
      say it, so a link can't pass as something it isn't; the owner's alerts
      show a client's links the same way. A link counts as the site's own
      only on SITE_URL's host or the request's, matched exactly, at a path
      the site serves for this project (its portal page, questionnaire,
      inquiry link and files, or the booking page), or at the exact address
      of a Studio link or a link Julian added (`siteLinkWords` in
      `src/lib/project-links.ts`); a preview copy, another host or another
      project's link reads its host. Words never hide the host: a link with
      a name in front of its host always shows the real one, an
      international host is compared as punycode (`shownBeside`), and the
      direction overrides and isolates (U+202A to U+202E, U+2066 to U+2069)
      are taken out of the words, so no text can turn the host round. Nesting
      is capped where HTML is read (100 open tags in `parseRich`, 200 in the
      mail cleaner), so no stored body is deeper than the code that draws it.
      The email drafter links only through markers from a closed registry
      built for each request (`src/lib/email/link-markers.ts`), and only the
      keys that request offered resolve: `link-1` to `link-8` come only from
      what Julian wrote (the steer, the plan, the payment line), and nothing
      a client wrote or can edit (their name, the partner's, the project's,
      the venue, messages, answers) is registered or can form a marker
      (`withoutMarkers`). Voice samples keep a link's words, never its
      address. Sentry events from these paths carry tags and counts only,
      never a message's HTML or text.
- [ ] Each project's reply address carries a secret token
      (`client_records.reply_token`). Anyone who has the address can post to
      that project's thread. A message from anyone who isn't the client, the
      partner, someone on the Cc list, a second photographer or the owner is
      held for the owner alone, and his alert ("[Held for review]") has no
      Reply-To, so answering it can't reach them, and only names their files.
      A one-off Cc from Compose is held the same way. A thread address whose
      token names no project gets a tags-only Sentry warning (stage
      `no-project`); mail on the inbound domain with no thread address is
      ignored, with nothing stored and nothing sent to Sentry.
- [ ] Mail on a thread address from someone the site knows (the owner, the
      client, the partner, someone on the Cc list, a second photographer) is
      believed only when Resend's own check passes and its From line names
      one sender. The check is the received
      email's `authentication` result (DKIM signed by the From domain, or
      DMARC passed), computed on arrival rather than read from the message's
      headers, which the sender writes
      (https://resend.com/docs/api-reference/emails/retrieve-received-email).
      One sender (`singleSender` in `src/lib/email/inbound.ts`) is read from
      the whole From line in `headers.from` (the event's `from` is only the
      bare address): not JSON text, one "@" outside quotes and comments once
      decoded, no other address in the name or a comment, ending with the
      address Resend reports, and exactly one From field in the header block
      of Resend's raw copy. Whether the line named one sender is stored with
      the row (`single_sender`), and the stored From is never a cut of the
      line, so nothing later re-reads a forged line. Anything else from a
      known sender is held, and each is a Sentry warning (stage `sender-auth`,
      tags only: who, DKIM, DMARC). Review held messages on the thread.
- [ ] A held reply of the owner's goes out only when he presses Release on
      the thread, and only to the people it was held for who are still on
      the project at that address (`releaseTarget` in
      `src/lib/message-visibility.ts`): an address that is nobody's on the
      project now is named under the button and never sent to, and with none
      of its To left there is no Release (the route answers 409). A hold from
      before the people rule goes to the client's current address alone, as
      it promised. A held message from the client, the partner, someone on
      the Cc list or a second photographer is confirmed with "It's from …" on
      the thread, which only shows, and the route only accepts, for a message
      whose From line named one sender when it arrived, from an address that
      is one of those people's now. A message held as a stranger's is never
      confirmed, even after its address joins the project, since its From
      fields were never counted. Until then the couple's and a Cc person's
      stay his alone, and a photographer's stays his even after; confirming
      sends nothing to the client. A reply of the owner's that still quotes
      one of the site's alerts after the quoted history is cut (an admin
      project link, noreply@, or the alerts' fixed wording; `quotesAlert`) is
      never sent, and Release refuses it too. The inquiry and questionnaire
      alerts, which carry the AI assessment and admin links, set Reply-To to
      the project's reply address, so a Gmail answer to one passes these
      checks before anything reaches the client. Only an alert with no
      project, or no reply address set up, replies straight to the client;
      its footer names what to take out of the quote when the alert holds
      it (the line on who else is on the date, the assessment, the project
      links, a questionnaire's file links). Where his answer from Gmail
      goes follows the people rule (`ownerReply` in `src/lib/email/relay.ts`):
      one that also went to someone not on the project is filed, never
      relayed, and he is told when that left out the client or the partner;
      one that reached the client and the partner both, or had the thread
      address only as a hidden copy, is filed too, so nobody on the Cc list
      gets a copy addressed only to them; otherwise it goes only to the
      people it didn't reach.
- [ ] Alerts never take a name from the email. The From name of an alert
      that carries someone's message comes from the record (the client's or
      the partner's name, else their address before "@"; a Cc person's
      address before "@"; a photographer's stored name or address), loses
      control characters, quotes and backslashes, is capped, and is always
      written as a quoted string, "(unverified)" included when it was held.
      Its Reply-To is the project's reply address (the couple's, a Cc
      person's and portal alerts) or the photographer's stored address, so a
      forged message can only send the owner's answer to the real people.
      The partner's name (`partner_name`) is client-editable: the partner
      edits it in the portal, and a form can write it. It reaches the
      owner's alerts and views, cleaned as above, and never mail to the
      client: the client's note about a new partner and the partner's invite
      name the saved address alone, and a send's To and Cc carry bare
      addresses, never a name.
- [ ] Mail to the couple carries Message-IDs of its own thread in
      `In-Reply-To` and `References`: the couple's (every message they can
      see, the partner's and a Cc person's mail the couple was on included)
      and the owner's (his Bcc copies, his own originals behind relays and
      filings, and the site's alerts about the people's messages, a held
      message's alert included). Never another sender's Message-ID: not a
      held message's own, a venue's, a stranger's, a photographer's, or a Cc
      person's from mail the couple wasn't on. A send with anyone in Cc
      carries only the ids the site or the owner made (the site's sends,
      filings, his originals behind relays, the alerts), never one the
      couple or a Cc person made, so their own Message-IDs never reach a Cc
      mailbox; a project's first send, with none of those yet, uses the
      others so it still threads. Each
      id is checked (`isMessageId`: printable ASCII with no spaces, an "@"
      with text on both sides, none of `( ) < > , ; : \`, at most 250
      characters) and re-bracketed; nothing else from a received email's
      headers goes into In-Reply-To or References. A received Subject
      reaches an outgoing subject (the stranger's and second photographer's
      alerts, a relay, the thread subject) only as one line (`oneLine` in
      `send.ts`), so it can't add a header; the second photographer's alerts
      and the thread subject also drop its reply prefixes.
- [ ] Mail threads across a booking's sessions only through the booking
      predicate. `src/lib/booking-thread.ts` is the one read that puts
      several projects' messages together for mail, the owner's thread and
      the AI tools: a session counts only while a `bookings` row has its
      `bundle_id` and its pair of addresses is the asked session's, and one
      whose pair differs is left out and reported (stage `pair`), so one
      couple's Message-IDs and subjects never reach another's mail. Each row
      is judged with its own session's people (`RowPeople` in
      `src/lib/message-visibility.ts`): a Cc person on one session is a
      stranger on another, held mail stays on its session, and a send goes
      only to its own session's people and Cc list. A reply files on the
      session its In-Reply-To names, before any other id it carries. Mail
      with no ids from someone on a booking's Cc lists files only on a
      session whose list holds them. The owner's answer to the alert of a
      message that moved is relayed only when it moved within the booking,
      between sessions with the same pair. In the couple's portal, an answer
      to a people notice sent on any session stays out of the other one's
      view. A read of the booking that fails sends nothing under a subject
      or ids taken from one session alone.
- [ ] Site mail never passes as the owner's writing. The marker header
      (`X-JPP-Sent-By`, in any value or position) still drops mail that
      carries it, so a loop through a forwarding rule stops there, but its
      absence proves nothing: mail whose Message-ID matches one a site send
      went out under, on any project, is dropped whatever its headers say, as
      is mail from the alerts sender, or from the site's client sender
      (`RESEND_FROM`) when that isn't one of the owner's addresses
      (`ADMIN_EMAIL`, the contact email, `CONTACT_EMAIL`, `INQUIRY_TO`). A
      DKIM pass for julian@ proves the domain sent it, not that Julian wrote
      it, since the site itself sends signed julian@ mail to any address a
      form is given. So the site sends from julian@ only mail on a thread,
      which records its row and the Message-ID the sending webhook reports
      (a row that fails to save is a Sentry warning, stage `record`, and the
      one gap); mail with no thread (the portal sign-in link, a
      collaborator's invite, the partner's portal invite, a confirmation
      whose project couldn't be stored) goes from the alerts sender, which
      is dropped as site mail if it comes back (`sendEmail`).
- [ ] Files sent to a thread address are read from Resend into memory when
      they travel on, and never stored. A verified client's, partner's, Cc
      person's or second photographer's files ride on the owner's alert; a
      held sender's or a stranger's are only named, since the alert is
      signed by the studio's domain and a held sender may be forged (a held
      sender's go to the owner once he confirms the message). A photo in the
      body (an embedded image over 100 KB) counts as a file in mail from
      anyone but the owner. The owner's files on a relay go to the people it
      goes to. A blocked file type, or more than 29 MB in all, is never sent
      on.
- [ ] Mail to a `log+<token>@` address is filed only. The forward itself
      must be verifiably the owner's (one of his addresses, one sender, the
      check passing); anything else there is filed as unverified, for him
      alone, and never sent. A verified forward's blocks are each believed as
      they read (their From, To and Cc), since the owner chooses what he
      forwards there, and a block that claims the client's address is filed
      as theirs. An email of his own from Gmail that the thread has already,
      which only he sees, is shown to the couple by a forward only when it
      went to those of the two the block names and its words are the
      block's from first to last (`forwardShows` in
      `src/lib/email/forwarded.ts`).
- [ ] The owner's mail from Gmail as julian@ is filed from Resend's own
      record of what it sent (the `email.sent` event and its get, and the
      daily check's walk of its list), through the API key alone: nothing
      gets access to his Google account. Only a copy from one of his
      addresses, carrying Gmail's own id (`X-Gmail-Original-Message-ID`) and
      no `sent_by` tag, is his; every site send carries the tag
      (`sent_by=site`, and `sent_by=check` on `npm run email:check -- --send`)
      and never that header. Resend reports each recipient's copy alone, so
      To, Cc and Bcc can't be told apart: every gmail row, with its
      recipients, is shown to the owner only, never in the portal or View as
      client. The HTML kept beside a message's text (`body_html`) is cleaned
      to an allowlist (`cleanMailHtml`: a few formatting tags, absolute
      http, https, mailto and tel links, no other attribute), its quoted
      history and sign-in tokens removed, and never rendered as raw HTML.
      Compose sends and portal posts write it too, cleaned on the server by
      `cleanWrittenHtml` to the same allowlist; every link kept anywhere is
      http, https, mailto or tel, checked by the one `isSafeHref` in
      `src/lib/rich-text.ts`.
      Move and New project from this message are the owner's alone and send
      nothing, and his answer on a project's reply+ address to the alert of
      a message that has moved since is never relayed to that project's
      people.
- [ ] Mail to julian@ handed over by the Email Worker (`/api/email/direct`)
      is trusted only as far as Cloudflare's own sender check goes: the
      Worker passes the Authentication-Results value Cloudflare's receiving
      server (`mx.cloudflare.net`) wrote, and the site never reads one from
      the message, where the sender writes. A verified email from the
      client's or the partner's address reaches the couple's portal and
      counts as the client writing; a held one does only after the owner
      confirms it on the thread, and a second photographer's stays
      owner-only after confirming. A verified one from someone on the Cc
      list shows in the portal only when the client or the partner was on
      it, and anything else is filed for the owner alone. The sender's own
      address in To or Cc is passed over, so copying themselves changes
      nothing. Someone on an open project's Cc list who copies its client
      or partner is filed on that project, unless they have an open project
      of their own. Mail from someone on a Cc list that
      their own open project or a copied client doesn't place first is
      filed on the one open project whose list holds them (or, with none
      open, the one lost one); on several open lists, or only closed
      projects' lists, it isn't filed, and it never starts a new inquiry. A
      stranger's email starts a new inquiry only from a verified sender,
      through strict filters, at most five a day. Every address the Worker
      passes (From, To and Cc) is looked up only when it is a plain address
      (`plainAddress` in `src/lib/email/inbound.ts`), since postal-mime keeps
      a quoted local part as written, so an address can hold PostgREST's
      filter syntax. A sender whose address isn't plain is filed only by
      the filing address, a Message-ID it answers, or a client or partner
      it copies in, and is otherwise turned away as having no sender
      (`no-sender`), so it never starts a new inquiry. Ownership is two
      equality queries, one on `email` and
      one on `partner_email` (`ownedRows` in `src/lib/clients.ts`), never an
      `.or()` on an address, and every lookup in an array column (the Cc
      lists, the second photographers) goes through `arrayHas`, whose filter
      quotes each element. The endpoint needs the shared secret, sends
      nothing in answer, and logs no address, subject or body.
- [ ] Portal reads/writes always resolve the record id from the verified
      session cookie, never from a URL or request body (no IDOR). Confirm any
      new portal route follows this.
- [ ] The `/admin` area (owner-only) uses a separate session cookie + the
      `ADMIN_EMAIL` allowlist. Admin write routes (`/api/admin/*`) verify the
      admin session server-side, independent of the proxy gate.
      `robots.ts` disallows every private area from one list,
      `PRIVATE_PREFIXES` in `src/lib/recording.ts` (`/admin`, `/portal`,
      `/files`, `/studio`, `/client`), plus `/api/`. A new private top-level
      route goes in that list, which also keeps it out of analytics.
- [ ] **Vercel Blob** for project files: portal and admin uploads,
      questionnaire uploads and the captured plan PDFs are in a private
      store, and are PII. No browser can open a stored address: every page
      and email links a file through `/files/<projectId>/<key>`, where the
      key names the file without its name. The route opens it only for the
      owner signed in to the admin, the project's client or partner (its
      links and files, never the questionnaire uploads, since anyone can
      submit answers matched to a client's email; files in held answers open
      for the owner alone), or a second photographer
      (the kinds meant for them and the questionnaire uploads they shoot
      from).
      Anyone else, an unknown key and a missing file get the same 404, and a
      visitor with no session is sent to sign in and back. Files are served
      `Cache-Control: private, no-store`, `nosniff` and `noindex`, with a
      download name whose extension comes from the served type. Submitted
      answers may name only that form's own uploads, hidden fields and extra
      keys included, so a client can't make the route serve another file by
      writing its address into their answers. A form sent by the client or
      partner signed in may also name the files that project's own answers
      list for the same question already, whichever form they came from. The
      address of a stored file
      is still sensitive: the admin's "View raw JSON" shows it, owner only.
      Removing one's entry (the prompt says the file is deleted) or deleting
      the project deletes the file, and its link answers 404 straight away,
      unless another project still lists it. A delete that fails on removal
      leaves the entry removed and names the stored path to delete in the
      Vercel Blob dashboard; one that fails on project delete keeps the
      project, so deleting again retries. Once the project has gone, the
      uploads its answers and held answers list go too, up to 50, each only
      when no other project or booking holds it. Anyone can send answers, so
      a failure there is reported and never keeps the project. What it leaves,
      and uploads never linked, are the file cleanup's; see "Vercel Blob files
      nothing uses" under Vercel. On a laptop or a preview the answers'
      uploads are left alone, since another database can't say who else uses
      them.
- [ ] The Sanity dataset is public, and that includes site settings' how-to-pay
      lines and each service's booking terms. Put a Zelle or Venmo handle there
      only if it can be public.

## Resend

- [ ] **Verify a custom domain** (`julianperezphotography.com` or a
      subdomain like `mail.`) so inquiries don't ship from
      `onboarding@resend.dev`. Resend dashboard → Domains.
- [ ] Publish **SPF**: `v=spf1 include:resend._spf.resend.com ~all` (copy
      the exact string Resend shows in your region).
- [ ] **DKIM** — copy Resend's three CNAME records into DNS.
- [ ] Publish **DMARC**. Start at `v=DMARC1; p=none; rua=mailto:julian@julianperezphotography.com`
      for a one-week soak, then tighten to `p=quarantine`.
- [ ] Resend dashboard → **API Keys**: scoped to this project only, no
      org-wide keys. Revoke any key that leaves a laptop or an agent
      transcript.
- [ ] Resend dashboard → **Webhooks**: one webhook, pointed at
      `https://julianperezphotography.com/api/email/webhook`, sending the
      delivery, sent and received events (`email.sent` is required: it files
      the owner's mail from Gmail, and `npm run email:check` fails without
      it). Its signing secret matches `RESEND_WEBHOOK_SECRET`.
- [ ] Run `npm run email:check` after any DNS or Resend change. It reports
      SPF, DMARC, the sending domain and its DKIM records, the receiving MX,
      and the webhook, with a fix for each failure.

## Sentry

- [ ] All three runtimes share `sentry.shared.ts`. `dataCollection` turns
      off every kind of request data Sentry collects by default (visitor
      details, headers, cookies, bodies, query strings, database values), and
      `traceLifecycle` is "static": a streamed trace never passes the scrub.
      `sentry-scrub.spec.ts` sends an error, a message and a trace through the
      Node server's SDK and fails if anything private is in them, so run it
      after a Sentry upgrade. The edge and browser SDKs take the same options
      but don't run in that test: after an upgrade, look at one event from
      each. The Node server also keeps a report that repeats the last one
      (`keepRepeats`), since Sentry's own filter compares only the words and
      would drop a second client's. Before an event leaves, the request is cut
      to its URL and method (no body, headers or cookies), and stack-frame
      local variables are
      removed. Breadcrumbs (requests and page navigations), traced spans
      (outgoing requests, the browser's fetches and the incoming request's
      target) and the event's own request lose their query strings and
      fragments, and so does Next's request context on an error; their
      addresses are cut to the origin and path, so a file address sent to
      Blob, an email in a Supabase filter, an admin search for a client or a
      sign-in link's token never reaches Sentry in an error, a transaction or
      a breadcrumb. A Blob file's own address holds its name in its path, so
      every Blob address in a request URL, a breadcrumb, span data, trace
      data, a span's description or the transaction's name is cut to the
      store's origin and `/[file]` (`withoutBlobPaths`), and a span to a Blob
      host has its path set to `/[file]`. A `/files/<projectId>/<key>` link
      carries no name and is left as it is. There is no Session Replay: a
      replay records link addresses before any mask applies, and each page's
      full address, query included, in a record none of these hooks reach,
      so a client's form link or an admin search would leave in one. Lint
      fails on `Sentry.replayIntegration` (`eslint.config.mjs`). Keep any new
      Sentry config on these shared options, with Replay off.
- [ ] The e2e suite turns Sentry off on the server, the edge and in the
      browser (`NEXT_PUBLIC_SENTRY_OFF=1` in `playwright.config.ts`, read by
      `sentryEnabled` in `sentry.shared.ts`), so no run reaches the live
      project. Never set it in production.
- [ ] The daily job's check-ins (`src/lib/cron-monitor.ts`) pass none of
      those scrubbers, so nothing read from a project may go in one. A
      check-in holds its id, the monitor's name and settings, the status, how
      long the run took, the release, the environment and its trace's ids.
      Around it go the time it was sent, the SDK's name and version, the
      project's public key, the sampling values and the route's name. Only
      production sends them, and a call that's refused, or that finds no store,
      sends nothing. `cron-monitor.spec.ts` runs the real SDK and fails if
      anything else is in one, so run it after a Sentry upgrade too.
- [ ] The DSN in `sentry.shared.ts` is public by design. It can submit
      events but not read them. Rotate the project key in Sentry only if
      spam events start arriving.
- [ ] The Content-Security-Policy is sent as
      `Content-Security-Policy-Report-Only` and reports violations to the
      site's own `/api/csp-report` route. It cuts each report's addresses
      (the page, the referrer, the blocked address and the source file) to
      their origin and path, drops the script sample (`scrubCspReport` in
      `sentry.shared.ts`), then forwards the report to the Sentry project's
      security endpoint; a report sent straight to Sentry would carry the
      visitor's full address. The route takes reports up to 8 KB, 60 in 10
      minutes per IP (per instance), and answers 204 whatever the forward
      does; a failed forward is a Sentry warning (`stage: "forward"`).
      Review those reports in Sentry. Once they go quiet, the next step is to enforce the policy: send it as
      `Content-Security-Policy` in `next.config.ts`. Its `connect-src` allows
      Vercel Blob's upload API (`https://vercel.com/api/blob/`), which a
      browser's upload calls, and not the store's hosts: the browser never
      fetches a stored file from Blob. `media-src` keeps the Blob hosts for
      the public films.
- [ ] Sentry → **Settings** → **Members**: only Julian. 2FA on.

## Analytics

- [ ] GA4, Vercel Analytics and Speed Insights count only the pages
      `recordable` in `src/lib/recording.ts` allows: never the private areas
      (`/admin`, `/portal`, `/files`, `/studio`, `/client`), and a form page
      (`/questionnaire`, `/inquire`) only when its query holds nothing but
      the service a service page's Inquire button names, the bundle its "Ask
      about this bundle" link names beside it, campaign tags
      (`utm_*`) and ad click ids. A keyed or prefilled form link isn't
      counted. A counted hit's address keeps the origin and path plus the
      campaign tags, and its referrer never names a private page or carries
      a query (`safeReferrer`). GA4 (`src/components/SiteAnalytics.tsx`)
      sets up its queue on the first counted page of a visit and sends one
      page_view of its own per counted path. gtag.js is asked for once that
      page is quiet, at its first use or after 4 seconds, whichever is first,
      and at once from an ad; a wait that ends on the way to a private page,
      or on one, loads nothing. Moving from a counted page into one that isn't
      reloads that page, so it arrives as a full load, where gtag.js never
      loads. Vercel's two drop their events on pages that aren't counted.
- [ ] GA4 Admin → **Data streams** → the site's stream → **Enhanced
      measurement** → Page views: "Page changes based on browser history
      events" stays off. With it on, gtag sends a page_view of its own on
      each soft navigation, with the address as it is. The rule above
      depends on it.
- [ ] GA4 Admin → **Data streams** → **Redact data**: `key`, `project`,
      `q`, `email`, `phone`, `fullName` and `mc_eid` are listed as URL query
      parameters to redact. This is the backstop, should an address slip
      past the rule.
- [ ] The e2e suite's Chromium can't resolve Google's analytics hosts
      (`--host-resolver-rules` in `playwright.config.ts`), so no run sends a
      hit to the live property.

## Twilio

- [ ] Twilio Console → **Account Settings** → 2FA enabled.
- [ ] Messaging Service → **Geo-Permissions** — restrict to the United
      States and Canada. The site texts no other number
      (`textableNumber` in `src/lib/sms.ts`), and its logs and errors say
      that a text wasn't sent, never to whom, what it said, or Twilio's own
      words, which can repeat the number.
- [ ] **Spend cap** configured at Account Settings → Usage Triggers — alert
      and/or auto-suspend at a low monthly ceiling (e.g. $20).
- [ ] Rotate `TWILIO_AUTH_TOKEN` if it has ever been shared, including via
      agent conversations or pasted into a terminal history.

## Google Places API

- [ ] Google Cloud Console → **APIs & Services** → **Credentials** →
      the Places API key.
- [ ] **API restrictions** — restrict to "Places API (New)" only.
- [ ] **Application restrictions** — None. The key is used by the site's
      server alone, whose calls name no page, so a key held to websites (HTTP
      referrers) is refused with a 403, and the server has no fixed address to
      hold it to. The API restriction above and the quota cap below are what
      limit it. It is never sent to a browser.
- [ ] **Billing → daily quota cap** — Places is paid per request. 1000/day
      is ample for this site and forms a hard ceiling if the key ever leaks.

## Cloudflare

- [ ] Email Routing → Routing rules: the julian@ rule's action is "Send to a
      Worker", `mail-filing`. One rule for julian@, never a second (the first
      match wins). Its Gmail destination stays verified.
- [ ] Workers → `mail-filing`: `workers.dev` and preview URLs are off
      (`workers_dev = false`), so it runs only for email. Its secrets are
      `FILING_SECRET` and `FORWARD_TO`; `npx wrangler@4 secret list --config workers/mail-filing/wrangler.toml` shows
      their names, never their values. Run `npx wrangler@4 logout` after a
      deploy so no Cloudflare token stays on the machine.
- [ ] Rolling back: set the julian@ rule's action back to "Send to an email"
      with the Gmail address, then unset `MAIL_FILING_SECRET` in Vercel and
      redeploy. Attack Challenge Mode on Vercel pauses filing (see Vercel).

## Domain / DNS

- [ ] Registrar 2FA enabled.
- [ ] **Registrar lock** (transfer lock) enabled — prevents unauthorized
      domain transfers.
- [ ] **DNSSEC** enabled at the registrar if supported (Cloudflare,
      Namecheap, Google Domains all do).
- [ ] **CAA records** published allowing only the CAs you use. Vercel uses
      Let's Encrypt: `0 issue "letsencrypt.org"`.
- [ ] After HSTS has been live for 30 days without issues, submit the
      domain to the **HSTS preload list** at https://hstspreload.org.
      Preload bakes HSTS into Chromium, Safari, and Firefox for first-time
      visitors.

## GitHub

- [ ] 2FA enforced on Julian's account.
- [ ] Repo Settings → **Branches** → branch protection on `main`: require
      PR reviews (1), require the **CI / check** status to pass, restrict who
      can push.
- [ ] Repo Settings → **Secrets and variables** → Actions: none. CI runs the
      tests on a database it starts on the runner and points every provider
      at the fake server, so it needs no key, and a pull request from a fork
      or Dependabot has none to reach.

## Ongoing hygiene

- [ ] `npm audit` monthly; `npm audit fix` for anything non-breaking.
      Record any major-version bumps as follow-up tasks rather than
      running them inline with other work.
- [ ] Review Vercel deployment logs after each publish for unexpected
      errors.
- [ ] Review Resend Activity weekly — bounces, complaints, unexpected
      volume.
- [ ] Quarterly: audit the Vercel, Sanity, Resend, Twilio, and Google
      Cloud member lists.
