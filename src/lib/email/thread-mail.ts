// One conversation per project, in the client's mailbox and in Julian's
// Gmail: which Message-IDs each mailbox holds, the In-Reply-To and References
// a thread email carries, the subject the conversation goes under, the send
// that still waits for its Message-ID, and how an alert that carries
// someone's message names them. Pure: the rows and people come from
// listThreadRows (src/lib/messages.ts), read once per send or alert.
//
// What travels in headers: mail to the client names the client's ids and
// Julian's (his Bcc copies, his own originals behind relays and filings, the
// site's alerts about the client's messages), never another sender's.

import type { ClientMessage } from "../messages";
import { fromClient, visibleToClient, WENT_OUT } from "../message-visibility";
import { firstName } from "../project-name";
import { addressOf, answersAlert, bracketIds, cleanMessageId, stripSubjectPrefixes, SUBJECT_PREFIX } from "./inbound";

// A thread message as the light read returns it.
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
> & { createdAt?: string };

// The people on a project, as its record has them: the client (the record's
// email and client name) and the second photographers (its collaborators).
export type ThreadPerson = { email: string; name?: string };
export type ThreadPeople = { client: ThreadPerson; photographers: ThreadPerson[] };

// Who the email being built goes to: the client; Julian, in an alert that
// joins the client conversation (a client's reply, held or not, or a portal
// post), with the id of the message it carries; or Julian, in a second
// photographer's own conversation with him.
export type ThreadReader =
  | { to: "client" }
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

type IdEntry = { id: string; at: number; sure: boolean };

// The id a row holds in Julian's Gmail, matched top to bottom, the first
// match winning. `sure` marks the ids his Gmail always holds; his own
// originals (behind a relay, or filed from reply+) may arrive under another
// id when he sends through Resend's SMTP.
//   out compose, went out        → message_id (his Bcc copy)
//   out relay, went out          → owner_message_id (his original)
//   out imported, sent           → message_id (his own email; only a reply
//                                  filed from reply+ stores one)
//   in reply or portal from the client, received or held
//                                → owner_message_id (the site's alert)
//   in direct from the client, received
//                                → message_id (the Worker forwarded it)
//   anything else (confirmations, inquiries, log+ filings, strangers, second
//   photographers, other senders' mail, held relays and filings, held mail to
//   julian@, dropped or failed rows) → none.
function ownerEntry(r: ThreadRow, people: ThreadPeople): IdEntry | undefined {
  const out = r.direction === "out";
  const went = WENT_OUT.includes(r.status);
  const client = people.client.email;
  let id: string | undefined;
  let sure = true;
  if (out && r.kind === "compose" && went) id = r.messageId;
  else if (out && r.kind === "relay" && went) [id, sure] = [r.ownerMessageId, false];
  else if (out && r.kind === "imported" && r.status === "sent") [id, sure] = [r.messageId, false];
  else if (
    !out &&
    (r.kind === "reply" || r.kind === "portal") &&
    (r.status === "received" || r.status === "unverified") &&
    fromClient(r, client)
  )
    id = r.ownerMessageId;
  else if (!out && r.kind === "direct" && r.status === "received" && fromClient(r, client)) id = r.messageId;
  const clean = cleanMessageId(id);
  return clean ? { id: clean, at: time(r.sentAt), sure } : undefined;
}

// The id a row holds in the client's mailbox: the Message-ID of each message
// they can see, which the site, Julian or they themselves made.
function clientEntry(r: ThreadRow, people: ThreadPeople): IdEntry | undefined {
  if (!visibleToClient(r, people.client.email)) return undefined;
  const clean = cleanMessageId(r.messageId);
  return clean ? { id: clean, at: time(r.sentAt), sure: true } : undefined;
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

const clientEntries = (rows: ThreadRow[], people: ThreadPeople) => entries(rows, (r) => clientEntry(r, people));
const ownerEntries = (rows: ThreadRow[], people: ThreadPeople) => entries(rows, (r) => ownerEntry(r, people));
const photographerEntries = (rows: ThreadRow[], email: string) => entries(rows, (r) => photographerEntry(r, email));

// The Message-IDs a reader's mailbox holds of this thread, oldest first,
// each once: the client's (every message they can see), Julian's (the table
// above), or a second photographer's earlier alerts on this project.
export function threadIds(rows: ThreadRow[], reader: ThreadReader, people: ThreadPeople): string[] {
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

// In-Reply-To and References for an email on the thread.
//   To the client: In-Reply-To is the newest id the client holds. References
//   are the client's first id, Julian's first id, the newest other ids of
//   either list (oldest first), then the In-Reply-To id last, so the client's
//   mailbox and Julian's Bcc copy each find a match and the last entry is a
//   parent the client has.
//   An alert in the client conversation: In-Reply-To is the newest of
//   Julian's ids that his Gmail always holds, else his newest, else the
//   carried message's own. References are Julian's first id, his newest
//   others, the carried message's id, then the In-Reply-To id last.
//   A second photographer's alert: In-Reply-To is their newest earlier alert,
//   else their message's id. References are their earlier alerts (the newest
//   nine, oldest first), then their message's id. No id of the client
//   conversation.
export function threadReferences(rows: ThreadRow[], reader: ThreadReader, people: ThreadPeople): ThreadRefs {
  if (reader.to === "client") {
    const client = clientEntries(rows, people);
    const owner = ownerEntries(rows, people);
    const inReplyTo = client.at(-1)?.id;
    const others = [...client, ...owner].sort((a, b) => a.at - b.at).map((e) => e.id);
    return { inReplyTo, references: fit([client[0]?.id, owner[0]?.id], others, [inReplyTo]) };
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
// writes for mail to the client.
export const SITE_SENDS: ClientMessage["kind"][] = ["compose", "relay", "confirmation", "update"];

// The row whose Message-ID a send to the client should ask Resend for first:
// the newest message the client can see, when it's a site send that went out
// (compose, relay, confirmation or a legacy update, at sent, delivered or
// delayed) with a Resend id and no Message-ID yet. Undefined otherwise, as
// when the newest is the client's own message.
export function lateIdRow(rows: ThreadRow[], people: ThreadPeople): ThreadRow | undefined {
  const newest = bySent(rows.filter((r) => visibleToClient(r, people.client.email))).at(-1);
  if (!newest || newest.direction !== "out" || !SITE_SENDS.includes(newest.kind)) return undefined;
  if (!WENT_OUT.includes(newest.status) || !newest.resendId || newest.messageId?.trim()) return undefined;
  return newest;
}

// A subject as two are compared: prefixes stripped, spaces collapsed, in
// lower case.
const subjectKey = (subject?: string | null) => stripSubjectPrefixes(subject).replace(/\s+/g, " ").toLowerCase();

const CLIENT_WRITING: ClientMessage["kind"][] = ["reply", "direct", "portal"];
const SITE_WRITING: ClientMessage["kind"][] = ["compose", "relay", "portal"];

// The subject the current conversation goes under, without prefixes, or
// undefined when there's none yet. It walks, in the order the rows were made,
// the messages the client can see that are either their own writing that was
// received (a reply, mail to julian@ or a portal post) or Julian's writing
// that went out (Compose, a relay, a portal post). Blank subjects, answers to
// the site's alerts (answersAlert) and replies to a confirmation (the subject
// a confirmation went out under, when it had its own) are skipped. The first
// left sets the subject; after that only a Compose send under a different
// subject moves it, so a "New subject" email starts a new conversation and
// nothing the client, a relay or a filing does changes it.
export function threadSubject(rows: ThreadRow[], people: ThreadPeople): string | undefined {
  const email = people.client.email;
  const confirmations = new Set(
    rows
      .filter((r) => r.direction === "out" && r.kind === "confirmation" && r.subject && !SUBJECT_PREFIX.test(r.subject))
      .map((r) => subjectKey(r.subject)),
  );
  let current: string | undefined;
  for (const r of byCreated(rows)) {
    if (!visibleToClient(r, email)) continue;
    const theirs = r.status === "received" && CLIENT_WRITING.includes(r.kind) && fromClient(r, email);
    const his = r.direction === "out" && SITE_WRITING.includes(r.kind) && WENT_OUT.includes(r.status);
    if (!theirs && !his) continue;
    const subject = stripSubjectPrefixes(r.subject).replace(/\s+/g, " ");
    const key = subjectKey(subject);
    if (!subject || answersAlert(subject) || confirmations.has(key)) continue;
    if (current === undefined) current = subject;
    else if (his && r.kind === "compose" && key !== subjectKey(current)) current = subject;
  }
  return current;
}

// The name an alert's From carries for someone on the project, taken from
// the record, never from the email: the client's name, else their address
// before "@"; a second photographer's stored name, else their stored address.
export function alertSenderName(person: ThreadPerson, role: "client" | "photographer"): string {
  const name = person.name?.trim();
  if (name) return name;
  return role === "client" ? addressOf(person.email).split("@")[0] : addressOf(person.email);
}

// How the alerts and notices name the client: their first name, else their
// address before "@". Never blank.
export function clientFirst(client: ThreadPerson): string {
  return firstName(client.name) ?? (addressOf(client.email).split("@")[0] || "the client");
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
