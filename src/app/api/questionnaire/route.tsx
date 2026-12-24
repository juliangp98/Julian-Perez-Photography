// POST /api/questionnaire: a planning questionnaire. Files the answers (and
// the plan PDF, for a questionnaire with one) on the client's project, emails
// the owner (the only step that can fail the submission), and confirms to the
// client by email and text. The owner's alert keeps its own subject. Its
// Reply-To is the project's reply address when a project holds the answers,
// so Julian's answer from Gmail goes on the thread to the project's people,
// else the client's address; its footer says which (formAlertReply,
// formAlertFooter).
//
// A submit is trusted on the project it lands on when it posts that
// project's key beside its id, or the poster is signed in to the portal as
// its client or partner (attachQuestionnaire decides, from keyFor and the
// portal session). Trusted answers are applied as they always were, and
// replace any held for review. Without the link they only fill a project
// that has no answers, or are held for the owner's review on one that has.
// Ones that are there already word for word, on the project or waiting for
// review, change nothing. The alert says which ("[Held for review]" before
// the subject of a held set), and names the address's other open projects. A
// held set's confirmation goes without the plan PDF and off the thread, and
// so does one of answers already there. The poster's answer turns on trust
// alone: a submit without the link gets the same neutral answer whether its
// answers were held, were there already, filled an empty project or started a
// new one, so it never says whether the typed address has a project or the
// project had answers. A trusted submit's answer carries the
// keyed links of its bundle siblings the trusting address has open.
//
// On a booking's session answers without the session's link are always held,
// on the session they're meant for where the booking can tell, and a held
// set's answer reads as one without the link, trusted or not
// (attachQuestionnaire). A trusted submit there links the booking's other
// services' sessions instead of the bundle siblings, and says so
// (`booking`). A booking's session's keyed form leaves out the package and
// "Related sessions", and its submit is checked without them, with the
// session's real package deciding the sections (checkedAsBookingForm,
// bookingFormAnswers).
//
// The same form sent again posts the same send id, and its alert and its
// confirmation go once under keys made from it (formSendKeys): an alert that
// went before counts as sent, no text goes out again, and the confirmation is
// still tried under its own key.
//
// While a surprise proposal's day hasn't passed (surprisesAmong), a partner on
// the project isn't one of its people here: their answers start their own
// project, and an answer to the alert never reaches them. When that can't be
// checked, answers through the project's own link are held there. A surprise
// gets no confirmation text, since a text can light up a phone beside the
// wrong person; the confirmation email still goes.

export const runtime = "nodejs";
// Lowers the platform's own limit, 300 seconds, so the function has always
// ended before the form gives up on it (FORM_TIMEOUT_MS in
// src/lib/post-json.ts).
export const maxDuration = 60;

import { render } from "@react-email/components";
import {
  answerLabel,
  getQuestionnaire,
  evaluateShowIf,
  visibleSectionsFor,
  isAnswerEmpty,
  fileAnswers,
} from "@/lib/questionnaires";
import { fileHref, QUESTIONNAIRE_UPLOAD_PREFIX } from "@/lib/uploads";
import { answersProblem } from "@/lib/form-body";
import { formContent, formSendKeys, sendFormAlert, sentOnce, wentBefore } from "@/lib/form-send";
import {
  BrandedEmailLayout,
  QuestionnaireEmailTemplate,
  ClientConfirmationTemplate,
} from "@/lib/email/email-templates";
import { apiError, defineRoute, originOf } from "@/lib/api-route";
import { formatSubjectDate } from "@/lib/email/email-helpers";
import { ALERT_SUBJECTS } from "@/lib/email/inbound";
import { sendEmail } from "@/lib/email/send";
import {
  KEYLESS_ANSWERS,
  alsoOpenLine,
  formAlertFooter,
  formAlertReply,
  ownerAddress,
} from "@/lib/email/notify";
import { REFERRAL_LABELS, formatReferral } from "@/lib/referral";
import { sendSms } from "@/lib/sms";
import { STUDIO_TIME_ZONE, formatHumanDate } from "@/lib/field-format";
import {
  attachQuestionnaire,
  heldReplacedLine,
  isClientsStoreConfigured,
  type QuestionnaireCapture,
} from "@/lib/clients";
import { discardStoredFile, discardUnlinkedPlanPdf, storePdf } from "@/lib/blob";
import { planPdfFor, planPdfKey } from "@/lib/plan-pdfs";
import { renderPlanPdf } from "@/lib/pdf/render";
import * as Sentry from "@sentry/nextjs";
import { REPLY_WITHIN } from "@/lib/site-settings-data";
import { serviceNoun } from "@/lib/project-name";
import { getSession } from "@/lib/auth-cookies";
import {
  bookingFormAnswers,
  bookingSessionForm,
  checkedAsBookingForm,
  formPostBody,
  keyFor,
  keyedBookingSessions,
  keyedOpenProjects,
  type SiblingLinks,
} from "@/lib/form-key";
import { bundleSiblings } from "@/lib/questionnaire-bundles";
import { getBooking, surpriseOn, surprisesAmong } from "@/lib/bookings-store";
import { namesSurprise } from "@/lib/bundles";

export const POST = defineRoute({
  route: "questionnaire",
  auth: "public",
  schema: formPostBody,
  // 5 submissions / 10 min / IP. Questionnaires are longer than inquiries;
  // the real risk here is abuse, not legitimate volume.
  rateLimit: { max: 5, windowMs: 10 * 60 * 1000 },
  honeypot: true,
  invalid: "Please check the form and try again.",
  run: async (body, { req }) => {
    const slug = body.service;
    const questionnaire = getQuestionnaire(slug);
    if (!questionnaire) return apiError(400, "This questionnaire isn't on the site any more.");
    // A booking's session's keyed form, without the package and "Related
    // sessions", is checked as it was shown: with the session's real
    // package deciding the sections, as it did on the page.
    const booking = await checkedAsBookingForm(body, "questionnaire");
    const q = booking ? bookingSessionForm(questionnaire) : questionnaire;

    const answers = body.answers ?? {};
    // What the form's sections were shown by: the answers, with a booking's
    // session's real package when they carry none. The answers alone are
    // saved.
    const shownBy = booking ? bookingFormAnswers(answers, booking) : answers;

    // Required questions and length caps, checked the same way as the plan PDF
    // route. Sections hidden by their own showIf clause are skipped wholesale:
    // fields inside them aren't required and aren't emailed even if a stale
    // draft submitted them.
    const problem = answersProblem(q, shownBy);
    if (problem) return apiError(400, problem);
    const visibleSections = visibleSectionsFor(q, shownBy);

    const { settings, serviceName: serviceTitle } = await formContent(slug);
    // The name the client gave, if any; the email names "Unknown client"
    // without one.
    const namedClient = typeof answers["fullName"] === "string" ? answers["fullName"].trim() || undefined : undefined;
    const clientName = namedClient || "Unknown client";
    const clientEmail =
      typeof answers["email"] === "string" ? answers["email"] : undefined;
    const submittedAt = formatHumanDate(new Date(), { withTime: true, timeZone: STUDIO_TIME_ZONE });
    const plan = planPdfFor(slug);

    // Who sent it, as far as the route can tell: the project the posted key
    // is good for, and the poster's portal sign-in. attachQuestionnaire
    // decides trust from these once it knows the project.
    const trust = { keyFor: keyFor(body.project, body.key), sessionEmail: (await getSession())?.email };

    // Durable capture into the private client store: applies, fills or holds
    // the answers on their project and links or holds the stored plan PDF
    // when there is one (QuestionnaireCapture). A no-op without the store; a
    // failure, holding included, is reported and never changes the
    // submission's outcome.
    const captureRecord = async (pdfUrl?: string): Promise<QuestionnaireCapture | null> => {
      if (!clientEmail) return null;
      try {
        return await attachQuestionnaire({
          name: clientName,
          email: clientEmail,
          service: slug,
          answersJson: JSON.stringify(answers),
          pdf: plan && pdfUrl ? { label: plan.label, url: pdfUrl } : undefined,
          projectId: body.project || undefined,
          trust,
          findBooking: (id) => getBooking(id, "questionnaire"),
          surprises: (ids) => surprisesAmong(ids, "questionnaire"),
        });
      } catch (err) {
        console.error("[questionnaire] client-record capture error:", err);
        Sentry.captureException(err, {
          tags: { route: "questionnaire", stage: "client-record" },
          level: "warning",
        });
        return null;
      }
    };

    // The session's own date, with the wedding's (an engagement session's
    // form asks for both) only when it gave none. Missing or unparseable
    // values render as an empty string.
    const eventDateForSubject =
      (typeof answers["eventDate"] === "string" && answers["eventDate"]) ||
      (typeof answers["weddingDate"] === "string" && answers["weddingDate"]) ||
      "";
    // Tag the subject line with the referral source so Julian can inbox-
    // filter by channel without opening each email.
    const referralRaw =
      typeof answers["referral"] === "string" ? (answers["referral"] as string) : "";
    const referralLabel = referralRaw
      ? REFERRAL_LABELS[referralRaw] ?? referralRaw
      : "";
    const subject = `${ALERT_SUBJECTS.questionnaire}${serviceTitle}, ${clientName}${formatSubjectDate(eventDateForSubject)}${referralLabel ? ` [via: ${referralLabel}]` : ""}`;

    const toAddress = ownerAddress(settings);

    // ── The plan PDF, for questionnaires that have one ──

    let pdfBuffer: Buffer | null = null;
    if (plan) {
      try {
        pdfBuffer = await renderPlanPdf(plan.slug, shownBy);
      } catch (err) {
        console.error("[questionnaire] PDF generation error:", err);
        Sentry.captureException(err, {
          tags: { route: "questionnaire", stage: "pdf-render" },
        });
      }
    }
    // Attached to both emails, under the plan's own filename.
    const attachments =
      plan && pdfBuffer ? [{ filename: plan.filename, content: pdfBuffer }] : [];
    const planLabel = attachments.length > 0 ? plan?.label : undefined;

    // The rendered PDF is stored so the project and the portal can link it,
    // only when there is a project to link it on. A failed store still emails
    // the PDF; only the project's link is missing.
    let planPdfUrl: string | undefined;
    if (plan && pdfBuffer && clientEmail && isClientsStoreConfigured()) {
      try {
        planPdfUrl =
          (await storePdf({
            key: planPdfKey(plan.slug),
            data: pdfBuffer,
          })) || undefined;
      } catch (err) {
        console.error("[questionnaire] plan PDF store error:", err);
        Sentry.captureException(err, {
          tags: { route: "questionnaire", stage: "store-pdf" },
          level: "warning",
        });
      }
    }
    // Captured before both emails: the owner's links to the project, and the
    // confirmation starts the project's thread. Answers saved here stay saved
    // even if the owner email then fails.
    const capture = await captureRecord(planPdfUrl);
    const projectId = capture?.id ?? null;
    // Held for review, now or by an earlier send of the same answers
    // (`waiting`): the project's answers are unchanged, and the stored plan
    // PDF is the held set's.
    const held = capture?.outcome === "held";
    // On the project already, word for word, so nothing was written.
    const already = capture?.outcome === "already";
    // Where an answer to the alert goes, read while the alert is built. Every
    // questionnaire asks for an email, so the answers always have one. Never
    // throws.
    const replyPromise = clientEmail
      ? formAlertReply(projectId, { name: namedClient, email: clientEmail }, "questionnaire")
      : null;
    // The keyed links for the thank-you, read while the emails go: on a
    // booking's session, its booking's other services' sessions; elsewhere,
    // the bundle siblings the trusting address has open. Never throws.
    const onBooking = capture?.trusted && capture.booking ? capture.booking : undefined;
    const siblingsPromise: Promise<SiblingLinks> = !capture?.trusted
      ? Promise.resolve({})
      : onBooking
        ? keyedBookingSessions(
            { bookingId: onBooking.id, sessionId: capture.id, service: slug, email: capture.trusted.email },
            "questionnaire",
          )
        : keyedOpenProjects(capture.trusted.email, bundleSiblings(slug), "questionnaire");
    // A capture that failed links the stored PDF nowhere, so it goes again.
    if (planPdfUrl && !projectId) await discardUnlinkedPlanPdf(planPdfUrl);
    // The plan PDF of a held set these answers cleared or replaced is listed
    // nowhere now, nor is this submit's own when the same answers' PDF is
    // there already. discardStoredFile keeps a file something still lists,
    // reports its own failures at warning and never throws.
    const unlisted = [capture?.clearedHeld?.pdf, capture?.replacedPdf, capture?.unlistedPdf].filter(
      (url): url is string => !!url,
    );
    const discards = Promise.all(
      unlisted.map((url) => discardStoredFile(url, { route: "questionnaire", level: "warning" })),
    );
    const origin = originOf(req);
    // A held set is reviewed in its own panel on the project.
    const projectUrl = projectId
      ? `${origin}/admin/projects/${projectId}${held ? "#held-answers" : ""}`
      : undefined;
    // The link named one project, but the answers landed on another (its email
    // didn't match, so they were matched by email and service instead).
    const otherProject = !!body.project && !!projectId && projectId !== body.project;

    // ── Build structured sections for the branded email template ──

    // Structured payload for the branded email renderer. The `fields` union
    // mirrors the template's `EmailFieldValue` type — regular rows carry a
    // string `value`, file-attachment rows carry a `files` array.
    const emailSections: {
      title: string;
      fields: (
        | { label: string; value: string }
        | { label: string; files: { url: string; name: string }[] }
      )[];
    }[] = [];

    // The answers that list uploaded files (fileAnswers), by field. With a
    // saved project each file links through the file route, which opens it for
    // the owner signed in to the studio; with none they are listed by name.
    const uploads = new Map(fileAnswers(q, shownBy).map((a) => [a.key, a.files]));
    let listsFiles = false;

    // Also build a plain-text fallback alongside.
    const lines: string[] = [];
    lines.push(`New questionnaire: ${q.title}`);
    lines.push(`Service: ${serviceTitle}`);
    lines.push(`Submitted: ${submittedAt}`);
    lines.push("");

    for (const section of visibleSections) {
      const sectionVisibleFields = section.fields.filter((f) =>
        evaluateShowIf(f.showIf, shownBy),
      );
      const populatedFields = sectionVisibleFields.filter(
        (f) => !isAnswerEmpty(f.type, answers[f.id]),
      );
      if (populatedFields.length === 0) continue;

      // Accumulates one row per populated field. Regular answers carry a
      // `value` string; file-attachment fields carry a `files` array so the
      // email template can render React-escaped links rather than raw HTML.
      const emailFields: (
        | { label: string; value: string }
        | { label: string; files: { url: string; name: string }[] }
      )[] = [];
      lines.push(`── ${section.title.toUpperCase()} ──`);

      for (const f of populatedFields) {
        const v = answers[f.id];
        const label = answerLabel(f);
        // `referral` renders as the friendly label, plus the companion detail
        // (which group, venue or vendor) when supplied. `referralOther` is only
        // that companion, so its own row is skipped.
        if (f.id === "referral") {
          const referralRaw = typeof v === "string" ? v : "";
          const otherRaw = typeof answers["referralOther"] === "string"
            ? (answers["referralOther"] as string)
            : "";
          const display = formatReferral(referralRaw, otherRaw);
          emailFields.push({ label, value: display });
          lines.push(`${label}:`);
          lines.push(`  ${display}`);
          lines.push("");
          continue;
        }
        if (f.id === "referralOther") continue;
        const files = uploads.get(f.id);
        if (files) {
          // File fields carry a structured `files` array so the email template
          // can render real <a> elements. Never concatenate filenames into a
          // raw HTML string — filenames are user-controlled and would bypass
          // React's auto-escaping if passed through dangerouslySetInnerHTML.
          // Without a project the names go in the plain `value` arm.
          listsFiles = true;
          lines.push(`${label}:`);
          if (projectId) {
            const linked = files.map((file) => ({ name: file.name, url: fileHref(projectId, file.url, origin) }));
            emailFields.push({ label, files: linked });
            for (const file of linked) lines.push(`  • ${file.name}: ${file.url}`);
          } else {
            emailFields.push({ label, value: files.map((file) => file.name).join("\n") });
            for (const file of files) lines.push(`  • ${file.name}`);
          }
          lines.push("");
          continue;
        }
        const display = Array.isArray(v) ? v.join(", ") : String(v);
        emailFields.push({ label, value: display });
        lines.push(`${label}:`);
        lines.push(`  ${display.split("\n").join("\n  ")}`);
        lines.push("");
      }

      emailSections.push({ title: section.title, fields: emailFields });
    }

    const text = lines.join("\n");
    // What the alert says first, in its HTML and its text: what became of
    // answers without the link (held, on a booking's session in its own
    // words, only filling empty fields, or there already), a different set
    // still waiting for review there, the booking's session they were held on
    // when it isn't the one they landed on, or that has them already, a link
    // that named another project, the other open projects the address could
    // have landed on, a held set these trusted answers replaced, the project's
    // own date, partner's name or guest count they replaced, and where the
    // uploads are when no project holds the answers.
    const notes = [
      held
        ? capture?.waiting
          ? KEYLESS_ANSWERS.waiting
          : capture?.booking
            ? KEYLESS_ANSWERS.bookingHeld
            : KEYLESS_ANSWERS.held
        : already
          ? KEYLESS_ANSWERS.already
          : capture?.outcome === "filled"
            ? KEYLESS_ANSWERS.filled
            : undefined,
      capture?.otherWaiting ? KEYLESS_ANSWERS.otherWaiting : undefined,
      capture?.session && capture.booking
        ? `${already ? "They're" : "Held"} on ${capture.session.name} in ${capture.booking.label}.`
        : undefined,
      otherProject
        ? `Its link named another project, so the answers were ${held ? "held" : "saved"} on this one.`
        : undefined,
      alsoOpenLine(capture?.others ?? []),
      capture?.clearedHeld && capture.trusted
        ? heldReplacedLine(capture.clearedHeld.at, capture.trusted.by)
        : undefined,
      ...(capture?.replaced ?? []),
      listsFiles && !projectId
        ? `The uploaded files are in storage under ${QUESTIONNAIRE_UPLOAD_PREFIX}${slug}/, since the answers couldn't be linked to a project. They're kept for at least 60 days.`
        : undefined,
    ].filter((note): note is string => !!note);

    // ── Send Julian's email ──

    const reply = await replyPromise;
    await discards;
    const footer = reply ? formAlertFooter(reply, { files: listsFiles, held }) : [];
    const html = await render(
      <BrandedEmailLayout
        preview={`New ${q.title.toLowerCase()} from ${clientName}`}
      >
        <QuestionnaireEmailTemplate
          questionnaireTitle={q.title}
          serviceTitle={serviceTitle}
          submittedAt={submittedAt}
          sections={emailSections}
          planLabel={planLabel}
          projectUrl={projectUrl}
          notes={notes}
          footer={footer}
        />
      </BrandedEmailLayout>,
    );

    const keys = formSendKeys("questionnaire", body, !!capture?.trusted);
    const alert = await sendFormAlert(
      {
        to: toAddress,
        replyTo: reply?.replyTo,
        // A held set's alert says so before its subject, as a held relay's
        // does.
        subject: held ? `${ALERT_SUBJECTS.held} ${subject}` : subject,
        html,
        text: [
          ...notes.flatMap((note) => [note, ""]),
          ...(projectUrl ? [`Open the project: ${projectUrl}`, ""] : []),
          ...(planLabel ? [`${planLabel} PDF is attached to this email.`, ""] : []),
          ...(footer.length ? [text.trimEnd(), "", ...footer] : [text]),
        ].join("\n"),
        ...(attachments.length > 0 ? { attachments } : {}),
      },
      { key: keys.alert, route: "questionnaire", contactEmail: settings.contactEmail },
    );
    if (alert.sent === "no") return apiError(500, alert.error);

    // ── Client confirmation email — fire and forget ──
    // It goes before the text, which can take a while, and on a form sent
    // again too, in case the first send stopped short of it. It joins the
    // project's conversation: "Re: <thread subject>" once the thread has one,
    // its own subject otherwise. The owner's alert above keeps its own subject.
    // A held set's goes to the typed address without the plan PDF and off the
    // thread: the answers aren't the project's yet, and whoever sent them may
    // not be part of its conversation. So does one of answers that were there
    // already, unless it's trusted.
    const aside = held || (already && !capture?.trusted);

    // Whether the confirmation went out with the plan PDF, so the thank-you can
    // say a copy was emailed.
    let planEmailed = false;
    if (clientEmail) {
      const confirmPlan = aside ? undefined : planLabel;
      const confirmFiles = aside ? [] : attachments;
      try {
        const confirmHtml = await render(
          <BrandedEmailLayout
            preview={`Thanks for your ${q.title.toLowerCase()}. I'll be in touch soon.`}
          >
            <ClientConfirmationTemplate
              clientName={clientName}
              questionnaireTitle={q.title}
              planLabel={confirmPlan}
            />
          </BrandedEmailLayout>,
        );

        const sent = await sendEmail({
          replyTo: settings.contactEmail,
          to: clientEmail,
          ...(projectId && !aside
            ? { thread: { projectId, kind: "confirmation" as const, subject: "thread" as const } }
            : {}),
          subject: `Thanks for your ${q.title.toLowerCase()} | Julian Perez Photography`,
          ...sentOnce(keys.confirmation),
          html: confirmHtml,
          text: `Hi ${clientName.split(" ")[0]},\n\nThanks so much for filling out your ${q.title.toLowerCase().replace(" questionnaire", "")} questionnaire! It's in my inbox. I'll review everything and reach out with next steps ${REPLY_WITHIN}.${confirmPlan ? ` A PDF copy of your ${confirmPlan} is attached to this email. Save or print it if you like.` : ""}\n\nIn the meantime, feel free to reply anytime with questions.\n\nTalk soon,\nJulian\n\nJulian Perez Photography\njulianperezphotography.com`,
          ...(confirmFiles.length > 0 ? { attachments: confirmFiles } : {}),
        });
        planEmailed = confirmFiles.length > 0 && (!!sent.id || !!sent.repeated);
      } catch (err) {
        if (wentBefore(err)) planEmailed = confirmFiles.length > 0;
        else {
          console.error("[questionnaire] Client confirmation error:", err);
          Sentry.captureException(err, {
            tags: { route: "questionnaire", stage: "client-confirmation" },
            level: "warning",
          });
        }
      }
    }

    // SMS confirmation — fire and forget, once however often the form is
    // sent. Every questionnaire shares the `yourDetailsSection` block, which
    // includes a required phone number, so this path is available on all
    // services. Never about a surprise, by the package the form named or by
    // the project the answers landed on.
    const clientPhone =
      alert.sent === "now" && typeof answers["phone"] === "string" ? (answers["phone"] as string) : "";
    const surprise =
      namesSurprise(typeof shownBy["package"] === "string" ? shownBy["package"] : undefined) ||
      (await surpriseOn(projectId, "questionnaire"));
    if (clientPhone && !surprise) {
      try {
        const firstName = clientName.split(" ")[0];
        await sendSms(
          clientPhone,
          `Thanks, ${firstName}. Your ${serviceNoun(slug)?.toLowerCase() ?? "planning"} questionnaire is in my inbox. I'll read it and reply ${REPLY_WITHIN}. Julian`,
        );
      } catch (err) {
        console.error("[questionnaire] SMS error:", err);
        Sentry.captureException(err, {
          tags: { route: "questionnaire", stage: "sms" },
          level: "warning",
        });
      }
    }

    // Captured without the link: what became of the answers stays the
    // owner's to know.
    const untrusted = !!capture && !capture.trusted;
    const siblings = await siblingsPromise;
    return {
      ok: true,
      // Whether the answers are on the project the link named, applied now or
      // there already for someone signed in (a different email lands them
      // elsewhere), so the thank-you knows where to send them back. Only the
      // answer leaves, never the id of the project they landed on.
      attachedToProject:
        (capture?.outcome === "applied" || (already && !!capture?.trusted)) &&
        !!body.project &&
        projectId === body.project,
      // A submit without the link answers alike, held, there already, filled
      // or new, with no word of the plan PDF, so the poster never learns
      // whether the address has a project or the project had answers; the
      // thank-you then says Julian will add them.
      ...(untrusted ? { applied: false } : {}),
      ...(planEmailed && !untrusted ? { planEmailed: true } : {}),
      // A trusted submit's bundle siblings the trusting address has open:
      // the same projects the portal shows that address, by service, each
      // with its keyed link's project and key. On a booking's session, its
      // booking's other services' sessions, with `booking`, so the thank-you
      // shows those alone, none included.
      ...(onBooking ? { siblings, booking: true } : Object.keys(siblings).length ? { siblings } : {}),
    };
  },
});
