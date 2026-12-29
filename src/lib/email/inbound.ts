// Reading mail that reaches the site: through a project's address on the
// inbound domain, reply+<token>@ (a reply in the thread) and log+<token>@ (the
// owner filing an old email from Gmail into the thread), and mail to julian@
// handed over by the Cloudflare Email Worker (src/app/api/email/direct): who
// sent it and whether its From line names one sender, whether Resend's or
// Cloudflare's own check says so, whether it's a list or a machine writing,
// its new text without the quoted history, its files without the images
// embedded in its body, its sign-in links with their tokens taken out, and
// whether it still quotes one of the site's alerts, its text or its links.
// Also Julian's answer as it is relayed (relayNodes), the subject rules
// every thread email shares (the reply prefixes, the alerts' own subjects,
// the partner invite's), and whether an address is plain enough to save on a
// project or look one up by. Pure functions, no I/O.

import { createHash } from "node:crypto";
import { addressParser, decodeWords } from "postal-mime";
import { z } from "zod";
import { THIS_DATE_BEGINS } from "../date-check";
import { normalizeEmail, studioMoment } from "../field-format";
import {
  linkBeside,
  linkNode,
  mailTextParts,
  parseRich,
  textBlocks,
  wordsOf,
  type RichBlock,
  type RichInline,
  type RichNode,
} from "../rich-text";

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

// Whether a value is one bare address and nothing else, the way a project's
// partner and Cc list are saved: read as an address it is the same text the
// store would keep (normalizeEmail), a well-formed address by zod's rule, at
// most 254 characters, with none of " ( ) , ; : < > [ ] \ or whitespace
// inside. Every saved people address passes it, and a lookup by an address
// taken from mail skips one that doesn't, so no address can carry a filter's
// syntax into a query.
const NOT_PLAIN = /["(),;:<>[\]\\\s]/;
export function plainAddress(value: string): boolean {
  if (typeof value !== "string") return false;
  const address = normalizeEmail(value);
  if (!address || address.length > 254 || addressOf(value) !== address || NOT_PLAIN.test(address)) return false;
  return z.string().email().safeParse(address).success;
}

// Whether a received email's From line names one sender, the one its
// envelope names, so the address read here is the one the sender's domain
// was checked for. All of these hold:
//   - the line isn't JSON text (a header Resend passed on as a list);
//   - exactly one "@" stands outside its quoted strings and comments, the
//     one in the address it ends with (oneMailbox), both as it arrived and
//     once its encoded words are decoded (an encoded '"' or "(" can open a
//     quote or comment that hides an address in one form and not the other);
//   - every address in its display name or a comment is that same mailbox,
//     in any case ('"a@x" <a@x>' is one sender, 'Avery (a@old.x) <a@x>'
//     isn't);
//   - the address it ends with is the envelope's (`envelopeFrom`, Resend's
//     bare `from`, or the parser's for mail to julian@);
//   - a mail parser reading the line as it arrived finds exactly one
//     mailbox, that same one, and no group, and reading it decoded finds no
//     other mailbox (a quoted local part or a domain literal can hide a
//     second mailbox from the count above). Decoded, an encoded ":" in a name
//     reads as a group and an encoded "<…>" as an address with no "@"; both
//     are only part of the name, so neither counts;
//   - when the caller counted the message's From fields (countFromFields),
//     there was exactly one.
// It runs on the whole line as it arrived, never a cut of it.
export function singleSender(line: string, envelopeFrom: string, fromFields?: number): boolean {
  if (fromFields !== undefined && fromFields !== 1) return false;
  const raw = line.trim();
  if (!raw || raw.startsWith("[")) return false;
  const mailbox = addressOf(raw);
  if (!mailbox.includes("@") || mailbox !== addressOf(envelopeFrom)) return false;
  const decoded = decodeWords(raw);
  if (!oneMailbox(raw) || !oneMailbox(decoded)) return false;
  if (!addressTokens(decoded).every((token) => token === mailbox)) return false;
  const parsed = addressParser(raw);
  const only = parsed.length === 1 ? parsed[0] : undefined;
  if (!only || ("group" in only && only.group) || String(only.address ?? "").toLowerCase() !== mailbox) return false;
  return parsedMailboxes(decoded).every((address) => address === mailbox);
}

// Every mailbox a mail parser reads in a line, groups opened, in lower case.
function parsedMailboxes(line: string): string[] {
  return addressParser(line)
    .flatMap((entry) => ("group" in entry && entry.group ? entry.group : [entry]))
    .map((entry) => String(entry.address ?? "").toLowerCase())
    .filter((address) => address.includes("@"));
}

// The addresses a raw To or Cc header names ("Avery <a@x.com>, b@y.com"), in
// lower case and once each, read outside its "quoted" display names and
// (comments), so a name that only looks like an address never counts.
export function headerAddresses(value: string): string[] {
  let bare = "";
  walkBare(value, (ch) => {
    bare += ch;
  });
  const found = bare.match(/[^\s<>(),;:"\\[\]]+@[^\s<>(),;:"\\[\]]+/g) ?? [];
  return [...new Set(found.map((a) => a.toLowerCase()))];
}

// Every address-like piece of a header value (text on both sides of an "@"),
// in lower case, wherever it stands: brackets, quotes and comments are only
// separators here.
function addressTokens(value: string): string[] {
  return value
    .split(/[\s<>(),;:"\\[\]]+/)
    .filter((t) => t.indexOf("@") > 0 && t.lastIndexOf("@") < t.length - 1)
    .map((t) => t.toLowerCase());
}

// Where a raw message's header block ends: just past the line before its
// first blank line (LF or CRLF), or -1 when the bytes hold no blank line.
export function headerBlockEnd(bytes: Uint8Array): number {
  for (let i = 0; i < bytes.length - 1; i++) {
    if (bytes[i] === 10 && (bytes[i + 1] === 10 || (bytes[i + 1] === 13 && bytes[i + 2] === 10))) return i + 1;
  }
  return -1;
}

// How many From fields a message's header block holds: each line that
// starts with "From" and a colon (stray spaces before the colon count, as
// "From :"), not a folded line's continuation, up to the blank line that ends
// the block. A message with none, or with more than one, has no single sender.
export function countFromFields(headerBlock: string): number {
  let count = 0;
  for (const line of headerBlock.split(/\r?\n/)) {
    if (line === "") break;
    if (/^[ \t]/.test(line)) continue;
    if (/^from[ \t]*:/i.test(line)) count++;
  }
  return count;
}

// The first project thread address (reply+<token>@ or log+<token>@ on the
// inbound domain) among `recipients`, with its mode and token. `inbound` is
// the inbound domain, RESEND_INBOUND_DOMAIN unless a pure caller passes its
// own.
export function findThreadAddress(
  recipients: readonly string[],
  inbound: string | undefined = inboundDomain(),
): { mode: "reply" | "log"; token: string } | null {
  const domain = inbound?.trim().toLowerCase();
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
// is recognised and never sent on. Its presence is enough, whatever its value
// and wherever it stands: a copy with a second marker of another value (which
// Resend passes on as JSON text) is still the site's.
export const SITE_MAIL_HEADER = "X-JPP-Sent-By";

export function isSiteMail(headers: Record<string, string> | null | undefined): boolean {
  if (!headers) return false;
  const name = SITE_MAIL_HEADER.toLowerCase();
  return Object.keys(headers).some((k) => k.trim().toLowerCase() === name);
}

// The Resend tag on every email the site sends. The header above stays on
// the email itself, but Resend's sent side (the email.sent event, the get)
// never shows it, so the tag is how a send through the API is told apart
// from Julian's own mail from Gmail through Resend's SMTP, which carries none.
// The email check's test send tags itself `sent_by=check`.
export const SITE_SEND_TAG = { name: "sent_by", value: "site" } as const;

// The prefixes mail apps put before a subject on a reply or a forward, in
// the languages the studio's clients write in: Re, Fw and Fwd, AW (German),
// SV (Scandinavian) and RV (Spanish), any case, repeated ("RE: Fwd: Re: …").
export const SUBJECT_PREFIX = /^\s*(?:(?:re|fwd?|aw|sv|rv)\s*:\s*)+/i;

// A subject without its reply and forward prefixes, trimmed.
export function stripSubjectPrefixes(subject: string | null | undefined): string {
  return (subject ?? "").replace(SUBJECT_PREFIX, "").trim();
}

// A subject as two are compared: prefixes stripped, spaces collapsed, in
// lower case.
export function subjectKey(subject: string | null | undefined): string {
  return stripSubjectPrefixes(subject).replace(/\s+/g, " ").toLowerCase();
}

// How the site's own alerts to the owner begin their subjects. The alert
// writers build their subjects from these, and answersAlert reads them, so an
// answer to one never passes the alert's wording on to a client.
export const ALERT_SUBJECTS = {
  inquiry: "New inquiry: ",
  questionnaire: "New questionnaire: ",
  message: "New message on ",
  held: "[Held for review]",
} as const;

// Whether a subject answers one of the site's alerts: once its prefixes are
// stripped, it starts with an alert's subject, in any case.
export function answersAlert(subject?: string | null): boolean {
  const s = stripSubjectPrefixes(subject).toLowerCase();
  return Object.values(ALERT_SUBJECTS).some((alert) => s.startsWith(alert.toLowerCase()));
}

// The subject a client sees on Julian's answer from Gmail. Answering one of
// the site's own alerts would otherwise show them the alert's wording; the
// thread's own subject is used instead.
export function clientSubject(ownerSubject: string | undefined, threadSubject?: string, projectName?: string): string {
  const subject = (ownerSubject ?? "").trim();
  if (subject && !answersAlert(subject)) return subject;
  const base = stripSubjectPrefixes(threadSubject) || projectName?.trim() || "Your project";
  return `Re: ${base}`;
}

// How the partner's portal invite begins its subject ("Your client portal
// for <project>"). It records no thread row, so the partner's answer to it is
// recognised by this and never becomes the conversation's subject. Not one of
// ALERT_SUBJECTS: those also choose the subject of Julian's alerts and of his
// answers to the client, which stay as they are.
export const PARTNER_INVITE_SUBJECT = "Your client portal for ";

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

// What that check says about the sender: `pass` when the mail really came
// from its From domain (DKIM signed by it, or DMARC passed), otherwise `held`
// with the two results as Resend gave them, a missing one reading "none".
// Mail from someone the site knows (the owner, the client, a second
// photographer) is believed only on a pass. `full` is the received email as
// Resend's retrieve endpoint returns it; the SDK's types don't name the field.
export type SenderVerdict = { kind: "pass" } | { kind: "held"; dkim: string; dmarc: string };
export function senderVerdict(full: unknown): SenderVerdict {
  const auth = receivedAuthentication(full);
  if (auth?.dkim === "pass" || auth?.dmarc === "pass") return { kind: "pass" };
  return { kind: "held", ...authValues(full) };
}

function receivedAuthentication(full: unknown): ReceivedAuthentication | null | undefined {
  return full && typeof full === "object"
    ? (full as { authentication?: ReceivedAuthentication | null }).authentication
    : undefined;
}

// The DKIM and DMARC results of that check as the site reports them (a held
// message's detail, Sentry's tags): trimmed, in lower case, at most 32
// characters, "none" when missing.
export function authValues(full: unknown): { dkim: string; dmarc: string } {
  const auth = receivedAuthentication(full);
  const value = (v: string | null | undefined) => (typeof v === "string" && v.trim() ? v.trim().toLowerCase().slice(0, 32) : "none");
  return { dkim: value(auth?.dkim), dmarc: value(auth?.dmarc) };
}

// The new part of a reply, without the quoted history mail apps append. It
// is cut at the first of these, and everything below goes, a signature under
// the quote included:
//   - "On … wrote:" (Gmail, Apple Mail), on one line or wrapped over two, and
//     its Spanish ("El … escribió:") and Portuguese ("Em … escreveu:") forms;
//   - Outlook's "From:" block ("Sent:" or "Date:" below it) and its Spanish
//     form ("De:", then "Enviado:", "Enviado el:" or "Fecha:");
//   - "Original Message" and "Forwarded message" separators;
//   - with `alertsAddress` given (the site's alerts sender), a line in any
//     language that names it and has quoted lines (">") below, or two lines
//     that do between them, since that's the header above a quoted alert.
export function stripQuoted(text: string, alertsAddress?: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const cut = quoteCut(lines, alertsAddress);
  const kept = cut ? lines.slice(0, cut.at) : lines;
  while (kept.length && /^\s*(>.*)?$/.test(kept[kept.length - 1])) kept.pop();
  return kept.join("\n").trim();
}

// Where stripQuoted cuts, and whether the cut is a quote header with ">"
// lines below it (an attribution, or a header naming the alerts address)
// rather than a block or separator above an old message left unquoted.
function quoteCut(lines: string[], alertsAddress?: string): { at: number; header: boolean } | null {
  const alerts = alertsAddress ? addressOf(alertsAddress) : "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (attribution(line.normalize("NFC"), (lines[i + 1] ?? "").normalize("NFC"))) return { at: i, header: true };
    if (
      /^-{2,}\s*Original Message\s*-{2,}/i.test(line) ||
      /^-{5,}\s*Forwarded message/i.test(line) ||
      (/^From: .+/.test(line) && /^(Sent|Date): /.test(lines[i + 1] ?? "")) ||
      (/^De: .+/.test(line) && /^(Enviado(?: el)?|Fecha): /.test(lines[i + 1] ?? ""))
    ) {
      return { at: i, header: false };
    }
    if (alerts && namesAlertsAbove(lines, i, alerts)) return { at: i, header: true };
  }
  return null;
}

// Whether a reply was written inside or below its quoted history (answered
// inline, or under the quote): after a quote header's first quoted line, a
// line stands that isn't quoted, blank, an image's placeholder, or in a
// signature ("--" and below). stripQuoted keeps only the text above the
// quote, so such a reply's words aren't in it.
export function answeredInQuote(text: string, alertsAddress?: string): boolean {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const cut = quoteCut(lines, alertsAddress);
  if (!cut?.header) return false;
  const below = lines.slice(cut.at);
  const first = below.findIndex((line) => /^\s*>/.test(line));
  if (first < 0) return false;
  for (const line of below.slice(first + 1)) {
    if (/^--\s*$/.test(line)) return false;
    if (line.trim() && !/^\s*>/.test(line) && !placeholderLine(line)) return true;
  }
  return false;
}

// What stands for an image in the body of the email in its text: Gmail's
// "[image: photo.jpg]", with the link after it when the image is one, and
// Outlook's "[cid:image001.png@01DB…]".
const IMAGE_PLACEHOLDERS = /\[image: [^\]\n]*\](?:[ \t]*<[^<>\s]+>)?|\[cid:[^\]\n]*\]/gi;

// Whether a line holds nothing but such placeholders, one or several.
function placeholderLine(line: string): boolean {
  return !!line.trim() && !line.replace(IMAGE_PLACEHOLDERS, "").trim();
}

// Text with the token of every sign-in link in it replaced with "removed"
// (".../portal/verify?token=removed"), plain or percent-encoded inside a
// wrapper such as Outlook's Safe Links, so a reply that quotes a sign-in link
// never keeps a working one on the thread, in the portal or in an alert.
const SIGN_IN_TOKEN = /((?:portal|admin)(?:\/|%2F)verify(?:\?|%3F)token(?:=|%3D))[^\s"'<>()[\]&]+/gi;
export function withoutSignInTokens(text: string): string {
  return text.replace(SIGN_IN_TOKEN, "$1removed");
}

// Text without the lines that only stand for images in the body, so a reply
// whose own text is only those has none.
export function withoutImagePlaceholders(text: string): string {
  return text
    .split("\n")
    .filter((line) => !placeholderLine(line))
    .join("\n")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();
}

// "On … wrote:", "El … escribió:" or "Em … escreveu:" starting at this line,
// whole or wrapped onto the next (Gmail wraps a long one before the address).
const ATTRIBUTIONS: [RegExp, RegExp][] = [
  [/^On .+/, /wrote:\s*$/],
  [/^El .+/, /escribió:\s*$/],
  [/^Em .+/, /escreveu:\s*$/],
];
function attribution(line: string, next: string): boolean {
  return ATTRIBUTIONS.some(([start, end]) => start.test(line) && (end.test(line) || end.test(next)));
}

// Whether a quote header naming the alerts address starts at line `i`: the
// line names it, or it is wrapped from this line onto the next (this line
// ends with "<" or "(", the next starts with the address, or the address is
// split between the two), and the next line with anything on it after the
// header is quoted. When the next line starts with the address, this line
// counts as the header's start only if it reads like one: it has the date
// (a digit) and doesn't end a sentence, so the reply's own last line just
// above a header that starts with the address is kept.
function namesAlertsAbove(lines: string[], i: number, alerts: string): boolean {
  if (!alerts.includes("@")) return false;
  const line = lines[i].toLowerCase();
  const quotedAfter = (from: number) => {
    const next = lines.slice(from).find((l) => l.trim());
    return !!next && /^\s*>/.test(next);
  };
  if (line.includes(alerts)) return quotedAfter(i + 1);
  const next = (lines[i + 1] ?? "").toLowerCase();
  if (!line.trim() || /^\s*>/.test(line) || !next.trim()) return false;
  const headerStart = /\d/.test(line) && !/[.!?…]\s*$/.test(line);
  const wrapped =
    (next.includes(alerts) &&
      (/[<(]\s*$/.test(line) ||
        (headerStart && next.trimStart().replace(/^[(<"]+/, "").startsWith(alerts)))) ||
    (!next.includes(alerts) && `${line.trimEnd()}${next.trimStart()}`.includes(alerts));
  return wrapped && quotedAfter(i + 2);
}

export type ForwardedMessage = {
  from: string;
  to?: string;
  cc?: string;
  date?: string;
  subject?: string;
  body: string;
};

// Gmail's forward format, one block per forwarded message:
//   ---------- Forwarded message ---------
//   From: Avery <avery@example.com>
//   Date: Mon, Nov 17, 2026 at 3:04 PM
//   Subject: Re: Your wedding
//   To: <julian@example.com>
//   Cc: Sam <sam@example.com>
//   (blank line, then the body)
// A header wrapped over more than one line (a long To or Cc list) is read
// whole. The date names no zone: it's the clock of Julian's Gmail, so it's
// read in the studio's.
export function parseForwarded(text: string): ForwardedMessage[] {
  const blocks = text.replace(/\r\n/g, "\n").split(/^-{5,}\s*Forwarded message\s*-{5,}\s*$/im).slice(1);
  return blocks.flatMap((block) => {
    const [head, ...rest] = block.replace(/^\n+/, "").split(/\n\s*\n/);
    const fields = headerFields(head);
    const field = (name: string) => fields.get(name) || undefined;
    const from = field("from");
    if (!from) return [];
    return [
      {
        from,
        to: field("to"),
        cc: field("cc"),
        date: forwardedDate(field("date")),
        subject: field("subject"),
        body: stripQuoted(rest.join("\n\n")),
      },
    ];
  });
}

// A forwarded block's Date as an ISO time, or undefined when it can't be read.
// One that does name its zone is taken as it stands.
function forwardedDate(value: string | undefined): string | undefined {
  const date = value?.replace(/\s+at\s+/i, " ");
  if (!date) return undefined;
  const zoned = /(\b(GMT|UTC|[ECMP][SD]T)|[+-]\d{2}:?\d{2})\)?$/i.test(date);
  const t = zoned ? Date.parse(date) : studioMoment(Date.parse(`${date} UTC`));
  return Number.isNaN(t) ? undefined : new Date(t).toISOString();
}

// Which forwarded blocks a project has a row for already, each block's place
// with its row's: the same sender, subject, time and words. A block's time is a
// whole minute, the one it was sent in, and a row's is when it reached the
// site, so a row in the next minute counts too, after the ones in the same. The
// words are the start of each text with its spaces evened out, and a text
// that's empty on either side says nothing against it. Each row stands for one
// block. A block with no date is never there.
export function forwardedAlready(
  blocks: readonly ForwardedMessage[],
  rows: readonly { fromAddr?: string; subject?: string; bodyText?: string; sentAt: string }[],
): Map<number, number> {
  const minute = (at: string) => Math.floor(Date.parse(at) / 60_000);
  const even = (text: string | undefined, length: number) => (text ?? "").replace(/\s+/g, " ").trim().slice(0, length);
  const titled = (subject?: string) => even(subject, 300).toLowerCase();
  const sameWords = (a: string | undefined, b: string | undefined) => {
    const [one, other] = [even(a, 200), even(b, 200)];
    return !one || !other || one === other;
  };
  const there = new Map<number, number>();
  const used = new Set<number>();
  for (const later of [0, 1]) {
    blocks.forEach((block, i) => {
      if (there.has(i) || !block.date) return;
      const sent = minute(block.date);
      const at = rows.findIndex(
        (row, r) =>
          !used.has(r) &&
          minute(row.sentAt) - sent === later &&
          addressOf(row.fromAddr ?? "") === addressOf(block.from) &&
          titled(row.subject) === titled(block.subject) &&
          sameWords(row.bodyText, block.body),
      );
      if (at < 0) return;
      used.add(at);
      there.set(i, at);
    });
  }
  return there;
}

// A block of "Name: value" lines as a map by lower-case name, the first of
// each name winning. Folded lines are joined first: a line that starts with a
// space or tab, or that doesn't start with a name and a colon, continues the
// one above it.
function headerFields(head: string): Map<string, string> {
  const entries: { name: string; value: string }[] = [];
  for (const line of head.split("\n")) {
    const m = /^[ \t]/.test(line) ? null : line.match(/^([A-Za-z][A-Za-z0-9-]*)[ \t]*:[ \t]*(.*)$/);
    if (m) entries.push({ name: m[1].toLowerCase(), value: m[2] });
    else if (entries.length) entries[entries.length - 1].value += ` ${line.trim()}`;
  }
  const fields = new Map<string, string>();
  for (const { name, value } of entries) {
    if (!fields.has(name)) fields.set(name, value.replace(/\s+/g, " ").trim());
  }
  return fields;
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

// Whether a Message-ID (without its angle brackets) is safe to name in an
// outgoing header: printable ASCII with no spaces, an "@" with text on both
// sides, none of ( ) < > , ; : \, and at most 250 characters. Ids from
// anywhere (a received header, a stored row, the Worker's message_id) pass
// this before any header the site sends names them.
export function isMessageId(id: string): boolean {
  return (
    id.length <= 250 &&
    /^[!-~]+$/.test(id) &&
    !/[()<>,;:\\]/.test(id) &&
    id.indexOf("@") > 0 &&
    id.lastIndexOf("@") < id.length - 1
  );
}

// The Message-IDs a header names (In-Reply-To, References), without their
// angle brackets: the bracketed ones, else each word, keeping only ids that
// pass isMessageId. A value Resend passed on as JSON text ('["<a@b>"]') reads
// the same as the header, since "[", "]" and '"' are dropped first.
export function messageIds(value: string | null | undefined): string[] {
  if (!value) return [];
  const text = value.replace(/["[\]]/g, "");
  const bracketed = [...text.matchAll(/<([^<>\s]+)>/g)].map((m) => m[1]);
  const ids = bracketed.length ? bracketed : text.split(/[\s,]+/);
  return ids.map((id) => id.trim().replace(/^<|>$/g, "")).filter(isMessageId);
}

// The one Message-ID a stored or received value holds, bare and checked, or
// undefined when it holds none that's safe to send on.
export function cleanMessageId(value: string | null | undefined): string | undefined {
  return messageIds(value)[0];
}

// Ids as an outgoing header writes them: each in its own angle brackets,
// space-separated. Only ids that pass isMessageId are written.
export function bracketIds(ids: string[]): string {
  return ids
    .filter(isMessageId)
    .map((id) => `<${id}>`)
    .join(" ");
}

// How many hex characters of its SHA-256 a mail hash keeps.
const MAIL_HASH_LENGTH = 32;

// A message's identity for filing it once: a hash of its Message-ID (the
// first one the header names, without brackets), so the same email handed
// over twice is one row. Undefined when it names none.
export function mailHash(messageId: string | null | undefined): string | undefined {
  const id = cleanMessageId(messageId);
  return id ? createHash("sha256").update(id).digest("hex").slice(0, MAIL_HASH_LENGTH) : undefined;
}

// The idempotency key of a mail filed on a project's thread.
export function mailKey(projectId: string, hash: string): string {
  return `mail-${projectId}-${hash}`;
}

// A mail key as mailKey writes it: the project's id (a UUID), then the hash.
const MAIL_KEY = new RegExp(
  `^mail-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-([0-9a-f]{${MAIL_HASH_LENGTH}})$`,
  "i",
);

// The hash a mail key ends with (the email it was filed from), or undefined
// for any other key.
export function mailKeyHash(key: string | null | undefined): string | undefined {
  return key?.match(MAIL_KEY)?.[1];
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

// Whether a From line names a single mailbox, the one it ends with, by the
// "@"s outside its quoted display name and comments:
// '"avery@outlook.com" <avery@outlook.com>' is one, 'a@x.test, b@y.test' two.
// The one "@" has to be the line's last: in 'x @evil.test ( <a@x.test>' the
// open comment swallows the address the line ends with, and the one left
// standing is another's. A mail parser may read no address there at all, so
// this doesn't lean on one. One of singleSender's checks.
function oneMailbox(value: string): boolean {
  const found: number[] = [];
  walkBare(value, (ch, at) => {
    if (ch === "@") found.push(at);
  });
  return found.length === 1 && found[0] === value.lastIndexOf("@");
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

// The From a received email is stored under, never a cut of its line. When
// the line names one sender (singleSender): its display name as the site
// keeps it (decoded, displayName) and the envelope's address, or the bare
// address when it has no name. Otherwise the envelope's address alone.
export function storedFrom(line: string, envelopeFrom: string, single: boolean): string {
  const address = addressOf(envelopeFrom);
  if (!single) return address;
  const first = addressParser(line)[0];
  const name = first && !("group" in first && first.group) ? displayName(first.name) : null;
  return name ? `${name} <${address}>` : address;
}

// ── A received email's text and files ──

// The most of a message's text read: far more than is kept (20,000), and a
// bound on the work a stranger's email can make.
export const TEXT_MAX = 200_000;

// HTML without its <script> and <style> blocks, found by position, each
// opener searched for again only once the reading has passed it, so the whole
// input is read about once. An unclosed block drops the rest. Only ASCII
// letters are lowered for the search, so a position in the lowered copy is
// the same position in the HTML ("İ" lowers to two code units).
function withoutBlocks(html: string): string {
  const lower = html.replace(/[A-Z]+/g, (run) => run.toLowerCase());
  let out = "";
  let at = 0;
  let script = lower.indexOf("<script");
  let style = lower.indexOf("<style");
  for (;;) {
    if (script >= 0 && script < at) script = lower.indexOf("<script", at);
    if (style >= 0 && style < at) style = lower.indexOf("<style", at);
    const start = script < 0 ? style : style < 0 ? script : Math.min(script, style);
    if (start < 0) return out + html.slice(at);
    out += `${html.slice(at, start)} `;
    const end = lower.indexOf(start === script ? "</script" : "</style", start);
    if (end < 0) return out;
    const close = lower.indexOf(">", end);
    at = close < 0 ? html.length : close + 1;
  }
}

// HTML-only mail as text: line breaks as "\n", tags dropped, the usual
// entities read, in one pass each over a capped input. A <blockquote> and its
// end each start a new line, every line inside one starts with "> " (once,
// however deep), and no line starts or ends with a space, so stripQuoted
// reads it as it reads plain text.
export function htmlText(html: string): string {
  const text = withoutBlocks(html.slice(0, TEXT_MAX).replace(/[\u0001\u0002]/g, " ").replace(/\r\n?/g, "\n"))
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<blockquote\b[^<>]*>/gi, `\n${QUOTE_OPEN}\n`)
    .replace(/<\/blockquote\s*>/gi, `\n${QUOTE_CLOSE}\n`)
    .replace(/<[^<>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/^ | $/gm, "");
  let depth = 0;
  const lines: string[] = [];
  for (const line of text.split("\n")) {
    if (line === QUOTE_OPEN) depth++;
    else if (line === QUOTE_CLOSE) depth = Math.max(0, depth - 1);
    else lines.push(depth && line ? `> ${line}` : line);
  }
  return lines
    .join("\n")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();
}
// Where a quote opens and closes while htmlText reads the HTML, on lines of
// their own; the characters are taken out of the input first.
const QUOTE_OPEN = "\u0001";
const QUOTE_CLOSE = "\u0002";

// Runs of %XX escapes read as UTF-8, the rest left as written (RFC 2392's
// cid: URLs are percent-encoded). A broken sequence reads as U+FFFD rather
// than failing.
function percentDecoded(value: string): string {
  return value.replace(/(?:%[0-9a-f]{2})+/gi, (run) =>
    new TextDecoder().decode(Uint8Array.from(run.slice(1).split("%"), (h) => parseInt(h, 16))),
  );
}

// The Content-IDs an HTML body shows as images (its cid: references),
// percent-decoded, without angle brackets, in lower case. The last body read
// is kept, so checking each part of one email reads its HTML once.
let cidCache: { html: string; ids: Set<string> } | undefined;
function cidsIn(html: string): Set<string> {
  if (cidCache?.html === html) return cidCache.ids;
  const ids = new Set<string>();
  for (const m of html.matchAll(/\bcid:([^"'\s<>)]+)/gi)) {
    ids.add(percentDecoded(m[1]).replace(/^<|>$/g, "").trim().toLowerCase());
  }
  cidCache = { html, ids };
  return ids;
}

// Whether a part of a received email is an image embedded in its body (a
// signature logo, say) rather than a file the sender attached: an image whose
// Content-ID the HTML shows as cid:<id>. The Content-ID is read without its
// angle brackets (the parser keeps them, Resend's listing doesn't) and in any
// case. Anything else is a file, an iPhone photo marked inline with no
// Content-ID included. `contentType` and `contentId` are Resend's
// content_type and content_id, or the parser's mimeType and contentId.
export function isEmbeddedImage(
  part: { contentType?: string | null; contentId?: string | null },
  html: string | null | undefined,
): boolean {
  if (!/^image\//i.test(part.contentType?.trim() ?? "") || !html) return false;
  const id = (part.contentId ?? "").trim().replace(/^<|>$/g, "").trim().toLowerCase();
  return !!id && cidsIn(html).has(id);
}

// ── The site's alerts, quoted back ──

// The fixed wording of the site's alerts and notices to the owner: their
// markers, first lines, footers and file lines, and the details the owner's
// thread shows. The alert and notice writers build their lines from these,
// and quotesAlert matches any of them, so a reply that still quotes an alert
// is caught. The client's and the portal's first lines ("<name> replied on
// <project>:", "<name> wrote in the portal on <project>:") aren't here: their
// wording is ordinary enough to turn up in the owner's own writing, and the
// alerts they open always carry the footer, the "Open the thread" line, an
// admin link and the alerts address.
export const ALERT_FRAGMENTS = {
  // Markers.
  unverified: "[Unverified]",
  heldForReview: ALERT_SUBJECTS.held,
  // The line every alert and notice ends with, before its admin link.
  openThread: "Open the thread: ",
  // Footers: "… it goes to <everyone> from the studio address, on the
  // thread." (answerReachesLine) and "… it goes to <name> only."
  replyGoesTo: "Reply to this email and it goes to ",
  // The form alerts' footer on reply+, after the line above: "… without Cc
  // or Bcc. Gmail's Cc or Bcc would send them this whole email."
  copyOnProject: "To copy someone in, add them under Who gets the emails on the project first, then reply without Cc or Bcc.",
  // A held sender's first line, the held details and the notice's reason.
  couldNotVerify: "Resend couldn't verify it",
  // A second photographer's first line.
  secondPhotographer: " (second photographer) wrote on ",
  notTheClient: "Replying goes to them, not the client.",
  // A stranger's alert.
  notOnProject: "That address isn't on the project, so the client can't see it and nothing was relayed.",
  // The files lines.
  filesKept: "Resend keeps them for 30 days.",
  // The notice's reasons and the held relays' details.
  refused: "Resend refused it",
  releaseOnThread: "Release it on the thread to send it to ",
  releaseSends: "Release sends it to ",
  onceFixed: "Release it once that's fixed.",
  alertTextWent: "with the site's alert text in it.",
  alertTextKept: "it still had the alert's text.",
  shareAsLink: "Write it in Compose and share the file as a link.",
  manyAddresses: "From line names more than one address",
  imageSkipped: "An image in the body wasn't sent; attach it instead.",
  onlyImage: "it had only an image in the body. Attach the image instead.",
  answeredInQuote: "its text was inside or below the quote. Write it above the quote, or in Compose.",
  // The notice for Julian's answer filed because it also went to someone not
  // on the project: "… it also went to <others>, who aren't on the project,
  // so <unreached> didn't get it. Write it in Compose to send it to <couple>.
  // To copy <others> from now on, add them to the Cc list."
  othersNotOnProject: "who aren't on the project, so",
  writeToCouple: "didn't get it. Write it in Compose to send it to",
  copyFromNowOn: "from now on, add them to the Cc list",
  // A Cc person's first line.
  onCcList: " (on the Cc list) wrote on ",
  // The client's answer to a people notice: "<first> answered the note about
  // <address>:" and "Take <address> off first if they shouldn't get your
  // answer."
  answeredNote: " answered the note about ",
  takeOffFirst: " off first if they shouldn't get your answer.",
  // A form alert's line on who else is on the date (thisDateLine), which
  // names other clients.
  dateBooked: THIS_DATE_BEGINS.booked,
  dateHeld: THIS_DATE_BEGINS.held,
} as const;

// An admin project page's path, as every alert links to it.
const ADMIN_PROJECT_PATH = /\/admin\/projects\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

// Whether text (an owner's reply, before or after stripQuoted) still holds
// one of the site's alerts: an admin project path, the alerts address
// (`alertsAddress`, noreply@ on the studio's domain), or any of
// ALERT_FRAGMENTS. Each line is read without its leading ">" and spaces, and
// the lines are read together, so a quoted alert re-wrapped by a mail app
// still matches. `hrefs` are the links of the HTML that matches the text,
// for an answer with no text part, whose text (htmlText) drops every
// address: an alert's "Open the thread" link holds the admin path. Each is
// read as written and percent-decoded, so a link a mail service wrapped
// still matches.
export function quotesAlert(text: string, alertsAddress: string, hrefs: readonly string[] = []): boolean {
  const flat = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/^[\s>]+/, ""))
    .join(" ")
    .replace(/\s+/g, " ");
  if (ADMIN_PROJECT_PATH.test(flat)) return true;
  const alerts = addressOf(alertsAddress);
  if (alerts.includes("@") && flat.toLowerCase().includes(alerts)) return true;
  if (Object.values(ALERT_FRAGMENTS).some((fragment) => flat.includes(fragment.replace(/\s+/g, " ")))) return true;
  return hrefs.some((href) =>
    [href, percentDecodedHref(href)].some(
      (h) => ADMIN_PROJECT_PATH.test(h) || (alerts.includes("@") && h.toLowerCase().includes(alerts)),
    ),
  );
}

// An address with its %XX escapes read, or as written when they don't read.
function percentDecodedHref(href: string): string {
  try {
    return decodeURIComponent(href);
  } catch {
    return href;
  }
}

// ── Links in written HTML ──

// Every link in a tree (parseRich), in order: its address and its words.
export function linksOf(nodes: readonly RichNode[]): { href: string; words: string }[] {
  const found: { href: string; words: string }[] = [];
  const walk = (list: readonly RichNode[]) => {
    for (const node of list) {
      if (node.type === "a") found.push({ href: node.href, words: wordsOf(node.children) });
      else if ("children" in node) walk(node.children);
    }
  };
  walk(nodes);
  return found;
}

// Whether a character can't stand inside a word, so a link's words found
// at the end of a line start there.
const WORD_EDGE = /[^\p{L}\p{N}]/u;

// Julian's answer from Gmail as it is relayed to the couple, built from his
// text (`text`, what stands above the quote), which the quote checks read:
// paragraphs and line breaks as the text has them, a bare address linked as
// itself, and Gmail's "words <address>" named by the link in his cleaned
// HTML (`html`) with that address whose words end the text before it, the
// longest when several do. Any other "<address>" becomes the address (an
// email link's without "mailto:"), linked, with no angle brackets. His bold,
// lists and quotes don't travel: his HTML may still hold a quote his text
// lost, so only its links' words are read.
export function relayNodes(text: string, html?: string): RichBlock[] {
  const links = (html ? linksOf(parseRich(html)) : [])
    .filter((link) => link.words)
    .sort((a, b) => b.words.length - a.words.length);
  return textBlocks(text, (line) => {
    const out: RichInline[] = [];
    let words = "";
    const flush = () => {
      if (words) out.push({ type: "text", text: words });
      words = "";
    };
    for (const part of mailTextParts(line)) {
      if (!part.href) {
        words += part.text;
        continue;
      }
      if (part.named) {
        const before = words.trimEnd();
        const named = links.find((link) => {
          if (link.href !== part.href || !before.endsWith(link.words)) return false;
          const at = before.length - link.words.length;
          return at === 0 || WORD_EDGE.test(before[at - 1]);
        });
        if (named) {
          words = before.slice(0, before.length - named.words.length);
          flush();
          out.push(linkNode(part.href, named.words));
          continue;
        }
      }
      flush();
      const shown = part.angled ? (/^mailto:/i.test(part.href) ? linkBeside(part.href) || part.href : part.href) : part.text;
      out.push(linkNode(part.href, shown));
    }
    flush();
    return out;
  });
}
