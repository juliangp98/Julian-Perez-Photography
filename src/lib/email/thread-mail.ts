// One conversation per project, in the couple's mailboxes and in Julian's
// Gmail: which Message-IDs each mailbox holds, the In-Reply-To and References
// a thread email carries, the subject the conversation goes under, and how
// an alert that carries someone's message names them. Pure: the rows and
// people come from readThreadRows (src/lib/booking-thread.ts), read once per
// send or alert: the project's own, or every session's on a booking.
//
// Across a booking the rows are every session's and the people a RowPeople
// (src/lib/message-visibility.ts): each row is judged by its own session's
// people (its Cc list, its founding row), while whose mailbox an id is in is
// judged by the asked session's client (the session the email goes from), so
// one person is never named two ways in one thread. With one people object,
// everything reads as a one-off.
//
// What travels in headers: mail to the couple names the ids the couple can
// see (the client's and the partner's own, a Cc person's mail the couple was
// on, what the site and Julian sent them) and Julian's (his Bcc copies, his
// own originals behind relays and filings, his mail from Gmail, the site's
// alerts about the people's messages), never another sender's. In-Reply-To
// is the newest id the client holds. A send with anyone in Cc carries only
// the ids the site or Julian made, so the couple's and a Cc person's own
// Message-IDs never reach a Cc mailbox, except on a first send that has no
// other id.

import type { ClientMessage } from "../messages";
import {
  addressesIn,
  askedPeople,
  fromClient,
  OWNER_ONLY_KINDS,
  peopleAt,
  reachedCouple,
  visibleToClient,
  WENT_OUT,
  wentOutWritten,
  type PeopleFor,
} from "../message-visibility";
import { firstName } from "../project-name";
import { isCouple, personFor, threadRecipients } from "../project-people";
import { listOf } from "../field-format";
import {
  addressOf,
  ALERT_FRAGMENTS,
  answersAlert,
  bracketIds,
  cleanMessageId,
  PARTNER_INVITE_SUBJECT,
  stripSubjectPrefixes,
  SUBJECT_PREFIX,
  subjectKey,
} from "./inbound";

// A thread message as the light read returns it, with the project it's on
// (a session's, on a read across a booking).
export type ThreadRow = Pick<
  ClientMessage,
  | "id"
  | "direction"
  | "kind"
  | "channel"
  | "status"
  | "fromAddr"
  | "toAddr"
  | "ccAddr"
  | "subject"
  | "messageId"
  | "ownerMessageId"
  | "resendId"
  | "idempotencyKey"
  | "singleSender"
  | "sentAt"
> & { createdAt?: string; projectId?: string };

// The people on a project, as its record has them (projectPeople in
// src/lib/project-people.ts): the client (the record's email and client
// name), the partner when an address is saved (with the partner name), the
// Cc list (addresses only) and the second photographers (its
// collaborators). A missing partner or Cc list reads as none.
export type ThreadPerson = { email: string; name?: string };
export type ThreadPeople = {
  client: ThreadPerson;
  partner?: ThreadPerson;
  cc?: string[];
  photographers: ThreadPerson[];
};

// Who the email being built goes to: the couple (`cc` when it also goes to
// anyone in Cc); Julian, in an alert that joins the client conversation (a
// reply from the client, the partner or someone on the Cc list, held or not,
// or a portal post), with the id of the message it carries; or Julian, in a
// second photographer's own conversation with him.
export type ThreadReader =
  | { to: "client"; cc?: boolean }
  | { to: "owner"; senderId?: string | null }
  | { to: "photographer"; email: string; senderId?: string | null };

// In-Reply-To and References, as bare ids (threadHeaders brackets them).
export type ThreadRefs = { inReplyTo?: string; references: string[] };

// The most ids a References header names.
const MAX_REFERENCES = 10;

const time = (value?: string) => {
  const t = value ? Date.parse(value) : NaN;
  return Number.isNaN(t) ? 0 : t;
};
const bySent = (rows: ThreadRow[]) =>
  [...rows].sort((a, b) => time(a.sentAt) - time(b.sentAt) || time(a.createdAt) - time(b.createdAt));
const byCreated = (rows: ThreadRow[]) =>
  [...rows].sort((a, b) => time(a.createdAt ?? a.sentAt) - time(b.createdAt ?? b.sentAt));
const unique = (ids: string[]) => [...new Set(ids)];

// An id a mailbox holds. `sure` marks the ids Julian's Gmail always holds;
// `held` the ids the client's own mailbox holds (heldByClient); `theirs` the
// ids the couple or a Cc person made, which a send with a Cc leaves out.
type IdEntry = { id: string; at: number; sure: boolean; held?: boolean; theirs?: boolean };

// Whether the client's own mailbox holds a row's email: it came from the
// client's address, or its To or Cc names it. The partner's reply to reply+
// alone, a confirmation sent to the partner, and a relay that reached only
// the partner and the Cc list are the couple's, but not in the client's
// mailbox. `people` are the sending session's (askedPeople): on a booking
// whose roles differ by session, the client is the one the email goes to.
function heldByClient(r: ThreadRow, people: ThreadPeople): boolean {
  const client = addressOf(people.client.email);
  if (!client.includes("@")) return false;
  if (r.fromAddr && addressOf(r.fromAddr) === client) return true;
  return [...addressesIn(r.toAddr), ...addressesIn(r.ccAddr)].includes(client);
}

// The id a row holds in Julian's Gmail, matched top to bottom, the first
// match winning. `sure` marks the ids his Gmail always holds; his own
// originals (behind a relay, or filed from reply+) may arrive under another
// id when he sends through Resend's SMTP. His Sent copy of mail from Gmail
// keeps Gmail's own id (X-Gmail-Original-Message-ID), which a gmail row and
// a filing that read it keep as owner_message_id, so that one is sure.
//   out compose, went out        → message_id (his Bcc copy)
//   out relay, went out          → owner_message_id (his original)
//   out gmail, went out          → owner_message_id (his Sent copy)
//   out imported, sent           → owner_message_id when it holds Gmail's id
//                                  (sure), else message_id (his own email;
//                                  only a reply filed from reply+ stores one)
//   in reply or portal from the client, the partner or someone on the Cc
//   list, received or held       → owner_message_id (the site's alert)
//   in direct from the client or the partner, received, or from someone on
//   the Cc list with the client or the partner in its To or Cc
//                                → message_id (the Worker forwarded it)
//   anything else (confirmations, inquiries, log+ filings, strangers, second
//   photographers, other senders' mail, held relays and filings, held mail to
//   julian@, dropped or failed rows) → none.
// Who sent a row is read against its own session's people.
function ownerEntry(r: ThreadRow, peopleFor: PeopleFor<ThreadPeople>): IdEntry | undefined {
  const people = peopleAt(peopleFor, r);
  const out = r.direction === "out";
  const went = WENT_OUT.includes(r.status);
  const who = out ? undefined : personFor(r.fromAddr, people);
  const known = who === "client" || who === "partner" || who === "cc";
  let id: string | undefined;
  let sure = true;
  let theirs = false;
  if (out && r.kind === "compose" && went) id = r.messageId;
  else if (out && r.kind === "relay" && went) [id, sure] = [r.ownerMessageId, false];
  else if (out && r.kind === "gmail" && went) id = r.ownerMessageId;
  else if (out && r.kind === "imported" && r.status === "sent" && cleanMessageId(r.ownerMessageId)) id = r.ownerMessageId;
  else if (out && r.kind === "imported" && r.status === "sent") [id, sure] = [r.messageId, false];
  else if (!out && (r.kind === "reply" || r.kind === "portal") && (r.status === "received" || r.status === "unverified") && known)
    id = r.ownerMessageId;
  else if (
    !out &&
    r.kind === "direct" &&
    r.status === "received" &&
    (isCouple(r.fromAddr, people) || (who === "cc" && reachedCouple(r, people)))
  )
    [id, theirs] = [r.messageId, true];
  const clean = cleanMessageId(id);
  return clean ? { id: clean, at: time(r.sentAt), sure, theirs } : undefined;
}

// The id a row holds in the couple's mailboxes: the Message-ID of each
// message they can see, which the site, Julian, they themselves or a Cc
// person writing to them made. A gmail row gives none: only Julian sees it.
// Whether they see it is read against the row's own session's people; whether
// the client's own mailbox holds it, against the sending session's client.
function clientEntry(r: ThreadRow, people: PeopleFor<ThreadPeople>): IdEntry | undefined {
  if (!visibleToClient(r, people)) return undefined;
  const clean = cleanMessageId(r.messageId);
  return clean
    ? {
        id: clean,
        at: time(r.sentAt),
        sure: true,
        held: heldByClient(r, askedPeople(people)),
        theirs: r.direction === "in",
      }
    : undefined;
}

// A second photographer's earlier alerts on this project: the alert id on
// each message of theirs.
function photographerEntry(r: ThreadRow, email: string): IdEntry | undefined {
  if (r.direction !== "in" || !r.fromAddr || addressOf(r.fromAddr) !== addressOf(email)) return undefined;
  const clean = cleanMessageId(r.ownerMessageId);
  return clean ? { id: clean, at: time(r.sentAt), sure: true } : undefined;
}

// A reader's entries, by sent time, each id once (its earliest).
function entries(rows: ThreadRow[], pick: (r: ThreadRow) => IdEntry | undefined): IdEntry[] {
  const seen = new Set<string>();
  return bySent(rows).flatMap((r) => {
    const e = pick(r);
    if (!e || seen.has(e.id)) return [];
    seen.add(e.id);
    return [e];
  });
}

const clientEntries = (rows: ThreadRow[], people: PeopleFor<ThreadPeople>) =>
  entries(rows, (r) => clientEntry(r, people));
const ownerEntries = (rows: ThreadRow[], people: PeopleFor<ThreadPeople>) =>
  entries(rows, (r) => ownerEntry(r, people));
const photographerEntries = (rows: ThreadRow[], email: string) => entries(rows, (r) => photographerEntry(r, email));

// The Message-IDs a reader's mailbox holds of this thread, oldest first,
// each once: the couple's (every message they can see), Julian's (the table
// above), or a second photographer's earlier alerts on this project.
export function threadIds(rows: ThreadRow[], reader: ThreadReader, people: PeopleFor<ThreadPeople>): string[] {
  const list =
    reader.to === "client"
      ? clientEntries(rows, people)
      : reader.to === "owner"
        ? ownerEntries(rows, people)
        : photographerEntries(rows, reader.email);
  return list.map((e) => e.id);
}

// References as `head`, then the newest of `others` that fit, oldest first,
// then `tail`, each id once and at most MAX_REFERENCES. The head and the tail
// are never trimmed, and the tail's last id (In-Reply-To) stays last.
function fit(head: (string | undefined)[], others: string[], tail: (string | undefined)[]): string[] {
  const last: string[] = [];
  for (const id of tail) {
    if (!id) continue;
    const at = last.indexOf(id);
    if (at >= 0) last.splice(at, 1);
    last.push(id);
  }
  const first = unique(head.filter((id): id is string => !!id)).filter((id) => !last.includes(id));
  const middle = unique(others).filter((id) => !first.includes(id) && !last.includes(id));
  const room = Math.max(0, MAX_REFERENCES - first.length - last.length);
  return [...first, ...middle.slice(Math.max(0, middle.length - room)), ...last];
}

// Mail to the couple from the couple's ids and Julian's: In-Reply-To is the
// newest id the client holds, else the newest of the couple's, else (only
// with `ownerFallback`, for a send with a Cc) Julian's newest. References are
// the first of the same, Julian's first id, the newest other ids of either
// list (oldest first), then In-Reply-To last.
function toCouple(client: IdEntry[], owner: IdEntry[], ownerFallback: boolean): ThreadRefs {
  const held = client.filter((e) => e.held);
  const inReplyTo = (held.at(-1) ?? client.at(-1) ?? (ownerFallback ? owner.at(-1) : undefined))?.id;
  const head = (held[0] ?? client[0] ?? (ownerFallback ? owner[0] : undefined))?.id;
  const others = [...client, ...owner].sort((a, b) => a.at - b.at).map((e) => e.id);
  return { inReplyTo, references: fit([head, owner[0]?.id], others, [inReplyTo]) };
}

// In-Reply-To and References for an email on the thread.
//   To the couple: In-Reply-To is the newest id the client holds (an email
//   from the client's address, or one whose To or Cc names it), else the
//   newest id the couple can see. References are the first of those, Julian's
//   first id, the newest other ids of either list (oldest first), then the
//   In-Reply-To id last, so the client's mailbox and Julian's Bcc copy each
//   find a match and the last entry is a parent the client has. With anyone
//   in Cc (`cc`), the ids the couple or a Cc person made (their replies and
//   mail to julian@) are left out of both, and only the site's and Julian's
//   remain; a thread with none of those uses the ids above, so a project
//   that began as mail to julian@ still threads its first send.
//   An alert in the client conversation: In-Reply-To is the newest of
//   Julian's ids that his Gmail always holds, else his newest, else the
//   carried message's own. References are Julian's first id, his newest
//   others, the carried message's id, then the In-Reply-To id last.
//   A second photographer's alert: In-Reply-To is their newest earlier alert,
//   else their message's id. References are their earlier alerts (the newest
//   nine, oldest first), then their message's id. No id of the client
//   conversation.
// Across a booking (a RowPeople) the ids are every session's, the 10-id cap
// shared, and the newest id the client holds is judged by the sending
// session's client. A second photographer's alert reads the rows it's given,
// which its caller keeps to the session's own.
export function threadReferences(
  rows: ThreadRow[],
  reader: ThreadReader,
  people: PeopleFor<ThreadPeople>,
): ThreadRefs {
  if (reader.to === "client") {
    const client = clientEntries(rows, people);
    const owner = ownerEntries(rows, people);
    if (reader.cc) {
      const siteClient = client.filter((e) => !e.theirs);
      const siteOwner = owner.filter((e) => !e.theirs);
      if (siteClient.length || siteOwner.length) return toCouple(siteClient, siteOwner, true);
    }
    return toCouple(client, owner, false);
  }
  const sender = cleanMessageId(reader.senderId);
  if (reader.to === "owner") {
    const owner = ownerEntries(rows, people);
    const inReplyTo = owner.filter((e) => e.sure).at(-1)?.id ?? owner.at(-1)?.id ?? sender;
    const ids = owner.map((e) => e.id);
    return { inReplyTo, references: fit([ids[0]], ids.slice(1), [sender, inReplyTo]) };
  }
  const earlier = photographerEntries(rows, reader.email).map((e) => e.id);
  const inReplyTo = earlier.at(-1) ?? sender;
  const references = unique([...earlier.slice(-(MAX_REFERENCES - 1)), ...(sender ? [sender] : [])]);
  return { inReplyTo, references };
}

// The headers ThreadRefs make, each id in angle brackets. Empty when there
// are none.
export function threadHeaders(refs: ThreadRefs): Record<string, string> {
  const headers: Record<string, string> = {};
  const inReplyTo = bracketIds(refs.inReplyTo ? [refs.inReplyTo] : []);
  const references = bracketIds(refs.references);
  if (inReplyTo) headers["In-Reply-To"] = inReplyTo;
  if (references) headers.References = references;
  return headers;
}

// The site sends a client receives on the thread: the kinds of row sendEmail
// writes for mail to the client. Julian's mail from Gmail isn't one, so it is
// never taken for the site's own mail coming back.
export const SITE_SENDS: ClientMessage["kind"][] = ["compose", "relay", "confirmation", "update"];

const CLIENT_WRITING: ClientMessage["kind"][] = ["reply", "direct", "portal"];
const SITE_WRITING: ClientMessage["kind"][] = ["compose", "relay", "gmail", "portal"];
// The kinds of site send a reply to which never sets the subject: the form
// confirmations and the people notices.
const OWN_SUBJECT_SENDS: ClientMessage["kind"][] = ["confirmation", "update"];
const INVITE_KEY = subjectKey(PARTNER_INVITE_SUBJECT);

// The subject the current conversation goes under, without prefixes, or
// undefined when there's none yet. It walks, in the order the rows were made,
// the messages the couple can see that are either the couple's own writing
// that was received (a reply, mail to julian@ or a portal post, from the
// client or the partner) or Julian's writing that went out (Compose, a relay,
// a portal post), and his mail from Gmail that reached the client or the
// partner (wentOutWritten), which only he sees but they received. Blank
// subjects, answers to the site's alerts (answersAlert), replies to a
// confirmation or a people notice (the subject one went out under, when it
// had its own), and anything under the partner invite's subject (which
// records no row to match by) are skipped. The first left sets the subject;
// after that only a Compose send under a different subject moves it, so a
// "New subject" email starts a new conversation and nothing the couple, a
// relay, a filing or a Gmail send does changes it. Across a booking (a
// RowPeople) it walks every session's rows, each judged by its own session's
// people, so one subject holds for the whole booking and a "New subject" on
// any session moves it for all.
export function threadSubject(rows: ThreadRow[], people: PeopleFor<ThreadPeople>): string | undefined {
  const ownSubjects = new Set(
    rows
      .filter(
        (r) => r.direction === "out" && OWN_SUBJECT_SENDS.includes(r.kind) && r.subject && !SUBJECT_PREFIX.test(r.subject),
      )
      .map((r) => subjectKey(r.subject)),
  );
  let current: string | undefined;
  for (const r of byCreated(rows)) {
    const seen = OWNER_ONLY_KINDS.includes(r.kind) ? wentOutWritten(r, people) : visibleToClient(r, people);
    if (!seen) continue;
    const theirs = r.status === "received" && CLIENT_WRITING.includes(r.kind) && fromClient(r, people);
    const his = r.direction === "out" && SITE_WRITING.includes(r.kind) && WENT_OUT.includes(r.status);
    if (!theirs && !his) continue;
    const subject = stripSubjectPrefixes(r.subject).replace(/\s+/g, " ");
    const key = subjectKey(subject);
    if (!subject || answersAlert(subject) || ownSubjects.has(key) || key.startsWith(`${INVITE_KEY} `)) continue;
    if (current === undefined) current = subject;
    else if (his && r.kind === "compose" && key !== subjectKey(current)) current = subject;
  }
  return current;
}

// The name an alert's From carries for someone on the project, taken from
// the record, never from the email: the client's or the partner's name, else
// their address before "@"; a Cc person's address before "@" (the list holds
// addresses only); a second photographer's stored name, else their stored
// address.
export function alertSenderName(person: ThreadPerson, role: "client" | "partner" | "cc" | "photographer"): string {
  const name = role === "cc" ? "" : person.name?.trim();
  if (name) return name;
  return role === "photographer" ? addressOf(person.email) : addressOf(person.email).split("@")[0];
}

// How the alerts and notices name the client: their first name, else their
// address before "@". Never blank.
export function clientFirst(client: ThreadPerson): string {
  return firstName(client.name) ?? (addressOf(client.email).split("@")[0] || "the client");
}

// How Julian's own views and alerts name the partner: their first name from
// the record, else their address before "@". Never in mail to the client,
// since the partner's name can be written by a form.
export function partnerFirst(partner: ThreadPerson): string {
  return firstName(partner.name) ?? (addressOf(partner.email).split("@")[0] || "the partner");
}

// Who an email reaches, named as the alerts, notices and the Release button
// name them: the client and the partner among `to` by first name, then "the
// Cc list" when `cc` isn't empty ("Avery", "Avery and Sam", "Avery, Sam and
// the Cc list").
export function peopleNames(
  people: Pick<ThreadPeople, "client" | "partner">,
  to: readonly string[],
  cc: readonly string[] = [],
): string {
  const reached = new Set(to.map(addressOf));
  const client = addressOf(people.client.email);
  const partner = people.partner ? addressOf(people.partner.email) : "";
  const names: string[] = [];
  if (client.includes("@") && reached.has(client)) names.push(clientFirst(people.client));
  if (people.partner && partner.includes("@") && partner !== client && reached.has(partner)) {
    names.push(partnerFirst(people.partner));
  }
  if (cc.length) names.push("the Cc list");
  return listOf(names);
}

// The line that tells Julian who an answer on the project's reply address
// reaches: everyone a relay with nobody reached goes to (threadRecipients),
// the couple by first name, then the Cc list, as peopleNames names them,
// else the client ("Reply to this email and it goes to Avery, Sam and the Cc
// list from the studio address, on the thread."). The alerts in the couple's
// conversation and the form alerts on reply+ end with it.
export function answerReachesLine(people: Pick<ThreadPeople, "client" | "partner" | "cc">): string {
  const reaches = threadRecipients(people);
  const everyone = peopleNames(people, reaches.to, reaches.cc) || clientFirst(people.client);
  return `${ALERT_FRAGMENTS.replyGoesTo}${everyone} from the studio address, on the thread.`;
}

// The From name of an alert that carries someone's message: "<name> via the
// site", or "<name> (unverified) via the site" when it was held. The name
// loses control characters, line breaks, '"' and "\", its runs of spaces are
// collapsed, and it is cut to 48 characters before the suffix, so the marker
// is never cut. siteFrom (email-helpers.ts) writes it as a quoted string.
export function alertFromName(name: string, held: boolean): string {
  const clean = name
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
    .replace(/["\\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const capped = Array.from(clean).slice(0, 48).join("").trim() || "Someone";
  return `${capped}${held ? " (unverified)" : ""} via the site`;
}
