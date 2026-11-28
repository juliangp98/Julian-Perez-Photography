// Mail to julian@, handed over by the Cloudflare Email Worker
// (workers/mail-filing) after it has gone on to Julian's Gmail. It's read,
// then filed on the sender's project thread; or, from someone on no project
// whose email reads like an inquiry, made a new-inquiry project; or left
// alone, since Gmail has it either way. Nothing is ever sent in answer. Each
// outcome names its reason for the Worker's log. Server-only.

import "server-only";
import { createHash } from "node:crypto";
import { after } from "next/server";
import PostalMime, { addressParser } from "postal-mime";
import * as Sentry from "@sentry/nextjs";
import { isAdminEmail } from "@/lib/auth";
import { getSiteSettings } from "@/lib/content";
import { CONTACT_EMAIL } from "@/lib/site-settings-data";
import {
  createEmailInquiry,
  emailHasPortalAccess,
  emailInquiriesSince,
  projectMadeFromMail,
  saveAiResult,
} from "@/lib/clients";
import {
  findProjectByMessageIds,
  findProjectByReplyToken,
  recordMessage,
  threadProjectForSender,
  type MessageAttachment,
  type ThreadProject,
} from "@/lib/messages";
import {
  addressOf,
  cloudflareResults,
  displayName,
  findThreadAddress,
  headerRecord,
  inboundDomain,
  isAutomated,
  isListMail,
  isMachineSender,
  isSiteMail,
  mailHash,
  mailKey,
  messageIds,
  oneMailbox,
  plainFromLine,
  senderVerified,
  stripQuoted,
} from "./inbound";
import { capReached, inquiryProblem, INQUIRY_CAP } from "./inquiry-filter";
import { alertsFrom, resendFrom } from "./email-helpers";
import { ownerAddress } from "./notify";
import { assessInquiry } from "@/lib/ai/assess-inquiry";
import { aiBasis } from "@/lib/ai/project-context";

export type DirectMail = {
  // The sender's address, and their name as the site keeps it.
  from: string;
  name: string | null;
  // No usable sender: none, a group, or a From line naming more than one.
  noSender: boolean;
  to: string[];
  cc: string[];
  subject: string;
  // The message's text (from its HTML when it has no text part).
  text: string;
  messageId?: string;
  inReplyTo?: string;
  references?: string;
  headers: Record<string, string>;
  attachments: MessageAttachment[];
  // The message's identity for filing it once.
  hash: string;
  // Cloudflare's result says the sender is who the From line names.
  verified: boolean;
  // Over the Worker's limit: only the first part of it arrived.
  truncated: boolean;
  // Where Email Routing delivered it (julian@, or a +tag of it).
  envelopeTo?: string;
};

export type DirectOutcome = { filed: boolean; reason: string; projectId?: string };

const one = (s: string | undefined, max: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const bareAddresses = (list: { address?: string }[] | undefined) =>
  (list ?? []).flatMap((a) => (a.address ? [a.address.toLowerCase()] : []));
// The most of a message's text read: far more than is kept (20,000), and a
// bound on the work a stranger's email can make.
const TEXT_MAX = 200_000;

// HTML without its <script> and <style> blocks, found by position, each
// opener searched for again only once the reading has passed it, so the whole
// input is read about once. An unclosed block drops the rest.
function withoutBlocks(html: string): string {
  const lower = html.toLowerCase();
  let out = "";
  let at = 0;
  let script = lower.indexOf("<script");
  let style = lower.indexOf("<style");
  for (;;) {
    if (script >= 0 && script < at) script = lower.indexOf("<script", at);
    if (style >= 0 && style < at) style = lower.indexOf("<style", at);
    const start = script < 0 ? style : style < 0 ? script : Math.min(script, style);
    if (start < 0) return out + html.slice(at);
    out += `${html.slice(at, start)} `;
    const end = lower.indexOf(start === script ? "</script" : "</style", start);
    if (end < 0) return out;
    const close = lower.indexOf(">", end);
    at = close < 0 ? html.length : close + 1;
  }
}

// HTML-only mail as text: tags dropped, the usual entities read, in one pass
// each over a capped input.
const htmlText = (html: string) =>
  withoutBlocks(html.slice(0, TEXT_MAX))
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^<>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();

// Up to the first blank line: the header block, for a cut-off message the
// parser can't read whole.
function headerBlock(bytes: Uint8Array): Uint8Array {
  for (let i = 0; i < bytes.length - 1; i++) {
    if (bytes[i] === 10 && (bytes[i + 1] === 10 || (bytes[i + 1] === 13 && bytes[i + 2] === 10))) {
      return bytes.subarray(0, i + 1);
    }
  }
  return bytes;
}

// Cloudflare's own sender check, or "" when it didn't come (every sender then
// reads as unverified, so it's reported: the Worker or Cloudflare changed).
function trustedResults(value: string | null | undefined): string {
  const results = cloudflareResults(value);
  if (!results) {
    Sentry.captureMessage("Mail to julian@ arrived without Cloudflare's sender check", {
      level: "warning",
      tags: { route: "email/direct", stage: "auth-results", present: String(!!value) },
    });
  }
  return results;
}

export async function readDirectMail(
  bytes: Uint8Array,
  meta: { authResults?: string | null; envelopeTo?: string | null; truncated: boolean },
): Promise<DirectMail> {
  const options = { maxPartCount: 200 };
  let email;
  try {
    email = await PostalMime.parse(bytes, options);
  } catch (err) {
    if (!meta.truncated) throw err;
    email = await PostalMime.parse(headerBlock(bytes), options);
  }
  const { headers, counts } = headerRecord(email.headers);
  const fromLine = headers["from"] ?? "";
  const mailbox = email.from && !email.from.group ? email.from : undefined;
  const from = (mailbox?.address ?? "").toLowerCase();
  const text = (email.text?.trim() ? email.text : email.html ? htmlText(email.html) : "").slice(0, TEXT_MAX);
  const attachments: MessageAttachment[] = meta.truncated
    ? []
    : email.attachments
        .filter((a) => a.disposition !== "inline" && !a.related)
        .slice(0, 50)
        .map((a) => ({
          filename: one(a.filename ?? "", 200) || "attachment",
          contentType: a.mimeType?.slice(0, 200),
          size: typeof a.content === "string" ? a.content.length : a.content.byteLength,
        }));
  return {
    from,
    name: displayName(mailbox?.name),
    // One mailbox, read the same way by every reader: no more than an
    // address's length, a plain line (plainFromLine), no brackets in the
    // decoded name, one "@" outside quotes, one entry to the parser, and
    // ending with the address filed. Otherwise the sender checked and the one
    // filed could differ.
    noSender:
      !from ||
      from.length > 254 ||
      !plainFromLine(fromLine) ||
      /[<>]/.test(mailbox?.name ?? "") ||
      !oneMailbox(fromLine) ||
      addressParser(fromLine).length !== 1 ||
      addressOf(fromLine) !== from,
    to: bareAddresses(email.to),
    cc: bareAddresses(email.cc),
    subject: one(email.subject, 300),
    text,
    messageId: one(email.messageId, 500) || undefined,
    inReplyTo: one(email.inReplyTo, 500) || undefined,
    references: email.references,
    headers,
    attachments,
    hash: mailHash(email.messageId) ?? createHash("sha256").update(bytes).digest("hex").slice(0, 32),
    // Checked against the address the mail is filed under.
    verified: senderVerified(trustedResults(meta.authResults), from, counts["from"] ?? 0),
    truncated: meta.truncated,
    envelopeTo: meta.envelopeTo?.trim().toLowerCase() || undefined,
  };
}

const UNVERIFIED = "The sender couldn't be verified, so it's only shown to you.";
const TOO_LARGE = "Over 4 MB, so only its text is kept here. The whole email, attachments included, is in your Gmail.";

export async function fileDirectMail(mail: DirectMail): Promise<DirectOutcome> {
  const settings = await getSiteSettings();
  const recipients = [...mail.to, ...mail.cc];
  const contact = addressOf(settings.contactEmail);

  // ── Left alone ──
  if (mail.noSender) return { filed: false, reason: "no-sender" };
  const thread = findThreadAddress(recipients);
  // A copy to a project's reply address is filed there by its own path.
  if (thread?.mode === "reply") return { filed: false, reason: "thread-address" };
  if (isSiteMail(mail.headers)) return { filed: false, reason: "site-mail" };
  const domainOf = (a: string) => a.split("@").pop() ?? "";
  const studioDomains = new Set(
    [resendFrom(), alertsFrom(), CONTACT_EMAIL, settings.contactEmail]
      .map((a) => domainOf(addressOf(a)))
      .concat(inboundDomain()?.toLowerCase() ?? [])
      .filter(Boolean),
  );
  if (studioDomains.has(domainOf(mail.from))) return { filed: false, reason: "own-domain" };
  if (isAdminEmail(mail.from) || mail.from === addressOf(ownerAddress(settings)) || mail.from === contact) {
    return { filed: false, reason: "owner" };
  }
  if (isAutomated(mail.headers)) return { filed: false, reason: "automated" };
  if (isListMail(mail.headers)) return { filed: false, reason: "list" };
  if (isMachineSender(mail.from)) return { filed: false, reason: "machine-sender" };

  // ── The project it belongs to ──
  let project: ThreadProject | null = null;
  if (thread?.mode === "log") project = await findProjectByReplyToken(thread.token);
  if (!project) {
    const ids = [...messageIds(mail.inReplyTo), ...messageIds(mail.references).slice(-20)];
    project = await findProjectByMessageIds(ids);
  }
  if (!project) project = await threadProjectForSender(mail.from);
  if (!project && recipients.length <= 5) {
    // Someone writing with a project's client copied in: on that client's
    // thread, for Julian only.
    for (const r of recipients) {
      if (studioDomains.has(domainOf(r))) continue;
      project = await threadProjectForSender(r);
      if (project) break;
    }
  }
  if (project) return fileOn(project, mail);

  // A second photographer writing fresh: which project is anyone's guess.
  if (await emailHasPortalAccess(mail.from)) return { filed: false, reason: "collaborator" };
  return newInquiry(mail, settings.contactEmail);
}

// On a project's thread: the client's own words when it's from them and
// Cloudflare vouches for the sender, otherwise Julian's alone.
async function fileOn(project: ThreadProject, mail: DirectMail): Promise<DirectOutcome> {
  // The Worker ran twice and the first time started this project.
  if (await projectMadeFromMail(mail.hash)) return { filed: false, reason: "duplicate", projectId: project.id };
  const details = [mail.verified ? "" : UNVERIFIED, mail.truncated ? TOO_LARGE : ""].filter(Boolean);
  const isNew = await recordMessage({
    projectId: project.id,
    direction: "in",
    channel: "email",
    kind: "direct",
    fromAddr: mail.name ? `${mail.name} <${mail.from.slice(0, 320)}>` : mail.from.slice(0, 320),
    toAddr: mail.to.slice(0, 50).join(", ").slice(0, 2000) || undefined,
    subject: mail.subject || undefined,
    bodyText: (stripQuoted(mail.text) || mail.text).slice(0, 20_000),
    messageId: mail.messageId,
    inReplyTo: mail.inReplyTo,
    attachments: mail.attachments,
    idempotencyKey: mailKey(project.id, mail.hash),
    status: mail.verified ? "received" : "unverified",
    statusDetail: details.join(" ") || undefined,
  });
  return isNew
    ? { filed: true, reason: "filed", projectId: project.id }
    : { filed: false, reason: "duplicate", projectId: project.id };
}

// Someone on no project: a new inquiry when it reads like one.
async function newInquiry(mail: DirectMail, contactEmail: string): Promise<DirectOutcome> {
  const text = (stripQuoted(mail.text) || mail.text).trim();
  const problem = inquiryProblem({
    verified: mail.verified,
    inReplyTo: mail.inReplyTo,
    references: mail.references,
    subject: mail.subject,
    recipients: [...mail.to, ...mail.cc],
    studio: [mail.envelopeTo ?? "", CONTACT_EMAIL, addressOf(contactEmail)].filter(Boolean),
    text,
  });
  if (problem) return { filed: false, reason: `not-an-inquiry:${problem}` };
  if (await projectMadeFromMail(mail.hash)) return { filed: false, reason: "duplicate" };

  const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
  if (capReached(await emailInquiriesSince(since))) return capped();
  const message = text.slice(0, 5000);
  const made = await createEmailInquiry({
    email: mail.from,
    name: mail.name,
    message,
    sourceMailId: mail.hash,
    cap: INQUIRY_CAP,
  });
  if (made === "duplicate") return { filed: false, reason: "duplicate" };
  if (made === "inquiry-cap") return capped();

  // The assessment, as a form inquiry gets, once the Worker has its answer.
  after(async () => {
    try {
      const result = await assessInquiry({ clientName: mail.name ?? undefined, message });
      if (result) await saveAiResult(made.id, "triage", { result, at: new Date().toISOString(), basis: aiBasis(message) });
    } catch (err) {
      Sentry.captureException(err, { tags: { route: "email/direct", stage: "triage" }, level: "warning" });
    }
  });
  return { filed: true, reason: "new-inquiry", projectId: made.id };
}

function capped(): DirectOutcome {
  Sentry.captureMessage("The day's email inquiries are at their cap", {
    level: "warning",
    tags: { route: "email/direct", stage: "inquiry-cap" },
  });
  return { filed: false, reason: "inquiry-cap" };
}
