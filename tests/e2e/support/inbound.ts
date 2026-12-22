import type { APIRequestContext } from "@playwright/test";
import { expect, FAKE_PROVIDERS_URL, type FakeCall, type Fakes } from "./fixtures";
import {
  addMessage,
  newProject,
  patchProject,
  readProject,
  seedPeople,
  type NewProjectOptions,
  type PeopleSeed,
  type SeededPeople,
} from "./test-store";
import { signedWebhook } from "./webhook-sign";
import { mailHash, mailKey } from "../../../src/lib/email/inbound";

// Mail arriving at a project's thread addresses, as Resend hands it over: a
// project with a thread to receive on, a received email seeded in the fake
// Resend the way its retrieve endpoint answers it (the bare address in
// `from`, the whole From line in `headers.from`, Resend's own verdict in
// `authentication`, the raw header block behind `raw.download_url`, and the
// files behind the attachments listing), and the signed webhook event that
// announces it. Every seed names its verdict; none is assumed.

// Stamped addresses for a partner or a Cc list, from test-store.ts, so a spec
// that reads mail helpers from here finds it too.
export { stampedAddress } from "./test-store";

// Addresses the suite's server knows (playwright.config.ts and the site's
// built-in settings).
export const OWNER = "owner@example.com"; // INQUIRY_TO, where alerts and notices go
export const ADMIN = "admin@example.com"; // ADMIN_EMAIL, one of the owner's own
export const JULIAN = "julian@julianperezphotography.com"; // the contact email and the client sender
export const ALERTS = "noreply@julianperezphotography.com"; // the alerts sender
export const INBOUND_DOMAIN = "in.example.test"; // RESEND_INBOUND_DOMAIN
export const WEBHOOK = "/api/email/webhook";

// Resend's verdicts on received mail. VERIFIED: signed by the From domain.
// GRAY: unsigned, or signed by another domain (a client's provider), with
// DMARC unread. FAILED: a signature that didn't hold. A null verdict (Resend
// made no check) is passed as null.
export const VERIFIED = { spf: "pass", dkim: "pass", dmarc: "pass" };
export const GRAY = { spf: "pass", dkim: "gray", dmarc: "gray" };
export const FAILED = { spf: "fail", dkim: "fail", dmarc: "fail" };
export type Verdict = { spf?: string; dkim?: string; dmarc?: string };

// The sends the fake Resend took for `to` (To only, as each send names it).
export const sentTo = (calls: FakeCall[], to: string) =>
  calls.filter((c) => c.method === "POST" && c.path === "/emails" && [c.body?.to].flat().includes(to));

// The bare addresses, in lower case and in order, that a send's field (a
// string or a list) or a row's to_addr / cc_addr (comma-joined, possibly
// with display names, as a filed row keeps the received To) names; [] for
// none.
export function recipientsOf(value: unknown): string[] {
  const text = [value ?? []].flat().map(String).join(", ");
  return (text.match(/[^\s<>,;"()]+@[^\s<>,;"()]+/g) ?? []).map((a) => a.toLowerCase());
}

// Who a send the fake Resend took names in To, Cc and Bcc, as lower-case
// lists ([] when the field is absent, as Cc is on a send with no Cc).
export const toOf = (call: FakeCall | undefined) => recipientsOf(call?.body?.to);
export const ccOf = (call: FakeCall | undefined) => recipientsOf(call?.body?.cc);
export const bccOf = (call: FakeCall | undefined) => recipientsOf(call?.body?.bcc);

// The sends the fake Resend took with `address` in Cc (compared in lower
// case), whatever it answered.
export const ccTo = (calls: FakeCall[], address: string) =>
  calls.filter(
    (c) => c.method === "POST" && c.path === "/emails" && ccOf(c).includes(address.trim().toLowerCase()),
  );

// The sends made under one idempotency key, whatever the fake answered.
export const sendsUnder = (calls: FakeCall[], key: string) =>
  calls.filter((c) => c.method === "POST" && c.path === "/emails" && c.headers["idempotency-key"] === key);

// The owner's notices about his own replies ("About your reply on …").
export const noticesTo = (calls: FakeCall[]) =>
  sentTo(calls, OWNER).filter((c) => String(c.body?.subject).startsWith("About your reply on"));

// The attachments listing reads the fake answered, for one received email or
// any.
export const listingCalls = (calls: FakeCall[], emailId?: string) =>
  calls.filter(
    (c) =>
      c.method === "GET" &&
      /^\/emails\/receiving\/[^/]+\/attachments$/.test(c.path) &&
      (!emailId || c.path === `/emails/receiving/${encodeURIComponent(emailId)}/attachments`),
  );

// The ids of a seeded email's files, in the order its listing answers them.
export const listedIds = (email: SeededEmail) => ((email.listing ?? []) as { id: string }[]).map((f) => f.id);

// The id the fake Resend gave a send.
export const responseId = (call: FakeCall | undefined) => (call?.response as { id?: string } | undefined)?.id;

export const headersOf = (call: FakeCall | undefined) => (call?.body?.headers ?? {}) as Record<string, string>;

// The footer lines an alert to the owner ends with, word for word: a form's
// alert answered on the project's reply address (replyPlus) or straight to
// whoever sent it (inquiryAlone, answersAlone), the lines held submissions
// add, and an alert in the couple's conversation (relay), which names who an
// answer reaches, after "Take <address> off first…" when the client answered
// a note about someone kept on the project.
export const FOOTER = {
  replyPlus: (everyone: string) => [
    `Reply to this email and it goes to ${everyone} from the studio address, on the thread.`,
    "To copy someone in, add them under Who gets the emails on the project first, then reply without Cc or Bcc. Gmail's Cc or Bcc would send them this whole email.",
  ],
  inquiryAlone: (name: string, assessment: boolean) => [
    `This inquiry isn't on a project, so replying goes straight to ${name} with this email quoted.`,
    ...(assessment ? ["Take the assessment out of the quote first."] : []),
  ],
  answersAlone: (name: string) => [`These answers aren't on a project, so replying goes straight to ${name}.`],
  // Added to the reply+ footer of answers held for review, and of a repeat
  // inquiry held for the owner.
  held: "They came without the link, so whoever sent them may not be who a reply reaches.",
  inquiryHeld: "It came without the link, so whoever sent it may not be who a reply reaches.",
  relay: (everyone: string, takeOff?: string) => [
    ...(takeOff ? [`Take ${takeOff} off first if they shouldn't get your answer.`] : []),
    `Reply to this email and it goes to ${everyone} from the studio address, on the thread.`,
  ],
};

// An alert's admin link to a project's thread, as its text part and its
// "Open the thread" link name it.
export const threadUrlOf = (origin: string, projectId: string) => `${origin}/admin/projects/${projectId}?tab=messages`;

// Where expectFooter looks, when it isn't a form alert's footer.
export type FooterCheck = {
  // The text part's tail, in place of a blank line and the footer lines.
  text?: string;
  // The thread's admin address (threadUrlOf): the text part ends
  // "\nOpen the thread: <url>\n" and the footer lines straight after it, as
  // an alert in the couple's conversation does.
  openThread?: string;
  // The HTML paragraphs to find in order, in place of the footer lines.
  html?: string[];
};

// Text as React writes it into HTML.
const asHtml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;");

// Whether an alert ends with these footer lines: the text part's tail (by
// default a blank line, then the lines; see FooterCheck), and the HTML's
// paragraphs in order. The footer ends the alert's own content: every admin
// link and the assessment come before it (the branded layout's sign-off
// follows).
export function expectFooter(alert: FakeCall | undefined, lines: string[], check: FooterCheck = {}) {
  const text = String(alert?.body?.text);
  const tail =
    check.text ??
    (check.openThread !== undefined
      ? `\nOpen the thread: ${check.openThread}\n${lines.join("\n")}`
      : `\n\n${lines.join("\n")}`);
  expect(text.endsWith(tail), text).toBe(true);
  const html = String(alert?.body?.html);
  const paragraphs = (check.html ?? lines).map((line) => `>${asHtml(line)}</p>`);
  let from = 0;
  for (const p of paragraphs) {
    const at = html.indexOf(p, from);
    expect(at, `${p} in the HTML`).toBeGreaterThan(-1);
    from = at + p.length;
  }
  const footerAt = html.indexOf(paragraphs[0]);
  expect(html.lastIndexOf("/admin/projects/"), "an admin link after the footer").toBeLessThan(footerAt);
  expect(html.lastIndexOf("AI assessment"), "the assessment after the footer").toBeLessThan(footerAt);
  // The old line about Gmail replies is gone.
  expect(html).not.toContain("A reply from Gmail");
}

export type Thread = SeededPeople & {
  id: string;
  email: string;
  name: string;
  // The opening send's Resend id, or "" when the thread was started without one.
  resendId: string;
  replyAddress: string;
  logAddress: string;
};

// A project with a thread: created as the owner (`request` is the signed-in
// adminRequest), then an opening email from Compose ("Opening note"), whose
// Reply-To is the project's reply address. With `opening: null` nothing is
// sent and the project gets a reply token of its own, so the thread has no
// subject yet. A `partner` ({ email, name? }) or `cc` list is written onto the
// project with seedPeople (trimmed, lower case) right after the create and
// before the opening, so the opening goes To the client and the partner with
// the Cc list, and no notice goes to the client. Pass stamped addresses
// (stampedAddress in test-store.ts), never fixed ones. The result carries
// them as stored: `partner` when one was given, `cc` ([] when none). `email`,
// `serviceType` and `eventDate` make a second project of one client, as a
// booking's sessions are; the client's address is a fresh one, the service
// weddings and the date unset unless given.
export async function startThread(
  request: APIRequestContext,
  fakes: Pick<Fakes, "calls">,
  opts: PeopleSeed & {
    clientName?: string;
    opening?: string | null;
    email?: string;
    serviceType?: string;
    eventDate?: string;
  } = {},
): Promise<Thread> {
  const email = opts.email ?? `e2e-thread-${Date.now()}@example.com`;
  const name = opts.clientName ?? "E2E Thread";
  const { serviceType = "weddings", eventDate } = opts;
  const created = await request.post("/api/admin/create-project", {
    data: { email, clientName: name, serviceType, ...(eventDate ? { eventDate } : {}), force: true },
  });
  const { id } = (await created.json()) as { id: string };
  expect(id, `creating the thread's project failed (${created.status()})`).toBeTruthy();
  const people = await seedPeople(id, { partner: opts.partner, cc: opts.cc });
  const opening = opts.opening === undefined ? "Opening note" : opts.opening;
  if (opening === null) {
    const token = `e2e${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    await patchProject(id, { reply_token: token });
    return { id, email, name, resendId: "", ...people, ...threadAddresses(token) };
  }
  const sent = await request.post("/api/admin/send-email", {
    data: { projectId: id, subject: opening, body: "Looking forward to it." },
  });
  expect(sent.status(), await sent.text()).toBe(200);
  const { id: resendId } = (await sent.json()) as { id: string };
  // Found by its id: another project of the client's may have written first.
  const call = sentTo(await fakes.calls("resend"), email).find((c) => responseId(c) === resendId);
  const replyAddress = String(call?.body?.reply_to);
  const token = replyAddress.match(/^reply\+([a-z0-9]+)@/)?.[1];
  expect(token, "the opening send had no reply address").toBeTruthy();
  expect((await readProject(id, "reply_token")).reply_token).toBe(token);
  return { id, email, name, resendId, ...people, ...threadAddresses(token!) };
}

const threadAddresses = (token: string) => ({
  replyAddress: `reply+${token}@${INBOUND_DOMAIN}`,
  logAddress: `log+${token}@${INBOUND_DOMAIN}`,
});

// A file on a received email: what the email and its attachments listing
// name, and its bytes (`text`, sent as base64 content). `listedType` is the
// type the listing gives when it differs from the email's own. `contentId`
// makes it a part the HTML can show inline (as cid:<id>, which the fake
// answers as a data: URI of its bytes unless asked for html_format=cid);
// `downloadStatus` makes its download answer that.
export type SeedFile = {
  id?: string;
  filename: string | null;
  text?: string;
  contentType?: string;
  listedType?: string;
  size?: number;
  contentId?: string;
  downloadStatus?: number;
};

export type Incoming = {
  // The From line as the sender wrote it. Resend's `from` (the event's and
  // the retrieve endpoint's) is its bare address unless `envelopeFrom` says
  // otherwise; the line itself is only in headers.from.
  from: string;
  envelopeFrom?: string;
  // Resend's own check of the sender, made on arrival; null when it made none.
  authentication: Verdict | null;
  text?: string | null;
  html?: string | null;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  receivedFor?: string[];
  subject?: string;
  // More header fields (Resend's headers object), beside from.
  headers?: Record<string, string>;
  // The Message-ID; a unique one unless given, none with null.
  messageId?: string | null;
  // The raw copy: its text (header block, blank line, body), none at all
  // (raw: null), or a download that answers `rawStatus`. Left out, the fake
  // makes it from the seed's own header fields.
  rawText?: string;
  raw?: null;
  rawStatus?: number;
  // The email's files, behind the attachments listing.
  files?: SeedFile[];
  // false: the files are on the email but the listing answers 404.
  listing?: false;
  // When it arrived (the event's created_at); now unless given.
  createdAt?: string;
  // Resend's id for this received email; a fresh one unless given (a second
  // Resend copy of the same message gets its own).
  id?: string;
};

export type SeededEmail = {
  id: string;
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  received_for: string[];
  subject: string;
  message_id: string | null;
  created_at: string;
  [field: string]: unknown;
};

const RUN = Date.now().toString(36);
let inboundSeq = 0;

// The bare address of a From line, as Resend's `from` gives it.
export const bare = (line: string) => (line.match(/<([^<>]+)>\s*$/)?.[1] ?? line).trim().toLowerCase();

// A fresh Message-ID, never reused by a later run against the same store.
export const freshMessageId = (tag = "reply") => `<${tag}-${RUN}-${++inboundSeq}@mail.example.com>`;

// Seeds a received email in the fake Resend for thread `p` (to its reply
// address unless `to` says otherwise) and returns it as seeded.
export async function seedInbound(fakes: Pick<Fakes, "inbound">, p: Pick<Thread, "replyAddress">, m: Incoming) {
  const seq = ++inboundSeq;
  const id = m.id ?? `in-${RUN}-${seq}`;
  const files = (m.files ?? []).map((f, i) => {
    const content = f.text !== undefined ? Buffer.from(f.text).toString("base64") : undefined;
    return {
      id: f.id ?? `att-${RUN}-${seq}-${i}`,
      filename: f.filename,
      size: f.size ?? (content ? Buffer.from(content, "base64").length : 0),
      content_type: f.contentType ?? "application/octet-stream",
      listed_type: f.listedType ?? f.contentType ?? "application/octet-stream",
      content_disposition: f.contentId ? "inline" : "attachment",
      content_id: f.contentId ?? null,
      content,
      downloadStatus: f.downloadStatus,
    };
  });
  const email: SeededEmail = {
    id,
    from: m.envelopeFrom ?? bare(m.from),
    to: m.to ?? [p.replyAddress],
    cc: m.cc ?? [],
    bcc: m.bcc ?? [],
    received_for: m.receivedFor ?? [],
    subject: m.subject ?? "Re: Opening note",
    text: m.text === undefined ? "" : m.text,
    html: m.html ?? null,
    headers: { from: m.from, ...(m.headers ?? {}) },
    authentication: m.authentication,
    message_id: m.messageId === undefined ? freshMessageId() : m.messageId,
    created_at: m.createdAt ?? new Date().toISOString(),
    // The email's own list of its parts, and (unless `listing` is false) the
    // listing behind it.
    attachments: files.map((f) => ({
      id: f.id,
      filename: f.filename,
      size: f.size,
      content_type: f.content_type,
      content_disposition: f.content_disposition,
      content_id: f.content_id,
    })),
    ...(m.listing === false
      ? {}
      : {
          listing: files.map((f) => ({
            id: f.id,
            filename: f.filename,
            size: f.size,
            content_type: f.listed_type,
            content_disposition: f.content_disposition,
            content_id: f.content_id,
            ...(f.content !== undefined ? { content: f.content } : {}),
            ...(f.downloadStatus ? { downloadStatus: f.downloadStatus } : {}),
          })),
        }),
    ...(m.rawText !== undefined ? { rawText: m.rawText } : {}),
    ...(m.raw === null ? { raw: null } : {}),
    ...(m.rawStatus ? { rawStatus: m.rawStatus } : {}),
  };
  await fakes.inbound(email);
  return email;
}

// The signed webhook event that announces a received email, as Resend sends
// it: the bare `from`, the envelope's recipients, and when it arrived.
export function receivedEvent(
  email: Pick<SeededEmail, "id" | "from" | "to"> & Partial<SeededEmail>,
  opts: { createdAt?: string } = {},
) {
  const at = opts.createdAt ?? email.created_at ?? new Date().toISOString();
  return {
    type: "email.received",
    created_at: at,
    data: {
      email_id: email.id,
      created_at: at,
      from: email.from,
      to: email.to,
      cc: email.cc ?? [],
      bcc: email.bcc ?? [],
      received_for: email.received_for ?? [],
      message_id: email.message_id ?? "",
      subject: email.subject ?? "",
      attachments: [],
    },
  };
}

// A delivery event (email.sent, email.delivered, email.bounced…) for a send,
// with the Message-ID Resend gave it when `messageId` is named. Resend sends
// one event per recipient (To, Cc and Bcc alike), naming that recipient alone
// in `to`: `to` is that address, as given (a list makes an event that names
// several, which Resend doesn't send). Left out, `to` is extra.to, else []
// (an event that names nobody), as before.
export function deliveryEvent(
  type: string,
  emailId: string,
  extra: Record<string, unknown> = {},
  to?: string | string[],
) {
  return {
    type,
    created_at: new Date().toISOString(),
    data: {
      email_id: emailId,
      created_at: new Date().toISOString(),
      from: "",
      to: [],
      subject: "",
      ...extra,
      ...(to !== undefined ? { to: [to].flat() } : {}),
    },
  };
}

// Posts a signed event to the webhook and expects `status` (200 unless said).
export async function postWebhook(request: APIRequestContext, event: unknown, status = 200) {
  const res = await request.post(WEBHOOK, signedWebhook(event));
  expect(res.status(), await res.text()).toBe(status);
  return res;
}

// Seeds a received email and posts its event; returns the email as seeded.
export async function receive(
  request: APIRequestContext,
  fakes: Pick<Fakes, "inbound">,
  p: Pick<Thread, "replyAddress">,
  m: Incoming,
  status = 200,
) {
  const email = await seedInbound(fakes, p, m);
  await postWebhook(request, receivedEvent(email), status);
  return email;
}

// The key a received email's row (or, with a prefix, its relay or notice)
// holds on a project, as the site makes it from the Message-ID.
export function receivedKey(projectId: string, messageId: string, prefix: "" | "relay-" | "notice-" = "") {
  const hash = mailHash(messageId);
  if (!hash) throw new Error(`No usable Message-ID in ${messageId}`);
  return `${prefix}${mailKey(projectId, hash)}`;
}

// An emailed inquiry as the Email Worker leaves one (newInquiry in
// src/lib/email/direct.ts), on a project made as the owner (`request` is the
// signed-in adminRequest): keyed by the email it came from (source_mail_id,
// the hash of its Message-ID), that email's words as its inquiry, and the
// email on the thread as its founding row (direct, in, received, from the
// client to julian@, under the project's own mail key for it). Its source
// stays the create route's, so it never counts toward the day's cap on
// emailed inquiries in the shared store. A `subject` of null leaves the
// email without one.
export type EmailInquiry = Awaited<ReturnType<typeof newProject>> & {
  messageId: string;
  key: string;
  rowId: string;
  subject: string | null;
  text: string;
};
export async function seedEmailInquiry(
  request: APIRequestContext,
  tag: string,
  opts: NewProjectOptions & { subject?: string | null; text?: string; sentAt?: string } = {},
): Promise<EmailInquiry> {
  const { subject: given, text: words, sentAt, ...project } = opts;
  const p = await newProject(request, tag, project);
  const messageId = freshMessageId("inquiry");
  const key = receivedKey(p.id, messageId);
  const subject = given === undefined ? "Wedding photography" : given;
  const text = words ?? "Are you free June 6, 2027 for our wedding? We'd love to see your pricing.";
  await patchProject(p.id, { source_mail_id: mailHash(messageId), inquiry_message: text });
  const rowId = await addMessage(p.id, {
    direction: "in",
    kind: "direct",
    status: "received",
    fromAddr: `${p.name} <${p.email}>`,
    toAddr: JULIAN,
    subject: subject ?? undefined,
    messageId,
    idempotencyKey: key,
    singleSender: true,
    body: text,
    sentAt,
  });
  return { ...p, messageId, key, rowId, subject, text };
}

// Records the Message-ID Resend gave a send (email.sent), as its event does,
// for the recipient `to` names when given (deliveryEvent's `to`).
export async function noteSent(request: APIRequestContext, resendId: string, messageId: string, to?: string) {
  await postWebhook(request, deliveryEvent("email.sent", resendId, { message_id: messageId }, to));
}

// A send under `key` that the fake Resend already took with another body, so
// the site's next send under it is answered 409 invalid_idempotent_request.
export async function takeKey(key: string) {
  const res = await fetch(`${FAKE_PROVIDERS_URL}/emails`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({ from: "e2e@example.test", to: "e2e@example.test", subject: "Another body", text: "Not the same." }),
  });
  expect(res.status).toBe(200);
}
