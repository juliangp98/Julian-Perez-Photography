import { test, expect } from "@playwright/test";
import { bookingContact, bookingStepContext, contactOn, type BookingSession, type BookingView } from "../../src/lib/bookings";
import { UNREAD, type DateCheck, type DateClash } from "../../src/lib/date-check";
import { formatHumanDate, shiftDay } from "../../src/lib/field-format";
import { ANNIVERSARY_NOTE } from "../../src/lib/follow-up";
import { ownerNextStep, type NextStepContext, type NextStepProject } from "../../src/lib/next-step";

// The owner's next step where it turns on a day, another project's date or the
// project's follow-up (src/lib/next-step.ts), given to the rule directly. The
// page and the board are in next-step.spec.ts and project-page.spec.ts. No
// server and no store.

const TODAY = "2027-03-10";
const inDays = (days: number) => shiftDay(TODAY, { days });
const at = (day: string) => `${day}T17:00:00Z`;
const project = (over: Partial<NextStepProject> = {}): NextStepProject => ({
  id: "p1",
  serviceType: "family-portraits",
  clientName: "Avery Example",
  email: "avery@example.com",
  ...over,
});
const step = (p: NextStepProject, sent: string[] = [], ctx: Partial<NextStepContext> = {}) =>
  ownerNextStep(p, {
    today: TODAY,
    sent: new Map(sent.map((id) => [id, inDays(-1)])),
    questionnaire: false,
    ...ctx,
  });
const composeOn = (template: string) => `/admin/projects/p1?compose=${template}#compose`;

const wedding: DateClash = { id: "o1", name: "The Lane wedding", blocks: true, kind: "booked" };
const taken = (...on: DateClash[]): DateCheck => ({ state: "taken", blocks: on.some((c) => c.blocks), on, theirs: [] });
const GONE = taken(wedding);
// Someone else on the date without having it for good.
const NOT_GONE: [string, DateCheck | undefined][] = [
  ["no check given", undefined],
  ["a check that failed", UNREAD],
  ["nobody on it", { state: "free", blocks: false, on: [], theirs: [] }],
  ["a wedding only held", taken({ id: "o1", name: "The Lane wedding", blocks: true, kind: "held", first: "Sam", until: inDays(5) })],
  ["a short session booked", taken({ ...wedding, blocks: false })],
];

test.describe("the prep email", () => {
  const PREP = { title: "Send the session prep", action: { label: "Write the email", href: composeOn("session-prep") } };
  const prep = "session-prep" as const;
  const contracted = { statusHistory: [{ status: "contract-signed" }] };

  test("in Scheduled, from 21 to 8 days before the shoot, both included, until it's sent", () => {
    for (const [days, title] of [
      [22, "Shoot in 22 days"],
      [21, PREP.title],
      [8, PREP.title],
      [7, "Send the week-of email"],
    ] as const) {
      const p = project({ ...contracted, status: "scheduled", eventDate: inDays(days) });
      expect(step(p, [], { prep }).title, `${days} days`).toBe(title);
      expect(step(p, ["session-prep"], { prep }).title, `${days} days, sent`).toBe(
        days > 7 ? `Shoot in ${days} days` : title,
      );
      // No email fits: the step it had before.
      expect(step(p).title, `${days} days, none fits`).toBe(days > 7 ? `Shoot in ${days} days` : title);
    }
    const p = project({ ...contracted, status: "scheduled", eventDate: inDays(8) });
    expect(step(p, [], { prep })).toEqual({ ...PREP, detail: "The shoot is in 8 days.", once: "session-prep" });
    // No reminder is waited for here: the questionnaire's own steps are past.
    expect(step(p, [], { prep, questionnaire: true }).title).toBe(PREP.title);
    // A date that isn't one day has no window.
    expect(step({ ...p, eventDate: "Spring 2027" }, [], { prep }).title).toBe("Set the shoot date");
  });

  test("in Planning, before the timeline, and after a questionnaire's first reminder", () => {
    const planning = (days: number, over: Partial<NextStepProject> = {}) =>
      project({ ...contracted, status: "planning", eventDate: inDays(days), ...over });
    const timeline = { documents: [{ type: "timeline" }] };
    const answers = { questionnaireSnapshot: "Names: Avery" };
    for (const days of [22, 21, 8, 7]) {
      const inWindow = days <= 21 && days >= 8;
      const why = `${days} days`;
      const waiting = "Waiting on the questionnaire";
      // Not back: the reminder first, then the prep, then waiting again.
      const asked = { prep, questionnaire: true };
      expect(step(planning(days), [], asked).title, `${why}, not reminded`).toBe(waiting);
      expect(step(planning(days), ["questionnaire-reminder"], asked).title, `${why}, reminded`).toBe(
        inWindow ? PREP.title : waiting,
      );
      const both = step(planning(days), ["questionnaire-reminder", "session-prep"], asked);
      expect(both, `${why}, both sent`).toMatchObject({ title: waiting, detail: "A reminder went out." });
      // Back, or a service with none: before either timeline step.
      for (const [over, after] of [
        [{ serviceType: "weddings" }, "Add the timeline"],
        [timeline, "Send the timeline details"],
      ] as const) {
        const next = inWindow ? PREP.title : after;
        expect(step(planning(days, over), [], { prep }).title, `${why}, no form`).toBe(next);
        expect(step(planning(days, { ...over, ...answers }), [], asked).title, `${why}, answers in`).toBe(next);
        expect(step(planning(days, over), ["session-prep"], { prep }).title, `${why}, sent`).toBe(after);
      }
    }
  });

  test("in Planning, a session with no timeline waits for its prep email, then its week-of", () => {
    const planning = (days: number | null, serviceType?: string) =>
      project({ ...contracted, status: "planning", serviceType, eventDate: days === null ? undefined : inDays(days) });
    for (const service of ["weddings", "wedding-films", "family-celebrations", "cultural-milestones", "corporate-community-events", "concerts-performances"]) {
      expect(step(planning(30, service), [], { prep }).title, service).toBe("Add the timeline");
    }
    for (const service of ["family-portraits", "newborn", "engagements-couples", "corporate-headshots"]) {
      for (const [days, title] of [
        [30, "Shoot in 30 days"],
        [21, PREP.title],
        [8, PREP.title],
        [7, "Send the week-of email"],
      ] as const) {
        expect(step(planning(days, service), [], { prep }).title, `${service}, ${days} days`).toBe(title);
      }
      expect(step(planning(14, service), ["session-prep"], { prep }).title, service).toBe("Shoot in 14 days");
      expect(step(planning(null, service), [], { prep }).title, service).toBe("Set the shoot date");
    }
    // One he made all the same still goes out.
    expect(step({ ...planning(30, "newborn"), documents: [{ type: "timeline" }] }, [], { prep }).title).toBe(
      "Send the timeline details",
    );
  });

  test("a surprise proposal's is its plan, and each waits behind a booking left open and an answer", () => {
    const p = project({ ...contracted, status: "scheduled", eventDate: inDays(14) });
    expect(step(p, [], { prep: "surprise-plan" })).toEqual({
      title: "Send the proposal plan",
      detail: "The shoot is in 14 days.",
      action: { label: "Write the email", href: composeOn("surprise-plan") },
      once: "surprise-plan",
    });
    // The other template sent doesn't settle this one.
    expect(step(p, ["session-prep"], { prep: "surprise-plan" }).title).toBe("Send the proposal plan");
    for (const status of ["planning", "scheduled"]) {
      const open = {
        ...p,
        status,
        statusHistory: [{ status: "booked" }],
        documents: [{ type: "contract" }, { type: "invoice" }],
      };
      expect(step(open, ["contract-deposit"], { prep }).title, status).toBe("Waiting on the signed contract and retainer");
      expect(step({ ...p, status, lastInAt: at(inDays(-1)) }, [], { prep }).title, status).toBe("Answer Avery");
    }
    // No other status offers it.
    for (const status of ["booked", "contract-signed", "shot"]) {
      expect(step({ ...p, status }, ["booking-welcome"], { prep }).action?.href, status).not.toContain("session-prep");
    }
  });
});

test("a lost lead is offered a check-in either way, and says when its date is gone", () => {
  const lost = project({ status: "lost", eventDate: inDays(80) });
  const checkIn = { label: "Write a check-in", href: composeOn("re-engagement") };
  expect(step(lost, [], { date: GONE })).toMatchObject({
    title: "Closed as lost",
    detail: "Another booking has this date now.",
    action: checkIn,
  });
  for (const [why, date] of NOT_GONE) {
    expect(step(lost, [], { date }), why).toMatchObject({
      detail: "If the date is still open, a check-in can bring them back.",
      action: checkIn,
    });
  }
  expect(step(lost, ["re-engagement"], { date: GONE }).detail).toBe("A check-in went out. If they write back, it shows here.");
  // Their day itself still counts; once it's behind, nothing is said of it.
  expect(step({ ...lost, eventDate: TODAY }, [], { date: GONE }).detail).toBe("Another booking has this date now.");
  for (const date of [GONE, undefined]) {
    const past = step({ ...lost, eventDate: inDays(-1) }, [], { date });
    expect(past).toMatchObject({ title: "Closed as lost", action: checkIn });
    expect(past.detail).toBeUndefined();
  }
});

test("an ended hold says when another booking has the date, with the same thing to do", () => {
  const until = inDays(-2);
  const p = project({ status: "proposal-sent", eventDate: inDays(80), holdUntil: until });
  const gone = step(p, ["proposal"], { date: GONE });
  expect(gone).toEqual({
    title: "The date hold ended",
    detail: `It ran until ${formatHumanDate(until)}, and another booking has the date now.`,
    action: { label: "Write a follow-up", href: composeOn("proposal-follow-up") },
    handled: `hold:${until}`,
  });
  for (const [why, date] of NOT_GONE) {
    expect(step(p, ["proposal"], { date }), why).toEqual({
      ...gone,
      detail: `It ran until ${formatHumanDate(until)}. Follow up, or let the date go.`,
    });
  }
});

test.describe("a quote's follow-up", () => {
  const FOLLOW = "Follow up on the quote";
  const WAITING = "Waiting on Avery's answer";
  const quote = (over: Partial<NextStepProject> = {}) =>
    step(project({ status: "proposal-sent", followUpAt: inDays(-1), followUpNote: FOLLOW, ...over }), ["proposal"]).title;

  test("shows once it's due, whatever its words", () => {
    for (const followUpNote of [FOLLOW, "Call about the album", undefined]) {
      expect(quote({ followUpNote }), String(followUpNote)).toBe(FOLLOW);
      expect(quote({ followUpNote, followUpAt: TODAY }), String(followUpNote)).toBe(FOLLOW);
      expect(quote({ followUpNote, followUpAt: inDays(1) }), String(followUpNote)).toBe(WAITING);
    }
  });

  test("counts its days again from an answer to them, unless it's in his own words", () => {
    // Set six days before it was due; since then they wrote and he answered.
    const wrote = { lastInAt: at(inDays(-3)), lastOutAt: at(inDays(-2)) };
    expect(quote(wrote)).toBe(WAITING);
    expect(quote({ ...wrote, followUpNote: "Call about the album" })).toBe(FOLLOW);
  });

  test("waits behind a snoozed message on any session of a booking, and comes back once that's marked handled", () => {
    const wrote = at(inDays(-2));
    const read = (mark: string) => {
      const contact = bookingContact(
        [
          { id: "p1", status: "proposal-sent" },
          { id: "p2", status: "proposal-sent", lastInAt: wrote, todayDismissed: { [`reply:${wrote}`]: mark } },
        ],
        TODAY,
      )!;
      return quote({ booking: contactOn("p1", contact, "Engagement") });
    };
    expect(read(inDays(2))).toBe(WAITING);
    expect(read("handled")).toBe(FOLLOW);
  });
});

test.describe("all done", () => {
  const ASKED = ["review-request", "referral-ask", "gallery-delivery"];
  const complete = (over: Partial<NextStepProject> = {}) => project({ status: "complete", eventDate: inDays(-330), ...over });
  const anniversary = (day: string) => ({ followUpAt: day, followUpNote: ANNIVERSARY_NOTE });
  const AHEAD = { title: "All done", detail: "The anniversary email is there when the date comes around." };
  const DUE = {
    title: "Send the anniversary email",
    action: { label: "Write the email", href: composeOn("anniversary") },
    once: "anniversary",
  };

  test("promises the anniversary email only while its follow-up is ahead, and asks for it once it's due", () => {
    expect(step(complete(anniversary(inDays(1))), ASKED)).toEqual(AHEAD);
    for (const day of [TODAY, inDays(-9)]) expect(step(complete(anniversary(day)), ASKED), day).toEqual(DUE);
    // None set, or one that's about something else.
    for (const none of [{}, { followUpNote: ANNIVERSARY_NOTE }, { followUpAt: inDays(1), followUpNote: "Ask about prints" }]) {
      expect(step(complete(none), ASKED), JSON.stringify(none)).toEqual({ title: "All done" });
    }
  });

  test("the referral ask comes before it, due or not", () => {
    for (const day of [inDays(1), TODAY]) {
      expect(step(complete(anniversary(day)), ["review-request"]).title, day).toBe("Ask for a referral");
    }
  });

  test("on a booking, the session that holds it reads the same and the other names that session", () => {
    const session = (id: string, over: Partial<BookingSession>): BookingSession => ({
      id,
      email: "avery@example.com",
      status: "complete",
      serviceType: "family-portraits",
      createdAt: at(inDays(-400)),
      ...over,
    });
    const read = (day?: string) => {
      const sessions = [
        session("p1", { projectName: "Spring session", eventDate: inDays(-330), ...(day ? anniversary(day) : {}) }),
        session("p2", { projectName: "Fall session", eventDate: inDays(-340) }),
      ];
      const asks = new Map(ASKED.map((t) => [t, inDays(-300)]));
      const view: BookingView = {
        booking: { id: "b1", label: "The Example sessions", notes: "", createdAt: at(inDays(-400)) },
        sessions,
        sent: new Map([["p1", asks]]),
      };
      return sessions.map((s) =>
        step(complete(s), ASKED, { booking: bookingStepContext(s, view) }),
      );
    };
    const other = { title: "All done", detail: "The anniversary email is on Spring session." };
    expect(read(inDays(1))).toEqual([AHEAD, other]);
    expect(read(TODAY)).toEqual([DUE, other]);
    expect(read()).toEqual([{ title: "All done" }, { title: "All done" }]);
  });
});
