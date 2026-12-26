import { test, expect } from "@playwright/test";
import { BOOKING_REFUSAL } from "../../src/lib/bookings";
import {
  bundleById,
  givesAwaySurprise,
  isSurprise,
  namesSurprise,
  type CoupleSession,
  type SurpriseSession,
} from "../../src/lib/bundles";
import { answerReachesLine } from "../../src/lib/email/thread-mail";
import {
  canRelease,
  heldForLeftOut,
  LEFT_OUT_DETAIL,
  releaseTarget,
  STRANGER_DETAIL,
} from "../../src/lib/message-visibility";
import { ownerNextStep } from "../../src/lib/next-step";
import { SURPRISE_OVER, SURPRISE_SEEN } from "../../src/lib/people-limits";
import {
  isCouple,
  PARTNER_LEFT_OUT,
  partnerRemovedNote,
  partnerTakenOff,
  PEOPLE_REFUSALS,
  peopleRefusal,
  personFor,
  projectPeople,
  threadRecipients,
  withoutPartner,
  type PeopleRecord,
} from "../../src/lib/project-people";

// A surprise proposal's partner learns of it from nobody until the day has
// passed: which projects are one (isSurprise in src/lib/bundles.ts), which
// bookings would show one to them all the same (givesAwaySurprise there), and
// who an email about one may still reach (withoutPartner in
// src/lib/project-people.ts). No browser, no server, no store.

const TODAY = "2028-03-04";
const BUNDLE = bundleById("proposal-engagement")!.name;

const session = (id: string, over: Partial<SurpriseSession> = {}): SurpriseSession => ({
  id,
  serviceType: "engagements-couples",
  status: "contract-signed",
  ...over,
});
const alone = (over: Partial<SurpriseSession> = {}) => isSurprise(session("p", over), null, TODAY);

test.describe("which projects are a surprise", () => {
  test("a Surprise Proposal, however it's typed, and nothing else on its own", () => {
    for (const packageName of ["Surprise Proposal", " surprise proposal "]) {
      expect(alone({ package: packageName }), packageName).toBe(true);
    }
    for (const packageName of [undefined, "", "Essentials", "Premium", "Maternity + Newborn"]) {
      expect(alone({ package: packageName }), String(packageName)).toBe(false);
    }
  });

  test("a lead counts before any booking exists, by the package or the bundle it asked about", () => {
    for (const packageName of ["Surprise Proposal", BUNDLE]) {
      expect(alone({ package: packageName, status: "new-inquiry" }), packageName).toBe(true);
      expect(namesSurprise(packageName), packageName).toBe(true);
    }
    for (const packageName of [undefined, null, "", "Essentials", "Maternity + Newborn"]) {
      expect(namesSurprise(packageName), String(packageName)).toBe(false);
    }
  });

  test("until its day has passed: no date, a date in words and the day itself haven't, and the next day has", () => {
    const on = (eventDate: string | undefined) => alone({ package: "Surprise Proposal", eventDate });
    for (const day of [undefined, "", "Fall 2027", "TBD", "March 2028", "2028-03-05", "March 5, 2028", TODAY]) {
      expect(on(day), String(day)).toBe(true);
    }
    for (const day of ["2028-03-03", "March 3, 2028", "2027-12-31"]) expect(on(day), day).toBe(false);
  });

  test("shot early has passed, and a closed project without a passed day hasn't", () => {
    const at = (status: string) => alone({ package: "Surprise Proposal", eventDate: "2028-06-01", status });
    for (const status of ["contract-signed", "planning", "scheduled", "archived", "lost", "declined"]) {
      expect(at(status), status).toBe(true);
    }
    for (const status of ["shot", "editing", "delivered", "complete"]) expect(at(status), status).toBe(false);
  });

  test("a closed one that was shot has passed, by its history, and an open one goes by where it stands", () => {
    const at = (status: string, ...held: string[]) =>
      alone({ package: "Surprise Proposal", status, statusHistory: held.map((s) => ({ status: s })) });
    expect(at("archived", "contract-signed", "shot", "delivered", "archived")).toBe(false);
    expect(at("archived", "contract-signed", "shot", "archived")).toBe(false);
    for (const status of ["archived", "lost", "declined"]) expect(at(status, "contract-signed", status), status).toBe(true);
    // Marked Shot by mistake and put back, closed since or not.
    expect(at("planning", "shot", "planning")).toBe(true);
    expect(at("archived", "shot", "planning", "archived")).toBe(true);
  });

  test("one session covers its whole booking, by its real package or the name the bundle gave it", () => {
    const proposal = session("proposal", { package: BUNDLE, projectName: "Surprise proposal", eventDate: "2028-05-01" });
    const engagement = session("engagement", { includedIn: BUNDLE, eventDate: "2028-08-01" });
    const booking = { packageName: BUNDLE, sessions: [proposal, engagement] };
    for (const s of booking.sessions) expect(isSurprise(s, booking, TODAY), s.id).toBe(true);
    // The order they come in and the engagement's own day don't matter.
    const flipped = { ...booking, sessions: [engagement, proposal] };
    for (const s of flipped.sessions) expect(isSurprise(s, flipped, TODAY), s.id).toBe(true);

    // Once the proposal has passed, the engagement after it is no surprise.
    for (const over of [{ eventDate: "2028-03-01" }, { status: "shot" }]) {
      const after = { ...booking, sessions: [{ ...proposal, ...over }, engagement] };
      for (const s of after.sessions) expect(isSurprise(s, after, TODAY), s.id).toBe(false);
    }

    // Booked by hand beside a wedding, it covers the wedding too.
    const wedding = session("wedding", { serviceType: "weddings", package: "Classic", eventDate: "2029-06-01" });
    const own = session("own", { package: "Surprise Proposal" });
    expect(isSurprise(wedding, { packageName: "Our year", sessions: [wedding, own] }, TODAY)).toBe(true);
    expect(isSurprise(wedding, { packageName: "Our year", sessions: [wedding, engagementOnly] }, TODAY)).toBe(false);

    // Taken out of the bundle's booking, its name still says what it is.
    expect(isSurprise({ ...proposal, package: undefined }, null, TODAY)).toBe(true);
  });

  test("a booking that keeps the bundle's name is no surprise once none of its sessions is the proposal", () => {
    const engagement = session("engagement", { includedIn: BUNDLE, eventDate: "2028-08-01" });
    // The proposal was taken out or deleted.
    for (const over of [{}, { package: "Essentials" }, { package: "Essentials", includedIn: undefined }]) {
      const left = { ...engagement, ...over };
      expect(isSurprise(left, { packageName: BUNDLE, sessions: [left] }, TODAY), JSON.stringify(over)).toBe(false);
    }
    // It was swapped for another package and renamed.
    const swapped = session("proposal", { package: "Premium", projectName: "Portraits downtown", eventDate: "2028-05-01" });
    const after = { packageName: BUNDLE, sessions: [swapped, engagement] };
    for (const s of after.sessions) expect(isSurprise(s, after, TODAY), s.id).toBe(false);
    // Swapped alone, the name the bundle gave it still says what it was.
    const named = { packageName: BUNDLE, sessions: [{ ...swapped, projectName: "Surprise proposal" }, engagement] };
    for (const s of named.sessions) expect(isSurprise(s, named, TODAY), s.id).toBe(true);
  });

  test("a proposal that was only renamed is still one, whichever session the booking started from", () => {
    const renamed = { projectName: "Downtown at sunset", eventDate: "2028-05-01" };
    const started = {
      packageName: BUNDLE,
      sessions: [session("proposal", { ...renamed, package: BUNDLE }), session("engagement", { includedIn: BUNDLE })],
    };
    const fromEssentials = {
      packageName: BUNDLE,
      sessions: [session("engagement", { package: "Essentials" }), session("proposal", { ...renamed, includedIn: BUNDLE })],
    };
    for (const booking of [started, fromEssentials]) {
      for (const s of booking.sessions) expect(isSurprise(s, booking, TODAY), s.id).toBe(true);
    }
  });

  test("a booking whose list is missing the project still reads the project itself", () => {
    const own = session("own", { package: "Surprise Proposal" });
    expect(isSurprise(own, { packageName: undefined, sessions: [] }, TODAY)).toBe(true);
    expect(isSurprise(own, { packageName: undefined, sessions: [engagementOnly] }, TODAY)).toBe(true);
  });
});

const engagementOnly = session("other", { package: "Essentials", eventDate: "2028-08-01" });

const CLIENT = "avery@example.com";
const PARTNER = "jordan@example.com";
const PLANNER = "planner@plans.example.test";

test.describe("which bookings give a surprise away", () => {
  // The proposal, with Avery the client and Jordan left out of it, and another
  // session with the two the other way round.
  const averys = { email: CLIENT, partnerEmail: PARTNER };
  const jordans = { email: PARTNER, partnerEmail: CLIENT };
  const proposal: CoupleSession = {
    ...session("proposal", { package: "Surprise Proposal", eventDate: "2028-05-01" }),
    ...averys,
  };
  const family: CoupleSession = {
    ...session("family", { serviceType: "family-portraits", package: "Signature", eventDate: "2028-08-01" }),
    ...jordans,
  };
  const gives = (sessions: CoupleSession[], packageName?: string) => givesAwaySurprise(sessions, packageName, TODAY);

  test("one whose partner is the client on another session, in either order and however the address is typed", () => {
    expect(gives([proposal, family])).toBe(true);
    expect(gives([family, proposal])).toBe(true);
    expect(gives([proposal, { ...family, email: " Jordan@Example.com " }])).toBe(true);
    // The partner's side of the other session doesn't matter: they read it
    // as its client.
    expect(gives([proposal, { ...family, partnerEmail: undefined }])).toBe(true);
  });

  test("not one with the couple the same way round, without a partner, or without a surprise", () => {
    expect(gives([])).toBe(false);
    expect(gives([proposal])).toBe(false);
    expect(gives([proposal, { ...family, ...averys }])).toBe(false);
    expect(gives([proposal, { ...family, email: CLIENT, partnerEmail: undefined }])).toBe(false);
    expect(gives([{ ...proposal, package: "Essentials" }, family])).toBe(false);
    // An older row with the client's own address as its partner's: the client
    // knows.
    expect(gives([{ ...proposal, partnerEmail: CLIENT }, { ...family, ...averys }])).toBe(false);
  });

  test("until the day has passed or it's marked Shot, and called off before that it still does", () => {
    const the = (over: Partial<CoupleSession>) => gives([{ ...proposal, ...over }, family]);
    for (const eventDate of [undefined, "Fall 2028", TODAY]) expect(the({ eventDate }), String(eventDate)).toBe(true);
    expect(the({ eventDate: "2028-03-03" })).toBe(false);
    expect(the({ status: "shot" })).toBe(false);
    for (const status of ["lost", "declined"]) {
      expect(the({ status, statusHistory: [{ status: "contract-signed" }, { status }] }), status).toBe(true);
    }
  });

  test("where only the booking's package names the surprise", () => {
    const unnamed = { ...proposal, package: undefined };
    expect(gives([unnamed, family])).toBe(false);
    expect(gives([unnamed, family], "Our year")).toBe(false);
    expect(gives([unnamed, family], BUNDLE)).toBe(true);
    expect(gives([unnamed, { ...family, ...averys }], BUNDLE)).toBe(false);
  });

  test("the words Julian reads of it, and a partner taken off is known by the note that says so", () => {
    expect(BOOKING_REFUSAL.surprise).toBe(
      "That would give the surprise away: the partner is the client on another session here. Keep that session out of this booking until the day has passed.",
    );
    expect(SURPRISE_SEEN).toBe(
      "The person being proposed to can see this surprise: they're the client on one of this booking's sessions. Take that session out until the day has passed.",
    );
    expect(partnerRemovedNote(PARTNER)).toBe(`Partner email removed (${PARTNER}).`);
    expect(partnerTakenOff([{ note: "Inquiry received" }, { note: partnerRemovedNote(PARTNER) }])).toBe(true);
    for (const history of [undefined, null, [], [{ note: `Partner email set to ${PARTNER}.` }, {}]]) {
      expect(partnerTakenOff(history), JSON.stringify(history)).toBe(false);
    }
  });
});
const STUDIO = { addresses: ["julian@studio.example.test"], domains: ["studio.example.test", "in.example.test"] };
const PROJECT: PeopleRecord = {
  email: CLIENT,
  clientName: "Avery Example",
  partnerEmail: PARTNER,
  partnerName: "Jordan Lane",
  ccEmails: [PLANNER],
};

test.describe("who an email about a surprise may reach", () => {
  const everyone = projectPeople(PROJECT);
  const reach = withoutPartner(everyone);

  test("the client and the Cc list, never the partner, whatever role their address has", () => {
    expect(threadRecipients(everyone)).toEqual({ to: [CLIENT, PARTNER], cc: [PLANNER] });
    expect(threadRecipients(reach)).toEqual({ to: [CLIENT], cc: [PLANNER] });
    expect(personFor(PARTNER, reach)).toBeUndefined();
    expect(isCouple(PARTNER, reach)).toBe(false);
    // An older row with the partner's address on its Cc list too.
    const both = withoutPartner({ ...everyone, cc: ["Jordan@Example.com", PLANNER] });
    expect(threadRecipients(both)).toEqual({ to: [CLIENT], cc: [PLANNER] });
    // Everyone else is as they were, and so is the list it came from.
    expect(reach).toEqual({ ...everyone, partner: undefined });
    expect(everyone.partner?.email).toBe(PARTNER);
  });

  test("a project with no partner is unchanged, and one with no client email reaches nobody", () => {
    const single = projectPeople({ ...PROJECT, partnerEmail: undefined, partnerName: undefined });
    expect(withoutPartner(single)).toEqual(single);
    expect(threadRecipients(withoutPartner(projectPeople({ ...PROJECT, email: undefined })))).toEqual({ to: [], cc: [] });
  });

  test("the owner's list still names the partner, so their address takes no other role", () => {
    expect(personFor(PARTNER, everyone)).toBe("partner");
    expect(peopleRefusal(PARTNER, "cc", PROJECT, STUDIO)).toBe(PEOPLE_REFUSALS.partner);
  });

  test("an answer to an alert says the client alone gets it", () => {
    expect(answerReachesLine(everyone)).toMatch(/Jordan/);
    expect(answerReachesLine(reach)).toMatch(/Avery/);
    expect(answerReachesLine(reach)).not.toMatch(/Jordan/);
  });

  test("a held reply is released to the client alone, and not at all when it was for the partner", () => {
    const row: Parameters<typeof canRelease>[0] = {
      direction: "out",
      status: "unverified",
      kind: "relay",
      projectId: "p",
      attachments: [],
      sentAt: "2028-03-01T12:00:00Z",
    };
    const now = Date.parse("2028-03-02T12:00:00Z");
    const toBoth = { ...row, toAddr: `${CLIENT}, ${PARTNER}` };
    expect(releaseTarget(toBoth, everyone).to).toEqual([CLIENT, PARTNER]);
    expect(releaseTarget(toBoth, reach).to).toEqual([CLIENT]);
    expect(canRelease(toBoth, now, reach)).toBe(true);
    const toThem = { ...row, toAddr: PARTNER };
    expect(canRelease(toThem, now, everyone)).toBe(true);
    expect(releaseTarget(toThem, reach).to).toEqual([]);
    expect(canRelease(toThem, now, reach)).toBe(false);
  });

  test("their held mail is named as theirs, without asking Julian to check who wrote it", () => {
    const project = {
      id: "p",
      clientName: "Avery Example",
      email: CLIENT,
      status: "proposal-sent",
      lastHeldAt: "2028-03-03T15:00:00Z",
      heldFrom: "Jordan",
    };
    const detail = (heldLeftOut?: boolean) =>
      ownerNextStep({ ...project, heldLeftOut }, { today: TODAY, sent: new Map(), questionnaire: false }).detail;
    expect(detail(true)).toBe(
      "It came from Jordan's address yesterday, and they're left out until the day has passed. Only you can see it.",
    );
    expect(detail()).toContain("but it couldn't be verified.");
  });

  test("the words Julian reads", () => {
    expect(PEOPLE_REFUSALS.surprise).toBe("This is a surprise proposal. Add them once the day has passed.");
    expect(PARTNER_LEFT_OUT).toBe("Their partner is left out until the day has passed.");
    expect(SURPRISE_OVER).toBe("No longer a surprise? Change the session's package and name.");
  });

  test("their held mail is known by how its detail starts, whatever follows", () => {
    expect(heldForLeftOut(LEFT_OUT_DETAIL)).toBe(true);
    expect(heldForLeftOut(`${LEFT_OUT_DETAIL} Over 4 MB, so only its text is kept here.`)).toBe(true);
    for (const detail of [undefined, null, "", STRANGER_DETAIL, `Unverified. ${LEFT_OUT_DETAIL}`]) {
      expect(heldForLeftOut(detail), String(detail)).toBe(false);
    }
  });
});
