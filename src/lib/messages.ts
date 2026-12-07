// The per-project message thread (client_messages): every email the site sends
// a client, its delivery status, replies that come back through the project's
// reply address, mail to julian@ filed by the Email Worker, and messages
// posted in the portal. Also the light read a thread email is built from
// (listThreadRows: the rows' ids, subjects and senders, and the project's
// people), the ids that tie a message to Julian's Gmail (the alert about it,
// or his original behind a relay), and the lookups that keep a send or a
// filing to once: by its idempotency key, or by the Message-ID of a send the
// site made. Server-only, service-role.

import "server-only";
import { randomBytes } from "node:crypto";
import { db, isClientsStoreConfigured, isRecordId, normalizeEmail, openProjectFor } from "@/lib/clients";
import type { SentEmail } from "@/lib/next-step";
import {
  canConfirm,
  CLIENT_VISIBLE,
  isConversation,
  visibleToClient,
  wentOutWritten,
} from "@/lib/message-visibility";
import { missingColumn } from "@/lib/missing-column";
import { addressOf, cleanMessageId } from "@/lib/email/inbound";
import { SITE_SENDS, type ThreadPeople, type ThreadPerson, type ThreadRow } from "@/lib/email/thread-mail";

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
  | "direct";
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
};

const SELECT_BASE =
  "id, projectId:project_id, direction, channel, kind, fromAddr:from_addr, toAddr:to_addr, subject, bodyText:body_text, resendId:resend_id, messageId:message_id, inReplyTo:in_reply_to, status, statusDetail:status_detail, attachments, sentAt:sent_at";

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
const laterColumns = {
  template: { present: true, match: /\btemplate\b/ },
  aiDrafted: { present: true, match: /\bai_drafted\b/ },
  threadColumns: { present: true, match: /\b(owner_message_id|owner_resend_id|cc_addr|single_sender)\b/ },
};
const has = (column: keyof typeof laterColumns) => laterColumns[column].present;
const THREAD_COLUMNS =
  ", ccAddr:cc_addr, ownerMessageId:owner_message_id, ownerResendId:owner_resend_id, singleSender:single_sender";
const select = () =>
  SELECT_BASE +
  (has("template") ? ", template" : "") +
  (has("aiDrafted") ? ", aiDrafted:ai_drafted" : "") +
  (has("threadColumns") ? THREAD_COLUMNS : "");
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

// An email as the next-step rules count it (sentTemplates): one that went
// out, or one the client marked as spam, which arrived.
export function sentEmail(
  m: Pick<ClientMessage, "direction" | "kind" | "status" | "template" | "subject" | "sentAt">,
): SentEmail {
  return {
    direction: m.direction,
    template: m.template,
    subject: m.subject,
    sentAt: m.sentAt,
    wentOut: wentOutWritten(m) || (m.direction === "out" && m.status === "complained"),
  };
}

// The outgoing emails of these projects, by project id, as the rules count
// them. Only what the rules read is selected.
export async function listSentEmails(projectIds: string[]): Promise<Map<string, SentEmail[]>> {
  const byProject = new Map<string, SentEmail[]>();
  const wanted = projectIds.filter(isRecordId);
  if (!isClientsStoreConfigured() || !wanted.length) return byProject;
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
  type Row = Pick<ClientMessage, "projectId" | "direction" | "kind" | "status" | "subject" | "sentAt" | "template">;
  for (const m of (data as unknown as Row[] | null) ?? []) {
    const list = byProject.get(m.projectId) ?? [];
    list.push(sentEmail(m));
    byProject.set(m.projectId, list);
  }
  return byProject;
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
};

// Records a message and returns the new row's id. A repeat of the same Resend
// id or idempotency key (a webhook retry, a double-submitted send) is ignored
// rather than duplicated, and returns null, so a caller can test the answer
// for "was it new".
export async function recordMessage(m: NewMessage): Promise<string | null> {
  if (!isClientsStoreConfigured()) return null;
  let { data, error } = await insertMessage(m);
  if (laterColumnMissing(error)) ({ data, error } = await insertMessage(m));
  if (error?.code === "23505") return null;
  if (error) throw error;
  return (data as { id?: string } | null)?.id ?? null;
}

function insertMessage(m: NewMessage) {
  const thread = has("threadColumns");
  return db().from(TABLE).insert({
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
  })
    .select("id")
    .maybeSingle();
}

// A project's thread, oldest first. The client's view (`clientView`, with
// the address on the project) holds only what passed between them and Julian
// (src/lib/message-visibility.ts).
export async function listProjectMessages(
  projectId: string,
  opts: { clientView?: { email?: string } } = {},
): Promise<ClientMessage[]> {
  if (!isClientsStoreConfigured() || !isRecordId(projectId)) return [];
  const read = () => {
    let q = db().from(TABLE).select(select()).eq("project_id", projectId);
    if (opts.clientView) q = q.in("status", CLIENT_VISIBLE);
    return q.order("sent_at", { ascending: true });
  };
  let { data, error } = await read();
  if (laterColumnMissing(error)) ({ data, error } = await read());
  if (error) throw error;
  const messages = (data as unknown as ClientMessage[] | null) ?? [];
  const view = opts.clientView;
  return view ? messages.filter((m) => visibleToClient(m, view.email)) : messages;
}

export async function getMessage(id: string): Promise<ClientMessage | null> {
  if (!isClientsStoreConfigured()) return null;
  const read = () => db().from(TABLE).select(select()).eq("id", id).maybeSingle();
  let { data, error } = await read();
  if (laterColumnMissing(error)) ({ data, error } = await read());
  if (error) throw error;
  return (data as unknown as ClientMessage | null) ?? null;
}

// The thread as an email on it is built from: each row's ids, subject,
// sender and recipients (no bodies), oldest first, and the project's people.
export type ThreadRead = { rows: ThreadRow[]; people: ThreadPeople };

const THREAD_ROW_BASE =
  "id, direction, kind, channel, status, fromAddr:from_addr, toAddr:to_addr, subject, messageId:message_id, resendId:resend_id, idempotencyKey:idempotency_key, sentAt:sent_at, createdAt:created_at";
const THREAD_ROW_LATER = ", ccAddr:cc_addr, ownerMessageId:owner_message_id, singleSender:single_sender";
const threadRowSelect = () => THREAD_ROW_BASE + (has("threadColumns") ? THREAD_ROW_LATER : "");

const NO_PEOPLE: ThreadPeople = { client: { email: "" }, photographers: [] };

// The light read of a project's thread, once per send or alert. A project
// that isn't there reads as an empty thread with no people.
export async function listThreadRows(projectId: string): Promise<ThreadRead> {
  if (!isClientsStoreConfigured() || !isRecordId(projectId)) return { rows: [], people: NO_PEOPLE };
  const read = () =>
    db().from(TABLE).select(threadRowSelect()).eq("project_id", projectId).order("sent_at", { ascending: true });
  const [project, first] = await Promise.all([getThreadProject(projectId), read()]);
  let { data, error } = first;
  if (laterColumnMissing(error)) ({ data, error } = await read());
  if (error) throw error;
  return {
    rows: (data as unknown as ThreadRow[] | null) ?? [],
    people: project ? threadPeople(project) : NO_PEOPLE,
  };
}

// What confirming a held message writes on it.
const CONFIRMED = "Confirmed by you.";

// Confirms a held message is from who it names ("It's from …"): only incoming
// mail on this project held as unverified, a reply or mail to julian@, that
// canConfirm allows (one sender when it arrived, from the client's or a
// second photographer's stored address). It becomes "received", so it joins
// the conversation (or stays the owner's, for a photographer). Returns the
// updated row, or null when no held message matched.
export async function confirmMessage(projectId: string, messageId: string): Promise<ClientMessage | null> {
  if (!isClientsStoreConfigured() || !isRecordId(projectId) || !isRecordId(messageId)) return null;
  const [message, project] = await Promise.all([getMessage(messageId), getThreadProject(projectId)]);
  if (!message || !project || message.projectId !== projectId) return null;
  if (!canConfirm(message, threadPeople(project))) return null;
  const update = () => {
    let q = db()
      .from(TABLE)
      .update({ status: "received", status_detail: CONFIRMED })
      .eq("id", messageId)
      .eq("project_id", projectId)
      .eq("direction", "in")
      .eq("status", "unverified")
      .in("kind", ["reply", "direct"]);
    if (has("threadColumns")) q = q.or("kind.eq.direct,single_sender.is.true");
    return q.select(select()).maybeSingle();
  };
  let { data, error } = await update();
  if (laterColumnMissing(error)) ({ data, error } = await update());
  if (error) throw error;
  return (data as unknown as ClientMessage | null) ?? null;
}

// Delivery events arrive out of order (a `delivered` can follow a
// `delivery_delayed`); a final state is never walked back to an earlier one.
const FINAL: MessageStatus[] = ["delivered", "bounced", "complained", "failed"];

// Returns the message's project id when a thread message was updated.
export async function updateMessageStatus(
  resendId: string,
  status: MessageStatus,
  detail?: string,
): Promise<{ projectId: string; toAddr?: string } | null> {
  if (!isClientsStoreConfigured()) return null;
  let q = db()
    .from(TABLE)
    .update({ status, status_detail: detail ?? null })
    .eq("resend_id", resendId);
  if (!FINAL.includes(status)) q = q.not("status", "in", `(${FINAL.join(",")})`);
  const { data, error } = await q.select("projectId:project_id, toAddr:to_addr");
  if (error) throw error;
  return (data?.[0] as { projectId: string; toAddr?: string } | undefined) ?? null;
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

// The site's own sends to clients (compose, relay, confirmation or a legacy
// update) still at "sent" after `olderThanHours`, newest first: the daily
// check asks Resend what became of them, in case a webhook never arrived.
// Rows whose resend_id is a received email's id (incoming mail, held or
// released relays) are never asked about.
export async function listUnsettledSends(olderThanHours: number) {
  if (!isClientsStoreConfigured()) return [];
  const before = new Date(Date.now() - olderThanHours * 3_600_000).toISOString();
  const { data, error } = await db()
    .from(TABLE)
    .select("resendId:resend_id")
    .eq("direction", "out")
    .in("kind", SITE_SENDS)
    .eq("status", "sent")
    .not("resend_id", "is", null)
    .lt("sent_at", before)
    .order("sent_at", { ascending: false })
    .limit(50);
  if (error) throw error;
  return ((data as { resendId: string }[] | null) ?? []).map((r) => r.resendId);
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
  clientName?: string;
  projectName?: string;
  serviceType?: string;
  eventDate?: string;
  // The second photographers with portal access: each one's address and the
  // name the owner gave them, and the addresses alone.
  collaborators: { email: string; name?: string }[];
  collaboratorEmails: string[];
};

// What a thread's handling reads of its project.
const THREAD_SELECT =
  "id, email, status, clientName:client_name, projectName:project_name, serviceType:service_type, eventDate:event_date, collaborators, collaboratorEmails:collaborator_emails";
const threadProject = (data: unknown): ThreadProject | null => {
  if (!data) return null;
  const row = data as ThreadProject;
  return {
    ...row,
    collaborators: Array.isArray(row.collaborators) ? row.collaborators : [],
    collaboratorEmails: row.collaboratorEmails ?? [],
  };
};

// The people on a project as thread mail names them: the client (the
// record's email and client name) and the second photographers (each
// collaborator, with the name the owner gave them when there is one).
export function threadPeople(
  project: Pick<ThreadProject, "email" | "clientName" | "collaborators" | "collaboratorEmails">,
): ThreadPeople {
  const photographers = new Map<string, ThreadPerson>();
  for (const c of project.collaborators ?? []) {
    const email = typeof c?.email === "string" ? c.email.trim() : "";
    if (!email || photographers.has(addressOf(email))) continue;
    const name = typeof c.name === "string" ? c.name.trim() : "";
    photographers.set(addressOf(email), name ? { email, name } : { email });
  }
  for (const email of project.collaboratorEmails ?? []) {
    if (email && !photographers.has(addressOf(email))) photographers.set(addressOf(email), { email });
  }
  const clientName = project.clientName?.trim();
  return {
    client: clientName ? { email: project.email ?? "", name: clientName } : { email: project.email ?? "" },
    photographers: [...photographers.values()],
  };
}

export async function findProjectByReplyToken(token: string): Promise<ThreadProject | null> {
  if (!isClientsStoreConfigured() || !token) return null;
  const { data, error } = await db().from("client_records").select(THREAD_SELECT).eq("reply_token", token).maybeSingle();
  if (error) throw error;
  return threadProject(data);
}

export async function getThreadProject(id: string): Promise<ThreadProject | null> {
  if (!isClientsStoreConfigured() || !isRecordId(id)) return null;
  const { data, error } = await db().from("client_records").select(THREAD_SELECT).eq("id", id).maybeSingle();
  if (error) throw error;
  return threadProject(data);
}

// ── Mail to julian@ ──

// The project whose thread holds a message with one of these Message-IDs (the
// ones a reply names in In-Reply-To and References), the newest first: a
// message's own id, or the id that stands for it in Julian's Gmail (the alert
// about it, his original behind a relay), so a reply naming either finds its
// thread. Ids are kept as each provider gave them, with or without angle
// brackets. Before the owner's ids exist (laterColumns), only message_id is
// searched.
export async function findProjectByMessageIds(ids: string[]): Promise<ThreadProject | null> {
  if (!isClientsStoreConfigured() || !ids.length) return null;
  const variants = [...new Set(ids.flatMap((id) => [id, `<${id}>`]))];
  type Hit = { projectId: string; sentAt: string };
  const newest = async (column: "message_id" | "owner_message_id"): Promise<Hit[]> => {
    const { data, error } = await db()
      .from(TABLE)
      .select("projectId:project_id, sentAt:sent_at")
      .in(column, variants)
      .order("sent_at", { ascending: false })
      .limit(1);
    if (error && column === "owner_message_id" && laterColumnMissing(error)) return [];
    if (error) throw error;
    return (data as Hit[] | null) ?? [];
  };
  const [own, owner] = await Promise.all([
    newest("message_id"),
    has("threadColumns") ? newest("owner_message_id") : Promise.resolve([]),
  ]);
  const hit = [...own, ...owner].sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt))[0];
  return hit ? getThreadProject(hit.projectId) : null;
}

// The project mail from this address belongs to: their open one (any
// service, a lost lead's after the rest), else their newest of any status, so
// a past client's note still lands on their own thread.
export async function threadProjectForSender(email: string): Promise<ThreadProject | null> {
  if (!isClientsStoreConfigured() || !email) return null;
  const open = await openProjectFor<ThreadProject & { status?: string }>(THREAD_SELECT, email, undefined);
  if (open) return threadProject(open);
  const { data, error } = await db()
    .from("client_records")
    .select(THREAD_SELECT)
    .eq("email", normalizeEmail(email))
    .order("updated_at", { ascending: false })
    .limit(1);
  if (error) throw error;
  return threadProject(data?.[0]);
}

// The owner's own recent writing to clients (composed here, answered from
// Gmail, or filed from Gmail), newest first, leaving out what began as an AI
// draft so the drafter never learns from itself. The email drafter learns his
// voice from it; src/lib/ai/voice-samples.ts redacts it first.
export async function listOwnerWriting(
  excludeProjectId: string,
  limit = 12,
): Promise<{ bodyText: string; names: string[] }[]> {
  if (!isClientsStoreConfigured()) return [];
  const read = () => {
    let q = db()
      .from(TABLE)
      .select("bodyText:body_text, client:client_records(client_name, partner_name)")
      .eq("direction", "out")
      .in("kind", ["compose", "relay", "imported"])
      .in("status", ["sent", "delivered", "delayed"])
      .neq("project_id", excludeProjectId)
      .not("body_text", "is", null);
    if (has("aiDrafted")) q = q.eq("ai_drafted", false);
    return q.order("sent_at", { ascending: false }).limit(limit);
  };
  let { data, error } = await read();
  if (laterColumnMissing(error)) ({ data, error } = await read());
  if (error) throw error;
  type Row = { bodyText: string; client: { client_name?: string; partner_name?: string } | null };
  return ((data as unknown as Row[] | null) ?? []).map((r) => ({
    bodyText: r.bodyText,
    names: [r.client?.client_name, r.client?.partner_name].filter((n): n is string => !!n),
  }));
}
