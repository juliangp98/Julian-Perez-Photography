import { test, expect } from "@playwright/test";
import { clashList, dateCheck, dateGone, thisDateLine, UNREAD, type DatedProject } from "../../src/lib/date-check";
import { dateLine, dateRefusal, dateWarning, draftDateFact, holdLine } from "../../src/lib/email/date-lines";
import { heldBefore } from "../../src/lib/project-state";

// Whether a date is free, and what each email says of it. No server and no
// store: the same rules the project page, Compose, the send and the alerts
// read.

const TODAY = "2027-03-10";
const lead: DatedProject = {
  id: "lead",
  clientName: "Riley Lane",
  email: "riley@example.com",
  status: "in-conversation",
  serviceType: "weddings",
  eventDate: "2027-06-12",
};
type Other = DatedProject & { id: string };
const other = (over: Partial<Other> = {}): Other => ({
  id: "other",
  clientName: "Avery Stone",
  email: "avery@example.com",
  status: "booked",
  serviceType: "weddings",
  eventDate: "2027-06-12",
  ...over,
});
const check = (project: DatedProject, ...others: Other[]) =>
  dateCheck(project, others, TODAY, (o) => `${o.clientName} project`);

test("a booked project or a running hold takes the date, and anything closed, past its hold or on another day leaves it free", () => {
  expect(check(lead)).toEqual({ state: "free", blocks: false, on: [], theirs: [] });
  expect(check(lead, other()).on).toEqual([{ id: "other", name: "Avery Stone project", kind: "booked", blocks: true }]);
  const held = check(lead, other({ status: "proposal-sent", holdUntil: TODAY }));
  expect(held.on).toEqual([
    { id: "other", name: "Avery Stone project", kind: "held", first: "Avery", until: TODAY, blocks: true },
  ]);
  for (const free of [
    other({ status: "proposal-sent", holdUntil: "2027-03-09" }),
    other({ status: "proposal-sent" }),
    other({ status: "lost", documents: [{ type: "contract" }] }),
    other({ status: "archived" }),
    other({ status: "declined", holdUntil: "2027-04-01" }),
    other({ eventDate: "2027-06-13" }),
    other({ eventDate: undefined }),
    other({ id: "lead" }),
  ]) {
    expect(check(lead, free).state, JSON.stringify(free)).toBe("free");
  }
});

test("a lead with Julian's contract on it or on its booking is booked, whatever its hold says", () => {
  for (const booked of [
    other({ status: "proposal-sent", holdUntil: "2027-04-01", documents: [{ type: "contract" }] }),
    other({ status: "responded", booking: { contractIn: true } }),
  ]) {
    expect(check(lead, booked).on[0].kind).toBe("booked");
  }
  // A contract the client uploaded isn't his.
  expect(check(lead, other({ status: "responded", documents: [{ type: "contract", uploadedBy: "client" }] })).state).toBe(
    "free",
  );
});

test("only a wedding or a wedding film on either side blocks", () => {
  const portrait = { ...lead, serviceType: "graduation" };
  const both = check(portrait, other({ serviceType: "portraiture" }));
  expect(both).toMatchObject({ state: "taken", blocks: false });
  expect(check(portrait, other()).blocks).toBe(true);
  expect(check(portrait, other({ serviceType: "wedding-films" })).blocks).toBe(true);
  expect(check(lead, other({ serviceType: "portraiture" })).blocks).toBe(true);
  expect(check({ ...lead, serviceType: undefined }, other({ serviceType: undefined })).blocks).toBe(false);
  // One day can hold both kinds: any one that blocks is enough.
  expect(check(portrait, other({ serviceType: "portraiture" }), other({ id: "third" })).blocks).toBe(true);
});

test("the couple's own other projects are never a clash, and a shared planner's are", () => {
  const theirs = check(
    { ...lead, partnerEmail: "sam@example.com", bundleId: "b1" },
    other({ id: "film", email: " Riley@Example.com ", serviceType: "wedding-films" }),
    other({ id: "partner", email: "SAM@example.com" }),
    other({ id: "session", email: "changed@example.com", bundleId: "b1" }),
  );
  expect(theirs).toMatchObject({ state: "free", on: [] });
  expect(theirs.theirs.map((t) => t.id)).toEqual(["film", "partner", "session"]);
  // Two projects with no address aren't the same couple.
  expect(check({ ...lead, email: undefined }, other({ email: undefined })).state).toBe("taken");
  const planner = { ccEmails: ["planner@example.com"] };
  expect(check({ ...lead, ...planner } as DatedProject, other(planner as Partial<Other>)).state).toBe("taken");
});

test("a date in words counts as its day, and one that isn't a day is never called free", () => {
  expect(check({ ...lead, eventDate: "June 12, 2027" }, other()).state).toBe("taken");
  expect(check(lead, other({ eventDate: "June 12, 2027" })).state).toBe("taken");
  expect(check({ ...lead, eventDate: "Fall 2027" }, other()).state).toBe("no-day");
  expect(check({ ...lead, eventDate: " " }, other()).state).toBe("no-date");
  expect(check({ ...lead, eventDate: undefined }, other()).state).toBe("no-date");
});

test("the line about the date names who is on it, and gone means booked, not held", () => {
  const taken = check(lead, other(), other({ id: "h", clientName: "Jo Park", status: "proposal-sent", holdUntil: "2027-06-01" }));
  expect(clashList(taken)).toBe("Booked: Avery Stone project; Held for Jo until June 1, 2027");
  expect(thisDateLine(taken)).toBe("This date: Booked: Avery Stone project; Held for Jo until June 1, 2027.");
  expect(thisDateLine(check(lead))).toBeUndefined();
  expect(thisDateLine(UNREAD)).toBeUndefined();
  expect(dateGone(taken)).toBe(true);
  expect(dateGone(check(lead, other({ status: "proposal-sent", holdUntil: "2027-06-01" })))).toBe(false);
  expect(dateGone(check({ ...lead, serviceType: "graduation" }, other({ serviceType: "portraiture" })))).toBe(false);
  expect(dateGone(undefined)).toBe(false);
  expect(clashList(check(lead, other({ clientName: undefined, status: "responded", holdUntil: "2027-06-01" })))).toBe(
    "Held for another lead until June 1, 2027",
  );
});

const free = check(lead);
const blocked = check(lead, other());
const warnOnly = check({ ...lead, serviceType: "graduation" }, other({ serviceType: "portraiture" }));
const noDay = check({ ...lead, eventDate: "Fall 2027" });
const noDate = check({ ...lead, eventDate: "" });

test("the recap and the quote say the date is open only when it is", () => {
  const open = "Your date is open, and I'm holding it for you until March 17, 2027, so no pressure while you decide.";
  expect(dateLine({ check: free }, "2027-03-17")).toBe(open);
  expect(dateLine({ check: warnOnly }, "2027-03-17")).toBe(open);
  expect(dateLine({ check: free })).toContain("until [holdUntil], so");
  expect(dateLine({ check: blocked }, "2027-03-17")).toBe("[This date is taken. Say what you can offer.]");
  for (const unsure of [noDay, UNREAD]) {
    expect(dateLine({ check: unsure }, "2027-03-17")).toBe("[Check the date, then say if it's open.]");
  }
  expect(dateLine({ check: noDate }, "2027-03-17")).toBe("[Ask for their date.]");
});

test("the quote follow-up says what's true of their hold today", () => {
  const line = (over: Partial<Parameters<typeof holdLine>[0]> = {}) =>
    holdLine({ check: free, holdUntil: "2027-03-12", booked: false, today: TODAY, ...over });
  const running = "I know choosing a photographer takes time, so your date is held for you until March 12, 2027.";
  expect(line()).toBe(running);
  // One that closing the project cleared is over, whatever its day was.
  const cleared = { holdUntil: undefined, heldBefore: heldBefore({ todayDismissed: { "hold:2027-03-12": TODAY } }) };
  expect(line(cleared)).toBe(line({ holdUntil: "2027-03-01" }));
  expect(line({ ...cleared, booked: true })).toBeUndefined();
  expect(heldBefore({ holdUntil: "2027-03-12", todayDismissed: { "hold:2027-03-12": TODAY } })).toBe(false);
  expect(heldBefore({ todayDismissed: { "follow-up:2027-03-12": TODAY } })).toBe(false);
  expect(heldBefore({})).toBe(false);
  // The hold is a fact, whether or not the date could be checked; its last
  // day still counts.
  expect(line({ check: UNREAD })).toBe(running);
  expect(line({ check: warnOnly })).toBe(running);
  expect(line({ holdUntil: TODAY })).toContain("until March 10, 2027.");
  expect(line({ check: blocked })).toBe(
    "[This date is held for them until March 12, 2027, but it's taken now. Say what you can offer.]",
  );
  const over = { holdUntil: "2027-03-09" };
  const ended = "I know choosing a photographer takes time. The hold on your date has ended, but it's still open if you'd like it.";
  expect(line(over)).toBe(ended);
  expect(line({ ...over, check: warnOnly })).toBe(ended);
  expect(line({ ...over, check: blocked })).toBe("[The hold has ended and this date is taken. Say what you can offer.]");
  for (const unsure of [noDay, noDate, UNREAD]) {
    expect(line({ ...over, check: unsure })).toBe("[The hold has ended. Check the date, then say if it's still open.]");
  }
  expect(line({ holdUntil: undefined })).toBeUndefined();
  expect(line({ booked: true })).toBeUndefined();
});

test("a send that still promises a blocked date is refused, and nothing else is", () => {
  const open = dateLine({ check: free }, "2027-03-17");
  const held = holdLine({ check: free, holdUntil: "2027-03-12", booked: false, today: TODAY })!;
  const over = holdLine({ check: free, holdUntil: "2027-03-01", booked: false, today: TODAY })!;
  expect(dateRefusal(blocked, "discovery-recap", `Hi,\n\n${open}`)).toBe(
    "This email says the date is open, but it's taken. Say what you can offer. Nothing was sent.",
  );
  expect(dateRefusal(blocked, "proposal", open.replace(/'/g, "\u2019").replace("open, and", "open,\nand"))).toContain("is open");
  expect(dateRefusal(blocked, "proposal-follow-up", held)).toContain("is held, but");
  expect(dateRefusal(blocked, "proposal-follow-up", over)).toContain("is still open, but");
  // The follow-up's own words count in the other two as well.
  for (const id of ["discovery-recap", "proposal"]) expect(dateRefusal(blocked, id, held), id).toContain("is held, but");
  for (const promise of [
    "Your wedding date is open!",
    "You mentioned June 12, 2027. That date is open, and I'd love to be there.",
    "Your June 12, 2027 date is open.",
    "The date\u2019s still available.",
  ]) {
    for (const id of ["discovery-recap", "proposal", "proposal-follow-up"]) {
      expect(dateRefusal(blocked, id, promise), `${id}: ${promise}`).toContain("open, but");
    }
  }
  // What he can offer in its place goes, and so does a hold that's over.
  for (const honest of [
    "I'm booked that day, but I can offer the Sunday.",
    "June 12 was just booked. If another date is open for you, I'd love to make it work.",
    "Your date is taken, but the Sunday date is free.",
    "Your date was held for you until June 1, and it's been booked since.",
    "It isn't held for you anymore, I'm sorry.",
    "I'm sorry, June 12 is taken. Another date is still open: June 19.",
    "Your date was only held for you until June 1, and it's been booked since.",
  ]) {
    for (const id of ["proposal", "proposal-follow-up"]) expect(dateRefusal(blocked, id, honest), honest).toBeUndefined();
  }
  for (const goes of [free, warnOnly, noDay, UNREAD]) expect(dateRefusal(goes, "proposal", open)).toBeUndefined();
  // Another email, or a plain reply, isn't one of the three that promise it.
  expect(dateRefusal(blocked, "inquiry-reply", open)).toBeUndefined();
  expect(dateRefusal(blocked, undefined, open)).toBeUndefined();
});

test("Compose warns by what each email says of the date", () => {
  const says = (id: string, text = "", c = blocked) => dateWarning(c, id, text);
  const open = dateLine({ check: free }, "2027-03-17");
  expect(says("proposal", open)).toEqual({
    text: "This email says the date is open, but this date is taken:",
    list: true,
  });
  expect(says("proposal", open, warnOnly)?.list).toBe(true);
  expect(says("proposal", dateLine({ check: blocked }))).toEqual({ text: "This date is taken:", list: true });
  expect(says("proposal-follow-up", "it's still open if you'd like it")?.text).toContain("says the date is still open,");
  for (const id of ["contract-deposit", "booking-welcome", "next-session"]) {
    expect(says(id)?.text, id).toBe("This email confirms the date, but this date is taken:");
  }
  for (const id of ["inquiry-reply", "re-engagement"]) expect(says(id)?.text, id).toBe("Before you say the date is free:");
  expect(says("not-available", "", free)).toEqual({ text: "Nothing is booked or held on this date.", list: false });
  expect(says("not-available")).toBeUndefined();
  expect(says("proposal", open, free)).toBeUndefined();
  expect(says("proposal", open, noDay)).toBeUndefined();
  expect(says("proposal", open, UNREAD)).toEqual({ text: "Couldn't check whether this date is free.", list: false });
  expect(says("gallery-delivery")).toBeUndefined();
  expect(dateWarning(blocked, undefined, open)).toBeUndefined();
});

test("the drafter hears whether the date is free, never whose it is", () => {
  const fact = (check: typeof free, over: { booked?: boolean; ahead?: boolean } = {}) =>
    draftDateFact({ check, booked: false, ahead: true, ...over });
  expect(fact(free)).toBe("The date is free.");
  expect(fact(blocked)).toBe("The date is already taken.");
  for (const c of [warnOnly, noDay, noDate, UNREAD]) expect(fact(c)).toBeUndefined();
  expect(fact(blocked, { booked: true })).toBeUndefined();
  // A past client's own day isn't free for anyone.
  expect(fact(free, { ahead: false })).toBeUndefined();
});
