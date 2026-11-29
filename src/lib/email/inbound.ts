// Reading mail that reaches the site: through a project's address on the
// inbound domain, reply+<token>@ (a reply in the thread) and log+<token>@ (the
// owner filing an old email from Gmail into the thread), and mail to julian@
// handed over by the Cloudflare Email Worker (src/app/api/email/direct): who
// sent it, whether Cloudflare's own check says so, and whether it's a list or
// a machine writing. Pure functions, no I/O.

import { createHash } from "node:crypto";

export function inboundDomain(): string | undefined {
  return process.env.RESEND_INBOUND_DOMAIN?.trim() || undefined;
}

export function replyAddress(token: string): string | undefined {
  const domain = inboundDomain();
  return domain ? `reply+${token}@${domain}` : undefined;
}

export function logAddress(token: string): string | undefined {
  const domain = inboundDomain();
  return domain ? `log+${token}@${domain}` : undefined;
}

// "Avery <Avery@Example.com>" → "avery@example.com". The address is the
// angle-bracketed one the line ends with, the one mail servers check, never
// one written into the display name ('"<julian@…>" <x@evil.test>').
export function addressOf(value: string): string {
  const inBrackets = value.match(/<([^<>]+)>\s*$/)?.[1];
  return (inBrackets ?? value).trim().toLowerCase();
}

// Whether a From line names a single mailbox: one "@" in all. A line with
// more (a second address, or one tucked into the display name or a comment)
// can make the address read here differ from the one the sender's domain was
// checked for, so it never counts as proof that mail is the owner's.
export function oneAddress(value: string): boolean {
  return (value.match(/@/g) ?? []).length === 1;
}

export function findThreadAddress(
  recipients: string[],
): { mode: "reply" | "log"; token: string } | null {
  const domain = inboundDomain()?.toLowerCase();
  if (!domain) return null;
  for (const r of recipients) {
    const m = addressOf(r).match(/^(reply|log)\+([a-z0-9]+)@(.+)$/);
    if (m && m[3] === domain) return { mode: m[1] as "reply" | "log", token: m[2] };
  }
  return null;
}

export function header(headers: Record<string, string> | null | undefined, name: string): string {
  if (!headers) return "";
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key ? String(headers[key]) : "";
}

// Every email the site sends carries this header, so one that comes back in
// (a loop through a forwarding rule, or an alert answered by an auto-reply)
// is recognised and never sent on.
export const SITE_MAIL_HEADER = "X-JPP-Sent-By";

export function isSiteMail(headers: Record<string, string> | null | undefined): boolean {
  return header(headers, SITE_MAIL_HEADER.toLowerCase()).trim().toLowerCase() === "site";
}

// The subject a client sees on Julian's answer from Gmail. Answering one of
// the site's own alerts ("New message on …", "[Held for review] …") would
// otherwise show them the alert's wording; the thread's own subject is used
// instead.
const PREFIXES = /^((re|fwd?):\s*)+/i;
export function answersAlert(subject?: string): boolean {
  return /^(new message on |\[held for review\])/i.test((subject ?? "").trim().replace(PREFIXES, ""));
}
export function clientSubject(ownerSubject: string | undefined, threadSubject?: string, projectName?: string): string {
  const subject = (ownerSubject ?? "").trim();
  if (subject && !answersAlert(subject)) return subject;
  const base = (threadSubject ?? "").trim().replace(PREFIXES, "") || projectName?.trim() || "Your project";
  return `Re: ${base}`;
}

// Out-of-office replies, bounces and list mail: recorded, never forwarded.
export function isAutomated(headers: Record<string, string> | null | undefined): boolean {
  const auto = header(headers, "auto-submitted").toLowerCase();
  if (auto && auto !== "no") return true;
  if (/^(bulk|junk|list|auto_reply)$/i.test(header(headers, "precedence").trim())) return true;
  return !!(header(headers, "x-autoreply") || header(headers, "x-autorespond"));
}

// Resend's own check of a received email, made when it arrived rather than
// read from the message's headers (which the sender writes), so it can't be
// forged: https://resend.com/docs/api-reference/emails/retrieve-received-email.
// Its DKIM result is "gray" when the mail is unsigned or signed by a domain
// other than the From domain.
export type ReceivedAuthentication = { spf?: string | null; dkim?: string | null; dmarc?: string | null };

// Whether that check says the mail really came from its From domain: DKIM
// signed by it, or DMARC passed. Required before a message claiming to be
// from the owner is relayed to a client, so the owner's address can't be
// spoofed into a thread. No result counts as not verified.
export function ownerVerified(auth: ReceivedAuthentication | null | undefined): boolean {
  return auth?.dkim === "pass" || auth?.dmarc === "pass";
}

// The new part of a reply, without the quoted history mail apps append.
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const cut = lines.findIndex(
    (line, i) =>
      /^On .+wrote:\s*$/.test(line) ||
      // Gmail wraps a long "On …, Name <addr> wrote:" over two lines.
      (/^On .+/.test(line) && /wrote:\s*$/.test(lines[i + 1] ?? "")) ||
      /^-{2,}\s*Original Message\s*-{2,}/i.test(line) ||
      /^-{5,}\s*Forwarded message/i.test(line) ||
      /^From: .+/.test(line) && /^(Sent|Date): /.test(lines[i + 1] ?? ""),
  );
  const kept = cut === -1 ? lines : lines.slice(0, cut);
  while (kept.length && /^\s*(>.*)?$/.test(kept[kept.length - 1])) kept.pop();
  return kept.join("\n").trim();
}

export type ForwardedMessage = { from: string; to?: string; date?: string; subject?: string; body: string };

// Gmail's forward format, one block per forwarded message:
//   ---------- Forwarded message ---------
//   From: Avery <avery@example.com>
//   Date: Mon, Nov 17, 2026 at 3:04 PM
//   Subject: Re: Your wedding
//   To: <julian@example.com>
//   (blank line, then the body)
export function parseForwarded(text: string): ForwardedMessage[] {
  const blocks = text.replace(/\r\n/g, "\n").split(/^-{5,}\s*Forwarded message\s*-{5,}\s*$/im).slice(1);
  return blocks.flatMap((block) => {
    const [head, ...rest] = block.replace(/^\n+/, "").split(/\n\s*\n/);
    const field = (name: string) => head.match(new RegExp(`^${name}:\\s*(.+)$`, "im"))?.[1]?.trim();
    const from = field("From");
    if (!from) return [];
    const date = field("Date")?.replace(/\s+at\s+/i, " ");
    const parsed = date ? new Date(date) : null;
    return [
      {
        from,
        to: field("To"),
        date: parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : undefined,
        subject: field("Subject"),
        body: stripQuoted(rest.join("\n\n")),
      },
    ];
  });
}

// ── Mail to julian@, handed over by the Email Worker ──

// The most the filing endpoint reads: Vercel refuses a larger request body.
export const DIRECT_MAX_BYTES = 4_500_000;

// Whether filing mail to julian@ is set up: the secret the Worker sends, long
// enough to be one.
export function mailFilingEnabled(): boolean {
  return (process.env.MAIL_FILING_SECRET?.trim().length ?? 0) >= 32;
}

// A domain from an address, or from "@domain" (DKIM's header.i), or a bare
// domain (SPF's smtp.mailfrom can be either).
function domainPart(value: string | undefined): string {
  const v = (value ?? "").trim().toLowerCase();
  return v.includes("@") ? (v.split("@").pop() ?? "") : v;
}

// Walks a header value outside its (comments) and "quoted strings", which an
// Authentication-Results value may carry anywhere and which never hold a
// result: `keep` gets each character that isn't inside one, and a false
// return stops the walk.
function walkBare(value: string, keep: (ch: string, at: number) => boolean | void): void {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (quoted) {
      if (ch === "\\") i++;
      else if (ch === '"') quoted = false;
      continue;
    }
    if (depth > 0) {
      if (ch === "\\") i++;
      else if (ch === "(") depth++;
      else if (ch === ")") depth--;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === "(") depth = 1;
    else if (keep(ch, i) === false) return;
  }
}

export type AuthSegment = { method: string; result: string; props: Record<string, string> };

// An Authentication-Results value (RFC 8601) read strictly: comments and
// quoted strings dropped, then split on ";". The first part names the server
// that wrote it; each later part is "method=result" and its
// "ptype.property=value" pairs, read only from where the part starts, so text
// planted elsewhere in it never counts.
export function authSegments(value: string): { authservId: string; segments: AuthSegment[] } {
  let bare = "";
  walkBare(value, (ch) => {
    bare += ch;
  });
  const [head = "", ...rest] = bare.split(";");
  const authservId = head.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  const segments = rest.flatMap((part): AuthSegment[] => {
    const m = part.trim().match(/^([a-z0-9-]+)\s*=\s*([a-z]+)(?:\s+([\s\S]*))?$/i);
    if (!m) return [];
    const props: Record<string, string> = {};
    for (const p of (m[3] ?? "").matchAll(/([a-z0-9-]+\.[a-z0-9-]+)\s*=\s*(\S+)/gi)) {
      const key = p[1].toLowerCase();
      if (!(key in props)) props[key] = p[2].toLowerCase();
    }
    return [{ method: m[1].toLowerCase(), result: m[2].toLowerCase(), props }];
  });
  return { authservId, segments };
}

// The Worker passes Cloudflare's result as it read it (`X-Auth-Results`).
// When the message carried more than one Authentication-Results header the
// values arrive joined with ", "; the first is Cloudflare's own (it prepends
// it), and any after it may be the sender's. The value is cut at its first
// comma outside a comment or quoted string (a result has no bare commas) and
// kept only when Cloudflare's receiving server wrote it.
export function cloudflareResults(value: string | null | undefined): string {
  const v = value ?? "";
  let end = v.length;
  walkBare(v, (ch, at) => {
    if (ch !== ",") return;
    end = at;
    return false;
  });
  const first = v.slice(0, end).trim();
  return authSegments(first).authservId === "mx.cloudflare.net" ? first : "";
}

// Whether Cloudflare's result says the mail really came from its From
// domain: the first DMARC result passed and names that domain (Cloudflare's
// always does, as header.from); or the first SPF result for the envelope
// sender (smtp.mailfrom; Cloudflare checks the server's name first, as
// smtp.helo) or any DKIM result passed for that domain or a parent of it. A
// message with more than one From header is never verified.
export function senderVerified(results: string, from: string, fromHeaderCount: number): boolean {
  const address = addressOf(from);
  const domain = domainPart(address);
  if (!results || !address.includes("@") || !domain || fromHeaderCount !== 1) return false;
  const { segments } = authSegments(results);
  const aligned = (d: string) => d.includes(".") && (d === domain || domain.endsWith(`.${d}`));
  const dmarc = segments.find((s) => s.method === "dmarc");
  if (dmarc?.result === "pass" && dmarc.props["header.from"] === domain) return true;
  const spf = segments.find((s) => s.method === "spf" && "smtp.mailfrom" in s.props);
  if (spf?.result === "pass" && aligned(domainPart(spf.props["smtp.mailfrom"]))) return true;
  return segments.some(
    (s) => s.method === "dkim" && s.result === "pass" && aligned(domainPart(s.props["header.d"] ?? s.props["header.i"])),
  );
}

// The Message-IDs a header names (In-Reply-To, References), without their
// angle brackets: the bracketed ones, else each word, keeping only what looks
// like an id.
export function messageIds(value: string | null | undefined): string[] {
  if (!value) return [];
  const bracketed = [...value.matchAll(/<([^<>\s]+)>/g)].map((m) => m[1]);
  const ids = bracketed.length ? bracketed : value.split(/[\s,]+/);
  return ids
    .map((id) => id.trim().replace(/^<|>$/g, ""))
    .filter((id) => id.includes("@") && id.length <= 250);
}

// A message's identity for filing it once: a hash of its Message-ID (the
// first one the header names, without brackets), so the same email handed
// over twice is one row. Undefined when it names none.
export function mailHash(messageId: string | null | undefined): string | undefined {
  const id = messageIds(messageId)[0];
  return id ? createHash("sha256").update(id).digest("hex").slice(0, 32) : undefined;
}

// The idempotency key of a mail filed on a project's thread.
export function mailKey(projectId: string, hash: string): string {
  return `mail-${projectId}-${hash}`;
}

// Mail from a list: a newsletter, a group, a marketing send. Never a client
// writing.
export function isListMail(headers: Record<string, string> | null | undefined): boolean {
  return !!(header(headers, "list-id") || header(headers, "list-unsubscribe") || header(headers, "list-post"));
}

// An address no person writes from: noreply@, mailer-daemon@, bounces@,
// notifications@ and the like (with any "-…" or "+…" after). Never info@,
// hello@ or contact@, which real clients use.
const MACHINE_LOCAL =
  /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer[-_.]?daemon|postmaster|bounces?|notifications?|newsletters?)([-+._].*)?$/;
export function isMachineSender(address: string): boolean {
  return MACHINE_LOCAL.test(addressOf(address).split("@")[0] ?? "");
}

// Whether a From line is plain enough that every mail reader takes the same
// address from it: no backslash escapes, no (comments), and angle brackets
// only around the one address it ends with. A line some reader could take
// differently ('\\"<a@x>" <b@y>', '(a) <b@y>', 'a@x (Name)') isn't filed.
export function plainFromLine(value: string): boolean {
  if (/[\\()]/.test(value)) return false;
  const opens = (value.match(/</g) ?? []).length;
  const closes = (value.match(/>/g) ?? []).length;
  if (opens === 0 && closes === 0) return true;
  return opens === 1 && closes === 1 && /<[^<>]+>\s*$/.test(value);
}

// Whether a From line names a single mailbox, counting the "@"s outside its
// quoted display name and comments: '"avery@outlook.com" <avery@outlook.com>'
// is one, 'a@x.test, b@y.test' two.
export function oneMailbox(value: string): boolean {
  let ats = 0;
  walkBare(value, (ch) => {
    if (ch === "@") ats++;
  });
  return ats === 1;
}

// A parsed message's headers (in order, repeats kept) as the record the
// helpers above read, the first of each name winning, with how many times
// each name appeared (a name written with stray spaces, "From :", counts as
// the same name).
export function headerRecord(list: { key: string; value: string }[]): {
  headers: Record<string, string>;
  counts: Record<string, number>;
} {
  const headers: Record<string, string> = {};
  const counts: Record<string, number> = {};
  for (const h of list) {
    const key = h.key.trim().toLowerCase();
    counts[key] = (counts[key] ?? 0) + 1;
    if (!(key in headers)) headers[key] = h.value;
  }
  return { headers, counts };
}

// A sender's display name as the site keeps it: control characters and runs
// of space collapsed, surrounding quotes and angle brackets dropped, at most
// 200 characters (the inquiry form's limit). Blank, or one holding an address
// (which would read as the sender's own wherever the name is shown), is null.
export function displayName(name: string | null | undefined): string | null {
  // Capped first, so no pattern below runs on a stranger's whole header.
  const clean = (name ?? "")
    .slice(0, 1000)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[<>]/g, "")
    .replace(/^["']+|["']+$/g, "")
    .trim()
    .slice(0, 200)
    .trim();
  if (!clean || clean.includes("@")) return null;
  return clean;
}
