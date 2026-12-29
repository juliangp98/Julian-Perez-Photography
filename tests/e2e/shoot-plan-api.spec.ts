import { readFile } from "node:fs/promises";
import type { APIRequestContext, APIResponse } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { engagementAndWedding } from "./support/bookings";
import { NEVER_PRINTED, wedding as MADE_UP } from "./support/made-up-shoots";
import { pdfText } from "./support/pdf-text";
import { addMessage, newProject, patchProject, readProject, stampedAddress } from "./support/test-store";
import { shiftDay, studioToday } from "../../src/lib/field-format";
import { PLAN_FACTS_HEADER, type PlanFacts } from "../../src/lib/shoot-plan-lines";

// POST /api/admin/shoot-plan and the Overview's "Before the shoot": who may ask
// for a shoot plan (Julian alone), that it's drawn fresh, kept nowhere and named
// for the day, that a booking's surprise is said on every session of it, and
// what the page says beside its button. What a plan says, and never does, is in
// shoot-plan.spec.ts.

const ROUTE = "/api/admin/shoot-plan";
const ask = (request: APIRequestContext, projectId: string, full = true) => request.post(ROUTE, { data: { projectId, full } });
const factsOf = (res: APIResponse) => JSON.parse(res.headers()[PLAN_FACTS_HEADER.toLowerCase()]) as PlanFacts;
// A PDF's words, however its lines broke.
const wordsOf = async (res: APIResponse) => pdfText(await res.body()).replace(/\s+/g, " ");

// Everything on a made-up wedding that a plan reads, and what it never may.
const { calls, questionnaireSnapshot } = MADE_UP;
const columns = {
  calls,
  questionnaire_snapshot: questionnaireSnapshot,
  questionnaire_at: "2027-05-28T15:00:00Z",
  plan_summary: NEVER_PRINTED.planSummary,
  budget: NEVER_PRINTED.budget,
  referral: NEVER_PRINTED.referral,
  partner_name: "Jordan Reed",
};

test("signed out, the route answers 401 and nothing else, whatever is asked", async ({ keyless }) => {
  for (const data of [{ projectId: "00000000-0000-4000-8000-000000000000", full: true }, {}, "nonsense"]) {
    const res = await keyless.post(ROUTE, { data });
    expect(res.status()).toBe(401);
    expect(await res.json()).toEqual({ error: "Not authorized." });
  }
  expect((await keyless.get(ROUTE)).status()).toBe(405);
});

test("a request without a project or a copy is refused, and a project that isn't there answers in words", async ({ adminRequest }) => {
  for (const data of [{}, { projectId: "x" }, { projectId: "", full: true }, { projectId: "x", full: "yes" }]) {
    expect((await adminRequest.post(ROUTE, { data })).status(), JSON.stringify(data)).toBe(400);
  }
  for (const id of ["not-a-project", "00000000-0000-4000-8000-000000000000"]) {
    const res = await ask(adminRequest, id);
    expect(res.status(), id).toBe(404);
    expect(await res.json()).toEqual({ error: "That project wasn't found." });
  }
});

test("only Julian gets one: the client, the partner and a second photographer of that very project are refused", async ({
  adminRequest,
  portalPage,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const partner = stampedAddress("shoot plan partner");
  const p = await newProject(adminRequest, "Shoot plan who", { partner: { email: partner } });
  await patchProject(p.id, columns);
  const second = stampedAddress("shoot plan second");
  const grant = await adminRequest.post("/api/admin/collaborators", {
    data: { action: "add", projectId: p.id, email: second, sendInvite: false },
  });
  expect(grant.status()).toBe(200);
  for (const email of [p.email, partner, second]) {
    // The page's own sign-in: `request` carries Julian's, which adminRequest made.
    const { request } = await portalPage(email);
    // Each of them is signed in, and has this project.
    const theirs = await request.get(`/portal/projects/${p.id}`, { maxRedirects: 0 });
    expect(theirs.status(), email).toBe(200);
    expect(await theirs.text(), email).toContain(p.name);
    for (const full of [true, false]) {
      const res = await ask(request, p.id, full);
      expect(res.status()).toBe(401);
      expect(await res.json()).toEqual({ error: "Not authorized." });
      expect(res.headers()[PLAN_FACTS_HEADER.toLowerCase()]).toBeUndefined();
    }
  }
});

test("as Julian it's a PDF nothing keeps, named for the day, and each copy holds what it should", async ({ adminRequest, fakes }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "Shoot plan made", { eventDate: "2027-06-05" });
  await patchProject(p.id, { ...columns, questionnaire_pending: JSON.stringify({ vibe: NEVER_PRINTED.held }), questionnaire_pending_at: new Date().toISOString(), questionnaire_pending_service: "weddings" });
  const before = await readProject(p.id, "*");
  const sent = (await fakes.calls("resend")).length;

  const his = await ask(adminRequest, p.id);
  expect(his.status(), await his.text()).toBe(200);
  expect(his.headers()).toMatchObject({
    "content-type": "application/pdf",
    "content-disposition": `attachment; filename="2027-06-05 Shoot plan, Julian's copy.pdf"`,
    "cache-control": "private, no-store",
    "x-robots-tag": "noindex, nofollow",
  });
  expect(factsOf(his)).toEqual({ waiting: true, answers: 3, brief: 0, briefOld: false, notes: true, bookingUnread: false });
  const words = await wordsOf(his);
  for (const there of [p.name, "Jordan Reed", "Go gently", "Start with walking shots, not posed ones.", "on the call, Oct 3", "Julian's copy."]) {
    expect(words, there).toContain(there);
  }

  const handed = await ask(adminRequest, p.id, false);
  expect(handed.headers()["content-disposition"]).toBe('attachment; filename="2027-06-05 Shoot plan.pdf"');
  const theirs = await wordsOf(handed);
  expect(theirs).toContain("Go gently");
  for (const gone of ["walking shots", "on the call", "Julian's copy", p.email, "Parking is behind the barn"]) expect(theirs, gone).not.toContain(gone);
  for (const never of [...Object.values(NEVER_PRINTED), "$"]) for (const copy of [words, theirs]) expect(copy, never).not.toContain(never);

  // Nothing was stored, sent or noted on the project.
  expect((await fakes.calls("blob")).filter((c) => c.method === "PUT")).toEqual([]);
  expect(await fakes.calls("resend")).toHaveLength(sent);
  expect(await readProject(p.id, "*")).toEqual(before);
});

test("on a booking, a surprise is said first on every session, and the call one session had is on the other's", async ({ adminRequest }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const booked = await engagementAndWedding(adminRequest, "proposal plan", {
    engagement: { package: "Surprise Proposal", partner_name: "Jordan Reed" },
    wedding: { partner_name: "Jordan Reed", calls: { discovery: { answers: { "people.camera-comfort": "Jordan is, a little." } } } },
  });
  for (const session of [booked.engagement, booked.wedding]) {
    for (const full of [true, false]) {
      const res = await ask(adminRequest, session.id, full);
      expect(res.status()).toBe(200);
      expect(await wordsOf(res), session.session).toMatch(/^This is a surprise\. Jordan doesn't know\. /);
    }
  }
  const engagement = await wordsOf(await ask(adminRequest, booked.engagement.id));
  expect(engagement).toContain(`From the call, on ${booked.wedding.session} Camera-shy Jordan is, a little.`);
  // The wedding's own call has no session's name over it.
  expect(await wordsOf(await ask(adminRequest, booked.wedding.id))).not.toContain("From the call, on");
  expect(await wordsOf(await ask(adminRequest, booked.engagement.id, false))).not.toContain("a little");

  // Once the day has passed, there's nothing left to give away.
  await patchProject(booked.engagement.id, { event_date: shiftDay(studioToday(), { days: -2 }) });
  expect(await wordsOf(await ask(adminRequest, booked.wedding.id))).not.toMatch(/surprise|doesn't know/i);
});

test("the Overview has the plan before anything is known, says what isn't on it, saves the PDF, and says so when it can't", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "Before the day", { eventDate: "2027-06-05" });
  const part = page.locator("section section").filter({ has: page.getByRole("heading", { name: "Before the shoot" }) });
  const make = part.getByRole("button", { name: "Shoot plan (PDF)" });
  const tick = part.getByRole("checkbox", { name: "Include the call and my brief" });

  await page.goto(`/admin/projects/${p.id}`);
  await expect(make).toBeVisible();
  await expect(tick).toBeChecked();
  await expect(part.getByText("Skim it before you print it.", { exact: true })).toBeVisible();
  // Nothing to write a brief from yet.
  await expect(part.getByRole("heading", { name: "Prep brief" })).toHaveCount(0);

  await patchProject(p.id, columns);
  await page.reload();
  await expect(part.getByText("3 answers about money aren't on it. They're on the Call tab.")).toBeVisible();
  await expect(part.getByText("Your free notes from the call aren't on it. Skim it before you print it.")).toBeVisible();
  await expect(part.getByRole("button", { name: "Write the brief" })).toBeVisible();

  const saved = page.waitForEvent("download");
  await make.click();
  const file = await saved;
  expect(file.suggestedFilename()).toBe("2027-06-05 Shoot plan, Julian's copy.pdf");
  expect(pdfText(await readFile(await file.path())).replace(/\s+/g, " ")).toContain("Julian's copy.");
  await expect(part.getByRole("status").filter({ hasText: "Shoot plan ready." })).toBeVisible();

  // The copy to hand over says what it leaves out, and is the one that's asked for.
  await tick.uncheck();
  await expect(part.getByText(/^To hand over: no call, brief, package,/)).toBeVisible();
  await expect(part.getByText(/Your free notes/)).toHaveCount(0);
  // Answers that came since the page was drawn are said with the PDF.
  await patchProject(p.id, { questionnaire_pending: "{}", questionnaire_pending_at: new Date().toISOString(), questionnaire_pending_service: "weddings" });
  const asked = page.waitForRequest((r) => new URL(r.url()).pathname === ROUTE);
  const again = page.waitForEvent("download");
  await make.click();
  expect((await asked).postDataJSON()).toEqual({ projectId: p.id, full: false });
  await again;
  await expect(part.getByText("New answers are waiting, so they aren't on it yet.")).toBeVisible();

  await page.route(`**${ROUTE}`, (route) => route.fulfill({ status: 500, json: { error: "An internal detail" } }));
  await make.click();
  await expect(part.getByRole("alert")).toHaveText("Couldn't make the PDF. Try again.");

  // The client's view of the project has none of it.
  await page.goto(`/admin/projects/${p.id}/client`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByText(/Shoot plan|Before the shoot|Prep brief/i)).toHaveCount(0);
});

test("newer messages are counted beside the brief without putting it out of date, and a change does", async ({ adminRequest, adminPage: page, fakes }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "Shoot plan brief");
  // Only a call, so far.
  await patchProject(p.id, { calls: { discovery: { answers: { "people.camera-comfort": "Very shy." } } } });
  const brief = { headline: "A wedding with a shy groom", sections: [{ heading: "Heads-up", bullets: ["Start with walking shots", "They paid $900"] }] };
  await fakes.script({ replies: [JSON.stringify(brief)] });
  const made = await adminRequest.post("/api/admin/ai", { data: { projectId: p.id, kind: "shoot-brief" } });
  expect(await made.json()).toMatchObject({ generated: true, saved: { read: ["call"], result: brief } });

  const part = page.locator("section section").filter({ has: page.getByRole("heading", { name: "Before the shoot" }) });
  const old = part.getByText("Your brief is out of date, so it isn’t on the PDF.");
  await page.goto(`/admin/projects/${p.id}`);
  await expect(part.getByText(/^Written by AI on \w+ \d+ from the call\.$/)).toBeVisible();
  await expect(part.getByText("1 line of your brief about money isn't on it.")).toBeVisible();
  await expect(old).toHaveCount(0);
  let words = await wordsOf(await ask(adminRequest, p.id));
  expect(words).toContain("A wedding with a shy groom");
  expect(words).toContain("From the brief");
  expect(words).not.toContain("$900");

  await addMessage(p.id, { direction: "in", kind: "reply", channel: "email", status: "received", fromAddr: p.email, body: "One more thing.", sentAt: new Date(Date.now() + 60_000).toISOString() });
  await page.reload();
  await expect(part.getByText("1 newer message since this brief.")).toBeVisible();
  await expect(old).toHaveCount(0);

  await patchProject(p.id, { guest_count: 91 });
  await page.reload();
  await expect(old).toBeVisible();
  const res = await ask(adminRequest, p.id);
  expect(factsOf(res)).toMatchObject({ briefOld: true, brief: 0 });
  words = await wordsOf(res);
  expect(words).not.toMatch(/shy groom|From the brief/);

  await fakes.script({ replies: [JSON.stringify({ ...brief, headline: "Ninety-one guests" })] });
  await part.getByRole("button", { name: "Write it again" }).click();
  await expect(part.getByRole("status").filter({ hasText: "Brief ready." })).toBeVisible();
  await expect(old).toHaveCount(0);
  await expect(part.getByText(/newer message/)).toHaveCount(0);
  expect(await wordsOf(await ask(adminRequest, p.id))).toContain("Ninety-one guests");
});
