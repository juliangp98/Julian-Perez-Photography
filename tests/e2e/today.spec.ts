import type { APIRequestContext, Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { test, expect, hasTestStore } from "./support/fixtures";
import {
  addMessage,
  newProject as createProject,
  patchProject,
  readProject,
  stampedAddress,
  testStore,
  type NewProjectOptions,
} from "./support/test-store";
import { bookingMoney, newBooking } from "./support/bookings";
import {
  bookingContact,
  bookingTodayOn,
  contactOn,
  type BookingMoney,
  type BookingPayment,
  type BookingSession,
} from "../../src/lib/bookings";
import { groupTodayRows, morningEmail, todayRows, type TodayProject, type TodayServiceTerms } from "../../src/lib/today";
import {
  dayAgo,
  eventDay,
  eventMonthYear,
  formatEventDate,
  formatHumanDate,
  shiftDay,
  studioDayOf,
  studioToday,
} from "../../src/lib/field-format";
import { autoProjectName } from "../../src/lib/project-name";
import { GMAIL_AUTOMATIC_DETAIL } from "../../src/lib/email/gmail-match";
import { SITE_URL } from "../../src/lib/site-settings-data";

// The Today list on the projects board (src/lib/today.ts): what needs the
// owner now, worked out from the projects with rules, and the morning email
// built from the same rows. The rules are checked directly; the board against
// the test store, where each row can be marked handled or snoozed.

const TODAY = "2026-11-25";
const terms = (questionnaire = true, turnaroundDays?: number) => (): TodayServiceTerms => ({
  questionnaire,
  turnaroundDays,
});
const one = (p: Partial<TodayProject>, t = terms()) =>
  todayRows([{ id: "p", name: "Test project", ...p }], TODAY, t);

test("a follow-up that's due shows, and one later doesn't", () => {
  expect(one({ followUpAt: "2026-11-25", followUpNote: "Follow up on the proposal" })).toMatchObject([
    { rule: "follow-up", reason: "Follow up on the proposal (due today)" },
  ]);
  expect(one({ followUpAt: "2026-11-20" })[0].reason).toBe("Follow up (due November 20, 2026)");
  expect(one({ followUpAt: "2026-11-26" })).toEqual([]);
});

test("a follow-up that's settled, or waits behind their message, has no row, and one counted again carries the stored day", () => {
  const quote = { status: "proposal-sent", followUpAt: "2026-11-20", followUpNote: "Follow up on the quote" };
  expect(one({ ...quote, status: "booked" })).toEqual([]);
  expect(one({ ...quote, lastInAt: "2026-11-23T15:00:00Z" }).map((r) => r.rule)).toEqual(["reply"]);
  // They wrote on the 16th and he answered on the 17th: due six days from
  // then, while a change is still checked against the day that's stored.
  const again = { ...quote, lastInAt: "2026-11-16T15:00:00Z", lastOutAt: "2026-11-17T15:00:00Z" };
  expect(one(again)).toMatchObject([
    {
      rule: "follow-up",
      key: "follow-up:2026-11-23",
      reason: "Follow up on the quote (due November 23, 2026)",
      due: "2026-11-23",
      followUp: { at: "2026-11-20", note: "Follow up on the quote" },
    },
  ]);
  // One in his own words is never moved or hidden.
  expect(one({ ...again, status: "booked", followUpNote: "Call about the album" })).toMatchObject([
    { due: "2026-11-20", followUp: { at: "2026-11-20", note: "Call about the album" } },
  ]);
});

test("a client who wrote last shows until answered", () => {
  const rows = one({ status: "proposal-sent", clientName: "Avery Example", lastInAt: "2026-11-23T15:00:00Z", lastOutAt: "2026-11-20T15:00:00Z" });
  expect(rows).toMatchObject([{ rule: "reply", reason: "Avery wrote 2 days ago, not answered yet" }]);
  expect(one({ status: "proposal-sent", lastInAt: "2026-11-20T15:00:00Z", lastOutAt: "2026-11-23T15:00:00Z" })).toEqual([]);
  // A new inquiry's answer is the inquiry reply; later, Compose opens on no template.
  expect(rows[0].action.href).toBe("/admin/projects/p?tab=messages#compose");
  expect(one({ status: "new-inquiry", lastInAt: "2026-11-23T15:00:00Z" })[0].action.href).toBe(
    "/admin/projects/p?compose=inquiry-reply#compose",
  );
  // Answered outside the site (the inquiry, or an earlier message, marked
  // handled), or booked by phone (a contract on it): a plain reply.
  expect(
    one({
      status: "new-inquiry",
      lastInAt: "2026-11-23T15:00:00Z",
      todayDismissed: { "reply:2026-11-20T15:00:00Z": "handled" },
    })[0].action.href,
  ).toBe("/admin/projects/p?tab=messages#compose");
  expect(
    one({ status: "new-inquiry", lastInAt: "2026-11-23T15:00:00Z", documents: [{ type: "contract", uploadedBy: "julian" }] })[0]
      .action.href,
  ).toBe("/admin/projects/p?tab=messages#compose");
  expect(
    one({ status: "new-inquiry", lastInAt: "2026-11-23T15:00:00Z", todayDismissed: { inquiry: "handled" } })[0].action.href,
  ).toBe("/admin/projects/p?tab=messages#compose");
  // An evening message counts on the studio's day it was sent.
  expect(one({ status: "proposal-sent", lastInAt: "2026-11-25T02:30:00Z" })).toMatchObject([
    { rule: "reply", reason: "The client wrote yesterday, not answered yet", due: "2026-11-24" },
  ]);
});

test("a new inquiry nobody answered shows at any age, due from the day it came", () => {
  expect(one({ status: "new-inquiry" })).toMatchObject([{ rule: "inquiry", action: { label: "Draft a reply" } }]);
  expect(one({ status: "new-inquiry", lastOutAt: "2026-11-24T10:00:00Z" })).toEqual([]);
  // Booked by phone (a contract on it): nothing to reply to.
  expect(one({ status: "new-inquiry", documents: [{ type: "contract", uploadedBy: "julian" }] })).toEqual([]);
  expect(one({ status: "new-inquiry", createdAt: "2026-11-01T12:00:00Z" })).toMatchObject([
    { rule: "inquiry", reason: "New inquiry 3 weeks ago, not answered yet", due: "2026-11-01" },
  ]);
  // The oldest wait comes first: the inquiry before a follow-up due yesterday.
  const rows = todayRows(
    [
      { id: "a", name: "A follow-up", followUpAt: "2026-11-24" },
      { id: "b", name: "B inquiry", status: "new-inquiry", createdAt: "2026-11-01T12:00:00Z" },
    ],
    TODAY,
    terms(),
  );
  expect(rows.map((r) => r.rule)).toEqual(["inquiry", "follow-up"]);
});

test("an expired hold shows for a lead, not once they've booked", () => {
  expect(one({ status: "proposal-sent", holdUntil: "2026-11-20" })).toMatchObject([
    { rule: "hold", reason: "Date hold ended November 20, 2026, not booked" },
  ]);
  expect(one({ status: "booked", holdUntil: "2026-11-20" })).toEqual([]);
  expect(one({ status: "proposal-sent", holdUntil: "2026-11-25" })).toEqual([]);
  // A yes (the contract added) before the status moved.
  expect(
    one({ status: "proposal-sent", holdUntil: "2026-11-20", documents: [{ type: "contract", uploadedBy: "julian" }] }),
  ).toEqual([]);
});

test("an unpaid invoice due within a week shows; a paid or later one doesn't", () => {
  const invoice = (dueAt: string, paidAt?: string) => ({ id: "i1", type: "invoice", label: "Retainer", dueAt, paidAt });
  expect(one({ status: "booked", documents: [invoice("2026-12-01")] })[0].reason).toBe("Retainer due December 1, 2026");
  expect(one({ status: "booked", documents: [invoice("2026-11-20")] })[0].reason).toBe("Retainer overdue since November 20, 2026");
  expect(one({ status: "booked", documents: [invoice("2026-12-03")] })).toEqual([]);
  expect(one({ status: "booked", documents: [invoice("2026-11-20", "2026-11-19")] })).toEqual([]);
  // Handled while it was coming due, it still shows once it's overdue.
  const late = { status: "booked", documents: [invoice("2026-11-20")] };
  expect(one({ ...late, todayDismissed: { "invoice:i1:2026-11-20:due": "handled" } })).toHaveLength(1);
  expect(one({ ...late, todayDismissed: { "invoice:i1:2026-11-20:overdue": "handled" } })).toEqual([]);
});

test("each unpaid invoice's reminder names that invoice, on a one-off too", () => {
  const rows = one({
    status: "booked",
    documents: [
      { id: "i1", type: "invoice", label: "Retainer", dueAt: "2026-11-20" },
      { id: "i2", type: "invoice", label: "Balance", dueAt: "2026-12-01" },
      // An entry from before ids were stored: the email picks the usual one.
      { type: "invoice", label: "Album", dueAt: "2026-12-02" },
    ],
  });
  expect(rows.map((r) => [r.reason, r.action.label, r.action.href])).toEqual([
    [
      "Retainer overdue since November 20, 2026",
      "Send a reminder",
      "/admin/projects/p?compose=payment-reminder&pay=i1#compose",
    ],
    ["Balance due December 1, 2026", "Send a reminder", "/admin/projects/p?compose=payment-reminder&pay=i2#compose"],
    ["Album due December 2, 2026", "Send a reminder", "/admin/projects/p?compose=payment-reminder#compose"],
  ]);
});

test("a booked shoot two weeks out with no questionnaire shows", () => {
  expect(one({ status: "booked", eventDate: "2026-12-05" })[0].reason).toBe("Shoot in 10 days, no questionnaire yet");
  expect(one({ status: "booked", eventDate: "2026-12-05", questionnaireSnapshot: "{}" })).toEqual([]);
  expect(one({ status: "booked", eventDate: "2026-12-15" })).toEqual([]);
  expect(one({ status: "proposal-sent", eventDate: "2026-12-05" })).toEqual([]);
  // A service with no questionnaire has nothing to chase.
  expect(one({ status: "booked", eventDate: "2026-12-05" }, terms(false))).toEqual([]);
  expect(one({ status: "booked", eventDate: "2026-11-26" })[0].reason).toBe("Shoot tomorrow, no questionnaire yet");
  // An older free-text date still counts; one without a year can't be placed.
  expect(one({ status: "booked", eventDate: "12/05/2026" })[0]).toMatchObject({
    reason: "Shoot in 10 days, no questionnaire yet",
    key: "questionnaire:2026-12-05",
  });
  expect(one({ status: "booked", eventDate: "Dec 5" })).toEqual([]);
});

test("an event date counts only when it names one day", () => {
  for (const [text, day] of [
    ["2026-12-05", "2026-12-05"],
    ["12/05/2026", "2026-12-05"],
    ["Aug 15, 2027", "2027-08-15"],
    ["15 Aug 2027", "2027-08-15"],
    ["Sunday, August 15th, 2027", "2027-08-15"],
    ["June 6,2026", "2026-06-06"],
    ["June 6, 2026.", "2026-06-06"],
    ["June 6, 2026. ", "2026-06-06"],
    ["Sat., June 6, 2026", "2026-06-06"],
    ["Jun 6 , 2026", "2026-06-06"],
  ]) {
    expect(eventDay(text), text).toBe(day);
  }
  for (const text of [
    "Nov 20-21, 2026",
    "Nov 20-21,2026",
    "Oct 10-11, 2026",
    "Fall 2027",
    "TBD 2027",
    "May or June 2027",
    "June 2027",
    "2027",
    "2027-06",
    "6/5/27",
    "Feb 30, 2027",
    "0026-06-06",
    "06/06/0026",
    // A hedge, or a weekday that isn't the date's.
    "TBD June 6, 2027",
    "Before June 6, 2026",
    "Saturday, August 15th, 2027",
  ]) {
    expect(eventDay(text), text).toBe("");
  }
  // Shown as typed when it isn't one day; read for search by month and year.
  expect(formatEventDate("Fall 2027")).toBe("Fall 2027");
  expect(formatEventDate("June 6th, 2026")).toBe("June 6, 2026");
  expect(formatEventDate("2026-06-06", { month: "short" })).toBe("Jun 6, 2026");
  expect(eventMonthYear("June 2027")).toEqual({ month: 6, year: 2027 });
  expect(eventMonthYear("Fall 2027")).toEqual({ month: null, year: 2027 });
  expect(eventMonthYear("Nov 20-21, 2026")).toEqual({ month: null, year: 2026 });
  expect(eventMonthYear("TBD")).toBeNull();
  expect(eventMonthYear("June,2027")).toEqual({ month: 6, year: 2027 });
  expect(eventMonthYear("Sept. 2027.")).toEqual({ month: 9, year: 2027 });
  // A project's automatic name carries the day only when there is one.
  const named = (eventDate: string) => autoProjectName({ clientName: "Jane Doe", serviceType: "weddings", eventDate });
  for (const text of ["Fall 2027", "Nov 20-21, 2026", "TBD June 6, 2027"]) {
    expect(named(text), text).not.toContain(" on ");
  }
  expect(named("Saturday, June 6th, 2026")).toMatch(/ on 6\/6\/2026$/);
  // A range isn't a shoot day: no editing row from a guessed date.
  expect(one({ status: "editing", eventDate: "Nov 20-21, 2026" }, terms(true, 30))).toEqual([]);
});

test("editing past the service's turnaround shows", () => {
  expect(one({ status: "editing", eventDate: "2026-10-01" }, terms(true, 28))[0].reason).toBe(
    "Gallery was due October 29, 2026 (28-day turnaround)",
  );
  expect(one({ status: "editing", eventDate: "2026-11-01" }, terms(true, 28))).toEqual([]);
  // Without a turnaround set, there's nothing to measure.
  expect(one({ status: "editing", eventDate: "2026-10-01" })).toEqual([]);
});

test("a film project's row names the full film, a Solo Hybrid's names neither, and one with everything on has none", () => {
  const own = (...types: string[]) => types.map((type) => ({ type, uploadedBy: "julian" }));
  const film = { status: "editing", eventDate: "2026-09-20", serviceType: "wedding-films", package: "Story Film" };
  const both = { ...film, package: "Solo Hybrid" };
  const photos = { ...film, serviceType: "weddings", package: "Silver" };
  const at = (p: Partial<TodayProject>, ...types: string[]) => one({ ...p, documents: own(...types) }, terms(false, 60));
  const due = "was due November 19, 2026 (60-day turnaround)";
  expect(at(film)).toEqual([
    {
      projectId: "p",
      projectName: "Test project",
      rule: "editing",
      key: "editing:2026-09-20",
      reason: `Full film ${due}`,
      due: "2026-11-19",
      action: { label: "Open", href: "/admin/projects/p" },
    },
  ]);
  expect(at(photos)[0].reason).toBe(`Gallery ${due}`);
  // Which of the two is out isn't said, since an emailed one doesn't show here.
  for (const on of [[], ["gallery"], ["film"], ["highlights", "highlight-film"]]) {
    expect(at(both, ...on).map((r) => r.reason), on.join()).toEqual([`Delivery ${due}`]);
  }
  // A first look, a client's own upload or a kind it doesn't owe leaves it due.
  expect(at(film, "highlight-film")).toHaveLength(1);
  expect(at(film, "gallery")).toHaveLength(1);
  expect(at(photos, "film")).toHaveLength(1);
  expect(one({ ...film, documents: [{ type: "film", uploadedBy: "client" }] }, terms(false, 60))).toHaveLength(1);
  // Everything it owes on, whatever the status says.
  for (const status of ["scheduled", "shot", "editing"]) {
    expect(at({ ...photos, status }, "gallery"), status).toEqual([]);
    expect(at({ ...film, status }, "film"), status).toEqual([]);
    expect(at({ ...both, status }, "film", "gallery"), status).toEqual([]);
  }
  // Not due yet, and one marked handled stays handled.
  expect(one({ ...film, eventDate: "2026-10-20" }, terms(false, 60))).toEqual([]);
  expect(at({ ...both, todayDismissed: { "editing:2026-09-20": "handled" } })).toEqual([]);
});

test("a shoot that passed asks for the thank-you from the day after it until 30 days on", () => {
  const compose = "/admin/projects/p?compose=post-shoot-thank-you#compose";
  // At Captured, or with a status that still reads as before the shoot.
  for (const status of ["shot", "contract-signed", "planning", "scheduled"]) {
    const on = (eventDate?: string) => one({ status, eventDate }, terms(false));
    expect(on("2026-11-26"), `${status}, the day before`).toEqual([]);
    expect(on(TODAY), `${status}, on the day`).toEqual([]);
    expect(on("2026-11-24"), `${status}, the day after`).toEqual([
      {
        projectId: "p",
        projectName: "Test project",
        rule: "thank-you",
        key: "thank-you:2026-11-24",
        reason: "Shoot was yesterday, no thank-you yet",
        due: "2026-11-24",
        action: { label: "Write the thank-you", href: compose },
      },
    ]);
    expect(on("2026-11-19")[0].reason, status).toBe("Shoot was 6 days ago, no thank-you yet");
    expect(on("2026-10-26").map((r) => r.key), `${status}, 30 days after`).toEqual(["thank-you:2026-10-26"]);
    expect(on("2026-10-25"), `${status}, 31 days after`).toEqual([]);
    // No day to count from: no date, or a range.
    expect(on(undefined), status).toEqual([]);
    expect(on("Nov 20-21, 2026"), status).toEqual([]);
  }
  // Sent (Editing) or further on, not booked yet, or closed.
  for (const status of ["editing", "delivered", "complete", "responded", "proposal-sent", "booked", "archived", "lost", "declined"]) {
    expect(one({ status, eventDate: "2026-11-20" }, terms(false)), status).toEqual([]);
  }
});

test("the thank-you's row marked handled or snoozed, and a moved shoot shows it again", () => {
  const p = { status: "shot", eventDate: "2026-11-20" };
  expect(one({ ...p, todayDismissed: { "thank-you:2026-11-20": "handled" } })).toEqual([]);
  expect(one({ ...p, todayDismissed: { "thank-you:2026-11-20": "2026-11-28" } })).toEqual([]);
  expect(one({ ...p, todayDismissed: { "thank-you:2026-11-20": TODAY } })).toHaveLength(1);
  expect(one({ ...p, eventDate: "2026-11-22", todayDismissed: { "thank-you:2026-11-20": "handled" } })).toMatchObject([
    { rule: "thank-you", key: "thank-you:2026-11-22" },
  ]);
});

test("once the gallery is overdue its row takes the thank-you's place", () => {
  const rules = (p: Partial<TodayProject>, days = 14) => one(p, terms(false, days)).map((r) => r.rule);
  for (const status of ["shot", "contract-signed", "planning", "scheduled"]) {
    // Due today, 14 days after the shoot, then due yesterday.
    expect(rules({ status, eventDate: "2026-11-11" }), status).toEqual(["thank-you"]);
    expect(one({ status, eventDate: "2026-11-10" }, terms(false, 14)), status).toMatchObject([
      { rule: "editing", key: "editing:2026-11-10", reason: "Gallery was due November 24, 2026 (14-day turnaround)" },
    ]);
    // Marking one handled never brings the other back in its place.
    expect(rules({ status, eventDate: "2026-11-10", todayDismissed: { "editing:2026-11-10": "handled" } }), status).toEqual([]);
    // The thank-you handled earlier doesn't hide the gallery.
    expect(rules({ status, eventDate: "2026-11-10", todayDismissed: { "thank-you:2026-11-10": "handled" } }), status).toEqual([
      "editing",
    ]);
    // A long turnaround: nothing between the thank-you's 30 days and the due day.
    expect(rules({ status, eventDate: "2026-10-20" }, 60), status).toEqual([]);
  }
});

test("an overdue gallery stays 60 days for a status that never moved, and with no limit at Captured or Editing", () => {
  const rules = (status: string, eventDate: string) => one({ status, eventDate }, terms(false, 14)).map((r) => r.rule);
  // Due September 26, 60 days ago, and September 25, 61 days ago.
  for (const status of ["contract-signed", "planning", "scheduled"]) {
    expect(rules(status, "2026-09-12"), status).toEqual(["editing"]);
    expect(rules(status, "2026-09-11"), status).toEqual([]);
  }
  for (const status of ["shot", "editing"]) {
    expect(rules(status, "2026-09-11"), status).toEqual(["editing"]);
    expect(rules(status, "2025-09-11"), status).toEqual(["editing"]);
  }
  // Before Contract signed there was no shoot to edit.
  expect(rules("booked", "2026-10-20")).toEqual([]);
});

test("a row marked handled stays gone; a snoozed one comes back on its day", () => {
  const p = { status: "proposal-sent", holdUntil: "2026-11-20" };
  expect(one({ ...p, todayDismissed: { "hold:2026-11-20": "handled" } })).toEqual([]);
  expect(one({ ...p, todayDismissed: { "hold:2026-11-20": "2026-11-28" } })).toEqual([]);
  expect(one({ ...p, todayDismissed: { "hold:2026-11-20": "2026-11-25" } })).toHaveLength(1);
  // The day a project closed, kept under its hold, hides nothing if it's held
  // for that day again.
  expect(one({ ...p, todayDismissed: { "hold:2026-11-20": "2026-11-14" } })).toHaveLength(1);
  // A new hold is a new row.
  expect(one({ status: "proposal-sent", holdUntil: "2026-11-22", todayDismissed: { "hold:2026-11-20": "handled" } })).toHaveLength(1);
});

test("a closed project keeps only its follow-up, and a lost lead writing back after the close", () => {
  const closed = { followUpAt: "2026-11-25", holdUntil: "2026-11-20", lastInAt: "2026-11-24T00:00:00Z" };
  expect(one({ status: "archived", ...closed })).toMatchObject([{ rule: "follow-up" }]);
  // A message from before it was closed as lost had its answer in the closing.
  expect(
    one({ status: "lost", ...closed, statusHistory: [{ status: "lost", changedAt: "2026-11-24T12:00:00Z" }] }),
  ).toMatchObject([{ rule: "follow-up" }]);
  // One after it is the check-in working: Reply opens Compose.
  const back = one({ status: "lost", ...closed, statusHistory: [{ status: "lost", changedAt: "2026-11-20T12:00:00Z" }] });
  expect(back.map((r) => r.rule)).toEqual(["reply", "follow-up"]);
  expect(back[0].action.href).toBe("/admin/projects/p?tab=messages#compose");
});

// An email from the client's address that couldn't be verified is held for
// the owner (client_last_contact.last_held_at). It has its own row while it's
// the newest thing on the thread: confirming it makes it the usual "wrote"
// row, and an answer from either side clears it.
test("a held reply from the client shows until it's checked, confirmed, answered or overtaken", () => {
  const held = "2026-11-24T15:00:00Z";
  const waiting = {
    status: "proposal-sent",
    clientName: "Avery Example",
    lastHeldAt: held,
    lastInAt: "2026-11-20T15:00:00Z",
    lastOutAt: "2026-11-22T15:00:00Z",
  };
  expect(one(waiting)).toEqual([
    {
      projectId: "p",
      projectName: "Test project",
      rule: "held-reply",
      key: `held:${held}`,
      reason: "Avery's reply is held, check it's theirs (yesterday)",
      due: "2026-11-24",
      action: { label: "Open", href: "/admin/projects/p?tab=messages" },
    },
  ]);
  // Nothing from either side yet, and no name on the project.
  expect(one({ status: "proposal-sent", lastHeldAt: held })).toMatchObject([
    { rule: "held-reply", reason: "The client's reply is held, check it's theirs (yesterday)" },
  ]);
  // The owner answered it, or wrote at the same moment: nothing waits.
  expect(one({ ...waiting, lastOutAt: "2026-11-24T16:00:00Z" })).toEqual([]);
  expect(one({ ...waiting, lastOutAt: held })).toEqual([]);
  // Confirmed as theirs, it counts as them writing (last_in_at) and leaves
  // the held list; an older held one behind it doesn't come back.
  const confirmed = one({ ...waiting, lastInAt: held, lastHeldAt: "2026-11-21T15:00:00Z" });
  expect(confirmed).toMatchObject([
    { rule: "reply", key: `reply:${held}`, reason: "Avery wrote yesterday, not answered yet" },
  ]);
  // The client wrote again since, verified: their reply is the row.
  expect(one({ ...waiting, lastInAt: "2026-11-25T09:00:00Z" }).map((r) => r.rule)).toEqual(["reply"]);
  // An unanswered message of theirs from before the held one: both show,
  // longest waiting first.
  expect(one({ ...waiting, lastInAt: "2026-11-23T15:00:00Z" }).map((r) => [r.rule, r.key])).toEqual([
    ["reply", "reply:2026-11-23T15:00:00Z"],
    ["held-reply", `held:${held}`],
  ]);
  // Marked handled stays gone; snoozed comes back on its day; a newer held
  // email is a new row.
  expect(one({ ...waiting, todayDismissed: { [`held:${held}`]: "handled" } })).toEqual([]);
  expect(one({ ...waiting, todayDismissed: { [`held:${held}`]: "2026-11-28" } })).toEqual([]);
  expect(one({ ...waiting, todayDismissed: { [`held:${held}`]: TODAY } })).toHaveLength(1);
  expect(
    one({ ...waiting, lastHeldAt: "2026-11-25T09:00:00Z", todayDismissed: { [`held:${held}`]: "handled" } }),
  ).toMatchObject([{ rule: "held-reply", key: "held:2026-11-25T09:00:00Z" }]);
  // A lost lead: held after the close, it's the check-in working; from
  // before, the close answered it. Any other closed project stays quiet.
  const lost = (changedAt: string) => ({ ...waiting, status: "lost", statusHistory: [{ status: "lost", changedAt }] });
  expect(one(lost("2026-11-23T15:00:00Z")).map((r) => r.rule)).toEqual(["held-reply"]);
  expect(one(lost("2026-11-24T18:00:00Z"))).toEqual([]);
  expect(one({ ...waiting, status: "archived" })).toEqual([]);
  // The morning email carries it through Today, with its link on the site's
  // address.
  expect(morningEmail(one(waiting), TODAY)?.items).toEqual([
    {
      title: "Test project",
      text: "Avery's reply is held, check it's theirs (yesterday)",
      link: { label: "Open", href: `${SITE_URL}/admin/projects/p?tab=messages` },
    },
  ]);
});

// Questionnaire answers that came without the project's link onto a project
// that already had answers are held for the owner (questionnaire_pending_at).
// Their row shows on any project, a closed one's too, until they're accepted
// or discarded, or the row is marked handled; a newer held set is a new row.
test("answers held for review show on any project, closed or not, until handled, and a newer set shows again", () => {
  const at = "2026-11-24T15:00:00.123+00:00";
  const waiting = { status: "booked", questionnaireSnapshot: "{}", questionnairePendingAt: at };
  expect(one(waiting)).toEqual([
    {
      projectId: "p",
      projectName: "Test project",
      rule: "questionnaire-review",
      key: `questionnaire-review:${at}`,
      reason: "Questionnaire answers came without the link, review them (yesterday)",
      due: "2026-11-24",
      action: { label: "Review", href: "/admin/projects/p#held-answers" },
    },
  ]);
  // Held in the studio's evening: due on the day they came there.
  expect(one({ ...waiting, questionnairePendingAt: "2026-11-25T02:30:00Z" })[0]).toMatchObject({
    reason: "Questionnaire answers came without the link, review them (yesterday)",
    due: "2026-11-24",
  });
  // A closed project keeps it, beside its follow-up, longest waiting first.
  for (const status of ["archived", "lost", "declined"]) {
    expect(one({ ...waiting, status, followUpAt: TODAY }).map((r) => r.rule), status).toEqual([
      "questionnaire-review",
      "follow-up",
    ]);
  }
  // Nothing held, or a time that can't be read: no row.
  expect(one({ status: "booked", questionnaireSnapshot: "{}" })).toEqual([]);
  expect(one({ ...waiting, questionnairePendingAt: "not a time" })).toEqual([]);
  // Marked handled stays gone; snoozed comes back on its day; a newer set is
  // a new row.
  const key = `questionnaire-review:${at}`;
  expect(one({ ...waiting, todayDismissed: { [key]: "handled" } })).toEqual([]);
  expect(one({ ...waiting, todayDismissed: { [key]: "2026-11-28" } })).toEqual([]);
  expect(one({ ...waiting, todayDismissed: { [key]: TODAY } })).toHaveLength(1);
  const newer = "2026-11-25T09:00:00.456+00:00";
  expect(
    one({ ...waiting, questionnairePendingAt: newer, todayDismissed: { [key]: "handled" } }),
  ).toMatchObject([{ rule: "questionnaire-review", key: `questionnaire-review:${newer}`, due: TODAY }]);
  // The morning email carries it, with its link on the site's address.
  expect(morningEmail(one(waiting), TODAY)?.items).toEqual([
    {
      title: "Test project",
      text: "Questionnaire answers came without the link, review them (yesterday)",
      link: { label: "Review", href: `${SITE_URL}/admin/projects/p#held-answers` },
    },
  ]);
});

// The morning email lists the day's rows, in the board's order, on the
// site's own address, with no names in the subject or preview.
test("the morning email lists the day's rows in order, with links on the site's address", () => {
  const rows = todayRows(
    [
      { id: "a", name: "Avery's Wedding", followUpAt: "2026-11-24", followUpNote: "Check the agreement came in" },
      { id: "b", name: "Blair's Portraits", status: "new-inquiry", createdAt: "2026-11-01T15:00:00Z" },
    ],
    TODAY,
    terms(),
  );
  expect(morningEmail(rows, TODAY)).toEqual({
    subject: "Today, November 25: 2 things need you",
    preview: "Wednesday's list, longest waiting first.",
    heading: "Wednesday, November 25",
    lines: ["Longest waiting first. Mark each one handled, or snooze it, on the board."],
    items: [
      {
        title: "Blair's Portraits",
        text: "New inquiry 3 weeks ago, not answered yet",
        link: { label: "Draft a reply", href: `${SITE_URL}/admin/projects/b?compose=inquiry-reply#compose` },
      },
      {
        title: "Avery's Wedding",
        text: "Check the agreement came in (due November 24, 2026)",
        link: { label: "Open", href: `${SITE_URL}/admin/projects/a` },
      },
    ],
    cta: { label: "Open the board →", href: `${SITE_URL}/admin/projects` },
  });
});

test("the morning email carries the thank-you with its link to Compose", () => {
  expect(morningEmail(one({ status: "planning", eventDate: "2026-11-22" }), TODAY)?.items).toEqual([
    {
      title: "Test project",
      text: "Shoot was 3 days ago, no thank-you yet",
      link: { label: "Write the thank-you", href: `${SITE_URL}/admin/projects/p?compose=post-shoot-thank-you#compose` },
    },
  ]);
});

test("one row reads in the singular, and a day with none sends nothing", () => {
  expect(morningEmail(one({ followUpAt: TODAY }), TODAY)?.subject).toBe("Today, November 25: 1 thing needs you");
  expect(morningEmail([], TODAY)).toBeNull();
  // A row marked handled, or snoozed past today, leaves nothing to send.
  const hold = { status: "proposal-sent", holdUntil: "2026-11-20" };
  expect(morningEmail(one({ ...hold, todayDismissed: { "hold:2026-11-20": "handled" } }), TODAY)).toBeNull();
  expect(morningEmail(one({ ...hold, todayDismissed: { "hold:2026-11-20": "2026-11-28" } }), TODAY)).toBeNull();
  // A bundle the site can't offer is one more thing, whatever the day holds.
  const wrong = ["Spring Bundle isn't offered. No package is called Mini.", "On the Newborn page, check the introduction."];
  const item = {
    title: "Bundles to check",
    text: wrong.join(" "),
    link: { label: "Open Collections", href: `${SITE_URL}/admin/content?tab=collections` },
  };
  const busy = morningEmail(one({ followUpAt: TODAY }), TODAY, wrong);
  expect(busy?.subject).toBe("Today, November 25: 2 things need you");
  expect(busy?.items.at(-1)).toEqual(item);
  expect(morningEmail([], TODAY, wrong)).toMatchObject({
    subject: "Today, November 25: 1 thing needs you",
    lines: [],
    items: [item],
  });
  // The month and day alone, for the subject and heading.
  expect(formatHumanDate("2026-11-25", { withYear: false })).toBe("November 25");
  expect(formatHumanDate("2026-11-25")).toBe("November 25, 2026");
});

test("the board groups the rows by project, each where its most urgent row falls", () => {
  // A lead with an ended hold and an overdue follow-up, and another project
  // whose follow-up fell due between the two.
  const rows = todayRows(
    [
      { id: "a", name: "Avery", status: "proposal-sent", holdUntil: "2026-11-20", followUpAt: "2026-11-24" },
      { id: "b", name: "Blake", followUpAt: "2026-11-22", status: "booked" },
    ],
    TODAY,
    terms(),
  );
  expect(rows.map((r) => `${r.projectId}:${r.rule}`)).toEqual(["a:hold", "b:follow-up", "a:follow-up"]);
  const groups = groupTodayRows(rows);
  expect(groups.map((g) => [g.projectId, g.projectName, g.rows.map((r) => r.rule)])).toEqual([
    ["a", "Avery", ["hold", "follow-up"]],
    ["b", "Blake", ["follow-up"]],
  ]);
  expect(groupTodayRows([])).toEqual([]);
});

const newTodayProject = (request: APIRequestContext, tag: string, opts: NewProjectOptions = {}) =>
  createProject(request, `Today ${tag}`, opts);
const newProject = async (request: APIRequestContext, tag: string, opts: NewProjectOptions = {}) =>
  (await newTodayProject(request, tag, opts)).id;

// When each side last wrote, and the couple's newest held email, as the
// client_last_contact view has them for one project.
const contactOf = async (id: string) => {
  const { data } = await testStore()!
    .from("client_last_contact")
    .select("last_in_at, last_out_at, last_held_at")
    .eq("project_id", id)
    .maybeSingle();
  return (data ?? {}) as { last_in_at?: string | null; last_out_at?: string | null; last_held_at?: string | null };
};

test("the board shows each rule's row, and a reply can be marked handled", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const today = studioToday();
  const stamp = Date.now();
  const replied = await newProject(adminRequest, `reply-${stamp}`);
  await patchProject(replied, { status: "proposal-sent" });
  // Midday three studio days ago, whatever the clock change in between.
  await addMessage(replied, { direction: "out", sentAt: `${shiftDay(today, { days: -3 })}T17:00:00Z` });
  await addMessage(replied, { direction: "in" });
  const held = await newProject(adminRequest, `hold-${stamp}`);
  await patchProject(held, { status: "proposal-sent", hold_until: shiftDay(today, { days: -2 }) });
  const due = await newProject(adminRequest, `follow-${stamp}`);
  await patchProject(due, {
    follow_up_at: today,
    follow_up_note: "Check the agreement came in",
    hold_until: shiftDay(today, { days: -1 }),
  });
  const done = await newProject(adminRequest, `done-${stamp}`);
  await patchProject(done, { follow_up_at: today, follow_up_note: "Send the timeline" });
  const stale = await newProject(adminRequest, `stale-${stamp}`);
  await patchProject(stale, { follow_up_at: today, follow_up_note: "Check the stale follow-up" });

  await page.goto(`/admin/projects`);
  const list = page.getByRole("region", { name: "Today" });
  // Each project is one block, its name once, its rows under it.
  const row = (tag: string) => list.getByRole("listitem").filter({ hasText: `E2E Today ${tag}` });
  const task = (tag: string, text: string) => row(tag).getByRole("listitem").filter({ hasText: text });
  await expect(row(`reply-${stamp}`)).toContainText("wrote today, not answered yet");
  await expect(row(`hold-${stamp}`)).toContainText("Date hold ended");
  // A new project also shows as an unanswered inquiry: its ended hold, its
  // follow-up and the inquiry are three rows under one name, most urgent first.
  const followUp = task(`follow-${stamp}`, "Check the agreement came in");
  await expect(followUp).toContainText("Check the agreement came in (due today)");
  await expect(row(`follow-${stamp}`).getByRole("listitem")).toHaveText([
    /Date hold ended/,
    /Check the agreement came in \(due today\)/,
    /New inquiry today, not answered yet/,
  ]);
  await expect(row(`follow-${stamp}`).getByRole("link", { name: `E2E Today follow-${stamp}` })).toHaveCount(1);

  const scan = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).disableRules(["color-contrast", "region"]).analyze();
  expect(scan.violations).toEqual([]);

  await row(`reply-${stamp}`).getByRole("button", { name: "Handled", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Marked handled." })).toBeVisible();
  await expect(row(`reply-${stamp}`)).toHaveCount(0);

  // Snoozing a follow-up moves it, so it's gone until then.
  await followUp.getByRole("button", { name: "Snooze" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Snoozed for 3 days." })).toBeVisible();
  await expect(followUp).toHaveCount(0);
  // The project's other two rows stay.
  await expect(row(`follow-${stamp}`).getByRole("listitem")).toHaveText([/Date hold ended/, /New inquiry today, not answered yet/]);
  expect(await readProject(due, "follow_up_at, follow_up_note")).toEqual({
    follow_up_at: shiftDay(today, { days: 3 }),
    follow_up_note: "Check the agreement came in",
  });

  // Handled on a follow-up clears it, note and all.
  const doneRow = task(`done-${stamp}`, "Send the timeline");
  await doneRow.getByRole("button", { name: "Handled", exact: true }).click();
  await expect(doneRow).toHaveCount(0);
  expect(await readProject(done, "follow_up_at, follow_up_note")).toEqual({ follow_up_at: null, follow_up_note: null });

  // Snooze on any other row is saved on the project until its day.
  await row(`hold-${stamp}`).getByRole("button", { name: "Snooze" }).click();
  await expect(row(`hold-${stamp}`)).toHaveCount(0);
  expect((await readProject(held, "today_dismissed")).today_dismissed).toEqual({
    [`hold:${shiftDay(today, { days: -2 })}`]: shiftDay(today, { days: 3 }),
  });

  // A follow-up changed since the page loaded is left alone, and the list reloads.
  const staleRow = task(`stale-${stamp}`, "Check the stale follow-up");
  await expect(staleRow).toBeVisible();
  const later = shiftDay(today, { days: 7 });
  await patchProject(stale, { follow_up_at: later, follow_up_note: "Last check-in" });
  await staleRow.getByRole("button", { name: "Handled", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "That follow-up changed since the page loaded" })).toBeVisible();
  await expect(staleRow).toHaveCount(0);
  expect(await readProject(stale, "follow_up_at, follow_up_note")).toEqual({ follow_up_at: later, follow_up_note: "Last check-in" });

  // The card says when each side last wrote, in the same days.
  const leads = page.getByRole("heading", { name: /^Leads/ }).locator("..");
  await expect(leads.locator("a", { hasText: `E2E Today reply-${stamp}` })).toContainText(
    "Client wrote today, you 3 days ago",
  );

  await page.goto(`/admin/projects/${due}`);
  await expect(page.getByText(/: Check the agreement came in$/)).toBeVisible();

  // A newer message from the client brings the reply row back.
  await addMessage(replied, { direction: "in", sentAt: new Date(Date.now() + 1000).toISOString() });
  await page.goto(`/admin/projects`);
  await expect(row(`reply-${stamp}`)).toBeVisible();
});

test("the board asks for the thank-you after a shoot, opens Compose on it, and a moved date asks again", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const today = studioToday();
  const stamp = Date.now();
  const ago = (days: number) => shiftDay(today, { days: -days });
  const project = async (tag: string, status: string, eventDate: string) => {
    const id = await newProject(adminRequest, `${tag}-${stamp}`, { eventDate });
    await patchProject(id, { status });
    return id;
  };
  const captured = await project("shot", "shot", ago(3));
  const unmoved = await project("unmoved", "planning", ago(5));
  await project("coming", "planning", shiftDay(today, { days: 40 }));
  await project("shot-closed", "archived", ago(3));

  const list = page.getByRole("region", { name: "Today" });
  const task = (tag: string) =>
    list
      .getByRole("listitem")
      .filter({ hasText: `E2E Today ${tag}-${stamp}` })
      .getByRole("listitem")
      .filter({ hasText: "no thank-you yet" });
  await page.goto("/admin/projects");
  await expect(task("shot")).toContainText("Shoot was 3 days ago, no thank-you yet");
  await expect(task("unmoved")).toContainText("Shoot was 5 days ago, no thank-you yet");
  await expect(task("coming")).toHaveCount(0);
  await expect(task("shot-closed")).toHaveCount(0);

  // Marked handled under the shoot's day. (Pressed again until the page is
  // live, so the press reaches it.)
  await expect(async () => {
    if (await task("shot").count()) await task("shot").getByRole("button", { name: "Handled", exact: true }).click({ timeout: 2_000 });
    await expect(task("shot")).toHaveCount(0, { timeout: 3_000 });
  }).toPass();
  expect((await readProject(captured, "today_dismissed")).today_dismissed).toEqual({ [`thank-you:${ago(3)}`]: "handled" });
  await patchProject(captured, { event_date: ago(1) });
  await page.goto("/admin/projects");
  await expect(task("shot")).toContainText("Shoot was yesterday, no thank-you yet");

  // Its one thing to do opens Compose on the thank-you.
  await task("unmoved").getByRole("link", { name: "Write the thank-you" }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/projects/${unmoved}\\?compose=post-shoot-thank-you`));
  await expect(page.getByRole("textbox", { name: "Subject" })).toHaveValue(/^Thank you, /);
});

test("finished projects are folded away under the lists, and open when a search finds one", async ({ adminRequest, adminPage: page }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const stamp = Date.now();
  const lost = await newProject(adminRequest, `lost-${stamp}`);
  await patchProject(lost, { status: "lost" });
  const name = page.getByText(`E2E Today lost-${stamp}`);
  await page.goto("/admin/projects");
  const fold = page.locator("details").filter({ hasText: "Finished" });
  await expect(fold.locator("summary")).toHaveText(/^Show \d+ finished projects?/);
  await expect(name).toBeHidden();
  await fold.locator("summary").click();
  await expect(name).toBeVisible();
  // A search whose only match is finished shows it at once.
  await page.goto(`/admin/projects?q=${encodeURIComponent(`E2E Today lost-${stamp}`)}`);
  await expect(name).toBeVisible();
  await expect(fold.getByRole("heading", { name: "Finished 1", exact: true })).toBeVisible();
});

test("one search box narrows the board to projects with every word", async ({ adminRequest, adminPage: page }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const stamp = Date.now();
  await newProject(adminRequest, `search-${stamp}`);
  await page.goto("/admin/projects");
  // Words in any order, one of them the service. (Typed again until the page
  // is live, so the words reach the box's state.)
  await expect(async () => {
    await page.getByLabel("Search projects").fill(`weddings search-${stamp}`);
    await expect(page.getByRole("button", { name: "Ask", exact: true })).toBeEnabled({ timeout: 1000 });
  }).toPass();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`q=weddings\\+search-${stamp}`));
  await expect(page.getByText(/^1 of \d+ projects?$/)).toBeVisible();
  const leads = page.getByRole("heading", { name: /^Leads/ }).locator("..");
  await expect(leads.getByText(`E2E Today search-${stamp}`)).toBeVisible();
  await expect(leads.locator('a[href^="/admin/projects/"]')).toHaveCount(1);

  // Back to the whole board: the box follows the address.
  await page.goBack();
  await expect(page.getByLabel("Search projects")).toHaveValue("");
});

test("an Ask answered after the search changed is dropped", async ({ adminRequest, adminPage: page }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const stamp = Date.now();
  await newProject(adminRequest, `ask-${stamp}`);
  let release!: () => void;
  let held = new Promise<void>((r) => (release = r));
  await page.route("**/api/admin/search", async (route) => {
    await held;
    await route.fulfill({ json: { ok: true, searched: true, summary: "Late answer", matches: [] } });
  });
  await page.goto("/admin/projects");
  const box = page.getByLabel("Search projects");
  const ask = page.getByRole("button", { name: "Ask", exact: true });
  const answer = page.getByRole("status").filter({ hasText: "Late answer" });

  // With nothing changing, an Ask shows its answer. (Typed again until the
  // page is live, so the words reach the box's state.)
  await expect(async () => {
    await box.fill(`ask-${stamp}`);
    await expect(ask).toBeEnabled({ timeout: 1000 });
  }).toPass();
  await ask.click();
  release();
  await expect(answer).toBeVisible();

  // A Search changes the address; an Ask sent from there, answered after
  // going Back, is dropped.
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`q=ask-${stamp}`));
  await expect(answer).toHaveCount(0);
  held = new Promise<void>((r) => (release = r));
  await ask.click();
  await page.goBack();
  await expect(page).not.toHaveURL(/q=/);
  await expect(box).toHaveValue("");
  release();
  await page.waitForTimeout(500);
  await expect(answer).toHaveCount(0);
});

test("Today's actions need the owner's session", async ({ request }) => {
  expect((await request.post("/api/admin/update", { data: { id: "p1", dismiss: { key: "x" } } })).status()).toBe(401);
  expect((await request.post("/api/admin/update", { data: { id: "p1", followUp: { at: null } } })).status()).toBe(401);
});

test("Today's actions: a follow-up changed since the page loaded is left alone, and bad input is refused", async ({
  adminRequest,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  for (const bad of [
    { dismiss: { key: "" } },
    { dismiss: { key: "x".repeat(201) } },
    { dismiss: { key: "hold:2026-11-20", until: "next week" } },
    { followUp: { at: "tomorrow" } },
    { followUp: { at: null, expect: "soon" } },
    { followUp: { at: null, expect: "2026-11-20", expectNote: "x".repeat(201) } },
  ]) {
    expect((await adminRequest.post("/api/admin/update", { data: { id: "p1", ...bad } })).status(), JSON.stringify(bad)).toBe(400);
  }

  const id = await newProject(adminRequest, `expect-${Date.now()}`);
  await patchProject(id, { follow_up_at: "2030-01-10", follow_up_note: "Check in" });
  const clear = (expect: string, expectNote?: string) =>
    adminRequest.post("/api/admin/update", { data: { id, followUp: { at: null, expect, expectNote } } });
  expect((await clear("2030-01-03")).status()).toBe(409);
  // The same day with other words is another follow-up.
  for (const note of ["Call about the album", ""]) expect((await clear("2030-01-10", note)).status(), note).toBe(409);
  expect(await readProject(id, "follow_up_at")).toEqual({ follow_up_at: "2030-01-10" });
  expect((await clear("2030-01-10", "Check in")).status()).toBe(200);
  expect(await readProject(id, "follow_up_at")).toEqual({ follow_up_at: null });
  // One with no note is matched as having none, and a change that names no
  // note goes by the day alone.
  await patchProject(id, { follow_up_at: "2030-01-10", follow_up_note: null });
  expect((await clear("2030-01-10", "Check in")).status()).toBe(409);
  expect((await clear("2030-01-10", "")).status()).toBe(200);
  await patchProject(id, { follow_up_at: "2030-01-10", follow_up_note: "Check in" });
  expect((await clear("2030-01-10")).status()).toBe(200);
  expect(await readProject(id, "follow_up_at")).toEqual({ follow_up_at: null });
});

// A quote's follow-up comes six days after the quote, and is counted again
// from his answer to them, so the day the board shows isn't the one stored.
test("a follow-up counted again shows its new day on the board, and is still cleared from there", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const today = studioToday();
  const stamp = Date.now();
  const note = "Follow up on the quote";
  const noon = (days: number) => `${shiftDay(today, { days })}T17:00:00Z`;
  const again = await newProject(adminRequest, `again-${stamp}`);
  await patchProject(again, { status: "proposal-sent", follow_up_at: shiftDay(today, { days: -3 }), follow_up_note: note });
  await addMessage(again, { direction: "in", sentAt: noon(-8) });
  await addMessage(again, { direction: "out", sentAt: noon(-6) });
  const settled = await newProject(adminRequest, `settled-${stamp}`);
  await patchProject(settled, { status: "booked", follow_up_at: shiftDay(today, { days: -3 }), follow_up_note: note });

  await page.goto("/admin/projects");
  const list = page.getByRole("region", { name: "Today" });
  const task = (tag: string) =>
    list.getByRole("listitem").filter({ hasText: `E2E Today ${tag}` }).getByRole("listitem").filter({ hasText: note });
  await expect(task(`again-${stamp}`)).toContainText(`${note} (due today)`);
  await expect(task(`settled-${stamp}`)).toHaveCount(0);
  // Their lines read the same rule.
  const line = (id: string) => page.locator(`li > a[href="/admin/projects/${id}"]`).filter({ hasText: /Wedding, / });
  await expect(line(again)).toContainText(`${note} (due today)`);
  await expect(line(settled)).toBeVisible();
  await expect(line(settled)).not.toContainText("Follow up");

  await task(`again-${stamp}`).getByRole("button", { name: "Handled", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Marked handled." })).toBeVisible();
  await expect(task(`again-${stamp}`)).toHaveCount(0);
  expect(await readProject(again, "follow_up_at, follow_up_note")).toEqual({ follow_up_at: null, follow_up_note: null });
});

// The save keeps a mark as he moves it, once what it waited for has happened.
test("a settled follow-up he moves to another day shows on that day", async ({ adminRequest, adminPage: page }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const today = studioToday();
  const stamp = Date.now();
  const note = "Check the questionnaire came back";
  const answered = {
    status: "planning",
    event_date: shiftDay(today, { days: 40 }),
    questionnaire_snapshot: JSON.stringify({ fullName: "E2E" }),
    follow_up_at: shiftDay(today, { days: -1 }),
    follow_up_note: note,
  };
  const [moved, left] = [await newProject(adminRequest, `moved-${stamp}`), await newProject(adminRequest, `left-${stamp}`)];
  for (const id of [moved, left]) await patchProject(id, answered);
  const res = await adminRequest.post("/api/admin/update", {
    data: { id: moved, followUp: { at: today, expect: answered.follow_up_at, expectNote: note } },
  });
  expect(res.status(), await res.text()).toBe(200);

  await page.goto("/admin/projects");
  const list = page.getByRole("region", { name: "Today" });
  const task = (tag: string) => list.getByRole("listitem").filter({ hasText: `E2E Today ${tag}` }).getByRole("listitem").filter({ hasText: note });
  await expect(task(`moved-${stamp}`)).toContainText(`${note} (due today)`);
  await expect(task(`left-${stamp}`)).toHaveCount(0);

  // One moved while it still waited goes quiet once the answers come.
  const early = await newProject(adminRequest, `early-${stamp}`);
  await patchProject(early, { ...answered, questionnaire_snapshot: null });
  expect((await adminRequest.post("/api/admin/update", { data: { id: early, followUp: { at: today } } })).status()).toBe(200);
  await patchProject(early, { questionnaire_snapshot: answered.questionnaire_snapshot, questionnaire_at: `${today}T05:00:00Z` });
  await page.reload();
  await expect(task(`moved-${stamp}`)).toBeVisible();
  await expect(task(`early-${stamp}`)).toHaveCount(0);
});

// Only the couple's own writing counts as them writing: mail Julian files from
// a venue, or a second photographer's reply, leaves Today and the project
// page as they were. Julian's own mail filed from Gmail counts as him writing
// only when it named the client or the partner in To or Cc.
test("a vendor's or a second photographer's mail isn't the client writing", async ({ adminRequest, adminPage: page }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const today = studioToday();
  const stamp = Date.now();
  const partner = stampedAddress("partner");
  const planner = stampedAddress("planner");
  const id = await newProject(adminRequest, `vendor-${stamp}`, {
    partner: { email: partner, name: "Sam Lane" },
    cc: [planner],
  });
  await patchProject(id, { status: "proposal-sent" });
  await addMessage(id, { direction: "out", sentAt: `${shiftDay(today, { days: -3 })}T17:00:00Z` });
  await addMessage(id, { direction: "in", fromAddr: "Riverside Venue <events@venue.test>", kind: "imported" });
  await addMessage(id, { direction: "in", fromAddr: "Second <second@shooters.test>" });

  await page.goto("/admin/projects");
  const list = page.getByRole("region", { name: "Today" });
  const row = list.getByRole("listitem").filter({ hasText: `E2E Today vendor-${stamp}` });
  await expect(row).toHaveCount(0);
  await page.goto(`/admin/projects/${id}`);
  await expect(page.getByText(/Client wrote/)).toHaveCount(0);

  // The client writing does count.
  await addMessage(id, { direction: "in" });
  await page.goto("/admin/projects");
  await expect(list.getByRole("listitem").filter({ hasText: `E2E Today vendor-${stamp}` })).toContainText(
    "wrote today, not answered yet",
  );

  // Julian's own mail filed from Gmail to the venue alone, or with only
  // someone on the Cc list copied, isn't him writing to the couple: the
  // client's message still waits, the same way on the board and on the
  // project page.
  const venue = "Riverside Venue <events@venue.test>";
  await addMessage(id, { direction: "out", kind: "imported", toAddr: venue, sentAt: new Date(Date.now() + 1000).toISOString() });
  await addMessage(id, {
    direction: "out",
    kind: "imported",
    toAddr: venue,
    ccAddr: planner,
    sentAt: new Date(Date.now() + 2000).toISOString(),
  });
  await page.goto("/admin/projects");
  await expect(list.getByRole("listitem").filter({ hasText: `E2E Today vendor-${stamp}` })).toContainText(
    "wrote today, not answered yet",
  );
  await page.goto(`/admin/projects/${id}`);
  await expect(page.getByText(/Client wrote today, you 3 days ago/)).toBeVisible();

  // One that copied the partner does count, on the board and on the page.
  await addMessage(id, {
    direction: "out",
    kind: "imported",
    toAddr: venue,
    ccAddr: `Sam Lane <${partner}>`,
    sentAt: new Date(Date.now() + 3000).toISOString(),
  });
  await page.goto("/admin/projects");
  await expect(list).toBeVisible();
  await expect(list.getByRole("listitem").filter({ hasText: `E2E Today vendor-${stamp}` })).toHaveCount(0);
  await page.goto(`/admin/projects/${id}`);
  await expect(page.getByText(/Client wrote today, you today/)).toBeVisible();
});

// Filed mail names the client only by a whole address in its To or Cc, read
// the same way by client_last_contact (the board) and its twin on the project
// page (wentOutWritten): a display name with a comma in it, capitals and a
// list split by semicolons still name them; an address that only ends in
// theirs doesn't.
test("filed mail counts as Julian writing only when a whole address in it is the client's", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const today = studioToday();
  const stamp = Date.now();
  const p = await newTodayProject(adminRequest, `filed-${stamp}`);
  await patchProject(p.id, { status: "proposal-sent" });
  const proposal = `${shiftDay(today, { days: -3 })}T17:00:00Z`;
  await addMessage(p.id, { direction: "out", sentAt: proposal });
  await addMessage(p.id, { direction: "in" });
  const list = page.getByRole("region", { name: "Today" });
  const row = list.getByRole("listitem").filter({ hasText: `E2E Today filed-${stamp}` });

  // To an address that only ends in the client's: not them.
  await addMessage(p.id, {
    direction: "out",
    kind: "imported",
    toAddr: `jo${p.email}`,
    sentAt: new Date(Date.now() + 1000).toISOString(),
  });
  expect(Date.parse(String((await contactOf(p.id)).last_out_at))).toBe(Date.parse(proposal));
  await page.goto("/admin/projects");
  await expect(row).toContainText("wrote today, not answered yet");
  await page.goto(`/admin/projects/${p.id}`);
  await expect(page.getByText(/Client wrote today, you 3 days ago/)).toBeVisible();

  // To the client under a name with a comma in it, in capitals, beside a
  // venue after a semicolon: them.
  const filedAt = new Date(Date.now() + 2000).toISOString();
  await addMessage(p.id, {
    direction: "out",
    kind: "imported",
    toAddr: `"Smith, E2E" <${p.email.toUpperCase()}>; events@venue.test`,
    sentAt: filedAt,
  });
  expect(Date.parse(String((await contactOf(p.id)).last_out_at))).toBe(Date.parse(filedAt));
  await page.goto("/admin/projects");
  await expect(list).toBeVisible();
  await expect(row).toHaveCount(0);
  await page.goto(`/admin/projects/${p.id}`);
  await expect(page.getByText(/Client wrote today, you today/)).toBeVisible();
});

// Julian's mail from Gmail as julian@ is one gmail row for all its copies,
// every recipient in its to_addr. It counts as him writing only when a copy
// went to the client or the partner, on the board (client_last_contact) and
// the project page (isConversation) alike, although only he sees the row.
// Mail to someone on the Cc list alone leaves the client's message waiting,
// as does an automatic reply from his Gmail, which is kept dropped.
test("Julian's mail from Gmail counts as him writing only when it reached the client or the partner", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const today = studioToday();
  const stamp = Date.now();
  const tag = `gmail-${stamp}`;
  const partner = stampedAddress("partner");
  const planner = stampedAddress("planner");
  const p = await newTodayProject(adminRequest, tag, { partner: { email: partner, name: "Sam Lane" }, cc: [planner] });
  await patchProject(p.id, { status: "proposal-sent" });
  const proposal = `${shiftDay(today, { days: -3 })}T17:00:00Z`;
  await addMessage(p.id, { direction: "out", sentAt: proposal });
  await addMessage(p.id, { direction: "in" });
  const list = page.getByRole("region", { name: "Today" });
  const row = list.getByRole("listitem").filter({ hasText: `E2E Today ${tag}` });
  const later = (ms: number) => new Date(Date.now() + ms).toISOString();
  const fromGmail = (toAddr: string, sentAt: string, o: { status?: string; statusDetail?: string } = {}) =>
    addMessage(p.id, {
      direction: "out",
      kind: "gmail",
      status: o.status ?? "delivered",
      statusDetail: o.statusDetail,
      fromAddr: "Julian Perez <julian@julianperezphotography.com>",
      toAddr,
      subject: "Re: Your proposal",
      sentAt,
    });
  const lastOut = async () => Date.parse(String((await contactOf(p.id)).last_out_at));

  // To the planner on the Cc list alone, and an automatic reply to the
  // client: the client's message still waits, on the board and the page.
  await fromGmail(planner, later(1000));
  await fromGmail(p.email, later(2000), { status: "dropped", statusDetail: GMAIL_AUTOMATIC_DETAIL });
  expect(await lastOut()).toBe(Date.parse(proposal));
  await page.goto("/admin/projects");
  await expect(row).toContainText("wrote today, not answered yet");
  await page.goto(`/admin/projects/${p.id}`);
  await expect(page.getByText(/Client wrote today, you 3 days ago/)).toBeVisible();

  // To a venue and the partner: answered.
  const toPartner = later(3000);
  await fromGmail(`events@venue.test, ${partner}`, toPartner, { status: "sent" });
  expect(await lastOut()).toBe(Date.parse(toPartner));
  await page.goto("/admin/projects");
  await expect(list).toBeVisible();
  await expect(row).toHaveCount(0);
  await page.goto(`/admin/projects/${p.id}`);
  await expect(page.getByText(/Client wrote today, you today/)).toBeVisible();

  // The client writes again, and Julian's answer from Gmail to the client
  // alone clears it.
  await addMessage(p.id, { direction: "in", sentAt: later(4000) });
  await page.goto("/admin/projects");
  await expect(row).toContainText("wrote today, not answered yet");
  const toClient = later(5000);
  await fromGmail(p.email, toClient);
  expect(await lastOut()).toBe(Date.parse(toClient));
  await page.goto("/admin/projects");
  await expect(list).toBeVisible();
  await expect(row).toHaveCount(0);
  await page.goto(`/admin/projects/${p.id}`);
  await expect(page.getByText(/Client wrote today, you today/)).toBeVisible();
});

// The partner's writing is the couple's (client_last_contact reads the
// sender's address against the client's and the partner's): their reply,
// portal post and repeat inquiry count as the client writing, and their held
// email is the held-reply row, every row naming the client. Mail from someone
// on the Cc list never counts. Once the partner is taken off, what they wrote
// stops counting, on the board and the page alike.
test("the partner's writing counts as the client's, under the client's first name, until they're taken off", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const stamp = Date.now();
  const tag = `partner-${stamp}`;
  const partner = stampedAddress("partner");
  const planner = stampedAddress("planner");
  const p = await newTodayProject(adminRequest, tag, { partner: { email: partner, name: "Sam Lane" }, cc: [planner] });
  await patchProject(p.id, { status: "proposal-sent" });
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const day = (iso: string) => dayAgo(studioDayOf(iso), studioToday());
  const list = page.getByRole("region", { name: "Today" });
  const row = list.getByRole("listitem").filter({ hasText: `E2E Today ${tag}` });

  const proposal = ago(60);
  await addMessage(p.id, { direction: "out", subject: "Your proposal", sentAt: proposal });
  // Someone on the Cc list writes with the client copied, then again in mail
  // that couldn't be verified: neither is the couple.
  await addMessage(p.id, { direction: "in", fromAddr: planner, ccAddr: p.email, sentAt: ago(55) });
  await addMessage(p.id, { direction: "in", status: "unverified", singleSender: true, fromAddr: planner, sentAt: ago(54) });
  let contact = await contactOf(p.id);
  expect(contact.last_in_at ?? null).toBeNull();
  expect(contact.last_held_at ?? null).toBeNull();
  await page.goto("/admin/projects");
  await expect(list).toBeVisible();
  await expect(row).toHaveCount(0);

  // The partner's email that couldn't be verified (their name, in capitals):
  // the held-reply row, naming the client.
  const heldAt = ago(40);
  await addMessage(p.id, {
    direction: "in",
    status: "unverified",
    singleSender: true,
    fromAddr: `Sam Lane <${partner.toUpperCase()}>`,
    body: "Is the date still free?",
    sentAt: heldAt,
  });
  contact = await contactOf(p.id);
  expect(Date.parse(String(contact.last_held_at))).toBe(Date.parse(heldAt));
  expect(contact.last_in_at ?? null).toBeNull();
  await page.goto("/admin/projects");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(`E2E's reply is held, check it's theirs (${day(heldAt)})`);
  await expect(row).not.toContainText("Sam");

  // The partner's verified reply, their portal post and a repeat inquiry
  // from their address: the client writing, under the client's name.
  await addMessage(p.id, { direction: "in", fromAddr: partner, body: "We'd like the Silver package.", sentAt: ago(30) });
  await addMessage(p.id, {
    direction: "in",
    channel: "portal",
    kind: "portal",
    fromAddr: partner,
    body: "Posted in the portal.",
    sentAt: ago(20),
  });
  const inquiryAt = ago(10);
  await addMessage(p.id, {
    direction: "in",
    kind: "inquiry",
    fromAddr: partner,
    subject: "New inquiry: weddings",
    body: "Could we add an engagement session?",
    sentAt: inquiryAt,
  });
  contact = await contactOf(p.id);
  expect(Date.parse(String(contact.last_in_at))).toBe(Date.parse(inquiryAt));
  await page.goto("/admin/projects");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(`E2E wrote ${day(inquiryAt)}, not answered yet`);
  await expect(row).not.toContainText("reply is held");
  await expect(row).not.toContainText("Sam");
  await page.goto(`/admin/projects/${p.id}`);
  await expect(page.getByText(`Client wrote ${day(inquiryAt)}, you ${day(proposal)}`)).toBeVisible();

  // Taken off the project: their reply, post, inquiry and held email stop
  // counting. Only Julian's own email is left.
  await patchProject(p.id, { partner_email: null });
  contact = await contactOf(p.id);
  expect(contact.last_in_at ?? null).toBeNull();
  expect(contact.last_held_at ?? null).toBeNull();
  expect(Date.parse(String(contact.last_out_at))).toBe(Date.parse(proposal));
  await page.goto("/admin/projects");
  await expect(list).toBeVisible();
  await expect(row).toHaveCount(0);
  await page.goto(`/admin/projects/${p.id}`);
  await expect(page.getByText(`You wrote ${day(proposal)}`)).toBeVisible();
  await expect(page.getByText(/Client wrote/)).toHaveCount(0);
});

// A held email from the client's address, against the store: only the
// client's own held mail counts (client_last_contact.last_held_at), the row
// can be marked handled, a newer one comes back, confirming it turns it into
// the "wrote" row, and an answer clears the board.
test("a held reply from the client is on the board until it's checked, confirmed or answered", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const stamp = Date.now();
  const tag = `held-${stamp}`;
  const id = await newProject(adminRequest, tag);
  const { email } = (await readProject(id, "email")) as { email: string };
  await patchProject(id, { status: "proposal-sent" });
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const lastContact = async () => {
    const { data } = await testStore()!
      .from("client_last_contact")
      .select("last_in_at, last_out_at, last_held_at")
      .eq("project_id", id)
      .maybeSingle();
    return (data ?? {}) as { last_in_at?: string | null; last_out_at?: string | null; last_held_at?: string | null };
  };
  const proposal = ago(40);
  await addMessage(id, { direction: "out", subject: "Your proposal", sentAt: proposal });
  // The client's held email, from their address in another case and with a
  // name: theirs all the same.
  const firstHeld = ago(30);
  await addMessage(id, {
    direction: "in",
    status: "unverified",
    singleSender: true,
    fromAddr: `E2E Today <${email.toUpperCase()}>`,
    body: "Is the date still free?",
    sentAt: firstHeld,
  });
  // Newer held mail that isn't the client's, and the owner's own held reply,
  // which never went: none of it moves the row.
  await addMessage(id, {
    direction: "in",
    status: "unverified",
    singleSender: true,
    fromAddr: "Second <second@shooters.test>",
    sentAt: ago(25),
  });
  await addMessage(id, { direction: "in", status: "unverified", fromAddr: "stranger@elsewhere.test", sentAt: ago(24) });
  await addMessage(id, { direction: "out", kind: "relay", status: "unverified", sentAt: ago(23) });
  const before = await lastContact();
  expect(Date.parse(String(before.last_held_at))).toBe(Date.parse(firstHeld));
  expect(before.last_in_at ?? null).toBeNull();
  expect(Date.parse(String(before.last_out_at))).toBe(Date.parse(proposal));

  await page.goto("/admin/projects");
  const list = page.getByRole("region", { name: "Today" });
  const row = list.getByRole("listitem").filter({ hasText: `E2E Today ${tag}` });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(`E2E's reply is held, check it's theirs (${dayAgo(studioDayOf(firstHeld), studioToday())})`);
  await expect(row.getByRole("link", { name: "Open" })).toHaveAttribute("href", `/admin/projects/${id}?tab=messages`);

  // Checked another way: marked handled under its own key, and gone.
  // (Pressed again until the page is live, so the press reaches it.)
  await expect(async () => {
    if (await row.count()) await row.getByRole("button", { name: "Handled", exact: true }).click({ timeout: 2_000 });
    await expect(row).toHaveCount(0, { timeout: 3_000 });
  }).toPass();
  expect((await readProject(id, "today_dismissed")).today_dismissed).toEqual({
    [`held:${before.last_held_at}`]: "handled",
  });

  // A newer held email is a new row.
  const secondAt = ago(10);
  const secondHeld = await addMessage(id, {
    direction: "in",
    status: "unverified",
    singleSender: true,
    body: "Also, can we bring the dog?",
    sentAt: secondAt,
  });
  await page.goto("/admin/projects");
  await expect(row).toContainText(`E2E's reply is held, check it's theirs (${dayAgo(studioDayOf(secondAt), studioToday())})`);

  // Confirmed as theirs: it's the client writing, so the "wrote" row shows
  // instead (the older held one behind it is overtaken).
  const confirmed = await adminRequest.post("/api/admin/messages", {
    data: { action: "confirm", projectId: id, messageId: secondHeld },
    timeout: 60_000,
  });
  expect(confirmed.status(), await confirmed.text()).toBe(200);
  await page.goto("/admin/projects");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(`E2E wrote ${dayAgo(studioDayOf(secondAt), studioToday())}, not answered yet`);
  await expect(row).not.toContainText("reply is held");

  // Answered (Julian's reply from Gmail, relayed): nothing of theirs waits.
  await addMessage(id, {
    direction: "out",
    kind: "relay",
    subject: "Re: Your proposal",
    sentAt: new Date(Date.now() + 1000).toISOString(),
  });
  await page.goto("/admin/projects");
  await expect(row).toHaveCount(0);
});

// Answers held for review are on the board from the read every project list
// makes (listClients), on an open and on a closed project alike. Marking the
// row handled hides it and leaves the answers held, for the project page's
// Accept or Discard.
test("answers held for review are on the board for an open and an archived project, and handling the row leaves them held", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const stamp = Date.now();
  const open = await newProject(adminRequest, `review-${stamp}`);
  const closed = await newProject(adminRequest, `review-shut-${stamp}`);
  const at = new Date(Date.now() - 60_000).toISOString();
  const held = {
    questionnaire_pending: JSON.stringify({ fullName: "E2E Held", gettingReady: "Yes" }),
    questionnaire_pending_service: "weddings",
    questionnaire_pending_at: at,
  };
  await patchProject(open, { status: "booked", questionnaire_snapshot: JSON.stringify({ gettingReady: "No" }), ...held });
  await patchProject(closed, { status: "archived", ...held });
  // The time as the store gives it back, which the row's key carries.
  const storedAt = async (id: string) => String((await readProject(id, "questionnaire_pending_at")).questionnaire_pending_at);
  const openAt = await storedAt(open);
  expect(Date.parse(openAt)).toBe(Date.parse(at));

  await page.goto("/admin/projects");
  const list = page.getByRole("region", { name: "Today" });
  const task = (tag: string) =>
    list
      .getByRole("listitem")
      .filter({ hasText: `E2E Today ${tag}` })
      .getByRole("listitem")
      .filter({ hasText: "Questionnaire answers came without the link" });
  const reason = `Questionnaire answers came without the link, review them (${dayAgo(studioDayOf(at), studioToday())})`;
  for (const [tag, id] of [
    [`review-${stamp}`, open],
    [`review-shut-${stamp}`, closed],
  ]) {
    await expect(task(tag)).toHaveCount(1);
    await expect(task(tag)).toContainText(reason);
    await expect(task(tag).getByRole("link", { name: "Review" })).toHaveAttribute("href", `/admin/projects/${id}#held-answers`);
  }

  // Marked handled under its own key: gone from the board, the answers still
  // held. (Pressed again until the page is live, so the press reaches it.)
  const row = task(`review-${stamp}`);
  await expect(async () => {
    if (await row.count()) await row.getByRole("button", { name: "Handled", exact: true }).click({ timeout: 2_000 });
    await expect(row).toHaveCount(0, { timeout: 3_000 });
  }).toPass();
  expect(await readProject(open, "today_dismissed, questionnaire_pending, questionnaire_pending_at")).toEqual({
    today_dismissed: { [`questionnaire-review:${openAt}`]: "handled" },
    questionnaire_pending: held.questionnaire_pending,
    questionnaire_pending_at: openAt,
  });
  await expect(task(`review-shut-${stamp}`)).toHaveCount(1);
});

// ── A booking's last contact ──
// The sessions of a booking are one conversation: the reply row shows once, on
// the session that holds the answer, and every other row stays its session's
// own.

// Two sessions as the pure rules read them, in session order, each carrying
// the booking's contact the way attachBookings sets it.
const bookedRows = (sessions: (TodayProject & { status: string })[]) => {
  const contact = bookingContact(sessions, TODAY)!;
  return todayRows(
    sessions.map((s) => ({ ...s, booking: contactOn(s.id, contact, "Session") })),
    TODAY,
    terms(),
  );
};

// Edge row: the holder archived, lost or declined.
test("a booking's reply row moves to the current session when the one the client wrote on is closed", () => {
  for (const status of ["archived", "lost", "declined"]) {
    const rows = bookedRows([
      { id: "a", name: "A", status, lastInAt: "2026-11-23T15:00:00Z" },
      { id: "b", name: "B", status: "planning" },
    ]);
    expect(rows.map((r) => `${r.projectId}:${r.rule}`), status).toEqual(["b:reply"]);
  }
});

test("each session's shoot asks for its own thank-you, and a closed one never does", () => {
  const rows = (sessions: Parameters<typeof bookedRows>[0]) => bookedRows(sessions).map((r) => `${r.projectId}:${r.key}`);
  const engagement = { id: "a", name: "A", status: "shot", eventDate: "2026-11-10" };
  const wedding = { id: "b", name: "B", status: "scheduled", eventDate: "2026-11-21" };
  expect(rows([engagement, wedding])).toEqual(["a:thank-you:2026-11-10", "b:thank-you:2026-11-21"]);
  // The wedding still to come, or the engagement's thank-you sent.
  expect(rows([engagement, { ...wedding, eventDate: "2027-06-12" }])).toEqual(["a:thank-you:2026-11-10"]);
  expect(rows([{ ...engagement, status: "editing" }, wedding])).toEqual(["b:thank-you:2026-11-21"]);
  // Handled on one, the other's stays.
  expect(rows([{ ...engagement, todayDismissed: { "thank-you:2026-11-10": "handled" } }, wedding])).toEqual([
    "b:thank-you:2026-11-21",
  ]);
  for (const status of ["archived", "lost", "declined", "complete"]) {
    expect(rows([{ ...engagement, status }, wedding]), status).toEqual(["b:thank-you:2026-11-21"]);
  }
});

// Edge row: a grouped lead nothing went to.
test("a grouped lead nothing went to keeps its own inquiry row, whichever session the couple wrote on", () => {
  const lead = { id: "a", name: "A", status: "new-inquiry" };
  const booked = { id: "b", name: "B", status: "planning", lastInAt: "2026-11-23T15:00:00Z" };
  expect(bookedRows([lead, booked]).map((r) => `${r.projectId}:${r.rule}`).sort()).toEqual(["a:inquiry", "b:reply"]);
  // The couple wrote on the lead too, earlier, and Julian answered on the
  // other session alone: nothing has gone out on the lead.
  const wrote = { ...lead, lastInAt: "2026-11-22T15:00:00Z" };
  const answered = { ...booked, lastOutAt: "2026-11-24T15:00:00Z" };
  expect(bookedRows([wrote, answered]).map((r) => `${r.projectId}:${r.rule}`)).toEqual(["a:inquiry"]);
});

test("a mark settles a grouped lead's inquiry only when it's on a message written on that lead", () => {
  const rows = (sessions: Parameters<typeof bookedRows>[0]) => bookedRows(sessions).map((r) => `${r.projectId}:${r.rule}`);
  const at = "2026-11-22T15:00:00Z";
  const later = "2026-11-23T15:00:00Z";
  const lead = { id: "a", name: "A", status: "new-inquiry" };

  // The lead holds the answer only because the other session is archived, and
  // the message marked handled was written there: the lead still waits.
  const thanked = { id: "b", name: "B", status: "archived", lastInAt: at, todayDismissed: { [`reply:${at}`]: "handled" } };
  expect(rows([lead, thanked])).toEqual(["a:inquiry"]);

  // Its own message handled, or snoozed past today: it stays settled when
  // either side then writes on the other session.
  for (const mark of ["handled", "2026-12-24"]) {
    const settled = { ...lead, lastInAt: at, todayDismissed: { [`reply:${at}`]: mark } };
    const other = { id: "b", name: "B", status: "planning" };
    expect(rows([settled, other]), mark).toEqual([]);
    expect(rows([settled, { ...other, lastInAt: later }]), mark).toEqual(["b:reply"]);
    expect(rows([settled, { ...other, lastOutAt: later }]), mark).toEqual([]);
  }
});

test("a lost lead writing back shows when every session of its booking is closed", () => {
  const back = {
    id: "a",
    name: "A",
    status: "lost",
    lastInAt: "2026-11-22T15:00:00Z",
    statusHistory: [
      { status: "new-inquiry", changedAt: "2026-10-01T15:00:00Z" },
      { status: "lost", changedAt: "2026-11-01T15:00:00Z" },
    ],
  };
  for (const status of ["declined", "archived"]) {
    const rows = bookedRows([back, { id: "b", name: "B", status }]);
    expect(rows.map((r) => `${r.projectId}:${r.rule}`), status).toEqual(["a:reply"]);
  }
});

// ── A booking's own payments and contract ──
// The payments due on the booking show once, on the session it stands at; and
// its contract, while it stands in for a lead's own, hides that lead's hold
// and inquiry rows.

type MoneySession = BookingSession & Partial<TodayProject>;
const payment = (id: string, over: Partial<BookingPayment> = {}): BookingPayment => ({
  id,
  kind: "payment",
  label: "Second payment",
  dueAt: "2026-12-01",
  url: `https://sq.example/${id}`,
  addedAt: "2026-10-05T17:00:00Z",
  ...over,
});
const contractOn = (over: Partial<BookingMoney> = {}): BookingMoney => ({
  contractUrl: "https://sq.example/c",
  contractAddedAt: "2026-10-05T17:00:00Z",
  payments: [],
  ...over,
});
// The sessions' rows (given in session order), as attachBookings tags them.
const moneyRows = (money: BookingMoney, sessions: MoneySession[], today = TODAY) => {
  const booking = { id: "b", label: "Lane wedding", notes: "", createdAt: "2026-10-01T17:00:00Z", money };
  const people = sessions.map((s) => ({ email: "avery@example.com", ...s }));
  const contact = bookingContact(people, today)!;
  const on = bookingTodayOn(booking, people, today);
  return todayRows(
    people.map((s) => ({ ...s, name: s.id.toUpperCase(), booking: { ...on.get(s.id), ...contactOn(s.id, contact, "Session") } })),
    today,
    terms(false),
  );
};
const named = (rows: ReturnType<typeof moneyRows>) => rows.map((r) => `${r.projectId}:${r.rule}`);

test("a booking's payments due within a week show once each, on the session it stands at", () => {
  const sessions: MoneySession[] = [
    { id: "a", status: "delivered" },
    { id: "b", status: "planning" },
    { id: "c", status: "booked" },
  ];
  const rows = moneyRows(
    {
      payments: [
        payment("p1"),
        payment("p2", { label: "Album", url: undefined }),
        payment("late", { label: "Extra hour", dueAt: "2026-11-20" }),
        payment("today", { label: "Prints", dueAt: TODAY }),
        // Not yet, undated, and paid.
        payment("far", { dueAt: "2026-12-03" }),
        payment("undated", { dueAt: undefined }),
        payment("paid", { paidAt: "2026-11-01" }),
      ],
    },
    sessions,
  );
  const remind = (id: string) => ({
    label: "Send a reminder",
    href: `/admin/projects/b?compose=payment-reminder&pay=${id}#compose`,
  });
  expect(rows.map(({ projectId, rule, key, reason, action }) => ({ projectId, rule, key, reason, action }))).toEqual([
    {
      projectId: "b",
      rule: "payment",
      key: "payment:late:2026-11-20:overdue",
      reason: "Extra hour for Lane wedding overdue since November 20, 2026",
      action: remind("late"),
    },
    {
      projectId: "b",
      rule: "payment",
      key: "payment:today:2026-11-25:due",
      reason: "Prints for Lane wedding due today",
      action: remind("today"),
    },
    {
      projectId: "b",
      rule: "payment",
      key: "payment:p1:2026-12-01:due",
      reason: "Second payment for Lane wedding due December 1, 2026",
      action: remind("p1"),
    },
    {
      projectId: "b",
      rule: "payment",
      key: "payment:p2:2026-12-01:due",
      reason: "Album for Lane wedding due December 1, 2026, no invoice yet",
      action: { label: "Add its invoice", href: "/admin/projects/b?tab=details#booking-money" },
    },
  ]);
});

test("a booking's payment handled on one session stays hidden when the booking moves on, and closed sessions carry none", () => {
  const money: BookingMoney = { payments: [payment("p1")] };
  const handled = { todayDismissed: { "payment:p1:2026-12-01:due": "handled" } };
  expect(named(moneyRows(money, [{ id: "a", status: "planning" }, { id: "b", status: "planning" }]))).toEqual(["a:payment"]);
  expect(moneyRows(money, [{ id: "a", status: "planning", ...handled }, { id: "b", status: "planning" }])).toEqual([]);
  for (const status of ["complete", "archived"]) {
    expect(moneyRows(money, [{ id: "a", status, ...handled }, { id: "b", status: "planning" }]), status).toEqual([]);
  }
  // Snoozed there: back on its day, on the session the booking stands at by then.
  const snoozed = { todayDismissed: { "payment:p1:2026-12-01:due": "2026-11-28" } };
  const later: MoneySession[] = [{ id: "a", status: "archived", ...snoozed }, { id: "b", status: "planning" }];
  expect(moneyRows(money, later)).toEqual([]);
  expect(named(moneyRows(money, later, "2026-11-28"))).toEqual(["b:payment"]);
  // Handled while it was coming due, it shows once it's overdue.
  expect(named(moneyRows(money, [{ id: "a", status: "planning", ...handled }], "2026-12-02"))).toEqual(["a:payment"]);

  // The session it stood at archived: the last live one, a Complete one too.
  for (const status of ["archived", "lost", "declined"]) {
    const closed: MoneySession = { id: "b", status };
    expect(named(moneyRows(money, [{ id: "a", status: "complete" }, closed])), status).toEqual(["a:payment"]);
    expect(moneyRows(money, [{ id: "a", status: "archived" }, closed]), status).toEqual([]);
  }
});

test("the booking's contract hides a lead's hold and inquiry rows until a session is Booked, then only an included lead's", () => {
  const hold = { holdUntil: "2026-11-20" };
  const lead = (over: Partial<MoneySession> = {}): MoneySession => ({ id: "l", status: "proposal-sent", ...hold, ...over });
  const inquiry = (over: Partial<MoneySession> = {}): MoneySession => ({
    id: "l",
    status: "new-inquiry",
    createdAt: "2026-11-20T15:00:00Z",
    ...over,
  });
  const other = (status: string, over: Partial<MoneySession> = {}): MoneySession => ({ id: "w", status, ...over });
  // Every session a lead: the contract asks for each of them.
  expect(moneyRows(contractOn(), [lead(), other("in-conversation")])).toEqual([]);
  expect(moneyRows(contractOn(), [inquiry(), other("in-conversation")])).toEqual([]);
  // No contract in: as a one-off.
  expect(named(moneyRows({ payments: [] }, [lead(), other("in-conversation")]))).toEqual(["l:hold"]);
  const retainer = payment("r", { kind: "retainer", label: "Retainer", dueAt: "2027-03-01" });
  expect(named(moneyRows({ payments: [retainer] }, [inquiry(), other("in-conversation")]))).toEqual(["l:inquiry"]);
  // The retainer on the booking and the contract a file on one of the leads.
  const holding = other("in-conversation", { documents: [{ type: "contract", uploadedBy: "julian" }] });
  expect(moneyRows({ payments: [retainer] }, [lead(), holding])).toEqual([]);

  // Under way: the rows are back, but for a lead another's package includes.
  for (const status of ["booked", "contract-signed", "delivered", "complete"]) {
    expect(named(moneyRows(contractOn(), [lead(), other(status)])), status).toEqual(["l:hold"]);
    expect(named(moneyRows(contractOn(), [inquiry(), other(status)])), status).toEqual(["l:inquiry"]);
    for (const lead_status of ["new-inquiry", "responded", "in-conversation", "proposal-sent"]) {
      const included = lead({ status: lead_status, includedIn: "Premium", createdAt: "2026-11-20T15:00:00Z" });
      expect(moneyRows(contractOn(), [included, other(status)]), `${status} ${lead_status}`).toEqual([]);
    }
  }
  // A closed one says nothing, and neither does one with a contract of its own.
  expect(moneyRows(contractOn(), [lead(), other("lost")])).toEqual([]);
  const own = other("booked", { documents: [{ type: "contract", uploadedBy: "julian" }] });
  expect(moneyRows(contractOn(), [lead(), own])).toEqual([]);
});

// A booking of two sessions of one client on the test store, both past the
// inquiry, `first` the earlier in session order.
const bookedPair = async (request: APIRequestContext, tag: string) => {
  const first = await newTodayProject(request, `${tag}-first`, { eventDate: "2027-03-06" });
  const second = await newTodayProject(request, `${tag}-second`, { email: first.email, eventDate: "2027-09-04" });
  await newBooking(request, [first, second], `E2E Today booking ${tag}`);
  await patchProject(first.id, { status: "planning" });
  await patchProject(second.id, { status: "planning" });
  return { first: first.id, second: second.id };
};

// A session's block on the board's Today list, its reply row and its card.
const boardOf = (page: Page) => {
  const list = page.getByRole("region", { name: "Today" });
  const block = (tag: string) => list.getByRole("listitem").filter({ hasText: `E2E Today ${tag}` });
  return {
    list,
    block,
    reply: (tag: string) => block(tag).getByRole("listitem").filter({ hasText: "not answered yet" }),
    card: (id: string) => page.locator(`a[href="/admin/projects/${id}"]`).filter({ hasText: /wrote/ }),
    open: async () => {
      await page.goto("/admin/projects");
      await expect(list).toBeVisible();
    },
  };
};

// Edge rows: the client wrote on the engagement, Julian answered on the
// wedding; the client writes again on the wedding; the board's contact line on
// each session's card.
test("an answer on one session settles the booking, and the next message is one row on its own session", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const tag = `booking-answer-${Date.now()}`;
  const { first, second } = await bookedPair(adminRequest, tag);
  const board = boardOf(page);
  const later = (ms: number) => new Date(Date.now() + ms).toISOString();

  await addMessage(first, { direction: "in", sentAt: later(0) });
  await addMessage(second, { direction: "out", sentAt: later(0) });
  await board.open();
  await expect(board.block(`${tag}-first`)).toHaveCount(0);
  await expect(board.block(`${tag}-second`)).toHaveCount(0);
  // Each card reads the booking's two sides, though each session holds one.
  for (const id of [first, second]) await expect(board.card(id)).toContainText("Client wrote today, you today");

  await addMessage(second, { direction: "in", sentAt: later(1000) });
  await board.open();
  await expect(board.reply(`${tag}-second`)).toHaveCount(1);
  await expect(board.reply(`${tag}-second`).getByRole("link", { name: "Reply" })).toHaveAttribute(
    "href",
    `/admin/projects/${second}?tab=messages#compose`,
  );
  await expect(board.block(`${tag}-first`)).toHaveCount(0);
});

// Edge row: the client wrote on both sessions at the same moment.
test("messages at the same moment put the booking's row on the earlier session", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const tag = `booking-tie-${Date.now()}`;
  const { first, second } = await bookedPair(adminRequest, tag);
  const sentAt = new Date().toISOString();
  await addMessage(second, { direction: "in", sentAt });
  await addMessage(first, { direction: "in", sentAt });
  const board = boardOf(page);
  await board.open();
  await expect(board.reply(`${tag}-first`)).toHaveCount(1);
  await expect(board.block(`${tag}-second`)).toHaveCount(0);
});

// Edge rows: the client writes on a Complete engagement while the wedding is
// in Planning (Today's row); marked handled, then the holder is archived.
test("a Complete session the client wrote on keeps the row, and a handled one stays hidden when it is archived", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const tag = `booking-handled-${Date.now()}`;
  const { first } = await bookedPair(adminRequest, tag);
  await patchProject(first, { status: "complete" });
  await addMessage(first, { direction: "in" });
  const board = boardOf(page);
  await board.open();
  const row = board.reply(`${tag}-first`);
  await expect(row.getByRole("link", { name: "Reply" })).toHaveAttribute(
    "href",
    `/admin/projects/${first}?tab=messages#compose`,
  );
  await expect(board.block(`${tag}-second`)).toHaveCount(0);

  // Pressed again until the page is live, so the press reaches it.
  await expect(async () => {
    if (await row.count()) await row.getByRole("button", { name: "Handled", exact: true }).click({ timeout: 2_000 });
    await expect(row).toHaveCount(0, { timeout: 3_000 });
  }).toPass();
  await patchProject(first, { status: "archived" });
  await board.open();
  await expect(board.block(`${tag}-first`)).toHaveCount(0);
  await expect(board.block(`${tag}-second`)).toHaveCount(0);
});

// Edge row: the holder archived, lost or declined, on the board.
test("an archived session's unanswered message shows on the booking's current session", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const tag = `booking-closed-${Date.now()}`;
  const { first, second } = await bookedPair(adminRequest, tag);
  await addMessage(first, { direction: "in" });
  await patchProject(first, { status: "archived" });
  const board = boardOf(page);
  await board.open();
  await expect(board.reply(`${tag}-second`).getByRole("link", { name: "Reply" })).toHaveAttribute(
    "href",
    `/admin/projects/${second}?tab=messages#compose`,
  );
  await expect(board.block(`${tag}-first`)).toHaveCount(0);
});

// Edge row: a session whose pair was broken by hand.
test("a session whose partner was changed by hand counts alone, on the board and the page", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const tag = `booking-pair-${Date.now()}`;
  const { first, second } = await bookedPair(adminRequest, tag);
  await patchProject(second, { partner_email: stampedAddress("today broken pair") });
  await addMessage(first, { direction: "in" });
  await addMessage(second, { direction: "out" });
  const board = boardOf(page);
  await board.open();
  await expect(board.reply(`${tag}-first`)).toHaveCount(1);
  await expect(board.card(first)).toContainText("wrote today, not answered yet");
  await expect(board.card(first)).not.toContainText("you today");
  await expect(board.card(second)).toContainText("You wrote today");
  await expect(board.card(second)).not.toContainText("Client wrote");
  await page.goto(`/admin/projects/${first}`);
  await expect(page.getByText(/Client wrote today/)).toBeVisible();
  await expect(page.getByText(/Client wrote today, you/)).toHaveCount(0);
  await page.goto(`/admin/projects/${second}`);
  await expect(page.getByText(/You wrote today/)).toBeVisible();
  await expect(page.getByText(/Client wrote/)).toHaveCount(0);
});

// Edge row: a held email on the engagement, then Julian writes on the wedding.
test("a held email stays on its session after an answer on another", async ({ adminRequest, adminPage: page }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const tag = `booking-held-${Date.now()}`;
  const { first, second } = await bookedPair(adminRequest, tag);
  await addMessage(first, {
    direction: "in",
    status: "unverified",
    singleSender: true,
    sentAt: new Date(Date.now() - 60_000).toISOString(),
  });
  await addMessage(second, { direction: "out" });
  const board = boardOf(page);
  await board.open();
  const held = board.block(`${tag}-first`).getByRole("listitem").filter({ hasText: "reply is held" });
  await expect(held.getByRole("link", { name: "Open" })).toHaveAttribute("href", `/admin/projects/${first}?tab=messages`);
  await expect(board.block(`${tag}-second`)).toHaveCount(0);
});

test("a booking's payments due are on the board once, each with its one thing to do, and one handled stays hidden when the session is archived", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const tag = `booking-payments-${Date.now()}`;
  const label = `E2E Today booking ${tag}`;
  const { first, second } = await bookedPair(adminRequest, tag);
  const booking = String((await readProject(first, "bundle_id")).bundle_id);
  const due = shiftDay(studioToday(), { days: 3 });
  await bookingMoney(booking, {
    payments: [payment("p1", { dueAt: due }), payment("p2", { label: "Album", dueAt: due, url: undefined })],
  });
  const board = boardOf(page);
  const row = (session: string, text: string) =>
    board.block(`${tag}-${session}`).getByRole("listitem").filter({ hasText: `${text} for ${label} due` });
  await board.open();
  await expect(row("first", "Second payment").getByRole("link", { name: "Send a reminder" })).toHaveAttribute(
    "href",
    `/admin/projects/${first}?compose=payment-reminder&pay=p1#compose`,
  );
  await expect(row("first", "Album")).toContainText(", no invoice yet");
  await expect(row("first", "Album").getByRole("link", { name: "Add its invoice" })).toHaveAttribute(
    "href",
    `/admin/projects/${first}?tab=details#booking-money`,
  );
  await expect(board.block(`${tag}-second`)).toHaveCount(0);

  // Pressed again until the page is live, so the press reaches it.
  await expect(async () => {
    const handled = row("first", "Second payment");
    if (await handled.count()) await handled.getByRole("button", { name: "Handled", exact: true }).click({ timeout: 2_000 });
    await expect(handled).toHaveCount(0, { timeout: 3_000 });
  }).toPass();
  await patchProject(first, { status: "archived" });
  await board.open();
  await expect(row("second", "Album").getByRole("link", { name: "Add its invoice" })).toHaveAttribute(
    "href",
    `/admin/projects/${second}?tab=details#booking-money`,
  );
  await expect(row("second", "Second payment")).toHaveCount(0);
});

test("a booking's contract keeps its leads' hold and inquiry rows off the board until one is Booked, then only an included lead's", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const stamp = Date.now();
  const today = studioToday();
  const tags = { held: `paper-held-${stamp}`, other: `paper-other-${stamp}`, fresh: `paper-fresh-${stamp}` };
  const held = await newTodayProject(adminRequest, tags.held);
  const other = await newTodayProject(adminRequest, tags.other, { email: held.email });
  const fresh = await newTodayProject(adminRequest, tags.fresh, { email: held.email });
  const booking = await newBooking(adminRequest, [held, other, fresh], `E2E Today paper ${stamp}`);
  // A follow-up keeps each of the first two on the board whatever else shows.
  const anchor = { follow_up_at: today, follow_up_note: "Look in on them" };
  await patchProject(held.id, { ...anchor, status: "proposal-sent", hold_until: shiftDay(today, { days: -2 }) });
  await patchProject(other.id, { ...anchor, status: "in-conversation" });
  await bookingMoney(booking, { contract_url: "https://links.example.com/contract" });

  const board = boardOf(page);
  const rows = (tag: string) => board.block(tag).getByRole("listitem");
  await board.open();
  await expect(rows(tags.held)).toHaveText([/Look in on them/]);
  await expect(rows(tags.other)).toHaveText([/Look in on them/]);
  await expect(board.block(tags.fresh)).toHaveCount(0);

  await patchProject(other.id, { status: "booked" });
  await board.open();
  await expect(rows(tags.held)).toHaveText([/Date hold ended/, /Look in on them/]);
  await expect(rows(tags.fresh)).toHaveText([/New inquiry today, not answered yet/]);

  await patchProject(fresh.id, { included_in: "Premium" });
  await board.open();
  await expect(rows(tags.held)).toHaveText([/Date hold ended/, /Look in on them/]);
  await expect(board.block(tags.fresh)).toHaveCount(0);
});
