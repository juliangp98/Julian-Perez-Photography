// POST /api/questionnaire: a planning questionnaire. Files the answers (and
// the plan PDF, for a questionnaire with one) on the client's project, emails
// the owner (the only step that can fail the submission), and confirms to the
// client by email and text. The owner's alert keeps its own subject. Its
// Reply-To is the project's reply address when a project holds the answers,
// so Julian's answer from Gmail goes on the thread to the project's people,
// else the client's address; its footer says which (formAlertReply,
// formAlertFooter).

export const runtime = "nodejs";

import { render } from "@react-email/components";
import { getSiteSettings, getService } from "@/lib/content";
import {
  getQuestionnaire,
  evaluateShowIf,
  visibleSectionsFor,
  isAnswerEmpty,
  fileAnswers,
} from "@/lib/questionnaires";
import { fileHref, QUESTIONNAIRE_UPLOAD_PREFIX } from "@/lib/uploads";
import { answersProblem, questionnaireBody } from "@/lib/questionnaire-input";
import {
  BrandedEmailLayout,
  QuestionnaireEmailTemplate,
  ClientConfirmationTemplate,
} from "@/lib/email/email-templates";
import { apiError, defineRoute, originOf } from "@/lib/api-route";
import { formatSubjectDate } from "@/lib/email/email-helpers";
import { ALERT_SUBJECTS } from "@/lib/email/inbound";
import { sendEmail } from "@/lib/email/send";
import { formAlertFooter, formAlertReply, ownerAddress } from "@/lib/email/notify";
import { REFERRAL_LABELS, formatReferral } from "@/lib/referral";
import { sendSms } from "@/lib/sms";
import { formatHumanDate } from "@/lib/field-format";
import { attachQuestionnaire, isClientsStoreConfigured } from "@/lib/clients";
import { discardUnlinkedPlanPdf, storePdf } from "@/lib/blob";
import { planPdfFor, planPdfKey } from "@/lib/plan-pdfs";
import { renderPlanPdf } from "@/lib/pdf/render";
import * as Sentry from "@sentry/nextjs";
import { REPLY_WITHIN } from "@/lib/site-settings-data";
import { serviceNoun } from "@/lib/project-name";

export const POST = defineRoute({
  route: "questionnaire",
  auth: "public",
  schema: questionnaireBody,
  // 5 submissions / 10 min / IP. Questionnaires are longer than inquiries;
  // the real risk here is abuse, not legitimate volume.
  rateLimit: { max: 5, windowMs: 10 * 60 * 1000 },
  honeypot: true,
  invalid: "Please check the form and try again.",
  run: async (body, { req }) => {
    const slug = body.service;
    const q = getQuestionnaire(slug);
    if (!q) return apiError(400, "Unknown questionnaire");

    const answers = body.answers ?? {};

    // Required questions and length caps, checked the same way as the plan PDF
    // route. Sections hidden by their own showIf clause are skipped wholesale:
    // fields inside them aren't required and aren't emailed even if a stale
    // draft submitted them.
    const problem = answersProblem(q, answers);
    if (problem) return apiError(400, problem);
    const visibleSections = visibleSectionsFor(q, answers);

    // Async: the service catalog lives in Sanity.
    const svc = await getService(slug);
    const serviceTitle = svc?.title || slug;
    // The name the client gave, if any; the email names "Unknown client"
    // without one.
    const namedClient = typeof answers["fullName"] === "string" ? answers["fullName"].trim() || undefined : undefined;
    const clientName = namedClient || "Unknown client";
    const clientEmail =
      typeof answers["email"] === "string" ? answers["email"] : undefined;
    const submittedAt = formatHumanDate(new Date(), { withTime: true });
    const plan = planPdfFor(slug);

    // Durable capture into the private client store: snapshots the answers and
    // links the stored plan PDF when there is one. A no-op without the store; a
    // failure is reported and never changes the submission's outcome.
    const captureRecord = async (pdfUrl?: string): Promise<string | null> => {
      if (!clientEmail) return null;
      try {
        return await attachQuestionnaire({
          name: clientName,
          email: clientEmail,
          service: slug,
          answersJson: JSON.stringify(answers),
          pdf: plan && pdfUrl ? { label: plan.label, url: pdfUrl } : undefined,
          projectId: body.project || undefined,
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

    // Prefer wedding-specific field, fall back to generic. Either way
    // missing/unparseable values render as an empty string.
    const eventDateForSubject =
      (typeof answers["weddingDate"] === "string" && answers["weddingDate"]) ||
      (typeof answers["eventDate"] === "string" && answers["eventDate"]) ||
      "";
    // Tag the subject line with the referral source so Julian can inbox-
    // filter by channel without opening each email.
    const referralRaw =
      typeof answers["referral"] === "string" ? (answers["referral"] as string) : "";
    const referralLabel = referralRaw
      ? REFERRAL_LABELS[referralRaw] ?? referralRaw
      : "";
    const subject = `${ALERT_SUBJECTS.questionnaire}${serviceTitle}, ${clientName}${formatSubjectDate(eventDateForSubject)}${referralLabel ? ` [via: ${referralLabel}]` : ""}`;

    const settings = await getSiteSettings();
    const toAddress = ownerAddress(settings);

    // ── The plan PDF, for questionnaires that have one ──

    let pdfBuffer: Buffer | null = null;
    if (plan) {
      try {
        pdfBuffer = await renderPlanPdf(plan.slug, answers);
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
    const projectId = await captureRecord(planPdfUrl);
    // Where an answer to the alert goes, read while the alert is built. Every
    // questionnaire asks for an email, so the answers always have one. Never
    // throws.
    const replyPromise = clientEmail
      ? formAlertReply(projectId, { name: namedClient, email: clientEmail }, "questionnaire")
      : null;
    // A capture that failed links the stored PDF nowhere, so it goes again.
    if (planPdfUrl && !projectId) await discardUnlinkedPlanPdf(planPdfUrl);
    const origin = originOf(req);
    const projectUrl = projectId ? `${origin}/admin/projects/${projectId}` : undefined;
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
    const uploads = new Map(fileAnswers(q, answers).map((a) => [a.key, a.files]));
    let listsFiles = false;

    // Also build a plain-text fallback alongside.
    const lines: string[] = [];
    lines.push(`New questionnaire: ${q.title}`);
    lines.push(`Service: ${serviceTitle}`);
    lines.push(`Submitted: ${submittedAt}`);
    lines.push("");

    for (const section of visibleSections) {
      const sectionVisibleFields = section.fields.filter((f) =>
        evaluateShowIf(f.showIf, answers),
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
        // `referral` renders as the friendly label, plus the companion detail
        // (which group, venue or vendor) when supplied. `referralOther` is only
        // that companion, so its own row is skipped.
        if (f.id === "referral") {
          const referralRaw = typeof v === "string" ? v : "";
          const otherRaw = typeof answers["referralOther"] === "string"
            ? (answers["referralOther"] as string)
            : "";
          const display = formatReferral(referralRaw, otherRaw);
          emailFields.push({ label: f.label, value: display });
          lines.push(`${f.label}:`);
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
          lines.push(`${f.label}:`);
          if (projectId) {
            const linked = files.map((file) => ({ name: file.name, url: fileHref(projectId, file.url, origin) }));
            emailFields.push({ label: f.label, files: linked });
            for (const file of linked) lines.push(`  • ${file.name}: ${file.url}`);
          } else {
            emailFields.push({ label: f.label, value: files.map((file) => file.name).join("\n") });
            for (const file of files) lines.push(`  • ${file.name}`);
          }
          lines.push("");
          continue;
        }
        const display = Array.isArray(v) ? v.join(", ") : String(v);
        emailFields.push({ label: f.label, value: display });
        lines.push(`${f.label}:`);
        lines.push(`  ${display.split("\n").join("\n  ")}`);
        lines.push("");
      }

      emailSections.push({ title: section.title, fields: emailFields });
    }

    const text = lines.join("\n");
    // Where the uploads are when no project holds the answers, so the owner
    // can still find them.
    const storageNote =
      listsFiles && !projectId
        ? `The uploaded files are in storage under ${QUESTIONNAIRE_UPLOAD_PREFIX}${slug}/, since the answers couldn't be linked to a project.`
        : undefined;

    // ── Send Julian's email ──

    const reply = await replyPromise;
    const footer = reply ? formAlertFooter(reply, { files: listsFiles }) : [];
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
          otherProject={otherProject}
          storageNote={storageNote}
          footer={footer}
        />
      </BrandedEmailLayout>,
    );

    try {
      await sendEmail({
        sender: "site",
        to: toAddress,
        replyTo: reply?.replyTo,
        subject,
        html,
        text: [
          ...(otherProject ? ["Its link named another project, so the answers were saved on this one.", ""] : []),
          ...(projectUrl ? [`Open the project: ${projectUrl}`, ""] : []),
          ...(storageNote ? [storageNote, ""] : []),
          ...(planLabel ? [`${planLabel} PDF is attached to this email.`, ""] : []),
          ...(footer.length ? [text.trimEnd(), "", ...footer] : [text]),
        ].join("\n"),
        ...(attachments.length > 0 ? { attachments } : {}),
      });
    } catch (err: unknown) {
      console.error("[questionnaire] Resend error:", err);
      Sentry.captureException(err, {
        tags: { route: "questionnaire", stage: "owner-email" },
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

    // ── Client confirmation email — fire and forget ──
    // It joins the project's conversation: "Re: <thread subject>" once the
    // thread has one, its own subject otherwise. The owner's alert above
    // keeps its own subject.

    // Whether the confirmation went out with the plan PDF, so the thank-you can
    // say a copy was emailed.
    let planEmailed = false;
    if (clientEmail) {
      try {
        const confirmHtml = await render(
          <BrandedEmailLayout
            preview={`Thanks for your ${q.title.toLowerCase()}. I'll be in touch soon.`}
          >
            <ClientConfirmationTemplate
              clientName={clientName}
              questionnaireTitle={q.title}
              planLabel={planLabel}
            />
          </BrandedEmailLayout>,
        );

        const sent = await sendEmail({
          replyTo: settings.contactEmail,
          to: clientEmail,
          ...(projectId ? { thread: { projectId, kind: "confirmation" as const, subject: "thread" as const } } : {}),
          subject: `Thanks for your ${q.title.toLowerCase()} | Julian Perez Photography`,
          html: confirmHtml,
          text: `Thank you, ${clientName.split(" ")[0]}. Your planning questionnaire is in my inbox. I'll review everything and reach out ${REPLY_WITHIN}.${planLabel ? ` A PDF copy of your ${planLabel} is attached to this email. Save or print it if you like.` : ""}\n\nJulian Perez Photography\njulianperezphotography.com`,
          ...(attachments.length > 0 ? { attachments } : {}),
        });
        planEmailed = attachments.length > 0 && !!sent.id;
      } catch (err) {
        console.error("[questionnaire] Client confirmation error:", err);
        Sentry.captureException(err, {
          tags: { route: "questionnaire", stage: "client-confirmation" },
          level: "warning",
        });
      }
    }

    // SMS confirmation — fire and forget. Every questionnaire shares the
    // `yourDetailsSection` block, which includes a required phone number,
    // so this path is available on all services.
    const clientPhone =
      typeof answers["phone"] === "string" ? (answers["phone"] as string) : "";
    if (clientPhone) {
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

    return {
      ok: true,
      // Whether the answers went to the project the link named (a different
      // email lands them elsewhere), so the thank-you knows where to send them
      // back. Only the answer leaves, never another project's id.
      attachedToProject: !!body.project && projectId === body.project,
      ...(planEmailed ? { planEmailed: true } : {}),
    };
  },
});
