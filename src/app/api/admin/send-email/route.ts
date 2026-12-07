// POST /api/admin/send-email: the owner sends an edited pipeline email to a
// project's client. The recipient comes from the record, never the body; the
// owner gets a copy where his alerts go (ownerAddress), and the response says
// whether it left and why not. Once it has gone, the template it started from
// moves the project on: its status, its next follow-up, the date hold
// (applySendEffects in src/lib/email/apply-send.ts). The response says what
// moved.
//
// One conversation per project: when the thread has a subject (threadSubject
// in src/lib/email/thread-mail.ts), the email goes as "Re: <thread subject>"
// and the typed subject is ignored, unless `newSubject` starts a new
// conversation under the typed one. With no thread subject, the typed subject
// is required. The thread is read once, at send time, so a subject that
// appeared after the page was drawn wins, and the response carries the
// subject that went. A send Resend already took under the same key with
// another body answers that it may have gone already, with no failed row.

export const runtime = "nodejs";

import { NextResponse } from "next/server";
import { z } from "zod";
import { render } from "@react-email/components";
import * as Sentry from "@sentry/nextjs";
import { apiError, defineRoute } from "@/lib/api-route";
import { getClientFull } from "@/lib/clients";
import { getSiteSettings } from "@/lib/content";
import { listThreadRows, type ThreadRead } from "@/lib/messages";
import { EMAIL_TEMPLATES, unfilledParts } from "@/lib/email/email-pipeline";
import { applySendEffects } from "@/lib/email/apply-send";
import { ownerAddress } from "@/lib/email/notify";
import { sendEmail, EmailError, describeEmailFailure, type SendResult } from "@/lib/email/send";
import { threadSubject } from "@/lib/email/thread-mail";
import {
  BrandedEmailLayout,
  PipelineEmailTemplate,
} from "@/lib/email/email-templates";

const TEMPLATE_IDS = EMAIL_TEMPLATES.map((t) => t.id) as [string, ...string[]];

const schema = z.object({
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
  body: z.string().min(1).max(20000),
  // One per composed message, so a retried or double-clicked send goes once.
  idempotencyKey: z.string().uuid().optional(),
  // It began as an AI draft, so it's never taken as a sample of Julian's
  // own writing.
  aiDrafted: z.boolean().optional(),
});

export const POST = defineRoute({
  route: "admin/send-email",
  auth: "admin",
  schema,
  rateLimit: { max: 20, windowMs: 10 * 60 * 1000 },
  run: async ({ projectId, templateId, subject: typed, newSubject = false, body, idempotencyKey, aiDrafted }) => {
    const record = await getClientFull(projectId);
    if (!record) return apiError(404, "That project wasn't found.");
    if (!record.email) return apiError(409, "No email on file for this client.");

    // The thread, read once: its subject decides what this email goes under,
    // and sendEmail builds the reply headers from the same read. Without it
    // the email goes under the typed subject, and sendEmail reads the thread
    // itself; with no subject typed (Compose showed the thread's, read-only),
    // nothing goes and the answer says to try again.
    let thread: ThreadRead | undefined;
    try {
      thread = await listThreadRows(projectId);
    } catch (err) {
      Sentry.captureException(err, { tags: { route: "admin/send-email", stage: "thread-rows" }, level: "warning" });
    }
    const current = thread ? threadSubject(thread.rows, thread.people) : undefined;
    const onThread = !newSubject && !!current;
    const own = typed?.trim() ?? "";
    if (!thread && !newSubject && !own) {
      return apiError(503, "Couldn't read the thread, so nothing was sent. Try again.");
    }
    if (!onThread && !own) return apiError(422, "Write a subject first.");
    // Nothing goes out with brackets left to fill (Compose checks too; this
    // catches a page left open on an older version). Only what was typed is
    // checked: a thread subject went out already.
    const unfilled = unfilledParts(onThread ? body : `${own}\n${body}`);
    if (unfilled.length) return apiError(422, `Fill these in first: ${unfilled.join(", ")}.`);
    let subject = onThread ? `Re: ${current}` : own;

    let sent: SendResult;
    try {
      const settings = await getSiteSettings();
      const html = await render(
        BrandedEmailLayout({
          preview: subject,
          children: PipelineEmailTemplate({ body }),
        }),
      );
      sent = await sendEmail({
        to: record.email,
        replyTo: settings.contactEmail,
        bcc: ownerAddress(settings),
        subject,
        html,
        text: body,
        idempotencyKey,
        thread: {
          projectId,
          kind: "compose",
          template: templateId,
          aiDrafted,
          subject: onThread ? "thread" : "own",
          ...(thread ? { rows: thread } : {}),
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

    // The email has gone either way; a project that couldn't be updated is
    // reported, not surfaced as a failed send.
    const template = EMAIL_TEMPLATES.find((t) => t.id === templateId);
    if (!template) return { ok: true, sent: true, id, subject };
    const { moved, notMoved } = await applySendEffects(record, template, {
      note: `${template.name} sent`,
      route: "admin/send-email",
    });
    return { ok: true, sent: true, id, subject, moved, ...(notMoved.length ? { notMoved } : {}) };
  },
});
