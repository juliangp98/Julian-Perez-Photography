// The one way the site sends email. Every send goes through sendEmail(), which
// reads Resend's result (the SDK returns errors instead of throwing), retries
// transient failures, keeps the subject on one line, always carries a plain-
// text part, and keeps non-production builds away from real recipients. Mail
// to clients on a project's thread comes from Julian (resendFrom); the site's
// alerts to him from noreply@ (alertsFrom), or under the name of whoever's
// message an alert carries (siteFrom). Mail with no thread row (a sign-in
// link, an invite, the partner's portal invite) comes from noreply@ too: a
// site send from Julian's address is told from his own writing only by the
// Message-ID its row keeps, so one with no row would pass as his if re-sent
// to a thread address. Every send carries the site's marker header, so one
// that comes back in is never sent on, and none goes to the site's own reply
// addresses in To, Cc or Bcc. Every send also carries the sent_by=site tag
// (SITE_SEND_TAG), the one marker Resend's sent side shows: it is how a send
// of the site's is told from Julian's own mail from Gmail through Resend's
// SMTP, which carries none (src/lib/email/gmail-filing.ts).
//
// To and Cc carry bare addresses only (addressed in
// src/lib/email/addressing.ts): one To goes as a string, and a send with no Cc
// carries no Cc at all, so its payload is the same as before Cc existed.
// Under the safety redirect the send goes to the redirect address alone,
// without its Cc and Bcc.
//
// A send with an idempotency key goes once: a row already holding the key
// means it went, so it isn't sent again, and Resend's answer to a key reused
// with a different body reads as already sent, never as refused.
//
// A send on a project's thread gets the project's reply address, the
// In-Reply-To and References that keep the conversation together in the
// client's mailbox and in Julian's Gmail (src/lib/email/thread-mail.ts), and,
// when asked, the conversation's subject ("Re: <thread subject>"). A send that
// carries a Cc names only the ids the site and Julian made, so the couple's
// own Message-IDs never reach a Cc mailbox. It is recorded in
// client_messages with the To and Cc it was meant for, failures included
// unless the caller keeps its own record of them. On a booking's session the
// conversation is the booking's (readThreadRows in src/lib/booking-thread.ts):
// its ids and its subject are read across every session, while the reply
// address, the row the send records, its recipients and whether it carries a
// Cc stay the session's. A thread that can't be read gives the send no
// headers and no subject of the thread's.

import { Resend, type CreateEmailOptions } from "resend";
import * as Sentry from "@sentry/nextjs";
import { addressed } from "./addressing";
import { alertsFrom, resendFrom, siteFrom } from "./email-helpers";
import { addressOf, inboundDomain, replyAddress, SITE_MAIL_HEADER, SITE_SEND_TAG } from "./inbound";
import { threadHeaders, threadReferences, threadSubject } from "./thread-mail";
import { TransientError, withRetry } from "@/lib/retry";
import { readThreadRows, type BookingThreadRead } from "@/lib/booking-thread";
import {
  ensureReplyToken,
  findSendByKey,
  recordMessage,
  type MessageAttachment,
  type MessageKind,
} from "@/lib/messages";

export type EmailFailure = "not-configured" | "rejected" | "network" | "own-address" | "already-sent";

export class EmailError extends Error {
  name = "EmailError";
  constructor(
    readonly reason: EmailFailure,
    message: string,
  ) {
    super(message);
  }
}

// A plain sentence for the owner about why an email didn't go out.
export function describeEmailFailure(err: unknown): string {
  if (!(err instanceof EmailError)) return "something unexpected went wrong";
  if (err.reason === "not-configured") return "email isn't set up on this site yet";
  if (err.reason === "rejected") return `Resend refused it (${err.message})`;
  if (err.reason === "own-address") return "it was addressed to one of the site's own reply addresses";
  if (err.reason === "already-sent") return "it may have gone already, so check the thread";
  return "Resend couldn't be reached, so try again in a minute";
}

export type OutgoingEmail = {
  // Bare addresses only, never with a name.
  to: string | string[];
  cc?: string | string[];
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
  bcc?: string | string[];
  headers?: Record<string, string>;
  attachments?: CreateEmailOptions["attachments"];
  idempotencyKey?: string;
  // Whether this send may well be a repeat, as a form sent twice is, so one
  // Resend knows as already sent is thrown for the caller without a report.
  mayRepeat?: boolean;
  // Who it's from: Julian, for mail to clients on a thread (the default), or
  // the site, for its alerts to him. Mail with no thread goes from the site
  // whatever this says.
  sender?: "client" | "site";
  // For site mail only: the name it goes out under in place of the studio's,
  // for an alert that carries someone's message ("Avery via the site"). From
  // is then siteFrom(fromName), at the alerts address.
  fromName?: string;
  // Whether a send that fails is recorded on the thread as a failed row
  // (the default). A caller that records its own copy of a failure, as a
  // relay holding Julian's reply does, passes false.
  recordFailure?: boolean;
  // A client-facing email that belongs on a project's thread.
  // `template` is the pipeline template a composed email started from, and
  // `aiDrafted` says it began as an AI draft. `subject: "thread"` sends it as
  // "Re: <thread subject>" when the conversation has one (the given subject
  // otherwise); "own" (the default) always sends the given subject.
  // `ownerMessageId` is the id that stands for it in Julian's Gmail (his
  // original behind a relay). `rows` is the thread as readThreadRows read
  // it (across the session's booking, with each row's people), from a caller
  // that already read it, so one read serves the headers and the subject.
  // `files` are the files the row lists (a relay's), and `detail` the note a
  // sent row carries. `bodyHtml` is the HTML the row keeps of what was
  // written, cleaned: Compose's body as the site's editor wrote it, or
  // Julian's own from his mail client behind a relay. Never the email's
  // layout or template around it.
  thread?: {
    projectId: string;
    kind: MessageKind;
    template?: string;
    aiDrafted?: boolean;
    subject?: "thread" | "own";
    ownerMessageId?: string;
    rows?: BookingThreadRead;
    files?: MessageAttachment[];
    detail?: string;
    bodyHtml?: string;
  };
};

// What a send returns: Resend's id (null when Resend isn't configured outside
// production, or when a repeat's row was recorded without one), and whether
// it was a repeat of a send that already went under the same key.
export type SendResult = { id: string | null; repeated?: boolean };

// Resend error names that mean "try again shortly" rather than "this send is
// wrong". Quota errors are 429s too but won't clear within a retry.
const TRANSIENT_NAMES = new Set(["rate_limit_exceeded", "concurrent_idempotent_requests"]);

// A real deploy (Vercel production, or a self-hosted production server) sends
// as addressed. Anything else (a preview deploy, or a local server with real
// keys) goes to the owner instead, unless it's pointed at a stand-in provider.
function safetyRecipient(): string | null {
  const productionDeploy = process.env.VERCEL_ENV
    ? process.env.VERCEL_ENV === "production"
    : process.env.NODE_ENV === "production";
  if (productionDeploy || process.env.RESEND_BASE_URL) return null;
  return (
    process.env.DEV_EMAIL_TO ||
    process.env.ADMIN_EMAIL?.split(",")[0]?.trim() ||
    null
  );
}

// Whether a send actually reaches the address it names: Resend is set up and
// the mail isn't redirected to the safety recipient. Something done once a day
// claims the day only then, so a preview run can't use it up.
export function deliversAsAddressed(): boolean {
  return !!process.env.RESEND_API_KEY && safetyRecipient() === null;
}

function oneLine(subject: string): string {
  return subject.replace(/\s+/g, " ").trim();
}

// Sends one email and returns Resend's id. Returns `{ id: null }` when Resend
// isn't configured outside production, where the message is logged instead.
// A send repeated under a key that already went returns that send's id
// without sending. Throws EmailError otherwise, so a failed send can't pass as
// sent.
export async function sendEmail(email: OutgoingEmail): Promise<SendResult> {
  const apiKey = process.env.RESEND_API_KEY;
  let subject = oneLine(email.subject);

  if (!apiKey) {
    if (process.env.NODE_ENV === "production") {
      throw new EmailError("not-configured", "RESEND_API_KEY is not set");
    }
    console.log("[email] Resend not configured; would have sent:", {
      to: email.to,
      ...(email.cc ? { cc: email.cc } : {}),
      subject,
      text: email.text,
    });
    return { id: null };
  }

  // A send repeated under its key: the first one went, so this one doesn't.
  if (email.idempotencyKey) {
    const went = await sendUnderKey(email.idempotencyKey);
    if (went) return { id: went.resendId, repeated: true };
  }

  const resend = new Resend(apiKey);
  const redirect = safetyRecipient();
  // Whether the send goes out with a Cc (never under the redirect), which
  // decides the ids its thread headers may name.
  const withCc = !!addressed({ to: email.to, cc: email.cc, subject }, redirect).cc;
  const envelope = email.thread ? await threadEnvelope(email.thread, withCc) : {};
  if (email.thread?.subject === "thread" && envelope.subject) subject = oneLine(`Re: ${envelope.subject}`);
  const replyTo = envelope.replyTo ?? email.replyTo;
  const headers: Record<string, string> = { ...email.headers, ...envelope.headers, [SITE_MAIL_HEADER]: "site" };
  const recipients = addressed({ to: email.to, cc: email.cc, bcc: email.bcc, subject }, redirect);
  const payload: CreateEmailOptions = {
    from:
      email.sender === "site" || !email.thread
        ? email.fromName
          ? siteFrom(email.fromName)
          : alertsFrom()
        : resendFrom(),
    to: recipients.to,
    subject: recipients.subject,
    text: email.text,
    ...(recipients.cc ? { cc: recipients.cc } : {}),
    ...(email.html ? { html: email.html } : {}),
    ...(replyTo ? { replyTo } : {}),
    ...(recipients.bcc ? { bcc: recipients.bcc } : {}),
    ...(Object.keys(headers).length ? { headers } : {}),
    ...(email.attachments ? { attachments: email.attachments } : {}),
    tags: [{ ...SITE_SEND_TAG }],
  };
  // The To and Cc it was meant for, as the row records them.
  const listed = (value: string | string[] | undefined) =>
    [value ?? []].flat().map((a) => a.trim()).filter(Boolean).join(", ") || undefined;

  const record = (fields: { resendId?: string; status: "sent" | "failed"; statusDetail?: string }) =>
    email.thread &&
    recordMessage({
      projectId: email.thread.projectId,
      direction: "out",
      kind: email.thread.kind,
      template: email.thread.template,
      aiDrafted: email.thread.aiDrafted,
      ownerMessageId: email.thread.ownerMessageId,
      fromAddr: payload.from,
      toAddr: listed(email.to),
      ccAddr: listed(email.cc),
      subject,
      bodyText: email.text,
      bodyHtml: email.thread.bodyHtml,
      inReplyTo: headers["In-Reply-To"],
      attachments: email.thread.files,
      statusDetail: email.thread.detail,
      // Only a send that went out claims the key, so a retry after a failure
      // is still recorded.
      idempotencyKey: fields.status === "sent" ? email.idempotencyKey : undefined,
      ...fields,
    }).catch((err) =>
      Sentry.captureException(err, {
        tags: { route: "email/send", stage: "record" },
        level: "warning",
      }),
    );

  try {
    // A send to the site's own reply address would come straight back in.
    if (toOwnAddress([email.to, email.cc ?? [], email.bcc ?? []].flat())) {
      throw new EmailError("own-address", "addressed to the site's own reply address");
    }
    const sent = await deliver(resend, payload, email.idempotencyKey);
    await record({ resendId: sent.id, status: "sent" });
    return sent;
  } catch (err) {
    // Resend knows the key from a send with another body: that send went.
    // The row holding the key names it; with none, nothing is recorded and
    // the caller hears it may have gone already.
    if (err instanceof EmailError && err.reason === "already-sent") {
      const went = email.idempotencyKey ? await sendUnderKey(email.idempotencyKey) : null;
      if (went) return { id: went.resendId, repeated: true };
      if (!email.mayRepeat) {
        Sentry.captureException(err, { tags: { route: "email/send", stage: "repeat-key" }, level: "warning" });
      }
      throw err;
    }
    if (err instanceof EmailError && email.recordFailure !== false) {
      await record({ status: "failed", statusDetail: err.message });
    }
    throw err;
  }
}

function toOwnAddress(recipients: string[]): boolean {
  const domain = inboundDomain()?.toLowerCase();
  return !!domain && recipients.some((r) => addressOf(r).endsWith(`@${domain}`));
}

// The row holding a send's key, when there is one. Best effort: a store
// hiccup reads as no row, and Resend's own key check still keeps a repeat
// with the same body to one send.
async function sendUnderKey(key: string) {
  try {
    return await findSendByKey(key);
  } catch (err) {
    Sentry.captureException(err, { tags: { route: "email/send", stage: "key-check" }, level: "warning" });
    return null;
  }
}

type Envelope = { replyTo?: string; headers?: Record<string, string>; subject?: string };

// The reply address, reply headers and conversation subject for a project's
// next email, in two independent parts: the reply token, and the thread's
// rows and ids. Best effort: a failure in one never drops the other, and the
// email goes without what failed rather than not at all, so reply+ is always
// kept when it can be. `withCc` says the email goes out with a Cc.
async function threadEnvelope(thread: NonNullable<OutgoingEmail["thread"]>, withCc: boolean): Promise<Envelope> {
  const [replyTo, conversation] = await Promise.all([
    projectReplyAddress(thread.projectId, "email/send"),
    threadConversation(thread, withCc),
  ]);
  return { replyTo, ...conversation };
}

// A project's reply address (reply+<token>@ on the inbound domain), its
// token made on first use. Every email and alert that names it reads it here:
// thread sends, the alerts in the couple's conversation and the form alerts.
// Undefined with no inbound domain, store or project. A token read that fails
// is reported at warning under `route` and answers undefined, or, with
// `rethrow`, is thrown for the caller to fail on, so an alert that names the
// reply address never goes without it.
export async function projectReplyAddress(
  projectId: string,
  route: string,
  { rethrow = false }: { rethrow?: boolean } = {},
): Promise<string | undefined> {
  try {
    const token = await ensureReplyToken(projectId);
    return token ? replyAddress(token) : undefined;
  } catch (err) {
    if (rethrow) throw err;
    Sentry.captureException(err, { tags: { route, stage: "reply-token" }, level: "warning" });
    return undefined;
  }
}

// In-Reply-To and References for mail to the couple (with only the site's
// and Julian's ids when it carries a Cc), and the thread subject, from the
// caller's read of the thread or a fresh one, across the session's booking
// when it is in one: each row judged by its own session's people, and the
// ids the client holds by the sending session's client (rowPeople). A send
// whose Message-ID hasn't arrived yet is passed over for the newest one that
// has: Resend's get never carries a sent email's Message-ID, so it isn't
// asked, and the daily check's walk of Resend's list fills in any that no
// event brought. A read that fails gives nothing, never the session's own
// rows alone, which would start a conversation of its own in both mailboxes.
async function threadConversation(
  thread: NonNullable<OutgoingEmail["thread"]>,
  withCc: boolean,
): Promise<Pick<Envelope, "headers" | "subject">> {
  let read: BookingThreadRead;
  try {
    read = thread.rows ?? (await readThreadRows(thread.projectId, { route: "email/send" }));
  } catch (err) {
    Sentry.captureException(err, { tags: { route: "email/send", stage: "thread-rows" }, level: "warning" });
    return {};
  }
  try {
    return {
      headers: threadHeaders(threadReferences(read.rows, { to: "client", cc: withCc }, read.rowPeople)),
      subject: threadSubject(read.rows, read.rowPeople),
    };
  } catch (err) {
    Sentry.captureException(err, { tags: { route: "email/send", stage: "thread-rows" }, level: "warning" });
    return {};
  }
}

async function deliver(
  resend: Resend,
  payload: CreateEmailOptions,
  idempotencyKey?: string,
): Promise<{ id: string }> {
  try {
    return await withRetry(async () => {
      const { data, error } = await resend.emails.send(
        payload,
        idempotencyKey ? { idempotencyKey } : undefined,
      );
      if (!error) return { id: data.id };
      if (error.name === "invalid_idempotent_request") throw new EmailError("already-sent", error.message);
      const transient =
        error.statusCode === null ||
        (error.statusCode ?? 0) >= 500 ||
        TRANSIENT_NAMES.has(error.name);
      if (transient) throw new TransientError(error.message);
      throw new EmailError("rejected", error.message);
    });
  } catch (err) {
    if (err instanceof EmailError) throw err;
    throw new EmailError("network", err instanceof Error ? err.message : String(err));
  }
}
