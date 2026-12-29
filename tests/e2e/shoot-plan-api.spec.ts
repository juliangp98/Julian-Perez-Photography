import { readFile } from "node:fs/promises";
import type { APIRequestContext, APIResponse } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { PDFDocument } from "@cantoo/pdf-lib";
import { test, expect, hasTestStore, type Fakes } from "./support/fixtures";
import { uniqueFile } from "./support/blob";
import { engagementAndWedding } from "./support/bookings";
import { FILES, type FileName } from "./support/made-up-files";
import { NEVER_PRINTED, wedding as MADE_UP } from "./support/made-up-shoots";
import { pdfText, plainly } from "./support/pdf-text";
import { addMessage, newProject, patchProject, readProject, stampedAddress } from "./support/test-store";
import { shiftDay, studioToday } from "../../src/lib/field-format";
import { fileKey, projectUploadFolder } from "../../src/lib/uploads";
import { PLAN_FACTS_HEADER, type PlanFacts } from "../../src/lib/shoot-plan-lines";

// POST /api/admin/shoot-plan and the Overview's "Before the shoot": who may ask
// for a shoot plan (Julian alone), that it's drawn fresh, kept nowhere and named
// for the day, that a booking's surprise is said on every session of it, and
// what the page says beside its button. Then its maps and pictures: that only the
// project's own files are ever opened, by key, and the panel that ticks them.
// What a plan says, and never does, is in shoot-plan.spec.ts, and how each file
// is opened and drawn in shoot-plan-files.spec.ts.

const ROUTE = "/api/admin/shoot-plan";
const ask = (request: APIRequestContext, projectId: string, full = true) => request.post(ROUTE, { data: { projectId, full } });
const factsOf = (res: APIResponse) => JSON.parse(res.headers()[PLAN_FACTS_HEADER.toLowerCase()]) as PlanFacts;
// A PDF's words, however its lines broke.
const wordsOf = async (res: APIResponse) => pdfText(await res.body()).replace(/\s+/g, " ");
// The same for one with another PDF's pages on it, which is written another way.
const planWords = async (pdf: Buffer) => pdfText(await plainly(pdf)).replace(/\s+/g, " ");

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
  expect(factsOf(his)).toEqual({ waiting: true, answers: 3, brief: 0, briefOld: false, notes: true, bookingUnread: false, gone: 0 });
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

  // Once it's ready the button gives way to a link that opens it, since a
  // phone blocks a tab opened after a wait, and one that saves it by its name.
  await make.click();
  const ready = part.getByRole("link", { name: "Open the shoot plan" });
  await expect(ready).toHaveAttribute("href", /^blob:/);
  await expect(ready).toHaveAttribute("target", "_blank");
  await expect(make).toHaveCount(0);
  await expect(part.getByRole("status")).toHaveText("Shoot plan ready. It isn't kept here. Save it to your phone before you go.");
  const saved = page.waitForEvent("download");
  await part.getByRole("link", { name: "Save it" }).click();
  const file = await saved;
  expect(file.suggestedFilename()).toBe("2027-06-05 Shoot plan, Julian's copy.pdf");
  expect(pdfText(await readFile(await file.path())).replace(/\s+/g, " ")).toContain("Julian's copy.");

  // The copy to hand over says what it leaves out, and is the one that's asked for.
  await tick.uncheck();
  await expect(ready).toHaveCount(0);
  await expect(part.getByText(/^To hand over: no call, brief, package,/)).toBeVisible();
  await expect(part.getByText(/Your free notes/)).toHaveCount(0);
  // Answers that came since the page was drawn are said with the PDF.
  await patchProject(p.id, { questionnaire_pending: "{}", questionnaire_pending_at: new Date().toISOString(), questionnaire_pending_service: "weddings" });
  const asked = page.waitForRequest((r) => new URL(r.url()).pathname === ROUTE);
  await make.click();
  expect((await asked).postDataJSON()).toEqual({ projectId: p.id, full: false, files: { on: [], off: [] } });
  await expect(ready).toBeVisible();
  await expect(part.getByText("New answers are waiting, so they aren't on it yet.")).toBeVisible();
  await expect(part.getByRole("link", { name: "Save it" })).toHaveAttribute("download", "2027-06-05 Shoot plan.pdf");

  await page.route(`**${ROUTE}`, (route) => route.fulfill({ status: 500, json: { error: "An internal detail" } }));
  await tick.check();
  await make.click();
  await expect(part.getByRole("alert")).toHaveText("Couldn't make the PDF. Try again.");
  // With no files on it, there's nothing to make it without.
  await expect(part.getByRole("button", { name: "Make it without maps and pictures" })).toHaveCount(0);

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

  // A plan made before the brief is written again lacks it, so it goes.
  const make = part.getByRole("button", { name: "Shoot plan (PDF)" });
  const ready = part.getByRole("link", { name: "Open the shoot plan" });
  await make.click();
  await expect(ready).toBeVisible();
  await fakes.script({ replies: [JSON.stringify({ ...brief, headline: "Ninety-one guests" })] });
  await part.getByRole("button", { name: "Write it again" }).click();
  await expect(part.getByRole("status").filter({ hasText: "Brief ready." })).toBeVisible();
  await expect(old).toHaveCount(0);
  await expect(ready).toHaveCount(0);
  await expect(make).toBeEnabled();

  // One saved while a plan is being made isn't on it, so that's made once more.
  let asks = 0;
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route(`**${ROUTE}`, async (route) => {
    asks++;
    const res = await route.fetch();
    if (asks === 1) await held;
    await route.fulfill({ response: res });
  });
  await make.click();
  await expect.poll(() => asks).toBe(1);
  await fakes.script({ replies: [JSON.stringify({ ...brief, headline: "Ninety-one guests" })] });
  await part.getByRole("button", { name: "Write it again" }).click();
  await expect(part.getByRole("status").filter({ hasText: "Brief ready." })).toBeVisible();
  answer();
  await expect(ready).toBeVisible();
  expect(asks).toBe(2);
  await page.unroute(`**${ROUTE}`);
  await expect(part.getByText(/newer message/)).toHaveCount(0);
  expect(await wordsOf(await ask(adminRequest, p.id))).toContain("Ninety-one guests");
});

// ── Maps and pictures ──

// A project with files in storage: a map and a timeline the couple sent, his
// contract, a general file, and photos with the questionnaire.
async function withFiles(request: APIRequestContext, fakes: Fakes, tag: string) {
  const p = await newProject(request, tag, { eventDate: "2027-06-05" });
  const store = async (prefix: string, name: string, made: FileName) => {
    const url = uniqueFile(prefix, name);
    await fakes.seedBlob({ url, body: (await FILES[made]()).toString("base64"), contentType: "application/octet-stream" });
    return { url, key: fileKey(url) };
  };
  const mine = projectUploadFolder(p.id);
  const files = {
    map: await store(mine, "map.pdf", "map.pdf"),
    broken: await store(mine, "broken.pdf", "damaged.pdf"),
    old: await store(mine, "old.pdf", "map.pdf"),
    handbook: await store(mine, "handbook.pdf", "handbook.pdf"),
    contract: await store(mine, "contract.pdf", "map.pdf"),
    photo: await store("questionnaires/weddings/", "photo.jpg", "sideways.heic"),
    private: await store("questionnaires/weddings/", "private.jpg", "photo.jpg"),
    held: await store("questionnaires/weddings/", "held.jpg", "photo.jpg"),
  };
  const entry = (type: string, label: string, file: { url: string }, day: string) => ({
    id: `${type}-${label}`.replaceAll(" ", "-"),
    type,
    label,
    url: file.url,
    uploadedBy: "client",
    uploadedAs: "client",
    uploadedAt: `2027-05-${day}T16:00:00Z`,
  });
  const upload = (file: { url: string }, name: string) => JSON.stringify([{ url: file.url, name, size: 1 }]);
  await patchProject(p.id, {
    client_name: "Avery Lane",
    documents: [
      entry("map", "Venue map", files.map, "20"),
      entry("timeline", "First times", files.old, "01"),
      entry("timeline", "Planner times", files.broken, "28"),
      entry("other", "Venue handbook.pdf", files.handbook, "20"),
      entry("contract", "Contract", files.contract, "02"),
    ],
    questionnaire_snapshot: JSON.stringify({
      vibe: "Warm",
      inspirationFiles: upload(files.photo, "photo.jpg"),
      // Under a question the form doesn't list.
      engagementFiles: upload(files.private, "private.jpg"),
    }),
    questionnaire_pending: JSON.stringify({ inspirationFiles: upload(files.held, "held.jpg") }),
    questionnaire_pending_at: new Date().toISOString(),
    questionnaire_pending_service: "weddings",
  });
  return { ...p, files };
}

// The files storage was asked for since `from` calls in.
const readFrom = async (fakes: Fakes, from: number) =>
  (await fakes.calls("blob")).slice(from).filter((c) => c.method === "GET").map((c) => c.path);

test("the maps and pictures on a plan are looked up on the project, and a key that isn't its to print is never opened", async ({ adminRequest, fakes }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await withFiles(adminRequest, fakes, "Plan with files");
  const other = await withFiles(adminRequest, fakes, "Another with files");
  const make = async (data: Record<string, unknown>) => {
    const from = (await fakes.calls("blob")).length;
    const res = await adminRequest.post(ROUTE, { data: { projectId: p.id, full: true, ...data } });
    expect(res.status(), res.status() === 200 ? "" : await res.text()).toBe(200);
    const read = await readFrom(fakes, from);
    const pdf = await res.body();
    const opened = Object.entries(p.files).filter(([, f]) => read.some((path) => path.endsWith(new URL(f.url).pathname))).map(([name]) => name);
    const foreign = Object.values(other.files).some((f) => read.some((path) => path.endsWith(new URL(f.url).pathname)));
    return { opened: opened.toSorted(), foreign, facts: factsOf(res), words: await planWords(pdf), pages: (await PDFDocument.load(pdf)).getPageCount() };
  };

  // As it starts: the map, the newest timeline, which is broken, and the photo.
  const his = await make({});
  expect(his.opened).toEqual(["broken", "map", "photo"]);
  expect(his.words).toContain("At the end Venue map");
  expect(his.words).toContain("Couldn't add this one: Planner times. It's in Files.");
  expect(his.words).toContain("From Avery, May 20. Page 1 of 1.");
  expect(his.words).toContain("Pictures to go by");
  expect(his.facts.gone).toBe(0);

  // His changes, and nothing else of it.
  const { map, handbook, old } = p.files;
  const changed = await make({ files: { on: [handbook.key, old.key], off: [map.key] } });
  expect(changed.opened).toEqual(["broken", "handbook", "old", "photo"]);
  expect(changed.words).toContain("Venue handbook.pdf, pages 1 to 4 of 30");
  const plain = await make({ plain: true });
  expect(plain.opened).toEqual([]);
  expect(plain.words).toContain("1 uploaded with the questionnaire");
  expect(plain.words).toContain("Made without maps and pictures.");
  expect(his.words).not.toContain("Made without");
  // With nothing ticked, there was nothing to leave off.
  const none = await make({ plain: true, files: { on: [], off: Object.values(p.files).map((f) => f.key) } });
  expect(none.words).not.toContain("Made without");
  expect(plain.pages).toBe(1);

  // Another project's, a contract's, a held answer's, one under a question the
  // form doesn't list, and one of nothing.
  const bad = [other.files.map.key, p.files.contract.key, p.files.held.key, p.files.private.key, "0123456789abcdef"];
  for (const full of [true, false]) {
    const refused = await make({ full, files: { on: bad, off: [] } });
    expect(refused.foreign).toBe(false);
    for (const name of ["contract", "held", "private"]) expect(refused.opened, name).not.toContain(name);
    expect(refused.facts.gone).toBe(bad.length);
  }
  // An address is no key, so it's never even looked for.
  for (const files of [{ on: [p.files.map.url], off: [] }, { on: ["../../etc/passwd"], off: [] }, { on: map.key, off: [] }]) {
    const res = await adminRequest.post(ROUTE, { data: { projectId: p.id, full: true, files } });
    expect(res.status()).toBe(400);
  }

  // One made to swell when it's opened is a line on the site as it's built too,
  // where the library is packed with the rest.
  await fakes.seedBlob({ url: old.url, body: (await FILES["swells-in-lists.pdf"]()).toString("base64"), contentType: "application/pdf" });
  const swells = await make({ files: { on: [old.key], off: [] } });
  expect(swells.words).toContain("Couldn't add this one: First times. It's in Files.");
  expect(swells.words).toContain("At the end Venue map");

  // The copy to hand over: nobody named, and the couple's pictures only when he
  // ticks them.
  const handed = await make({ full: false });
  expect(handed.opened).toEqual(["broken", "map"]);
  expect(handed.words).not.toMatch(/From Avery|May 20|Pictures to go by/);
  expect((await make({ full: false, files: { on: [p.files.photo.key], off: [] } })).opened).toEqual(["broken", "map", "photo"]);
});

test("the panel lists the files shut away, opens each by its name, and asks for the plan it shows", async ({ adminRequest, adminPage: page, fakes }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await withFiles(adminRequest, fakes, "Panel files");
  await page.goto(`/admin/projects/${p.id}`);
  const part = page.locator("section section").filter({ has: page.getByRole("heading", { name: "Before the shoot" }) });
  const summary = part.getByText("Maps and pictures", { exact: true });
  const line = (words: string) => expect(part.getByText(words, { exact: true })).toBeVisible();
  const box = (name: string) => part.getByRole("checkbox", { name, exact: true });
  await line("3 of 5. Not on it: First times, Venue handbook.pdf");
  await expect(box("Venue map")).toHaveCount(0);
  await summary.click();
  await expect(box("Venue map")).toBeChecked();
  await line("Map or floor plan, from Avery, May 20");
  await line("Inspiration photos, on the questionnaire");
  const opens = part.getByRole("link", { name: "Venue map" });
  await expect(opens).toHaveAttribute("href", `/files/${p.id}/${p.files.map.key}`);
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(", ")}`)).toEqual([]);

  // A tick takes a press well beside its small box, short of the name that
  // opens the file.
  const place = (await box("Venue map").boundingBox())!;
  const target = (await box("Venue map").locator("xpath=..").boundingBox())!;
  expect([target.width, target.height].map(Math.round)).toEqual([44, 44]);
  expect(target.x + target.width).toBeLessThanOrEqual((await opens.boundingBox())!.x);
  await page.mouse.click(place.x + place.width + 9, place.y - 8);
  await expect(box("Venue map")).not.toBeChecked();
  await page.mouse.click(place.x - 9, place.y + place.height + 8);
  await expect(box("Venue map")).toBeChecked();

  const { map, broken, old, photo, handbook } = Object.fromEntries(Object.entries(p.files).map(([name, f]) => [name, f.key]));
  const button = part.getByRole("button", { name: "Shoot plan (PDF)" });
  const ready = part.getByRole("link", { name: "Open the shoot plan" });
  const sent = async (press = () => button.click()) => {
    const asked = page.waitForRequest((r) => new URL(r.url()).pathname === ROUTE);
    await press();
    const { files } = (await asked).postDataJSON() as { files: Record<"on" | "off", string[]> };
    return { on: files.on.toSorted(), off: files.off.toSorted() };
  };
  const shown = (on: string[], off: string[]) => ({ on: on.toSorted(), off: off.toSorted() });
  // By keyboard, the link that opens it has the focus once it's there.
  await button.focus();
  expect(await sent(() => page.keyboard.press("Enter"))).toEqual(shown([map, broken, photo], [old, handbook]));
  await expect(ready).toBeFocused();
  // It can be made again at once, whatever came in between.
  const again = part.getByRole("button", { name: "Make it again" });
  const first = await ready.getAttribute("href");
  expect(await sent(() => again.click())).toEqual(shown([map, broken, photo], [old, handbook]));
  await expect(ready).not.toHaveAttribute("href", first!);
  await box("Venue handbook.pdf").check();
  await box("Venue map").uncheck();
  // What was ready is no longer what's asked for.
  await expect(part.getByRole("link", { name: "Open the shoot plan" })).toHaveCount(0);
  await line("3 of 5. Not on it: Venue map, First times");
  // The picks are the ones that were on when it was pressed: none can change
  // while it's being made.
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route(`**${ROUTE}`, async (route) => {
    await held;
    await route.continue();
  });
  expect(await sent()).toEqual(shown([broken, photo, handbook], [map, old]));
  for (const name of ["Venue handbook.pdf", "Venue map", "Include the call and my brief"]) await expect(box(name)).toBeDisabled();
  answer();
  await expect(part.getByRole("link", { name: "Open the shoot plan" })).toBeVisible();
  await page.unroute(`**${ROUTE}`);

  // The other copy has ticks of its own, their pictures unticked among them.
  await part.getByRole("checkbox", { name: "Include the call and my brief" }).uncheck();
  await line("2 of 5. Not on it: First times, 1 picture, Venue handbook.pdf");
  expect(await sent()).toEqual(shown([map, broken], [old, photo, handbook]));
  await expect(part.getByRole("link", { name: "Open the shoot plan" })).toBeVisible();

  // When it can't be made, it can be without them.
  await part.getByRole("checkbox", { name: "Include the call and my brief" }).check();
  await page.route(`**${ROUTE}`, (route) =>
    route.request().postDataJSON().plain ? route.continue() : route.fulfill({ status: 504, contentType: "text/html", body: "<h1>FUNCTION_INVOCATION_TIMEOUT</h1>" }),
  );
  await part.getByRole("button", { name: "Shoot plan (PDF)" }).click();
  await expect(part.getByRole("alert")).toHaveText("Couldn't make the PDF. Try again.");
  await part.getByRole("button", { name: "Make it without maps and pictures" }).focus();
  await page.keyboard.press("Enter");
  await expect(ready).toBeFocused();
  await expect(part.getByRole("alert")).toHaveCount(0);
  // Which it says, for as long as that's the one that's ready.
  await line("Made without maps and pictures.");
  await expect(part.getByText(/Not on it:/)).toHaveCount(0);
  await page.unroute(`**${ROUTE}`);
  await again.click();
  await line("3 of 5. Not on it: Venue map, First times");

  // A file taken off the project since the page came is said to be.
  await patchProject(p.id, { documents: [] });
  await again.click();
  await line("2 files you ticked are no longer on the project.");

  // A project with none says where to add one.
  const bare = await newProject(adminRequest, "No files");
  await page.goto(`/admin/projects/${bare.id}`);
  await line("No maps or pictures on this project yet. Add one in Files.");
});
