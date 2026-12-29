// The one place a project is turned into facts for an AI prompt, in two tiers:
//
// - "client": what may end up in words a client reads (a plan summary, an
//   email draft). Never the budget, the referral, the owner's notes, or the
//   client's email and phone. What the client wrote themselves (the inquiry,
//   their messages, their answers) may be read beside it, without contact
//   details (withoutContacts), by a draft written back to them.
// - "internal": what only Julian reads (an assessment, a shoot brief). Adds
//   the budget, how they found him, where the project came from and its
//   status, and on a booking the plan its payments follow, its credit's note
//   and what's paid so far.
//
// A fact that isn't known is said so ("not provided"), so a model never fills
// the gap itself. Where the client's answers, which a prompt may carry too,
// name another date or package than the project does, a fact says which is
// right (rightDetails).
//
// Nothing a client wrote or can edit (their names, the project's name, the
// venue, their messages and answers) can form a link marker ("[[portal]]",
// src/lib/email/link-markers.ts) in a prompt: at the client tier those facts
// pass through withoutMarkers, and so does everything withoutContacts cleans.
//
// The conversation is read with the project's people (projectPeople), so the
// partner's writing is in it and labelled as theirs, by the sender's address
// against the record and never by an address of its own: a prompt carries no
// contact details.
//
// On a booking's session the conversation is the booking's (a RowPeople,
// src/lib/message-visibility.ts, judges each row by its own session's
// people), and the writer labels come from the asked session's people, since
// roles may differ by session: one person reads one way on every line. With
// two or more sessions read (promptBooking), each line names its session and
// the facts list the sessions; the booking's name and the session names,
// which a client can write, pass through withoutMarkers at the client tier.
// A booking's package, total, credit and payments are facts of the booking
// (bookingFacts), never of one session, and never what is left to pay.

import "server-only";
import { createHash } from "node:crypto";
import type { ClientRecordFull } from "@/lib/clients";
import type { ClientMessage } from "@/lib/messages";
import type { BookingMoney, BookingSession, BookingView } from "@/lib/bookings";
import { bundleNamed, bundleSessionNames, matchSessions, type BundleDefinition } from "@/lib/bundles";
import { paidCents, paidUnpriced, paymentOrder } from "@/lib/booking-money";
import { paymentLine, typedText } from "@/lib/email/money-tokens";
import { formatDollars } from "@/lib/money";
import type { ProjectAddOn } from "@/lib/add-ons";
import { askedPeople, conversation, isConversation, type PeopleFor } from "@/lib/message-visibility";
import { daysUntil, formatEventDate, listOf } from "@/lib/field-format";
import { placeShown } from "@/lib/place-name";
import { firstName, projectDisplayName, serviceNoun, sessionName, sessionNames } from "@/lib/project-name";
import { personFor, projectPeople } from "@/lib/project-people";
import { formatReferral } from "@/lib/referral";
import { BOOKING_PLANS, sourceLabel, statusTitle } from "@/lib/labels";
import { CLIENT_STATUS_CLIENT_LABEL, type ClientStatus } from "@/lib/client-status";
import { snapshotAnswers } from "@/lib/project-files";
import { buildAnswerDigest } from "@/lib/questionnaire-digest";
import type { SavedBrief } from "@/lib/ai-results";
import { briefBasisText } from "@/lib/ai/shoot-brief";
import { detailsApart } from "@/lib/details-apart";
import { withoutMarkers } from "@/lib/email/link-markers";
import { cut } from "@/lib/ai/ai-voice";

export type ContextTier = "client" | "internal";

// A booking as a prompt names it: its name and the sessions read with the
// asked one (a booking read's `sessions`, the pair-checked ones,
// src/lib/booking-thread.ts), in session order, each named as the booking
// names it (sessionNames over all its sessions, so the numbering matches the
// owner's switcher and the couple's sections). When the booking is for a
// bundle, `bundle` is that bundle with its sessions as they were booked.
export type PromptBooking = {
  label: string;
  sessions: { id: string; name: string; eventDate?: string; status?: string }[];
  bundle?: Pick<BundleDefinition, "name" | "sessions">;
};

// The bundle a booking is for, a session swapped to another package going by
// that one, or undefined when its package isn't a bundle. One with no session
// in the booking keeps the bundle's own.
function bookedBundle(view: Pick<BookingView, "booking" | "sessions">): PromptBooking["bundle"] {
  const bundle = bundleNamed(view.booking.money?.packageName);
  if (!bundle) return undefined;
  const booked = matchSessions(bundle, view.sessions);
  return {
    name: bundle.name,
    sessions: bundle.sessions.map((planned) => {
      const at = booked.findIndex((m) => m.planned === planned);
      return (at < 0 ? undefined : booked.splice(at, 1)[0].real) ?? planned;
    }),
  };
}

// The booking a prompt names, from the owner's read of it (bookingOf) and the
// sessions a thread read took in. Undefined for a one-off, and unless two or
// more of the booking's sessions were read: a booking of one session reads as
// a one-off does.
export function promptBooking<S extends BookingSession>(
  view: Pick<BookingView<S>, "booking" | "sessions"> | null | undefined,
  read: readonly string[],
): PromptBooking | undefined {
  if (!view) return undefined;
  const names = sessionNames(view.sessions);
  const sessions = view.sessions
    .filter((s) => read.includes(s.id))
    .map((s) => ({ id: s.id, name: names.get(s.id) ?? sessionName(s), eventDate: s.eventDate, status: s.status }));
  if (sessions.length < 2) return undefined;
  const bundle = bookedBundle(view);
  return { label: view.booking.label, sessions, ...(bundle ? { bundle } : {}) };
}

// The project's package as a fact names it: a bundle with its sessions
// ("Maternity + Newborn, a bundle of Signature maternity session and Newborn
// In-Home session"), as they were booked when the booking is for that bundle.
function packageFact(name: string, booking: PromptBooking | undefined): string {
  const named = bundleNamed(name);
  if (!named) return name;
  const bundle = booking?.bundle?.name === named.name ? booking.bundle : named;
  return `${bundle.name}, a bundle of ${listOf(bundleSessionNames(bundle))}`;
}

// The facts' line naming a booking's sessions: "Sessions in <label>: <name>,
// <date>, <stage>; …", each stage as the tier names it (the client's own
// words at the client tier, where a status with none is left out). `theirs`
// keeps what a client can write from forming a link marker.
function sessionsFact(booking: PromptBooking, tier: ContextTier, theirs: (text: string) => string): string {
  const parts = booking.sessions.map((s) => {
    const stage =
      tier === "client"
        ? s.status && CLIENT_STATUS_CLIENT_LABEL[s.status as ClientStatus]
        : statusTitle(s.status) || "status not set";
    const date = s.eventDate ? theirs(formatEventDate(s.eventDate)) : "date not set";
    return [theirs(s.name), date, stage].filter(Boolean).join(", ");
  });
  return `Sessions in ${theirs(booking.label)}: ${parts.join("; ")}`;
}

// The most a list in the facts carries (a booking's payments still to come,
// the project's add-ons), and the most of a booking's credit's note.
const LIST_FACT_MAX = 400;
const CREDIT_NOTE_FACT_MAX = 160;

// A list as one fact: each item whole, or counted at the end when the line
// has no room for it, never one cut short.
function listFact(label: string, items: string[]): string | undefined {
  if (!items.length) return undefined;
  const line = (shown: number) => {
    const more = items.length - shown;
    return `${label}: ${[...items.slice(0, shown), ...(more ? [`and ${more} more`] : [])].join("; ")}`;
  };
  let shown = items.length;
  while (shown > 1 && line(shown).length > LIST_FACT_MAX) shown--;
  return line(shown);
}

// The payments still to come, in the order they're asked for.
const paymentsFact = (money: BookingMoney) =>
  listFact("Booking payments still to come", paymentOrder(money.payments).map(paymentLine));

// The project's add-ons, each with its price in words. Typed text goes in on
// one line with no square brackets (typedText).
const addOnsFact = (addOns: readonly ProjectAddOn[] = []) =>
  listFact("Add-ons", addOns.map((a) => typedText(a.price ? `${a.name} (${a.price})` : a.name)));

// What a booking holds of its own, as facts: its package, its total and its
// credit, and its payments still to come; for Julian alone, also the plan
// they follow, the credit's note and what's paid so far, left out when a
// paid payment has no amount, since it would then read low. Typed text goes
// in on one line with no square brackets (typedText).
function bookingFacts(money: BookingMoney, tier: ContextTier, withPayments: boolean): string[] {
  const internal = tier === "internal";
  const dollars = (cents?: number) => (cents === undefined ? undefined : formatDollars(cents));
  const total = dollars(money.totalCents);
  const credit = dollars(money.creditCents);
  const note = internal && money.creditNote ? ` (${cut(typedText(withoutContacts(money.creditNote)), CREDIT_NOTE_FACT_MAX)})` : "";
  const paid = paidCents(money.payments);
  const plan = BOOKING_PLANS.find((p) => p.value === money.plan)?.label;
  return [
    money.packageName && `Booking package: ${typedText(money.packageName)}`,
    total && `Booking total: ${total}`,
    credit && `Booking credit: ${credit}${note}`,
    internal && plan && `Booking payment plan: ${plan}`,
    withPayments && paymentsFact(money),
    internal && paid > 0 && !paidUnpriced(money.payments) && `Paid on the booking so far: ${formatDollars(paid)}`,
  ].filter((f): f is string => !!f);
}

// How much of a date as the client typed it goes in a fact.
const WROTE_FACT_MAX = 100;

// Which date and package are right, where the client's answers and the project
// name different ones (detailsApart): the project's, whatever its status. A
// booking's session has a package the owner sets, so no answer is held against
// it.
function rightDetails(record: ClientRecordFull, session: boolean, theirs: (text: string) => string): string[] {
  const answers = snapshotAnswers(record.questionnaireSnapshot);
  return detailsApart(answers, { ...record, session }).map(({ id, wrote, says }) => {
    const wrong = cut(withoutContacts(wrote), WROTE_FACT_MAX);
    return `The right ${id === "eventDate" ? "date" : "package"} is ${theirs(says)}, not the ${wrong} in their questionnaire answers.`;
  });
}

export function projectFacts(
  record: ClientRecordFull,
  tier: ContextTier,
  // The plan summary already written; left out when drafting a new one. On a
  // booking's session, `booking` (promptBooking) adds the line naming its
  // sessions, and `money` the booking's own terms and payments, the payments
  // still to come left out without `withPayments` (a prompt that lists them
  // already). `session` is whether it's a booking's session, by the booking its
  // caller read, as the project's page has it: a project can name a booking
  // that's gone. A caller that read none leaves it to what the project names.
  // The project's add-ons and their prices go in only with `withAddOns`: the
  // plan summary a draft becomes is read by a second photographer, who never
  // sees them.
  {
    withPlan = true,
    withAddOns = false,
    booking,
    money,
    withPayments = true,
    session = !!record.bundleId,
  }: {
    withPlan?: boolean;
    withAddOns?: boolean;
    booking?: PromptBooking;
    money?: BookingMoney;
    withPayments?: boolean;
    session?: boolean;
  } = {},
): string[] {
  const noun = serviceNoun(record.serviceType)?.toLowerCase();
  const days = daysUntil(record.eventDate);
  const when =
    days == null ? "" : days >= 0 ? ` (in ${days} days)` : ` (${Math.abs(days)} days ago)`;
  const venue = placeShown(record.locations?.[0]);
  // What the client wrote or can edit, kept from forming a link marker where
  // the prompt may carry markers.
  const theirs = (text: string) => (tier === "client" ? withoutMarkers(text) : text);
  const facts: (string | false | undefined)[] = [
    `Project: ${theirs(projectDisplayName(record))}`,
    `Service: ${noun ?? "not specified"}`,
    `Client: ${record.clientName ? theirs(record.clientName) : "not provided"}`,
    record.partnerName && `Partner: ${theirs(record.partnerName)}`,
    record.eventDate
      ? `Event date: ${theirs(formatEventDate(record.eventDate))}${when}`
      : "Event date: not provided",
    `Venue / location: ${venue != null ? theirs(venue) : "not provided"}`,
    record.guestCount != null && `Guest count: ${record.guestCount}`,
    record.package && `Package: ${packageFact(record.package, booking)}`,
    ...rightDetails(record, session, theirs),
    withAddOns && addOnsFact(record.addOns),
    tier === "client"
      ? record.status &&
        CLIENT_STATUS_CLIENT_LABEL[record.status as ClientStatus] &&
        `Current stage: ${CLIENT_STATUS_CLIENT_LABEL[record.status as ClientStatus]}`
      : `Status: ${statusTitle(record.status) || "not set"}`,
    booking && sessionsFact(booking, tier, theirs),
    ...(money ? bookingFacts(money, tier, withPayments) : []),
    withPlan && record.planSummary?.trim() && `Plan summary: ${record.planSummary.trim()}`,
  ];
  if (tier === "internal") {
    facts.push(
      `Budget: ${record.budget || "not provided"}`,
      `How they found Julian: ${record.referral ? formatReferral(record.referral, undefined) : "not provided"}`,
      record.source && `Came in through: ${sourceLabel(record.source)}`,
    );
  }
  return facts.filter((f): f is string => !!f);
}

// The planning questionnaire's answers as "Label: value" lines under their
// sections, without the client's contact details, or null before one is
// submitted. Both tiers may read it: the client wrote it for Julian to plan
// from. At the client tier, how they found Julian stays out as well. `forShoot`
// is for the prep brief, which goes on the shoot plan (buildAnswerDigest).
export function projectAnswers(
  record: ClientRecordFull,
  { tier = "internal", forShoot = false }: { tier?: ContextTier; forShoot?: boolean } = {},
): string | null {
  return record.questionnaireSnapshot?.trim()
    ? buildAnswerDigest(record.serviceType, record.questionnaireSnapshot, { forClient: tier === "client", forShoot })
    : null;
}

// Facts as a bulleted block for a prompt.
export function factLines(facts: string[]): string {
  return facts.map((f) => `- ${f}`).join("\n");
}

// A short fingerprint of the text an AI result was made from: what the
// assessment read (the inquiry message) or the brief (briefBasisText in
// shoot-brief.ts). A saved result whose fingerprint no longer matches the
// project is out of date.
export function aiBasis(text: string | undefined): string {
  return createHash("sha256").update((text ?? "").trim()).digest("hex").slice(0, 16);
}

// Whether a saved result was made from what the project holds now. One saved
// without a fingerprint counts as current.
export function isCurrent(
  saved: { basis?: string } | undefined,
  text: string | undefined,
): boolean {
  return !!saved && (!saved.basis || saved.basis === aiBasis(text));
}

// The project's prep brief while it's up to date. One saved without a
// fingerprint, or made before the brief read the call, is out of date: it goes
// on paper, so it's written again first.
export function currentBrief(record: ClientRecordFull): SavedBrief | undefined {
  const saved = record.aiResults?.["shoot-brief"];
  return saved?.basis && saved.basis === aiBasis(briefBasisText(record)) ? saved : undefined;
}

// Text a client wrote, with email addresses, links and phone numbers taken out
// (a model never needs them), and no run of brackets left to form a link
// marker (withoutMarkers).
export function withoutContacts(text: string): string {
  return withoutMarkers(
    text
      .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]")
      .replace(/https?:\/\/\S+/g, "[link]")
      .replace(/(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/g, "[phone]"),
  );
}

// The conversation with the couple, and the message a reply answers, are
// read in src/lib/message-visibility.ts, which is pure, so the thread's Reply
// and the specs share them with the prompts.
export { conversation, replyTarget } from "@/lib/message-visibility";

// Whether a message of the couple's was written by the partner, by the asked
// session's people on a booking (roles may differ by session).
export function fromPartner(m: Pick<ClientMessage, "direction" | "fromAddr">, people: PeopleFor): boolean {
  return m.direction === "in" && personFor(m.fromAddr, askedPeople(people)) === "partner";
}

// How a prompt labels a line of the conversation: "Julian" for his, the
// partner's as "Partner (<first name>)" ("Partner" with no name saved), and
// the client's, or anything else, as "Client", by the asked session's people
// on a booking. The partner's name can't form a link marker.
export function writerLabel(m: Pick<ClientMessage, "direction" | "fromAddr">, people: PeopleFor): string {
  if (m.direction === "out") return "Julian";
  if (!fromPartner(m, people)) return "Client";
  const first = firstName(askedPeople(people).partner?.name);
  return first ? `Partner (${withoutMarkers(first)})` : "Partner";
}

// A session's name as a prompt's labels carry it: with no brackets, which mean
// a detail to fill in to the model and block a send.
export const bareName = (name: string) => withoutMarkers(name).replace(/[[\]]/g, "").trim();

// The newest `count` messages of the conversation, oldest first, as
// "Client: …" / "Partner (Sam): …" / "Julian: …" lines without contact
// details, each cut to `each` characters. With `booking` (two or more
// sessions read), each label names the line's session, with no brackets
// (a pair of them asks the model to fill a detail in, and any blocks a
// send), so a session name loses any it has (withoutMarkers, then the
// single ones too): "Client, on Engagement: …", "Julian, on Wedding: …".
export function conversationLines(messages: ClientMessage[], people: PeopleFor, options: LineOptions = {}): string {
  return conversationRows(messages, people, options).join("\n\n") || "(No messages yet.)";
}

type LineOptions = {
  count?: number;
  each?: number;
  clientView?: boolean;
  booking?: PromptBooking;
  // Put after a message that was cut.
  cutShort?: string;
};

// The same, one line for each message.
export function conversationRows(
  messages: ClientMessage[],
  people: PeopleFor,
  { count = 6, each = 600, clientView = false, booking, cutShort = "" }: LineOptions = {},
): string[] {
  const recent = conversation(messages, people, { clientView }).slice(-count);
  const names = new Map(booking?.sessions.map((s) => [s.id, bareName(s.name)]));
  const label = (m: ClientMessage) => {
    const session = names.get(m.projectId);
    return session ? `${writerLabel(m, people)}, on ${session}` : writerLabel(m, people);
  };
  return recent.map((m) => {
    const words = withoutContacts(m.bodyText ?? "").trim();
    return `${label(m)}: ${words.slice(0, each)}${words.length > each ? cutShort : ""}`;
  });
}

// What the tailored call guide was made from: the inquiry, the newest message
// of the conversation (see isConversation) and the questionnaire. Any of them
// changing makes it out of date.
export function callGuideBasisText(record: ClientRecordFull, messages: ClientMessage[]): string {
  const people = projectPeople(record);
  const newest = messages.filter((m) => isConversation(m, people)).at(-1)?.id;
  return [record.inquiryMessage ?? "", newest ?? "", record.questionnaireSnapshot ?? ""].join("\u0000");
}
