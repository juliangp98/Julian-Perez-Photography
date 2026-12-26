import { randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { formKeyFor } from "./support/auth-secret";
import { test, expect, hasTestStore, type FakeCall, type Fakes } from "./support/fixtures";
import { bookingMoney, engagementAndWedding, newBooking } from "./support/bookings";
import { PHONE } from "./support/phone";
import {
  addMessage,
  clearSetting,
  freeDay,
  newProject,
  patchMessage,
  patchProject,
  putSetting,
  readMessage,
  readProject,
  seedSummary,
  stampedAddress,
  testStore,
} from "./support/test-store";
import { seedEmailInquiry } from "./support/inbound";
import { opened, openComposeBar, rowOn, SEND_WAIT } from "./support/thread";
import { editor, replaceInRich, richText, writeRich } from "./support/rich-text";
import { formatEventDate, formatHumanDate, shiftDay, studioToday } from "../../src/lib/field-format";
import { neutraliseLinks } from "../../src/lib/linkify";
import { missingColumn } from "../../src/lib/missing-column";
import { parseDraft } from "../../src/lib/ai/draft-reply";
import { portfolioLines, services, turnaroundLine } from "../../src/lib/services-data";
import { SITE_URL, siteSettingsFallback } from "../../src/lib/site-settings-data";
import { EMAIL_TEMPLATES, FILM_NEXT, fillTemplate } from "../../src/lib/email/email-pipeline";
import { GMAIL_AUTOMATIC_DETAIL } from "../../src/lib/email/gmail-match";
import { linkNode, serializeRich } from "../../src/lib/rich-text";
import { cutMarked, linkRegistry, markLinks, registerOwnLinks, resolveDraft, type OwnLinks } from "../../src/lib/email/link-markers";
import { LINK_WORDS } from "../../src/lib/labels";
import { SURPRISE_TIP, outfitLine } from "../../src/lib/what-to-wear";

// AI email drafting (/api/admin/draft-email). On a project the owner asks for
// a draft from a pipeline template, or with none, a reply in the
// conversation; the route returns it for him to review (it never sends). The
// draft reads the whole project at the client tier: the facts and links, the
// client's side of the discovery call with his action items as guidance, the
// questionnaire or its link, the conversation as the client sees it (with
// Julian's emails from Gmail that reached them), an open invoice, and the
// portfolio. These specs read what the stand-in AI provider
// was sent. A reply goes under the conversation's subject, and while the
// couple's newest email is held it waits for the owner to check it (the
// answer naming whoever sent it), unless a template or a steer says what to
// write. The conversation is the couple's: the partner's lines are labelled
// as theirs from the record, never by their address, and a reply to the
// partner's message says so. A partner taken off is no longer one of the
// couple, so their writing leaves the draft. With someone in Cc (`cc: true`),
// the form links carry no key and the questionnaire lines don't promise a
// filled-in form.
//
// Links reach the model as markers ("[[proposal]]"), each listed with the
// words it reads as, and never as addresses; addresses Julian wrote (the
// steer, the plan, the payment line) are numbered link-1 to link-8, named by
// their host. Nothing the client wrote can form a marker. The answer comes
// back as cleaned HTML (`bodyHtml`) with its text (`body`): each offered
// marker a named link, a capital where a line, a sentence or the subject
// starts, and anything else ("[[unknown]]", an address it wasn't given)
// "[link]", which Compose won't send. A project's films are markers too: the
// highlight film and a single full film by their kind, several full films each
// by its name.
//
// Before they're booked, the draft is told whether their date is free or
// taken, never whose project has it.
//
// On a booking's session the conversation is the booking's one conversation,
// each line naming its session, while the inquiry's wait and a held email
// stay the session's own.
//
// An answer with nothing in it, or one the cleaner refuses, is no draft, with a
// reason that says which. In Compose a draft that didn't come says so once,
// under its own button, and changes nothing that's there, and a send whose
// answer never came says it may have gone, since sending it again as it is
// can't send it twice.
//
// No project has the id "p1", so a well-formed signed-in request is accepted
// but no-ops (`drafted: false`) without calling a provider.

// The user prompt of each chat request made since `since` calls.
const promptsSince = async (fakes: { calls: (p: "ai") => Promise<FakeCall[]> }, since: number) =>
  (await fakes.calls("ai"))
    .slice(since)
    .filter((c) => c.path === "/chat/completions")
    .map((c) => {
      const messages = (c.body?.messages ?? []) as { role: string; content: string }[];
      return messages.find((m) => m.role === "user")?.content ?? "";
    });

const draft = (request: APIRequestContext, data: Record<string, unknown>) =>
  request.post("/api/admin/draft-email", { data });

const REPLY = "Subject: A note\n\nHi,\n\nThanks for the details.\n\nJulian";

// The rule a reply to the partner's message carries.
const PARTNER_RULE =
  "This email goes to the client and the partner both; answer the partner's points as theirs, not the client's.";

// Every request body sent to the AI provider since `since` calls, as one text.
const sentSince = async (fakes: { calls: (p: "ai") => Promise<FakeCall[]> }, since: number) =>
  JSON.stringify((await fakes.calls("ai")).slice(since).map((c) => c.body));

// The drafter's voice samples are the newest of Julian's sent mail on any
// project, and specs running at the same time in other CI shards send mail
// of their own. A test about which rows become samples dates its own an hour
// ahead while the draft is asked for, so nothing sent meanwhile comes first,
// and puts their times back after. It drafts a reply, with no template, since
// mail sent from the same template would come before it.
async function asNewest<T>(rowIds: string[], run: () => Promise<T>): Promise<T> {
  const kept = await Promise.all(rowIds.map(async (id) => ({ id, sentAt: (await readMessage(id, "sent_at"))?.sent_at })));
  const ahead = new Date(Date.now() + 3_600_000).toISOString();
  for (const id of rowIds) await patchMessage(id, { sent_at: ahead });
  try {
    return await run();
  } finally {
    for (const { id, sentAt } of kept) await patchMessage(id, { sent_at: sentAt });
  }
}

// A prompt's voice samples, and a prompt without them: Julian's mail to
// other clients may carry any template's wording, so a check that a phrase is
// absent reads the rest.
const SAMPLES = /Emails Julian actually sent other clients, closest in kind first[\s\S]*?(?=\nRules for this draft:)/;
const samplesOf = (prompt: string) => prompt.match(SAMPLES)?.[0] ?? "";
const withoutSamples = (prompt: string) => prompt.replace(SAMPLES, "");

// The conversation's lines in a prompt, without the message being answered,
// which has a heading of its own.
const conversationOf = (prompt: string) =>
  prompt.match(/The conversation so far, oldest first:\n"""\n([\s\S]*?)\n"""/)?.[1] ?? "";

// What the route answers: no draft (with a reason, for a reply), or the
// draft's subject, its text and its cleaned HTML.
type Drafted = { ok: boolean; drafted: boolean; reason?: string; subject?: string; body?: string; bodyHtml?: string };

const ask = async (request: APIRequestContext, data: Record<string, unknown>): Promise<Drafted> => {
  const res = await draft(request, data);
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()) as Drafted;
};

// A link as the draft's HTML writes it (the canonical form the cleaner keeps).
const anchor = (href: string, words: string) => serializeRich([linkNode(href, words)]);

const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

// How often a piece of text appears.
const count = (text: string | undefined, piece: string) => (text ?? "").split(piece).length - 1;

// A marker left whole and nothing else: no "[[" opens anything but one.
const BROKEN_MARKER = /\[\[(?![A-Za-z0-9][A-Za-z0-9-]*\]\])/;

// Compose's send of a draft as it stands: refused, with nothing sent, while
// "[link]" or another "[…]" is left to fill in. The project has no thread
// yet, so the draft's own subject is the one typed.
async function expectSendBlocked(request: APIRequestContext, projectId: string, d: Drafted) {
  const res = await request.post("/api/admin/send-email", {
    data: { projectId, subject: d.subject, bodyHtml: d.bodyHtml, idempotencyKey: randomUUID() },
  });
  expect(res.status()).toBe(422);
  expect((await res.json()).error).toMatch(/^Fill these in first: .*\[link\]/);
}

test("draft-email: rejects an unauthenticated request", async ({ request }) => {
  const res = await request.post("/api/admin/draft-email", {
    headers: { "x-forwarded-for": "10.99.9.1" },
    data: { projectId: "p1", templateId: "gallery-delivery" },
  });
  expect(res.status()).toBe(401);
});

test("draft-email: a steer over 600 characters is refused when signed in", async ({ adminRequest: request }) => {
  // A schema violation (400), proving the session was accepted (otherwise 401).
  const res = await draft(request, { projectId: "p1", templateId: "gallery-delivery", instructions: "x".repeat(601) });
  expect(res.status()).toBe(400);
  const ok = await draft(request, { projectId: "p1", templateId: "gallery-delivery", instructions: "x".repeat(600) });
  expect(ok.status()).toBe(200);
});

test("draft-email: rejects an unknown template when signed in", async ({ adminRequest: request }) => {
  const res = await draft(request, { projectId: "p1", templateId: "not-a-real-template" });
  expect(res.status()).toBe(400);
});

test("draft-email: no project, no draft, with a template or without", async ({ adminRequest: request }) => {
  for (const data of [{ templateId: "gallery-delivery", instructions: "warmer tone" }, {}]) {
    const res = await draft(request, { projectId: "p1", ...data });
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ ok: true, drafted: false });
  }
});

test("draft-email: only addresses the model was given survive", () => {
  const allowed = ["https://site.example/portfolio/weddings", "https://site.example/portal/projects/1"];
  expect(
    neutraliseLinks(
      "See https://site.example/portfolio/weddings. Or https://other.example/x, and https://site.example/portal/projects/1).",
      allowed,
    ),
  ).toBe("See https://site.example/portfolio/weddings. Or [link], and https://site.example/portal/projects/1).");
  expect(neutraliseLinks("No links here.", allowed)).toBe("No links here.");
  // A link the model lengthened is a different link.
  expect(neutraliseLinks("https://site.example/portal/projects/1/x", allowed)).toBe("[link]");
});

// The payment line comes from the shared site settings, so no project can
// seed one; the drafter's steps are run here in its order: each address
// marked, the line cut to its 300 characters (the drafter's CAP.payment),
// then the markers left numbered.
test("draft-email: a payment line with an address across its 300-character cut keeps a whole marker that resolves to the full address", () => {
  const registry = linkRegistry({});
  const own: OwnLinks = new Map();
  const address = `https://pay.example/${"q".repeat(80)}`;
  const payment = `${"Pay by bank transfer. ".repeat(13).slice(0, 280)} ${address} thanks`;
  expect(payment.indexOf(address)).toBeLessThan(300);
  expect(payment.indexOf(address) + address.length).toBeGreaterThan(300);
  const [line] = registerOwnLinks([cutMarked(markLinks(payment, registry, own), 300)], registry, own, { cap: 8 });
  expect(line.endsWith(" [[link-1]] thanks")).toBe(true);
  expect(line).not.toMatch(BROKEN_MARKER);
  expect(registry.get("link-1")).toEqual({ href: address, words: "pay.example", keepCase: true });
  const { html } = resolveDraft("You can pay here: [[link-1]]", registry, ["link-1"]);
  expect(html).toBe(`<p>You can pay here: ${anchor(address, "pay.example")}</p>`);
});

test("draft-email: the answer's subject is read however it's marked", () => {
  expect(parseDraft("Subject: Hello\n\nHi,\n\nBody.", "Fallback")).toEqual({ subject: "Hello", body: "Hi,\n\nBody." });
  expect(parseDraft("Here's the email:\n\n**Subject:** Hello\n\nHi,", "Fallback")).toEqual({ subject: "Hello", body: "Hi," });
  expect(parseDraft("**Subject**: *Hello*\r\n\r\nHi,", "Fallback")).toEqual({ subject: "Hello", body: "Hi," });
  // No subject line, or one with nothing after it: the fallback, and the whole text.
  expect(parseDraft("Hi,\n\nBody.", "Fallback")).toEqual({ subject: "Fallback", body: "Hi,\n\nBody." });
  expect(parseDraft("Subject: Hello", "Fallback")).toEqual({ subject: "Fallback", body: "Subject: Hello" });
});

test("draft-email: the portfolio a draft may link, and the service's turnaround", () => {
  const page = (slug: string, images: number, hidden = false) => ({ slug, title: slug, hidden, images: Array(images).fill({}), videos: [] });
  const pages = [page("weddings", 2), page("empty", 0), page("secret", 3, true), ...["a", "b", "c", "d", "e", "f"].map((x) => page(x, 1))];
  // The sample gallery first, then up to five pages with work on them.
  expect(portfolioLines(pages as never, `${SITE_URL}/portfolio/weddings`, 5)).toEqual([
    `A sample gallery for this service: ${SITE_URL}/portfolio/weddings`,
    ...["a", "b", "c", "d", "e"].map((x) => `${x}: ${SITE_URL}/portfolio/${x}`),
  ]);
  expect(portfolioLines(pages as never, undefined, 2)).toEqual([
    `weddings: ${SITE_URL}/portfolio/weddings`,
    `a: ${SITE_URL}/portfolio/a`,
  ]);
  expect(turnaroundLine({ turnaroundDays: 42 })).toBe("Gallery turnaround: 42 days after the shoot.");
  expect(turnaroundLine({ slug: "weddings", turnaroundDays: 42 })).toBe("Gallery turnaround: 42 days after the shoot.");
  expect(turnaroundLine({ slug: "wedding-films", turnaroundDays: 60 })).toBe("Film turnaround: 60 days after the shoot.");
  expect(turnaroundLine({ turnaroundDays: 0 })).toBeUndefined();
  expect(turnaroundLine(undefined)).toBeUndefined();
});

test("draft-email: a column the store doesn't have yet is recognised by name", () => {
  const read = { code: "42703", message: "column client_messages.ai_drafted does not exist" };
  const write = { code: "PGRST204", message: "Could not find the 'ai_drafted' column of 'client_messages' in the schema cache" };
  expect(missingColumn(read, /\bai_drafted\b/)).toBe(true);
  expect(missingColumn(write, /\bai_drafted\b/)).toBe(true);
  // Another column, another error, or none.
  expect(missingColumn(read, /\btemplate\b/)).toBe(false);
  expect(missingColumn({ code: "23505", message: "ai_drafted" }, /\bai_drafted\b/)).toBe(false);
  expect(missingColumn(null, /\bai_drafted\b/)).toBe(false);
});

test.describe("with the test store", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  test("the model gets the questionnaire as its marker, never the client's email, phone or a link's address, and the draft links the keyed address, its key once, as it does that address written out", async ({
    adminRequest: request,
    fakes,
    baseURL,
  }) => {
    const email = `e2e-draft-${Date.now()}@example.com`;
    const created = await request.post("/api/admin/create-project", {
      data: { email, clientName: "E2E Draft", phone: "(703) 555-0142", serviceType: "weddings", force: true },
    });
    const { id } = await created.json();
    const key = formKeyFor(id);
    const bare = `${baseURL}/questionnaire/weddings?project=${id}`;
    const keyed = `${bare}&key=${key}`;

    // The model answers with the questionnaire's marker, as it was given it.
    await fakes.script({ replies: ["Subject: Planning your wedding\n\nHi,\n\nThe questionnaire is here: [[questionnaire]]\n\nJulian"] });
    const drafted = await ask(request, { projectId: id, templateId: "planning-kickoff" });
    expect(drafted.drafted).toBe(true);

    // What went to the provider: the marker with its words, and no address of
    // the form's (keyed or not) or any of the contact details.
    const sent = JSON.stringify((await fakes.calls("ai")).map((c) => c.body));
    expect(sent).toContain('- [[questionnaire]] reads \\"the planning questionnaire\\"');
    expect(sent).not.toContain(`project=${id}`);
    expect(sent).not.toContain("key=");
    expect(sent).not.toContain(email);
    expect(sent).not.toContain(encodeURIComponent(email));
    expect(sent).not.toContain("555-0142");
    expect(sent).not.toContain("5550142");

    // What comes back to Compose: the questionnaire named, linked to the keyed
    // address, which opens the form with their details, and still carries
    // none of them.
    expect(drafted.bodyHtml).toBe(
      `<p>Hi,</p><p>The questionnaire is here: ${anchor(keyed, LINK_WORDS.questionnaire)}</p><p>Julian</p>`,
    );
    expect(drafted.body).toBe(`Hi,\n\nThe questionnaire is here: ${LINK_WORDS.questionnaire} (${keyed})\n\nJulian`);
    expect(count(drafted.body, "key=")).toBe(1);
    expect(count(drafted.bodyHtml, "key=")).toBe(1);
    expect(drafted.body).not.toContain(encodeURIComponent(email));

    // The questionnaire line in a template the client gets before the shoot
    // carries the marker too.
    await fakes.script({
      replies: ["Subject: Your wedding inquiry\n\nHi,\n\nThere's one thing that helps me prepare: [[questionnaire]]\n\nJulian"],
    });
    let before = (await fakes.calls("ai")).length;
    const replied = await ask(request, { projectId: id, templateId: "inquiry-reply" });
    const asked = JSON.stringify((await fakes.calls("ai")).slice(before).map((c) => c.body));
    expect(asked).toContain("there's one thing that helps me prepare, and it's already filled in with what I have: [[questionnaire]]");
    expect(asked).not.toContain("key=");
    expect(replied.bodyHtml).toContain(anchor(keyed, LINK_WORDS.questionnaire));
    expect(count(replied.bodyHtml, "key=")).toBe(1);

    // The keyed address written out (the model never sees it, but may echo a
    // paste) is one link showing itself, its key once.
    await fakes.script({ replies: [`Subject: The form\n\nHi,\n\nHere it is: ${keyed}\n\nJulian`] });
    before = (await fakes.calls("ai")).length;
    const raw = await ask(request, { projectId: id, templateId: "planning-kickoff" });
    expect(raw.bodyHtml).toBe(`<p>Hi,</p><p>Here it is: ${anchor(keyed, keyed)}</p><p>Julian</p>`);
    expect(raw.body).toBe(`Hi,\n\nHere it is: ${keyed}\n\nJulian`);
    expect(count(raw.body, "key=")).toBe(1);
    expect(await sentSince(fakes, before)).not.toContain("key=");
  });

  test("what the client said on the call shapes the draft; Julian's own notes and the budget never reach it", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "Draft call");
    await patchProject(p.id, {
      status: "in-conversation",
      budget: "$9,871",
      referral: "venue",
      inquiry_message: "INQUIRY-SENTINEL We'd love a candid wedding. Call me on 703-555-0187.",
      calls: {
        discovery: {
          answers: { "warm-open.how-met": "ANSWER-SENTINEL" },
          notes: "NOTES-SENTINEL raw jottings",
          summary: {
            background: "BACKGROUND-SENTINEL met through a friend",
            event: "EVENT-SENTINEL a fall vineyard day",
            priorities: "PRIORITIES-SENTINEL candid moments",
            logistics: "LOGISTICS-SENTINEL budget is tight",
            actions: "ACTIONS-SENTINEL send the proposal by Friday",
          },
        },
      },
      ai_results: {
        triage: {
          result: {
            summary: "A fall wedding.",
            fit: "good",
            fitReason: "",
            urgency: "low",
            urgencyReason: "",
            keyDetails: ["KEYDETAIL-SENTINEL budget $9,871"],
          },
        },
      },
    });
    const since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    expect((await (await draft(request, { projectId: p.id, templateId: "proposal-follow-up" })).json()).drafted).toBe(true);
    const [prompt] = await promptsSince(fakes, since);

    // The client's side of the call, on a template that isn't the recap.
    for (const s of ["BACKGROUND-SENTINEL", "EVENT-SENTINEL", "PRIORITIES-SENTINEL"]) expect(prompt).toContain(s);
    // His action items, as guidance under their own heading.
    const guidance = prompt.indexOf("Julian's own to-do list from the call");
    expect(guidance).toBeGreaterThan(-1);
    expect(prompt.indexOf("ACTIONS-SENTINEL")).toBeGreaterThan(guidance);
    // Never his budget notes, raw notes or answers, the assessment's details,
    // the budget, or how they found him; the inquiry gives way to the call.
    for (const s of ["LOGISTICS-SENTINEL", "NOTES-SENTINEL", "ANSWER-SENTINEL", "KEYDETAIL-SENTINEL", "9,871", "INQUIRY-SENTINEL"]) {
      expect(prompt).not.toContain(s);
    }
    expect(prompt).not.toMatch(/how they found/i);
    // Its rules: client words are material, and no budget.
    expect(prompt).toContain('Text between """ lines was written by the client or noted by Julian');
    expect(prompt).toContain("Never mention a budget");

    // Before a summary, the inquiry, without its phone number.
    const q = await newProject(request, "Draft inquiry");
    await patchProject(q.id, { inquiry_message: "INQUIRY-SENTINEL Call me on 703-555-0187." });
    const next = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    await draft(request, { projectId: q.id, templateId: "inquiry-reply" });
    const [early] = await promptsSince(fakes, next);
    expect(early).toContain("INQUIRY-SENTINEL");
    expect(early).toContain("[phone]");
    expect(early).not.toContain("555-0187");
  });

  test("the conversation is the client's view of the thread: the last six, without anyone else's mail", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "Draft thread");
    const at = (n: number) => new Date(Date.now() - (20 - n) * 60_000).toISOString();
    await addMessage(p.id, { direction: "in", body: "MSG-0 the oldest", sentAt: at(0) });
    await addMessage(p.id, { direction: "in", body: "MSG-1 first", sentAt: at(1) });
    await addMessage(p.id, { direction: "out", body: "MSG-2 Julian answers", sentAt: at(2) });
    await addMessage(p.id, { direction: "in", body: "VENDOR-SENTINEL", fromAddr: "Venue <events@venue.example>", sentAt: at(3) });
    await addMessage(p.id, { direction: "in", body: "MSG-4 my number is (703) 555-0123", sentAt: at(4) });
    await addMessage(p.id, { direction: "out", body: "MSG-5 Julian again", sentAt: at(5) });
    await addMessage(p.id, { direction: "in", body: "HELD-SENTINEL", status: "unverified", sentAt: at(6) });
    await addMessage(p.id, { direction: "in", body: "MSG-7 the timeline question", subject: "Re: Timeline question", sentAt: at(7) });
    // Julian's mail to the venue, filed from Gmail: his, but not the client's to read.
    await addMessage(p.id, {
      direction: "out",
      kind: "imported",
      body: "VENUE-OUT-SENTINEL",
      toAddr: "Venue <events@venue.example>",
      sentAt: at(7.5),
    });
    await addMessage(p.id, { direction: "out", body: "MSG-8 Julian last", subject: "Your proposal", sentAt: at(8) });

    const since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    await draft(request, { projectId: p.id, templateId: "proposal-follow-up" });
    const [prompt] = await promptsSince(fakes, since);
    for (const s of ["MSG-1", "MSG-2", "MSG-4", "MSG-5", "MSG-7", "MSG-8"]) expect(prompt).toContain(s);
    for (const s of ["MSG-0", "VENDOR-SENTINEL", "HELD-SENTINEL", "VENUE-OUT-SENTINEL", "555-0123"]) {
      expect(prompt).not.toContain(s);
    }
    expect(prompt).toContain("Client: MSG-1");
    expect(prompt).toContain("Julian: MSG-2");
    // Julian wrote last, so the template answers nothing in particular.
    expect(prompt).not.toContain("The client's message being answered");

    // Julian has answered: a plain reply needs a steer or a template.
    let next = (await fakes.calls("ai")).length;
    expect(await (await draft(request, { projectId: p.id })).json()).toEqual({ ok: true, drafted: false, reason: "answered" });
    // With a steer, a follow-up in the conversation, under its subject.
    await fakes.script({ replies: ["Subject: Something new\n\nHi,\n\nOne more thing.\n\nJulian"] });
    const followUp = await (await draft(request, { projectId: p.id, instructions: "Mention the second shooter" })).json();
    expect(followUp).toMatchObject({ drafted: true, subject: "Re: Your proposal" });
    let [plain] = await promptsSince(fakes, next);
    expect(plain).toContain("There's no message of theirs to answer.");
    expect(plain).not.toContain("The client's message being answered");

    // The client writes again, under a subject of their own: a plain reply
    // answers that message, and stays under the conversation's subject
    // whatever the client or the model wrote.
    await addMessage(p.id, { direction: "in", body: "MSG-9 one more question", subject: "Re: Timeline question, call 703-555-0144", sentAt: at(9) });
    next = (await fakes.calls("ai")).length;
    await fakes.script({ replies: ["Subject: A brand new subject\n\nHi,\n\nHappy to walk through the timeline.\n\nJulian"] });
    const replied = await (await draft(request, { projectId: p.id })).json();
    expect(replied).toMatchObject({ drafted: true, subject: "Re: Your proposal" });
    expect(replied.body).toContain("Happy to walk through the timeline.");
    [plain] = await promptsSince(fakes, next);
    expect(plain).toContain("Write a reply in the ongoing conversation");
    // The client's subject never goes to the model (it may carry a number).
    expect(plain).not.toContain("Timeline question");
    expect(plain).not.toContain("555-0144");
    expect(plain).toMatch(/The client's message being answered:\n"""\nMSG-9 one more question\n"""/);
    expect(plain).not.toContain("Here is the template");
  });

  test("a plain reply to a repeat inquiry is under the project's name, and a new inquiry has its own template", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "Draft repeat");
    await patchProject(p.id, { inquiry_message: "Our first inquiry." });
    expect(await (await draft(request, { projectId: p.id })).json()).toEqual({ ok: true, drafted: false, reason: "inquiry" });

    await addMessage(p.id, { direction: "in", kind: "inquiry", subject: "New inquiry: weddings", body: "Could we add an engagement session?" });
    await fakes.script({ replies: [REPLY] });
    const replied = await (await draft(request, { projectId: p.id })).json();
    expect(replied).toMatchObject({ drafted: true, subject: `Re: ${p.name}'s Wedding` });
  });

  // The email that started an emailed inquiry is the inquiry, not a message
  // of theirs to answer: a plain reply waits for the inquiry's own template,
  // and a steered one goes under their email's subject.
  test("on an emailed inquiry, a plain reply takes the inquiry's path, and a steered one answers nothing under their email's subject", async ({
    adminRequest: request,
    fakes,
  }) => {
    const x = await seedEmailInquiry(request, "Draft emailed inquiry");
    const since = (await fakes.calls("ai")).length;
    expect(await (await draft(request, { projectId: x.id })).json()).toEqual({ ok: true, drafted: false, reason: "inquiry" });
    expect(await promptsSince(fakes, since)).toEqual([]);

    await fakes.script({ replies: [REPLY] });
    const steered = await (await draft(request, { projectId: x.id, instructions: "Offer a call this week" })).json();
    expect(steered).toMatchObject({ drafted: true, subject: "Re: Wedding photography" });
    const [prompt] = await promptsSince(fakes, since);
    expect(prompt).toContain("There's no message of theirs to answer.");
    expect(prompt).not.toContain("The client's message being answered");

    await fakes.script({ replies: [REPLY] });
    expect((await (await draft(request, { projectId: x.id, templateId: "inquiry-reply" })).json()).drafted).toBe(true);
  });

  test("a plain reply with nothing to answer isn't drafted, unless Julian steers it", async ({ adminRequest: request, fakes }) => {
    const p = await newProject(request, "Draft nothing");
    const since = (await fakes.calls("ai")).length;
    expect(await (await draft(request, { projectId: p.id })).json()).toEqual({
      ok: true,
      drafted: false,
      reason: "nothing-to-answer",
    });
    expect(await promptsSince(fakes, since)).toEqual([]);

    await fakes.script({ replies: [REPLY] });
    const steered = await (await draft(request, { projectId: p.id, instructions: "Check in about the date" })).json();
    expect(steered.drafted).toBe(true);
    const [prompt] = await promptsSince(fakes, since);
    expect(prompt).toContain("Julian's steer for this draft: Check in about the date");
  });

  test("the questionnaire: its link's marker while it isn't back, its answers once it is", async ({ adminRequest: request, fakes, baseURL }) => {
    const p = await newProject(request, "Draft questionnaire");
    const bare = `${baseURL}/questionnaire/weddings?project=${p.id}`;
    let since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    await draft(request, { projectId: p.id, templateId: "proposal-follow-up" });
    let [prompt] = await promptsSince(fakes, since);
    expect(prompt).toContain(
      `Planning questionnaire: not back yet. Its link:\n- [[questionnaire]] reads "${LINK_WORDS.questionnaire}"`,
    );
    expect(prompt).not.toContain(bare);
    expect(prompt).toContain("ask for the questionnaire once, briefly");

    // An email that closes the project doesn't ask.
    since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    await draft(request, { projectId: p.id, templateId: "not-available" });
    [prompt] = await promptsSince(fakes, since);
    expect(prompt).not.toContain("Planning questionnaire");

    // Back: the answers, without contact details or how they found Julian.
    await patchProject(p.id, {
      questionnaire_snapshot: JSON.stringify({
        fullName: "E2E Draft questionnaire",
        email: "e2e-q-contact@example.com",
        phone: "(703) 555-0177",
        referral: "REFERRAL-SENTINEL",
        gettingReady: "ANSWERS-SENTINEL at the hotel",
      }),
    });
    since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    await draft(request, { projectId: p.id, templateId: "proposal-follow-up" });
    [prompt] = await promptsSince(fakes, since);
    expect(prompt).toContain("Planning questionnaire: back. Don't ask for it again.");
    expect(prompt).toContain("ANSWERS-SENTINEL");
    for (const s of ["REFERRAL-SENTINEL", "e2e-q-contact@example.com", "555-0177", "not back yet"]) {
      expect(prompt).not.toContain(s);
    }

    // Nor does the kickoff's guide, which goes straight to the call.
    since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    await draft(request, { projectId: p.id, templateId: "planning-kickoff" });
    [prompt] = await promptsSince(fakes, since);
    expect(prompt).toContain("You can grab a time to plan the day together here:");
    expect(withoutSamples(prompt)).not.toContain("could you fill out a form for me?");
    expect(prompt).not.toContain("[[questionnaire]]");
  });

  test("the date: the draft hears it's free, or taken but never by whom, and nothing of it once they're booked", async ({
    adminRequest: request,
    fakes,
  }) => {
    const day = freeDay();
    const p = await newProject(request, "Draft date", { eventDate: day });
    await patchProject(p.id, { status: "in-conversation" });
    const promptFor = async (templateId: string) => {
      const since = (await fakes.calls("ai")).length;
      await fakes.script({ replies: [REPLY] });
      await draft(request, { projectId: p.id, templateId });
      return withoutSamples((await promptsSince(fakes, since))[0]);
    };
    const [FREE, TAKEN] = ["The date is free.", "The date is already taken."];
    const HELD = "Date held for the client until:";

    const hold = shiftDay(studioToday(), { days: 5 });
    await patchProject(p.id, { hold_until: hold });
    const free = await promptFor("proposal");
    expect(free).toContain(FREE);
    expect(free).toContain(`${HELD} ${formatHumanDate(hold)}`);
    expect(free).toContain(`Your date is open, and I'm holding it for you until ${formatHumanDate(hold)}, so no pressure`);

    // Another client's wedding is booked on it.
    const other = await newProject(request, "Draft date other", { eventDate: day });
    await patchProject(other.id, { status: "booked", client_name: "Marlowe Sentinel", project_name: "Sentinel wedding" });
    for (const [templateId, line] of [
      ["proposal", "[This date is taken. Say what you can offer.]"],
      ["proposal-follow-up", "but it's taken now. Say what you can offer.]"],
    ]) {
      const taken = await promptFor(templateId);
      expect(taken, templateId).toContain(TAKEN);
      expect(taken, templateId).toContain(line);
      for (const gone of [FREE, HELD, "Your date is open", "Sentinel", "Marlowe", other.id, other.email]) {
        expect(taken, `${templateId}: ${gone}`).not.toContain(gone);
      }
    }

    // Booked themselves: the date is theirs, and nothing is said of it.
    await patchProject(p.id, { status: "booked" });
    const booked = await promptFor("booking-welcome");
    for (const gone of [FREE, TAKEN, HELD, "Sentinel"]) expect(booked, gone).not.toContain(gone);
  });

  test("one highlight film and one full film reach the model by their words, never their addresses, and the draft links each", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "Draft films", { serviceType: "wedding-films" });
    const at = (name: string) => `https://films.example.com/${p.id}/${name}`;
    const film = (type: string, url: string) => ({ id: `${type}-${url}`, type, label: "Whole day", url, uploadedBy: "julian" });
    await patchProject(p.id, {
      status: "shot",
      package: "Story Film",
      documents: [film("highlight-film", at("first-cut")), film("highlight-film", at("look"))],
    });
    // An email that already gave one of their addresses, in the conversation
    // the model reads.
    await addMessage(p.id, { direction: "out", body: `A first look: ${at("first-cut")}`, subject: "A first look" });

    const since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: ["Subject: Your highlight film\n\nHi,\n\nWatch it here:\n[[highlight-film]]\n\nJulian"] });
    const look = await ask(request, { projectId: p.id, templateId: "highlight-film" });
    expect(look.bodyHtml).toBe(
      `<p>Hi,</p><p>Watch it here:<br>${anchor(at("look"), capital(LINK_WORDS["highlight-film"]))}</p><p>Julian</p>`,
    );
    const [first] = await promptsSince(fakes, since);
    expect(first).toContain("watch it here:\n[[highlight-film]]\n");
    expect(count(first, `- [[highlight-film]] reads "${LINK_WORDS["highlight-film"]}"`)).toBe(1);
    // The full film is still to come, and the WeTransfer link is Julian's to
    // add, so both blanks reach the model as they are.
    expect(first).toContain(FILM_NEXT);
    expect(first).toContain("[last day of the WeTransfer link]");
    expect(first).toContain("[WeTransfer link]");
    expect(first).not.toContain("[[film]]");

    // The full film added: its own email, and any other may link both.
    await patchProject(p.id, {
      documents: [film("highlight-film", at("look")), film("film", at("day"))],
    });
    const again = (await fakes.calls("ai")).length;
    await fakes.script({
      replies: ["Subject: [[film]]\n\nHi,\n\nIt's all in [[film]], after [[highlight-film]].\n\nHere it is until [last day of the WeTransfer link]:\n[WeTransfer link]\n\nJulian"],
    });
    const full = await ask(request, { projectId: p.id, templateId: "film-delivery" });
    expect(full.subject).toBe(capital(LINK_WORDS.film));
    expect(full.bodyHtml).toContain(
      `<p>It's all in ${anchor(at("day"), LINK_WORDS.film)}, after ${anchor(at("look"), LINK_WORDS["highlight-film"])}.</p>`,
    );
    const [second] = await promptsSince(fakes, again);
    expect(second).toContain("watch it here:\n[[film]]\n");
    expect(second).toContain(`- [[film]] reads "${LINK_WORDS.film}"`);
    expect(second).toContain(`- [[highlight-film]] reads "${LINK_WORDS["highlight-film"]}"`);
    expect(second).not.toContain(FILM_NEXT);
    // The one delivery it owes, so the guide asks for the review.
    expect(second).toContain("make a difference to a small business like mine:\n[[review]]\n");
    // The blanks kept in the draft hold its send, both named.
    const held = await request.post("/api/admin/send-email", {
      data: { projectId: p.id, templateId: "film-delivery", subject: "Your full film", bodyHtml: full.bodyHtml, idempotencyKey: randomUUID() },
    });
    expect(held.status()).toBe(422);
    expect((await held.json()).error).toBe("Fill these in first: [last day of the WeTransfer link], [WeTransfer link].");

    expect(await sentSince(fakes, since)).not.toContain("films.example.com");
  });

  test("several full films reach the model by their names, a marker a line, and the draft links each by its name", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "Draft several films", { serviceType: "wedding-films" });
    const at = (name: string) => `https://films.example.com/${p.id}/${name}`;
    const film = (label: string, name: string) => ({ id: name, type: "film", label, url: at(name), uploadedBy: "julian" });
    const documents = [film("Ceremony [4K]", "ceremony"), film("Whole day", "day"), film("", "speeches")];
    await patchProject(p.id, { status: "editing", documents });
    const since = (await fakes.calls("ai")).length;
    await fakes.script({
      replies: ["Subject: Your films\n\nHi,\n\nWatch them here:\n[[ceremony-4k]]\n[[whole-day]]\n[[full-film]]\n\nJulian"],
    });
    const drafted = await ask(request, { projectId: p.id, templateId: "film-delivery" });
    expect(drafted.bodyHtml).toBe(
      `<p>Hi,</p><p>Watch them here:<br>${anchor(at("ceremony"), "Ceremony (4K)")}<br>${anchor(at("day"), "Whole day")}<br>${anchor(at("speeches"), "Full film")}</p><p>Julian</p>`,
    );
    expect(drafted.body).toContain(`Ceremony (4K): ${at("ceremony")}\nWhole day: ${at("day")}\nFull film: ${at("speeches")}`);
    const [prompt] = await promptsSince(fakes, since);
    expect(prompt).toContain("watch it here:\n[[ceremony-4k]]\n[[whole-day]]\n[[full-film]]\n");
    expect(prompt).toContain('- [[ceremony-4k]] reads "Ceremony (4K)"');
    expect(prompt).toContain('- [[whole-day]] reads "Whole day"');

    // More than the guide has room for: whole markers, and the rest counted
    // in a bracket that holds the send.
    const many = Array.from({ length: 30 }, (_, i) => film(`Film number ${i + 1} of the whole weekend`, `reel-${i + 1}`));
    await patchProject(p.id, { documents: many });
    const again = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    await ask(request, { projectId: p.id, templateId: "film-delivery" });
    const [long] = await promptsSince(fakes, again);
    expect(long).toContain("[[film-number-8-of-the-whole-weekend]]\n");
    expect(long).toMatch(/\n- \[\d+ more films\]\n/);
    expect(long).not.toMatch(BROKEN_MARKER);
    expect(await sentSince(fakes, since)).not.toContain("films.example.com");
  });

  test("payment facts only while an invoice is open, its link as a marker", async ({ adminRequest: request, fakes }) => {
    const p = await newProject(request, "Draft payment");
    await patchProject(p.id, { status: "booked", payment_method: "zelle" });
    let since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    await draft(request, { projectId: p.id, templateId: "payment-reminder" });
    let [prompt] = await promptsSince(fakes, since);
    expect(prompt).not.toContain("Pay by Zelle");
    expect(prompt).not.toContain("Payment (an invoice is open)");
    expect(prompt).not.toContain("[[invoice]]");

    await patchProject(p.id, {
      documents: [{ id: "inv-1", type: "invoice", label: "Retainer", url: "https://pay.example.com/r1", uploadedBy: "julian", dueAt: "2099-01-15" }],
    });
    since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    await draft(request, { projectId: p.id, templateId: "payment-reminder" });
    [prompt] = await promptsSince(fakes, since);
    expect(prompt).toContain(`Payment (an invoice is open):\n- [[invoice]] reads "${LINK_WORDS.invoice}"`);
    expect(prompt).toContain("- How this client is paying: Pay by Zelle.");
    expect(prompt).not.toContain("pay.example.com");
  });

  test("markup and script from the model are shown as text, single brackets, braces and a markdown link stay to fill in, an address it was given is a link showing itself and one it wasn't reads [link], so the send is blocked", async ({
    adminRequest: request,
    fakes,
    baseURL,
  }) => {
    const p = await newProject(request, "Draft links");
    const portal = `${baseURL}/portal/projects/${p.id}`;
    await fakes.script({
      replies: [
        `Here's the email:\n\n**Subject:** Your planning\n\nHi,\n\nYour portal: ${portal}\nSome inspiration: https://made-up.example.com/ideas.\n<a href="https://evil.example/x">click</a> <script>steal()</script>\nAlso [proposal], {{proposalUrl}} and [the gallery](https://made-up.example.com/g).\n\nJulian`,
      ],
    });
    const drafted = await ask(request, { projectId: p.id, templateId: "planning-kickoff" });
    // A subject however it's marked.
    expect(drafted.subject).toBe("Your planning");
    expect(drafted.bodyHtml).toBe(
      `<p>Hi,</p><p>Your portal: ${anchor(portal, portal)}<br>Some inspiration: [link].<br>&lt;a href="[link]"&gt;click&lt;/a&gt; &lt;script&gt;steal()&lt;/script&gt;<br>Also [proposal], {{proposalUrl}} and [the gallery]([link]).</p><p>Julian</p>`,
    );
    expect(drafted.body).toBe(
      `Hi,\n\nYour portal: ${portal}\nSome inspiration: [link].\n<a href="[link]">click</a> <script>steal()</script>\nAlso [proposal], {{proposalUrl}} and [the gallery]([link]).\n\nJulian`,
    );
    for (const gone of ["made-up.example.com", "evil.example"]) {
      expect(drafted.body).not.toContain(gone);
      expect(drafted.bodyHtml).not.toContain(gone);
    }
    await expectSendBlocked(request, p.id, drafted);
  });

  test("a marker in the answer is a link with the map's words and the registry's address, a capital where a line, a sentence or the subject starts, and the subject reads its words unlinked", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "Draft markers");
    const proposal = `https://docs.example.com/proposal-${p.id}.pdf`;
    await patchProject(p.id, {
      status: "proposal-sent",
      documents: [{ id: "pr", type: "proposal", label: "Proposal", url: proposal, uploadedBy: "julian" }],
    });
    const since = (await fakes.calls("ai")).length;
    await fakes.script({
      replies: [
        "Subject: [[proposal]] for your day\n\nHi,\n\nI attached [[proposal]] and [[ Proposal ]] again.\n\nHere it is:\n[[proposal]]\n\nThanks. [[proposal]] has the details.\n\nJulian",
      ],
    });
    const drafted = await ask(request, { projectId: p.id, templateId: "proposal-follow-up" });
    const [prompt] = await promptsSince(fakes, since);
    expect(prompt).toContain(`- [[proposal]] reads "${LINK_WORDS.proposal}"`);
    expect(prompt).not.toContain(proposal);

    const words = LINK_WORDS.proposal;
    expect(drafted.subject).toBe(`${capital(words)} for your day`);
    expect(drafted.bodyHtml).toBe(
      `<p>Hi,</p><p>I attached ${anchor(proposal, words)} and ${anchor(proposal, words)} again.</p><p>Here it is:<br>${anchor(proposal, capital(words))}</p><p>Thanks. ${anchor(proposal, capital(words))} has the details.</p><p>Julian</p>`,
    );
    expect(drafted.body).toBe(
      `Hi,\n\nI attached ${words} (${proposal}) and ${words} (${proposal}) again.\n\nHere it is:\n${capital(words)}: ${proposal}\n\nThanks. ${capital(words)} (${proposal}) has the details.\n\nJulian`,
    );
  });

  test("a marker the request didn't offer reads [link] and blocks the send: an unknown key, the contract before there is one, an invoice none is open for, the discovery call once booked, and a thank-you call before the agreement is signed", async ({
    adminRequest: request,
    fakes,
  }) => {
    const calls = siteSettingsFallback.calls;
    const p = await newProject(request, "Draft offered");
    const reply =
      "Subject: Planning\n\nHi,\n\n[[book-a-planning-call]] is open, or [[discovery-call]].\nSee [[contract]], [[made-up]] and [[invoice]].\n\nJulian";
    const asked = async (status: string) => {
      await patchProject(p.id, { status });
      await fakes.script({ replies: [reply] });
      return ask(request, { projectId: p.id, instructions: "Check in about planning the day" });
    };
    const rest = "<br>See [link], [link] and [link].</p><p>Julian</p>";

    // Signed: the thank-you calls are offered (the planning call under its
    // Studio label, which keeps its case), the discovery call isn't.
    const signed = await asked("contract-signed");
    expect(signed.bodyHtml).toBe(`<p>Hi,</p><p>${anchor(calls.planningCall.url, calls.planningCall.label)} is open, or [link].${rest}`);

    // Booked: neither.
    const booked = await asked("booked");
    expect(booked.bodyHtml).toBe(`<p>Hi,</p><p>[link] is open, or [link].${rest}`);
    expect(booked.body).toBe("Hi,\n\n[link] is open, or [link].\nSee [link], [link] and [link].\n\nJulian");
    await expectSendBlocked(request, p.id, booked);

    // Still talking: the discovery call, and no thank-you call yet.
    const talking = await asked("in-conversation");
    expect(talking.bodyHtml).toBe(`<p>Hi,</p><p>[link] is open, or ${anchor(calls.discoveryCall.url, LINK_WORDS["discovery-call"])}.${rest}`);
  });

  test("an address pasted into the steer is offered as [[link-1]], named by its host cut to 60 characters, eight at most with the ninth reading [link], and [[link-1]] starting a line keeps its host's case", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "Draft steer links");
    const long = `https://${"a".repeat(40)}.${"b".repeat(30)}.example/map`;
    const host60 = `${"a".repeat(40)}.${"b".repeat(19)}`;
    const addresses = [long, ...Array.from({ length: 8 }, (_, i) => `https://s${i + 2}.example/page`)];
    const since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: ["Subject: Links\n\nHi,\n\n[[link-1]] has the map.\nAlso [[link-8]] and [[link-9]].\n\nJulian"] });
    const drafted = await ask(request, { projectId: p.id, instructions: `Send ${addresses.join(" ")} please` });

    const [prompt] = await promptsSince(fakes, since);
    const markers = Array.from({ length: 8 }, (_, i) => `[[link-${i + 1}]]`).join(" ");
    expect(prompt).toContain(`Julian's steer for this draft: Send ${markers} [link] please`);
    expect(prompt).toContain(`- [[link-1]] reads "${host60}"`);
    for (let n = 2; n <= 8; n++) expect(prompt).toContain(`- [[link-${n}]] reads "s${n}.example"`);
    expect(prompt).not.toContain("[[link-9]]");
    for (const address of addresses) expect(prompt, address).not.toContain(address);

    expect(drafted.bodyHtml).toBe(
      `<p>Hi,</p><p>${anchor(long, host60)} has the map.<br>Also ${anchor(addresses[7], "s8.example")} and [link].</p><p>Julian</p>`,
    );
  });

  test("an address cut out of the plan isn't offered, and one the cut would split is marked whole first, so the draft links the full address", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "Draft plan links");
    const across = `https://plan-across.example/${"p".repeat(60)}`;
    const plan = `${"x".repeat(780)} ${across} ${"y".repeat(100)} https://plan-cut.example/z`;
    // Written out, the address runs across the plan's 800-character cut.
    expect(plan.indexOf(across)).toBeLessThan(800);
    expect(plan.indexOf(across) + across.length).toBeGreaterThan(800);
    await patchProject(p.id, { plan_summary: plan });
    const since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: ["Subject: The plan\n\nHi,\n\nThe plan: [[link-1]]\n\nJulian"] });
    const drafted = await ask(request, { projectId: p.id, instructions: "Mention the plan" });

    const [prompt] = await promptsSince(fakes, since);
    expect(prompt).toMatch(/Plan summary \(the client sees it in their portal\): x{780} \[\[link-1\]\] y+…/);
    expect(prompt).toContain('- [[link-1]] reads "plan-across.example"');
    expect(prompt).not.toContain(across);
    expect(prompt).not.toContain("plan-cut.example");
    expect(prompt).not.toContain("[[link-2]]");
    expect(withoutSamples(prompt)).not.toMatch(BROKEN_MARKER);

    expect(drafted.bodyHtml).toBe(`<p>Hi,</p><p>The plan: ${anchor(across, "plan-across.example")}</p><p>Julian</p>`);
    expect(drafted.body).toBe(`Hi,\n\nThe plan: plan-across.example (${across})\n\nJulian`);
    expect(drafted.body).not.toMatch(/…|%E2%80%A6/);
  });

  test("two tokens on one address are one entry with the first one's words, and a link over 300 characters is offered as a marker", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "Draft shared link");
    const shared = `https://photos.example.com/${p.id}`;
    const proposal = `https://docs.example.com/${"p".repeat(400)}`;
    await patchProject(p.id, {
      status: "delivered",
      documents: [
        { id: "hl", type: "highlights", label: "Highlights", url: shared, uploadedBy: "julian" },
        { id: "gl", type: "gallery", label: "Gallery", url: shared, uploadedBy: "julian" },
        { id: "pr", type: "proposal", label: "Proposal", url: proposal, uploadedBy: "julian" },
      ],
    });
    const since = (await fakes.calls("ai")).length;
    await fakes.script({
      replies: ["Subject: Your gallery\n\nHi,\n\nYour photos: [[highlights]], or [[gallery]].\nThe proposal again:\n[[proposal]]\n\nJulian"],
    });
    const drafted = await ask(request, { projectId: p.id, templateId: "gallery-delivery" });

    const [prompt] = await promptsSince(fakes, since);
    expect(count(prompt, `- [[highlights]] reads "${LINK_WORDS.highlights}"`)).toBe(1);
    expect(prompt).not.toContain("[[gallery]]");
    expect(prompt).toContain(`- [[proposal]] reads "${LINK_WORDS.proposal}"`);
    expect(prompt).not.toContain(shared);
    expect(prompt).not.toContain("docs.example.com");

    expect(drafted.bodyHtml).toBe(
      `<p>Hi,</p><p>Your photos: ${anchor(shared, LINK_WORDS.highlights)}, or [link].<br>The proposal again:<br>${anchor(proposal, capital(LINK_WORDS.proposal))}</p><p>Julian</p>`,
    );
  });

  test("the package's inclusions reach the model as '- ' lines and come back as a list, '- ' lines in the text", async ({
    adminRequest: request,
    fakes,
  }) => {
    const mini = services.find((s) => s.slug === "weddings")?.packages.find((pkg) => pkg.name === "Mini");
    expect(mini?.inclusions.length).toBeGreaterThan(1);
    const lines = mini!.inclusions.map((i) => `- ${i}`).join("\n");
    const p = await newProject(request, "Draft inclusions");
    await patchProject(p.id, { package: "Mini" });
    const since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [`Subject: Your proposal\n\nHi,\n\nFor what you described, I'd recommend Mini:\n${lines}\n\nJulian`] });
    const drafted = await ask(request, { projectId: p.id, templateId: "proposal" });

    const [prompt] = await promptsSince(fakes, since);
    expect(prompt).toContain(`What the package includes:\n${lines}`);
    expect(drafted.bodyHtml).toBe(
      `<p>Hi,</p><p>For what you described, I'd recommend Mini:</p><ul>${mini!.inclusions.map((i) => `<li>${i}</li>`).join("")}</ul><p>Julian</p>`,
    );
    expect(drafted.body).toBe(`Hi,\n\nFor what you described, I'd recommend Mini:\n${lines}\n\nJulian`);
  });

  test("the add-ons reach a draft once, with their prices: in the template that lists them, else in the facts, and the price rule allows them", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "Draft add-ons");
    const promptFor = async (data: Record<string, unknown>) => {
      const since = (await fakes.calls("ai")).length;
      await fakes.script({ replies: [REPLY] });
      expect((await ask(request, { projectId: p.id, ...data })).drafted).toBe(true);
      const [prompt] = await promptsSince(fakes, since);
      return prompt;
    };
    const steer = { instructions: "Say the gallery is nearly ready." };
    const packageAlone = "- Never mention a budget, or any price but the package price in the facts.";

    const none = await promptFor(steer);
    expect(none).toContain(packageAlone);
    expect(none).not.toContain("Add-ons:");
    expect(withoutSamples(await promptFor({ templateId: "proposal" }))).not.toContain("With these added:");

    // Text he typed never reads as a link marker or a detail to fill in.
    await patchProject(p.id, {
      add_ons: [
        { id: "a", name: "Second photographer", price: "$400" },
        { id: "b", name: "Album [[portal]]", price: "$25 each" },
        { id: "c", name: "Drone footage" },
      ],
    });
    const fact = "- Add-ons: Second photographer ($400); Album ((portal)) ($25 each); Drone footage\n";
    const allowed =
      "- Never mention a budget, or any price but the package price and the add-on prices above. Never add or subtract amounts.";
    const plain = await promptFor(steer);
    expect(plain).toContain(fact);
    expect(plain).toContain(allowed);
    expect(plain).not.toContain(packageAlone);

    const quote = await promptFor({ templateId: "proposal" });
    expect(quote).toContain(
      "With these added:\n- Second photographer, $400\n- Album ((portal)), $25 each\n- Drone footage\n\n",
    );
    expect(quote).not.toContain("Add-ons:");
    expect(quote).toContain(allowed);

    // With no price on any, there's none to allow.
    await patchProject(p.id, { add_ons: [{ id: "c", name: "Drone footage" }] });
    const unpriced = await promptFor(steer);
    expect(unpriced).toContain("- Add-ons: Drone footage\n");
    expect(unpriced).toContain(packageAlone);
  });

  test("the outfit tips reach a draft once: in the session prep email, else when the client's last message is about clothes, with the rule that clients bring their own", async ({
    adminRequest: request,
    fakes,
  }) => {
    const promptFor = async (projectId: string, data: Record<string, unknown> = {}) => {
      const since = (await fakes.calls("ai")).length;
      await fakes.script({ replies: [REPLY] });
      expect((await ask(request, { projectId, ...data })).drafted).toBe(true);
      const [prompt] = await promptsSince(fakes, since);
      return withoutSamples(prompt);
    };
    const line = outfitLine("maternity")!;
    const rule = "- Clients bring their own clothes. Never say Julian supplies, sources or styles outfits or props;";
    const p = await newProject(request, "Draft outfits", { serviceType: "maternity" });

    // The session prep email's guide says them, and no other template's.
    const prep = await promptFor(p.id, { templateId: "session-prep" });
    expect(count(prep, line)).toBe(1);
    expect(prep).not.toContain(`- ${line}`);
    expect(prep).toContain(rule);
    const other = await promptFor(p.id, { templateId: "timeline-details" });
    expect(other).not.toContain("What to wear");
    expect(other).not.toContain(rule);

    // An inquiry is the client's last message until there's a conversation.
    await patchProject(p.id, { inquiry_message: "We'd love photos in June. What should I wear?" });
    expect(await promptFor(p.id, { templateId: "inquiry-reply" })).toContain(`- ${line}`);

    // Then it's what they wrote last.
    await addMessage(p.id, { direction: "in", body: "Is the blue dress or the white one better?", sentAt: new Date(Date.now() - 120_000).toISOString() });
    const asked = await promptFor(p.id);
    expect(count(asked, line)).toBe(1);
    expect(asked).toContain(`- ${line}`);
    expect(asked).toContain(rule);
    expect(asked).toContain("leave [which one I'd pick] for Julian");
    await addMessage(p.id, { direction: "in", body: "And where do we park?", sentAt: new Date(Date.now() - 60_000).toISOString() });
    const parking = await promptFor(p.id);
    expect(parking).not.toContain(line);
    expect(parking).not.toContain(rule);

    // A service with no tips has no line, and still the rule when asked.
    const wedding = await newProject(request, "Draft outfits wedding");
    const plain = await promptFor(wedding.id, { templateId: "session-prep" });
    expect(plain).not.toContain("What to wear");
    expect(plain).not.toContain(rule);
    await addMessage(wedding.id, { direction: "in", body: "Do my shoes matter?" });
    const shoes = await promptFor(wedding.id);
    expect(shoes).toContain(rule);
    expect(shoes).not.toContain("What to wear");
  });

  test("a surprise proposal's own outfit tip is in a draft only while the client alone will read it", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "Draft proposal tips", { serviceType: "engagements-couples" });
    await patchProject(p.id, { package: "Surprise Proposal" });
    const prepFor = async (data: Record<string, unknown> = {}) => {
      const since = (await fakes.calls("ai")).length;
      await fakes.script({ replies: [REPLY] });
      expect((await ask(request, { projectId: p.id, templateId: "session-prep", ...data })).drafted).toBe(true);
      const [prompt] = await promptsSince(fakes, since);
      return withoutSamples(prompt);
    };
    const anyCouple = outfitLine("engagements-couples")!;
    const alone = await prepFor();
    expect(alone).toContain(SURPRISE_TIP);
    expect(alone).not.toContain(anyCouple);
    const copied = await prepFor({ cc: true });
    expect(copied).not.toContain(SURPRISE_TIP);
    expect(copied).toContain(anyCouple);
    // Until the day has passed the partner is left out, so the email is still
    // the client's alone, and the prompt says so.
    const partner = stampedAddress("partner");
    await patchProject(p.id, { partner_email: partner });
    const leftOut = await prepFor();
    expect(leftOut).toContain(SURPRISE_TIP);
    expect(leftOut).not.toContain(anyCouple);
    await addMessage(p.id, { direction: "in", fromAddr: partner, body: "Which shoes should we bring?" });
    const answering = await prepFor();
    expect(answering).toContain("- This email goes to the client alone. The partner doesn't get it.");
    expect(answering).not.toContain("This email goes to the client and the partner both");

    // Once it has, the email reaches them both.
    await patchProject(p.id, { event_date: shiftDay(studioToday(), { days: -1 }) });
    const both = await prepFor();
    expect(both).not.toContain(SURPRISE_TIP);
    expect(both).toContain(anyCouple);
    expect(both).toContain("This email goes to the client and the partner both");
  });

  test("the inquiry reply links the pricing page only for a project whose prices it shows", async ({ adminRequest: request, fakes }) => {
    const p = await newProject(request, "Draft pricing link");
    const replyFor = async (createdAt: string) => {
      await patchProject(p.id, { created_at: createdAt });
      const since = (await fakes.calls("ai")).length;
      await fakes.script({ replies: [REPLY] });
      expect((await ask(request, { projectId: p.id, templateId: "inquiry-reply" })).drafted).toBe(true);
      const [prompt] = await promptsSince(fakes, since);
      return withoutSamples(prompt);
    };
    const earlier = await replyFor("2026-12-22T17:00:00Z");
    expect(earlier).not.toContain("[[packages]]");
    expect(earlier).not.toContain("a look at pricing");
    expect(await replyFor("2027-01-02T17:00:00Z")).toContain("If you'd like a look at pricing before we talk:\n[[packages]]");
  });

  test("the package price in a draft is the one the project began under", async ({ adminRequest: request, fakes }) => {
    const p = await newProject(request, "Draft earlier price");
    const priceFor = async (createdAt: string) => {
      await patchProject(p.id, { package: "Silver", created_at: createdAt });
      const since = (await fakes.calls("ai")).length;
      await fakes.script({ replies: [REPLY] });
      expect((await ask(request, { projectId: p.id, templateId: "proposal" })).drafted).toBe(true);
      const [prompt] = await promptsSince(fakes, since);
      return prompt.match(/- Package price: (.*)/)?.[1];
    };
    expect(await priceFor("2026-12-22T17:00:00Z")).toBe("$2,800");
    expect(await priceFor("2027-01-02T17:00:00Z")).toBe(
      services.find((s) => s.slug === "weddings")!.packages.find((pkg) => pkg.name === "Silver")!.price,
    );
  });

  // The quote's prompt for a project of this package, without the samples of
  // his other mail.
  const quotePrompt = async (request: APIRequestContext, fakes: Fakes, id: string) => {
    const since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    expect((await ask(request, { projectId: id, templateId: "proposal" })).drafted).toBe(true);
    const [prompt] = await promptsSince(fakes, since);
    return withoutSamples(prompt);
  };

  test("a quote for a lead who asked about a bundle has its name, price and inclusions with nothing left in brackets, at today's price whenever the project began", async ({
    adminRequest: request,
    fakes,
  }) => {
    const lines =
      "- Signature maternity session: 90 minutes, 75+ edited photos\n- Newborn In-Home session: 2 hours, 60+ edited photos\n";
    const p = await newProject(request, "Draft bundle quote", { serviceType: "maternity" });
    for (const created_at of ["2026-12-22T17:00:00Z", "2027-01-02T17:00:00Z"]) {
      await patchProject(p.id, { package: "Maternity + Newborn", created_at });
      const prompt = await quotePrompt(request, fakes, p.id);
      expect(prompt, created_at).toContain(`I'd recommend Maternity + Newborn ($1,200):\n${lines}`);
      expect(prompt, created_at).toContain(
        "- Package: Maternity + Newborn, a bundle of Signature maternity session and Newborn In-Home session\n",
      );
      expect(prompt, created_at).toContain("- Package price: $1,200\n");
      expect(prompt, created_at).toContain(`What the package includes:\n${lines}`);
      expect(prompt, created_at).toContain("a signed agreement and a 20% retainer");
      expect(prompt, created_at).not.toMatch(/\[package(?:Name|Price|Inclusions)\]/);
    }

    // The 6-month session has the bundle's photos, never its own package's.
    await patchProject(p.id, { package: "Maternity + First Year" });
    const long = await quotePrompt(request, fakes, p.id);
    expect(long).toContain("- 6-month sitter session: 45 minutes, 60+ edited photos\n");
    expect(long).toContain("- 10 5×7 prints");
    expect(long).not.toContain("40+");
  });

  test("a draft on a bundle's booking quotes the booking's total and says what each session is now", async ({
    adminRequest: request,
    fakes,
  }) => {
    const email = stampedAddress("draft bundle booking");
    const maternity = await newProject(request, "Draft bundle maternity", { serviceType: "maternity", email });
    const newborn = await newProject(request, "Draft bundle newborn", { serviceType: "newborn", email });
    await patchProject(maternity.id, { package: "Maternity + Newborn" });
    const id = await newBooking(request, [maternity, newborn], `E2E Draft bundle ${Date.now()}`);
    await bookingMoney(id, { package_name: "Maternity + Newborn", total_cents: 115_000 });
    for (const on of [maternity, newborn]) {
      const prompt = await quotePrompt(request, fakes, on.id);
      expect(prompt).toContain("I'd recommend Maternity + Newborn ($1,150 for your whole booking):");
      expect(prompt).toContain("- Newborn In-Home session: 2 hours, 60+ edited photos\n");
      expect(prompt).toContain("- Booking package: Maternity + Newborn\n- Booking total: $1,150\n");
    }

    // The newborn session swapped for another package: the total stands.
    await patchProject(newborn.id, { package: "Cake Smash" });
    const swapped = await quotePrompt(request, fakes, maternity.id);
    expect(swapped).toContain("- Package: Maternity + Newborn, a bundle of Signature maternity session and Cake Smash session\n");
    expect(swapped).toContain("- Cake Smash session: 60 minutes, 60+ edited photos\n");
    expect(swapped).toContain("($1,150 for your whole booking):");
    expect(swapped).not.toContain("Newborn In-Home");
  });

  test("the session prep email in a bundle's booking gives each session its own tips", async ({ adminRequest: request, fakes }) => {
    const email = stampedAddress("draft bundle prep");
    const engagement = await newProject(request, "Draft bundle engagement", { serviceType: "engagements-couples", email });
    const proposal = await newProject(request, "Draft bundle proposal", { serviceType: "engagements-couples", email });
    await patchProject(engagement.id, { package: "Proposal + Engagement" });
    await patchProject(proposal.id, { project_name: "Surprise proposal" });
    const id = await newBooking(request, [engagement, proposal], `E2E Draft bundle prep ${Date.now()}`);
    await bookingMoney(id, { package_name: "Proposal + Engagement", total_cents: 70_000 });
    const prepFor = async (projectId: string) => {
      const since = (await fakes.calls("ai")).length;
      await fakes.script({ replies: [REPLY] });
      expect((await ask(request, { projectId, templateId: "session-prep" })).drafted).toBe(true);
      const [prompt] = await promptsSince(fakes, since);
      return withoutSamples(prompt);
    };
    expect(await prepFor(proposal.id)).toContain(SURPRISE_TIP);
    const session = await prepFor(engagement.id);
    expect(session).toContain(outfitLine("engagements-couples")!);
    expect(session).not.toContain(SURPRISE_TIP);
  });

  test("an answer the cleaner won't keep (over 20,000 characters of text) is no draft", async ({ adminRequest: request, fakes }) => {
    const p = await newProject(request, "Draft too long");
    await fakes.script({ replies: [`Subject: A long one\n\nHi,\n\n${"word ".repeat(4100)}\n\nJulian`] });
    expect(await ask(request, { projectId: p.id, templateId: "inquiry-reply" })).toEqual({
      ok: true,
      drafted: false,
      reason: "refused",
    });
  });

  test("an answer with nothing in it is no draft", async ({ adminRequest: request, fakes }) => {
    const p = await newProject(request, "Draft empty");
    for (const nothing of ["", " \n "]) {
      await fakes.script({ replies: [nothing] });
      expect(await ask(request, { projectId: p.id, templateId: "inquiry-reply" }), JSON.stringify(nothing)).toEqual({
        ok: true,
        drafted: false,
        reason: "empty",
      });
    }
  });

  test("an address in the client's name or venue is never linked", async ({ adminRequest: request, fakes }) => {
    const p = await newProject(request, "Draft client address");
    await patchProject(p.id, {
      client_name: "Avery https://name-link.example/a Lane",
      locations: [{ label: "https://venue-link.example/b" }],
    });
    const since = (await fakes.calls("ai")).length;
    await fakes.script({
      replies: ["Subject: Hello\n\nHi,\n\nSee https://name-link.example/a and https://venue-link.example/b.\n\nJulian"],
    });
    const drafted = await ask(request, { projectId: p.id, templateId: "inquiry-reply" });
    const [prompt] = await promptsSince(fakes, since);
    // Shown to the model as the client wrote them, never offered as a link.
    expect(prompt).toContain("Client: Avery https://name-link.example/a Lane");
    expect(prompt).not.toMatch(/\[\[link-\d+\]\]/);
    expect(drafted.bodyHtml).toBe("<p>Hi,</p><p>See [link] and [link].</p><p>Julian</p>");
    expect(drafted.body).toBe("Hi,\n\nSee [link] and [link].\n\nJulian");
  });

  test("client text holding [[portal]] reaches the model as [portal]: in the facts, the guide, the subject, the thread's labels and the partner's heading", async ({
    adminRequest: request,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await newProject(request, "Draft client markers", { partner: { email: partner, name: "Sam[[portal]] Lane" } });
    await patchProject(p.id, {
      client_name: "Avery[[portal]] Lane",
      project_name: "Our [[portal]] day",
      locations: [{ label: "The [[portal]] Barn", address: "1 Farm Rd" }],
      inquiry_message: "INQUIRY-SENTINEL [[portal]] our date",
      questionnaire_snapshot: JSON.stringify({ gettingReady: "ANSWER-SENTINEL [[portal]] at the inn" }),
    });
    const at = (n: number) => new Date(Date.now() - (10 - n) * 60_000).toISOString();
    await addMessage(p.id, { direction: "in", fromAddr: partner, body: "PARTNER-ONE [[portal]] a note", sentAt: at(1) });
    await addMessage(p.id, { direction: "in", body: "CLIENT-TWO [[portal]] a question", sentAt: at(2) });
    await addMessage(p.id, { direction: "in", fromAddr: partner, body: "PARTNER-THREE [[portal]] the newest", sentAt: at(3) });

    const since = (await fakes.calls("ai")).length;
    // No subject line: the template's own, filled in.
    await fakes.script({ replies: ["Hi,\n\nThank you both.\n\nJulian"] });
    const drafted = await ask(request, { projectId: p.id, templateId: "anniversary" });
    expect(drafted.subject).toBe("Happy anniversary, Avery[portal]");

    const [prompt] = await promptsSince(fakes, since);
    for (const line of [
      "Client: Avery[portal] Lane",
      "Partner: Sam[portal] Lane",
      "Project: Our [portal] day",
      "Venue / location: The [portal] Barn",
      "Hi Avery[portal],",
      "I was thinking back to Our [portal] day:",
      "INQUIRY-SENTINEL [portal] our date",
      "ANSWER-SENTINEL [portal] at the inn",
      "Partner (Sam[portal]): PARTNER-ONE [portal] a note",
      "Client: CLIENT-TWO [portal] a question",
    ]) {
      expect(prompt, line).toContain(line);
    }
    expect(prompt).toMatch(/The partner's message being answered \(Sam\[portal\]\):\n"""\nPARTNER-THREE \[portal\] the newest\n"""/);
    // The one "[[portal]]" is the site's own, in the list of links.
    expect(prompt).toContain(`- [[portal]] reads "${LINK_WORDS.portal}"`);
    const outsideTheList = withoutSamples(prompt)
      .split("\n")
      .filter((line) => !line.startsWith("- [["))
      .join("\n");
    expect(outsideTheList).not.toContain("[[portal]]");
  });

  test("a reply that isn't drafted says why: Julian answered, the inquiry waits, or the client hasn't written", async ({
    adminRequest: request,
    fakes,
  }) => {
    const since = (await fakes.calls("ai")).length;
    const reason = async (id: string) => (await (await draft(request, { projectId: id })).json()).reason;
    // Only Julian has written, on a project with no inquiry: nothing to answer.
    const a = await newProject(request, "Draft reason out");
    await addMessage(a.id, { direction: "out", body: "An invitation to a call." });
    expect(await reason(a.id)).toBe("nothing-to-answer");
    // An inquiry answered outside the site (the project moved on by hand),
    // or one booked straight away: answered, not waiting.
    const b = await newProject(request, "Draft reason responded");
    await patchProject(b.id, { inquiry_message: "Are you free in June?", status: "responded" });
    expect(await reason(b.id)).toBe("answered");
    const c = await newProject(request, "Draft reason booked");
    await patchProject(c.id, {
      inquiry_message: "Are you free in June?",
      documents: [{ id: "k", type: "contract", label: "Contract", url: "https://sign.example.com/k", uploadedBy: "julian" }],
    });
    expect(await reason(c.id)).toBe("answered");
    // Still waiting: the inquiry reply.
    await patchProject(c.id, { documents: [] });
    expect(await reason(c.id)).toBe("inquiry");
    expect(await promptsSince(fakes, since)).toEqual([]);
  });

  test("a reply waits while the client's newest email is held, unless a template or a steer says what to write", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "Draft held");
    const at = (n: number) => new Date(Date.now() - (10 - n) * 60_000).toISOString();
    await addMessage(p.id, { direction: "out", subject: "Your proposal", body: "Here's the proposal.", sentAt: at(1) });
    // From the client's address, but Resend couldn't verify it.
    const held = await addMessage(p.id, {
      direction: "in",
      status: "unverified",
      singleSender: true,
      subject: "Re: Your proposal",
      body: "HELD-SENTINEL We'd like the Silver package.",
      sentAt: at(2),
    });
    const since = (await fakes.calls("ai")).length;
    // A plain reply waits for the owner to check it, and the AI is asked
    // nothing. The answer names whoever sent it: the client, by first name.
    expect(await (await draft(request, { projectId: p.id })).json()).toEqual({
      ok: true,
      drafted: false,
      reason: "held",
      who: "E2E",
    });
    expect(await promptsSince(fakes, since)).toEqual([]);

    // A steer or a template says what to write: drafted, never from the held text.
    await fakes.script({ replies: [REPLY] });
    const steered = await (await draft(request, { projectId: p.id, instructions: "Ask about the venue" })).json();
    expect(steered).toMatchObject({ drafted: true, subject: "Re: Your proposal" });
    await fakes.script({ replies: [REPLY] });
    expect((await (await draft(request, { projectId: p.id, templateId: "proposal-follow-up" })).json()).drafted).toBe(true);
    const prompts = await promptsSince(fakes, since);
    expect(prompts).toHaveLength(2);
    for (const prompt of prompts) expect(prompt).not.toContain("HELD-SENTINEL");
    expect(prompts[0]).toContain("There's no message of theirs to answer.");

    // Confirmed as the client's, it joins the conversation, and a plain reply answers it.
    const confirmed = await request.post("/api/admin/messages", {
      data: { action: "confirm", projectId: p.id, messageId: held },
    });
    expect(confirmed.status()).toBe(200);
    const next = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    expect(await (await draft(request, { projectId: p.id })).json()).toMatchObject({
      drafted: true,
      subject: "Re: Your proposal",
    });
    const [answer] = await promptsSince(fakes, next);
    expect(answer).toMatch(/The client's message being answered:\n"""\nHELD-SENTINEL We'd like the Silver package\.\n"""/);

    // A held email Julian has written after isn't the newest: a plain reply
    // needs a steer or a template, as after any answer.
    const q = await newProject(request, "Draft held answered");
    await addMessage(q.id, { direction: "in", subject: "Our date", body: "Is June 12 open?", sentAt: at(1) });
    await addMessage(q.id, { direction: "in", status: "unverified", singleSender: true, body: "HELD-SENTINEL again", sentAt: at(2) });
    await addMessage(q.id, { direction: "out", body: "It is. Shall we talk?", sentAt: at(3) });
    expect(await (await draft(request, { projectId: q.id })).json()).toEqual({ ok: true, drafted: false, reason: "answered" });
  });

  test("mail from someone on the Cc list after the couple's held email doesn't overtake it: the reply still waits", async ({
    adminRequest: request,
    fakes,
  }) => {
    const planner = stampedAddress("planner");
    const p = await newProject(request, "Draft held cc after", { cc: [planner] });
    const at = (n: number) => new Date(Date.now() - (10 - n) * 60_000).toISOString();
    await addMessage(p.id, { direction: "out", subject: "Your proposal", body: "Here's the proposal.", sentAt: at(1) });
    await addMessage(p.id, {
      direction: "in",
      status: "unverified",
      singleSender: true,
      subject: "Re: Your proposal",
      body: "HELD-SENTINEL We'd like the Silver package.",
      sentAt: at(2),
    });
    // The planner answers all, the client copied: the couple sees it, but it
    // is neither them writing nor Julian answering, as Today counts it.
    await addMessage(p.id, {
      direction: "in",
      fromAddr: planner,
      ccAddr: p.email,
      subject: "Re: Your proposal",
      body: "CC-SENTINEL The venue opens at noon.",
      sentAt: at(3),
    });
    const since = (await fakes.calls("ai")).length;
    expect(await (await draft(request, { projectId: p.id })).json()).toEqual({
      ok: true,
      drafted: false,
      reason: "held",
      who: "E2E",
    });
    expect(await promptsSince(fakes, since)).toEqual([]);
  });

  test("the partner's held email waits under the partner's name, and once confirmed the reply answers them", async ({
    adminRequest: request,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await newProject(request, "Draft partner held", { partner: { email: partner, name: "Sam Lane" } });
    const at = (n: number) => new Date(Date.now() - (10 - n) * 60_000).toISOString();
    await addMessage(p.id, { direction: "out", subject: "Your proposal", body: "Here's the proposal.", sentAt: at(1) });
    // From the partner's address (with their name, in capitals), but Resend
    // couldn't verify it.
    const held = await addMessage(p.id, {
      direction: "in",
      status: "unverified",
      singleSender: true,
      fromAddr: `Sam Lane <${partner.toUpperCase()}>`,
      subject: "Re: Your proposal",
      body: "HELD-PARTNER-SENTINEL Could we add a second shooter?",
      sentAt: at(2),
    });
    const since = (await fakes.calls("ai")).length;
    // A plain reply waits, and the answer names the partner, not the client.
    expect(await (await draft(request, { projectId: p.id })).json()).toEqual({
      ok: true,
      drafted: false,
      reason: "held",
      who: "Sam",
    });
    // With no name saved, the partner's address before "@".
    await patchProject(p.id, { partner_name: null });
    expect(await (await draft(request, { projectId: p.id })).json()).toEqual({
      ok: true,
      drafted: false,
      reason: "held",
      who: partner.split("@")[0],
    });
    await patchProject(p.id, { partner_name: "Sam Lane" });
    expect(await promptsSince(fakes, since)).toEqual([]);

    // Confirmed as the partner's, it joins the conversation, and a plain
    // reply answers the partner, in an email that goes to both.
    const confirmed = await request.post("/api/admin/messages", {
      data: { action: "confirm", projectId: p.id, messageId: held },
      timeout: 60_000,
    });
    expect(confirmed.status(), await confirmed.text()).toBe(200);
    await fakes.script({ replies: [REPLY] });
    expect(await (await draft(request, { projectId: p.id })).json()).toMatchObject({
      drafted: true,
      subject: "Re: Your proposal",
    });
    const [answer] = await promptsSince(fakes, since);
    expect(answer).toMatch(
      /The partner's message being answered \(Sam\):\n"""\nHELD-PARTNER-SENTINEL Could we add a second shooter\?\n"""/,
    );
    expect(answer).not.toContain("The client's message being answered");
    expect(answer).toContain(PARTNER_RULE);
  });

  test("the partner's lines are labelled as theirs from the record, never by their address, and a Cc person's mail stays out", async ({
    adminRequest: request,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const planner = stampedAddress("planner");
    const p = await newProject(request, "Draft partner lines", {
      partner: { email: partner, name: "Sam Lane" },
      cc: [planner],
    });
    const at = (n: number) => new Date(Date.now() - (20 - n) * 60_000).toISOString();
    await addMessage(p.id, { direction: "in", body: "CLIENT-1 our first question", sentAt: at(1) });
    await addMessage(p.id, { direction: "out", subject: "Your wedding", body: "JULIAN-2 an answer", sentAt: at(2) });
    await addMessage(p.id, { direction: "in", fromAddr: `Sam Lane <${partner}>`, body: "PARTNER-3 a note of mine", sentAt: at(3) });
    // Someone on the Cc list, with the client copied: the couple sees it, but
    // it isn't the couple writing.
    await addMessage(p.id, {
      direction: "in",
      fromAddr: planner,
      ccAddr: p.email,
      body: "CC-SENTINEL the planner's note",
      sentAt: at(4),
    });
    await addMessage(p.id, { direction: "out", body: "JULIAN-5 another answer", sentAt: at(5) });
    await addMessage(p.id, { direction: "in", fromAddr: partner.toUpperCase(), body: "PARTNER-6 the newest question", sentAt: at(6) });
    // A Cc person's held email after it isn't the couple's, so it doesn't
    // hold the reply back.
    await addMessage(p.id, {
      direction: "in",
      status: "unverified",
      singleSender: true,
      fromAddr: planner,
      body: "CC-HELD-SENTINEL",
      sentAt: at(7),
    });
    const localPart = partner.split("@")[0];

    // The partner's newest message is the one being answered.
    let since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    expect((await (await draft(request, { projectId: p.id })).json()).drafted).toBe(true);
    let [prompt] = await promptsSince(fakes, since);
    expect(prompt).toContain("Client: CLIENT-1");
    expect(prompt).toContain("Julian: JULIAN-2");
    expect(prompt).toContain("Partner (Sam): PARTNER-3");
    expect(prompt).toContain("Julian: JULIAN-5");
    expect(prompt).toMatch(/The partner's message being answered \(Sam\):\n"""\nPARTNER-6 the newest question\n"""/);
    expect(prompt).not.toContain("The client's message being answered");
    expect(prompt).toContain(PARTNER_RULE);
    for (const s of ["CC-SENTINEL", "CC-HELD-SENTINEL"]) expect(prompt).not.toContain(s);
    // No part of the partner's address goes to the provider.
    let sent = await sentSince(fakes, since);
    expect(sent).not.toContain(partner);
    expect(sent).not.toContain(localPart);

    // With no name saved, the label is "Partner", never built from the address.
    await patchProject(p.id, { partner_name: null });
    since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    expect((await (await draft(request, { projectId: p.id })).json()).drafted).toBe(true);
    [prompt] = await promptsSince(fakes, since);
    expect(prompt).toContain("Partner: PARTNER-3");
    expect(prompt).toMatch(/The partner's message being answered:\n"""\nPARTNER-6 the newest question\n"""/);
    expect(prompt).toContain("Client: CLIENT-1");
    sent = await sentSince(fakes, since);
    expect(sent).not.toContain(partner);
    expect(sent).not.toContain(localPart);

    // The client writes last: their message is the one answered, as before,
    // and the partner's newest is a line of the conversation.
    await addMessage(p.id, { direction: "in", body: "CLIENT-8 one more from me", sentAt: at(8) });
    since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    expect((await (await draft(request, { projectId: p.id })).json()).drafted).toBe(true);
    [prompt] = await promptsSince(fakes, since);
    expect(prompt).toMatch(/The client's message being answered:\n"""\nCLIENT-8 one more from me\n"""/);
    expect(prompt).toContain("Partner: PARTNER-6 the newest question");
    expect(prompt).not.toContain("The partner's message being answered");
    expect(prompt).not.toContain(PARTNER_RULE);
  });

  test("a partner taken off leaves the draft: their portal post and inquiry stop being the couple's, and the client's message is the one answered", async ({
    adminRequest: request,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await newProject(request, "Draft partner removed", { partner: { email: partner, name: "Sam Lane" } });
    const at = (n: number) => new Date(Date.now() - (10 - n) * 60_000).toISOString();
    await addMessage(p.id, { direction: "in", subject: "Our date", body: "CLIENT-1 Is June 12 still open?", sentAt: at(1) });
    // The partner posts in the portal, then sends an inquiry from their own
    // address, as the inquiry form files one.
    await addMessage(p.id, {
      direction: "in",
      channel: "portal",
      kind: "portal",
      fromAddr: partner,
      body: "REMOVED-POST-SENTINEL The playlist is in.",
      sentAt: at(2),
    });
    await addMessage(p.id, {
      direction: "in",
      kind: "inquiry",
      fromAddr: partner,
      subject: "New inquiry: Weddings",
      body: "REMOVED-INQUIRY-SENTINEL Could we add an engagement session?",
      sentAt: at(3),
    });
    const localPart = partner.split("@")[0];

    // While the partner is on the project, both are the couple's: the post is
    // a line of the conversation, and the inquiry, the newest, is answered as
    // the partner's.
    let since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    expect((await (await draft(request, { projectId: p.id })).json()).drafted).toBe(true);
    let [prompt] = await promptsSince(fakes, since);
    expect(prompt).toContain("Partner (Sam): REMOVED-POST-SENTINEL");
    expect(prompt).toMatch(
      /The partner's message being answered \(Sam\):\n"""\nREMOVED-INQUIRY-SENTINEL Could we add an engagement session\?\n"""/,
    );

    // Taken off: neither is the couple's writing now, so neither reaches the
    // model, no line of the conversation is the partner's, and the client's
    // message is the one answered, in an email that isn't to the partner.
    await patchProject(p.id, { partner_email: null });
    since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    expect((await (await draft(request, { projectId: p.id })).json()).drafted).toBe(true);
    [prompt] = await promptsSince(fakes, since);
    for (const s of ["REMOVED-POST-SENTINEL", "REMOVED-INQUIRY-SENTINEL"]) expect(prompt).not.toContain(s);
    expect(withoutSamples(prompt)).not.toMatch(/^Partner\b/m);
    expect(prompt).not.toContain("The partner's message being answered");
    expect(prompt).not.toContain(PARTNER_RULE);
    expect(prompt).toMatch(/The client's message being answered:\n"""\nCLIENT-1 Is June 12 still open\?\n"""/);
    // The owner's thread names those rows by address; the model never sees it.
    const sent = await sentSince(fakes, since);
    expect(sent).not.toContain(partner);
    expect(sent).not.toContain(localPart);
  });

  test("the questionnaire's marker is its keyed address for the couple alone and the bare one with someone in Cc, in the text and the HTML, and no line promises a filled-in form", async ({
    adminRequest: request,
    fakes,
    baseURL,
  }) => {
    const p = await newProject(request, "Draft cc kickoff");
    const key = formKeyFor(p.id);
    const bare = `${baseURL}/questionnaire/weddings?project=${p.id}`;
    const keyed = `${bare}&key=${key}`;
    const reply = "Subject: The form\n\nHi,\n\nHere it is: [[questionnaire]]\n\nJulian";
    const named = (href: string) => `<p>Hi,</p><p>Here it is: ${anchor(href, LINK_WORDS.questionnaire)}</p><p>Julian</p>`;

    // No Cc: the Planning kickoff's lead promises a filled-in form, and the
    // marker comes back as the keyed address, its key once.
    let since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [reply] });
    let drafted = await ask(request, { projectId: p.id, templateId: "planning-kickoff" });
    let [prompt] = await promptsSince(fakes, since);
    expect(prompt).toContain("It's already filled in with what I have: [[questionnaire]]");
    expect(await sentSince(fakes, since)).not.toContain("key=");
    expect(drafted.bodyHtml).toBe(named(keyed));
    expect(drafted.body).toBe(`Hi,\n\nHere it is: ${LINK_WORDS.questionnaire} (${keyed})\n\nJulian`);
    expect(count(drafted.body, "key=")).toBe(1);

    // With a Cc: the template's lead is the unkeyed set's, nothing promises a
    // filled-in form, and the marker comes back as the bare address.
    since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [reply] });
    drafted = await ask(request, { projectId: p.id, templateId: "planning-kickoff", cc: true });
    expect(drafted.drafted).toBe(true);
    [prompt] = await promptsSince(fakes, since);
    expect(prompt).toContain("Here it is: [[questionnaire]]");
    expect(withoutSamples(prompt)).not.toContain("already filled in");
    expect(await sentSince(fakes, since)).not.toContain("key=");
    expect(drafted.bodyHtml).toBe(named(bare));
    expect(drafted.body).toBe(`Hi,\n\nHere it is: ${LINK_WORDS.questionnaire} (${bare})\n\nJulian`);
    expect(`${drafted.body}${drafted.bodyHtml}`).not.toContain("key=");

    // A keyed link pasted into the steer is offered without its key, and the
    // draft keeps it bare.
    since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: ["Subject: The form\n\nHi,\n\nHere it is: [[questionnaire]]\nOr [[link-1]].\n\nJulian"] });
    drafted = await ask(request, { projectId: p.id, templateId: "planning-kickoff", cc: true, instructions: `Send them ${keyed} please` });
    const sent = await sentSince(fakes, since);
    expect(sent).toContain("Send them [[link-1]] please");
    expect(sent).not.toContain("key=");
    expect(drafted.bodyHtml).toBe(
      `<p>Hi,</p><p>Here it is: ${anchor(bare, LINK_WORDS.questionnaire)}<br>Or ${anchor(bare, "localhost")}.</p><p>Julian</p>`,
    );
    expect(`${drafted.body}${drafted.bodyHtml}`).not.toContain("key=");

    // Any template's questionnaire line reads without the promise.
    since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    await draft(request, { projectId: p.id, templateId: "inquiry-reply", cc: true });
    [prompt] = await promptsSince(fakes, since);
    expect(prompt).toContain("there's one thing that helps me prepare: [[questionnaire]]");
    expect(withoutSamples(prompt)).not.toContain("already filled in");
    expect(await sentSince(fakes, since)).not.toContain("key=");
  });

  test("a questionnaire link pasted into the steer reaches the model as a marker, never an address, and comes back keyed once", async ({
    adminRequest: request,
    fakes,
    baseURL,
  }) => {
    const p = await newProject(request, "Draft steer link");
    const key = formKeyFor(p.id);
    const bare = `${baseURL}/questionnaire/weddings?project=${p.id}`;
    const keyed = `${bare}&key=${key}`;
    const since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: ["Subject: The form\n\nHi,\n\nHere it is: [[questionnaire]]\nOr [[link-1]].\n\nJulian"] });
    // The keyed address is the questionnaire's own; the bare one is offered
    // as Julian's, keyed for the couple.
    const drafted = await ask(request, {
      projectId: p.id,
      templateId: "planning-kickoff",
      instructions: `Send them ${keyed} or ${bare} please`,
    });
    const sent = JSON.stringify((await fakes.calls("ai")).slice(since).map((c) => c.body));
    expect(sent).toContain("Send them [[questionnaire]] or [[link-1]] please");
    expect(sent).not.toContain("key=");
    expect(sent).not.toContain(`project=${p.id}`);
    expect(drafted.bodyHtml).toBe(
      `<p>Hi,</p><p>Here it is: ${anchor(keyed, LINK_WORDS.questionnaire)}<br>Or ${anchor(keyed, "localhost")}.</p><p>Julian</p>`,
    );
    expect(drafted.body).not.toContain(`${keyed}&key=`);
    expect(count(drafted.body, "key=")).toBe(2);
  });

  test("links the template carries survive the draft as named links", async ({ adminRequest: request, fakes, baseURL }) => {
    const calls = siteSettingsFallback.calls;
    const cases: { status?: string; template: string; marker: string; link: string; words: string }[] = [
      {
        status: "delivered",
        template: "gallery-delivery",
        marker: "review",
        link: siteSettingsFallback.googleProfileUrl ?? "",
        words: LINK_WORDS.review,
      },
      { status: "complete", template: "anniversary", marker: "inquire", link: `${baseURL}/inquire`, words: LINK_WORDS.inquire },
      {
        status: "lost",
        template: "re-engagement",
        marker: "discovery-call",
        link: calls.discoveryCall.url,
        words: LINK_WORDS["discovery-call"],
      },
      {
        template: "planning-kickoff",
        marker: "planning-call",
        link: calls.weddingTimelineCall.url,
        words: LINK_WORDS["timeline-call"],
      },
    ];
    cases.push({
      template: "inquiry-reply",
      marker: "packages",
      link: `${SITE_URL}/services/weddings`,
      words: LINK_WORDS.packages,
    });
    for (const c of cases) {
      expect(c.link, c.template).toMatch(/^https?:\/\//);
      const p = await newProject(request, `Draft keeps ${c.template}`);
      // From the day the listed prices start, so the pricing page is linked.
      await patchProject(p.id, { created_at: "2027-01-02T17:00:00Z", ...(c.status ? { status: c.status } : {}) });
      await fakes.script({ replies: [`Subject: Hello\n\nHi,\n\nHere it is:\n[[${c.marker}]]\n\nJulian`] });
      const drafted = await ask(request, { projectId: p.id, templateId: c.template });
      expect(drafted.bodyHtml, c.template).toBe(`<p>Hi,</p><p>Here it is:<br>${anchor(c.link, capital(c.words))}</p><p>Julian</p>`);
      expect(drafted.body, c.template).toContain(`Here it is:\n${capital(c.words)}: ${c.link}`);
    }
  });

  test("Compose drafts a plain reply, and the send records that it began as an AI draft", async ({
    adminRequest: request,
    adminPage: page,
    fakes,
  }) => {
    const p = await newProject(request, "Draft compose");
    // A saved thread summary, so the counted AI calls stay the drafter's
    // even with the tab's own first run turned on.
    await seedSummary(p.id);
    await page.goto(`/admin/projects/${p.id}?tab=messages`);
    await openComposeBar(page);
    const panel = page.locator("#compose");
    await expect(panel.getByRole("combobox", { name: "Email template" })).toHaveValue("");
    await expect(panel.getByText("Draft a reply with AI")).toBeVisible();
    await expect(panel.getByLabel("Extra instructions for the AI draft")).toHaveAttribute("maxlength", "600");
    // Nothing from the client yet: it says so, and asks the AI nothing. A
    // press before the page has woken up is lost, so it's pressed until the
    // panel answers.
    const since = (await fakes.calls("ai")).length;
    const draftWithAi = panel.getByRole("button", { name: "Draft with AI" });
    await expect(async () => {
      await draftWithAi.click();
      await expect(panel.getByText("There's no message from the client to answer yet. Pick a template, or add a steer.")).toBeVisible({
        timeout: 2_000,
      });
    }).toPass();
    expect(await promptsSince(fakes, since)).toEqual([]);

    await addMessage(p.id, { direction: "in", body: "Do you shoot film as well?", subject: "Film?" });
    await page.reload();
    await openComposeBar(page);
    const body = await editor(panel, "Email body");
    await fakes.script({ replies: ["Subject: Re: Film?\n\nHi,\n\nI do, on request.\n\nJulian"] });
    const asked = (await fakes.calls("ai")).length;
    // The editor has mounted, so the page is awake and one press drafts. A
    // second would wait out the first ("Drafting…") and draft again over it.
    await draftWithAi.click();
    await expect.poll(() => richText(body)).toBe("Hi,\n\nI do, on request.\n\nJulian");
    expect(await promptsSince(fakes, asked)).toHaveLength(1);
    // The client's subject is the conversation's: shown read-only, beside the
    // New subject switch, and the reply goes under it.
    const subject = panel.getByRole("textbox", { name: "Subject", exact: true });
    await expect(subject).toHaveValue("Re: Film?");
    await expect(subject).toHaveAttribute("readonly", "");
    // Edited in place, then sent: still an AI draft, its words as typed.
    await replaceInRich(body, "I do, on request.", "I do, on request, and I love it.");
    await expect.poll(() => richText(body)).toBe("Hi,\n\nI do, on request, and I love it.\n\nJulian");
    await panel.getByRole("button", { name: "Send to client" }).click();
    await expect(panel.getByText(/^Sent to the client\./)).toBeVisible(SEND_WAIT);
    const { data } = await testStore()!
      .from("client_messages")
      .select("ai_drafted, body_text, body_html, subject")
      .eq("project_id", p.id)
      .eq("direction", "out");
    expect(data).toEqual([
      {
        ai_drafted: true,
        body_text: "Hi,\n\nI do, on request, and I love it.\n\nJulian",
        body_html: "<p>Hi,</p><p>I do, on request, and I love it.</p><p>Julian</p>",
        subject: "Re: Film?",
      },
    ]);
  });

  test("a draft that doesn't come says so once, under its button and in view on a phone, and changes nothing", async ({
    adminRequest: request,
    adminPage: page,
  }) => {
    test.slow();
    const p = await newProject(request, "Draft none");
    await seedSummary(p.id);
    // null: no answer at all.
    let answer: { status?: number; json?: unknown; body?: string } | null = null;
    await page.route("**/api/admin/draft-email", (route) => (answer ? route.fulfill(answer) : route.abort()));
    await page.setViewportSize(PHONE);
    await page.goto(`/admin/projects/${p.id}?tab=messages`);
    await openComposeBar(page);
    const panel = page.locator("#compose");
    const body = await editor(panel, "Email body");
    const subject = panel.getByRole("textbox", { name: "Subject", exact: true });
    const steer = panel.getByLabel("Extra instructions for the AI draft");
    const draftWithAi = panel.getByRole("button", { name: "Draft with AI" });
    // The box the button is in, and the one alert on the panel.
    const box = draftWithAi.locator("xpath=../..");
    const alert = panel.getByRole("alert");
    const mine = "Hi,\n\nAre you two free at [time]?";
    await subject.fill("About June");
    await writeRich(body, mine);
    await steer.fill("warmer tone");

    const OWN = "No draft came back. Try again, or write it yourself.";
    for (const [given, line] of [
      [{ json: { ok: true, drafted: false, reason: "empty" } }, OWN],
      [{ status: 429, json: { error: "Too many requests. Wait a moment and try again." } }, "Too many requests. Wait a moment and try again."],
      [{ json: { ok: true, drafted: false, reason: "refused" } }, OWN],
      [
        { status: 401, json: { error: "Not authorized." } },
        "You're signed out. Sign in again in another tab, then try again. What you typed is still here.",
      ],
      [null, "Couldn't reach the site. Check your connection and try again."],
      [{ status: 502, json: { error: "Couldn't draft right now. Try again." } }, "Couldn't draft right now. Try again."],
      [{ status: 504, body: "<h1>An error occurred</h1>" }, "Couldn't draft. Try again."],
    ] as const) {
      answer = given;
      await draftWithAi.click();
      await expect(alert, line).toHaveText(line);
      await expect(box.getByRole("alert")).toBeInViewport();
      await expect(subject).toHaveValue("About June");
      await expect(steer).toHaveValue("warmer tone");
      expect(await richText(body)).toBe(mine);
    }

    // A send that's stopped says why beside Send, and the draft's line goes.
    await panel.getByRole("button", { name: "Send to client" }).click();
    await expect(alert).toHaveText("Fill these in first: [time].");
    await expect(box.getByRole("alert")).toHaveCount(0);

    // With a template on screen the line says to write it from that.
    answer = { json: { ok: true, drafted: false, reason: "empty" } };
    const picker = panel.getByRole("combobox", { name: "Email template" });
    await picker.selectOption("inquiry-reply");
    await expect(alert).toHaveCount(0);
    await draftWithAi.click();
    await expect(alert).toHaveText("No draft came back. Try again, or write it from the template.");
    // Back on the email of his own, as he left it.
    await picker.selectOption("");
    await expect(subject).toHaveValue("About June");
    await expect.poll(() => richText(body)).toBe(mine);
  });

  test("a draft never takes the place of words typed while it was on its way", async ({
    adminRequest: request,
    adminPage: page,
  }) => {
    const p = await newProject(request, "Draft late");
    await seedSummary(p.id);
    // The first draft is held until words have been typed.
    let release = () => {};
    const typed = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/admin/draft-email", async (route) => {
      await typed;
      await route.fulfill({ json: { ok: true, drafted: true, subject: "Late", body: "LATE-DRAFT", bodyHtml: "<p>LATE-DRAFT</p>" } });
    });
    await page.goto(`/admin/projects/${p.id}?tab=messages`);
    await openComposeBar(page);
    const panel = page.locator("#compose");
    const body = await editor(panel, "Email body");
    await panel.getByLabel("Extra instructions for the AI draft").fill("say hello");
    await panel.getByRole("button", { name: "Draft with AI" }).click();
    await expect(panel.getByRole("button", { name: "Drafting…" })).toBeVisible();
    await writeRich(body, "Typed meanwhile.");
    release();
    await expect(panel.getByRole("alert")).toHaveText(
      "The email changed while this was drafting, so the draft wasn't used. Draft it again.",
    );
    expect(await richText(body)).toBe("Typed meanwhile.");

    // Asked again with nothing typed since, it goes in, and says what it is.
    await panel.getByRole("button", { name: "Draft with AI" }).click();
    await expect.poll(() => richText(body)).toBe("LATE-DRAFT");
    await expect(panel.getByRole("status").filter({ hasText: "AI draft. Review and edit before sending." })).toBeVisible();
    await expect(panel.getByRole("alert")).toHaveCount(0);
  });

  test("a draft written while Studio couldn't be read says its prices may be old for as long as it's kept", async ({
    adminRequest: request,
    adminPage: page,
  }) => {
    const p = await newProject(request, "Draft old prices");
    await seedSummary(p.id);
    let oldPrices = true;
    await page.route("**/api/admin/draft-email", (route) =>
      route.fulfill({
        json: { ok: true, drafted: true, subject: "Hello", body: "PRICED-DRAFT", bodyHtml: "<p>PRICED-DRAFT</p>", ...(oldPrices ? { oldPrices } : {}) },
      }),
    );
    await page.goto(`/admin/projects/${p.id}?tab=messages`);
    await openComposeBar(page);
    const panel = page.locator("#compose");
    const warning = panel.getByText("Studio didn't answer, so prices here may be out of date.");
    const draftWithAi = panel.getByRole("button", { name: "Draft with AI" });
    await expect(warning).toHaveCount(0);
    await panel.getByLabel("Extra instructions for the AI draft").fill("say hello");
    await draftWithAi.click();
    await expect(warning).toBeVisible();

    // Another template's text has no such prices, and the draft kept behind it
    // still does.
    const picker = panel.getByRole("combobox", { name: "Email template" });
    await picker.selectOption("inquiry-reply");
    await expect(warning).toHaveCount(0);
    await picker.selectOption("");
    await expect.poll(async () => richText(await editor(panel, "Email body"))).toBe("PRICED-DRAFT");
    await expect(warning).toBeVisible();

    // The same after the panel was left.
    const tabs = page.getByRole("navigation", { name: "Project" });
    await tabs.getByRole("link", { name: "Details", exact: true }).click();
    await expect(panel).toHaveCount(0);
    await tabs.getByRole("link", { name: "Messages", exact: true }).click();
    await openComposeBar(page);
    await expect(warning).toBeVisible();

    // A new draft, from Studio's prices, has none of it.
    oldPrices = false;
    await draftWithAi.click();
    await expect(warning).toHaveCount(0);
  });

  test("a send whose answer never came says it may have gone, and sent again as it is goes once, after the panel was left too", async ({
    adminRequest: request,
    adminPage: page,
    fakes,
  }) => {
    const p = await newProject(request, "Send unsure");
    await seedSummary(p.id);
    // The first send goes, and its answer is lost on the way back.
    const keys: string[] = [];
    await page.route("**/api/admin/send-email", async (route) => {
      keys.push((route.request().postDataJSON() as { idempotencyKey: string }).idempotencyKey);
      if (keys.length > 1) return route.continue();
      await route.fetch();
      await route.abort();
    });
    // A template with nothing to fill in, sent without a change to it.
    await page.goto(`/admin/projects/${p.id}?compose=discovery-invite#compose`);
    const panel = page.locator("#compose");
    const body = await editor(panel, "Email body");
    await expect.poll(() => richText(body)).toContain("A quick 15-20 minute call");
    const send = panel.getByRole("button", { name: "Send to client" });
    await send.click();
    await expect(panel.getByRole("alert")).toHaveText(
      "Couldn't tell whether that went through. Send it again as it is: the same email never goes twice. Before changing it, open this page in another tab and check the thread.",
      SEND_WAIT,
    );

    const tabs = page.getByRole("navigation", { name: "Project" });
    await tabs.getByRole("link", { name: "Details", exact: true }).click();
    await expect(panel).toHaveCount(0);
    await tabs.getByRole("link", { name: "Messages", exact: true }).click();
    await openComposeBar(page);
    await expect.poll(async () => richText(await editor(panel, "Email body"))).toContain("A quick 15-20 minute call");
    await send.click();
    await expect(panel.getByText(/^Sent to the client\./)).toBeVisible(SEND_WAIT);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    const sends = (await fakes.calls("resend")).filter((c) => c.path === "/emails" && [c.body?.to].flat().includes(p.email));
    expect(sends).toHaveLength(1);
  });

  // The thread's Reply and the drafter answer the same message: with the
  // partner writing last, that's the partner's.
  test("the partner wrote last: Reply is on their row, and Draft with AI answers their message", async ({
    adminRequest: request,
    adminPage: page,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await newProject(request, "Draft partner reply", { partner: { email: partner, name: "Sam Lane" } });
    const at = (n: number) => new Date(Date.now() - (10 - n) * 60_000).toISOString();
    await addMessage(p.id, { direction: "in", subject: "Our wedding", body: "CLIENT-FIRST Is June 12 free?", sentAt: at(1) });
    await addMessage(p.id, { direction: "out", subject: "Re: Our wedding", body: "JULIAN-ANSWER It is.", sentAt: at(2) });
    await addMessage(p.id, {
      direction: "in",
      fromAddr: `Sam Lane <${partner}>`,
      subject: "Re: Our wedding",
      body: "PARTNER-LAST Could we add a second shooter?",
      sentAt: at(3),
    });
    // A saved thread summary, so the counted AI calls stay the drafter's
    // even with the tab's own first run turned on.
    await seedSummary(p.id);

    await page.goto(`/admin/projects/${p.id}?tab=messages`);
    // The one Reply is in the opened part of the partner's row.
    const reply = page.getByRole("button", { name: "Reply", exact: true });
    await expect(reply).toHaveCount(1);
    await expect(opened(rowOn(page, "PARTNER-LAST")).getByRole("button", { name: "Reply", exact: true })).toBeVisible();

    // Reply opens the bar on the tab's own email, the cursor in the Email body
    // box. A press before the page has woken up is lost, so it's pressed until
    // the bar opens.
    const toggle = page.getByRole("button", { name: "Write email", exact: true });
    await expect(async () => {
      await reply.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "true", { timeout: 2_000 });
    }).toPass();
    const panel = page.locator("#compose");
    const body = await editor(panel, "Email body");
    await expect(body).toBeFocused();
    await expect(panel.getByRole("combobox", { name: "Email template" })).toHaveValue("");

    // Draft with AI answers the partner's message, in an email to both.
    const since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    await panel.getByRole("button", { name: "Draft with AI" }).click();
    await expect.poll(() => richText(body)).toBe("Hi,\n\nThanks for the details.\n\nJulian");
    const prompts = await promptsSince(fakes, since);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatch(
      /The partner's message being answered \(Sam\):\n"""\nPARTNER-LAST Could we add a second shooter\?\n"""/,
    );
    expect(prompts[0]).not.toContain("The client's message being answered");
    expect(prompts[0]).toContain(PARTNER_RULE);
  });

  // What an email teaches the drafter is worked out as it goes: his own
  // sentences (own_text) and how much of the draft is left (kept_share). The
  // markers are in lower case, since a word in capitals reads as a name.
  const taught = async (projectId: string) => {
    const { data } = await testStore()!
      .from("client_messages")
      .select("id, body_text, ai_drafted, own_text, kept_share")
      .eq("project_id", projectId)
      .eq("direction", "out");
    type Row = { id: string; body_text: string; ai_drafted: boolean; own_text: string | null; kept_share: number | null };
    return (data ?? []) as Row[];
  };
  const reply = (request: APIRequestContext, projectId: string) => draft(request, { projectId, instructions: "Say hello." });

  test("an untouched AI draft teaches nothing, a rewritten one teaches his sentences alone, and an email of his own counts whole", async ({
    adminRequest: request,
    adminPage: page,
    fakes,
  }) => {
    const a = await newProject(request, "Draft taught");
    const drafted =
      "Hi there,\n\nIt was a joy to hear about everything you have planned, and the proposal will follow by the end of the week.\n\nTell me if anything changes before then, and we can adjust the plan.\n\nJulian";
    const mine =
      "Thanks so much for the call, the tulipsentinel story made my whole week and I already have a few spots in mind for the two of you and the dog.";
    await fakes.script({ replies: [`Subject: After our call\n\n${drafted}`] });
    expect((await ask(request, { projectId: a.id, instructions: "Say hello." })).drafted).toBe(true);
    const kept = (await readProject(a.id, "ai_results")).ai_results as { drafts?: { result: string[] } };
    expect(kept.drafts?.result).toEqual([drafted]);

    const send = (body: string, aiDrafted?: boolean) =>
      request.post("/api/admin/send-email", {
        data: { projectId: a.id, subject: "After our call", body, idempotencyKey: randomUUID(), aiDrafted },
      });
    const rewritten = drafted.replace(/It was a joy.*week\./, mine);
    const own = "Hi there,\n\nQuick one from me: the lanternsentinel walk is still on, so bring a warm layer and the good shoes, and I'll meet you by the big gate at the top.\n\nThanks,\nJulian";
    expect((await send(drafted, true)).status()).toBe(200);
    expect((await send(rewritten, true)).status()).toBe(200);
    expect((await send(own)).status()).toBe(200);

    const rows = await taught(a.id);
    const row = (body: string) => rows.find((r) => r.body_text === body);
    expect(row(drafted)).toMatchObject({ ai_drafted: true, own_text: "", kept_share: 100 });
    expect(row(rewritten)).toMatchObject({ ai_drafted: true, own_text: mine });
    expect(row(rewritten)!.kept_share).toBeGreaterThan(20);
    expect(row(rewritten)!.kept_share).toBeLessThan(80);
    expect(row(own)).toMatchObject({ ai_drafted: false, own_text: own, kept_share: null });

    // On another client's project, the drafter sees his words and none of its
    // own.
    const b = await newProject(request, "Draft samples");
    const since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    await asNewest(rows.map((r) => r.id), () => reply(request, b.id));
    const samples = samplesOf((await promptsSince(fakes, since))[0]);
    expect(samples).toContain("tulipsentinel");
    expect(samples).toContain("lanternsentinel");
    expect(samples).not.toContain("It was a joy to hear");
    // Never on the project's own drafts: its words are in the conversation.
    const again = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    await asNewest(rows.map((r) => r.id), () => reply(request, a.id));
    expect(samplesOf((await promptsSince(fakes, again))[0])).not.toMatch(/tulipsentinel|lanternsentinel/);

    // Neither column reaches the thread's page.
    await page.goto(`/admin/projects/${a.id}?tab=messages`);
    await expect(page.getByText("lanternsentinel").first()).toBeAttached();
    expect(await page.content()).not.toMatch(/own_?text|kept_?share|voice_?skip/i);
  });

  test("a project keeps its last three drafts", async ({ adminRequest: request, fakes }) => {
    const p = await newProject(request, "Draft kept");
    for (const n of ["one", "two", "three", "four"]) {
      await fakes.script({ replies: [`Subject: Hello\n\nHi there,\n\nThis is draft ${n}.\n\nJulian`] });
      expect((await ask(request, { projectId: p.id, instructions: "Say hello." })).drafted).toBe(true);
    }
    const { drafts } = (await readProject(p.id, "ai_results")).ai_results as { drafts: { result: string[] } };
    expect(drafts.result.map((d) => d.match(/draft (\w+)/)?.[1])).toEqual(["two", "three", "four"]);
  });

  test("a template sent with only its blanks filled in teaches nothing, and one he added to teaches what he added", async ({
    adminRequest: request,
  }) => {
    const p = await newProject(request, "Draft template taught");
    const template = EMAIL_TEMPLATES.find((t) => t.id === "sneak-peek")!;
    const filled = fillTemplate(template.body, { firstName: "Avery", highlightsUrl: "https://site.example/peek" }).replace(
      /\[[^\]]+\]/g,
      "Rose Garden at 4pm",
    );
    const added = "The one by the window with the tulipsentinel light is my favourite of the whole day, and I keep going back to it.";
    const send = (body: string) =>
      request.post("/api/admin/send-email", {
        data: { projectId: p.id, templateId: template.id, subject: "A few favourites", body, idempotencyKey: randomUUID() },
      });
    for (const body of [filled, filled.replace("\n\n", `\n\n${added}\n\n`)]) {
      const res = await send(body);
      expect(res.status(), await res.text()).toBe(200);
    }
    const rows = await taught(p.id);
    expect(rows.map((r) => [r.own_text, r.kept_share]).sort()).toEqual([["", null], [added, null]]);
  });

  // Mail that was never measured (own_text null) counts whole when he wrote it
  // himself, to the client or the partner, and not where a template says it.
  // His mail from Gmail as julian@ (a gmail row) does too, and an automatic
  // reply, kept dropped, never does. Who an email went to is read off its row
  // as it is now: a row filed for a planner's copy gains the client's later.
  test("unmeasured mail counts when it's his own and went to the client; a template's, one to a venue, an automatic one and one he took out don't", async ({
    adminRequest: request,
    fakes,
  }) => {
    const source = await newProject(request, "Draft Gmail source");
    const julian = "Julian Perez <julian@julianperezphotography.com>";
    const words = (marker: string) =>
      `Thanks for walking me through the ${marker} yesterday, it helped a lot. I'll be there an hour before we start to look at the light, and I'll keep out of everyone's way.`;
    const add = (marker: string, over: Parameters<typeof addMessage>[1] | object) =>
      addMessage(source.id, {
        direction: "out",
        kind: "gmail",
        status: "delivered",
        fromAddr: julian,
        toAddr: source.email,
        body: words(marker),
        ...over,
      });
    const ids = [
      await add("clientsentinel", { body: `${words("clientsentinel")}\n> And the quotedsentinel part?` }),
      await add("venuesentinel", { toAddr: "events@venue.example" }),
      await add("autosentinel", { status: "dropped", statusDetail: GMAIL_AUTOMATIC_DETAIL }),
      await add("skippedsentinel", {}),
      await add("copied", { body: fillTemplate(EMAIL_TEMPLATES.find((t) => t.id === "week-of")!.body, { firstName: "Avery" }) }),
      await add("measuredvenue", { toAddr: "events@venue.example" }),
      await add("plannersentinel", { toAddr: "planner@venue.example" }),
    ];
    await patchMessage(ids[3], { voice_skip: true });
    for (const [i, marker] of [[5, "measuredvenue"], [6, "plannersentinel"]] as const) {
      await patchMessage(ids[i], { own_text: words(marker) });
    }
    await patchMessage(ids[6], { to_addr: `planner@venue.example, ${source.email}` });

    const other = await newProject(request, "Draft Gmail samples");
    const since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    await asNewest(ids, () => reply(request, other.id));
    const samples = samplesOf((await promptsSince(fakes, since))[0]);
    expect(samples).toContain("clientsentinel");
    expect(samples).toContain("plannersentinel");
    expect(samples).not.toMatch(/quotedsentinel|venuesentinel|autosentinel|skippedsentinel|measuredvenue/);
    const weekOf = EMAIL_TEMPLATES.find((t) => t.id === "week-of")!.body.split("\n\n")[1].split(/[.!{]/)[0];
    expect(weekOf.length).toBeGreaterThan(10);
    expect(samples).not.toContain(weekOf);
  });

  test("with learning off, a draft has no examples", async ({ adminRequest: request, fakes }) => {
    const p = await newProject(request, "Draft no learning");
    const source = await newProject(request, "Draft no learning source");
    const id = await addMessage(source.id, {
      direction: "out",
      toAddr: source.email,
      body: "Thanks for the switchsentinel yesterday, it helped a lot. I'll be there an hour before we start to look at the light, and I'll keep out of everyone's way.",
    });
    try {
      // The same draft with it on, so an example is there to leave out.
      const before = (await fakes.calls("ai")).length;
      await fakes.script({ replies: [REPLY] });
      await asNewest([id], () => reply(request, p.id));
      expect(samplesOf((await promptsSince(fakes, before))[0])).toContain("switchsentinel");

      await putSetting("voice-learning", false);
      const since = (await fakes.calls("ai")).length;
      await fakes.script({ replies: [REPLY] });
      expect((await reply(request, p.id)).status()).toBe(200);
      const [prompt] = await promptsSince(fakes, since);
      expect(prompt).toContain("Rules for this draft:");
      expect(samplesOf(prompt)).toBe("");
      expect(prompt).not.toContain("<example");
      expect(prompt).not.toContain("switchsentinel");
    } finally {
      await clearSetting("voice-learning");
      await testStore()!.from("client_messages").delete().eq("id", id);
    }
  });

  // Julian's answer from Gmail as julian@ that reached the client is his side
  // of the conversation the drafter reads, as Today counts it: the client's
  // message is answered, and his words are among his lines, although only he
  // sees the row on the thread. One that went only to a venue is neither.
  test("Julian's answer from Gmail to the client is in the conversation and answers the client's message; one to a venue isn't", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "Draft Gmail answer");
    const julian = "Julian Perez <julian@julianperezphotography.com>";
    const at = (n: number) => new Date(Date.now() - (10 - n) * 60_000).toISOString();
    await addMessage(p.id, { direction: "in", body: "CLIENT-ASKS-SENTINEL Do you cover the rehearsal dinner?", sentAt: at(1) });
    await addMessage(p.id, {
      direction: "out",
      kind: "gmail",
      status: "delivered",
      fromAddr: julian,
      toAddr: "events@venue.example",
      subject: "Rehearsal dinner",
      body: "VENUE-GMAIL-SENTINEL Could I see the room before the rehearsal dinner?",
      sentAt: at(2),
    });

    // Sent only to the venue: the client's message still waits for an answer.
    let since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    expect((await (await draft(request, { projectId: p.id })).json()).drafted).toBe(true);
    let [prompt] = await promptsSince(fakes, since);
    expect(prompt).toMatch(/The client's message being answered:\n"""\nCLIENT-ASKS-SENTINEL/);
    expect(prompt).not.toContain("VENUE-GMAIL-SENTINEL");

    // Sent to the client (a venue beside them): the client's message is answered.
    await addMessage(p.id, {
      direction: "out",
      kind: "gmail",
      status: "delivered",
      fromAddr: julian,
      toAddr: `${p.email}, events@venue.example`,
      subject: "Re: Rehearsal dinner",
      body: "GMAIL-ANSWER-SENTINEL Yes, I can cover the rehearsal dinner too.",
      sentAt: at(3),
    });
    since = (await fakes.calls("ai")).length;
    expect(await (await draft(request, { projectId: p.id })).json()).toEqual({ ok: true, drafted: false, reason: "answered" });
    expect(await promptsSince(fakes, since)).toEqual([]);

    // With a steer, a follow-up whose conversation carries his Gmail words as his.
    await fakes.script({ replies: [REPLY] });
    const steered = await (await draft(request, { projectId: p.id, instructions: "Mention the timeline" })).json();
    expect(steered.drafted).toBe(true);
    [prompt] = await promptsSince(fakes, since);
    expect(prompt).toContain("Client: CLIENT-ASKS-SENTINEL");
    expect(prompt).toContain("Julian: GMAIL-ANSWER-SENTINEL");
    expect(prompt).toContain("There's no message of theirs to answer.");
    expect(prompt).not.toContain("The client's message being answered");
    expect(prompt).not.toContain("VENUE-GMAIL-SENTINEL");
  });

  // ── A booking's sessions ──

  // Edge row: a draft on a booking session.
  test("a draft on a booking's session reads every session's lines, each naming its session with no brackets, and the facts name the sessions by the stages the client sees", async ({
    adminRequest: request,
    fakes,
  }) => {
    const { label, engagement, wedding } = await engagementAndWedding(request, "Draft booking", {
      engagement: { status: "delivered" },
      wedding: { status: "contract-signed" },
    });
    const at = (n: number) => new Date(Date.now() - (10 - n) * 60_000).toISOString();
    await addMessage(engagement.id, { direction: "in", body: "ENG-CLIENT-1 where do we meet", sentAt: at(1) });
    await addMessage(engagement.id, { direction: "out", body: "ENG-JULIAN-2 at the waterfront", sentAt: at(2) });
    await addMessage(wedding.id, { direction: "out", subject: "The wedding day", body: "WED-JULIAN-3 it starts at four", sentAt: at(3) });
    await addMessage(wedding.id, { direction: "in", body: "WED-CLIENT-4 four is perfect", sentAt: at(4) });
    await addMessage(engagement.id, { direction: "in", body: "ENG-CLIENT-5 can we order prints", sentAt: at(5) });

    for (const on of [wedding, engagement]) {
      const since = (await fakes.calls("ai")).length;
      await fakes.script({ replies: [REPLY] });
      const drafted = await ask(request, { projectId: on.id });
      // The booking's one subject, from the wedding's Compose email.
      expect(drafted, on.session).toMatchObject({ drafted: true, subject: "Re: The wedding day" });
      const [prompt] = await promptsSince(fakes, since);
      expect(conversationOf(prompt), on.session).toBe(
        [
          `Client, on ${engagement.session}: ENG-CLIENT-1 where do we meet`,
          `Julian, on ${engagement.session}: ENG-JULIAN-2 at the waterfront`,
          `Julian, on ${wedding.session}: WED-JULIAN-3 it starts at four`,
          `Client, on ${wedding.session}: WED-CLIENT-4 four is perfect`,
        ].join("\n\n"),
      );
      expect(conversationOf(prompt), on.session).not.toMatch(/[[\]]/);
      // The answered message names its session too.
      expect(prompt, on.session).toContain(
        `The client's message being answered, on ${engagement.session}:\n"""\nENG-CLIENT-5 can we order prints\n"""`,
      );
      expect(prompt, on.session).toContain(
        `- Sessions in ${label}: ${engagement.session}, ${formatEventDate(engagement.day)}, Delivered; ` +
          `${wedding.session}, ${formatEventDate(wedding.day)}, Booked\n`,
      );
    }
  });

  test("a booking's own contract and payments reach a draft as its terms, amounts and markers, never the credit's note or a paid amount, and a draft opened for one payment names that one", async ({
    adminRequest: request,
    fakes,
  }) => {
    const { id, label, wedding } = await engagementAndWedding(request, "Draft money", {
      wedding: { status: "booked", payment_method: "zelle" },
      engagement: { status: "booked" },
    });
    const added = new Date().toISOString();
    await bookingMoney(id, {
      contract_url: "https://square.example.com/contract",
      payments: [
        { id: "r", kind: "retainer", label: "Retainer", amountCents: 100_000, dueAt: "2099-01-15", url: "https://square.example.com/r", addedAt: added },
        { id: "p", kind: "payment", label: "Second payment", amountCents: 98_000, dueAt: "2099-06-01", url: "https://square.example.com/p", addedAt: added },
        { id: "a", kind: "payment", label: "Album deposit", amountCents: 45_600, paidAt: "2026-12-01", addedAt: added },
        { id: "b", kind: "payment", label: "Travel", paidAt: "2026-12-02", addedAt: added },
      ],
      package_name: "Silver",
      total_cents: 280_000,
      credit_cents: 30_000,
      credit_note: "CREDIT-NOTE for the owner alone",
    });
    const promptFor = async (data: Record<string, unknown>) => {
      const since = (await fakes.calls("ai")).length;
      await fakes.script({ replies: [REPLY] });
      expect((await ask(request, { projectId: wedding.id, ...data })).drafted).toBe(true);
      const [prompt] = await promptsSince(fakes, since);
      expect(prompt).not.toContain("CREDIT-NOTE");
      expect(prompt).not.toContain("$456");
      expect(prompt).not.toContain("square.example.com");
      expect(prompt).not.toContain("Paid on the booking so far");
      expect(withoutSamples(prompt)).not.toMatch(/\d% retainer/);
      expect(prompt).toContain("Never add or subtract amounts, and never state a balance or what is left to pay.");
      return prompt;
    };

    const contract = await promptFor({ templateId: "contract-deposit" });
    expect(contract).toContain("Pay the retainer of $1,000 for your whole booking: [[invoice]]");
    expect(contract).toContain("After the retainer, that leaves:\n- Second payment: $980, due June 1, 2099");
    expect(contract).toContain("- Booking package: Silver\n- Booking total: $2,800\n- Booking credit: $300\n");
    expect(contract).toContain("- Retainer to book: $1,000 for the whole booking");
    expect(contract).toContain(`Payment (an invoice is open):\n- [[invoice]] reads "${LINK_WORDS.invoice}"\n- Invoice due: January 15, 2099`);
    expect(contract).toContain("The booking's total covers every session: never give it as one session's price.");
    expect(contract).toContain("the booking's total and credit, and the payment amounts in the facts.");

    // An add-on on the session: its price is one more the draft may give.
    await patchProject(wedding.id, { add_ons: [{ id: "a", name: "Second photographer", price: "$400" }] });
    const withAddOn = await promptFor({ templateId: "contract-deposit" });
    expect(withAddOn).toContain("- Add-ons: Second photographer ($400)\n");
    expect(withAddOn).toContain(
      "any price but the package price, the add-on prices, the booking's total and credit, and the payment amounts above.",
    );

    const reminder = await promptFor({ templateId: "payment-reminder", pay: "p" });
    expect(reminder).toContain(`your second payment of $980 for ${label} is due on June 1, 2099`);
    expect(reminder).toContain("- Invoice due: June 1, 2099");
    expect(reminder).toContain(
      "- Booking payments still to come: Retainer: $1,000, due January 15, 2099; Second payment: $980, due June 1, 2099",
    );

    // Once the retainer is paid, no draft names one to book.
    await bookingMoney(id, {
      payments: [{ id: "r", kind: "retainer", label: "Retainer", amountCents: 100_000, paidAt: "2026-12-10", addedAt: added }],
    });
    const settled = await promptFor({ templateId: "discovery-recap" });
    expect(settled).not.toContain("- Retainer to book:");
    expect(settled).not.toContain("Payment (an invoice is open)");
    expect(settled).not.toContain("$1,000");

    // A payment with no link yet is still to come, not an open invoice.
    await bookingMoney(id, {
      payments: [
        { id: "r", kind: "retainer", label: "Retainer", amountCents: 100_000, paidAt: "2026-12-10", addedAt: added },
        { id: "p", kind: "payment", label: "Second payment", amountCents: 98_000, dueAt: "2099-06-01", addedAt: added },
      ],
    });
    const unlinked = await promptFor({ instructions: "Say the gallery is nearly ready." });
    expect(unlinked).toContain("- Booking payments still to come: Second payment: $980, due June 1, 2099");
    for (const open of ["Payment (an invoice is open)", "- Invoice due:", "[[invoice]]"]) expect(unlinked).not.toContain(open);
  });

  test("a reminder left and come back to drafts again for the payment it was opened for", async ({
    adminRequest: request,
    adminPage: page,
    fakes,
  }) => {
    const b = await engagementAndWedding(request, "Draft kept payment", { wedding: { status: "contract-signed" } });
    const added = new Date().toISOString();
    const due = (id: string, label: string, amountCents: number, dueAt: string) => ({
      id,
      kind: "payment" as const,
      label,
      amountCents,
      dueAt,
      url: `https://square.example.com/${id}`,
      addedAt: added,
    });
    await bookingMoney(b.id, {
      payments: [due("p", "Second payment", 98_000, "2099-06-01"), due("l", "Final payment", 60_000, "2099-09-01")],
    });
    await page.goto(`/admin/projects/${b.wedding.id}?compose=payment-reminder&pay=l#compose`);
    const panel = page.locator("#compose");
    const body = await editor(panel, "Email body");
    await expect.poll(() => richText(body)).toContain("your final payment of $600");
    await replaceInRich(body, "Just a quick reminder", "A small reminder");

    // Away to another tab and back by the tab's own link, which names no payment.
    const tabs = page.getByRole("navigation", { name: "Project" });
    await tabs.getByRole("link", { name: "Details", exact: true }).click();
    await expect(page.locator("#a-guests")).toBeVisible();
    await tabs.getByRole("link", { name: "Messages", exact: true }).click();
    const kept = await editor(panel, "Email body");
    await expect.poll(() => richText(kept)).toContain("A small reminder");

    const since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: ["Subject: A payment\n\nHi E2E,\n\nAI-REMINDER for the last one.\n\nJulian"] });
    await panel.getByRole("button", { name: "Draft with AI" }).click();
    await expect.poll(() => richText(kept), { timeout: 60_000 }).toContain("AI-REMINDER");
    const [prompt] = await promptsSince(fakes, since);
    expect(prompt).toContain("your final payment of $600");
    expect(prompt).not.toContain("your second payment of $980");
  });

  // Edge row: a draft on a booking session (the inquiry rules on the page's
  // session).
  test("a session's inquiry waits on its own first email, whatever was written on the booking's other session", async ({
    adminRequest: request,
    fakes,
  }) => {
    const { engagement, wedding } = await engagementAndWedding(request, "Draft booking inquiry", {
      engagement: { status: "planning" },
      wedding: { status: "new-inquiry", inquiry_message: "Are you free next fall?" },
    });
    const at = (n: number) => new Date(Date.now() - (10 - n) * 60_000).toISOString();
    await addMessage(engagement.id, { direction: "in", body: "Where do we meet?", sentAt: at(1) });
    await addMessage(engagement.id, { direction: "out", body: "At the waterfront.", sentAt: at(2) });
    const since = (await fakes.calls("ai")).length;
    const reason = async (id: string) => (await ask(request, { projectId: id })).reason;
    expect(await reason(wedding.id)).toBe("inquiry");
    expect(await reason(engagement.id)).toBe("answered");
    // Written on the wedding itself, its inquiry has had its answer.
    await addMessage(wedding.id, { direction: "out", body: "I am, and I would love to.", sentAt: at(3) });
    expect(await reason(wedding.id)).toBe("answered");
    expect(await promptsSince(fakes, since)).toEqual([]);
  });

  // Edge row: a draft on a booking session (no voice sample from any session).
  test("none of a booking's sessions lends a draft on another a voice sample", async ({ adminRequest: request, fakes }) => {
    const { engagement, wedding } = await engagementAndWedding(request, "Draft booking voice", {
      engagement: { status: "planning" },
      wedding: { status: "planning" },
    });
    // Stamped, since an earlier run's samples can still be in the store; in
    // lower-case letters, since a prompt leaves out anything that reads as a
    // name or a number.
    const stamp = String(Date.now()).replace(/\d/g, (d) => "abcdefghij"[Number(d)]);
    const [engSample, wedSample] = [`engsample${stamp}`, `wedsample${stamp}`];
    const long = (marker: string) =>
      `Thanks for walking me through the ${marker} today. I'll be there an hour before the ceremony to scout the light, and I'll send the plan over by the end of the week.`;
    const rows = [
      await addMessage(engagement.id, { direction: "out", toAddr: engagement.email, body: long(engSample) }),
      await addMessage(wedding.id, { direction: "out", toAddr: wedding.email, body: long(wedSample) }),
    ];
    const other = await newProject(request, "Draft booking voice other");
    const samples = await asNewest(rows, async () => {
      const read: Record<string, string> = {};
      for (const id of [engagement.id, wedding.id, other.id]) {
        const since = (await fakes.calls("ai")).length;
        await fakes.script({ replies: [REPLY] });
        expect((await ask(request, { projectId: id, instructions: "Say hello." })).drafted).toBe(true);
        read[id] = samplesOf((await promptsSince(fakes, since))[0]);
      }
      return read;
    });
    for (const id of [engagement.id, wedding.id]) {
      expect(samples[id]).not.toContain(engSample);
      expect(samples[id]).not.toContain(wedSample);
    }
    // Both are samples for another client's project.
    expect(samples[other.id]).toContain(engSample);
    expect(samples[other.id]).toContain(wedSample);
  });

  // Edge row: a booking label or session name holding "[[portal]]".
  test("a booking's name and its sessions' names holding [[portal]] form no marker, and no bracket of theirs reaches the conversation's lines", async ({
    adminRequest: request,
    fakes,
  }) => {
    const { engagement, wedding } = await engagementAndWedding(request, "Draft booking markers", {
      label: "Our [[portal]] booking",
      engagement: { status: "planning", project_name: "The [[portal]] shoot" },
      wedding: { status: "planning", project_name: "[[proposal]] day [venue]" },
    });
    const at = (n: number) => new Date(Date.now() - (10 - n) * 60_000).toISOString();
    await addMessage(engagement.id, { direction: "in", body: "NAMED-1 a question", sentAt: at(1) });
    await addMessage(wedding.id, { direction: "out", body: "NAMED-2 an answer", sentAt: at(2) });
    await addMessage(wedding.id, { direction: "in", body: "NAMED-3 the newest", sentAt: at(3) });
    const since = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [REPLY] });
    expect((await ask(request, { projectId: wedding.id })).drafted).toBe(true);
    const [prompt] = await promptsSince(fakes, since);
    expect(conversationOf(prompt)).toBe(
      ["Client, on The portal shoot: NAMED-1 a question", "Julian, on proposal day venue: NAMED-2 an answer"].join("\n\n"),
    );
    // The facts keep the names' words, their brackets single.
    expect(prompt).toContain(
      `- Sessions in Our [portal] booking: The [portal] shoot, ${formatEventDate(engagement.day)}, Planning your day; ` +
        `[proposal] day [venue], ${formatEventDate(wedding.day)}, Planning your day\n`,
    );
    // The one "[[portal]]" is the site's own, in the list of links, and no
    // proposal is on the project.
    expect(prompt).toContain(`- [[portal]] reads "${LINK_WORDS.portal}"`);
    const outsideTheList = withoutSamples(prompt)
      .split("\n")
      .filter((line) => !line.startsWith("- [["))
      .join("\n");
    expect(outsideTheList).not.toContain("[[portal]]");
    expect(withoutSamples(prompt)).not.toContain("[[proposal]]");
  });

  // Edge row: swapped roles in a draft.
  test("with the two people's roles swapped between the sessions, a draft labels each one way on every line, as the page's session has them", async ({
    adminRequest: request,
    fakes,
  }) => {
    const avery = stampedAddress("draft roles avery");
    const sam = stampedAddress("draft roles sam");
    const { engagement, wedding } = await engagementAndWedding(request, "Draft booking roles", {
      wedding: { status: "planning", email: avery, client_name: "Avery Lane", partner_email: sam, partner_name: "Sam Reed" },
      engagement: { status: "planning", email: sam, client_name: "Sam Reed", partner_email: avery, partner_name: "Avery Lane" },
    });
    const at = (n: number) => new Date(Date.now() - (10 - n) * 60_000).toISOString();
    await addMessage(wedding.id, { direction: "in", fromAddr: avery, body: "AVERY-WED-1 a question", sentAt: at(1) });
    await addMessage(engagement.id, { direction: "in", fromAddr: avery, body: "AVERY-ENG-2 another one", sentAt: at(2) });
    await addMessage(wedding.id, { direction: "in", fromAddr: sam, body: "SAM-WED-3 a note of mine", sentAt: at(3) });
    await addMessage(engagement.id, { direction: "in", fromAddr: sam, body: "SAM-ENG-4 the newest", sentAt: at(4) });

    const reads = [
      { on: wedding, averyAs: "Client", samAs: "Partner (Sam)", answering: `The partner's message being answered (Sam), on ${engagement.session}:`, toPartner: true },
      { on: engagement, averyAs: "Partner (Avery)", samAs: "Client", answering: `The client's message being answered, on ${engagement.session}:`, toPartner: false },
    ];
    for (const { on, averyAs, samAs, answering, toPartner } of reads) {
      const since = (await fakes.calls("ai")).length;
      await fakes.script({ replies: [REPLY] });
      expect((await ask(request, { projectId: on.id })).drafted, on.session).toBe(true);
      const [prompt] = await promptsSince(fakes, since);
      expect(conversationOf(prompt), on.session).toBe(
        [
          `${averyAs}, on ${wedding.session}: AVERY-WED-1 a question`,
          `${averyAs}, on ${engagement.session}: AVERY-ENG-2 another one`,
          `${samAs}, on ${wedding.session}: SAM-WED-3 a note of mine`,
        ].join("\n\n"),
      );
      expect(prompt, on.session).toContain(`${answering}\n"""\nSAM-ENG-4 the newest\n"""`);
      expect(prompt.includes(PARTNER_RULE), on.session).toBe(toPartner);
    }
  });

  // Edge row: a held email on A, before and after Julian writes on B (the
  // page's side is in messages-tab.spec.ts).
  test("a held email holds a reply back on its own session alone: the other drafts, or doesn't, as the booking's newest message says", async ({
    adminRequest: request,
    fakes,
  }) => {
    const { engagement, wedding } = await engagementAndWedding(request, "Draft booking held", {
      engagement: { status: "planning" },
      wedding: { status: "planning" },
    });
    const at = (n: number) => new Date(Date.now() - (10 - n) * 60_000).toISOString();
    await addMessage(engagement.id, { direction: "out", body: "A first note.", sentAt: at(1) });
    await addMessage(wedding.id, { direction: "in", body: "WED-ASK-SENTINEL Is June open?", sentAt: at(2) });
    await addMessage(engagement.id, {
      direction: "in",
      status: "unverified",
      singleSender: true,
      body: "HELD-SENTINEL One more thing.",
      sentAt: at(3),
    });
    const held = { ok: true, drafted: false, reason: "held", who: "E2E" };
    let since = (await fakes.calls("ai")).length;
    expect(await ask(request, { projectId: engagement.id })).toEqual(held);
    expect(await promptsSince(fakes, since)).toEqual([]);
    await fakes.script({ replies: [REPLY] });
    expect((await ask(request, { projectId: wedding.id })).drafted).toBe(true);
    const [prompt] = await promptsSince(fakes, since);
    expect(prompt).toContain(
      `The client's message being answered, on ${wedding.session}:\n"""\nWED-ASK-SENTINEL Is June open?\n"""`,
    );
    expect(prompt).not.toContain("HELD-SENTINEL");

    await addMessage(wedding.id, { direction: "out", body: "It is.", sentAt: at(4) });
    since = (await fakes.calls("ai")).length;
    expect(await ask(request, { projectId: engagement.id })).toEqual(held);
    expect(await ask(request, { projectId: wedding.id })).toEqual({ ok: true, drafted: false, reason: "answered" });
    expect(await promptsSince(fakes, since)).toEqual([]);
  });
});
