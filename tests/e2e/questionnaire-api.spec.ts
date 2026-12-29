import { createHash } from "node:crypto";
import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect, hasTestStore, type FakeCall, type Fakes } from "./support/fixtures";
import { BLOB_STORE_HOST, uniqueFile } from "./support/blob";
import { formKeyFor } from "./support/auth-secret";
import { bccOf, ccOf, toOf } from "./support/inbound";
import { advanceToLastSection, completeQuestionnaire, satisfyVisible, without } from "./support/questionnaire";
import { newBooking } from "./support/bookings";
import {
  freeDay,
  newProject,
  patchProject,
  readProject,
  stampedAddress,
  testStore,
  type NewProjectOptions,
} from "./support/test-store";
import { STUDIO_TIME_ZONE, formatHumanDate } from "../../src/lib/field-format";
import { answerLabel, fileAnswerProblem, getQuestionnaire, type Questionnaire } from "../../src/lib/questionnaires";
import { siblingForm } from "../../src/lib/questionnaire-bundles";
import { retiredOn } from "../../src/lib/retired-questions";
import { fileKey } from "../../src/lib/uploads";
import { projectDisplayName, sessionName } from "../../src/lib/project-name";

// Coverage for /api/questionnaire. The honeypot, a missing or unknown service,
// missing required fields and a file answer that isn't one of the form's own
// uploads all return before the route captures a client record, so none of
// these writes to the store. With the test store, a valid submission lands on
// a project, and what becomes of it there turns on trust: the project's key
// posted with its id, or the poster signed in to the portal as the project's
// client or partner. Trusted answers are applied: a booked project moves on to
// Planning, a prospect keeps its place, and the owner's email links each
// uploaded file through the file route. On a project that has answers they
// join them: what the visitor changed changes, the rest stay, and the alert
// opens with what changed (the describe block "answers onto a project that has
// some"). A form that opened signed in and comes without that sign-in is
// refused, whatever the project has. An earlier answer goes to the owner, and
// in the plan PDF to the client or partner, and is never in the poster's
// answer or an error. Without the link (no key, a wrong or another project's
// key, a second photographer's or the studio's sign-in) answers onto a project
// that has some are held for the owner's review (Accept, which joins them to
// the project's, or Discard, at /api/admin/questionnaire/held), and onto one
// with none they only fill what's empty. The same answers sent again without
// the link change nothing, and the same send (its sendId) emails and texts
// once (the describe block "a questionnaire sent twice"). Applied answers that
// replace a different date, partner's name, guest count or package say so in
// the alert and the activity log, and on a booked project the date and the
// package stay, and both say what the answers gave; the poster gets the same
// neutral answer whatever became of them, a new project included. Answers
// written to a project carry when they came in (questionnaire_at): the
// submit's time, or for an accepted held set, the time it was held. `keyless`
// (the shared fixture) posts with no cookies at all. The project's link takes
// the partner's answers too (their own email with the project's id and key):
// those are read from the partner's side, so the client's own name and email
// are never filled from them, and the confirmation goes to the partner alone.
// Without the link, the address's open projects are ranked the forms' way (the
// service's, not lost, their own before the partner's, Booked or later,
// newest), so the partner's answers reach the couple's project. On a booking's
// session answers without the session's link are always held, on the session
// the hold picks, and the session's keyed link takes them without the package
// (the describe block "a booking's sessions" says how). The check that
// submitted answers name only the form's own uploads (fileAnswerProblem) is
// checked without a server at the end.

const OWNER = "owner@example.com"; // INQUIRY_TO in playwright.config.ts
const HELD_ROUTE = "/api/admin/questionnaire/held";
// What the owner's alert opens with for answers without the link, word for
// word.
const HELD_LINE =
  "These answers came without the project's link, so they're held. Accept or Discard them on the project. Its current answers are unchanged.";
const FILLED_LINE =
  "These came without the project's link, so they only filled empty fields and the status didn't move.";
// What it opens with when the same answers are there already.
const ALREADY_LINE = "These answers are already on the project.";
// What follows it while other answers are held on that project.
const OTHER_WAITING_LINE = "A different set is still waiting for review.";
const WAITING_LINE = "These answers are already waiting for your review.";
// What a held set's Accept or Discard answers once newer answers replaced it,
// and once nothing is held.
const STALE = "Newer answers came in. Reload the page.";
const HANDLED = "These answers were already handled. Reload the page.";
// The route's answer to a submit without the link, whether its answers were
// held, filled an empty project or started a new one, so the poster never
// learns whether the address has a project or the project had answers.
const NEUTRAL = { ok: true, attachedToProject: false, applied: false };

// From its own address, so a rerun on a server still up stays under the
// submission limit.
const freshAddress = () => `10.251.${Math.floor(Math.random() * 250)}.${2 + Math.floor(Math.random() * 250)}`;

// Posts a form through `ctx`, from its own address.
const submit = (ctx: APIRequestContext, data: object) =>
  ctx.post("/api/questionnaire", { headers: { "x-forwarded-for": freshAddress() }, data });

// Answers a project already has, as an earlier submit left them.
const EARLIER = JSON.stringify({ fullName: "E2E Earlier", vibe: "E2E earlier vibe" });
// What a project holds of its answers, and its held set.
const ANSWERS = "questionnaire_snapshot, package, event_date, partner_name, guest_count, status, documents";
const HELD = "questionnaire_pending, questionnaire_pending_service, questionnaire_pending_at, questionnaire_pending_pdf";
const NOTHING_HELD = {
  questionnaire_pending: null,
  questionnaire_pending_service: null,
  questionnaire_pending_at: null,
  questionnaire_pending_pdf: null,
};
const heldSet = (id: string) => readProject(id, HELD);
// A project's answers, by question.
type Answers = Record<string, string | string[]>;
const answersOn = async (id: string) =>
  JSON.parse(String((await readProject(id, "questionnaire_snapshot")).questionnaire_snapshot)) as Answers;
// When a project's current answers came in (questionnaire_at), in
// milliseconds: NaN for none.
const answeredAt = async (id: string) => Date.parse(String((await readProject(id, "questionnaire_at")).questionnaire_at));
// That an answers time was stamped by a write made from `since` to now. The
// app runs on the suite's machine, so their clocks agree.
const expectStampedSince = (at: number, since: number) => {
  expect(at).toBeGreaterThanOrEqual(since - 1000);
  expect(at).toBeLessThanOrEqual(Date.now() + 1000);
};
// The notes in a project's activity log, oldest first.
async function notesOf(id: string): Promise<string[]> {
  const { status_history: history } = (await readProject(id, "status_history")) as {
    status_history: { kind?: string; note?: string }[] | null;
  };
  return (history ?? []).filter((e) => e.kind === "note").map((e) => String(e.note));
}
// The stored weddings plan PDFs, by address.
const planPdfs = async (fakes: Fakes) =>
  (await fakes.blobs()).filter((b) => b.pathname.startsWith("client-plans/wedding-day-plan-")).map((b) => b.url);
// The owner's newest alert.
const lastAlert = async (fakes: Fakes) =>
  (await fakes.calls("resend")).filter((c) => c.path === "/emails" && toOf(c).includes(OWNER)).at(-1);

test("questionnaire: honeypot (hp_company) triggers a silent success", async ({
  request,
}) => {
  const res = await request.post("/api/questionnaire", {
    headers: { "x-forwarded-for": "10.99.7.1" },
    data: { service: "weddings", hp_company: "bot-filled", answers: {} },
  });
  expect(res.status()).toBe(200);
  const json = await res.json();
  expect(json.ok).toBe(true);
});

test("questionnaire: a stray `company` key is NOT treated as the honeypot", async ({
  request,
}) => {
  // The honeypot key is hp_company (matching the form's hidden input + the
  // inquiry route). A value under `company` must be ignored — so it falls
  // through to normal required-field validation (here, 400) rather than a silent
  // honeypot success. Guards the form/route key-alignment from regressing.
  const res = await request.post("/api/questionnaire", {
    headers: { "x-forwarded-for": "10.99.7.5" },
    data: { service: "weddings", company: "bot-filled", answers: {} },
  });
  expect(res.status()).toBe(400);
});

test("questionnaire: missing service → 400", async ({ request }) => {
  const res = await request.post("/api/questionnaire", {
    headers: { "x-forwarded-for": "10.99.7.2" },
    data: { answers: {} },
  });
  expect(res.status()).toBe(400);
});

test("questionnaire: unknown service slug → 400", async ({ request }) => {
  // Inherited names too: they are no service, not a crash.
  // One request per address, so a rerun on a server still up stays under the
  // submission limit.
  for (const [i, service] of ["not-a-real-service", "constructor", "__proto__"].entries()) {
    const res = await request.post("/api/questionnaire", {
      headers: { "x-forwarded-for": `10.99.7.${30 + i}` },
      data: { service, answers: {} },
    });
    expect(res.status(), service).toBe(400);
    expect((await res.json()).error, service).toBe("This questionnaire isn't on the site any more.");
  }
});

test("questionnaire: missing required fields → 400 (not a 500)", async ({
  request,
}) => {
  // An empty answers object should fail required-field validation cleanly —
  // never reach (or crash in) the capture code that runs after a valid submit.
  const res = await request.post("/api/questionnaire", {
    headers: { "x-forwarded-for": "10.99.7.4" },
    data: { service: "weddings", answers: {} },
  });
  expect(res.status()).toBe(400);
  const text = await res.text();
  expect(text.toLowerCase()).toContain("missing required field");
});

test("questionnaire: an answer over the limit → 400, naming its question", async ({ request, fakes }) => {
  const form = portraiture("e2e-q-long@example.com", "", { answers: { vibe: "a".repeat(5001) } });
  const res = await submit(request, form);
  expect(res.status()).toBe(400);
  const { label } = getQuestionnaire("portraiture")!
    .sections.flatMap((s) => s.fields)
    .find((f) => f.id === "vibe")!;
  expect((await res.json()).error).toBe(`Your answer to “${label}” is too long. Keep it under 5,000 characters.`);
  expect(await fakes.calls("resend")).toEqual([]);
});

// A complete portraiture questionnaire (the shortest one) for this project,
// with the link's `key` when given (posted as given, an empty one included)
// and any answers changed.
const portraiture = (
  email: string,
  project: string,
  { key, answers }: { key?: string; answers?: Record<string, string> } = {},
) => ({
  service: "portraiture",
  project,
  ...(key !== undefined ? { key } : {}),
  hp_company: "",
  answers: {
    fullName: "E2E Questionnaire",
    email,
    phone: "(703) 555-0177",
    bookingStatus: "I'm strongly considering and want an accurate quote",
    package: "Still deciding",
    eventDate: "2027-05-02",
    vibe: "Soft / outdoor / golden hour",
    wardrobeHelp: "No",
    locationPreference: "Outdoors",
    ...answers,
  },
});

test("questionnaire: sent with the project's key, a prospect keeps their status and a booked project moves on to Planning", async ({
  request,
  adminRequest,
  adminPage,
  keyless,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const make = (tag: string) => newProject(adminRequest, `Questionnaire ${tag}`, { serviceType: "portraiture" });
  const prospect = await make("prospect");
  await patchProject(prospect.id, { status: "proposal-sent" });
  const booked = await make("booked");
  await patchProject(booked.id, { status: "contract-signed" });

  for (const p of [prospect, booked]) {
    const since = Date.now();
    const res = await submit(request, portraiture(p.email, p.id, { key: formKeyFor(p.id) }));
    expect(res.status()).toBe(200);
    // Trusted: the answers were applied to the project the link named.
    // Portraiture has no plan PDF, so the thank-you claims no emailed copy,
    // and no bundle, so there are no sibling links.
    expect(await res.json()).toEqual({ ok: true, attachedToProject: true });
    // The answers' time is the submit's.
    expectStampedSince(await answeredAt(p.id), since);
  }
  // Another email lands them elsewhere (a project of its own), and the reply
  // is the neutral one.
  const other = await submit(keyless, portraiture(`e2e-q-other-${Date.now()}@example.com`, prospect.id));
  expect(other.status()).toBe(200);
  const otherJson = await other.json();
  expect(otherJson).toEqual(NEUTRAL);
  expect(JSON.stringify(otherJson)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);

  await adminPage.goto(`/admin/projects/${prospect.id}`);
  await expect(adminPage.locator("#project-status")).toHaveValue("proposal-sent");
  await adminPage.goto(`/admin/projects/${booked.id}`);
  await expect(adminPage.locator("#project-status")).toHaveValue("planning");
});

// A bundle's name covers more sessions than the form asks about, so an answer
// never takes its place. The First Year Bundle is one of newborn's own
// packages, so on a newborn project the client's answer is another choice of
// the same kind.
test("questionnaire: a project whose package is a bundle keeps it and saves the client's answer, and the First Year Bundle on a newborn project gives way", async ({
  request,
  adminRequest,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const shared = { siblings: "No", pets: "No", wardrobeHelp: "No" };
  const maternity = { ...shared, dueDate: "2027-06-20", sessionType: "Open to suggestions", partner: "Yes" };
  const newborn = {
    ...shared,
    babyName: "Wren",
    birthDate: "2027-05-10",
    sessionWindow: "Mornings",
    address: "12 Example Lane, Fairfax, VA",
  };
  for (const [service, held, answered, kept, extra] of [
    ["maternity", "Maternity + Newborn", "Essentials", "Maternity + Newborn", maternity],
    ["newborn", "Maternity + Newborn", "Newborn In-Home", "Maternity + Newborn", newborn],
    ["newborn", "First Year Bundle", "Newborn In-Home", "Newborn In-Home", newborn],
  ] as const) {
    const label = `${held} on ${service}`;
    const p = await newProject(adminRequest, `Questionnaire bundle ${service}`, { serviceType: service });
    await patchProject(p.id, { package: held });
    const form = portraiture(p.email, p.id, { key: formKeyFor(p.id), answers: { package: answered, ...extra } });
    const res = await submit(request, { ...form, service });
    expect(res.status(), `${label}: ${await res.text()}`).toBe(200);
    const row = await readProject(p.id, "package, questionnaire_snapshot");
    expect(row.package, label).toBe(kept);
    expect(JSON.parse(String(row.questionnaire_snapshot)).package, label).toBe(answered);
  }
});

// The date, the partner's name, the guest count and the package go onto the
// project whatever it had, so the alert and the activity log say what each was.
test("questionnaire: answers that replace the project's date, partner's name, guest count or package say what each was, in the alert and the log; the same ones written another way, and first ones, don't", async ({
  request,
  adminRequest,
  keyless,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  test.slow();
  const make = async (tag: string, columns: Record<string, unknown>) => {
    const p = await newProject(adminRequest, `Questionnaire ${tag}`, { serviceType: "portraiture" });
    await patchProject(p.id, columns);
    return p;
  };
  const said = async (id: string) => ({
    alert: String((await lastAlert(fakes))?.body?.text).split("\n").filter((line) => line.includes("on the project, now")),
    log: (await notesOf(id)).filter((note) => note.includes("on the project, now")),
  });
  const answers = { eventDate: "2027-06-14", partnerFullName: "Sam Rivera", guestCount: "95", package: "Essentials" };
  const details = "event_date, partner_name, guest_count, package";
  const written = { event_date: "2027-06-14", partner_name: "Sam Rivera", guest_count: 95, package: "Essentials" };

  const was = { event_date: "2027-06-12", partner_name: "Sam Lane", guest_count: 80, package: "Premium" };
  const changed = await make("changed", was);
  const res = await submit(request, portraiture(changed.email, changed.id, { key: formKeyFor(changed.id), answers }));
  // The poster's answer says nothing of it.
  expect(await res.json()).toEqual({ ok: true, attachedToProject: true });
  expect(await readProject(changed.id, details)).toEqual(written);
  const lines = [
    "Date was June 12, 2027 on the project, now June 14, 2027.",
    "Partner's name was Sam Lane on the project, now Sam Rivera.",
    "Guest count was 80 on the project, now 95.",
    "Package was Premium on the project, now Essentials.",
  ];
  expect(await said(changed.id)).toEqual({ alert: lines, log: [`Changed by the questionnaire. ${lines.join(" ")}`] });
  expect(String((await lastAlert(fakes))?.body?.html)).toContain("Date was June 12, 2027 on the project, now June 14, 2027.");

  // One of the four alone, and a date that isn't a day as it was typed.
  const season = await make("season", { event_date: "Fall 2027", partner_name: "Sam Rivera" });
  await submit(request, portraiture(season.email, season.id, { key: formKeyFor(season.id), answers }));
  const line = "Date was Fall 2027 on the project, now June 14, 2027.";
  expect(await said(season.id)).toEqual({ alert: [line], log: [`Changed by the questionnaire. ${line}`] });

  // The same day and name written another way, no guest count or package
  // before, and a project with none of the four.
  const same = await make("same", { event_date: "06/14/2027", partner_name: "sam rivera " });
  const empty = await make("empty", {});
  for (const p of [same, empty]) {
    await submit(request, portraiture(p.email, p.id, { key: formKeyFor(p.id), answers }));
    expect(await readProject(p.id, details)).toEqual(written);
    expect(await said(p.id)).toEqual({ alert: [], log: [] });
  }

  // Held without the link, nothing on the project is replaced.
  await submit(keyless, portraiture(changed.email, changed.id, { answers: { ...answers, eventDate: "2027-07-01" } }));
  expect(await readProject(changed.id, details)).toEqual(written);
  expect((await said(changed.id)).alert).toEqual([]);
  expect((await said(changed.id)).log).toHaveLength(1);
});

// From Booked on, no form moves the day or the package by itself: the answers
// are saved, the project keeps its own, and the alert and the log say what they
// gave. Accept, pressed by the owner, does change them.
test("questionnaire: a booked project keeps its date and package; the alert and the log say what the answers gave, and Accept changes them", async ({
  request,
  adminRequest,
  keyless,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  test.slow();
  const lines = [
    "They wrote June 14, 2027 for the date. The project still says June 12, 2027.",
    "They wrote Essentials for the package. The project still says Premium.",
  ];
  const own = { event_date: "2027-06-12", package: "Premium" };
  const answers = { eventDate: "2027-06-14", partnerFullName: "Sam Rivera", guestCount: "95", package: "Essentials" };
  const p = await newProject(adminRequest, "Questionnaire kept", { serviceType: "portraiture" });
  await patchProject(p.id, { ...own, status: "booked", guest_count: 80 });
  const alertLines = async () => String((await lastAlert(fakes))?.body?.text).split("\n").filter(Boolean);
  const confirmations = async () => JSON.stringify(sendsTo(await fakes.calls("resend"), p.email));

  // Through the link: saved whole, the guest count still theirs to give.
  const keyed = await submit(request, portraiture(p.email, p.id, { key: formKeyFor(p.id), answers }));
  expect(await keyed.json()).toEqual({ ok: true, attachedToProject: true });
  expect(await readProject(p.id, "event_date, package, guest_count, status")).toEqual({
    ...own,
    guest_count: 95,
    status: "planning",
  });
  expect(await answersOn(p.id)).toMatchObject(answers);
  const told = await alertLines();
  for (const line of lines) expect(told.filter((l) => l === line), line).toHaveLength(1);
  expect(String((await lastAlert(fakes))?.body?.html)).toContain(lines[0]);
  // A date it kept isn't one it was given, so nothing is said of who's on it.
  expect(told.filter((l) => l.startsWith("This date:"))).toEqual([]);
  expect(await notesOf(p.id)).toContain(`Not changed by the questionnaire. ${lines.join(" ")}`);
  expect(await confirmations()).not.toContain("The project still says");

  // Without it, held: the lines come right after the held one.
  const other = { ...answers, vibe: "E2E another vibe" };
  expect(await (await submit(keyless, portraiture(p.email, p.id, { answers: other }))).json()).toEqual(NEUTRAL);
  expect((await alertLines()).slice(0, 3)).toEqual([HELD_LINE, ...lines]);
  const held = await heldSet(p.id);

  // Their stored answers give that date already, so Accept leaves the
  // project's; a set that gives another moves it, and the log says what it was.
  const accept = (at: unknown) => adminRequest.post(HELD_ROUTE, { data: { id: p.id, action: "accept", at } });
  expect((await accept(held.questionnaire_pending_at)).status()).toBe(200);
  expect(await readProject(p.id, "event_date, package")).toEqual(own);
  await submit(keyless, portraiture(p.email, p.id, { answers: { ...other, eventDate: "2027-06-20" } }));
  expect((await accept((await heldSet(p.id)).questionnaire_pending_at)).status()).toBe(200);
  expect(await readProject(p.id, "event_date, package")).toEqual({ ...own, event_date: "2027-06-20" });
  const notes = await notesOf(p.id);
  expect(notes.at(-2)).toBe("Changed by the accepted answers. Date was June 12, 2027 on the project, now June 20, 2027.");
  expect(notes.at(-1)).toMatch(/^Answers held on .+ accepted\.$/);
});

// The date a form gave the project may be someone else's already.
test("questionnaire: answers that give the project its date say in the alert who else is on it, and nowhere else", async ({
  request,
  adminRequest,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  test.slow();
  const day = freeDay();
  const label = `E2E Taken day ${Date.now()}`;
  const booked = await newProject(adminRequest, "Questionnaire taken day", { eventDate: day });
  await patchProject(booked.id, { status: "contract-signed", project_name: label });
  const lead = await newProject(adminRequest, "Questionnaire takes a day", { serviceType: "portraiture" });
  const send = (more: Record<string, string>) =>
    submit(request, portraiture(lead.email, lead.id, { key: formKeyFor(lead.id), answers: { eventDate: day, ...more } }));

  expect((await send({})).status()).toBe(200);
  expect((await readProject(lead.id, "event_date")).event_date).toBe(day);
  const alert = await lastAlert(fakes);
  const line = String(alert?.body?.text).split("\n").find((l) => l.startsWith("This date: "));
  expect(line).toContain(`Booked: ${label}`);
  expect(String(alert?.body?.html)).toContain(label);
  const toOthers = [
    ...(await fakes.calls("resend")).filter((c) => !toOf(c).includes(OWNER)),
    ...(await fakes.calls("twilio")),
  ];
  expect(sendsTo(toOthers, lead.email).length).toBeGreaterThan(0);
  expect(JSON.stringify(toOthers)).not.toContain(label);

  // The same date again isn't given now.
  expect((await send({ vibe: "Urban / street" })).status()).toBe(200);
  expect(String((await lastAlert(fakes))?.body?.text)).not.toContain("This date:");
});

// The answers are saved before the owner's alert goes, so the alert links to
// the project, and they stay saved if the alert can't go out. Without the
// link, onto a project with no answers, they fill it.
test("questionnaire: the alert links to the project the answers were saved on, and a failed alert loses nothing", async ({
  adminRequest,
  keyless,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const email = `e2e-q-alert-${Date.now()}@example.com`;
  const res = await adminRequest.post("/api/admin/create-project", {
    data: { email, clientName: "E2E Questionnaire", serviceType: "portraiture", force: true },
  });
  const id = (await res.json()).id as string;

  expect((await submit(keyless, portraiture(email, id))).status()).toBe(200);
  const alert = (await fakes.calls("resend")).find(
    (c) => c.path === "/emails" && [c.body?.to].flat().includes("owner@example.com"),
  );
  expect(String(alert?.body?.text)).toContain(`Open the project: `);
  expect(String(alert?.body?.text)).toContain(`/admin/projects/${id}`);
  expect(String(alert?.body?.html)).toContain(`/admin/projects/${id}`);
  expect(String(alert?.body?.text)).not.toContain("named another project");
  expect(String(alert?.body?.text).split("\n")[0]).toBe(FILLED_LINE);
  // The client's text is in Julian's voice.
  const sms = (await fakes.calls("twilio")).find((c) => c.body?.To === "+17035550177");
  expect(sms?.body?.Body).toBe(
    "Thanks, E2E. Your portrait session questionnaire is in my inbox. I'll read it and reply within 48 hours. Julian",
  );

  // Every try of the alert fails: the visitor hears so, and the answers are kept.
  await patchProject(id, { questionnaire_snapshot: null });
  await fakes.script({ emailFailures: 3 });
  const failed = await submit(keyless, portraiture(email, id));
  expect(failed.status()).toBe(500);
  expect((await readProject(id, "questionnaire_snapshot")).questionnaire_snapshot).toBeTruthy();
});

test("questionnaire: a file answer that isn't one of the form's own uploads → 400", async ({ request }) => {
  const answers = {
    ...portraiture("e2e-q-files@example.com", "").answers,
    inspirationFiles: JSON.stringify([
      { url: `https://${BLOB_STORE_HOST}/questionnaires/weddings/1700000000000-mood.png`, name: "mood.png", size: 1 },
    ]),
  };
  const res = await request.post("/api/questionnaire", {
    headers: { "x-forwarded-for": freshAddress() },
    data: { service: "portraiture", hp_company: "", answers },
  });
  expect(res.status()).toBe(400);
  const label = getQuestionnaire("portraiture")!
    .sections.flatMap((s) => s.fields)
    .find((f) => f.id === "inspirationFiles")!.label;
  expect((await res.json()).error).toBe(`A file in ${label} isn't one of this form's uploads.`);
});

test("questionnaire: the owner's email links each uploaded file through the file route", async ({
  request,
  adminRequest,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "Questionnaire files", { serviceType: "portraiture" });
  const url = uniqueFile("questionnaires/portraiture/", "mood board.png").replace(" ", "%20");
  await fakes.seedBlob({ url, body: Buffer.from("e2e mood board").toString("base64"), contentType: "image/png" });
  const submission = portraiture(p.email, p.id, { key: formKeyFor(p.id) });
  const sentFrom = Date.now();
  const res = await request.post("/api/questionnaire", {
    headers: { "x-forwarded-for": freshAddress() },
    data: {
      ...submission,
      answers: { ...submission.answers, inspirationFiles: JSON.stringify([{ url, name: "mood board.png", size: 14 }]) },
    },
  });
  expect(res.status()).toBe(200);
  expect((await res.json()).attachedToProject).toBe(true);

  const alert = (await fakes.calls("resend")).find(
    (c) => c.path === "/emails" && [c.body?.to].flat().includes("owner@example.com"),
  );
  const link = `/files/${p.id}/${fileKey(url)}`;
  const text = String(alert?.body?.text);
  const html = String(alert?.body?.html);
  // Submitted reads as the studio's clock, whatever the server's is, to the
  // minute it was sent in.
  const minutes: string[] = [];
  for (let at = sentFrom - 60_000; at <= Date.now() + 60_000; at += 60_000) {
    minutes.push(formatHumanDate(new Date(at), { withTime: true, timeZone: "America/New_York" }));
  }
  expect(minutes).toContain(/^Submitted: (.+)$/m.exec(text)?.[1]);
  expect(text).toMatch(new RegExp(`• mood board\\.png: https?://[^\\s/]+${link}\\n`));
  expect(html).toContain(link);
  for (const part of [text, html]) {
    expect(part).not.toContain("blob.vercel-storage.com");
    expect(part).not.toContain("questionnaires/");
  }
  // The answers were saved to the project, so the note about storage isn't there.
  expect(text).not.toContain("in storage under");
  // Signed in to the studio, the link opens the file.
  const opened = await adminRequest.get(link, { maxRedirects: 0 });
  expect(opened.status()).toBe(200);
  expect((await opened.body()).toString()).toBe("e2e mood board");
});

// A draft keeps its files' addresses, so it can be sent long after the daily
// cleanup has taken a file nothing linked (file-sweep.spec.ts says when).
test("questionnaire: a send naming an upload the store no longer holds saves the answers, and the file opens as missing", async ({
  request,
  adminRequest,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "Questionnaire file gone", { serviceType: "portraiture" });
  const url = uniqueFile("questionnaires/portraiture/", "mood.png");
  const submission = portraiture(p.email, p.id, { key: formKeyFor(p.id) });
  const res = await submit(request, {
    ...submission,
    answers: { ...submission.answers, inspirationFiles: JSON.stringify([{ url, name: "mood.png", size: 14 }]) },
  });
  expect(res.status()).toBe(200);
  expect(await res.json()).toMatchObject({ ok: true, attachedToProject: true });
  expect((await answersOn(p.id)).inspirationFiles).toContain(url);
  expect(await fakes.blobs()).toEqual(expect.not.arrayContaining([expect.objectContaining({ url })]));
  expect((await adminRequest.get(`/files/${p.id}/${fileKey(url)}`, { maxRedirects: 0 })).status()).toBe(404);
});

// The engagements-couples questionnaire, the shortest one that asks for the
// partner's name, complete (completeQuestionnaire); `key` is the link's, when
// it's posted.
const engagement = (
  project: string | undefined,
  who: { fullName: string; email: string; partnerFullName: string },
  key?: string,
) => completeQuestionnaire("engagements-couples", project, who, key);
// The weddings questionnaire, which has a plan PDF.
const weddings = (project: string | undefined, who: Record<string, string>, key?: string) =>
  completeQuestionnaire("weddings", project, who, key);

test("questionnaire: the alert's subject names the session's own day, not the wedding's it also asks for", async ({
  keyless,
  fakes,
}) => {
  const email = `e2e-q-subject-${Date.now()}@example.com`;
  const name = `Avery Subject ${Date.now()}`;
  const form = completeQuestionnaire("engagements-couples", undefined, {
    fullName: name,
    email,
    partnerFullName: "Sam Lane",
    package: "Premium",
    eventDate: "2027-05-02",
    weddingDate: "2027-10-09",
  });
  expect((await submit(keyless, form)).status()).toBe(200);
  const subjects = (await fakes.calls("resend"))
    .filter((c) => toOf(c).includes("owner@example.com"))
    .map((c) => String(c.body?.subject));
  expect(subjects.filter((s) => s.includes(name))).toEqual([expect.stringContaining("(May 2, 2027)")]);
});

// The emails the fake Resend took with `address` in To.
const sendsTo = (calls: FakeCall[], address: string) =>
  calls.filter((c) => c.method === "POST" && c.path === "/emails" && toOf(c).includes(address));

// The projects whose client's address is this one.
async function projectsOf(email: string) {
  const { data, error } = await testStore()!
    .from("client_records")
    .select("id, source, service_type, questionnaire_snapshot")
    .eq("email", email);
  if (error) throw new Error(`Reading the test projects failed: ${error.message}`);
  return (data ?? []) as { id: string; source: string; service_type: string | null; questionnaire_snapshot: string | null }[];
}

test.describe("the partner's answers", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("questionnaire: the partner's answers on the project's link attach there; the client's name and email and the partner's saved name stay, and the confirmation goes to the partner alone", async ({
    request,
    adminRequest,
    fakes,
  }) => {
    const partner = stampedAddress("questionnaire partner");
    const p = await newProject(adminRequest, "Questionnaire couple", {
      serviceType: "engagements-couples",
      partner: { email: partner, name: "Sam Lane" },
    });
    // Their own name in the form's full name, and the client's in the
    // partner's name.
    const res = await submit(
      request,
      engagement(p.id, { fullName: "Samuel Lane", email: partner, partnerFullName: p.name }, formKeyFor(p.id)),
    );
    expect(res.status()).toBe(200);
    expect((await res.json()).attachedToProject).toBe(true);

    const row = await readProject(p.id, "email, client_name, partner_email, partner_name, questionnaire_snapshot");
    expect(row).toMatchObject({ email: p.email, client_name: p.name, partner_email: partner, partner_name: "Sam Lane" });
    expect(String(row.questionnaire_snapshot)).toContain("Samuel Lane");
    // Attached, so the partner has no project of their own.
    expect(await projectsOf(partner)).toEqual([]);

    // The confirmation goes to whoever submitted, alone; nothing goes to the
    // client.
    const calls = await fakes.calls("resend");
    const confirmations = sendsTo(calls, partner);
    expect(confirmations).toHaveLength(1);
    expect(toOf(confirmations[0])).toEqual([partner]);
    expect(ccOf(confirmations[0])).toEqual([]);
    expect(bccOf(confirmations[0])).toEqual([]);
    expect(String(confirmations[0].body?.subject)).toContain("Thanks for your");
    expect(sendsTo(calls, p.email)).toEqual([]);
  });

  test("questionnaire: with no partner's name saved, the partner's own name fills it in, and a client's name left empty stays empty", async ({
    request,
    adminRequest,
  }) => {
    // The client's name saved: it stays, and the partner's name is the
    // partner's own full name.
    const unnamed = stampedAddress("questionnaire unnamed partner");
    const p = await newProject(adminRequest, "Questionnaire unnamed", {
      serviceType: "engagements-couples",
      partner: { email: unnamed },
    });
    const first = await submit(
      request,
      engagement(p.id, { fullName: "Sam Lane", email: unnamed, partnerFullName: p.name }, formKeyFor(p.id)),
    );
    expect(first.status()).toBe(200);
    expect((await first.json()).attachedToProject).toBe(true);
    expect(await readProject(p.id, "email, client_name, partner_name")).toEqual({
      email: p.email,
      client_name: p.name,
      partner_name: "Sam Lane",
    });

    // No client's name on the project: the partner's submit never fills it.
    const partner = stampedAddress("questionnaire nameless client");
    const q = await newProject(adminRequest, "Questionnaire nameless", {
      serviceType: "engagements-couples",
      partner: { email: partner },
    });
    await patchProject(q.id, { client_name: null });
    const second = await submit(
      request,
      engagement(q.id, { fullName: "Sam Lane", email: partner, partnerFullName: "Avery Client" }, formKeyFor(q.id)),
    );
    expect(second.status()).toBe(200);
    expect((await second.json()).attachedToProject).toBe(true);
    expect(await readProject(q.id, "email, client_name, partner_name")).toEqual({
      email: q.email,
      client_name: null,
      partner_name: "Sam Lane",
    });
  });

  test("questionnaire: the partner who keeps the keyed link's name and changes only the email attaches, and their partner's name saves as the client's would; the same overwrite without the key is held", async ({
    request,
    adminRequest,
    keyless,
    page,
  }) => {
    const partner = stampedAddress("questionnaire keyed partner");
    const p = await newProject(adminRequest, "Questionnaire keyed", {
      serviceType: "engagements-couples",
      partner: { email: partner, name: "Sam Lane" },
    });
    const key = formKeyFor(p.id);
    // The link opens with the client's details.
    await page.goto(`/questionnaire/engagements-couples?project=${p.id}&key=${key}`);
    await expect(page.getByLabel("Your full name")).toHaveValue(p.name);
    await expect(page.getByLabel("Email address")).toHaveValue(p.email);

    // Only the email changed: it attaches, and nothing about the client moves.
    const kept = await submit(request, engagement(p.id, { fullName: p.name, email: partner, partnerFullName: "Sam Lane" }, key));
    expect(kept.status()).toBe(200);
    expect((await kept.json()).attachedToProject).toBe(true);
    expect(await readProject(p.id, "email, client_name, partner_name")).toEqual({
      email: p.email,
      client_name: p.name,
      partner_name: "Sam Lane",
    });

    // The form still reads as the client's (the name compared trimmed and in
    // any case), so the partner's name field is synced, as for the client.
    const synced = await submit(
      request,
      engagement(p.id, { fullName: `  ${p.name.toUpperCase()} `, email: partner, partnerFullName: "Samantha Lane" }, key),
    );
    expect(synced.status()).toBe(200);
    expect((await synced.json()).attachedToProject).toBe(true);
    expect(await readProject(p.id, "email, client_name, partner_name")).toEqual({
      email: p.email,
      client_name: p.name,
      partner_name: "Samantha Lane",
    });

    // The same overwrite without the key, onto answers already there, is held:
    // the partner's name stays.
    const overwrite = await submit(
      keyless,
      engagement(p.id, { fullName: p.name, email: partner, partnerFullName: "Someone Else" }),
    );
    expect(await overwrite.json()).toEqual(NEUTRAL);
    expect((await readProject(p.id, "partner_name")).partner_name).toBe("Samantha Lane");
    expect(String((await heldSet(p.id)).questionnaire_pending)).toContain("Someone Else");
    expect(await projectsOf(partner)).toEqual([]);
  });
});

test.describe("trust", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("questionnaire: a wrong, empty, truncated or another project's key submits keyless, never a 400: held on a project with answers", async ({
    adminRequest,
    keyless,
  }) => {
    const p = await newProject(adminRequest, "Trust keys", { serviceType: "portraiture" });
    const other = await newProject(adminRequest, "Trust other key", { serviceType: "portraiture" });
    await patchProject(p.id, { questionnaire_snapshot: EARLIER });
    const right = formKeyFor(p.id);
    const wrong = `${right.slice(0, 15)}${right.endsWith("0") ? "1" : "0"}`;
    for (const key of ["", "not-a-key", right.slice(0, 15), wrong, formKeyFor(other.id)]) {
      const res = await submit(keyless, portraiture(p.email, p.id, { key, answers: { vibe: `E2E keyless ${key}` } }));
      expect(res.status(), key).toBe(200);
      expect(await res.json(), key).toEqual(NEUTRAL);
      expect(String((await heldSet(p.id)).questionnaire_pending), key).toContain(`E2E keyless ${key}`);
    }
    expect((await readProject(p.id, "questionnaire_snapshot")).questionnaire_snapshot).toBe(EARLIER);
    expect(await readProject(other.id, `questionnaire_snapshot, ${HELD}`)).toEqual({
      questionnaire_snapshot: null,
      ...NOTHING_HELD,
    });
  });

  test("questionnaire: project A's id and key typed with client B's email land on B without the link: held there, A untouched", async ({
    adminRequest,
    keyless,
  }) => {
    const a = await newProject(adminRequest, "Trust link A", { serviceType: "portraiture" });
    const b = await newProject(adminRequest, "Trust link B", { serviceType: "portraiture" });
    await patchProject(b.id, { questionnaire_snapshot: EARLIER });
    const res = await submit(keyless, portraiture(b.email, a.id, { key: formKeyFor(a.id) }));
    expect(await res.json()).toEqual(NEUTRAL);
    expect((await readProject(b.id, "questionnaire_snapshot")).questionnaire_snapshot).toBe(EARLIER);
    expect((await heldSet(b.id)).questionnaire_pending).toBeTruthy();
    expect(await readProject(a.id, `questionnaire_snapshot, ${HELD}`)).toEqual({
      questionnaire_snapshot: null,
      ...NOTHING_HELD,
    });
  });

  test("questionnaire: with no key, the client and the partner signed in to the portal are trusted; a second photographer and the studio aren't", async ({
    adminRequest,
    portalPage,
  }) => {
    const partner = stampedAddress("trust partner");
    const photographer = stampedAddress("trust photographer");
    const p = await newProject(adminRequest, "Trust session", {
      serviceType: "portraiture",
      partner: { email: partner, name: "Sam Lane" },
    });
    await patchProject(p.id, { questionnaire_snapshot: EARLIER });
    const snapshot = async () => String((await readProject(p.id, "questionnaire_snapshot")).questionnaire_snapshot);
    const words = (anythingElse: string) => ({ answers: { anythingElse } });

    // The client on the bare link (no project, no key): their project is
    // found by their address, and the answers are applied.
    const client = (await portalPage(p.email)).request;
    const asClient = await submit(client, portraiture(p.email, "", words("E2E client signed in")));
    expect(await asClient.json()).toEqual({ ok: true, attachedToProject: false });
    expect(await snapshot()).toContain("E2E client signed in");

    // The partner on the project's link with no key, in their own address.
    const asPartner = await submit(
      (await portalPage(partner)).request,
      portraiture(partner, p.id, words("E2E partner signed in")),
    );
    expect(await asPartner.json()).toEqual({ ok: true, attachedToProject: true });
    expect(await snapshot()).toContain("E2E partner signed in");
    expect(await readProject(p.id, "email, partner_name")).toEqual({ email: p.email, partner_name: "Sam Lane" });

    // A second photographer, typing the client's address: held.
    const granted = await adminRequest.post("/api/admin/collaborators", {
      data: { action: "add", projectId: p.id, email: photographer, sendInvite: false },
    });
    expect(granted.status()).toBe(200);
    const asPhotographer = await submit(
      (await portalPage(photographer)).request,
      portraiture(p.email, p.id, words("E2E photographer")),
    );
    expect(await asPhotographer.json()).toEqual(NEUTRAL);
    expect(String((await heldSet(p.id)).questionnaire_pending)).toContain("E2E photographer");

    // The studio, signed in to the admin: held too.
    const asStudio = await submit(adminRequest, portraiture(p.email, p.id, words("E2E studio")));
    expect(await asStudio.json()).toEqual(NEUTRAL);
    expect(String((await heldSet(p.id)).questionnaire_pending)).toContain("E2E studio");
    expect(await snapshot()).toContain("E2E partner signed in");
  });

  test("questionnaire: signed in as the client, answers that start a new project answer as applied, the emailed plan included", async ({
    adminRequest,
    portalPage,
  }) => {
    const p = await newProject(adminRequest, "Trust session new", { serviceType: "portraiture" });
    const res = await submit(
      (await portalPage(p.email)).request,
      weddings(undefined, { fullName: p.name, email: p.email, partnerFullName: "Sam Lane" }),
    );
    expect(await res.json()).toEqual({ ok: true, attachedToProject: false, planEmailed: true });
    const made = (await projectsOf(p.email)).filter((r) => r.id !== p.id);
    expect(made).toEqual([expect.objectContaining({ source: "questionnaire", service_type: "weddings" })]);
  });

  test("questionnaire: signed in as one project's client, answers typed with another client's email are held on theirs", async ({
    adminRequest,
    portalPage,
  }) => {
    const a = await newProject(adminRequest, "Trust session A", { serviceType: "portraiture" });
    const b = await newProject(adminRequest, "Trust session B", { serviceType: "portraiture" });
    await patchProject(b.id, { questionnaire_snapshot: EARLIER });
    const res = await submit((await portalPage(a.email)).request, portraiture(b.email, ""));
    expect(await res.json()).toEqual(NEUTRAL);
    expect((await readProject(b.id, "questionnaire_snapshot")).questionnaire_snapshot).toBe(EARLIER);
    expect((await heldSet(b.id)).questionnaire_pending).toBeTruthy();
    expect((await readProject(a.id, "questionnaire_snapshot")).questionnaire_snapshot).toBeNull();
  });
});

test.describe("answers held for review", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("questionnaire: keyless answers onto a project with answers are held, a newer keyless set replaces them, Discard clears them, and Accept adds them to the project's", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    test.slow();
    const p = await newProject(adminRequest, "Held weddings", { eventDate: "2027-09-09" });
    await patchProject(p.id, {
      questionnaire_snapshot: EARLIER,
      status: "booked",
      package: "Signature",
      partner_name: "Sam Lane",
      guest_count: 80,
    });
    const sent = (tag: string) =>
      weddings(p.id, {
        fullName: p.name,
        email: p.email,
        partnerFullName: `E2E ${tag} Partner`,
        guestCount: "120",
        eventDate: "2027-10-10",
        package: `E2E ${tag} Package`,
      });
    const { updated_at: was, ...before } = await readProject(p.id, `${ANSWERS}, updated_at`);

    // Held: the answers, the synced fields, the status and the documents
    // stay; only updated_at moves. The plan PDF is stored with the held set.
    const first = await submit(keyless, sent("first"));
    expect(first.status()).toBe(200);
    expect(await first.json()).toEqual(NEUTRAL);
    const { updated_at: now, ...after } = await readProject(p.id, `${ANSWERS}, updated_at`);
    expect(after).toEqual(before);
    expect(now).not.toBe(was);
    const held1 = await heldSet(p.id);
    expect(held1.questionnaire_pending_service).toBe("weddings");
    expect(String(held1.questionnaire_pending)).toContain("E2E first Partner");
    expect(held1.questionnaire_pending_at).toBeTruthy();
    // A held set isn't the project's answers, so it gives them no time.
    expect(await answeredAt(p.id)).toBeNaN();
    const pdf1 = String(held1.questionnaire_pending_pdf);
    expect(await planPdfs(fakes)).toEqual([pdf1]);
    // The alert says so, and opens the held answers on the project.
    const alert = await lastAlert(fakes);
    expect(String(alert?.body?.subject)).toMatch(/^\[Held for review\] New questionnaire: /);
    expect(String(alert?.body?.text).split("\n")[0]).toBe(HELD_LINE);
    expect(String(alert?.body?.text)).toContain(`Open the project: `);
    expect(String(alert?.body?.text)).toContain(`/admin/projects/${p.id}#held-answers`);

    // A newer keyless set replaces it, and the first set's PDF is deleted.
    expect(await (await submit(keyless, sent("second"))).json()).toEqual(NEUTRAL);
    const held2 = await heldSet(p.id);
    expect(String(held2.questionnaire_pending)).toContain("E2E second Partner");
    const pdf2 = String(held2.questionnaire_pending_pdf);
    expect(pdf2).not.toBe(pdf1);
    expect(await planPdfs(fakes)).toEqual([pdf2]);

    // Discard: cleared, its PDF deleted, a note in the log; the project's own
    // answers stay.
    const discarded = await adminRequest.post(HELD_ROUTE, {
      data: { id: p.id, action: "discard", at: held2.questionnaire_pending_at },
    });
    expect(discarded.status(), await discarded.text()).toBe(200);
    expect(await heldSet(p.id)).toEqual(NOTHING_HELD);
    expect(await planPdfs(fakes)).toEqual([]);
    expect(await readProject(p.id, ANSWERS)).toEqual(before);
    expect((await notesOf(p.id)).at(-1)).toMatch(/^Answers held on .+ discarded\.$/);

    // Accept: what the set says takes the place of what the project said, and
    // the answer it doesn't have stays. The synced fields, the move from Booked
    // to Planning, and a new plan PDF of them all, listed under its plan's
    // label in place of the set's own, which is deleted; then cleared, with a
    // note.
    expect(await (await submit(keyless, sent("third"))).json()).toEqual(NEUTRAL);
    const held3 = await heldSet(p.id);
    const accepted = await adminRequest.post(HELD_ROUTE, {
      data: { id: p.id, action: "accept", at: held3.questionnaire_pending_at },
    });
    expect(accepted.status(), await accepted.text()).toBe(200);
    expect(await accepted.json()).toEqual({ ok: true });
    expect(await heldSet(p.id)).toEqual(NOTHING_HELD);
    expect(await answersOn(p.id)).toEqual({ ...JSON.parse(EARLIER), ...JSON.parse(String(held3.questionnaire_pending)) });
    const applied = await readProject(p.id, ANSWERS);
    expect(applied).toMatchObject({
      package: "E2E third Package",
      event_date: "2027-10-10",
      partner_name: "E2E third Partner",
      guest_count: 120,
      status: "planning",
    });
    expect(applied.documents).toEqual([
      expect.objectContaining({ label: "Wedding Day Plan", type: "questionnaire-pdf" }),
    ]);
    const [{ url: pdf3 }] = applied.documents as { url: string }[];
    expect(pdf3).not.toBe(held3.questionnaire_pending_pdf);
    expect(await planPdfs(fakes)).toEqual([pdf3]);
    expect((await notesOf(p.id)).at(-1)).toMatch(/^Answers held on .+ accepted\.$/);
    // The answers' time is when the set was held, not when it was accepted.
    expect(await answeredAt(p.id)).toBe(Date.parse(String(held3.questionnaire_pending_at)));
  });

  test("questionnaire: the couple's own answers sent with the link, saying all a held set does, replace it: applied, the set cleared, its PDF deleted, and the log and the alert say so", async ({
    request,
    adminRequest,
    keyless,
    fakes,
  }) => {
    test.slow();
    const p = await newProject(adminRequest, "Held replaced");
    await patchProject(p.id, { questionnaire_snapshot: EARLIER });
    const who = (partnerFullName: string) => ({ fullName: p.name, email: p.email, partnerFullName });
    expect(await (await submit(keyless, weddings(p.id, who("E2E Stranger")))).json()).toEqual(NEUTRAL);
    const { questionnaire_pending_pdf: heldPdf, questionnaire_pending_at: heldAt } = await heldSet(p.id);

    const res = await submit(request, weddings(p.id, who("E2E Own Partner"), formKeyFor(p.id)));
    expect(await res.json()).toEqual({ ok: true, attachedToProject: true, planEmailed: true });
    expect(await heldSet(p.id)).toEqual(NOTHING_HELD);
    // The set went as the answers were written: an Accept of it finds it
    // already handled, and the couple's answers stay.
    const late = await adminRequest.post(HELD_ROUTE, { data: { id: p.id, action: "accept", at: heldAt } });
    expect(late.status()).toBe(409);
    expect((await late.json()).error).toBe(HANDLED);
    // The answer no form of theirs asked about stays too.
    expect(await answersOn(p.id)).toMatchObject({ partnerFullName: "E2E Own Partner", vibe: "E2E earlier vibe" });
    // The held set's PDF is gone; the new one is listed.
    const stored = await planPdfs(fakes);
    expect(stored).toHaveLength(1);
    expect(stored).not.toContain(heldPdf);
    const replaced = /^Answers held on .+ were replaced by these, sent with the link\.$/;
    expect((await notesOf(p.id)).some((note) => replaced.test(note))).toBe(true);
    const alert = await lastAlert(fakes);
    expect(String(alert?.body?.subject)).toMatch(/^New questionnaire: /);
    expect(String(alert?.body?.text).split("\n").some((line) => replaced.test(line))).toBe(true);
  });

  test("questionnaire: two keyless sets at once on a project with answers leave one held set and one held PDF", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    test.slow();
    const p = await newProject(adminRequest, "Held race");
    await patchProject(p.id, { questionnaire_snapshot: EARLIER });
    const both = await Promise.all(
      ["one", "two"].map((tag) =>
        submit(keyless, weddings(p.id, { fullName: p.name, email: p.email, partnerFullName: `E2E Race ${tag}` })),
      ),
    );
    for (const res of both) expect(await res.json()).toEqual(NEUTRAL);
    const held = await heldSet(p.id);
    expect(String(held.questionnaire_pending)).toMatch(/E2E Race (one|two)/);
    expect(await planPdfs(fakes)).toEqual([held.questionnaire_pending_pdf]);
    expect((await readProject(p.id, "questionnaire_snapshot")).questionnaire_snapshot).toBe(EARLIER);
  });

  test("questionnaire: an Accept and the couple's own answers with the link at once end on the couple's answers, the set accepted, cleared or still waiting, and no plan PDF left over", async ({
    request,
    adminRequest,
    keyless,
    fakes,
  }) => {
    test.slow();
    const p = await newProject(adminRequest, "Held accept race");
    await patchProject(p.id, { questionnaire_snapshot: EARLIER });
    const who = (partnerFullName: string) => ({ fullName: p.name, email: p.email, partnerFullName });
    expect(await (await submit(keyless, weddings(p.id, who("E2E Held Partner")))).json()).toEqual(NEUTRAL);
    const { questionnaire_pending_at: at } = await heldSet(p.id);

    // Whichever lands first, the couple's answers are newer than the held
    // set: an Accept that loses the race applies nothing. When it had claimed
    // the set by then, it puts it back for another look.
    const [accepted, own] = await Promise.all([
      adminRequest.post(HELD_ROUTE, { data: { id: p.id, action: "accept", at } }),
      submit(request, weddings(p.id, who("E2E Own Partner"), formKeyFor(p.id))),
    ]);
    expect(await own.json()).toEqual({ ok: true, attachedToProject: true, planEmailed: true });
    expect([200, 409], await accepted.text()).toContain(accepted.status());
    if (accepted.status() === 409) expect([STALE, HANDLED]).toContain((await accepted.json()).error);
    expect(String((await readProject(p.id, "questionnaire_snapshot")).questionnaire_snapshot)).toContain("E2E Own Partner");
    const left = await heldSet(p.id);
    if (accepted.status() === 200) expect(left).toEqual(NOTHING_HELD);
    if (left.questionnaire_pending) {
      expect(String(left.questionnaire_pending)).toContain("E2E Held Partner");
      expect(Date.parse(String(left.questionnaire_pending_at))).toBe(Date.parse(String(at)));
    }
    // Every plan PDF still stored is listed on the project, or the waiting
    // set's.
    const { documents } = (await readProject(p.id, "documents")) as { documents: { url?: string }[] | null };
    const kept = [...(documents ?? []).map((d) => d.url), left.questionnaire_pending_pdf];
    for (const url of await planPdfs(fakes)) expect(kept, url).toContain(url);
  });

  test("questionnaire: Accept and Discard need the studio, and answer 409 once newer answers replaced the set or nothing is held", async ({
    adminRequest,
    keyless,
  }) => {
    const p = await newProject(adminRequest, "Held stale", { serviceType: "portraiture" });
    await patchProject(p.id, { questionnaire_snapshot: EARLIER });
    await submit(keyless, portraiture(p.email, p.id, { answers: { vibe: "E2E older set" } }));
    const older = await heldSet(p.id);
    await submit(keyless, portraiture(p.email, p.id, { answers: { vibe: "E2E newer set" } }));
    const newer = await heldSet(p.id);
    expect(String(newer.questionnaire_pending)).toContain("E2E newer set");
    expect(newer.questionnaire_pending_at).not.toBe(older.questionnaire_pending_at);
    const act = (ctx: APIRequestContext, action: string, at: unknown) =>
      ctx.post(HELD_ROUTE, { data: { id: p.id, action, at } });

    // Signed out.
    for (const action of ["accept", "discard"]) {
      expect((await act(keyless, action, newer.questionnaire_pending_at)).status(), action).toBe(401);
    }
    // The set the page showed was replaced: nothing changes.
    for (const action of ["accept", "discard"]) {
      const res = await act(adminRequest, action, older.questionnaire_pending_at);
      expect(res.status(), action).toBe(409);
      expect((await res.json()).error, action).toBe(STALE);
    }
    expect(await heldSet(p.id)).toEqual(newer);
    expect((await readProject(p.id, "questionnaire_snapshot")).questionnaire_snapshot).toBe(EARLIER);

    // Once it's discarded, nothing is held: already handled.
    expect((await act(adminRequest, "discard", newer.questionnaire_pending_at)).status()).toBe(200);
    for (const action of ["accept", "discard"]) {
      const res = await act(adminRequest, action, newer.questionnaire_pending_at);
      expect(res.status(), action).toBe(409);
      expect((await res.json()).error, action).toBe(HANDLED);
    }
    expect((await readProject(p.id, "questionnaire_snapshot")).questionnaire_snapshot).toBe(EARLIER);
  });

  test("questionnaire: the thank-you for answers sent without the link says Julian will add them, with no way back to the project", async ({
    adminRequest,
    page,
  }) => {
    const p = await newProject(adminRequest, "Held screen", { serviceType: "portraiture" });
    await patchProject(p.id, { questionnaire_snapshot: EARLIER });
    const params = new URLSearchParams({
      project: p.id,
      fullName: p.name,
      email: p.email,
      phone: "(703) 555-0177",
      bookingStatus: "I'm already booked, let's plan",
      package: "Still deciding",
    });
    await page.goto(`/questionnaire/portraiture?${params.toString()}`);
    await advanceToLastSection(page);
    await satisfyVisible(page);
    const submitted = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/api/questionnaire" && r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Submit questionnaire" }).click();
    const res = await submitted;
    expect(await res.json()).toEqual(NEUTRAL);
    await expect(page.getByRole("heading", { name: "Thank you." })).toBeVisible();
    await expect(page.getByText("I'll add these to your project.")).toBeVisible();
    await expect(page.getByText("Everything you just shared is saved to your project.")).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Back to your project/ })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Open your portal/ })).toBeVisible();
    expect((await heldSet(p.id)).questionnaire_pending).toBeTruthy();
  });
});

test.describe("answers without the link onto a project with none", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("questionnaire: they fill a Booked project: empty synced fields filled, set ones kept, the status stays, the PDF listed, and the alert says so", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    test.slow();
    const p = await newProject(adminRequest, "Filled weddings", { eventDate: "2027-09-09" });
    await patchProject(p.id, { status: "booked", partner_name: "Sam Lane" });
    const since = Date.now();
    const res = await submit(
      keyless,
      weddings(p.id, {
        fullName: p.name,
        email: p.email,
        partnerFullName: "E2E Typed Partner",
        guestCount: "120",
        eventDate: "2027-10-10",
        package: "E2E Filled Package",
      }),
    );
    expect(await res.json()).toEqual(NEUTRAL);
    expectStampedSince(await answeredAt(p.id), since);
    const row = await readProject(p.id, ANSWERS);
    expect(row).toMatchObject({
      event_date: "2027-09-09",
      partner_name: "Sam Lane",
      guest_count: 120,
      package: "E2E Filled Package",
      status: "booked",
    });
    expect(String(row.questionnaire_snapshot)).toContain("E2E Typed Partner");
    const stored = await planPdfs(fakes);
    expect(stored).toHaveLength(1);
    expect(row.documents).toEqual([
      expect.objectContaining({ label: "Wedding Day Plan", type: "questionnaire-pdf", url: stored[0] }),
    ]);
    expect(await heldSet(p.id)).toEqual(NOTHING_HELD);
    const alert = await lastAlert(fakes);
    expect(String(alert?.body?.subject)).toMatch(/^New questionnaire: /);
    // The package was empty, so it's filled; the date it had stays.
    expect(String(alert?.body?.text).split("\n").filter(Boolean).slice(0, 2)).toEqual([
      FILLED_LINE,
      "They wrote October 10, 2027 for the date. The project still says September 9, 2027.",
    ]);
  });

  test("questionnaire: two keyless sets at once on a project with no answers: one fills it, the other is held", async ({
    adminRequest,
    keyless,
  }) => {
    const p = await newProject(adminRequest, "Fill race", { serviceType: "portraiture" });
    const both = await Promise.all(
      ["one", "two"].map((tag) => submit(keyless, portraiture(p.email, p.id, { answers: { vibe: `E2E race ${tag}` } }))),
    );
    for (const res of both) expect(await res.json()).toEqual(NEUTRAL);
    const row = await readProject(p.id, `questionnaire_snapshot, ${HELD}`);
    const vibes = [row.questionnaire_snapshot, row.questionnaire_pending].map((s) => JSON.parse(String(s)).vibe).sort();
    expect(vibes).toEqual(["E2E race one", "E2E race two"]);
  });
});

// ── Answers onto a project that has some ──

// Words only the earlier answers hold. The owner's alert may say them, and
// nothing else that leaves the site.
const KEPT = "The Millpond footbridge, just before dusk";
// When a project's earlier answers came, and how the alert names that day.
const JUNE_3 = "2026-06-03T15:00:00.000Z";
const NOT_CHANGED = "Nothing changed since June 3.";
// What a signed-in form is refused with when its project's answers changed
// while it was open, word for word.
const CHANGED_MEANWHILE =
  "These answers changed while you had this open. Reload to see the latest. What you typed is kept, except where the same answer changed; the newer one shows there.";
// And when that sign-in ended before it was sent.
const SIGNED_OUT =
  "You've been signed out, so nothing was sent. Sign in again and reload this page. What you typed is kept.";
// What the link's form is refused with when it leaves out what the project has
// under an address that isn't one of its people's.
const OTHER_EMAIL =
  "That email isn't the one on this project. Use the email you had there, or answer every question.";
const labelOf = (slug: string, id: string) =>
  answerLabel(getQuestionnaire(slug)!.sections.flatMap((s) => s.fields).find((f) => f.id === id)!);
// A changed question as the alert's text says it.
const changedLines = (slug: string, id: string, was: string, now: string) =>
  `${labelOf(slug, id)}:\n  Was: ${was}\n  Now: ${now}\n`;

// A project whose client answered its whole questionnaire on June 3, and what
// a form that opens signed in is given of them: which questions they answer,
// and the fingerprint of the ones stored (answersSeen in src/lib/clients.ts).
async function sentBefore(
  adminRequest: APIRequestContext,
  tag: string,
  { answers = {}, ...options }: NewProjectOptions & { answers?: Answers } = {},
) {
  const service = options.serviceType ?? "portraiture";
  const p = await newProject(adminRequest, tag, { eventDate: "2027-05-02", ...options, serviceType: service });
  const who = { fullName: p.name, email: p.email, partnerFullName: "Sam Lane" };
  const form = service === "portraiture" ? portraiture(p.email, p.id) : completeQuestionnaire(service, p.id, who);
  const stored: Answers = { ...form.answers, fullName: p.name, ...answers };
  const snapshot = JSON.stringify(stored);
  await patchProject(p.id, { questionnaire_snapshot: snapshot, questionnaire_at: JUNE_3 });
  const seen = createHash("sha256").update(snapshot).digest("base64url").slice(0, 22);
  return { ...p, service, stored, opened: { ids: Object.keys(stored), seen } };
}
type SentBefore = Awaited<ReturnType<typeof sentBefore>>;

// The project's form as the emailed link sends it: who's answering, and only
// what was filled in.
const fromLink = (p: SentBefore, edits: Answers) => ({
  service: p.service,
  project: p.id,
  key: formKeyFor(p.id),
  hp_company: "",
  answers: { fullName: p.name, email: p.email, ...edits } as Answers,
  changed: Object.keys(edits),
});
// And as it's sent signed in: everything it opened with, with these answers
// changed and the ones in `emptied` gone.
function signedIn(p: SentBefore, edits: Answers, emptied: string[] = []) {
  const answers = without({ ...p.stored, ...edits }, ...emptied);
  return { ...fromLink(p, {}), answers, changed: [...Object.keys(edits), ...emptied], opened: p.opened };
}

test.describe("answers onto a project that has some", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  // What the project holds of its answers, and when they came.
  const row = (id: string) => readProject(id, `${ANSWERS}, questionnaire_at`);
  const alertText = async (fakes: Fakes) => String((await lastAlert(fakes))?.body?.text);

  test("questionnaire: from the project's link one answer is added and the rest stay; the alert opens with what changed, and no one but the owner is sent an earlier answer", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    const p = await sentBefore(adminRequest, "Joined link", { answers: { locationIdeas: KEPT } });
    const since = Date.now();
    const res = await submit(keyless, fromLink(p, { anythingElse: "E2E one more thing" }));
    const reply = await res.text();
    expect(res.status(), reply).toBe(200);
    expect(JSON.parse(reply)).toEqual({ ok: true, attachedToProject: true });
    expect(await answersOn(p.id)).toEqual({ ...p.stored, anythingElse: "E2E one more thing" });
    expectStampedSince(await answeredAt(p.id), since);

    // The change first, then every answer as it now stands.
    const alert = await lastAlert(fakes);
    const text = String(alert?.body?.text);
    const changed = changedLines("portraiture", "anythingElse", "not answered", "E2E one more thing");
    expect(text.startsWith(`Changed since June 3:\n\n${changed}\nOpen the project: `), text).toBe(true);
    expect(text).toContain(KEPT);
    for (const words of ["Changed since June 3:", "Was: not answered", "Now: E2E one more thing", KEPT]) {
      expect(String(alert?.body?.html), words).toContain(words);
    }

    const toOthers = [
      ...(await fakes.calls("resend")).filter((c) => !toOf(c).includes(OWNER)),
      ...(await fakes.calls("twilio")),
    ];
    expect(sendsTo(toOthers, p.email).length).toBeGreaterThan(0);
    expect(JSON.stringify([reply, toOthers])).not.toContain("Millpond");
  });

  test("questionnaire: an answer to a question the form no longer asks, there from before or sent by a page opened before it went, reads in words in the alert, on the hub and in the portal, and a second photographer never reads one about the booking", async ({
    adminRequest,
    adminPage,
    keyless,
    portalPage,
    fakes,
  }) => {
    test.slow();
    const [hall, addOn] = ["E2E the old mill, 4 Mill Lane", "Yes, for the big group"];
    const p = await sentBefore(adminRequest, "Joined retired", { serviceType: "family-celebrations", answers: { venue: hall } });
    const res = await submit(keyless, fromLink(p, { secondShooter: addOn }));
    expect(res.status(), await res.text()).toBe(200);
    expect(await answersOn(p.id)).toEqual({ ...p.stored, secondShooter: addOn });

    // What changed, then every answer where its question stood.
    const [venue, second] = ["venue", "secondShooter"].map((id) => retiredOn("family-celebrations").find((q) => q.id === id)!.label);
    const alert = await lastAlert(fakes);
    const text = String(alert?.body?.text);
    expect(text).toContain(`Changed since June 3:\n\n${second}:\n  Was: not answered\n  Now: ${addOn}\n`);
    const [about, coverage] = ["ABOUT THE CELEBRATION", "COVERAGE"].map((title) => text.split(`── ${title} ──`)[1]?.split("── ")[0]);
    // The venue was answered again under today's name, so that one stands.
    expect(about).toContain(`${labelOf("family-celebrations", "venueName")}:\n  ${p.stored.venueName}\n`);
    expect(coverage).toContain(`${second}:\n  ${addOn}\n`);
    for (const words of [second, addOn]) expect(String(alert?.body?.html), words).toContain(words);
    expect(JSON.stringify(alert?.body)).not.toContain(hall);
    expect(text).not.toMatch(/^(venue|secondShooter):/m);

    const helper = stampedAddress("joined retired second");
    const grant = await adminRequest.post("/api/admin/collaborators", {
      data: { action: "add", projectId: p.id, email: helper, sendInvite: false },
    });
    expect(grant.status()).toBe(200);
    // On its own the old name's answer still reads.
    const alone = without({ ...p.stored, secondShooter: addOn }, "venueName");
    await patchProject(p.id, { questionnaire_snapshot: JSON.stringify(alone) });
    // Each answer beside its question, on the page or folded away.
    const read = async (page: Page) =>
      page.locator("dl > div").evaluateAll((rows) => rows.map((row) => [...row.children].map((cell) => cell.textContent)));
    await adminPage.goto(`/admin/projects/${p.id}`);
    expect(await read(adminPage)).toEqual(expect.arrayContaining([[venue, hall], [second, addOn]]));
    const client = await portalPage(p.email);
    await client.goto(`/portal/projects/${p.id}`);
    expect(await read(client)).toEqual(expect.arrayContaining([[venue, hall], [second, addOn]]));
    const theirs = await portalPage(helper);
    await theirs.goto(`/portal/projects/${p.id}`);
    expect(await read(theirs)).toContainEqual([venue, hall]);
    expect(await theirs.content()).not.toContain(addOn);
  });

  test("questionnaire: an answer emptied stays when the form came from the link, and goes when they saw it signed in", async ({
    adminRequest,
    keyless,
    portalPage,
    fakes,
  }) => {
    const p = await sentBefore(adminRequest, "Joined emptied", { answers: { locationIdeas: KEPT } });
    const before = await row(p.id);
    const link = await submit(keyless, { ...fromLink(p, {}), changed: ["locationIdeas"] });
    expect(await link.json()).toEqual({ ok: true, attachedToProject: true });
    expect(await row(p.id)).toEqual(before);
    expect((await alertText(fakes)).split("\n")[0]).toBe(NOT_CHANGED);

    const client = (await portalPage(p.email)).request;
    const res = await submit(client, signedIn(p, {}, ["locationIdeas"]));
    const reply = await res.text();
    expect(res.status(), reply).toBe(200);
    expect(reply).not.toContain("Millpond");
    expect(await answersOn(p.id)).toEqual(without(p.stored, "locationIdeas"));
    expect(await alertText(fakes)).toContain(
      `Changed since June 3:\n\n${changedLines("portraiture", "locationIdeas", KEPT, "removed")}`,
    );
  });

  test("questionnaire: signed in, answers that changed since the form opened refuse it with nothing saved, sent or drawn; from the link it adds to the newest", async ({
    adminRequest,
    keyless,
    portalPage,
    fakes,
  }) => {
    test.slow();
    const p = await sentBefore(adminRequest, "Joined meanwhile", { serviceType: "weddings" });
    // A set held for review, and newer answers than the form opened with.
    const stranger = { fullName: p.name, email: p.email, partnerFullName: "E2E Stranger" };
    expect(await (await submit(keyless, weddings(p.id, stranger))).json()).toEqual(NEUTRAL);
    const newer = { ...p.stored, anythingElse: KEPT };
    await patchProject(p.id, { questionnaire_snapshot: JSON.stringify(newer) });
    const client = (await portalPage(p.email)).request;
    const before = { row: await row(p.id), held: await heldSet(p.id), pdfs: await planPdfs(fakes) };
    const emails = (await fakes.calls("resend")).length;

    const refused = await submit(client, signedIn(p, { weddingParty: "E2E four each" }));
    const reply = await refused.text();
    expect(refused.status(), reply).toBe(409);
    expect(JSON.parse(reply).error).toBe(CHANGED_MEANWHILE);
    expect(reply).not.toContain("Millpond");
    expect({ row: await row(p.id), held: await heldSet(p.id), pdfs: await planPdfs(fakes) }).toEqual(before);
    expect(await fakes.calls("resend")).toHaveLength(emails);

    const link = await submit(keyless, fromLink(p, { weddingParty: "E2E four each" }));
    expect(link.status(), await link.text()).toBe(200);
    expect(await answersOn(p.id)).toEqual({ ...newer, weddingParty: "E2E four each" });
  });

  test("questionnaire: a new plan PDF is listed and emailed to the client when an answer changes, and not a second time when nothing did", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    test.slow();
    const p = await sentBefore(adminRequest, "Joined plan", { serviceType: "weddings", answers: { anythingElse: KEPT } });
    await patchProject(p.id, { status: "booked" });
    const sent = { ok: true, attachedToProject: true, planEmailed: true };
    const plans = async () =>
      ((await readProject(p.id, "documents")).documents as { label: string; url: string }[] | null) ?? [];
    const attached = (call: FakeCall | undefined) =>
      ((call?.body?.attachments ?? []) as { filename?: string }[]).map((a) => a.filename);

    expect(await (await submit(keyless, fromLink(p, { weddingParty: "E2E four each" }))).json()).toEqual(sent);
    const listed = await plans();
    expect(listed).toEqual([expect.objectContaining({ label: "Wedding Day Plan" })]);
    expect(await planPdfs(fakes)).toEqual(listed.map((d) => d.url));
    const confirmation = sendsTo(await fakes.calls("resend"), p.email).at(-1);
    for (const call of [await lastAlert(fakes), confirmation]) expect(attached(call)).toEqual(["Wedding-Day-Plan.pdf"]);
    // The email around it says nothing they'd sent before.
    expect(JSON.stringify([confirmation?.body?.html, confirmation?.body?.text])).not.toContain("Millpond");

    // Opened again and sent with nothing filled in.
    const before = await row(p.id);
    expect(before.status).toBe("planning");
    expect(await (await submit(keyless, fromLink(p, {}))).json()).toEqual(sent);
    expect(await row(p.id)).toEqual(before);
    expect(await planPdfs(fakes)).toEqual(listed.map((d) => d.url));
    expect((await alertText(fakes)).split("\n")[0]).toMatch(/^Nothing changed since [A-Z][a-z]+ \d{1,2}\.$/);
  });

  test("questionnaire: one answer from the link takes only that question out of a held set, the log and the alert say the rest still waits, and Accept adds it", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    test.slow();
    const p = await sentBefore(adminRequest, "Joined beside held", { answers: { locationIdeas: KEPT } });
    const set = { locationIdeas: "E2E held place", anythingElse: "E2E held words" };
    const others = {
      service: p.service,
      project: p.id,
      hp_company: "",
      answers: { ...p.stored, vibe: "Urban / street", ...set },
    };
    expect(await (await submit(keyless, others)).json()).toEqual(NEUTRAL);
    const held = await heldSet(p.id);

    const res = await submit(keyless, fromLink(p, { vibe: "Editorial / moody" }));
    expect(await res.json()).toEqual({ ok: true, attachedToProject: true });
    const { questionnaire_pending: left, ...rest } = await heldSet(p.id);
    expect(JSON.parse(String(left))).toEqual({ fullName: p.name, email: p.email, ...set });
    expect(rest).toEqual({ ...held, questionnaire_pending: undefined });
    const mine = { ...p.stored, vibe: "Editorial / moody" };
    expect(await answersOn(p.id)).toEqual(mine);
    const day = formatHumanDate(String(held.questionnaire_pending_at), { timeZone: STUDIO_TIME_ZONE, withYear: false });
    const waiting = `Some answers held on ${day} are still waiting for your review.`;
    // What changed comes before what waits, in the text and the HTML.
    const alert = await lastAlert(fakes);
    for (const body of [String(alert?.body?.text), String(alert?.body?.html)]) {
      expect(body).toContain("Changed since June 3:");
      expect(body.indexOf(waiting)).toBeGreaterThan(body.indexOf("Now: Editorial / moody"));
    }
    expect(String(alert?.body?.text).split("\n")[0]).toBe("Changed since June 3:");
    expect((await notesOf(p.id)).at(-1)).toBe(waiting);

    const came = await answeredAt(p.id);
    const accepted = await adminRequest.post(HELD_ROUTE, {
      data: { id: p.id, action: "accept", at: held.questionnaire_pending_at },
    });
    expect(accepted.status(), await accepted.text()).toBe(200);
    expect(await accepted.json()).toEqual({ ok: true });
    expect(await answersOn(p.id)).toEqual({ ...mine, ...set });
    expect(await heldSet(p.id)).toEqual(NOTHING_HELD);
    // The couple's own came after the set was held, so theirs is the day.
    expect(await answeredAt(p.id)).toBe(came);
  });

  test("questionnaire: without the link an unfinished form is refused in the same words whether or not the project has answers", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    const p = await sentBefore(adminRequest, "Joined stranger", { answers: { locationIdeas: KEPT } });
    const unfinished = without(p.stored, "vibe");
    const refused = async (email: string) => {
      const res = await submit(keyless, { service: p.service, project: p.id, answers: { ...unfinished, locationIdeas: "", email } });
      return { status: res.status(), body: await res.text() };
    };
    // The sign-in links the fixtures sent are there already.
    const emails = (await fakes.calls("resend")).length;
    const onAnswers = await refused(p.email);
    expect(onAnswers.status).toBe(400);
    expect(JSON.parse(onAnswers.body).error).toMatch(/^Missing required field: /);
    expect(await refused(stampedAddress("joined nobody"))).toEqual(onAnswers);
    expect(await fakes.calls("resend")).toHaveLength(emails);
  });

  test("questionnaire: a form that opened signed in and comes without that sign-in is refused in the same words, with nothing saved, held or sent, whatever the project has", async ({
    adminRequest,
    keyless,
    portalPage,
    fakes,
  }) => {
    const p = await sentBefore(adminRequest, "Joined signed out", { answers: { locationIdeas: KEPT } });
    const bare = await newProject(adminRequest, "Joined signed out none", { serviceType: p.service });
    // Signed in as someone else is no sign-in here.
    const stranger = (await portalPage((await newProject(adminRequest, "Joined signed out other")).email)).request;
    const claims = signedIn(p, { anythingElse: "E2E signed out" }, ["locationIdeas"]);
    const state = async () => ({
      rows: [await row(p.id), await row(bare.id)],
      held: [await heldSet(p.id), await heldSet(bare.id)],
      emails: (await fakes.calls("resend")).length,
    });
    const before = await state();
    const forms = [
      claims,
      { ...claims, key: undefined },
      { ...claims, project: bare.id, key: formKeyFor(bare.id) },
      { ...claims, answers: without(claims.answers, "vibe") },
    ];
    for (const [who, client] of [["no one", keyless], ["someone else", stranger]] as const) {
      for (const [n, form] of forms.entries()) {
        const res = await submit(client, form);
        expect(res.status(), `${who}, ${n}`).toBe(409);
        expect(await res.json(), `${who}, ${n}`).toEqual({ error: SIGNED_OUT });
      }
    }
    expect(await state()).toEqual(before);
  });

  test("questionnaire: the link's form under another address that leaves out what the project has is told so, and nothing is saved or sent", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    const p = await sentBefore(adminRequest, "Joined other email", { answers: { locationIdeas: KEPT } });
    const before = await row(p.id);
    const emails = (await fakes.calls("resend")).length;
    const form = fromLink(p, { email: stampedAddress("joined other email"), anythingElse: "E2E elsewhere" });
    const res = await submit(keyless, form);
    expect(res.status()).toBe(400);
    expect(await res.json()).toEqual({ error: OTHER_EMAIL });
    expect(await row(p.id)).toEqual(before);
    expect(await fakes.calls("resend")).toHaveLength(emails);
  });

  test("questionnaire: through the link, a missing email or a question answered nowhere is named, with no earlier answer beside it", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    const p = await sentBefore(adminRequest, "Joined missing", { answers: { locationIdeas: KEPT, wardrobeHelp: "" } });
    const before = await row(p.id);
    const named = (id: string) => ({
      error: `Missing required field: ${getQuestionnaire("portraiture")!.sections.flatMap((s) => s.fields).find((f) => f.id === id)!.label}`,
    });
    const emails = (await fakes.calls("resend")).length;
    const form = fromLink(p, { anythingElse: "E2E almost" });
    const nameless = await submit(keyless, { ...form, answers: { anythingElse: "E2E almost" } });
    expect(nameless.status()).toBe(400);
    expect(await nameless.json()).toEqual(named("email"));
    const unanswered = await submit(keyless, form);
    expect(unanswered.status()).toBe(400);
    expect(await unanswered.json()).toEqual(named("wardrobeHelp"));
    expect(await row(p.id)).toEqual(before);
    expect(await fakes.calls("resend")).toHaveLength(emails);
  });
});

test.describe("a questionnaire sent twice", () => {
  // The emails the fake Resend took, by who they went to. A repeat it knows
  // answers the first one's id, so what went is told by the ids.
  const went = async (fakes: Fakes, address: string) => {
    const calls = sendsTo(await fakes.calls("resend"), address).filter((c) => c.status === 200);
    return new Set(calls.map((c) => (c.response as { id: string }).id)).size;
  };
  const texts = async (fakes: Fakes) => (await fakes.calls("twilio")).filter((c) => c.body?.To === "+17035550177");
  // The owner's newest alert that went, as its subject and its first line.
  const newestAlert = async (fakes: Fakes) => {
    const alert = sendsTo(await fakes.calls("resend"), OWNER).filter((c) => c.status === 200).at(-1);
    return { subject: String(alert?.body?.subject), text: String(alert?.body?.text), line: String(alert?.body?.text).split("\n")[0] };
  };

  test("questionnaire: the same send twice is one alert, one confirmation and one text, and changed answers under the same id go again", async ({
    keyless,
    fakes,
  }) => {
    const email = stampedAddress("q twice");
    const sendId = crypto.randomUUID();
    const send = async (vibe: string) => {
      const res = await submit(keyless, { ...portraiture(email, "", { answers: { vibe } }), sendId });
      expect(res.status(), vibe).toBe(200);
      expect((await res.json()).ok, vibe).toBe(true);
    };
    await send("Relaxed");
    await send("Relaxed");
    expect([await went(fakes, OWNER), await went(fakes, email), (await texts(fakes)).length]).toEqual([1, 1, 1]);
    await send("Playful");
    expect([await went(fakes, OWNER), await went(fakes, email), (await texts(fakes)).length]).toEqual([2, 2, 2]);
  });

  test("questionnaire: with the texts not answering, the alert and the confirmation go and the visitor hears it worked", async ({
    keyless,
    fakes,
  }) => {
    test.slow();
    const email = stampedAddress("q texts stuck");
    await fakes.script({ smsDelayMs: 20_000 });
    const res = await submit(keyless, { ...portraiture(email, ""), sendId: crypto.randomUUID() });
    expect(res.status()).toBe(200);
    expect([await went(fakes, OWNER), await went(fakes, email), (await texts(fakes)).length]).toEqual([1, 1, 1]);
  });

  test("questionnaire: the first send saves and its alert fails; sent again there's one alert, saying the answers are there, and nothing new held", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
    // Onto a project with none they're saved, onto one with others they're
    // held, and the second alert says which.
    for (const { tag, had, line } of [
      { tag: "Twice filled", had: null, line: ALREADY_LINE },
      { tag: "Twice held", had: EARLIER, line: WAITING_LINE },
    ]) {
      const p = await newProject(adminRequest, tag, { serviceType: "portraiture" });
      if (had) await patchProject(p.id, { questionnaire_snapshot: had });
      const form = { ...portraiture(p.email, p.id), sendId: crypto.randomUUID() };
      const before = await went(fakes, OWNER);
      await fakes.script({ emailFailures: 3 });
      const failed = await submit(keyless, form);
      expect(failed.status(), tag).toBe(500);
      expect((await failed.json()).error, tag).toMatch(/^Could not send right now\. Email \S+@\S+ directly\.$/);
      const first = await readProject(p.id, `questionnaire_snapshot, ${HELD}`);

      const again = await submit(keyless, form);
      expect(again.status(), tag).toBe(200);
      expect(await again.json(), tag).toEqual(NEUTRAL);
      expect(await went(fakes, OWNER), tag).toBe(before + 1);
      expect((await newestAlert(fakes)).line, tag).toBe(line);
      expect(await readProject(p.id, `questionnaire_snapshot, ${HELD}`), tag).toEqual(first);
      expect(await went(fakes, p.email), tag).toBe(1);
    }
  });

  test("questionnaire: an alert that failed and goes again still says who else is on the date they gave", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
    const day = freeDay();
    const taken = await newProject(adminRequest, "Twice taken day", { eventDate: day });
    await patchProject(taken.id, { status: "booked", project_name: "E2E Twice Taken" });
    const p = await newProject(adminRequest, "Twice dated");
    const form = {
      ...weddings(p.id, { fullName: p.name, email: p.email, partnerFullName: "Sam Lane", eventDate: day }),
      sendId: crypto.randomUUID(),
    };
    await fakes.script({ emailFailures: 3 });
    expect((await submit(keyless, form)).status()).toBe(500);
    expect((await readProject(p.id, "event_date")).event_date).toBe(day);
    expect((await submit(keyless, form)).status()).toBe(200);
    const { line, text } = await newestAlert(fakes);
    expect(line).toBe(ALREADY_LINE);
    expect(text).toContain("This date: Booked: E2E Twice Taken.");
  });

  test("questionnaire: a signed-in form whose answers were saved and whose alert failed goes again: a success, one alert saying they're there, and no word that someone else changed them", async ({
    adminRequest,
    portalPage,
    fakes,
  }) => {
    test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
    const p = await sentBefore(adminRequest, "Twice signed in", { answers: { locationIdeas: KEPT } });
    const client = (await portalPage(p.email)).request;
    const form = { ...signedIn(p, { anythingElse: "E2E sent once" }), sendId: crypto.randomUUID() };
    const before = await went(fakes, OWNER);
    await fakes.script({ emailFailures: 3 });
    expect((await submit(client, form)).status()).toBe(500);
    const columns = `${ANSWERS}, questionnaire_at`;
    const saved = await readProject(p.id, columns);
    expect(await answersOn(p.id)).toEqual({ ...p.stored, anythingElse: "E2E sent once" });

    for (const time of ["again", "and again"]) {
      const res = await submit(client, form);
      const reply = await res.text();
      expect(res.status(), `${time}: ${reply}`).toBe(200);
      expect(JSON.parse(reply), time).toEqual({ ok: true, attachedToProject: true });
      expect(await went(fakes, OWNER), time).toBe(before + 1);
      const alert = await newestAlert(fakes);
      expect(alert.line, time).toBe(ALREADY_LINE);
      expect(alert.text, time).not.toMatch(/Nothing changed since|Changed since/);
      expect(await readProject(p.id, columns), time).toEqual(saved);
    }
  });

  test("questionnaire: without the link, answers already on the project aren't held: the alert says so, and whether a different set still waits, and the repeat's plan PDF is deleted", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
    test.slow();
    const p = await newProject(adminRequest, "Twice on the project");
    const sent = (partnerFullName: string) => weddings(p.id, { fullName: p.name, email: p.email, partnerFullName });
    expect(await (await submit(keyless, sent("Sam Lane"))).json()).toEqual(NEUTRAL);
    expect((await newestAlert(fakes)).line).toBe(FILLED_LINE);
    const before = await readProject(p.id, ANSWERS);
    const [pdf] = await planPdfs(fakes);

    expect(await (await submit(keyless, sent("Sam Lane"))).json()).toEqual(NEUTRAL);
    expect(await heldSet(p.id)).toEqual(NOTHING_HELD);
    expect(await readProject(p.id, ANSWERS)).toEqual(before);
    expect(await planPdfs(fakes)).toEqual([pdf]);
    const alert = await newestAlert(fakes);
    expect(alert.subject).toMatch(/^New questionnaire: /);
    expect(alert.line).toBe(ALREADY_LINE);
    expect(alert.text).toContain(`/admin/projects/${p.id}\n`);
    expect(alert.text).not.toContain(OTHER_WAITING_LINE);

    // One answer changed isn't the same answers: held.
    expect(await (await submit(keyless, sent("Sam Rivers"))).json()).toEqual(NEUTRAL);
    const held = await heldSet(p.id);
    expect(String(held.questionnaire_pending)).toContain("Sam Rivers");
    expect((await newestAlert(fakes)).line).toBe(HELD_LINE);

    // The first answers again: the changed set still waits, and the alert says
    // so next, after who else the store has on the day they give.
    expect(await (await submit(keyless, sent("Sam Lane"))).json()).toEqual(NEUTRAL);
    expect(await heldSet(p.id)).toEqual(held);
    expect(await readProject(p.id, ANSWERS)).toMatchObject({ questionnaire_snapshot: before.questionnaire_snapshot });
    const back = await newestAlert(fakes);
    expect(back.subject).toMatch(/^New questionnaire: /);
    expect(back.text.split("\n").filter((l) => l && !l.startsWith("This date: ")).slice(0, 2)).toEqual([
      ALREADY_LINE,
      OTHER_WAITING_LINE,
    ]);
  });

  test("questionnaire: without the link, answers already waiting for review keep the set, its time and its plan PDF, and the alert says so", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
    test.slow();
    const p = await newProject(adminRequest, "Twice waiting");
    await patchProject(p.id, { questionnaire_snapshot: EARLIER });
    const form = weddings(p.id, { fullName: p.name, email: p.email, partnerFullName: "Sam Lane" });
    expect(await (await submit(keyless, form)).json()).toEqual(NEUTRAL);
    const held = await heldSet(p.id);
    expect(await planPdfs(fakes)).toEqual([held.questionnaire_pending_pdf]);

    expect(await (await submit(keyless, form)).json()).toEqual(NEUTRAL);
    expect(await heldSet(p.id)).toEqual(held);
    expect(await planPdfs(fakes)).toEqual([held.questionnaire_pending_pdf]);
    const alert = await newestAlert(fakes);
    expect(alert.subject).toMatch(/^\[Held for review\] New questionnaire: /);
    expect(alert.line).toBe(WAITING_LINE);
    expect(alert.text).toContain(`/admin/projects/${p.id}#held-answers`);
  });

  test("questionnaire: the same send without the project's link and then with it is two alerts; with it twice, one, and its plan PDF is listed once", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
    test.slow();
    const p = await newProject(adminRequest, "Twice link later");
    await patchProject(p.id, { questionnaire_snapshot: EARLIER, status: "booked" });
    const who = { fullName: p.name, email: p.email, partnerFullName: "Sam Lane" };
    const sendId = crypto.randomUUID();
    expect(await (await submit(keyless, { ...weddings(p.id, who), sendId })).json()).toEqual(NEUTRAL);
    expect(await went(fakes, OWNER)).toBe(1);

    const applied = { ok: true, attachedToProject: true, planEmailed: true };
    for (const time of ["once", "twice"]) {
      const res = await submit(keyless, { ...weddings(p.id, who, formKeyFor(p.id)), sendId });
      expect(await res.json(), time).toEqual(applied);
      expect(await went(fakes, OWNER), time).toBe(2);
      const { documents, status } = (await readProject(p.id, "documents, status")) as { documents: { url: string }[]; status: string };
      expect(status, time).toBe("planning");
      expect(await planPdfs(fakes), time).toEqual(documents.map((d) => d.url));
      expect(documents, time).toHaveLength(1);
    }
    expect((await newestAlert(fakes)).subject).toMatch(/^New questionnaire: /);
  });
});

test.describe("where answers without the link land", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("questionnaire: of two open projects for the address and service, the Booked one takes them, older as it is, and the alert names the other", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    const email = stampedAddress("fallback two");
    const booked = await newProject(adminRequest, "Fallback booked", { serviceType: "portraiture", email });
    await patchProject(booked.id, { status: "booked" });
    const newer = await newProject(adminRequest, "Fallback newer", { serviceType: "portraiture", email });
    const res = await submit(keyless, portraiture(email, ""));
    expect(await res.json()).toEqual(NEUTRAL);
    expect((await readProject(booked.id, "questionnaire_snapshot")).questionnaire_snapshot).toBeTruthy();
    expect((await readProject(newer.id, "questionnaire_snapshot")).questionnaire_snapshot).toBeNull();

    const other = (await readProject(newer.id, "project_name, client_name, service_type, event_date")) as Record<
      string,
      string | null
    >;
    const label = projectDisplayName({
      projectName: other.project_name ?? undefined,
      clientName: other.client_name ?? undefined,
      serviceType: other.service_type ?? undefined,
      eventDate: other.event_date ?? undefined,
    });
    const text = String((await lastAlert(fakes))?.body?.text);
    expect(text).toContain(`/admin/projects/${booked.id}`);
    expect(text.split("\n")).toContain(`Also open for this address: ${label}`);
  });

  test("questionnaire: an open project the address is the partner on comes before its own lost one", async ({
    adminRequest,
    keyless,
  }) => {
    const address = stampedAddress("fallback partner");
    const lost = await newProject(adminRequest, "Fallback lost", { serviceType: "portraiture", email: address });
    await patchProject(lost.id, { status: "lost" });
    const couple = await newProject(adminRequest, "Fallback couple", {
      serviceType: "portraiture",
      partner: { email: address, name: "Sam Lane" },
    });
    const res = await submit(keyless, portraiture(address, ""));
    expect(await res.json()).toEqual(NEUTRAL);
    expect(String((await readProject(couple.id, "questionnaire_snapshot")).questionnaire_snapshot)).toContain(address);
    expect(await readProject(couple.id, "email, client_name")).toEqual({ email: couple.email, client_name: couple.name });
    expect((await readProject(lost.id, "questionnaire_snapshot")).questionnaire_snapshot).toBeNull();
  });

  test("questionnaire: the partner's answers reach the couple's open project and only fill it; the client's name, email and phone stay as they were", async ({
    adminRequest,
    keyless,
  }) => {
    const partner = stampedAddress("questionnaire keyless partner");
    const p = await newProject(adminRequest, "Questionnaire keyless", {
      serviceType: "engagements-couples",
      partner: { email: partner, name: "Sam Lane" },
    });
    await patchProject(p.id, { client_name: null, phone: null });
    const res = await submit(keyless, engagement(undefined, { fullName: "Sam Lane", email: partner, partnerFullName: "Avery Client" }));
    expect(await res.json()).toEqual(NEUTRAL);
    expect(await readProject(p.id, "email, client_name, phone, partner_email, partner_name")).toEqual({
      email: p.email,
      client_name: null,
      phone: null,
      partner_email: partner,
      partner_name: "Sam Lane",
    });
    expect(String((await readProject(p.id, "questionnaire_snapshot")).questionnaire_snapshot)).toContain("Avery Client");
    // The partner has no project of their own.
    expect(await projectsOf(partner)).toEqual([]);
  });

  test("questionnaire: without the link, answers that start a project and answers held on one answer the poster alike", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    test.slow();
    const address = stampedAddress("keyless new project");
    const started = await submit(keyless, weddings(undefined, { fullName: "E2E Keyless New", email: address, partnerFullName: "Sam Lane" }));
    const p = await newProject(adminRequest, "Keyless alike");
    await patchProject(p.id, { questionnaire_snapshot: EARLIER });
    const held = await submit(keyless, weddings(p.id, { fullName: p.name, email: p.email, partnerFullName: "Sam Lane" }));
    expect(started.status()).toBe(200);
    expect(held.status()).toBe(200);
    // Word for word the same, though the first made a project and its
    // confirmation carried the plan.
    const body = await started.text();
    expect(JSON.parse(body)).toEqual(NEUTRAL);
    expect(await held.text()).toBe(body);
    expect(await projectsOf(address)).toEqual([
      expect.objectContaining({ source: "questionnaire", service_type: "weddings" }),
    ]);
    const [confirmation] = sendsTo(await fakes.calls("resend"), address);
    expect(((confirmation?.body?.attachments ?? []) as { filename?: string }[]).map((a) => a.filename)).toEqual([
      "Wedding-Day-Plan.pdf",
    ]);
    expect((await heldSet(p.id)).questionnaire_pending).toBeTruthy();
  });

  test("questionnaire: an engagement form from an address with only an emailed wedding project starts an engagement project, the wedding untouched", async ({
    adminRequest,
    keyless,
  }) => {
    const wedding = await newProject(adminRequest, "Fallback emailed wedding");
    await patchProject(wedding.id, { source: "email" });
    // An emailed project counts toward the day's email-inquiry cap, which
    // every project in the shared store shares (email-direct.spec.ts), so
    // this address's projects are cleared after the test.
    try {
      const res = await submit(keyless, engagement(undefined, { fullName: wedding.name, email: wedding.email, partnerFullName: "Sam Lane" }));
      expect(await res.json()).toEqual(NEUTRAL);
      const own = await projectsOf(wedding.email);
      expect(own).toHaveLength(2);
      const made = own.find((r) => r.id !== wedding.id)!;
      expect(made).toMatchObject({ source: "questionnaire", service_type: "engagements-couples" });
      expect(String(made.questionnaire_snapshot)).toContain("Sam Lane");
      expect(own.find((r) => r.id === wedding.id)).toMatchObject({ service_type: "weddings", questionnaire_snapshot: null });
    } finally {
      await testStore()!.from("client_records").delete().eq("email", wedding.email);
    }
  });
});

// A booking's sessions are never filled in without a session's link. Answers
// whose link named no session (or named one the address doesn't own) are held
// on the session the hold picks among the booking's open sessions of the
// form's service with the landing session's people: no answers and nothing
// held first, then no answers, then answers and nothing held, then any; within
// each, upcoming soonest first, then undated, then past. With no such session
// they're held where they landed, and a link that named a session holds them
// there. Signed in without a session's link, they're applied to the first
// open session with no answers in that order, else held, and the poster's
// answer then reads as held. Keyed, they're applied on the session without the
// package, and its keyed form is checked without the package and "Related
// sessions". A session whose people were changed by hand is never chosen.
// Accept puts a held set on its holder, or on another open session of the
// set's service in the same booking with the same people, and refuses any
// other with nothing claimed. Each test makes its own booking on its own
// address through the owner's route (support/bookings.ts), with sessions made
// in the order given: a form whose link names no session lands on the newest
// of its service, since none is Booked.
test.describe("a booking's sessions", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  // What the owner's alert opens with for a set held on a booking's session,
  // word for word.
  const BOOKING_HELD =
    "These answers came without the session's link, so they're held. On a booking they're never filled in without it. Accept them onto the right session, or Discard them.";
  // What Accept answers for a target that isn't one of the holder's booking's
  // open portrait sessions with its people.
  const PICK_PORTRAIT = "Pick one of this booking's open portrait sessions.";
  const PACKAGE_LABEL = getQuestionnaire("weddings")!
    .sections.flatMap((s) => s.fields)
    .find((f) => f.id === "package")!.label;
  // A day this many years from now, so an upcoming session stays upcoming and
  // a past one past whenever the suite runs.
  const inYears = (years: number, monthDay: string) => `${new Date().getFullYear() + years}-${monthDay}`;
  const nothing = { questionnaire_snapshot: null, ...NOTHING_HELD };
  const answersAndHeld = (id: string) => readProject(id, `questionnaire_snapshot, ${HELD}`);
  const snapshotOf = async (id: string) => (await readProject(id, "questionnaire_snapshot")).questionnaire_snapshot;

  // A session as a test seeds it: its service and day, and the status and
  // answers it's given once it's in the booking.
  type SessionSeed = { service: string; date: string; status?: string; answers?: string };

  // One client's booking of these sessions, made in the order given, each a
  // project on the client's own new address, named by the booking `tag`.
  // Answers the address, the booking's name and the sessions in that order.
  async function seedBooking(request: APIRequestContext, tag: string, seeds: readonly SessionSeed[]) {
    const email = stampedAddress(tag);
    const sessions: (Awaited<ReturnType<typeof newProject>> & SessionSeed)[] = [];
    for (const [i, seed] of seeds.entries()) {
      const p = await newProject(request, `${tag} ${i + 1}`, { serviceType: seed.service, eventDate: seed.date, email });
      sessions.push({ ...p, ...seed });
    }
    const label = `E2E ${tag} ${Date.now()}`;
    await newBooking(request, sessions, label);
    for (const s of sessions) {
      const columns = { ...(s.status ? { status: s.status } : {}), ...(s.answers ? { questionnaire_snapshot: s.answers } : {}) };
      if (Object.keys(columns).length) await patchProject(s.id, columns);
    }
    return { email, label, sessions };
  }

  // A session's name in its booking. Every seeded session has its own day,
  // so none is numbered.
  const nameIn = (s: SessionSeed) => sessionName({ serviceType: s.service, eventDate: s.date });

  // A project's name as the alert's "Also open" line gives it.
  async function displayName(id: string): Promise<string> {
    const r = (await readProject(id, "project_name, client_name, service_type, event_date")) as Record<string, string | null>;
    return projectDisplayName({
      projectName: r.project_name ?? undefined,
      clientName: r.client_name ?? undefined,
      serviceType: r.service_type ?? undefined,
      eventDate: r.event_date ?? undefined,
    });
  }

  // The owner's newest alert's notes: the lines its text opens with, before
  // its link to the project, blank lines left out.
  async function alertNotes(fakes: Fakes): Promise<string[]> {
    const lines = String((await lastAlert(fakes))?.body?.text).split("\n");
    const end = lines.findIndex((line) => line.startsWith("Open the project: "));
    expect(end, "the alert links no project").toBeGreaterThan(-1);
    return lines.slice(0, end).filter(Boolean);
  }

  // The weddings questionnaire from the project's keyed link, with no package
  // answered, as a booking's session's keyed form sends it.
  function withoutPackage(p: { id: string; name: string; email: string }) {
    const form = weddings(p.id, { fullName: p.name, email: p.email, partnerFullName: "Sam Lane" }, formKeyFor(p.id));
    delete form.answers.package;
    return form;
  }

  const accept = (ctx: APIRequestContext, id: string, at: unknown, target?: string) =>
    ctx.post(HELD_ROUTE, { data: { id, action: "accept", at, ...(target ? { target } : {}) } });

  test("questionnaire: keyless answers on a booking are held on the soonest upcoming session of the service with nothing, the landing one included, and the alert says where; a second set goes to the next", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    test.slow();
    const { email, label, sessions } = await seedBooking(adminRequest, "Booking hold", [
      { service: "portraiture", date: inYears(5, "06-01") },
      { service: "portraiture", date: inYears(4, "08-01") },
      // The newest of the service, where the answers land.
      { service: "portraiture", date: inYears(6, "01-01") },
      // Sooner still, but another service's.
      { service: "weddings", date: inYears(4, "07-01") },
    ]);
    const [later, soonest, landing, wedding] = sessions;
    const set = (vibe: string) => portraiture(email, "", { answers: { vibe } });

    expect(await (await submit(keyless, set("E2E first set"))).json()).toEqual(NEUTRAL);
    expect(String((await heldSet(soonest.id)).questionnaire_pending)).toContain("E2E first set");
    for (const s of [later, landing, wedding]) expect(await answersAndHeld(s.id), s.date).toEqual(nothing);
    expect(await snapshotOf(soonest.id)).toBeNull();
    const alert = await lastAlert(fakes);
    expect(String(alert?.body?.subject)).toMatch(/^\[Held for review\] New questionnaire: /);
    expect(String(alert?.body?.text)).toContain(`/admin/projects/${soonest.id}#held-answers`);
    // Where it's held, and the others open for the address: the landing
    // session named, the one holding it left out.
    expect(await alertNotes(fakes)).toEqual([
      BOOKING_HELD,
      `Held on ${nameIn(soonest)} in ${label}.`,
      `Also open for this address: ${await displayName(landing.id)}, ${await displayName(later.id)}`,
    ]);

    // A second set goes to the next session with nothing held; the first stays.
    expect(await (await submit(keyless, set("E2E second set"))).json()).toEqual(NEUTRAL);
    expect(String((await heldSet(later.id)).questionnaire_pending)).toContain("E2E second set");
    expect(String((await heldSet(soonest.id)).questionnaire_pending)).toContain("E2E first set");
    expect(await answersAndHeld(landing.id)).toEqual(nothing);
    expect(await alertNotes(fakes)).toEqual([
      BOOKING_HELD,
      `Held on ${nameIn(later)} in ${label}.`,
      `Also open for this address: ${await displayName(landing.id)}, ${await displayName(soonest.id)}`,
    ]);
  });

  test("questionnaire: the same keyless answers sent twice on a booking stay on one session, held or accepted, and different ones go to the next", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    test.slow();
    const { email, label, sessions } = await seedBooking(adminRequest, "Booking twice", [
      { service: "portraiture", date: inYears(4, "08-01") },
      { service: "portraiture", date: inYears(5, "06-01") },
    ]);
    const [soonest, later] = sessions;
    const send = async (vibe: string) =>
      expect(await (await submit(keyless, portraiture(email, "", { answers: { vibe } }))).json(), vibe).toEqual(NEUTRAL);

    await send("E2E same set");
    const held = await heldSet(soonest.id);
    await send("E2E same set");
    expect(await heldSet(soonest.id)).toEqual(held);
    expect(await answersAndHeld(later.id)).toEqual(nothing);
    expect(String((await lastAlert(fakes))?.body?.subject)).toMatch(/^\[Held for review\] New questionnaire: /);
    expect((await alertNotes(fakes)).slice(0, 2)).toEqual([WAITING_LINE, `Held on ${nameIn(soonest)} in ${label}.`]);

    // Once they're on the session, the same ones are held nowhere.
    expect((await accept(adminRequest, soonest.id, held.questionnaire_pending_at)).status()).toBe(200);
    await send("E2E same set");
    expect(await heldSet(soonest.id)).toEqual(NOTHING_HELD);
    expect(await answersAndHeld(later.id)).toEqual(nothing);
    const alert = await lastAlert(fakes);
    expect(String(alert?.body?.subject)).toMatch(/^New questionnaire: /);
    expect(String(alert?.body?.text)).toContain(`/admin/projects/${soonest.id}\n`);
    // Accepting them moved the session to the day they give, so its name is
    // read again.
    const { event_date: day } = (await readProject(soonest.id, "event_date")) as { event_date: string };
    const accepted = nameIn({ ...soonest, date: day });
    expect(accepted).not.toBe(nameIn(later));
    // Less the line on who else the store has on the day they give.
    const notes = async () => (await alertNotes(fakes)).filter((l) => !l.startsWith("This date: "));
    expect((await notes()).slice(0, 2)).toEqual([ALREADY_LINE, `They're on ${accepted} in ${label}.`]);

    await send("E2E another set");
    expect(String((await heldSet(later.id)).questionnaire_pending)).toContain("E2E another set");
    expect(await heldSet(soonest.id)).toEqual(NOTHING_HELD);

    // A changed set held on that session by its own link: the first answers
    // again leave it there, and the alert says it still waits.
    const changed = await submit(keyless, portraiture(email, soonest.id, { answers: { vibe: "E2E changed set" } }));
    expect(await changed.json()).toEqual(NEUTRAL);
    const waiting = await heldSet(soonest.id);
    expect(String(waiting.questionnaire_pending)).toContain("E2E changed set");
    await send("E2E same set");
    expect(await heldSet(soonest.id)).toEqual(waiting);
    expect((await notes()).slice(0, 3)).toEqual([
      ALREADY_LINE,
      OTHER_WAITING_LINE,
      `They're on ${accepted} in ${label}.`,
    ]);
  });

  test("questionnaire: when every open session of the service has answers, keyless sets are held one per session, soonest upcoming first, none replacing another, and a hold elsewhere says only where", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    test.slow();
    const { email, label, sessions } = await seedBooking(adminRequest, "Booking answered", [
      { service: "portraiture", date: inYears(4, "08-01"), answers: EARLIER },
      // Sooner and with no answers, but lost: not one of the booking's open
      // sessions.
      { service: "portraiture", date: inYears(4, "01-01"), status: "lost" },
      { service: "portraiture", date: inYears(5, "08-01"), answers: EARLIER },
    ]);
    const [soonest, lost, landing] = sessions;
    const set = (vibe: string) => portraiture(email, "", { answers: { vibe } });

    expect(await (await submit(keyless, set("E2E first set"))).json()).toEqual(NEUTRAL);
    expect(String((await heldSet(soonest.id)).questionnaire_pending)).toContain("E2E first set");
    expect(await answersAndHeld(lost.id)).toEqual(nothing);
    // An answered session's hold gives no reason, only where.
    expect(await alertNotes(fakes)).toEqual([
      BOOKING_HELD,
      `Held on ${nameIn(soonest)} in ${label}.`,
      `Also open for this address: ${await displayName(landing.id)}, ${await displayName(lost.id)}`,
    ]);

    // The second set goes to the other answered session (here, the landing
    // one), and the first stays where it is.
    expect(await (await submit(keyless, set("E2E second set"))).json()).toEqual(NEUTRAL);
    expect(String((await heldSet(landing.id)).questionnaire_pending)).toContain("E2E second set");
    expect(String((await heldSet(soonest.id)).questionnaire_pending)).toContain("E2E first set");
    expect(await alertNotes(fakes)).toEqual([
      BOOKING_HELD,
      `Also open for this address: ${await displayName(soonest.id)}, ${await displayName(lost.id)}`,
    ]);
    for (const s of [soonest, landing]) expect(await snapshotOf(s.id)).toBe(EARLIER);
    expect(await answersAndHeld(lost.id)).toEqual(nothing);
  });

  test("questionnaire: a keyless set held on a past session of a booking says where, and no more", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    const { email, label, sessions } = await seedBooking(adminRequest, "Booking past", [
      { service: "portraiture", date: inYears(-5, "03-01") },
      { service: "portraiture", date: inYears(5, "03-01"), answers: EARLIER },
    ]);
    const [past, landing] = sessions;
    expect(await (await submit(keyless, portraiture(email, ""))).json()).toEqual(NEUTRAL);
    expect((await heldSet(past.id)).questionnaire_pending).toBeTruthy();
    expect(await heldSet(landing.id)).toEqual(NOTHING_HELD);
    expect(await alertNotes(fakes)).toEqual([
      BOOKING_HELD,
      `Held on ${nameIn(past)} in ${label}.`,
      `Also open for this address: ${await displayName(landing.id)}`,
    ]);
  });

  test("questionnaire: with no open session of the form's service in the booking, keyless answers are held where they landed", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    const { email, sessions } = await seedBooking(adminRequest, "Booking none open", [
      { service: "weddings", date: inYears(4, "06-01") },
      // The address's only portrait session, lost: where the form lands, and
      // not one of the booking's open sessions.
      { service: "portraiture", date: inYears(4, "05-01"), status: "lost" },
    ]);
    const [wedding, lost] = sessions;
    expect(await (await submit(keyless, portraiture(email, ""))).json()).toEqual(NEUTRAL);
    expect((await heldSet(lost.id)).questionnaire_pending).toBeTruthy();
    expect(await snapshotOf(lost.id)).toBeNull();
    expect(await answersAndHeld(wedding.id)).toEqual(nothing);
    // A closed project keeps its date, and the alert says theirs differs.
    expect(await alertNotes(fakes)).toEqual([
      BOOKING_HELD,
      expect.stringMatching(/^They wrote .+ for the date\. The project still says May 1, \d{4}\.$/),
    ]);
    expect(String((await lastAlert(fakes))?.body?.text)).toContain(`/admin/projects/${lost.id}#held-answers`);
  });

  test("questionnaire: keyless answers whose link named a booking's session are held on that session, never filled", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    const { email, sessions } = await seedBooking(adminRequest, "Booking named", [
      { service: "portraiture", date: inYears(4, "08-01") },
      { service: "portraiture", date: inYears(5, "08-01") },
    ]);
    const [soonest, named] = sessions;
    const res = await submit(keyless, portraiture(email, named.id, { answers: { vibe: "E2E named session" } }));
    expect(await res.json()).toEqual(NEUTRAL);
    expect(String((await heldSet(named.id)).questionnaire_pending)).toContain("E2E named session");
    expect(await snapshotOf(named.id)).toBeNull();
    expect(await answersAndHeld(soonest.id)).toEqual(nothing);
    expect(await alertNotes(fakes)).toEqual([BOOKING_HELD]);
    expect(String((await lastAlert(fakes))?.body?.text)).toContain(`/admin/projects/${named.id}#held-answers`);
  });

  test("questionnaire: a session whose people were changed by hand is never where a booking's answers are held or applied, or where a sibling link goes", async ({
    adminRequest,
    keyless,
    portalPage,
  }) => {
    test.slow();
    const { email, sessions } = await seedBooking(adminRequest, "Booking pair", [
      // The soonest of the service, and a maternity session: their partner is
      // changed by hand below.
      { service: "portraiture", date: inYears(4, "02-01") },
      { service: "maternity", date: inYears(4, "03-01") },
      { service: "newborn", date: inYears(4, "04-01") },
      { service: "portraiture", date: inYears(5, "01-01") },
    ]);
    const [changed, changedMaternity, newborn, landing] = sessions;
    const partner = stampedAddress("booking pair partner");
    for (const s of [changed, changedMaternity]) await patchProject(s.id, { partner_email: partner });

    // Keyless: held on the one portrait session left with the client's people.
    expect(await (await submit(keyless, portraiture(email, ""))).json()).toEqual(NEUTRAL);
    expect((await heldSet(landing.id)).questionnaire_pending).toBeTruthy();
    expect(await answersAndHeld(changed.id)).toEqual(nothing);

    // Signed in: applied there too, and the thank-you's links name the
    // newborn session, never the changed maternity one.
    const client = (await portalPage(email)).request;
    const res = await submit(client, portraiture(email, "", { answers: { vibe: "E2E signed in" } }));
    expect(await res.json()).toEqual({
      ok: true,
      attachedToProject: false,
      siblings: {
        newborn: { project: newborn.id, key: formKeyFor(newborn.id), ...siblingForm("portraiture", "newborn") },
      },
      booking: true,
    });
    expect(String(await snapshotOf(landing.id))).toContain("E2E signed in");
    for (const s of [changed, changedMaternity]) expect(await answersAndHeld(s.id), s.service).toEqual(nothing);
  });

  test("questionnaire: signed in with no project's link, answers on a booking are applied to the soonest upcoming session of the service with none", async ({
    adminRequest,
    portalPage,
  }) => {
    test.slow();
    const { email, sessions } = await seedBooking(adminRequest, "Booking signed in", [
      { service: "portraiture", date: inYears(4, "02-01"), answers: EARLIER },
      { service: "portraiture", date: inYears(5, "06-01") },
      { service: "portraiture", date: inYears(4, "08-01") },
      // The newest, where the answers land.
      { service: "portraiture", date: inYears(6, "01-01") },
    ]);
    const [answered, later, soonest, landing] = sessions;
    const client = (await portalPage(email)).request;
    const res = await submit(client, portraiture(email, "", { answers: { vibe: "E2E signed in" } }));
    expect(await res.json()).toEqual({ ok: true, attachedToProject: false, siblings: {}, booking: true });
    expect(String(await snapshotOf(soonest.id))).toContain("E2E signed in");
    expect(await answersAndHeld(soonest.id)).toMatchObject(NOTHING_HELD);
    expect(await snapshotOf(answered.id)).toBe(EARLIER);
    for (const s of [later, landing]) expect(await answersAndHeld(s.id), s.date).toEqual(nothing);
  });

  test("questionnaire: signed in with no project's link, when every session of the service has answers, the answers are held and the answer reads as held: no sibling links and no emailed plan", async ({
    adminRequest,
    portalPage,
    fakes,
  }) => {
    test.slow();
    const { email, label, sessions } = await seedBooking(adminRequest, "Booking signed in held", [
      { service: "weddings", date: inYears(4, "06-01"), answers: EARLIER },
      { service: "weddings", date: inYears(5, "06-01"), answers: EARLIER },
      // A session a trusted submit's answer would link to.
      { service: "engagements-couples", date: inYears(4, "03-01") },
    ]);
    const [soonest, landing, engagement] = sessions;
    const client = (await portalPage(email)).request;
    const res = await submit(client, weddings(undefined, { fullName: soonest.name, email, partnerFullName: "Sam Lane" }));
    expect(await res.json()).toEqual(NEUTRAL);
    expect((await heldSet(soonest.id)).questionnaire_pending).toBeTruthy();
    for (const s of [soonest, landing]) expect(await snapshotOf(s.id)).toBe(EARLIER);
    expect(await heldSet(landing.id)).toEqual(NOTHING_HELD);
    expect(await answersAndHeld(engagement.id)).toEqual(nothing);
    expect((await alertNotes(fakes)).slice(0, 2)).toEqual([BOOKING_HELD, `Held on ${nameIn(soonest)} in ${label}.`]);
    // The confirmation goes without the plan.
    const confirmations = sendsTo(await fakes.calls("resend"), email).filter((c) =>
      String(c.body?.subject).startsWith("Thanks for your"),
    );
    expect(confirmations).toHaveLength(1);
    expect(confirmations[0].body?.attachments ?? []).toEqual([]);
  });

  test("questionnaire: signed in, a link naming someone else's project counts as no link: the answers go to the booking's next session with none, else are held, never over the landing session's answers", async ({
    adminRequest,
    portalPage,
  }) => {
    test.slow();
    const { email, sessions } = await seedBooking(adminRequest, "Booking refused link", [
      { service: "portraiture", date: inYears(4, "08-01") },
      // The newest, where the answers land, with answers of its own.
      { service: "portraiture", date: inYears(5, "08-01"), answers: EARLIER },
    ]);
    const [open, landing] = sessions;
    const stranger = await newProject(adminRequest, "Booking refused link stranger", { serviceType: "portraiture" });
    const client = (await portalPage(email)).request;

    // Each keeps the open session's day, which applied answers write.
    const first = await submit(client, portraiture(email, stranger.id, { answers: { vibe: "E2E first", eventDate: open.date } }));
    expect(await first.json()).toEqual({ ok: true, attachedToProject: false, siblings: {}, booking: true });
    expect(String(await snapshotOf(open.id))).toContain("E2E first");

    // Every session of the service has answers now: held, the answer as held.
    const second = await submit(client, portraiture(email, stranger.id, { answers: { vibe: "E2E second", eventDate: open.date } }));
    expect(await second.json()).toEqual(NEUTRAL);
    expect(String((await heldSet(open.id)).questionnaire_pending)).toContain("E2E second");
    expect(String(await snapshotOf(open.id))).toContain("E2E first");
    expect(await answersAndHeld(landing.id)).toEqual({ questionnaire_snapshot: EARLIER, ...NOTHING_HELD });
    expect(await answersAndHeld(stranger.id)).toEqual(nothing);
  });

  test("questionnaire: sent with a booking's session's key, a Booked session takes the answers and moves to Planning, its package unchanged", async ({
    request,
    adminRequest,
  }) => {
    test.slow();
    const { email, sessions } = await seedBooking(adminRequest, "Booking keyed", [
      { service: "weddings", date: inYears(4, "06-01"), status: "booked" },
      { service: "engagements-couples", date: inYears(4, "03-01") },
    ]);
    const [wedding, engagement] = sessions;
    await patchProject(wedding.id, { package: "E2E Session Package" });
    const res = await submit(
      request,
      weddings(
        wedding.id,
        { fullName: wedding.name, email, partnerFullName: "Sam Lane", package: "E2E Answer Package" },
        formKeyFor(wedding.id),
      ),
    );
    expect(await res.json()).toEqual({
      ok: true,
      attachedToProject: true,
      planEmailed: true,
      siblings: {
        "engagements-couples": {
          project: engagement.id,
          key: formKeyFor(engagement.id),
          ...siblingForm("weddings", "engagements-couples"),
        },
      },
      booking: true,
    });
    expect(await readProject(wedding.id, "package, status")).toEqual({ package: "E2E Session Package", status: "planning" });
    expect(String(await snapshotOf(wedding.id))).toContain("E2E Answer Package");
  });

  test("questionnaire: a booking's session's keyed link takes answers without the package; a one-off's still needs one", async ({
    request,
    adminRequest,
  }) => {
    const { sessions } = await seedBooking(adminRequest, "Booking form", [
      { service: "weddings", date: inYears(4, "06-01") },
      { service: "engagements-couples", date: inYears(4, "03-01") },
    ]);
    const [wedding] = sessions;
    const oneOff = await newProject(adminRequest, "Booking form one-off");

    const refused = await submit(request, withoutPackage(oneOff));
    expect(refused.status()).toBe(400);
    expect((await refused.json()).error).toBe(`Missing required field: ${PACKAGE_LABEL}`);

    const res = await submit(request, withoutPackage(wedding));
    expect(res.status(), await res.text()).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, attachedToProject: true, booking: true });
    expect(JSON.parse(String(await snapshotOf(wedding.id)))).not.toHaveProperty("package");
  });

  test("questionnaire: a booking's session's keyed form and its plan are checked by the session's stored package, unless the answers carry one", async ({
    request,
    adminRequest,
  }) => {
    const { sessions } = await seedBooking(adminRequest, "Booking form package", [
      { service: "weddings", date: inYears(4, "06-01") },
      { service: "engagements-couples", date: inYears(4, "03-01") },
    ]);
    const [wedding] = sessions;
    const gettingReady = getQuestionnaire("weddings")!
      .sections.flatMap((s) => s.fields)
      .find((f) => f.id === "gettingReady")!.label;
    // The answers a Mini wedding's form sends: no getting-ready answer, a
    // question only a full wedding is asked.
    const mini = (answers: Record<string, string> = {}) => {
      const form = withoutPackage(wedding);
      delete form.answers.gettingReady;
      return { ...form, answers: { ...form.answers, ...answers } };
    };

    // With no package stored, the full wedding's sections are asked.
    const full = await submit(request, mini());
    expect(full.status()).toBe(400);
    expect((await full.json()).error).toBe(`Missing required field: ${gettingReady}`);

    await patchProject(wedding.id, { package: "Mini" });
    // A posted package stands: a page from before the booking asked for it.
    const posted = await submit(request, mini({ package: "Silver" }));
    expect(posted.status()).toBe(400);
    expect((await posted.json()).error).toMatch(/^Missing required field: /);
    // The plan PDF, from its own address so the route's limit isn't shared.
    const plan = await request.post("/api/plan-pdf", {
      data: { ...mini(), bookingForm: true },
      headers: { "x-forwarded-for": `10.253.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}` },
    });
    expect(plan.status(), await plan.text()).toBe(200);

    const res = await submit(request, mini());
    expect(res.status(), await res.text()).toBe(200);
    const saved = JSON.parse(String(await snapshotOf(wedding.id)));
    expect(saved).not.toHaveProperty("package");
    expect(saved).not.toHaveProperty("gettingReady");
    expect((await readProject(wedding.id, "package")).package).toBe("Mini");
  });

  test("questionnaire: the keyed booking form's answers are taken without the package after its session left the booking, since the form says what it showed", async ({
    request,
    adminRequest,
  }) => {
    const { sessions } = await seedBooking(adminRequest, "Booking taken out", [
      { service: "weddings", date: inYears(4, "06-01") },
      { service: "engagements-couples", date: inYears(4, "03-01") },
    ]);
    const [wedding] = sessions;
    const out = await adminRequest.post("/api/admin/booking", { data: { action: "unlink", projectId: wedding.id } });
    expect(out.status(), await out.text()).toBe(200);
    expect(await out.json()).toEqual({ ok: true, dissolved: true });
    expect((await readProject(wedding.id, "bundle_id")).bundle_id).toBeNull();

    // A one-off's keyed link now: without the form's word, the package is
    // asked for.
    const refused = await submit(request, withoutPackage(wedding));
    expect(refused.status()).toBe(400);
    expect((await refused.json()).error).toBe(`Missing required field: ${PACKAGE_LABEL}`);

    const res = await submit(request, { ...withoutPackage(wedding), bookingForm: true });
    expect(res.status(), await res.text()).toBe(200);
    const reply = await res.json();
    expect(reply).toMatchObject({ ok: true, attachedToProject: true });
    expect(reply).not.toHaveProperty("booking");
    expect(await snapshotOf(wedding.id)).toBeTruthy();
  });

  test("questionnaire: a keyed submit on one session leaves a set held on another session as it is", async ({
    request,
    adminRequest,
    keyless,
  }) => {
    const { email, sessions } = await seedBooking(adminRequest, "Booking keyed beside held", [
      { service: "portraiture", date: inYears(4, "08-01") },
      { service: "portraiture", date: inYears(5, "08-01") },
    ]);
    const [holding, keyed] = sessions;
    expect(await (await submit(keyless, portraiture(email, ""))).json()).toEqual(NEUTRAL);
    const held = await heldSet(holding.id);
    expect(held.questionnaire_pending).toBeTruthy();

    const res = await submit(request, portraiture(email, keyed.id, { key: formKeyFor(keyed.id), answers: { vibe: "E2E keyed" } }));
    expect(await res.json()).toEqual({ ok: true, attachedToProject: true, siblings: {}, booking: true });
    expect(String(await snapshotOf(keyed.id))).toContain("E2E keyed");
    expect(await heldSet(keyed.id)).toEqual(NOTHING_HELD);
    expect(await heldSet(holding.id)).toEqual(held);
  });

  test("questionnaire: Accept onto a session of another booking, another service, a closed one or one whose people differ is refused with nothing claimed; onto an open one of the service it goes there", async ({
    adminRequest,
    keyless,
  }) => {
    test.slow();
    const { email, label, sessions } = await seedBooking(adminRequest, "Booking accept refused", [
      { service: "portraiture", date: inYears(4, "05-01") },
      { service: "weddings", date: inYears(4, "06-01") },
      { service: "portraiture", date: inYears(4, "07-01"), status: "complete" },
      { service: "portraiture", date: inYears(4, "08-01") },
      { service: "portraiture", date: inYears(4, "09-01") },
    ]);
    const [holder, wedding, closed, changed, open] = sessions;
    await patchProject(changed.id, { partner_email: stampedAddress("booking accept partner") });
    // The same client's other booking.
    const elsewhere = await newProject(adminRequest, "Booking accept refused elsewhere", {
      serviceType: "portraiture",
      eventDate: inYears(4, "10-01"),
      email,
    });
    await newBooking(adminRequest, [elsewhere], `${label} later`);

    // Named by its link, so held on the holder.
    expect(await (await submit(keyless, portraiture(email, holder.id))).json()).toEqual(NEUTRAL);
    const held = await heldSet(holder.id);
    for (const target of [elsewhere, wedding, closed, changed]) {
      const res = await accept(adminRequest, holder.id, held.questionnaire_pending_at, target.id);
      expect(res.status(), target.name).toBe(422);
      expect((await res.json()).error, target.name).toBe(PICK_PORTRAIT);
      expect(await answersAndHeld(target.id), target.name).toEqual(nothing);
    }
    expect(await heldSet(holder.id)).toEqual(held);

    const onto = await accept(adminRequest, holder.id, held.questionnaire_pending_at, open.id);
    expect(onto.status(), await onto.text()).toBe(200);
    expect(await snapshotOf(open.id)).toBe(held.questionnaire_pending);
    expect(await answersAndHeld(holder.id)).toEqual(nothing);
  });

  test("questionnaire: Accept onto another session whose answers changed since the page read them is refused, with nothing claimed", async ({
    adminRequest,
    keyless,
  }) => {
    const { email, sessions } = await seedBooking(adminRequest, "Booking accept seen", [
      { service: "portraiture", date: inYears(4, "05-01") },
      { service: "portraiture", date: inYears(4, "06-01") },
    ]);
    const [holder, target] = sessions;
    expect(await (await submit(keyless, portraiture(email, holder.id))).json()).toEqual(NEUTRAL);
    const held = await heldSet(holder.id);

    // The page read the target with no answers (`seen` ""); the client's own
    // came in since.
    const own = JSON.stringify({ vibe: "E2E the client's own" });
    await patchProject(target.id, { questionnaire_snapshot: own });
    const res = await adminRequest.post(HELD_ROUTE, {
      data: { id: holder.id, action: "accept", at: held.questionnaire_pending_at, target: target.id, seen: "" },
    });
    expect(res.status()).toBe(409);
    expect((await res.json()).error).toBe(`${nameIn(target)} has new answers. Reload the page.`);
    expect(await snapshotOf(target.id)).toBe(own);
    expect(await heldSet(holder.id)).toEqual(held);
  });

  test("questionnaire: Accept with no target, or with the holding session as its target, puts the answers on the holder, closed or of another service, without the package", async ({
    adminRequest,
    keyless,
  }) => {
    test.slow();
    const { email, sessions } = await seedBooking(adminRequest, "Booking accept holder", [
      { service: "portraiture", date: inYears(4, "05-01") },
      { service: "portraiture", date: inYears(5, "05-01") },
      { service: "weddings", date: inYears(4, "06-01") },
    ]);
    const [portrait, later, wedding] = sessions;
    await patchProject(portrait.id, { package: "E2E Session Package" });
    const hold = async (on: { id: string }, vibe: string) => {
      const res = await submit(keyless, portraiture(email, on.id, { answers: { vibe, package: "E2E Answer Package" } }));
      expect(await res.json()).toEqual(NEUTRAL);
      return (await heldSet(on.id)).questionnaire_pending_at;
    };

    // No target.
    const first = await accept(adminRequest, portrait.id, await hold(portrait, "E2E no target"));
    expect(first.status(), await first.text()).toBe(200);
    expect(String(await snapshotOf(portrait.id))).toContain("E2E no target");
    expect((await readProject(portrait.id, "package")).package).toBe("E2E Session Package");

    // The holder as the target, closed since its set was held.
    const at = await hold(portrait, "E2E holder closed");
    await patchProject(portrait.id, { status: "complete" });
    const second = await accept(adminRequest, portrait.id, at, portrait.id);
    expect(second.status(), await second.text()).toBe(200);
    expect(String(await snapshotOf(portrait.id))).toContain("E2E holder closed");
    expect(await heldSet(portrait.id)).toEqual(NOTHING_HELD);

    // Portrait answers whose link named the wedding are held there: the
    // wedding as the target takes them.
    const third = await accept(adminRequest, wedding.id, await hold(wedding, "E2E other service"), wedding.id);
    expect(third.status(), await third.text()).toBe(200);
    expect(String(await snapshotOf(wedding.id))).toContain("E2E other service");
    expect(await answersAndHeld(later.id)).toEqual(nothing);
  });
});

test.describe("the file answers check", () => {
  const host = BLOB_STORE_HOST;
  const maternity = getQuestionnaire("maternity")!;
  const labelOf = (q: Questionnaire, id: string) =>
    q.sections.flatMap((s) => s.fields).find((f) => f.id === id)!.label;
  const label = labelOf(maternity, "inspirationFiles");
  const own = (name = "1700000000000-mood.png") => `https://${host}/questionnaires/maternity/${name}`;
  const entry = (over: Record<string, unknown> = {}) => ({ url: own(), name: "mood.png", size: 1024, ...over });
  const list = (...entries: unknown[]) => JSON.stringify(entries);
  const notOurs = (l: string) => `A file in ${l} isn't one of this form's uploads.`;
  const notAList = (l: string) => `${l} isn't a list of uploaded files.`;
  const check = (answers: Record<string, unknown>, storeHost: string | null = host) =>
    fileAnswerProblem(maternity, answers, storeHost);

  test("the form's own uploads pass, and so does no file at all", () => {
    expect(check({ inspirationFiles: list(entry()) })).toBeNull();
    expect(check({ inspirationFiles: list(entry(), entry({ url: own("1700000000001-b.pdf"), name: "b.pdf", size: 0 })) })).toBeNull();
    expect(check({ inspirationFiles: list(entry({ name: "a".repeat(200) })) })).toBeNull();
    for (const v of [undefined, "", "[]"]) expect(check({ inspirationFiles: v }), String(v)).toBeNull();
    expect(check({})).toBeNull();
  });

  test("a file field's value must be a JSON list", () => {
    for (const v of [
      "not json",
      JSON.stringify(entry()),
      JSON.stringify("[]"),
      "null",
      "3",
      ["[]"],
      [own()],
      { url: own() },
      3,
      null,
    ]) {
      expect(check({ inspirationFiles: v }), JSON.stringify(v)).toBe(notAList(label));
    }
  });

  test("every file must be an upload to this form's folder in the site's own store", () => {
    for (const url of [
      `https://${host}/questionnaires/weddings/1700000000000-mood.png`,
      `${own()}?download=1`,
      `${own()}?`,
      `${own()}#top`,
      own().replace(`https://${host}/`, "https://store.public.blob.vercel-storage.com/"),
      own().replace(`https://${host}/`, "https://other.private.blob.vercel-storage.com/"),
      own().replace("https://", "http://"),
      `https://${host}/portal/mood.png`,
      `https://${host}/client-plans/wedding-day-plan.pdf`,
      `https://${host}/questionnaires/maternity/`,
      // Spellings that would step out of the folder if storage resolved them.
      `https://${host}/questionnaires/maternity/..%2F..%2Fportal%2Fx.pdf`,
      `https://${host}/questionnaires/maternity//1700000000000-mood.png`,
      "https://example.com/questionnaires/maternity/1-mood.png",
      "not an address",
    ]) {
      expect(check({ inspirationFiles: list(entry({ url })) }), url).toBe(notOurs(label));
    }
    // One stranger among good ones is enough.
    expect(check({ inspirationFiles: list(entry(), entry({ url: `https://${host}/portal/x.pdf` })) })).toBe(notOurs(label));
  });

  test("every file needs a name of 1 to 200 characters, a size and an address", () => {
    for (const bad of [
      { url: own(), size: 1 },
      { name: "mood.png", size: 1 },
      { url: own(), name: "mood.png" },
      entry({ name: "" }),
      entry({ name: "a".repeat(201) }),
      entry({ name: 3 }),
      entry({ size: "1024" }),
      entry({ size: -1 }),
      entry({ size: null }),
      entry({ url: 3 }),
      "mood.png",
      null,
      [entry()],
    ]) {
      expect(check({ inspirationFiles: list(bad) }), JSON.stringify(bad)).toBe(notOurs(label));
    }
    // JSON can carry a size too big to be a number.
    expect(check({ inspirationFiles: `[{"url":"${own()}","name":"mood.png","size":1e999}]` })).toBe(notOurs(label));
  });

  test("with no store, no upload could have happened, so any file is refused", () => {
    expect(check({ inspirationFiles: list(entry()) }, null)).toBe(notOurs(label));
    expect(check({ inspirationFiles: "[]" }, null)).toBeNull();
    expect(check({}, null)).toBeNull();
  });

  test("files in other answers are checked too: extras and other fields", () => {
    const weddings = `https://${host}/questionnaires/weddings/1700000000000-mood.png`;
    // A key the form doesn't declare is named by its key.
    expect(check({ notes: list(entry({ url: weddings })) })).toBe(notOurs("notes"));
    expect(check({ notes: list(entry()) })).toBeNull();
    // A declared field of another type is named by its label.
    expect(check({ inspiration: list(entry({ url: weddings })) })).toBe(notOurs(labelOf(maternity, "inspiration")));
    // Text that isn't a list of files is not a file answer.
    expect(check({ notes: "see https://example.com/x.png", inspiration: "[]" })).toBeNull();
  });

  test("a hidden file field is checked as well", () => {
    const family = getQuestionnaire("family-portraits")!;
    const hidden = {
      package: "Signature",
      inspirationFiles: list(entry({ url: `https://${host}/questionnaires/weddings/1700000000000-mood.png` })),
    };
    expect(fileAnswerProblem(family, hidden, host)).toBe(notOurs(labelOf(family, "inspirationFiles")));
    const ownUpload = { ...hidden, inspirationFiles: list(entry({ url: `https://${host}/questionnaires/family-portraits/1-a.png` })) };
    expect(fileAnswerProblem(family, ownUpload, host)).toBeNull();
  });
});
