import { test, expect } from "@playwright/test";
import { bookingContact, contactOn } from "../../src/lib/bookings";
import { EMAIL_TEMPLATES } from "../../src/lib/email/email-pipeline";
import {
  ANNIVERSARY_NOTE,
  FOLLOW_UP_QUIET,
  RECAP_FOLLOW_UP_NOTE,
  earlierFollowUps,
  followUpState,
  keptFollowUp,
  liveFollowUp,
  ownFollowUp,
  type FollowUpProject,
} from "../../src/lib/follow-up";
import { followUpKey, hiddenByMark } from "../../src/lib/project-state";

// Whether a follow-up still shows, worked out from the project each time it's
// read. No server and no store.

const TODAY = "2027-03-10";
const QUOTE = "Follow up on the quote";
const KICKOFF = "Check the questionnaire came back";
const AGREEMENT = "Check the agreement and retainer came in";
const CHECK_IN = "Last check-in, then close the lead";
const project = (note: string, over: Partial<FollowUpProject> = {}): FollowUpProject => ({
  status: "proposal-sent",
  followUpAt: "2027-03-07",
  followUpNote: note,
  ...over,
});
const quiet = (p: FollowUpProject) => followUpState(p, TODAY)?.quiet;
// Noon at the studio, so the day is the one written.
const at = (day: string) => `${day}T17:00:00Z`;

test("every follow-up a template sets says what it waits for", () => {
  for (const t of EMAIL_TEMPLATES) if (t.followUp) expect(t.followUp.waitsFor, t.id).toBeTruthy();
  expect(ANNIVERSARY_NOTE).toBe("Anniversary email");
});

test("one in his own words, or with none, shows whatever has happened", () => {
  for (const note of ["Call about the album", "", undefined]) {
    const p: FollowUpProject = {
      status: "booked",
      followUpAt: "2027-03-07",
      followUpNote: note,
      eventDate: "2027-01-01",
      questionnaireSnapshot: "{}",
      documents: [{ type: "contract" }],
      lastInAt: at("2027-03-08"),
    };
    expect(liveFollowUp(p, TODAY)).toEqual({ at: "2027-03-07", stored: "2027-03-07", note: note ?? "" });
    expect(ownFollowUp(p)).toBe(true);
  }
  expect(ownFollowUp(project(QUOTE))).toBe(false);
  expect(ownFollowUp({ followUpNote: "Call" })).toBe(false);
  expect(liveFollowUp({ followUpAt: "soon", followUpNote: QUOTE }, TODAY)).toBeUndefined();
  expect(liveFollowUp({}, TODAY)).toBeUndefined();
});

test("the questionnaire's goes once the answers are in or the shoot has passed", () => {
  const p = (over: Partial<FollowUpProject> = {}) => project(KICKOFF, { status: "planning", eventDate: "2027-04-01", ...over });
  expect(quiet(p())).toBeUndefined();
  expect(quiet(p({ questionnaireSnapshot: "Q: A" }))).toBe("questionnaire");
  // Held answers wait for his yes, so nothing is settled yet.
  expect(quiet(p({ questionnairePendingAt: at("2027-03-08") } as Partial<FollowUpProject>))).toBeUndefined();
  expect(quiet(p({ eventDate: "March 9, 2027" }))).toBe("shoot");
  expect(quiet(p({ eventDate: TODAY }))).toBeUndefined();
  expect(quiet(p({ status: "shot" }))).toBe("shoot");
  // Their message has nothing to do with it.
  expect(quiet(p({ lastInAt: at("2027-03-08") }))).toBeUndefined();
});

// He moves it himself: the mark is kept as he does, by the update route.
test("one he set or moved once its wait was over shows on its day, whatever happens after, and one he moved before doesn't", () => {
  const on = (note: string, over: Partial<FollowUpProject>): FollowUpProject => project(note, { followUpAt: TODAY, ...over });
  const back = { status: "planning", eventDate: "2027-04-01", questionnaireSnapshot: "Q: A" };
  const booked = { status: "booked" };
  for (const [note, over, why] of [
    [KICKOFF, back, "questionnaire"],
    [KICKOFF, { status: "planning", eventDate: "2027-03-07" }, "shoot"],
    [AGREEMENT, { status: "contract-signed" }, "signed"],
    [RECAP_FOLLOW_UP_NOTE, booked, "booked"],
    [QUOTE, booked, "booked"],
    [QUOTE, { documents: [{ type: "contract", uploadedBy: "julian" }] }, "booked"],
    // Booked by its booking's contract alone.
    [QUOTE, { booking: { contractIn: true } }, "booked"],
  ] as const) {
    const p = on(note, over);
    expect(quiet(p), `${note}, ${why}`).toBe(why);
    const key = keptFollowUp(p, TODAY)!;
    expect(key, note).toMatch(/^follow-up:2027-03-10:/);
    const moved = { ...p, todayDismissed: { [followUpKey(TODAY)]: TODAY, [key]: TODAY } };
    expect(followUpState(moved, TODAY), note).toEqual({ at: TODAY, stored: TODAY, note });
    // Neither mark hides a row, and only that day and that wait read this one.
    expect(hiddenByMark(TODAY, TODAY)).toBe(false);
    expect(quiet({ ...moved, followUpAt: "2027-03-12" }), note).toBe(why);
  }
  // Answers changed since say nothing new of it.
  const key = keptFollowUp(on(KICKOFF, back), TODAY)!;
  expect(quiet(on(KICKOFF, { ...back, questionnaireSnapshot: "Q: B", todayDismissed: { [key]: "2027-03-01" } }))).toBeUndefined();
  expect(quiet(on(AGREEMENT, { status: "contract-signed", todayDismissed: { [key]: "2027-03-01" } }))).toBe("signed");

  // Moved while it still waited, it keeps no mark, so it settles as ever; and
  // one in his own words, or waiting on his reply, needs none.
  for (const p of [
    on(KICKOFF, { ...back, questionnaireSnapshot: "" }),
    on(AGREEMENT, booked),
    on("Call about the album", { ...back, ...booked }),
    on(QUOTE, { lastInAt: at("2027-03-08") }),
    on(ANNIVERSARY_NOTE, back),
  ]) {
    expect(keptFollowUp(p, TODAY), p.followUpNote).toBeUndefined();
  }
  expect(quiet(on(KICKOFF, { ...back, todayDismissed: { [followUpKey(TODAY)]: "2027-03-08" } }))).toBe("questionnaire");
});

test("the agreement's goes at Contract signed, never because answers moved the project on", () => {
  const moved = (...statuses: string[]) => statuses.map((status) => ({ status, changedAt: at("2027-03-01") }));
  expect(quiet(project(AGREEMENT, { status: "booked" }))).toBeUndefined();
  expect(quiet(project(AGREEMENT, { status: "contract-signed" }))).toBe("signed");
  expect(quiet(project(AGREEMENT, { status: "planning", statusHistory: moved("booked", "planning") }))).toBeUndefined();
  expect(
    quiet(project(AGREEMENT, { status: "planning", statusHistory: moved("booked", "contract-signed", "planning") })),
  ).toBe("signed");
});

test("a lead's goes for good once they're booked, and the call summary's with it", () => {
  for (const t of EMAIL_TEMPLATES.filter((e) => e.followUp?.waitsFor === "reply")) {
    for (const note of [t.followUp!.note, t.formerly?.note].filter((n): n is string => !!n)) {
      expect(quiet(project(note)), note).toBeUndefined();
      expect(quiet(project(note, { status: "booked" })), note).toBe("booked");
      expect(quiet(project(note, { documents: [{ type: "contract" }] })), note).toBe("booked");
      expect(quiet(project(note, { booking: { contractIn: true } })), note).toBe("booked");
    }
  }
  for (const note of [RECAP_FOLLOW_UP_NOTE, "Send the recap and proposal"]) {
    expect(quiet(project(note, { status: "booked" }))).toBe("booked");
    expect(quiet(project(note, { lastInAt: at("2027-03-08") }))).toBeUndefined();
  }
});

test("while their message waits, the follow-up waits behind it", () => {
  const wrote = { lastOutAt: at("2027-03-01"), lastInAt: at("2027-03-05") };
  const key = `reply:${wrote.lastInAt}`;
  expect(quiet(project(QUOTE, wrote))).toBe("reply");
  // Handled counts as his answer; a snooze, even one that has ended, doesn't.
  expect(liveFollowUp(project(QUOTE, { ...wrote, todayDismissed: { [key]: "handled" } }), TODAY)?.at).toBe("2027-03-07");
  for (const until of ["2027-03-12", "2027-03-09"]) {
    expect(quiet(project(QUOTE, { ...wrote, todayDismissed: { [key]: until } }))).toBe("reply");
  }
});

test("once he has answered, the days count again from that day, never earlier than the stored one", () => {
  // The quote went on the 1st, for six days: they wrote on the 5th and he
  // answered on the 6th.
  const answered = project(QUOTE, { lastInAt: at("2027-03-05"), lastOutAt: at("2027-03-06") });
  expect(followUpState(answered, TODAY)).toEqual({ at: "2027-03-12", stored: "2027-03-07", note: QUOTE });
  // A message from before it was set, or the same day, changes nothing.
  for (const day of ["2027-02-27", "2027-03-01"]) {
    expect(followUpState({ ...answered, lastInAt: at(day) }, TODAY)?.at, day).toBe("2027-03-07");
  }
  // One he moved out by hand is never pulled back.
  expect(followUpState({ ...answered, followUpAt: "2027-05-01", lastInAt: at("2027-04-27"), lastOutAt: at("2027-04-28") }, TODAY)?.at).toBe("2027-05-04");
  expect(followUpState({ ...answered, followUpAt: "2027-05-01" }, TODAY)?.at).toBe("2027-05-01");
});

test("one he set or moved himself keeps his day until they write after that", () => {
  const moved = (to: string, on: string, wrote: string, answered: string) =>
    followUpState(
      project(QUOTE, {
        followUpAt: to,
        todayDismissed: { [followUpKey(to)]: on },
        lastInAt: at(wrote),
        lastOutAt: at(answered),
      }),
      TODAY,
    )?.at;
  // They wrote before the quote went, and he brought its follow-up forward.
  expect(moved("2027-03-03", "2027-03-02", "2027-02-28", "2027-03-01")).toBe("2027-03-03");
  expect(moved("2027-03-08", "2027-03-06", "2027-03-05", "2027-03-06")).toBe("2027-03-08");
  // They wrote after he moved it, and he answered.
  expect(moved("2027-03-08", "2027-03-06", "2027-03-07", "2027-03-08")).toBe("2027-03-14");
  // On a booking, the day is among this session's own marks.
  const contact = bookingContact([{ id: "b", status: "proposal-sent", lastInAt: at("2027-02-28"), lastOutAt: at("2027-03-01") }], TODAY)!;
  const session = project(QUOTE, { followUpAt: "2027-03-03", booking: contactOn("a", contact, "Session") });
  expect(followUpState(session, TODAY)?.at).toBe("2027-03-07");
  expect(followUpState({ ...session, todayDismissed: { [followUpKey("2027-03-03")]: "2027-03-02" } }, TODAY)?.at).toBe("2027-03-03");
  // The mark hides no row.
  expect(hiddenByMark("2027-03-02", TODAY)).toBe(false);
  expect(hiddenByMark(TODAY, TODAY)).toBe(false);
});

test("a lost lead's check-in shows, and only a message since the close holds it back", () => {
  const lost = (over: Partial<FollowUpProject> = {}) =>
    project(CHECK_IN, {
      status: "lost",
      statusHistory: [{ status: "lost", changedAt: at("2027-02-20") }],
      documents: [{ type: "contract" }],
      ...over,
    });
  expect(quiet(lost())).toBeUndefined();
  expect(quiet(lost({ lastInAt: at("2027-02-10") }))).toBeUndefined();
  expect(quiet(lost({ lastInAt: at("2027-03-05") }))).toBe("reply");
  // No reply row shows on these, so there's nothing to wait behind.
  for (const status of ["archived", "declined"]) {
    expect(quiet(lost({ status, lastInAt: at("2027-03-05") })), status).toBeUndefined();
  }
});

test("on a booking, the row on any session counts for all of them", () => {
  const wrote = at("2027-03-05");
  const session = (id: string, over: object = {}) => ({ id, status: "proposal-sent", ...over });
  const on = (...sessions: ReturnType<typeof session>[]) => {
    const contact = bookingContact(sessions, TODAY)!;
    return project(QUOTE, { booking: contactOn("a", contact, "Session") });
  };
  expect(quiet(on(session("a"), session("b", { lastInAt: wrote })))).toBe("reply");
  const mark = (value: string) => ({ todayDismissed: { [`reply:${wrote}`]: value } });
  expect(quiet(on(session("a", mark("handled")), session("b", { lastInAt: wrote })))).toBeUndefined();
  expect(quiet(on(session("a", mark("2027-03-20")), session("b", { lastInAt: wrote })))).toBe("reply");
  // Every session closed with none lost: no row stands for the message.
  expect(
    quiet(on(session("a", { status: "archived" }), session("b", { status: "archived", lastInAt: wrote }))),
  ).toBeUndefined();
  expect(
    followUpState(on(session("a", { lastOutAt: at("2027-03-06") }), session("b", { lastInAt: wrote })), TODAY)?.at,
  ).toBe("2027-03-12");
});

test("what an earlier stage set includes a lost lead's check-in, and never his own words", () => {
  const notes = earlierFollowUps("contract-signed");
  for (const n of [CHECK_IN, QUOTE, "Follow up on the proposal", AGREEMENT, RECAP_FOLLOW_UP_NOTE]) expect(notes.has(n), n).toBe(true);
  for (const n of [KICKOFF, ANNIVERSARY_NOTE, "", "Call about the album"]) expect(notes.has(n), n).toBe(false);
});

test("each quiet one says why in the header", () => {
  expect(Object.values(FOLLOW_UP_QUIET)).toEqual([
    "Settled: the questionnaire is back.",
    "Settled: the shoot has passed.",
    "Settled: they're booked.",
    "Settled: the contract is signed.",
    "Waiting on your reply first.",
  ]);
});
