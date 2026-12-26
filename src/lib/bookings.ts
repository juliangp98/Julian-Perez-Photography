// A booking: one booking, several sessions. A session is a project whose
// `bundle_id` names a `bookings` row (src/lib/bookings-store.ts reads and
// writes them); a project whose `bundle_id` names none is a one-off,
// everywhere. This module holds the booking's own terms and rules, worked out
// from the sessions alone, so the owner's pages, the portal, the routes and
// the specs read one definition of each: the order of the sessions, the
// current one, the review session, whether the booking is covered, the asks
// across it, its anniversary, where held answers go, what a client may group,
// its last contact (who wrote last across the sessions, and the session that
// answers), whose contract and retainer a session reads (bookingPaper), what
// Today shows of its contract and payments (bookingTodayOn), and the words a
// refusal says. The sums over a booking's payments are
// src/lib/booking-money.ts's. Pure, for the browser and the server alike.
//
// A booking's terms are its own. Closed here is archived, lost, declined or
// complete (BOOKING_CLOSED), and open is anything else. That differs on
// purpose from the forms' and mail's open projects (OPEN_PROJECTS in
// src/lib/clients.ts), which keep a lost lead open so its mail and forms
// still find it; nothing outside a booking reads these. Live is not archived,
// lost or declined (Complete is live), the same set as CLIENT_STATUS_TERMINAL
// leaves out.

import type { ProjectAddOn } from "./add-ons";
import type { SavedThreadSummary } from "./ai/thread-summary";
import { holdsMoney, retainerOf } from "./booking-money";
import { CLIENT_STATUS_TERMINAL, statusRank, type ClientStatus } from "./client-status";
import { ANNIVERSARY_NOTE } from "./follow-up";
import { eventDay, normalizeEmail, studioDayOf } from "./field-format";
import { bookingConfirmed } from "./next-step";
import { sessionName, sessionNames } from "./project-name";
import { hiddenByMark, isBooked, lostAt, replyKey } from "./project-state";
import { dueSoon, paymentKey } from "./today";

// ── The rows ──

// What an AI tool saved for a booking (bookings.ai_results), by kind: the
// thread summary across its sessions, Julian's alone.
export type BookingAiResults = { "thread-summary"?: SavedThreadSummary };
export type BookingAiKind = keyof BookingAiResults;

// One payment a booking asks for: the retainer (at most one) or any later
// one. It can stand before its Square link, its amount or its day is known.
// Its paid day alone makes it paid. `dueAt` and `paidAt` are calendar days,
// as an invoice's are on a project (invoiceState in src/lib/labels.ts).
export type BookingPayment = {
  id: string;
  kind: "retainer" | "payment";
  label: string;
  amountCents?: number;
  dueAt?: string;
  url?: string;
  paidAt?: string;
  addedAt: string;
};

// How a booking is paid: a retainer on it and then an invoice on each
// session, or one total paid on it on a schedule (BOOKING_PLANS in
// src/lib/labels.ts has their names).
export type BookingPlan = "per-session" | "total";

// A booking's own contract, payments and terms. Links only, never a stored
// file, and amounts in whole cents. `creditNote` is the owner's alone, and
// only an owner's read has it.
export type BookingMoney = {
  contractUrl?: string;
  contractAddedAt?: string;
  payments: BookingPayment[];
  plan?: BookingPlan;
  packageName?: string;
  totalCents?: number;
  creditCents?: number;
  creditNote?: string;
};

// A booking as its table holds it: its name (shown to the client), the
// owner's notes and when it was made; on the reads that ask for it
// (getBooking's and listBookings' `money`, bookingOf), its contract, payments
// and terms; and on the owner's reads that ask for them (getBooking's
// `aiResults`, bookingOf), what the AI tools saved for it. Without `money`
// every rule here reads the booking as holding none, so a read whose rules
// count it asks for it.
export type BookingRow = {
  id: string;
  label: string;
  notes: string;
  createdAt: string;
  money?: BookingMoney;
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
  addOns?: ProjectAddOn[];
  eventDate?: string;
  projectName?: string;
  clientName?: string;
  email?: string;
  partnerEmail?: string;
  createdAt?: string;
  documents?: { type?: string; uploadedBy?: string; paidAt?: string; url?: string }[];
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
// booking's last contact as that session reads it (BookingContactOn) and what
// Today shows of the booking's contract and payments there (BookingTodayOn),
// or, for a row whose `bundle_id` no booking names, whether two or more of the
// rows read share that id (a group older code made, left with different
// people on it).
export type BookingTag = {
  booking?: { id: string } & BookingTodayOn & BookingContactOn;
  rawGroup?: boolean;
};

// The longest the owner's notes on a booking may be (merge_bookings keeps
// joined notes to it too).
export const BOOKING_NOTES_MAX = 5000;

// The most payments a booking takes (add_booking_payment; two joined
// bookings may pass it), the longest name of one, and the longest package
// name and credit note (the table's checks).
export const BOOKING_PAYMENTS_MAX = 24;
export const PAYMENT_LABEL_MAX = 80;
export const BOOKING_PACKAGE_MAX = 200;
export const CREDIT_NOTE_MAX = 500;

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

// Booked up to Delivered: past a lead, open, and not delivered yet.
export function sessionUnderway(status?: string): boolean {
  return sessionOpen(status) && !openLead(status) && belowDelivered(status);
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
  statusHistory?: { status?: string; changedAt?: string; kind?: string; from?: string }[];
  lastInAt?: string;
  lastOutAt?: string;
  todayDismissed?: Record<string, string>;
};

// A booking's last contact: the newest the couple wrote on any session and
// the newest Julian wrote on any, the session that holds the conversation's
// answer (`holderId`), and whether a mark on any session hides the reply to
// that newest message (`replyHidden`). For the follow-ups that wait behind
// that reply's row (src/lib/follow-up.ts): `replyHandled` when the mark says
// it was answered, not only snoozed, and `noReplyRow` when the holder is
// closed in a way that shows none.
export type BookingContact = {
  lastInAt?: string;
  lastOutAt?: string;
  holderId: string;
  replyHidden: boolean;
  replyHandled?: true;
  noReplyRow?: true;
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
  replyHandled?: true;
  noReplyRow?: true;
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
  const replyHandled = !!key && sessions.some((s) => s.todayDismissed?.[key] === "handled");
  const noReplyRow =
    !sessionLive(holder.status) &&
    (holder.status !== "lost" || timeOf(lastInAt) <= timeOf(lostAt(holder.statusHistory)));
  return {
    ...(lastInAt ? { lastInAt } : {}),
    ...(lastOutAt ? { lastOutAt } : {}),
    holderId: holder.id,
    replyHidden,
    ...(replyHandled ? { replyHandled } : {}),
    ...(noReplyRow ? { noReplyRow } : {}),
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
    ...(contact.replyHandled ? { replyHandled: true } : {}),
    ...(contact.noReplyRow ? { noReplyRow: true } : {}),
  };
}

// ── The review, the asks and the anniversary ──

// The asks that go once for the whole booking, after its last session.
export const BOOKING_ASKS: readonly string[] = ["review-request", "referral-ask"];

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

// ── Whose contract and retainer a session reads ──

// A booking's own contract and retainer as the sessions sharing them read
// them (bookingPaper), with its sessions named by id alone.
export type BookingPaper = {
  // The contract is in: its link on the booking (`contractUrl`), or Julian's
  // own contract on a session sharing the paper (`holderId`: the first below
  // Delivered, else the last).
  contract: boolean;
  contractUrl?: string;
  holderId?: string;
  // The booking's retainer payment. Its paid day alone makes it paid.
  retainer?: BookingPayment;
  // Every session sharing the paper, in session order, closed ones included.
  sharing: string[];
  // The email with the contract and retainer went, and the booking welcome,
  // from any session sharing the paper since it was added.
  emailed: boolean;
  welcomed: boolean;
  // That welcome went, or a session sharing the paper, under way, is
  // confirmed on its own (bookingConfirmed in src/lib/next-step.ts).
  confirmed: boolean;
  // It covers a session added to the booking: the contract is in, it's
  // confirmed and no retainer is unpaid.
  covered: boolean;
  // Either email went, or a session sharing the paper is under way.
  running: boolean;
};

// The booking's paper as a session reads it, or, with null, as a session
// about to be added with nothing on it would. Undefined when the session
// reads its own contract and invoices, as a one-off does: the booking has
// neither a contract link nor a retainer; or the session holds Julian's own
// contract and either the booking has a link too, or the session is at
// Delivered or Complete and no welcome went from the booking since the
// retainer was added (an earlier one-off's, brought in finished).
//
// Every other session of the same booking shares the paper. A send counts
// from the studio day the contract's link was added, or without one the day
// the retainer was; an undated one never does. The rules read the sessions'
// documents, logs and sends, so a portal read works it out where the log is
// (listStageFacts' `paperOf` in src/lib/clients.ts).
export function bookingPaper(
  session: Pick<BookingSession, "id" | "email" | "partnerEmail" | "status" | "documents"> | null,
  view: BookingView,
): BookingPaper | undefined {
  const money = view.booking.money;
  const contractUrl = money?.contractUrl;
  const retainer = retainerOf(money);
  if (!contractUrl && !retainer) return undefined;
  const members = session ? sameBooking(session, view.sessions) : view.sessions;
  const since = studioDayOf((contractUrl ? money?.contractAddedAt : retainer?.addedAt) ?? "");
  const went = (template: string, from: readonly BookingSession[]) =>
    from.some((s) => countsFrom(view.sent.get(s.id)?.get(template), since));
  const welcomedAnywhere = went("booking-welcome", members);
  const readsItsOwn = (s: Pick<BookingSession, "status" | "documents">) =>
    julians(s.documents, "contract") &&
    (!!contractUrl || (sessionLive(s.status) && !belowDelivered(s.status) && !welcomedAnywhere));
  if (session && readsItsOwn(session)) return undefined;

  const sharing = members.filter((s) => !readsItsOwn(s));
  const holders = sharing.filter((s) => sessionLive(s.status) && julians(s.documents, "contract"));
  const holder = holders.find((s) => belowDelivered(s.status)) ?? holders.at(-1);
  const contract = !!contractUrl || !!holder;
  const underway = sharing.filter((s) => sessionUnderway(s.status));
  const emailed = went("contract-deposit", sharing);
  const welcomed = went("booking-welcome", sharing);
  const confirmed =
    welcomed || underway.some((s) => bookingConfirmed(s, view.sent.get(s.id)?.has("booking-welcome") ?? false));
  return {
    contract,
    ...(contractUrl ? { contractUrl } : {}),
    ...(holder ? { holderId: holder.id } : {}),
    ...(retainer ? { retainer } : {}),
    sharing: sharing.map((s) => s.id),
    emailed,
    welcomed,
    confirmed,
    covered: contract && confirmed && (!retainer || !!retainer.paidAt),
    running: emailed || welcomed || underway.length > 0,
  };
}

// The other sessions the booking welcome sent from this one settles
// (confirmBookingSessions in src/lib/bookings-store.ts): each live one
// sharing its paper, at Booked or later. The store moves those still at
// Booked to Contract signed, and clears the follow-ups the welcome settles
// from any of them. None when the session reads its own paperwork.
export function welcomeMoves(session: BookingSession, view: BookingView): string[] {
  const sharing = new Set(bookingPaper(session, view)?.sharing);
  return view.sessions
    .filter(
      (s) =>
        sharing.has(s.id) &&
        s.id !== session.id &&
        sessionLive(s.status) &&
        statusRank(s.status) >= statusRank("booked"),
    )
    .map((s) => s.id);
}

// Nothing is added yet: the booking has neither a contract link nor a
// retainer, and no open session of the same booking holds Julian's contract
// or invoice. Its steps then ask for both on the booking.
export function nothingAdded(
  session: Pick<BookingSession, "email" | "partnerEmail">,
  view: Pick<BookingView, "booking" | "sessions">,
): boolean {
  const money = view.booking.money;
  if (money?.contractUrl || retainerOf(money)) return false;
  return !sameBooking(session, view.sessions).some((s) => sessionOpen(s.status) && hasPaperwork(s.documents));
}

// ── Today ──

// What Today shows of a booking's own contract and payments on one of its
// sessions (TodayProject's `booking` in src/lib/today.ts): the booking's
// name; the payments due soon, on the one session that carries them; and
// whether the booking's contract stands in for this lead's own, which hides
// its hold and inquiry rows.
export type BookingTodayOn = {
  label: string;
  due?: BookingPayment[];
  contractIn?: boolean;
};

// A booking's own contract and payments as each of its sessions' Today rows
// read them, by session id, given every session in session order and `today`
// the studio's day. No email is read here:
//   - the payments due (dueSoon) go on the current session, or on the last
//     live one when that is archived, lost or declined, and on none when no
//     session is live. One whose row is marked on any session is left out,
//     so a current session that changes can't bring a handled row back;
//   - while the contract is in, `contractIn` is set on each lead that shares
//     it until a live session sharing it is at Booked or later, and from
//     then on only on a lead another session's package includes.
export function bookingTodayOn(
  booking: BookingRow,
  sessions: readonly (BookingSession & Pick<ContactSession, "todayDismissed">)[],
  today: string,
): Map<string, BookingTodayOn> {
  const current = currentSession(sessions);
  const carrier = current && sessionLive(current.status) ? current : sessions.filter((s) => sessionLive(s.status)).at(-1);
  const due = (booking.money?.payments ?? []).filter(
    (p) =>
      dueSoon(p, today) &&
      !sessions.some((s) => hiddenByMark(s.todayDismissed?.[paymentKey(p.id, p.dueAt ?? "", today)], today)),
  );
  const view: BookingView = { booking, sessions: [...sessions], sent: new Map() };
  const contractIn = (s: BookingSession) => {
    const paper = openLead(s.status) ? bookingPaper(s, view) : undefined;
    if (!paper?.contract) return false;
    const sharing = new Set(paper.sharing);
    const started = sessions.some((o) => sharing.has(o.id) && sessionLive(o.status) && !openLead(o.status));
    return !started || !!s.includedIn?.trim();
  };
  return new Map(
    sessions.map((s) => [
      s.id,
      {
        label: booking.label,
        ...(due.length && s.id === carrier?.id ? { due } : {}),
        ...(contractIn(s) ? { contractIn: true } : {}),
      },
    ]),
  );
}

// Whether the date is this session's (isBooked in ./project-state), with its
// booking's contract counted as Today counts it. A one-off has no `view`.
export function bookedOn(
  session: BookingSession & Pick<ContactSession, "todayDismissed">,
  view: BookingView | null | undefined,
  today: string,
): boolean {
  const booking = view ? bookingTodayOn(view.booking, view.sessions, today).get(session.id) : undefined;
  return isBooked({ ...session, booking });
}

// Taking this session out leaves its booking without a contract: its other
// sessions read this one's (the booking has no link of its own), and none
// of them holds one to read instead.
export function contractLeaves(session: Pick<BookingSession, "id">, view: BookingView): boolean {
  const others = view.sessions.filter((s) => s.id !== session.id);
  const without = { ...view, sessions: others };
  return (
    others.some((s) => bookingPaper(s, view)?.holderId === session.id) &&
    !others.some((s) => bookingPaper(s, without)?.contract)
  );
}

// ── Coverage ──

// The booking covers a session. With a contract link or a retainer on the
// booking (`booking.money`), its own paper decides (BookingPaper's
// `covered`), so a session that reads its own paperwork is not covered.
// With neither, another live session has Julian's contract and is confirmed
// (bookingConfirmed in src/lib/next-step.ts, with that session's own booking
// welcome). `session` is the one asked about, or null for a session about to
// be added, which any of them covers; a one-off gives no `booking`.
export function bookingCovered(
  session: Pick<BookingSession, "id"> | null,
  sessions: readonly BookingSession[],
  sent: SentBySession,
  booking?: BookingRow,
): boolean {
  if (booking && (booking.money?.contractUrl || retainerOf(booking.money))) {
    const own = session ? sessions.find((s) => s.id === session.id) : null;
    return own !== undefined && (bookingPaper(own, { booking, sessions: [...sessions], sent })?.covered ?? false);
  }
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
  // The booking covers this session (bookingCovered).
  covered: boolean;
  // The booking's own contract, payments and terms, when it was read with
  // them; its paper as this session reads it (bookingPaper), absent when the
  // session reads its own; and whether nothing is added anywhere yet
  // (nothingAdded).
  money?: BookingMoney;
  paper?: BookingPaper;
  nothingAdded?: boolean;
  // The package of another session that includes this one.
  includedIn?: string;
  review: {
    // This session is the review session.
    session: boolean;
    // The review waits on this session (waitingOn): the booking's unpaid
    // payments count here.
    waitsHere?: boolean;
    // The review session's name, when there is one.
    name?: string;
    // The session the review waits on (waitingOn): the review session, else
    // the last live session below Delivered.
    waitingOn?: string;
    // The asks across the booking (bookingAsks) hold the review request, and
    // the referral ask.
    asked: boolean;
    referred: boolean;
    // The name of the session of the same booking that holds the anniversary
    // email, when another one does and this one doesn't.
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
  const anniversaryElsewhere = holdsAnniversary(session) ? undefined : others.find(holdsAnniversary);
  const { money } = view.booking;
  const paper = bookingPaper(session, view);
  const includedIn = session.includedIn?.trim();
  return {
    label: view.booking.label,
    welcomedOn: welcomes.some((d) => d !== "" && d >= made),
    anyWelcome: welcomes.length > 0,
    covered: bookingCovered(session, members, view.sent, view.booking),
    ...(money ? { money } : {}),
    ...(paper ? { paper } : {}),
    nothingAdded: nothingAdded(session, view),
    ...(includedIn ? { includedIn } : {}),
    review: {
      session: review?.id === session.id,
      waitsHere: waiting?.id === session.id,
      ...(review ? { name: nameOf(review) } : {}),
      ...(waiting ? { waitingOn: nameOf(waiting) } : {}),
      asked: asks.has("review-request"),
      referred: asks.has("referral-ask"),
      ...(anniversaryElsewhere ? { anniversaryOn: nameOf(anniversaryElsewhere) } : {}),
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

// ── Client grouping ──

// What a client or partner may group in the portal: an open lead without
// paperwork.
export function groupable(s: Pick<BookingSession, "status" | "documents">): boolean {
  return openLead(s.status) && !hasPaperwork(s.documents);
}

// A booking a client or partner may add to or take from: every session
// groupable, and no contract, payment or terms on the booking itself
// (holdsMoney; the write refuses it again under the booking's lock).
export function groupableBooking(
  sessions: readonly Pick<BookingSession, "status" | "documents">[],
  money?: BookingMoney,
): boolean {
  return !holdsMoney(money) && sessions.length > 0 && sessions.every(groupable);
}

// ── Words ──

// The activity notes that record a session joining or leaving a booking, a
// contract or invoice moved up to it (`entry` is its label), and the booking
// welcome sent on another session (`name`), which reads as no send of this
// session's own (sentTemplates in src/lib/next-step.ts).
export const BOOKING_NOTE = {
  made: (label: string) => `Made into the booking ${label}.`,
  // A bundle's booking, with how much it holds in words ("2 sessions",
  // "$1,200") and the package the project had before, when it had another.
  started: (bundle: string, sessions: string, total: string, before?: string) =>
    `Started ${bundle}: ${sessions}, ${total}.${before ? ` The package was ${before}.` : ""}`,
  sessionAdded: (name: string) => `Session added: ${name}.`,
  added: (label: string) => `Added to ${label}.`,
  takenOut: (label: string) => `Taken out of ${label}.`,
  joined: (label: string) => `Joined into ${label}.`,
  groupedInPortal: (first: string, label: string) => `${first} grouped this into ${label} in the portal.`,
  takenOutInPortal: (first: string, label: string) => `${first} took this out of ${label} in the portal.`,
  movedUp: (label: string, entry: string) => `Moved to ${label}: ${entry}.`,
  welcomedOn: (name: string) => `Booking welcome sent on ${name}`,
};

// What a booking write answers when it's refused. The owner's in his own
// words; the portal's speak as Julian, as the rest of the portal does.
export const BOOKING_REFUSAL = {
  // The owner's.
  inBooking: "It's already in a booking. Reload the page.",
  noEmail: "Add the client's email first.",
  ownPaper: "This project has its own contract or invoice. Turn it into a booking and move those first.",
  priceChanged: "The price changed. Reload the page.",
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
  notALink: "Enter the full link, starting with https://",
  storedFile: "Add a stored PDF to a session's links.",
  secondRetainer: "This booking has a retainer already. Edit that one, or add this as a payment.",
  retainerTaken: "This booking has a retainer already.",
  paymentsFull: `A booking holds up to ${BOOKING_PAYMENTS_MAX} payments.`,
  paymentGone: "That payment isn't on the booking any more. Reload the page.",
  creditOverTotal: "The credit is more than the total.",
  contractTaken: "The booking has a contract already. Remove it first.",
  linkGone: "That link isn't on the session any more. Reload the page.",
  bothContracts: "Both bookings have a contract. Remove one first.",
  bothRetainers: "Both bookings have a retainer. Remove one first.",
  bothTerms: (term: "package" | "total" | "credit") =>
    `Both bookings have a ${term}. Clear it on one of them first.`,
  twoPlans: "The two bookings are paid in different ways. Clear one's plan first.",
  bookingChanged: (label: string) => `${label} changed since this page loaded. Reload the page.`,
  surprise:
    "That would give the surprise away: the partner is the client on another session here. Keep that session out of this booking until the day has passed.",
  // The portal's.
  notTheirs: "That project isn't on your account any more. Reload the page.",
  notGroupable: "Only projects that aren't booked yet can be grouped here. Write to me to change a booking.",
  twoBookings: "Those are in two different bookings. Write to me and I'll join them.",
  mixedPortal:
    "These projects have different people on them, so they can't be grouped here. Write to me and I'll sort it out.",
  onlySession: "That's the booking's only session. Write to me to change a booking.",
};
