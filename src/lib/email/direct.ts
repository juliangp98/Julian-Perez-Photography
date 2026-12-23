// Mail to julian@, handed over by the Cloudflare Email Worker
// (workers/mail-filing) after it has gone on to Julian's Gmail. It's read
// (with the token of any sign-in link it quotes removed), then filed on a
// project's thread, its text and its cleaned HTML (cleanMailHtml); or, from
// someone on no project whose email reads like an inquiry, made a new-inquiry
// project with the email on its thread; or left alone, since Gmail has it
// either way. Nothing is ever sent in answer. Each outcome names its reason
// for the Worker's log. Server-only.
//
// The project, after the filing address and the Message-IDs it answers (its
// In-Reply-To alone first, so a reply files on the session it answers, then
// any of them; each a row's own, the id Julian's Gmail holds for it, or any
// copy of his mail from Gmail, read where the row is now, so a reply follows
// a moved message): the sender's open project, their own before one they're
// the partner on; then a project whose client or partner is copied in (an
// open project whose Cc list holds the sender before any other, and never by
// the sender's own address); then the project whose Cc list holds the
// sender, when exactly one open one does (or, with none open, exactly one
// lost one); then the sender's newest project of any status, their own before
// one they're the partner on. Someone on several open Cc lists, or only on
// closed projects' lists, isn't filed (cc-list), and someone on a Cc list is
// never a new inquiry. A sender whose address isn't a plain one
// (plainAddress) is never looked up itself: it files only by the filing
// address, a Message-ID, or a client or partner it copies in, and otherwise
// never starts anything (no-sender).
//
// A booking's sessions count as one project wherever someone's open project
// or a Cc list chooses (collapseForFiling in src/lib/email/gmail-filing.ts,
// as Gmail filing takes them): the current one of the sessions that matched,
// so mail with no ids files on where the booking stands rather than on the
// session updated last. On the Cc lists that is the current one of the
// sessions whose list holds the sender, never of the whole booking, so a
// planner never reads as a stranger where the mail files, and a booking's
// lists count as one list.

import "server-only";
import { createHash } from "node:crypto";
import PostalMime, { addressParser } from "postal-mime";
import * as Sentry from "@sentry/nextjs";
import { isAdminEmail } from "@/lib/auth";
import { getSiteSettings } from "@/lib/content";
import { CONTACT_EMAIL } from "@/lib/site-settings-data";
import {
  ccProjectsFor,
  createEmailInquiry,
  emailInquiriesSince,
  isCollaborator,
  projectMadeFromMail,
} from "@/lib/clients";
import {
  findProjectByMessageIds,
  findProjectByReplyToken,
  hasMailRow,
  listThreadSessions,
  newestThreadProjectFor,
  openThreadProjectFor,
  recordMessage,
  type MessageAttachment,
  type ThreadProject,
} from "@/lib/messages";
import { assessLater, INQUIRY_MAX } from "@/lib/message-move";
import {
  addressOf,
  cloudflareResults,
  displayName,
  findThreadAddress,
  headerBlockEnd,
  headerRecord,
  htmlText,
  isAutomated,
  isEmbeddedImage,
  isListMail,
  isMachineSender,
  isSiteMail,
  mailHash,
  mailKey,
  messageIds,
  plainAddress,
  plainFromLine,
  senderVerified,
  singleSender,
  stripQuoted,
  TEXT_MAX,
  withoutSignInTokens,
} from "./inbound";
import { capReached, inquiryProblem, INQUIRY_CAP } from "./inquiry-filter";
import { cleanMailHtml } from "./mail-html";
import { studioMatch } from "./email-helpers";
import { collapseForFiling, listedProjects } from "./gmail-filing";
import { rankForFiling } from "./gmail-match";
import { ownerAddress } from "./notify";
import { surpriseOn } from "@/lib/bookings-store";
import { LEFT_OUT_DETAIL } from "@/lib/message-visibility";
import { isCouple, personFor, projectPeople, type PeopleRecord } from "@/lib/project-people";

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
  // Its HTML as sent, uncleaned; none on a message cut off at the Worker's
  // limit, whose HTML may stop mid-tag. Filing keeps it cleaned (keptHtml).
  html?: string;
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
// The parser gives no address for a name with an "@" outside double quotes
// ("'a@x.com' <a@x.com>", as Outlook writes it) and leaves the whole entry in
// the name, so the address is read from there. A group has no address at all.
const bareAddresses = (list: { address?: string; name?: string }[] | undefined) =>
  (list ?? []).flatMap((a) => {
    if (a.address) return [a.address.toLowerCase()];
    const inName = a.address === "" ? addressOf(a.name ?? "") : "";
    return plainAddress(inName) ? [inName] : [];
  });

// Up to the first blank line: the header block, for a cut-off message the
// parser can't read whole.
function headerBlock(bytes: Uint8Array): Uint8Array {
  const end = headerBlockEnd(bytes);
  return end < 0 ? bytes : bytes.subarray(0, end);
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
  const text = withoutSignInTokens(
    (email.text?.trim() ? email.text : email.html ? htmlText(email.html) : "").slice(0, TEXT_MAX),
  );
  // The files it carries: every part but an image its HTML shows
  // (isEmbeddedImage), so a signature logo isn't listed and a photo sent
  // inline without a Content-ID is.
  const attachments: MessageAttachment[] = meta.truncated
    ? []
    : email.attachments
        .filter((a) => !isEmbeddedImage({ contentType: a.mimeType, contentId: a.contentId }, email.html))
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
    // decoded name, one entry to the parser, and one sender (singleSender:
    // one "@" outside quotes once decoded, no other address in the name, and
    // ending with the address filed). Otherwise the sender checked and the
    // one filed could differ. Cloudflare's check counts the From fields
    // itself (senderVerified).
    noSender:
      !from ||
      from.length > 254 ||
      !plainFromLine(fromLine) ||
      /[<>]/.test(mailbox?.name ?? "") ||
      addressParser(fromLine).length !== 1 ||
      !singleSender(fromLine, from),
    to: bareAddresses(email.to),
    cc: bareAddresses(email.cc),
    subject: one(email.subject, 300),
    text,
    html: meta.truncated ? undefined : email.html || undefined,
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

// What an email says, above any quoted history: an inquiry's words.
const inquiryText = (mail: DirectMail) => (stripQuoted(mail.text) || mail.text).trim();

const UNVERIFIED = "The sender couldn't be verified, so it's only shown to you.";
const TOO_LARGE = "Over 4 MB, so only its text is kept here. The whole email, attachments included, is in your Gmail.";

// The route the filing's reads are reported under.
const ROUTE = "email/direct";

// Someone's open project (openThreadProjectFor: their own, then one they're
// the partner on, their lost leads after), or, when it is a booking's
// session, the current one of the booking's sessions they are the client or
// the partner on and that mail still finds (rankForFiling), taken as one at
// its place (collapseForFiling). Null when they have none.
async function openSession(address: string): Promise<ThreadProject | null> {
  const first = await openThreadProjectFor(address);
  if (!first?.bundleId) return first;
  const theirs = (await listThreadSessions(first.bundleId)).flatMap((s) => {
    const role = s.id === first.id ? undefined : personFor(address, projectPeople(s));
    return role === "client" || role === "partner" ? [{ ...s, matchedBy: role }] : [];
  });
  if (!theirs.length) return first;
  return (await collapseForFiling([first, ...rankForFiling(theirs)], ROUTE))[0] ?? first;
}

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
  const studioDomains = new Set(studioMatch(settings).domains);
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
    project = await findProjectByMessageIds(ids, { first: mail.inReplyTo });
  }
  // The sender's open project: their own, then one they're the partner on;
  // on a booking, the current one of its sessions that are theirs.
  if (!project) project = await openSession(mail.from);
  // The sender's place on Cc lists, read once for the steps below, and the
  // open lists' projects, read once when a step asks.
  const lists = project ? undefined : await ccProjectsFor(mail.from);
  let openRead: Promise<ThreadProject[]> | undefined;
  const openListed = () => (openRead ??= listedProjects(lists?.open ?? []));
  // The addresses copied in that may be a project's client or partner: not
  // the studio's, and not the sender's own, which is looked up as the
  // sender's (copied in, a past client's own address would find their closed
  // project ahead of a Cc list and of anyone else copied).
  const copied = recipients.filter((r) => r !== mail.from && !studioDomains.has(domainOf(r)));
  if (!project && lists?.open.length && copied.length && recipients.length <= 5) {
    // Someone on an open project's Cc list writing with that project's client
    // or partner copied in: that project, where the couple may see it, over
    // any other project of the client's. On a booking, the current one of its
    // sessions whose list holds the sender.
    const theirs = (await openListed()).filter((p) => copied.some((r) => isCouple(r, projectPeople(p))));
    project = (await collapseForFiling(theirs, ROUTE))[0] ?? null;
  }
  if (!project && recipients.length <= 5) {
    // Someone writing with a project's client or partner copied in: on that
    // project's thread, for Julian only.
    for (const r of copied) {
      project = (await openSession(r)) ?? (await newestThreadProjectFor(r));
      if (project) break;
    }
  }
  // The sender's place on Cc lists: one open project's list, or, with none
  // open, one lost one's, a booking's sessions' lists counting as one. On
  // several open lists it's anyone's guess.
  if (!project && lists && (lists.open.length || lists.lost.length)) {
    const listed = await collapseForFiling(
      lists.open.length ? await openListed() : await listedProjects(lists.lost),
      ROUTE,
    );
    if (listed.length === 1) project = listed[0];
    else if (lists.open.length > 1) return { filed: false, reason: "cc-list" };
  }
  // A past client's note: their newest project of any status, their own
  // before one they're the partner on.
  if (!project) project = await newestThreadProjectFor(mail.from);
  if (project) return fileOn(project, mail);
  // Only on lost or closed projects' Cc lists: never a new inquiry.
  if (lists && (lists.lost.length || lists.closed.length)) return { filed: false, reason: "cc-list" };

  // An address that isn't a plain one was looked up nowhere above, so who
  // sent it can't be told: never a new inquiry, nor a project the Worker
  // would never file to again.
  if (!plainAddress(mail.from)) return { filed: false, reason: "no-sender" };
  // A second photographer writing fresh: which project is anyone's guess.
  // Only the collaborator lists are read here: the sender's own projects, as
  // the client or the partner, were looked for above, so one found now was
  // just made by the same email handed over at the same time, which
  // newInquiry answers as a duplicate.
  if (await isCollaborator(mail.from)) return { filed: false, reason: "collaborator" };
  return newInquiry(mail, settings.contactEmail);
}

// On a project's thread: the client's own words when it's from them and
// Cloudflare vouches for the sender, otherwise Julian's alone.
//
// Mail that started a project was handed over again. On another project it
// is left there ("duplicate"). On the project it started, it is that
// project's founding row: written when no row anywhere was filed from it
// (hasMailRow: the first delivery's write failed, or two deliveries raced),
// with the assessment unless one is saved; either way "duplicate", since the
// Worker gave the same mail twice. A row filed from it before, on this
// project or moved to another, is left as it is.
async function fileOn(project: ThreadProject, mail: DirectMail): Promise<DirectOutcome> {
  const duplicate: DirectOutcome = { filed: false, reason: "duplicate", projectId: project.id };
  const made = await projectMadeFromMail(mail.hash);
  if (made && made !== project.id) return duplicate;
  if (made === project.id) {
    if (!(await hasMailRow(mail.hash)) && (await fileRow(project, mail))) {
      const message = inquiryText(mail).slice(0, INQUIRY_MAX);
      if (message) assessLater(project.id, mail.name, message, { unlessAssessed: true, route: "email/direct" });
    }
    return duplicate;
  }
  return (await fileRow(project, mail)) ? { filed: true, reason: "filed", projectId: project.id } : duplicate;
}

// The email as a row on a project's thread (direct, in), under the project's
// mail key for it, so the same email is filed there once. The partner of a
// surprise (surpriseOn) is filed for Julian alone, as mail he can't verify is.
// Answers whether this call wrote it.
async function fileRow(project: PeopleRecord & Pick<ThreadProject, "id">, mail: DirectMail): Promise<boolean> {
  const leftOut = personFor(mail.from, projectPeople(project)) === "partner" && (await surpriseOn(project.id, ROUTE));
  const details = [
    mail.verified ? (leftOut ? LEFT_OUT_DETAIL : "") : UNVERIFIED,
    mail.truncated ? TOO_LARGE : "",
  ].filter(Boolean);
  const isNew = await recordMessage({
    projectId: project.id,
    direction: "in",
    channel: "email",
    kind: "direct",
    fromAddr: mail.name ? `${mail.name} <${mail.from.slice(0, 320)}>` : mail.from.slice(0, 320),
    toAddr: mail.to.slice(0, 50).join(", ").slice(0, 2000) || undefined,
    ccAddr: mail.cc.slice(0, 50).join(", ").slice(0, 2000) || undefined,
    // Mail whose From line names more than one sender is never filed
    // (noSender), so a filed one always named one.
    singleSender: true,
    subject: mail.subject || undefined,
    bodyText: (stripQuoted(mail.text) || mail.text).slice(0, 20_000),
    bodyHtml: keptHtml(mail),
    messageId: mail.messageId,
    inReplyTo: mail.inReplyTo,
    attachments: mail.attachments,
    idempotencyKey: mailKey(project.id, mail.hash),
    status: mail.verified && !leftOut ? "received" : "unverified",
    statusDetail: details.join(" ") || undefined,
  });
  return !!isNew;
}

// The email's HTML as a filed row keeps it (cleanMailHtml: the formatting a
// person writes, without the quoted history or any sign-in token), or none.
// HTML that can't be cleaned leaves the row its text alone rather than
// failing the filing.
function keptHtml(mail: DirectMail): string | undefined {
  try {
    return cleanMailHtml(mail.html);
  } catch (err) {
    Sentry.captureException(err, { tags: { route: "email/direct", stage: "html" }, level: "warning" });
    return undefined;
  }
}

// Someone on no project: a new inquiry when it reads like one. The project,
// then the assessment once the Worker has its answer, then the email itself
// on the thread as its founding row (fileRow), which the conversation never
// counts as the client writing (isFoundingRow). A write that fails answers
// 500, and the Worker's second try writes the row through fileOn.
async function newInquiry(mail: DirectMail, contactEmail: string): Promise<DirectOutcome> {
  const text = inquiryText(mail);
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
  const message = text.slice(0, INQUIRY_MAX);
  let made: Awaited<ReturnType<typeof createEmailInquiry>>;
  try {
    made = await createEmailInquiry({
      email: mail.from,
      name: mail.name,
      message,
      sourceMailId: mail.hash,
      cap: INQUIRY_CAP,
    });
  } catch (err) {
    // An error can come after the insert committed: the project is then
    // found by the email it came from, and the rest follows on this try.
    const id = await projectMadeFromMail(mail.hash);
    if (!id) throw err;
    Sentry.captureException(err, { tags: { route: "email/direct", stage: "inquiry" }, level: "warning" });
    made = { id };
  }
  if (made === "duplicate") return { filed: false, reason: "duplicate" };
  if (made === "inquiry-cap") return capped();
  const project = made;

  // The assessment, as a form inquiry gets, once the Worker has its answer:
  // from whichever delivery of this email wrote its founding row (this one,
  // or one at the same time through fileOn), so it runs once. A write that
  // fails leaves both to the Worker's second try.
  if (await fileRow(project, mail)) {
    assessLater(project.id, mail.name, message, { unlessAssessed: false, route: "email/direct" });
  }
  return { filed: true, reason: "new-inquiry", projectId: project.id };
}

function capped(): DirectOutcome {
  Sentry.captureMessage("The day's email inquiries are at their cap", {
    level: "warning",
    tags: { route: "email/direct", stage: "inquiry-cap" },
  });
  return { filed: false, reason: "inquiry-cap" };
}
