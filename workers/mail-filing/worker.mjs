// The Cloudflare Email Worker on julian@'s Email Routing rule. Every message
// goes on to Julian's Gmail first, exactly as the plain forwarding rule did,
// so Gmail never depends on anything after it. Then the message is handed to
// the site (/api/email/direct), which files it on the sender's project
// thread. Filing never stops the forward: any failure there is logged and
// reported to Sentry, with no address, subject or body in either.
//
// Settings: SITE_URL and SENTRY_DSN (wrangler.toml), and the secrets
// FORWARD_TO (the Gmail address) and FILING_SECRET (the site's
// MAIL_FILING_SECRET). Plain JS with no dependencies: it only reads, forwards
// and posts; the site does the parsing.

// The most of a message handed over: Vercel refuses a request body over 4.5
// MB (the site's DIRECT_MAX_BYTES), and a longer one is cut here and marked.
export const POST_LIMIT = 4_000_000;
const RETRY_AFTER_MS = 2_000;
const TIMEOUT_MS = 25_000;

// Up to `limit` bytes of the message, then the rest of the stream is let go,
// so a 25 MB email costs no more than a 4 MB one.
async function readUpTo(stream, limit) {
  const reader = stream.getReader();
  const chunks = [];
  let size = 0;
  while (size < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  await reader.cancel().catch(() => {});
  const out = new Uint8Array(Math.min(size, limit));
  let at = 0;
  for (const c of chunks) {
    const part = c.subarray(0, Math.min(c.byteLength, out.length - at));
    out.set(part, at);
    at += part.byteLength;
    if (at >= out.length) break;
  }
  return out;
}

// Cloudflare's own sender check, for a header: one line, ASCII, capped.
const headerSafe = (v) =>
  String(v)
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[^\x20-\x7e]/g, "?")
    .slice(0, 4000);

// One failure report to Sentry through its public envelope endpoint, with
// tags only. Never throws.
async function report(env, stage, status) {
  try {
    const dsn = new URL(env.SENTRY_DSN);
    const project = dsn.pathname.replace(/^\//, "");
    const id = crypto.randomUUID().replace(/-/g, "");
    const event = {
      event_id: id,
      timestamp: Date.now() / 1000,
      level: "warning",
      platform: "javascript",
      message: { formatted: `Mail filing failed at ${stage}` },
      tags: { route: "mail-filing", stage, status: String(status) },
    };
    const body = [
      JSON.stringify({ event_id: id, dsn: env.SENTRY_DSN, sent_at: new Date().toISOString() }),
      JSON.stringify({ type: "event" }),
      JSON.stringify(event),
    ].join("\n");
    await fetch(`${dsn.protocol}//${dsn.host}/api/${project}/envelope/?sentry_key=${dsn.username}&sentry_version=7`, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    // Reporting is best effort.
  }
}

async function post(env, body, headers) {
  const res = await fetch(`${env.SITE_URL}/api/email/direct`, {
    method: "POST",
    headers,
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  let reason = "";
  try {
    reason = (await res.json())?.reason ?? "";
  } catch {
    // Not every answer carries a reason.
  }
  return { status: res.status, reason };
}

const worth = (status) => status === 429 || status >= 500;

// Hands the message to the site: one retry after a network error, a timeout,
// a 429 or a 5xx. What happened, without any of the message.
async function file(message, env, body, truncated) {
  const headers = {
    Authorization: `Bearer ${env.FILING_SECRET}`,
    "Content-Type": "message/rfc822",
    "User-Agent": "jpp-mail-filing/1",
    "X-Envelope-To": headerSafe(message.to),
    "X-Raw-Size": String(message.rawSize),
  };
  const auth = message.headers.get("authentication-results");
  if (auth) headers["X-Auth-Results"] = headerSafe(auth);
  if (truncated) headers["X-Mail-Truncated"] = "1";

  let outcome;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, RETRY_AFTER_MS));
    try {
      outcome = await post(env, body, headers);
      if (!worth(outcome.status)) break;
    } catch (err) {
      outcome = { status: 0, reason: err?.name === "TimeoutError" ? "timeout" : "network" };
    }
  }
  return outcome;
}

export const mailFiling = {
  async email(message, env) {
    // 1. On to Gmail, whatever happens next.
    let forwardError;
    if (env.FORWARD_TO) {
      try {
        await message.forward(env.FORWARD_TO);
      } catch (err) {
        forwardError = err;
      }
    } else {
      forwardError = new Error("FORWARD_TO is not set");
    }
    const forwarded = forwardError ? "failed" : "ok";

    // 2. Then to the site.
    if (!env.SITE_URL || !env.FILING_SECRET) {
      console.log(JSON.stringify({ forwarded, filed: "not-configured" }));
    } else {
      let body;
      try {
        body = await readUpTo(message.raw, POST_LIMIT);
      } catch {
        console.log(JSON.stringify({ forwarded, filed: "read-failed" }));
        if (env.SENTRY_DSN) await report(env, "read", 0);
      }
      if (body) {
        const outcome = await file(message, env, body, message.rawSize > POST_LIMIT);
        console.log(JSON.stringify({ forwarded, status: outcome.status, reason: outcome.reason }));
        if (!(outcome.status >= 200 && outcome.status < 300) && env.SENTRY_DSN) {
          await report(env, "post", outcome.status);
        }
      }
    }

    // 3. A failed forward still fails the delivery, so Email Routing says so
    // rather than the email vanishing.
    if (forwardError) throw forwardError;
  },
};

export default mailFiling;
