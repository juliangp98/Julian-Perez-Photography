import { test, expect } from "@playwright/test";
import { ANSWER_MAX } from "../../src/lib/answer-limit";
import { isSurprise } from "../../src/lib/bundles";
import type { CallNotes } from "../../src/lib/calls";
import { SERVICE_FAMILY, discoveryGuide, guideQuestions, tailoredKey } from "../../src/lib/discovery-guides";
import { answersMoney, mayAnswerMoney, namesAmount, namesMoney, withoutAmounts } from "../../src/lib/money";
import { getQuestionnaire, QUESTIONNAIRE_SLUGS, type QuestionnaireSlug } from "../../src/lib/questionnaires";
import { retiredOn } from "../../src/lib/retired-questions";
import { planLines, readPlanFacts } from "../../src/lib/shoot-plan-lines";
import {
  NOTHING_YET,
  planCall,
  shootPlan,
  shootPlanFilename,
  type PlanBlock,
  type PlanProject,
  type ShootPlan,
  type ShootPlanInput,
} from "../../src/lib/shoot-plan-pages";
import { CALL_HOMES, DAY, FORM_HOMES, MONEY_SECTION, NEVER, SERVICE_CALL_HOMES, callHome, formHome } from "../../src/lib/shoot-plan";
import type { ServiceSlug } from "../../src/lib/types";
import { badBreaks, drawAll, isFoot, plain, upTo } from "./support/drawn-plans";
import { runScript } from "./support/run-script";
import { BRIEF, NEVER_PRINTED, SHOOTS, TAILORED, TAILORED_MONEY, nothing, portrait, proposal, wedding } from "./support/made-up-shoots";

// The shoot plan: where every answer goes on it (src/lib/shoot-plan.ts), what it
// says and never says on Julian's own copy and on the one he hands over
// (src/lib/shoot-plan-pages.ts), the lines beside its button, and the PDF drawn
// from it (src/lib/pdf/shoot-plan.tsx). Without a browser, a server or a store.
// Who may ask for one is in shoot-plan-api.spec.ts.

const MADE = new Date("2027-06-02T15:00:00Z");
const planOf = (project: PlanProject, input: Partial<ShootPlanInput> = {}): ShootPlan =>
  shootPlan({ project, full: true, made: MADE, call: planCall(project), ...input });

// A section's blocks, and everything a plan says, as one text.
const blocksOf = (plan: ShootPlan, title: string): PlanBlock[] => plan.sections.find((s) => s.title === title)?.blocks ?? [];
const textsOf = (block: PlanBlock): string[] => {
  switch (block.kind) {
    case "line":
      return [block.label, block.said.text, block.said.from ?? ""];
    case "answer":
      return [block.question, block.said.text];
    case "time":
      return [block.time, block.what, block.place];
    case "ticks":
      return [block.name, ...block.items.flatMap((i) => [i.text, i.from ?? ""])];
    case "heading":
      return [block.text];
    case "bullets":
      return [block.heading, ...block.items];
  }
};
const wordsOf = (plan: ShootPlan): string =>
  [plan.surprise, plan.names, plan.under, plan.headline, plan.nothing, plan.foot, ...[...plan.glance, ...plan.sections.flatMap((s) => [...s.blocks])].flatMap(textsOf)]
    .filter(Boolean)
    .join("\n");
// A section as rows: each line with what it's called, and where it came from.
const rowsOf = (plan: ShootPlan, title: string) => blocksOf(plan, title).map((block) => textsOf(block).filter(Boolean).join(" | "));

const fieldsOf = (slug: QuestionnaireSlug) => getQuestionnaire(slug)!.sections.flatMap((s) => s.fields);
// The questions a form no longer asks that still print under their own name; one
// that only changed its name prints as the question it is now.
const goneFrom = (slug: QuestionnaireSlug) => retiredOn(slug).filter((q) => !q.became);
const answered = (project: PlanProject) => JSON.parse(project.questionnaireSnapshot!) as Record<string, unknown>;
const withAnswers = (project: PlanProject, answers: Record<string, unknown>): PlanProject => ({
  ...project,
  questionnaireSnapshot: JSON.stringify({ ...answered(project), ...answers }),
});

// ── The table ──

test("every question a form asks, or used to, has a home on the plan, by its own form, and nothing else does", () => {
  for (const slug of QUESTIONNAIRE_SLUGS) {
    const fields = [...fieldsOf(slug), ...goneFrom(slug)];
    const ids = fields.map((f) => f.id);
    const missing = ids.filter((id) => formHome(slug, id) === undefined);
    expect(missing, `${slug}: add these to FORM_HOMES in src/lib/shoot-plan.ts`).toEqual([]);
    expect(Object.keys(FORM_HOMES[slug]).filter((id) => !ids.includes(id)), `${slug}: neither asked nor in retired-questions.ts`).toEqual([]);
    for (const f of fields) {
      const home = formHome(slug, f.id);
      // The booking and how they found him are never on a plan.
      if (f.booking || f.id === "referral") expect(home, `${slug}.${f.id}`).toBe(NEVER);
      // A promise that nothing is shared keeps it on his copy alone.
      if (f.confidential) expect(home, `${slug}.${f.id}`).toMatchObject({ his: true });
      if (home && home !== NEVER && home.section !== "also" && f.type !== "time") expect(home.label, `${slug}.${f.id}`).toBeTruthy();
    }
    // Every time question is a row of the day, and nothing else is.
    const times = fields.filter((f) => f.type === "time").map((f) => f.id);
    expect((DAY[slug] ?? []).map((row) => row.id).toSorted(), `${slug}: DAY`).toEqual(times.toSorted());
    for (const { place } of DAY[slug] ?? []) if (place) expect(ids, `${slug}: ${place}`).toContain(place);
  }
});

test("every question of every call guide has a home, by its own guide, and nothing else does", () => {
  const asked = new Set<string>();
  for (const service of [undefined, ...(Object.keys(SERVICE_FAMILY) as ServiceSlug[])]) {
    const guide = discoveryGuide(service);
    for (const { key } of guideQuestions(guide)) {
      const home = callHome(service, key);
      expect(home, `${service ?? "general"}: add ${key} to CALL_HOMES in src/lib/shoot-plan.ts`).toBeDefined();
      if (key.startsWith(MONEY_SECTION)) expect(home, key).toBe(NEVER);
      asked.add(`${guide.family.id} ${key}`);
      if (service) asked.add(`${service} ${key}`);
    }
  }
  const named = [...Object.entries(CALL_HOMES), ...Object.entries(SERVICE_CALL_HOMES)].flatMap(([guide, homes]) =>
    Object.keys(homes ?? {}).map((key) => `${guide} ${key}`),
  );
  expect(named.filter((key) => !asked.has(key)), "no longer asked").toEqual([]);
});

test("an answer from before its question went, or had another name, still prints", () => {
  const old = (serviceType: QuestionnaireSlug, answers: Record<string, unknown>, full = true) =>
    planOf({ id: "x", serviceType, questionnaireSnapshot: JSON.stringify(answers) }, { full });
  const films = old("wedding-films", { fullName: "Avery Lane", ceremonyStart: "16:30", moodKeywords: "Warm", plannerContact: "Sam Hill" });
  expect(rowsOf(films, "Timeline")).toEqual(["4:30 PM | Ceremony"]);
  expect(rowsOf(films, "The feel")).toEqual(["Mood | Warm"]);
  expect(rowsOf(films, "People and vendors")).toEqual(["Planner | Sam Hill"]);
  // Under its whole question, where nothing asks it now, on both copies.
  for (const full of [true, false]) {
    const day = old("weddings", { fullName: "Avery Lane", partnerFullName: "Jordan Reed", speeches: "Yes", ceremonyVenue: "Stone Barn" }, full);
    expect(rowsOf(day, "Also answered"), String(full)).toContain("Will there be speeches or toasts? | Yes");
    expect(rowsOf(day, "Places")).toEqual(["Ceremony | Stone Barn"]);
  }
  expect(wordsOf(old("family-celebrations", { secondShooter: "Yes, please" }))).not.toContain("Yes, please");
});

// ── What it says ──

test("a wedding's plan: the facts, then each section in order, the call's words under the form's", () => {
  const plan = planOf(wedding, { brief: BRIEF });
  expect([plan.names, plan.under]).toEqual(["Avery Lane and Jordan Reed", "Wedding, Saturday, June 5, 2027"]);
  expect(plan.glance.map((b) => textsOf(b).filter(Boolean).join(" | "))).toEqual([
    "Times | 11:00 AM to 10:00 PM",
    "First place | Stone Barn, 1 Farm Road, Leesburg, VA 20175",
    "Package | Premium",
    // The one with its price in its name isn't said.
    // Its price stays off it.
    "Add-ons | Album, Extra hour",
    "Guests | 120",
    "With me | Sam Hill, second photographer",
    "Other dates | Rehearsal dinner: June 4, 2027",
    "Questionnaire | Sent May 28, 2027",
  ]);
  expect(plan.headline).toBe(BRIEF.headline);
  expect(plan.sections.map((s) => s.title)).toEqual([
    "The feel",
    "What matters most",
    "Go gently",
    "Timeline",
    "Photo list",
    "People and vendors",
    "Places",
    "From the brief",
    "Also answered",
  ]);
  expect(rowsOf(plan, "The feel")).toEqual([
    "Style | Candid / photojournalistic: captured as it happens",
    "Mood | Warm, easy, a little bit silly",
    "Like a long dinner with everyone we love. | on the call, Oct 3",
    "References | 1 uploaded with the questionnaire",
  ]);
  expect(rowsOf(plan, "What matters most")).toEqual([
    "Must-have photos | The two of us with my grandmother, by the oak.\nThe table my father built.",
    "Jordan's brothers together, first time in six years\nThe handwritten vows | on the call, Oct 3",
    "What's unique | The cords for the handfasting, laid out before the ceremony.",
    "Traditions | A handfasting, led by Jordan's aunt, right after the vows.",
    "A shared cup during the ceremony | on the call, Oct 3",
    "The photos are for | An album, and prints for both sets of parents | on the call, Oct 3",
  ]);
  expect(rowsOf(plan, "Go gently")).toContain("Camera-shy | Jordan is. Start with walking shots, not posed ones. | on the call, Oct 3");
  // A time said on the call is words under the rows, never a row.
  const timeline = rowsOf(plan, "Timeline");
  expect(timeline.slice(0, 8)).toEqual([
    "11:00 AM | Photos start",
    "11:15 AM | Getting ready",
    "2:00 PM | First look",
    "4:00 PM | Ceremony | The Mill House",
    "4:45 PM | Cocktail hour | The stone patio",
    "6:00 PM | Reception | The barn, on the same grounds",
    "7:30 PM | Sunset portraits",
    "10:00 PM | Send-off",
  ]);
  expect(timeline.at(-1)).toBe("Also said | Toasts before dinner, not after. Ceremony may slip to 4:30. | on the call, Oct 3");
  const list = blocksOf(plan, "Photo list").map((b) => (b.kind === "ticks" ? b.name : b.kind));
  expect(list).toEqual([
    "Details",
    "Ceremony",
    "Reception",
    "Dances",
    "Family photos: Yes, during cocktail hour / after ceremony",
    "Must-have photos",
  ]);
  const musts = blocksOf(plan, "Photo list").at(-1);
  expect(musts?.kind === "ticks" && musts.items).toEqual([
    { text: "The two of us with my grandmother, by the oak." },
    { text: "The table my father built." },
    { text: "Jordan's brothers together, first time in six years", from: "on the call, Oct 3" },
    { text: "The handwritten vows", from: "on the call, Oct 3" },
  ]);
  // The project's places, his notes under them, then the form's.
  expect(rowsOf(plan, "Places").slice(0, 4)).toEqual([
    "Stone Barn | 1 Farm Road, Leesburg, VA 20175",
    "Vendors use the side gate.",
    "Place | The Mill House, 4 Mill Lane, Purcellville, VA 20132",
    "Getting ready, Avery | The Mill House, upstairs, 4 Mill Lane, Purcellville, VA 20132",
  ]);
  const also = rowsOf(plan, "Also answered");
  expect(also.slice(0, 5)).toEqual([
    "On the call, October 3",
    "Background | Together eight years. Family is everything to them.",
    "Event details | Everyone sleeps over on the farm.",
    "Photography priorities | Real moments over posed ones.",
    "How did you two meet? How long have you been together? | At a farm stand, in the rain.",
  ]);
  expect(also).toContain(`${TAILORED} | Yes, in the shade.`);
  expect(also).toContain("What questions do you have for me? | How long until the photos, and can guests see them too?");
  expect(also).toContain("On the questionnaire");
  expect(also).toContain("Engagement session: Roughly when would you like it? | October 2026");
  expect(also.at(-1)).toBe("Anything else I should know? | Parking is behind the barn. Vendors use the side gate.");
  expect(plan.foot).toBe("Shoot plan, made June 2, 2027. Julian's copy.");
});

test("a proposal, a film, an event and a portrait each have the parts of their own", () => {
  expect(rowsOf(planOf(proposal), "How it runs")).toEqual([
    "Proposal date | May 8, 2027",
    "How they arrive | Walking up together",
    "Where to hide | Behind the sign, with a long lens. I'll wear the red scarf.",
    "The signal | I take my hat off.",
    "Who's in on it | My sister Wren, who has the dog.",
    "Right after | Stay by the water for twenty minutes.",
    "Backup plan | The covered bridge, same time.",
    "The plan | A walk before dinner. Only Wren knows. | on the call, Apr 2",
  ]);
  expect(rowsOf(planOf(proposal), "Timeline")).toEqual(["6:40 PM | The proposal | The overlook past the second lock"]);

  const film = planOf({
    ...wedding,
    serviceType: "wedding-films",
    questionnaireSnapshot: JSON.stringify({
      package: "Cinematic",
      leadRolePreference: "Photo leads",
      audioSetup: ["DJ provides a board feed for reception speeches"],
      droneAllowed: "Yes",
      liveStreamPlanned: "Yes",
      receptionEnd: "22:00",
      speakers: "Pat, then Morgan",
    }),
    package: "Cinematic",
    calls: { discovery: { answers: { "film.audio": "The vows, above all.", "film.lead": "Whatever works" } } },
  });
  expect(rowsOf(film, "How it runs")).toEqual([
    "Who leads | Photo leads",
    "Whatever works | on the call",
    "Sound | DJ provides a board feed for reception speeches",
    "The vows, above all. | on the call",
    "Drone | Yes",
    "Live stream | Yes",
  ]);
  expect(rowsOf(film, "Timeline")).toEqual(["10:00 PM | Reception ends", "Speeches | Pat, then Morgan"]);

  const event = planOf({
    id: "e",
    serviceType: "corporate-community-events",
    clientName: "Lee Park",
    questionnaireSnapshot: JSON.stringify({
      eventName: "Harvest Night",
      eventType: "Gala",
      runOfShow: "6:00 doors\n7:30 check presentation, $25,000 to the shelter",
      vips: "The mayor, front row",
      shotPriorities: ["Audience reactions"],
      logoCapture: "Oak Bank",
      onSiteContact: "Dana, (555) 555-0190",
      expectedAttendance: "300",
    }),
    calls: { discovery: { answers: { "event.access": "Backstage from five.", "people.opt-outs": "The two interns" } } },
  });
  // No time questions, so no rows: the order of events in their own words, a
  // cheque's amount in it and all.
  expect(rowsOf(event, "Timeline")).toEqual(["Run of show | 6:00 doors\n7:30 check presentation, $25,000 to the shelter"]);
  expect(rowsOf(event, "How it runs")).toEqual(["Event | Harvest Night", "Gala", "Access | Backstage from five. | on the call"]);
  expect(rowsOf(event, "Go gently")).toEqual(["Not to be photographed | The two interns | on the call"]);
  expect(rowsOf(event, "Photo list")).toEqual(["Priorities | Audience reactions", "Logos and signs | Oak Bank"]);
  expect(event.glance.map((b) => textsOf(b).filter(Boolean).join(" | "))).toEqual(["Guests | 300"]);
  expect(event.under).toBe("Event, date not set");

  const plan = planOf(portrait);
  expect(rowsOf(plan, "Looks and setup")).toEqual([
    "Outfits | 2",
    "A grey suit, then the green coat.",
    "Two, with somewhere to change. | on the call",
    "Second opinion on outfits | Yes",
    "Retouching | Natural. Leave the lines. | on the call",
  ]);
  expect(rowsOf(plan, "Go gently")).toEqual([
    "Pacing and access | I use a cane, so flat paths please.",
    "Camera-shy | Very shy. Talk the whole time. | on the call",
  ]);
  // The same number typed two ways is said once, as the project has it.
  expect(rowsOf(plan, "People and vendors")).toEqual([
    "What they do | Writes about cities. | on the call",
    "Email | quinn@example.com",
    "Phone | (555) 555-0161",
    "Instagram | @quinnmarsh",
  ]);
});

test("the day keeps its own order: a send-off after midnight stays last, and words stay words", () => {
  const plan = planOf(withAnswers(wedding, { sendoffTime: "00:15", cocktailHourTime: "around five", photoStartTime: "" }));
  const rows = rowsOf(plan, "Timeline").slice(0, 7);
  expect(rows[0]).toBe("11:15 AM | Getting ready");
  expect(rows[3]).toBe("around five | Cocktail hour | The stone patio");
  expect(rows.at(-1)).toBe("12:15 AM | Send-off");
  expect(textsOf(plan.glance[0]).join(" ")).toContain("11:15 AM to 12:15 AM");
});

test("stored answers from an old form or another guide print where they can be told, and only there", () => {
  // A picked answer the form has since reworded closes nothing behind it.
  const old = planOf(withAnswers(wedding, { bookedVendors: ["Our planner"], gettingReady: "Sure", plannerInfo: "Morgan Hale" }));
  expect(rowsOf(old, "People and vendors")).toContain("Planner | Morgan Hale");
  expect(rowsOf(old, "Places").join("\n")).toContain("upstairs");
  // One the form offers does, as it does on the form.
  const shut = planOf(withAnswers(wedding, { gettingReady: "No", familyPortraitsPlanned: "No formal family portraits" }));
  expect(wordsOf(shut)).not.toContain("upstairs");
  expect(rowsOf(shut, "Photo list")[0]).toBe("Family photos | No formal family portraits");
  expect(wordsOf(shut)).not.toContain("Couple with");

  const project: PlanProject = {
    ...nothing,
    calls: {
      discovery: {
        answers: {
          // Asked by this guide, under these words.
          "people.kids-ages": "Four and seven",
          // The same key, typed under another guide's question.
          "people.past-photos": "The keynote ones",
          // A question no guide asks.
          "people.pets-name": "Biscuit",
          "event.nobody-knows": "Bring the red ball",
          // Kept about money in an earlier guide.
          "investment.payment-plan": "Monthly",
        },
        asked: {
          "people.past-photos": "Any past event photos you loved?",
          "people.pets-name": "What's the dog called?",
          "investment.payment-plan": "How would you like to split it?",
        },
      },
    },
  };
  const plan = planOf(project);
  expect(rowsOf(plan, "People and vendors")[0]).toBe("Kids' ages | Four and seven | on the call");
  expect(rowsOf(plan, "Also answered")).toEqual([
    "On the call",
    "Any past event photos you loved? | The keynote ones",
    "What's the dog called? | Biscuit",
    "An earlier question | Bring the red ball",
  ]);
  expect(wordsOf(plan)).not.toContain("Monthly");
  expect(plan.leftOff).toEqual({ answers: 0, brief: 0 });
});

test("a service with no questionnaire prints the call, and a project with nothing says so", () => {
  const modeling = planOf({
    id: "m",
    serviceType: "modeling",
    clientName: "Remy Shaw",
    questionnaireSnapshot: JSON.stringify({ vibe: "From another form" }),
    calls: { discovery: { answers: { "priorities.concept": "Rain, and one lamp" } } },
  });
  expect(rowsOf(modeling, "The feel")).toEqual(["Concept | Rain, and one lamp | on the call"]);
  expect(wordsOf(modeling)).not.toContain("From another form");

  const bare = planOf(nothing);
  expect(bare).toMatchObject({ names: "Emerson Cole", under: "Family Session, date not set", glance: [], nothing: NOTHING_YET, sections: [] });
  expect(NOTHING_YET).toBe("Nothing from a call or a questionnaire yet.");
  // His own answers from the call are nothing to the copy without them.
  const called = { ...nothing, calls: { discovery: { answers: { "people.kids-ages": "Four" } } } };
  expect(planOf(called).nothing).toBeUndefined();
  expect(planOf(called, { full: false })).toMatchObject({ nothing: "Nothing from a questionnaire yet.", sections: [] });
  expect(planOf({ id: "x" })).toMatchObject({ names: "Shoot plan", under: "date not set" });
});

// ── What it never says ──

test("neither copy ever holds money, how they found him, his notes, his to-dos, or answers he hasn't accepted", () => {
  for (const [name, project] of Object.entries(SHOOTS)) {
    for (const full of [true, false]) {
      // The whole record is handed over, as the route does.
      const words = JSON.stringify(planOf(project, { full, brief: BRIEF }));
      for (const never of [...Object.values(NEVER_PRINTED), "$", "Send the contract", "5,000", TAILORED_MONEY]) {
        expect(words.includes(never), `${name}, ${full ? "his" : "to hand over"}: ${never}`).toBe(false);
      }
    }
  }
});

test("an answer from the call about money is left off and counted, and so is a line of the brief", () => {
  const plan = planOf(wedding, { brief: BRIEF });
  // The tailored question, the hours "under $5,000", and a line of the summary.
  expect(plan.leftOff).toEqual({ answers: 3, brief: 1 });
  expect(rowsOf(plan, "From the brief")).toEqual([
    "Heads-up | Ceremony at 4:00 (form), 4:30 (call). | Photograph Avery's parents separately.",
    "Key people | June walks slowly, so stay close to the house.",
  ]);
  const call = (answers: Record<string, string>, asked: Record<string, string> = {}): CallNotes => ({ answers, asked });
  const count = (notes: CallNotes) => planOf({ ...nothing, calls: { discovery: notes } }).leftOff.answers;
  // Written for one client, so any word about money counts, in either half.
  const ask = "Does the budget stretch to two hours?";
  expect(count(call({ [tailoredKey(ask)]: "Yes" }, { [tailoredKey(ask)]: ask }))).toBe(1);
  expect(count(call({ "close.their-questions": "Is there a deposit?" }))).toBe(1);
  // The guide's own questions only by an amount.
  expect(count(call({ "priorities.session-length": "An hour, for $600" }))).toBe(1);
  expect(count(call({ "priorities.session-length": "An hour, if the price is right" }))).toBe(0);
  // A brief that opens with money doesn't open the plan.
  const rich = planOf(wedding, { brief: { headline: "A $5,000 wedding", sections: [{ heading: "Budget", bullets: ["Tight"] }] } });
  expect(rich.headline).toBeUndefined();
  expect(blocksOf(rich, "From the brief")).toEqual([]);
  expect(rich.leftOff.brief).toBe(2);
});

test("the couple's own places and pronouns go by the names on the form, whichever of them sent it", () => {
  const sent = (from: string, other: string) =>
    planOf(
      withAnswers(wedding, {
        fullName: from,
        partnerFullName: other,
        gettingReady: "Yes",
        gettingReadyAddress: "The inn, 2 Elm St",
        partnerGettingReady: "Yes",
        partnerGettingReadyAddress: "The Reed house, 9 Oak St",
        partnerPronouns: "he/him & she/her",
        phone: "(555) 555-0188",
      }),
      { full: true },
    );
  const byClient = sent("Avery Lane", "Jordan Reed");
  expect(rowsOf(byClient, "Places")).toEqual(
    expect.arrayContaining(["Getting ready, Avery | The inn, 2 Elm St", "Getting ready, Jordan | The Reed house, 9 Oak St"]),
  );
  expect(rowsOf(byClient, "People and vendors")).toContain("Pronouns | he/him & she/her");
  // The plan is headed by the client, and the partner filled this one in.
  const byPartner = sent("Jordan Reed", "Avery Lane");
  expect(byPartner.names).toBe("Avery Lane and Jordan Reed");
  expect(rowsOf(byPartner, "Places")).toEqual(
    expect.arrayContaining(["Getting ready, Jordan | The inn, 2 Elm St", "Getting ready, Avery | The Reed house, 9 Oak St"]),
  );
  expect(rowsOf(byPartner, "People and vendors")).toContain("Pronouns, Jordan first | he/him & she/her");
  expect(rowsOf(byPartner, "People and vendors").join("\n")).toContain("(555) 555-0188 | Jordan");
});

test("an answer to a question only their first package asked still prints once the project has another", () => {
  const project = (answers: Record<string, unknown>, service: ServiceSlug): PlanProject => ({
    ...nothing,
    serviceType: service,
    questionnaireSnapshot: JSON.stringify(answers),
  });
  const party = project({ package: "Gathering", topThree: "Nana's toast" }, "family-celebrations");
  for (const formPackage of ["Gathering", "Celebration"]) {
    expect(wordsOf(planOf(party, { formPackage })), formPackage).toContain("Nana's toast");
  }
});

test("a plan's hours run to when the day ends, and otherwise name what they are", () => {
  const show = { ...nothing, serviceType: "concerts-performances", questionnaireSnapshot: JSON.stringify({ soundcheckTime: "17:00", doorsTime: "19:00", showStart: "20:00" }) };
  expect(planOf(show).glance.map((b) => textsOf(b).filter(Boolean).join(" | "))).toContain("Times | Soundcheck 5:00 PM, show starts 8:00 PM");
});

test("a short name says what was asked, so a yes or a no can't read as something else", () => {
  expect(FORM_HOMES.graduation.permitAssistance).toMatchObject({ label: "I'm to get the permit" });
  expect(CALL_HOMES.couples?.["event.venues"]).toMatchObject({ label: "Both in one place" });
  expect(CALL_HOMES.family?.["priorities.sharing-limits"]).toMatchObject({ label: "Rather not be online" });
  // A wish said on the call never stands under the form's own word on whether
  // the venue allows one.
  expect(SERVICE_CALL_HOMES["wedding-films"]?.["film.drone"]).toMatchObject({ label: "Would like drone shots" });
});

test("what counts as money, and what only looks like it", () => {
  for (const text of ["$3,000", "about 3,000 dollars", "3k", "under 5k", "our budget is 5k", "two grand", "2.5k to 3.5k", "five hundred dollars",
    "4-5k", "4 to 5k", "3000$", "USD 3000", "2000 euros", "four grand max", "3 Grand.", "a couple of grand", "three thousand", "25 hundred", "can we do 3,000 in two payments?", "under 500", "no more than 2500", "We'd pay 10k",
    // A bare number beside a word about paying.
    "Their budget is 5000 for photos", "They paid 1200 down", "Package is 2800 plus tax", "Retainer 700 paid", "budget: 4500", "budget 4000-5000", "quoted them 3200", "a deposit of 500", "2500 budget", "budget of 2000", "the balance is 1500"]) {
    expect(namesAmount(text), text).toBe(true);
    expect(withoutAmounts(text), text).toContain("[amount]");
    expect(namesAmount(withoutAmounts(text)), text).toBe(false);
  }
  for (const text of ["the 5K starts at 8", "120 guests", "2,500 square feet", "a dollar dance", "two grand entrances", "May 2027", "4:30",
    "21 Grand Street", "11800 Grand Park Ave", "5 Grand Central", "2 grand pianos", "a grand old barn", "ceremony at 4:30, Grand Ballroom at 6", "18:00 Grand entrance", "4K delivery", "About 2k people", "About 3k square feet", "1,200 photos", "three thousand people", "up to 500 guests", "4 to 5",
    // A number that only stands beside one.
    "the 2027 package", "a budget for 2027", "We paid in 2026", "package of 400 photos", "paid for 120 guests", "1200 down the road", "paid parking at 1200 N Veitch", "paid by 1030", "paid 100%", "deposit due 2027-05-01"]) {
    expect(namesAmount(text), text).toBe(false);
    expect(withoutAmounts(text), text).toBe(text);
  }
  for (const text of ["What's your budget?", "How much do you want to spend?", "Price range", "the final payment", "can't afford it"]) {
    expect(namesMoney(text), text).toBe(true);
  }
  for (const text of ["Morgan Price, planner", "spend time with Grandma", "get Nana at all costs", "paid parking on the street"]) {
    expect(namesMoney(text), text).toBe(false);
  }
});

// Ordinary shorthand, both ways: a price that got through is as bad as a line of
// his plan lost to a number that wasn't one.
test("a bare number is money by the words around it, and a year, a time, a count or a camera's setting never is", () => {
  for (const text of [
    "Leaning Premium (3200).", "Can do 4500 max with film.", "4500 max, film included", "Premium 3200, Silver 2400", "They have 5000 for photo and video", "Album is 800 extra", "Mini session is 250",
    "took 300 off for the referral", "Their budget is tight, 2500", "balance due 1750", "paid 50", "deposit 500, rest in May", "Quoted 3200 for ten hours", "budget: 3500 to 4000",
    "Cinematic (4800) or Story Film (3600)", "paid 600 already", "second shooter fee 450", "travel fee: 250", "package starts at 2400", "she paid 1200 on Friday", "Retainer (700) sent",
    "They'd go up to 5500", "could do 3600 at most", "budget (5000)", "invoice is 1450", "4500 for photography", "Can do 800 max", "platinum, 6200", "paid 2000 down", "budget 1950", "We tipped 200",
  ]) {
    expect(namesAmount(text), text).toBe(true);
    expect(withoutAmounts(text), text).toContain("[amount]");
    expect(namesAmount(withoutAmounts(text)), text).toBe(false);
    expect(namesAmount(withoutAmounts(text, "surely")), text).toBe(false);
  }
  for (const text of [
    // A year.
    "Met in 2018 and spent 2020 long distance.", "We spent 2021 planning and 2022 saving.", "Package is 2027 Premium", "Deposit paid 2026", "budget for the 2027 wedding", "Quoted 2027 rates", "Premium (2027)", "house is from 1890", "Class of 2015",
    // A time.
    "Tip: 545 is when the light hits the barn", "Ceremony at 430, dinner by 630", "done by 930 max", "first look 330, portraits 415", "Payment at 430 in the lobby", "flight 5821 lands at 1130", "balance the light at 545", "Sunset 1945, exit at 2200",
    // A count, or what's numbered.
    "150 cash bar", "They paid for room 412 at the hotel", "budget 150 guests", "Venue fits 1500 max", "guest list 180 max", "capacity 1200", "spent 200 days apart", "invite 140, expect 120", "table 120 is the grandparents", "gate code 4482", "Arlington, VA 22201", "Ashburn, VA 20100",
    // A camera's setting.
    "white balance 5600", "Frame rate 120 for the slow motion", "ISO 3200 max in the church", "ISO up to 6400", "Keep the shutter under 500", "1/200 at f/2.8, 5600K",
  ]) {
    expect(namesAmount(text), text).toBe(false);
    expect(withoutAmounts(text), text).toBe(text);
  }
  // One that can't be told stays on his own plan, and an AI isn't given it.
  for (const text of ["budget at 1200", "about 4000, maybe 4500 with the album", "2400 total", "can do 1200", "invoice 1042", "they mentioned 3600", "have 1200 for photos", "The other one (3200)"]) {
    expect(namesAmount(text), text).toBe(false);
    expect(withoutAmounts(text, "surely"), text).toBe(text);
    expect(withoutAmounts(text), text).toMatch(/\[amount\]/);
    expect(withoutAmounts(text), text).not.toMatch(/\d{3}/);
  }
  // A question about spending makes the bare number that answers it money.
  for (const [ask, answer, his, ai] of [
    ["What are you hoping to spend?", "About 4000, maybe 4500 with the album", true, true],
    ["What are you hoping to spend?", "Not sure yet", true, true],
    ["What would you like to spend on the day?", "3500", true, true],
    ["You mentioned 4500 for photography. Is there room for a second shooter?", "Yes", true, true],
    ["What's the top of your range?", "5k", true, true],
    ["Is 4500 comfortable?", "Yes", false, true],
    ["Are you both doing the 5K?", "Yes", false, true],
    ["How do you like to spend your weekends?", "Hiking, 12 miles at a time", false, false],
    ["Where did you spend 2020?", "Apart", false, false],
    ["Does 430 still work for the first look?", "Yes", false, false],
  ] as const) {
    expect(answersMoney(ask, answer), `${ask} ${answer}`).toBe(his);
    expect(mayAnswerMoney(ask, answer), `${ask} ${answer}`).toBe(ai);
  }
});

test("a line that isn't about money stays on his plan, and a bare price in a package's name doesn't", () => {
  const met = "Met in 2018 and spent 2020 long distance.";
  const ask = "What are you hoping to spend?";
  const seed = (notes: CallNotes) => ({ ...nothing, serviceType: "weddings", package: "Premium (3200)", calls: { discovery: notes } });
  const plan = planOf(seed({ answers: { "people.how-met": met, "event.vibe": "Rehearsal in room 412, ISO 3200 max" }, asked: {} }));
  expect(plan.leftOff.answers).toBe(0);
  expect(wordsOf(plan)).toContain(met);
  expect(wordsOf(plan)).toContain("room 412, ISO 3200 max");
  expect(wordsOf(plan)).not.toMatch(/\(?3200\)/);
  const priced = planOf(seed({ answers: { [tailoredKey(ask)]: "About 4000, maybe 4500 with the album" }, asked: { [tailoredKey(ask)]: ask } }));
  expect(priced.leftOff.answers).toBe(1);
  expect(wordsOf(priced)).not.toMatch(/4000|hoping to spend/);
});

// ── The copy to hand over ──

// Every question whose answer may be on it. One not listed here, a new one
// included, isn't until it's added.
const HANDED: Record<QuestionnaireSlug, string> = {
  weddings:
    "fullName partnerFullName partnerPronouns eventDate stylePreference stylePreferenceOther vibe gettingReady gettingReadyAddress partnerGettingReady partnerGettingReadyAddress firstLook firstLookWith weddingParty detailPhotos mustTakePhotos uniqueElements familyPortraitsPlanned brideParentsNames groomParentsNames brideSiblingsNames groomSiblingsNames grandparentsNames additionalFamilyGroupings familyPortraitNotes venueName venueAddress ceremonyIndoorOutdoor weatherBackup weatherBackupOther ceremonyStartTime ceremonyType expectedCeremonyLength culturalElements ceremonyMoments ceremonyRestrictions receptionVenue guestCount receptionMoments specialDances sunsetPortraits sunsetTime formalExit formalExitDescription additionalReception vendorMeals bookedVendors plannerInfo videographerInfo djInfo floristInfo catererInfo hmuaInfo officiantInfo venueCoordinatorInfo otherVendors photoStartTime gettingReadyTime firstLookTime cocktailHourTime cocktailHourLocation receptionStartTime sendoffTime timelineNotes elopementWitnesses elopementPortraitTime elopementOutfitChange sharingConsent sharingChannels sharingPhotoTypes sharingLimits sharingNotes inspirationFiles specialEntrance speeches cakeCutting",
  "wedding-films":
    "fullName partnerFullName partnerPronouns eventDate leadRolePreference venueName venueAddress gettingReadyTime ceremonyStartTime receptionEnd ceremonyType expectedCeremonyLength culturalElements audioSetup audioNotes droneAllowed speakers danceOrder specialReceptionElements filmMessage bridalPartyInterview interviewSchedulingPreference musicLove musicAvoid vibe liveStreamPlanned liveStreamHeadcount liveStreamWifiCheck sharingIntent separatePhotographer plannerInfo venueCoordinatorInfo anythingElse",
  "engagements-couples":
    "fullName eventDate partnerFullName vibe proposalDate proposalTimeOfDay proposalLocation proposalArrival proposalHidingPlan proposalSignal proposalAccomplices proposalAfterPlan proposalRingDetails proposalBackupPlan sessionPurpose timeOfDay locationIdeas outfitCount outfitIdeas propsPetsDetails vibeReferences inspirationFiles nervousAbout saveTheDateDeadline anythingElse",
  "cultural-milestones":
    "fullName eventDate honoreeName celebrationType celebrationOther language religiousService venueName venueAddress ceremonyTime ceremonyRestrictions receptionVenue guestCount courtSize preEventLocation traditions specialMoments mustTakePhotos inspirationFiles anythingElse",
  "family-portraits":
    "fullName eventDate adultCount kidCount youngKidAges accessibilityNotes pets petDetails totalHeadcount travelingFamily lastMinuteAdditions groupCombos outfitPalette outfitChanges inspirationFiles wardrobeNervousAbout vibe indoorOutdoor locationIdeas secondLocation timeOfDay backupPlan offLimits endUse anythingElse",
  "family-celebrations":
    "fullName eventDate celebrationType celebrationOther guestOfHonor venueName venueAddress guestCount setupAccess keyMoments topThree formalPortraits specialNotes anythingElse",
  "corporate-community-events":
    "fullName eventDate organization eventName eventType venueName venueAddress multiDay multiDaySchedule conferenceSchedule expectedAttendance runOfShow vips shotPriorities logoCapture usage press pressContact residentVibes onSiteContact anythingElse",
  "brand-commercial":
    "fullName eventDate brandName brandOneLiner inspirationFiles endUse endUseOther classType classVenue classInstructors classCount classSize participantsBriefed modelReleases classMoments instructorPortraits skuCount styleMix artDirection stylingMaterials backgroundPref colorPalette modelsInFrame aspectRatios miniWhat miniLocation miniWardrobe miniHeroDeliverable runOfShow halfDayLocations finalDeadline fileFormats brandGuidelines anythingElse",
  "concerts-performances":
    "fullName eventDate billing venueName venueAddress doorsTime showStart setSchedule soundcheckAccess soundcheckTime rehearsalAccess rehearsalTime backstage backstageRecital threeSongRule shotRestrictions shotPriorities recitalPriorities usage stageManagerContact anythingElse",
  maternity: "fullName eventDate weeksAtSession sessionType partner siblings siblingDetails pets healthConsiderations inspiration inspirationFiles anythingElse",
  newborn: "fullName eventDate babyName address siblings siblingDetails pets heirlooms feedingNotes inspirationFiles anythingElse",
  portraiture:
    "fullName eventDate purpose purposeOther endUse vibe outfits outfitDescriptions locationPreference locationIdeas inspiration inspirationFiles pacingNotes anythingElse",
  graduation:
    "fullName eventDate graduateName school degree graduationDate capGownAvailable capGownColors sessionType additionalGrads squadNames familyCount familyMembers mustTakeCombos locationIdeas campusName permitAssistance outfits inspiration props anythingElse",
  "corporate-headshots":
    "fullName eventDate sessionType company teamSize halfDayHeadcount locationType locationAddress spaceAvailable scheduling deadline background brandColors retouchingStyle endUse accessibility onSiteContact anythingElse",
};

test("with every question answered, the copy to hand over holds its own list and nothing else, and his holds the rest", () => {
  const file = JSON.stringify([{ url: "https://example.com/a.png", name: "a.png" }]);
  for (const slug of QUESTIONNAIRE_SLUGS) {
    const fields = [...fieldsOf(slug), ...goneFrom(slug)];
    const answers = Object.fromEntries(fields.map((f) => [f.id, f.type === "file" ? file : `<${f.id}>`]));
    const project = { id: "x", serviceType: slug, questionnaireSnapshot: JSON.stringify(answers) };
    const on = (full: boolean) => {
      const words = wordsOf(planOf(project, { full }));
      return fields.filter((f) => words.includes(f.type === "file" ? "1 uploaded" : `<${f.id}>`)).map((f) => f.id);
    };
    expect(on(false).toSorted(), slug).toEqual(HANDED[slug].split(" ").toSorted());
    // Everything but the booking and how they found him is on his.
    expect(on(true).toSorted(), slug).toEqual(
      fields.filter((f) => !f.booking && f.id !== "referral").map((f) => f.id).toSorted(),
    );
  }
});

test("the copy to hand over leaves out the call, the brief, the package, the booking and every way to reach them", () => {
  const plan = planOf(wedding, { full: false, brief: BRIEF });
  expect(plan.glance.map((b) => textsOf(b)[0])).toEqual(["Times", "First place", "Guests"]);
  expect(plan).toMatchObject({ leftOff: { answers: 0, brief: 0 }, foot: "Shoot plan, made June 2, 2027." });
  expect(plan.headline).toBeUndefined();
  const words = wordsOf(plan);
  for (const [what, never] of Object.entries({
    call: "on the call",
    "an answer from it": "walking shots",
    summary: "Together eight years",
    brief: "Heads-up",
    package: "Premium",
    "add-on": "Album",
    "who else is there": "Sam Hill",
    "other dates": "Rehearsal",
    "the day it was sent": "May 28",
    email: "avery@example.com",
    "partner's email": "jordan@example.com",
    phone: "555-0140",
    instagram: "@averyandjordan",
    promised: "Parking is behind the barn",
    copy: "Julian's copy",
  })) {
    expect(words, what).not.toContain(never);
  }
  // What he hands it over for is there: places with their notes, and vendors.
  for (const there of ["Vendors use the side gate.", "Harbor Sound", "The two of us with my grandmother", "June walks slowly"]) {
    expect(words, there).toContain(there);
  }
});

// ── A booking ──

const couple = { email: "avery@example.com", partnerEmail: "jordan@example.com" };
const session = (id: string, serviceType: string, discovery?: CallNotes, more: Partial<PlanProject> = {}): PlanProject => ({
  id,
  serviceType,
  clientName: "Avery Lane",
  partnerName: "Jordan Reed",
  ...couple,
  ...(discovery ? { calls: { discovery } } : {}),
  ...more,
});
const nameOf = (s: PlanProject) => ({ m: "Maternity", n: "Newborn", f: "Family" })[s.id] ?? "?";

test("a booking's session with no call of its own prints the first session's that has one, under that session's name", () => {
  const maternity = session("m", "maternity", {
    heldAt: "2026-10-03T22:00:00Z",
    answers: { "people.camera-shy": "Jordan is.", "event.heirlooms": "The blue quilt", "people.due-date": "In May" },
  });
  const family = session("f", "family-portraits", { answers: { "people.camera-shy": "Nobody" } });
  // His budget note alone is no call to print.
  const newborn = session("n", "newborn", { answers: { "investment.budget-range": "$900" } }, {
    questionnaireSnapshot: JSON.stringify({ heirlooms: "A silver spoon", feedingNotes: "Every two hours" }),
  });
  const sessions = [maternity, newborn, family];
  const call = planCall(newborn, sessions, nameOf);
  expect(call?.from).toBe("Maternity");
  const plan = planOf(newborn, { call });
  expect(rowsOf(plan, "Go gently")).toEqual([
    "Feeding and sleep | Every two hours",
    "From the call, on Maternity",
    "Camera-shy | Jordan is. | on the call, Oct 3",
  ]);
  expect(rowsOf(plan, "Photo list")).toEqual(["Heirlooms | A silver spoon", "From the call, on Maternity", "Heirlooms | The blue quilt | on the call, Oct 3"]);
  expect(rowsOf(plan, "Also answered")[0]).toBe("From the call, on Maternity");
  // None of it on the copy to hand over, the other session's name included.
  expect(wordsOf(planOf(newborn, { call, full: false }))).not.toMatch(/Maternity|quilt|Jordan is/);

  // A session with a call has its own, and one that's only a summary counts.
  expect(planCall(family, sessions, nameOf)?.from).toBeUndefined();
  const summed = session("m", "maternity", { summary: { background: "Second baby", event: "", priorities: "", logistics: "", actions: "" } });
  expect(planCall(newborn, [summed, family], nameOf)?.from).toBe("Maternity");
  // Another couple's session never does.
  expect(planCall(newborn, [{ ...maternity, email: "someone@example.com" }], nameOf)).toBeUndefined();
});

test("a surprise is said before anything else, on every session of its booking and on both copies", () => {
  const today = "2027-05-01";
  const sessions = [
    session("p", "engagements-couples", undefined, { package: "Surprise Proposal", eventDate: "2027-05-08" }),
    session("w", "weddings", undefined, { package: "Premium", eventDate: "2027-10-02" }),
  ];
  for (const s of sessions) {
    const surprise = isSurprise(s, { sessions }, today);
    expect(surprise, s.id).toBe(true);
    for (const full of [true, false]) expect(planOf(s, { surprise, full }).surprise).toBe("This is a surprise. Jordan doesn't know.");
    expect(planOf({ ...s, partnerName: " " }, { surprise }).surprise).toBe("This is a surprise. Their partner doesn't know.");
  }
  expect(planOf(sessions[1]).surprise).toBeUndefined();
});

// ── Beside the button ──

test("the lines beside the button say what isn't on the copy that's ticked", () => {
  const facts = { waiting: false, answers: 0, brief: 0, briefOld: false, notes: false };
  expect(planLines(facts, true)).toEqual(["Skim it before you print it."]);
  expect(planLines({ ...facts, notes: true, waiting: true, answers: 1, brief: 1 }, true)).toEqual([
    "New answers are waiting, so they aren't on it yet.",
    "1 answer about money isn't on it. It's on the Call tab.",
    "1 line of your brief about money isn't on it.",
    "Your free notes from the call aren't on it. Skim it before you print it.",
  ]);
  expect(planLines({ ...facts, answers: 2, brief: 3 }, true).slice(0, 2)).toEqual([
    "2 answers about money aren't on it. They're on the Call tab.",
    "3 lines of your brief about money aren't on it.",
  ]);
  // The one to hand over has no call to leave anything out of.
  expect(planLines({ ...facts, notes: true, answers: 2, brief: 2, waiting: true }, false)).toEqual([
    "New answers are waiting, so they aren't on it yet.",
    "To hand over: no call, brief, package, or way to reach your client. Skim it before you print it.",
  ]);
  expect(planLines({ ...facts, bookingUnread: true }, true)[0]).toMatch(/^Couldn't read the booking/);
  expect(readPlanFacts(JSON.stringify(facts))).toEqual(facts);
  for (const none of [null, "", "nonsense", "3"]) expect(readPlanFacts(none), String(none)).toBeUndefined();
});

test("the file is named for the shoot's day, and never for a person", () => {
  expect(shootPlanFilename("2027-06-05", false)).toBe("2027-06-05 Shoot plan.pdf");
  expect(shootPlanFilename("June 5, 2027", true)).toBe("2027-06-05 Shoot plan, Julian's copy.pdf");
  for (const none of [undefined, "", "Fall 2027", 'Avery"s day']) expect(shootPlanFilename(none, false)).toBe("Shoot plan.pdf");
});

// ── The PDF ──

const HEADINGS = ["On the call, October 3", "On the call, April 2", "On the call", "On the questionnaire"];
const breaks = (drawn: Parameters<typeof badBreaks>[0]) => badBreaks(drawn, { cover: false, names: HEADINGS });

test("the PDF says all of the plan, starts with the surprise, and its hidden title and author name nobody", async () => {
  const plans = [planOf(wedding, { brief: BRIEF }), planOf(proposal, { surprise: true }), planOf(nothing), planOf(wedding, { full: false })];
  const drawn = await drawAll("shoot-plan", plans, true);
  drawn.forEach((d, i) => {
    expect(breaks(d)).toEqual([]);
    const squeeze = (text: string) => plain(text).replace(/\s+/g, " ");
    const shown = squeeze(d.pages.flat().join(" "));
    for (const words of wordsOf(plans[i]).split("\n")) expect(shown, words).toContain(squeeze(words).trim());
    expect(d.pages.map((page) => page.at(-2))).toEqual(d.pages.map(() => plans[i].foot));
    expect(d.pages.at(-1)!.at(-1)).toBe(`Page ${d.pages.length} of ${d.pages.length}`);
  });
  expect(drawn[1].pages[0][0]).toBe("This is a surprise. Jordan doesn't know.");
  expect(drawn[2].pages).toEqual([["Emerson Cole", "Family Session, date not set", NOTHING_YET, "Shoot plan, made June 2, 2027. Julian's copy.", "Page 1 of 1"]]);
  // A PDF keeps its details as text or as UTF-16.
  const file = Buffer.from(drawn[0].pdf!, "base64");
  const texts = [file.toString("latin1"), file.toString("latin1").replaceAll("\0", "")];
  expect(texts.some((text) => text.includes("Shoot plan"))).toBe(true);
  for (const name of ["Avery", "Jordan", "Reed", "Wedding"]) expect(texts.some((text) => text.includes(name)), name).toBe(false);
});

test("forty groupings and an answer of 5,000 letters run on, with nothing lost or left alone", async () => {
  const groupings = upTo(40).map((n) => `Grouping ${n}: the cousins${", and everyone who came on the bus from Ohio".repeat(n % 5)}`);
  const end = " and these are the last words.";
  const long = "We would love a photo of everyone by the oak before the light goes. ".repeat(80).slice(0, ANSWER_MAX - end.length) + end;
  const plans = [
    planOf(withAnswers(wedding, { additionalFamilyGroupings: groupings.join("\n") })),
    ...["mustTakePhotos", "timelineNotes", "anythingElse", "familyPortraitNotes"].map((id) => planOf(withAnswers(wedding, { [id]: long }))),
  ];
  const [many, ...rest] = await drawAll("shoot-plan", plans);
  expect(breaks(many)).toEqual([]);
  expect(many.pages.flat().filter((text) => text.startsWith("Grouping")).map((text) => text.trim())).toEqual(groupings);
  const letters = (text: string) => text.replace(/[\s-]/g, "");
  for (const d of rest) {
    expect(breaks(d)).toEqual([]);
    expect(letters(d.placed.flat().filter((t) => !isFoot(t)).map((t) => t.text).join(""))).toContain(letters(long));
  }
});

test("a plan that can't be drawn is reported by where it failed, with nothing that was on it", async () => {
  const { drawn, reports, logged } = await runScript<{ drawn: boolean; reports: string[]; logged: string[] }>("fail-shoot-plan");
  expect(drawn).toBe(false);
  expect(reports).toHaveLength(1);
  const [report] = reports;
  expect(JSON.parse(report).tags).toEqual({ route: "admin/shoot-plan", stage: "pdf-render" });
  expect(report).toContain("The shoot plan couldn't be drawn (RangeError)");
  // The place it failed is kept, and the error's own words aren't.
  expect(report).toContain("renderShootPlan");
  expect(logged).toHaveLength(1);
  for (const kept of [report, logged[0]]) expect(kept).not.toMatch(/divorced|separately/);
});

test("wherever a page ends, no title, name or heading is left alone at its foot", async () => {
  test.slow();
  const lines = (n: number) => upTo(n).map((i) => `Line ${i}`).join("\n");
  for (const answer of ["vibe", "timelineNotes", "otherVendors", "engagementNotes"]) {
    const drawn = await drawAll("shoot-plan", upTo(40).map((n) => planOf(withAnswers(wedding, { [answer]: lines(n) }), { brief: BRIEF })));
    drawn.forEach((d, i) => expect(breaks(d), `${answer}, ${i + 1} lines`).toEqual([]));
  }
  // The first answer under a title, with only the space after it past the foot.
  const first = await drawAll("shoot-plan", upTo(40).map((n) => planOf(withAnswers(portrait, { vibe: lines(n) }), { full: false })));
  first.forEach((d, i) => expect(breaks(d), `the feel, ${i + 1} lines`).toEqual([]));
});
