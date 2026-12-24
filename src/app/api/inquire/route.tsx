// POST /api/inquire: public inquiry form. Files the client record, assesses the
// inquiry with AI, and emails the owner (the only step that can fail the
// submission). The client's email confirmation and, after it, the owner's and
// the client's texts are best-effort side effects. The owner's alert keeps its
// own subject. Its Reply-To is the project's reply address when a project holds
// the inquiry, so Julian's answer from Gmail goes on the thread to the
// project's people, else the client's address; its footer says which
// (formAlertReply, formAlertFooter). When the form's address had other open
// projects it could have landed on, the alert names them. When another
// client's project is on the date they gave, the alert says so too
// (formDateLine); nothing the client is sent ever does.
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
// is never sent to this project's people. The client's confirmation otherwise
// joins the project's conversation: once the thread has a subject it goes as
// "Re: <thread subject>"; a project's first keeps its own.
//
// The same form sent again posts the same send id, and its alert and its
// confirmation go once under keys made from it (formSendKeys): an alert that
// went before counts as sent, no text goes out again, and the confirmation is
// still tried under its own key. A repeat inquiry sent again with no send id
// alerts again, and that second alert's id has no column to go in.
//
// An assessment that takes longer than the alert waits (TRIAGE_WAIT_MS) is
// saved on the project after the answer, with nothing sent (saveTriage).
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
// Lowers the platform's own limit, 300 seconds, so the function has always
// ended before the form gives up on it (FORM_TIMEOUT_MS in
// src/lib/post-json.ts). It covers the work after the answer too.
export const maxDuration = 60;

import { after } from "next/server";
import { z } from "zod";
import { render } from "@react-email/components";
import { aboutBundle, bundleById, bundleHasService } from "@/lib/bundles";
import {
  ALSO_MENTIONED,
  BrandedEmailLayout,
  InquiryEmailTemplate,
  ClientConfirmationTemplate,
} from "@/lib/email/email-templates";
import { apiError, defineRoute, originOf } from "@/lib/api-route";
import { formatSubjectDate } from "@/lib/email/email-helpers";
import { ALERT_SUBJECTS } from "@/lib/email/inbound";
import { sendEmail } from "@/lib/email/send";
import {
  KEYLESS_INQUIRY,
  alsoOpenLine,
  formAlertFooter,
  formAlertReply,
  formDateLine,
  ownerAddress,
} from "@/lib/email/notify";
import { REFERRAL_LABELS, formatReferral } from "@/lib/referral";
import * as Sentry from "@sentry/nextjs";
import { sendSms } from "@/lib/sms";
import { upsertClientFromInquiry, type OtherProject, type TrustedBy } from "@/lib/clients";
import { getBooking, surpriseOn, surprisesAmong } from "@/lib/bookings-store";
import { findMessageByKey, promoteHeldInquiry, recordMessage, setOwnerResendId } from "@/lib/messages";
import { INQUIRY_CONFIRMED, KEYLESS_INQUIRY_DETAIL } from "@/lib/message-visibility";
import { getSession } from "@/lib/auth-cookies";
import { keyFor } from "@/lib/form-key";
import { tooLongMessage } from "@/lib/answer-limit";
import { formKeyField, sendIdField } from "@/lib/form-body";
import { formContent, formSendKeys, sendFormAlert, sentOnce, wentBefore } from "@/lib/form-send";
import { aiBasis } from "@/lib/ai/project-context";
import { assessInquiry, shouldAlertOwner } from "@/lib/ai/assess-inquiry";
import { saveTriage } from "@/lib/ai/save-triage";
import { draftReplyHref, newKeyDetails, triageVerdict, type InquiryTriage } from "@/lib/triage";
import { REPLY_WITHIN } from "@/lib/site-settings-data";
import { serviceNoun } from "@/lib/project-name";
import { formatEventDate } from "@/lib/field-format";
import { settleWithin } from "@/lib/settle-within";

// How long a submission waits for the AI assessment. Past it the owner email
// goes out without one, and a later answer is only saved on the project.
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
  // Its length is checked in the route, which names the question.
  message: z.string().min(1),
  // The bundle asked about, by its id. Read leniently, so one that isn't text
  // is dropped like an unknown one.
  bundle: z.string().optional().catch(undefined),
  // Optional id of a manually-created project this inquiry should attach to
  // (from a completion link). Validated against the email server-side.
  project: z.string().max(100).optional().or(z.literal("")),
  // That link's key (formKeyField): with it the submit is trusted on the
  // project. An empty or mangled one submits keyless.
  key: formKeyField,
  sendId: sendIdField,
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
    const tooLong = tooLongMessage(data.message);
    if (tooLong) return apiError(400, tooLong);

    // The channel's short label tags the subject line for inbox filtering; the
    // full source ("Venue: Foxchase Manor") goes in the body and the record.
    const referralLabel = data.referral
      ? REFERRAL_LABELS[data.referral] ?? data.referral
      : "";
    const referral = formatReferral(data.referral, data.referralOther);

    const posted = bundleById(data.bundle);
    const bundle = posted && bundleHasService(posted, data.service) ? posted : undefined;

    // Start the assessment now so its latency overlaps the content fetches and
    // the record write. It answers null on any failure, and straight away
    // without an AI key. The alert waits for it TRIAGE_WAIT_MS at most: it adds
    // to the owner email but never fails or stalls a submission.
    const assessed = assessInquiry({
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
    });
    const triagePromise = settleWithin(assessed, TRIAGE_WAIT_MS);

    const { settings, serviceName } = await formContent(data.service);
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
    let justMade = false;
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
      justMade = !!filed && !filed.existed;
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
    // Who else is on the date they gave, checked meanwhile too. Never throws.
    const datePromise = formDateLine(projectId, data.eventDate, replyPromise, "inquire");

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

    const [triage, reply, dateLine] = await Promise.all([triagePromise, replyPromise, datePromise]);
    const footer = formAlertFooter(reply, { assessment: !!triage, held });
    // Saved on the project, so its page shows the assessment without asking
    // again and the draft link needs nothing but the project. Only when the
    // project holds this message: a repeat inquiry keeps the first message, and
    // its assessment with it (this one still reaches the owner email below).
    // One that's still coming is saved once the visitor has their answer, with
    // no email, text or second question to the AI. It's set up before the
    // alert, so it's saved even when the alert fails.
    if (projectId && messageStored) {
      const id = projectId;
      const save = async (found: InquiryTriage | null, made: boolean) => {
        if (!found) return;
        try {
          await saveTriage(id, data.message, found, { justMade: made });
        } catch (err) {
          Sentry.captureException(err, {
            tags: { route: "inquire", stage: "save-triage" },
            level: "warning",
          });
        }
      };
      if (triage) await save(triage, justMade);
      else after(async () => save(await assessed, false));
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
    // held or couldn't be put on the thread, who else is on the date, and the
    // other open projects the form's address could have landed on.
    const notes = [
      held ? KEYLESS_INQUIRY.held : offThread ? OFF_THREAD_LINE : undefined,
      dateLine,
      alsoOpenLine(others),
    ].filter((note): note is string => !!note);
    const eventDate = formatEventDate(data.eventDate) || data.eventDate;
    // What the assessment picked out that the alert doesn't show already: its
    // rows (the date as posted too), the summary and the reasons. The message
    // doesn't count, since that's what the details are picked from.
    const details = triage
      ? newKeyDetails(triage, [
          `Name: ${data.name}`,
          `Email: ${data.email}`,
          `Phone: ${data.phone ?? ""}`,
          `Service: ${serviceName}`,
          `Bundle: ${bundle?.name ?? ""}`,
          `Date: ${eventDate ?? ""}`,
          data.eventDate,
          `Location: ${data.location ?? ""}`,
          `Budget: ${data.budget ?? ""}`,
          `Referral: ${referral}`,
          triage.summary,
          triage.fitReason,
          triage.urgencyReason,
        ])
      : [];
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
      `Date:      ${eventDate || empty}`,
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
            ...(details.length ? [``, ALSO_MENTIONED, ...details.map((detail) => `- ${detail}`)] : []),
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
          details={details}
          draftReplyUrl={draftReplyUrl}
          callPrepUrl={callPrepUrl}
          projectUrl={projectUrl}
          notes={notes}
          footer={footer}
        />
      </BrandedEmailLayout>,
    );

    const keys = formSendKeys("inquiry", data, !!trusted);
    const alert = await sendFormAlert(
      { to: toAddress, replyTo: reply.replyTo, subject, html, text },
      { key: keys.alert, route: "inquire", contactEmail: settings.contactEmail },
    );
    if (alert.sent === "no") return apiError(500, alert.error);

    // The repeat's row keeps the alert's Resend id (only while it has none);
    // the email.sent event then records the alert's Message-ID on it, which
    // is how an answer to the alert finds the row, wherever it has moved.
    if (repeatRowId && alert.sent === "now" && alert.id) {
      try {
        await setOwnerResendId(repeatRowId, alert.id);
      } catch (err) {
        Sentry.captureException(err, { tags: { route: "inquire", stage: "alert-id" }, level: "warning" });
      }
    }

    // Client confirmation email — fire and forget; don't fail the submission.
    // It goes before the texts, which can take a while, and on a form sent
    // again too, in case the first send stopped short of it.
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
        ...sentOnce(keys.confirmation),
        html: confirmHtml,
        text: `Hi ${data.name.split(" ")[0]},\n\nThanks so much for reaching out! Your inquiry is in my inbox. I'll review it and get back to you ${REPLY_WITHIN}.\n\nIn the meantime, feel free to reply anytime with questions.\n\nTalk soon,\nJulian\n\nJulian Perez Photography\njulianperezphotography.com`,
      });
    } catch (err) {
      if (!wentBefore(err)) {
        Sentry.captureException(err, {
          tags: { route: "inquire", stage: "client-confirmation" },
          level: "warning",
        });
      }
    }

    // The texts, once each however often the form is sent, and together, since
    // each may take a while (SMS_WAIT_MS). Fire and forget: email already
    // succeeded, so a failure never reaches the visitor.
    if (alert.sent === "now") {
      const sendText = async (stage: "owner-sms" | "sms", to: string, body: string) => {
        try {
          await sendSms(to, body);
        } catch (err) {
          Sentry.captureException(err, { tags: { route: "inquire", stage }, level: "warning" });
        }
      };
      // The owner's: opt-in via INQUIRY_SMS_TO, and only for the leads worth an
      // interruption (see shouldAlertOwner).
      const ownerPhone = process.env.INQUIRY_SMS_TO;
      // The client's: only when they gave a phone number, and never about a
      // surprise, by the bundle asked about or by the project it landed on.
      const clientPhone = data.phone && !bundle?.surprise && !(await surpriseOn(projectId, "inquire")) ? data.phone : "";
      await Promise.all([
        ownerPhone && shouldAlertOwner(triage)
          ? sendText(
              "owner-sms",
              ownerPhone,
              ownerAlertText({ held, name: data.name, serviceName, eventDate: data.eventDate, referralLabel, triage, message: data.message, projectUrl }),
            )
          : undefined,
        clientPhone
          ? sendText(
              "sms",
              clientPhone,
              `Thanks, ${data.name.split(" ")[0]}. Your ${serviceNoun(data.service)?.toLowerCase() ?? "photography"} inquiry is in my inbox, and I'll reply ${REPLY_WITHIN}. Julian, Julian Perez Photography`,
            )
          : undefined,
      ]);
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
