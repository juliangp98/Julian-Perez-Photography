import { test, expect, hasTestStore } from "./support/fixtures";
import { addSession } from "./support/bookings";
import { editor, richLinks, richText } from "./support/rich-text";
import { newProject as createProject, patchProject } from "./support/test-store";
import {
  EMAIL_TEMPLATES,
  EMAIL_TOKENS,
  OPTIONAL_TOKENS,
  fillTemplate,
  unfilledParts,
  type EmailTemplate,
} from "../../src/lib/email/email-pipeline";
import {
  LINK_TOKENS,
  linkRegistry,
  linkTokens,
  richFromText,
  subjectFromText,
} from "../../src/lib/email/link-markers";
import { parseRich, textOf, wordsOf, type RichNode } from "../../src/lib/rich-text";
import copyRules from "../../src/lib/copy-rules.json";
import { CLIENT_STATUS_FLOW, statusRank } from "../../src/lib/client-status";
import { preparingForShoot, questionnaireOutstanding } from "../../src/lib/next-step";
import { sampleGalleryFor } from "../../src/lib/services-data";
import { SITE_URL, siteSettingsFallback } from "../../src/lib/site-settings-data";
import {
  planSendEffects,
  heldUntil,
  holdUntilFor,
  planEffectsLine,
  templateEffectsLine,
} from "../../src/lib/email/send-effects";
import { CLIENT_STATUS_OPTIONS } from "../../src/lib/client-status";

// What sending a pipeline email does to its project, as planned from the
// template (src/lib/email/send-effects.ts), and the templates themselves. The
// send route applies the plan; tests/e2e/send-email.spec.ts covers that end.
// One test opens Compose on a booking's sessions, against the test store, for
// which session's gallery email asks for the review.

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

test("a quote holds the date for the service's hold days, once", () => {
  expect(plan("discovery-recap", { status: "in-conversation" }, 7)).toEqual({
    advanceTo: "proposal-sent",
    hold: "2026-12-02",
    followUp: { at: "2026-12-01", note: "Follow up on the quote" },
  });
  // A hold that's running is left alone, and none starts without hold days or
  // once the date is being reserved.
  expect(plan("proposal", { status: "proposal-sent", holdUntil: "2026-11-30" }, 7).hold).toBeUndefined();
  expect(plan("proposal", { status: "in-conversation" }).hold).toBeUndefined();
  expect(plan("proposal", { status: "booked" }, 7).hold).toBeUndefined();
  // An expired hold starts again.
  expect(plan("proposal", { status: "proposal-sent", holdUntil: "2026-11-20" }, 7).hold).toBe("2026-12-02");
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
  const at = (id: string, project: Parameters<typeof planSendEffects>[1]) =>
    holdUntilFor(template(id), project, { today: TODAY, holdDays: 7 });
  // A quote starts one when none is running.
  expect(at("proposal", { status: "in-conversation" })).toBe("2026-12-02");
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
  // Long past, or a date that isn't a calendar day: no follow-up.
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

// The writing rules for an email in Julian's voice: his greeting first, at
// most two exclamation marks and never two together, no semicolons, no em
// dash and none of the banned phrases.
test("every template opens with Hi and the first name, with at most two exclamation marks, no semicolons, em dashes or banned phrases", () => {
  for (const t of EMAIL_TEMPLATES) {
    expect(t.body.startsWith("Hi {{firstName}},\n"), t.id).toBe(true);
    expect((t.body.match(/!/g) ?? []).length, `${t.id}: exclamation marks`).toBeLessThanOrEqual(2);
    expect(t.body, t.id).not.toContain("!!");
    for (const part of [t.subject, t.body]) {
      expect(part, t.id).not.toContain(";");
      expect(part, t.id).not.toContain("—");
      for (const { phrase, rx } of BANNED) expect(rx.test(part), `${t.id} uses "${phrase}"`).toBe(false);
    }
  }
  // The gallery delivery keeps its two.
  expect((template("gallery-delivery").body.match(/!/g) ?? []).length).toBe(2);
});

test("the proposal emails carry the real links rather than placeholders for them", () => {
  for (const id of ["discovery-recap", "proposal"]) {
    const body = template(id).body;
    for (const token of ["proposalUrl", "sampleGalleryUrl", "retainerPercent", "holdUntil"]) {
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

test("every template says, without a project, what sending it does", () => {
  // The Content page lists these beside each template.
  const expected: [string, string][] = [
    ["inquiry-reply","Sending this moves the project forward to Responded and sets a follow-up 3 days later (“Follow up on the inquiry reply”)."],
    ["not-available","Sending this closes the project as Archived and clears its follow-up and date hold."],
    ["discovery-invite","Sending this moves the project forward to Responded and sets a follow-up 3 days later (“Follow up on the call invite”)."],
    ["discovery-recap","Sending this moves the project forward to Quote sent, holds the date for the service's hold days and sets a follow-up 6 days later (“Follow up on the quote”)."],
    ["proposal","Sending this moves the project forward to Quote sent, holds the date for the service's hold days and sets a follow-up 6 days later (“Follow up on the quote”)."],
    ["proposal-follow-up","Sending this sets a follow-up 7 days later (“Last check-in on the quote”)."],
    ["contract-deposit","Sending this moves the project forward to Booked and sets a follow-up 3 days later (“Check the agreement and retainer came in”)."],
    ["payment-reminder","Sending this leaves the project as it is."],
    ["booking-welcome","Sending this moves the project forward to Contract signed and clears a follow-up an earlier stage set (not one you set yourself)."],
    ["next-session","Sending this leaves the project as it is."],
    ["planning-kickoff","Sending this moves the project forward to Planning and sets a follow-up 7 days later (“Check the questionnaire came back”)."],
    ["questionnaire-reminder","Sending this sets a follow-up 5 days later (“Check the questionnaire came back”)."],
    ["timeline-details","Sending this moves the project forward to Scheduled."],
    ["week-of","Sending this moves the project forward to Scheduled."],
    ["post-shoot-thank-you","Sending this moves the project forward to Editing."],
    ["sneak-peek","Sending this moves the project forward to Editing."],
    ["gallery-delivery","Sending this moves the project forward to Delivered."],
    ["prints-albums","Sending this leaves the project as it is."],
    ["review-request","Sending this moves the project forward to Complete and sets a follow-up for 11 months after the event, if that's still ahead (“Anniversary email”)."],
    ["referral-ask","Sending this leaves the project as it is."],
    ["anniversary","Sending this leaves the project as it is."],
    ["re-engagement","Sending this sets a follow-up 7 days later (“Last check-in, then close the lead”)."],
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
    "Sending this sets a follow-up 1 day later (“Check in”).",
  );
  expect(templateEffectsLine({ closesAs: "lost", followUp: { days: 3, note: "x" }, holdsDate: true })).toBe(
    "Sending this closes the project as Lost and clears its follow-up and date hold.",
  );
  // Clearing an earlier follow-up only comes with a move forward, and not
  // with a follow-up of its own, which replaces the old one.
  expect(templateEffectsLine({ settlesFollowUp: true })).toBe("Sending this leaves the project as it is.");
  expect(
    templateEffectsLine({ advancesTo: "planning", settlesFollowUp: true, followUp: { days: 3, note: "Check" } }),
  ).toBe("Sending this moves the project forward to Planning and sets a follow-up 3 days later (“Check”).");
  expect(templateEffectsLine({ followUp: { monthsAfterEvent: 1, note: "Hello" } })).toBe(
    "Sending this sets a follow-up for 1 month after the event, if that's still ahead (“Hello”).",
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
  // value (the gallery email's review ask, only on a booking's review session).
  const ask = "Prints?\n\nA few words:\n{{galleryReviewUrl}}\n\nThank you";
  expect(fillTemplate(ask, {})).toBe("Prints?\n\nThank you");
  expect(fillTemplate(ask, { galleryReviewUrl: "https://g" })).toBe("Prints?\n\nA few words:\nhttps://g\n\nThank you");
});

test("every email before the shoot asks for the questionnaire while it isn't back, on a line of its own", () => {
  const optional = new Set<string>(OPTIONAL_TOKENS);
  for (const t of EMAIL_TEMPLATES) {
    // Optional tokens only ever stand alone on a line.
    for (const line of t.body.split("\n")) {
      for (const [, name] of line.matchAll(/\{\{(\w+)\}\}/g)) {
        if (optional.has(name)) expect(line.trim(), `${t.id}: {{${name}}} alone on its line`).toBe(`{{${name}}}`);
      }
    }
    const beforeShoot = CLIENT_STATUS_FLOW.includes(t.stage as never) && statusRank(t.stage) < statusRank("shot");
    const carriesLink = t.body.includes("{{questionnaireUrl}}");
    const nudges = t.body.includes("{{questionnaireNudge}}");
    if (beforeShoot && !t.closesAs && !carriesLink) expect(nudges, `${t.id} asks for the questionnaire`).toBe(true);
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
  expect(template("re-engagement").body).not.toContain("{{bookingUrl}}");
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
    retainerPercent: "30",
    holdUntil: "December 20, 2026",
    paymentMethod: "Zelle",
    paymentInstructions: "Pay by Zelle.",
    questionnaireNudge: keyed ? KEYED_NUDGE : UNKEYED_NUDGE,
    questionnaireLead: keyed ? "It's already filled in with what I have:" : "Here it is:",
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
    ["planning-kickoff", "\nOnce it's in, you can grab a time to plan the day together:\n{{planningCallUrl}}\n"],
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
  ];
  for (const t of EMAIL_TEMPLATES) {
    for (const old of replaced) expect(t.body, `${t.id} still says "${old}"`).not.toContain(old);
  }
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
  expect(
    sampleGalleryFor({ slug: "wedding-films" }, [{ slug: "films", serviceSlug: "wedding-films", images: [], videos: [{}] } as never]),
  ).toBe(`${SITE_URL}/portfolio/films`);
  expect(sampleGalleryFor(undefined, [withImages])).toBeUndefined();
});

// ── A booking's sessions ──
//
// The short welcome to a session added after the booking welcome went out
// (next-session, for a booking's sessions alone), and the gallery email's
// review ask, which goes only where the review is asked: on a one-off, and on
// a booking's review session (the asks go once per booking).

test("next-session: the approved words, for a booking's sessions alone, moving nothing and following every rule the other templates do", () => {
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
      "Your {{serviceNoun}} on {{eventDate}} is on my calendar, as part of your booking with me.",
      "{{questionnaireNudge}}",
      "Everything for your booking is in one place, this session included:\n{{portalUrl}}",
      "Feel free to reply anytime with questions.",
      "Julian",
    ].join("\n\n"),
  );

  // It moves nothing, wherever the session stands, and says so.
  for (const status of ["contract-signed", "planning", "scheduled"]) {
    expect(plan("next-session", { status, followUpAt: "2026-12-01", followUpNote: "Check in" }), status).toEqual({});
  }
  expect(planEffectsLine(plan("next-session", { status: "contract-signed" }))).toBe("");
  expect(templateEffectsLine(t)).toBe("Sending this leaves the project as it is.");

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
    expect(text).toMatch(/^Hi Avery,\n\nYour wedding on June 12, 2027 is on my calendar, as part of your booking with me\.\n\n/);
    expect(text).toContain(
      `\n\nEverything for your booking is in one place, this session included:\nYour client portal: ${linkAddress("portalUrl")}\n\n`,
    );
    expect(unfilledParts(text)).toEqual([]);
    expect(text).not.toMatch(/[;!—]/);
  }
  expect(filledSubject(t.subject)).toBe("Your wedding is on the calendar");

  // With the questionnaire back, its line goes alone.
  const back = textOf(parseRich(filledBody(t.body, { ...allTokens(), questionnaireNudge: undefined })));
  expect(back).toContain("as part of your booking with me.\n\nEverything for your booking is in one place");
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
  expect(text).toContain(`${PRINTS}\n\n${ASK}\nA short review: ${linkAddress("reviewUrl")}\n\nThank you,\nJulian`);

  // Where it isn't asked: the paragraph goes whole, with no blank line left
  // behind, and the prints line before it stays.
  const notAsked = parseRich(filledBody(body, { ...allTokens(), galleryReviewUrl: undefined }));
  const rest = textOf(notAsked);
  expect(rest).not.toContain("a few words from you");
  expect(rest).toContain(`${PRINTS}\n\nThank you,\nJulian`);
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
    retainerPercent: "30",
    invoiceUrl: "https://i.example",
    portalUrl: "https://p.example",
  };
  const opening =
    "Hi Avery,\n\nThat's great news. I'm really glad you'd like to go ahead! Two quick things to reserve your date:\n\n" +
    "Sign here: https://c.example\nPay the 30% retainer: https://i.example\n";
  const portal =
    "\nOnce both are in, the date is yours and we can start planning. You'll find everything in one place as we go:\nhttps://p.example\n";
  const closing = "\nIf anything comes up, just let me know!\n\nJulian";
  expect(fillTemplate(body, plain)).toBe(`${opening}${portal}${closing}`);
  expect(fillTemplate(body, { ...plain, paymentInstructions: "Pay by Zelle.", questionnaireNudge: "Fill it in: https://q.example" })).toBe(
    `${opening}Pay by Zelle.\n${portal}\nFill it in: https://q.example\n${closing}`,
  );
});

test("the gallery email asks for the review on a one-off and on a booking's review session, never on a session before it", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const review = siteSettingsFallback.googleProfileUrl!;
  const panel = page.locator("#compose");
  const gallery = async (id: string) => {
    await page.goto(`/admin/projects/${id}?compose=gallery-delivery`);
    const body = await editor(panel, "Email body");
    await expect.poll(async () => (await richText(body)).includes(PRINTS)).toBe(true);
    return { text: await richText(body), links: await richLinks(body) };
  };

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
  expect(early.text).toContain(`${PRINTS}\n\nThank you,\nJulian`);
  expect(early.links.map((l) => l.href)).not.toContain(review);

  // The wedding's, the review session as its gallery goes out: the ask, linked.
  const last = await gallery(wedding.id);
  expect(last.text).toContain(`${PRINTS}\n\n${ASK}\nA short review: ${review}\n\nThank you,`);
  expect(last.links).toContainEqual({ words: "A short review", href: review });

  // A one-off always asks.
  const single = await createProject(adminRequest, "Gallery one-off", { eventDate: "2027-06-12" });
  await patchProject(single.id, { status: "editing" });
  const alone = await gallery(single.id);
  expect(alone.links).toContainEqual({ words: "A short review", href: review });
  expect(alone.text).toContain(`${ASK}\nA short review: ${review}`);
});
