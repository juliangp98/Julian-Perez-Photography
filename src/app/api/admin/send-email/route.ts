// POST /api/admin/send-email: the owner sends an edited pipeline email to a
// project's client. To comes from the record, never the body: the client and
// the partner (threadRecipients), even when the thread can't be read, and
// never the partner of a surprise until its day has passed (mailPeople). Cc is
// the project's saved list, or the send's own list from the body, each
// address checked first (peopleRefusal: not the client's, the partner's or
// the studio's own; a second photographer may be copied once, never kept);
// a refusal names the address and nothing is sent. With anyone in Cc the
// body's form links lose the project's key, and on a booking's session every
// session's key (withoutSessionKeys in src/lib/email/booking-mail.ts), so the
// forms open empty for everyone on it, and the answer says so (`unkeyed`). The
// owner gets a copy where his alerts go (ownerAddress), and the response says
// whether it left and why not. Once it has gone, the template it started from
// moves the project on: its status, its next follow-up, the date hold
// (applySendEffects in src/lib/email/apply-send.ts). The response says what
// moved, a review request's anniversary email cleared from the booking's
// other sessions included, and `noHold` when no hold started because someone
// else has the date. A template for a booking's sessions alone
// (bookingOnly) is refused on a one-off with 422, and nothing goes; so is one
// for the client alone (clientAlone) with a partner it'd reach or anyone in Cc,
// or under the thread's subject.
//
// The recap, the quote and its follow-up say the date is theirs to take, so
// the date is checked right before they go (readDateCheck): one whose text
// still promises a date a booked or held wedding has is refused with 422 and
// the reason (dateRefusal in src/lib/email/date-lines.ts), with the projects
// on that date as `taken`. A clash that only warns, or a check that couldn't
// be read, stops nothing, and neither is a retry of an email that already went
// under its key checked again.
//
// `keep` names Cc addresses to save on the project once the email has gone,
// each through savePeople (src/lib/email/people-change.ts) under its own key
// (<idempotencyKey>-<hash of the address>), so a retried send saves and tells
// the client once. A refusal (the list filled since the page was drawn, the
// people SQL not run yet) or a failed save is reported per address in
// `kept`, and never undoes the send.
//
// One conversation per project, or per booking on a booking's session (the
// thread read across its sessions, readThreadRows in
// src/lib/booking-thread.ts): when the thread has a subject (threadSubject in
// src/lib/email/thread-mail.ts), the email goes as "Re: <thread subject>"
// and the typed subject is ignored, unless `newSubject` starts a new
// conversation under the typed one. With no thread subject, the typed subject
// is required. The thread is read once, at send time, so a subject that
// appeared after the page was drawn wins, and the response carries the
// subject that went. The email still goes from the session: its reply
// address, its people, its Cc list and the row it records. A thread that
// can't be read sends nothing (503) when no subject was typed, or when the
// email carries a Cc on a project with a booking id, whose other sessions'
// form keys only that read names. A send Resend already took under the same
// key with another body answers that it may have gone already, with no
// failed row.
//
// The body comes as HTML from Compose's editor (`bodyHtml`). The server
// cleans it (cleanWrittenHtml, with Compose's limits) and derives its text,
// never trusting a text the browser sends beside it; a refusal (no words, too
// long, a link that isn't a web, email or phone address) answers 422 and
// nothing goes. The email's HTML part draws the cleaned body in the branded
// layout, its text part is the derived text, and the thread row keeps both,
// the cleaned body without the layout. A page left open from before posts
// `body` as text alone, which is sent as it always was, with no HTML kept.

export const runtime = "nodejs";

import { NextResponse } from "next/server";
import { z } from "zod";
import { render } from "@react-email/components";
import * as Sentry from "@sentry/nextjs";
import { apiError, defineRoute } from "@/lib/api-route";
import { getClientFull } from "@/lib/clients";
import { parseRich, refusalMessage, RICH_LIMITS, unfilledParts } from "@/lib/rich-text";
import { getSiteSettings } from "@/lib/content";
import { normalizeEmail } from "@/lib/field-format";
import { readThreadRows, type BookingThreadRead } from "@/lib/booking-thread";
import { CC_MAX } from "@/lib/people-limits";
import { mailPeople } from "@/lib/bookings-store";
import { readDateCheck } from "@/lib/date-check-store";
import { peopleRefusal, threadRecipients } from "@/lib/project-people";
import { dateRefusal, quotesDate } from "@/lib/email/date-lines";
import { EMAIL_TEMPLATES } from "@/lib/email/email-pipeline";
import { clientAlone, CLIENT_ALONE_REFUSAL } from "@/lib/message-visibility";
import { applySendEffects, bookingBeforeSend, bookingOnlyRefused } from "@/lib/email/apply-send";
import { BOOKING_REFUSAL } from "@/lib/bookings";
import { ownerAddress } from "@/lib/email/notify";
import { sendEmail, EmailError, describeEmailFailure, type SendResult } from "@/lib/email/send";
import { peopleNames, threadSubject } from "@/lib/email/thread-mail";
import { studioMatch } from "@/lib/email/email-helpers";
import { mailHash } from "@/lib/email/inbound";
import { withoutSessionKeys } from "@/lib/email/booking-mail";
import { cleanWrittenHtml } from "@/lib/email/mail-html";
import { savePeople } from "@/lib/email/people-change";
import {
  BrandedEmailLayout,
  PipelineEmailTemplate,
} from "@/lib/email/email-templates";

const TEMPLATE_IDS = EMAIL_TEMPLATES.map((t) => t.id) as [string, ...string[]];

// An address as Compose posts it: any text, since whether it's one plain
// address is a refusal with its reason.
const address = z.string().trim().min(1).max(320);
const same = (a: string) => normalizeEmail(a);

// The most a text body from a page left open may be, as it always was.
const TEXT_BODY_MAX = 20_000;

const schema = z
  .object({
    projectId: z.string().min(1),
    // The template the email started from, when there was one. Sending applies
    // what that template does to the project.
    templateId: z.enum(TEMPLATE_IDS).optional(),
    // The subject typed in Compose. Used only with `newSubject`, or when the
    // thread has no subject yet.
    subject: z.string().max(300).optional(),
    // Start a new conversation under the typed subject instead of answering
    // under the thread's.
    newSubject: z.boolean().optional(),
    // The email as Compose's editor wrote it. The cleaner decides what is
    // kept; only its length as sent is bounded here.
    bodyHtml: z.string().max(RICH_LIMITS.compose.raw).optional(),
    // The email as text, from a page open since before Compose wrote HTML.
    // Ignored beside `bodyHtml`.
    body: z.string().max(RICH_LIMITS.compose.raw).optional(),
    // One per composed message, so a retried or double-clicked send goes once.
    idempotencyKey: z.string().uuid().optional(),
    // It began as an AI draft, so it's never taken as a sample of Julian's
    // own writing.
    aiDrafted: z.boolean().optional(),
    // This send's Cc. Absent: the project's saved list.
    cc: z.array(address).max(CC_MAX).optional(),
    // Addresses in `cc` to save on the project's Cc list once it has gone.
    keep: z.array(address).max(CC_MAX).optional(),
  })
  // HTML (even empty, so the cleaner answers it), or a text body as a page
  // left open sends it.
  .refine(
    (d) => d.bodyHtml !== undefined || (d.body !== undefined && d.body.length >= 1 && d.body.length <= TEXT_BODY_MAX),
  )
  // Keeping an address saves it and emails the client, once per send: that
  // needs the send's key, and the address in its Cc.
  .refine((d) => !d.keep?.length || !!d.idempotencyKey)
  .refine((d) => !d.keep?.length || d.keep.every((k) => d.cc?.some((c) => same(c) === same(k))));

// What happened to one kept address.
type Kept = { email: string; saved: boolean; notice: "sent" | "failed" | "none"; reason?: string };

// What the route reads: both fields at their caps, at up to 3 bytes a
// character, and the rest of the post.
const MAX_BYTES = 640 * 1024;

export const POST = defineRoute({
  route: "admin/send-email",
  auth: "admin",
  schema,
  rateLimit: { max: 20, windowMs: 10 * 60 * 1000 },
  maxBytes: MAX_BYTES,
  run: async ({ projectId, templateId, subject: typed, newSubject = false, body, bodyHtml, idempotencyKey, aiDrafted, cc, keep }) => {
    // The HTML, cleaned, and the text derived from it, before anything else:
    // what can't go is refused with nothing read, sent or kept.
    let written: { html: string; text: string } | undefined;
    if (bodyHtml !== undefined) {
      const clean = cleanWrittenHtml(bodyHtml, RICH_LIMITS.compose);
      if (clean.refused) return apiError(422, refusalMessage(clean, "compose") ?? "Write a message first.");
      written = clean;
    }

    const record = await getClientFull(projectId);
    if (!record) return apiError(404, "That project wasn't found.");
    if (!record.email) return apiError(409, "No email on file for this client.");
    // The template it started from: one for a booking's sessions goes only
    // on a session of a booking.
    const template = EMAIL_TEMPLATES.find((t) => t.id === templateId);
    if (template && (await bookingOnlyRefused(record, template, "admin/send-email"))) {
      return apiError(422, BOOKING_REFUSAL.bookingOnly);
    }
    const settings = await getSiteSettings();

    // Who it goes to, from the record: To the client and the partner, Cc this
    // send's list or the saved one. Each Cc address is checked before
    // anything goes, against everyone on the project, a surprise's partner
    // included; the list's count is savePeople's, after the send.
    const people = await mailPeople(record, "admin/send-email");
    const kept = new Set((keep ?? []).map(same));
    const copied = [...new Set((cc ?? people.cc).map(same))];
    const studio = studioMatch(settings);
    for (const a of copied) {
      const reason = peopleRefusal(a, "cc", record, studio, { count: false, photographer: kept.has(a) });
      if (reason) return apiError(422, `${a}: ${reason}`);
    }
    const recipients = threadRecipients(people, { cc: copied });
    const alone = clientAlone(template?.id);
    if (alone && recipients.to.length + recipients.cc.length > 1) return apiError(422, CLIENT_ALONE_REFUSAL.people);

    // The thread, read once (across the session's booking): its subject
    // decides what this email goes under, and sendEmail builds the reply
    // headers from the same read. Without it the email goes under the typed
    // subject, and sendEmail reads the thread itself. Nothing goes, and the
    // answer says to try again, with no subject typed (Compose showed the
    // thread's, read-only), or with a Cc on a project that may be a booking's
    // session, whose other sessions' form keys are unknown without the read.
    let thread: BookingThreadRead | undefined;
    try {
      thread = await readThreadRows(projectId, { route: "admin/send-email" });
    } catch (err) {
      Sentry.captureException(err, { tags: { route: "admin/send-email", stage: "thread-rows" }, level: "warning" });
    }
    const current = thread ? threadSubject(thread.rows, thread.rowPeople) : undefined;
    const onThread = !newSubject && !!current;
    const own = typed?.trim() ?? "";
    if (alone && onThread) return apiError(422, CLIENT_ALONE_REFUSAL.subject);
    if (!thread && ((!newSubject && !own) || (recipients.cc.length > 0 && !!record.bundleId))) {
      return apiError(503, "Couldn't read the thread, so nothing was sent. Try again.");
    }
    if (!onThread && !own) return apiError(422, "Write a subject first.");
    // With anyone in Cc, the form links of the project and of every session
    // the thread read go without their key, in the HTML (where "&amp;"
    // separates a link's parameters) and the text.
    const keyless = (value: string) =>
      recipients.cc.length ? withoutSessionKeys(value, [projectId, ...(thread?.sessions ?? [])]) : value;
    const given = written?.text ?? body ?? "";
    const text = keyless(given);
    const cleanHtml = written && keyless(written.html);
    const unkeyed = text !== given || cleanHtml !== written?.html;
    // Nothing goes out with brackets left to fill (Compose checks too; this
    // catches a page left open on an older version, and a "{{token}}" a
    // model or a paste left). Only what was typed is checked: a thread
    // subject went out already.
    const unfilled = unfilledParts(onThread ? text : `${own}\n${text}`);
    if (unfilled.length) return apiError(422, `Fill these in first: ${unfilled.join(", ")}.`);
    // A quote never goes while it promises a date someone else has. One the
    // thread already holds under this key went, so its retry isn't asked.
    const went = !!idempotencyKey && !!thread?.rows.some((r) => r.idempotencyKey === idempotencyKey);
    const date = quotesDate(templateId) && !went ? await readDateCheck(record, "admin/send-email") : undefined;
    const refusal = date && dateRefusal(date, templateId, text);
    if (refusal) {
      const taken = date.on.map(({ id, name }) => ({ id, name }));
      return NextResponse.json({ error: refusal, taken }, { status: 422 });
    }
    let subject = onThread ? `Re: ${current}` : own;

    // What a booking welcome moves is read before it goes (apply-send.ts).
    const before = template && (await bookingBeforeSend(record, template, "admin/send-email"));

    let sent: SendResult;
    try {
      // The cleaned body drawn from its tree, or a text body as it always was.
      // Rendering is deterministic, so a retry under the same key carries the
      // same HTML.
      const html = await render(
        BrandedEmailLayout({
          preview: subject,
          children:
            cleanHtml !== undefined
              ? PipelineEmailTemplate({ nodes: parseRich(cleanHtml) })
              : PipelineEmailTemplate({ body: text }),
        }),
      );
      sent = await sendEmail({
        to: recipients.to,
        cc: recipients.cc,
        replyTo: settings.contactEmail,
        bcc: ownerAddress(settings),
        subject,
        html,
        text,
        idempotencyKey,
        thread: {
          projectId,
          kind: "compose",
          template: templateId,
          aiDrafted,
          subject: onThread ? "thread" : "own",
          ...(thread ? { rows: thread } : {}),
          // The cleaned body without the layout, keyless with a Cc.
          ...(cleanHtml !== undefined ? { bodyHtml: cleanHtml } : {}),
        },
      });
    } catch (err) {
      // Resend took this key already, for a send with another body: that one
      // went. sendEmail reported it and recorded no failed row.
      if (err instanceof EmailError && err.reason === "already-sent") {
        return apiError(409, "This email may have gone already: check the thread.");
      }
      Sentry.captureException(err, { tags: { route: "admin/send-email", stage: "send" } });
      const status =
        err instanceof EmailError ? (err.reason === "not-configured" ? 503 : 502) : 500;
      return NextResponse.json(
        { error: `Not sent: ${describeEmailFailure(err)}.` },
        { status },
      );
    }

    // A repeat of a send that went under the same key went, even when its row
    // holds no Resend id, and under the subject that send had.
    const { id, repeated } = sent;
    if (repeated && idempotencyKey) {
      subject = thread?.rows.find((r) => r.idempotencyKey === idempotencyKey)?.subject ?? subject;
    }
    if (!id && !repeated) {
      return {
        ok: true,
        sent: false,
        subject,
        note: "Resend isn't set up here, so the email was logged instead of sent.",
      };
    }

    // The addresses to keep, one at a time, each under its own key. Nothing
    // here undoes the send.
    const keptOut: Kept[] = [];
    // The project as each save left it, so the next one checks against it.
    let latest = record;
    for (const a of copied.filter((c) => kept.has(c))) {
      try {
        const out = await savePeople(
          latest,
          { action: "add-cc", email: a },
          { route: "admin/send-email", key: `${idempotencyKey}-${mailHash(a) ?? a}` },
        );
        if (out.ok) {
          latest = { ...latest, partnerEmail: out.partnerEmail ?? undefined, ccEmails: out.ccEmails };
          keptOut.push({ email: a, saved: true, notice: out.notice, ...(out.reason ? { reason: out.reason } : {}) });
        } else {
          keptOut.push({ email: a, saved: false, notice: "none", reason: out.error });
        }
      } catch (err) {
        Sentry.captureException(err, { tags: { route: "admin/send-email", stage: "keep" }, level: "warning" });
        keptOut.push({ email: a, saved: false, notice: "none", reason: "Couldn't save it. Add it on the Details tab" });
      }
    }
    const sentTo = {
      to: recipients.to,
      cc: recipients.cc,
      names: peopleNames(people, recipients.to),
      unkeyed,
      kept: keptOut,
    };

    // The email has gone either way; a project that couldn't be updated is
    // reported, not surfaced as a failed send.
    if (!template) return { ok: true, sent: true, id, subject, ...sentTo };
    const { moved, notMoved, noHold } = await applySendEffects(record, template, {
      note: `${template.name} sent`,
      route: "admin/send-email",
      before,
      date,
    });
    return {
      ok: true,
      sent: true,
      id,
      subject,
      ...sentTo,
      moved,
      ...(notMoved.length ? { notMoved } : {}),
      ...(noHold ? { noHold } : {}),
    };
  },
});
