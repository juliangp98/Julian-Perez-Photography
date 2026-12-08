// Small helpers shared by the email paths: the subject date of the inquiry
// and questionnaire alerts, the site's sending addresses, and which addresses
// and domains are the owner's and the studio's. Kept separate from
// email-templates.tsx (which is React) so non-JSX callers don't pay the
// renderer import cost. Pure.

import { adminEmails } from "@/lib/auth";
import { formatHumanDate } from "@/lib/field-format";
import { CONTACT_EMAIL } from "@/lib/site-settings-data";
import { addressOf, inboundDomain } from "./inbound";

/**
 * Renders the ` — Aug 15, 2026` trailing clause for an email subject
 * line when an event/wedding date has been supplied. Returns an empty
 * string when the input is missing or unparseable, so it's always safe
 * to concatenate.
 *
 * Accepts ISO dates (YYYY-MM-DD from native `<input type="date">`) and
 * will do a best-effort parse of anything else — an unparseable value
 * is better treated as "no date known" than thrown into the subject
 * verbatim.
 */
export function formatSubjectDate(value: unknown): string {
  if (typeof value !== "string") return "";
  const formatted = formatHumanDate(value, { month: "short" });
  return formatted ? ` (${formatted})` : "";
}

// The sender of mail to clients: Julian, at the studio address, so a client
// can simply reply. A reply on a project's thread goes to its reply address
// (the Reply-To sendEmail sets) and lands on the thread; any other reply
// reaches julian@, whose Cloudflare Email Worker forwards it to his inbox and
// files it on the sender's thread (src/lib/email/direct.ts). Overridable with
// RESEND_FROM, an address on the domain verified in Resend.
export function resendFrom(): string {
  const from = process.env.RESEND_FROM || "Julian Perez <julian@julianperezphotography.com>";
  // The `onboarding@resend.dev` sandbox sender silently delivers ONLY to your
  // own Resend account email — every other recipient is rejected with a 403,
  // which the send routes swallow (anti-enumeration). Warn loudly so a stray
  // RESEND_FROM override never breaks client mail unnoticed again.
  if (from.includes("onboarding@resend.dev")) {
    console.warn(
      "[email] RESEND_FROM is the resend.dev sandbox sender. It only delivers to your own Resend account email. Set RESEND_FROM to an address on your verified domain (e.g. julian@julianperezphotography.com).",
    );
  }
  return from;
}

// The address the site's own alerts to Julian come from: noreply@ on the
// sending domain.
export function alertsAddress(): string {
  const domain = addressOf(resendFrom()).split("@")[1] || "julianperezphotography.com";
  return `noreply@${domain}`;
}

// The sender of the site's own alerts to Julian (new inquiries, the morning
// email, portal notices): noreply@ on the same domain, so they stand apart
// from client mail in his inbox rather than reading as sent by him.
export function alertsFrom(): string {
  return `Julian Perez Photography <${alertsAddress()}>`;
}

// The alerts address under another name, for an alert that carries someone's
// message ("Avery via the site"). The name is always written as a quoted
// string, so ( ) : @ & , ; . stay part of it and can't make a comment, a
// group or a second address; line breaks, control characters, '"' and "\"
// are dropped first.
export function siteFrom(fromName: string): string {
  const name = fromName
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
    .replace(/["\\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return `"${name}" <${alertsAddress()}>`;
}

// What ownerAddress and ownerAddresses read of the site settings.
export type OwnerSettings = { contactEmail: string };

// Every address that is the owner's own: each ADMIN_EMAIL entry, the contact
// email in Sanity, the studio address (CONTACT_EMAIL) and INQUIRY_TO, bare and
// in lower case. The site's sender (resendFrom) is the owner's only when it is
// one of these, as julian@ is; the alerts address never is.
export function ownerAddresses(settings: OwnerSettings): string[] {
  const all = [
    ...adminEmails(),
    settings.contactEmail,
    CONTACT_EMAIL,
    ...(process.env.INQUIRY_TO ?? "").split(","),
  ].map((a) => addressOf(a));
  const alerts = alertsAddress();
  return [...new Set(all.filter((a) => a.includes("@") && a !== alerts))];
}

// The owner's addresses and the site's two senders: every address mail from
// the studio can come from or go to, other than the thread addresses on the
// inbound domain.
export function studioAddresses(settings: OwnerSettings): string[] {
  return [...new Set([...ownerAddresses(settings), addressOf(resendFrom()), alertsAddress()])];
}

// What counts as the studio's own when an address is checked: its addresses
// (studioAddresses) and its domains, those of the site's two senders, the
// studio address (CONTACT_EMAIL) and the contact email, with the inbound
// domain the thread addresses live on. Mail from one of these domains is
// never a client's, and none of these can be a project's partner or Cc.
export type StudioMatch = { addresses: string[]; domains: string[] };
export function studioMatch(settings: OwnerSettings): StudioMatch {
  const domainOf = (a: string) => addressOf(a).split("@").pop() ?? "";
  const domains = [resendFrom(), alertsFrom(), CONTACT_EMAIL, settings.contactEmail]
    .map(domainOf)
    .concat(inboundDomain()?.toLowerCase() ?? [])
    .filter(Boolean);
  return { addresses: studioAddresses(settings), domains: [...new Set(domains)] };
}
