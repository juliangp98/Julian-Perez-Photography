// Stand-ins for Resend, the OpenAI-compatible AI provider, Twilio and the Vercel
// Blob API. The app under test reaches them through RESEND_BASE_URL,
// AI_BASE_URL, TWILIO_BASE_URL and VERCEL_BLOB_API_URL (see
// playwright.config.ts), so no spec can reach a real provider. Specs read what
// was sent from GET /__calls and steer replies with POST /__script; DELETE
// /__calls resets everything. The Blob stand-in keeps its files in memory,
// bytes included: POST /__blobs seeds them and GET /__blobs lists them, as a
// lookup answers them, without the bytes. Like the site's production store it
// is private: it refuses an upload that isn't `access: "private"`, and it
// answers a file's bytes only to a read that carries the suite's token
// (FAKE_BLOB_TOKEN, which playwright.config.ts passes).
import { createServer } from "node:http";

const PORT = Number(process.env.FAKE_PROVIDERS_PORT || 4010);
// With no token set, every file read is refused.
const BLOB_TOKEN = process.env.FAKE_BLOB_TOKEN ?? "";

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
    // tooLarge: models that answer 413, a request over their tokens per minute.
    // cutOff: models whose answer runs out of room before it begins (no text,
    // finish_reason "length"), as a model that spends its limit reasoning does.
    // blobDeleteFailures / blobHeadFailures / blobReadFailures: how many
    // upcoming Blob deletes, lookups or file reads answer 503. blobDelayMs: how
    // long each lookup and each read is held first.
    script: {
      replies: [], models: null, retired: [], rateLimited: [], tooLarge: [], cutOff: [], emailFailures: 0,
      blobDeleteFailures: 0, blobHeadFailures: 0, blobReadFailures: 0, blobDelayMs: 0,
    },
    // The Blob store's files, keyed by address, as a lookup answers them.
    blobs: new Map(),
    // Each file's bytes, under the same address, kept apart so no lookup,
    // listing or call record carries them.
    bytes: new Map(),
  };
}
let state = fresh();
// Ids carry this process's start time: like a real provider's, they're never
// reused, even by a later run against the same test store.
const RUN = Date.now().toString(36);
let seq = 0;

const notFound = [404, { statusCode: 404, name: "not_found", message: "Not found" }];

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

// An upload's pathname as stored: with a random suffix asked for, a run-unique
// one goes before the extension, as Blob's own does.
function storedPathname(pathname, suffix) {
  if (!suffix) return pathname;
  const tag = `${RUN}${++seq}`;
  const dot = pathname.lastIndexOf(".");
  return dot > pathname.lastIndexOf("/") ? `${pathname.slice(0, dot)}-${tag}${pathname.slice(dot)}` : `${pathname}-${tag}`;
}

const routes = [
  ["POST", /^\/emails$/, "resend", (body, headers) => {
    if (state.script.emailFailures > 0) {
      state.script.emailFailures--;
      return [503, { statusCode: 503, name: "internal_server_error", message: "Service unavailable" }];
    }
    const to = [].concat(body?.to ?? []);
    if (to.some((a) => String(a).endsWith("@fail.test"))) {
      return [422, { statusCode: 422, name: "validation_error", message: "The recipient was rejected." }];
    }
    const key = headers["idempotency-key"];
    if (key && state.idempotency.has(key)) return [200, { id: state.idempotency.get(key) }];
    const id = `fake-email-${RUN}-${++seq}`;
    state.emails.set(id, { ...body, id, created_at: new Date().toISOString(), last_event: "delivered" });
    if (key) state.idempotency.set(key, id);
    return [200, { id }];
  }],
  ["GET", /^\/emails$/, "resend", () => [200, { object: "list", has_more: false, data: [...state.emails.values()] }]],
  ["GET", /^\/emails\/receiving\/([^/]+)$/, "resend", (_, __, [id]) =>
    state.inbound.has(id) ? [200, { object: "email", ...state.inbound.get(id) }] : notFound],
  ["GET", /^\/emails\/([^/]+)$/, "resend", (_, __, [id]) =>
    state.emails.has(id) ? [200, { object: "email", ...state.emails.get(id) }] : notFound],
  ["GET", /^\/domains$/, "resend", () =>
    [200, { object: "list", data: [{ id: "fake-domain", name: "example.test", status: "verified" }] }]],
  ["GET", /^\/models$/, "ai", () => [200, { object: "list", data: state.script.models ?? DEFAULT_MODELS }]],
  ["POST", /^\/chat\/completions$/, "ai", (body) => {
    if (state.script.retired.includes(body?.model)) {
      return [404, { error: { message: `The model \`${body.model}\` has been decommissioned.`, type: "invalid_request_error", code: "model_decommissioned" } }];
    }
    if (state.script.rateLimited.includes(body?.model)) {
      return [429, { error: { message: `Rate limit reached for model \`${body.model}\`.`, type: "tokens", code: "rate_limit_exceeded" } }];
    }
    if (state.script.tooLarge.includes(body?.model)) {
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
  }],
  ["POST", /^\/2010-04-01\/Accounts\/[^/]+\/Messages\.json$/, "twilio", (body) =>
    String(body?.To ?? "").endsWith("0000")
      ? [400, { code: 21211, message: "The 'To' number is not a valid phone number." }]
      : [201, { sid: `SMfake${RUN}${++seq}`, status: "queued", to: body?.To }]],
  // head(): GET ?url=<address>.
  // The state is taken before the hold, so a lookup held past a reset only
  // ever reads and counts down the state of the test that sent it.
  ["GET", /^\/blob$/, "blob", async (_, __, ___, query) => {
    const s = state;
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
    const pathname = storedPathname(String(query.pathname ?? ""), headers["x-add-random-suffix"] === "1");
    const host = `${headers["x-vercel-blob-store-id"]}.private.blob.vercel-storage.com`;
    const url = `https://${host}/${pathname.split("/").map(encodeURIComponent).join("/")}`;
    const record = blobRecord({
      url,
      pathname,
      size: body?.size ?? 0,
      contentType: headers["x-content-type"] ?? "application/octet-stream",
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

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  const query = Object.fromEntries(url.searchParams);
  const upload = req.method === "PUT" && url.pathname === "/blob/";
  // An upload's bytes go to its handler; the call records { size } as its body.
  const bytes = upload ? await readBytes(req).catch(() => Buffer.alloc(0)) : null;
  const body = upload ? { size: bytes.length } : await readBody(req).catch(() => null);

  if (url.pathname === "/__health") return reply(res, 200, { ok: true });
  if (url.pathname === "/__calls" && req.method === "DELETE") {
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
    state.calls.push({ provider, method, path: url.pathname, query, headers: req.headers, body });
    const [status, payload, headers] = await handle(body, req.headers, match.slice(1), query, bytes);
    return reply(res, status, payload, headers);
  }
  reply(res, 404, { error: `No fake for ${req.method} ${url.pathname}` });
}).listen(PORT, () => console.log(`[fake-providers] listening on :${PORT}`));
