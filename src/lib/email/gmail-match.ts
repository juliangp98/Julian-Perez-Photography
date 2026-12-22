// The pure half of filing Julian's mail from Gmail (src/lib/email/gmail-filing.ts).
// Gmail sends julian@ mail through Resend's SMTP, which makes one Resend email
// per recipient: a "copy", with its own Resend id and Message-ID, To that one
// address, and no Cc or Bcc, so To, Cc and Bcc can't be told apart. Every copy
// carries Gmail's own Message-ID in X-Gmail-Original-Message-ID, the one id
// that groups them, and one row stands for them all under a key made from it.
// Here: reading a sent email's headers and tags whichever shape Resend gives
// them in, whether a copy is Gmail mail to file and who it went to, grouping
// the daily list's rows into their emails, ranking the projects a recipient
// is on, and taking a booking's sessions among them as one (which mail to
// julian@, src/lib/email/direct.ts, does too). No store, no settings, so the
// specs share it.

import { bookingPair, currentSession, sessionOrder } from "../bookings";
import type { StudioMatch } from "./email-helpers";
import {
  addressOf,
  answersAlert,
  cleanMessageId,
  findThreadAddress,
  htmlText,
  mailHash,
  messageIds,
  SITE_SEND_TAG,
  stripQuoted,
  subjectKey,
  TEXT_MAX,
  withoutSignInTokens,
} from "./inbound";
import { isStudioAddress, rankOwned } from "../project-people";

// The header that names a Gmail email's own Message-ID on each of its copies.
export const GMAIL_ID_HEADER = "x-gmail-original-message-id";

// The detail on the row kept for an automatic email from Julian's Gmail
// (an out-of-office reply, say): it takes no copies and never counts.
export const GMAIL_AUTOMATIC_DETAIL = "An automatic reply from your Gmail, so it doesn't count as you writing.";

// The most ids of a reply's References that are looked up, as mail to
// julian@ keeps them.
const MAX_REPLY_IDS = 20;

// The most of a sent email's text a row keeps, as mail to julian@ keeps.
const BODY_TEXT_MAX = 20_000;

// A sent email's headers as one record, names in lower case: the webhook's
// array of { name, value } and the get's object read alike, the first of a
// name winning. Anything that isn't a string name with a string value is
// ignored. isAutomated (inbound.ts) reads the record as it is.
export function sentHeaders(headers: unknown): Record<string, string> {
  const record: Record<string, string> = {};
  const add = (name: unknown, value: unknown) => {
    if (typeof name !== "string" || typeof value !== "string") return;
    const key = name.trim().toLowerCase();
    if (key && !(key in record)) record[key] = value;
  };
  if (Array.isArray(headers)) {
    for (const h of headers) {
      if (h && typeof h === "object") add((h as { name?: unknown }).name, (h as { value?: unknown }).value);
    }
  } else if (headers && typeof headers === "object") {
    for (const [name, value] of Object.entries(headers)) add(name, value);
  }
  return record;
}

// The Gmail email's own Message-ID a copy carries, bare, or undefined.
export function gmailIdOf(headers: Record<string, string>): string | undefined {
  return cleanMessageId(headers[GMAIL_ID_HEADER]);
}

// The idempotency key of the row that stands for a Gmail email: its gmail
// row, or the row a reply+ or log+ path filed it as.
export function gmailKey(gmailId: string): string | undefined {
  const hash = mailHash(gmailId);
  return hash ? `gmail-${hash}` : undefined;
}

// The ids a reply names, in the order they're tried: In-Reply-To, then
// References newest first, each once, at most MAX_REPLY_IDS.
export function replyIds(headers: Record<string, string>): string[] {
  const ids = [...messageIds(headers["in-reply-to"]), ...messageIds(headers.references).reverse()];
  return [...new Set(ids)].slice(0, MAX_REPLY_IDS);
}

// The text a gmail row keeps of a sent email: its text, else its HTML read
// as text (htmlText), without the quoted history below it (stripQuoted; the
// whole text when that leaves nothing) and with every sign-in link's token
// removed, at most 20,000 characters. `alertsAddress` lets a quoted alert's
// header be cut too.
export function sentBodyText(
  text: string | null | undefined,
  html: string | null | undefined,
  alertsAddress?: string,
): string {
  const full = (text?.trim() ? text : html ? htmlText(html) : "").slice(0, TEXT_MAX);
  return withoutSignInTokens(stripQuoted(full, alertsAddress) || full).slice(0, BODY_TEXT_MAX);
}

// Whether a sent email carries a sent_by tag of any value (the site's
// `site`, the email check's `check`): the webhook's record ({ sent_by:
// "site" }) and the get's array ([{ name, value }]) alike.
export function hasSendTag(tags: unknown): boolean {
  const name = SITE_SEND_TAG.name;
  if (Array.isArray(tags)) {
    return tags.some((t) => !!t && typeof t === "object" && (t as { name?: unknown }).name === name);
  }
  return !!tags && typeof tags === "object" && Object.prototype.hasOwnProperty.call(tags, name);
}

// A sent email as Resend gives it: the webhook's data or the get's answer.
export type SentEmail = {
  from?: string | null;
  to?: readonly string[] | string | null;
  headers?: unknown;
  tags?: unknown;
};

// What a copy is read against: Julian's addresses (ownerAddresses plus the
// site's sender's address, never the alerts address), the studio's own
// (studioMatch) and the inbound domain the thread addresses live on.
export type GmailContext = { owners: readonly string[]; studio: StudioMatch; inboundDomain?: string };

// A copy of Julian's Gmail mail: its Gmail email's id, its recipient (bare;
// null when it went to Julian's own address or the studio's, a thread
// address included), and the thread address it went to, when it did.
export type GmailCopy = {
  gmailId: string;
  address: string | null;
  thread: { mode: "reply" | "log"; token: string } | null;
};

// Why a sent email isn't Gmail mail to file: not from one of Julian's
// addresses, tagged as a site send (or the email check's), or with no
// Gmail id in its headers (an API send from before the tag).
export type NotGmail = "not-owner" | "site-tag" | "no-gmail-id";

// Whether a sent email is a copy of Julian's mail from Gmail, and if so its
// Gmail id, recipient and thread address. `to` is read as a list, though each
// copy names one address: the thread address is the first among them, and
// the recipient the first that isn't Julian's or the studio's.
export function gmailCopy(email: SentEmail, ctx: GmailContext): GmailCopy | NotGmail {
  const owners = new Set(ctx.owners.map(addressOf));
  const from = addressOf(email.from ?? "");
  if (!from.includes("@") || !owners.has(from)) return "not-owner";
  if (hasSendTag(email.tags)) return "site-tag";
  const gmailId = gmailIdOf(sentHeaders(email.headers));
  if (!gmailId) return "no-gmail-id";
  const to = (typeof email.to === "string" ? [email.to] : (email.to ?? []))
    .filter((a): a is string => typeof a === "string")
    .map(addressOf)
    .filter((a) => a.includes("@"));
  const thread = findThreadAddress(to, ctx.inboundDomain);
  const inbound = ctx.inboundDomain?.trim().toLowerCase();
  const address =
    to.find((a) => !owners.has(a) && !isStudioAddress(a, ctx.studio) && !(inbound && a.split("@").pop() === inbound)) ??
    null;
  return { gmailId, address, thread };
}

// A row of Resend's email list, as groupCopies reads it.
type ListedCopy = { from?: string | null; subject?: string | null; created_at: string };

// How far apart two copies of one Gmail email can be made.
const COPY_WINDOW_MS = 2 * 60_000;

// The daily list's rows as Gmail emails: rows with the same From address and
// subject made within two minutes of their group's first are one email's
// copies. Groups and the rows in each keep the list's order, so a group's
// first is the first of its rows the list gave.
export function groupCopies<T extends ListedCopy>(rows: readonly T[]): T[][] {
  const groups: { key: string; at: number; rows: T[] }[] = [];
  for (const row of rows) {
    const key = `${addressOf(row.from ?? "")}\n${(row.subject ?? "").trim()}`;
    const at = Date.parse(row.created_at);
    const group = groups.find(
      (g) => g.key === key && !Number.isNaN(at) && !Number.isNaN(g.at) && Math.abs(at - g.at) <= COPY_WINDOW_MS,
    );
    if (group) group.rows.push(row);
    else groups.push({ key, at, rows: [row] });
  }
  return groups.map((g) => g.rows);
}

// The statuses a recipient's project is closed at: archived, declined or
// complete, as the open-project lookups leave out (openProjectFor).
const CLOSED = ["archived", "declined", "complete"];
const isClosed = (status?: string | null) => !!status && CLOSED.includes(status);

type OwnedRow = { matchedBy: "client" | "partner"; status?: string | null };

// The projects a recipient's copy can file on as one of the couple: their
// own open projects, the ones they're the partner on, their own lost leads,
// then the partner's (rankOwned), closed ones left out. Each group keeps the
// order it came in (newest first, as ownedThreadProjects reads them).
export function rankForFiling<T extends OwnedRow>(rows: readonly T[]): T[] {
  return rankOwned(rows.filter((r) => !isClosed(r.status)));
}

// A past client's projects, for when nothing else matched: only the closed
// ones, their own before the ones they're the partner on, newest first
// within each. The first is where the copy files.
export function closedForFiling<T extends OwnedRow>(rows: readonly T[]): T[] {
  const closed = rows.filter((r) => isClosed(r.status));
  return [...closed.filter((r) => r.matchedBy === "client"), ...closed.filter((r) => r.matchedBy === "partner")];
}

// What filing reads of a candidate project to take a booking's sessions as
// one: its `bundle_id` (a booking's id only while the store holds a booking
// row for it), its pair of addresses (bookingPair), and what puts it in
// session order and finds the current session.
export type FilingSession = {
  id: string;
  bundleId?: string;
  email?: string;
  partnerEmail?: string;
  status?: string;
  eventDate?: string;
  createdAt?: string;
};

// The candidates, ranked, with each booking's sessions among them taken as
// one, so mail with no ids files on where the booking stands rather than on
// the session updated last. The sessions whose `bundle_id` is one of
// `bookingIds` (the ids the store holds a booking for) and whose pair is the
// same become the current one of them (currentSession, in session order), at
// the place of the first of them, so the booking keeps its best session's
// rank. Only the candidates given are weighed: on the Cc lists, the current
// one of the sessions whose list holds the sender, never of the whole
// booking. A one-off, a `bundle_id` no booking names, and a session whose
// pair was changed by hand each stay as they are.
export function collapseBookings<T extends FilingSession>(
  candidates: readonly T[],
  bookingIds: ReadonlySet<string>,
): T[] {
  const out: T[] = [];
  const groups = new Map<string, { at: number; sessions: T[] }>();
  for (const candidate of candidates) {
    const { bundleId } = candidate;
    const key =
      bundleId && bookingIds.has(bundleId)
        ? `${bundleId} ${bookingPair(candidate.email, candidate.partnerEmail).join(" ")}`
        : undefined;
    const group = key ? groups.get(key) : undefined;
    if (group) {
      group.sessions.push(candidate);
      continue;
    }
    if (key) groups.set(key, { at: out.length, sessions: [candidate] });
    out.push(candidate);
  }
  for (const { at, sessions } of groups.values()) {
    if (sessions.length > 1) out[at] = currentSession(sessionOrder(sessions)) ?? out[at];
  }
  return out;
}

// The first of the ranked projects whose thread subject (`subjects`, by
// project id, from threadSubject) is the send's, compared by subjectKey so
// "Re:" and "Fwd:" don't matter, or undefined when none is. A send answering
// one of the site's alerts never matches. The caller falls back as its pass
// does: the couple's to the first in rank, the Cc lists' to nobody.
export function pickBySubject<T extends { id: string }>(
  ranked: readonly T[],
  subjects: Readonly<Record<string, string | undefined>>,
  sentSubject: string | null | undefined,
): T | undefined {
  const key = subjectKey(sentSubject);
  if (!key || answersAlert(sentSubject)) return undefined;
  return ranked.find((p) => {
    const subject = subjects[p.id];
    return !!subject && subjectKey(subject) === key;
  });
}
