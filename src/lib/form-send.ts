// What the two public forms' routes (/api/inquire and /api/questionnaire)
// share around the emails a submit sends: the site's content they name, read
// for a bounded time, the keys that keep a form sent twice to one alert and
// one confirmation, and the owner's alert itself, with the words a visitor
// reads when it can't go. A form's id for one send (sendIdField in
// src/lib/form-body.ts) stays the same while its answers do.

import "server-only";
import { createHash, randomUUID } from "node:crypto";
import * as Sentry from "@sentry/nextjs";
import { getAnyService, getSiteSettings } from "@/lib/content";
import { EmailError, sendEmail, type OutgoingEmail } from "@/lib/email/send";
import { services } from "@/lib/services-data";
import { settleWithin } from "@/lib/settle-within";
import { siteSettingsFallback } from "@/lib/site-settings-data";
import type { SiteSettings } from "@/lib/types";

// ── The site's content ──

// How long a submit waits for Studio before it's saved. Past it the submit
// goes on with the code's own content, so a slow Studio never holds a client's
// answers up.
export const STUDIO_WAIT_MS = 5_000;

// The site's settings and a service's name, as a submit's emails give them. The
// service can be one hidden since the form's link was sent, and still goes by
// the name Studio has for it.
export async function formContent(service: string): Promise<{ settings: SiteSettings; serviceName: string }> {
  const [settings, found] = await Promise.all([
    settleWithin(getSiteSettings(), STUDIO_WAIT_MS),
    settleWithin(
      getAnyService(service).then((s) => s ?? null),
      STUDIO_WAIT_MS,
    ),
  ]);
  return {
    settings: settings ?? siteSettingsFallback,
    serviceName: found?.title || services.find((s) => s.slug === service)?.title || service,
  };
}

// ── A form sent twice ──

// What the posted answers say, whatever order they were posted in.
function fingerprint(posted: Record<string, unknown>): string {
  const inOrder = (_: string, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value;
  return createHash("sha256").update(JSON.stringify(posted, inOrder)).digest("hex").slice(0, 16);
}

// The keys a submit's alert and confirmation go under: its send id, whether it
// was trusted on its project, and what it says. So the same form sent again
// sends neither again, while the same words sent without a project's link and
// then with it are two alerts, and changed words are never taken for a repeat,
// whatever id they came under. None without a send id: that submit always
// sends.
export function formSendKeys(
  form: "inquiry" | "questionnaire",
  posted: { sendId?: string } & Record<string, unknown>,
  trusted: boolean,
): { alert?: string; confirmation?: string } {
  if (!posted.sendId) return {};
  // The link's key only says who sent it, which `trusted` carries. What the
  // form opened with says nothing new either, and is another after a reload.
  const says = fingerprint({
    ...posted,
    sendId: undefined,
    key: undefined,
    hp_company: undefined,
    changed: undefined,
    opened: undefined,
  });
  const key = `${form}-${posted.sendId}-${trusted ? "trusted" : "keyless"}-${says}`;
  return { alert: `${key}-alert`, confirmation: `${key}-confirm` };
}

// What a form's email adds to go once under its key, or nothing without one.
export function sentOnce(key: string | undefined): Pick<OutgoingEmail, "idempotencyKey" | "mayRepeat"> {
  return key ? { idempotencyKey: key, mayRepeat: true } : {};
}

// Whether a send under a form's key didn't go because an earlier one did.
export function wentBefore(err: unknown): boolean {
  return err instanceof EmailError && err.reason === "already-sent";
}

// ── The owner's alert ──

// Names each alert apart. Resend answers a key's second send with the first
// one's id, saying nothing, when the two are word for word the same, and as
// already sent when they differ. A fresh value here makes every two differ.
const ALERT_HEADER = "X-JPP-Alert";

// How an alert went: sent now (`id` is Resend's, or null where email isn't
// set up), sent before under the same key, or not at all, with what the
// visitor reads.
export type FormAlert = { sent: "now"; id: string | null } | { sent: "before" } | { sent: "no"; error: string };

// Sends the owner's alert on a submit, under its key when it has one. The one
// step that can fail a submit, reported under `route`. A repeat isn't a
// failure and isn't reported.
export async function sendFormAlert(
  email: Omit<OutgoingEmail, "sender" | "thread" | "headers" | "idempotencyKey" | "mayRepeat">,
  opts: { key?: string; route: string; contactEmail: string },
): Promise<FormAlert> {
  const headers = opts.key ? { headers: { [ALERT_HEADER]: randomUUID() } } : {};
  try {
    const { id, repeated } = await sendEmail({ ...email, sender: "site", ...headers, ...sentOnce(opts.key) });
    return repeated ? { sent: "before" } : { sent: "now", id };
  } catch (err) {
    if (wentBefore(err)) return { sent: "before" };
    Sentry.captureException(err, { tags: { route: opts.route, stage: "owner-email" } });
    return { sent: "no", error: alertFailure(err, opts.contactEmail) };
  }
}

// What a visitor reads when the alert didn't go out. The address is theirs to
// fix only when Resend refused it as the Reply-To, and a busy Resend clears in
// a moment; anything else is the site's, so they're given Julian's address.
export function alertFailure(err: unknown, contactEmail: string): string {
  const why = err instanceof EmailError ? err.message : "";
  if (/reply.?to/i.test(why)) return "The email address doesn't appear to be valid. Please double-check and try again.";
  if (/\brate limit/i.test(why)) return "Too many submissions. Wait a moment and try again.";
  return `Could not send right now. Email ${contactEmail} directly.`;
}
