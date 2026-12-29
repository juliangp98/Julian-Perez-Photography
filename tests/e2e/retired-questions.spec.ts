import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";
import { postedAnswers } from "../../src/components/forms/questionnaire/saved-answers";
import { familyGroupings } from "../../src/lib/family-groupings";
import { buildAnswerDigest, buildAnswerGroups, shootAnswers } from "../../src/lib/questionnaire-digest";
import { firstUnanswered, keptOpen, mergeAnswers, shownSections, type Answers } from "../../src/lib/questionnaire-merge";
import { siblingForm } from "../../src/lib/questionnaire-bundles";
import { QUESTIONNAIRE_SLUGS, getQuestionnaire, inTodaysWords, type QuestionnaireSlug } from "../../src/lib/questionnaires";
import { RETIRED_QUESTIONS, readSections, retiredOn, underTodaysNames, type RetiredQuestion } from "../../src/lib/retired-questions";
import { DAY, FIRST_PLACE } from "../../src/lib/shoot-plan";
import { BLOB_STORE_HOST } from "./support/blob";
import type { MadeUp, ReadOuts } from "./support/read-made-up";
import { runScript } from "./support/run-script";

// The questions the questionnaires used to ask (src/lib/retired-questions.ts):
// none can be shown or asked for, an answer to one still reads in words
// everywhere answers are read, and nobody reads one they couldn't before. Also
// the lists that have to be changed by hand when a question goes: what must be
// answered, and what a second photographer never reads. No browser, no server,
// no store. The alert and the pages: questionnaire-api.spec.ts.

const fieldsOf = (slug: QuestionnaireSlug) => getQuestionnaire(slug)!.sections.flatMap((s) => s.fields);
const idsOf = (slug: QuestionnaireSlug) => fieldsOf(slug).map((f) => f.id);
const split = (names: string) => names.split(" ").filter(Boolean);
// An answer to each retired question of a service, told apart by its name.
const oldAnswers = (slug: QuestionnaireSlug): Answers => Object.fromEntries(retiredOn(slug).map((q) => [q.id, `<${q.id}>`]));

// ── The list ──

test("no form asks a name its service has retired, and each one retired says what a read-out needs", () => {
  for (const slug of QUESTIONNAIRE_SLUGS) {
    const [asked, gone] = [idsOf(slug), retiredOn(slug)];
    const names = [...asked, ...gone.map((q) => q.id)];
    expect(names.filter((id, i) => names.indexOf(id) !== i), `${slug}: named twice`).toEqual([]);
    const titles = getQuestionnaire(slug)!.sections.map((s) => s.title);
    expect(new Set(titles).size, `${slug}: two sections of one name`).toBe(titles.length);
    for (const q of gone) {
      expect([q.label.trim(), q.section.trim(), q.type].every(Boolean), `${slug}: ${q.id}`).toBe(true);
      // One that only changed its name says which it is now, and that one didn't.
      const now = q.became && [...asked, ...gone.filter((other) => !other.became).map((other) => other.id)];
      if (!now) continue;
      expect(now, `${slug}: ${q.id} became ${q.became}`).toContain(q.became);
      // And it's kept from the same people.
      const today = [...fieldsOf(slug), ...gone].find((other) => other.id === q.became)!;
      const marks = [q, today].map(({ booking, confidential, sharing }) => [booking, confidential, sharing]);
      expect(marks[0], `${slug}: ${q.id} and ${q.became}`).toEqual(marks[1]);
    }
  }
  expect(Object.keys(RETIRED_QUESTIONS).filter((slug) => !(QUESTIONNAIRE_SLUGS as readonly string[]).includes(slug))).toEqual([]);
  for (const none of ["", "pet", "__proto__", "constructor"]) expect(retiredOn(none), none).toEqual([]);
});

test("a retired question is never shown, asked for, posted or handed on, whatever is answered", () => {
  for (const slug of QUESTIONNAIRE_SLUGS) {
    const q = getQuestionnaire(slug)!;
    const old = oldAnswers(slug);
    expect(shownSections(q, old), slug).toEqual(shownSections(q, {}));
    expect(firstUnanswered(q, old), slug).toEqual(firstUnanswered(q, {}));
    expect(keptOpen(q, old, {}), slug).toEqual(keptOpen(q, {}, {}));
    expect(postedAnswers(q, old), slug).toEqual({});
    for (const to of QUESTIONNAIRE_SLUGS) {
      expect(siblingForm(slug, to).carries.filter((id) => id in old), `${slug} to ${to}`).toEqual([]);
    }
    // A new send leaves the project's old answers where they are.
    const { saved } = mergeAnswers(q, old, { answers: { fullName: "Sam Lane" }, changed: ["fullName"], opened: Object.keys(old) });
    expect(saved, slug).toEqual({ ...old, fullName: "Sam Lane" });
  }
});

// ── What an old answer reads as ──

test("an old answer reads under its own label at the end of its section, on the hub, in the portal and to the AI", () => {
  for (const slug of QUESTIONNAIRE_SLUGS) {
    const gone = retiredOn(slug);
    if (!gone.length) continue;
    const snapshot = JSON.stringify(oldAnswers(slug));
    for (const groups of [buildAnswerGroups(slug, snapshot, { projectId: "p1" })!, buildAnswerGroups(slug, snapshot)!]) {
      expect(groups.map((g) => g.section), slug).not.toContain("Other");
      const read = groups.flatMap((g) => g.items.map((i) => `${g.section}: ${i.label}: ${"value" in i ? i.value : ""}`));
      expect(read.toSorted(), slug).toEqual(gone.map((q) => `${q.section}: ${q.label}: <${q.id}>`).toSorted());
    }
    const digest = buildAnswerDigest(slug, snapshot)!;
    for (const q of gone) expect(digest, `${slug}: ${q.id}`).toContain(`- ${q.label}: <${q.id}>`);
    // The brief goes on the shoot plan, which has nothing about the booking.
    const brief = buildAnswerDigest(slug, snapshot, { forShoot: true }) ?? "";
    for (const q of gone) expect(brief.includes(`<${q.id}>`), `${slug}: ${q.id}`).toBe(!q.booking);
  }
});

test("a question answered under both its names reads once, by today's, and by the old one while that's all there is", () => {
  const both = { ceremonyStart: "15:30", ceremonyStartTime: "17:00", venueContact: "Old Sam", venueCoordinatorInfo: "New Kim", moodKeywords: "Warm", vibe: " " };
  const snapshot = JSON.stringify(both);
  const values = (groups: ReturnType<typeof buildAnswerGroups>) => groups!.flatMap((g) => g.items.map((i) => ("value" in i ? i.value : "")));
  const lists = {
    hub: values(buildAnswerGroups("wedding-films", snapshot, { projectId: "p1" })),
    portal: values(buildAnswerGroups("wedding-films", snapshot)),
    second: values(buildAnswerGroups("wedding-films", shootAnswers("wedding-films", snapshot)!)),
  };
  for (const [who, list] of Object.entries(lists)) expect(list, who).toEqual(["17:00", "Warm", "New Kim"]);
  for (const to of [{}, { forClient: true }, { forShoot: true }]) {
    const digest = buildAnswerDigest("wedding-films", snapshot, to)!;
    for (const now of ["17:00", "Warm", "New Kim"]) expect(digest).toContain(now);
    expect(digest).not.toMatch(/15:30|Old Sam/);
  }
  // What was said under it is still among the project's answers.
  const { saved } = mergeAnswers(getQuestionnaire("wedding-films")!, both, { answers: { vibe: "Bright" }, changed: ["vibe"] });
  expect(saved).toEqual({ ...both, vibe: "Bright" });
});

test("a name live on one service and retired on another keeps each one's own label", () => {
  const read = (slug: string) => buildAnswerGroups(slug, JSON.stringify({ ceremonyVenue: "St. Mary's", venue: "The Hall" }));
  expect(read("weddings")).toEqual([
    { section: "Ceremony", items: [{ label: "Ceremony venue name and full address", value: "St. Mary's" }] },
    // One from before the project's service changed, which no form asks now.
    { section: "Other", items: [{ label: "Venue name and full address", value: "The Hall" }] },
  ]);
  expect(read("cultural-milestones")).toMatchObject([
    { section: "Ceremony / religious service", items: [{ label: "Ceremony / church name and full address" }] },
    { section: "Other" },
  ]);
  // A name another form still asks isn't given that form's words.
  expect(buildAnswerGroups("weddings", JSON.stringify({ petDetails: "A corgi" }))).toEqual([
    { section: "Other", items: [{ label: "petDetails", value: "A corgi" }] },
  ]);
});

test("a question retired tomorrow reads everywhere its answers do, by its kind and its marks", async () => {
  const file = (name: string) => ({ url: `https://${BLOB_STORE_HOST}/questionnaires/portraiture/17-${name}`, name, size: 9 });
  const retired: RetiredQuestion[] = [
    { id: "goneText", section: "The session", label: "What it was for", type: "textarea" },
    { id: "goneDate", section: "A section that went too", label: "The day before", type: "date" },
    { id: "goneFiles", section: "A section that went too", label: "Your pictures", type: "file", prints: "pages" },
    { id: "goneSecret", section: "A section that went too", label: "Just for you", type: "file", prints: "pictures", confidential: true },
    { id: "oldMoods", section: "A section that went too", label: "Your moods", type: "file", prints: "pictures", became: "inspirationFiles" },
    { id: "goneAddOn", section: "The session", label: "An album too?", type: "radio", options: ["Yes", "No"], booking: true },
    { id: "gonePromise", section: "The session", label: "Between us", type: "textarea", confidential: true },
    { id: "goneSharing", section: "The session", label: "May I share these?", type: "radio", options: ["Yes", "No"], sharing: true },
    { id: "pace", section: "The session", label: "How fast?", type: "text", readAs: "Their pace" },
  ];
  const answers: Answers = {
    fullName: "Sam Lane",
    goneText: "Our tenth year",
    goneDate: "2027-06-13",
    goneFiles: JSON.stringify([file("moods.png")]),
    goneSecret: JSON.stringify([file("secret.png")]),
    oldMoods: JSON.stringify([file("old.png")]),
    goneAddOn: "Yes, an album",
    gonePromise: "Keep my parents apart",
    goneSharing: "No, keep them private",
    pace: "Slowly",
  };
  const sections: MadeUp["sections"] = [
    { title: "You", fields: [{ id: "fullName", label: "Name", type: "text", required: true }] },
    { title: "The session", fields: [{ id: "vibe", label: "Vibe", type: "text", required: true }, { id: "inspirationFiles", label: "Inspiration", type: "file", prints: "pictures" }] },
  ];
  const homes: MadeUp["homes"] = { goneFiles: { section: "places", label: "Pictures" }, goneSecret: { section: "also", label: "Theirs", his: true } };
  const read = await runScript<ReadOuts>("read-made-up", { service: "portraiture", sections, retired, homes, answers } satisfies MadeUp);

  // Its section when the form still has it, and one of its own after the rest.
  const labels = (groups: ReadOuts["hub"]) => groups?.map((g) => [g.section, ...g.items.map((i) => i.label)]);
  const all = [
    ["You", "Name"],
    ["The session", "What it was for", "An album too?", "Between us", "May I share these?", "Their pace"],
    ["A section that went too", "The day before", "Your pictures", "Just for you", "Your moods"],
  ];
  expect(labels(read.hub)).toEqual(all);
  expect(labels(read.portal)).toEqual(all);
  expect(read.hub![2].items[1]).toEqual({ label: "Your pictures", files: [{ name: "moods.png", href: expect.stringMatching(/^\/files\/p1\//) }] });
  expect(read.portal![2].items[1]).toEqual({ label: "Your pictures", files: [{ name: "moods.png" }] });
  expect(read.digest).toContain("## A section that went too\n- The day before: 2027-06-13\n- Your pictures: 1 file: moods.png\n");

  // A second photographer: nothing about the booking or said in confidence.
  expect(labels(read.secondSees)).toEqual([
    ["You", "Name"],
    ["The session", "What it was for", "May I share these?", "Their pace"],
    ["A section that went too", "The day before", "Your pictures", "Your moods"],
  ]);
  expect(read.second).not.toMatch(/an album|my parents/);
  expect(read.files.map((f) => f.name)).toEqual(["moods.png", "secret.png", "old.png"]);
  expect(read.secondFiles.map((f) => f.name)).toEqual(["moods.png", "old.png"]);

  // The shoot plan offers its files to print, as they did, one under an old name
  // as the question it is now.
  const offered = read.planFiles.map((files) => files.map((f) => [f.question?.id, f.section, f.prints, f.stored.map((s) => s.name).join()]));
  const [pages, secret, moods] = [
    ["goneFiles", "places", "pages", "moods.png"],
    ["goneSecret", "also", "pictures", "secret.png"],
    ["inspirationFiles", "feel", "pictures", "old.png"],
  ];
  expect(offered).toEqual([[moods, pages, secret], [moods, pages]]);

  // The alert says it by its label, a day as a day and a file by its name.
  const told = Object.fromEntries(read.alert.map((row) => [row.label, row.now]));
  expect(told).toMatchObject({ "The day before": "June 13, 2027", "Your pictures": "moods.png", "Their pace": "Slowly" });
  expect(read.alert.filter((row) => /gone|pace$/.test(row.label) && row.label !== "Their pace")).toEqual([]);

  // A no given to a question that has since gone still holds.
  expect(read.sharing).toMatchObject({ kind: "no", lines: [{ label: "May I share these?", text: "No, keep them private" }] });
});

// ── The plans ──

test("every question a couple's plan reads is on its form or retired, and so is every one the shoot plan reads by name", async () => {
  const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", "tests/e2e/support/plan-reads.tsx"], {
    timeout: 80_000,
  });
  const reads = JSON.parse(stdout.trim().split("\n").at(-1)!) as Record<"weddings" | "wedding-films", string[]>;
  for (const [slug, names] of Object.entries(reads) as ["weddings" | "wedding-films", string[]][]) {
    expect(names.length, slug).toBeGreaterThan(25);
    const known = [...idsOf(slug), ...retiredOn(slug).map((q) => q.id)];
    expect(names.filter((id) => !known.includes(id)), `${slug}: on no form and not in retired-questions.ts`).toEqual([]);
  }

  // The shoot plan's table is held to the forms, service by service, in
  // shoot-plan.spec.ts. These are the names its code asks for beside it.
  const grouped = new Set<string>();
  familyGroupings(new Proxy({}, { get: (_, name) => (grouped.add(String(name)), "Made up") }));
  const source = readFileSync("src/lib/shoot-plan-pages.ts", "utf8");
  const typed = [...source.matchAll(/answerTo\("(\w+)"\)|field\.id === "(\w+)"/g)].map((m) => m[1] ?? m[2]);
  expect(typed).toEqual(expect.arrayContaining(["fullName", "partnerFullName", "eventDate", "gettingReadyAddress"]));
  const days = Object.values(DAY).flatMap((rows) => rows.flatMap((row) => [row.id, row.place ?? row.id]));
  const anywhere = new Set(QUESTIONNAIRE_SLUGS.flatMap((slug) => [...idsOf(slug), ...retiredOn(slug).map((q) => q.id)]));
  expect([...new Set([...grouped, ...typed, ...days, ...FIRST_PLACE])].filter((id) => !anywhere.has(id))).toEqual([]);
});

test("a plan reads an old name's answer as its question's, unless that was answered again", () => {
  const old = { moodVibe: "Warm", ceremonyVenue: "Stone Barn", speeches: "Yes", vibe: "", venueName: "The Mill" };
  expect(underTodaysNames("weddings", old)).toEqual({ vibe: "Warm", venueName: "The Mill", speeches: "Yes" });
  // Another service's names are left alone, and so are today's.
  expect(underTodaysNames("maternity", old)).toEqual(old);
  for (const slug of QUESTIONNAIRE_SLUGS) {
    const today = Object.fromEntries(idsOf(slug).map((id) => [id, `<${id}>`]));
    expect(inTodaysWords(getQuestionnaire(slug)!, underTodaysNames(slug, today)), slug).toEqual(today);
  }
});

// ── The lists a change has to be written in ──

// What must be answered to send each form, when it shows. The first six are
// every form's.
const EVERY_FORM = "fullName email phone bookingStatus package eventDate";
const REQUIRED: Record<QuestionnaireSlug, string> = {
  weddings:
    "partnerFullName stylePreference engagementWanted gettingReady partnerGettingReady essentialsSecondShooter firstLook weddingParty familyPortraitsPlanned venueName venueAddress ceremonyIndoorOutdoor ceremonyStartTime ceremonyType expectedCeremonyLength ceremonyRestrictions receptionVenue guestCount sunsetPortraits formalExit vendorMeals photoStartTime sharingConsent",
  "wedding-films": "partnerFullName leadRolePreference venueName venueAddress ceremonyStartTime ceremonyType",
  "engagements-couples":
    "partnerFullName relationshipLength vibe proposalDate proposalTimeOfDay proposalLocation proposalArrival proposalHidingPlan proposalSignal proposalAfterPlan proposalBackupPlan sessionPurpose preferredDateWindow timeOfDay",
  "cultural-milestones": "honoreeName celebrationType religiousService receptionVenue guestCount",
  "family-portraits": "adultCount kidCount totalHeadcount groupCombos vibe preferredDateWindow",
  "family-celebrations": "celebrationType guestOfHonor venueName venueAddress guestCount topThree",
  "corporate-community-events":
    "organization eventName eventType venueName venueAddress multiDay conferenceSchedule runOfShow sameDay press onSiteContact",
  "brand-commercial":
    "brandName brandOneLiner endUse classType classVenue classInstructors participantsBriefed skuCount styleMix miniWhat miniLocation miniHeroDeliverable runOfShow finalDeadline",
  "concerts-performances":
    "billing venueName venueAddress showStart setSchedule soundcheckAccess backstage threeSongRule sameDay stageManagerContact",
  maternity: "dueDate sessionType wardrobeHelp partner siblings pets",
  newborn: "babyName birthDate sessionWindow address siblings pets wardrobeHelp",
  portraiture: "vibe wardrobeHelp locationPreference",
  graduation: "graduateName school degree graduationDate capGownAvailable sessionType permitAssistance",
  "corporate-headshots": "sessionType locationType background retouchingStyle wardrobeHelp",
};
// The ones above that no longer must be: each with why, and still asked but
// optional, or on the retired list.
const DROPPED: Partial<Record<QuestionnaireSlug, Record<string, string>>> = {};

test("every question that must be answered is still asked, or written down here as dropped", () => {
  for (const slug of QUESTIONNAIRE_SLUGS) {
    const listed = split(`${EVERY_FORM} ${REQUIRED[slug]}`);
    const dropped = DROPPED[slug] ?? {};
    const must = fieldsOf(slug).filter((f) => f.required).map((f) => f.id);
    expect(listed.filter((id) => !must.includes(id)).toSorted(), `${slug}: say why in DROPPED`).toEqual(Object.keys(dropped).toSorted());
    expect(must.filter((id) => !listed.includes(id)), `${slug}: add these to REQUIRED`).toEqual([]);
    for (const [id, why] of Object.entries(dropped)) {
      expect(why.trim(), `${slug}: ${id}`).toBeTruthy();
      expect([...idsOf(slug), ...retiredOn(slug).map((q) => q.id)], `${slug}: ${id} is on neither list`).toContain(id);
    }
  }
});

// What a second photographer never reads: what's about the booking, and what's
// asked in confidence. A question keeps its mark when it's retired.
const HIS_ALONE: Partial<Record<QuestionnaireSlug, string>> = {
  weddings: "essentialsSecondShooter bundleInterest anythingElse",
  "wedding-films": "rawFootageDelivery bundleInterest",
  "engagements-couples": "partOfWeddingBooking bundleInterest",
  "family-portraits": "bundleInterest",
  "family-celebrations": "bundleInterest secondShooter",
  "brand-commercial": "verticalReelsAddon rushGallery",
  maternity: "bundleInterest",
  newborn: "bundleInterest",
};
// What holds a yes to sharing online (src/lib/sharing-words.ts).
const ABOUT_SHARING: Partial<Record<QuestionnaireSlug, string>> = {
  weddings: "sharingConsent sharingChannels sharingPhotoTypes sharingLimits sharingNotes",
  "family-portraits": "offLimits",
};

test("a question keeps its marks when it goes: a second photographer never reads one about the booking, asked now or once", () => {
  for (const slug of QUESTIONNAIRE_SLUGS) {
    const every = readSections(getQuestionnaire(slug)!).flatMap((s) => s.fields);
    // Each answered alone, since one given again under a new name isn't read.
    const kept = every.map((f) => f.id).filter((id) => shootAnswers(slug, JSON.stringify({ [id]: "said" })) === "{}");
    expect(kept.toSorted(), slug).toEqual(split(`bookingStatus package ${HIS_ALONE[slug] ?? ""}`).toSorted());
    const sharing = every.filter((f) => f.sharing).map((f) => f.id);
    expect(sharing.toSorted(), slug).toEqual(split(ABOUT_SHARING[slug] ?? "").toSorted());
  }
});
