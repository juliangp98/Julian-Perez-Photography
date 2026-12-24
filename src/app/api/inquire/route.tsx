// POST /api/inquire: public inquiry form. Files the client record, assesses the
// inquiry with AI, and emails the owner (the only step that can fail the
// submission); the owner text alert and the client's email and text
// confirmations are best-effort side effects. The owner's alert keeps its own
// subject. Its Reply-To is the project's reply address when a project holds
// the inquiry, so Julian's answer from Gmail goes on the thread to the
// project's people, else the client's address; its footer says which
// (formAlertReply, formAlertFooter). When the form's address had other open
// projects it could have landed on, the alert names them.
//
// A submit is trusted on the project it lands on when it posts that
// project's key beside its id, or the poster is signed in to the portal as
// its client or partner (upsertClientFromInquiry decides, from keyFor and the
// portal session). A repeat inquiry trusted there joins the thread as the
// client writing, and promotes a held row with the same text. One without
// the link is held for the owner alone (KEYLESS_INQUIRY_DETAIL) until he
// confirms it: the alert, its preview and the owner text say it's held, the
// alert opens the project's messages and offers no draft, its footer warns
// that a reply may not reach whoever sent it, and the client's confirmation
// goes off the thread. On a booking's session, one without the link fills
// nothing, not even blanks, and is held as a repeat. A repeat that couldn't
// be put on the project's thread says so instead. A repeat's row keeps its
// first alert's Resend id, so an answer to that alert after the row has moved
// is never sent to this project's people. A repeat sent again (a retry)
// alerts again, and that second alert's id has no column to go in. The
// client's confirmation otherwise joins the project's conversation: once the
// thread has a subject it goes as "Re: <thread subject>"; a project's first
// keeps its own.
//
// A service page's "Ask about this bundle" link sends the bundle's id, which
// counts only when it's one of the bundles and has a session of the posted
// service; anything else is dropped and the inquiry goes through. The bundle
// can become the project's package (upsertClientFromInquiry says when), the
// alert and the assessment name it either way, and a repeat's message on the
// thread starts with it.
//
// While a surprise proposal's day hasn't passed (surprisesAmong), a partner on
// the project isn't one of its people here: their inquiry starts its own
// project, and an answer to the alert never reaches them. When that can't be
// checked, one through the project's own link is held there as a repeat. An
// inquiry about a bundle that names a surprise lands only on a project that
// is one already, or that takes the bundle as its package now with no partner
// on it, and else starts its own, so the project holding it is known for a
// surprise when a partner is added. A surprise gets no confirmation text,
// since a text can light up a phone beside the wrong person; the confirmation
// email still goes.

export const runtime = "nodejs";

import { z } from "zod";
import { render } from "@react-email/components";
import { getSiteSettings, getService } from "@/lib/content";
import { aboutBundle, bundleById, bundleHasService } from "@/lib/bundles";
import {
  BrandedEmailLayout,
  InquiryEmailTemplate,
  ClientConfirmationTemplate,
} from "@/lib/email/email-templates";
import { apiError, defineRoute, originOf } from "@/lib/api-route";
import { formatSubjectDate } from "@/lib/email/email-helpers";
import { ALERT_SUBJECTS } from "@/lib/email/inbound";
import { sendEmail } from "@/lib/email/send";
import { KEYLESS_INQUIRY, alsoOpenLine, formAlertFooter, formAlertReply, ownerAddress } from "@/lib/email/notify";
import { REFERRAL_LABELS, formatReferral } from "@/lib/referral";
import * as Sentry from "@sentry/nextjs";
import { sendSms } from "@/lib/sms";
import { saveAiResult, upsertClientFromInquiry, type OtherProject, type TrustedBy } from "@/lib/clients";
import { getBooking, surpriseOn, surprisesAmong } from "@/lib/bookings-store";
import { findMessageByKey, promoteHeldInquiry, recordMessage, setOwnerResendId } from "@/lib/messages";
import { INQUIRY_CONFIRMED, KEYLESS_INQUIRY_DETAIL } from "@/lib/message-visibility";
import { getSession } from "@/lib/auth-cookies";
import { keyFor } from "@/lib/form-key";
import { formKeyField } from "@/lib/questionnaire-input";
import { aiBasis } from "@/lib/ai/project-context";
import { assessInquiry, shouldAlertOwner } from "@/lib/ai/assess-inquiry";
import { draftReplyHref, triageVerdict, type InquiryTriage } from "@/lib/triage";
import { REPLY_WITHIN } from "@/lib/site-settings-data";
import { serviceNoun } from "@/lib/project-name";
import { formatEventDate } from "@/lib/field-format";
import { settleWithin } from "@/lib/settle-within";

// How long a submission waits for the AI assessment. Past it the owner email
// goes out without one (the project page's "Assess this inquiry" still works).
const TRIAGE_WAIT_MS = 8_000;

// The first line of the owner's alert on a repeat inquiry that couldn't be
// put on the project's thread.
const OFF_THREAD_LINE = "This inquiry couldn't be added to the project's thread, so it's only in this email.";

const schema = z.object({
  name: z.string().min(1).max(200),
  email: z.string().email(),
  phone: z.string().max(50).optional().or(z.literal("")),
  service: z.string().min(1),
  eventDate: z.string().optional().or(z.literal("")),
  location: z.string().max(300).optional().or(z.literal("")),
  budget: z.string().max(100).optional().or(z.literal("")),
  referral: z.string().max(100).optional().or(z.literal("")),
  referralOther: z.string().max(200).optional().or(z.literal("")),
  message: z.string().min(1).max(5000),
  // The bundle asked about, by its id. Read leniently, so one that isn't text
  // is dropped like an unknown one.
  bundle: z.string().optional().catch(undefined),
  // Optional id of a manually-created project this inquiry should attach to
  // (from a completion link). Validated against the email server-side.
  project: z.string().max(100).optional().or(z.literal("")),
  // That link's key (formKeyField): with it the submit is trusted on the
  // project. An empty or mangled one submits keyless.
  key: formKeyField,
  // Honeypot, empty from a real visitor (named hp_company to avoid collision
  // with legitimate "company" fields in questionnaires like
  // corporate-headshots). A filled one is left to defineRoute's silent success.
  hp_company: z.unknown().optional(),
});

export const POST = defineRoute({
  route: "inquire",
  auth: "public",
  schema,
  // 5 submissions / 10 min / IP: a legitimate client will never hit this; a
  // bot farm will.
  rateLimit: { max: 5, windowMs: 10 * 60 * 1000 },
  honeypot: true,
  invalid: "Please check the form and try again.",
  run: async (data, { req }) => {
    // The channel's short label tags the subject line for inbox filtering; the
    // full source ("Venue: Foxchase Manor") goes in the body and the record.
    const referralLabel = data.referral
      ? REFERRAL_LABELS[data.referral] ?? data.referral
      : "";
    const referral = formatReferral(data.referral, data.referralOther);

    const posted = bundleById(data.bundle);
    const bundle = posted && bundleHasService(posted, data.service) ? posted : undefined;

    // Start the assessment now so its latency overlaps the content fetches and
    // the record write. It settles to null on any failure or after
    // TRIAGE_WAIT_MS: it adds to the owner email but never fails or stalls a
    // submission. Without an AI key it resolves to null straight away.
    const triagePromise = settleWithin(
      assessInquiry({
        serviceType: data.service,
        askedBundle: bundle,
        clientName: data.name,
        eventDate: data.eventDate || undefined,
        budget: data.budget || undefined,
        venue: data.location || undefined,
        referral: referral || undefined,
        message: data.message,
      }).catch((err: unknown) => {
        Sentry.captureException(err, {
          tags: { route: "inquire", stage: "triage" },
          level: "warning",
        });
        return null;
      }),
      TRIAGE_WAIT_MS,
    );

    // getService + getSiteSettings are both async + React-cached. Fetch
    // them in parallel so the inquiry doesn't serialize two Sanity
    // round-trips on every submit.
    const [svc, settings] = await Promise.all([
      getService(data.service),
      getSiteSettings(),
    ]);
    const serviceName = svc?.title || data.service;

    const toAddress = ownerAddress(settings);

    // Durable capture: upsert a client record so the inquiry isn't lost to the
    // inbox, even if the owner email then fails. It comes first so the owner
    // email can link to the project and the confirmation can start its thread.
    // A store failure (or an unconfigured store) never fails the submission.
    // Trust is the posted key, when it's the posted project's, and the
    // poster's portal sign-in.
    const trust = { keyFor: keyFor(data.project || undefined, data.key), sessionEmail: (await getSession())?.email };
    let projectId: string | null = null;
    let messageStored = false;
    let repeat = false;
    let trusted: TrustedBy | undefined;
    let others: OtherProject[] = [];
    try {
      const filed = await upsertClientFromInquiry({
        name: data.name,
        email: data.email,
        phone: data.phone || undefined,
        service: data.service,
        eventDate: data.eventDate || undefined,
        location: data.location || undefined,
        budget: data.budget || undefined,
        referral: referral || undefined,
        message: data.message,
        bundle,
        projectId: data.project || undefined,
        trust,
        findBooking: (id) => getBooking(id, "inquire"),
        surprises: (ids) => surprisesAmong(ids, "inquire"),
      });
      projectId = filed?.id ?? null;
      messageStored = !!filed?.messageStored;
      // A second inquiry on a project that already holds a first one.
      repeat = !!filed?.existed && !filed.messageStored && !!data.message.trim();
      trusted = filed?.trusted;
      others = filed?.others ?? [];
    } catch (err) {
      Sentry.captureException(err, {
        tags: { route: "inquire", stage: "client-record" },
        level: "warning",
      });
    }

    // Where an answer to the alert goes, read while the repeat is recorded and
    // the assessment settles. Never throws.
    const replyPromise = formAlertReply(projectId, { name: data.name, email: data.email }, "inquire");

    // A repeat inquiry goes on the project's thread, as the client writing.
    // Trusted, it's received, so it shows on the Today list and the drafts
    // read it, and a held row with the same text is promoted. Without the
    // link it's held for the owner alone until he confirms it. The project
    // keeps its first inquiry. Never fails the submission. Its row's id is
    // kept for the alert's Resend id below, the row kept before included.
    // `held` follows the row: true only when a held row was written or read
    // back on this project, so a keyless retry of a row already received
    // isn't held. A repeat with no row on this project (`offThread`: the
    // write or the read back failed) says so in the alert.
    let repeatRowId: string | null = null;
    let held = false;
    if (projectId && repeat) {
      // The same repeat sent again (a retry after an error, a double click) is
      // the same message, kept once. About another bundle it's a new one.
      const key = `inquiry-${projectId}-${aiBasis(bundle ? `${bundle.id}\n${data.message}` : data.message)}`;
      // The bundle opens the message.
      const about = bundle ? `${aboutBundle(bundle)}\n\n` : "";
      try {
        repeatRowId = await recordMessage({
          projectId,
          direction: "in",
          kind: "inquiry",
          fromAddr: data.email,
          subject: `${ALERT_SUBJECTS.inquiry}${serviceName}`,
          bodyText: `${about}${data.message}`,
          idempotencyKey: key,
          ...(trusted ? { status: "received" as const } : { status: "unverified" as const, statusDetail: KEYLESS_INQUIRY_DETAIL }),
        });
        if (repeatRowId) held = !trusted;
        else {
          const kept = await findMessageByKey(projectId, key);
          repeatRowId = kept?.id ?? null;
          held = !!kept && kept.direction === "in" && kept.status === "unverified";
          if (kept && held && trusted && kept.kind === "inquiry") {
            // Promoted, or no longer held here (confirmed or moved meanwhile).
            try {
              await promoteHeldInquiry(projectId, kept.id, INQUIRY_CONFIRMED[trusted.by]);
              held = false;
            } catch (err) {
              Sentry.captureException(err, { tags: { route: "inquire", stage: "promote" }, level: "warning" });
            }
          }
        }
      } catch (err) {
        Sentry.captureException(err, { tags: { route: "inquire", stage: "thread-record" }, level: "warning" });
      }
    }
    const offThread = !!projectId && repeat && !repeatRowId;

    const [triage, reply] = await Promise.all([triagePromise, replyPromise]);
    const footer = formAlertFooter(reply, { assessment: !!triage, held });
    // Saved on the project, so its page shows the assessment without asking
    // again and the draft link needs nothing but the project. Only when the
    // project holds this message: a repeat inquiry keeps the first message, and
    // its assessment with it (this one still reaches the owner email below).
    if (projectId && triage && messageStored) {
      try {
        await saveAiResult(projectId, "triage", {
          result: triage,
          at: new Date().toISOString(),
          basis: aiBasis(data.message),
        });
      } catch (err) {
        Sentry.captureException(err, {
          tags: { route: "inquire", stage: "save-triage" },
          level: "warning",
        });
      }
    }
    const projectPage = projectId ? `${originOf(req)}/admin/projects/${projectId}` : undefined;
    // A held repeat opens on the project's messages, where it's confirmed,
    // and offers no draft: it isn't the client's word yet.
    const projectUrl = projectPage && held ? `${projectPage}?tab=messages` : projectPage;
    const draftReplyUrl = projectPage && !held ? draftReplyHref(projectPage) : undefined;
    // The discovery-call guide for this project, for when a call is booked.
    const callPrepUrl = projectPage ? `${projectPage}?tab=call` : undefined;

    // Include the event date in the subject when supplied — makes triage
    // easier when multiple inquiries for the same service land in a row.
    const subject = `${ALERT_SUBJECTS.inquiry}${serviceName}, ${data.name}${formatSubjectDate(data.eventDate)}${referralLabel ? ` [via: ${referralLabel}]` : ""}`;
    // What the alert opens with, in its HTML and its text: that the repeat is
    // held or couldn't be put on the thread, and the other open projects the
    // form's address could have landed on.
    const notes = [held ? KEYLESS_INQUIRY.held : offThread ? OFF_THREAD_LINE : undefined, alsoOpenLine(others)].filter(
      (note): note is string => !!note,
    );
    const empty = "—";
    const text = [
      ...notes.flatMap((note) => [note, ``]),
      `New inquiry from ${settings.siteName}`,
      ``,
      `Name:      ${data.name}`,
      `Email:     ${data.email}`,
      `Phone:     ${data.phone || empty}`,
      `Service:   ${serviceName}`,
      ...(bundle ? [`Bundle:    ${bundle.name}`] : []),
      `Date:      ${formatEventDate(data.eventDate) || data.eventDate || empty}`,
      `Location:  ${data.location || empty}`,
      `Budget:    ${data.budget || empty}`,
      `Referral:  ${referral || empty}`,
      ``,
      `Message:`,
      data.message,
      ...(triage
        ? [
            ``,
            `AI assessment: ${triageVerdict(triage)}`,
            triage.summary,
            [triage.fitReason, triage.urgencyReason].filter(Boolean).join(" "),
          ]
        : []),
      ...(projectUrl ? [``, `Open the project: ${projectUrl}`] : []),
      ...(draftReplyUrl ? [`Draft a reply: ${draftReplyUrl}`] : []),
      ...(callPrepUrl ? [`Prep for the call: ${callPrepUrl}`] : []),
      ``,
      ...footer,
    ].join("\n");

    // The branded template shows the friendly source ("Venue: Foxchase Manor")
    // rather than the internal slug, and the bundle by its name. Its
    // preheader, which an inbox or lock screen shows under the subject, leads
    // with the verdict when there is one, after "Held: " on a held repeat.
    const emailData = { ...data, referral: referral || undefined, bundle: bundle?.name };
    const preview = `${held ? "Held: " : ""}${
      triage ? `${triageVerdict(triage)}. ${triage.summary}` : `New inquiry from ${data.name}: ${serviceName}`
    }`;
    const html = await render(
      <BrandedEmailLayout preview={preview}>
        <InquiryEmailTemplate
          data={emailData}
          serviceName={serviceName}
          triage={triage}
          draftReplyUrl={draftReplyUrl}
          callPrepUrl={callPrepUrl}
          projectUrl={projectUrl}
          notes={notes}
          footer={footer}
        />
      </BrandedEmailLayout>,
    );

    let alertId: string | null;
    try {
      ({ id: alertId } = await sendEmail({ to: toAddress, replyTo: reply.replyTo, subject, html, text, sender: "site" }));
    } catch (err: unknown) {
      Sentry.captureException(err, {
        tags: { route: "inquire", stage: "owner-email" },
      });
      const msg =
        err instanceof Error ? err.message?.toLowerCase() ?? "" : "";
      const userMessage = msg.includes("valid")
        ? "The email address doesn't appear to be valid. Please double-check and try again."
        : msg.includes("rate")
          ? "Too many submissions. Wait a moment and try again."
          : `Could not send right now. Email ${settings.contactEmail} directly.`;
      return apiError(500, userMessage);
    }

    // The repeat's row keeps the alert's Resend id (only while it has none);
    // the email.sent event then records the alert's Message-ID on it, which
    // is how an answer to the alert finds the row, wherever it has moved.
    if (repeatRowId && alertId) {
      try {
        await setOwnerResendId(repeatRowId, alertId);
      } catch (err) {
        Sentry.captureException(err, { tags: { route: "inquire", stage: "alert-id" }, level: "warning" });
      }
    }

    // Owner text alert, fire and forget. Opt-in via INQUIRY_SMS_TO, and only
    // for the leads worth an interruption (see shouldAlertOwner).
    const ownerPhone = process.env.INQUIRY_SMS_TO;
    if (ownerPhone && shouldAlertOwner(triage)) {
      try {
        await sendSms(
          ownerPhone,
          ownerAlertText({ held, name: data.name, serviceName, eventDate: data.eventDate, referralLabel, triage, message: data.message, projectUrl }),
        );
      } catch (err) {
        Sentry.captureException(err, {
          tags: { route: "inquire", stage: "owner-sms" },
          level: "warning",
        });
      }
    }

    // Client confirmation email — fire and forget; don't fail the submission.
    // A held repeat's goes off the thread, so it never joins a conversation
    // its sender may not be part of; so does a keyless repeat that couldn't
    // be put on the thread.
    const confirmOnThread = !!projectId && !held && !(offThread && !trusted);
    try {
      const confirmHtml = await render(
        <BrandedEmailLayout preview="Thanks for reaching out. I'll be in touch soon.">
          <ClientConfirmationTemplate clientName={data.name} />
        </BrandedEmailLayout>,
      );
      await sendEmail({
        replyTo: settings.contactEmail,
        to: data.email,
        ...(projectId && confirmOnThread
          ? { thread: { projectId, kind: "confirmation" as const, subject: "thread" as const } }
          : {}),
        subject: "Thanks for your inquiry | Julian Perez Photography",
        html: confirmHtml,
        text: `Hi ${data.name.split(" ")[0]},\n\nThanks so much for reaching out! Your inquiry is in my inbox. I'll review it and get back to you ${REPLY_WITHIN}.\n\nIn the meantime, feel free to reply anytime with questions.\n\nTalk soon,\nJulian\n\nJulian Perez Photography\njulianperezphotography.com`,
      });
    } catch (err) {
      Sentry.captureException(err, {
        tags: { route: "inquire", stage: "client-confirmation" },
        level: "warning",
      });
    }

    // SMS confirmation — fire and forget. Only when the client supplied a
    // phone number, and never about a surprise, by the bundle asked about or
    // by the project it landed on. Failures never surface to the user (email
    // already succeeded; SMS is a nice-to-have nudge).
    if (data.phone && !bundle?.surprise && !(await surpriseOn(projectId, "inquire"))) {
      try {
        const firstName = data.name.split(" ")[0];
        await sendSms(
          data.phone,
          `Thanks, ${firstName}. Your ${serviceNoun(data.service)?.toLowerCase() ?? "photography"} inquiry is in my inbox, and I'll reply ${REPLY_WITHIN}. Julian, Julian Perez Photography`,
        );
      } catch (err) {
        Sentry.captureException(err, {
          tags: { route: "inquire", stage: "sms" },
          level: "warning",
        });
      }
    }

    return { ok: true };
  },
});

// The owner's text: who, what, when and the channel, the verdict, and a
// one-line summary (or the opening of the message when there's no assessment),
// trimmed to fit sendSms's 320-character cap with the sign-off intact. A held
// repeat's begins "Held: ".
function ownerAlertText(m: {
  held: boolean;
  name: string;
  serviceName: string;
  eventDate?: string;
  referralLabel: string;
  triage: InquiryTriage | null;
  message: string;
  projectUrl?: string;
}): string {
  const date = formatSubjectDate(m.eventDate).replace(/^ \((.*)\)$/, "$1");
  const head = [`${m.held ? "Held: " : ""}New inquiry: ${m.name}`, m.serviceName, date, m.referralLabel && `via ${m.referralLabel}`]
    .filter(Boolean)
    .join(" · ");
  const verdict = m.triage ? ` (${triageVerdict(m.triage)})` : "";
  const tail = m.projectUrl ? ` ${m.projectUrl}` : " Details in your inbox.";
  const room = Math.max(0, 320 - head.length - verdict.length - tail.length - 2);
  const gist = (m.triage?.summary || m.message).replace(/\s+/g, " ").trim();
  const body = gist.length > room ? `${gist.slice(0, Math.max(0, room - 1)).trimEnd()}…` : gist;
  return `${head}${verdict}. ${body}${tail}`;
}
