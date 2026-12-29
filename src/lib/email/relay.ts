// What happens to Resend webhook events. Delivery events update the thread
// message they belong to, and fill in the Message-ID of a site send, or of
// the alert about someone's message, so later mail threads under it. Resend
// sends one event per recipient, naming that recipient alone in `to`. An
// event about Julian's own copy (his Bcc, or an alert) changes no row. A send
// with one recipient takes the event's status; a send with several, and
// Julian's mail from Gmail (a gmail row, one Resend email per recipient),
// never hides a delivery: delivered always wins, a failure sets the status
// only while nothing better is known, and each failure adds a note naming
// who it didn't reach (note_delivery). Julian is alerted once per address
// about a bounce or a complaint, and once per project and address when
// Resend won't send to someone on the project.
//
// Julian's mail from Gmail as julian@ goes out through Resend's SMTP, one
// Resend email (a copy) per recipient, each with a Message-ID of its own and
// all carrying Gmail's own id (X-Gmail-Original-Message-ID). Each copy's
// email.sent event files it on one owner-only gmail row
// (src/lib/email/gmail-filing.ts); a copy that bounces, is complained about
// or is suppressed before any row holds it is filed first, then noted.
//
// Mail received at a project's address (reply+<token>@ or log+<token>@ on the
// inbound domain, in To or Cc, or only in Bcc or the envelope: "hidden") is
// read once from Resend, with its From line, its From fields counted from the
// raw copy for anyone the site knows, Resend's own DKIM and DMARC result
// (senderVerdict), and the token of any sign-in link it quotes removed. Then,
// by who wrote it (personFor in src/lib/project-people.ts):
//   - the site's own mail (its marker header, its senders, or a Message-ID
//     the site sent under) and automatic replies are kept and go nowhere;
//   - Julian's mail (one of ownerAddresses) is verified when Resend passed it
//     and its From line names one sender. The people rule decides where it
//     goes: it is filed when reply+ was hidden, when it also went to someone
//     not on the project (he is told when that left out the client or the
//     partner), or when it reached the client and the partner already;
//     otherwise it is relayed, with its files, to the people it didn't reach
//     (the client and the partner in To, the Cc list in Cc). Mail that can't
//     be relayed (unverified, still quoting an alert, files that can't go,
//     Resend refusing them) is held or failed on the thread, recording where
//     the relay would go, and he gets one notice saying why. While the
//     project is a surprise, its partner is none of those people (mailPeople),
//     whoever he answers;
//   - the client's, the partner's, a Cc person's and a second photographer's
//     mail is received when verified and held for him otherwise, and he gets
//     an alert that joins the couple's conversation in his Gmail (a
//     photographer's gets its own). A surprise's partner's is held for him,
//     verified or not;
//   - anyone else's is held, and he gets a "[Held for review]" alert with
//     no Reply-To, naming any files rather than carrying them.
// Every row is keyed by the message's Message-ID (mailKey), so a webhook
// retry, a replay or a second Resend copy is handled once. log+ files what
// Julian forwards there, one row per forwarded block the project hasn't got.
// Mail of his to several projects' addresses is dealt with on each of them,
// where the others' count as someone not on the project, so an answer that
// names two is filed on both and relayed by neither. Mail to julian@ itself
// is filed by the Email Worker's path (src/lib/email/direct.ts); a log+ copy
// of a client's reply-all is left to it.
//
// The copy of a Gmail email that reached a thread address is this path's,
// and the gmail path leaves it alone. When Julian's answer is filed rather
// than relayed (on reply+, or written to log+), its row takes the key the
// Gmail email's gmail row is kept under (gmailKey, from Gmail's id) in place
// of its mail key, so the two meet whichever comes first: a gmail row there
// already becomes the filed one, and later copies are never added to it. A
// Gmail email to several projects' addresses has that one row on the first and
// one under its own key on each of the others (fileOwnerMail). An answer that
// is relayed leaves out whoever the gmail row says had their own copy, as a
// Bcc is (hadFromGmail).
// Every row about received mail keeps its cleaned HTML (cleanMailHtml), and
// so does the relay of Julian's answer, a released one included; the relay
// itself is drawn from his text, its links named from that HTML
// (relayNodes). An answer with no text part is checked for a quoted alert by
// its HTML's links as well as its text. His answer to the alert of a
// message that has moved to another project since is never relayed to this
// project's people, unless it moved to another session of this project's
// booking with the same pair of addresses, whose couple is the same. Julian's
// alerts carry an HTML part beside their text.
//
// On a booking's session the conversation is the booking's (readThreadRows
// in src/lib/booking-thread.ts): a relay and an alert take their subject,
// Julian's ids and the people notices from every session's rows, while the
// reply address, the people a relay goes to and the row it records stay the
// session's. On a booking of two or more sessions an alert opens with a line
// naming its session (sessionLine in src/lib/email/booking-mail.ts).

import { createHash } from "node:crypto";
import { Resend, type WebhookEventPayload } from "resend";
import { render } from "@react-email/components";
import * as Sentry from "@sentry/nextjs";
import { getAnyService, getSiteSettings, getVisiblePortfolios } from "@/lib/content";
import { addNote, getClientFull, type ClientRecordSafe } from "@/lib/clients";
import { CONTACT_EMAIL } from "@/lib/site-settings-data";
import { isTransient, TransientError, withRetry } from "@/lib/retry";
import { projectDisplayName, threadLabel } from "@/lib/project-name";
import { siteLinkWords, studioLinks, type StudioLink } from "@/lib/project-links";
import { bookingPair, samePair } from "@/lib/bookings";
import { bookingOf, getBooking, mailPeople, mailPeopleOf, surpriseOn } from "@/lib/bookings-store";
import { readThreadRows } from "@/lib/booking-thread";
import { isCouple, PARTNER_LEFT_OUT, personFor, threadRecipients, type PersonRole, type ProjectPeople } from "@/lib/project-people";
import {
  addressesIn,
  canRelease,
  CLIENT_VISIBLE,
  LEFT_OUT_DETAIL,
  quoteFreeHtml,
  RECEIVED_FILES_DAYS,
  RELEASED_DETAIL,
  releaseTarget,
  STRANGER_DETAIL,
  WENT_OUT,
} from "@/lib/message-visibility";
import { parseRich, textNodes } from "@/lib/rich-text";
import { sampleGalleryFor } from "@/lib/services-data";
import {
  copyColumnsPresent,
  fileOverGmail,
  findMessageByKey,
  findProjectByMessageIds,
  findProjectByReplyToken,
  findSendByKey,
  getMessage,
  getThreadProject,
  listMessagesOf,
  listMissingOwnerIds,
  listUnsettledSends,
  noteDelivery,
  noteMessageId,
  noteOwnerMessageId,
  recordMessage,
  sendRecipients,
  sentBySite,
  setMessageStatus,
  setOwnerResendId,
  threadPeople,
  updateMessageStatus,
  type ClientMessage,
  type KeyedMessage,
  type MessageStatus,
  type NewMessage,
  type SendRecipients,
  type ThreadProject,
  type UnsettledSend,
} from "@/lib/messages";
import { describeEmailFailure, EmailError, projectReplyAddress, sendEmail, type OutgoingEmail } from "./send";
import { emailOwner, ownerAddress } from "./notify";
import { alertsAddress, ownerAddresses, resendFrom, studioAddresses, type OwnerSettings } from "./email-helpers";
import {
  BrandedEmailLayout,
  NotificationEmailTemplate,
  PipelineEmailTemplate,
  type NotificationLine,
} from "./email-templates";
import { listOf } from "../field-format";
import { paperLinks } from "./money-tokens";
import { sessionLine, withoutSessionKeys } from "./booking-mail";
import { forwardedAlready, forwardShows } from "./forwarded";
import { fileGmailSend } from "./gmail-filing";
import { gmailIdOf, gmailKey, sentHeaders } from "./gmail-match";
import { cleanMailHtml } from "./mail-html";
import {
  alertFromName,
  alertSenderName,
  answerReachesLine,
  clientFirst,
  partnerFirst,
  peopleNames,
  threadHeaders,
  threadReferences,
  threadSubject,
  type ThreadPerson,
  type ThreadRow,
} from "./thread-mail";
import {
  addressOf,
  ALERT_FRAGMENTS,
  ALERT_SUBJECTS,
  answeredInQuote,
  answersAlert,
  authValues,
  bracketIds,
  cleanMessageId,
  clientSubject,
  countFromFields,
  findThreadAddress,
  header,
  headerAddresses,
  headerBlockEnd,
  htmlText,
  inboundDomain,
  isAutomated,
  isSiteMail,
  linksOf,
  mailFilingEnabled,
  mailHash,
  mailKey,
  messageIds,
  parseForwarded,
  quotesAlert,
  relayNodes,
  senderVerdict,
  singleSender,
  storedFrom,
  stripQuoted,
  stripSubjectPrefixes,
  subjectKey,
  TEXT_MAX,
  withoutImagePlaceholders,
  withoutSignInTokens,
  type SenderVerdict,
} from "./inbound";
import {
  cantSend,
  cantSendText,
  loadReceivedFiles,
  OWNER_FILES_MAX_BYTES,
  receivedFiles,
  storedFiles,
  type LoadedFiles,
  type ReceivedFile,
} from "./received-files";

type ReceivedData = Extract<WebhookEventPayload, { type: "email.received" }>["data"];

// The delivery events, and the status each sets on a send.
const DELIVERY_STATUS = {
  "email.delivered": "delivered",
  "email.delivery_delayed": "delayed",
  "email.bounced": "bounced",
  "email.complained": "complained",
  "email.failed": "failed",
  "email.suppressed": "failed",
} as const satisfies Partial<Record<WebhookEventPayload["type"], MessageStatus>>;
type DeliveryEvent = Extract<WebhookEventPayload, { type: keyof typeof DELIVERY_STATUS }>;
const isDeliveryEvent = (event: WebhookEventPayload): event is DeliveryEvent => event.type in DELIVERY_STATUS;

// Records the Message-ID Resend reports for a send, so the next email on the
// thread names it: on the site send itself (resend_id), and, for an event's
// email, on the message whose alert it was (owner_resend_id). Each only while
// empty. Never fails what called it.
async function recordMessageId(resendId: string, messageId: unknown, alert = false) {
  if (typeof messageId !== "string" || !messageId.trim()) return;
  try {
    await noteMessageId(resendId, messageId);
  } catch (err) {
    Sentry.captureException(err, { tags: { route: "email/webhook", stage: "message-id" }, level: "warning" });
  }
  if (!alert) return;
  try {
    await noteOwnerMessageId(resendId, messageId);
  } catch (err) {
    Sentry.captureException(err, { tags: { route: "email/webhook", stage: "message-id" }, level: "warning" });
  }
}

// One webhook event: received mail goes to its thread; every sending event
// records the send's Message-ID (email.sent included); email.sent then files
// a copy of Julian's mail from Gmail (fileGmailSend, which leaves the site's
// own sends alone by their tag); a delivery event updates its row. A failure
// is thrown, so the route answers 500 and Resend retries.
export async function handleWebhookEvent(event: WebhookEventPayload, origin: string) {
  if (event.type === "email.received") return handleReceived(event.data, origin);
  if ("email_id" in event.data && "message_id" in event.data) {
    await recordMessageId(event.data.email_id, event.data.message_id, true);
  }
  if (event.type === "email.sent") await fileGmailSend(event.data);
  if (isDeliveryEvent(event)) await deliveryEvent(event, origin);
}

// ── Delivery events ──

// The hashes an alert's key ends with, so one address, or one reason when
// the address isn't known, keys one alert: an address as mailHash hashes it,
// and a reason's whole text (mailHash would read an address inside it as the
// id it hashes).
const textHash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32);
const addressHash = (address: string) => mailHash(address) ?? textHash(address);

// A provider's message as the middle of a sentence: trimmed, without its own
// closing full stop.
const clause = (text: string | undefined, fallback: string) => text?.trim().replace(/[.\s]+$/, "") || fallback;

// The message a bounce or a suppression event carries.
function eventMessage(event: DeliveryEvent): string | undefined {
  if (event.type === "email.bounced") return event.data.bounce?.message;
  if (event.type === "email.suppressed") return event.data.suppressed?.message;
  return undefined;
}

// Who a delivery event is about, among the send's recipients (bare): the one
// its `to` names, when it names exactly one (Resend sends one event per
// recipient, with that recipient alone in `to`); else the first recipient
// the bounce's or suppression's message names as a whole address (so
// ann@x.com is never found inside joann@x.com); else nobody.
function eventAddress(recipients: string[], to: string[], message: string | undefined): string | undefined {
  const named = recipients.filter((r) => to.includes(r));
  if (named.length === 1) return named[0];
  const said = new Set(addressesIn(message).map((a) => a.replace(/^[(['`]+|[)\].,:;'`]+$/g, "")));
  return recipients.find((r) => said.has(r));
}

// The detail a send with one recipient keeps from an event: a bounce's
// message, a suppression's reason, a whole-send failure's reason. Undefined
// keeps the detail the row has.
function singleDetail(event: DeliveryEvent): string | undefined {
  if (event.type === "email.bounced") return event.data.bounce?.message;
  if (event.type === "email.suppressed") return "Resend suppressed it (this address bounced or complained before)";
  if (event.type === "email.failed") return event.data.failed?.reason;
  return undefined;
}

// The note an event adds to a send with several recipients, naming the
// address it is about when that is known, with the key note_delivery
// matches earlier notes by: "Didn't reach <address>:" makes one note per
// address, and "Resend couldn't send it:" one per send. A note with no key
// is compared whole, so two unnamed bounces with different messages each
// add one. The key is never read from the text, since a provider's bounce
// message can hold ': ' itself. Null when the event adds none.
type DeliveryNote = { text: string; key?: string };

function deliveryNote(event: DeliveryEvent, about: string | undefined): DeliveryNote | null {
  if (event.type === "email.bounced") {
    const message = clause(event.data.bounce?.message, "it bounced");
    return about
      ? { text: `Didn't reach ${about}: ${message}.`, key: `Didn't reach ${about}:` }
      : { text: `Didn't reach one of its recipients (${message}).` };
  }
  if (event.type === "email.suppressed") {
    return about
      ? {
          text: `Didn't reach ${about}: Resend suppressed it (this address bounced or complained before).`,
          key: `Didn't reach ${about}:`,
        }
      : { text: "Resend suppressed one of its recipients (they bounced or complained before)." };
  }
  if (event.type === "email.complained") {
    return { text: about ? `${about} marked it as spam.` : "One of its recipients marked it as spam." };
  }
  if (event.type === "email.failed") {
    return {
      text: `Resend couldn't send it: ${clause(event.data.failed?.reason, "no reason given")}.`,
      key: "Resend couldn't send it:",
    };
  }
  return null;
}

// The events that can reach a copy of Julian's Gmail mail before its
// email.sent filed it, and so file it first.
const FAILURE_EVENTS: ReadonlySet<string> = new Set(["email.bounced", "email.complained", "email.suppressed"]);

// A delivery event on one of the site's sends, or on a copy of Julian's mail
// from Gmail. Julian's own copy changes nothing (a bounce or a suppression
// there goes to Sentry, since his alerts would stop). The send's recipients
// are read before anything changes. With no row, a bounce, complaint or
// suppression of a copy of Julian's Gmail mail files it first
// (fileGmailSend, which reads its get, and does nothing for anyone else's
// send), and the recipients are read again whenever a row may hold the copy
// now: one filed or added it, or one held it already or meanwhile (the
// copy's own email.sent can write it while this runs, which fileGmailSend
// answers as held or taken); otherwise nothing happens. A gmail row's copy
// sent to a studio address (not one of its recipients) changes nothing.
// One recipient (or none recorded): the event's status, as
// updateMessageStatus sets it. Several, and every gmail row: note_delivery,
// so a failure for one never hides that it reached the others (before that
// function exists, the one-recipient update). Then Julian's alert, when the
// event calls for one.
async function deliveryEvent(event: DeliveryEvent, origin: string) {
  const data = event.data;
  const status: MessageStatus = DELIVERY_STATUS[event.type];
  const settings = await getSiteSettings();
  const own = new Set([...ownerAddresses(settings), addressOf(ownerAddress(settings))]);
  const to = [...new Set((data.to ?? []).map((a) => addressOf(a)).filter((a) => a.includes("@")))];
  if (to.length && to.every((a) => own.has(a))) {
    if (event.type === "email.bounced" || event.type === "email.complained" || event.type === "email.suppressed") {
      Sentry.captureMessage("Resend reported a bounce or suppression on Julian's own address", {
        level: "error",
        tags: { route: "email/webhook", stage: "owner-bounce", status: event.type.slice("email.".length) },
      });
    }
    return;
  }
  let send = await sendRecipients(data.email_id);
  if (!send && FAILURE_EVENTS.has(event.type)) {
    const filed = await fileGmailSend(data, { failure: true });
    if (filed.kind !== "skipped" || filed.reason === "held" || filed.reason === "taken") {
      send = await sendRecipients(data.email_id);
    }
  }
  if (!send) return;
  if (send.kind === "gmail" && to.length && !send.recipients.some((r) => to.includes(r))) return;
  const about = eventAddress(send.recipients, to, eventMessage(event));
  let changed: { projectId: string } | null;
  if (send.kind === "gmail" || send.recipients.length > 1) {
    const note = deliveryNote(event, about);
    const noted = await noteDelivery(data.email_id, status, note?.text ?? null, note?.key);
    changed = noted === "missing" ? await updateMessageStatus(data.email_id, status, singleDetail(event)) : noted;
  } else {
    changed = await updateMessageStatus(data.email_id, status, singleDetail(event));
  }
  if (!changed) return;
  if (event.type === "email.bounced" || event.type === "email.complained") {
    await failureAlert(event, send, about, origin);
  } else if (event.type === "email.suppressed") {
    await suppressionAlert(data.email_id, send, about, origin);
  }
}

// The delivery event a sent email's last_event stands for: opened and
// clicked read as delivered; sent, queued, scheduled and canceled as none.
const LAST_EVENT_TYPE: Record<string, DeliveryEvent["type"]> = {
  delivered: "email.delivered",
  opened: "email.delivered",
  clicked: "email.delivered",
  delivery_delayed: "email.delivery_delayed",
  bounced: "email.bounced",
  complained: "email.complained",
  failed: "email.failed",
  suppressed: "email.suppressed",
};

// A copy of Julian's Gmail mail that the daily Gmail check filed or added,
// its last_event (from its get) applied as the event it stands for would be
// (deliveryEvent): the row's status and note, and Julian's alert, keyed by
// the copy and its address as the event's is, so a later run sends none.
// The event carries no provider message, so a bounce's note reads "it
// bounced". A last_event that stands for no delivery event changes nothing.
export async function applyLastEvent(
  copy: {
    id: string;
    from?: string | null;
    to: readonly string[];
    subject?: string | null;
    messageId?: string | null;
    lastEvent?: string | null;
  },
  origin: string,
): Promise<void> {
  const type = LAST_EVENT_TYPE[copy.lastEvent ?? ""];
  if (!type) return;
  const at = new Date().toISOString();
  // Shaped as Resend's own event, less the provider's details (a bounce's
  // message, a failure's reason), which deliveryEvent reads as optional.
  const event = {
    type,
    created_at: at,
    data: {
      created_at: at,
      email_id: copy.id,
      from: copy.from ?? "",
      to: [...copy.to],
      subject: copy.subject ?? "",
      message_id: copy.messageId ?? "",
    },
  } as unknown as DeliveryEvent;
  await deliveryEvent(event, origin);
}

// Julian's alert about a bounce or a complaint, once per address (keyed by
// the email and the address), or, when the address isn't known, once per
// email and reason. A Cc person's alert says they're on the list and can be
// taken off.
async function failureAlert(
  event: Extract<DeliveryEvent, { type: "email.bounced" | "email.complained" }>,
  send: SendRecipients,
  about: string | undefined,
  origin: string,
) {
  const project = await getThreadProject(send.projectId);
  const label = project ? threadLabel(project) : "your project";
  const people = project ? threadPeople(project) : undefined;
  const id = event.data.email_id;
  const bounced = event.type === "email.bounced";
  const status = bounced ? "bounced" : "complained";
  const message = bounced ? clause(event.data.bounce?.message, "it bounced") : "";
  const reason = bounced ? message : (deliveryNote(event, undefined)?.text ?? status);
  const onList = !!about && !!people && personFor(about, people) === "cc";
  await alertOwner({
    idempotencyKey: about ? `${status}-${id}-${addressHash(about)}` : `${status}-${id}-any-${textHash(reason)}`,
    subject: about
      ? bounced
        ? `An email to ${about} bounced`
        : `${about} marked your email as spam`
      : bounced
        ? `An email on ${label} didn't reach one of its recipients`
        : `Someone on ${label} marked your email as spam`,
    lines: [
      about
        ? bounced
          ? `Your email to ${about} didn't arrive: ${message}.`
          : `${about} marked your email as spam, so Resend won't send to them again.`
        : bounced
          ? `Your email on ${label} didn't reach one of its recipients: ${message}.`
          : `One of the recipients of your email on ${label} marked it as spam, so Resend won't send to them again.`,
      ...(onList ? [`They're on the Cc list for ${label}. Take them off if the address is wrong.`] : []),
    ],
    thread: `${origin}/admin/projects/${send.projectId}?tab=messages`,
  });
}

// Julian's alert when Resend won't send to someone (its suppression list).
// The client, the partner or someone on the Cc list: once per project and
// address, through the project's activity (a "Resend won't send to <address>."
// note newer than the note that put the address on the project means he was
// told), then that note. Its key names the project and the address, and,
// when a note put the address on the project, that note's place in the
// activity: Resend replays a key's first answer for a day and sends nothing,
// so an address taken off, added back and suppressed again within the day
// still alerts, while two events at once read the same activity and share a
// key. Anyone else: once per email and address, with no note. An address that
// can't be told: once per email.
async function suppressionAlert(id: string, send: SendRecipients, about: string | undefined, origin: string) {
  const project = await getThreadProject(send.projectId);
  const label = project ? threadLabel(project) : "your project";
  const thread = `${origin}/admin/projects/${send.projectId}?tab=messages`;
  if (!about) {
    await alertOwner({
      idempotencyKey: `suppressed-${id}-any`,
      subject: `An email on ${label} didn't reach one of its recipients`,
      lines: [
        `Resend didn't send your email on ${label} to one of its recipients, because they're on its suppression list (they bounced or complained before).`,
      ],
      thread,
    });
    return;
  }
  const people = project ? threadPeople(project) : undefined;
  const role = people ? personFor(about, people) : undefined;
  if (!project || !people || (role !== "client" && role !== "partner" && role !== "cc")) {
    await alertOwner({
      idempotencyKey: `failed-${id}-${addressHash(about)}`,
      subject: `Resend won't send to ${about}`,
      lines: [
        `Resend didn't send your email on ${label} to ${about}, because it's on its suppression list (it bounced or complained before).`,
      ],
      thread,
    });
    return;
  }
  const record = await getClientFull(project.id);
  const { told, added } = suppressionHistory(record?.statusHistory ?? [], about);
  if (told) return;
  const lead = `Resend won't send to ${about} (it bounced or complained before), so`;
  const text =
    role === "client"
      ? `${lead} ${clientFirst(people.client)} isn't getting your emails on ${label}. If the address is wrong, fix it in Details. If it's right, reach ${clientFirst(people.client)} another way and remove it from Resend's suppression list.`
      : role === "partner" && people.partner
        ? `${lead} ${partnerFirst(people.partner)} isn't getting your emails on ${label}. Change or remove the partner's address in Details, or remove it from Resend's suppression list if it's right.`
        : `${lead} they aren't getting your emails on ${label}. Take them off the Cc list or fix the address.`;
  await alertOwner({
    idempotencyKey: `suppressed-${project.id}-${addressHash(about)}${added < 0 ? "" : `-${added}`}`,
    subject: `Resend won't send to ${about}`,
    lines: [text],
    thread,
  });
  try {
    await addNote(project.id, `${SUPPRESSED_NOTE}${about}.`);
  } catch (err) {
    Sentry.captureException(err, { tags: { route: "email/webhook", stage: "suppressed-note" }, level: "warning" });
  }
}

// The activity note that says Julian was told Resend won't send to an
// address: "Resend won't send to <address>."
const SUPPRESSED_NOTE = "Resend won't send to ";

// The partner change note's new address ("Partner email changed from <old>
// to <new>.", the client's notice part possibly after it).
const PARTNER_CHANGED = /^Partner email changed from \S+ to (\S+)\.(?: |$)/;

// What a project's activity says about an address and Resend's suppression
// list: `added`, the place of the last note that put the address on the
// project (added to the Cc list, or saved as the partner), -1 when there is
// none; `told`, whether a suppression note for it is newer than that, so
// Julian was told already. Taking it off and adding it again means a new
// suppression is told again. Addresses are compared whole, so a note about
// x@a.co.uk never stands for x@a.co: the suppression note is matched exactly,
// and a note that put an address on the project only when that note's
// sentence ends with the address's full stop (the client's notice part can
// follow it after a space).
function suppressionHistory(
  history: readonly { note?: string }[],
  address: string,
): { told: boolean; added: number } {
  let told = -1;
  let added = -1;
  history.forEach((entry, i) => {
    const note = entry.note ?? "";
    const opens = (sentence: string) => note === sentence || note.startsWith(`${sentence} `);
    if (note === `${SUPPRESSED_NOTE}${address}.`) told = i;
    if (
      opens(`Cc added: ${address}.`) ||
      opens(`Partner email set to ${address}.`) ||
      PARTNER_CHANGED.exec(note)?.[1] === address
    ) {
      added = i;
    }
  });
  return { told: told > added, added };
}

// Resend's last_event for a sent email → the status it implies on a send
// with one recipient, as each copy of Julian's Gmail mail is (a gmail row
// starts at its first copy's).
export const LAST_EVENT_STATUS: Record<string, MessageStatus> = {
  delivered: "delivered",
  opened: "delivered",
  clicked: "delivered",
  delivery_delayed: "delayed",
  bounced: "bounced",
  complained: "complained",
  failed: "failed",
  suppressed: "failed",
};

// The same on a send with several recipients, where last_event stands for
// the whole email, not its newest event (it can read "suppressed" after
// later deliveries): a delivery sets delivered; a complaint, which comes only
// after a delivery, sets delivered with a note; a bounce or a suppression
// leaves the row at sent (it went) with a note; only a failed send sets
// failed. A note is added once.
const SEVERAL_LAST_EVENT: Record<string, { status: MessageStatus; note?: string }> = {
  delivered: { status: "delivered" },
  opened: { status: "delivered" },
  clicked: { status: "delivered" },
  complained: { status: "delivered", note: "One of its recipients marked it as spam." },
  bounced: { status: "sent", note: "Didn't reach one of its recipients." },
  suppressed: { status: "sent", note: "Didn't reach one of its recipients." },
  failed: { status: "failed" },
  delivery_delayed: { status: "delayed" },
};

// The daily check: ask Resend about thread messages still at "sent" after two
// days (and within the 30 days it keeps them), in case their webhook never
// arrived. A Compose send (Julian's Bcc copy makes two recipients) or a send
// with several recipients follows SEVERAL_LAST_EVENT, through note_delivery
// (before that function exists, only the status, and never a failure that
// would hide a delivery). A gmail row is asked about copy by copy
// (settleGmailRow). Resend's get carries no Message-ID, so none is read here
// (the daily Gmail check's list fills them: fillMessageIds). Returns how many
// were settled; a row that only got a note isn't counted.
export async function reconcileUnsettledSends(): Promise<number> {
  const sends = await listUnsettledSends(48);
  if (!sends.length || !process.env.RESEND_API_KEY) return 0;
  const resend = new Resend(process.env.RESEND_API_KEY);
  let settled = 0;
  for (const send of sends) {
    if (send.kind === "gmail") {
      if (await settleGmailRow(resend, send)) settled++;
      continue;
    }
    const id = send.resendId;
    const { data } = await resend.emails.get(id);
    if (!data) continue;
    if (send.kind === "compose" || send.recipients.length > 1) {
      const step = SEVERAL_LAST_EVENT[data.last_event];
      if (!step) continue;
      const noted = await noteDelivery(id, step.status, step.note ?? null);
      const done =
        noted === "missing" ? step.status !== "sent" && (await updateMessageStatus(id, step.status)) : noted;
      if (done && step.status !== "sent") settled++;
      continue;
    }
    const status = LAST_EVENT_STATUS[data.last_event];
    if (status && (await updateMessageStatus(id, status))) settled++;
  }
  return settled;
}

// A gmail row still at sent, settled by its copies (at most 10, as
// listUnsettledSends reads them): each copy's last_event as SEVERAL_LAST_EVENT
// reads it, through note_delivery, which finds the row by any copy's id, so
// one delivered copy settles the row, and a copy that didn't arrive adds the
// note once. A copy whose `to` names none of the row's recipients (Julian's
// own copy, the studio's) changes nothing, as its event wouldn't. A copy
// Resend can't give is asked about again the next day. Whether the row was
// settled.
async function settleGmailRow(resend: Resend, send: UnsettledSend): Promise<boolean> {
  let settled = false;
  for (const copyId of send.copyResendIds) {
    const { data } = await resend.emails.get(copyId);
    if (!data) continue;
    const to = [data.to ?? []].flat().map((a) => addressOf(String(a)));
    if (!to.some((a) => send.recipients.includes(a))) continue;
    const step = SEVERAL_LAST_EVENT[data.last_event];
    if (!step) continue;
    const noted = await noteDelivery(copyId, step.status, step.note ?? null);
    if (noted && noted !== "missing" && step.status !== "sent") settled = true;
  }
  return settled;
}

// The Message-IDs no delivery event brought, from the daily Gmail check's
// walk of Resend's list (fileMissedGmailSends in
// src/lib/email/gmail-filing.ts), whose rows carry them where Resend's get
// never does: each site send from Julian's address (resendFrom) whose row
// still has none takes its row's (noteMessageId, by Resend id, never
// replacing one), and each alert from the last 30 days whose Message-ID
// never arrived (listMissingOwnerIds) has its id written on the message it
// was about. An error on one row skips it until the next day; the first is
// reported once. Returns how many alerts' ids were filled.
export async function fillMessageIds(
  listed: readonly { id: string; from?: string | null; message_id?: string | null }[],
): Promise<number> {
  const ids = new Map<string, string>();
  for (const row of listed) {
    const messageId = typeof row.message_id === "string" ? row.message_id.trim() : "";
    if (row.id && messageId) ids.set(row.id, messageId);
  }
  if (!ids.size) return 0;
  const site = addressOf(resendFrom());
  let failure: unknown;
  for (const row of listed) {
    const messageId = ids.get(row.id);
    if (!messageId || addressOf(row.from ?? "") !== site) continue;
    try {
      await noteMessageId(row.id, messageId);
    } catch (err) {
      failure ??= err;
    }
  }
  let filled = 0;
  for (const row of await listMissingOwnerIds()) {
    const messageId = ids.get(row.ownerResendId);
    if (!messageId) continue;
    try {
      if (await noteOwnerMessageId(row.ownerResendId, messageId)) filled++;
    } catch (err) {
      failure ??= err;
    }
  }
  if (failure) {
    Sentry.captureException(failure, { tags: { route: "cron/keepalive", stage: "owner-ids" }, level: "warning" });
  }
  return filled;
}

// ── Reading a received email ──

type ReceivedFull = Awaited<ReturnType<typeof fetchReceived>>;

// Who wrote a received email, by its address: Julian (ownerAddresses), then
// whoever the address is on the project now (personFor: the client, the
// partner, a second photographer or someone on the Cc list), or anyone else.
type Role = "owner" | PersonRole | "stranger";

type ReceivedMail = {
  emailId: string;
  // The project's token, and whether its address was only in Bcc or the
  // envelope.
  token: string;
  hidden: boolean;
  // The sender's bare address, and the From the row keeps (storedFrom).
  from: string;
  storedFrom: string;
  single: boolean;
  verdict: SenderVerdict;
  auth: { dkim: string; dmarc: string };
  to: string[];
  cc: string[];
  subject: string;
  text: string;
  // Its HTML as kept (cleanMailHtml), when it has any worth keeping.
  html?: string;
  // The links of its HTML as received, before cleanMailHtml cut any quote,
  // set only when it has no text part: its text (htmlText) then drops every
  // address, and an alert quoted in it keeps its admin link here. Read only
  // against the whole text (the "went straight to" notice), never against
  // the text above the quote.
  receivedHrefs?: string[];
  // Checked and in angle brackets.
  messageId?: string;
  inReplyTo?: string;
  // Gmail's own id for mail Julian sent from Gmail through Resend
  // (X-Gmail-Original-Message-ID), bare: the id every copy of it shares.
  gmailId?: string;
  // Its files. In mail from anyone but Julian these include the photos in
  // its body (receivedFiles' `inline`); his own are left off his relays.
  files: ReceivedFile[];
  // Whether an image over SKIPPED_IMAGE_NOTE_BYTES in its body was left out
  // (Julian's mail only).
  skippedImage: boolean;
  // mailKey, or reply-<email id> when it has no Message-ID.
  key: string;
  sentAt: string;
};

// The thread addresses a received email reached, one per project, and whether
// each was hidden. To and Cc are searched first, then Bcc and the envelope
// (received_for). A project's reply address wins over its filing address in
// the same fields, so one message to both (or two Resend copies of it) takes
// the reply path.
type Reached = { address: NonNullable<ReturnType<typeof findThreadAddress>>; hidden: boolean };
function threadAddressesOf(data: ReceivedData): Reached[] {
  const found = new Map<string, Reached>();
  const look = (list: string[], hidden: boolean) => {
    const reply = list.filter((r) => addressOf(r).startsWith("reply+"));
    for (const r of [...reply, ...list]) {
      const address = findThreadAddress([r]);
      if (address && !found.has(address.token)) found.set(address.token, { address, hidden });
    }
  };
  look([...(data.to ?? []), ...(data.cc ?? [])], false);
  look([...(data.bcc ?? []), ...(data.received_for ?? [])], true);
  return [...found.values()];
}

// Mail on the inbound domain that names no thread address is let go: nothing
// to file, and nothing to Sentry (Resend takes mail for any address there).
// Julian's is dealt with on every project it reached, and anyone else's on the
// first alone, whose person they are.
async function handleReceived(data: ReceivedData, origin: string) {
  const reached = threadAddressesOf(data);
  if (!reached.length) return;
  const settings = await getSiteSettings();
  const isOwner = ownerAddresses(settings).includes(addressOf(data.from));
  let read: Promise<ReceivedFull> | undefined;
  const email = () => (read ??= fetchReceived(data.email_id));
  for (const found of isOwner ? reached : reached.slice(0, 1)) {
    await receivedOn(found, data, { email, settings, isOwner, origin });
  }
}

// A received email on one project it reached.
async function receivedOn(
  found: Reached,
  data: ReceivedData,
  {
    email,
    settings,
    isOwner,
    origin,
  }: { email: () => Promise<ReceivedFull>; settings: OwnerSettings; isOwner: boolean; origin: string },
) {
  const project = await findProjectByReplyToken(found.address.token);
  if (!project) {
    Sentry.captureMessage("Mail reached a thread address that names no project", {
      level: "warning",
      tags: { route: "email/webhook", stage: "no-project" },
    });
    return;
  }

  const full = await email();
  const from = addressOf(data.from);
  const line = header(full.headers, "from") || data.from;
  const hash = mailHash(full.message_id);
  const key = hash ? mailKey(project.id, hash) : `reply-${data.email_id}`;
  // A quoted sign-in link (the partner's invite) never keeps a working token
  // on any row, alert or relay made from this text.
  const text = withoutSignInTokens((full.text?.trim() ? full.text : full.html ? htmlText(full.html) : "").slice(0, TEXT_MAX));
  // Resend's `to` is the address it received the email at (the thread
  // address), not the To line: an answer To the client with reply+ in Cc
  // arrives with `to` holding only reply+. So To and Cc are read from the
  // email's own headers, as its From line is, and Resend's lists stand in
  // only when a header names no address.
  const listed = (name: "to" | "cc", fallback: string[] | null | undefined) => {
    const named = headerAddresses(header(full.headers, name));
    return named.length ? named : (fallback ?? []);
  };
  const to = listed("to", data.to);
  const cc = listed("cc", data.cc);

  // The site's own mail looping back (its marker header, its alerts sender,
  // its client sender when that isn't one of Julian's addresses, or a
  // Message-ID one of its sends went out under, on any project), and
  // out-of-office notices and bounces: kept on the record, sent nowhere,
  // since sending them on could loop. A DKIM pass for julian@ proves the
  // domain sent it, not that Julian wrote it.
  const fromSite =
    isSiteMail(full.headers) ||
    from === alertsAddress() ||
    (from === addressOf(resendFrom()) && !isOwner) ||
    (await sentBySite(full.message_id));
  if (fromSite || isAutomated(full.headers)) {
    await recordMessage({
      projectId: project.id,
      direction: "in",
      kind: "reply",
      fromAddr: storedFrom(line, data.from, singleSender(line, data.from)),
      toAddr: to.join(", ") || undefined,
      ccAddr: cc.join(", ") || undefined,
      subject: data.subject,
      bodyText: stripQuoted(text) || text,
      resendId: data.email_id,
      idempotencyKey: key,
      status: "dropped",
      statusDetail: fromSite
        ? "Sent by the site itself, so it wasn't forwarded."
        : "An automatic reply, so it wasn't forwarded.",
      sentAt: data.created_at,
    });
    return;
  }

  const people = threadPeople(project);
  const role: Role = isOwner ? "owner" : (personFor(from, people) ?? "stranger");
  const photographer =
    role === "photographer" ? people.photographers.find((p) => addressOf(p.email) === from) : undefined;
  const log = found.address.mode === "log";

  if (log) {
    // A client's reply-all to Julian's Gmail answer reaches julian@ too, and
    // the Email Worker files that copy as theirs (src/lib/email/direct.ts),
    // so this one isn't filed again. Without the Worker set up, it's filed
    // here as before.
    const toStudio = [...to, ...cc].some(
      (r) => addressOf(r) === addressOf(settings.contactEmail) || addressOf(r) === addressOf(CONTACT_EMAIL),
    );
    if (role !== "owner" && toStudio && mailFilingEnabled()) return;
  } else if (role === "owner" && (await handledAlready(project.id, key))) {
    // A webhook retry, a replay or Resend's second copy of a message of
    // Julian's already dealt with: nothing is listed, sent or recorded again.
    return;
  }

  // The From fields are counted for anyone the site would believe.
  const counted = role === "owner" || (!log && role !== "stranger");
  const single = singleSender(line, data.from, counted ? await fromFieldCount(full) : undefined);
  const received = receivedFiles(full);
  const owner = role === "owner";
  const messageId = cleanMessageId(full.message_id);
  const inReplyTo = messageIds(header(full.headers, "in-reply-to"))[0];
  const mail: ReceivedMail = {
    emailId: data.email_id,
    token: found.address.token,
    hidden: found.hidden,
    from,
    storedFrom: storedFrom(line, data.from, single),
    single,
    verdict: senderVerdict(full),
    auth: authValues(full),
    to,
    cc,
    subject: data.subject,
    text,
    html: cleanMailHtml(full.html),
    receivedHrefs: full.text?.trim() ? undefined : linksOf(parseRich(full.html?.slice(0, TEXT_MAX))).map((l) => l.href),
    messageId: messageId ? bracketIds([messageId]) : undefined,
    inReplyTo: inReplyTo ? bracketIds([inReplyTo]) : undefined,
    gmailId: gmailIdOf(sentHeaders(full.headers)),
    files: owner ? received.files : [...received.files, ...received.inline],
    skippedImage: owner && received.inline.length > 0,
    key,
    sentAt: data.created_at,
  };

  if (log) return fileFromGmail(project, mail, settings, role === "owner");
  if (role === "owner") return ownerReply(project, mail, settings, origin);
  return theirReply(project, mail, role, photographer, origin);
}

// Whether a message of Julian's was dealt with already: a row holds its mail
// key (held, failed or filed) or its relay's key (relayed).
async function handledAlready(projectId: string, key: string): Promise<boolean> {
  const [own, relay] = await Promise.all([
    findMessageByKey(projectId, key),
    findMessageByKey(projectId, `relay-${key}`),
  ]);
  return !!(own || relay);
}

// The most of a raw copy read to count its From fields: its header block.
const RAW_HEAD_BYTES = 65_536;

// How many From fields a received email's header block holds (countFromFields),
// read from the start of its raw copy. A 5xx, a 429 or no answer is thrown, so
// the webhook answers 500 and Resend retries. No raw copy, a 4xx, or no blank
// line in the first 64 KB counts as none (so no single sender) and is
// reported.
async function fromFieldCount(full: ReceivedFull): Promise<number> {
  const notCounted = (why: string) => {
    Sentry.captureMessage(`A received email's From fields couldn't be counted: ${why}`, {
      level: "warning",
      tags: { route: "email/webhook", stage: "from-count" },
    });
    return 0;
  };
  const url = full.raw?.download_url;
  if (!url) return notCounted("it has no raw copy");
  const res = await fetch(url, {
    headers: { Range: `bytes=0-${RAW_HEAD_BYTES - 1}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status >= 500 || res.status === 429) throw new TransientError(`The raw copy answered ${res.status}`);
  if (!res.ok) return notCounted(`the raw copy answered ${res.status}`);
  const head = await firstBytes(res, RAW_HEAD_BYTES);
  const end = headerBlockEnd(head);
  if (end < 0) return notCounted("no blank line in its first 64 KB");
  return countFromFields(new TextDecoder().decode(head.subarray(0, end)));
}

// Up to `max` bytes of a response, read as they arrive; the rest is never
// downloaded.
async function firstBytes(res: Response, max: number): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array(await res.arrayBuffer()).subarray(0, max);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
    if (total >= max) {
      // What was read is enough; a cancel that fails changes nothing.
      void reader.cancel().catch(() => undefined);
      break;
    }
  }
  const out = new Uint8Array(Math.min(total, max));
  let at = 0;
  for (const chunk of chunks) {
    if (at >= out.length) break;
    const part = chunk.subarray(0, out.length - at);
    out.set(part, at);
    at += part.length;
  }
  return out;
}

// The fields every row about a received email shares, its cleaned HTML
// among them.
function receivedRow(project: { id: string }, mail: ReceivedMail) {
  return {
    projectId: project.id,
    fromAddr: mail.storedFrom,
    toAddr: mail.to.join(", ") || undefined,
    ccAddr: mail.cc.join(", ") || undefined,
    subject: mail.subject,
    bodyHtml: mail.html,
    messageId: mail.messageId,
    inReplyTo: mail.inReplyTo,
    attachments: mail.files,
    singleSender: mail.single,
    idempotencyKey: mail.key,
    sentAt: mail.sentAt,
  } satisfies Partial<NewMessage>;
}

// Mail from someone the site knows that it doesn't believe: counted in
// Sentry, tags only (the sender's role: owner, client, partner, photographer
// or cc), so a rise in held replies shows. Called once a row for it is new,
// so a retry or Resend's second copy isn't counted again.
function reportHeld(sender: Exclude<Role, "stranger">, mail: ReceivedMail) {
  Sentry.captureMessage("A known sender's mail was held", {
    level: "warning",
    tags: { route: "email/webhook", stage: "sender-auth", sender, dkim: mail.auth.dkim, dmarc: mail.auth.dmarc },
  });
}

// Why mail from Julian's address isn't believed, for the held row's detail
// and for the notice; undefined when it is.
function ownerDoubt(mail: ReceivedMail): { detail: string; notice: string } | undefined {
  if (!mail.single) {
    const many = `its ${ALERT_FRAGMENTS.manyAddresses}`;
    return { detail: many, notice: many };
  }
  if (mail.verdict.kind === "pass") return undefined;
  const results = `(DKIM ${mail.verdict.dkim}, DMARC ${mail.verdict.dmarc})`;
  return {
    detail: `${ALERT_FRAGMENTS.couldNotVerify} ${results}`,
    notice: `Resend couldn't verify it came from you ${results}`,
  };
}

const capitalized = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ── Julian's mail on reply+ ──

// Julian's reply on a project's thread, by the people rule. The people are
// the client, the partner and the Cc list. `named` is who it went to beside
// the studio's addresses, this thread's own addresses and the project's
// second photographers (who had his original and get no relay copy);
// `reached` are the people among them, `others` everyone else. In order:
//   1. reply+ was only a hidden copy: filed, since everyone named has it;
//   2. it also went to someone not on the project: filed, and when it left
//      out the client (or the partner, when there is one) he is told to
//      write it in Compose, which sends to both. With nothing to file (an
//      answer inside or below the quote, or only a pasted image), nothing is
//      recorded and he is told it wasn't sent;
//   3. it reached the client and the partner: filed, and nobody on the Cc
//      list gets a copy addressed only to them. One of them in Bcc counts as
//      reached once his gmail row says their copy went (hadFromGmail); with
//      both there and neither named, that row is the record and nothing more
//      is written;
//   4. otherwise it is relayed to the people it didn't reach (the client and
//      the partner in To, the Cc list in Cc), once the relay checks pass,
//      unless it answers the alert of a message that has moved to another
//      project since (its In-Reply-To names a row there): that alert's
//      Reply-To was this project's, so it is failed here, never relayed, and
//      he is told to write it there in Compose.
// A filed answer he sent from Gmail through Resend takes its Gmail email's
// key (fileOwnerMail), so the gmail row for its other copies becomes it.
// One notice tells him about anything that wasn't sent or that went out with
// an alert's text. His text is what stands above the quote, without the
// lines that only stand for an image in the body (Gmail's "[image: …]").
// With none, the files he attached are the message ("Attached: …"). What
// would be relayed can't be when it is only a photo pasted in the body (his
// relays leave those out) or when he wrote inside or below the quote,
// whatever stands above it (the relay would carry none of those words), so
// he is told; with nothing at all there is nothing to record. Held and
// failed rows record where the relay would have gone.
async function ownerReply(project: ThreadProject, mail: ReceivedMail, settings: OwnerSettings, origin: string) {
  const alerts = alertsAddress();
  const own = withoutImagePlaceholders(stripQuoted(mail.text, alerts));
  const body = own || (mail.files.length ? `Attached: ${mail.files.map((f) => f.filename).join(", ")}.` : "");
  const inQuote = answeredInQuote(mail.text, alerts);
  if (!body && !mail.skippedImage && !inQuote) return;
  const people = threadPeople(project);
  const studio = new Set(studioAddresses(settings));
  const named = [...new Set([...mail.to, ...mail.cc].map((r) => addressOf(r)))].filter(
    (a) =>
      a.includes("@") &&
      !studio.has(a) &&
      findThreadAddress([a])?.token !== mail.token &&
      personFor(a, people) !== "photographer",
  );
  const reached = named.filter((a) => personFor(a, people) !== undefined);
  const others = named.filter((a) => personFor(a, people) === undefined);
  // The couple an email may reach (the client, then the partner, unless it's
  // a surprise) and those of them it missed.
  const reach = await mailPeople(project, "email/webhook");
  const couple = threadRecipients(reach).to;
  const doubt = ownerDoubt(mail);
  const toRelay = !mail.hidden && !others.length && couple.some((a) => !named.includes(a));
  const copies = toRelay && !doubt ? await hadFromGmail(mail.gmailId) : undefined;
  let had = (copies?.to ?? []).filter((a) => !named.includes(a) && (isCouple(a, people) || personFor(a, people) === "cc"));
  if (had.length && couple.every((a) => had.includes(a))) {
    // Both in Bcc: his gmail row says who it reached, which the received email
    // can't. On another project's thread it doesn't show here, so it's relayed.
    if (copies?.projectId === project.id) return;
    had = [];
  }
  const missed = couple.filter((a) => !named.includes(a) && !had.includes(a));
  // A new row for a reply he isn't believed to have sent is counted.
  const counted = (recorded: boolean) => {
    if (recorded && doubt) reportHeld("owner", mail);
    return recorded;
  };

  // The notice's reasons, in the order it lists them.
  const reasons: Record<"held" | "others" | "alertWent" | "notSent" | "refused", string | undefined> = {
    held: undefined,
    others: undefined,
    alertWent: undefined,
    notSent: undefined,
    refused: undefined,
  };
  if (named.length && quotesAlert(mail.text, alerts, mail.receivedHrefs)) {
    reasons.alertWent = `It went straight to ${named.join(", ")} ${ALERT_FRAGMENTS.alertTextWent}`;
  }
  const notice = () =>
    noticeOwner(project, mail.key, [reasons.held, reasons.others, reasons.alertWent, reasons.notSent, reasons.refused], origin);
  const row = { ...receivedRow(project, mail), direction: "out" as const, bodyText: body };

  // Filed (1-3). The row keeps the To and Cc it went to.
  if (mail.hidden || others.length || !missed.length) {
    if (!mail.hidden && others.length && missed.length) {
      // Another project's thread address is nobody to add to the Cc list.
      const outsiders = others.filter((a) => !findThreadAddress([a]));
      const list = listOf(outsiders);
      const went = listOf([...(outsiders.length < others.length ? ["another project's thread"] : []), ...outsiders]);
      reasons.others = [
        `${body ? "It was filed, not sent" : "It wasn't sent"}: it also went to ${went}, ${outsiders.length ? ALERT_FRAGMENTS.othersNotOnProject : "so"} ${peopleNames(people, missed)} ${ALERT_FRAGMENTS.writeToCouple} ${peopleNames(people, couple)}.`,
        ...(outsiders.length ? [`To copy ${list} ${ALERT_FRAGMENTS.copyFromNowOn}.`] : []),
      ].join(" ");
    }
    // Nothing above the quote and no files: nothing to file, but the notice
    // still says what didn't go and when the alert's text went straight to
    // someone.
    if (!body) return reasons.others || reasons.alertWent ? notice() : undefined;
    const filed = await fileOwnerMail(
      {
        ...row,
        kind: "imported",
        status: doubt ? "unverified" : "sent",
        statusDetail: doubt ? `Sent from your address, but ${doubt.detail}, so it was filed for you only.` : undefined,
      },
      mail,
      !doubt,
    );
    if (!counted(!!filed)) return;
    if (doubt) reasons.held = `${capitalized(doubt.notice)}, so it was filed for you only.`;
    return notice();
  }

  // From here it would be relayed (4): held or failed rows stand for it,
  // under the received email's id, with the relay's To and Cc. A held row
  // says when an image in the body was left out, and Release carries that on
  // to the row that goes.
  const target = threadRecipients(reach, { reached: [...reached, ...had] });
  const relayRow = {
    ...row,
    kind: "relay" as const,
    toAddr: target.to.join(", ") || undefined,
    ccAddr: target.cc.join(", ") || undefined,
    resendId: mail.emailId,
  };
  const hold = async (detail: string) =>
    counted(
      !!(await recordMessage({
        ...relayRow,
        status: "unverified",
        statusDetail: mail.skippedImage ? `${detail} ${ALERT_FRAGMENTS.imageSkipped}` : detail,
      })),
    );
  const fail = async (detail: string) =>
    counted(!!(await recordMessage({ ...relayRow, status: "failed", statusDetail: detail })));

  // The message it answers moved to another project after its alert went:
  // the people here aren't the ones it was for.
  const moved = await movedTo(project, mail.inReplyTo, "email/webhook");
  if (moved) {
    if (!(await fail(`Not sent: ${movedAnswer(moved)}`))) return;
    reasons.notSent = `It wasn't sent: ${movedAnswer(moved)}`;
    return notice();
  }

  if (inQuote || !body) {
    const why = inQuote ? ALERT_FRAGMENTS.answeredInQuote : ALERT_FRAGMENTS.onlyImage;
    if (!(await fail(`Not sent: ${why}`))) return;
    reasons.notSent = `It wasn't sent: ${why}`;
    return notice();
  }

  if (quotesAlert(body, alerts, mail.receivedHrefs ? ownHrefs(mail.html) : undefined)) {
    if (!(await fail(`Not sent: ${ALERT_FRAGMENTS.alertTextKept} Write the reply in Compose.`))) return;
    reasons.notSent = `It wasn't sent: ${ALERT_FRAGMENTS.alertTextKept} Write the reply in Compose.`;
    return notice();
  }

  if (doubt) {
    if (!(await hold(`Sent from your address, but ${doubt.detail}, so it's waiting for you to send it.`))) return;
    reasons.held = `It's waiting for you: ${doubt.notice}.`;
    return notice();
  }

  // Verified: relayed, with its files.
  const neverSent = async (text: string) => {
    if (!(await fail(`Not sent: ${text}. ${ALERT_FRAGMENTS.shareAsLink}`))) return;
    reasons.notSent = `It wasn't sent: ${text}. ${ALERT_FRAGMENTS.shareAsLink}`;
    return notice();
  };
  const refused = async (clause: string) => {
    if (!(await hold(`Not sent yet: ${clause}. ${ALERT_FRAGMENTS.onceFixed}`))) return;
    reasons.refused = `It's waiting for you: ${clause}. ${ALERT_FRAGMENTS.onceFixed}`;
    return notice();
  };
  const problem = cantSend(mail.files);
  if (problem) return neverSent(cantSendText(problem));
  let files: LoadedFiles | undefined;
  if (mail.files.length) {
    const load = await loadReceivedFiles(mail.emailId, mail.files);
    if (load.kind === "never") return neverSent(cantSendText(load.problem));
    if (load.kind === "refused") {
      Sentry.captureException(load.refusal.error, {
        tags: { route: "email/webhook", stage: "relay-files", reason: load.refusal.reason },
      });
      return refused(`${ALERT_FRAGMENTS.refused} (${load.refusal.text})`);
    }
    files = load;
  }
  // The relay row says who had it from his Gmail already.
  const direct = [...reached, ...had];
  const hadIt = direct.length ? `${reachedNames(direct, people)} had it from your Gmail.` : "";
  const note = [mail.skippedImage ? ALERT_FRAGMENTS.imageSkipped : "", hadIt].filter(Boolean).join(" ");
  try {
    await relayToClient(project, {
      ownerSubject: mail.subject,
      body,
      bodyHtml: mail.html,
      key: `relay-${mail.key}`,
      ownerMessageId: mail.messageId,
      files,
      note: note || undefined,
      recipients: target,
    });
  } catch (err) {
    // A network failure is thrown, so Resend retries the webhook. A refusal
    // holds the reply for Release once it's fixed.
    if (!(err instanceof EmailError) || err.reason === "network" || err.reason === "already-sent") throw err;
    Sentry.captureException(err, { tags: { route: "email/webhook", stage: "relay-files", reason: "send" } });
    return refused(describeEmailFailure(err));
  }
}

// The links of Julian's cleaned HTML that the checks on his text above the
// quote read, for an answer with no text part and for the release of a held
// one: only while its text holds nothing stripQuoted would cut
// (quoteFreeHtml, the rule a row is drawn by), so a quote his text lost,
// which the relay never carries, can't refuse it. Gmail's and Apple Mail's
// quotes are cut from the HTML already.
function ownHrefs(html: string | undefined): string[] {
  const nodes = quoteFreeHtml(html);
  return nodes ? linksOf(nodes).map((link) => link.href) : [];
}

// Who a Gmail email of Julian's reached by copies of its own, and the project
// its gmail row is on: the recipients Gmail filing recorded for that very
// email, by its Gmail id. Nothing when no such row is there yet, or when it
// says anything went wrong with a copy, so whoever may have missed it is still
// sent the relay: a second copy is better than none.
async function hadFromGmail(gmailId: string | undefined): Promise<{ projectId: string; to: string[] } | undefined> {
  const key = gmailId ? gmailKey(gmailId) : undefined;
  const holder = key ? await findSendByKey(key) : null;
  const row = holder ? await getMessage(holder.id) : null;
  if (!row || row.kind !== "gmail" || row.statusDetail || !WENT_OUT.includes(row.status)) return undefined;
  return { projectId: row.projectId, to: addressesIn(row.toAddr) };
}

// Files a message of Julian's that the thread keeps rather than relays. One
// he sent from Gmail through Resend (Gmail's id in its headers) and that is
// believed to be his takes the key its Gmail email's row is kept under
// (gmailKey) in place of its mail key, with Gmail's id as its owner id, once
// the copy columns exist: a gmail row there already (its copies that went
// straight to people, filed first) becomes this row (fileOverGmail), and
// later copies find the key taken. Mail that isn't believed keeps its mail
// key, so it never takes a gmail row's place.
//
// The key is one row's across every project, so when it's held on another
// project's thread, which the email was addressed to as well, this project
// gets a row of its own, keyed by the project and Gmail's id. It leaves out
// the owner id, so an answer to that email still files where the first row is.
// A row this same delivery filed, moved to another project since, is left
// where it is.
//
// Answers the row's id when it is new or turned, null when the message was
// filed already.
async function fileOwnerMail(row: NewMessage, mail: ReceivedMail, believed: boolean): Promise<string | null> {
  const gmailId = believed && copyColumnsPresent() ? mail.gmailId : undefined;
  const key = gmailId ? gmailKey(gmailId) : undefined;
  if (!gmailId || !key) return recordMessage(row);
  const filed: NewMessage = { ...row, idempotencyKey: key, ownerMessageId: bracketIds([gmailId]) };
  const id = (await recordMessage(filed)) ?? (await fileOverGmail(key, filed));
  if (id) return id;
  const holder = await findSendByKey(key);
  const other = holder && holder.projectId !== row.projectId ? await getMessage(holder.id) : null;
  const ownKey = ownGmailKey(row.projectId, gmailId);
  if (!other || !ownKey || sameDelivery(other, mail)) return null;
  return recordMessage({ ...row, idempotencyKey: ownKey });
}

// The key of a Gmail email's row on a second project it was addressed to: the
// project's mail key for Gmail's own id.
function ownGmailKey(projectId: string, gmailId: string | undefined): string | undefined {
  const hash = mailHash(gmailId);
  return hash ? mailKey(projectId, hash) : undefined;
}

// Whether a filed row came from this very delivery. Each copy of a Gmail email
// has a Message-ID of its own; a row from log+ keeps none, and is told by when
// it arrived.
const sameDelivery = (row: Pick<ClientMessage, "messageId" | "sentAt">, mail: ReceivedMail) =>
  row.messageId
    ? cleanMessageId(row.messageId) === cleanMessageId(mail.messageId)
    : Date.parse(row.sentAt) === Date.parse(mail.sentAt);

// The project the message an answer names (its In-Reply-To: an alert's
// Message-ID, which the row it was about keeps) is on now, when that isn't
// the project the answer reached; undefined otherwise. A reply follows a
// moved row (findProjectByMessageIds reads where it is now, its In-Reply-To
// first). A row moved to another session of the project's booking with the
// same pair of addresses counts as not moved: the couple it was for is the
// one the answer reaches (sameCouple). Nor has an email of his that this
// project has its own row for, beside another project's (fileOwnerMail).
// `route` tags the booking's read.
async function movedTo(
  project: Pick<ThreadProject, "id" | "bundleId" | "email" | "partnerEmail">,
  inReplyTo: string | undefined,
  route: string,
): Promise<ThreadProject | undefined> {
  const ids = messageIds(inReplyTo);
  if (!ids.length) return undefined;
  const own = ownGmailKey(project.id, ids[0]);
  if (own && (await findMessageByKey(project.id, own))) return undefined;
  const found = await findProjectByMessageIds(ids, { first: inReplyTo });
  if (!found || found.id === project.id) return undefined;
  return (await sameCouple(project, found, route)) ? undefined : found;
}

// Whether two projects are sessions of one booking with one pair of
// addresses: the same `bundle_id`, which a booking names (a group with no
// booking row is no booking), and the same pair (bookingPair), so a session
// whose pair was changed by hand is another couple's.
async function sameCouple(
  a: Pick<ThreadProject, "bundleId" | "email" | "partnerEmail">,
  b: Pick<ThreadProject, "bundleId" | "email" | "partnerEmail">,
  route: string,
): Promise<boolean> {
  if (!a.bundleId || a.bundleId !== b.bundleId) return false;
  if (!samePair(bookingPair(a.email, a.partnerEmail), bookingPair(b.email, b.partnerEmail))) return false;
  return !!(await getBooking(a.bundleId, route));
}

// Why an answer to a moved message didn't go, after "Not sent: " or "It
// wasn't sent: ", naming the project it moved to as Move names it.
const movedAnswer = (to: ThreadProject) =>
  `the message it answers moved to ${projectDisplayName(to)}. Write it there in Compose.`;

// The people an answer of Julian's reached directly, as his views name them:
// the client and the partner by first name, someone on the Cc list by
// address ("Avery", "Avery and Sam", "Avery and planner@x.com").
function reachedNames(reached: string[], people: ProjectPeople): string {
  const role = (a: string) => personFor(a, people);
  const names = [
    ...(reached.some((a) => role(a) === "client") ? [clientFirst(people.client)] : []),
    ...(people.partner && reached.some((a) => role(a) === "partner") ? [partnerFirst(people.partner)] : []),
    ...reached.filter((a) => role(a) === "cc"),
  ];
  return listOf(names);
}

// The one notice about a reply of Julian's that wasn't sent as he wrote it,
// listing every reason that applies. From the alerts address, with no
// Reply-To and no thread headers; once per message (its key). A failed
// notice is reported and never thrown.
async function noticeOwner(
  project: Pick<ThreadProject, "id" | "projectName" | "clientName">,
  key: string,
  reasons: (string | undefined)[],
  origin: string,
) {
  const lines = reasons.filter((r): r is string => !!r);
  if (!lines.length) return;
  const subject = `About your reply on ${threadLabel(project)}`;
  try {
    await emailOwner({
      subject,
      heading: subject,
      lines,
      cta: { label: "Open the thread →", href: `${origin}/admin/projects/${project.id}?tab=messages` },
      idempotencyKey: `notice-${key}`,
    });
  } catch (err) {
    Sentry.captureException(err, { tags: { route: "email/webhook", stage: "owner-notice" }, level: "warning" });
  }
}

// ── The people's, a second photographer's and a stranger's mail ──

// A message on reply+ from anyone but Julian: recorded (received when the
// sender is known, verified and named alone, held otherwise, as a surprise's
// partner's always is), then Julian is alerted. The client's and the partner's
// alerts read alike and join the couple's conversation in his Gmail; so does a
// Cc person's, naming their address; a second photographer's gets its own. A
// stranger's row keeps no single-sender answer (its From fields were never
// counted), so it can never be confirmed. On the first delivery a failed alert
// is thrown, so the webhook answers 500 and Resend retries. A retry finds the
// row by its key and alerts again, under the same key, when no alert id was
// saved; a network failure is thrown again, and a permanent refusal is
// reported and given up. A stranger's row is never alerted twice.
async function theirReply(
  project: ThreadProject,
  mail: ReceivedMail,
  role: Exclude<Role, "owner">,
  photographer: ThreadPerson | undefined,
  origin: string,
) {
  const people = threadPeople(project);
  const known = role !== "stranger";
  const verified = known && mail.single && mail.verdict.kind === "pass";
  // The partner of a surprise writes to Julian alone.
  const leftOut = verified && role === "partner" && (await surpriseOn(project.id, "email/webhook"));
  const received = verified && !leftOut;
  // Whose address a held row names.
  const whose =
    role === "photographer" && photographer
      ? `${alertSenderName(photographer, "photographer")}'s address`
      : role === "partner" && people.partner
        ? `${partnerFirst(people.partner)}'s address`
        : role === "cc"
          ? mail.from
          : `${clientFirst(people.client)}'s address`;
  const detail = !known
    ? STRANGER_DETAIL
    : verified
      ? leftOut
        ? LEFT_OUT_DETAIL
        : undefined
      : !mail.single || mail.verdict.kind === "pass"
        ? `Its ${ALERT_FRAGMENTS.manyAddresses}, so it's only shown to you.`
        : `From ${whose}, but ${ALERT_FRAGMENTS.couldNotVerify} (DKIM ${mail.verdict.dkim}, DMARC ${mail.verdict.dmarc}), so it's only shown to you. If it's theirs, confirm it.`;
  const body = stripQuoted(mail.text) || mail.text;
  const rowId = await recordMessage({
    ...receivedRow(project, mail),
    ...(known ? {} : { singleSender: undefined }),
    direction: "in",
    kind: "reply",
    bodyText: body,
    resendId: mail.emailId,
    status: received ? "received" : "unverified",
    statusDetail: detail,
  });
  if (rowId && role !== "stranger" && !verified) reportHeld(role, mail);

  // Whether the message is held and whether its From line named one sender
  // come from its row: this delivery's on the first, the stored row's on
  // Resend's retry of the same delivery, whose own checks may read
  // differently.
  const audience = (held: boolean): AlertAudience =>
    role === "stranger"
      ? { to: "stranger" }
      : role === "photographer" && photographer
        ? { to: held ? "photographer-held" : "photographer", photographer }
        : role === "cc"
          ? { to: held ? "person-held" : "person", email: mail.from }
          : { to: held ? "client-held" : "client", who: role === "partner" ? "partner" : "client" };
  const alert = (id: string, held: boolean, single: boolean) =>
    forwardToOwner(project, {
      audience: audience(held),
      single,
      // A stranger's alert id isn't saved: their row is never alerted again.
      ...(role === "stranger" ? { key: `alert-${id}` } : { rowId: id }),
      from: mail.from,
      subject: mail.subject,
      body,
      messageId: mail.messageId,
      inReplyTo: mail.inReplyTo,
      files: mail.files.length ? { emailId: mail.emailId, files: mail.files } : undefined,
      leftOut,
      origin,
    });

  if (rowId) {
    await alert(rowId, !received, mail.single);
    return;
  }
  // The row under this key may be the Worker's copy of the same message to
  // julian@ (kind direct), which Julian has in Gmail already, or a dropped
  // copy (the site's own mail, an automatic reply): only a received or held
  // reply row whose alert never went is alerted again, and only on Resend's
  // retry of the delivery that made it. The key comes from a Message-ID the
  // sender chooses, so another email under it (a forged reuse, or a second
  // Resend copy) never stands in for the row's own alert.
  if (role === "stranger") return;
  const existing = await findMessageByKey(project.id, mail.key);
  if (!existing || existing.direction !== "in" || existing.kind !== "reply" || existing.ownerResendId) return;
  if (existing.resendId !== mail.emailId) return;
  if (existing.status !== "received" && existing.status !== "unverified") return;
  try {
    await alert(existing.id, existing.status === "unverified", existing.singleSender ?? mail.single);
  } catch (err) {
    const permanent =
      err instanceof EmailError && (err.reason === "rejected" || err.reason === "not-configured" || err.reason === "own-address");
    if (!permanent) throw err;
    Sentry.captureException(err, { tags: { route: "email/webhook", stage: "alert-retry" }, level: "warning" });
  }
}

// ── Filing from Gmail (log+) ──

// Julian forwarded mail from Gmail to log+<token>@, or wrote to it directly:
// each forwarded message is filed on the thread with its own sender, To, Cc
// and date (log+ believes each block, since Julian chooses what he forwards
// there), one row per block, but for a block the project has a row for already
// (forwardedAlready). A row that's held or never went isn't one: forwarding
// vouches for it. One that is his gmail row, which only he sees, becomes the
// filed one when it's the block's own email beyond doubt and went to those of
// the couple the block names (forwardShows), so the couple sees it as they do
// any mail he files (fileOverGmail); any other stays his alone. Mail written to
// it directly is one row with its To and Cc beside the site's own addresses and
// its cleaned HTML, under its Gmail email's key when it carries Gmail's id
// (fileOwnerMail), so the copies of it that went straight to people meet it
// there. Nothing is sent, and no row keeps a Message-ID (a block's would be the
// forward's). Mail there that isn't verifiably Julian's is kept whole, for him
// only.
async function fileFromGmail(
  project: ThreadProject,
  mail: ReceivedMail,
  settings: OwnerSettings,
  owner: boolean,
) {
  const trusted = owner && mail.single && mail.verdict.kind === "pass";
  if (!trusted) {
    const id = await recordMessage({
      ...receivedRow(project, mail),
      messageId: undefined,
      inReplyTo: undefined,
      direction: "in",
      kind: "imported",
      bodyText: mail.text,
      resendId: mail.emailId,
      status: "unverified",
      statusDetail: "Sent to the filing address by someone other than you, so it's only shown to you.",
    });
    if (id && owner) reportHeld("owner", mail);
    return;
  }
  const owners = ownerAddresses(settings);
  const domain = inboundDomain()?.toLowerCase();
  const beside = (list: string[]) =>
    list.filter((r) => !domain || !addressOf(r).endsWith(`@${domain}`)).join(", ") || undefined;
  const forwarded = parseForwarded(mail.text);
  if (!forwarded.length) {
    await fileOwnerMail(
      {
        projectId: project.id,
        direction: "out",
        kind: "imported",
        fromAddr: mail.storedFrom,
        toAddr: beside(mail.to),
        ccAddr: beside(mail.cc),
        subject: mail.subject,
        bodyText: stripQuoted(mail.text) || mail.text,
        bodyHtml: mail.html,
        idempotencyKey: mail.key,
        status: "sent",
        sentAt: mail.sentAt,
      },
      mail,
      true,
    );
    return;
  }
  const rows = (await listMessagesOf([project.id])).filter((m) => CLIENT_VISIBLE.includes(m.status));
  const people = threadPeople(project);
  const there = forwardedAlready(forwarded, rows, people);
  for (const [i, m] of forwarded.entries()) {
    const fromOwner = owners.includes(addressOf(m.from));
    const filed: NewMessage = {
      projectId: project.id,
      direction: fromOwner ? "out" : "in",
      kind: "imported",
      fromAddr: m.from,
      toAddr: m.to || undefined,
      ccAddr: m.cc || undefined,
      subject: m.subject,
      bodyText: m.body,
      idempotencyKey: `${mail.key}-${i}`,
      status: fromOwner ? "sent" : "received",
      sentAt: m.date,
    };
    const at = there.get(i);
    if (at === undefined) await recordMessage(filed);
    else if (forwardShows(rows[at], m, people)) await showGmailRow(rows[at], filed);
  }
}

// Turns his gmail row into the one a forward of the same email files, with the
// To and Cc the forward names, never the recipients the row gathered (a Bcc
// among them). What the row knows better stays: when it went and how it fared,
// its whole text and its HTML.
async function showGmailRow(row: ClientMessage, filed: NewMessage): Promise<void> {
  if (!row.idempotencyKey) return;
  const { bodyHtml } = (await getMessage(row.id, { html: true })) ?? {};
  await fileOverGmail(row.idempotencyKey, {
    ...filed,
    bodyText: row.bodyText,
    bodyHtml: bodyHtml || undefined,
    status: row.status,
    statusDetail: row.statusDetail,
    sentAt: row.sentAt,
  });
}

// ── Relays ──

export type RelayFiles = LoadedFiles;

// Sends Julian's words to the project's people on the thread, in the same
// branded layout as a composed email: his replies from Gmail, and held ones
// he releases. The text part is his text; the HTML is drawn from it, each
// Gmail "words <address>" named by the matching link of his own HTML
// (relayNodes). It goes to the To and Cc its caller names (`recipients`): the
// people an email may reach (mailPeople) less those who had his email
// directly, or the ones a release was held for; with nobody left in To,
// nothing is sent or recorded (null). With anyone in Cc, the form links lose
// their key (withoutSessionKeys): the project's, and on a booking every
// session's, since another session's keyed link can sit in the conversation;
// in the email and on its row, its text and HTML alike. `key` is the send's
// idempotency key (relay-<mail key>, or release-<held id>): a row already
// holding it means it went, so nothing is sent or recorded again.
// It goes as "Re: <thread subject>", the subject read across the session's
// booking (readThreadRows, whose read the send's headers are built from
// too); with none yet, under Julian's own subject, unless that answers one
// of the site's alerts, when it is "Re: <project label>". A thread that
// can't be read is thrown, so nothing goes under a subject of the session's
// own. `route` tags the read's reports (the webhook's unless given). The row
// is out / relay / sent, with its To and Cc,
// `ownerMessageId` (his original), `bodyHtml` (his own email's, cleaned,
// never the template's) and the files it carried; Resend answering
// that the key went already with another body counts as sent, recorded with
// the same To and Cc and no Resend id. No failed row is written here (the
// caller keeps its own) and no Bcc goes. Throws EmailError when the send
// fails.
export async function relayToClient(
  project: ThreadProject,
  relay: {
    ownerSubject?: string;
    body: string;
    // The HTML of Julian's own email, as kept (cleanMailHtml): the row keeps
    // it, and the email's links take their words from it.
    bodyHtml?: string;
    key: string;
    ownerMessageId?: string;
    files?: RelayFiles;
    // A note the sent row carries (an embedded image left out, who had it
    // from Gmail).
    note?: string;
    // Exactly who it goes to.
    recipients: { to: string[]; cc: string[] };
    route?: string;
  },
): Promise<{ resendId: string | null; repeated: boolean; to: string[]; cc: string[] } | null> {
  const { to, cc } = relay.recipients;
  if (!to.length) return null;
  if (await findMessageByKey(project.id, relay.key)) return { resendId: null, repeated: true, to, cc };
  const rows = await readThreadRows(project.id, { route: relay.route ?? "email/webhook" });
  const current = threadSubject(rows.rows, rows.rowPeople);
  const subject = current ? `Re: ${current}` : clientSubject(relay.ownerSubject, undefined, threadLabel(project));
  // The form keys stay with the couple: links sent to a Cc open empty, and
  // the row's text and HTML keep none either.
  const keyless = (value: string) => (cc.length ? withoutSessionKeys(value, [project.id, ...rows.sessions]) : value);
  const body = keyless(relay.body);
  const bodyHtml = relay.bodyHtml ? keyless(relay.bodyHtml) : undefined;
  const html = await render(
    BrandedEmailLayout({ preview: subject, children: PipelineEmailTemplate({ nodes: relayNodes(body, bodyHtml) }) }),
  );
  const files = relay.files?.files.length ? relay.files : undefined;
  try {
    const sent = await sendEmail({
      to,
      cc,
      subject,
      text: body,
      html,
      idempotencyKey: relay.key,
      recordFailure: false,
      ...(files ? { attachments: files.attachments } : {}),
      thread: {
        projectId: project.id,
        kind: "relay",
        ownerMessageId: relay.ownerMessageId,
        rows,
        files: files?.files,
        detail: relay.note,
        bodyHtml,
      },
    });
    return { resendId: sent.id, repeated: !!sent.repeated, to, cc };
  } catch (err) {
    if (!(err instanceof EmailError) || err.reason !== "already-sent") throw err;
    // It went under this key before, with another body: recorded as sent, so
    // the thread shows it and the key stops later runs.
    await recordMessage({
      projectId: project.id,
      direction: "out",
      kind: "relay",
      fromAddr: resendFrom(),
      toAddr: to.join(", "),
      ccAddr: cc.join(", ") || undefined,
      subject,
      bodyText: body,
      bodyHtml,
      idempotencyKey: relay.key,
      ownerMessageId: relay.ownerMessageId,
      attachments: files?.files,
      status: "sent",
      statusDetail: relay.note,
    });
    return { resendId: null, repeated: true, to, cc };
  }
}

// What releasing a held reply came to: nothing held under that id; released
// now or before (the row that went, and whether it went before); or refused,
// with the status and the reason the route answers.
export type ReleaseOutcome =
  | { kind: "not-found" }
  | { kind: "released"; row: KeyedMessage | null; repeated: boolean }
  | { kind: "refused"; status: 409 | 422; error: string };

// The route a release's reads report under (the owner's Release button).
const RELEASE_ROUTE = "admin/messages";

// Sends a held reply of Julian's (the Release button): his reply held as
// unverified, or for files Resend refused. A reply already released answers
// as released, sending nothing. It goes only to the people it was held for
// who are still on the project at that address (releaseTarget): To those in
// its To still the client or the partner, Cc those in its Cc still on the Cc
// list, and never the partner of a surprise (mailPeople). A row with no To
// recorded goes to the client, and a hold for others from before the people
// rule to the client's current address alone, as its detail promised. One
// answering the alert of a message that has moved to another project since
// (another session of its booking with the same pair of addresses doesn't
// count: movedTo), with none of its To left, or one still quoting an alert, is
// refused (409). Its files are listed again (their links last an hour); past
// Resend's 30 days, or when one still can't go, it is refused (422). It is
// relayed with the held copy's Message-ID as Julian's (and the held copy's
// note about an image left out of the body), and the held copy then reads
// "Sent after review.", also when an earlier press sent it but couldn't mark
// it. Its kept HTML names its links and stays on the row that goes, and the
// alert check reads that HTML's links too (ownHrefs). A failure to list,
// download or send is thrown; one that may clear on its own as a network
// failure, so the answer says to try again.
export async function releaseHeldReply(messageId: string, projectId?: string): Promise<ReleaseOutcome> {
  const held = await getMessage(messageId, { html: true });
  if (!held || held.direction !== "out" || held.kind !== "relay") return { kind: "not-found" };
  if (projectId !== undefined && held.projectId !== projectId) return { kind: "not-found" };
  const key = `release-${held.id}`;
  const before = await findMessageByKey(held.projectId, key);
  if (before) {
    if (held.status === "unverified") await setMessageStatus(held.id, "dropped", RELEASED_DETAIL);
    return { kind: "released", row: before, repeated: true };
  }
  if (held.status !== "unverified") return { kind: "not-found" };
  const project = await getThreadProject(held.projectId);
  if (!project) return { kind: "not-found" };
  const moved = await movedTo(project, held.inReplyTo, RELEASE_ROUTE);
  if (moved) return { kind: "refused", status: 409, error: `Not sent: ${movedAnswer(moved)}` };
  const reach = await mailPeople(project, RELEASE_ROUTE);
  const target = releaseTarget(held, reach);
  if (!target.to.length) {
    return {
      kind: "refused",
      status: 409,
      // Held for the partner alone, who is left out for now.
      error: releaseTarget(held, threadPeople(project)).to.length
        ? PARTNER_LEFT_OUT
        : "Nobody it was held for is on the project at that address now. Write it in Compose.",
    };
  }
  if (!canRelease(held, Date.now(), reach, held.projectId)) {
    return {
      kind: "refused",
      status: 422,
      error: `Its files are past the ${RECEIVED_FILES_DAYS} days Resend keeps them. Write it in Compose and share the files as links.`,
    };
  }
  const body = held.bodyText ?? "";
  if (quotesAlert(body, alertsAddress(), ownHrefs(held.bodyHtml))) {
    return { kind: "refused", status: 409, error: "This reply still has the alert's text in it. Write it in Compose instead." };
  }

  let files: LoadedFiles | undefined;
  const list = storedFiles(held.attachments);
  if (list.length) {
    if (!held.resendId) {
      return { kind: "refused", status: 422, error: `Its files can't be fetched again. ${ALERT_FRAGMENTS.shareAsLink}` };
    }
    const load = await loadReceivedFiles(held.resendId, list).catch((err: unknown) => {
      throw isTransient(err) ? new EmailError("network", err instanceof Error ? err.message : String(err)) : err;
    });
    if (load.kind === "never") {
      return { kind: "refused", status: 422, error: `${cantSendText(load.problem)}. ${ALERT_FRAGMENTS.shareAsLink}` };
    }
    if (load.kind === "refused") {
      return {
        kind: "refused",
        status: 422,
        error: `Not sent: ${ALERT_FRAGMENTS.refused} (${load.refusal.text}). ${ALERT_FRAGMENTS.shareAsLink}`,
      };
    }
    files = load;
  }
  await relayToClient(project, {
    ownerSubject: held.subject,
    body,
    bodyHtml: held.bodyHtml ?? undefined,
    key,
    ownerMessageId: held.messageId,
    files,
    note: held.statusDetail?.includes(ALERT_FRAGMENTS.imageSkipped) ? ALERT_FRAGMENTS.imageSkipped : undefined,
    recipients: { to: target.to, cc: target.cc },
    route: RELEASE_ROUTE,
  });
  await setMessageStatus(held.id, "dropped", RELEASED_DETAIL);
  return { kind: "released", row: await findMessageByKey(held.projectId, key), repeated: false };
}

// ── Alerts to Julian ──

// Who an alert carries a message from, which decides its conversation in
// Julian's Gmail: the client's or the partner's reply (`who`, verified or
// held), a Cc person's (their address, verified or held) and a portal post
// (named by its poster) join the couple's conversation; a second
// photographer's message (verified or held, with their stored record) gets
// its own; a stranger's keeps the "[Held for review]" subject.
export type AlertAudience =
  | { to: "client" | "client-held"; who?: "client" | "partner" }
  | { to: "stranger" | "portal" }
  | { to: "person" | "person-held"; email: string }
  | { to: "photographer" | "photographer-held"; photographer: ThreadPerson };

// What an alert reads of a project's record to name the site's own links
// in a message (siteLinkWords).
type AlertRecord = Pick<ClientRecordSafe, "id" | "serviceType" | "documents">;

// The project an alert is about: its id and names, and, from a caller that
// holds the full record (the portal's route), its documents and service, so
// the site's own links in the message are named without reading it again.
export type AlertProject = Pick<ThreadProject, "id" | "clientName" | "projectName"> &
  Partial<Pick<ClientRecordSafe, "serviceType" | "documents">>;

export type AlertMessage = {
  audience: AlertAudience;
  // For a held sender: whether the From line named one sender. When it named
  // more (false), the alert says so, and offers no "It's from …".
  single?: boolean;
  // The row the alert is about: the alert's key is alert-<row id>, and its
  // Resend id is saved on the row (owner_resend_id) for its Message-ID.
  rowId?: string | null;
  // A key of its own, in place of alert-<row id> (nothing is then saved
  // unless rowId is given too).
  key?: string;
  // The sender's address: named in a stranger's alert, and read for who
  // posted in the portal (the client or the partner).
  from?: string;
  // The sender's own subject, read only when the thread has none.
  subject?: string;
  body: string;
  // A portal post's cleaned HTML (cleanWrittenHtml), which the alert's HTML
  // part draws the message from; any other message is drawn from `body`.
  bodyHtml?: string;
  // The carried message's own Message-ID, and the one it answers (read to
  // tell the client's answer to a people notice).
  messageId?: string;
  inReplyTo?: string;
  // The received email's files: attached for a verified sender, named for
  // the rest. `loaded` are files read already.
  files?: { emailId: string; files: ReceivedFile[] };
  loaded?: LoadedFiles;
  // A first line in place of the audience's own.
  intro?: string;
  // From the partner of a surprise: held though it's verified, since the
  // conversation is one they're left out of.
  leftOut?: boolean;
  origin: string;
  // The route Sentry's tags name (the webhook unless given).
  route?: string;
};

// The address a people notice named, when a message answers one: its
// In-Reply-To is the notice's Message-ID, or its subject (prefixes
// stripped) is the notice's, as the couple's portal reads these
// (peopleNotices in src/lib/message-visibility.ts). On a booking the rows
// are every session's, so an answer on one session to a notice sent on
// another is told too. Undefined otherwise.
function noticeAnswered(rows: ThreadRow[], m: Pick<AlertMessage, "inReplyTo" | "subject">): string | undefined {
  const ids = messageIds(m.inReplyTo);
  const key = subjectKey(m.subject);
  const notice = rows.find((r) => {
    if (r.direction !== "out" || r.kind !== "update") return false;
    const id = cleanMessageId(r.messageId);
    return (!!id && ids.includes(id)) || (!!key && subjectKey(r.subject) === key);
  });
  return notice ? addressesIn(notice.subject)[0] : undefined;
}

// Tells Julian about a message on a project's thread. It reads the thread
// once (across the session's booking, readThreadRows), for the subject, his
// ids, the people notices and the people's names (the session's own). A
// thread that can't be read is thrown, as the alert's people come from that
// read. On a booking of two or more sessions, the couple's alerts and a
// second photographer's open with a line of their own naming the session
// ("Session: <name>, in <label>.", sessionLine), above the first line or the
// `intro` that replaces it:
//   - the couple's conversation (the client's or the partner's reply, a Cc
//     person's, held or not, and a portal post) goes as "Re: <thread
//     subject>" (with none: the sender's own subject, or "Re: <project
//     label>"), with In-Reply-To and References from his ids
//     (threadReferences), Reply-To the project's reply address, From "<name>
//     via the site", and a last line naming who an answer reaches (the
//     client, the partner and the Cc list, without a surprise's partner, as
//     mailPeople has them). The client's answer to a people notice says which
//     address it was about, and to take them off first if they shouldn't get
//     the answer;
//   - a second photographer's goes as "<name> (second photographer) on
//     <project label>: <their subject>", threaded under their earlier alerts
//     on this session only, with Reply-To their stored address;
//   - a stranger's goes as "[Held for review] <their subject>", with no
//     Reply-To and no thread headers.
// Names come from the record, never the email (alertFromName); a Cc person
// is named by their address. Files: a verified sender's are attached; when
// they can't be read or sent, the alert goes without them and names them,
// and Sentry gets a warning. The HTML part has the text part's lines in the
// branded notification layout: the message drawn as it was written (a
// portal post from its cleaned HTML, `bodyHtml`; anything else from its
// text by the named-link rules), each link that isn't the site's own with
// its host, address or number beside it, "Open the thread" a named link, and
// every line after it word for word. A send whose HTML can't be drawn goes
// as text alone. Returns Resend's id, saved on the row when given. A key Resend already took with another body means the alert went:
// nothing more is sent or saved. Throws EmailError when the alert doesn't go.
export async function forwardToOwner(project: AlertProject, m: AlertMessage): Promise<{ id: string | null }> {
  const route = m.route ?? "email/webhook";
  // The message as written, and which of its links are the site's own: the
  // record is read beside the reads below, only when there is a message.
  const written = m.bodyHtml ? parseRich(m.bodyHtml) : [];
  const hasMessage = written.length > 0 || !!m.body.trim();
  const linkRecord = hasMessage ? alertLinkRecord(project, route) : Promise.resolve(undefined);
  const [settings, read] = await Promise.all([getSiteSettings(), readThreadRows(project.id, { route })]);
  const { people } = read;
  const paperLinksRead = hasMessage && read.booking ? alertBookingLinks(read.booking.id, route) : Promise.resolve([]);
  // The session's line, on a booking of two or more; a stranger's alert
  // names the project as it always has.
  const atSession =
    m.audience.to === "stranger" ? Promise.resolve(undefined) : sessionLine(project.id, read.booking, route);
  const label = threadLabel(project);
  const first = clientFirst(people.client);
  const audience = m.audience;
  const held = audience.to === "client-held" || audience.to === "photographer-held" || audience.to === "person-held";
  // Why a held message is held: its From line named more than one address
  // (nothing to confirm), or Resend couldn't verify the address.
  const why = m.single === false ? `its ${ALERT_FRAGMENTS.manyAddresses}` : ALERT_FRAGMENTS.couldNotVerify;
  const photographer = "photographer" in audience ? audience.photographer : undefined;
  const ccPerson = "email" in audience ? addressOf(audience.email) : undefined;
  // Which of the couple wrote: the partner when the audience says so, or a
  // portal post's poster is the partner's address.
  const partner =
    (audience.to === "client" || audience.to === "client-held"
      ? audience.who === "partner"
      : audience.to === "portal" && personFor(m.from, people) === "partner") && people.partner
      ? people.partner
      : undefined;
  const name = photographer
    ? alertSenderName(photographer, "photographer")
    : ccPerson
      ? alertSenderName({ email: ccPerson }, "cc")
      : partner
        ? alertSenderName(partner, "partner")
        : alertSenderName(people.client, "client");
  // How the files line and the confirm button name the sender.
  const whose = photographer ? name : ccPerson ? ccPerson : partner ? partnerFirst(partner) : first;

  // The files: attached for a verified sender when they can be read.
  const names = (m.loaded?.files ?? m.files?.files ?? []).map((f) => f.filename);
  const attachable = audience.to === "client" || audience.to === "person" || audience.to === "photographer";
  const loaded = m.loaded ?? (attachable && m.files?.files.length ? await alertFiles(m.files, route) : null);
  const list = names.join(", ");
  // A held message's files go to Julian on "It's from" only when they could
  // go by email to him at all (sendConfirmedFiles).
  const ownerProblem = held && m.files?.files.length ? cantSend(m.files.files, OWNER_FILES_MAX_BYTES) : null;
  const namedFiles = !names.length
    ? undefined
    : held && m.single !== false && !ownerProblem
      ? `Attached to the email: ${list}. Press "It's from ${whose}" on the thread and they'll be sent to you. ${ALERT_FRAGMENTS.filesKept}`
      : held && ownerProblem
        ? `Attached to the email: ${list}. ${cantSendText(ownerProblem)}. ${ALERT_FRAGMENTS.filesKept}`
        : held
          ? `Attached to the email: ${list}. ${ALERT_FRAGMENTS.filesKept}`
          : audience.to === "stranger"
            ? `Attached to the email: ${list}.`
            : `Attached to ${whose}'s email: ${list}. ${ALERT_FRAGMENTS.filesKept}`;

  let subject: string;
  let firstLine: string;
  let aboveLast: string | undefined;
  let lastLine: string | undefined;
  let replyTo: string | undefined;
  let headers: Record<string, string> | undefined;
  let fromName: string | undefined;
  if (audience.to === "stranger") {
    const legacyName = project.projectName || project.clientName || "a project";
    subject = `${ALERT_SUBJECTS.held} ${m.subject || `${ALERT_SUBJECTS.message}${legacyName}`}`;
    firstLine = `${m.from ?? "Someone"} wrote on ${legacyName}'s thread. ${ALERT_FRAGMENTS.notOnProject} Check it before you answer.`;
  } else if (photographer) {
    subject = `${name} (second photographer) on ${label}: ${stripSubjectPrefixes(m.subject) || "New message"}`;
    firstLine = held
      ? `${ALERT_FRAGMENTS.unverified} ${name}${ALERT_FRAGMENTS.secondPhotographer}${label}, but ${why}. ${ALERT_FRAGMENTS.notTheClient}`
      : `${name}${ALERT_FRAGMENTS.secondPhotographer}${label}. ${ALERT_FRAGMENTS.notTheClient}`;
    lastLine = `${ALERT_FRAGMENTS.replyGoesTo}${name} only.`;
    replyTo = photographer.email;
    // Their earlier alerts on this session alone: a booking's other sessions
    // are threads of their own for them.
    const sessionRows = read.sessions.length > 1 ? read.rows.filter((r) => r.projectId === project.id) : read.rows;
    headers = threadHeaders(
      threadReferences(sessionRows, { to: "photographer", email: photographer.email, senderId: m.messageId }, people),
    );
    fromName = alertFromName(name, held);
  } else {
    const current = threadSubject(read.rows, read.rowPeople);
    const own = stripSubjectPrefixes(m.subject);
    const emailed = audience.to !== "portal" && !!own && !answersAlert(m.subject);
    subject = `Re: ${current ?? (emailed ? own : label)}`;
    // Who an answer reaches (a relay with nobody reached): the couple in To,
    // the Cc list in Cc (answerReachesLine names them all).
    const reach = await mailPeopleOf(project.id, people, route);
    const couple = peopleNames(people, threadRecipients(reach).to) || first;
    // The client's answer to a people notice.
    const about =
      (audience.to === "client" || audience.to === "client-held") && !partner ? noticeAnswered(read.rows, m) : undefined;
    firstLine = m.leftOut
      ? `${name} replied on ${label}. They're left out until the day has passed, so this is filed for you only. An answer goes to ${couple}.`
      : audience.to === "client-held"
        ? `${ALERT_FRAGMENTS.unverified} ${name}'s address sent this, but ${why}. Replying still goes to ${couple} at their saved address.`
        : audience.to === "person-held"
          ? `${ALERT_FRAGMENTS.unverified} ${ccPerson} sent this, but ${why}.`
          : audience.to === "person"
            ? `${ccPerson}${ALERT_FRAGMENTS.onCcList}${label}:`
            : audience.to === "portal"
              ? `${name} wrote in the portal on ${label}:`
              : about
                ? `${first}${ALERT_FRAGMENTS.answeredNote}${about}:`
                : `${name} replied on ${label}:`;
    if (about) aboveLast = `Take ${about}${ALERT_FRAGMENTS.takeOffFirst}`;
    lastLine = answerReachesLine(reach);
    // A failed token read fails the alert rather than send it without the
    // reply address its last line names. The caller decides what follows:
    // the webhook's retry sends it again; the portal and confirmed-files
    // paths report it.
    replyTo = await projectReplyAddress(project.id, route, { rethrow: true });
    headers = threadHeaders(threadReferences(read.rows, { to: "owner", senderId: m.messageId }, read.rowPeople));
    fromName = alertFromName(name, held && !m.leftOut);
  }
  const above = await atSession;

  const threadUrl = `${m.origin}/admin/projects/${project.id}?tab=messages`;
  const text = (filesLine: string | undefined) =>
    [
      ...(above ? [above] : []),
      m.intro ?? firstLine,
      ...(m.body ? ["", m.body] : []),
      ...(filesLine ? ["", filesLine] : []),
      "",
      `${ALERT_FRAGMENTS.openThread}${threadUrl}`,
      ...(aboveLast ? [aboveLast] : []),
      ...(lastLine ? [lastLine] : []),
    ].join("\n");
  // The HTML part: the same lines, the message drawn as it was written with
  // the host, address or number beside each link that isn't the site's own,
  // "Open the thread" named, and the lines after it word for word.
  const [linked, ofBooking] = await Promise.all([linkRecord, paperLinksRead]);
  const words = linked
    ? siteLinkWords(linked.record, [m.origin], studioLinks(settings, linked.record.serviceType, linked.sampleGallery), {
        bookingLinks: ofBooking,
      })
    : undefined;
  const message: NotificationLine | undefined = hasMessage
    ? { rich: written.length ? written : textNodes(m.body, { words }), hosts: true, words }
    : undefined;
  const html = (filesLine: string | undefined) =>
    alertHtml(
      subject,
      [
        ...(above ? [above] : []),
        m.intro ?? firstLine,
        ...(message ? [message] : []),
        ...(filesLine ? [filesLine] : []),
        [{ text: OPEN_THREAD, href: threadUrl }],
      ],
      [aboveLast, lastLine].filter((line): line is string => !!line),
      route,
    );
  const key = m.key ?? (m.rowId ? `alert-${m.rowId}` : undefined);
  const firstFiles = loaded ? undefined : namedFiles;
  const firstHtml = await html(firstFiles);
  const email: OutgoingEmail = {
    sender: "site",
    fromName,
    to: ownerAddress(settings),
    subject,
    text: text(firstFiles),
    ...(firstHtml ? { html: firstHtml } : {}),
    ...(replyTo ? { replyTo } : {}),
    ...(headers && Object.keys(headers).length ? { headers } : {}),
    ...(loaded?.attachments.length ? { attachments: loaded.attachments } : {}),
    ...(key ? { idempotencyKey: key } : {}),
  };

  let id: string | null;
  try {
    try {
      ({ id } = await sendEmail(email));
    } catch (err) {
      // Files read here that Resend wouldn't take: the alert goes without
      // them, naming them in its text and its HTML alike, under a key of its
      // own.
      const refusedFiles = !m.loaded && !!email.attachments && err instanceof EmailError && err.reason === "rejected";
      if (!refusedFiles) throw err;
      Sentry.captureException(err, { tags: { route, stage: "alert-files" }, level: "warning" });
      ({ id } = await sendEmail({
        ...email,
        attachments: undefined,
        text: text(namedFiles),
        html: await html(namedFiles),
        ...(key ? { idempotencyKey: `${key}-text` } : {}),
      }));
    }
  } catch (err) {
    // Resend took this key already, with another body: the alert went.
    if (!(err instanceof EmailError) || err.reason !== "already-sent") throw err;
    Sentry.captureException(err, { tags: { route, stage: "alert-id" }, level: "warning" });
    return { id: null };
  }
  if (id && m.rowId) {
    try {
      await setOwnerResendId(m.rowId, id);
    } catch (err) {
      Sentry.captureException(err, { tags: { route, stage: "alert-id" }, level: "warning" });
    }
  }
  return { id };
}

// What "Open the thread" reads as a link in an alert's HTML part: the text
// part's line (ALERT_FRAGMENTS.openThread) without its colon.
const OPEN_THREAD = ALERT_FRAGMENTS.openThread.replace(/:\s*$/, "");

// An alert's HTML part: its lines in the branded notification layout under
// its subject, then the muted `footer` lines word for word. Undefined when
// it can't be drawn, reported at warning, so that send goes as text alone.
async function alertHtml(
  subject: string,
  lines: NotificationLine[],
  footer: string[],
  route: string,
): Promise<string | undefined> {
  try {
    return await render(
      BrandedEmailLayout({
        preview: subject,
        children: NotificationEmailTemplate({ heading: subject, lines, ...(footer.length ? { footer } : {}) }),
      }),
    );
  } catch (err) {
    Sentry.captureException(err, { tags: { route, stage: "alert-html" }, level: "warning" });
    return undefined;
  }
}

// The record an alert names the site's own links by (the full record the
// caller gave, else the project's, read here), with the project's sample
// gallery. Undefined when it can't be read: every link in the message then
// shows its host, the alert still goes, and the failure is reported at
// warning.
async function alertLinkRecord(
  project: AlertProject,
  route: string,
): Promise<{ record: AlertRecord; sampleGallery?: string } | undefined> {
  try {
    const record: AlertRecord | null =
      project.documents !== undefined ? project : await getClientFull(project.id);
    if (!record) throw new Error("The project's record wasn't found for its alert's links.");
    const [service, portfolios] = await Promise.all([
      record.serviceType ? getAnyService(record.serviceType) : undefined,
      getVisiblePortfolios(),
    ]);
    return { record, sampleGallery: sampleGalleryFor(service, portfolios) };
  } catch (err) {
    Sentry.captureException(err, { tags: { route, stage: "alert-html" }, level: "warning" });
    return undefined;
  }
}

// The links of a booking's own contract and payments, for an alert about one
// of its sessions. None when the booking can't be read: those links then show
// their host, the alert still goes, and the failure is reported at warning.
async function alertBookingLinks(bookingId: string, route: string): Promise<StudioLink[]> {
  try {
    const view = await bookingOf({ bundleId: bookingId }, route);
    return view ? paperLinks(view) : [];
  } catch (err) {
    Sentry.captureException(err, { tags: { route, stage: "alert-html" }, level: "warning" });
    return [];
  }
}

// A verified sender's files for their alert, or null when they can't go
// (blocked, or too large for Julian's inbox at OWNER_FILES_MAX_BYTES, which
// is expected and not reported) or can't be read (reported).
async function alertFiles(files: { emailId: string; files: ReceivedFile[] }, route: string): Promise<LoadedFiles | null> {
  try {
    const load = await loadReceivedFiles(files.emailId, files.files, OWNER_FILES_MAX_BYTES);
    if (load.kind === "ready") return load;
    if (load.kind === "refused") {
      Sentry.captureException(load.refusal.error, { tags: { route, stage: "alert-files" }, level: "warning" });
    }
    return null;
  } catch (err) {
    Sentry.captureException(err, { tags: { route, stage: "alert-files" }, level: "warning" });
    return null;
  }
}

// After Julian confirms a held message is from who it names ("It's from …"),
// its files go to him in one follow-up (key alert-files-<row id>) that names
// whoever wrote, read from the project as it is now: the client's or the
// partner's joins the couple's conversation, as does a Cc person's (named by
// address); a second photographer's joins theirs. Past Resend's 30 days, over
// OWNER_FILES_MAX_BYTES, when a file can't be read or sent (a busy Resend is
// asked again first), or when the sender is no longer on the project,
// nothing goes, the answer names the files not sent, and Sentry gets a
// warning; the message stays confirmed either way. Mail to julian@ (kind
// direct) reached his Gmail with its files, so it gets none.
export async function sendConfirmedFiles(
  message: Pick<
    ClientMessage,
    "id" | "projectId" | "kind" | "fromAddr" | "subject" | "messageId" | "resendId" | "attachments" | "sentAt"
  >,
  origin: string,
): Promise<{ sent: string[]; notSent: string[] }> {
  const files = storedFiles(message.attachments);
  const names = files.map((f) => f.filename);
  if (!files.length || message.kind !== "reply" || !message.resendId) return { sent: [], notSent: [] };
  const tags = { route: "admin/messages", stage: "confirm-files" };
  const notSent = (report: () => void) => {
    report();
    return { sent: [], notSent: names };
  };
  if (Date.now() - Date.parse(message.sentAt) > RECEIVED_FILES_DAYS * 86_400_000) {
    return notSent(() => Sentry.captureMessage("A confirmed message's files are past Resend's 30 days", { level: "warning", tags }));
  }
  try {
    const project = await getThreadProject(message.projectId);
    if (!project) return notSent(() => Sentry.captureMessage("A confirmed message's project is gone", { level: "warning", tags }));
    const people = threadPeople(project);
    const from = addressOf(message.fromAddr ?? "");
    const role = personFor(from, people);
    const photographer = role === "photographer" ? people.photographers.find((p) => addressOf(p.email) === from) : undefined;
    if (!role || (role === "photographer" && !photographer)) {
      return notSent(() =>
        Sentry.captureMessage("A confirmed message's sender isn't on the project now", { level: "warning", tags }),
      );
    }
    const emailId = message.resendId;
    const load = await withRetry(() => loadReceivedFiles(emailId, files, OWNER_FILES_MAX_BYTES));
    if (load.kind === "refused") {
      return notSent(() => Sentry.captureException(load.refusal.error, { tags, level: "warning" }));
    }
    if (load.kind === "never") {
      return notSent(() => Sentry.captureMessage("A confirmed message's files can't go by email", { level: "warning", tags }));
    }
    const audience: AlertAudience = photographer
      ? { to: "photographer", photographer }
      : role === "cc"
        ? { to: "person", email: from }
        : { to: "client", who: role === "partner" ? "partner" : "client" };
    const name = photographer
      ? alertSenderName(photographer, "photographer")
      : role === "cc"
        ? from
        : role === "partner" && people.partner
          ? alertSenderName(people.partner, "partner")
          : alertSenderName(people.client, "client");
    await forwardToOwner(project, {
      audience,
      key: `alert-files-${message.id}`,
      subject: message.subject,
      body: "",
      intro: `You confirmed ${name}'s email on ${threadLabel(project)}, so its files are attached.`,
      messageId: message.messageId,
      loaded: load,
      origin,
      route: "admin/messages",
    });
    return { sent: names, notSent: [] };
  } catch (err) {
    return notSent(() => Sentry.captureException(err, { tags, level: "warning" }));
  }
}

// An alert to Julian from the site (a bounce, a complaint, a suppression):
// its lines, then a blank line and "Open the thread: <thread>" in the text
// part, and in the HTML part the same lines in the branded notification
// layout with "Open the thread" named (alertHtml; when that can't be drawn
// it goes as text alone). Its key keeps it to once: Resend answering that
// the key went already, with another body, means it went, so a repeated
// event never fails the webhook.
async function alertOwner(email: {
  subject: string;
  lines: string[];
  // The project's thread on the admin page.
  thread: string;
  replyTo?: string;
  headers?: Record<string, string>;
  idempotencyKey?: string;
}) {
  const { lines, thread, ...rest } = email;
  const settings = await getSiteSettings();
  const html = await alertHtml(email.subject, [...lines, [{ text: OPEN_THREAD, href: thread }]], [], "email/webhook");
  try {
    await sendEmail({
      to: ownerAddress(settings),
      ...rest,
      text: [...lines, "", `${ALERT_FRAGMENTS.openThread}${thread}`].join("\n"),
      ...(html ? { html } : {}),
      sender: "site",
    });
  } catch (err) {
    if (err instanceof EmailError && err.reason === "already-sent") return;
    throw err;
  }
}

// A received email as Resend's retrieve endpoint gives it, with its HTML
// keeping its cid: references (so embedded images can be told from files).
async function fetchReceived(id: string) {
  const resend = new Resend(process.env.RESEND_API_KEY);
  return withRetry(async () => {
    const { data, error } = await resend.emails.receiving.get(id, { html_format: "cid" });
    if (data) return data;
    if (error?.statusCode === null || (error?.statusCode ?? 0) >= 500) {
      throw new TransientError(error?.message ?? "Resend unavailable");
    }
    throw new Error(`Couldn't fetch received email ${id}: ${error?.message}`);
  });
}
