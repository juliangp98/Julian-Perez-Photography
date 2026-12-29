// The per-project message thread (client_messages): every email the site sends
// a client, its delivery status, replies that come back through the project's
// reply address, mail to julian@ filed by the Email Worker, Julian's mail from
// Gmail as julian@ (one gmail row for all of an email's copies, which Resend
// makes one per recipient), and messages posted in the portal. Also moving a
// filed message to another project, the light rows a thread email is built from
// (listThreadRowsOf: the rows' ids, subjects, senders and recipients, which
// readThreadRows in src/lib/booking-thread.ts puts with the people), the ids that tie a message to Julian's Gmail (the alert about it, or his
// original behind a relay), the lookups that keep a send or a filing to once
// (by its idempotency key, or by the Message-ID of a send the site made), the
// projects mail from an address belongs to, and what a delivery event changes
// on a send: a send with one recipient takes the event's status, and one with
// several goes through note_delivery, so a failure for one recipient never
// hides that it reached the others. Server-only, service-role.
//
// Every thread read here is of projects by id. A booking's sessions have one
// conversation, read together by src/lib/booking-thread.ts, which asks
// src/lib/bookings-store.ts which `bundle_id`s name a booking. That store
// imports this module, so this module imports neither.

import "server-only";
import { randomBytes } from "node:crypto";
import * as Sentry from "@sentry/nextjs";
import {
  db,
  isClientsStoreConfigured,
  isRecordId,
  newestProjectFor,
  openProjectFor,
  PAGE_ROWS,
  ownedProjectsFor,
  type ColumnFlag,
  type Owned,
} from "@/lib/clients";
import type { SentEmail } from "@/lib/next-step";
import {
  addressesIn,
  canConfirm,
  CLIENT_VISIBLE,
  CONFIRMABLE_KINDS,
  isConversation,
  MOVABLE_MAIL_KINDS,
  MOVABLE_POST_KINDS,
  peopleNotices,
  visibleToClient,
  WENT_OUT,
  wentOut,
  type PeopleNotices,
  type VisibilityPeople,
} from "@/lib/message-visibility";
import { missingColumn, missingFunction } from "@/lib/missing-column";
import { pgTextArray, projectPeople, type ProjectPeople } from "@/lib/project-people";
import { cleanMessageId, plainAddress } from "@/lib/email/inbound";
import { SITE_SENDS, type ThreadRow } from "@/lib/email/thread-mail";
import { measureSent, unmeasuredWords } from "@/lib/ai/measure-sent";
import type { VoiceRow } from "@/lib/ai/voice-samples";

const TABLE = "client_messages";

export type MessageDirection = "in" | "out";
export type MessageKind =
  | "compose"
  | "update"
  | "confirmation"
  | "relay"
  | "reply"
  | "portal"
  | "imported"
  // A repeat inquiry from the site's form, on a project that already existed.
  | "inquiry"
  // Mail to julian@, filed by the Email Worker (src/lib/email/direct.ts).
  | "direct"
  // Julian's mail from Gmail as julian@, which Resend sends one copy per
  // recipient; only he sees it (src/lib/email/gmail-filing.ts).
  | "gmail";
export type MessageStatus =
  | "sent"
  | "delivered"
  | "delayed"
  | "bounced"
  | "complained"
  | "failed"
  | "received"
  | "unverified"
  | "dropped";

export type MessageAttachment = { id?: string; filename: string; contentType?: string; size?: number };

export type ClientMessage = {
  id: string;
  projectId: string;
  direction: MessageDirection;
  channel: "email" | "portal";
  kind: MessageKind;
  fromAddr?: string;
  toAddr?: string;
  subject?: string;
  bodyText?: string;
  resendId?: string;
  messageId?: string;
  inReplyTo?: string;
  status: MessageStatus;
  statusDetail?: string;
  attachments: MessageAttachment[];
  sentAt: string;
  // The pipeline template it was sent from, when there was one.
  template?: string;
  // Whether Julian's email started as an AI draft.
  aiDrafted?: boolean;
  // Who else the email named, beside To.
  ccAddr?: string;
  // The email that stands for this message in Julian's Gmail when it isn't
  // the message itself (the alert about a client's reply or portal post, or
  // his own original behind a relay), and that alert's Resend id until its
  // Message-ID arrives.
  ownerMessageId?: string;
  ownerResendId?: string;
  // Whether a received email's From line named one sender, decided when it
  // arrived (singleSender in src/lib/email/inbound.ts).
  singleSender?: boolean;
  // The key a send or a filing claimed, so a repeat is kept once.
  idempotencyKey?: string;
  // What was written, as HTML cleaned to keep (body_html): a Compose send, a
  // portal post, mail from a mail client. Read only by the reads that ask
  // for it (`html`): the thread's two views and the release of a held reply.
  bodyHtml?: string;
  // When the row was made, which orders the messages a conversation's subject
  // is worked out from (threadSubject). Read only by the owner's page (`made`).
  createdAt?: string;
};

const SELECT_BASE =
  "id, projectId:project_id, direction, channel, kind, fromAddr:from_addr, toAddr:to_addr, subject, bodyText:body_text, resendId:resend_id, messageId:message_id, inReplyTo:in_reply_to, idempotencyKey:idempotency_key, status, statusDetail:status_detail, attachments, sentAt:sent_at";

// Columns that came after the table: the template an email was sent from,
// whether it started as an AI draft, and the thread columns (cc_addr,
// owner_message_id, owner_resend_id, single_sender). If a deploy lands before
// one is added, the first read or write that names it fails (missingColumn);
// that's noted once, and the rest of the process reads and writes without
// it, as the project reads do for their later columns (src/lib/clients.ts).
// Each entry is noted on its own, so one missing never takes another with
// it. The four thread columns arrive in one SQL block, so they are one entry
// and one retry drops them all: until they exist, Cc, the owner's ids and the
// sender check aren't saved or read, and a held reply can't be confirmed.
// What was written as HTML (body_html) is read only by the reads that ask for
// it (`html`), and until it exists a row keeps and shows its text alone. The
// copy columns
// (copy_resend_ids, copy_message_ids) are one entry: until they exist no
// gmail row is written (copyColumnsPresent), and the lookups by a copy's ids
// read the other columns alone. What an email teaches the drafter (own_text,
// kept_share, voice_skip) is one entry too, read by listOwnerWriting and
// listKeptShares alone: no thread read selects it.
const laterColumns = {
  template: { present: true, match: /\btemplate\b/ },
  aiDrafted: { present: true, match: /\bai_drafted\b/ },
  threadColumns: { present: true, match: /\b(owner_message_id|owner_resend_id|cc_addr|single_sender)\b/ },
  bodyHtml: { present: true, match: /\bbody_html\b/ },
  copyIds: { present: true, match: /\bcopy_(resend|message)_ids\b/ },
  ownWords: { present: true, match: /\b(own_text|kept_share|voice_skip)\b/ },
};
const has = (column: keyof typeof laterColumns) => laterColumns[column].present;
const THREAD_COLUMNS =
  ", ccAddr:cc_addr, ownerMessageId:owner_message_id, ownerResendId:owner_resend_id, singleSender:single_sender";
// A row's columns, with what was written as HTML and when the row was made only
// when `html` and `made` ask for them.
const select = ({ html = false, made = false }: { html?: boolean; made?: boolean } = {}) =>
  SELECT_BASE +
  (has("template") ? ", template" : "") +
  (has("aiDrafted") ? ", aiDrafted:ai_drafted" : "") +
  (has("threadColumns") ? THREAD_COLUMNS : "") +
  (html && has("bodyHtml") ? ", bodyHtml:body_html" : "") +
  (made ? ", createdAt:created_at" : "");
// Whether the copy columns are there, as far as this process has seen: off
// once a read or write found them missing. Gmail filing waits while they're
// off.
export function copyColumnsPresent(): boolean {
  return has("copyIds");
}

// Notes any later column the error names as missing, and says whether to try
// again without it. A request built before another noticed retries too.
function laterColumnMissing(error: { code?: string; message?: string } | null): boolean {
  let retry = false;
  for (const column of Object.values(laterColumns)) {
    if (missingColumn(error, column.match)) {
      column.present = false;
      retry = true;
    }
  }
  return retry;
}

// Whether a message is part of the conversation with the client
// (src/lib/message-visibility.ts), for the callers that read it from here.
export { isConversation };

// What the next-step rules read of an email.
type SentRow = Pick<ClientMessage, "projectId" | "direction" | "kind" | "status" | "template" | "subject" | "sentAt">;

// An email as the next-step rules count it (sentTemplates): one that went
// out, or one the client marked as spam, which arrived.
export function sentEmail(m: Omit<SentRow, "projectId">): SentEmail {
  return {
    direction: m.direction,
    template: m.template,
    subject: m.subject,
    sentAt: m.sentAt,
    wentOut: wentOut(m) || (m.direction === "out" && m.status === "complained"),
  };
}

// The outgoing emails among these rows, by project id, as the rules count
// them: listSentEmails', and a page's that has read its threads whole.
export function sentEmails(rows: readonly SentRow[]): Map<string, SentEmail[]> {
  const byProject = new Map<string, SentEmail[]>();
  for (const m of rows) {
    if (m.direction !== "out") continue;
    const list = byProject.get(m.projectId) ?? [];
    list.push(sentEmail(m));
    byProject.set(m.projectId, list);
  }
  return byProject;
}

// The outgoing emails of these projects (sentEmails). Only what the rules read
// is selected.
export async function listSentEmails(projectIds: string[]): Promise<Map<string, SentEmail[]>> {
  const wanted = projectIds.filter(isRecordId);
  if (!isClientsStoreConfigured() || !wanted.length) return new Map();
  const base = "projectId:project_id, direction, kind, status, subject, sentAt:sent_at";
  const read = () =>
    db()
      .from(TABLE)
      .select(has("template") ? `${base}, template` : base)
      .in("project_id", wanted)
      .eq("direction", "out")
      .order("sent_at", { ascending: true });
  let { data, error } = await read();
  if (laterColumnMissing(error)) ({ data, error } = await read());
  if (error) throw error;
  return sentEmails((data as unknown as SentRow[] | null) ?? []);
}

export type NewMessage = {
  projectId: string;
  direction: MessageDirection;
  channel?: "email" | "portal";
  kind: MessageKind;
  fromAddr?: string;
  toAddr?: string;
  subject?: string;
  bodyText?: string;
  resendId?: string;
  messageId?: string;
  inReplyTo?: string;
  idempotencyKey?: string;
  status: MessageStatus;
  statusDetail?: string;
  attachments?: MessageAttachment[];
  sentAt?: string;
  template?: string;
  aiDrafted?: boolean;
  ccAddr?: string;
  ownerMessageId?: string;
  singleSender?: boolean;
  // What was written, as HTML cleaned to keep: mail from a mail client
  // (cleanMailHtml), or a Compose send or a portal post (cleanWrittenHtml).
  bodyHtml?: string;
  // A gmail row's copies: each one's Resend id and Message-ID.
  copyResendIds?: string[];
  copyMessageIds?: string[];
};

// Saves what an email Julian wrote teaches the drafter
// (src/lib/ai/measure-sent.ts) on its row, once the row is in: a delivery
// event can come right behind a send, and must find it. A failure is
// reported and leaves the row as it was.
async function keepOwnWords(id: string, m: NewMessage): Promise<void> {
  if (!has("ownWords") || m.kind === "portal" || !wentOut(m) || !m.bodyText?.trim()) return;
  const words = await measureSent(m);
  if (!words) return;
  try {
    const { error } = await db()
      .from(TABLE)
      .update({ own_text: words.ownText, kept_share: words.keptShare ?? null })
      .eq("id", id);
    if (error && !laterColumnMissing(error)) throw error;
  } catch (err) {
    Sentry.captureException(err, { tags: { route: "messages", stage: "own-words" }, level: "warning" });
  }
}

// Records a message and returns the new row's id. A repeat of the same Resend
// id or idempotency key (a webhook retry, a double-submitted send) is ignored
// rather than duplicated, and returns null, so a caller can test the answer
// for "was it new". A gmail row is never written without its copy columns:
// before they exist it returns null and writes nothing.
export async function recordMessage(m: NewMessage): Promise<string | null> {
  if (!isClientsStoreConfigured()) return null;
  const gmailWaits = () => m.kind === "gmail" && !has("copyIds");
  if (gmailWaits()) return null;
  let { data, error } = await insertMessage(m);
  if (laterColumnMissing(error)) {
    if (gmailWaits()) return null;
    ({ data, error } = await insertMessage(m));
  }
  if (error?.code === "23505") return null;
  if (error) throw error;
  const id = (data as { id?: string } | null)?.id ?? null;
  if (id) await keepOwnWords(id, m);
  return id;
}

function insertMessage(m: NewMessage) {
  return db().from(TABLE).insert(messageColumns(m)).select("id").maybeSingle();
}

// A message's columns as a write names them, each later column only while
// it is there.
function messageColumns(m: NewMessage) {
  const thread = has("threadColumns");
  const copies = has("copyIds");
  return {
    project_id: m.projectId,
    direction: m.direction,
    channel: m.channel ?? "email",
    kind: m.kind,
    from_addr: m.fromAddr,
    to_addr: m.toAddr,
    subject: m.subject,
    body_text: m.bodyText,
    resend_id: m.resendId,
    message_id: m.messageId,
    in_reply_to: m.inReplyTo,
    idempotency_key: m.idempotencyKey,
    status: m.status,
    status_detail: m.statusDetail,
    attachments: m.attachments ?? [],
    ...(m.sentAt ? { sent_at: m.sentAt } : {}),
    ...(m.template && has("template") ? { template: m.template } : {}),
    ...(m.aiDrafted && has("aiDrafted") ? { ai_drafted: true } : {}),
    ...(thread && m.ccAddr ? { cc_addr: m.ccAddr } : {}),
    ...(thread && m.ownerMessageId ? { owner_message_id: m.ownerMessageId } : {}),
    ...(thread && m.singleSender !== undefined ? { single_sender: m.singleSender } : {}),
    ...(m.bodyHtml && has("bodyHtml") ? { body_html: m.bodyHtml } : {}),
    ...(copies && m.copyResendIds?.length ? { copy_resend_ids: m.copyResendIds } : {}),
    ...(copies && m.copyMessageIds?.length ? { copy_message_ids: m.copyMessageIds } : {}),
  };
}

// Who reads a project's thread in the portal: the project's people (the
// client, the partner and the Cc list, as projectPeople builds them), which
// of the couple is reading, and, when the caller has them, the people
// notices to read answers against (peopleNotices over a booking's update
// rows; else the project's own).
export type ClientView = {
  people: VisibilityPeople;
  viewer: "client" | "partner";
  notices?: PeopleNotices;
};

// One project's rows (as the store holds them, oldest first) as one of the
// couple reads them: only the statuses they may see (CLIENT_VISIBLE), and of
// those only what passed between them and Julian (visibleToClient in
// src/lib/message-visibility.ts), without the idempotency keys, which are the
// site's own. For the partner, the client's answers to the people notices stay
// out: the notices are found among the rows they may see, before any other is
// left out, and read by role alone (no `to`), as one project's notices go to
// its client. A booking's view brings its own (`notices`), read by who each
// went to as well, since roles may differ by session. Nothing the portal shows
// of a thread comes from anywhere else.
export function coupleRows(rows: readonly ClientMessage[], view: ClientView): ClientMessage[] {
  const seen = rows.filter((m) => CLIENT_VISIBLE.includes(m.status));
  const reader = { as: view.viewer, notices: view.notices ?? { ...peopleNotices(seen), to: undefined } };
  return seen
    .filter((m) => visibleToClient(m, view.people, reader))
    .map((m) => {
      const shown = { ...m };
      delete shown.idempotencyKey;
      return shown;
    });
}

// Several projects' rows, each list oldest first, as one list, oldest first.
export function bySent<R extends { sentAt: string }>(lists: readonly (readonly R[])[]): R[] {
  const time = (r: R) => Date.parse(r.sentAt) || 0;
  return lists.flat().sort((a, b) => time(a) - time(b));
}

// The rows of one project or several (a booking's sessions), oldest first, each
// with its project, whatever its status: who sees which row is the caller's to
// judge, by each row's own session (coupleRows for the couple, the read's
// `rowPeople` in src/lib/booking-thread.ts for the owner). `html` reads what was
// written as HTML too, for the thread's two views alone (the owner's page and
// the portal's): the drafter and the summary read the text. `made` reads when
// each row was made, which orders two sent at the same moment. An answer as long
// as the store ever gives may have left the newest rows out, so the read goes on
// from there until one is shorter.
export async function listMessagesOf(
  projectIds: readonly string[],
  opts: { html?: boolean; made?: boolean } = {},
): Promise<ClientMessage[]> {
  const ids = [...new Set(projectIds.filter(isRecordId))];
  if (!isClientsStoreConfigured() || !ids.length) return [];
  const rows: ClientMessage[] = [];
  const read = () =>
    db()
      .from(TABLE)
      .select(select(opts))
      .in("project_id", ids)
      .order("sent_at", { ascending: true })
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(rows.length, rows.length + PAGE_ROWS - 1);
  for (;;) {
    let { data, error } = await read();
    if (laterColumnMissing(error)) ({ data, error } = await read());
    if (error) throw error;
    const page = (data as unknown as ClientMessage[] | null) ?? [];
    rows.push(...page);
    if (page.length < PAGE_ROWS) return rows;
  }
}

// One message by its id, with the key it claimed (a filed email's mail key
// names the email it came from, which a project made from it is keyed by).
// `html` reads what was written as HTML too, for the release of a held reply.
export async function getMessage(id: string, { html = false }: { html?: boolean } = {}): Promise<ClientMessage | null> {
  if (!isClientsStoreConfigured()) return null;
  const read = () => db().from(TABLE).select(select({ html })).eq("id", id).maybeSingle();
  let { data, error } = await read();
  if (laterColumnMissing(error)) ({ data, error } = await read());
  if (error) throw error;
  return (data as unknown as ClientMessage | null) ?? null;
}

// The thread as an email on it is built from: each row's ids, subject,
// sender and recipients (no bodies) and the project it's on, oldest first,
// and the project's people. readThreadRows (src/lib/booking-thread.ts) reads
// it, once per send or alert, across a booking's sessions.
export type ThreadRead = { rows: ThreadRow[]; people: ProjectPeople };

const THREAD_ROW_BASE =
  "id, projectId:project_id, direction, kind, channel, status, fromAddr:from_addr, toAddr:to_addr, subject, messageId:message_id, resendId:resend_id, idempotencyKey:idempotency_key, sentAt:sent_at, createdAt:created_at";
const THREAD_ROW_LATER = ", ccAddr:cc_addr, ownerMessageId:owner_message_id, singleSender:single_sender";
const threadRowSelect = () => THREAD_ROW_BASE + (has("threadColumns") ? THREAD_ROW_LATER : "");

// The people of a project that isn't there: nobody.
export const NO_PEOPLE: ProjectPeople = { client: { email: "" }, cc: [], photographers: [] };

// The light read's rows of these projects (one, or a booking's sessions),
// oldest first, each with its project.
export async function listThreadRowsOf(projectIds: readonly string[]): Promise<ThreadRow[]> {
  const ids = [...new Set(projectIds.filter(isRecordId))];
  if (!isClientsStoreConfigured() || !ids.length) return [];
  const read = () =>
    db().from(TABLE).select(threadRowSelect()).in("project_id", ids).order("sent_at", { ascending: true });
  let { data, error } = await read();
  if (laterColumnMissing(error)) ({ data, error } = await read());
  if (error) throw error;
  return (data as unknown as ThreadRow[] | null) ?? [];
}

// What confirming a held message writes on it.
const CONFIRMED = "Confirmed by you.";

// Confirms a held message is from who it names ("It's from …"): only incoming
// mail on this project held as unverified, of a confirmable kind (a reply,
// mail to julian@, a repeat inquiry), that canConfirm allows (a reply with one
// sender when it arrived, from the client's, the partner's, a second
// photographer's or a Cc address on the project, never one held as a
// stranger's). It becomes "received": the client's or the partner's then
// joins the conversation, a Cc person's shows to the couple when one of them
// was on it, and a photographer's stays the owner's. Returns the updated row,
// or null when no held message matched.
export async function confirmMessage(projectId: string, messageId: string): Promise<ClientMessage | null> {
  if (!isClientsStoreConfigured() || !isRecordId(projectId) || !isRecordId(messageId)) return null;
  const [message, project] = await Promise.all([getMessage(messageId), getThreadProject(projectId)]);
  if (!message || !project || message.projectId !== projectId) return null;
  if (!canConfirm(message, projectPeople(project))) return null;
  return receiveHeld(projectId, messageId, CONFIRMED, CONFIRMABLE_KINDS);
}

// Promotes a held repeat inquiry to "received" when the same text comes again
// trusted (with the project's link or from the couple signed in), with
// `detail` saying how (INQUIRY_CONFIRMED in src/lib/message-visibility.ts).
// The same guarded update the confirm makes, for an inquiry row alone; the
// sender was settled by the trusted submit, so the project's people aren't
// read. Returns the updated row, or null when no held inquiry matched (it
// was received already, confirmed meanwhile, or moved).
export async function promoteHeldInquiry(
  projectId: string,
  messageId: string,
  detail: string,
): Promise<ClientMessage | null> {
  if (!isClientsStoreConfigured() || !isRecordId(projectId) || !isRecordId(messageId)) return null;
  return receiveHeld(projectId, messageId, detail, ["inquiry"]);
}

// The guarded update behind a confirm: the row with this id, on this
// project, coming in, still `unverified`, of one of `kinds`, and for a reply
// only one that named one sender, becomes "received" with `detail`. Answers
// the updated row, or null when nothing matched.
async function receiveHeld(
  projectId: string,
  messageId: string,
  detail: string,
  kinds: readonly MessageKind[],
): Promise<ClientMessage | null> {
  const update = () => {
    let q = db()
      .from(TABLE)
      .update({ status: "received", status_detail: detail })
      .eq("id", messageId)
      .eq("project_id", projectId)
      .eq("direction", "in")
      .eq("status", "unverified")
      .in("kind", [...kinds]);
    if (has("threadColumns")) q = q.or("kind.neq.reply,single_sender.is.true");
    return q.select(select()).maybeSingle();
  };
  let { data, error } = await update();
  if (laterColumnMissing(error)) ({ data, error } = await update());
  if (error) throw error;
  return (data as unknown as ClientMessage | null) ?? null;
}

// ── Moving a message ──

// The rows that can move (canMove in src/lib/message-visibility.ts), as one
// PostgREST filter: mail of the movable kinds, or a post of the movable
// kinds coming in.
const MOVABLE_FILTER = `kind.in.(${MOVABLE_MAIL_KINDS.join(",")}),and(kind.in.(${MOVABLE_POST_KINDS.join(",")}),direction.eq.in)`;

// Moves a message to another project in one guarded update: only the row
// with this id, still on `from`, of a kind that can move (canMove). Its
// status and every other column stay. Answers the moved row, or null when
// nothing matched (gone, moved meanwhile, or a kind that stays); the caller
// re-reads to say which. Whether a portal post or an inquiry may go to `to`
// (movesTo) is the caller's to check first.
export async function moveMessageRow(id: string, from: string, to: string): Promise<ClientMessage | null> {
  if (!isClientsStoreConfigured() || !isRecordId(id) || !isRecordId(from) || !isRecordId(to)) return null;
  const update = () =>
    db()
      .from(TABLE)
      .update({ project_id: to })
      .eq("id", id)
      .eq("project_id", from)
      .or(MOVABLE_FILTER)
      .select(select())
      .maybeSingle();
  let { data, error } = await update();
  if (laterColumnMissing(error)) ({ data, error } = await update());
  if (error) throw error;
  return (data as unknown as ClientMessage | null) ?? null;
}

// ── Delivery ──

// Delivery events arrive out of order (a `delivered` can follow a
// `delivery_delayed`); a final state is never walked back to an earlier one.
const FINAL: MessageStatus[] = ["delivered", "bounced", "complained", "failed"];

// A send as a delivery event reads it: its row, project, kind and status,
// and its recipients, the distinct bare addresses its To and Cc name (none
// recorded reads as an empty list).
export type SendRecipients = {
  id: string;
  projectId: string;
  kind: MessageKind;
  status: MessageStatus;
  recipients: string[];
};

const recipientsOf = (m: { toAddr?: string | null; ccAddr?: string | null }) => [
  ...new Set([...addressesIn(m.toAddr ?? undefined), ...addressesIn(m.ccAddr ?? undefined)]),
];

// The send behind a Resend id, read before an event changes it, or null when
// no row holds that id: a send's own (resend_id), else a gmail row holding it
// as one of its copies (copy_resend_ids). Before the thread columns exist,
// its Cc isn't read; before the copy columns do, only resend_id is.
export async function sendRecipients(resendId: string): Promise<SendRecipients | null> {
  if (!isClientsStoreConfigured() || !resendId) return null;
  const read = (by: "own" | "copy") => {
    const q = db()
      .from(TABLE)
      .select(
        `id, projectId:project_id, kind, status, toAddr:to_addr${has("threadColumns") ? ", ccAddr:cc_addr" : ""}`,
      );
    return (by === "own" ? q.eq("resend_id", resendId) : q.filter("copy_resend_ids", "cs", pgTextArray([resendId]))).limit(1);
  };
  type Row = Omit<SendRecipients, "recipients"> & { toAddr?: string | null; ccAddr?: string | null };
  const first = async (by: "own" | "copy"): Promise<Row | undefined> => {
    let { data, error } = await read(by);
    if (laterColumnMissing(error)) {
      if (by === "copy" && !has("copyIds")) return undefined;
      ({ data, error } = await read(by));
    }
    if (error) throw error;
    return (data as unknown as Row[] | null)?.[0];
  };
  const row = (await first("own")) ?? (has("copyIds") ? await first("copy") : undefined);
  if (!row) return null;
  return { id: row.id, projectId: row.projectId, kind: row.kind, status: row.status, recipients: recipientsOf(row) };
}

// How many Resend ids one read of heldResendIds asks about, and the shape
// of one (Resend's ids are UUIDs); anything else is never looked up.
const HELD_IDS_PER_READ = 20;
const RESEND_ID = /^[A-Za-z0-9_-]{1,100}$/;

// Which of these Resend ids a row already holds, as a send's own or as a
// copy of a gmail row, read 20 at a time. The daily Gmail check skips them.
// Before the copy columns exist, only resend_id is read.
export async function heldResendIds(ids: readonly string[]): Promise<Set<string>> {
  const held = new Set<string>();
  const wanted = [...new Set(ids.filter((id) => typeof id === "string" && RESEND_ID.test(id)))];
  if (!isClientsStoreConfigured() || !wanted.length) return held;
  for (let i = 0; i < wanted.length; i += HELD_IDS_PER_READ) {
    const chunk = wanted.slice(i, i + HELD_IDS_PER_READ);
    const own = await db().from(TABLE).select("resendId:resend_id").in("resend_id", chunk);
    if (own.error) throw own.error;
    for (const r of (own.data as { resendId: string | null }[] | null) ?? []) if (r.resendId) held.add(r.resendId);
    if (!has("copyIds")) continue;
    const copies = await db()
      .from(TABLE)
      .select("copyResendIds:copy_resend_ids")
      .filter("copy_resend_ids", "ov", pgTextArray(chunk));
    if (laterColumnMissing(copies.error)) continue;
    if (copies.error) throw copies.error;
    for (const r of (copies.data as { copyResendIds: string[] | null }[] | null) ?? []) {
      for (const id of r.copyResendIds ?? []) if (chunk.includes(id)) held.add(id);
    }
  }
  return held;
}

// A delivery event on a send with one recipient (or none recorded). A final
// status replaces any other; a non-final one never replaces a final one. The
// event's own detail (a bounce's message, a whole-send failure's reason)
// becomes the row's detail; an event with none keeps the detail it has, so a
// relay's note on its images survives a delivery. Returns the message's
// project id when a thread message was updated.
export async function updateMessageStatus(
  resendId: string,
  status: MessageStatus,
  detail?: string,
): Promise<{ projectId: string; toAddr?: string } | null> {
  if (!isClientsStoreConfigured()) return null;
  let q = db()
    .from(TABLE)
    .update(detail === undefined ? { status } : { status, status_detail: detail })
    .eq("resend_id", resendId);
  if (!FINAL.includes(status)) q = q.not("status", "in", `(${FINAL.join(",")})`);
  const { data, error } = await q.select("projectId:project_id, toAddr:to_addr");
  if (error) throw error;
  return (data?.[0] as { projectId: string; toAddr?: string } | undefined) ?? null;
}

// Whether the store has note_delivery. A deploy before its SQL finds it
// missing once, and every event for the rest of the process takes the
// one-recipient update.
let noteDeliveryPresent = true;

// A delivery event on a send with several recipients, in one statement
// (note_delivery in supabase/schema.sql), so two events at once never lose a
// note: `delivered` always wins and keeps the detail; any other status is set
// only while the row is still at sent or delayed; `note`, when there is one,
// is added once: not when a note already there starts with `key`, or, with
// no key, is the same whole note. Answers the row's project and its status
// now, null when no row holds the id, or "missing" before the function
// exists (the caller then updates as for one recipient). Any other error is
// thrown.
export async function noteDelivery(
  resendId: string,
  status: MessageStatus,
  note: string | null,
  key?: string,
): Promise<{ projectId: string; status: MessageStatus } | null | "missing"> {
  if (!isClientsStoreConfigured() || !resendId) return null;
  if (!noteDeliveryPresent) return "missing";
  const { data, error } = await db().rpc("note_delivery", {
    p_resend_id: resendId,
    p_status: status,
    p_note: note,
    p_key: key ?? null,
  });
  if (missingFunction(error, /\bnote_delivery\b/)) {
    noteDeliveryPresent = false;
    return "missing";
  }
  if (error) throw error;
  const row = (Array.isArray(data) ? data[0] : data) as { project_id?: string; status?: string } | null | undefined;
  return row?.project_id ? { projectId: row.project_id, status: row.status as MessageStatus } : null;
}

// Records the Message-ID Resend gave a send, once: the next email on the
// thread then names it in In-Reply-To, and replies thread under it. An id
// already recorded is never replaced.
export async function noteMessageId(resendId: string, messageId: string): Promise<void> {
  if (!isClientsStoreConfigured() || !resendId || !messageId.trim()) return;
  const { error } = await db()
    .from(TABLE)
    .update({ message_id: messageId.trim() })
    .eq("resend_id", resendId)
    .is("message_id", null);
  if (error) throw error;
}

export async function setMessageStatus(id: string, status: MessageStatus, detail?: string) {
  if (!isClientsStoreConfigured()) return;
  const { error } = await db()
    .from(TABLE)
    .update({ status, status_detail: detail ?? null })
    .eq("id", id);
  if (error) throw error;
}

// How long Resend keeps a sent email to be asked about.
const RESEND_KEEPS_DAYS = 30;

// The kinds the daily delivery check settles: the site's own sends to
// clients, and Julian's mail from Gmail, asked about copy by copy.
export const SETTLED_KINDS: MessageKind[] = [...SITE_SENDS, "gmail"];

// The most copies of one gmail row the daily check asks about.
const MAX_COPIES_ASKED = 10;

// A send the daily check asks Resend about: its Resend id (a gmail row's
// first copy's), its kind (a Compose send has Julian's Bcc copy beside its
// To; a gmail row is settled by its copies), its recipients (as
// sendRecipients reads them) and, on a gmail row, the Resend ids of its
// copies to ask about, at most 10 (none on a site send).
export type UnsettledSend = { resendId: string; kind: MessageKind; recipients: string[]; copyResendIds: string[] };

// The sends to clients the daily check settles (SETTLED_KINDS) still at
// "sent" after `olderThanHours` and sent within the days Resend keeps them,
// newest first, at most 50: the daily check asks Resend what became of them,
// in case a webhook never arrived. A site send is asked about by its Resend
// id, a gmail row by its copies' (it has no id of its own). A row left at
// sent stops being asked about once Resend no longer has it. Rows whose
// resend_id is a received email's id (incoming mail, held or released
// relays) are never asked about. Before the copy columns exist, gmail rows
// aren't read.
export async function listUnsettledSends(olderThanHours: number): Promise<UnsettledSend[]> {
  if (!isClientsStoreConfigured()) return [];
  const before = new Date(Date.now() - olderThanHours * 3_600_000).toISOString();
  const since = new Date(Date.now() - RESEND_KEEPS_DAYS * 86_400_000).toISOString();
  const read = () => {
    const copies = has("copyIds");
    return db()
      .from(TABLE)
      .select(
        `resendId:resend_id, kind, toAddr:to_addr${has("threadColumns") ? ", ccAddr:cc_addr" : ""}${copies ? ", copyResendIds:copy_resend_ids" : ""}`,
      )
      .eq("direction", "out")
      .in("kind", copies ? SETTLED_KINDS : SITE_SENDS)
      .eq("status", "sent")
      .or(copies ? "resend_id.not.is.null,kind.eq.gmail" : "resend_id.not.is.null")
      .lt("sent_at", before)
      .gte("sent_at", since)
      .order("sent_at", { ascending: false })
      .limit(50);
  };
  let { data, error } = await read();
  if (laterColumnMissing(error)) ({ data, error } = await read());
  if (error) throw error;
  type Row = {
    resendId: string | null;
    kind: MessageKind;
    toAddr?: string | null;
    ccAddr?: string | null;
    copyResendIds?: string[] | null;
  };
  return ((data as unknown as Row[] | null) ?? []).flatMap((r) => {
    const copies = r.kind === "gmail" ? (r.copyResendIds ?? []).slice(0, MAX_COPIES_ASKED) : [];
    const resendId = r.resendId ?? copies[0];
    if (!resendId) return [];
    return [{ resendId, kind: r.kind, recipients: recipientsOf(r), copyResendIds: copies }];
  });
}

// ── The owner's ids ──
// owner_message_id is the email that stands for a message in Julian's Gmail
// when it isn't the message itself (the alert about a client's reply or
// portal post, or his own original behind a relay); owner_resend_id is that
// alert's Resend id until its Message-ID arrives. Until the columns exist
// (laterColumns), these skip without throwing.

// Saves the Resend id of the alert sent about a message, once: an id already
// saved is never replaced. Returns whether it was saved.
export async function setOwnerResendId(rowId: string, resendId: string): Promise<boolean> {
  if (!isClientsStoreConfigured() || !isRecordId(rowId) || !resendId || !has("threadColumns")) return false;
  const { data, error } = await db()
    .from(TABLE)
    .update({ owner_resend_id: resendId })
    .eq("id", rowId)
    .is("owner_resend_id", null)
    .select("id");
  if (laterColumnMissing(error)) return false;
  if (error) throw error;
  return !!data?.length;
}

// Records the Message-ID Resend reports for an alert, on the message the
// alert was about, once: an id already recorded is never replaced. Returns
// whether a row took it.
export async function noteOwnerMessageId(ownerResendId: string, messageId: string): Promise<boolean> {
  if (!isClientsStoreConfigured() || !ownerResendId || !messageId.trim() || !has("threadColumns")) return false;
  const { data, error } = await db()
    .from(TABLE)
    .update({ owner_message_id: messageId.trim() })
    .eq("owner_resend_id", ownerResendId)
    .is("owner_message_id", null)
    .select("id");
  if (laterColumnMissing(error)) return false;
  if (error) throw error;
  return !!data?.length;
}

// How far back the daily check looks for alerts whose Message-ID never
// arrived.
const OWNER_ID_DAYS = 30;

// Messages from the last OWNER_ID_DAYS whose alert went (owner_resend_id) but
// whose alert's Message-ID never arrived, newest first, at most 50: the daily
// check asks Resend for each.
export async function listMissingOwnerIds(): Promise<{ id: string; ownerResendId: string }[]> {
  if (!isClientsStoreConfigured() || !has("threadColumns")) return [];
  const since = new Date(Date.now() - OWNER_ID_DAYS * 86_400_000).toISOString();
  const { data, error } = await db()
    .from(TABLE)
    .select("id, ownerResendId:owner_resend_id")
    .not("owner_resend_id", "is", null)
    .is("owner_message_id", null)
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(50);
  if (laterColumnMissing(error)) return [];
  if (error) throw error;
  return (data as { id: string; ownerResendId: string }[] | null) ?? [];
}

// ── Keys and site sends ──

// A message on a project that holds an idempotency key (a received email's
// mail key, a relay's, a portal post's), as a retry reads it: its alert's
// Resend id is undefined while the thread columns are missing.
export type KeyedMessage = Pick<
  ClientMessage,
  "id" | "direction" | "kind" | "status" | "resendId" | "ownerResendId" | "singleSender"
>;
export async function findMessageByKey(projectId: string, key: string): Promise<KeyedMessage | null> {
  if (!isClientsStoreConfigured() || !isRecordId(projectId) || !key) return null;
  const read = () =>
    db()
      .from(TABLE)
      .select(
        `id, direction, kind, status, resendId:resend_id${has("threadColumns") ? ", ownerResendId:owner_resend_id, singleSender:single_sender" : ""}`,
      )
      .eq("project_id", projectId)
      .eq("idempotency_key", key)
      .maybeSingle();
  let { data, error } = await read();
  if (laterColumnMissing(error)) ({ data, error } = await read());
  if (error) throw error;
  return (data as unknown as KeyedMessage | null) ?? null;
}

// Whether any row, on any project, was filed from this email (its hash, as
// mailHash or the Email Worker makes it): a key `mail-<project>-<hash>`,
// whichever project it was filed on, since a move keeps the key. Only a hash
// of letters and digits is looked up; anything else holds none.
export async function hasMailRow(hash: string): Promise<boolean> {
  if (!isClientsStoreConfigured() || !/^[0-9a-z]{1,128}$/i.test(hash)) return false;
  const { data, error } = await db()
    .from(TABLE)
    .select("id")
    .like("idempotency_key", `mail-%-${hash}`)
    .limit(1);
  if (error) throw error;
  return !!data?.length;
}

// The row that holds a send's idempotency key, on any project. Only a send
// Resend accepted claims its key, so a row found here means the send went,
// whatever its status now; its Resend id is null when the send was recorded
// without one (a relay Resend answered as already sent).
export async function findSendByKey(
  key: string,
): Promise<{ id: string; projectId: string; resendId: string | null } | null> {
  if (!isClientsStoreConfigured() || !key) return null;
  const { data, error } = await db()
    .from(TABLE)
    .select("id, projectId:project_id, resendId:resend_id")
    .eq("idempotency_key", key)
    .maybeSingle();
  if (error) throw error;
  return (data as { id: string; projectId: string; resendId: string | null } | null) ?? null;
}

// Whether a received email is one the site sent itself: its Message-ID is
// the one a send the site made went out under, on any project (out; compose,
// relay, confirmation or update; not held or dropped). Such mail is never
// filed or relayed, whatever its headers say.
export async function sentBySite(messageId: string | null | undefined): Promise<boolean> {
  const id = cleanMessageId(messageId);
  if (!isClientsStoreConfigured() || !id) return false;
  const { data, error } = await db()
    .from(TABLE)
    .select("id")
    .in("message_id", [id, `<${id}>`])
    .eq("direction", "out")
    .in("kind", SITE_SENDS)
    .not("status", "in", "(unverified,dropped)")
    .limit(1);
  if (error) throw error;
  return !!data?.length;
}

// ── Reply tokens ──

export async function ensureReplyToken(projectId: string): Promise<string | null> {
  if (!isClientsStoreConfigured()) return null;
  const { data, error } = await db()
    .from("client_records")
    .select("reply_token")
    .eq("id", projectId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  if (data.reply_token) return data.reply_token as string;
  const token = randomBytes(12).toString("base64url").toLowerCase().replace(/[^a-z0-9]/g, "");
  const { error: upErr } = await db()
    .from("client_records")
    .update({ reply_token: token })
    .eq("id", projectId)
    .is("reply_token", null);
  if (upErr) throw upErr;
  // A concurrent send may have set one first; read back whichever won.
  const { data: again } = await db()
    .from("client_records")
    .select("reply_token")
    .eq("id", projectId)
    .maybeSingle();
  return (again?.reply_token as string | undefined) ?? token;
}

export type ThreadProject = {
  id: string;
  email: string;
  status?: string;
  clientName?: string;
  projectName?: string;
  serviceType?: string;
  eventDate?: string;
  // The partner (their address and the name on the record) and the Cc list.
  // Absent before the people columns exist; the people are then the client
  // and the second photographers alone.
  partnerEmail?: string;
  partnerName?: string;
  ccEmails?: string[];
  // The second photographers with portal access: each one's address and the
  // name the owner gave them, and the addresses alone.
  collaborators: { email: string; name?: string }[];
  collaboratorEmails: string[];
  // The id of the booking it may be a session of: a booking only while a
  // `bookings` row has this id (src/lib/booking-thread.ts asks the store).
  // Absent before the bundle columns exist.
  bundleId?: string;
  // The email to julian@ it was started from, as its hash: read only by
  // listThreadSessions when asked (`founding`), for the founding row's key.
  sourceMailId?: string;
  // When it was made, which puts a booking's sessions in order (sessionOrder
  // in src/lib/bookings.ts).
  createdAt?: string;
};

// What a thread's handling reads of its project: the client, the second
// photographers and, while their columns exist, the partner and the Cc list
// (`peopleColumns`) and the booking id (`bundleColumns`). Built per call, so
// a read after the columns were found missing asks for them no more.
const THREAD_SELECT =
  "id, email, status, clientName:client_name, projectName:project_name, serviceType:service_type, eventDate:event_date, collaborators, collaboratorEmails:collaborator_emails, createdAt:created_at";
const PEOPLE_SELECT = ", partnerEmail:partner_email, partnerName:partner_name, ccEmails:cc_emails";
const BUNDLE_SELECT = ", bundleId:bundle_id";
const SOURCE_SELECT = ", sourceMailId:source_mail_id";
const peopleColumns: ColumnFlag = { present: true, match: /\b(partner_email|cc_emails)\b/ };
const bundleColumns: ColumnFlag = { present: true, match: /\bbundle_id\b/ };
const sourceColumns: ColumnFlag = { present: true, match: /\bsource_mail_id\b/ };
const THREAD_FLAGS = [peopleColumns, bundleColumns];
const threadSelect = () =>
  THREAD_SELECT + (peopleColumns.present ? PEOPLE_SELECT : "") + (bundleColumns.present ? BUNDLE_SELECT : "");
const threadProjects = (rows: unknown): ThreadProject[] =>
  ((rows as unknown[] | null) ?? []).flatMap((row) => threadProject(row) ?? []);
const threadProject = (data: unknown): ThreadProject | null => {
  if (!data) return null;
  const row = data as ThreadProject;
  return {
    ...row,
    partnerEmail: row.partnerEmail || undefined,
    partnerName: row.partnerName || undefined,
    ccEmails: Array.isArray(row.ccEmails) ? row.ccEmails : undefined,
    collaborators: Array.isArray(row.collaborators) ? row.collaborators : [],
    collaboratorEmails: row.collaboratorEmails ?? [],
    bundleId: row.bundleId || undefined,
    sourceMailId: row.sourceMailId || undefined,
  };
};

type ThreadResult = { data: unknown; error: { code?: string; message?: string } | null };

// A read for the thread, asked again without any of its optional columns
// (`flags`) the store doesn't have yet (noted for the rest of the process; a
// read built before another noticed retries too). `first` is its answer when
// the caller has asked once already.
async function readThread(
  build: (select: string) => PromiseLike<ThreadResult>,
  projection: () => string,
  flags: readonly ColumnFlag[],
  first?: ThreadResult,
): Promise<unknown> {
  let { data, error } = first ?? (await build(projection()));
  let retry = false;
  for (const flag of flags) {
    if (missingColumn(error, flag.match)) {
      flag.present = false;
      retry = true;
    }
  }
  if (retry) ({ data, error } = await build(projection()));
  if (error) throw error;
  return data;
}

// One project read for the thread.
async function readThreadProject(build: (select: string) => PromiseLike<ThreadResult>): Promise<ThreadProject | null> {
  return threadProject(await readThread(build, threadSelect, THREAD_FLAGS));
}

// Every project holding this `bundle_id`, as the thread reads them, in no
// particular order: a booking's sessions, when a `bookings` row has the id
// (the caller's to ask). With `founding`, each with the email it was started
// from (sourceMailId), so its people name its founding row. Empty before the
// bundle columns exist.
export async function listThreadSessions(
  bundleId: string,
  { founding = false }: { founding?: boolean } = {},
): Promise<ThreadProject[]> {
  if (!isClientsStoreConfigured() || !isRecordId(bundleId) || !bundleColumns.present) return [];
  const projection = () => threadSelect() + (founding && sourceColumns.present ? SOURCE_SELECT : "");
  const build = (sel: string) => db().from("client_records").select(sel).eq("bundle_id", bundleId);
  const first = await build(projection());
  // Without the bundle column no project holds the id: its filter can't be
  // asked again without it.
  if (missingColumn(first.error, bundleColumns.match)) {
    bundleColumns.present = false;
    return [];
  }
  const data = await readThread(build, projection, [peopleColumns, sourceColumns], first);
  return threadProjects(data);
}

// The people on a project as thread mail names them (projectPeople in
// src/lib/project-people.ts), for the callers that read it from here.
export { projectPeople as threadPeople };

export async function findProjectByReplyToken(token: string): Promise<ThreadProject | null> {
  if (!isClientsStoreConfigured() || !token) return null;
  return readThreadProject((sel) => db().from("client_records").select(sel).eq("reply_token", token).maybeSingle());
}

export async function getThreadProject(id: string): Promise<ThreadProject | null> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return null;
  return readThreadProject((sel) => db().from("client_records").select(sel).eq("id", id).maybeSingle());
}

// Several projects as getThreadProject reads one, by id, in one read. One that
// isn't there has no entry.
export async function listThreadProjects(ids: readonly string[]): Promise<Map<string, ThreadProject>> {
  const wanted = [...new Set(ids.filter(isRecordId))];
  if (!isClientsStoreConfigured() || !wanted.length) return new Map();
  const build = (sel: string) => db().from("client_records").select(sel).in("id", wanted);
  return new Map(threadProjects(await readThread(build, threadSelect, THREAD_FLAGS)).map((p) => [p.id, p]));
}

// ── Mail to julian@ ──

// The project whose thread holds a message with one of these Message-IDs (the
// ones a reply names in In-Reply-To and References): `first` (the reply's
// In-Reply-To, a header value or a bare id) alone when it finds one, so a
// reply files on the session it answers when its References name another
// session's ids too; else any of `ids`, the newest first. Each is looked up
// as a message's own id, the id that stands for it in Julian's Gmail (the
// alert about it, his original behind a relay, a Gmail email's own id), or
// the id of any copy of a gmail row (copy_message_ids), so a reply naming
// any of them finds its thread. The row is read where it is now, so a reply
// to a moved message follows it. Ids are kept as each provider gave them,
// with or without angle brackets. Before the owner's ids or the copy columns
// exist (laterColumns), those columns aren't searched.
export async function findProjectByMessageIds(
  ids: string[],
  { first }: { first?: string | null } = {},
): Promise<ThreadProject | null> {
  if (!isClientsStoreConfigured()) return null;
  const lead = cleanMessageId(first);
  if (lead) {
    const hit = await newestHolding([lead]);
    if (hit) return getThreadProject(hit.projectId);
  }
  if (!ids.length) return null;
  const hit = await newestHolding(ids);
  return hit ? getThreadProject(hit.projectId) : null;
}

// The newest row holding any of these ids, as findProjectByMessageIds looks
// them up, or undefined.
async function newestHolding(ids: readonly string[]): Promise<{ projectId: string; sentAt: string } | undefined> {
  const variants = [...new Set(ids.flatMap((id) => [id, `<${id}>`]))];
  type Hit = { projectId: string; sentAt: string };
  const newest = async (column: "message_id" | "owner_message_id" | "copy_message_ids"): Promise<Hit[]> => {
    const q = db().from(TABLE).select("projectId:project_id, sentAt:sent_at");
    const { data, error } = await (column === "copy_message_ids"
      ? q.filter(column, "ov", pgTextArray(variants))
      : q.in(column, variants)
    )
      .order("sent_at", { ascending: false })
      .limit(1);
    if (error && column !== "message_id" && laterColumnMissing(error)) return [];
    if (error) throw error;
    return (data as Hit[] | null) ?? [];
  };
  const [own, owner, copies] = await Promise.all([
    newest("message_id"),
    has("threadColumns") ? newest("owner_message_id") : Promise.resolve([]),
    has("copyIds") ? newest("copy_message_ids") : Promise.resolve([]),
  ]);
  return [...own, ...owner, ...copies].sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt))[0];
}

// The open project mail from this address belongs to, as its client or its
// partner (any service): their own open one, then one they're the partner
// on, then their own lost lead, then the partner's (rankOwned in
// src/lib/project-people.ts). Only for a plain address (plainAddress): an
// address from mail that isn't one finds nothing. Before the people columns
// exist it reads without them, matched by the client's address alone.
export async function openThreadProjectFor(email: string): Promise<ThreadProject | null> {
  if (!isClientsStoreConfigured() || !email || !plainAddress(email)) return null;
  const open = await openProjectFor<ThreadProject>(threadSelect, email, undefined, {
    partner: true,
    columns: THREAD_FLAGS,
  });
  return threadProject(open);
}

// This address's newest project of any status, their own before one they're
// the partner on, so a past client's note still lands on their own thread.
// Only for a plain address, as openThreadProjectFor.
export async function newestThreadProjectFor(email: string): Promise<ThreadProject | null> {
  if (!isClientsStoreConfigured() || !email || !plainAddress(email)) return null;
  const newest = await newestProjectFor<ThreadProject>(email, { select: threadSelect, columns: THREAD_FLAGS });
  return threadProject(newest);
}

// Every project this address is the client or the partner on, any status:
// the newest 10 as the client, then the newest 10 as the partner, each
// tagged by which (matchedBy), for Gmail filing to rank (rankForFiling and
// closedForFiling in src/lib/email/gmail-match.ts). Nothing for an address
// that isn't plain. Before the people columns exist, the client's alone.
export async function ownedThreadProjects(address: string): Promise<Owned<ThreadProject>[]> {
  if (!isClientsStoreConfigured() || !address || !plainAddress(address)) return [];
  const rows = await ownedProjectsFor<ThreadProject>(address, { select: threadSelect, columns: THREAD_FLAGS });
  return rows.flatMap((r) => {
    const project = threadProject(r);
    return project ? [{ ...project, matchedBy: r.matchedBy }] : [];
  });
}

// ── Julian's mail from Gmail ──
// A gmail row stands for every copy of one Gmail email (Resend makes one per
// recipient) under the key gmailKey gives (src/lib/email/gmail-match.ts).

// Adds one more copy of a Gmail email to its row, in one statement
// (add_gmail_copy in supabase/schema.sql): its Resend id, its Message-ID and
// its recipient (null for Julian's own address or the studio's), each once,
// only while the row is a gmail row that wasn't dropped. Answers the row's
// project when the copy was added; "taken" when a row holds the key but took
// nothing (it was filed another way, it was dropped, or the copy is there
// already); null when no row holds the key; "missing" before the copy
// columns or the function exist (noted, so filing waits).
export async function addGmailCopy(
  key: string,
  copy: { resendId: string; messageId?: string | null; address?: string | null },
): Promise<{ projectId: string } | "taken" | "missing" | null> {
  if (!isClientsStoreConfigured() || !key || !copy.resendId) return null;
  if (!has("copyIds")) return "missing";
  const add = async (): Promise<{ projectId: string } | "missing" | null> => {
    const { data, error } = await db().rpc("add_gmail_copy", {
      p_key: key,
      p_resend_id: copy.resendId,
      p_message_id: copy.messageId?.trim() || null,
      p_address: copy.address?.trim() || null,
    });
    if (missingFunction(error, /\badd_gmail_copy\b/) || missingColumn(error, laterColumns.copyIds.match)) {
      laterColumns.copyIds.present = false;
      return "missing";
    }
    if (error) throw error;
    const row = (Array.isArray(data) ? data[0] : data) as { project_id?: string } | null | undefined;
    return row?.project_id ? { projectId: row.project_id } : null;
  };
  const added = await add();
  if (added) return added;
  if (!(await findSendByKey(key))) return null;
  // The row may have been written after the add looked for it, by another copy
  // filed at the same moment. It is there now, so a second add is the answer.
  return (await add()) ?? "taken";
}

// Turns the gmail row under a key into the row a thread address filed (a
// reply+ or log+ copy of the same Gmail email, which reads To and Cc from
// the received headers): every column `row` names is written over the gmail
// row's, kind and project included, in one update guarded by kind gmail.
// The recipients, the Message-ID and the HTML are the thread path's alone,
// cleared where it wrote none, so the gmail row's list of every copy's
// recipient (Bcc'd people among them) never stays on a row the couple can
// see. Its copies' Message-IDs stay, so a reply naming any copy still finds
// it, and its Resend ids go, so their delivery events leave it alone. Answers
// the row's id, or null when no gmail row holds the key (any other row there
// means the email was filed already).
export async function fileOverGmail(key: string, row: NewMessage): Promise<string | null> {
  if (!isClientsStoreConfigured() || !key || !has("copyIds")) return null;
  const update = () =>
    db()
      .from(TABLE)
      .update({
        ...messageColumns(row),
        idempotency_key: key,
        to_addr: row.toAddr ?? null,
        message_id: row.messageId ?? null,
        resend_id: row.resendId ?? null,
        in_reply_to: row.inReplyTo ?? null,
        status_detail: row.statusDetail ?? null,
        ...(has("threadColumns") ? { cc_addr: row.ccAddr ?? null } : {}),
        ...(has("bodyHtml") ? { body_html: row.bodyHtml ?? null } : {}),
        copy_resend_ids: [],
      })
      .eq("idempotency_key", key)
      .eq("kind", "gmail")
      .select("id")
      .maybeSingle();
  let { data, error } = await update();
  if (laterColumnMissing(error)) {
    if (!has("copyIds")) return null;
    ({ data, error } = await update());
  }
  if (error) throw error;
  const id = (data as { id?: string } | null)?.id ?? null;
  if (id) await keepOwnWords(id, row);
  return id;
}

// The kinds the drafter learns from, and how many rows it reads at most.
const VOICE_SOURCES: MessageKind[] = ["compose", "relay", "imported", "gmail"];
const VOICE_LIMIT = 60;

// The owner's own recent writing to clients, newest first, for the email
// drafter to learn his voice from (src/lib/ai/voice-samples.ts redacts it),
// leaving out every project in `excludeIds` (the project drafted for, or
// every session of its booking), any email he took out, and any that didn't go
// to the client or the partner. One measured as it went
// (src/lib/ai/measure-sent.ts) gives its own words. One that wasn't, from
// before that or when it failed, counts only when nothing says it started
// from a template or an AI draft, and then for what no template says.
export async function listOwnerWriting(excludeIds: readonly string[] = [], limit = VOICE_LIMIT): Promise<VoiceRow[]> {
  if (!isClientsStoreConfigured()) return [];
  const excluded = [...new Set(excludeIds.filter(isRecordId))];
  const base = "id, sentAt:sent_at, client:client_records(client_name, partner_name, email, partner_email)";
  const rows = (columns: string) => {
    let q = db()
      .from(TABLE)
      .select(columns)
      .eq("direction", "out")
      .in("kind", VOICE_SOURCES)
      .in("status", WENT_OUT);
    if (excluded.length) q = q.filter("project_id", "not.in", `(${excluded.join(",")})`);
    if (has("ownWords")) q = q.eq("voice_skip", false);
    return q;
  };
  const newest = (q: ReturnType<typeof rows>) => q.order("sent_at", { ascending: false }).limit(limit);
  const measured = async () =>
    has("ownWords")
      ? newest(rows(`${base}, toAddr:to_addr, ownText:own_text${has("template") ? ", template" : ""}`).not("own_text", "is", null).neq("own_text", ""))
      : { data: [], error: null };
  const earlier = async () => {
    let q = rows(`${base}, toAddr:to_addr, bodyText:body_text`).not("body_text", "is", null);
    if (has("ownWords")) q = q.is("own_text", null);
    if (has("template")) q = q.is("template", null);
    if (has("aiDrafted")) q = q.eq("ai_drafted", false);
    return newest(q);
  };
  const read = () => Promise.all([measured(), earlier()]);
  let results = await read();
  // Each error is looked at, so a column missing from both is noted once.
  if (results.map((r) => laterColumnMissing(r.error)).includes(true)) results = await read();
  const error = results.find((r) => r.error)?.error;
  if (error) throw error;
  type Row = {
    id: string;
    sentAt: string;
    ownText?: string;
    bodyText?: string;
    toAddr?: string;
    template?: string | null;
    client: { client_name?: string; partner_name?: string; email?: string; partner_email?: string } | null;
  };
  return results
    .flatMap((r) => (r.data as unknown as Row[] | null) ?? [])
    .flatMap((r): VoiceRow[] => {
      const couple = addressesIn([r.client?.email, r.client?.partner_email].filter(Boolean).join(", "));
      if (!addressesIn(r.toAddr).some((a) => couple.includes(a))) return [];
      const text = r.ownText ?? unmeasuredWords(r.bodyText ?? "");
      if (!text) return [];
      return [
        {
          id: r.id,
          source: "sent",
          text,
          names: [r.client?.client_name, r.client?.partner_name].filter((n): n is string => !!n),
          template: r.template ?? undefined,
          at: r.sentAt,
        },
      ];
    })
    .sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""))
    .slice(0, limit);
}

// How much of its AI draft each email that used one kept, newest first, with
// the template it was for.
export async function listKeptShares(limit = 200): Promise<{ template?: string; keptShare: number }[]> {
  if (!isClientsStoreConfigured() || !has("ownWords")) return [];
  const read = () =>
    db()
      .from(TABLE)
      .select(has("template") ? "keptShare:kept_share, template" : "keptShare:kept_share")
      .eq("direction", "out")
      .in("status", WENT_OUT)
      .not("kept_share", "is", null)
      .order("sent_at", { ascending: false })
      .limit(limit);
  let { data, error } = await read();
  if (laterColumnMissing(error)) {
    if (!has("ownWords")) return [];
    ({ data, error } = await read());
  }
  if (error) throw error;
  return ((data as unknown as { template?: string | null; keptShare: number }[] | null) ?? []).map((r) => ({
    keptShare: r.keptShare,
    template: r.template ?? undefined,
  }));
}

// Takes one of his emails out of what the drafter learns from; the email
// itself stays on its thread. False when there's no such email, null when
// there's no column for it yet.
export async function skipForVoice(id: string): Promise<boolean | null> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return false;
  if (!has("ownWords")) return null;
  const { data, error } = await db()
    .from(TABLE)
    .update({ voice_skip: true })
    .eq("id", id)
    .eq("direction", "out")
    .in("kind", VOICE_SOURCES)
    .select("id")
    .maybeSingle();
  if (laterColumnMissing(error)) return null;
  if (error) throw error;
  return !!data;
}
