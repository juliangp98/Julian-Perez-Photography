// Who sees which message on a project's thread, who it's from, what counts as
// the conversation, and which held messages the owner can act on. The couple
// (the client and the partner) see what passed between them and Julian:
// their own portal posts, inquiries and mail from their own addresses, mail
// from someone on the Cc list that one of them was on, and what Julian sent
// them. Who wrote is read from the row's sender against the project as it is
// now, so a person taken off the project stops counting. Mail Julian files
// from Gmail shows, and counts as him writing, only when it named the client
// or the partner. Mail he sends from Gmail as julian@ (a gmail row) is his
// alone, since its recipients can't be told apart from its Bcc, and counts
// as him writing when it reached the client or the partner. Mail from anyone
// else (a venue, a second photographer, a stranger) stays his alone, and
// only the couple's own writing counts as them writing, though never the
// email to julian@ that started the project, which is the inquiry. Also how
// each row's To and Cc line reads, where a held reply of his can still be
// released, which rows can move to another project, which message a reply
// answers, which rows need the owner, the owner's thread filters, the rows
// the thread summary reads, what a row's body draws (messageBody) and its
// one-line snippet. Pure, so the views, the last-contact rules, the thread
// mail and the specs share it.

import type { ShowKey } from "./admin-tabs";
import {
  addressOf,
  ALERT_FRAGMENTS,
  cleanMessageId,
  htmlText,
  inboundDomain,
  messageIds,
  stripQuoted,
  subjectKey,
} from "./email/inbound";
import type { ThreadPeople } from "./email/thread-mail";
import type { ClientMessage, MessageKind, MessageStatus } from "./messages";
import { firstName } from "./project-name";
import { isCouple, personFor } from "./project-people";
import {
  linkBeside,
  mailTextParts,
  parseRich,
  textNodes,
  textOf,
  type RichBlock,
  type SiteWords,
} from "./rich-text";

// A header's bare address (src/lib/email/inbound.ts), for the thread's views,
// which read the mail modules only through this one.
export { addressOf };

// What the client may see of their own thread: nothing held back for review.
export const CLIENT_VISIBLE: MessageStatus[] = ["sent", "delivered", "delayed", "received"];

// Julian's mail filed on the thread from outside the site, or sent from
// Gmail. Such a row counts as Julian writing only when it named the client or
// the partner in To or Cc (reachedCouple; a gmail row keeps all its
// recipients in To), and a filed one shows to the couple only then. The
// client_last_contact view's last_out_at names the same list.
export const FILED_OUT_KINDS: MessageKind[] = ["imported", "gmail"];

// Rows only Julian ever sees, whoever they reached: his mail from Gmail as
// julian@, whose copies Resend reports one recipient at a time, so a Bcc
// can't be told from a To. Never in the portal or View as client.
export const OWNER_ONLY_KINDS: MessageKind[] = ["gmail"];

// The detail on a message held because its sender isn't on the project. It
// is never confirmed, even after that address joins the project: its From
// fields were never counted.
export const STRANGER_DETAIL = "From an address that isn't on this project, so it's only shown to you.";

// The detail on a repeat inquiry from the site's form that came without the
// project's link or the couple's sign-in, held until the owner confirms it.
export const KEYLESS_INQUIRY_DETAIL = "It came without the project's link, so it's shown to you only.";

// What the detail on a held repeat inquiry becomes when the same text comes
// again with the project's link (`key`) or from the couple signed in
// (`session`), which confirms it.
export const INQUIRY_CONFIRMED = {
  key: "Confirmed by its link.",
  session: "Confirmed by sign-in.",
} as const;

// The people the visibility rules read: the client, the partner and the Cc
// list (projectPeople in src/lib/project-people.ts), and, on a project an
// email to julian@ started, the key its founding row holds (foundingKey).
export type VisibilityPeople = Pick<ThreadPeople, "client" | "partner" | "cc"> & { foundingKey?: string };

type Sender = Pick<ClientMessage, "direction" | "channel" | "kind" | "fromAddr">;
type Recipients = Pick<ClientMessage, "toAddr" | "ccAddr">;

// The addresses in a To or Cc value ("Avery <a@x.com>, b@y.com").
export function addressesIn(value?: string): string[] {
  return (value?.match(/[^\s<>,;"]+@[^\s<>,;"]+/g) ?? []).map((a) => addressOf(a));
}

// Whether an incoming message is the couple's own: a portal post, a repeat
// inquiry or mail whose sender (its fromAddr: a portal post's poster, a
// repeat inquiry's form email) is the client's or the partner's address.
export function fromClient(m: Sender, people: VisibilityPeople): boolean {
  return m.direction === "in" && isCouple(m.fromAddr, people);
}

// Whether a message's To or Cc names the client or the partner.
export function reachedCouple(m: Recipients, people: VisibilityPeople): boolean {
  return [...addressesIn(m.toAddr), ...addressesIn(m.ccAddr)].some((a) => isCouple(a, people));
}

// The client's answers to the people notices (the project's `update` rows),
// so the partner's portal can leave them out: each notice's Message-ID and
// its subject as two are compared (subjectKey). Built once per read.
export type PeopleNotices = { ids: string[]; subjects: string[] };
export function peopleNotices(
  rows: readonly Pick<ClientMessage, "direction" | "kind" | "messageId" | "subject">[],
): PeopleNotices {
  const notices = rows.filter((r) => r.direction === "out" && r.kind === "update");
  return {
    ids: [...new Set(notices.map((r) => cleanMessageId(r.messageId)).filter((id): id is string => !!id))],
    subjects: [...new Set(notices.map((r) => subjectKey(r.subject)).filter(Boolean))],
  };
}

// Who reads the portal when it isn't the client: the partner, with the
// project's people notices.
export type PortalReader = { as: "partner"; notices: PeopleNotices };

// Whether the couple sees a message in the portal. Never an owner-only row
// (OWNER_ONLY_KINDS). Otherwise a status the client may see, and then:
// incoming, the couple's own (fromClient), or mail from someone on the Cc
// list that named the client or the partner; outgoing, Julian's mail filed
// from outside the site (FILED_OUT_KINDS) only when it named the client or
// the partner, and anything else he or the site sent.
// For the partner (`reader`), the client's own answer to a people notice (by
// In-Reply-To, or by its subject as a confirmation's is matched) stays out:
// it's the client's to the studio. An old filed message with no recipient
// recorded stays hidden rather than guessed.
export function visibleToClient(
  m: Sender & Pick<ClientMessage, "status"> & Recipients & Partial<Pick<ClientMessage, "inReplyTo" | "subject">>,
  people: VisibilityPeople,
  reader?: PortalReader,
): boolean {
  if (!CLIENT_VISIBLE.includes(m.status) || OWNER_ONLY_KINDS.includes(m.kind)) return false;
  if (m.direction === "out") return !FILED_OUT_KINDS.includes(m.kind) || reachedCouple(m, people);
  const who = personFor(m.fromAddr, people);
  const shown = who === "client" || who === "partner" || (who === "cc" && reachedCouple(m, people));
  if (!shown || reader?.as !== "partner" || who !== "client") return shown;
  const answersNotice =
    messageIds(m.inReplyTo).some((id) => reader.notices.ids.includes(id)) ||
    (!!subjectKey(m.subject) && reader.notices.subjects.includes(subjectKey(m.subject)));
  return !answersNotice;
}

// Whether a message is mail from the client's or the partner's address that
// couldn't be verified, held until the owner checks it's theirs: a reply, or
// mail to julian@. The Today list's held-reply row, the project's next step
// and the drafter read it. Matches last_held_at in the client_last_contact
// view.
export function heldFromClient(
  m: Pick<ClientMessage, "direction" | "status" | "kind" | "fromAddr">,
  people: VisibilityPeople,
): boolean {
  if (m.direction !== "in" || m.status !== "unverified") return false;
  if (m.kind !== "reply" && m.kind !== "direct") return false;
  return isCouple(m.fromAddr, people);
}

// What Julian writes and the site sends that can count as him writing, and
// the statuses of mail that went.
export const WRITTEN_KINDS: MessageKind[] = ["compose", "relay", "imported", "gmail", "portal"];
export const WENT_OUT: MessageStatus[] = ["sent", "delivered", "delayed"];

// Whether Julian's written mail went out (Compose, a relay, a filing, a
// Gmail send, a portal post), whoever it named. Template detection reads it: a template
// counts as sent once it went.
export function wentOut(m: Pick<ClientMessage, "direction" | "kind" | "status">): boolean {
  return m.direction === "out" && WRITTEN_KINDS.includes(m.kind) && WENT_OUT.includes(m.status);
}

// Whether Julian's written mail went out to the couple: wentOut, and a
// filing from outside the site or a Gmail send only when it named the client
// or the partner. A Gmail send counts although only Julian sees it: they
// received it.
export function wentOutWritten(
  m: Pick<ClientMessage, "direction" | "kind" | "status"> & Recipients,
  people: VisibilityPeople,
): boolean {
  return wentOut(m) && (!FILED_OUT_KINDS.includes(m.kind) || reachedCouple(m, people));
}

// Whether a row is an emailed inquiry's founding row: the email to julian@
// that started the project, filed on its thread under the project's own mail
// key for that email (foundingKey, from the record's source_mail_id). It is
// the inquiry, not the client writing. With no foundingKey (a form inquiry, a
// project from before the key was kept) no row is. A row moved here keeps
// the key of the project it was filed on, so it never is.
export function isFoundingRow(m: Partial<Pick<ClientMessage, "idempotencyKey">>, people: VisibilityPeople): boolean {
  return !!people.foundingKey && m.idempotencyKey === people.foundingKey;
}

// Whether a message is part of the conversation with the couple: their own
// writing that was received (a reply from the client's or the partner's
// address, a portal post, a repeat inquiry; see fromClient), or something
// Julian wrote that went out to them (wentOutWritten), by email or in the
// portal. Leaves out mail from anyone else on the thread (a Cc person
// included), an emailed inquiry's founding row (isFoundingRow), bounces,
// out-of-office replies held back, relays never sent, filings that named
// neither of the couple, and the site's automatic emails. Matches the
// client_last_contact view.
export function isConversation(
  m: Pick<ClientMessage, "direction" | "channel" | "kind" | "status" | "fromAddr"> &
    Recipients &
    Partial<Pick<ClientMessage, "idempotencyKey">>,
  people: VisibilityPeople,
): boolean {
  if (m.direction !== "in") return wentOutWritten(m, people);
  return m.status === "received" && fromClient(m, people) && !isFoundingRow(m, people);
}

// Whether words written back to the couple may read a message: what they can
// see of the thread (visibleToClient), and Julian's mail from Gmail as
// julian@ that reached the client or the partner (an owner-only row that
// went to them, wentOutWritten). They received its words, though the row
// stays his alone on the thread.
function readBackToCouple(m: ClientMessage, people: VisibilityPeople): boolean {
  return visibleToClient(m, people) || (OWNER_ONLY_KINDS.includes(m.kind) && wentOutWritten(m, people));
}

// The conversation with the couple (isConversation) that has words in it,
// oldest first. `clientView` keeps only what words written back to them may
// read (readBackToCouple): what they can see, and his Gmail sends to them.
// The AI prompts (src/lib/ai/project-context.ts) and replyTarget read it.
export function conversation(
  messages: ClientMessage[],
  people: VisibilityPeople,
  { clientView = false }: { clientView?: boolean } = {},
): ClientMessage[] {
  return messages.filter(
    (m) => isConversation(m, people) && m.bodyText?.trim() && (!clientView || readBackToCouple(m, people)),
  );
}

type HeldRow = Pick<ClientMessage, "direction" | "channel" | "kind" | "status" | "fromAddr" | "sentAt"> &
  Recipients &
  Partial<Pick<ClientMessage, "idempotencyKey">>;

// The couple's newest message (rows oldest first) when it's an email from
// the client's or the partner's address that's held (heldFromClient), with
// nothing in the conversation after it: neither the couple writing nor
// Julian's mail that went (isConversation, the rows the client_last_contact
// view's last_in_at and last_out_at count), so the drafter agrees with Today
// and the next step. A Cc person's mail the couple was copied on and a
// people notice don't end the wait. The owner checks it before anything
// answers them: the drafter's plain reply and the thread's Reply wait while
// there is one.
export function heldNewest<R extends HeldRow>(rows: readonly R[], people: VisibilityPeople): R | undefined {
  const newest = rows.filter((r) => fromClient(r, people)).at(-1);
  if (!newest || !heldFromClient(newest, people)) return undefined;
  const seen = rows.filter((r) => isConversation(r, people)).at(-1);
  return !seen || Date.parse(newest.sentAt) > Date.parse(seen.sentAt) ? newest : undefined;
}

// The message a reply answers (messages oldest first): the newest of the
// conversation as the couple reads it (conversation with clientView) when
// it's theirs, the client's or the partner's. So it was received, and is
// never the founding row, held or dropped. None when Julian wrote after it,
// when there's no conversation yet, or while the couple's newest message is
// held (heldNewest), whose Confirm comes first; `whileHeld` answers it
// anyway, for a draft a template or a steer says what to write. The drafter
// (/api/admin/draft-email) and the thread's Reply share it.
export function replyTarget(
  messages: ClientMessage[],
  people: VisibilityPeople,
  { whileHeld = false }: { whileHeld?: boolean } = {},
): ClientMessage | undefined {
  const last = conversation(messages, people, { clientView: true }).at(-1);
  if (last?.direction !== "in") return undefined;
  return whileHeld || !heldNewest(messages, people) ? last : undefined;
}

// How long Resend keeps a received email's files, counted from when it
// arrived.
export const RECEIVED_FILES_DAYS = 30;

// Where a held reply of Julian's can still go, as bare addresses. A row held
// from Gmail records where its relay would go: To the addresses in its To
// that are still the client or the partner, Cc those in its Cc still on the
// Cc list. An address that is nobody's on the project now (taken off, or an
// address changed since) is left out and named in `notTo`; Release never
// guesses whose it was. With none of its To left, nothing goes, whoever is
// still in its Cc. A row with no To recorded (the client had no address when
// it was held) goes to the client. A hold for others from before the people
// rule (its detail promised "Release sends it to <first> only.") goes to the
// client's current address alone. `studio` (studioAddresses) and the thread
// addresses are never named in `notTo`.
export type ReleaseTarget = { to: string[]; cc: string[]; notTo: string[] };
export function releaseTarget(
  m: Recipients & Pick<ClientMessage, "statusDetail">,
  people: VisibilityPeople,
  studio: readonly string[] = [],
): ReleaseTarget {
  const client = addressOf(people.client.email);
  const toClient = client.includes("@") ? [client] : [];
  if (m.statusDetail?.includes(ALERT_FRAGMENTS.releaseSends)) return { to: toClient, cc: [], notTo: [] };
  const recordedTo = [...new Set(addressesIn(m.toAddr))];
  const recordedCc = [...new Set(addressesIn(m.ccAddr))];
  const to = recordedTo.length ? recordedTo.filter((a) => isCouple(a, people)) : toClient;
  const cc = to.length ? recordedCc.filter((a) => !to.includes(a) && personFor(a, people) === "cc") : [];
  const inbound = inboundDomain()?.toLowerCase();
  const own = new Set(studio.map(addressOf));
  const notTo = [...new Set([...recordedTo, ...recordedCc])].filter(
    (a) => personFor(a, people) === undefined && !own.has(a) && !(inbound && a.split("@").pop() === inbound),
  );
  return { to, cc, notTo };
}

// Whether the owner can release a held reply of his (the Release button and
// the release route share it): his reply from Gmail, held (out, `unverified`,
// kind relay), on the given project when one is named, with someone it was
// held for still on the project (releaseTarget), and, when it carries files,
// received within the days Resend keeps them.
export function canRelease(
  m: Pick<ClientMessage, "direction" | "status" | "kind" | "projectId" | "attachments" | "sentAt" | "statusDetail"> &
    Recipients,
  now: Date | number,
  people: VisibilityPeople,
  projectId?: string,
): boolean {
  if (m.direction !== "out" || m.status !== "unverified" || m.kind !== "relay") return false;
  if (projectId !== undefined && m.projectId !== projectId) return false;
  if (!releaseTarget(m, people).to.length) return false;
  if (!m.attachments?.length) return true;
  return new Date(now).getTime() - Date.parse(m.sentAt) <= RECEIVED_FILES_DAYS * 86_400_000;
}

// The held kinds the owner can confirm: a reply, mail to julian@, and a
// repeat inquiry from the site's form that came without the project's link
// (KEYLESS_INQUIRY_DETAIL). The confirm button's place on a row, canConfirm
// and the confirm's guarded update read it.
export const CONFIRMABLE_KINDS: MessageKind[] = ["reply", "direct", "inquiry"];

// Whether the owner can confirm a held message is really from who it names
// ("It's from …"; the button and the confirm route share it): incoming mail
// held as `unverified` of a confirmable kind (CONFIRMABLE_KINDS), from the
// client's, the partner's, a second photographer's or a Cc address. A reply
// counts only when its From line named one sender when it arrived (its
// stored `singleSender`); the Worker never files mail to julian@ whose line
// names more than one, and a repeat inquiry's sender is the form's one
// email. A row held as a stranger's (STRANGER_DETAIL) is never confirmed,
// whatever its `singleSender` says, since a stranger's From fields were never
// counted; so mail from before an address joined the project stays held. The
// stored From is never re-checked.
export function canConfirm(
  m: Pick<ClientMessage, "direction" | "status" | "kind" | "fromAddr" | "singleSender" | "statusDetail">,
  people: ThreadPeople,
): boolean {
  if (m.direction !== "in" || m.status !== "unverified") return false;
  if (!CONFIRMABLE_KINDS.includes(m.kind)) return false;
  if (m.statusDetail?.includes(STRANGER_DETAIL)) return false;
  if (m.kind === "reply" && m.singleSender !== true) return false;
  return personFor(m.fromAddr, people) !== undefined;
}

// A second photographer as the owner's thread names them: the display name
// their mail gave, else the address ("Sam Second <second@x.com>" → "Sam
// Second"), and "Someone else" for a row with no sender. Anyone with no role
// on the project reads by bare address instead (MessageThread).
export function senderLabel(fromAddr?: string): string {
  if (!fromAddr) return "Someone else";
  const name = fromAddr.replace(/<[^>]*>/, "").replace(/"/g, "").trim();
  return name || addressOf(fromAddr);
}

// Who reads a row's To and Cc line: the owner, or one of the couple by the
// address they signed in with.
export type LabelViewer = "owner" | { email: string };

// The most names a To or Cc list shows before "and N more".
const MAX_LABELS = 5;

// A row's "To: … · Cc: …" line, in the owner's view and the couple's:
// thread addresses (the inbound domain) left out; the studio's own addresses
// (`studio`, studioAddresses) read "You" for the owner and "Julian" for the
// couple; the viewer's own address reads "You"; the client and the partner
// read by first name from the record, else their address; anyone else by
// their bare address, never a header's display name. Past five names a list
// ends "and N more". `toTitle` names the first list (recipientTitle: "Sent
// to" on a gmail row, whose recipients are all in To). Undefined when nothing
// is left (a portal post, an old row with no recipients recorded).
export function recipientLabels(
  toAddr: string | undefined,
  ccAddr: string | undefined,
  people: VisibilityPeople,
  viewer: LabelViewer,
  studio: readonly string[],
  toTitle: string = "To",
): string | undefined {
  const inbound = inboundDomain()?.toLowerCase();
  const own = new Set(studio.map(addressOf));
  const me = viewer === "owner" ? "" : addressOf(viewer.email);
  const client = addressOf(people.client.email);
  const partner = people.partner ? addressOf(people.partner.email) : "";
  const label = (a: string): string => {
    if (own.has(a)) return viewer === "owner" ? "You" : "Julian";
    if (me && a === me) return "You";
    if (client.includes("@") && a === client) return firstName(people.client.name) ?? a;
    if (people.partner && partner.includes("@") && a === partner) return firstName(people.partner.name) ?? a;
    return a;
  };
  const list = (title: string, value: string | undefined): string | undefined => {
    const addresses = [...new Set(addressesIn(value))].filter((a) => !(inbound && a.split("@").pop() === inbound));
    const labels: string[] = [];
    let studioNamed = false;
    for (const a of addresses) {
      // Two of the studio's addresses are one "You" or "Julian".
      if (own.has(a)) {
        if (studioNamed) continue;
        studioNamed = true;
      }
      labels.push(label(a));
    }
    if (!labels.length) return undefined;
    const shown = labels.slice(0, MAX_LABELS).join(", ");
    const more = labels.length - MAX_LABELS;
    return `${title}: ${more > 0 ? `${shown} and ${more} more` : shown}`;
  };
  const line = [list(toTitle, toAddr), list("Cc", ccAddr)].filter(Boolean).join(" · ");
  return line || undefined;
}

// The title of a row's first recipient list: "Sent to" for Julian's mail
// from Gmail, whose To, Cc and Bcc can't be told apart, else "To".
export function recipientTitle(kind: MessageKind): string {
  return kind === "gmail" ? "Sent to" : "To";
}

// ── Moving a message to another project ──

// Mail that moves to any project: mail in (a reply, mail to julian@) and
// Julian's own mail filed or sent from Gmail.
export const MOVABLE_MAIL_KINDS: MessageKind[] = ["reply", "direct", "imported", "gmail"];
// Writing that moves only between its writer's projects: a portal post or a
// repeat inquiry, in. Julian's own portal posts never move.
export const MOVABLE_POST_KINDS: MessageKind[] = ["portal", "inquiry"];

type Movable = Pick<ClientMessage, "direction" | "kind">;

// Whether a row can move off its project at all: MOVABLE_MAIL_KINDS, or
// MOVABLE_POST_KINDS coming in. The site's sends (Compose, relays,
// confirmations, people notices) and Julian's portal posts went from their
// project, under its reply address, and stay. Its status never matters.
export function canMove(m: Movable): boolean {
  return MOVABLE_MAIL_KINDS.includes(m.kind) || (MOVABLE_POST_KINDS.includes(m.kind) && m.direction === "in");
}

// A project a row could move to, as the Move list reads it: its client's and
// partner's addresses.
export type MoveTargetPeople = { email?: string | null; partnerEmail?: string | null };

// Whether a row can move to this project: it can move (canMove), and a
// portal post or a repeat inquiry only to a project whose client or partner
// is its writer (its fromAddr), so it still shows there and counts as the
// couple writing. The move route's refusal and each row's Move list share it.
export function movesTo(m: Movable & Pick<ClientMessage, "fromAddr">, target: MoveTargetPeople): boolean {
  if (!canMove(m)) return false;
  if (!MOVABLE_POST_KINDS.includes(m.kind)) return true;
  const people = {
    client: { email: target.email ?? "" },
    partner: target.partnerEmail ? { email: target.partnerEmail } : undefined,
  };
  return isCouple(m.fromAddr, people);
}

// Whether a row can start a new project ("New project from this message"):
// mail someone sent here (a reply, mail to julian@), not dropped.
export function canStartProject(m: Movable & Pick<ClientMessage, "status">): boolean {
  return m.direction === "in" && (m.kind === "reply" || m.kind === "direct") && m.status !== "dropped";
}

// What a moved row is called in the notes, the confirm and the success
// line: a portal post, a repeat inquiry, or any other mail.
export function moveNoun(kind: MessageKind): "Email" | "Portal message" | "Inquiry" {
  return kind === "portal" ? "Portal message" : kind === "inquiry" ? "Inquiry" : "Email";
}

// ── The owner's thread ──

// The statuses of a send that went wrong or is late: bounced, marked as spam
// (complained), not sent (failed) and delayed.
const TROUBLE: MessageStatus[] = ["bounced", "complained", "failed", "delayed"];

// Whether a row needs the owner (the Needs attention filter, and the status
// drawn as a Badge): a held row with an action waiting (canConfirm or
// canRelease); a held reply of Julian's that can no longer be released (its
// files are past RECEIVED_FILES_DAYS, or nobody it was held for is left),
// which never went, so he writes it again in Compose; and a send that
// bounced, was marked as spam, wasn't sent or is delayed. Other held rows (a
// stranger's, mail filed from Gmail) wait for nothing.
export function needsAttention(m: ClientMessage, people: ThreadPeople, now: number, projectId: string): boolean {
  if (TROUBLE.includes(m.status)) return true;
  if (m.status !== "unverified") return false;
  if (canConfirm(m, people) || canRelease(m, now, people, projectId)) return true;
  return m.direction === "out" && m.kind === "relay" && m.projectId === projectId;
}

// What a held reply of Julian's reads once Release has sent it on: its held
// copy is kept, dropped, with this note, beside the relay that went.
export const RELEASED_DETAIL = "Sent after review.";

// Whether a row is the held copy of a reply of Julian's that Release sent.
function releasedReply(m: Pick<ClientMessage, "direction" | "kind" | "status" | "statusDetail">): boolean {
  return m.direction === "out" && m.kind === "relay" && m.status === "dropped" && m.statusDetail === RELEASED_DETAIL;
}

// The site's own mail that nobody wrote: confirmations and people notices.
const AUTOMATIC_KINDS: MessageKind[] = ["confirmation", "update"];

// Whether a row shows under a filter. The filters overlap, so a row can
// count under two (a held reply of the client's is theirs and needs
// attention):
//   - client: the couple's own (fromClient), not dropped;
//   - julian: his written mail out (WRITTEN_KINDS), not dropped unless
//     Release sent it (RELEASED_DETAIL);
//   - others: mail in from anyone else (the Cc list, vendors, second
//     photographers, strangers), not dropped;
//   - automatic: confirmations, people notices, and rows that weren't
//     forwarded (dropped: the site's own mail and auto-replies, the couple's
//     included), other than a reply Release sent;
//   - attention: needsAttention.
export function inShow(m: ClientMessage, key: ShowKey, people: ThreadPeople, now: number, projectId: string): boolean {
  switch (key) {
    case "client":
      return fromClient(m, people) && m.status !== "dropped";
    case "julian":
      return m.direction === "out" && WRITTEN_KINDS.includes(m.kind) && (m.status !== "dropped" || releasedReply(m));
    case "others":
      return m.direction === "in" && !fromClient(m, people) && m.status !== "dropped";
    case "automatic":
      return AUTOMATIC_KINDS.includes(m.kind) || (m.status === "dropped" && !releasedReply(m));
    case "attention":
      return needsAttention(m, people, now, projectId);
  }
}

// Whether the thread summary reads a row: mail in that was received, from
// anyone (the couple, the Cc list, a vendor, a second photographer), and
// Julian's written mail that went out (wentOut), his Gmail sends included.
// Never the founding row, which is the inquiry. Held, dropped, bounced,
// complained and not-sent rows stay out, as do the site's confirmations and
// people notices, whose news the thread's events carry.
export function summaryRow(
  m: Pick<ClientMessage, "direction" | "kind" | "status"> & Partial<Pick<ClientMessage, "idempotencyKey">>,
  people: VisibilityPeople,
): boolean {
  if (isFoundingRow(m, people)) return false;
  return (m.direction === "in" && m.status === "received") || wentOut(m);
}

// The most characters a row's closed snippet shows.
export const SNIPPET_CHARS = 140;

// A message body as one line for its closed row: the quoted history mail
// apps append taken out (stripQuoted, and any other ">" line), a link
// written "words <address>" read as its words, any other address as its
// host (an email link as its address), the spacing folded, and the whole
// cut to `max` characters, an ellipsis included. Gmail's "words <address>"
// is read as the old rows draw it (mailTextParts in src/lib/rich-text.ts).
export function snippetOf(text: string | null | undefined, max: number = SNIPPET_CHARS): string {
  const raw = (text ?? "").replace(/\r\n/g, "\n");
  const lines = (stripQuoted(raw) || raw).split("\n").filter((line) => !/^\s*>/.test(line));
  let flat = "";
  for (const part of mailTextParts(lines.join(" "))) {
    if (!part.href) flat += part.text;
    else if (part.named) flat = flat.trimEnd();
    else flat += linkBeside(part.href) || part.href;
  }
  flat = flat.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

// The kinds whose HTML the site's own editor wrote (Compose, the portal's
// box), as against mail written in a mail client.
const WRITTEN_ON_SITE: readonly MessageKind[] = ["compose", "portal"];

// What was written as HTML, as a tree a row may be drawn from: only when it
// has words and stripQuoted would cut nothing from its text, so quoted
// history the row's text lost when it was kept (an Apple Mail "On … wrote:"
// line, an Outlook "From:" and "Sent:" header) never shows. Mail from a mail
// client is read a second time with its quotes marked ">" as its text was
// (htmlText), so a quote under no header that the text lost stays out too.
// Undefined otherwise, and the row's text is used. The release of a held
// reply reads its links by the same rule (src/lib/email/relay.ts).
export function quoteFreeHtml(html: string | null | undefined, fromMailClient = true): RichBlock[] | undefined {
  if (!html) return undefined;
  const nodes = parseRich(html);
  const text = textOf(nodes);
  if (!text.trim() || stripQuoted(text) !== text.trim()) return undefined;
  if (fromMailClient) {
    const quoted = htmlText(html);
    if (stripQuoted(quoted) !== quoted.trim()) return undefined;
  }
  return nodes;
}

// What a row's opened part draws and its closed line reads: what was
// written as HTML (quoteFreeHtml), its snippet from the words its links
// show; else its text by the named-link rules (textNodes: a site link by
// `words`, any other address by its host, Gmail's "words <address>" as its
// words with the host after them), its snippet as snippetOf reads text. The
// owner's thread and the couple's draw a row alike.
export function messageBody(
  m: Pick<ClientMessage, "kind" | "bodyText" | "bodyHtml">,
  words?: SiteWords,
): { nodes: RichBlock[]; snippet: string } {
  const html = quoteFreeHtml(m.bodyHtml, !WRITTEN_ON_SITE.includes(m.kind));
  if (html) return { nodes: html, snippet: snippetOf(textOf(html, "words")) };
  return { nodes: textNodes(m.bodyText, { words }), snippet: snippetOf(m.bodyText) };
}
