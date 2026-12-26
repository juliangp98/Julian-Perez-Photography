import { test, expect, hasTestStore } from "./support/fixtures";
import { addSession } from "./support/bookings";
import { editor, richLinks, richText } from "./support/rich-text";
import { newProject as createProject, patchProject, readProject } from "./support/test-store";
import {
  EMAIL_TEMPLATES,
  EMAIL_TOKENS,
  FILM_NEXT,
  OPTIONAL_TOKENS,
  fillTemplate,
  type EmailTemplate,
} from "../../src/lib/email/email-pipeline";
import {
  LINK_TOKENS,
  linkRegistry,
  linkTokens,
  richFromText,
  subjectFromText,
} from "../../src/lib/email/link-markers";
import { parseRich, textOf, unfilledParts, wordsOf, type RichNode } from "../../src/lib/rich-text";
import copyRules from "../../src/lib/copy-rules.json";
import { CLIENT_STATUS_FLOW, statusRank } from "../../src/lib/client-status";
import { DELIVERIES, emailedDeliveries, SOLO_HYBRID, type DeliveryKind } from "../../src/lib/deliveries";
import { notedAsSent, preparingForShoot, questionnaireOutstanding, sentTemplates } from "../../src/lib/next-step";
import { projectLinks } from "../../src/lib/project-links";
import { sampleGalleryFor, serviceUrl } from "../../src/lib/services-data";
import { AVOID_LINE, buildVoiceSystemPrompt } from "../../src/lib/ai/ai-voice";
import { SITE_URL, siteSettingsFallback } from "../../src/lib/site-settings-data";
import { dateLine, holdLine } from "../../src/lib/email/date-lines";
import { UNREAD, dateCheck, type DateCheck } from "../../src/lib/date-check";
import {
  alsoMovedLine,
  planSendEffects,
  heldUntil,
  holdUntilFor,
  noHoldLine,
  notMovedLine,
  planEffectsLine,
  sendEffectsBooking,
  templateEffectsLine,
  type SendEffectsProject,
} from "../../src/lib/email/send-effects";
import { earlierFollowUps } from "../../src/lib/follow-up";
import { deliveryAsksReview, deliveryTokens } from "../../src/lib/email/delivery-tokens";
import { emailMoney, moneyTokens, paperLinks, retainerFact } from "../../src/lib/email/money-tokens";
import { sessionOrder, type BookingMoney, type BookingPayment, type BookingView } from "../../src/lib/bookings";
import { clientAlone } from "../../src/lib/client-alone";
import { visibleToClient } from "../../src/lib/message-visibility";
import { addOnText } from "../../src/lib/add-ons";
import { projectDisplayName } from "../../src/lib/project-name";
import { fileHref } from "../../src/lib/uploads";
import { CLIENT_STATUS_OPTIONS } from "../../src/lib/client-status";

// What sending a pipeline email does to its project, as planned from the
// template (src/lib/email/send-effects.ts), and the templates themselves. The
// send route applies the plan; tests/e2e/send-email.spec.ts covers that end.
// Two tests go through the site, against the test store: which delivery's
// email asks for the review in Compose, and how a project that owes a gallery
// and a full film moves as their emails go.

const TODAY = "2026-11-25";
const template = (id: string): EmailTemplate => {
  const t = EMAIL_TEMPLATES.find((x) => x.id === id);
  if (!t) throw new Error(`no template ${id}`);
  return t;
};
const plan = (id: string, project: Parameters<typeof planSendEffects>[1], holdDays?: number) =>
  planSendEffects(template(id), project, { today: TODAY, holdDays });

test("an inquiry reply moves a new inquiry on and sets a follow-up three days out", () => {
  expect(plan("inquiry-reply", { status: "new-inquiry" })).toEqual({
    advanceTo: "responded",
    followUp: { at: "2026-11-28", note: "Follow up on the inquiry reply" },
  });
});

test("the booking welcome settles an earlier stage's follow-up, never one set by hand", () => {
  expect(
    plan("booking-welcome", { status: "proposal-sent", followUpAt: "2026-12-01", followUpNote: "Follow up on the proposal" }),
  ).toEqual({ advanceTo: "contract-signed", clearFollowUp: true });
  expect(
    plan("booking-welcome", { status: "booked", followUpAt: "2026-12-01", followUpNote: "Send the recap and proposal" })
      .clearFollowUp,
  ).toBe(true);
  // The notes as they are set now, and the last check-in as it was before.
  for (const followUpNote of [
    "Follow up on the quote",
    "Last check-in on the quote",
    "Last check-in on the proposal",
    "Send the recap, or the contract and invoice",
  ]) {
    expect(
      plan("booking-welcome", { status: "booked", followUpAt: "2026-12-01", followUpNote }).clearFollowUp,
      followUpNote,
    ).toBe(true);
  }
  expect(
    plan("booking-welcome", { status: "booked", followUpAt: "2026-12-01", followUpNote: "Ask about the album" }).clearFollowUp,
  ).toBeUndefined();
  expect(plan("booking-welcome", { status: "booked" }).clearFollowUp).toBeUndefined();
  // A later stage's follow-up (the questionnaire's) isn't one it settles.
  expect(
    plan("booking-welcome", { status: "planning", followUpAt: "2026-12-01", followUpNote: "Check the questionnaire came back" })
      .clearFollowUp,
  ).toBeUndefined();
});

test("a status only moves forward, and a closed project stays closed", () => {
  expect(plan("inquiry-reply", { status: "proposal-sent" }).advanceTo).toBeUndefined();
  expect(plan("proposal", { status: "lost" })).toEqual({
    followUp: { at: "2026-12-01", note: "Follow up on the quote" },
  });
});

// A lead's date, the check that found nobody else on it, a booked wedding
// that has it, and a portrait session that only shares the day.
const DATED = { eventDate: "2027-06-12" };
const onDate = (serviceType?: string): DateCheck =>
  dateCheck(
    { id: "lead", serviceType: "maternity", ...DATED },
    serviceType ? [{ id: "other", clientName: "Riley Stone", status: "booked", serviceType, ...DATED }] : [],
    TODAY,
    (p) => `${p.clientName} project`,
  );
const FREE = onDate();
const BLOCKED = onDate("weddings");
const SHARED = onDate("family-portraits");

test("a quote holds the date for the service's hold days, once", () => {
  expect(plan("discovery-recap", { status: "in-conversation", ...DATED }, 7)).toEqual({
    advanceTo: "proposal-sent",
    hold: "2026-12-02",
    followUp: { at: "2026-12-01", note: "Follow up on the quote" },
  });
  // A hold that's running is left alone, and none starts without hold days or
  // once the date is being reserved.
  expect(plan("proposal", { status: "proposal-sent", holdUntil: "2026-11-30", ...DATED }, 7).hold).toBeUndefined();
  expect(plan("proposal", { status: "in-conversation", ...DATED }).hold).toBeUndefined();
  expect(plan("proposal", { status: "booked", ...DATED }, 7).hold).toBeUndefined();
  // An expired hold starts again.
  expect(plan("proposal", { status: "proposal-sent", holdUntil: "2026-11-20", ...DATED }, 7).hold).toBe("2026-12-02");
});

test("a hold starts only on a date that is one day and that no wedding has, and the plan says when it starts none for that", () => {
  const quote = (project: Parameters<typeof planSendEffects>[1], date?: DateCheck, holdDays: number | undefined = 7) =>
    planSendEffects(template("proposal"), { status: "in-conversation", ...DATED, ...project }, { today: TODAY, holdDays, date });
  const NONE = "It starts no date hold, since the date is taken.";
  // Free, only sharing its day, or a check that couldn't be read: as ever.
  for (const date of [undefined, FREE, SHARED, UNREAD]) {
    expect(quote({}, date), date?.state).toMatchObject({ hold: "2026-12-02" });
    expect(quote({}, date).noHold, date?.state).toBeUndefined();
  }
  // Taken: everything but the hold, said last beside Send, and its own line
  // once it's sent.
  expect([BLOCKED.blocks, SHARED.blocks]).toEqual([true, false]);
  const blocked = quote({}, BLOCKED);
  expect(blocked).toEqual({
    advanceTo: "proposal-sent",
    noHold: true,
    followUp: { at: "2026-12-01", note: "Follow up on the quote" },
  });
  expect(planEffectsLine(blocked)).toBe(
    `Sending this moves the project to Quote sent and sets a follow-up for December 1, 2026. ${NONE}`,
  );
  expect(noHoldLine(blocked.noHold)).toBe("No date hold started, since the date is taken.");
  expect(noHoldLine()).toBe("");
  // Nothing is said where none would have started: no hold days, a hold
  // that's running (which stays), booked, or an email that holds nothing.
  expect(planSendEffects(template("proposal"), { status: "in-conversation", ...DATED }, { today: TODAY, date: BLOCKED }).noHold).toBeUndefined();
  expect(quote({ holdUntil: "2026-12-10" }, BLOCKED)).not.toHaveProperty("noHold");
  expect(quote({ holdUntil: "2026-12-10" }, BLOCKED)).not.toHaveProperty("hold");
  expect(quote({ status: "booked" }, BLOCKED).noHold).toBeUndefined();
  expect(
    planSendEffects(template("proposal-follow-up"), { status: "proposal-sent", ...DATED }, { today: TODAY, holdDays: 7, date: BLOCKED }),
  ).toEqual({ followUp: { at: "2026-12-02", note: "Last check-in on the quote" } });
  // A date that isn't one day, or none, holds nothing, with nothing to say.
  for (const eventDate of [undefined, "", "Fall 2027", "TBD"]) {
    const none = quote({ eventDate });
    expect([none.hold, none.noHold], String(eventDate)).toEqual([undefined, undefined]);
  }
  // One written in words is one day.
  expect(quote({ eventDate: "June 12, 2027" }).hold).toBe("2026-12-02");
});

test("a send sets no follow-up the project is already past, and leaves the one there", () => {
  const his = { followUpAt: "2027-04-20", followUpNote: "Call about the album" };
  const sends = (id: string, project: SendEffectsProject) => planSendEffects(template(id), { ...his, ...project }, { today: TODAY });
  const signed = [{ status: "contract-signed", changedAt: "2026-10-01T12:00:00Z" }];
  for (const [id, project] of [
    // A changed agreement sent again after it was signed.
    ["contract-deposit", { status: "contract-signed" }],
    ["contract-deposit", { status: "planning", statusHistory: signed }],
    // A quote or an invite once they're booked.
    ["proposal", { status: "planning" }],
    ["discovery-invite", { status: "in-conversation", documents: [{ type: "contract" }] }],
  ] as const) {
    const plan = sends(id, project as SendEffectsProject);
    expect([plan.followUp, plan.replaces, plan.clearFollowUp], id).toEqual([undefined, undefined, undefined]);
  }
  // Its booking's contract books it, though it's still a lead itself.
  const lead: SendEffectsProject = { ...his, status: "new-inquiry" };
  const inBooking = (contractIn?: true) =>
    planSendEffects(template("inquiry-reply"), lead, { today: TODAY, booking: { others: ["Wedding"], ...(contractIn ? { contractIn } : {}) } });
  expect(inBooking(true).followUp).toBeUndefined();
  expect(inBooking().followUp?.note).toBe("Follow up on the inquiry reply");
  expect(inBooking().clearsAnniversaryOn).toBeUndefined();
  // Still ahead: a first agreement, and a lost lead's check-in with an old
  // contract on it.
  expect(sends("contract-deposit", { status: "proposal-sent" }).followUp?.note).toBe("Check the agreement and retainer came in");
  expect(sends("re-engagement", { status: "lost", documents: [{ type: "contract" }] }).followUp?.note).toBe(
    "Last check-in, then close the lead",
  );
});

test("a send that replaces a follow-up in his own words says which", () => {
  const reply = (followUpNote: string | undefined, followUpAt: string | undefined = "2027-03-03") =>
    planSendEffects(template("inquiry-reply"), { status: "new-inquiry", followUpAt, followUpNote }, { today: TODAY });
  const HERE = "Sending this moves the project to Responded and sets a follow-up for November 28, 2026.";
  expect(reply("Call the venue").replaces).toEqual({ at: "2027-03-03", note: "Call the venue" });
  expect(planEffectsLine(reply("Call the venue"))).toBe(
    `${HERE} It replaces your own follow-up for March 3, 2027 (“Call the venue”).`,
  );
  // One with nothing said is his too.
  expect(planEffectsLine(reply(undefined))).toBe(`${HERE} It replaces your own follow-up for March 3, 2027.`);
  // One a template set is replaced as it always was, and so is none.
  expect(reply("Follow up on the call invite").replaces).toBeUndefined();
  expect(planSendEffects(template("inquiry-reply"), { status: "new-inquiry" }, { today: TODAY }).replaces).toBeUndefined();
  // A send that sets none replaces none.
  expect(
    planSendEffects(template("session-prep"), { status: "planning", followUpAt: "2027-03-03", followUpNote: "Call the venue" }, { today: TODAY }),
  ).toEqual({});
});

test("with no questionnaire to ask for, the kickoff and the reminder set no follow-up for one and leave what's there", () => {
  const project = { status: "contract-signed", followUpAt: "2026-12-10", followUpNote: "Ask about the album" };
  const sends = (id: string, asksQuestionnaire?: boolean) => planSendEffects(template(id), project, { today: TODAY, asksQuestionnaire });
  for (const asks of [undefined, true]) {
    expect(sends("planning-kickoff", asks).followUp).toEqual({ at: "2026-12-02", note: "Check the questionnaire came back" });
    expect(sends("questionnaire-reminder", asks).followUp).toEqual({ at: "2026-11-30", note: "Check the questionnaire came back" });
  }
  expect(sends("planning-kickoff", false)).toEqual({ advanceTo: "planning" });
  expect(sends("questionnaire-reminder", false)).toEqual({});
  // Every other template's follow-up waits for something else.
  for (const t of EMAIL_TEMPLATES.filter((x) => x.followUp?.waitsFor !== "questionnaire")) {
    const given = { status: "delivered", eventDate: "2026-10-03" };
    expect(planSendEffects(t, given, { today: TODAY, asksQuestionnaire: false }), t.id).toEqual(planSendEffects(t, given, { today: TODAY }));
  }
});

test("the anniversary email clears its own follow-up, on a one-off and on whichever of a booking's sessions holds it, and no other", () => {
  const ANNIVERSARY = "Anniversary email";
  const send = (followUpNote?: string, others?: string[]) =>
    planSendEffects(
      template("anniversary"),
      { status: "complete", ...(followUpNote ? { followUpAt: "2026-11-25", followUpNote } : {}) },
      { today: TODAY, ...(others ? { booking: { others } } : {}) },
    );
  expect(send(ANNIVERSARY)).toEqual({ clearFollowUp: true });
  expect(planEffectsLine(send(ANNIVERSARY))).toBe("Sending this clears the follow-up it settles.");
  for (const note of [undefined, "Ask about the album"]) expect(send(note), String(note)).toEqual({});
  // On a booking: held here, held on another session, on both, on neither.
  expect(send(ANNIVERSARY, [])).toEqual({ clearFollowUp: true });
  expect(send(undefined, ["Wedding"])).toEqual({ clearsAnniversaryOn: ["Wedding"] });
  expect(planEffectsLine(send(undefined, ["Wedding"]))).toBe("Sending this clears the anniversary email on Wedding.");
  expect(planEffectsLine(send(ANNIVERSARY, ["Wedding"]))).toBe(
    "Sending this clears the follow-up it settles. It clears the anniversary email on Wedding.",
  );
  expect(send(undefined, [])).toEqual({});
});

test("the hold a template names is the running one, or the one sending would start", () => {
  expect(heldUntil({ status: "proposal-sent", holdUntil: "2026-12-10" }, 7, TODAY)).toEqual({
    until: "2026-12-10",
    running: true,
  });
  expect(heldUntil({ status: "in-conversation" }, 7, TODAY)).toEqual({ until: "2026-12-02", running: false });
  expect(heldUntil({ status: "in-conversation" }, undefined, TODAY)).toBeUndefined();
  expect(heldUntil({ status: "contract-signed", holdUntil: "2026-12-10" }, 7, TODAY)).toBeUndefined();
});

test("an email names only a hold that's running or that sending it starts", () => {
  const at = (id: string, project: Parameters<typeof planSendEffects>[1], date?: DateCheck) =>
    holdUntilFor(template(id), { ...DATED, ...project }, { today: TODAY, holdDays: 7, date });
  // A quote starts one when none is running.
  expect(at("proposal", { status: "in-conversation" })).toBe("2026-12-02");
  expect(at("proposal", { status: "in-conversation" }, FREE)).toBe("2026-12-02");
  // It starts none on a taken date, and names one that was running already.
  expect(at("proposal", { status: "in-conversation" }, BLOCKED)).toBeUndefined();
  expect(at("proposal", { status: "proposal-sent", holdUntil: "2026-12-10" }, BLOCKED)).toBe("2026-12-10");
  // The follow-up starts none, so it names only a running one.
  expect(at("proposal-follow-up", { status: "proposal-sent", holdUntil: "2026-12-10" })).toBe("2026-12-10");
  expect(at("proposal-follow-up", { status: "proposal-sent", holdUntil: "2026-11-08" })).toBeUndefined();
  expect(at("inquiry-reply", { status: "new-inquiry" })).toBeUndefined();
  // Once the date is being reserved, no hold is named at all.
  expect(at("payment-reminder", { status: "booked", holdUntil: "2026-12-10" })).toBeUndefined();
});

test("a 'no' email closes the project and sets nothing else", () => {
  expect(plan("not-available", { status: "new-inquiry" })).toEqual({ closeAs: "archived" });
  expect(plan("booked-elsewhere", { status: "proposal-sent", holdUntil: "2026-12-10" }, 7)).toEqual({
    closeAs: "declined",
  });
  expect(plan("not-available", { status: "archived" })).toEqual({});
});

test("the review request sets the anniversary email 11 months after the event", () => {
  expect(plan("review-request", { status: "delivered", eventDate: "2026-10-03" }).followUp).toEqual({
    at: "2027-09-03",
    note: "Anniversary email",
  });
  // A date written in words is a day too.
  expect(plan("review-request", { status: "delivered", eventDate: "October 3, 2026" }).followUp?.at).toBe("2027-09-03");
  // Long past, or a date that isn't one day: no follow-up.
  expect(plan("review-request", { status: "delivered", eventDate: "2024-05-01" }).followUp).toBeUndefined();
  expect(plan("review-request", { status: "delivered", eventDate: "next spring" }).followUp).toBeUndefined();
});

test("templates move projects to real statuses, use only known tokens, and attach nothing", () => {
  const statuses = new Set<string>(CLIENT_STATUS_OPTIONS.map((o) => o.value));
  const tokens = new Set<string>(EMAIL_TOKENS);
  for (const t of EMAIL_TEMPLATES) {
    if (t.advancesTo) expect(statuses.has(t.advancesTo), t.id).toBe(true);
    if (t.closesAs) expect(["archived", "lost", "declined"], t.id).toContain(t.closesAs);
    expect(t.advancesTo && t.closesAs, t.id).toBeFalsy();
    for (const [, name] of `${t.subject}\n${t.body}`.matchAll(/\{\{(\w+)\}\}/g)) {
      expect(tokens.has(name), `${t.id} uses {{${name}}}`).toBe(true);
    }
    expect(`${t.subject} ${t.body}`, t.id).not.toMatch(/\battach/i);
  }
  expect(EMAIL_TEMPLATES.map((t) => t.id)).not.toContain("hold-the-date");
});

// The phrases the writing rules ban (docs/contributing.md), as the copy
// check reads them.
const BANNED = copyRules.banned.map((b) => ({
  phrase: b.phrase,
  rx: new RegExp(b.pattern ?? b.phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "im"),
}));

// The writing rules for an email in Julian's voice: his greeting first and
// his own closing last, at most three sentences ending in an exclamation mark
// and at most one of them in two, no semicolons, no em dash and none of the
// banned phrases.
test("every template opens with Hi and the first name and closes as Julian does, with at most three exclamations, one of them doubled, no semicolons, em dashes or banned phrases", () => {
  for (const t of EMAIL_TEMPLATES) {
    expect(t.body.startsWith("Hi {{firstName}},\n"), t.id).toBe(true);
    expect(t.body, t.id).toMatch(/\n\n(?:Thanks,|Best,|Talk soon,|Thanks so much!\n)\nJulian$/);
    const marks = t.body.match(/!+/g) ?? [];
    expect(marks.length, `${t.id}: exclamations`).toBeLessThanOrEqual(3);
    expect(marks.filter((m) => m.length > 1).length, `${t.id}: doubled`).toBeLessThanOrEqual(1);
    expect(t.body, t.id).not.toContain("!!!");
    for (const part of [t.subject, t.body]) {
      expect(part, t.id).not.toContain(";");
      expect(part, t.id).not.toContain("—");
      for (const { phrase, rx } of BANNED) expect(rx.test(part), `${t.id} uses "${phrase}"`).toBe(false);
    }
  }
  // The doubled one is kept for good news and a day close at hand.
  expect(EMAIL_TEMPLATES.filter((t) => t.body.includes("!!")).map((t) => t.id)).toEqual([
    "contract-deposit",
    "booking-welcome",
    "surprise-plan",
    "week-of",
    "highlight-film",
    "gallery-delivery",
    "film-delivery",
  ]);
});

test("the proposal emails carry the real links rather than placeholders for them", () => {
  for (const id of ["discovery-recap", "proposal"]) {
    const body = template(id).body;
    for (const token of ["proposalUrl", "sampleGalleryUrl", "retainer", "dateLine"]) {
      expect(body, `${id} names {{${token}}}`).toContain(`{{${token}}}`);
    }
  }
  expect(template("contract-deposit").body).toContain("{{contractUrl}}");
  expect(template("contract-deposit").body).toContain("{{invoiceUrl}}");
  expect(template("discovery-invite").body).toContain("{{discoveryCallUrl}}");
  expect(template("review-request").body).toContain("{{reviewUrl}}");
});

test("with no proposal link, the paragraph for it is left out and nothing is left to fill for it", () => {
  const cases: [string, string][] = [
    ["discovery-recap", "Here's everything in full:"],
    ["proposal", "Here's everything in full:"],
    ["proposal-follow-up", "Here it is again:"],
  ];
  for (const [id, lead] of cases) {
    const without = fillTemplate(template(id).body, { proposalUrl: undefined });
    expect(without, id).not.toContain(lead);
    expect(without, id).not.toContain("proposalUrl");
    expect(without, id).not.toContain("\n\n\n");
    expect(unfilledParts(without), id).not.toContain("[proposalUrl]");
    const linked = fillTemplate(template(id).body, { proposalUrl: "https://links.example.com/pr" });
    expect(linked, id).toContain(`\n\n${lead}\nhttps://links.example.com/pr\n\n`);
  }
});

test("the inquiry reply links the service's packages, and leaves the paragraph out for a service with no page", () => {
  const body = template("inquiry-reply").body;
  const lead = "If you'd like a look at pricing before we talk:";
  expect(fillTemplate(body, { packagesUrl: serviceUrl("weddings") })).toContain(`\n\n${lead}\n${SITE_URL}/services/weddings\n\n`);
  const without = fillTemplate(body, {});
  expect(without).not.toContain(lead);
  expect(without).not.toContain("\n\n\n");
  expect(unfilledParts(without)).not.toContain("[packagesUrl]");
});

test("the surprise plan is for the client alone, and gives nothing away before it's opened", () => {
  expect(EMAIL_TEMPLATES.filter((t) => clientAlone(t.id)).map((t) => t.id)).toEqual(["surprise-plan"]);
  expect(template("surprise-plan").subject).toBe("Details for {{eventDate}}");
  // Once sent, the client sees it in the portal and a partner added later
  // doesn't, while any other email of Julian's shows to both.
  const people = { client: { email: "a@example.com" }, partner: { email: "s@example.com" }, cc: [] };
  const notices = { ids: [], subjects: [] };
  const sent = { direction: "out", channel: "email", kind: "compose", status: "sent", toAddr: "a@example.com" } as const;
  for (const [id, partnerSees] of [["surprise-plan", false], ["session-prep", true]] as const) {
    const row = { ...sent, template: id };
    expect(visibleToClient(row, people, { as: "client", notices }), id).toBe(true);
    expect(visibleToClient(row, people, { as: "partner", notices }), id).toBe(partnerSees);
  }
});

test("an email draft may say what Julian says himself, and site copy may not", () => {
  const own = copyRules.banned.flatMap((b) => ("ownWords" in b && b.ownWords ? [b.phrase] : []));
  expect(own).toEqual(["so excited"]);
  const voice = buildVoiceSystemPrompt();
  expect(AVOID_LINE).toContain("so excited");
  expect(voice).not.toContain("so excited");
  // Every other banned phrase stays out of both.
  expect(voice).toContain(AVOID_LINE.replace("so excited, ", ""));
});

test("the quote emails list the add-ons after what the package includes, and leave their paragraph out with none", () => {
  expect(addOnText({ name: "Second photographer", price: "$400" })).toBe("Second photographer, $400");
  expect(addOnText({ name: "Second photographer" })).toBe("Second photographer");
  const using = EMAIL_TEMPLATES.filter((t) => t.body.includes("{{addOns}}")).map((t) => t.id);
  expect(using).toEqual(["discovery-recap", "proposal"]);
  for (const id of using) {
    const filled = (addOns?: string) =>
      fillTemplate(template(id).body, { packageInclusions: "- Eight hours", addOns, proposalUrl: "https://links.example.com/pr" });
    expect(filled("- Second photographer, $400\n- Album"), id).toContain(
      "- Eight hours\n\nWith these added:\n- Second photographer, $400\n- Album\n\nHere's everything in full:",
    );
    expect(filled(), id).toContain("- Eight hours\n\nHere's everything in full:");
    expect(unfilledParts(filled()), id).not.toContain("[addOns]");
  }
});

test("every template says, without a project, what sending it does", () => {
  // The Content page lists these beside each template.
  const expected: [string, string][] = [
    ["inquiry-reply","Sending this moves the project forward to Responded and sets a follow-up 3 days later (“Follow up on the inquiry reply”), replacing any already set."],
    ["not-available","Sending this closes the project as Archived and clears its follow-up and date hold."],
    ["discovery-invite","Sending this moves the project forward to Responded and sets a follow-up 3 days later (“Follow up on the call invite”), replacing any already set."],
    ["discovery-recap","Sending this moves the project forward to Quote sent, holds the date for the service's hold days unless it's taken and sets a follow-up 6 days later (“Follow up on the quote”), replacing any already set."],
    ["proposal","Sending this moves the project forward to Quote sent, holds the date for the service's hold days unless it's taken and sets a follow-up 6 days later (“Follow up on the quote”), replacing any already set."],
    ["proposal-follow-up","Sending this sets a follow-up 7 days later (“Last check-in on the quote”), replacing any already set."],
    ["contract-deposit","Sending this moves the project forward to Booked and sets a follow-up 3 days later (“Check the agreement and retainer came in”), replacing any already set."],
    ["payment-reminder","Sending this leaves the project as it is."],
    ["booking-welcome","Sending this moves the project forward to Contract signed and clears a follow-up an earlier stage set (not one you set yourself). On a booking with its own contract or retainer, the other sessions still at Booked move too."],
    ["next-session","Once the booking is confirmed and its retainer is paid, sending this moves a session still at Booked to Contract signed. Otherwise it leaves the project as it is."],
    ["planning-kickoff","Sending this moves the project forward to Planning and sets a follow-up 7 days later, if the questionnaire is still to come (“Check the questionnaire came back”), replacing any already set."],
    ["questionnaire-reminder","Sending this sets a follow-up 5 days later, if the questionnaire is still to come (“Check the questionnaire came back”), replacing any already set."],
    ["timeline-details","Sending this moves the project forward to Scheduled."],
    ["session-prep","Sending this leaves the project as it is."],
    ["surprise-plan","Sending this leaves the project as it is."],
    ["week-of","Sending this moves the project forward to Scheduled."],
    ["post-shoot-thank-you","Sending this moves the project forward to Editing."],
    ["sneak-peek","Sending this moves the project forward to Editing."],
    ["highlight-film","Sending this moves the project forward to Editing."],
    ["gallery-delivery","Sending this moves the project forward to Delivered, once everything it owes is out."],
    ["film-delivery","Sending this moves the project forward to Delivered, once everything it owes is out."],
    ["prints-albums","Sending this leaves the project as it is."],
    ["review-request","Sending this moves the project forward to Complete and sets a follow-up for 11 months after the event, if that's still ahead (“Anniversary email”), replacing any already set."],
    ["referral-ask","Sending this leaves the project as it is."],
    ["anniversary","Sending this clears the anniversary follow-up, on whichever of a booking's sessions has it."],
    ["re-engagement","Sending this sets a follow-up 7 days later (“Last check-in, then close the lead”), replacing any already set."],
    ["booked-elsewhere","Sending this closes the project as Declined / booked elsewhere and clears its follow-up and date hold."],
  ];
  expect(EMAIL_TEMPLATES.map((t) => [t.id, templateEffectsLine(t)])).toEqual(expected);
  for (const [id, line] of expected) {
    expect(line.endsWith("."), id).toBe(true);
    expect(line, id).not.toContain("\u2014");
  }
});

test("a template's line follows the same rules as a send's plan", () => {
  // One day, and a close that ignores everything else it carries.
  expect(templateEffectsLine({ followUp: { days: 1, note: "Check in" } })).toBe(
    "Sending this sets a follow-up 1 day later (“Check in”), replacing any already set.",
  );
  expect(templateEffectsLine({ closesAs: "lost", followUp: { days: 3, note: "x" }, holdsDate: true })).toBe(
    "Sending this closes the project as Lost and clears its follow-up and date hold.",
  );
  // Clearing an earlier follow-up only comes with a move forward, and not
  // with a follow-up of its own, which replaces the old one.
  expect(templateEffectsLine({ settlesFollowUp: true })).toBe("Sending this leaves the project as it is.");
  expect(
    templateEffectsLine({ advancesTo: "planning", settlesFollowUp: true, followUp: { days: 3, note: "Check" } }),
  ).toBe("Sending this moves the project forward to Planning and sets a follow-up 3 days later (“Check”), replacing any already set.");
  expect(templateEffectsLine({ followUp: { monthsAfterEvent: 1, note: "Hello" } })).toBe(
    "Sending this sets a follow-up for 1 month after the event, if that's still ahead (“Hello”), replacing any already set.",
  );
});

test("a send's plan reads as Compose says it before sending", () => {
  expect(planEffectsLine()).toBe("");
  expect(planEffectsLine({})).toBe("");
  expect(planEffectsLine({ advanceTo: "responded", followUp: { at: "2026-12-01", note: "x" } })).toBe(
    "Sending this moves the project to Responded and sets a follow-up for December 1, 2026.",
  );
  expect(planEffectsLine({ closeAs: "archived" })).toBe("Sending this closes the project as Archived.");
  expect(planEffectsLine({ hold: "2026-12-05", clearFollowUp: true })).toBe(
    "Sending this holds the date until December 5, 2026 and clears the follow-up it settles.",
  );
});

// A line holding only an optional token is left out when the project has
// nothing for it, with the blank line around it; any other empty token stays
// visible to fill in.
test("an optional line with no value is left out, and any other empty token stays to fill in", () => {
  const body = "Hi {{firstName}},\n\nThe proposal: {{proposalUrl}}\n\n{{questionnaireNudge}}\n\nJulian";
  expect(fillTemplate(body, { firstName: "Avery" })).toBe("Hi Avery,\n\nThe proposal: [proposalUrl]\n\nJulian");
  expect(fillTemplate(body, { firstName: "Avery", questionnaireNudge: "Fill it in: https://x.com/q" })).toBe(
    "Hi Avery,\n\nThe proposal: [proposalUrl]\n\nFill it in: https://x.com/q\n\nJulian",
  );
  // How to pay sits right under the invoice line, with no blank line around it.
  const pay = "2. Pay: {{invoiceUrl}}\n{{paymentInstructions}}\n\nThanks";
  expect(fillTemplate(pay, { invoiceUrl: "https://pay" })).toBe("2. Pay: https://pay\n\nThanks");
  expect(fillTemplate(pay, { invoiceUrl: "https://pay", paymentInstructions: "Zelle to me." })).toBe(
    "2. Pay: https://pay\nZelle to me.\n\nThanks",
  );
  // A blank value counts as none.
  expect(fillTemplate("{{questionnaireNudge}}", { questionnaireNudge: "  " })).toBe("");
  // A paragraph whose link is an optional paragraph token goes whole with no
  // value (the gallery email's review ask, where another delivery is part of
  // the project).
  const ask = "Prints?\n\nA few words:\n{{galleryReviewUrl}}\n\nThank you";
  expect(fillTemplate(ask, {})).toBe("Prints?\n\nThank you");
  expect(fillTemplate(ask, { galleryReviewUrl: "https://g" })).toBe("Prints?\n\nA few words:\nhttps://g\n\nThank you");
});

test("every email before the shoot asks for the questionnaire while it isn't back, on a line of its own, but the surprise plan", () => {
  const optional = new Set<string>(OPTIONAL_TOKENS);
  for (const t of EMAIL_TEMPLATES) {
    // Optional tokens only ever stand alone on a line.
    for (const line of t.body.split("\n")) {
      for (const [, name] of line.matchAll(/\{\{(\w+)\}\}/g)) {
        if (optional.has(name)) expect(line.trim(), `${t.id}: {{${name}}} alone on its line`).toBe(`{{${name}}}`);
      }
    }
    const beforeShoot = CLIENT_STATUS_FLOW.includes(t.stage as never) && statusRank(t.stage) < statusRank("shot");
    const carriesLink = t.body.includes("{{questionnaireUrl}}") || t.body.includes("{{questionnaireAsk}}");
    const nudges = t.body.includes("{{questionnaireNudge}}");
    // A surprise plan is the day's plan alone: the form is one a couple fills in.
    if (beforeShoot && !t.closesAs && !carriesLink && !clientAlone(t.id)) expect(nudges, `${t.id} asks for the questionnaire`).toBe(true);
    else expect(nudges, `${t.id} has no questionnaire line`).toBe(false);
  }
  expect(template("booking-welcome").body).not.toMatch(/Closer to the date/);
});

test("the calls, the review and the gallery are links where an email offers them", () => {
  for (const id of ["discovery-recap", "proposal-follow-up", "re-engagement"]) {
    expect(template(id).body, id).toContain("{{discoveryCallUrl}}");
  }
  for (const id of ["planning-kickoff", "questionnaire-reminder", "timeline-details"]) {
    expect(template(id).body, id).toContain("{{planningCallUrl}}");
  }
  expect(template("gallery-delivery").body).toContain("{{galleryReviewUrl}}");
  expect(template("film-delivery").body).toContain("{{filmReviewUrl}}");
  // A new session starts at the inquiry form: the Book page takes calls only.
  expect(template("anniversary").body).toContain("{{inquireUrl}}");
  expect(EMAIL_TEMPLATES.filter((t) => /bookingUrl|\/book\b/.test(t.body)).map((t) => t.id)).toEqual([]);
  // Sent for every service: no congratulations.
  expect(template("inquiry-reply").body).not.toMatch(/congratulations/i);
  expect(template("booked-elsewhere").body).not.toMatch(/congratulations/i);
});

test("anything in brackets is named before an email can go", () => {
  expect(unfilledParts("Hi [firstName], your [2 or 3 of their priorities]. See [here](https://x.com).")).toEqual([
    "[firstName]",
    "[2 or 3 of their priorities]",
    "[here]",
  ]);
  expect(unfilledParts("Same [venue] twice: [venue].")).toEqual(["[venue]"]);
  expect(unfilledParts("Nothing to fill in.")).toEqual([]);
  // A bracket split across lines isn't a placeholder.
  expect(unfilledParts("[not\nthis]")).toEqual([]);
  // A token a model or a paste left behind, spaces inside or not.
  expect(unfilledParts("Here's {{proposalUrl}}.")).toEqual(["{{proposalUrl}}"]);
  expect(unfilledParts("Hi {{ firstName }}, see you soon.")).toEqual(["{{ firstName }}"]);
});

// ── Named links ──
//
// Compose fills a template with each link token as a marker ("[[proposal]]")
// and every other value kept from forming one (linkTokens), then builds the
// HTML with each marker a link that reads its words from LINK_WORDS
// (richFromText). The send route, and Compose before it, read the brackets
// left in the text derived from that HTML.

// A link token's address in these fills: one of its own for each.
const linkAddress = (token: string) => `https://links.example.com/${token}`;

// What the kickoff and the reminder say before the questionnaire's link.
const leadOf = (keyed: boolean) => (keyed ? "It's already filled in with what I have:" : "Here it is:");

// The questionnaire line, as emailTokens (src/lib/email/email-tokens.ts)
// writes it with the questionnaire's marker, to the couple alone and with
// anyone in Cc. form-links.spec.ts reads the same sentence off the panel.
const KEYED_NUDGE =
  "When you have a few minutes, there's one thing that helps me prepare, and it's already filled in with what I have: [[questionnaire]]";
const UNKEYED_NUDGE = "When you have a few minutes, there's one thing that helps me prepare: [[questionnaire]]";

// Every token a template may hold: each link its own address, every other
// value plain words.
function allTokens(keyed = true): Record<string, string | undefined> {
  const links = Object.fromEntries(Object.keys(LINK_TOKENS).map((token) => [token, linkAddress(token)]));
  return {
    ...links,
    firstName: "Avery",
    clientName: "Avery Lane",
    projectName: "Avery and Sam",
    serviceNoun: "wedding",
    eventDate: "June 12, 2027",
    venue: "Stone Barn",
    invoiceDueDate: "June 1, 2027",
    packageName: "Silver",
    packagePrice: "$2,800",
    packageInclusions: "- Eight hours\n- A second shooter",
    addOns: "- Second photographer, $400",
    retainerPercent: "30",
    retainer: "30% retainer",
    paymentName: "second payment of $980",
    paymentFor: "Lane wedding",
    paymentSchedule: "- Second payment: $980, due June 1, 2027",
    bookedSessions: "- Engagement on 4/10/2027\n- Wedding on 6/12/2027",
    dateLine: dateLine({ check: FREE }, "2026-12-20"),
    holdLine: holdLine({ check: FREE, holdUntil: "2026-12-20", booked: false, today: TODAY }),
    paymentMethod: "Zelle",
    paymentInstructions: "Pay by Zelle.",
    highlightFilmUrl: linkAddress("highlightFilmUrl"),
    filmUrl: linkAddress("filmUrl"),
    filmNext: FILM_NEXT,
    deliverables: "photos",
    making: "photographing",
    makingProject: "photographing",
    questionnaireNudge: keyed ? KEYED_NUDGE : UNKEYED_NUDGE,
    questionnaireLead: leadOf(keyed),
    questionnaireAsk: `${leadOf(keyed)} [[questionnaire]]`,
    whatToWear: "What to wear: Skip busy patterns. Wear what you can move in.",
  };
}

// A template's body or subject filled as Compose fills it (fillFor in
// src/components/admin/ComposeEmail.tsx): the body as HTML with named links,
// the subject with each marker as its words.
type PlanningCall = "timeline" | "planning";
const filledBody = (text: string, tokens = allTokens(), planningCall: PlanningCall = "timeline") =>
  richFromText(fillTemplate(text, linkTokens(tokens)), linkRegistry(tokens, { planningCall }));
const filledSubject = (text: string, tokens = allTokens()) =>
  subjectFromText(fillTemplate(text, linkTokens(tokens)), linkRegistry(tokens));

type FoundLink = { words: string; href: string };
function linksIn(nodes: readonly RichNode[]): FoundLink[] {
  return nodes.flatMap((node) =>
    node.type === "a"
      ? [{ words: wordsOf(node.children), href: node.href }]
      : "children" in node
        ? linksIn(node.children as readonly RichNode[])
        : [],
  );
}

test("a template's link tokens fill as markers, one key each, and a token with no address as its name in brackets", () => {
  const markers = linkTokens(allTokens());
  expect(fillTemplate("Here's everything in full:\n{{proposalUrl}}", markers)).toBe(
    "Here's everything in full:\n[[proposal]]",
  );
  // Every link token the templates hold becomes its own marker.
  const used = new Set<string>();
  for (const t of EMAIL_TEMPLATES) {
    for (const [, name] of t.body.matchAll(/\{\{(\w+)\}\}/g)) {
      if (!Object.hasOwn(LINK_TOKENS, name)) continue;
      used.add(name);
      expect(fillTemplate(`{{${name}}}`, markers), `${t.id}: {{${name}}}`).toBe(
        `[[${LINK_TOKENS[name as keyof typeof LINK_TOKENS]}]]`,
      );
    }
  }
  expect(used.size).toBeGreaterThanOrEqual(10);
  // The questionnaire line keeps its marker, alone on its line as before.
  expect(fillTemplate("Thanks.\n\n{{questionnaireNudge}}\n\nJulian", markers)).toBe(
    `Thanks.\n\n${KEYED_NUDGE}\n\nJulian`,
  );
  // No address, or one the link rule refuses: the token shows to fill in.
  for (const proposalUrl of [undefined, "", "javascript:alert(1)", "/files/p/proposal.pdf"]) {
    expect(fillTemplate("Your proposal: {{proposalUrl}}", linkTokens({ proposalUrl }))).toBe(
      "Your proposal: [proposalUrl]",
    );
  }
});

test("a template with link tokens fills as link nodes with the map's words and the token's address, an own-line link's words starting with a capital", () => {
  const links = (id: string, planningCall: PlanningCall = "timeline") =>
    linksIn(parseRich(filledBody(template(id).body, allTokens(), planningCall)));
  expect(links("discovery-recap")).toEqual([
    { words: "Your proposal", href: linkAddress("proposalUrl") },
    { words: "A gallery of my work", href: linkAddress("sampleGalleryUrl") },
    { words: "A quick call", href: linkAddress("discoveryCallUrl") },
    // After the line's own words: no capital.
    { words: "the planning questionnaire", href: linkAddress("questionnaireUrl") },
  ]);
  // "Sign here: " and "retainer: " come before theirs on the line.
  expect(links("contract-deposit")).toEqual([
    { words: "the agreement", href: linkAddress("contractUrl") },
    { words: "your invoice", href: linkAddress("invoiceUrl") },
    { words: "Your client portal", href: linkAddress("portalUrl") },
    { words: "the planning questionnaire", href: linkAddress("questionnaireUrl") },
  ]);
  // The call that plans the day reads as the service's.
  expect(links("planning-kickoff", "timeline")).toContainEqual({
    words: "The timeline call",
    href: linkAddress("planningCallUrl"),
  });
  expect(links("planning-kickoff", "planning")).toContainEqual({
    words: "The planning call",
    href: linkAddress("planningCallUrl"),
  });
  // In the text the server derives: "words: address" alone on a line,
  // "words (address)" beside other words.
  const text = textOf(parseRich(filledBody(template("discovery-recap").body)));
  expect(text).toContain(`Here's everything in full:\nYour proposal: ${linkAddress("proposalUrl")}\n`);
  expect(text).toContain(`what I have: the planning questionnaire (${linkAddress("questionnaireUrl")})`);
  expect(textOf(parseRich(filledBody(template("contract-deposit").body)))).toContain(
    `Sign here: the agreement (${linkAddress("contractUrl")})\nPay the 30% retainer: your invoice (${linkAddress("invoiceUrl")})\nPay by Zelle.`,
  );
  // A subject reads a marker as its words, never a link or an address.
  expect(filledSubject("{{proposalUrl}} for {{projectName}}")).toBe("Your proposal for Avery and Sam");
});

// The repeat test: a link's words appear nowhere else in its paragraph, so a
// lead-in never says what its link already reads ("Here's the full
// proposal:" then "Your proposal"). Only exact repeats are caught, so the
// templates' wording rules out the near ones.
test("every template and the questionnaire line, filled with LINK_WORDS, shows no link's words twice in one paragraph", () => {
  const bodies: [string, string][] = [
    ...EMAIL_TEMPLATES.map((t): [string, string] => [t.id, t.body]),
    ["the questionnaire line", "{{questionnaireNudge}}"],
  ];
  let checked = 0;
  for (const keyed of [true, false]) {
    for (const planningCall of ["timeline", "planning"] as const) {
      for (const [id, body] of bodies) {
        for (const block of parseRich(filledBody(body, allTokens(keyed), planningCall))) {
          const words = wordsOf([block]);
          for (const link of linksIn([block])) {
            const times = words.toLowerCase().split(link.words.toLowerCase()).length - 1;
            expect(times, `${id}: "${link.words}" in "${words}"`).toBe(1);
            checked++;
          }
        }
      }
    }
  }
  // Every template's links were read, not none.
  expect(checked).toBeGreaterThan(100);
});

// Where a link sits: each keeps its place, alone on its line after a lead-in
// ending in a colon (the habit taken from Julian's own mail), or after its
// lead on the same line ("Sign here: ", the questionnaire's lead). The
// lead-ins that named what the link now reads were reworded, so they don't
// say it twice even in other words ("Here's the full proposal:" then "Your
// proposal").
test("each link stays on its own line after a lead-in ending in a colon, and the reworded lead-ins never name what their link reads", () => {
  for (const t of EMAIL_TEMPLATES) {
    const lines = t.body.split("\n");
    lines.forEach((line, i) => {
      for (const [, name] of line.matchAll(/\{\{(\w+)\}\}/g)) {
        if (!Object.hasOwn(LINK_TOKENS, name)) continue;
        if (line === `{{${name}}}`) {
          expect(lines[i - 1], `${t.id}: the lead-in before {{${name}}}`).toMatch(/:$/);
        } else {
          expect(line, `${t.id}: {{${name}}} after its lead`).toMatch(
            new RegExp(`^(?:.+:|\\{\\{questionnaireLead\\}\\}) \\{\\{${name}\\}\\}$`),
          );
        }
      }
    });
  }

  // The reworded lines, each where it was, before its link.
  const reworded: [string, string][] = [
    ["discovery-recap", "\nHere's everything in full:\n{{proposalUrl}}\n"],
    ["discovery-recap", "\nAnd to see how I'd tell your story, have a look here:\n{{sampleGalleryUrl}}\n"],
    ["discovery-recap", " I'm always happy to talk again too:\n{{discoveryCallUrl}}\n"],
    ["proposal", "\nAs promised, here are the details for {{projectName}} on {{eventDate}}.\n"],
    ["proposal", "\nHere's everything in full:\n{{proposalUrl}}\n"],
    ["proposal-follow-up", "\nHere it is again:\n{{proposalUrl}}\n"],
    ["proposal", "\nTo help you picture the day, have a look here too:\n{{sampleGalleryUrl}}\n"],
    ["proposal", " reply here or grab a time to talk:\n{{discoveryCallUrl}}\n"],
    ["proposal-follow-up", " I'd be happy to find a time:\n{{discoveryCallUrl}}\n"],
    ["contract-deposit", "\nSign here: {{contractUrl}}\n"],
    ["contract-deposit", " You'll find everything in one place as we go:\n{{portalUrl}}\n"],
    [
      "booking-welcome",
      "\nI keep everything in one place for you: your status, dates, links and files, and a way to write to me. Here it is:\n{{portalUrl}}\n",
    ],
    ["planning-kickoff", "\nWhen you have a few minutes, could you fill out a form for me? It covers "],
    ["planning-kickoff", "\nYou can grab a time to plan the day together here:\n{{planningCallUrl}}\n"],
    ["planning-kickoff", "\nAnd for everything else:\n{{portalUrl}}\n"],
    [
      "questionnaire-reminder",
      "\nWhen you have a few minutes, finishing the form helps me arrive prepared for your {{serviceNoun}}.\n",
    ],
    ["questionnaire-reminder", "\nOnce it's in, we can plan the day together:\n{{planningCallUrl}}\n"],
    ["timeline-details", "\nHere's the plan for {{eventDate}}, based on everything we've talked through:\n{{timelineUrl}}\n"],
    ["timeline-details", " you can book a time here:\n{{planningCallUrl}}\n"],
    ["post-shoot-thank-you", " everything will arrive here:\n{{portalUrl}}\n"],
    ["sneak-peek", "\nHere's a first look at your {{serviceNoun}} while I finish editing the rest:\n{{highlightsUrl}}\n"],
    ["gallery-delivery", "\n\nIf you'd like prints or an album, just reply and I'd be happy to help.\n\n"],
    [
      "gallery-delivery",
      "\n\nAnd if you have a minute to spare, a few words from you really make a difference to a small business like mine:\n{{galleryReviewUrl}}\n\n",
    ],
    ["highlight-film", "\nFind a comfy spot, turn the sound up, and watch it here:\n{{highlightFilmUrl}}\n"],
    ["film-delivery", " Whenever you have some time to sit down together, you can watch it here:\n{{filmUrl}}\n"],
    [
      "film-delivery",
      "\n\nAnd if you have a minute to spare, a few words from you really make a difference to a small business like mine:\n{{filmReviewUrl}}\n\n",
    ],
    ["prints-albums", "\nYou can order fine-art prints right here:\n{{galleryUrl}}\n"],
    ["review-request", " would you mind writing a few words about working together? "],
    ["re-engagement", "\nIf now's a good time, reply here or grab a time:\n{{discoveryCallUrl}}\n"],
  ];
  for (const [id, line] of reworded) expect(template(id).body, id).toContain(line);

  // None of the lead-ins they replaced is left anywhere.
  const replaced = [
    "Here's the full proposal:",
    "And here's a gallery of my work",
    "another quick call too:",
    "here's my proposal for",
    "Here's a gallery of my work too",
    "grab a time for a quick call:",
    "hop on a call:",
    "Sign the agreement:",
    "in your client portal as we go:",
    "Your client portal keeps everything",
    "fill out the planning questionnaire?",
    "plan the day on a call:",
    "And your portal is here too:",
    "finishing the planning questionnaire",
    "Here's the photography timeline for",
    "book a call here:",
    "arrive in your portal:",
    "Here are a few favorites",
    "a minute to leave a review",
    "right from your gallery:",
    "leaving a short review?",
    "reply here or book a call:",
    "leave the photos to me",
    "photos are in editing now",
    "The full gallery is on its way",
    "enjoyed photographing",
    "Once it's in, you can grab a time",
  ];
  for (const t of EMAIL_TEMPLATES) {
    for (const old of replaced) expect(t.body, `${t.id} still says "${old}"`).not.toContain(old);
  }
});

test("the recap and the quote say the same of the date, and the follow-up says what's true of its hold in a paragraph that goes when there's nothing to say", () => {
  const OPEN = "Your date is open, and I'm holding it for you until December 20, 2026, so no pressure while you decide.";
  const TAKEN = "[This date is taken. Say what you can offer.]";
  const text = (id: string, over: Record<string, string | undefined>) =>
    textOf(parseRich(filledBody(template(id).body, { ...allTokens(), ...over })));
  for (const id of ["discovery-recap", "proposal"]) {
    expect(text(id, {}), id).toContain(`a signed agreement and a 30% retainer. ${OPEN}\n\n`);
    // Brackets of the site's own stop the send, as a token's name does.
    const taken = text(id, { dateLine: dateLine({ check: BLOCKED }) });
    expect(taken, id).toContain(`30% retainer. ${TAKEN}\n\n`);
    expect(unfilledParts(taken), id).toContain(TAKEN);
    expect(unfilledParts(text(id, { dateLine: dateLine({ check: FREE }) })), id).toContain("[holdUntil]");
  }
  const CALL = "If it would help to talk through collections, coverage or the timeline, I'd be happy to find a time:\n";
  const held = "I know choosing a photographer takes time, so your date is held for you until December 20, 2026.";
  expect(text("proposal-follow-up", {})).toContain(`\n\n${held}\n\n${CALL}`);
  // Never held, or booked: the call stays, with nothing left to fill for it.
  const without = text("proposal-follow-up", { holdLine: undefined });
  expect(without).toContain(`\n\n${CALL}`);
  expect(without).not.toMatch(/held for you|holdLine|\n\n\n/);
});

test("the kickoff asks for the questionnaire with its link, and leaves the whole paragraph out once there's none to ask for", () => {
  const ASKS = "could you fill out a form for me?";
  const CALL = "\n\nYou can grab a time to plan the day together here:\n";
  for (const keyed of [true, false]) {
    const nodes = parseRich(filledBody(template("planning-kickoff").body, allTokens(keyed)));
    const text = textOf(nodes);
    expect(text).toContain(ASKS);
    expect(text).toContain(`any details you want me to catch.\n${leadOf(keyed)} `);
    expect(text).toContain(CALL);
    expect(unfilledParts(text)).toEqual([]);
    expect(linksIn(nodes)).toContainEqual({ words: "the planning questionnaire", href: linkAddress("questionnaireUrl") });
  }
  const nodes = parseRich(filledBody(template("planning-kickoff").body, { ...allTokens(), questionnaireAsk: undefined }));
  const text = textOf(nodes);
  expect(text).not.toContain(ASKS);
  expect(text).not.toContain("any details you want me to catch");
  expect(text).toContain(`so it's time to plan.${CALL}`);
  expect(unfilledParts(text)).toEqual([]);
  expect(linksIn(nodes).map((l) => l.href)).not.toContain(linkAddress("questionnaireUrl"));
});

test("the questionnaire line reads as a sentence, with the planning questionnaire linked, and follows the writing rules", () => {
  for (const keyed of [true, false]) {
    const [line, ...rest] = parseRich(filledBody("{{questionnaireNudge}}", allTokens(keyed)));
    expect(rest).toEqual([]);
    expect(linksIn([line])).toEqual([{ words: "the planning questionnaire", href: linkAddress("questionnaireUrl") }]);
    expect(textOf([line])).toBe(
      `${(keyed ? KEYED_NUDGE : UNKEYED_NUDGE).replace("[[questionnaire]]", "the planning questionnaire")} (${linkAddress("questionnaireUrl")})`,
    );
    const words = wordsOf([line]);
    expect(words).not.toMatch(/[;!—]/);
    for (const { phrase, rx } of BANNED) expect(rx.test(words), `uses "${phrase}"`).toBe(false);
  }
});

test("a venue or project name holding [[contract]] fills as the text [contract], never a link", () => {
  const tokens = {
    ...allTokens(),
    venue: "The [[contract]] Barn",
    projectName: "[[ portal ]] party",
    firstName: "[[[proposal]]]",
  };
  for (const id of ["discovery-recap", "proposal"]) {
    const nodes = parseRich(filledBody(template(id).body, tokens));
    const hrefs = linksIn(nodes).map((l) => l.href);
    expect(hrefs, id).not.toContain(linkAddress("contractUrl"));
    expect(hrefs, id).not.toContain(linkAddress("portalUrl"));
    // The proposal's own token still links once, from the template.
    expect(hrefs.filter((h) => h === linkAddress("proposalUrl")), id).toHaveLength(1);
    const text = textOf(nodes);
    expect(text, id).toMatch(/^Hi \[proposal\],\n/);
    expect(text, id).not.toContain("[[");
    // So the send is blocked until it's put right.
    expect(unfilledParts(text), id).toContain("[proposal]");
  }
  expect(textOf(parseRich(filledBody(template("discovery-recap").body, tokens)))).toContain("at The [contract] Barn.");
  expect(textOf(parseRich(filledBody(template("proposal").body, tokens)))).toContain("the details for [ portal ] party on");
  expect(filledSubject(template("proposal").subject, tokens)).toBe("Your quote for [ portal ] party");
});

test("brackets in the text the server derives are named, a link's words in brackets and an address with brackets included", () => {
  const text = (html: string) => textOf(parseRich(html));
  // A link whose words are a prompt, alone on its line and in a sentence.
  expect(unfilledParts(text('<p>Here it is:<br><a href="https://x.example.com/g">[link]</a></p>'))).toEqual(["[link]"]);
  expect(unfilledParts(text('<p>See <a href="https://x.example.com/g">[the gallery]</a> today.</p>'))).toEqual([
    "[the gallery]",
  ]);
  // An address holding brackets, linked or written out.
  expect(unfilledParts(text('<p>See <a href="https://x.example.com/?q=[name]">the gallery</a>.</p>'))).toEqual([
    "[name]",
  ]);
  expect(unfilledParts(text("<p>See https://x.example.com/[id] today.</p>"))).toEqual(["[id]"]);
  // A token left as written, in a paragraph or a link's words.
  expect(unfilledParts(text("<p>Here's {{proposalUrl}}.</p>"))).toEqual(["{{proposalUrl}}"]);
  expect(unfilledParts(text('<p>Here is <a href="https://x.example.com/p">{{proposalUrl}}</a>.</p>'))).toEqual([
    "{{proposalUrl}}",
  ]);
  // A filled template's links never read as brackets: only its own prompts
  // are left, for every template.
  for (const t of EMAIL_TEMPLATES) {
    const prompts = unfilledParts(t.body.replace(/\{\{\w+\}\}/g, ""));
    expect(unfilledParts(text(filledBody(t.body))), t.id).toEqual(prompts);
  }
});

test("the questionnaire is asked for before the shoot, while it isn't back", () => {
  const today = TODAY;
  const ask = (p: Parameters<typeof questionnaireOutstanding>[0], hasQuestionnaire = true) =>
    questionnaireOutstanding(p, { today, hasQuestionnaire });
  expect(ask({ status: "new-inquiry" })).toBe(true);
  expect(ask({ status: "booked", eventDate: "2027-06-05" })).toBe(true);
  // A date written as text with no single day still asks.
  expect(ask({ status: "planning", eventDate: "Fall 2027" })).toBe(true);
  expect(ask({ status: "planning", questionnaireSnapshot: '{"a":1}' })).toBe(false);
  expect(ask({ status: "planning" }, false)).toBe(false);
  expect(ask({ status: "lost" })).toBe(false);
  expect(ask({ status: "archived" })).toBe(false);
  expect(ask({ status: "editing" })).toBe(false);
  // The shoot day passed, whatever the status says.
  expect(ask({ status: "scheduled", eventDate: "2026-11-20" })).toBe(false);
  expect(ask({ status: "scheduled", eventDate: TODAY })).toBe(true);
  expect(preparingForShoot({ status: "planning", reserving: false, shot: true }, today)).toBe(false);
});

test("a proposal links Studio's sample gallery, else the service's portfolio page when it shows work", () => {
  // Only whether a page has images or videos matters here.
  const withImages = { slug: "weddings" as const, images: [{ src: "/a.jpg", alt: "" }] as never[] };
  expect(sampleGalleryFor({ slug: "weddings", sampleGalleryUrl: " https://pic.example.com/w " }, [withImages])).toBe(
    "https://pic.example.com/w",
  );
  expect(sampleGalleryFor({ slug: "weddings" }, [withImages])).toBe(`${SITE_URL}/portfolio/weddings`);
  // A page of placeholders, a hidden portfolio, another service's: none.
  expect(sampleGalleryFor({ slug: "weddings" }, [{ slug: "weddings", images: [] }])).toBeUndefined();
  expect(sampleGalleryFor({ slug: "weddings" }, [{ ...withImages, hidden: true }])).toBeUndefined();
  expect(sampleGalleryFor({ slug: "newborn" }, [withImages])).toBeUndefined();
  // A portfolio that names its service, and a film archive.
  const film = { source: { kind: "youtube", videoId: "dQw4w9WgXcQ" } };
  expect(
    sampleGalleryFor({ slug: "wedding-films" }, [{ slug: "films", serviceSlug: "wedding-films", images: [], videos: [film] } as never]),
  ).toBe(`${SITE_URL}/portfolio/films`);
  expect(sampleGalleryFor(undefined, [withImages])).toBeUndefined();
});

// ── A booking's sessions ──
//
// The short welcome to a session added after the booking welcome went out
// (next-session, for a booking's sessions alone), and the gallery email's
// review ask, which goes only where the review is asked: on a one-off, and on
// a booking's review session (the asks go once per booking).

test("next-session: the approved words, for a booking's sessions alone, moving only a session at Booked that the booking's own paper covers, and following every rule the other templates do", () => {
  const t = template("next-session");
  expect(t).toMatchObject({ name: "Your next session", stage: "contract-signed", bookingOnly: true });
  for (const effect of ["advancesTo", "closesAs", "followUp", "holdsDate", "settlesFollowUp"] as const) {
    expect(t[effect], effect).toBeUndefined();
  }
  expect(EMAIL_TEMPLATES.filter((x) => x.bookingOnly).map((x) => x.id)).toEqual(["next-session"]);
  expect(t.subject).toBe("Your {{serviceNoun}} is on the calendar");
  expect(t.body).toBe(
    [
      "Hi {{firstName}},",
      "Your {{serviceNoun}} on {{eventDate}} is locked in on my calendar, as part of your booking with me. I'm really looking forward to it!",
      "{{questionnaireNudge}}",
      "Everything for your booking is in one place, this session included:\n{{portalUrl}}",
      "Feel free to reply anytime with questions.",
      "Thanks,\nJulian",
    ].join("\n\n"),
  );

  // It moves nothing on its own, wherever the session stands: not at Booked
  // either, on a one-off's reading or while the booking doesn't cover it.
  const waiting = { followUpAt: "2026-12-01", followUpNote: "Check the agreement and retainer came in" };
  for (const status of ["booked", "contract-signed", "planning", "scheduled"]) {
    expect(plan("next-session", { status, ...waiting }), status).toEqual({});
    const uncovered = { today: TODAY, booking: { others: [], covered: false } };
    expect(planSendEffects(t, { status, ...waiting }, uncovered), status).toEqual({});
  }
  expect(planEffectsLine(plan("next-session", { status: "contract-signed" }))).toBe("");
  // Covered, a session at Booked moves to Contract signed, and a follow-up
  // the booking welcome would settle goes with it, never one set by hand. A
  // session anywhere else stays, follow-up and all.
  const covered = { today: TODAY, booking: { others: [], covered: true } };
  expect(planSendEffects(t, { status: "booked", ...waiting }, covered)).toEqual({
    advanceTo: "contract-signed",
    clearFollowUp: true,
  });
  expect(planSendEffects(t, { status: "booked", ...waiting, followUpNote: "Ask about the album" }, covered)).toEqual({
    advanceTo: "contract-signed",
  });
  for (const status of [undefined, "in-conversation", "proposal-sent", "contract-signed", "planning", "delivered", "lost"]) {
    expect(planSendEffects(t, { status, ...waiting }, covered), status).toEqual({});
  }
  expect(planEffectsLine(planSendEffects(t, { status: "booked" }, covered))).toBe(
    "Sending this moves the project to Contract signed.",
  );
  expect(templateEffectsLine(t)).toBe(
    "Once the booking is confirmed and its retainer is paid, sending this moves a session still at Booked to Contract signed. Otherwise it leaves the project as it is.",
  );

  // Before the shoot, so it asks for the questionnaire, on a line of its own.
  expect(t.body.split("\n").filter((line) => line.includes("{{questionnaireNudge}}"))).toEqual(["{{questionnaireNudge}}"]);
  expect(t.body).not.toContain("{{questionnaireUrl}}");

  // Filled as Compose fills it: the questionnaire and the portal linked, each
  // link's words once in its paragraph, nothing left in brackets, and none of
  // the marks the writing rules ban.
  for (const keyed of [true, false]) {
    const nodes = parseRich(filledBody(t.body, allTokens(keyed)));
    expect(linksIn(nodes)).toEqual([
      { words: "the planning questionnaire", href: linkAddress("questionnaireUrl") },
      { words: "Your client portal", href: linkAddress("portalUrl") },
    ]);
    for (const block of nodes) {
      const words = wordsOf([block]).toLowerCase();
      for (const link of linksIn([block])) expect(words.split(link.words.toLowerCase()).length - 1, link.words).toBe(1);
    }
    const text = textOf(nodes);
    expect(text).toMatch(/^Hi Avery,\n\nYour wedding on June 12, 2027 is locked in on my calendar, as part of your booking with me\. I'm really looking forward to it!\n\n/);
    expect(text).toContain(
      `\n\nEverything for your booking is in one place, this session included:\nYour client portal: ${linkAddress("portalUrl")}\n\n`,
    );
    expect(unfilledParts(text)).toEqual([]);
    expect(text).not.toMatch(/[;—]/);
  }
  expect(filledSubject(t.subject)).toBe("Your wedding is on the calendar");

  // With the questionnaire back, its line goes alone.
  const back = textOf(parseRich(filledBody(t.body, { ...allTokens(), questionnaireNudge: undefined })));
  expect(back).toContain("I'm really looking forward to it!\n\nEverything for your booking is in one place");
  // An undated session leaves the date to fill in, which holds the send.
  const undated = textOf(parseRich(filledBody(t.body, { ...allTokens(), eventDate: undefined })));
  expect(unfilledParts(undated)).toEqual(["[eventDate]"]);
});

const PRINTS = "If you'd like prints or an album, just reply and I'd be happy to help.";
const ASK = "And if you have a minute to spare, a few words from you really make a difference to a small business like mine:";

test("the gallery email's review ask is a paragraph of its own, filled with \"a short review\" linked where it's asked and left out whole elsewhere", () => {
  const body = template("gallery-delivery").body;
  // emailTokens fills the ask with the review address, the same one the
  // review request carries, where the review is asked.
  const asking = { ...allTokens(), galleryReviewUrl: linkAddress("reviewUrl") };
  const asked = parseRich(filledBody(body, asking));
  expect(linksIn(asked)).toContainEqual({ words: "A short review", href: linkAddress("reviewUrl") });
  const text = textOf(asked);
  expect(text).toContain(`${PRINTS}\n\n${ASK}\nA short review: ${linkAddress("reviewUrl")}\n\nHope you love them!\n\nThanks,\nJulian`);

  // Where it isn't asked: the paragraph goes whole, with no blank line left
  // behind, and the prints line before it stays.
  const notAsked = parseRich(filledBody(body, { ...allTokens(), galleryReviewUrl: undefined }));
  const rest = textOf(notAsked);
  expect(rest).not.toContain("a few words from you");
  expect(rest).toContain(`${PRINTS}\n\nHope you love them!\n\nThanks,\nJulian`);
  expect(linksIn(notAsked).map((l) => l.words)).not.toContain("A short review");
  // Nothing new to fill in either way: only the template's own prompt.
  expect(unfilledParts(rest)).toEqual(unfilledParts(text));
  // The review request itself still asks on every project.
  expect(template("review-request").body).toContain("{{reviewUrl}}");
});

test("an empty questionnaire or how-to-pay line still goes alone, as before, the invoice link above it kept", () => {
  const body = template("contract-deposit").body;
  const plain = {
    firstName: "Avery",
    contractUrl: "https://c.example",
    retainer: "30% retainer",
    invoiceUrl: "https://i.example",
    portalUrl: "https://p.example",
  };
  const opening =
    "Hi Avery,\n\nThat's so great to hear, I'm really excited to work with you!! Two quick things to lock in your date:\n\n" +
    "Sign here: https://c.example\nPay the 30% retainer: https://i.example\n";
  const portal =
    "\nGive the agreement a read before you sign, and if anything isn't clear, just ask.\n" +
    "\nOnce both are in, the date is yours and we can start planning. You'll find everything in one place as we go:\nhttps://p.example\n";
  const closing = "\nIf anything comes up, just let me know!\n\nThanks,\nJulian";
  expect(fillTemplate(body, plain)).toBe(`${opening}${portal}${closing}`);
  expect(fillTemplate(body, { ...plain, paymentInstructions: "Pay by Zelle.", questionnaireNudge: "Fill it in: https://q.example" })).toBe(
    `${opening}Pay by Zelle.\n${portal}\nFill it in: https://q.example\n${closing}`,
  );
});

// ── A booking's own contract and payments ──
//
// What an email on a booking's session says of the booking's contract,
// package and payments (src/lib/email/money-tokens.ts), a one-off's emails
// word for word as they were, and what the booking welcome does to the
// booking's other sessions.

const ORIGIN = "https://studio.example.com";
const ADDED = "2026-11-10T18:00:00Z";
const EMAILED = { "contract-deposit": "2026-11-12" };
const WELCOMED = { ...EMAILED, "booking-welcome": "2026-11-20" };
const STORED = "https://abc123.private.blob.vercel-storage.com/client-uploads/contract.pdf";
const SQUARE = "https://square.example.com";

const pkg = (name: string, price: string, inclusions: string[], priceNote?: string) => ({ name, price, inclusions, priceNote });
const CATALOG: Parameters<typeof moneyTokens>[3]["services"] = [
  { slug: "weddings", packages: [pkg("Silver", "$3,200", ["Eight hours", "A second shooter"]), pkg("Premium", "$5,000", ["Ten hours"])] },
  { slug: "engagements-couples", packages: [pkg("Classic", "$450", ["One hour"])] },
  { slug: "maternity", packages: [pkg("Premium", "$600", ["Two looks"], "Per person · minimum 5 people")] },
];

const COUPLE = { clientName: "Avery Lane", email: "avery@example.com", partnerEmail: "sam@example.com" };
type MoneySession = Parameters<typeof emailMoney>[0];
const member = (id: string, over: Partial<MoneySession> = {}): MoneySession => ({
  id,
  ...COUPLE,
  createdAt: "2026-06-01T16:00:00Z",
  ...over,
});
const wedding = (over: Partial<MoneySession> = {}) => member("wedding", { serviceType: "weddings", eventDate: "2027-10-09", ...over });
const engagement = (over: Partial<MoneySession> = {}) =>
  member("engagement", { serviceType: "engagements-couples", eventDate: "2027-04-10", ...over });
const WEDDING_ON = "Wedding on 10/9/2027";
const ENGAGEMENT_ON = "Engagement on 4/10/2027";

const payment = (id: string, over: Partial<BookingPayment> = {}): BookingPayment => ({
  id,
  kind: "payment",
  label: "Second payment",
  amountCents: 98_000,
  dueAt: "2027-06-01",
  url: `${SQUARE}/${id}`,
  addedAt: ADDED,
  ...over,
});
const retainer = (over: Partial<BookingPayment> = {}) =>
  payment("retainer", { kind: "retainer", label: "Retainer", amountCents: 84_000, dueAt: "2026-12-10", ...over });
const paidRetainer = retainer({ paidAt: "2026-11-15" });
// A contract, a retainer and one more payment, for the package they agreed.
const booked = (over: Partial<BookingMoney> = {}): BookingMoney => ({
  contractUrl: `${SQUARE}/contract`,
  contractAddedAt: ADDED,
  payments: [retainer(), payment("second")],
  packageName: "Silver",
  totalCents: 280_000,
  ...over,
});

function moneyView(
  sessions: MoneySession[],
  money: BookingMoney | undefined,
  sent: Record<string, Record<string, string>> = {},
): BookingView<MoneySession> {
  const ordered = sessionOrder(sessions);
  return {
    booking: { id: "booking", label: "Lane wedding", notes: "", createdAt: "2026-06-01T16:00:00Z", ...(money ? { money } : {}) },
    sessions: ordered,
    sent: new Map(ordered.map((s) => [s.id, new Map(Object.entries(sent[s.id] ?? {}))])),
  };
}

// The money tokens of an email from one session of a view, or from a one-off.
function tokensOf(session: MoneySession, view: BookingView | null, { pay, percent = 30 }: { pay?: string; percent?: number | null } = {}) {
  const money = emailMoney(session, view, { pay, today: TODAY });
  return moneyTokens(session, view, money, { origin: ORIGIN, services: CATALOG, retainerPercent: percent });
}
function tokensFrom(view: BookingView<MoneySession>, id: string, options: { pay?: string } = {}) {
  const session = view.sessions.find((s) => s.id === id);
  if (!session) throw new Error(`No session ${id} in the booking.`);
  return tokensOf(session, view, options);
}
// A template from one session as Compose fills it, as text.
const fillFrom = (templateId: string, view: BookingView<MoneySession>, id: string, options: { pay?: string } = {}) =>
  textOf(parseRich(filledBody(template(templateId).body, { ...allTokens(), ...tokensFrom(view, id, options) })));

// Where a template's words changed for a booking's money, and the words a
// project's own email had there.
const REWORDED: [id: string, now: string, was: string][] = [
  ["discovery-recap", "and a {{retainer}}.", "and a {{retainerPercent}}% retainer."],
  ["proposal", "and a {{retainer}}.", "and a {{retainerPercent}}% retainer."],
  ["contract-deposit", "Pay the {{retainer}}:", "Pay the {{retainerPercent}}% retainer:"],
  ["contract-deposit", "After the retainer, that leaves:\n{{paymentSchedule}}\n\n", ""],
  ["payment-reminder", "your {{paymentName}} for {{paymentFor}} is", "your [retainer / balance] for {{projectName}} is"],
  ["booking-welcome", "You're booked for:\n{{bookedSessions}}\n\n", ""],
  ["booking-welcome", "Still to pay:\n{{paymentSchedule}}\n\n", ""],
];
const REMINDER_SUBJECT = { now: "for {{paymentFor}}", was: "for {{projectName}}" };

// ── The films and the words for what a project hands over ──
//
// What a delivery's email does to a project that owes a gallery, a full film
// or both (src/lib/deliveries.ts), and what the emails say of its films
// (src/lib/email/delivery-tokens.ts).

const FILM_AT = "https://films.example.com";
const WETRANSFER = "https://we.tl/t-example123";
const REVIEW_AT = linkAddress("reviewUrl");
const LAST_DAY = "[last day of the WeTransfer link]";
const DOWNLOAD = "[WeTransfer link]";

type SentOn = Record<string, string>;
const sentOn = (sent: SentOn) => new Map(Object.entries(sent));
const on = (type: string, label = type, url = `${FILM_AT}/${type}`) => ({ id: `${type}-${label}`, type, label, url, uploadedBy: "julian" });
const film = (over: Partial<MoneySession> = {}) =>
  member("film", { serviceType: "wedding-films", package: "Story Film", eventDate: "2027-06-07", ...over });
const hybrid = (over: Partial<MoneySession> = {}) => film({ package: SOLO_HYBRID, ...over });

// The tokens emailTokens adds for what a project hands over: the films, the
// words, and the review's address in each delivery's email that asks.
function handedOver(project: MoneySession, sent: SentOn = {}, view: BookingView | null = null) {
  const went = sentOn(sent);
  return {
    ...deliveryTokens(project, projectLinks(project as unknown as Parameters<typeof projectLinks>[0], ORIGIN), went),
    galleryReviewUrl: deliveryAsksReview("gallery", project, went, view) ? REVIEW_AT : undefined,
    filmReviewUrl: deliveryAsksReview("film", project, went, view) ? REVIEW_AT : undefined,
  };
}
// A template on such a project as Compose fills it.
const filmFill = (id: string, project: MoneySession, sent: SentOn = {}) =>
  parseRich(filledBody(template(id).body, { ...allTokens(), ...handedOver(project, sent) }));

test("a delivery's email moves the project to Delivered once nothing it owes is missing, and to Editing at most until then", () => {
  const at = (id: string, project: Parameters<typeof planSendEffects>[1], emailed: DeliveryKind[] = []) =>
    planSendEffects(template(id), project, { today: TODAY, emailed }).advanceTo;
  const photo = { serviceType: "weddings", package: "Silver" };
  const films = { serviceType: "wedding-films", package: "Story Film" };
  const both = { serviceType: "wedding-films", package: SOLO_HYBRID };

  // One delivery owed: its email is enough, with no link on the project.
  expect(at("gallery-delivery", { status: "editing", ...photo })).toBe("delivered");
  expect(at("gallery-delivery", { status: "editing" })).toBe("delivered");
  expect(at("film-delivery", { status: "editing", ...films })).toBe("delivered");

  // Two owed: the first email leaves it in Editing, whichever goes first, and
  // the one being sent counts toward the second.
  for (const [first, firstKind, second, secondKind] of [
    ["gallery-delivery", "gallery", "film-delivery", "film"],
    ["film-delivery", "film", "gallery-delivery", "gallery"],
  ] as const) {
    expect(at(first, { status: "shot", ...both }), first).toBe("editing");
    expect(at(first, { status: "editing", ...both }), first).toBeUndefined();
    expect(at(first, { status: "editing", ...both, documents: [on(firstKind)] }), first).toBeUndefined();
    // The other one out by its link, or by its email alone.
    expect(at(first, { status: "editing", ...both, documents: [on(secondKind)] }), first).toBe("delivered");
    expect(at(second, { status: "editing", ...both }, [firstKind]), second).toBe("delivered");
  }
  // One a client uploaded under the name counts for nothing.
  expect(at("gallery-delivery", { status: "shot", ...both, documents: [{ type: "film", uploadedBy: "client" }] })).toBe("editing");
  // A gallery sent on a film project waits for its film, and a full film on a
  // photo project for its gallery.
  expect(at("gallery-delivery", { status: "shot", ...films })).toBe("editing");
  expect(at("film-delivery", { status: "shot", ...photo })).toBe("editing");

  // A highlight film is a first look: Editing at most, whatever is out.
  for (const project of [photo, films, both]) {
    expect(at("highlight-film", { status: "shot", ...project })).toBe("editing");
    expect(at("highlight-film", { status: "editing", ...project, documents: [on("highlight-film")] })).toBeUndefined();
  }
  // The emails before it couldn't be read: the status is left alone, whatever
  // the links say.
  for (const documents of [undefined, [on("gallery")], [on("film")]]) {
    for (const id of ["gallery-delivery", "film-delivery"]) {
      const project = { status: "shot", ...both, documents };
      expect(planSendEffects(template(id), project, { today: TODAY, emailed: "unread" }).advanceTo, id).toBeUndefined();
    }
  }
  // Never back, and a closed project stays closed.
  for (const id of ["highlight-film", "gallery-delivery", "film-delivery"]) {
    for (const status of ["delivered", "complete", "archived", "lost", "declined"]) {
      for (const project of [photo, films, both]) {
        expect(planSendEffects(template(id), { status, ...project }, { today: TODAY }), `${id} ${status}`).toEqual({});
      }
    }
  }
  // As Compose says it before the send.
  const says = (id: string, emailed: DeliveryKind[]) =>
    planEffectsLine(planSendEffects(template(id), { status: "shot", ...both }, { today: TODAY, emailed }));
  expect(says("gallery-delivery", [])).toBe("Sending this moves the project to Editing.");
  expect(says("gallery-delivery", ["film"])).toBe("Sending this moves the project to Delivered.");
});

test("a delivery's email noted as sent another way counts as out by the same rule, and so does one from Gmail that kept its subject", () => {
  const status = { status: "editing", serviceType: "wedding-films", package: SOLO_HYBRID };
  const after = (emailed: DeliveryKind[]) => planSendEffects(template("film-delivery"), status, { today: TODAY, emailed }).advanceTo;
  const noted = sentTemplates([], [{ note: notedAsSent(template("gallery-delivery").name), changedAt: ADDED }]);
  expect(emailedDeliveries(noted)).toEqual(["gallery"]);
  expect(after(emailedDeliveries(noted))).toBe("delivered");
  // One that never went out counts for nothing.
  const bounced = sentTemplates([{ direction: "out", template: "gallery-delivery", sentAt: ADDED, wentOut: false }]);
  expect(after(emailedDeliveries(bounced))).toBeUndefined();
  const gmail = (subject: string) => sentTemplates([{ direction: "out", subject, sentAt: ADDED, wentOut: true }]);
  expect([...gmail("Your full film is ready").keys()]).toEqual(["film-delivery"]);
  expect([...gmail("Your highlight film is ready").keys()]).toEqual(["highlight-film"]);
  // The sneak peek's subject, as it is and as it was.
  for (const subject of ["A first look at your wedding", "A first look at your wedding photos"]) {
    expect([...gmail(subject).keys()], subject).toEqual(["sneak-peek"]);
  }
});

test("the highlight film's email links the newest one, written out, and says the full film is coming only while it is", () => {
  const newest = `${FILM_AT}/second-cut`;
  const project = film({ status: "editing", documents: [on("highlight-film"), on("highlight-film", "Second cut", newest)] });
  const nodes = filmFill("highlight-film", project);
  expect(linksIn(nodes)).toEqual([{ words: newest, href: newest }]);
  const text = textOf(nodes);
  expect(text).toContain(`\n\nFind a comfy spot, turn the sound up, and watch it here:\n${newest}\n\nYou'll also want your own copy.`);
  expect(text).toContain(`${DOWNLOAD}\n\n${FILM_NEXT}\n\nLet me know what you think!\n\nThanks,\nJulian`);
  expect(filledSubject(template("highlight-film").subject)).toBe("Your highlight film is ready");

  // Left out, blank line and all, once the full film is out by its link or
  // its email, and on a project that owes none.
  const gone: [string, MoneySession, SentOn?][] = [
    ["its link on", film({ documents: [on("highlight-film"), on("film")] })],
    ["its email sent", film({ documents: [on("highlight-film")] }), { "film-delivery": "2027-07-01" }],
    ["a photo project", wedding({ documents: [on("highlight-film")] })],
  ];
  for (const [why, p, sent] of gone) {
    const without = textOf(filmFill("highlight-film", p, sent));
    expect(without, why).not.toContain("full film");
    expect(without, why).toContain(`${DOWNLOAD}\n\nLet me know what you think!`);
  }
  // A Solo Hybrid whose gallery is out still has its film to come.
  expect(textOf(filmFill("highlight-film", hybrid({ documents: [on("highlight-film"), on("gallery")] })))).toContain(FILM_NEXT);

  // With no highlight film on the project the address stays to fill in.
  expect(unfilledParts(textOf(filmFill("highlight-film", film())))).toContain("[highlightFilmUrl]");
});

test("the full film's email carries one film as its address, and several by their names, a line each, in the order added", () => {
  const lead = "Whenever you have some time to sit down together, you can watch it here:";
  const one = filmFill("film-delivery", film({ documents: [on("film", "Whole day")] }));
  expect(linksIn(one)[0]).toEqual({ words: `${FILM_AT}/film`, href: `${FILM_AT}/film` });
  expect(textOf(one)).toContain(`${lead}\n${FILM_AT}/film\n\nThe original video file is yours to keep too.`);
  // One playlist is one link, like any other.
  const playlist = "https://www.youtube.com/playlist?list=PLe2eExample&si=abc";
  expect(linksIn(filmFill("film-delivery", film({ documents: [on("film", "Films", playlist)] })))[0]).toEqual({ words: playlist, href: playlist });

  const at = (name: string) => `${FILM_AT}/${name}`;
  const several = film({
    documents: [
      on("film", "Ceremony [4K]", at("ceremony")),
      on("highlight-film"),
      on("film", "  Speeches\n", at("speeches")),
      { ...on("film", "Theirs", at("theirs")), uploadedBy: "client" },
      on("film", "", at("dance")),
    ],
  });
  const nodes = filmFill("film-delivery", several);
  // His brackets are turned round, so his own name for it never holds a send,
  // and one with no name reads as its kind.
  expect(textOf(nodes)).toContain(
    `${lead}\nCeremony (4K): ${at("ceremony")}\nSpeeches: ${at("speeches")}\nFull film: ${at("dance")}\n\nThe original video file`,
  );
  expect(linksIn(nodes).slice(0, 3).map((l) => l.href)).toEqual([at("ceremony"), at("speeches"), at("dance")]);
  expect(linksIn(nodes).slice(0, 3).every((l) => l.words === l.href)).toBe(true);
  expect(filledSubject(template("film-delivery").subject)).toBe("Your full film is ready");
  // With none on the project the address stays to fill in.
  expect(unfilledParts(textOf(filmFill("film-delivery", film())))).toContain("[filmUrl]");
});

test("a film's email waits for the WeTransfer link and its last day, and then shows the address as a link of its own, once", () => {
  const documents = [on("highlight-film"), on("film")];
  for (const id of ["highlight-film", "film-delivery"]) {
    // Julian's own lines first, so only the two blanks are left.
    const written = (day: string, link: string) =>
      template(id).body.replace(/\[([^\]]+)\]/g, (blank) => (blank === LAST_DAY ? day : blank === DOWNLOAD ? link : "It was a good one."));
    const filled = (body: string) => parseRich(filledBody(body, { ...allTokens(), ...handedOver(film({ documents })) }));
    expect(unfilledParts(textOf(filled(written(LAST_DAY, DOWNLOAD)))), id).toEqual([LAST_DAY, DOWNLOAD]);
    expect(unfilledParts(textOf(filled(written("July 14", DOWNLOAD)))), id).toEqual([DOWNLOAD]);

    const nodes = filled(written("July 14", WETRANSFER));
    const text = textOf(nodes);
    expect(unfilledParts(text), id).toEqual([]);
    expect(linksIn(nodes), id).toContainEqual({ words: WETRANSFER, href: WETRANSFER });
    expect(text.split(WETRANSFER), id).toHaveLength(2);
    expect(text, id).toContain(`here until July 14:\n${WETRANSFER}\n\n`);

    // The paragraph deleted: nothing holds the send, and the line about
    // saving a copy stays.
    const deleted = written(LAST_DAY, DOWNLOAD).split("\n\n").filter((p) => !p.includes(DOWNLOAD)).join("\n\n");
    const without = textOf(filled(deleted));
    expect(unfilledParts(without), id).toEqual([]);
    expect(without, id).not.toContain("original video file");
    if (id === "film-delivery") expect(without).toContain("\n\nI'd save a copy in at least two places, so it's always safe.\n\n");
  }
});

test("the full film's email asks for the review as the gallery's does, with \"a short review\" linked, or leaves the paragraph out whole", () => {
  const project = film({ status: "editing", documents: [on("film")] });
  const asked = filmFill("film-delivery", project);
  expect(linksIn(asked)).toContainEqual({ words: "A short review", href: REVIEW_AT });
  const safe = "I'd save a copy in at least two places, so it's always safe.";
  const thanks = "Thanks again for letting me be part of it, and I hope you love it!\n\nThanks,\nJulian";
  expect(textOf(asked)).toContain(`${safe}\n\n${ASK}\nA short review: ${REVIEW_AT}\n\n${thanks}`);
  const notAsked = filmFill("film-delivery", project, { "review-request": "2027-07-20" });
  expect(textOf(notAsked)).toContain(`${safe}\n\n${thanks}`);
  expect(textOf(notAsked)).not.toContain("a few words from you");
  expect(linksIn(notAsked).map((l) => l.words)).not.toContain("A short review");
});

test("a delivery's email asks for a review only when it's the project's one delivery, and the review request hasn't gone", () => {
  // Which of the two emails ask, on a one-off.
  const asks = (project: MoneySession, sent: SentOn = {}) =>
    DELIVERIES.filter((kind) => deliveryAsksReview(kind, project, sentOn(sent)));
  const gallery = on("gallery");
  const full = on("film");
  const look = on("highlight-film");

  expect(asks(wedding())).toEqual(["gallery"]);
  expect(asks(wedding({ status: "delivered", documents: [gallery] }), { "gallery-delivery": "2027-11-01" })).toEqual(["gallery"]);
  expect(asks(film())).toEqual(["film"]);
  // A highlight film says nothing of a full one to come: the gallery asks.
  expect(asks(wedding({ documents: [gallery, look] }), { "highlight-film": "2027-10-20" })).toEqual(["gallery"]);

  // A full film on a photo project, or emailed with no link: neither asks.
  expect(asks(wedding({ documents: [gallery, full] }))).toEqual([]);
  expect(asks(wedding({ documents: [gallery] }), { "film-delivery": "2027-11-20" })).toEqual([]);
  // Added once the gallery's email, or the review request, has gone.
  const late = wedding({ status: "delivered", documents: [gallery, full] });
  expect(asks(late, { "gallery-delivery": "2027-11-01" })).toEqual([]);
  expect(asks(late, { "gallery-delivery": "2027-11-01", "review-request": "2027-11-10" })).toEqual([]);

  // Both owed: neither, before either email and after one of them.
  expect(asks(hybrid({ documents: [gallery, full] }))).toEqual([]);
  expect(asks(hybrid({ documents: [gallery] }), { "gallery-delivery": "2027-07-01" })).toEqual([]);
  expect(asks(hybrid(), { "gallery-delivery": "2027-07-01", "film-delivery": "2027-08-01" })).toEqual([]);

  // Every other package owes its film alone on a film project, the ones with
  // photos in them too: the film's email asks, until a gallery is added there.
  const signature = film({ package: "Signature Film", documents: [full] });
  expect(asks(signature)).toEqual(["film"]);
  expect(asks({ ...signature, documents: [full, gallery] })).toEqual([]);

  // The review request asked already.
  for (const project of [wedding(), film()]) expect(asks(project, { "review-request": "2027-11-10" })).toEqual([]);
});

test("the words for what a project hands over: photos, film or both, and how each email says the work", () => {
  const words = (project: MoneySession) => {
    const { deliverables, making, makingProject } = handedOver(project);
    return { deliverables, making, makingProject };
  };
  expect(words(wedding())).toEqual({ deliverables: "photos", making: "photographing", makingProject: "photographing" });
  expect(words(film())).toEqual({ deliverables: "film", making: "making", makingProject: "making" });
  expect(words(hybrid())).toEqual({ deliverables: "photos and film", making: "making", makingProject: "making" });
  // A photo project whose name has "film" in it is still photographed.
  expect(words(wedding({ projectName: "Film camera session" })).makingProject).toBe("photographing");

  // The booking welcome, by the automatic name and by names Julian typed.
  const opens = (project: MoneySession) =>
    textOf(
      parseRich(filledBody(template("booking-welcome").body, { ...allTokens(), ...handedOver(project), projectName: projectDisplayName(project) })),
    ).split("\n\n")[1];
  expect(opens(film())).toMatch(/^It's official, I'm making Avery Lane's Wedding Film on 6\/7\/2027!! /);
  expect(opens(film({ projectName: "Our Wedding Weekend" }))).toMatch(/^It's official, I'm filming Our Wedding Weekend!! /);
  expect(opens(film({ projectName: "The Lane FILM" }))).toMatch(/^It's official, I'm making The Lane FILM!! /);
  expect(opens(film({ projectName: "Filmore House" }))).toMatch(/^It's official, I'm filming Filmore House!! /);
  expect(opens(wedding())).toMatch(/^It's official, I'm photographing Avery Lane's Wedding on 10\/9\/2027!! /);

  // The other lines that name the work.
  const line = (id: string, project: MoneySession) => textOf(filmFill(id, project));
  for (const [project, word, verb] of [
    [wedding(), "photos", "photographing"],
    [film(), "film", "making"],
    [hybrid(), "photos and film", "making"],
  ] as const) {
    expect(line("week-of", project)).toContain(`enjoy the day and leave the ${word} to me.`);
    expect(line("post-shoot-thank-you", project)).toContain(
      `I'm editing your ${word} now, and you can expect [a sneak peek within X days / everything in X weeks].`,
    );
    expect(line("review-request", project)).toContain(`I really enjoyed ${verb} your wedding, and thanks again for trusting me with it!`);
  }
  expect(template("post-shoot-thank-you").body).toContain("Looking forward to sharing it all with you!");
  expect(template("sneak-peek").body).toContain("\nThe rest is on its way. ");
  expect(template("sneak-peek").subject).toBe("A first look at your {{serviceNoun}}");
});

test("every template on a one-off, and on a booking with no money, fills word for word as it did before a booking could hold a contract and payments", () => {
  const link = (type: string, over: object = {}) => ({ id: `${type}-1`, type, label: "", uploadedBy: "julian", url: `${SQUARE}/${type}`, ...over });
  // Each project, with what its tokens read before: its own links, its
  // package as its service offers it, and its service's percent.
  const cases: { project: MoneySession; percent?: number | null; was: Record<string, string | undefined> }[] = [
    { project: wedding({ status: "in-conversation" }), was: {} },
    {
      project: wedding({
        status: "booked",
        projectName: "Avery and [Sam]",
        package: "Silver",
        documents: [link("contract", { url: STORED }), link("invoice", { dueAt: "2027-01-05" }), link("invoice", { id: "invoice-2", url: `${SQUARE}/later`, dueAt: "2027-06-01" })],
      }),
      was: {
        contractUrl: fileHref("wedding", STORED, ORIGIN),
        invoiceUrl: `${SQUARE}/invoice`,
        invoiceDueDate: "January 5, 2027",
        packageName: "Silver",
        packagePrice: "$3,200",
        packageInclusions: "- Eight hours\n- A second shooter",
      },
    },
    {
      project: member("maternity", { serviceType: "maternity", status: "proposal-sent", package: "Premium", documents: [link("invoice", { paidAt: "2026-11-01" })] }),
      percent: null,
      was: { packageName: "Premium", packagePrice: "$600, per person · minimum 5 people", packageInclusions: "- Two looks" },
    },
    { project: wedding({ status: "planning", package: "Bespoke [2027]" }), was: { packageName: "Bespoke [2027]" } },
  ];
  const before = (t: EmailTemplate) => ({
    subject: t.id === "payment-reminder" ? t.subject.replace(REMINDER_SUBJECT.now, REMINDER_SUBJECT.was) : t.subject,
    body: REWORDED.filter(([id]) => id === t.id).reduce((body, [, now, was]) => {
      expect(body.split(now), `${t.id}: ${now}`).toHaveLength(2);
      return body.replace(now, was);
    }, t.body),
  });
  const money = ["contractUrl", "invoiceUrl", "invoiceDueDate", "packageName", "packagePrice", "packageInclusions", "addOns"];
  const added = ["retainer", "paymentName", "paymentFor", "paymentSchedule", "bookedSessions"];

  for (const { project, percent = 30, was } of cases) {
    // What Compose fills beside them, less every token at stake.
    const rest = Object.fromEntries(Object.entries(allTokens()).filter(([k]) => ![...money, ...added, "retainerPercent"].includes(k)));
    const projectName = projectDisplayName(project);
    const shared = { ...rest, projectName, retainerPercent: percent === null ? undefined : String(percent) };
    const views = [null, moneyView([project, engagement({ status: "booked" })], undefined), moneyView([project, engagement({ status: "booked" })], { payments: [] })];
    for (const [i, view] of views.entries()) {
      const now = { ...shared, ...tokensOf(project, view, { percent }) };
      const then = { ...shared, ...was };
      for (const t of EMAIL_TEMPLATES) {
        const old = before(t);
        for (const word of added) expect(`${old.subject}\n${old.body}`, t.id).not.toContain(`{{${word}}}`);
        expect(filledSubject(t.subject, now), `${project.id} ${i} ${t.id}`).toBe(filledSubject(old.subject, then));
        expect(filledBody(t.body, now), `${project.id} ${i} ${t.id}`).toBe(filledBody(old.body, then));
      }
    }
  }
});

test("an email from a session of a booking names the booking's contract, package and retainer, and lists the payments after it", () => {
  const view = moneyView([wedding({ status: "booked", package: "Silver" }), engagement({ status: "booked" })], booked());
  for (const id of ["wedding", "engagement"]) {
    expect(tokensFrom(view, id), id).toEqual({
      contractUrl: `${SQUARE}/contract`,
      invoiceUrl: `${SQUARE}/retainer`,
      invoiceDueDate: "December 10, 2026",
      packageName: "Silver",
      packagePrice: "$2,800 for your whole booking",
      packageInclusions: "- Eight hours\n- A second shooter",
      retainer: "retainer of $840 for your whole booking",
      paymentName: "retainer of $840",
      paymentFor: "Lane wedding",
      paymentSchedule: "- Second payment: $980, due June 1, 2027",
      bookedSessions: `- ${ENGAGEMENT_ON}\n- ${WEDDING_ON}`,
    });
  }
  // As the client would read them.
  const contract = fillFrom("contract-deposit", view, "engagement");
  expect(contract).toContain("Pay the retainer of $840 for your whole booking:");
  expect(contract).toContain("\n\nAfter the retainer, that leaves:\n- Second payment: $980, due June 1, 2027\n\n");
  const welcome = fillFrom("booking-welcome", view, "wedding");
  expect(welcome).toContain(`\n\nYou're booked for:\n- ${ENGAGEMENT_ON}\n- ${WEDDING_ON}\n\n`);
  expect(welcome).toContain("\n\nStill to pay:\n- Second payment: $980, due June 1, 2027\n\n");
  for (const id of ["discovery-recap", "proposal"]) {
    expect(fillFrom(id, view, "wedding"), id).toContain("I'll need a signed agreement and a retainer of $840 for your whole booking.");
  }
  // A retainer alone, on a booking of leads, reads the same.
  const leads = moneyView([wedding({ status: "in-conversation" }), engagement()], { payments: [retainer()] });
  for (const id of ["discovery-recap", "proposal"]) {
    expect(fillFrom(id, leads, "engagement"), id).toContain("a signed agreement and a retainer of $840 for your whole booking.");
  }
  // With no amount the words stand without one, and each payment reads with
  // what it has, in the order they're asked for.
  const bare = moneyView(
    [wedding({ status: "booked" }), engagement()],
    booked({
      payments: [
        payment("undated", { label: "Album", dueAt: undefined }),
        payment("neither", { label: "Extra hour", dueAt: undefined, amountCents: undefined }),
        payment("unpriced", { label: "Final payment", amountCents: undefined, dueAt: "2027-09-01" }),
        payment("second"),
        payment("done", { label: "Third payment", paidAt: "2026-11-20" }),
        retainer({ amountCents: undefined }),
      ],
    }),
  );
  expect(tokensFrom(bare, "wedding")).toMatchObject({
    retainer: "retainer for your whole booking",
    paymentName: "retainer",
    paymentSchedule: "- Second payment: $980, due June 1, 2027\n- Final payment, due September 1, 2027\n- Album: $980\n- Extra hour",
  });
});

test("the payment an email names: the one it was opened for while it's unpaid, the booking's retainer, the session's own invoice, then the booking's next payment", () => {
  const own = { id: "own", type: "invoice", uploadedBy: "julian", url: `${SQUARE}/own`, dueAt: "2027-02-01" };
  const later = { ...own, id: "later", url: `${SQUARE}/later`, dueAt: "2027-03-01" };
  const names = (view: BookingView<MoneySession>, pay?: string) => {
    const { invoiceUrl, invoiceDueDate, paymentName, paymentFor } = tokensFrom(view, "engagement", { pay });
    return [invoiceUrl, invoiceDueDate, paymentName, paymentFor];
  };
  const project = projectDisplayName(engagement());
  const OWN = [own.url, "February 1, 2027", "[retainer / balance]", project];
  const LATER = [later.url, "March 1, 2027", "[retainer / balance]", project];
  const SECOND = [`${SQUARE}/second`, "June 1, 2027", "second payment of $980", "Lane wedding"];
  const RETAINER = [`${SQUARE}/retainer`, "December 10, 2026", "retainer of $840", "Lane wedding"];
  const at = (money: BookingMoney, documents: MoneySession["documents"] = [own, later]) =>
    moneyView([wedding({ status: "booked" }), engagement({ status: "booked", documents })], money);

  expect(names(at(booked()))).toEqual(RETAINER);
  expect(names(at(booked()), "second")).toEqual(SECOND);
  expect(names(at(booked()), "later")).toEqual(LATER);
  // Once the retainer is paid, the session's own, then the booking's next.
  const paid = booked({ payments: [paidRetainer, payment("second"), payment("done", { paidAt: "2026-11-20" })] });
  expect(names(at(paid))).toEqual(OWN);
  expect(names(at(paid, []))).toEqual(SECOND);
  // A payment that's paid by now, or gone, leaves the usual order.
  for (const pay of ["retainer", "done", "removed"]) expect(names(at(paid), pay), pay).toEqual(OWN);
  const noneLeft = tokensFrom(at(booked({ payments: [paidRetainer] }), []), "engagement");
  expect(noneLeft).toMatchObject({ invoiceUrl: undefined, invoiceDueDate: undefined, paymentSchedule: undefined });
  // One with no link leaves "[invoiceUrl]", which holds the send.
  const unlinked = at(booked({ payments: [retainer({ url: undefined }), payment("second")] }));
  expect(tokensFrom(unlinked, "engagement").invoiceUrl).toBeUndefined();
  expect(unfilledParts(fillFrom("contract-deposit", unlinked, "engagement"))).toContain("[invoiceUrl]");
  // On a one-off, a reminder from each invoice's row names its own.
  const single = engagement({ status: "planning", documents: [own, later] });
  expect(tokensOf(single, null)).toMatchObject({ invoiceUrl: own.url, invoiceDueDate: "February 1, 2027" });
  expect(tokensOf(single, null, { pay: "later" })).toMatchObject({ invoiceUrl: later.url, invoiceDueDate: "March 1, 2027" });
  const settled = { ...single, documents: [own, { ...later, paidAt: "2026-11-20" }, { ...later, id: "theirs", uploadedBy: "client" }] };
  for (const pay of ["later", "theirs", "gone"]) expect(tokensOf(settled, null, { pay }).invoiceUrl, pay).toBe(own.url);
});

test("a session with its own contract keeps its own words, and names a booking's payment only when opened for it", () => {
  const contract = { id: "c", type: "contract", uploadedBy: "julian", url: `${SQUARE}/own-contract` };
  const invoice = { id: "i", type: "invoice", uploadedBy: "julian", url: `${SQUARE}/own-invoice` };
  const at = (documents: MoneySession["documents"]) => moneyView([wedding({ status: "booked" }), engagement({ status: "booked", documents })], booked());
  const both = tokensFrom(at([contract, invoice]), "engagement");
  expect(both).toMatchObject({
    contractUrl: contract.url,
    invoiceUrl: invoice.url,
    retainer: "30% retainer",
    paymentName: "[retainer / balance]",
    paymentSchedule: undefined,
    bookedSessions: undefined,
  });
  const alone = at([contract]);
  expect(tokensFrom(alone, "engagement")).toMatchObject({ contractUrl: contract.url, invoiceUrl: undefined, retainer: "30% retainer" });
  const text = fillFrom("contract-deposit", alone, "engagement");
  expect(text).toContain("Pay the 30% retainer: [invoiceUrl]");
  expect(text).not.toContain("After the retainer, that leaves:");
  expect(tokensFrom(alone, "engagement", { pay: "second" })).toMatchObject({
    invoiceUrl: `${SQUARE}/second`,
    paymentName: "second payment of $980",
    paymentFor: "Lane wedding",
  });
  // The welcome from it moves and names nobody else.
  expect(sendEffectsBooking(engagement({ status: "booked", documents: [contract] }), alone)).toEqual({ anniversaryFrom: "2027-10-09", others: [] });
  expect(fillFrom("booking-welcome", alone, "engagement")).not.toContain("You're booked for:");
});

test("with only a retainer on the booking, the contract is the one on a session, opened from that session, and a finished one-off's never is", () => {
  const stored = { id: "c", type: "contract", uploadedBy: "julian", url: STORED };
  const money = booked({ contractUrl: undefined, contractAddedAt: undefined });
  const view = moneyView([wedding({ status: "booked", documents: [stored] }), engagement({ status: "booked" })], money);
  const held = fileHref("wedding", STORED, ORIGIN);
  expect(held).toContain(`${ORIGIN}/files/wedding/`);
  expect(tokensFrom(view, "engagement").contractUrl).toBe(held);
  expect(tokensFrom(view, "wedding").contractUrl).toBe(held);
  // Julian's own pages and alerts name that file and the payments' links.
  expect(paperLinks(view)).toEqual([
    { href: fileHref("wedding", STORED), words: "the agreement" },
    { href: `${SQUARE}/retainer`, words: "your invoice" },
    { href: `${SQUARE}/second`, words: "your invoice" },
  ]);
  expect(paperLinks(moneyView([wedding()], undefined))).toEqual([]);

  const finished = member("portrait", { serviceType: "portraiture", eventDate: "2025-06-01", status: "complete", documents: [stored] });
  const lead = moneyView([finished, wedding({ status: "in-conversation" })], money);
  expect(tokensFrom(lead, "wedding").contractUrl).toBeUndefined();
  expect(unfilledParts(fillFrom("contract-deposit", lead, "wedding"))).toContain("[contractUrl]");
});

test("once the booking's retainer is paid, no email asks for a second one: its words stay in brackets and hold the send", () => {
  const view = moneyView(
    [wedding({ status: "contract-signed", package: "Silver" }), engagement({ status: "in-conversation" })],
    booked({ payments: [paidRetainer, payment("second")] }),
    { wedding: WELCOMED },
  );
  for (const [id, session] of [
    ["discovery-recap", "engagement"],
    ["proposal", "engagement"],
    ["contract-deposit", "wedding"],
  ]) {
    expect(tokensFrom(view, session).retainer, id).toBeUndefined();
    expect(unfilledParts(fillFrom(id, view, session)), id).toContain("[retainer]");
  }
  // So does one opened for another payment while the retainer is unpaid,
  // since the link beside those words would be that payment's.
  const unpaid = moneyView([wedding({ status: "booked" }), engagement()], booked());
  expect(tokensFrom(unpaid, "wedding", { pay: "second" }).retainer).toBeUndefined();
});

test("text Julian typed for a booking never leaves a bracket or a link marker in an email", () => {
  const view = moneyView(
    [wedding({ status: "booked", projectName: "Avery [and] Sam" }), engagement({ status: "booked" })],
    booked({ packageName: "Silver [2027]", payments: [paidRetainer, payment("album", { label: "Album [linen]" }), payment("odd", { label: "[[portal]]\nextra", dueAt: undefined })] }),
  );
  view.booking.label = "Lane [wedding]";
  const tokens = tokensFrom(view, "wedding");
  expect(tokens).toMatchObject({
    packageName: "Silver (2027)",
    paymentName: "Album (linen) of $980",
    paymentFor: "Lane (wedding)",
    paymentSchedule: "- Album (linen): $980, due June 1, 2027\n- ((portal)) extra: $980",
    bookedSessions: `- ${ENGAGEMENT_ON}\n- Avery (and) Sam`,
  });
  expect(unfilledParts(fillFrom("payment-reminder", view, "wedding"))).toEqual([]);
  // A label's first letter goes small only where it reads as plain words.
  for (const [label, name] of [
    ["Balance", "balance of $980"],
    ["Final payment", "final payment of $980"],
    ["Paypal fee", "Paypal fee of $980"],
    ["Retainers", "Retainers of $980"],
    ["Sam's album", "Sam's album of $980"],
  ]) {
    const labelled = moneyView([wedding({ status: "booked" })], booked({ payments: [payment("p", { label })] }));
    expect(tokensFrom(labelled, "wedding").paymentName, label).toBe(name);
  }
});

test("the package and price a booking sets: a missing half stays in brackets, and what it includes comes from one service or stays in brackets", () => {
  const recap = (money: Partial<BookingMoney>, sessions = [wedding({ status: "in-conversation", package: "Silver" }), engagement()]) =>
    tokensFrom(moneyView(sessions, booked(money)), "wedding");
  expect(recap({ packageName: undefined })).toMatchObject({ packageName: undefined, packagePrice: "$2,800 for your whole booking", packageInclusions: undefined });
  expect(recap({ totalCents: undefined })).toMatchObject({ packageName: "Silver", packagePrice: undefined, packageInclusions: "- Eight hours\n- A second shooter" });
  // Neither: the session's own package, as on a one-off.
  expect(recap({ packageName: undefined, totalCents: undefined })).toMatchObject({ packageName: "Silver", packagePrice: "$3,200" });
  // Nobody holds it: the one service among theirs that offers it.
  expect(recap({ packageName: "Classic" })).toMatchObject({ packageName: "Classic", packageInclusions: "- One hour" });
  // Two of their services offer it, or hold it: nothing says which.
  const shared = [wedding({ status: "in-conversation" }), member("maternity", { serviceType: "maternity" })];
  expect(recap({ packageName: "Premium" }, shared).packageInclusions).toBeUndefined();
  expect(recap({ packageName: "Premium" }, shared.map((s) => ({ ...s, package: "Premium" }))).packageInclusions).toBeUndefined();
  expect(recap({ packageName: "Premium" }, [{ ...shared[0], package: "Premium" }, shared[1]]).packageInclusions).toBe("- Ten hours");
  expect(recap({ packageName: "Made to order" }).packageInclusions).toBeUndefined();
});

test("a quote for the whole booking lists the add-ons of every session it covers, each naming its session, and any other quote its own session's alone", () => {
  const photographer = { id: "a", name: "Second photographer", price: "$400" };
  const hour = { id: "b", name: "Extra hour [golden]", price: "$150" };
  const album = { id: "c", name: "Album" };
  const from = (sessions: MoneySession[], money?: BookingMoney, id = "wedding") => tokensFrom(moneyView(sessions, money), id).addOns;
  const lead = (over: Partial<MoneySession> = {}) => wedding({ status: "in-conversation", package: "Silver", addOns: [photographer], ...over });

  // A one-off, and a booking whose price the email doesn't name.
  expect(tokensOf(lead(), null).addOns).toBe("- Second photographer, $400");
  expect(tokensOf(lead({ addOns: [] }), null).addOns).toBeUndefined();
  expect(from([lead(), engagement({ addOns: [hour] })])).toBe("- Second photographer, $400");

  // The booking's price: both sessions', in session order, brackets round.
  expect(from([lead(), engagement({ addOns: [hour] })], booked())).toBe(
    `- Extra hour (golden), $150 (${ENGAGEMENT_ON})\n- Second photographer, $400 (${WEDDING_ON})`,
  );
  // Only this session has any: there's nothing to tell apart.
  expect(from([lead(), engagement()], booked())).toBe("- Second photographer, $400");
  // Only another has: still in the quote, and named.
  expect(from([lead({ addOns: undefined }), engagement({ addOns: [album] })], booked())).toBe(`- Album (${ENGAGEMENT_ON})`);
  // One finished or closed isn't what the quote is for.
  for (const status of ["delivered", "complete", "archived"]) {
    expect(from([lead(), engagement({ status, addOns: [hour] })], booked()), status).toBe("- Second photographer, $400");
  }
  // Someone else on a session: the booking's price isn't named, nor its add-ons.
  expect(from([lead(), engagement({ partnerEmail: "other@example.com", addOns: [hour] })], booked())).toBe("- Second photographer, $400");
});

test("a lead's quote names the booking's price until the booking is under way, and then its own package", () => {
  // The wedding still a lead, the contract link saved and nothing sent.
  const starting = moneyView([wedding({ status: "in-conversation", package: "Silver" })], booked());
  expect(tokensFrom(starting, "wedding")).toMatchObject({ packageName: "Silver", packagePrice: "$2,800 for your whole booking" });
  // A new lead with a package of its own while it runs: its own price, and
  // none of the booking's payments still to come.
  const maternity = member("maternity", { serviceType: "maternity", status: "in-conversation", package: "Premium" });
  const running = (lead: MoneySession, money = booked()) =>
    tokensFrom(moneyView([wedding({ status: "contract-signed", package: "Silver" }), lead], money, { wedding: WELCOMED }), lead.id);
  expect(running(maternity)).toMatchObject({
    packageName: "Premium",
    packagePrice: "$600, per person · minimum 5 people",
    packageInclusions: "- Two looks",
    paymentSchedule: undefined,
  });
  // One with no package yet has it to fill in, never the booking's total.
  expect(running({ ...maternity, package: undefined })).toMatchObject({ packageName: undefined, packagePrice: undefined });
  // A name two services share isn't the booking's package.
  const both = moneyView([wedding({ status: "contract-signed", package: "Premium" }), maternity], booked({ packageName: "Premium" }), { wedding: WELCOMED });
  expect(tokensFrom(both, "maternity").packagePrice).toBe("$600, per person · minimum 5 people");
  // Another of the booking's own package, and a session past a lead, quote
  // the booking's.
  expect(running(wedding({ id: "film", status: "proposal-sent", package: "Silver" })).packagePrice).toBe("$2,800 for your whole booking");
  expect(running({ ...maternity, status: "booked" }).packagePrice).toBe("$2,800 for your whole booking");
  // With no contract or retainer on it, a session under way is what counts.
  const terms = { payments: [], packageName: "Silver", totalCents: 280_000 };
  expect(running(maternity, terms).packagePrice).toBe("$600, per person · minimum 5 people");
  expect(tokensFrom(moneyView([wedding({ status: "delivered", package: "Silver" }), maternity], terms), "maternity").packagePrice).toBe(
    "$2,800 for your whole booking",
  );
});

test("while a session has other people on it, an email carries none of the booking's money", () => {
  const theirs = wedding({ status: "booked", partnerEmail: "someone-else@example.com" });
  const view = moneyView([theirs, engagement({ status: "booked" }), member("maternity", { serviceType: "maternity", status: "booked" })], booked());
  for (const id of ["wedding", "engagement"]) {
    for (const pay of [undefined, "retainer", "second"]) {
      expect(tokensFrom(view, id, { pay }), `${id} ${pay}`).toMatchObject({
        contractUrl: undefined,
        invoiceUrl: undefined,
        packageName: undefined,
        packagePrice: undefined,
        retainer: "30% retainer",
        paymentName: "[retainer / balance]",
        paymentSchedule: undefined,
      });
    }
    const text = fillFrom("contract-deposit", view, id);
    expect(unfilledParts(text), id).toEqual(["[contractUrl]", "[invoiceUrl]"]);
    for (const shown of [SQUARE, "$840", "$980", "$2,800"]) expect(text, id).not.toContain(shown);
  }
});

test("the drafter's fact of the retainer to book follows the retainer's words", () => {
  const factOf = (session: MoneySession, view: BookingView | null, pay?: string, percent: string | undefined = "30") =>
    retainerFact(emailMoney(session, view, { pay, today: TODAY }), percent);
  const at = (money: BookingMoney) => moneyView([wedding({ status: "booked" })], money);
  expect(factOf(wedding(), null)).toBe("30%");
  expect(factOf(wedding(), null, undefined, "")).toBeFalsy();
  expect(factOf(wedding(), at({ payments: [] }))).toBe("30%");
  expect(factOf(wedding(), at(booked()))).toBe("$840 for the whole booking");
  expect(factOf(wedding(), at(booked({ payments: [retainer({ amountCents: undefined })] })))).toBeUndefined();
  expect(factOf(wedding(), at(booked({ payments: [paidRetainer] })))).toBeUndefined();
  expect(factOf(wedding(), at(booked()), "second")).toBeUndefined();
  // A contract alone on the booking has no retainer to name, and beside
  // another of its payments there's none to say.
  expect(factOf(wedding(), at(booked({ payments: [] })))).toBe("30%");
  expect(factOf(wedding(), at(booked({ payments: [payment("second")] })))).toBeUndefined();
});

test("with a payment on the booking and no retainer, the contract email stops on the retainer, never calling that payment one", () => {
  const second = `${SQUARE}/second`;
  const own = { id: "own-c", type: "contract", uploadedBy: "julian", url: `${SQUARE}/own` };
  const only = booked({ payments: [payment("second")] });
  // From a session at Booked, and from one with its own contract that the
  // email was opened for that payment on.
  for (const [session, pay] of [
    [wedding({ status: "booked" }), undefined],
    [wedding({ status: "booked", documents: [own] }), "second"],
  ] as const) {
    const text = fillFrom("contract-deposit", moneyView([session], only), "wedding", { pay });
    expect(text).toContain(`Pay the [retainer]: your invoice (${second})`);
    expect(text).not.toContain("30% retainer");
    expect(unfilledParts(text)).toEqual(["[retainer]"]);
  }
  // The reminder still names it, and with no payment at all the email stops on
  // the invoice as before.
  expect(fillFrom("payment-reminder", moneyView([wedding({ status: "booked" })], only), "wedding")).toContain("your second payment of $980");
  const bare = fillFrom("contract-deposit", moneyView([wedding({ status: "booked" })], booked({ payments: [] })), "wedding");
  expect(bare).toContain("Pay the 30% retainer: [invoiceUrl]");
});

test("before the booking welcome goes, Compose names the sessions it moves and the leads that stay", () => {
  const archived = member("newborn", { serviceType: "newborn", status: "archived" });
  const lead = (status?: string) => engagement({ status });
  const maternity = member("maternity", { serviceType: "maternity", status: "booked" });
  const from = (sessions: MoneySession[], money: BookingMoney | undefined = booked(), id = "wedding") => {
    const view = moneyView(sessions, money, { [id]: EMAILED });
    const session = view.sessions.find((s) => s.id === id)!;
    return planSendEffects(template("booking-welcome"), session, { today: TODAY, booking: sendEffectsBooking(session, view) });
  };
  const line = (...given: Parameters<typeof from>) => planEffectsLine(from(...given));
  const HERE = "Sending this moves the project to Contract signed.";

  expect(line([wedding({ status: "booked" }), engagement({ status: "booked" })])).toBe(`${HERE} It moves ${ENGAGEMENT_ON} to Contract signed too.`);
  expect(line([wedding({ status: "booked" }), engagement({ status: "booked" }), maternity, archived])).toBe(
    `${HERE} It moves ${ENGAGEMENT_ON} and Maternity Session to Contract signed too.`,
  );
  // A session past Booked isn't named as moving, and an open lead is told apart.
  expect(line([wedding({ status: "booked" }), engagement({ status: "planning" }), archived])).toBe(HERE);
  expect(line([wedding({ status: "booked" }), lead("proposal-sent"), maternity])).toBe(
    `${HERE} It moves Maternity Session to Contract signed too. ${ENGAGEMENT_ON} stays at Quote sent. Set it to Booked first if this covers it.`,
  );
  expect(line([wedding({ status: "booked" }), lead()])).toBe(
    `${HERE} ${ENGAGEMENT_ON} has no status yet. Set it to Booked first if this covers it.`,
  );
  // Sent from a session already past it.
  expect(line([wedding({ status: "planning" }), engagement({ status: "booked" })])).toBe(`Sending this moves ${ENGAGEMENT_ON} to Contract signed.`);
  // Nobody else moves from a session with its own contract, or on a booking
  // with no contract or retainer of its own; and no other template says it.
  const own = [{ type: "contract", uploadedBy: "julian", url: `${SQUARE}/own` }];
  expect(from([wedding({ status: "booked", documents: own }), engagement({ status: "booked" })])).toEqual({ advanceTo: "contract-signed" });
  expect(line([wedding({ status: "booked" }), engagement({ status: "booked", documents: own })])).toBe(HERE);
  expect(from([wedding({ status: "booked" }), engagement({ status: "booked" })], { payments: [], totalCents: 280_000 })).toEqual({ advanceTo: "contract-signed" });
  const view = moneyView([wedding({ status: "booked" }), engagement({ status: "booked" })], booked());
  const booking = sendEffectsBooking(view.sessions[0], view);
  for (const t of EMAIL_TEMPLATES.filter((x) => x.id !== "booking-welcome")) {
    const plan = planSendEffects(t, view.sessions[0], { today: TODAY, booking });
    expect([plan.alsoMoves, plan.staysBehind], t.id).toEqual([undefined, undefined]);
  }
  // And once it has gone, or couldn't move them.
  expect(alsoMovedLine([ENGAGEMENT_ON])).toBe(`${ENGAGEMENT_ON} moved to Contract signed too.`);
  expect(alsoMovedLine([])).toBe("");
  expect(alsoMovedLine()).toBe("");
  expect(notMovedLine("The email went", ["the booking's other sessions"])).toBe("The email went, but the booking's other sessions couldn't be updated.");
  // A delivery's email that went while the ones before it couldn't be read.
  expect(notMovedLine("The email went", ["status"])).toBe(
    "The email went, but the status couldn't be updated. Set the status at the top of the page.",
  );
});

test("\"Your next session\" moves a session at Booked only while the booking's contract and paid retainer cover it", () => {
  const moves = (money: BookingMoney | undefined, sent: Record<string, Record<string, string>>, documents?: MoneySession["documents"]) => {
    const session = engagement({ status: "booked", documents });
    const view = moneyView([wedding({ status: "contract-signed" }), session], money, sent);
    return planSendEffects(template("next-session"), session, { today: TODAY, booking: sendEffectsBooking(session, view) }).advanceTo;
  };
  const paid = booked({ payments: [paidRetainer] });
  expect(moves(paid, { wedding: WELCOMED })).toBe("contract-signed");
  expect(moves(booked(), { wedding: WELCOMED })).toBeUndefined();
  expect(moves(undefined, { wedding: WELCOMED })).toBeUndefined();
  expect(moves({ payments: [], totalCents: 280_000 }, { wedding: WELCOMED })).toBeUndefined();
  expect(moves(paid, { wedding: WELCOMED }, [{ type: "contract", uploadedBy: "julian", url: `${SQUARE}/own` }])).toBeUndefined();
});

test("the follow-ups a booking welcome settles on the booking's other sessions are the earlier stages' own, as they're set now and as they were", () => {
  const notes = earlierFollowUps("contract-signed");
  for (const note of [
    "Check the agreement and retainer came in",
    "Follow up on the quote",
    "Follow up on the proposal",
    "Last check-in on the proposal",
    "Send the recap and proposal",
    // A lost lead who came back and booked has answered the check-in.
    "Last check-in, then close the lead",
  ]) {
    expect(notes.has(note), note).toBe(true);
  }
  for (const note of ["Check the questionnaire came back", "Anniversary email", "Ask about the album"]) expect(notes.has(note), note).toBe(false);
});

test("a delivery's email asks for the review on a one-off with that one delivery and on a booking's review session, never on a session before it", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const review = siteSettingsFallback.googleProfileUrl!;
  const panel = page.locator("#compose");
  const compose = async (id: string, templateId: string, line: string) => {
    await page.goto(`/admin/projects/${id}?compose=${templateId}`);
    const body = await editor(panel, "Email body");
    await expect.poll(async () => (await richText(body)).includes(line)).toBe(true);
    return { text: await richText(body), links: await richLinks(body) };
  };
  const gallery = (id: string) => compose(id, "gallery-delivery", PRINTS);

  // A booking: the engagement delivered, the wedding (later in order) still
  // being edited, so the review comes after the wedding.
  const wedding = await createProject(adminRequest, "Gallery wedding", { eventDate: "2027-06-12" });
  await patchProject(wedding.id, { status: "editing" });
  const engagement = await addSession(adminRequest, wedding, {
    serviceType: "engagements-couples",
    status: "delivered",
    eventDate: "2027-03-06",
    label: `E2E Gallery booking ${Date.now()}`,
  });

  // The engagement's gallery email: no review paragraph, the prints line kept.
  const early = await gallery(engagement.id);
  expect(early.text).not.toContain(ASK);
  expect(early.text).toContain(`${PRINTS}\n\nHope you love them!\n\nThanks,\nJulian`);
  expect(early.links.map((l) => l.href)).not.toContain(review);

  // The wedding's, the review session as its gallery goes out: the ask, linked.
  const last = await gallery(wedding.id);
  expect(last.text).toContain(`${PRINTS}\n\n${ASK}\nA short review: ${review}\n\nHope you love them!\n\nThanks,`);
  expect(last.links).toContainEqual({ words: "A short review", href: review });

  // A one-off with its gallery alone asks.
  const single = await createProject(adminRequest, "Gallery one-off", { eventDate: "2027-06-12" });
  await patchProject(single.id, { status: "editing" });
  const alone = await gallery(single.id);
  expect(alone.links).toContainEqual({ words: "A short review", href: review });
  expect(alone.text).toContain(`${ASK}\nA short review: ${review}`);

  // A full film added to it: neither its gallery's email nor the film's asks.
  await patchProject(single.id, { documents: [{ ...on("film"), uploadedAt: ADDED }] });
  expect((await gallery(single.id)).text).not.toContain(ASK);
  const copies = "I'd save a copy in at least two places, so it's always safe.";
  expect((await compose(single.id, "film-delivery", copies)).text).not.toContain(ASK);

  // A film project owes its full film alone, so that email asks.
  const films = await createProject(adminRequest, "Film one-off", { serviceType: "wedding-films", eventDate: "2027-06-12" });
  await patchProject(films.id, { status: "editing", documents: [{ ...on("film"), uploadedAt: ADDED }] });
  const asked = await compose(films.id, "film-delivery", copies);
  expect(asked.text).toContain(`${copies}\n\n${ASK}\nA short review: ${review}\n\n`);
  expect(asked.links).toContainEqual({ words: `${FILM_AT}/film`, href: `${FILM_AT}/film` });
});

test("a Solo Hybrid's emails, sent or noted as sent, move it to Delivered only once both are out, and neither asks for the review", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const p = await createProject(adminRequest, "Solo hybrid", { serviceType: "wedding-films", eventDate: "2026-06-12" });
  await patchProject(p.id, {
    status: "shot",
    package: SOLO_HYBRID,
    documents: [on("film", "Ceremony", `${FILM_AT}/ceremony`), on("film", "Speeches", `${FILM_AT}/speeches`)].map((d) => ({ ...d, uploadedAt: ADDED })),
  });

  // Compose names both films, and asks for nothing: the gallery is to come.
  const panel = page.locator("#compose");
  await page.goto(`/admin/projects/${p.id}?compose=film-delivery`);
  const body = await editor(panel, "Email body");
  await expect
    .poll(() => richText(body))
    .toContain(`you can watch it here:\nCeremony: ${FILM_AT}/ceremony\nSpeeches: ${FILM_AT}/speeches\n\n`);
  expect(await richText(body)).not.toContain(ASK);
  await expect(panel.getByText("Sending this moves the project to Editing.", { exact: true })).toBeVisible();

  const send = (text: string) =>
    adminRequest.post("/api/admin/send-email", {
      data: { projectId: p.id, templateId: "film-delivery", subject: "Your full film is ready", body: text },
    });
  // The blanks hold the send, named, and nothing moves.
  const held = await send(`Here it is until ${LAST_DAY}:\n${DOWNLOAD}`);
  expect(held.status()).toBe(422);
  expect((await held.json()).error).toBe(`Fill these in first: ${LAST_DAY}, ${DOWNLOAD}.`);
  expect((await readProject(p.id, "status")).status).toBe("shot");

  // The film out by its link and its email, the gallery still to come.
  const sent = await send(`Here it is until July 14:\n${WETRANSFER}`);
  expect(sent.status(), await sent.text()).toBe(200);
  expect((await sent.json()).moved).toEqual({ status: "editing" });

  // The links taken off, its email still says it's out: the gallery, noted
  // as sent another way with no link of its own, is the last one.
  await patchProject(p.id, { documents: [] });
  const noted = await adminRequest.post("/api/admin/update", { data: { id: p.id, sent: "gallery-delivery" } });
  expect(noted.status(), await noted.text()).toBe(200);
  expect((await noted.json()).moved).toEqual({ status: "delivered" });
});
