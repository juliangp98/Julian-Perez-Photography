import { randomUUID } from "node:crypto";
import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect, hasTestStore, type Fakes } from "./support/fixtures";
import { refusing } from "./support/asked";
import type { PressInput, PressResult } from "./support/press-booking";
import { runScript } from "./support/run-script";
import {
  addSession,
  bookingMoney,
  callBookingFunction,
  engagementAndWedding,
  linkProjects,
  newBooking,
  readBooking,
  runBackfill,
  seedBundle,
  takeOut,
  type MoneyColumns,
} from "./support/bookings";
import { newProject, patchProject, readProject, seedPeople, stampedAddress, testStore } from "./support/test-store";
import { expectLandsUnderMenu } from "./support/menu";
import { PHONE } from "./support/phone";
import { openComposeBar } from "./support/thread";
import {
  BOOKING_REFUSAL,
  addedEntry,
  answerTarget,
  bookingAnniversary,
  bookingAsks,
  bookingCovered,
  bookingPair,
  bookingPaper,
  bookingStepContext,
  currentSession,
  holdTarget,
  reviewSession,
  sameBooking,
  sessionLive,
  sessionOrder,
  sessionUnderway,
  waitingOn,
  type BookingMoney,
  type BookingPayment,
  type BookingSession,
  type BookingView,
} from "../../src/lib/bookings";
import { BOOKING_LABEL_MAX } from "../../src/lib/booking-fields";
import { CLIENT_STATUS_CLIENT_LABEL, stageLine } from "../../src/lib/client-status";
import { DELIVERIES } from "../../src/lib/deliveries";
import { deliveryAsksReview } from "../../src/lib/email/delivery-tokens";
import { EMAIL_TEMPLATES } from "../../src/lib/email/email-pipeline";
import {
  anniversaryClearedLine,
  planEffectsLine,
  planSendEffects,
  sendEffectsBooking,
} from "../../src/lib/email/send-effects";
import { formatHumanDate, shiftDay, studioToday } from "../../src/lib/field-format";
import {
  clientNextStep,
  clientPaymentsStep,
  notedAsSent,
  ownerNextStep,
  sentTemplates,
  type ClientStepProject,
  type NextStep,
} from "../../src/lib/next-step";
import { paperworkChecks } from "../../src/lib/paperwork-checks";
import { projectDisplayName, sessionName, sessionNames } from "../../src/lib/project-name";
import { PEOPLE_REFUSALS } from "../../src/lib/project-people";
import { todayRows } from "../../src/lib/today";

// One booking, several sessions: a booking is a `bookings` row, and a session
// is a project whose `bundle_id` names one (src/lib/bookings.ts holds the
// rules, src/lib/bookings-store.ts the reads and writes, supabase/schema.sql
// the functions that write a booking's members). These specs check, in turn:
// - the rules, worked out from sessions alone: session order and names, the
//   current session, the review session and what it waits on, coverage, the
//   asks across a booking, its anniversary, the pair, where held answers go,
//   and the owner's next step on a session, the checklist and the client's
//   steps with them, on a booking with its own contract and payments too;
// - the SQL functions and the backfill on the test store, called with the
//   service role through support/bookings.ts;
// - the owner's booking route, its refusals, and the bundle routes it retired;
// - "Add a session", the project page's header and booking panel, the board;
// - the welcome and review steps and the checklist on real sessions, the
//   anniversary a review request clears on the booking's other sessions, and
//   the email for a booking's sessions alone;
// - the client's email changed in Details, which changes on every session.
// The spec files of a run share its store, one after another: each test makes its own projects on its own addresses and asserts
// on its own rows, every backfill call is given the test's own group ids, and
// a group seeded for anything but the backfill's own tests has different
// people on it, so no backfill makes a booking of it.

// ── The rules, from the sessions alone ──

// The day the booking in these tables was made, a time on it, and the couple.
const BOOKED_ON = "2026-06-01";
const noon = (day: string) => `${day}T16:00:00Z`;
const COUPLE = { clientName: "Avery Lane", email: "avery@example.com", partnerEmail: "sam@example.com" };

const session = (id: string, over: Partial<BookingSession> = {}): BookingSession => ({
  id,
  ...COUPLE,
  createdAt: noon(BOOKED_ON),
  ...over,
});

// The templates sent on each session, with the day each last went out.
type Sent = Record<string, Record<string, string>>;

// A booking of these sessions, read as bookingOf reads one: in session order,
// made on BOOKED_ON unless `bookedAt` says otherwise.
function viewOf(sessions: BookingSession[], sent: Sent = {}, bookedAt = noon(BOOKED_ON)): BookingView {
  const ordered = sessionOrder(sessions);
  return {
    booking: { id: "booking", label: "Lane wedding", notes: "", createdAt: bookedAt },
    sessions: ordered,
    sent: new Map(ordered.map((s) => [s.id, new Map(Object.entries(sent[s.id] ?? {}))])),
  };
}

// The owner's next step on one session of a booking, as the project page
// works it out: the asks across the booking and the booking's context.
function stepOn(view: BookingView, id: string, today: string): NextStep {
  const s = view.sessions.find((x) => x.id === id);
  if (!s) throw new Error(`No session ${id} in the booking.`);
  return ownerNextStep(s, { today, sent: bookingAsks(s, view), questionnaire: false, booking: bookingStepContext(s, view) });
}

const WEDDING = { serviceType: "weddings", eventDate: "2027-06-12" };
const ENGAGEMENT = { serviceType: "engagements-couples", eventDate: "2027-03-01" };
const WEDDING_NAME = "Wedding on 6/12/2027";
const ENGAGEMENT_NAME = "Engagement on 3/1/2027";
const GALLERY = { type: "gallery", uploadedBy: "julian" };
const CONTRACT = { type: "contract", uploadedBy: "julian" };
// At Delivered with the gallery added and its email sent, nothing owed.
const DELIVERED = { status: "delivered", documents: [GALLERY] };
const GALLERY_SENT = { "gallery-delivery": "2027-07-01" };
// A day after both shoots, and a day long before them.
const AFTER = "2027-08-01";
const BEFORE = "2026-07-01";

test("sessions with a day sort by it, the undated after them by when they were made, ties by id", () => {
  const sessions = [
    session("undated-late", { serviceType: "newborn", createdAt: noon("2026-06-03") }),
    session("wedding", WEDDING),
    session("undated-early", { serviceType: "newborn", createdAt: noon("2026-06-02") }),
    session("engagement", { ...ENGAGEMENT, createdAt: noon("2026-06-05") }),
    session("tie-b", { serviceType: "newborn", createdAt: noon("2026-06-04") }),
    session("tie-a", { serviceType: "newborn", createdAt: noon("2026-06-04") }),
  ];
  const ordered = sessionOrder(sessions);
  expect(ordered.map((s) => s.id)).toEqual(["engagement", "wedding", "undated-early", "undated-late", "tie-a", "tie-b"]);
  // A date written out reads as the same day.
  expect(sessionOrder([session("late", WEDDING), session("written", { eventDate: "March 1, 2027" })]).map((s) => s.id)).toEqual([
    "written",
    "late",
  ]);

  // Names say what and when, never whose; a name two share is numbered in
  // session order.
  const names = sessionNames(ordered);
  expect(ordered.map((s) => names.get(s.id))).toEqual([
    ENGAGEMENT_NAME,
    WEDDING_NAME,
    "Newborn Session (1)",
    "Newborn Session (2)",
    "Newborn Session (3)",
    "Newborn Session (4)",
  ]);
  expect(sessionName({ serviceType: "engagements-couples", eventDate: "2027-05-02" })).toBe("Engagement on 5/2/2027");
  expect(sessionName({ serviceType: "weddings", eventDate: "sometime in the spring" })).toBe("Wedding");
  expect(sessionName({ serviceType: "weddings", projectName: "The vineyard day", eventDate: "2027-05-02" })).toBe(
    "The vineyard day",
  );
  expect(sessionName({})).toBe("Session");
});

test("the current session is the first open one below Delivered, else the last open one, else the last", () => {
  const ids = (sessions: BookingSession[]) => currentSession(sessions)?.id;
  expect(ids([session("e", { status: "planning" }), session("w", { status: "booked" })])).toBe("e");
  expect(ids([session("e", { status: "complete" }), session("w", { status: "planning" })])).toBe("w");
  // No status counts as below Delivered.
  expect(ids([session("e", { status: "delivered" }), session("x")])).toBe("x");
  expect(ids([session("e", { status: "delivered" }), session("w", { status: "delivered" })])).toBe("w");
  // Closed: archived, lost, declined or complete.
  for (const closed of ["archived", "lost", "declined", "complete"]) {
    expect(ids([session("e", { status: "planning" }), session("w", { status: closed })]), closed).toBe("e");
    expect(ids([session("e", { status: closed }), session("w", { status: closed })]), closed).toBe("w");
  }
});

test("the review session: pinned to the latest ask since the booking, else none while a live one is below Delivered, else the last at Delivered, else the last", () => {
  const review = (sessions: BookingSession[], sent: Sent = {}) => {
    const view = viewOf(sessions, sent);
    return reviewSession(view.sessions, view.sent, BOOKED_ON)?.id;
  };
  const e = (over: Partial<BookingSession>) => session("e", { ...ENGAGEMENT, ...over });
  const w = (over: Partial<BookingSession>) => session("w", { ...WEDDING, ...over });

  // Below Delivered blocks it: a status, no status at all, an undated session.
  expect(review([e({ status: "delivered" }), w({ status: "planning" })])).toBeUndefined();
  expect(review([e({ status: "delivered" }), w({ status: undefined })])).toBeUndefined();
  expect(review([e({ status: "delivered" }), session("x", { serviceType: "newborn", status: "editing" })])).toBeUndefined();
  // A lost, archived or declined session doesn't.
  for (const status of ["lost", "archived", "declined"]) {
    expect(review([e({ status: "delivered" }), w({ status })]), status).toBe("e");
  }
  // Two at Delivered: the later in order.
  expect(review([e({ status: "delivered" }), w({ status: "delivered" })])).toBe("w");
  // At Delivered first, so an undated session set to Complete early never
  // takes it from the wedding.
  expect(review([w({ status: "delivered" }), session("x", { serviceType: "engagements-couples", status: "complete" })])).toBe(
    "w",
  );
  // Every live session at Complete: the last in order.
  expect(review([e({ status: "complete" }), w({ status: "complete" })])).toBe("w");

  // Pinned once the review request went out on one of them since the booking
  // was made, whatever the statuses say since; the latest such send wins.
  const asked = { e: { "review-request": "2026-07-01" } };
  expect(review([e({ status: "complete" }), w({ status: "planning" })], asked)).toBe("e");
  expect(review([e({ status: "complete" }), w({ status: "delivered" })], asked)).toBe("e");
  expect(
    review([e({ status: "complete" }), w({ status: "complete" })], {
      e: { "review-request": "2026-07-01" },
      w: { "review-request": "2026-08-01" },
    }),
  ).toBe("w");
  // An ask from before the booking, or one known only undated, doesn't pin.
  expect(review([e({ status: "complete" }), w({ status: "delivered" })], { e: { "review-request": "2026-05-01" } })).toBe("w");
  expect(review([e({ status: "complete" }), w({ status: "delivered" })], { e: { "review-request": "" } })).toBe("w");
  // Nor one sent on a session that has since closed.
  expect(review([e({ status: "lost" }), w({ status: "delivered" })], asked)).toBe("w");
});

test("the review waits on the review session, else the last live session below Delivered", () => {
  const sessions = sessionOrder([
    session("e", { ...ENGAGEMENT, status: "delivered" }),
    session("w", { ...WEDDING, status: "planning" }),
    session("x", { serviceType: "newborn", status: "lost" }),
  ]);
  expect(waitingOn(sessions, undefined)?.id).toBe("w");
  expect(waitingOn(sessions, sessions[0])?.id).toBe("e");
  expect(waitingOn([session("e", { status: "complete" })], undefined)).toBeUndefined();
});

test("a booking covers a session when another live session holds Julian's contract and is confirmed", () => {
  const covered = (other: Partial<BookingSession>, sent: Sent = {}) => {
    const view = viewOf([session("w", { ...WEDDING, ...other }), session("e", ENGAGEMENT)], sent);
    return bookingCovered({ id: "e" }, view.sessions, view.sent);
  };
  // Confirmed by its position (at Contract signed, or past it having been
  // there), or by its welcome.
  const signed = [{ status: "contract-signed" }];
  expect(covered({ status: "contract-signed", documents: [CONTRACT] })).toBe(true);
  expect(covered({ status: "planning", documents: [CONTRACT], statusHistory: signed })).toBe(true);
  expect(covered({ status: "booked", documents: [CONTRACT] })).toBe(false);
  expect(covered({ status: "booked", documents: [CONTRACT] }, { w: { "booking-welcome": "2026-06-02" } })).toBe(true);
  // Julian's own contract: a client's upload doesn't stand in for it.
  expect(covered({ status: "contract-signed", documents: [{ type: "contract", uploadedBy: "client" }] })).toBe(false);
  expect(covered({ status: "contract-signed" })).toBe(false);
  // The only covering session archived, lost or declined: not covered.
  for (const status of ["archived", "lost", "declined"]) {
    expect(covered({ status, documents: [CONTRACT], statusHistory: signed }), status).toBe(false);
  }
  // Complete is live.
  expect(covered({ status: "complete", documents: [CONTRACT], statusHistory: signed })).toBe(true);
  // A session never covers itself; one about to be added (null) is covered
  // by any of them, a one-off's own contract included.
  const alone = viewOf([session("w", { ...WEDDING, status: "contract-signed", documents: [CONTRACT] })]);
  expect(bookingCovered({ id: "w" }, alone.sessions, alone.sent)).toBe(false);
  expect(bookingCovered(null, alone.sessions, alone.sent)).toBe(true);
  // An added session's first entry claims coverage only from Contract signed on.
  expect(addedEntry("Lane wedding", true, "contract-signed")).toBe("Added to Lane wedding, covered by the booking");
  expect(addedEntry("Lane wedding", true, "planning")).toBe("Added to Lane wedding, covered by the booking");
  expect(addedEntry("Lane wedding", true, "booked")).toBe("Added to Lane wedding");
  expect(addedEntry("Lane wedding", false, "contract-signed")).toBe("Added to Lane wedding");
});

test("the asks across a booking: each the latest day it went out on any of its sessions since the booking, an undated one never", () => {
  const view = viewOf(
    [session("e", ENGAGEMENT), session("w", WEDDING), session("x", { serviceType: "newborn", email: "someone@example.com" })],
    {
      e: { "review-request": "2026-05-20", "gallery-delivery": "2026-05-20" },
      w: { "review-request": "2026-06-10", "referral-ask": "" },
      x: { "referral-ask": "2026-06-20" },
    },
  );
  const e = view.sessions.find((s) => s.id === "e")!;
  const asks = bookingAsks(e, view);
  // The engagement's own ask from before the booking is replaced by the
  // wedding's since; the undated referral doesn't count, and a session with
  // other people on it isn't the same booking. Every other template stays
  // the session's own.
  expect(Object.fromEntries(asks)).toEqual({ "review-request": "2026-06-10", "gallery-delivery": "2026-05-20" });
  // An ask from before the booking alone doesn't count at all.
  const early = viewOf([session("e", ENGAGEMENT), session("w", WEDDING)], { e: { "review-request": "2026-05-20" } });
  expect(bookingAsks(early.sessions[0], early).has("review-request")).toBe(false);
});

test("a booking's anniversary is planned from the latest day among its live sessions", () => {
  expect(bookingAnniversary([session("e", ENGAGEMENT), session("w", WEDDING)])).toBe("2027-06-12");
  // A closed but live session counts; a lost one, and an undated one, don't.
  expect(bookingAnniversary([session("e", { ...ENGAGEMENT, status: "complete" }), session("w", { ...WEDDING, status: "lost" })])).toBe(
    "2027-03-01",
  );
  expect(bookingAnniversary([session("x", { serviceType: "newborn" }), session("w", { ...WEDDING, status: "declined" })])).toBeUndefined();
});

test("the same booking: the sessions whose pair of addresses is this one's, read folded", () => {
  const sessions = [
    session("a"),
    session("folded", { email: " AVERY@Example.com", partnerEmail: "Sam@Example.com " }),
    session("swapped", { email: "sam@example.com", partnerEmail: "avery@example.com" }),
    session("other", { partnerEmail: "someone@example.com" }),
    session("alone", { partnerEmail: undefined }),
  ];
  expect(sameBooking(sessions[0], sessions).map((s) => s.id)).toEqual(["a", "folded", "swapped"]);
  // A partner equal to the client is a pair of one, as no partner is.
  expect(bookingPair("avery@example.com", " Avery@Example.com")).toEqual(["avery@example.com"]);
  expect(sameBooking({ email: "avery@example.com", partnerEmail: "AVERY@example.com" }, sessions).map((s) => s.id)).toEqual(["alone"]);
});

test("where held answers go and which session a trusted set fills: open sessions of the service, by tier, then by date", () => {
  const TODAY = "2026-07-01";
  const nb = (id: string, over: Partial<BookingSession>) => session(id, { serviceType: "newborn", ...over });
  const sessions = [
    nb("upcoming-late", { eventDate: "2026-08-01" }),
    nb("answered", { eventDate: "2026-07-05", questionnaireSnapshot: "{}" }),
    nb("undated-late", { createdAt: noon("2026-06-03") }),
    nb("past-old", { eventDate: "2026-05-01" }),
    nb("upcoming-soon", { eventDate: "2026-07-20" }),
    nb("held", { eventDate: "2026-07-10", questionnairePendingAt: noon("2026-06-20") }),
    nb("undated-early", { createdAt: noon("2026-06-02") }),
    nb("past-recent", { eventDate: "2026-06-01" }),
    nb("answered-held", { eventDate: "2026-07-02", questionnaireSnapshot: "{}", questionnairePendingAt: noon("2026-06-20") }),
    nb("today", { eventDate: TODAY, questionnaireSnapshot: " " }),
    nb("closed", { eventDate: "2026-07-03", status: "complete" }),
    nb("lost", { eventDate: "2026-07-03", status: "lost" }),
    session("other-service", { serviceType: "family-portraits", eventDate: "2026-07-03" }),
  ];
  // The whole order, read off one pick at a time: no answers and nothing
  // held (upcoming soonest first, today included, then the undated by when
  // they were made, then the past newest first), then held with no answers,
  // then answered with nothing held, then the rest. A blank snapshot isn't
  // an answer. Closed sessions and other services are never picked.
  const order = (pick: typeof holdTarget) => {
    const left = [...sessions];
    const picked: string[] = [];
    for (let s = pick(left, "newborn", TODAY); s; s = pick(left, "newborn", TODAY)) {
      picked.push(s.id);
      left.splice(left.indexOf(s), 1);
    }
    return picked;
  };
  expect(order(holdTarget)).toEqual([
    "today",
    "upcoming-soon",
    "upcoming-late",
    "undated-early",
    "undated-late",
    "past-recent",
    "past-old",
    "held",
    "answered",
    "answered-held",
  ]);
  // A trusted set goes only where there are no answers yet.
  expect(order(answerTarget)).toEqual([
    "today",
    "upcoming-soon",
    "upcoming-late",
    "undated-early",
    "undated-late",
    "past-recent",
    "past-old",
    "held",
  ]);
  expect(answerTarget(sessions.filter((s) => s.id.startsWith("answered")), "newborn", TODAY)).toBeUndefined();
  expect(holdTarget(sessions, "maternity", TODAY)).toBeUndefined();
});

test("the welcome on a booking's session at Contract signed: entered together it's covered, added after it gets its own short email", () => {
  const wedding = session("w", { ...WEDDING, status: "contract-signed", documents: [CONTRACT] });
  const engagement = (over: Partial<BookingSession> = {}) => session("e", { ...ENGAGEMENT, status: "contract-signed", ...over });

  // Entered together, the booking welcome sent on the wedding the day after:
  // the engagement's step goes on.
  const together = viewOf([wedding, engagement()], { w: { "booking-welcome": "2026-06-02" } });
  expect(stepOn(together, "e", BEFORE).title).toBe("Booked");
  expect(stepOn(together, "w", BEFORE).title).toBe("Booked");

  // Added after the welcome went out: its own short email, once.
  const after = viewOf([wedding, engagement({ createdAt: noon("2026-06-10") })], { w: { "booking-welcome": "2026-06-02" } });
  expect(stepOn(after, "e", BEFORE)).toEqual({
    title: "Welcome them to this session",
    action: { label: "Write the email", href: "/admin/projects/e?compose=next-session#compose" },
    once: "next-session",
  });
  // Sent, or noted as sent another way, it goes on; so does the session's
  // own booking welcome.
  const own: Record<string, string>[] = [
    { "next-session": "2026-06-11" },
    { "next-session": "" },
    { "booking-welcome": "2026-06-11" },
  ];
  for (const e of own) {
    const sent = viewOf([wedding, engagement({ createdAt: noon("2026-06-10") })], {
      w: { "booking-welcome": "2026-06-02" },
      e,
    });
    expect(stepOn(sent, "e", BEFORE).title, JSON.stringify(e)).toBe("Booked");
  }

  // No booking welcome anywhere in the booking: the booking welcome, as today.
  const none = viewOf([wedding, engagement()]);
  expect(stepOn(none, "e", BEFORE)).toMatchObject({
    title: "Send the booking welcome",
    action: { label: "Write the welcome" },
    once: "booking-welcome",
  });

  // A welcome known only from the activity log is dated by its entry; with
  // no time it's undated, and covers no session made since.
  const name = EMAIL_TEMPLATES.find((t) => t.id === "booking-welcome")!.name;
  expect(Object.fromEntries(sentTemplates([], [{ note: notedAsSent(name), changedAt: noon("2026-06-12") }]))).toEqual({
    "booking-welcome": "2026-06-12",
  });
  expect(Object.fromEntries(sentTemplates([], [{ note: notedAsSent(name) }]))).toEqual({ "booking-welcome": "" });
  const dated = viewOf([wedding, engagement()], { w: { "booking-welcome": "2026-06-12" } });
  expect(stepOn(dated, "e", BEFORE).title).toBe("Booked");
  const undated = viewOf([wedding, engagement()], { w: { "booking-welcome": "" } });
  expect(stepOn(undated, "e", BEFORE).title).toBe("Welcome them to this session");
});

test("a covered session at Booked asks for its own contract and invoice, and the client reads Reserving your date", () => {
  const view = viewOf([
    session("w", { ...WEDDING, status: "contract-signed", documents: [CONTRACT] }),
    session("e", { ...ENGAGEMENT, status: "booked" }),
  ]);
  const e = view.sessions.find((s) => s.id === "e")!;
  expect(bookingStepContext(e, view).covered).toBe(true);
  expect(stepOn(view, "e", BEFORE)).toMatchObject({ title: "Add the Square contract and invoice" });
  expect(CLIENT_STATUS_CLIENT_LABEL.booked).toBe("Reserving your date");
  expect(stageLine({ status: "booked" })).toMatch(/: Reserving your date$/);
});

test("the review steps on a booking: one review session asks, the others wait on it, then say where it went", () => {
  const e = (over: Partial<BookingSession>) => session("e", { ...ENGAGEMENT, ...over });
  const w = (over: Partial<BookingSession>) => session("w", { ...WEDDING, ...over });

  // The engagement at Delivered (gallery sent, paid) while the wedding plans.
  let view = viewOf([e(DELIVERED), w({ status: "planning" })], { e: GALLERY_SENT });
  expect(stepOn(view, "e", AFTER)).toEqual({ title: `The review comes after ${WEDDING_NAME}`, detail: "Set this one to Complete." });

  // Two at Delivered: the later in order asks; the earlier waits on it.
  view = viewOf([e(DELIVERED), w(DELIVERED)], { e: GALLERY_SENT, w: GALLERY_SENT });
  expect(stepOn(view, "w", AFTER)).toMatchObject({ title: "Ask for a review", once: "review-request" });
  expect(stepOn(view, "e", AFTER)).toEqual({ title: `The review comes after ${WEDDING_NAME}`, detail: "Set this one to Complete." });

  // A session below Delivered with no status, or undated, blocks it; a lost,
  // archived or declined one doesn't.
  view = viewOf([e(DELIVERED), session("x", { serviceType: "newborn" })], { e: GALLERY_SENT });
  expect(stepOn(view, "e", AFTER).title).toBe("The review comes after Newborn Session");
  view = viewOf([e(DELIVERED), session("x", { serviceType: "newborn", status: "editing" })], { e: GALLERY_SENT });
  expect(stepOn(view, "e", AFTER).title).toBe("The review comes after Newborn Session");
  for (const status of ["lost", "archived", "declined"]) {
    view = viewOf([e(DELIVERED), w({ status })], { e: GALLERY_SENT });
    expect(stepOn(view, "e", AFTER).title, status).toBe("Ask for a review");
  }

  // An undated engagement (last in order) set to Complete while the dated
  // wedding plans: no review session; once the wedding reaches Delivered it
  // asks, and the engagement says it comes after the wedding.
  const undated = session("e", { serviceType: "engagements-couples", status: "complete" });
  view = viewOf([undated, w({ status: "planning" })]);
  expect(reviewSession(view.sessions, view.sent, BOOKED_ON)).toBeUndefined();
  expect(stepOn(view, "e", AFTER)).toEqual({
    title: "Done for now",
    detail: `The review and referral asks come after ${WEDDING_NAME}.`,
  });
  view = viewOf([undated, w(DELIVERED)], { w: GALLERY_SENT });
  expect(stepOn(view, "w", AFTER).title).toBe("Ask for a review");
  expect(stepOn(view, "e", AFTER)).toEqual({
    title: "Done for now",
    detail: `The review and referral asks come after ${WEDDING_NAME}.`,
  });

  // Every live session at Complete with no review asked: the last asks for
  // the review before the referral.
  view = viewOf([e({ status: "complete" }), w({ status: "complete" })]);
  expect(stepOn(view, "w", AFTER)).toMatchObject({ title: "Ask for a review", action: { label: "Write the request" } });
  expect(stepOn(view, "e", AFTER).title).toBe("Done for now");

  // The review sent on the wedding moved it to Complete: it stays the review
  // session (pinned) and asks for the referral; the engagement at Delivered
  // says where the review went.
  view = viewOf([e(DELIVERED), w({ status: "complete" })], { e: GALLERY_SENT, w: { "review-request": "2027-07-20" } });
  expect(stepOn(view, "w", AFTER)).toMatchObject({ title: "Ask for a referral", once: "referral-ask" });
  expect(stepOn(view, "e", AFTER)).toEqual({ title: "Set this one to Complete", detail: `The review went out on ${WEDDING_NAME}.` });

  // Sent from Compose on the earlier engagement while the wedding planned:
  // the engagement is the review session from then on.
  view = viewOf([e({ status: "complete" }), w({ status: "planning" })], { e: { "review-request": "2027-04-01" } });
  expect(reviewSession(view.sessions, view.sent, BOOKED_ON)?.id).toBe("e");
  view = viewOf([e({ status: "complete" }), w(DELIVERED)], { e: { "review-request": "2027-04-01" }, w: GALLERY_SENT });
  expect(stepOn(view, "w", AFTER)).toEqual({
    title: "Set this one to Complete",
    detail: `The review went out on ${ENGAGEMENT_NAME}.`,
  });
  // And the review session at Delivered with its ask out reads as today.
  view = viewOf([e(DELIVERED), w(DELIVERED)], { e: GALLERY_SENT, w: { ...GALLERY_SENT, "review-request": "2027-07-20" } });
  expect(stepOn(view, "w", AFTER)).toEqual({ title: "Review asked for", detail: "Set the status to Complete once it's in." });

  // An earlier session at Complete before the last.
  view = viewOf([e({ status: "complete" }), w({ status: "scheduled" })]);
  expect(stepOn(view, "e", AFTER)).toEqual({
    title: "Done for now",
    detail: `The review and referral asks come after ${WEDDING_NAME}.`,
  });

  // Another session at Complete with the review asked but not the referral;
  // then both, with the anniversary on the review session: ahead, then due.
  const anniversary = (followUpAt: string) => ({ status: "complete", followUpAt, followUpNote: "Anniversary email" });
  view = viewOf([e({ status: "complete" }), w(anniversary("2028-04-05"))], {
    w: { "review-request": "2027-07-20" },
  });
  expect(stepOn(view, "e", AFTER)).toEqual({ title: "Done for now", detail: `The referral ask goes out on ${WEDDING_NAME}.` });
  const bothAsked = { w: { "review-request": "2027-07-20", "referral-ask": "2027-07-25" } };
  view = viewOf([e({ status: "complete" }), w(anniversary("2028-04-05"))], bothAsked);
  expect(stepOn(view, "e", AFTER)).toEqual({ title: "All done", detail: `The anniversary email is on ${WEDDING_NAME}.` });
  expect(stepOn(view, "w", AFTER)).toEqual({
    title: "All done",
    detail: "The anniversary email is there when the date comes around.",
  });
  view = viewOf([e({ status: "complete" }), w(anniversary(AFTER))], bothAsked);
  expect(stepOn(view, "e", AFTER)).toEqual({ title: "All done", detail: `The anniversary email is on ${WEDDING_NAME}.` });
  expect(stepOn(view, "w", AFTER)).toMatchObject({ title: "Send the anniversary email", once: "anniversary" });
  // With none holding it, no detail.
  view = viewOf([e({ status: "complete" }), w({ status: "complete" })], {
    w: { "review-request": "2027-07-20", "referral-ask": "2027-07-25" },
  });
  expect(stepOn(view, "w", AFTER)).toEqual({ title: "All done" });
  expect(stepOn(view, "e", AFTER)).toEqual({ title: "All done" });

  // A referral sent on another session since the booking counts on the
  // review session too.
  view = viewOf([e({ status: "complete" }), w({ status: "complete" })], {
    e: { "referral-ask": "2027-07-25" },
    w: { "review-request": "2027-07-20" },
  });
  expect(stepOn(view, "w", AFTER).title).toBe("All done");
});

test("a film session and a photo session: the review waits until both are out, whichever goes first, and the last in order asks", () => {
  // The same day, so they sort as made: the photos first, then the film.
  const SHOOT = "2027-06-12";
  const FILM_LINK = { type: "film", uploadedBy: "julian" };
  const LOOK = { type: "highlight-film", uploadedBy: "julian" };
  const FILM_SENT = { "film-delivery": "2027-07-05" };
  const film = (over: Partial<BookingSession> = {}) =>
    session("f", { serviceType: "wedding-films", package: "Story Film", eventDate: SHOOT, createdAt: noon("2026-06-02"), ...over });
  const photos = (over: Partial<BookingSession> = {}) =>
    session("w", { ...WEDDING, eventDate: SHOOT, package: "Silver", ...over });
  const FILM_NAME = sessionName(film());
  const after = (name: string) => ({ title: `The review comes after ${name}`, detail: "Set this one to Complete." });

  // The full film first: its email, then it waits on the photos, whose steps
  // are the ones they'd have on their own.
  const filmOut = { status: "delivered", documents: [FILM_LINK] };
  let view = viewOf([photos({ status: "editing" }), film(filmOut)]);
  expect(stepOn(view, "f", AFTER).title).toBe("Send the full film");
  view = viewOf([photos({ status: "editing" }), film(filmOut)], { f: FILM_SENT });
  expect(stepOn(view, "f", AFTER)).toEqual(after(WEDDING_NAME));
  expect(stepOn(view, "w", AFTER).title).toBe("Add the highlights or the gallery");

  // The gallery first, the other way round.
  view = viewOf([photos(DELIVERED), film({ status: "editing" })]);
  expect(stepOn(view, "w", AFTER).title).toBe("Send the gallery");
  view = viewOf([photos(DELIVERED), film({ status: "editing" })], { w: GALLERY_SENT });
  expect(stepOn(view, "w", AFTER)).toEqual(after(FILM_NAME));
  expect(stepOn(view, "f", AFTER).title).toBe("Add the highlight film, or the full film");
  // A highlight film alone doesn't bring the review any closer.
  view = viewOf([photos(DELIVERED), film({ status: "editing", documents: [LOOK] })], {
    w: GALLERY_SENT,
    f: { "highlight-film": "2027-07-03" },
  });
  expect(stepOn(view, "f", AFTER).title).toBe("Add the full film");
  expect(stepOn(view, "w", AFTER)).toEqual(after(FILM_NAME));

  // Both out: the last in order asks, and the other comes after it.
  view = viewOf([photos(DELIVERED), film(filmOut)], { w: GALLERY_SENT, f: FILM_SENT });
  expect(stepOn(view, "f", AFTER)).toMatchObject({ title: "Ask for a review", once: "review-request" });
  expect(stepOn(view, "w", AFTER)).toEqual(after(FILM_NAME));

  // The film session called off no longer holds the review back.
  for (const status of ["lost", "archived", "declined"]) {
    view = viewOf([photos(DELIVERED), film({ status })], { w: GALLERY_SENT });
    expect(stepOn(view, "w", AFTER).title, status).toBe("Ask for a review");
  }
});

test("a Solo Hybrid session holds its booking's review until both are out, and set on the booking alone it changes no session", () => {
  const film = { serviceType: "wedding-films", eventDate: "2027-06-12" };
  const e = session("e", { ...ENGAGEMENT, ...DELIVERED });
  // Its gallery out, the session stays in Editing: its own steps go on, and
  // the engagement waits.
  const f = session("f", { ...film, package: "Solo Hybrid", status: "editing", documents: [GALLERY] });
  let view = viewOf([e, f], { e: GALLERY_SENT, f: GALLERY_SENT });
  expect(stepOn(view, "f", AFTER).title).toBe("Add the highlight film, or the full film");
  expect(stepOn(view, "e", AFTER).title).toBe(`The review comes after ${sessionName(f)}`);
  // Its full film out too, it asks for the review, last in order.
  const out = { ...f, status: "delivered", documents: [GALLERY, { type: "film", uploadedBy: "julian" }] };
  view = viewOf([e, out], { e: GALLERY_SENT, f: { ...GALLERY_SENT, "film-delivery": "2027-07-05" } });
  expect(stepOn(view, "f", AFTER).title).toBe("Ask for a review");
  // The package on the booking and not on the session: the session owes a
  // film alone, and waits for no gallery.
  const alone = (over: Partial<BookingSession>) =>
    session("f", { ...film, status: "editing", documents: [{ type: "film", uploadedBy: "julian" }], ...over });
  const titled = (over: Partial<BookingSession>) => {
    const made = viewOf([e, alone(over)], { e: GALLERY_SENT, f: { "film-delivery": "2027-07-05" } });
    const booking = { ...made.booking, money: { payments: [], packageName: "Solo Hybrid" } };
    return stepOn({ ...made, booking }, "f", AFTER).title;
  };
  expect(titled({})).toBe("Set the status to Delivered");
  expect(titled({ package: "Solo Hybrid" })).toBe("Add the highlights or the gallery");
});

test("the review paragraph on a film and a photo session: only the last session's own email has it, and neither does when that one went out first", () => {
  const FILM_LINK = { type: "film", uploadedBy: "julian" };
  const FILM_SENT = { "film-delivery": "2027-07-05" };
  // The same day, so they sort as made: the photos first, the film last.
  const photos = (over: Partial<BookingSession> = {}) => session("w", { ...WEDDING, status: "editing", package: "Silver", ...over });
  const film = (over: Partial<BookingSession> = {}) =>
    session("f", { serviceType: "wedding-films", package: "Story Film", eventDate: "2027-06-12", createdAt: noon("2026-06-02"), status: "editing", ...over });
  // The delivery emails that ask on one session, as each finds the booking.
  const asking = (view: BookingView, id: string) => {
    const s = view.sessions.find((x) => x.id === id)!;
    return DELIVERIES.filter((kind) => deliveryAsksReview(kind, s, view.sent.get(id)!, view));
  };
  const both = (view: BookingView) => ({ w: asking(view, "w"), f: asking(view, "f") });

  // The gallery out first: its email leaves the ask to the film's.
  expect(both(viewOf([photos({ documents: [GALLERY] }), film()]))).toEqual({ w: [], f: [] });
  let view = viewOf([photos(DELIVERED), film({ documents: [FILM_LINK] })], { w: GALLERY_SENT });
  expect(both(view)).toEqual({ w: [], f: ["film"] });

  // The film out first, last in order: neither email asks, and the review
  // request does on its own.
  view = viewOf([photos({ documents: [GALLERY] }), film({ documents: [FILM_LINK] })]);
  expect(both(view)).toEqual({ w: [], f: [] });
  view = viewOf([photos({ documents: [GALLERY] }), film({ status: "delivered", documents: [FILM_LINK] })], { f: FILM_SENT });
  expect(both(view)).toEqual({ w: [], f: [] });
  view = viewOf([photos(DELIVERED), film({ status: "delivered", documents: [FILM_LINK] })], { w: GALLERY_SENT, f: FILM_SENT });
  expect(stepOn(view, "f", AFTER).title).toBe("Ask for a review");

  // With the film session called off, the gallery's email asks again.
  expect(asking(viewOf([photos(), film({ status: "lost" })]), "w")).toEqual(["gallery"]);
  // Asked already from either session, neither email asks again.
  for (const id of ["w", "f"]) {
    view = viewOf([photos({ status: "delivered" }), film({ status: "delivered" })], { [id]: { "review-request": "2027-07-20" } });
    expect(both(view), id).toEqual({ w: [], f: [] });
  }
  // A last session that owes both has two emails, so neither asks.
  const hybrid = film({ package: "Solo Hybrid", documents: [GALLERY, FILM_LINK] });
  expect(both(viewOf([photos(DELIVERED), hybrid], { w: GALLERY_SENT }))).toEqual({ w: [], f: [] });
});

test("an ask from before the booking doesn't count; one noted as sent after the booking does", () => {
  const sessions = [session("e", { ...ENGAGEMENT, status: "complete" }), session("w", { ...WEDDING, status: "complete" })];
  // Sent before "Turn into a booking": the last session asks again.
  let view = viewOf(sessions, { e: { "review-request": "2026-05-15" } });
  expect(stepOn(view, "w", AFTER).title).toBe("Ask for a review");
  expect(bookingStepContext(view.sessions[1], view).review.asked).toBe(false);

  // Recorded before the booking, then noted as sent after it: the latest day
  // wins, so it counts.
  const name = EMAIL_TEMPLATES.find((t) => t.id === "review-request")!.name;
  const own = sentTemplates(
    [{ direction: "out", template: "review-request", sentAt: noon("2026-05-15"), wentOut: true }],
    [{ note: notedAsSent(name), changedAt: noon("2026-06-15") }],
  );
  expect(own.get("review-request")).toBe("2026-06-15");
  view = viewOf(sessions, { w: Object.fromEntries(own) });
  expect(stepOn(view, "w", AFTER).title).toBe("Ask for a referral");
  expect(bookingStepContext(view.sessions[0], view).review.asked).toBe(true);
});

// ── The steps on a booking's own contract, retainer and payments ──

const MONEY_ADDED = noon("2026-06-05");
const retainerOn = (over: Partial<BookingPayment> = {}): BookingPayment => ({
  id: "r1",
  kind: "retainer",
  label: "Retainer",
  amountCents: 84_000,
  url: "https://sq.example/r",
  dueAt: "2026-07-05",
  addedAt: MONEY_ADDED,
  ...over,
});
const paymentOn = (over: Partial<BookingPayment> = {}): BookingPayment => ({
  id: "p2",
  kind: "payment",
  label: "Second payment",
  amountCents: 98_000,
  url: "https://sq.example/p2",
  dueAt: "2027-09-01",
  addedAt: MONEY_ADDED,
  ...over,
});
const PAID_RETAINER = retainerOn({ paidAt: "2026-06-10" });
// The contract link and the retainer, both on the booking.
const both = (over: Partial<BookingMoney> = {}): BookingMoney => ({
  contractUrl: "https://sq.example/c",
  contractAddedAt: MONEY_ADDED,
  payments: [retainerOn()],
  ...over,
});
const moneyView = (sessions: BookingSession[], money: BookingMoney, sent: Sent = {}): BookingView => {
  const view = viewOf(sessions, sent);
  return { ...view, booking: { ...view.booking, money } };
};
const weddingAt = (status: string | undefined, over: Partial<BookingSession> = {}) => session("w", { ...WEDDING, status, ...over });
const engagementAt = (status: string | undefined, over: Partial<BookingSession> = {}) =>
  session("e", { ...ENGAGEMENT, status, ...over });
// The contract email, then the booking welcome, sent since the contract was added.
const EMAILED = { "contract-deposit": "2026-06-06" };
const WELCOMED = { ...EMAILED, "booking-welcome": "2026-06-11" };
const LEADS = ["new-inquiry", "responded", "in-conversation", "proposal-sent"];
const page = (id: string) => `/admin/projects/${id}`;
const openBooking = (id: string) => ({ label: "Open the booking", href: `${page(id)}?tab=details#booking-money` });
const composeOn = (id: string, template: string) => `${page(id)}?compose=${template}#compose`;
const remindOn = (id: string, pay: string) => ({
  label: "Send a reminder",
  href: `${page(id)}?compose=payment-reminder&pay=${pay}#compose`,
});

test("next step: a session at Booked reads the booking's own contract and retainer, row by row", () => {
  const step = (money: BookingMoney, sent: Sent = {}, today = BEFORE) =>
    stepOn(moneyView([weddingAt("booked"), engagementAt("booked")], money, sent), "e", today);

  expect(step({ payments: [retainerOn()] })).toEqual({
    title: "Add the contract",
    detail: "The retainer is on the booking. One email sends them both.",
    action: openBooking("e"),
  });
  expect(step({ payments: [PAID_RETAINER] })).toEqual({
    title: "Add the contract",
    detail: "The retainer is paid.",
    action: openBooking("e"),
  });
  // Set to Booked once the booking was welcomed and its retainer paid.
  const covered = moneyView([weddingAt("contract-signed"), engagementAt("booked")], both({ payments: [PAID_RETAINER] }), {
    w: WELCOMED,
  });
  expect(stepOn(covered, "e", BEFORE)).toEqual({
    title: "Welcome them to this session",
    action: { label: "Write the email", href: composeOn("e", "next-session") },
    once: "next-session",
  });
  expect(step(both({ payments: [] }))).toEqual({
    title: "Add the retainer",
    detail: "The contract is on the booking. One email sends them both.",
    action: openBooking("e"),
  });
  expect(step(both({ payments: [PAID_RETAINER] }), { w: EMAILED })).toEqual({
    title: "Send the booking welcome",
    detail: "The retainer is paid.",
    action: { label: "Write the welcome", href: composeOn("e", "booking-welcome") },
    once: "booking-welcome",
  });
  expect(step(both({ payments: [retainerOn({ url: undefined })] }))).toEqual({
    title: "Add the retainer's link",
    detail: "The email with the contract needs it.",
    action: openBooking("e"),
  });
  expect(step(both())).toEqual({
    title: "Send the contract and retainer",
    action: { label: "Write the email", href: composeOn("e", "contract-deposit") },
    once: "contract-deposit",
  });
  // The email went from the other session: neither asks for it again.
  expect(step(both(), { w: EMAILED })).toEqual({
    title: "Waiting on the signed contract and retainer",
    detail: "It's due July 5, 2026. Mark it paid on the booking when it comes in.",
    action: openBooking("e"),
  });
  expect(step(both(), { w: EMAILED }, "2026-07-05").detail).toBe(
    "It's due today. Mark it paid on the booking when it comes in.",
  );
  expect(step(both({ payments: [retainerOn({ dueAt: undefined })] }), { w: EMAILED }).detail).toBe(
    "Mark it paid on the booking when it comes in.",
  );
  expect(step(both(), { w: EMAILED }, "2026-07-06")).toEqual({
    title: "The retainer is overdue",
    detail: "It was due July 5, 2026.",
    action: remindOn("e", "r1"),
  });
});

test("next step: only the booking's retainer decides, a contract on one session is in for all, and a new address is sent again", () => {
  const invoice = (over = {}) => ({ type: "invoice", uploadedBy: "julian", ...over });
  // A session's own invoice, paid or not, says nothing about the retainer.
  for (const documents of [[invoice({ paidAt: "2026-06-08" })], [invoice()]]) {
    const at = (payment: BookingPayment) =>
      stepOn(moneyView([weddingAt("booked", { documents })], both({ payments: [payment] }), { w: EMAILED }), "w", BEFORE).title;
    expect(at(retainerOn())).toBe("Waiting on the signed contract and retainer");
    expect(at(PAID_RETAINER)).toBe("Send the booking welcome");
  }
  // The contract a PDF on the wedding: in for both, until the wedding leaves.
  const pdf = moneyView([weddingAt("booked", { documents: [CONTRACT] }), engagementAt("booked")], { payments: [retainerOn()] });
  for (const id of ["w", "e"]) expect(stepOn(pdf, id, BEFORE).title, id).toBe("Send the contract and retainer");
  expect(stepOn(moneyView([engagementAt("booked")], { payments: [retainerOn()] }), "e", BEFORE).title).toBe("Add the contract");
  // A session with its own contract beside the booking's keeps its own steps.
  const own = moneyView([weddingAt("contract-signed"), engagementAt("booked", { documents: [CONTRACT] })], both(), { w: WELCOMED });
  expect(stepOn(own, "e", BEFORE)).toMatchObject({
    title: "Add the Square contract and invoice",
    action: { href: `${page("e")}?tab=links` },
  });
  // The contract's address changed since the email went.
  const changed = (payment: BookingPayment) =>
    stepOn(
      moneyView([weddingAt("booked")], both({ contractAddedAt: noon("2026-06-20"), payments: [payment] }), { w: EMAILED }),
      "w",
      BEFORE,
    ).title;
  expect(changed(retainerOn())).toBe("Send the contract and retainer");
  expect(changed(PAID_RETAINER)).toBe("Send the booking welcome");
  // The contract alone moved up from a booked one-off: no second retainer.
  const moved = moneyView(
    [weddingAt("planning", { statusHistory: [{ status: "contract-signed" }] }), engagementAt("booked")],
    both({ payments: [] }),
    { w: WELCOMED },
  );
  expect(stepOn(moved, "e", BEFORE).title).toBe("Welcome them to this session");
  // A finished one-off's old contract isn't the booking's.
  const old = session("p", { serviceType: "portraiture", eventDate: "2025-06-01", status: "complete", documents: [CONTRACT] });
  expect(stepOn(moneyView([old, weddingAt("booked")], { payments: [retainerOn()] }), "w", BEFORE).title).toBe("Add the contract");
  // A booking that holds other terms alone changes no step.
  const terms: BookingMoney = { payments: [], plan: "total", packageName: "Silver", totalCents: 280_000 };
  const bare = [weddingAt("contract-signed", { documents: [CONTRACT] }), engagementAt("booked")];
  expect(stepOn(moneyView(bare, terms), "e", BEFORE)).toEqual(stepOn(viewOf(bare), "e", BEFORE));
});

test("next step: past Booked, the booking's paperwork comes first only until it's welcomed", () => {
  const wasBooked = { statusHistory: [{ status: "booked" }, { status: "planning" }] };
  const planning = (money: BookingMoney, sent: Sent = {}, over: Partial<BookingSession> = {}) =>
    stepOn(moneyView([weddingAt("booked"), engagementAt("planning", over)], money, sent), "e", BEFORE).title;
  expect(planning(both({ payments: [PAID_RETAINER] }), { w: EMAILED })).toBe("Send the booking welcome");
  expect(planning(both(), { w: EMAILED })).toBe("Waiting on the signed contract and retainer");
  // Then the session's own: nothing until its prep email.
  expect(planning(both({ payments: [PAID_RETAINER] }), { w: WELCOMED })).toBe("Shoot in 243 days");
  // The retainer alone counts only for a session that last stood at Booked.
  expect(planning({ payments: [PAID_RETAINER] })).toBe("Shoot in 243 days");
  expect(planning({ payments: [PAID_RETAINER] }, {}, wasBooked)).toBe("Add the contract");

  // At Scheduled, up to the shoot.
  const view = moneyView([weddingAt("booked"), engagementAt("scheduled")], both(), { w: EMAILED });
  expect(stepOn(view, "e", BEFORE).title).toBe("Waiting on the signed contract and retainer");
  expect(stepOn(view, "e", "2027-03-02").title).toBe("Send the thank-you");
});

test("next step: with nothing added anywhere on a booking, every step that asks for paperwork opens the booking", () => {
  const nothing: BookingMoney = { payments: [] };
  const held = { calls: { discovery: { heldAt: "2026-06-03T15:00:00Z" } } } as Partial<BookingSession>;
  const view = moneyView(
    [
      weddingAt("booked"),
      engagementAt("proposal-sent"),
      session("c", { serviceType: "newborn", status: "in-conversation" }),
      session("h", { serviceType: "portraiture", status: "responded", ...held }),
    ],
    nothing,
    { e: { proposal: "2026-06-04" } },
  );
  expect(stepOn(view, "w", BEFORE)).toEqual({
    title: "Add the contract and retainer",
    detail: "They cover all of Lane wedding, and one email sends them both.",
    action: openBooking("w"),
  });
  expect(stepOn(view, "e", BEFORE)).toEqual({
    title: "Waiting on Avery's answer",
    detail: "When they say yes, add the contract and retainer on the booking.",
    action: openBooking("e"),
  });
  expect(stepOn(view, "c", BEFORE)).toEqual({
    title: "Add the contract and retainer",
    detail: "They cover all of Lane wedding. Or send a quote first, with a package and price.",
    action: openBooking("c"),
  });
  expect(stepOn(view, "h", BEFORE)).toEqual({
    title: "Add the contract and retainer",
    detail: "They cover all of Lane wedding. Or send the recap first, with a package and price.",
    action: openBooking("h"),
  });
  // Quote sent with neither email gone reads the default step too.
  expect(stepOn(moneyView([engagementAt("proposal-sent")], nothing), "e", BEFORE).title).toBe("Add the contract and retainer");
  // With a proposal link, its email, as on a one-off.
  const quoted = moneyView([engagementAt("in-conversation", { documents: [{ type: "proposal", uploadedBy: "julian" }] })], nothing);
  expect(stepOn(quoted, "e", BEFORE)).toMatchObject({ title: "Send the proposal", action: { href: composeOn("e", "proposal") } });
});

test("next step: a booking of leads asks to send the contract once, then each waits or is set to Booked", () => {
  const quoted = { proposal: "2026-06-02" };
  // Nothing sent: every lead, whatever its status, has the paperwork's step.
  for (const status of LEADS) {
    const view = moneyView([weddingAt(status), engagementAt("proposal-sent")], both(), { e: quoted });
    for (const id of ["w", "e"]) expect(stepOn(view, id, BEFORE).title, `${status} ${id}`).toBe("Send the contract and retainer");
    expect(stepOn(moneyView([weddingAt(status)], both({ payments: [] })), "w", BEFORE).title, status).toBe("Add the retainer");
  }
  // Two at Booked, emailed from one: neither asks again.
  const booked = moneyView([weddingAt("booked"), engagementAt("booked")], both(), { w: EMAILED });
  for (const id of ["w", "e"]) expect(stepOn(booked, id, BEFORE).title, id).toBe("Waiting on the signed contract and retainer");
  // Emailed from one of the leads: one whose quote went waits, one with none
  // is only its status away.
  const view = moneyView([weddingAt("booked"), engagementAt("proposal-sent"), session("c", { serviceType: "newborn", status: "in-conversation" })], both(), {
    w: EMAILED,
    e: quoted,
  });
  expect(stepOn(view, "e", BEFORE)).toEqual({
    title: "Waiting on Avery's answer",
    detail: "When they say yes, set this session to Booked. Lane wedding's contract and retainer cover it.",
  });
  expect(stepOn(view, "c", BEFORE)).toEqual({
    title: "Set this session to Booked",
    detail:
      "When they say yes, Lane wedding's contract and retainer cover it. Or send a quote first, with a package and price.",
  });
  // The earlier steps of a lead stay its own.
  const others = moneyView([weddingAt("booked"), engagementAt("new-inquiry"), session("r", { serviceType: "newborn", status: "responded" })], both(), {
    w: EMAILED,
  });
  expect(stepOn(others, "e", BEFORE).title).toBe("Reply to the inquiry");
  expect(stepOn(others, "r", BEFORE).title).toBe("Invite them to a discovery call");
});

test("next step: a retainer alone on a booking of leads sends each one's contract to the booking", () => {
  const alone: BookingMoney = { payments: [retainerOn()] };
  const lead = (status: string, money = alone, sent: Sent = {}) =>
    stepOn(moneyView([engagementAt(status)], money, sent), "e", BEFORE);
  expect(lead("new-inquiry").title).toBe("Reply to the inquiry");
  expect(lead("responded").title).toBe("Invite them to a discovery call");
  expect(lead("in-conversation")).toEqual({
    title: "Add the contract",
    detail:
      "The retainer is on the booking. One email sends them both. Or send a quote first, with a package and price.",
    action: openBooking("e"),
  });
  // Paid: no quote is offered, since its email asks for a retainer.
  expect(lead("in-conversation", { payments: [PAID_RETAINER] })).toEqual({
    title: "Add the contract",
    detail: "The retainer is paid.",
    action: openBooking("e"),
  });
  expect(lead("proposal-sent", alone, { e: { proposal: "2026-06-04" } })).toEqual({
    title: "Waiting on Avery's answer",
    detail: "When they say yes, add the contract on the booking.",
    action: openBooking("e"),
  });
});

test("next step: a lead in conversation while its booking is under way", () => {
  const lead = (money: BookingMoney, over: Partial<BookingSession> = {}, weddingOver: Partial<BookingSession> = {}) =>
    stepOn(moneyView([weddingAt("booked", weddingOver), engagementAt("in-conversation", over)], money, { w: EMAILED }), "e", BEFORE);
  const held = { calls: { discovery: { heldAt: "2026-06-03T15:00:00Z" } } } as Partial<BookingSession>;
  expect(lead(both(), held)).toEqual({
    title: "Set this session to Booked",
    detail:
      "When they say yes, Lane wedding's contract and retainer cover it. Or send the recap first, with a package and price.",
  });
  expect(lead(both({ payments: [PAID_RETAINER] }))).toEqual({
    title: "Set this session to Booked",
    detail: "When they say yes, Lane wedding's contract and retainer cover it.",
  });
  // Payments to come and no retainer: the quote's email has none to name.
  expect(lead(both({ payments: [paymentOn()] })).detail).toBe("When they say yes, Lane wedding's contract and retainer cover it.");
  expect(lead(both({ payments: [] })).detail).toMatch(/Or send a quote first, with a package and price\.$/);
  expect(lead(both(), { documents: [{ type: "proposal", uploadedBy: "julian" }] }).title).toBe("Send the proposal");
  // The paperwork still on the wedding, and none on the booking: its own.
  expect(lead({ payments: [] }, {}, { documents: [CONTRACT] })).toEqual({
    title: "Add the contract and invoice",
    detail: "Or send a quote first, with a package and price.",
    action: { label: "Add a link", href: `${page("e")}?tab=links` },
  });
});

test("next step: a lead another session's package includes only needs its status set once the booking is under way", () => {
  const included = { includedIn: "Premium" };
  const only = {
    title: "Set this session to Booked",
    detail: "It's included in Premium, and Lane wedding's contract and retainer cover it.",
  };
  for (const status of LEADS) {
    const at = (over: Partial<BookingSession> = {}) =>
      moneyView([weddingAt("contract-signed"), engagementAt(status, { ...included, ...over })], both({ payments: [PAID_RETAINER] }), {
        w: WELCOMED,
        e: { proposal: "2026-06-02" },
      });
    expect(stepOn(at(), "e", BEFORE), status).toEqual(only);
    // Before a hold that ran out and a follow-up that's due.
    expect(stepOn(at({ holdUntil: "2026-06-20", followUpAt: "2026-06-20" } as Partial<BookingSession>), "e", BEFORE), status).toEqual(only);
    // After an unanswered message.
    expect(stepOn(at({ lastInAt: noon("2026-06-30") } as Partial<BookingSession>), "e", BEFORE).title, status).toBe("Answer Avery");
  }
  // Nothing under way yet: it asks to send the contract, as any lead does.
  expect(stepOn(moneyView([engagementAt("in-conversation", included)], both()), "e", BEFORE).title).toBe(
    "Send the contract and retainer",
  );
});

test("next step: the review session waits on the booking's payments, and no other session does", () => {
  const paper = both({ payments: [PAID_RETAINER, paymentOn()] });
  const step = (money: BookingMoney, id = "w", today = AFTER, over: Partial<BookingSession> = {}) =>
    stepOn(
      moneyView([engagementAt("delivered", { documents: [GALLERY] }), weddingAt("delivered", { documents: [GALLERY], ...over })], money, {
        e: GALLERY_SENT,
        w: { ...GALLERY_SENT, ...WELCOMED },
      }),
      id,
      today,
    );
  expect(step(paper)).toEqual({
    title: "Waiting on the booking's payments",
    detail: "Second payment is due September 1, 2027.",
    action: remindOn("w", "p2"),
  });
  expect(step(paper, "w", "2027-09-02")).toEqual({
    title: "A booking payment is overdue",
    detail: "Second payment was due September 1, 2027.",
    action: remindOn("w", "p2"),
  });
  const { url: _url, ...unlinked } = paymentOn();
  void _url;
  const { dueAt: _due, ...undated } = paymentOn();
  void _due;
  expect(step(both({ payments: [PAID_RETAINER, unlinked] }))).toEqual({
    title: "Waiting on the booking's payments",
    detail: "Second payment is due September 1, 2027. It has no link yet.",
    action: openBooking("w"),
  });
  expect(step(both({ payments: [PAID_RETAINER, undated] }))).toEqual({
    title: "Waiting on the booking's payments",
    detail: "Second payment isn't paid yet. Give it a due day to send a reminder.",
    action: openBooking("w"),
  });
  // The engagement isn't held back, and paid, the review is asked for.
  expect(step(paper, "e")).toEqual({ title: `The review comes after ${WEDDING_NAME}`, detail: "Set this one to Complete." });
  expect(step(both({ payments: [PAID_RETAINER, paymentOn({ paidAt: "2027-07-30" })] })).title).toBe("Ask for a review");
  // The same with the contract and retainer on the session itself; its own
  // invoice comes first, and its reminder names it.
  const invoice = (over = {}) => ({ id: "own1", type: "invoice", uploadedBy: "julian", ...over });
  const alone: BookingMoney = { payments: [paymentOn()] };
  expect(step(alone, "w", AFTER, { documents: [GALLERY, CONTRACT, invoice({ paidAt: "2026-06-10" })] }).title).toBe(
    "Waiting on the booking's payments",
  );
  expect(step(alone, "w", AFTER, { documents: [GALLERY, CONTRACT, invoice({ dueAt: "2027-07-15" })] })).toEqual({
    title: "The final invoice is overdue",
    detail: "It was due July 15, 2027.",
    action: remindOn("w", "own1"),
  });
  // While the wedding is still being planned the engagement waits on it, and
  // the booking's payments aren't its concern.
  const early = moneyView([engagementAt("delivered", { documents: [GALLERY] }), weddingAt("planning")], paper, {
    e: GALLERY_SENT,
    w: WELCOMED,
  });
  expect(stepOn(early, "e", AFTER).title).toBe(`The review comes after ${WEDDING_NAME}`);
});

test("the checklist reads the booking's contract, retainer and payments, and a booking without them reads as before", () => {
  const checks = (view: BookingView, id: string, today = BEFORE) => {
    const s = view.sessions.find((x) => x.id === id)!;
    return paperworkChecks(s, { status: s.status, today, booking: bookingStepContext(s, view) });
  };
  let view = moneyView([weddingAt("booked"), engagementAt("booked")], both());
  expect(checks(view, "e").contract).toEqual({ label: "Contract added", done: true, detail: "On Lane wedding" });
  expect(checks(view, "e").retainer).toEqual({ label: "Retainer paid", done: false, detail: "Due July 5, 2026, on Lane wedding" });
  view = moneyView([weddingAt("booked")], { payments: [PAID_RETAINER] });
  expect(checks(view, "w").contract).toEqual({ label: "Contract added", done: false });
  expect(checks(view, "w").retainer).toEqual({ label: "Retainer paid", done: true, detail: "Paid June 10, 2026, on Lane wedding" });
  view = moneyView([weddingAt("booked")], both({ payments: [] }));
  expect(checks(view, "w").retainer).toEqual({ label: "Retainer paid", done: false, detail: "No retainer yet" });

  // After the shoot: the session the review waits on names the booking
  // payment still open, at Editing and at Delivered, beside its own paid one.
  const invoice = (over = {}) => ({ type: "invoice", uploadedBy: "julian", ...over });
  const paid = { documents: [GALLERY, invoice({ paidAt: "2027-07-01" })] };
  const label = "Invoices paid";
  for (const status of ["editing", "delivered"]) {
    view = moneyView([engagementAt("delivered", paid), weddingAt(status, paid)], both({ payments: [PAID_RETAINER, paymentOn()] }), {
      w: WELCOMED,
    });
    expect(checks(view, "w", AFTER).invoices, status).toEqual({
      label,
      done: false,
      detail: "Second payment on Lane wedding. Due September 1, 2027",
    });
    expect(checks(view, "e", AFTER).invoices, status).toEqual({ label, done: true, detail: "Paid" });
  }
  // Its own unpaid one comes first.
  view = moneyView([weddingAt("editing", { documents: [invoice({ dueAt: "2027-08-15" })] })], both({ payments: [PAID_RETAINER, paymentOn()] }));
  expect(checks(view, "w", AFTER).invoices).toEqual({ label, done: false, detail: "Due August 15, 2027" });
  // An invoice per session: one delivered with none, and one the package
  // includes; on one total, the booking covers it.
  const perSession = both({ payments: [PAID_RETAINER], plan: "per-session" });
  view = moneyView([engagementAt("delivered"), weddingAt("editing")], perSession, { w: WELCOMED });
  expect(checks(view, "e", AFTER).invoices).toEqual({ label, done: false, detail: "No invoice yet" });
  view = moneyView([engagementAt("delivered", { includedIn: "Premium" }), weddingAt("editing")], perSession, { w: WELCOMED });
  expect(checks(view, "e", AFTER).invoices).toEqual({ label, done: true, detail: "Covered by Lane wedding" });
  view = moneyView([engagementAt("delivered"), weddingAt("editing")], both({ payments: [PAID_RETAINER], plan: "total" }), { w: WELCOMED });
  expect(checks(view, "e", AFTER).invoices).toEqual({ label, done: true, detail: "Covered by Lane wedding" });

  // No contract, payment or plan on the booking: coverage, as ever, and a
  // one-off its own.
  view = viewOf([weddingAt("contract-signed", { documents: [CONTRACT] }), engagementAt("contract-signed")]);
  const cover = { done: true, detail: "Covered by Lane wedding" };
  expect(checks(view, "e")).toEqual({
    contract: { label: "Contract added", ...cover },
    retainer: { label: "Retainer paid", ...cover },
    invoices: { label, ...cover },
  });
  const one = (documents: BookingSession["documents"]) => paperworkChecks({ documents }, { status: "planning", today: BEFORE });
  expect(one([])).toEqual({
    contract: { label: "Contract added", done: false },
    retainer: { label: "Retainer paid", done: false, detail: "No invoice yet" },
    invoices: { label, done: false, detail: "No invoice yet" },
  });
  expect(one([CONTRACT, invoice({ paidAt: "2026-06-10" })])).toMatchObject({
    contract: { done: true },
    retainer: { done: true },
    invoices: { done: true, detail: "Paid" },
  });
});

test("the client's step in a section points to the booking's contract and payments at the top", () => {
  const TOP = {
    title: "Reserving your date",
    detail: "Your contract and retainer are at the top of this page.",
    action: { label: "Go to contract and payments", href: "#payments" },
  };
  const IN = { title: "Your retainer is in", detail: "It covers this session too. I'll confirm it by email." };
  const on = (view: BookingView, id: string, over: Partial<ClientStepProject> = {}) => {
    const s = view.sessions.find((x) => x.id === id)!;
    return clientNextStep({ ...s, ...over } as ClientStepProject, { today: BEFORE, paper: bookingPaper(s, view) });
  };
  const sessions = [weddingAt("booked"), engagementAt("booked")];
  expect(on(moneyView(sessions, both()), "e")).toEqual(TOP);
  expect(on(moneyView(sessions, both({ payments: [PAID_RETAINER] })), "e")).toEqual(IN);
  // The retainer paid with no contract in yet still points up.
  expect(on(moneyView(sessions, { payments: [PAID_RETAINER] }), "e")).toEqual(TOP);
  // No retainer: in once the booking is confirmed.
  expect(on(moneyView(sessions, both({ payments: [] })), "e")).toEqual(TOP);
  expect(on(moneyView(sessions, both({ payments: [] }), { w: WELCOMED }), "e")).toEqual(IN);
  // Set to Booked after the welcome: nothing is asked.
  const after = moneyView([weddingAt("contract-signed"), engagementAt("booked")], both({ payments: [PAID_RETAINER] }), { w: WELCOMED });
  expect(on(after, "e")).toEqual(IN);
  // Moved to Planning before the booking was done, and once it is.
  const planning = moneyView([weddingAt("booked"), engagementAt("planning")], both());
  expect(on(planning, "e", { reserving: true })).toEqual(TOP);
  expect(on(planning, "e")?.title).toBe("Your timeline is on its way");

  // A lead isn't promised a contract that's in, and is while it isn't.
  const promise = "When you're ready to book, I'll send your contract and the invoice for the retainer.";
  const lead = (money: BookingMoney) => on(moneyView([engagementAt("in-conversation")], money), "e");
  expect(lead(both())).toEqual({ title: "We're working out the details" });
  expect(lead({ payments: [retainerOn()] })).toEqual({ title: "We're working out the details", detail: promise });
  expect(lead({ payments: [] })).toEqual({ title: "We're working out the details", detail: promise });

  // Before they've talked, a contract that's in stands in for the call, until
  // the booking has started without this session.
  const call = { discoveryCallUrl: "https://cal.example.com/call" };
  const early = (status: string, money: BookingMoney, sent: Sent = {}) => {
    const view = moneyView([weddingAt("in-conversation"), engagementAt(status)], money, sent);
    const s = view.sessions.find((x) => x.id === "e")!;
    return clientNextStep(s as ClientStepProject, { today: BEFORE, paper: bookingPaper(s, view), ...call })?.title;
  };
  for (const status of ["new-inquiry", "responded"]) {
    expect(early(status, both()), status).toBe("We're working out the details");
    expect(early(status, both(), { w: EMAILED }), status).toBe("Book a discovery call");
    expect(early(status, { payments: [retainerOn()] }), status).toBe("Book a discovery call");
  }
});

test("the client's step for the booking's contract and payments: the reservation, then the first payment that can be paid now", () => {
  const LINE = "Pay by Zelle.";
  const panel = (view: BookingView, today = BEFORE) => {
    const live = view.sessions.filter((s) => sessionLive(s.status));
    const paper = live.map((s) => bookingPaper(s, view)).find(Boolean);
    const sharing = live.filter((s) => paper?.sharing.includes(s.id));
    return clientPaymentsStep(
      {
        statuses: view.sessions.map((s) => s.status),
        paper,
        sharing,
        contractHref: paper?.contract ? "https://sq.example/c" : undefined,
        underway: sharing.filter((s) => sessionUnderway(s.status)).length,
        payments: view.booking.money?.payments ?? [],
      },
      { today, paymentLine: LINE },
    );
  };
  const sign = { label: "Sign the contract", href: "https://sq.example/c", external: true };
  // Closed, or every one a lead with no contract in: none.
  expect(panel(moneyView([weddingAt("declined"), engagementAt("archived")], both()))).toBeUndefined();
  for (const status of LEADS) {
    expect(panel(moneyView([weddingAt(status)], { payments: [retainerOn()] })), status).toBeUndefined();
  }
  // The reservation, in the one-off's words.
  expect(panel(moneyView([weddingAt("in-conversation")], both()))).toEqual({
    title: "Sign your contract and pay the retainer",
    detail: `The retainer is due July 5, 2026. ${LINE} Your date is reserved once both are in.`,
    action: sign,
    secondary: { label: "Pay the retainer", href: "https://sq.example/r", external: true, pays: "with-contract" },
  });
  expect(panel(moneyView([weddingAt("booked"), engagementAt("booked")], both()))?.detail).toMatch(
    /Your dates are reserved once both are in\.$/,
  );
  // A retainer with no link is still on its way.
  expect(panel(moneyView([weddingAt("booked")], both({ payments: [retainerOn({ url: undefined })] })))).toEqual({
    title: "Sign your contract",
    detail: "The invoice for the retainer is on its way.",
    action: sign,
  });
  expect(panel(moneyView([weddingAt("booked")], both({ payments: [PAID_RETAINER] })))).toMatchObject({
    title: "Your retainer is in",
    detail: "Thank you. Your booking confirmation is on its way.",
  });
  expect(panel(moneyView([weddingAt("booked")], { payments: [retainerOn()] }))).toMatchObject({
    title: "Your contract is on its way",
    secondary: { label: "Pay the retainer", pays: "now" },
  });

  // Confirmed: the first payment that can be paid.
  const later = (payments: BookingPayment[], today = "2027-08-10") =>
    panel(moneyView([weddingAt("planning")], both({ payments: [PAID_RETAINER, ...payments] }), { w: WELCOMED }), today);
  const pay = { label: "Pay the invoice", href: "https://sq.example/p2", external: true, pays: "now" };
  expect(later([paymentOn()])).toEqual({
    title: "Your next payment",
    detail: `Second payment, $980, is due September 1, 2027. ${LINE}`,
    action: pay,
  });
  expect(later([paymentOn()], "2027-09-01")?.detail).toBe(`Second payment, $980, is due today. ${LINE}`);
  expect(later([paymentOn()], "2027-09-02")).toEqual({
    title: "A payment is overdue",
    detail: `Second payment, $980, was due September 1, 2027. ${LINE}`,
    action: pay,
  });
  // 30 days ahead, and not a day before.
  expect(later([paymentOn()], "2027-08-02")?.title).toBe("Your next payment");
  expect(later([paymentOn()], "2027-08-01")).toBeUndefined();
  // No amount is left out; one with no link is never the step.
  expect(later([paymentOn({ amountCents: undefined })])?.detail).toBe(`Second payment is due September 1, 2027. ${LINE}`);
  expect(later([paymentOn({ url: undefined })], "2027-09-02")).toBeUndefined();
  const extra = paymentOn({ id: "x", label: "Extra hour", amountCents: 40_000, dueAt: undefined, url: "https://sq.example/x" });
  expect(later([paymentOn({ dueAt: "2028-01-01" }), extra])).toEqual({
    title: "Your next payment",
    detail: `Extra hour, $400, is ready to pay. ${LINE}`,
    action: { ...pay, href: "https://sq.example/x" },
  });
  expect(later([])).toBeUndefined();

  // Never confirmed (set by hand with no welcome, or the contract's link
  // changed after it): the reservation is asked for up to the shoot, and past
  // it only what's left to pay.
  const signed = { statusHistory: [{ status: "contract-signed" }] };
  const replaced = both({ contractAddedAt: noon("2026-08-01"), payments: [PAID_RETAINER, paymentOn()] });
  const OVERDUE = { title: "A payment is overdue", action: pay };
  const ON_ITS_WAY = { title: "Your retainer is in", detail: "Thank you. Your booking confirmation is on its way." };
  for (const status of ["delivered", "complete"]) {
    const by = (money: BookingMoney, sent: Sent = {}) =>
      panel(moneyView([engagementAt("complete", signed), weddingAt(status, signed)], money, sent), "2027-09-02");
    expect(by(both({ payments: [PAID_RETAINER, paymentOn()] })), status).toMatchObject(OVERDUE);
    expect(by(replaced, { w: WELCOMED }), status).toMatchObject(OVERDUE);
    expect(by(both({ payments: [PAID_RETAINER] })), status).toBeUndefined();
    expect(by(both({ payments: [] })), status).toBeUndefined();
    // An unpaid retainer is an invoice to pay by then, not a date to reserve.
    expect(by(both()), status).toMatchObject({ title: "A payment is overdue", action: { href: "https://sq.example/r" } });
  }
  const unconfirmed = (status: string, today: string) =>
    panel(moneyView([weddingAt(status)], both({ payments: [PAID_RETAINER, paymentOn({ dueAt: "2027-02-01" })] })), today);
  expect(unconfirmed("planning", "2027-02-02")).toMatchObject(ON_ITS_WAY);
  expect(unconfirmed("scheduled", WEDDING.eventDate)).toMatchObject(ON_ITS_WAY);
  expect(unconfirmed("scheduled", shiftDay(WEDDING.eventDate, { days: 1 }))?.title).toBe("A payment is overdue");
  expect(unconfirmed("editing", "2027-09-02")?.title).toBe("A payment is overdue");

  // Set by hand to Planning, or Scheduled, and never at Booked: a contract or
  // a paid retainer alone is no booking left open, as on the owner's step, so
  // the page promises neither the other piece nor a confirmation. One that did
  // stand at Booked is still asked for both.
  const stood = { statusHistory: [{ status: "booked" }] };
  const lone = [both({ payments: [paymentOn()] }), { payments: [PAID_RETAINER, paymentOn()] }];
  const onItsWay = [/invoice for the retainer is on its way/, /contract is on its way/];
  for (const status of ["planning", "scheduled"]) {
    lone.forEach((money, i) => {
      const at = (over = {}, today = "2027-02-01") =>
        panel(moneyView([weddingAt(status, over)], { ...money, payments: money.payments.map((p) => (p.paidAt ? p : { ...p, dueAt: "2027-01-05" })) }), today);
      expect(at(), `${status} ${i}`).toMatchObject(OVERDUE);
      const open = at(stood);
      expect(`${open?.title}. ${open?.detail}`, `${status} ${i}, once at Booked`).toMatch(onItsWay[i]);
    });
  }

  // A new lead beside a session past its shoot, never confirmed: what's owed,
  // as without the lead.
  for (const payments of [[retainerOn({ url: undefined }), paymentOn()], [paymentOn()]]) {
    const past = [weddingAt("editing", stood), weddingAt("scheduled", stood)];
    for (const wedding of past) {
      const beside = (lead: BookingSession[]) => panel(moneyView([wedding, ...lead], both({ payments })), "2027-09-02");
      expect(beside([]), wedding.status).toMatchObject(OVERDUE);
      expect(beside([engagementAt("responded")]), `${wedding.status} beside a lead`).toMatchObject(OVERDUE);
    }
  }

  // Every session still a lead once the contract email has gone: both are
  // still asked for, at the top and on the owner's step.
  const leads = moneyView([weddingAt("in-conversation"), engagementAt("proposal-sent")], both(), { w: EMAILED });
  expect(panel(leads)?.title).toBe("Sign your contract and pay the retainer");
  expect(stepOn(leads, "w", BEFORE).title).toBe("Set this session to Booked");

  // A finished one-off brought in, with its own contract or none on file: a
  // lead beside it isn't asked for a retainer before its contract, and is
  // asked for both once that's in.
  for (const documents of [[CONTRACT], []]) {
    for (const old of ["delivered", "complete"]) {
      const beside = (status: string, money: BookingMoney, today = BEFORE) =>
        panel(moneyView([engagementAt(old, { documents }), weddingAt(status)], money), today);
      const which = `${old}, ${documents.length} contracts`;
      for (const status of LEADS) {
        expect(beside(status, { payments: [retainerOn()] }), `${which}, ${status}`).toBeUndefined();
        expect(beside(status, both())?.title, `${which}, ${status}`).toBe("Sign your contract and pay the retainer");
      }
      // Its other payments are still asked for.
      expect(beside("in-conversation", { payments: [retainerOn(), paymentOn()] }, "2027-09-02"), which).toMatchObject(OVERDUE);
      expect(beside("booked", { payments: [retainerOn()] })?.title, which).toBe("Your contract is on its way");
    }
  }
  // A lead added once a booking set by hand was delivered: what's owed first.
  expect(
    panel(
      moneyView([weddingAt("delivered", signed), engagementAt("responded")], both({ payments: [PAID_RETAINER, paymentOn()] })),
      "2027-09-02",
    ),
  ).toMatchObject(OVERDUE);
});

test("next step: a finished one-off reads its own papers, and a booking's lead beside it doesn't count its contract or old emails", () => {
  const old = session("p", { serviceType: "portraiture", eventDate: "2025-06-01", status: "complete", documents: [CONTRACT] });
  // Its emails went out years before the booking was made.
  const years = { p: { "contract-deposit": "2023-05-01", "booking-welcome": "2023-05-02" } };
  const view = (status: string, money: BookingMoney) => moneyView([old, weddingAt(status)], money, years);
  const alone: BookingMoney = { payments: [retainerOn()] };
  expect(bookingPaper(view("booked", alone).sessions.find((s) => s.id === "p")!, view("booked", alone))).toBeUndefined();

  // A retainer alone: the lead keeps its own steps, but for the default one.
  expect(stepOn(view("responded", alone), "w", BEFORE).title).toBe("Invite them to a discovery call");
  expect(stepOn(view("in-conversation", alone), "w", BEFORE)).toEqual({
    title: "Add the contract",
    detail: "The retainer is on the booking. One email sends them both. Or send a quote first, with a package and price.",
    action: openBooking("w"),
  });
  expect(stepOn(view("booked", alone), "w", BEFORE)).toEqual({
    title: "Add the contract",
    detail: "The retainer is on the booking. One email sends them both.",
    action: openBooking("w"),
  });
  // A new contract on the booking too: it's sent, lead or Booked.
  for (const status of ["in-conversation", "booked"]) {
    expect(stepOn(view(status, both()), "w", BEFORE).title, status).toBe("Send the contract and retainer");
  }
});

test("next step: a contract and retainer moved up from a booked one-off ask for nothing again", () => {
  const uploaded = noon("2026-03-01");
  const money = both({ contractAddedAt: uploaded, payments: [retainerOn({ addedAt: uploaded, paidAt: "2026-03-10" })] });
  const wedding = weddingAt("planning", { statusHistory: [{ status: "contract-signed" }] });
  // The emails went before the booking was made, after the papers were added.
  const sent = { w: { "contract-deposit": "2026-03-02", "booking-welcome": "2026-03-11" } };
  const view = moneyView([wedding, engagementAt("booked")], money, sent);
  expect(stepOn(view, "e", BEFORE)).toEqual({
    title: "Welcome them to this session",
    action: { label: "Write the email", href: composeOn("e", "next-session") },
    once: "next-session",
  });
  expect(stepOn(view, "w", BEFORE).title).not.toMatch(/contract|retainer|welcome/i);
});

test("a review request on a booking plans the booking's anniversary and says which other session's it clears", () => {
  const template = EMAIL_TEMPLATES.find((t) => t.id === "review-request")!;
  const today = "2026-12-21";
  const plan = planSendEffects(template, { status: "delivered", eventDate: "2027-03-01" }, {
    today,
    booking: { anniversaryFrom: "2027-06-12", others: [ENGAGEMENT_NAME] },
  });
  expect(plan.followUp).toEqual({ at: "2028-05-12", note: "Anniversary email" });
  expect(planEffectsLine(plan)).toContain(`It clears the anniversary email on ${ENGAGEMENT_NAME}.`);
  // With no dated live session nothing is planned, and nothing said of clearing.
  const undated = planSendEffects(template, { status: "delivered", eventDate: "2027-03-01" }, {
    today,
    booking: { others: [ENGAGEMENT_NAME] },
  });
  expect(undated.followUp).toBeUndefined();
  expect(planEffectsLine(undated)).not.toContain("anniversary");
  // Nobody else holding one: nothing to clear.
  expect(
    planEffectsLine(planSendEffects(template, { status: "delivered" }, { today, booking: { anniversaryFrom: "2027-06-12", others: [] } })),
  ).not.toContain("It clears");
  // A one-off plans from its own date, as before.
  expect(planSendEffects(template, { status: "delivered", eventDate: "2027-03-01" }, { today }).followUp?.at).toBe("2028-02-01");

  // The booking's part, within the same booking: an undated review session
  // plans from the earlier dated one; a session with other people on it is
  // never named, a lost one's date never read.
  const view = viewOf([
    session("e", { ...ENGAGEMENT, status: "complete", followUpNote: "Anniversary email" }),
    session("w", { serviceType: "weddings", status: "delivered" }),
    session("x", { serviceType: "newborn", eventDate: "2027-09-01", status: "lost" }),
    session("y", { serviceType: "maternity", partnerEmail: "someone@example.com", followUpNote: "Anniversary email" }),
  ]);
  const w = view.sessions.find((s) => s.id === "w")!;
  expect(sendEffectsBooking(w, view)).toEqual({ anniversaryFrom: "2027-03-01", others: [ENGAGEMENT_NAME] });
  expect(anniversaryClearedLine([ENGAGEMENT_NAME, "Wedding"])).toBe(`Anniversary email cleared on ${ENGAGEMENT_NAME} and Wedding.`);
  expect(anniversaryClearedLine([])).toBe("");
});

test("an added session, at any start but New inquiry, never reads as a new inquiry", () => {
  const TODAY = "2026-07-01";
  const terms = () => ({ questionnaire: false });
  for (const status of ["responded", "in-conversation", "proposal-sent", "booked", "contract-signed", "planning"]) {
    const p = { id: "added", name: "Wedding", clientName: "Avery Lane", status, createdAt: noon(TODAY) };
    expect(todayRows([p], TODAY, terms).map((r) => r.rule), status).not.toContain("inquiry");
    const step = ownerNextStep(p, { today: TODAY, sent: new Map(), questionnaire: false });
    expect(step.action?.label ?? "", status).not.toBe("Draft a reply");
  }
  // A new inquiry still is one.
  const lead = { id: "lead", name: "Wedding", clientName: "Avery Lane", status: "new-inquiry", createdAt: noon(TODAY) };
  expect(todayRows([lead], TODAY, terms).map((r) => r.rule)).toContain("inquiry");
  // The tracker of a session added at Contract signed: the call and proposal
  // were never had, so it's the third of eight.
  expect(stageLine({ status: "contract-signed", statusHistory: [{ status: "contract-signed" }] })).toBe("Step 3 of 8: Booked");
});

// ── On the test store ──

const ROUTE = "/api/admin/booking";
const details = (id: string) => `/admin/projects/${id}?tab=details`;
const overview = (id: string) => `/admin/projects/${id}`;
// A label no other test or run uses.
let labelSeq = 0;
const stamp = (tag: string) => `E2E ${tag} ${Date.now()}-${++labelSeq}`;
const inDays = (days: number) => shiftDay(studioToday(), { days });
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const post = (request: APIRequestContext, data: Record<string, unknown>) => request.post(ROUTE, { data });

// The ids of a booking's sessions as the store holds them, sorted.
async function membersOf(bookingId: string): Promise<string[]> {
  const { data, error } = await testStore()!.from("client_records").select("id").eq("bundle_id", bookingId);
  if (error) throw new Error(`Reading the booking's sessions failed: ${error.message}`);
  return ((data ?? []) as { id: string }[]).map((r) => r.id).sort();
}

// How many bookings carry this name.
async function bookingsNamed(label: string): Promise<number> {
  const { data, error } = await testStore()!.from("bookings").select("id").eq("label", label);
  if (error) throw new Error(`Reading the bookings failed: ${error.message}`);
  return (data ?? []).length;
}

type Group = { bundle_id: string | null; bundle_label: string | null; included_in: string | null };
const groupOf = async (id: string) => (await readProject(id, "bundle_id, bundle_label, included_in")) as Group;

// The activity log's notes on a project, oldest first.
async function notesOf(id: string): Promise<string[]> {
  const { status_history } = (await readProject(id, "status_history")) as { status_history: { note?: string }[] | null };
  return (status_history ?? []).map((h) => h.note ?? "");
}

// What a session's people and dates read as, for checking nothing changed.
const peopleOf = (id: string) => readProject(id, "email, partner_email, cc_emails, client_name, bundle_id, updated_at");

const doc = (id: string, type: string, more: Record<string, string> = {}) => ({
  id,
  type,
  label: type,
  url: `https://links.example.com/${id}`,
  uploadedBy: "julian",
  ...more,
});

// A wedding and an engagement of one client (and the partner, when given),
// the engagement dated first unless `dated` is false, with their names in a
// booking.
async function weddingAndEngagement(
  request: APIRequestContext,
  tag: string,
  { partner, dated = true }: { partner?: string; dated?: boolean } = {},
) {
  const weddingDate = dated ? inDays(200) : undefined;
  const engagementDate = dated ? inDays(100) : undefined;
  const wedding = await newProject(request, `Booking ${tag} wedding`, {
    ...(weddingDate ? { eventDate: weddingDate } : {}),
    ...(partner ? { partner: { email: partner, name: "Sam Lane" } } : {}),
  });
  const engagement = await newProject(request, `Booking ${tag} engagement`, {
    email: wedding.email,
    serviceType: "engagements-couples",
    ...(engagementDate ? { eventDate: engagementDate } : {}),
    ...(partner ? { partner: { email: partner } } : {}),
  });
  return {
    wedding,
    engagement,
    weddingDate,
    engagementDate,
    weddingName: sessionName({ serviceType: "weddings", eventDate: weddingDate }),
    engagementName: sessionName({ serviceType: "engagements-couples", eventDate: engagementDate }),
  };
}

// Answers the next confirm, and gives its question.
function answerConfirm(page: Page, accept = true): Promise<string> {
  return new Promise((resolve) => {
    page.once("dialog", (dialog) => {
      resolve(dialog.message());
      void (accept ? dialog.accept() : dialog.dismiss());
    });
  });
}

const nextStep = (page: Page) => page.getByRole("region", { name: "Next step" });
const panelOf = (page: Page) => page.locator("#booking");
const checklistItem = (page: Page, label: string) => page.getByRole("listitem").filter({ hasText: label });

// Sends through Compose's route, as the panel posts a send from a template.
const compose = (request: APIRequestContext, projectId: string, templateId: string, subject = "A note from Julian") =>
  request.post("/api/admin/send-email", {
    data: { projectId, templateId, subject, body: "Hi,\n\nA note.\n\nJulian" },
  });

// How many emails the fake Resend has been asked to send.
const sends = async (fakes: Pick<Fakes, "calls">) =>
  (await fakes.calls("resend")).filter((c) => c.method === "POST" && c.path === "/emails").length;

test.describe("the booking functions and the backfill on the store", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("the pair reads the same in SQL as in the code", async () => {
    for (const [email, partner] of [
      [" Avery@Example.com ", "SAM@example.com"],
      ["avery@example.com", " AVERY@example.com"],
      ["avery@example.com", ""],
      ["", ""],
    ] as const) {
      const pair = await callBookingFunction("booking_pair", { p_email: email, p_partner: partner });
      expect(pair, `${email} / ${partner}`).toEqual(bookingPair(email, partner));
    }
  });

  test("backfill: a group of two rows of one client becomes a booking with its id, label and earliest date, and its rows keep their group and updated_at", async ({
    adminRequest,
  }) => {
    const first = await newProject(adminRequest, "Backfill one client wedding");
    const second = await newProject(adminRequest, "Backfill one client engagement", {
      email: first.email,
      serviceType: "engagements-couples",
    });
    const label = stamp("backfill one client");
    const group = await seedBundle([first, second], undefined, label);
    const before = await Promise.all([first, second].map((p) => readProject(p.id, "created_at, updated_at")));

    expect(await runBackfill([group])).toEqual({ made: 1, cleared: 0, leftMixed: 0 });
    const booking = await readBooking(group);
    expect(booking).toMatchObject({ id: group, label, notes: "" });
    const earliest = Math.min(...before.map((r) => Date.parse(String(r.created_at))));
    expect(Date.parse(booking!.created_at)).toBe(earliest);
    for (const [i, p] of [first, second].entries()) {
      expect(await groupOf(p.id)).toMatchObject({ bundle_id: group, bundle_label: label });
      expect((await readProject(p.id, "updated_at")).updated_at).toBe(before[i].updated_at);
    }
  });

  test("backfill: two rows of one client with a partner on one only are left as they are, counted as mixed", async ({
    adminRequest,
  }) => {
    const first = await newProject(adminRequest, "Backfill partner on one");
    const second = await newProject(adminRequest, "Backfill partner on one engagement", {
      email: first.email,
      serviceType: "engagements-couples",
      partner: { email: stampedAddress("backfill partner") },
    });
    const label = stamp("backfill mixed");
    const group = await seedBundle([first, second], undefined, label);
    expect(await runBackfill([group])).toEqual({ made: 0, cleared: 0, leftMixed: 1 });
    expect(await readBooking(group)).toBeNull();
    for (const p of [first, second]) expect(await groupOf(p.id)).toMatchObject({ bundle_id: group, bundle_label: label });
  });

  test("backfill: addresses that differ in case and spaces are one pair, and a partner equal to the client is none; each is stored normalised without touching updated_at", async ({
    adminRequest,
  }) => {
    const a = await newProject(adminRequest, "Backfill case A");
    const b = await newProject(adminRequest, "Backfill case B", { email: a.email, serviceType: "engagements-couples" });
    await patchProject(a.id, { email: `  ${a.email.toUpperCase()}` });
    const c = await newProject(adminRequest, "Backfill self C");
    const d = await newProject(adminRequest, "Backfill self D", { email: c.email, serviceType: "engagements-couples" });
    await patchProject(c.id, { partner_email: c.email.toUpperCase() });
    const cased = await seedBundle([a, b], undefined, stamp("backfill case"));
    const self = await seedBundle([c, d], undefined, stamp("backfill self"));
    const before = await Promise.all([a, b, c, d].map((p) => readProject(p.id, "updated_at")));

    expect(await runBackfill([cased, self])).toEqual({ made: 2, cleared: 0, leftMixed: 0 });
    expect(await readBooking(cased)).not.toBeNull();
    expect(await readBooking(self)).not.toBeNull();
    expect(await readProject(a.id, "email, partner_email")).toEqual({ email: a.email, partner_email: null });
    expect(await readProject(c.id, "email, partner_email")).toEqual({ email: c.email, partner_email: null });
    for (const [i, p] of [a, b, c, d].entries()) {
      expect((await readProject(p.id, "updated_at")).updated_at, p.name).toBe(before[i].updated_at);
    }
  });

  test("on a booking whose partner was the client's own address: setting the partner from either session sets it on every session, and taking it off clears every session", async ({
    adminRequest,
  }) => {
    const c = await newProject(adminRequest, "Self partner C");
    const d = await newProject(adminRequest, "Self partner D", { email: c.email, serviceType: "engagements-couples" });
    await patchProject(c.id, { partner_email: c.email });
    const booking = await seedBundle([c, d], undefined, stamp("self partner"));
    expect(await runBackfill([booking])).toMatchObject({ made: 1 });
    const both = () => Promise.all([c, d].map((p) => readProject(p.id, "email, partner_email")));

    // In SQL: done, never changed, every client as it was.
    const partner = stampedAddress("self partner new");
    expect(await callBookingFunction("replace_booking_address", { p_booking: booking, p_from: null, p_to: partner })).toBe("done");
    expect(await both()).toEqual([
      { email: c.email, partner_email: partner },
      { email: d.email, partner_email: partner },
    ]);
    expect(await callBookingFunction("replace_booking_address", { p_booking: booking, p_from: partner, p_to: null })).toBe("done");
    expect(await both()).toEqual([
      { email: c.email, partner_email: null },
      { email: d.email, partner_email: null },
    ]);

    // Through the people card's route, from the session that held its client
    // as its partner, then off from the other.
    const people = (projectId: string, action: string, email: string) =>
      adminRequest.post("/api/admin/people", { data: { projectId, action, email, key: randomUUID() } });
    const set = await people(c.id, "set-partner", partner);
    expect(set.status(), await set.text()).toBe(200);
    expect(await both()).toEqual([
      { email: c.email, partner_email: partner },
      { email: d.email, partner_email: partner },
    ]);
    const off = await people(d.id, "remove-partner", partner);
    expect(off.status(), await off.text()).toBe(200);
    expect(await both()).toEqual([
      { email: c.email, partner_email: null },
      { email: d.email, partner_email: null },
    ]);
  });

  test("backfill: swapped roles are one pair, so one booking", async ({ adminRequest }) => {
    const other = stampedAddress("swapped partner");
    const a = await newProject(adminRequest, "Backfill swapped A", { partner: { email: other } });
    const b = await newProject(adminRequest, "Backfill swapped B", {
      email: other,
      serviceType: "engagements-couples",
      partner: { email: a.email },
    });
    const group = await seedBundle([a, b], undefined, stamp("backfill swapped"));
    expect(await runBackfill([group])).toEqual({ made: 1, cleared: 0, leftMixed: 0 });
    expect(await membersOf(group)).toEqual([a.id, b.id].sort());
  });

  test("backfill: a group with a blank client email is left, with no booking", async ({ adminRequest }) => {
    const a = await newProject(adminRequest, "Backfill blank A");
    const b = await newProject(adminRequest, "Backfill blank B", { email: a.email, serviceType: "engagements-couples" });
    const group = await seedBundle([a, b], undefined, stamp("backfill blank"));
    await patchProject(a.id, { email: "" });
    await patchProject(b.id, { email: "  " });
    try {
      expect(await runBackfill([group])).toEqual({ made: 0, cleared: 0, leftMixed: 1 });
      expect(await readBooking(group)).toBeNull();
      expect((await groupOf(a.id)).bundle_id).toBe(group);
    } finally {
      // Back on the test domain, so the store's reset clears them.
      await patchProject(a.id, { email: a.email, bundle_id: null, bundle_label: null });
      await patchProject(b.id, { email: a.email, bundle_id: null, bundle_label: null });
    }
  });

  test("backfill: a group id only one row holds is cleared on it, updated_at untouched", async ({ adminRequest }) => {
    const p = await newProject(adminRequest, "Backfill lone");
    const group = await seedBundle([p], undefined, stamp("backfill lone"));
    const { updated_at } = await readProject(p.id, "updated_at");
    expect(await runBackfill([group])).toEqual({ made: 0, cleared: 1, leftMixed: 0 });
    expect(await groupOf(p.id)).toMatchObject({ bundle_id: null, bundle_label: null });
    expect((await readProject(p.id, "updated_at")).updated_at).toBe(updated_at);
    expect(await readBooking(group)).toBeNull();
  });

  test("backfill: a scoped call touches only the ids it was given", async ({ adminRequest }) => {
    const a = await newProject(adminRequest, "Backfill scope A");
    const b = await newProject(adminRequest, "Backfill scope B", { email: a.email, serviceType: "engagements-couples" });
    const c = await newProject(adminRequest, "Backfill scope C");
    const d = await newProject(adminRequest, "Backfill scope D", { email: c.email, serviceType: "engagements-couples" });
    const lone = await newProject(adminRequest, "Backfill scope lone");
    const given = await seedBundle([a, b], undefined, stamp("backfill scope given"));
    const outside = await seedBundle([c, d], undefined, stamp("backfill scope outside"));
    const single = await seedBundle([lone], undefined, stamp("backfill scope single"));
    try {
      expect(await runBackfill([given])).toEqual({ made: 1, cleared: 0, leftMixed: 0 });
      expect(await readBooking(given)).not.toBeNull();
      // Another raw group and a lone id outside the scope stay as they were.
      expect(await readBooking(outside)).toBeNull();
      expect((await groupOf(c.id)).bundle_id).toBe(outside);
      expect((await groupOf(d.id)).bundle_id).toBe(outside);
      expect((await groupOf(lone.id)).bundle_id).toBe(single);
    } finally {
      // Nothing of this test's left as a group any backfill could take.
      for (const p of [c, d, lone]) await patchProject(p.id, { bundle_id: null, bundle_label: null });
    }
  });

  test("backfill: a re-run makes no second row, keeps a renamed label and a single-session booking made since, and makes a row for a group linked since", async ({
    adminRequest,
  }) => {
    const a = await newProject(adminRequest, "Backfill rerun A");
    const b = await newProject(adminRequest, "Backfill rerun B", { email: a.email, serviceType: "engagements-couples" });
    const first = await seedBundle([a, b], undefined, stamp("backfill rerun"));
    expect(await runBackfill([first])).toEqual({ made: 1, cleared: 0, leftMixed: 0 });
    const made = await readBooking(first);

    // Since: the booking renamed, a booking of one session made, and a group
    // linked the older way.
    const renamed = stamp("backfill rerun renamed");
    expect((await post(adminRequest, { action: "rename", bookingId: first, label: renamed })).status()).toBe(200);
    const single = await newProject(adminRequest, "Backfill rerun single");
    const singleBooking = await newBooking(adminRequest, [single], stamp("backfill rerun single"));
    const c = await newProject(adminRequest, "Backfill rerun C");
    const d = await newProject(adminRequest, "Backfill rerun D", { email: c.email, serviceType: "engagements-couples" });
    const later = await seedBundle([c, d], undefined, stamp("backfill rerun later"));

    expect(await runBackfill([first, singleBooking, later])).toEqual({ made: 1, cleared: 0, leftMixed: 0 });
    expect(await readBooking(first)).toMatchObject({ label: renamed, created_at: made!.created_at });
    expect(await membersOf(first)).toEqual([a.id, b.id].sort());
    expect(await readBooking(singleBooking)).not.toBeNull();
    expect((await groupOf(single.id)).bundle_id).toBe(singleBooking);
    expect(await readBooking(later)).not.toBeNull();
    expect(await membersOf(later)).toEqual([c.id, d.id].sort());
  });

  test("join_booking refuses an unknown id, a member of another booking, two pairs, a blank client email or a new booking with no name, writing nothing", async ({
    adminRequest,
  }) => {
    const label = stamp("join refused");
    const p = await newProject(adminRequest, "Join refused P");
    const q = await newProject(adminRequest, "Join refused Q", { email: p.email, serviceType: "engagements-couples" });
    const other = await newProject(adminRequest, "Join refused other client");
    const blank = await newProject(adminRequest, "Join refused blank", { email: p.email, serviceType: "family-portraits" });
    const held = await newBooking(adminRequest, [q], stamp("join refused held"));
    const join = async (ids: string[], name = label) =>
      ((await callBookingFunction("join_booking", { p_booking: null, p_label: name, p_ids: ids })) as { outcome: string }[])[0]
        ?.outcome;
    const snapshot = () => Promise.all([p, q, other, blank].map((x) => peopleOf(x.id)));
    const before = await snapshot();

    expect(await join([p.id, randomUUID()])).toBe("missing");
    expect(await join([p.id, q.id])).toBe("other-booking");
    expect(await join([p.id, other.id])).toBe("mixed");
    expect(await join([p.id], "   ")).toBe("missing");
    expect(await snapshot()).toEqual(before);
    expect(await membersOf(held)).toEqual([q.id]);

    await patchProject(blank.id, { email: "" });
    try {
      expect(await join([p.id, blank.id])).toBe("no-email");
      expect((await groupOf(p.id)).bundle_id).toBeNull();
      expect((await groupOf(blank.id)).bundle_id).toBeNull();
    } finally {
      await patchProject(blank.id, { email: blank.email });
    }
    // No booking was made and left behind by any of them.
    expect(await bookingsNamed(label)).toBe(0);
  });

  test("join_booking takes one row of an older group of three, and the other two keep their group", async ({ adminRequest }) => {
    const a = await newProject(adminRequest, "Join three A");
    const b = await newProject(adminRequest, "Join three B", {
      email: a.email,
      serviceType: "engagements-couples",
      partner: { email: stampedAddress("join three partner") },
    });
    const c = await newProject(adminRequest, "Join three C");
    const raw = await seedBundle([a, b, c], undefined, stamp("join three raw"));
    const label = stamp("join three");
    const out = (await callBookingFunction("join_booking", { p_booking: null, p_label: label, p_ids: [a.id] })) as {
      outcome: string;
      booking_id: string;
    }[];
    expect(out[0].outcome).toBe("joined");
    expect(await groupOf(a.id)).toMatchObject({ bundle_id: out[0].booking_id, bundle_label: label });
    expect((await groupOf(b.id)).bundle_id).toBe(raw);
    expect((await groupOf(c.id)).bundle_id).toBe(raw);
  });

  test("join_booking takes one row of an older group of two, and clears the one left alone in the same call", async ({ adminRequest }) => {
    const a = await newProject(adminRequest, "Join two A");
    const b = await newProject(adminRequest, "Join two B", {
      email: a.email,
      serviceType: "engagements-couples",
      partner: { email: stampedAddress("join two partner") },
    });
    await seedBundle([a, b], undefined, stamp("join two raw"));
    const label = stamp("join two");
    const out = (await callBookingFunction("join_booking", { p_booking: null, p_label: label, p_ids: [a.id] })) as {
      outcome: string;
      booking_id: string;
    }[];
    expect(out[0].outcome).toBe("joined");
    expect((await groupOf(a.id)).bundle_id).toBe(out[0].booking_id);
    expect(await groupOf(b.id)).toMatchObject({ bundle_id: null, bundle_label: null });
  });

  test("join_booking stores a row's addresses normalised, a partner equal to its client as none", async ({ adminRequest }) => {
    const p = await newProject(adminRequest, "Join capitals");
    await patchProject(p.id, { email: `  ${p.email.toUpperCase()}`, partner_email: p.email.toUpperCase() });
    const out = (await callBookingFunction("join_booking", { p_booking: null, p_label: stamp("join capitals"), p_ids: [p.id] })) as {
      outcome: string;
    }[];
    expect(out[0].outcome).toBe("joined");
    expect(await readProject(p.id, "email, partner_email")).toEqual({ email: p.email, partner_email: null });
  });

  test("dissolve_booking ends a booking left bare: with no session, or one and no notes; never one with notes or two sessions", async ({
    adminRequest,
  }) => {
    const dissolve = (id: string) => callBookingFunction("dissolve_booking", { p_booking: id });
    // None left.
    const empty = await newProject(adminRequest, "Dissolve none");
    const emptyBooking = await newBooking(adminRequest, [empty], stamp("dissolve none"));
    await patchProject(empty.id, { bundle_id: null, bundle_label: null });
    expect(await dissolve(emptyBooking)).toBe(true);
    expect(await readBooking(emptyBooking)).toBeNull();

    // One left and no notes: released, its included package too.
    const one = await newProject(adminRequest, "Dissolve one");
    const oneBooking = await newBooking(adminRequest, [one], stamp("dissolve one"));
    await patchProject(one.id, { included_in: "Silver" });
    expect(await dissolve(oneBooking)).toBe(true);
    expect(await groupOf(one.id)).toEqual({ bundle_id: null, bundle_label: null, included_in: null });
    expect(await readBooking(oneBooking)).toBeNull();

    // One left with notes: kept.
    const noted = await newProject(adminRequest, "Dissolve noted");
    const notedBooking = await newBooking(adminRequest, [noted], stamp("dissolve noted"));
    expect((await post(adminRequest, { action: "notes", bookingId: notedBooking, notes: "Film for the ceremony." })).status()).toBe(200);
    expect(await dissolve(notedBooking)).toBe(false);
    expect(await readBooking(notedBooking)).not.toBeNull();
    expect((await groupOf(noted.id)).bundle_id).toBe(notedBooking);

    // Two left: kept.
    const { wedding, engagement } = await weddingAndEngagement(adminRequest, "dissolve two");
    const twoBooking = await newBooking(adminRequest, [wedding, engagement], stamp("dissolve two"));
    expect(await dissolve(twoBooking)).toBe(false);
    expect(await membersOf(twoBooking)).toEqual([wedding.id, engagement.id].sort());
  });

  test("leave_booking clears the session's group, its copy of the name and its included package, and keeps its add-ons", async ({ adminRequest }) => {
    const { wedding, engagement } = await weddingAndEngagement(adminRequest, "leave included");
    const booking = await newBooking(adminRequest, [wedding, engagement], stamp("leave included"));
    expect((await post(adminRequest, { action: "notes", bookingId: booking, notes: "Keep this booking." })).status()).toBe(200);
    const addOns = [{ id: "album", name: "Album", price: "$350" }];
    await patchProject(engagement.id, { included_in: "Silver", add_ons: addOns });
    expect(await callBookingFunction("leave_booking", { p_id: engagement.id, p_booking: booking, p_keep_one: false })).toEqual([
      { outcome: "left", dissolved: false },
    ]);
    expect(await groupOf(engagement.id)).toEqual({ bundle_id: null, bundle_label: null, included_in: null });
    expect((await readProject(engagement.id, "add_ons"))?.add_ons).toEqual(addOns);
    expect(await membersOf(booking)).toEqual([wedding.id]);
  });

  test("leave_booking, keeping one, refuses a booking's only session and writes nothing", async ({ adminRequest }) => {
    const p = await newProject(adminRequest, "Leave only");
    const label = stamp("leave only");
    const booking = await newBooking(adminRequest, [p], label);
    const before = await peopleOf(p.id);
    expect(await callBookingFunction("leave_booking", { p_id: p.id, p_booking: booking, p_keep_one: true })).toEqual([
      { outcome: "last", dissolved: false },
    ]);
    expect(await peopleOf(p.id)).toEqual(before);
    expect(await groupOf(p.id)).toMatchObject({ bundle_id: booking, bundle_label: label });
    expect(await readBooking(booking)).not.toBeNull();
  });

  test("merge_bookings moves every session onto the kept booking, joins the notes, keeps the earlier date and ends the other; two pairs write nothing", async ({
    adminRequest,
  }) => {
    const from = await newProject(adminRequest, "Merge from");
    const fromBooking = await newBooking(adminRequest, [from], stamp("merge from"));
    const into = await newProject(adminRequest, "Merge into", { email: from.email, serviceType: "engagements-couples" });
    const intoLabel = stamp("merge into");
    const intoBooking = await newBooking(adminRequest, [into], intoLabel);
    for (const [bookingId, notes] of [
      [intoBooking, "The kept booking's notes."],
      [fromBooking, "The other booking's notes."],
    ]) {
      expect((await post(adminRequest, { action: "notes", bookingId, notes })).status()).toBe(200);
    }
    const fromMade = (await readBooking(fromBooking))!.created_at;
    await patchProject(from.id, { email: `  ${from.email.toUpperCase()}` });

    // Two pairs: nothing moves.
    const stranger = await newProject(adminRequest, "Merge stranger");
    const strangerBooking = await newBooking(adminRequest, [stranger], stamp("merge stranger"));
    expect(await callBookingFunction("merge_bookings", { p_into: intoBooking, p_from: strangerBooking })).toBe("mixed");
    expect(await membersOf(strangerBooking)).toEqual([stranger.id]);
    expect(await membersOf(intoBooking)).toEqual([into.id]);

    expect(await callBookingFunction("merge_bookings", { p_into: intoBooking, p_from: fromBooking })).toBe("merged");
    expect(await membersOf(intoBooking)).toEqual([from.id, into.id].sort());
    expect(await groupOf(from.id)).toMatchObject({ bundle_id: intoBooking, bundle_label: intoLabel });
    expect((await readProject(from.id, "email")).email).toBe(from.email);
    expect(await readBooking(intoBooking)).toMatchObject({
      label: intoLabel,
      notes: "The kept booking's notes.\n\nThe other booking's notes.",
      created_at: fromMade,
    });
    expect(await readBooking(fromBooking)).toBeNull();
  });

  test("merge_bookings refuses notes that together pass 5,000 characters, writing nothing", async ({ adminRequest }) => {
    const a = await newProject(adminRequest, "Merge long A");
    const b = await newProject(adminRequest, "Merge long B", { email: a.email, serviceType: "engagements-couples" });
    const aBooking = await newBooking(adminRequest, [a], stamp("merge long a"));
    const bBooking = await newBooking(adminRequest, [b], stamp("merge long b"));
    for (const [bookingId, notes] of [
      [aBooking, "a".repeat(2600)],
      [bBooking, "b".repeat(2600)],
    ]) {
      expect((await post(adminRequest, { action: "notes", bookingId, notes })).status()).toBe(200);
    }
    expect(await callBookingFunction("merge_bookings", { p_into: aBooking, p_from: bBooking })).toBe("notes-too-long");
    expect(await membersOf(aBooking)).toEqual([a.id]);
    expect(await membersOf(bBooking)).toEqual([b.id]);
    expect((await readBooking(aBooking))!.notes).toBe("a".repeat(2600));
  });

  test("replace_booking_address refuses an address on a Cc list, one already in the pair, an old address the pair no longer holds, and taking off a partner who is a session's client, writing nothing", async ({
    adminRequest,
  }) => {
    const partner = stampedAddress("replace partner");
    const planner = stampedAddress("replace planner");
    const { wedding, engagement } = await weddingAndEngagement(adminRequest, "replace refused", { partner });
    await seedPeople(engagement.id, { cc: [planner] });
    const booking = await newBooking(adminRequest, [wedding, engagement], stamp("replace refused"));
    const replace = (from: string | null, to: string | null) =>
      callBookingFunction("replace_booking_address", { p_booking: booking, p_from: from, p_to: to });
    const snapshot = () => Promise.all([wedding, engagement].map((p) => peopleOf(p.id)));
    const before = await snapshot();
    expect(await replace(wedding.email, planner)).toBe("cc");
    expect(await replace(wedding.email, partner)).toBe("taken");
    expect(await replace(stampedAddress("replace stranger"), stampedAddress("replace new"))).toBe("changed");
    // Setting a partner where every session already has one.
    expect(await replace(null, stampedAddress("replace another"))).toBe("changed");
    expect(await snapshot()).toEqual(before);

    // Swapped roles: the partner to take off is the other session's client.
    const other = stampedAddress("replace swapped");
    const a = await newProject(adminRequest, "Replace swapped A", { partner: { email: other } });
    const b = await newProject(adminRequest, "Replace swapped B", {
      email: other,
      serviceType: "engagements-couples",
      partner: { email: a.email },
    });
    const swapped = await newBooking(adminRequest, [a, b], stamp("replace swapped"));
    const swappedBefore = await Promise.all([a, b].map((p) => peopleOf(p.id)));
    expect(await callBookingFunction("replace_booking_address", { p_booking: swapped, p_from: other, p_to: null })).toBe(
      "client-elsewhere",
    );
    expect(await Promise.all([a, b].map((p) => peopleOf(p.id)))).toEqual(swappedBefore);
  });

  test("replace_booking_address compares folded, so a partner older code stored in capitals still changes on every session", async ({
    adminRequest,
  }) => {
    const partner = stampedAddress("replace folded");
    const { wedding, engagement } = await weddingAndEngagement(adminRequest, "replace folded", { partner });
    const booking = await newBooking(adminRequest, [wedding, engagement], stamp("replace folded"));
    await patchProject(engagement.id, { partner_email: partner.toUpperCase() });
    const now = stampedAddress("replace folded new");
    expect(await callBookingFunction("replace_booking_address", { p_booking: booking, p_from: partner, p_to: now })).toBe("done");
    for (const p of [wedding, engagement]) {
      expect(await readProject(p.id, "email, partner_email")).toEqual({ email: wedding.email, partner_email: now });
    }
  });

  test("add_booking_session copies the pair, the client's name, the phone, the partner's name and how they pay from its session", async ({
    adminRequest,
  }) => {
    const partner = stampedAddress("add copies partner");
    const from = await newProject(adminRequest, "Add copies", { partner: { email: partner, name: "Sam Lane" } });
    await patchProject(from.id, { phone: "202-555-0142", payment_method: "zelle" });
    const label = stamp("add copies");
    const booking = await newBooking(adminRequest, [from], label);
    const id = (await callBookingFunction("add_booking_session", {
      p_booking: booking,
      p_from: from.id,
      p_session: {
        service_type: "engagements-couples",
        package: "",
        included_in: "",
        event_date: "",
        status: "planning",
        status_history: [{ status: "planning", changedAt: new Date().toISOString(), note: `Added to ${label}` }],
      },
    })) as string;
    expect(id).toBeTruthy();
    expect(
      await readProject(id, "email, partner_email, client_name, phone, partner_name, payment_method, source, bundle_id, bundle_label, status"),
    ).toEqual({
      email: from.email,
      partner_email: partner,
      client_name: from.name,
      phone: "202-555-0142",
      partner_name: "Sam Lane",
      payment_method: "zelle",
      source: "booking",
      bundle_id: booking,
      bundle_label: label,
      status: "planning",
    });
    // From a project outside the booking: nothing.
    const stranger = await newProject(adminRequest, "Add copies stranger");
    expect(
      await callBookingFunction("add_booking_session", {
        p_booking: booking,
        p_from: stranger.id,
        p_session: { service_type: "newborn", status: "planning", status_history: [] },
      }),
    ).toBeNull();
    expect(await membersOf(booking)).toEqual([from.id, id].sort());
  });
});

test.describe("the owner's booking route", () => {
  test("signed out it's 401, malformed it's 400, and the bundle routes it replaced are gone", async ({ keyless, adminRequest }) => {
    expect((await keyless.post(ROUTE, { data: { action: "create", projectId: randomUUID(), label: "Lane wedding" } })).status()).toBe(
      401,
    );
    for (const data of [
      { action: "explode" },
      { action: "create", projectId: randomUUID() },
      { action: "link", bookingId: randomUUID(), projectIds: [] },
      { action: "rename", bookingId: randomUUID(), label: "   " },
      { action: "notes", bookingId: randomUUID(), notes: "n".repeat(5001) },
      { action: "add-session", projectId: randomUUID(), serviceType: "weddings", pkg: { kind: "none" }, status: "new-inquiry" },
    ]) {
      expect((await post(adminRequest, data)).status(), JSON.stringify(data).slice(0, 80)).toBe(400);
    }
    expect((await adminRequest.post("/api/admin/bundle", { data: { action: "unlink", projectId: "p1" } })).status()).toBe(404);
    expect((await adminRequest.post("/api/portal/bundle", { data: { action: "unlink", projectId: "p1" } })).status()).toBe(404);
  });

  test.describe("on the store", () => {
    test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

    test("each action, well formed, answers 200 and does what it says, with its note on the sessions it touched", async ({
      adminRequest,
    }) => {
      const { wedding, engagement } = await weddingAndEngagement(adminRequest, "route actions");
      const family = await newProject(adminRequest, "Booking route actions family", {
        email: wedding.email,
        serviceType: "family-portraits",
      });
      const label = stamp("route actions");

      const made = await post(adminRequest, { action: "create", projectId: wedding.id, label });
      expect(made.status()).toBe(200);
      const { bookingId } = (await made.json()) as { bookingId: string };
      expect(await readBooking(bookingId)).toMatchObject({ label, notes: "" });
      expect(await groupOf(wedding.id)).toMatchObject({ bundle_id: bookingId, bundle_label: label });
      expect(await notesOf(wedding.id)).toContain(`Made into the booking ${label}.`);

      const added = await post(adminRequest, {
        action: "add-session",
        projectId: wedding.id,
        serviceType: "newborn",
        pkg: { kind: "none" },
        status: "planning",
      });
      expect(added.status()).toBe(200);
      const session = (await added.json()) as { ok: boolean; id: string; name: string; covered: boolean };
      expect(session).toMatchObject({ ok: true, name: "Newborn Session", covered: false });
      expect((await groupOf(session.id)).bundle_id).toBe(bookingId);
      expect(await notesOf(wedding.id)).toContain("Session added: Newborn Session.");

      expect((await post(adminRequest, { action: "link", bookingId, projectIds: [engagement.id] })).status()).toBe(200);
      expect((await groupOf(engagement.id)).bundle_id).toBe(bookingId);
      expect(await notesOf(engagement.id)).toContain(`Added to ${label}.`);

      const renamed = stamp("route actions renamed");
      expect((await post(adminRequest, { action: "rename", bookingId, label: `  ${renamed} ` })).status()).toBe(200);
      expect((await readBooking(bookingId))!.label).toBe(renamed);
      for (const id of await membersOf(bookingId)) expect((await groupOf(id)).bundle_label).toBe(renamed);

      expect((await post(adminRequest, { action: "notes", bookingId, notes: "Bring the film camera." })).status()).toBe(200);
      expect((await readBooking(bookingId))!.notes).toBe("Bring the film camera.");

      const other = await newBooking(adminRequest, [family], stamp("route actions other"));
      expect((await post(adminRequest, { action: "merge", bookingId, fromBookingId: other })).status()).toBe(200);
      expect((await groupOf(family.id)).bundle_id).toBe(bookingId);
      expect(await readBooking(other)).toBeNull();
      expect(await notesOf(family.id)).toContain(`Joined into ${renamed}.`);

      const out = await post(adminRequest, { action: "unlink", projectId: engagement.id });
      expect(await out.json()).toEqual({ ok: true, dissolved: false });
      expect(await groupOf(engagement.id)).toMatchObject({ bundle_id: null, bundle_label: null });
      expect(await notesOf(engagement.id)).toContain(`Taken out of ${renamed}.`);
      expect(await membersOf(bookingId)).toEqual([wedding.id, session.id, family.id].sort());
    });

    test("create refuses a project already in a booking, one with no client email, and one that's gone", async ({ adminRequest }) => {
      const p = await newProject(adminRequest, "Route create refused");
      const bookingId = await newBooking(adminRequest, [p], stamp("route create refused"));
      const again = await post(adminRequest, { action: "create", projectId: p.id, label: stamp("route create again") });
      expect(again.status()).toBe(409);
      expect((await again.json()).error).toBe("It's already in a booking. Reload the page.");
      expect(await membersOf(bookingId)).toEqual([p.id]);

      const blank = await newProject(adminRequest, "Route create blank");
      const label = stamp("route create blank");
      await patchProject(blank.id, { email: "" });
      try {
        const res = await post(adminRequest, { action: "create", projectId: blank.id, label });
        expect(res.status()).toBe(422);
        expect((await res.json()).error).toBe("Add the client's email first.");
        expect(await bookingsNamed(label)).toBe(0);
      } finally {
        await patchProject(blank.id, { email: blank.email });
      }

      const gone = await newProject(adminRequest, "Route create gone");
      expect((await adminRequest.post("/api/admin/delete-project", { data: { projectId: gone.id } })).status()).toBe(200);
      const res = await post(adminRequest, { action: "create", projectId: gone.id, label: stamp("route create gone") });
      expect(res.status()).toBe(404);
      expect((await res.json()).error).toBe("That booking or project wasn't found. Reload the page.");
    });

    test("link refuses two pairs, a member of another booking, an unknown id and a project with no client email", async ({ adminRequest }) => {
      const { wedding, engagement } = await weddingAndEngagement(adminRequest, "route link refused");
      const bookingId = await newBooking(adminRequest, [wedding], stamp("route link refused"));
      const stranger = await newProject(adminRequest, "Route link stranger");
      const heldElsewhere = await newBooking(adminRequest, [engagement], stamp("route link elsewhere"));
      const link = async (ids: string[]) => {
        const res = await post(adminRequest, { action: "link", bookingId, projectIds: ids });
        return [res.status(), ((await res.json()) as { error?: string }).error];
      };
      expect(await link([stranger.id])).toEqual([422, "These projects have different clients or partners. Make them match in Details first."]);
      expect(await link([engagement.id])).toEqual([409, "One of them is in another booking. Take it out there, or join the two bookings."]);
      expect(await link([randomUUID()])).toEqual([404, "That booking or project wasn't found. Reload the page."]);
      expect((await groupOf(stranger.id)).bundle_id).toBeNull();
      expect(await membersOf(heldElsewhere)).toEqual([engagement.id]);

      const blank = await newProject(adminRequest, "Route link blank", { email: wedding.email, serviceType: "family-portraits" });
      await patchProject(blank.id, { email: "" });
      try {
        expect(await link([blank.id])).toEqual([422, "Add the client's email first."]);
        expect((await groupOf(blank.id)).bundle_id).toBeNull();
      } finally {
        await patchProject(blank.id, { email: blank.email });
      }
      expect(await membersOf(bookingId)).toEqual([wedding.id]);
    });

    test("rename refuses a blank name, notes refuse more than 5,000 characters, and both answer 404 for a booking that's gone", async ({
      adminRequest,
    }) => {
      const p = await newProject(adminRequest, "Route rename");
      const label = stamp("route rename");
      const bookingId = await newBooking(adminRequest, [p], label);
      expect((await post(adminRequest, { action: "rename", bookingId, label: "   " })).status()).toBe(400);
      expect((await post(adminRequest, { action: "notes", bookingId, notes: "n".repeat(5001) })).status()).toBe(400);
      expect(await readBooking(bookingId)).toMatchObject({ label, notes: "" });

      const ended = await post(adminRequest, { action: "unlink", projectId: p.id });
      expect(await ended.json()).toEqual({ ok: true, dissolved: true });
      for (const data of [
        { action: "rename", bookingId, label: "A new name" },
        { action: "notes", bookingId, notes: "Some notes." },
      ]) {
        const res = await post(adminRequest, data);
        expect(res.status(), data.action).toBe(404);
        expect((await res.json()).error, data.action).toBe("That booking or project wasn't found. Reload the page.");
      }
    });

    test("taking out one of two sessions with no notes ends the booking, both noted; a project in no booking answers 404", async ({
      adminRequest,
    }) => {
      const { wedding, engagement } = await weddingAndEngagement(adminRequest, "route unlink");
      const label = stamp("route unlink");
      const bookingId = await newBooking(adminRequest, [wedding, engagement], label);
      const res = await post(adminRequest, { action: "unlink", projectId: engagement.id });
      expect(await res.json()).toEqual({ ok: true, dissolved: true });
      expect(await readBooking(bookingId)).toBeNull();
      for (const p of [wedding, engagement]) {
        expect(await groupOf(p.id), p.name).toEqual({ bundle_id: null, bundle_label: null, included_in: null });
        expect(await notesOf(p.id), p.name).toContain(`Taken out of ${label}.`);
      }
      const again = await post(adminRequest, { action: "unlink", projectId: wedding.id });
      expect(again.status()).toBe(404);
    });

    test("taking out the only session of a booking with notes: the confirm says it ends and its notes go, and the line says so after", async ({
      adminRequest,
      adminPage: page,
    }) => {
      const p = await newProject(adminRequest, "Route take out only");
      const label = stamp("take out only");
      const bookingId = await newBooking(adminRequest, [p], label);
      expect((await post(adminRequest, { action: "notes", bookingId, notes: "Second shooter for the ceremony." })).status()).toBe(200);
      await page.goto(details(p.id));
      const panel = panelOf(page);
      const asked = answerConfirm(page);
      const answered = page.waitForResponse((r) => r.url().endsWith(ROUTE) && r.request().method() === "POST");
      await panel.getByRole("button", { name: "Take out Wedding" }).click();
      expect(await asked).toBe(`Take Wedding out of ${label}? Its mail and files stay with it. ${label} ends with it. Its notes are deleted.`);
      expect(await (await answered).json()).toEqual({ ok: true, dissolved: true });
      await expect(panel.getByRole("status").filter({ hasText: `Taken out. ${label} ended, and its notes were deleted.` })).toBeVisible();
      await expect(panel.getByText("Not part of a booking.")).toBeVisible();
      expect(await readBooking(bookingId)).toBeNull();
    });

    test("merge refuses two pairs and notes that together pass 5,000 characters, moving nothing", async ({ adminRequest }) => {
      const { wedding, engagement } = await weddingAndEngagement(adminRequest, "route merge refused");
      const into = await newBooking(adminRequest, [wedding], stamp("route merge into"));
      const from = await newBooking(adminRequest, [engagement], stamp("route merge from"));
      const stranger = await newProject(adminRequest, "Route merge stranger");
      const strangers = await newBooking(adminRequest, [stranger], stamp("route merge stranger"));

      const mixed = await post(adminRequest, { action: "merge", bookingId: into, fromBookingId: strangers });
      expect(mixed.status()).toBe(422);
      expect((await mixed.json()).error).toBe("These projects have different clients or partners. Make them match in Details first.");
      expect(await membersOf(strangers)).toEqual([stranger.id]);

      for (const [bookingId, notes] of [
        [into, "i".repeat(3000)],
        [from, "f".repeat(3000)],
      ]) {
        expect((await post(adminRequest, { action: "notes", bookingId, notes })).status()).toBe(200);
      }
      const long = await post(adminRequest, { action: "merge", bookingId: into, fromBookingId: from });
      expect(long.status()).toBe(422);
      expect((await long.json()).error).toBe("Together the two bookings' notes are over 5,000 characters. Shorten one first.");
      expect(await membersOf(into)).toEqual([wedding.id]);
      expect(await membersOf(from)).toEqual([engagement.id]);
    });
  });
});

test.describe("adding a session", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("on a booked wedding not yet a booking, the form starts at Contract signed as covered, and the session it adds starts there covered", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const wedding = await newProject(adminRequest, "Add covered", { eventDate: inDays(200) });
    await patchProject(wedding.id, { status: "contract-signed", documents: [doc("c1", "contract")] });
    const label = stamp("add covered");
    await page.goto(details(wedding.id));
    const panel = panelOf(page);
    await expect(panel.getByText("Not part of a booking.")).toBeVisible();
    const status = panel.locator("#add-session-status");
    await expect(status).toHaveValue("contract-signed");
    await expect(status).toHaveAccessibleDescription("The booking's contract covers it.");
    await panel.locator("#add-session-name").fill(label);
    await panel.locator("#add-session-service").selectOption("engagements-couples");
    await panel.getByRole("button", { name: "Add a session" }).click();
    await expect(panel.getByRole("status").filter({ hasText: "Added Engagement." })).toBeVisible();

    const bookingId = String((await groupOf(wedding.id)).bundle_id);
    expect((await readBooking(bookingId))!.label).toBe(label);
    const [added] = (await membersOf(bookingId)).filter((id) => id !== wedding.id);
    const row = (await readProject(added, "status, source, status_history")) as {
      status: string;
      source: string;
      status_history: { status: string; note: string }[];
    };
    expect(row.status).toBe("contract-signed");
    expect(row.source).toBe("booking");
    expect(row.status_history[0]).toMatchObject({ status: "contract-signed", note: `Added to ${label}, covered by the booking` });

    // Open it: its tracker counts it as booked, the call and proposal skipped.
    await panel.getByRole("link", { name: "Open it" }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/projects/${added}$`));
    await expect(page.getByText(/^Step 3 of 8: Booked$/)).toBeVisible();

    // Covered, with Booked picked: it starts at Booked, its entry plain.
    const booked = await addSession(adminRequest, wedding, { serviceType: "newborn", status: "booked" });
    expect(booked.covered).toBe(true);
    const bookedRow = (await readProject(booked.id, "status, status_history")) as {
      status: string;
      status_history: { note: string }[];
    };
    expect(bookedRow.status).toBe("booked");
    expect(bookedRow.status_history[0].note).toBe(`Added to ${label}`);
  });

  test("not covered: nothing is picked, the help says why, an empty pick is refused, and a Quote sent pick starts there", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const { wedding, engagement } = await weddingAndEngagement(adminRequest, "add uncovered");
    const label = stamp("add uncovered");
    const bookingId = await newBooking(adminRequest, [wedding, engagement], label);
    await page.goto(details(wedding.id));
    const panel = panelOf(page);
    const status = panel.locator("#add-session-status");
    await expect(status).toHaveValue("");
    await expect(status).toHaveAccessibleDescription("Nothing in this booking is confirmed yet, so pick where it starts.");
    await panel.locator("#add-session-service").selectOption("family-portraits");
    const add = panel.getByRole("button", { name: "Add a session" });
    await add.click();
    await expect(status).toHaveAccessibleDescription("Pick where it starts.");
    expect(await membersOf(bookingId)).toEqual([wedding.id, engagement.id].sort());

    await status.selectOption("proposal-sent");
    await add.click();
    await expect(panel.getByRole("status").filter({ hasText: "Added Family Session." })).toBeVisible();
    const [added] = (await membersOf(bookingId)).filter((id) => id !== wedding.id && id !== engagement.id);
    const row = (await readProject(added, "status, status_history")) as { status: string; status_history: { note: string }[] };
    expect(row.status).toBe("proposal-sent");
    expect(row.status_history[0].note).toBe(`Added to ${label}`);
  });

  test("the only covering session archived, or declined: a session added now isn't covered", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const { wedding, engagement } = await weddingAndEngagement(adminRequest, "add covering closed");
    await patchProject(wedding.id, { status: "contract-signed", documents: [doc("c1", "contract")] });
    await newBooking(adminRequest, [wedding, engagement], stamp("add covering closed"));
    const status = panelOf(page).locator("#add-session-status");
    await page.goto(details(engagement.id));
    await expect(status).toHaveValue("contract-signed");
    for (const closed of ["archived", "declined"]) {
      await patchProject(wedding.id, {
        status: closed,
        status_history: [{ status: "contract-signed", changedAt: new Date().toISOString() }],
      });
      await page.goto(details(engagement.id));
      await expect(status, closed).toHaveValue("");
      await expect(status, closed).toHaveAccessibleDescription("Nothing in this booking is confirmed yet, so pick where it starts.");
    }
  });

  test("New inquiry posted straight to the route is refused, and nothing is added", async ({ adminRequest }) => {
    const p = await newProject(adminRequest, "Add new inquiry");
    const bookingId = await newBooking(adminRequest, [p], stamp("add new inquiry"));
    const res = await post(adminRequest, {
      action: "add-session",
      projectId: p.id,
      serviceType: "engagements-couples",
      pkg: { kind: "none" },
      status: "new-inquiry",
    });
    expect(res.status()).toBe(400);
    expect(await membersOf(bookingId)).toEqual([p.id]);
  });

  test("the new session holds the pair, the client's name, the phone, the partner's name and how they pay, and reads as added to a booking", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const partner = stampedAddress("add holds partner");
    const from = await newProject(adminRequest, "Add holds", { partner: { email: partner, name: "Sam Lane" } });
    await patchProject(from.id, { phone: "202-555-0142", payment_method: "zelle" });
    const added = await addSession(adminRequest, from, {
      label: stamp("add holds"),
      serviceType: "maternity",
      status: "planning",
    });
    expect(await readProject(added.id, "email, partner_email, client_name, phone, partner_name, payment_method, source")).toEqual({
      email: from.email,
      partner_email: partner,
      client_name: from.name,
      phone: "202-555-0142",
      partner_name: "Sam Lane",
      payment_method: "zelle",
      source: "booking",
    });
    await page.goto(details(added.id));
    await expect(page.getByText("Added to a booking", { exact: true })).toBeVisible();
  });

  test("three undated newborn sessions are added with no duplicate check, numbered, and ordered by when they were made after the dated session", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const weddingDate = inDays(200);
    const wedding = await newProject(adminRequest, "Add newborns", { eventDate: weddingDate });
    const label = stamp("add newborns");
    const names: string[] = [];
    for (let i = 0; i < 3; i++) {
      names.push(
        (
          await addSession(adminRequest, wedding, {
            ...(i === 0 ? { label } : {}),
            serviceType: "newborn",
            status: "planning",
            pkg: { kind: "own", name: "First Year Bundle" },
          })
        ).name,
      );
    }
    // Each named as the booking stood when it was added.
    expect(names).toEqual(["Newborn Session", "Newborn Session (2)", "Newborn Session (3)"]);
    await page.goto(overview(wedding.id));
    const links = page.getByRole("navigation", { name: `Sessions in ${label}` }).getByRole("link");
    await expect(links).toHaveCount(4);
    const expected = [
      sessionName({ serviceType: "weddings", eventDate: weddingDate }),
      "Newborn Session (1)",
      "Newborn Session (2)",
      "Newborn Session (3)",
    ];
    for (const [i, name] of expected.entries()) await expect(links.nth(i)).toContainText(name);
  });

  test("included in Silver: the session holds no package of its own, its header says so, and it keeps saying so after the holder changes package", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const wedding = await newProject(adminRequest, "Add included", { eventDate: inDays(200) });
    await patchProject(wedding.id, { package: "Silver" });
    const label = stamp("add included");
    const added = await addSession(adminRequest, wedding, {
      label,
      serviceType: "engagements-couples",
      status: "planning",
      pkg: { kind: "included", name: "Silver" },
    });
    expect(await readProject(added.id, "included_in, package")).toEqual({ included_in: "Silver", package: null });
    const header = page.locator("h1").locator("xpath=..");
    await page.goto(overview(added.id));
    await expect(header).toContainText("Included in Silver");

    // The holder moves to another package: the included session still names Silver.
    expect((await adminRequest.post("/api/admin/update", { data: { id: wedding.id, fields: { package: "Premium" } } })).status()).toBe(
      200,
    );
    await page.goto(details(added.id));
    await expect(header).toContainText("Included in Silver");
    await expect(panelOf(page).getByText(`No session in ${label} has Silver now.`)).toBeVisible();
    // Its Details saved unchanged still save.
    const same = await adminRequest.post("/api/admin/update", {
      data: { id: added.id, fields: { includedIn: "Silver", guestCount: 40 } },
    });
    expect(same.status()).toBe(200);
    expect(await readProject(added.id, "included_in, guest_count")).toEqual({ included_in: "Silver", guest_count: 40 });
  });

  test("a session taken out, and the last one left when a booking ends, lose their included package", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const wedding = await newProject(adminRequest, "Add included out", { eventDate: inDays(200) });
    await patchProject(wedding.id, { package: "Silver" });
    const label = stamp("add included out");
    const taken = await addSession(adminRequest, wedding, {
      label,
      serviceType: "engagements-couples",
      status: "planning",
      pkg: { kind: "included", name: "Silver" },
    });
    const left = await addSession(adminRequest, wedding, {
      serviceType: "family-portraits",
      status: "planning",
      pkg: { kind: "included", name: "Silver" },
    });
    expect((await post(adminRequest, { action: "unlink", projectId: taken.id })).status()).toBe(200);
    expect(await groupOf(taken.id)).toEqual({ bundle_id: null, bundle_label: null, included_in: null });
    // Two left with no notes: taking out the wedding ends the booking.
    expect(await (await post(adminRequest, { action: "unlink", projectId: wedding.id })).json()).toEqual({
      ok: true,
      dissolved: true,
    });
    expect(await groupOf(left.id)).toEqual({ bundle_id: null, bundle_label: null, included_in: null });
    const header = page.locator("h1").locator("xpath=..");
    for (const id of [taken.id, left.id]) {
      await page.goto(overview(id));
      await expect(page.locator("h1")).toBeVisible();
      await expect(header).not.toContainText("Included in");
    }
  });

  test("an included package no other session holds, an own package the service lacks and an unknown service are refused", async ({
    adminRequest,
  }) => {
    const wedding = await newProject(adminRequest, "Add refused", { eventDate: inDays(200) });
    await patchProject(wedding.id, { package: "Silver" });
    const bookingId = await newBooking(adminRequest, [wedding], stamp("add refused"));
    const add = async (serviceType: string, pkg: Record<string, string>) => {
      const res = await post(adminRequest, { action: "add-session", projectId: wedding.id, serviceType, pkg, status: "planning" });
      return [res.status(), ((await res.json()) as { error?: string }).error];
    };
    expect(await add("engagements-couples", { kind: "included", name: "Platinum" })).toEqual([422, "Pick a package from this booking."]);
    expect(await add("engagements-couples", { kind: "own", name: "Silver" })).toEqual([422, "That package isn't one of this service's."]);
    expect(await add("underwater-portraits", { kind: "none" })).toEqual([422, "Pick a service."]);
    expect(await membersOf(bookingId)).toEqual([wedding.id]);
  });

  test("added on a one-off with a booking name, it makes the booking holding both; with no name it's refused", async ({ adminRequest }) => {
    const p = await newProject(adminRequest, "Add one-off");
    const label = stamp("add one-off");
    const added = await addSession(adminRequest, p, { label, serviceType: "engagements-couples", status: "planning" });
    const bookingId = String((await groupOf(p.id)).bundle_id);
    expect((await readBooking(bookingId))!.label).toBe(label);
    expect(await membersOf(bookingId)).toEqual([p.id, added.id].sort());
    expect(await groupOf(added.id)).toMatchObject({ bundle_id: bookingId, bundle_label: label });

    const bare = await newProject(adminRequest, "Add one-off no name");
    const res = await post(adminRequest, {
      action: "add-session",
      projectId: bare.id,
      serviceType: "engagements-couples",
      pkg: { kind: "none" },
      status: "planning",
    });
    expect(res.status()).toBe(400);
    expect((await groupOf(bare.id)).bundle_id).toBeNull();
    const { data } = await testStore()!.from("client_records").select("id").eq("email", bare.email);
    expect(data ?? []).toHaveLength(1);
  });

  test("an added session, whatever its start, has no New inquiry row on Today and no inquiry step", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const p = await newProject(adminRequest, "Add no inquiry");
    const responded = await addSession(adminRequest, p, { label: stamp("add no inquiry"), serviceType: "family-portraits", status: "responded" });
    const signed = await addSession(adminRequest, p, { serviceType: "newborn", status: "contract-signed" });
    await page.goto("/admin/projects");
    const today = page.getByRole("region", { name: "Today" });
    const rowFor = (id: string) => today.getByRole("listitem").filter({ has: page.locator(`a[href="/admin/projects/${id}"]`) });
    // The project it was added from is still a new inquiry nothing went to.
    await expect(rowFor(p.id).filter({ hasText: "New inquiry" }).first()).toBeVisible();
    for (const id of [responded.id, signed.id]) {
      await expect(rowFor(id).filter({ hasText: "New inquiry" })).toHaveCount(0);
      await page.goto(overview(id));
      await expect(nextStep(page)).toBeVisible();
      await expect(nextStep(page)).not.toContainText("Draft a reply");
    }
    await expect(page.getByText(/^Step 3 of 8: Booked$/)).toBeVisible();
  });
});

test.describe("the people on a booking, in Details", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("the client's email changed on one session changes on every session, by address, swapped roles included, after a confirm naming the booking, and emails no one", async ({
    adminRequest,
    adminPage: page,
    fakes,
  }) => {
    const other = stampedAddress("cascade partner");
    const a = await newProject(adminRequest, "Cascade A", { partner: { email: other } });
    const b = await newProject(adminRequest, "Cascade B", {
      email: other,
      serviceType: "engagements-couples",
      partner: { email: a.email },
    });
    const label = stamp("cascade");
    await newBooking(adminRequest, [a, b], label);
    const moved = stampedAddress("cascade new client");
    await page.goto(details(a.id));
    const sent = await sends(fakes);
    const asked = answerConfirm(page);
    await page.locator("#a-email").fill(moved);
    await page.getByRole("button", { name: "Save changes" }).click();
    expect(await asked).toBe(`This changes the client's email on every session of ${label}.`);
    await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
    expect(await readProject(a.id, "email, partner_email")).toEqual({ email: moved, partner_email: other });
    expect(await readProject(b.id, "email, partner_email")).toEqual({ email: other, partner_email: moved });
    expect(await sends(fakes)).toBe(sent);
  });

  test("a new client email on another session's Cc list, or the partner's, is refused, and nothing in that save is written", async ({
    adminRequest,
  }) => {
    const partner = stampedAddress("cascade refused partner");
    const planner = stampedAddress("cascade refused planner");
    const { wedding, engagement, engagementName } = await weddingAndEngagement(adminRequest, "cascade refused", { partner });
    await seedPeople(engagement.id, { cc: [planner] });
    await newBooking(adminRequest, [wedding, engagement], stamp("cascade refused"));
    const before = await Promise.all([wedding, engagement].map((p) => readProject(p.id, "email, partner_email, client_name, guest_count")));
    for (const [email, reason] of [
      [planner, PEOPLE_REFUSALS.ccOn(engagementName)],
      [partner, PEOPLE_REFUSALS.partner],
    ]) {
      const res = await adminRequest.post("/api/admin/update", {
        data: { id: wedding.id, fields: { email, clientName: "E2E Renamed", guestCount: 80 } },
      });
      expect(res.status(), email).toBe(422);
      expect((await res.json()).error, email).toBe(reason);
    }
    expect(
      await Promise.all([wedding, engagement].map((p) => readProject(p.id, "email, partner_email, client_name, guest_count"))),
    ).toEqual(before);
  });

  test("the phone, the client's name and the partner's name stay each session's own", async ({ adminRequest }) => {
    const { wedding, engagement } = await weddingAndEngagement(adminRequest, "own fields", {
      partner: stampedAddress("own fields partner"),
    });
    await newBooking(adminRequest, [wedding, engagement], stamp("own fields"));
    const before = await readProject(engagement.id, "phone, client_name, partner_name");
    const res = await adminRequest.post("/api/admin/update", {
      data: { id: wedding.id, fields: { phone: "202-555-0199", clientName: "E2E Only Here", partnerName: "Sam Only" } },
    });
    expect(res.status()).toBe(200);
    expect(await readProject(wedding.id, "phone, client_name, partner_name")).toEqual({
      phone: "202-555-0199",
      client_name: "E2E Only Here",
      partner_name: "Sam Only",
    });
    expect(await readProject(engagement.id, "phone, client_name, partner_name")).toEqual(before);
  });

  test("Details on a booking session: Included in Silver picked clears its own package, and a package picked clears the included one", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const { wedding, engagement } = await weddingAndEngagement(adminRequest, "details included");
    await patchProject(wedding.id, { package: "Silver" });
    await newBooking(adminRequest, [wedding, engagement], stamp("details included"));
    await page.goto(details(engagement.id));
    const pkg = page.locator("#a-package");
    const save = page.getByRole("button", { name: "Save changes" });
    await pkg.selectOption({ label: "Included in Silver" });
    await save.click();
    await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
    const included = await readProject(engagement.id, "included_in, package");
    expect(included.included_in).toBe("Silver");
    expect(included.package ?? "").toBe("");

    await page.reload();
    await expect(pkg).toHaveValue("included:Silver");
    await pkg.selectOption({ label: "Premium" });
    await save.click();
    await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
    expect(await readProject(engagement.id, "included_in, package")).toEqual({ included_in: null, package: "Premium" });
  });

  test("a new included package on a one-off, or one no other session holds, is refused; an empty one clears a one-off's leftover", async ({
    adminRequest,
  }) => {
    const update = (id: string, fields: Record<string, unknown>) => adminRequest.post("/api/admin/update", { data: { id, fields } });
    const oneOff = await newProject(adminRequest, "Included one-off");
    let res = await update(oneOff.id, { includedIn: "Silver", clientName: "E2E Not Saved" });
    expect(res.status()).toBe(422);
    expect((await res.json()).error).toBe("Pick a package from this booking.");
    expect(await readProject(oneOff.id, "included_in, client_name")).toEqual({ included_in: null, client_name: oneOff.name });

    const { wedding, engagement } = await weddingAndEngagement(adminRequest, "included nobody");
    await patchProject(wedding.id, { package: "Silver" });
    await newBooking(adminRequest, [wedding, engagement], stamp("included nobody"));
    res = await update(engagement.id, { includedIn: "Platinum" });
    expect(res.status()).toBe(422);
    expect((await res.json()).error).toBe("Pick a package from this booking.");
    expect((await readProject(engagement.id, "included_in")).included_in).toBeNull();

    const leftover = await newProject(adminRequest, "Included leftover");
    await patchProject(leftover.id, { included_in: "Silver" });
    res = await update(leftover.id, { includedIn: "" });
    expect(res.status()).toBe(200);
    expect((await readProject(leftover.id, "included_in")).included_in).toBeNull();
  });
});

test.describe("the project page and the board", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("a booking session's header names the booking and lists its sessions in order, its own marked current, keeping the tab; a one-off shows neither", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const { wedding, engagement, weddingName, engagementName } = await weddingAndEngagement(adminRequest, "header");
    const label = stamp("header");
    await newBooking(adminRequest, [wedding, engagement], label);
    await page.goto(details(wedding.id));
    const header = page.locator("h1").locator("xpath=..");
    const toPanel = header.getByRole("link", { name: `Booking: ${label}` });
    await expect(toPanel).toHaveAttribute("href", `/admin/projects/${wedding.id}?tab=details#booking`);
    await toPanel.click();
    await expectLandsUnderMenu(page, panelOf(page));
    const nav = page.getByRole("navigation", { name: `Sessions in ${label}` });
    const links = nav.getByRole("link");
    await expect(links).toHaveCount(2);
    // The engagement comes first, by its date; each link carries its status.
    await expect(links.nth(0)).toContainText(engagementName);
    await expect(links.nth(0)).toContainText("New inquiry");
    await expect(links.nth(1)).toContainText(weddingName);
    await expect(links.nth(1)).toHaveAttribute("aria-current", "page");
    await expect(links.nth(0)).not.toHaveAttribute("aria-current");
    await expect(links.nth(0)).toHaveAttribute("href", `/admin/projects/${engagement.id}?tab=details`);
    await links.nth(0).click();
    await expect(page).toHaveURL(new RegExp(`/admin/projects/${engagement.id}\\?tab=details$`));
    await expect(nav.getByRole("link", { name: new RegExp(`^${escaped(engagementName)}`) })).toHaveAttribute("aria-current", "page");
    // On the Overview, the links carry no tab.
    await page.goto(overview(engagement.id));
    await expect(nav.getByRole("link").nth(1)).toHaveAttribute("href", `/admin/projects/${wedding.id}`);

    const oneOff = await newProject(adminRequest, "Header one-off");
    await page.goto(details(oneOff.id));
    await expect(header.getByRole("link", { name: /^Booking: / })).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: /^Sessions in / })).toHaveCount(0);
    const panel = panelOf(page);
    await expect(panel.getByText("Not part of a booking.")).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Turn into a booking" })).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Add a session" })).toBeVisible();
  });

  test("a group older code made with different people on it is explained in the panel and named on the board; a lone one shows nothing", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const a = await newProject(adminRequest, "Raw group A");
    const b = await newProject(adminRequest, "Raw group B", {
      email: a.email,
      serviceType: "engagements-couples",
      partner: { email: stampedAddress("raw group partner") },
    });
    const label = stamp("raw group");
    await seedBundle([a, b], undefined, label);
    const bName = projectDisplayName({ clientName: b.name, serviceType: "engagements-couples" });
    await page.goto(details(a.id));
    const panel = panelOf(page);
    await expect(panel).toContainText(
      `Grouped with ${bName} before bookings, with a different client or partner, so it isn’t a booking. Make them match in Details, then add them to a booking.`,
    );
    await expect(panel.getByRole("link", { name: bName })).toHaveAttribute("href", `/admin/projects/${b.id}`);
    await page.goto(`/admin/projects?q=${encodeURIComponent(label)}`);
    for (const p of [a, b]) {
      await expect(page.locator(`a[href="/admin/projects/${p.id}"]`).filter({ hasText: label })).toHaveCount(1);
    }

    const lone = await newProject(adminRequest, `Raw lone ${Date.now()}`);
    const loneLabel = stamp("raw lone");
    await seedBundle([lone], undefined, loneLabel);
    await page.goto(details(lone.id));
    await expect(panel.getByText("Not part of a booking.")).toBeVisible();
    await page.goto(`/admin/projects?q=${encodeURIComponent(lone.name)}`);
    const card = page.locator(`a[href="/admin/projects/${lone.id}"]`).filter({ hasText: lone.name });
    await expect(card.first()).toBeVisible();
    await expect(card.filter({ hasText: loneLabel })).toHaveCount(0);
  });

  test("the board names the booking under every session of it, follows a rename, and a search for the name finds every session", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const { wedding, engagement } = await weddingAndEngagement(adminRequest, "board");
    const label = stamp("board");
    const bookingId = await newBooking(adminRequest, [wedding, engagement], label);
    const line = (id: string, name: string) => page.locator(`a[href="/admin/projects/${id}"]`).filter({ hasText: name });
    await page.goto(`/admin/projects?q=${encodeURIComponent(label)}`);
    await expect(page.getByText(/^2 of \d+ projects$/)).toBeVisible();
    for (const p of [wedding, engagement]) await expect(line(p.id, label)).toHaveCount(1);

    const renamed = stamp("board renamed");
    expect((await post(adminRequest, { action: "rename", bookingId, label: renamed })).status()).toBe(200);
    await page.goto(`/admin/projects?q=${encodeURIComponent(renamed)}`);
    await expect(page.getByText(/^2 of \d+ projects$/)).toBeVisible();
    for (const p of [wedding, engagement]) await expect(line(p.id, renamed)).toHaveCount(1);

    // The longest name there is, with nowhere to break: on a phone it wraps
    // inside its line, and the line keeps to the screen.
    const long = `${Date.now()}`.padEnd(BOOKING_LABEL_MAX, "m");
    expect((await post(adminRequest, { action: "rename", bookingId, label: long })).status()).toBe(200);
    await page.setViewportSize(PHONE);
    await page.goto(`/admin/projects?q=${long}`);
    await expect(page.getByText(/^2 of \d+ projects$/)).toBeVisible();
    for (const p of [wedding, engagement]) {
      const whole = (await line(p.id, long).boundingBox())!;
      const name = (await line(p.id, long).getByText(long, { exact: true }).boundingBox())!;
      expect(name.x).toBeGreaterThanOrEqual(whole.x);
      expect(name.x + name.width).toBeLessThanOrEqual(whole.x + whole.width);
      expect(whole.x + whole.width).toBeLessThanOrEqual(PHONE.width);
    }
  });

  test("the panel names the client, the partner and each session's Cc list by session", async ({ adminRequest, adminPage: page }) => {
    const partner = stampedAddress("panel people partner");
    const first = stampedAddress("panel people cc one");
    const second = stampedAddress("panel people cc two");
    const { wedding, engagement, weddingName, engagementName } = await weddingAndEngagement(adminRequest, "panel people", { partner });
    await seedPeople(wedding.id, { cc: [first] });
    await seedPeople(engagement.id, { cc: [second] });
    await newBooking(adminRequest, [wedding, engagement], stamp("panel people"));
    await page.goto(details(wedding.id));
    const people = panelOf(page).getByRole("region", { name: "Who’s on it" });
    await expect(people.getByText(`Client: ${wedding.name} · ${wedding.email}`)).toBeVisible();
    await expect(people.getByText(`Partner: Sam Lane · ${partner}`)).toBeVisible();
    await expect(people.getByText(`Cc on ${weddingName}: ${first}`)).toBeVisible();
    await expect(people.getByText(`Cc on ${engagementName}: ${second}`)).toBeVisible();
  });

  test("each panel action says how it went, and the refreshed page shows the change", async ({ adminRequest, adminPage: page }) => {
    const p = await newProject(adminRequest, "Panel actions");
    const loose = await newProject(adminRequest, "Panel actions loose", { email: p.email, serviceType: "engagements-couples" });
    const elsewhere = await newProject(adminRequest, "Panel actions elsewhere", { email: p.email, serviceType: "family-portraits" });
    const otherLabel = stamp("panel other");
    await newBooking(adminRequest, [elsewhere], otherLabel);
    // A second booking of theirs, so "Join another booking" is still drawn
    // after the first is joined, with its line.
    const spare = await newProject(adminRequest, "Panel actions spare", { email: p.email, serviceType: "maternity" });
    await newBooking(adminRequest, [spare], stamp("panel spare"));
    const panel = panelOf(page);
    const header = page.locator("h1").locator("xpath=..");
    const lineAfter = (button: string) => panel.getByRole("button", { name: button }).locator("xpath=..").getByRole("status");
    const sessions = panel.getByRole("region", { name: "Sessions" });

    // Turn into a booking.
    await page.goto(details(p.id));
    const label = stamp("panel");
    await expect(panel.locator("#booking-make-name")).toHaveValue(projectDisplayName({ clientName: p.name, serviceType: "weddings" }));
    await panel.locator("#booking-make-name").fill(label);
    await panel.getByRole("button", { name: "Turn into a booking" }).click();
    await expect(header.getByRole("link", { name: `Booking: ${label}` })).toBeVisible();
    await expect(lineAfter("Save name")).toHaveText("Saved.");
    const bookingId = String((await groupOf(p.id)).bundle_id);

    // Its name.
    const renamed = stamp("panel renamed");
    await panel.locator("#booking-name").fill(renamed);
    await panel.getByRole("button", { name: "Save name" }).click();
    await expect(header.getByRole("link", { name: `Booking: ${renamed}` })).toBeVisible();
    await expect(lineAfter("Save name")).toHaveText("Saved.");

    // Its notes.
    await panel.locator("#booking-notes").fill("Meet at the north gate.");
    await panel.getByRole("button", { name: "Save notes" }).click();
    await expect(lineAfter("Save notes")).toHaveText("Saved.");
    expect((await readBooking(bookingId))!.notes).toBe("Meet at the north gate.");

    // Add projects: the loose one can be added, the one in another booking can't.
    const looseName = projectDisplayName({ clientName: loose.name, serviceType: "engagements-couples" });
    const elsewhereName = projectDisplayName({ clientName: elsewhere.name, serviceType: "family-portraits" });
    await expect(panel.getByRole("checkbox", { name: new RegExp(`^${escaped(elsewhereName)} · In ${escaped(otherLabel)}$`) })).toBeDisabled();
    await panel.getByRole("checkbox", { name: new RegExp(`^${escaped(looseName)}$`) }).check();
    await panel.getByRole("button", { name: `Add to ${renamed}` }).click();
    await expect(lineAfter(`Add to ${renamed}`)).toHaveText("Added.");
    await expect(sessions.getByRole("link", { name: "Engagement" })).toBeVisible();

    // Join the other booking.
    await panel.locator("#booking-merge").selectOption({ label: otherLabel });
    const asked = answerConfirm(page);
    await panel.getByRole("button", { name: `Join it into ${renamed}` }).click();
    expect(await asked).toBe(
      `Join ${otherLabel} into ${renamed}? Its sessions, contract and payments move here, its notes are added to these, and ${otherLabel} ends.`,
    );
    await expect(lineAfter(`Join it into ${renamed}`)).toHaveText("Joined.");
    await expect(sessions.getByRole("link", { name: "Family Session" })).toBeVisible();
    expect(await membersOf(bookingId)).toEqual([p.id, loose.id, elsewhere.id].sort());

    // Take one out: three sessions and notes, so the booking stays.
    const takeOut = answerConfirm(page);
    await panel.getByRole("button", { name: "Take out Engagement" }).click();
    expect(await takeOut).toBe(`Take Engagement out of ${renamed}? Its mail and files stay with it.`);
    await expect(sessions.getByRole("status")).toHaveText("Taken out.");
    await expect(sessions.getByRole("link", { name: "Engagement" })).toHaveCount(0);
    expect(await membersOf(bookingId)).toEqual([p.id, elsewhere.id].sort());
  });
});

test.describe("next steps and the checklist on a booking's sessions", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("a session added after the booking welcome went out asks for its own short email, which, noted as sent or sent, moves nothing and lets the step go on", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const welcome = EMAIL_TEMPLATES.find((t) => t.id === "booking-welcome")!.name;
    const wedding = await newProject(adminRequest, "Next session", { eventDate: inDays(200) });
    // The booking welcome went out on the wedding yesterday.
    await patchProject(wedding.id, {
      status: "contract-signed",
      documents: [doc("c1", "contract")],
      status_history: [
        { status: "contract-signed", changedAt: `${inDays(-1)}T17:00:00Z`, kind: "note", note: notedAsSent(welcome) },
      ],
    });
    await newBooking(adminRequest, [wedding], stamp("next session"));
    const added = await addSession(adminRequest, wedding, { serviceType: "engagements-couples", status: "contract-signed" });
    expect(added.covered).toBe(true);

    await page.goto(overview(added.id));
    await expect(nextStep(page)).toContainText("Welcome them to this session");
    await expect(nextStep(page).getByRole("link", { name: "Write the email" })).toHaveAttribute(
      "href",
      `/admin/projects/${added.id}?compose=next-session#compose`,
    );
    await nextStep(page).getByRole("button", { name: "Already sent" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Noted as sent." })).toBeVisible();
    await expect(nextStep(page)).not.toContainText("Welcome them to this session");
    const row = (await readProject(added.id, "status, status_history")) as {
      status: string;
      status_history: { note?: string }[];
    };
    expect(row.status).toBe("contract-signed");
    expect(row.status_history.at(-1)?.note).toBe("Your next session noted as sent");

    // Sent from Compose instead, on another session added since.
    const sent = await addSession(adminRequest, wedding, { serviceType: "family-portraits", status: "contract-signed" });
    const res = await compose(adminRequest, sent.id, "next-session", "Your session is on the calendar");
    expect(res.status(), await res.text()).toBe(200);
    expect((await res.json()).moved?.status).toBeUndefined();
    expect((await readProject(sent.id, "status")).status).toBe("contract-signed");
    await page.goto(overview(sent.id));
    await expect(nextStep(page)).toBeVisible();
    await expect(nextStep(page)).not.toContainText("Welcome them to this session");
  });

  test("the review on the checklist: another session's row says which session it comes after until the review is asked, then every session's is done", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const gallerySent = notedAsSent(EMAIL_TEMPLATES.find((t) => t.id === "gallery-delivery")!.name);
    const { wedding, engagement, weddingName } = await weddingAndEngagement(adminRequest, "checklist review");
    for (const p of [wedding, engagement]) {
      await patchProject(p.id, {
        status: "delivered",
        documents: [doc("g1", "gallery")],
        status_history: [{ status: "delivered", changedAt: new Date().toISOString(), kind: "note", note: gallerySent }],
      });
    }
    await newBooking(adminRequest, [wedding, engagement], stamp("checklist review"));
    const review = (p: Page) => checklistItem(p, "Review asked for");

    await page.goto(overview(engagement.id));
    await expect(review(page)).toContainText(": not yet");
    await expect(review(page)).toContainText(`After ${weddingName}`);
    await expect(nextStep(page)).toContainText(`The review comes after ${weddingName}`);
    await page.goto(overview(wedding.id));
    await expect(review(page)).toContainText(": not yet");
    await expect(review(page)).not.toContainText("After");
    await expect(nextStep(page)).toContainText("Ask for a review");

    const noted = await adminRequest.post("/api/admin/update", { data: { id: wedding.id, sent: "review-request" } });
    expect(noted.status(), await noted.text()).toBe(200);
    for (const p of [engagement, wedding]) {
      await page.goto(overview(p.id));
      await expect(review(page), p.name).toContainText(": done");
      await expect(review(page), p.name).not.toContainText("After");
    }
    await page.goto(overview(engagement.id));
    await expect(nextStep(page)).toContainText("Set this one to Complete");
    await expect(nextStep(page)).toContainText(`The review went out on ${weddingName}.`);
  });
});

test.describe("a booking's own contract and retainer on the project pages", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  const link = (path: string) => `https://links.example.com/${path}`;
  // The retainer as the booking stores it, due a month out.
  const retainer = (over: Partial<BookingPayment> = {}): BookingPayment => ({
    id: "r1",
    kind: "retainer",
    label: "Retainer",
    amountCents: 84_000,
    url: link("retainer"),
    dueAt: inDays(30),
    addedAt: new Date().toISOString(),
    ...over,
  });
  const opens = async (page: Page, id: string) => {
    await expect(nextStep(page).getByRole("link", { name: "Open the booking" })).toHaveAttribute("href", openBooking(id).href);
  };

  test("with nothing added the step opens the booking's panel; once both are on it, one session's email settles the other", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const b = await engagementAndWedding(adminRequest, "paper steps", {
      label: stamp("paper steps"),
      wedding: { status: "booked" },
      engagement: { status: "booked" },
    });
    for (const id of [b.wedding.id, b.engagement.id]) {
      await page.goto(overview(id));
      await expect(nextStep(page)).toContainText("Add the contract and retainer");
      await expect(nextStep(page)).toContainText(`They cover all of ${b.label}, and one email sends them both.`);
      await opens(page, id);
    }

    await bookingMoney(b.id, { contract_url: link("contract"), payments: [retainer()] });
    await page.goto(overview(b.engagement.id));
    await expect(nextStep(page)).toContainText("Send the contract and retainer");

    await page.goto(overview(b.wedding.id));
    await nextStep(page).getByRole("button", { name: "Already sent" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Noted as sent." })).toBeVisible();

    await page.goto(overview(b.engagement.id));
    await expect(nextStep(page)).toContainText("Waiting on the signed contract and retainer");
    await expect(nextStep(page)).toContainText(
      `It's due ${formatHumanDate(inDays(30))}. Mark it paid on the booking when it comes in.`,
    );
    await opens(page, b.engagement.id);
  });

  test("a session added once the retainer is paid and before the welcome has no start picked, and the welcome moves it with the rest", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const b = await engagementAndWedding(adminRequest, "paper added", {
      label: stamp("paper added"),
      wedding: { status: "booked" },
      engagement: { status: "booked" },
    });
    await bookingMoney(b.id, { contract_url: link("contract"), payments: [retainer({ paidAt: studioToday() })] });
    await page.goto(details(b.wedding.id));
    const status = panelOf(page).locator("#add-session-status");
    await expect(status).toHaveValue("");
    await expect(status).toHaveAccessibleDescription("Nothing in this booking is confirmed yet, so pick where it starts.");

    const added = await addSession(adminRequest, b.wedding, { serviceType: "family-portraits", status: "booked" });
    expect(added.covered).toBe(false);
    const res = await adminRequest.post("/api/admin/update", { data: { id: b.wedding.id, sent: "booking-welcome" } });
    expect(res.status(), await res.text()).toBe(200);
    for (const id of [b.wedding.id, b.engagement.id, added.id]) {
      expect((await readProject(id, "status")).status, id).toBe("contract-signed");
    }
  });

  test("a session set to Booked after the welcome asks for its own short email, and noting it moves it to Contract signed", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const welcome = EMAIL_TEMPLATES.find((t) => t.id === "booking-welcome")!.name;
    const added = `${inDays(-5)}T17:00:00Z`;
    const b = await engagementAndWedding(adminRequest, "paper welcomed", {
      label: stamp("paper welcomed"),
      wedding: {
        status: "contract-signed",
        status_history: [{ status: "contract-signed", changedAt: `${inDays(-1)}T17:00:00Z`, kind: "note", note: notedAsSent(welcome) }],
      },
      engagement: { status: "booked" },
    });
    await bookingMoney(b.id, {
      contract_url: link("contract"),
      contract_added_at: added,
      payments: [retainer({ addedAt: added, paidAt: inDays(-2) })],
    });
    await page.goto(overview(b.engagement.id));
    await expect(nextStep(page)).toContainText("Welcome them to this session");
    await expect(nextStep(page).getByRole("link", { name: "Write the email" })).toHaveAttribute(
      "href",
      composeOn(b.engagement.id, "next-session"),
    );
    await nextStep(page).getByRole("button", { name: "Already sent" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Noted as sent." })).toBeVisible();
    await expect(nextStep(page)).not.toContainText("Welcome them to this session");
    expect((await readProject(b.engagement.id, "status")).status).toBe("contract-signed");
  });

  test("a contract held as a file on one session counts for both, and taking that session out asks for the contract again", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const b = await engagementAndWedding(adminRequest, "paper held", {
      label: stamp("paper held"),
      wedding: { status: "booked", documents: [doc("c1", "contract")] },
      engagement: { status: "booked" },
    });
    await bookingMoney(b.id, { payments: [retainer()] });
    for (const id of [b.wedding.id, b.engagement.id]) {
      await page.goto(overview(id));
      await expect(nextStep(page)).toContainText("Send the contract and retainer");
    }

    expect(await takeOut(adminRequest, b.wedding)).toBe(false);
    await page.goto(overview(b.engagement.id));
    await expect(nextStep(page)).toContainText("Add the contract");
    await expect(nextStep(page)).toContainText("The retainer is on the booking. One email sends them both.");
    await opens(page, b.engagement.id);
  });

  test("any one of the contract, payments, plan, package, total or credit keeps a booking that's left with one session", async ({
    adminRequest,
  }) => {
    const b = await engagementAndWedding(adminRequest, "paper kept", { label: stamp("paper kept") });
    const none: MoneyColumns = {
      contract_url: null,
      contract_added_at: null,
      payments: [],
      plan: null,
      package_name: null,
      total_cents: null,
      credit_cents: null,
      credit_note: null,
    };
    const each: Partial<MoneyColumns>[] = [
      { contract_url: link("contract") },
      { payments: [retainer()] },
      { plan: "per-session" },
      { package_name: "Silver" },
      { total_cents: 280_000 },
      { credit_cents: 25_000 },
    ];
    for (const column of each) {
      const name = Object.keys(column)[0];
      await bookingMoney(b.id, { ...none, ...column });
      expect(await takeOut(adminRequest, b.engagement), name).toBe(false);
      expect(await readBooking(b.id), name).not.toBeNull();
      expect((await readProject(b.wedding.id, "bundle_id")).bundle_id, name).toBe(b.id);
      await linkProjects(adminRequest, b.id, [b.engagement]);
    }
    // With none of them and no notes, it ends.
    await bookingMoney(b.id, none);
    expect(await takeOut(adminRequest, b.engagement)).toBe(true);
    expect(await readBooking(b.id)).toBeNull();
  });
});

test.describe("a review request's anniversary on a booking", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  const ANNIVERSARY = "Anniversary email";
  const clearedNote = (name: string) => `Anniversary email cleared. The booking's is on ${name}.`;
  const followUpOf = (id: string) => readProject(id, "follow_up_at, follow_up_note");

  test("sent from Compose on the review session: planned from the booking's latest live date, another session's anniversary cleared and noted, a differently noted follow-up kept", async ({
    adminRequest,
  }) => {
    const { wedding, engagement, weddingDate, weddingName, engagementName } = await weddingAndEngagement(adminRequest, "anniversary compose");
    const family = await newProject(adminRequest, "Booking anniversary compose family", {
      email: wedding.email,
      serviceType: "family-portraits",
      eventDate: inDays(300),
    });
    await newBooking(adminRequest, [wedding, engagement, family], stamp("anniversary compose"));
    await patchProject(wedding.id, { status: "delivered" });
    await patchProject(engagement.id, { status: "complete", follow_up_at: inDays(30), follow_up_note: ANNIVERSARY });
    // A later date on a lost session is never the booking's.
    await patchProject(family.id, { status: "lost", follow_up_at: inDays(40), follow_up_note: "Ask about the album" });

    const res = await compose(adminRequest, wedding.id, "review-request", "Would you leave a review?");
    expect(res.status(), await res.text()).toBe(200);
    const { moved } = (await res.json()) as { moved: Record<string, unknown> };
    expect(moved).toMatchObject({
      status: "complete",
      followUpAt: shiftDay(weddingDate!, { months: 11 }),
      followUpNote: ANNIVERSARY,
      anniversaryCleared: [engagementName],
    });
    expect(anniversaryClearedLine(moved.anniversaryCleared as string[])).toBe(`Anniversary email cleared on ${engagementName}.`);
    expect(await followUpOf(engagement.id)).toEqual({ follow_up_at: null, follow_up_note: null });
    expect(await notesOf(engagement.id)).toContain(clearedNote(weddingName));
    expect(await followUpOf(family.id)).toEqual({ follow_up_at: inDays(40), follow_up_note: "Ask about the album" });
  });

  test("before the send Compose says which anniversary it clears, and Already sent clears it and says so", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const gallerySent = notedAsSent(EMAIL_TEMPLATES.find((t) => t.id === "gallery-delivery")!.name);
    const { wedding, engagement, weddingName, engagementName } = await weddingAndEngagement(adminRequest, "anniversary noted");
    await newBooking(adminRequest, [wedding, engagement], stamp("anniversary noted"));
    await patchProject(wedding.id, {
      status: "delivered",
      documents: [doc("g1", "gallery")],
      status_history: [{ status: "delivered", changedAt: new Date().toISOString(), kind: "note", note: gallerySent }],
    });
    await patchProject(engagement.id, { status: "complete", follow_up_at: inDays(30), follow_up_note: ANNIVERSARY });

    await page.goto(`${overview(wedding.id)}?compose=review-request`);
    await expect(page.getByText(`It clears the anniversary email on ${engagementName}.`, { exact: false })).toBeVisible();

    await page.goto(overview(wedding.id));
    await expect(nextStep(page)).toContainText("Ask for a review");
    await nextStep(page).getByRole("button", { name: "Already sent" }).click();
    await expect(page.getByRole("status").filter({ hasText: `Noted as sent. Anniversary email cleared on ${engagementName}.` })).toBeVisible();
    expect(await followUpOf(engagement.id)).toEqual({ follow_up_at: null, follow_up_note: null });
    expect(await notesOf(engagement.id)).toContain(clearedNote(weddingName));
  });

  test("on an undated review session, the anniversary is set on it, eleven months after the earlier dated session", async ({ adminRequest }) => {
    const engagementDate = inDays(100);
    const wedding = await newProject(adminRequest, "Anniversary undated wedding");
    const engagement = await newProject(adminRequest, "Anniversary undated engagement", {
      email: wedding.email,
      serviceType: "engagements-couples",
      eventDate: engagementDate,
    });
    await newBooking(adminRequest, [wedding, engagement], stamp("anniversary undated"));
    await patchProject(wedding.id, { status: "delivered" });
    await patchProject(engagement.id, { status: "complete" });
    const res = await compose(adminRequest, wedding.id, "review-request");
    expect(res.status(), await res.text()).toBe(200);
    expect((await res.json()).moved.followUpAt).toBe(shiftDay(engagementDate, { months: 11 }));
    expect(await followUpOf(wedding.id)).toEqual({ follow_up_at: shiftDay(engagementDate, { months: 11 }), follow_up_note: ANNIVERSARY });
  });

  test("sent from a session that isn't the review session, it's planned from the booking's latest live date and clears the others'", async ({
    adminRequest,
  }) => {
    const { wedding, engagement, weddingDate, engagementName, weddingName } = await weddingAndEngagement(adminRequest, "anniversary other");
    await newBooking(adminRequest, [wedding, engagement], stamp("anniversary other"));
    await patchProject(wedding.id, { status: "planning", follow_up_at: inDays(30), follow_up_note: ANNIVERSARY });
    await patchProject(engagement.id, { status: "delivered" });
    const res = await compose(adminRequest, engagement.id, "review-request");
    expect(res.status(), await res.text()).toBe(200);
    expect((await res.json()).moved).toMatchObject({
      followUpAt: shiftDay(weddingDate!, { months: 11 }),
      anniversaryCleared: [weddingName],
    });
    expect(await followUpOf(engagement.id)).toEqual({ follow_up_at: shiftDay(weddingDate!, { months: 11 }), follow_up_note: ANNIVERSARY });
    expect(await followUpOf(wedding.id)).toEqual({ follow_up_at: null, follow_up_note: null });
    expect(await notesOf(wedding.id)).toContain(clearedNote(engagementName));
  });

  test("with no dated live session nothing is set or cleared, and Compose promises no clearing", async ({ adminRequest, adminPage: page }) => {
    const { wedding, engagement } = await weddingAndEngagement(adminRequest, "anniversary none", { dated: false });
    const lost = await newProject(adminRequest, "Booking anniversary none lost", {
      email: wedding.email,
      serviceType: "family-portraits",
      eventDate: inDays(150),
    });
    await newBooking(adminRequest, [wedding, engagement, lost], stamp("anniversary none"));
    await patchProject(lost.id, { status: "lost" });
    await patchProject(wedding.id, { status: "delivered" });
    await patchProject(engagement.id, { status: "complete", follow_up_at: inDays(30), follow_up_note: ANNIVERSARY });

    await page.goto(`${overview(wedding.id)}?compose=review-request`);
    const line = page.getByText(/^Sending this /);
    await expect(line).toBeVisible();
    await expect(line).not.toContainText("anniversary");

    const res = await compose(adminRequest, wedding.id, "review-request");
    expect(res.status(), await res.text()).toBe(200);
    const { moved } = (await res.json()) as { moved: Record<string, unknown> };
    expect(moved.followUpAt).toBeUndefined();
    expect(moved.anniversaryCleared).toBeUndefined();
    expect(await followUpOf(engagement.id)).toEqual({ follow_up_at: inDays(30), follow_up_note: ANNIVERSARY });
  });

  test("a session whose people were changed by hand never has its anniversary cleared", async ({ adminRequest }) => {
    const { wedding, engagement } = await weddingAndEngagement(adminRequest, "anniversary pair");
    await newBooking(adminRequest, [wedding, engagement], stamp("anniversary pair"));
    await patchProject(wedding.id, { status: "delivered" });
    await patchProject(engagement.id, {
      status: "complete",
      follow_up_at: inDays(30),
      follow_up_note: ANNIVERSARY,
      partner_email: stampedAddress("anniversary pair by hand"),
    });
    const res = await compose(adminRequest, wedding.id, "review-request");
    expect(res.status(), await res.text()).toBe(200);
    const { moved } = (await res.json()) as { moved: Record<string, unknown> };
    expect(moved.followUpNote).toBe(ANNIVERSARY);
    expect(moved.anniversaryCleared).toBeUndefined();
    expect(await followUpOf(engagement.id)).toEqual({ follow_up_at: inDays(30), follow_up_note: ANNIVERSARY });
  });
});

test.describe("the email for a booking's sessions alone", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("next-session is offered only on a booking's session, and refused on a one-off whether sent or noted as sent", async ({
    adminRequest,
    adminPage: page,
    fakes,
  }) => {
    const picker = () => page.getByRole("combobox", { name: "Email template" });
    const oneOff = await newProject(adminRequest, "Next session one-off");
    await page.goto(`${overview(oneOff.id)}?tab=messages`);
    await openComposeBar(page);
    await expect(picker().locator("option", { hasText: "Your next session" })).toHaveCount(0);
    await expect(picker().locator("option", { hasText: "Booking welcome" })).toHaveCount(1);

    const sent = await sends(fakes);
    const res = await compose(adminRequest, oneOff.id, "next-session");
    expect(res.status()).toBe(422);
    expect((await res.json()).error).toBe(BOOKING_REFUSAL.bookingOnly);
    expect(await sends(fakes)).toBe(sent);
    const noted = await adminRequest.post("/api/admin/update", { data: { id: oneOff.id, sent: "next-session" } });
    expect(noted.status()).toBe(422);
    expect((await noted.json()).error).toBe("That email is for a booking's sessions.");
    expect(await notesOf(oneOff.id)).not.toContain("Your next session noted as sent");

    const { wedding, engagement } = await weddingAndEngagement(adminRequest, "next session listed");
    await newBooking(adminRequest, [wedding, engagement], stamp("next session listed"));
    await page.goto(`${overview(engagement.id)}?tab=messages`);
    await openComposeBar(page);
    await expect(picker().locator("option", { hasText: "Your next session" })).toHaveCount(1);
  });
});

// The store failing partway, or lacking what a press needs.
test("a store without the bookings functions answers 503 and writes nothing more", async () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const [made] = await runScript<PressResult[]>("press-booking", {
    projects: [{ id, email: "avery@example.com", client_name: "Avery Lane", service_type: "weddings", status: "planning" }],
    bookings: [],
    docs: [],
    presses: [{ body: { action: "create", projectId: id, label: "Avery's sessions" }, noFunctions: true }],
  } satisfies PressInput);
  expect(made).toMatchObject({ status: 503, answer: { error: BOOKING_REFUSAL.sqlMissing } });
  expect(made.wrote.map((w) => w.what)).toEqual(["join_booking"]);
});

test.describe("a booking's writes and reads going wrong", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("a session that can't be written leaves the booking just made, and adding it again puts it there", async ({
    adminRequest,
  }) => {
    const wedding = await newProject(adminRequest, "Booking half made", { serviceType: "weddings" });
    const label = stamp("half made");
    const add = {
      action: "add-session",
      projectId: wedding.id,
      serviceType: "newborn",
      pkg: { kind: "none" },
      status: "planning",
    };
    let answer!: Awaited<ReturnType<typeof post>>;
    const refusedOne = await refusing("POST rpc/add_booking_session", 1, async () => {
      answer = await post(adminRequest, { ...add, label });
    });
    expect(refusedOne).toBe(true);
    expect(answer.status()).toBe(500);
    expect(await answer.json()).toEqual({ error: "Couldn't save. Try again." });
    const bookingId = String((await groupOf(wedding.id)).bundle_id);
    expect((await readBooking(bookingId))!.label).toBe(label);
    expect(await membersOf(bookingId)).toEqual([wedding.id]);
    expect(await notesOf(wedding.id)).toContain(`Made into the booking ${label}.`);

    const again = await post(adminRequest, { ...add, label: "Another name" });
    expect(again.status()).toBe(200);
    const { id } = (await again.json()) as { id: string };
    expect(await membersOf(bookingId)).toEqual([wedding.id, id].sort());
    expect((await readBooking(bookingId))!.label).toBe(label);
  });

  test("two presses of Turn into a booking at once make one, and the other is told it's in one", async ({
    adminRequest,
  }) => {
    const wedding = await newProject(adminRequest, "Booking twice at once", { serviceType: "weddings" });
    const answers = await Promise.all(
      ["twice one", "twice two"].map((tag) =>
        post(adminRequest, { action: "create", projectId: wedding.id, label: stamp(tag) }),
      ),
    );
    expect(answers.map((a) => a.status()).sort()).toEqual([200, 409]);
    const lost = answers.find((a) => a.status() === 409)!;
    expect(await lost.json()).toEqual({ error: BOOKING_REFUSAL.inBooking });
    const { bookingId } = (await answers.find((a) => a.status() === 200)!.json()) as { bookingId: string };
    expect((await groupOf(wedding.id)).bundle_id).toBe(bookingId);
  });

  test("a booking welcome whose booking can't be read still goes, and says the other sessions weren't moved", async ({
    adminRequest,
    fakes,
  }) => {
    const { wedding, engagement } = await weddingAndEngagement(adminRequest, "welcome unread");
    await patchProject(wedding.id, { status: "contract-signed", documents: [doc("c1", "contract")] });
    await newBooking(adminRequest, [wedding, engagement], stamp("welcome unread"));
    const before = await sends(fakes);
    let answer!: Awaited<ReturnType<typeof compose>>;
    const refusedOne = await refusing(
      "GET bookings",
      1,
      async () => {
        answer = await compose(adminRequest, wedding.id, "booking-welcome", "You're booked");
      },
      // The read of the booking whole, not the thread's lighter one.
      "aiResults:ai_results",
    );
    expect(refusedOne).toBe(true);
    expect(answer.status()).toBe(200);
    expect(await answer.json()).toMatchObject({
      sent: true,
      notMoved: expect.arrayContaining(["the booking's other sessions"]),
    });
    expect(await sends(fakes)).toBe(before + 1);
    expect((await readProject(engagement.id, "status")).status).not.toBe("booked");
  });
});
