// A booking: one booking, several sessions. A session is a project whose
// `bundle_id` names a `bookings` row (src/lib/bookings-store.ts reads and
// writes them); a project whose `bundle_id` names none is a one-off,
// everywhere. This module holds the booking's own terms and rules, worked out
// from the sessions alone, so the owner's pages, the portal, the routes and
// the specs read one definition of each: the order of the sessions, the
// current one, the review session, whether the booking is covered, the asks
// across it, its anniversary, where held answers go, what a client may group,
// its last contact (who wrote last across the sessions, and the session that
// answers), and the words a refusal says. Pure, for the browser and the
// server alike.
//
// A booking's terms are its own. Closed here is archived, lost, declined or
// complete (BOOKING_CLOSED), and open is anything else. That differs on
// purpose from the forms' and mail's open projects (OPEN_PROJECTS in
// src/lib/clients.ts), which keep a lost lead open so its mail and forms
// still find it; nothing outside a booking reads these. Live is not archived,
// lost or declined (Complete is live), the same set as CLIENT_STATUS_TERMINAL
// leaves out.

import type { SavedThreadSummary } from "./ai/thread-summary";
import { CLIENT_STATUS_TERMINAL, statusRank, type ClientStatus } from "./client-status";
import { EMAIL_TEMPLATES } from "./email/email-pipeline";
import { eventDay, normalizeEmail, studioDayOf } from "./field-format";
import { bookingConfirmed } from "./next-step";
import { sessionName, sessionNames } from "./project-name";
import { hiddenByMark, replyKey } from "./today";

// ── The rows ──

// What an AI tool saved for a booking (bookings.ai_results), by kind: the
// thread summary across its sessions, Julian's alone.
export type BookingAiResults = { "thread-summary"?: SavedThreadSummary };
export type BookingAiKind = keyof BookingAiResults;

// A booking as its table holds it: its name (shown to the client), the
// owner's notes and when it was made, and, on the owner's reads that ask for
// them (getBooking's `aiResults`, bookingOf), what the AI tools saved for it.
export type BookingRow = {
  id: string;
  label: string;
  notes: string;
  createdAt: string;
  aiResults?: BookingAiResults;
};

// What the booking's rules read of a session. The owner's full projection
// carries all of it; a portal read carries what it selects.
export type BookingSession = {
  id: string;
  status?: string;
  serviceType?: string;
  package?: string;
  includedIn?: string;
  eventDate?: string;
  projectName?: string;
  clientName?: string;
  email?: string;
  partnerEmail?: string;
  createdAt?: string;
  documents?: { type?: string; uploadedBy?: string; paidAt?: string }[];
  statusHistory?: { status?: string; kind?: string; from?: string }[];
  followUpAt?: string;
  followUpNote?: string;
  questionnaireSnapshot?: string;
  questionnairePendingAt?: string;
};

// The templates already sent on each session (sentTemplates in
// src/lib/next-step.ts: each template with the studio day it last went out,
// "" when only the activity log tells of it), by session id.
export type SentBySession = ReadonlyMap<string, ReadonlyMap<string, string>>;

// A booking read whole: its row, its sessions in session order and what each
// has been sent (bookingOf in src/lib/bookings-store.ts).
export type BookingView<S extends BookingSession = BookingSession> = {
  booking: BookingRow;
  sessions: S[];
  sent: SentBySession;
};

// What the board's rows carry of their booking (attachBookings in
// src/lib/bookings-store.ts): the booking a row is a session of, with the
// booking's last contact as that session reads it (BookingContactOn), or,
// for a row whose `bundle_id` no booking names, whether two or more of the
// rows read share that id (a group older code made, left with different
// people on it).
export type BookingTag = {
  booking?: { id: string; label: string } & BookingContactOn;
  rawGroup?: boolean;
};

// The longest name a booking takes (its table's check), and the longest the
// owner's notes on it may be (merge_bookings keeps joined notes to it too).
export const BOOKING_LABEL_MAX = 100;
export const BOOKING_NOTES_MAX = 5000;

// ── The terms ──

export const BOOKING_CLOSED: readonly string[] = ["archived", "lost", "declined", "complete"];

export function sessionClosed(status?: string): boolean {
  return !!status && BOOKING_CLOSED.includes(status);
}

export function sessionOpen(status?: string): boolean {
  return !sessionClosed(status);
}

export function sessionLive(status?: string): boolean {
  return !CLIENT_STATUS_TERMINAL.includes(status as ClientStatus);
}

const LEAD_STATUSES: readonly string[] = ["new-inquiry", "responded", "in-conversation", "proposal-sent"];

// An open lead: no status yet, or one before Booked.
export function openLead(status?: string): boolean {
  return !status || LEAD_STATUSES.includes(status);
}

// Julian's own entry of a kind is on the session (a client's upload never
// stands in for it).
const julians = (docs: BookingSession["documents"], type: string) =>
  (docs ?? []).some((d) => d.type === type && d.uploadedBy !== "client");

// The session's paperwork: Julian's contract or invoice is on it.
export function hasPaperwork(documents: BookingSession["documents"]): boolean {
  return julians(documents, "contract") || julians(documents, "invoice");
}

// The pair a booking's sessions share: the client's and the partner's
// addresses, normalised, blanks left out, sorted, each once (booking_pair in
// supabase/schema.sql). A partner equal to the client makes a pair of one.
export function bookingPair(email?: string | null, partnerEmail?: string | null): string[] {
  const set = new Set<string>();
  for (const address of [email, partnerEmail]) {
    const a = normalizeEmail(address ?? "");
    if (a) set.add(a);
  }
  return [...set].sort();
}

export function samePair(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

const pairOf = (s: Pick<BookingSession, "email" | "partnerEmail">) => bookingPair(s.email, s.partnerEmail);

// The sessions of the same booking as this one: those whose pair is this
// session's. The SQL keeps one pair across a booking, so these are all of
// them unless an address was changed by hand. A write that picks another
// session for a session (where answers go, the sibling links, the
// anniversary it clears) picks only from these, and its caller reports when
// they leave one out (fewer than it was given).
export function sameBooking<S extends Pick<BookingSession, "email" | "partnerEmail">>(
  session: Pick<BookingSession, "email" | "partnerEmail">,
  sessions: readonly S[],
): S[] {
  const pair = pairOf(session);
  return sessions.filter((s) => samePair(pairOf(s), pair));
}

// ── Order, names and the current session ──

const created = (s: Pick<BookingSession, "createdAt">) => Date.parse(s.createdAt ?? "") || 0;

// Session order: the sessions with a day (eventDay) by day, then the rest by
// when they were made; ties by when they were made, then by id. Every other
// function here takes sessions already in this order.
export function sessionOrder<S extends Pick<BookingSession, "id" | "eventDate" | "createdAt">>(
  sessions: readonly S[],
): S[] {
  const keyed = sessions.map((s) => ({ s, day: eventDay(s.eventDate) }));
  keyed.sort((a, b) => {
    if (a.day && b.day && a.day !== b.day) return a.day < b.day ? -1 : 1;
    if (!!a.day !== !!b.day) return a.day ? -1 : 1;
    return created(a.s) - created(b.s) || (a.s.id < b.s.id ? -1 : a.s.id > b.s.id ? 1 : 0);
  });
  return keyed.map(({ s }) => s);
}

// Below Delivered, a missing status included.
const belowDelivered = (status?: string) => statusRank(status) < statusRank("delivered");

// Where the booking stands now: the first open session below Delivered;
// else the last open session; else the last session.
export function currentSession<S extends Pick<BookingSession, "status">>(sessions: readonly S[]): S | undefined {
  const open = sessions.filter((s) => sessionOpen(s.status));
  return open.find((s) => belowDelivered(s.status)) ?? open.at(-1) ?? sessions.at(-1);
}

// ── Last contact ──

// What last contact reads of a session: its status, when the couple last
// wrote on it and when Julian last wrote to them there (the
// client_last_contact view's values on the board, each session's
// isConversation reading of the thread on the page), and the Today rows
// marked on it.
export type ContactSession = Pick<BookingSession, "id" | "status"> & {
  lastInAt?: string;
  lastOutAt?: string;
  todayDismissed?: Record<string, string>;
};

// A booking's last contact: the newest the couple wrote on any session and
// the newest Julian wrote on any, the session that holds the conversation's
// answer (`holderId`), and whether a mark on any session hides the reply to
// that newest message (`replyHidden`).
export type BookingContact = {
  lastInAt?: string;
  lastOutAt?: string;
  holderId: string;
  replyHidden: boolean;
};

// The booking's last contact, as one session reads it (TodayProject and
// NextStepProject's `booking`): the booking's values, whether this session
// holds the answer, and the holder's id and name.
export type BookingContactOn = {
  lastInAt?: string;
  lastOutAt?: string;
  holder: boolean;
  holderId: string;
  holderName: string;
  replyHidden: boolean;
};

const timeOf = (iso?: string) => (iso ? Date.parse(iso) || 0 : 0);

// The newest of these timestamps, as stored, or undefined.
function newest(values: readonly (string | undefined)[]): string | undefined {
  let best: string | undefined;
  for (const v of values) if (v && (!best || timeOf(v) > timeOf(best))) best = v;
  return best;
}

// One conversation's last contact across a booking's sessions, given in
// session order (the pair-checked members a session reads; a session whose
// pair was broken by hand is given alone), `today` the studio's day:
//   - the newest in and the newest out across them;
//   - the holder: the session with the newest in (ties to the earlier in
//     order), or the current session (currentSession) when that one is
//     archived, lost or declined; with nothing in, the current session. A
//     Complete session the client wrote on keeps it, Complete being live,
//     and so does a lost one when no session is live, so a lost lead
//     writing back still shows;
//   - replyHidden: any session's mark (hiddenByMark: handled, or snoozed past
//     today) on the reply row of the newest in, so a holder that changes
//     can't bring a handled row back.
// Undefined for no sessions.
export function bookingContact(sessions: readonly ContactSession[], today: string): BookingContact | undefined {
  if (!sessions.length) return undefined;
  const lastInAt = newest(sessions.map((s) => s.lastInAt));
  const lastOutAt = newest(sessions.map((s) => s.lastOutAt));
  const wrote = lastInAt ? sessions.find((s) => !!s.lastInAt && timeOf(s.lastInAt) === timeOf(lastInAt)) : undefined;
  const current = currentSession(sessions) ?? sessions[0];
  const keeps = !!wrote && (sessionLive(wrote.status) || (wrote.status === "lost" && !sessionLive(current.status)));
  const holder = wrote && keeps ? wrote : current;
  const key = lastInAt ? replyKey(lastInAt) : "";
  const replyHidden = !!key && sessions.some((s) => hiddenByMark(s.todayDismissed?.[key], today));
  return {
    ...(lastInAt ? { lastInAt } : {}),
    ...(lastOutAt ? { lastOutAt } : {}),
    holderId: holder.id,
    replyHidden,
  };
}

// The booking's last contact as one of its sessions reads it, the holder
// named as the booking names its sessions (`holderName`: sessionNames over
// all of them, as the switcher shows it).
export function contactOn(sessionId: string, contact: BookingContact, holderName: string): BookingContactOn {
  return {
    ...(contact.lastInAt ? { lastInAt: contact.lastInAt } : {}),
    ...(contact.lastOutAt ? { lastOutAt: contact.lastOutAt } : {}),
    holder: contact.holderId === sessionId,
    holderId: contact.holderId,
    holderName,
    replyHidden: contact.replyHidden,
  };
}

// ── The review, the asks and the anniversary ──

// The asks that go once for the whole booking, after its last session.
export const BOOKING_ASKS: readonly string[] = ["review-request", "referral-ask"];

// The follow-up note a sent review request plans: the anniversary email.
export const ANNIVERSARY_NOTE: string =
  EMAIL_TEMPLATES.find((t) => t.id === "review-request")?.followUp?.note ?? "";

// The session holds the anniversary email as its follow-up.
export function holdsAnniversary(s: Pick<BookingSession, "followUpNote">): boolean {
  return !!ANNIVERSARY_NOTE && s.followUpNote === ANNIVERSARY_NOTE;
}

// A day an ask counts from: on or after the booking's day, never undated.
const countsFrom = (day: string | undefined, from: string): day is string => !!day && day >= from;

// The session the review is asked on, of live sessions in session order (the
// caller keeps them to the same booking): once the review request went out
// on one of them on or after `fromDay` (the booking's day, bookingDay), the
// one it last went out on, whatever their statuses since; else none while a
// live session is below Delivered; else the last at Delivered; else (every
// one Complete) the last.
export function reviewSession<S extends Pick<BookingSession, "id" | "status">>(
  sessions: readonly S[],
  sent: SentBySession,
  fromDay: string,
): S | undefined {
  const live = sessions.filter((s) => sessionLive(s.status));
  let pinned: S | undefined;
  let pinnedDay = "";
  for (const s of live) {
    const day = sent.get(s.id)?.get("review-request");
    if (countsFrom(day, fromDay) && day >= pinnedDay) {
      pinned = s;
      pinnedDay = day;
    }
  }
  if (pinned) return pinned;
  if (live.some((s) => belowDelivered(s.status))) return undefined;
  return live.filter((s) => s.status === "delivered").at(-1) ?? live.at(-1);
}

// The session the review waits on: the review session when there is one,
// else the last live session below Delivered.
export function waitingOn<S extends Pick<BookingSession, "id" | "status">>(
  sessions: readonly S[],
  review: S | undefined,
): S | undefined {
  return review ?? sessions.filter((s) => sessionLive(s.status) && belowDelivered(s.status)).at(-1);
}

// The booking's day (the studio day it was made), which the asks count from.
export function bookingDay(booking: Pick<BookingRow, "createdAt">): string {
  return studioDayOf(booking.createdAt);
}

// The templates sent on a session as its next step and checklist read them
// in a booking: its own, except that the review request and the referral ask
// are each the latest day it went out on any session of the same booking on
// or after the booking's day (an undated one doesn't count), its own earlier
// ask replaced, not added.
export function bookingAsks(session: BookingSession, view: BookingView): Map<string, string> {
  const day = bookingDay(view.booking);
  const members = sameBooking(session, view.sessions);
  const asks = new Map(view.sent.get(session.id) ?? []);
  for (const template of BOOKING_ASKS) {
    asks.delete(template);
    let latest = "";
    for (const s of members) {
      const at = view.sent.get(s.id)?.get(template);
      if (countsFrom(at, day) && at > latest) latest = at;
    }
    if (latest) asks.set(template, latest);
  }
  return asks;
}

// The day the booking's anniversary is planned from: the latest event day
// among its live sessions (the caller keeps them to the same booking), or
// none when no live session has a day.
export function bookingAnniversary(sessions: readonly Pick<BookingSession, "status" | "eventDate">[]): string | undefined {
  const days = sessions
    .filter((s) => sessionLive(s.status))
    .map((s) => eventDay(s.eventDate))
    .filter(Boolean)
    .sort();
  return days.at(-1);
}

// ── Coverage ──

// The booking covers a session: another live session has Julian's contract
// and is confirmed (bookingConfirmed in src/lib/next-step.ts, with that
// session's own booking welcome). `session` is the one asked about, or null
// for a session about to be added, which any of them covers.
export function bookingCovered(
  session: Pick<BookingSession, "id"> | null,
  sessions: readonly BookingSession[],
  sent: SentBySession,
): boolean {
  return sessions.some(
    (s) =>
      s.id !== session?.id &&
      sessionLive(s.status) &&
      julians(s.documents, "contract") &&
      bookingConfirmed(s, sent.get(s.id)?.has("booking-welcome") ?? false),
  );
}

// The first entry in an added session's activity log: it claims coverage
// only when the booking covers it and it starts at Contract signed or later
// (starting at Booked says it needs its own reservation).
export function addedEntry(label: string, covered: boolean, status: string): string {
  return covered && statusRank(status) >= statusRank("contract-signed")
    ? `Added to ${label}, covered by the booking`
    : `Added to ${label}`;
}

// ── The next step's view of the booking ──

// What the owner's next step and the Overview checklist read of the
// booking, on one of its sessions (NextStepContext.booking in
// src/lib/next-step.ts). Absent on a one-off.
export type BookingStepContext = {
  label: string;
  // The booking welcome went out on another session of the same booking on
  // or after the day this session was made.
  welcomedOn: boolean;
  // The booking welcome went out on another session of the same booking, on
  // any day.
  anyWelcome: boolean;
  // The booking covers this session (bookingCovered), and this session has
  // Julian's invoice of its own: read by the checklist alone.
  covered: boolean;
  invoiced: boolean;
  review: {
    // This session is the review session.
    session: boolean;
    // The review session's name, when there is one.
    name?: string;
    // The session the review waits on (waitingOn): the review session, else
    // the last live session below Delivered.
    waitingOn?: string;
    // The asks across the booking (bookingAsks) hold the review request, and
    // the referral ask.
    asked: boolean;
    referred: boolean;
    // This session holds the anniversary email; else the name of the
    // session of the same booking that does, when one does.
    anniversaryHere: boolean;
    anniversaryOn?: string;
  };
};

// The booking as the next step on one of its sessions reads it. Names are
// the booking's (sessionNames over all its sessions), so they match the
// switcher; every other choice is made within the same booking (sameBooking).
export function bookingStepContext(session: BookingSession, view: BookingView): BookingStepContext {
  const members = sameBooking(session, view.sessions);
  const names = sessionNames(view.sessions);
  const nameOf = (s: BookingSession) => names.get(s.id) ?? sessionName(s);
  const day = bookingDay(view.booking);
  const made = session.createdAt ? studioDayOf(session.createdAt) : "";
  const others = members.filter((s) => s.id !== session.id);
  const welcomes = others
    .map((s) => view.sent.get(s.id)?.get("booking-welcome"))
    .filter((d): d is string => d !== undefined);
  const review = reviewSession(members, view.sent, day);
  const waiting = waitingOn(members, review);
  const asks = bookingAsks(session, view);
  const anniversaryElsewhere = others.find(holdsAnniversary);
  const here = holdsAnniversary(session);
  return {
    label: view.booking.label,
    welcomedOn: welcomes.some((d) => d !== "" && d >= made),
    anyWelcome: welcomes.length > 0,
    covered: bookingCovered(session, members, view.sent),
    invoiced: julians(session.documents, "invoice"),
    review: {
      session: review?.id === session.id,
      ...(review ? { name: nameOf(review) } : {}),
      ...(waiting ? { waitingOn: nameOf(waiting) } : {}),
      asked: asks.has("review-request"),
      referred: asks.has("referral-ask"),
      anniversaryHere: here,
      ...(!here && anniversaryElsewhere ? { anniversaryOn: nameOf(anniversaryElsewhere) } : {}),
    },
  };
}

// ── Where answers go ──

// What the hold and apply choices read of a session.
type TargetSession = Pick<
  BookingSession,
  "id" | "status" | "serviceType" | "eventDate" | "createdAt" | "questionnaireSnapshot" | "questionnairePendingAt"
>;

const answered = (s: TargetSession) => !!s.questionnaireSnapshot?.trim();
const holding = (s: TargetSession) => !!s.questionnairePendingAt;

// Within a tier: upcoming by date (today or later) soonest first, then the
// undated by when they were made, then the past, newest first.
function byDate(today: string) {
  const when = (s: TargetSession) => {
    const day = eventDay(s.eventDate);
    return { day, bucket: !day ? 1 : day >= today ? 0 : 2 };
  };
  return (a: TargetSession, b: TargetSession) => {
    const x = when(a);
    const y = when(b);
    if (x.bucket !== y.bucket) return x.bucket - y.bucket;
    if (x.bucket === 0 && x.day !== y.day) return x.day < y.day ? -1 : 1;
    if (x.bucket === 2 && x.day !== y.day) return x.day > y.day ? -1 : 1;
    return created(a) - created(b);
  };
}

// The open sessions of a service in the hold's order: no answers and no
// held set, then no answers, then answers and no held set, then any; within
// each, byDate.
function inHoldOrder<S extends TargetSession>(sessions: readonly S[], service: string | null, today: string): S[] {
  const tier = (s: S) => (answered(s) ? 2 : 0) + (holding(s) ? 1 : 0);
  const date = byDate(today);
  return sessions
    .filter((s) => sessionOpen(s.status) && (s.serviceType ?? null) === service)
    .sort((a, b) => tier(a) - tier(b) || date(a, b));
}

// Where keyless answers for a service are held on a booking, of the
// sessions of the same booking as the landing session (the caller keeps
// them to it, sameBooking): the first of its open sessions of the service in
// the hold's order, so a second set never replaces the first while an empty
// one is left. None when it has no open session of the service (the caller
// holds on the landing session).
export function holdTarget<S extends TargetSession>(
  sessions: readonly S[],
  service: string | null,
  today: string,
): S | undefined {
  return inHoldOrder(sessions, service, today)[0];
}

// Where trusted answers that didn't name their session are applied, and the
// session a sibling link is keyed to: the first open session of the service
// with no answers, in the hold's order. None when every one has answers.
export function answerTarget<S extends TargetSession>(
  sessions: readonly S[],
  service: string | null,
  today: string,
): S | undefined {
  return inHoldOrder(sessions, service, today).find((s) => !answered(s));
}

// The questionnaire fields a booking's session's keyed form leaves out
// (bookingSessionForm in src/lib/form-key.ts): the package (the owner sets a
// session's package, or the one that includes it) and the generated "Related
// sessions" prompt (the booking already holds them). The form also drops them
// from a restored draft, so an answer the client gave elsewhere never decides
// what this form shows.
export const BOOKING_FORM_OMITS: readonly string[] = ["package", "bundleInterest"];

// ── Client grouping ──

// What a client or partner may group in the portal: an open lead without
// paperwork.
export function groupable(s: Pick<BookingSession, "status" | "documents">): boolean {
  return openLead(s.status) && !hasPaperwork(s.documents);
}

// A booking a client or partner may add to or take from: every session
// groupable.
export function groupableBooking(sessions: readonly Pick<BookingSession, "status" | "documents">[]): boolean {
  return sessions.length > 0 && sessions.every(groupable);
}

// ── Words ──

// The activity notes that record a session joining or leaving a booking.
export const BOOKING_NOTE = {
  made: (label: string) => `Made into the booking ${label}.`,
  sessionAdded: (name: string) => `Session added: ${name}.`,
  added: (label: string) => `Added to ${label}.`,
  takenOut: (label: string) => `Taken out of ${label}.`,
  joined: (label: string) => `Joined into ${label}.`,
  groupedInPortal: (first: string, label: string) => `${first} grouped this into ${label} in the portal.`,
  takenOutInPortal: (first: string, label: string) => `${first} took this out of ${label} in the portal.`,
};

// What a booking write answers when it's refused. The owner's in his own
// words; the portal's speak as Julian, as the rest of the portal does.
export const BOOKING_REFUSAL = {
  // The owner's.
  inBooking: "It's already in a booking. Reload the page.",
  noEmail: "Add the client's email first.",
  gone: "That booking or project wasn't found. Reload the page.",
  mixed: "These projects have different clients or partners. Make them match in Details first.",
  otherBooking: "One of them is in another booking. Take it out there, or join the two bookings.",
  notesTooLong: "Together the two bookings' notes are over 5,000 characters. Shorten one first.",
  pickService: "Pick a service.",
  pickIncluded: "Pick a package from this booking.",
  pickPackage: "That package isn't one of this service's.",
  sqlMissing: "Run the bookings SQL first.",
  changed: "The client or partner changed since this page loaded. Reload the page.",
  ccInBooking: "That address is on a Cc list in this booking. Take it off there first.",
  taken: "That's already the partner's address on this booking.",
  clientElsewhere: (address: string, session: string) =>
    `${address} is the client on ${session}. Change that session's client first.`,
  bookingOnly: "That email is for a booking's sessions.",
  // The portal's.
  notTheirs: "That project isn't on your account any more. Reload the page.",
  notGroupable: "Only projects that aren't booked yet can be grouped here. Write to me to change a booking.",
  twoBookings: "Those are in two different bookings. Write to me and I'll join them.",
  mixedPortal:
    "These projects have different people on them, so they can't be grouped here. Write to me and I'll sort it out.",
  onlySession: "That's the booking's only session. Write to me to change a booking.",
};
