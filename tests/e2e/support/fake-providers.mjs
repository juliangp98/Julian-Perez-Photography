// Stand-ins for Resend, the OpenAI-compatible AI provider, Twilio, the Vercel
// Blob API and Studio. The app under test reaches them through RESEND_BASE_URL,
// AI_BASE_URL, TWILIO_BASE_URL, VERCEL_BLOB_API_URL and SANITY_API_HOST (see
// playwright.config.ts, and playwright.public.config.ts for the last), so no
// spec can reach a real provider. Specs read what
// was sent from GET /__calls (each call with the answer it got) and steer
// replies with POST /__script; DELETE /__calls resets everything. The Blob
// stand-in keeps its files in memory, bytes included: POST /__blobs seeds them
// and GET /__blobs lists them, as a lookup answers them, without the bytes.
// Like the site's production store it is private: it refuses an upload that
// isn't `access: "private"`, and it answers a file's bytes only to a read that
// carries the suite's token (FAKE_BLOB_TOKEN, which playwright.config.ts
// passes). It lists a folder a page at a time, in path order, as Blob's list
// does, and refuses an upload of a type its client token doesn't allow.
//
// Resend's received mail: POST /__inbound seeds a received email as GET
// /emails/receiving/:id answers it, plus fields only the stand-in reads:
//   listing    its files as the attachments listing answers them (id,
//              filename, content_type, size, content_id, content_disposition)
//              and `content`, each file's bytes as base64, which the file's
//              download_url serves; `downloadStatus` makes one download
//              answer that status instead. With no `listing`, the listing
//              answers 404. `attachments`, when left out, is made from it.
//   rawText    the message's raw text (its header block, a blank line, a
//              body), which raw.download_url serves, honouring Range. Left
//              out, it is made from the seed's own From, To, Cc, Subject,
//              Message-ID and headers. `raw: null` seeds an email with no raw
//              copy; `rawStatus` makes the raw download answer that status.
// As Resend's does, the retrieve endpoint answers the HTML's cid: references
// as data: URIs of the files they name, unless asked for html_format=cid.
// Sends with an idempotency key are kept by a hash of their body: the same key
// with the same body answers the first id, with another body 409
// invalid_idempotent_request, as Resend does.
//
// Resend's sends: each POST /emails is recorded with its whole body (to, cc,
// bcc, reply_to, headers, the text and the files), so specs read who a send
// named from GET /__calls. A send naming an @fail.test address in To, Cc or
// Bcc is refused 422, as a rejected recipient is, and so is one carrying a
// file whose name ends ".fail". GET /emails/:id answers a send as Resend's
// retrieve does, its last_event "delivered" unless script.lastEvents names
// another for that id ({ [emailId]: "bounced" }), as the daily check reads it,
// and its headers as one object (a send may give them as an object or as a
// list of { name, value }), but never its message_id, which Resend's get
// doesn't have. GET /emails lists the sends as Resend's list does: newest
// first, `limit` (20 unless given, at most 100) after the email `after`, with
// has_more, each row carrying its message_id (script.messageIds) and none of
// its html, text, headers or tags. script.createdAt ({ [emailId]: <ISO
// time> }) backdates an email in the get and the list (which keeps its order
// by it); script.emailGetFailures makes that many upcoming gets answer 500,
// script.emailGetStatus ({ status, name }) makes the next one answer that
// status and error name once (a 429 rate_limit_exceeded, a 404 not_found),
// script.failingGets names emails whose every get answers 500, and
// script.emailListFailures makes that many upcoming lists answer 500. A spec
// seeds Julian's mail from Gmail, which Resend's SMTP makes one email per
// recipient, by posting each copy to /emails itself (From julian@, no tags,
// Gmail's id in its headers).
//
// Studio's reads are answered by running the query the site sent over the
// documents in the JSON file FAKE_STUDIO_DOCS names. The file is read anew each
// time, so a spec can change what Studio holds. script.studioDown makes every
// read fail and script.studioDelayMs holds each one first; with
// script.studioPagesOnly the read a publish notice makes is left alone, so the
// pages can meet a Studio that's down or slow after the notice was taken.
// Without the variable there is no Studio here, and a read gets the 404 of any
// address with no stand-in.
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { askedOf, runQuery, STUDIO_READ } from "./studio-query.mjs";

const PORT = Number(process.env.FAKE_PROVIDERS_PORT || 4010);
// With no token set, every file read is refused.
const BLOB_TOKEN = process.env.FAKE_BLOB_TOKEN ?? "";
const STUDIO_DOCS_FILE = process.env.FAKE_STUDIO_DOCS;

const DEFAULT_MODELS = [
  { id: "openai/gpt-oss-120b", context_window: 131072 },
  { id: "qwen/qwen3-32b", context_window: 131072 },
  { id: "llama-3.1-8b-instant", context_window: 131072 },
  { id: "qwen/qwen3.6-27b", context_window: 131072 },
  { id: "meta-llama/llama-guard-4-12b", context_window: 131072 },
  { id: "whisper-large-v3", context_window: 448 },
].map((m) => ({ object: "model", owned_by: m.id.split("/")[0], active: true, ...m }));

const DEFAULT_REPLY = "Subject: Draft from the test provider\n\nA reply from the test provider.";

function fresh() {
  return {
    calls: [],
    emails: new Map(),
    inbound: new Map(),
    idempotency: new Map(),
    // emailFailures: how many upcoming sends answer 503 (to exercise retries).
    // rateLimited: models that answer 429, as a busy model on Groq does.
    // tooLarge: models that answer 413, a request over their tokens per minute;
    // "*" stands for every model, for a test that mustn't depend on which
    // models the run's choice names.
    // cutOff: models whose answer runs out of room before it begins (no text,
    // finish_reason "length"), as a model that spends its limit reasoning does.
    // aiHold: each AI answer asked for while it's set waits for POST /__release.
    // aiDelayMs: how long each AI answer is held first, as a slow model's is.
    // smsDelayMs: how long each text's answer is held first (its sender may
    // give up on it meanwhile).
    // blobDeleteFailures / blobHeadFailures / blobReadFailures: how many
    // upcoming Blob deletes, lookups or file reads answer 503. blobDelayMs: how
    // long each lookup and each read is held first.
    // blobListPageSize: the most files one page of a Blob listing answers,
    // whatever its limit asks (0, no cap). blobListFailPage: the page of every
    // listing that answers 503 (1 is the first; 0, none).
    // receivingAttachmentFailures: how many upcoming attachment listings of a
    // received email answer 503. receivingAttachmentPageSize: the most
    // entries one listing page answers, whatever its limit asks (0, no cap),
    // so a few files take several pages.
    // messageIds: the message_id each row of GET /emails names. Off (false),
    // none, as before Resend has it; true, one made from the email's id; an
    // object, the id given for each email id (none for the rest).
    // emailSendDelayMs and emailGetDelayMs: how long each POST /emails, and
    // each GET /emails/:id, is held first.
    // lastEvents: the last_event GET /emails/:id answers for each email id,
    // in place of "delivered" (the rest answer "delivered"). Like every knob,
    // a script call that names it replaces the whole map.
    // createdAt: the created_at the get and the list answer for each email
    // id, in place of when it was sent.
    // emailGetFailures: how many upcoming GET /emails/:id answer 500.
    // emailGetStatus: { status, name } the next GET /emails/:id answers,
    // once, before any of emailGetFailures.
    // failingGets: email ids whose every GET /emails/:id answers 500, as an
    // email that keeps failing does.
    // emailListFailures: how many upcoming lists (GET /emails) answer 500.
    // studioDown: how every read of Studio fails, "" for not at all: "500" is
    // Studio's own error, and "dropped" cuts the connection with no answer.
    // studioDelayMs: how long each read of Studio is held first.
    // studioPagesOnly: the two above leave alone the read a publish notice
    // makes, the one read that names its kind as a parameter ($kind).
    script: {
      replies: [], models: null, retired: [], rateLimited: [], tooLarge: [], cutOff: [], aiDelayMs: 0, aiHold: false,
      smsDelayMs: 0, emailFailures: 0, emailSendDelayMs: 0,
      blobDeleteFailures: 0, blobHeadFailures: 0, blobReadFailures: 0, blobDelayMs: 0,
      blobListPageSize: 0, blobListFailPage: 0,
      receivingAttachmentFailures: 0, receivingAttachmentPageSize: 0, messageIds: false, emailGetDelayMs: 0,
      lastEvents: {}, createdAt: {}, emailGetFailures: 0, emailGetStatus: null, failingGets: [],
      emailListFailures: 0,
      studioDown: "", studioDelayMs: 0, studioPagesOnly: false,
    },
    // The Blob store's files, keyed by address, as a lookup answers them.
    blobs: new Map(),
    // Each file's bytes, under the same address, kept apart so no lookup,
    // listing or call record carries them.
    bytes: new Map(),
    // The AI answers being held until /__release (script.aiHold).
    held: [],
  };
}
let state = fresh();
// Ids carry this process's start time and a random tag: like a real
// provider's, they're never reused.
const RUN = `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
let seq = 0;

const notFound = [404, { statusCode: 404, name: "not_found", message: "Not found" }];
const resendUnavailable = () => [503, { statusCode: 503, name: "internal_server_error", message: "Service unavailable" }];
const resendStatus = (status) => [status, { statusCode: status, name: "application_error", message: `Answered ${status}` }];
const hashOf = (body) => createHash("sha256").update(JSON.stringify(body ?? null)).digest("hex");
// The stand-in's own address, as the app reached it, for the download links it
// hands out.
const originOf = (headers) => `http://${headers.host ?? `localhost:${PORT}`}`;
// A day ahead, as Resend's signed links expire.
const expiresAt = () => new Date(Date.now() + 86_400_000).toISOString();

// The fields only the stand-in reads, kept out of what the API answers.
const SEED_ONLY = ["listing", "rawText", "rawStatus"];

// A received email's raw text when the seed gives none: its own header
// fields, a blank line, then its text.
function madeRaw(email) {
  const own = Object.entries(email.headers ?? {});
  const named = (name) => own.some(([k]) => k.toLowerCase() === name);
  const lines = [];
  if (!named("from")) lines.push(`From: ${email.from ?? ""}`);
  if (!named("to")) lines.push(`To: ${[].concat(email.to ?? []).join(", ")}`);
  if (email.cc?.length && !named("cc")) lines.push(`Cc: ${[].concat(email.cc).join(", ")}`);
  if (!named("subject")) lines.push(`Subject: ${email.subject ?? ""}`);
  if (email.message_id && !named("message-id")) lines.push(`Message-ID: ${email.message_id}`);
  for (const [k, v] of own) lines.push(`${k}: ${v}`);
  return `${lines.join("\r\n")}\r\n\r\n${email.text ?? ""}`;
}

// A seeded file as the attachments listing answers it.
function listingEntry(origin, emailId, file) {
  const bytes = file.content ? Buffer.from(file.content, "base64") : Buffer.alloc(0);
  return {
    id: file.id,
    filename: file.filename ?? null,
    size: file.size ?? bytes.length,
    content_type: file.content_type ?? "application/octet-stream",
    content_disposition: file.content_disposition ?? "attachment",
    content_id: file.content_id ?? null,
    download_url: `${origin}/files/receiving/${encodeURIComponent(emailId)}/${encodeURIComponent(file.id)}`,
    expires_at: expiresAt(),
  };
}

// The Content-ID a cid: reference or a listing entry names: percent-decoded,
// without angle brackets, in lower case.
function contentIdOf(value) {
  let id = String(value ?? "");
  try {
    id = decodeURIComponent(id);
  } catch {
    // Left as written.
  }
  return id.trim().replace(/^<|>$/g, "").trim().toLowerCase();
}

// HTML with each cid: reference to one of the email's files written as a
// data: URI of its bytes, as Resend answers when html_format isn't "cid". A
// reference that names no file is left as it is.
function inlinedHtml(html, listing) {
  const byId = new Map(listing.filter((f) => f.content_id).map((f) => [contentIdOf(f.content_id), f]));
  return html.replace(/\bcid:([^"'\s<>)]+)/gi, (whole, id) => {
    const file = byId.get(contentIdOf(id));
    return file ? `data:${file.content_type ?? "application/octet-stream"};base64,${file.content ?? ""}` : whole;
  });
}

// A received email as GET /emails/receiving/:id answers it, its HTML keeping
// its cid: references only when `htmlFormat` is "cid".
function receivedEmail(origin, email, htmlFormat) {
  const answer = Object.fromEntries(Object.entries(email).filter(([k]) => !SEED_ONLY.includes(k)));
  const listing = Array.isArray(email.listing) ? email.listing : [];
  if (typeof answer.html === "string" && htmlFormat !== "cid") answer.html = inlinedHtml(answer.html, listing);
  if (answer.attachments === undefined) {
    answer.attachments = listing.map((f) => {
      const { id, filename, size, content_type, content_disposition, content_id } = listingEntry(origin, email.id, f);
      return { id, filename, size, content_type, content_disposition, content_id };
    });
  }
  if (!("raw" in email)) {
    answer.raw = { download_url: `${origin}/files/raw/${encodeURIComponent(email.id)}`, expires_at: expiresAt() };
  }
  return { object: "email", ...answer };
}

// A send's headers as Resend's get answers them: one object, whether the
// send gave an object or a list of { name, value }.
function headerObject(headers) {
  if (Array.isArray(headers)) {
    return Object.fromEntries(
      headers.filter((h) => h && typeof h.name === "string").map((h) => [h.name, String(h.value ?? "")]),
    );
  }
  return headers && typeof headers === "object" ? headers : undefined;
}

// A kept send as the get and the list read it: its headers as one object,
// and its created_at as script.createdAt backdates it.
function sentEmail(s, email) {
  const headers = headerObject(email.headers);
  return {
    ...email,
    ...(headers ? { headers } : {}),
    created_at: s.script.createdAt?.[email.id] ?? email.created_at,
  };
}

// A kept send as a row of the list: the fields Resend's list rows carry
// (recipients as lists), its message_id as script.messageIds says, and its
// last_event as the get reads it, never its html, text, headers or tags.
function listRow(s, email) {
  const { id, from, subject, created_at } = sentEmail(s, email);
  const list = (value) => (value === undefined || value === null ? null : [].concat(value));
  return {
    id,
    from,
    to: [].concat(email.to ?? []),
    cc: list(email.cc),
    bcc: list(email.bcc),
    reply_to: list(email.reply_to),
    subject,
    message_id: scriptedMessageId(s, id),
    created_at,
    last_event: s.script.lastEvents?.[id] ?? email.last_event,
    scheduled_at: null,
  };
}

// The message_id a row of the list names, as script.messageIds says.
function scriptedMessageId(s, id) {
  const ids = s.script.messageIds;
  if (ids === true) return `<${id}@fake-resend.test>`;
  if (ids && typeof ids === "object") return ids[id] ?? null;
  return null;
}

// The part of `bytes` a Range header ("bytes=0-65535") asks for, with the
// status and headers it's answered with.
function ranged(bytes, range, contentType) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(range ?? "").trim());
  if (!m || (!m[1] && !m[2])) {
    return [200, bytes, { "content-type": contentType, "content-length": String(bytes.length) }];
  }
  const total = bytes.length;
  const start = m[1] ? Number(m[1]) : Math.max(0, total - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
  if (start >= total || start > end) {
    return [416, Buffer.alloc(0), { "content-range": `bytes */${total}` }];
  }
  const part = bytes.subarray(start, end + 1);
  return [
    206,
    part,
    { "content-type": contentType, "content-length": String(part.length), "content-range": `bytes ${start}-${end}/${total}` },
  ];
}

// Blob API errors carry { error: { code, message } }; the library maps the code.
const blobError = (status, code, message) => [status, { error: { code, message } }];
const blobUnavailable = () =>
  blobError(503, "service_unavailable", "The blob service is currently not available. Please try again.");
const blobMissing = () => blobError(404, "not_found", "The requested blob does not exist");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The file at `address`, compared as a parsed address spells it, so a file
// seeded at an address written with a space matches the encoded path a read
// asks for.
function storedFile(s, address) {
  const exact = s.blobs.get(address);
  if (exact) return exact;
  const spelled = (url) => {
    try {
      const u = new URL(url);
      return `${u.host}${u.pathname}${u.search}`;
    } catch {
      return null;
    }
  };
  const wanted = spelled(address);
  return wanted ? [...s.blobs.values()].find((record) => spelled(record.url) === wanted) : undefined;
}

// One page of the files whose path starts with `prefix`, in path order, as
// Blob's list answers it: `limit` of them (1,000 unless given, and at most
// script.blobListPageSize when set) from the cursor, which names the page and
// where it starts.
function listedBlobs(s, { prefix = "", limit, cursor }) {
  const [page, start] = cursor ? cursor.split(":").map(Number) : [1, 0];
  if (s.script.blobListFailPage === page) return blobUnavailable();
  const all = [...s.blobs.values()]
    .filter((record) => record.pathname.startsWith(prefix))
    .sort((a, b) => (a.pathname < b.pathname ? -1 : 1));
  const cap = s.script.blobListPageSize > 0 ? s.script.blobListPageSize : 1000;
  const end = start + Math.min(cap, Math.max(1, Number(limit) || 1000));
  const hasMore = end < all.length;
  return [200, {
    blobs: all.slice(start, end).map(({ url, downloadUrl, pathname, size, uploadedAt, etag }) => ({
      url, downloadUrl, pathname, size, uploadedAt, etag,
    })),
    hasMore,
    ...(hasMore ? { cursor: `${page + 1}:${end}` } : {}),
  }];
}

// A seeded file's bytes: `body` as base64, or none.
function seededBytes(record) {
  if (record.body === undefined) return Buffer.alloc(0);
  if (typeof record.body !== "string") throw new Error("body must be a base64 string");
  return Buffer.from(record.body, "base64");
}

// A Blob file record as a lookup (head) answers it. A seeded record may leave
// fields out; its pathname defaults to the address's decoded path, and may be
// given as something else.
function blobRecord(record) {
  const { pathname } = new URL(record.url);
  const path = record.pathname ?? decodeURIComponent(pathname.slice(1));
  const name = path.split("/").at(-1);
  return {
    url: record.url,
    downloadUrl: record.downloadUrl ?? `${record.url}?download=1`,
    pathname: path,
    size: record.size ?? 0,
    contentType: record.contentType ?? "application/octet-stream",
    contentDisposition: record.contentDisposition ?? `attachment; filename="${name}"`,
    cacheControl: record.cacheControl ?? "public, max-age=2592000",
    uploadedAt: record.uploadedAt ?? new Date().toISOString(),
    etag: record.etag ?? `"fake-etag-${RUN}-${++seq}"`,
  };
}

// A suffix like Blob's own: 30 letters and digits, run-unique, since it holds
// the run's tag and a count between letters picked at random.
const SUFFIX_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
function randomSuffix() {
  const unique = `${RUN}Z${(++seq).toString(36)}Z`;
  const fill = Array.from(randomBytes(30), (b) => SUFFIX_CHARS[b % SUFFIX_CHARS.length]).join("");
  return `${unique}${fill}`.slice(0, 30);
}

// The type an upload is stored as: the one it names, else the one its name's
// extension stands for, as Blob works it out.
const TYPES = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif",
  heic: "image/heic", heif: "image/heif", pdf: "application/pdf", txt: "text/plain",
};
const uploadType = (named, pathname) =>
  named ?? TYPES[/\.([^./]+)$/.exec(pathname)?.[1].toLowerCase()] ?? "application/octet-stream";

// What an upload's client token carries (its allowedContentTypes, whether it
// asks for a random suffix), or nothing when the upload is sent with the
// site's own token.
function clientToken(authorization) {
  const token = /^Bearer (vercel_blob_client_\S+)$/.exec(String(authorization ?? ""))?.[1];
  if (!token) return {};
  try {
    const payload = Buffer.from(token.split("_")[4], "base64").toString().split(".")[1];
    return JSON.parse(Buffer.from(payload, "base64").toString());
  } catch {
    return {};
  }
}

// An upload's pathname as stored: with a random suffix asked for, one goes
// before the extension, as Blob's own does.
function storedPathname(pathname, suffix) {
  if (!suffix) return pathname;
  const tag = randomSuffix();
  const dot = pathname.lastIndexOf(".");
  return dot > pathname.lastIndexOf("/") ? `${pathname.slice(0, dot)}-${tag}${pathname.slice(dot)}` : `${pathname}-${tag}`;
}

// The AI provider's answer to one request, as the script steers it.
function completion(body) {
  if (state.script.retired.includes(body?.model)) {
    return [404, { error: { message: `The model \`${body.model}\` has been decommissioned.`, type: "invalid_request_error", code: "model_decommissioned" } }];
  }
  if (state.script.rateLimited.includes(body?.model)) {
    return [429, { error: { message: `Rate limit reached for model \`${body.model}\`.`, type: "tokens", code: "rate_limit_exceeded" } }];
  }
  if (state.script.tooLarge.includes(body?.model) || state.script.tooLarge.includes("*")) {
    return [413, { error: { message: `Request too large for model \`${body.model}\` on tokens per minute (TPM).`, type: "tokens", code: "rate_limit_exceeded" } }];
  }
  if (state.script.cutOff.includes(body?.model)) {
    return [200, {
      id: `fake-chat-${RUN}-${++seq}`,
      object: "chat.completion",
      model: body?.model,
      choices: [{ index: 0, message: { role: "assistant", content: "" }, finish_reason: "length" }],
    }];
  }
  const content = state.script.replies.length ? state.script.replies.shift() : DEFAULT_REPLY;
  return [200, {
    id: `fake-chat-${RUN}-${++seq}`,
    object: "chat.completion",
    model: body?.model,
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
  }];
}

const routes = [
  ["POST", /^\/emails$/, "resend", async (body, headers) => {
    if (state.script.emailSendDelayMs > 0) await sleep(state.script.emailSendDelayMs);
    if (state.script.emailFailures > 0) {
      state.script.emailFailures--;
      return resendUnavailable();
    }
    // Every recipient, To, Cc and Bcc alike.
    const recipients = [].concat(body?.to ?? [], body?.cc ?? [], body?.bcc ?? []);
    if (recipients.some((a) => String(a).trim().toLowerCase().endsWith("@fail.test"))) {
      return [422, { statusCode: 422, name: "validation_error", message: "The recipient was rejected." }];
    }
    const refused = [].concat(body?.attachments ?? []).find((f) => String(f?.filename ?? "").endsWith(".fail"));
    if (refused) {
      return [422, { statusCode: 422, name: "validation_error", message: `The attachment ${refused.filename} isn't allowed.` }];
    }
    const key = headers["idempotency-key"];
    const hash = hashOf(body);
    const seen = key ? state.idempotency.get(key) : undefined;
    if (seen && seen.hash !== hash) {
      return [409, {
        statusCode: 409,
        name: "invalid_idempotent_request",
        message: "Same idempotency key used with a different request payload. Change your idempotency key or payload.",
      }];
    }
    if (seen) return [200, { id: seen.id }];
    const id = `fake-email-${RUN}-${++seq}`;
    state.emails.set(id, { ...body, id, created_at: new Date().toISOString(), last_event: "delivered" });
    if (key) state.idempotency.set(key, { id, hash });
    return [200, { id }];
  }],
  // The list of sends: newest first by created_at (the later send first
  // when two share it), `limit` (20 unless given, at most 100) after the
  // email `after` (none after an email it doesn't have), and whether more
  // follow, unless script.emailListFailures says to fail first.
  ["GET", /^\/emails$/, "resend", (_, __, ___, query) => {
    if (state.script.emailListFailures > 0) {
      state.script.emailListFailures--;
      return [500, { statusCode: 500, name: "internal_server_error", message: "Internal server error" }];
    }
    const all = [...state.emails.values()]
      .map((email, i) => ({ row: listRow(state, email), i }))
      .sort((a, b) => Date.parse(b.row.created_at) - Date.parse(a.row.created_at) || b.i - a.i)
      .map(({ row }) => row);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const start = query.after ? all.findIndex((e) => e.id === query.after) + 1 : 0;
    if (query.after && start === 0) return [200, { object: "list", has_more: false, data: [] }];
    return [200, { object: "list", has_more: start + limit < all.length, data: all.slice(start, start + limit) }];
  }],
  ["GET", /^\/emails\/receiving\/([^/]+)$/, "resend", (_, headers, [id], query) =>
    state.inbound.has(id)
      ? [200, receivedEmail(originOf(headers), state.inbound.get(id), query.html_format)]
      : notFound],
  // The attachments listing: `limit` (20 unless given, at most 100, and at
  // most receivingAttachmentPageSize when set) after the file `after`, and
  // whether more follow.
  ["GET", /^\/emails\/receiving\/([^/]+)\/attachments$/, "resend", (_, headers, [id], query) => {
    if (state.script.receivingAttachmentFailures > 0) {
      state.script.receivingAttachmentFailures--;
      return resendUnavailable();
    }
    const email = state.inbound.get(id);
    if (!email || !Array.isArray(email.listing)) return notFound;
    const all = email.listing.map((f) => listingEntry(originOf(headers), id, f));
    const cap = state.script.receivingAttachmentPageSize > 0 ? state.script.receivingAttachmentPageSize : 100;
    const limit = Math.min(100, cap, Math.max(1, Number(query.limit) || 20));
    const start = query.after ? all.findIndex((f) => f.id === query.after) + 1 : 0;
    const data = all.slice(start, start + limit);
    return [200, { object: "list", has_more: start + limit < all.length, data }];
  }],
  // A received file's bytes, at the download_url its listing entry gives.
  ["GET", /^\/files\/receiving\/([^/]+)\/([^/]+)$/, "resend", (_, __, [emailId, fileId]) => {
    const email = state.inbound.get(decodeURIComponent(emailId));
    const file = Array.isArray(email?.listing)
      ? email.listing.find((f) => f.id === decodeURIComponent(fileId))
      : undefined;
    if (!file) return notFound;
    if (file.downloadStatus) return resendStatus(file.downloadStatus);
    const bytes = file.content ? Buffer.from(file.content, "base64") : Buffer.alloc(0);
    return [200, bytes, {
      "content-type": file.content_type ?? "application/octet-stream",
      "content-length": String(bytes.length),
    }];
  }],
  // A received email's raw copy, at raw.download_url, honouring Range.
  ["GET", /^\/files\/raw\/([^/]+)$/, "resend", (_, headers, [emailId]) => {
    const email = state.inbound.get(decodeURIComponent(emailId));
    if (!email || email.raw === null) return notFound;
    if (email.rawStatus) return resendStatus(email.rawStatus);
    const text = typeof email.rawText === "string" ? email.rawText : madeRaw(email);
    return ranged(Buffer.from(text, "utf8"), headers.range, "message/rfc822");
  }],
  // A sent email, its last_event as script.lastEvents names it, unless
  // script.emailGetStatus, emailGetFailures or failingGets says to fail
  // first. Like Resend's, it has no message_id. The state is taken before
  // the hold, so a read held past a reset only ever reads and counts down
  // the state of the test that sent it.
  ["GET", /^\/emails\/([^/]+)$/, "resend", async (_, __, [id]) => {
    const s = state;
    if (s.script.emailGetDelayMs > 0) await sleep(s.script.emailGetDelayMs);
    if (s.script.emailGetStatus) {
      const { status, name } = s.script.emailGetStatus;
      s.script.emailGetStatus = null;
      return [status, { statusCode: status, name: name ?? "application_error", message: `Answered ${status}` }];
    }
    const failing = Array.isArray(s.script.failingGets) && s.script.failingGets.includes(id);
    if (s.script.emailGetFailures > 0 || failing) {
      if (!failing) s.script.emailGetFailures--;
      return [500, { statusCode: 500, name: "internal_server_error", message: "Internal server error" }];
    }
    if (!s.emails.has(id)) return notFound;
    const email = sentEmail(s, s.emails.get(id));
    const lastEvent = s.script.lastEvents?.[id] ?? email.last_event;
    return [200, { object: "email", ...email, last_event: lastEvent }];
  }],
  ["GET", /^\/domains$/, "resend", () =>
    [200, { object: "list", data: [{ id: "fake-domain", name: "example.test", status: "verified" }] }]],
  ["GET", /^\/models$/, "ai", () => [200, { object: "list", data: state.script.models ?? DEFAULT_MODELS }]],
  // The answer is chosen, from the script as it stands when it's asked for,
  // before the hold, so one held past a reset never takes a later test's.
  ["POST", /^\/chat\/completions$/, "ai", async (body) => {
    const answer = completion(body);
    if (state.script.aiHold) await new Promise((release) => state.held.push(release));
    if (state.script.aiDelayMs > 0) await sleep(state.script.aiDelayMs);
    return answer;
  }],
  ["POST", /^\/2010-04-01\/Accounts\/[^/]+\/Messages\.json$/, "twilio", async (body) => {
    if (state.script.smsDelayMs > 0) await sleep(state.script.smsDelayMs);
    return String(body?.To ?? "").endsWith("0000")
      ? [400, { code: 21211, message: "The 'To' number is not a valid phone number." }]
      : [201, { sid: `SMfake${RUN}${++seq}`, status: "queued", to: body?.To }];
  }],
  // head(): GET ?url=<address>, and list(): GET ?prefix=&limit=&cursor=, on
  // the same path, told apart by the address a lookup always names.
  // The state is taken before the hold, so a lookup held past a reset only
  // ever reads and counts down the state of the test that sent it.
  ["GET", /^\/blob$/, "blob", async (_, __, ___, query) => {
    const s = state;
    if (query.url === undefined) return listedBlobs(s, query);
    if (s.script.blobDelayMs > 0) await sleep(s.script.blobDelayMs);
    if (s.script.blobHeadFailures > 0) {
      s.script.blobHeadFailures--;
      return blobUnavailable();
    }
    const record = s.blobs.get(query.url);
    return record ? [200, record] : blobMissing();
  }],
  // del(): POST /delete with { urls }.
  ["POST", /^\/blob\/delete$/, "blob", (body) => {
    if (state.script.blobDeleteFailures > 0) {
      state.script.blobDeleteFailures--;
      return blobUnavailable();
    }
    for (const url of [].concat(body?.urls ?? [])) {
      state.blobs.delete(url);
      state.bytes.delete(url);
    }
    return [200, {}];
  }],
  // put(): PUT /?pathname=<path>, the bytes as the body. They are kept with
  // the file; the call record holds only their count. Anything but private
  // access gets the answer production's private store gives.
  ["PUT", /^\/blob\/$/, "blob", (body, headers, _, query, bytes) => {
    if (headers["x-vercel-blob-access"] !== "private") {
      return blobError(
        400,
        "bad_request",
        "Cannot use public access on a private store. The store is configured with private access.",
      );
    }
    const type = uploadType(headers["x-content-type"], String(query.pathname ?? ""));
    const { allowedContentTypes: allowed, addRandomSuffix } = clientToken(headers.authorization);
    if (allowed && !allowed.includes(type)) {
      return blobError(400, "bad_request", `"contentType" "${type}" is not allowed`);
    }
    const pathname = storedPathname(String(query.pathname ?? ""), addRandomSuffix || headers["x-add-random-suffix"] === "1");
    const host = `${headers["x-vercel-blob-store-id"]}.private.blob.vercel-storage.com`;
    const url = `https://${host}/${pathname.split("/").map(encodeURIComponent).join("/")}`;
    const record = blobRecord({
      url,
      pathname,
      size: body?.size ?? 0,
      contentType: type,
    });
    state.blobs.set(url, record);
    state.bytes.set(url, bytes ?? Buffer.alloc(0));
    const { url: u, downloadUrl, contentType, contentDisposition, etag } = record;
    return [200, { url: u, downloadUrl, pathname, contentType, contentDisposition, etag }];
  }],
  // A private file's bytes: GET /object/<host>/<path>, which the site reads in
  // place of the file's own address, with the store's token. A wrong or
  // missing token gets 403. The state is taken before the hold, as a lookup's
  // is.
  ["GET", /^\/blob\/object\/([^/]+)(\/.*)$/, "blob", async (_, headers, [host, path]) => {
    const s = state;
    if (s.script.blobDelayMs > 0) await sleep(s.script.blobDelayMs);
    if (!BLOB_TOKEN || headers.authorization !== `Bearer ${BLOB_TOKEN}`) {
      return blobError(403, "forbidden", "Access denied, please provide a valid token for this resource.");
    }
    if (s.script.blobReadFailures > 0) {
      s.script.blobReadFailures--;
      return blobUnavailable();
    }
    const record = storedFile(s, `https://${host}${path}`);
    if (!record) return blobMissing();
    const bytes = s.bytes.get(record.url) ?? Buffer.alloc(0);
    return [200, bytes, { "content-type": record.contentType, "content-length": String(bytes.length) }];
  }],
  // A read of Studio. The client sends it as a GET, or as a POST of { query,
  // params } when the query is too long for an address. One that can't be run
  // is refused in Studio's shape, so the site's error says why. The answer goes
  // as bytes, which the call record only counts: every page reads the whole
  // price list. The script is taken before the hold, as a lookup's state is,
  // and the documents after it, as Studio would have them by then.
  ...(STUDIO_DOCS_FILE ? ["GET", "POST"] : []).map((method) => [method, STUDIO_READ, "studio", async (body, _, __, sent) => {
    const { studioDown, studioDelayMs, studioPagesOnly } = state.script;
    try {
      const { query, params } = method === "GET" ? askedOf(new URLSearchParams(sent)) : body;
      const steered = !(studioPagesOnly && params?.kind);
      if (steered && studioDelayMs > 0) await sleep(studioDelayMs);
      if (steered && studioDown === "dropped") return null;
      if (steered && studioDown === "500") {
        return [500, { statusCode: 500, error: "Internal Server Error", message: "Studio broke" }];
      }
      const result = await runQuery(JSON.parse(await readFile(STUDIO_DOCS_FILE, "utf8")), query, params);
      return [200, Buffer.from(JSON.stringify({ ms: 1, query, result })), { "content-type": "application/json" }];
    } catch (err) {
      return [400, { error: { type: "queryParseError", description: `The stand-in Studio couldn't answer: ${err.message}` } }];
    }
  }]),
];

async function readBytes(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function readBody(req) {
  const raw = (await readBytes(req)).toString("utf8");
  if (!raw) return null;
  const type = req.headers["content-type"] ?? "";
  if (type.includes("json")) return JSON.parse(raw);
  if (type.includes("x-www-form-urlencoded")) return Object.fromEntries(new URLSearchParams(raw));
  return raw;
}

// A JSON answer, or raw bytes with their own headers.
function reply(res, status, body, headers) {
  if (Buffer.isBuffer(body)) {
    res.writeHead(status, headers ?? {});
    return res.end(body);
  }
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body ?? {}));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  const query = Object.fromEntries(url.searchParams);
  const upload = req.method === "PUT" && url.pathname === "/blob/";
  // An upload's bytes go to its handler; the call records { size } as its body.
  const bytes = upload ? await readBytes(req).catch(() => Buffer.alloc(0)) : null;
  const body = upload ? { size: bytes.length } : await readBody(req).catch(() => null);

  if (url.pathname === "/__health") return reply(res, 200, { ok: true });
  if (url.pathname === "/__release" && req.method === "POST") {
    state.held.splice(0).forEach((release) => release());
    return reply(res, 200, { ok: true });
  }
  if (url.pathname === "/__calls" && req.method === "DELETE") {
    // Nothing is left waiting on a state that's gone.
    state.held.splice(0).forEach((release) => release());
    state = fresh();
    return reply(res, 200, { ok: true });
  }
  if (url.pathname === "/__calls") {
    const provider = url.searchParams.get("provider");
    return reply(res, 200, state.calls.filter((c) => !provider || c.provider === provider));
  }
  if (url.pathname === "/__script" && req.method === "POST") {
    state.script = { ...state.script, ...body };
    return reply(res, 200, { ok: true });
  }
  if (url.pathname === "/__inbound" && req.method === "POST") {
    state.inbound.set(body.id, body);
    return reply(res, 200, { ok: true });
  }
  // Each seeded record may carry `body` (its bytes, base64) and `contentType`,
  // which a read answers with. Its size defaults to the bytes' length.
  if (url.pathname === "/__blobs" && req.method === "POST") {
    try {
      for (const record of [].concat(body ?? [])) {
        const seeded = seededBytes(record);
        state.blobs.set(record.url, blobRecord({ ...record, size: record.size ?? seeded.length }));
        state.bytes.set(record.url, seeded);
      }
    } catch (err) {
      return reply(res, 400, { error: `Couldn't seed a blob: ${err.message}` });
    }
    return reply(res, 200, { ok: true });
  }
  if (url.pathname === "/__blobs") return reply(res, 200, [...state.blobs.values()]);

  for (const [method, pattern, provider, handle] of routes) {
    const match = req.method === method && url.pathname.match(pattern);
    if (!match) continue;
    const call = { provider, method, path: url.pathname, query, headers: req.headers, body };
    state.calls.push(call);
    const answer = await handle(body, req.headers, match.slice(1), query, bytes);
    // None at all: the connection is cut, and the call stays unanswered.
    if (!answer) return res.destroy();
    const [status, payload, headers] = answer;
    // What it was answered, bytes counted rather than kept.
    call.status = status;
    call.response = Buffer.isBuffer(payload) ? { size: payload.length } : payload;
    return reply(res, status, payload, headers);
  }
  reply(res, 404, { error: `No fake for ${req.method} ${url.pathname}` });
});
// The specs' request contexts keep a socket open between calls. Node closes
// an idle one after 5 seconds, and a call sent just as it closes fails with
// "socket hang up" or ECONNRESET, so idle sockets are kept longer than any
// test runs. The header timeout has to stay above it.
server.keepAliveTimeout = 10 * 60_000;
server.headersTimeout = server.keepAliveTimeout + 1_000;
server.listen(PORT, () => console.log(`[fake-providers] listening on :${PORT}`));
