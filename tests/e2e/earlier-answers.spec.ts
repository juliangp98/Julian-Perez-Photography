import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect, hasTestStore, type Fakes } from "./support/fixtures";
import { formKeyFor } from "./support/auth-secret";
import { uniqueFile } from "./support/blob";
import { dateBox } from "./support/calendar";
import { completeQuestionnaire } from "./support/questionnaire";
import { newProject, patchProject, readProject, stampedAddress, type NewProjectOptions } from "./support/test-store";
import { PHONE } from "./support/phone";
import { expectThankYouInView } from "./support/thank-you";
import { shiftDay, studioToday } from "../../src/lib/field-format";
import { PLAN_PDF_ROUTE } from "../../src/lib/plan-pdfs";
import { getQuestionnaire, parseFiles } from "../../src/lib/questionnaires";
import { fileHref } from "../../src/lib/uploads";

// A questionnaire opened again once its project has answers. To the project's
// client or partner, signed in, it shows them, and a send changes or clears
// what they changed. From the emailed link it shows none, not in the page's
// source or the browser's storage either, and a send adds to them. What the
// browser keeps in between, and which plan PDF the project shows. The rules
// alone, without a browser: saved-answers.spec.ts and
// questionnaire-merge.spec.ts.

test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

type Answers = Record<string, string | string[]>;

const JUNE_3 = "2026-06-03T15:00:00.000Z";
const SOFT = "Soft / outdoor / golden hour";
const URBAN = "Urban / street";
const MOODY = "Editorial / moody";
const BRANDING = "Personal branding / website";
const PRINT = "Print / wall art";
// Words only the earlier answers hold.
const IDEAS = "The Millpond footbridge, just before dusk";
const PURPOSE = "A surprise for Grandmother Odalys";
const LAST = "Please mind the marigolds";
const PRIVATE = ["Millpond", "Odalys", "marigolds", "mood-one", "mood-two"];

// A portraiture project whose client sent these answers on June 3.
async function sentBefore(
  adminRequest: APIRequestContext,
  tag: string,
  { answers = {}, at = JUNE_3, ...project }: NewProjectOptions & { answers?: Answers; at?: string | null } = {},
) {
  const p = await newProject(adminRequest, `Earlier ${tag}`, {
    serviceType: "portraiture",
    eventDate: "2027-06-20",
    ...project,
  });
  const photos = ["mood-one.jpg", "mood-two.jpg"].map((name) => ({
    url: uniqueFile("questionnaires/portraiture/", name),
    name,
    size: 1,
  }));
  const stored: Answers = {
    fullName: p.name,
    email: p.email,
    phone: "(703) 555-0177",
    bookingStatus: "I'm already booked, let's plan",
    package: "Signature",
    eventDate: "2027-06-20",
    purpose: [BRANDING, "Other"],
    purposeOther: PURPOSE,
    vibe: SOFT,
    wardrobeHelp: "No",
    locationPreference: "Outdoors",
    locationIdeas: IDEAS,
    inspirationFiles: JSON.stringify(photos),
    anythingElse: LAST,
    ...answers,
  };
  await patchProject(p.id, { questionnaire_snapshot: JSON.stringify(stored), questionnaire_at: at });
  return {
    ...p,
    stored,
    photos,
    // The address signed in, and the emailed link's with its key.
    open: `/questionnaire/portraiture?project=${p.id}`,
    link: `/questionnaire/portraiture?project=${p.id}&key=${formKeyFor(p.id)}`,
    draft: `questionnaire-draft-portraiture:${p.id}`,
    saved: `questionnaire-saved-portraiture:${p.id}`,
    changes: `questionnaire-changes-portraiture:${p.id}`,
  };
}

const answersOf = async (id: string) =>
  JSON.parse(String((await readProject(id, "questionnaire_snapshot")).questionnaire_snapshot)) as Answers;

const next = (page: Page) => page.getByRole("button", { name: /Next →/ });
const ideas = (page: Page) => page.getByRole("textbox", { name: "Specific locations you have in mind" });
const other = (page: Page) => page.getByRole("textbox", { name: "If 'other', what are they for?" });
const last = (page: Page) => page.getByRole("textbox", { name: "Anything else?" });
const radio = (page: Page, name: string) => page.getByRole("radio", { name, exact: true });
const VIBE = "What kind of vibe are you hoping for?";
const vibe = (page: Page) => page.getByRole("radiogroup", { name: VIBE });
const picked = (page: Page) => vibe(page).getByRole("radio", { checked: true });
const box = (page: Page, name: string) =>
  page.getByRole("group", { name: "What are these photos for?" }).getByRole("checkbox", { name, exact: true });

// Opens a form and waits for it to read what the browser kept.
async function open(page: Page, address: string) {
  const res = await page.goto(address);
  await expect(page.getByText("Your answers autosave in this browser.")).toBeVisible();
  return (await res?.text()) ?? "";
}

// Goes on, section by section and filling nothing in, to the one with this
// question.
async function goTo(page: Page, question: ReturnType<Page["getByRole"]>) {
  for (let i = 0; i < 20 && !(await question.isVisible()); i++) await next(page).click();
  await expect(question).toBeVisible();
}

// Goes on to the end the same way, sends, and answers what was posted and how
// the route answered.
async function send(page: Page) {
  const submit = page.getByRole("button", { name: "Submit questionnaire" });
  await goTo(page, submit);
  const answered = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/questionnaire" && r.request().method() === "POST",
  );
  await submit.click();
  const res = await answered;
  const posted = res.request().postDataJSON() as {
    answers: Answers;
    changed?: string[];
    opened?: { ids: string[]; seen: string };
  };
  return { status: res.status(), posted };
}

const kept = (page: Page, key: string) => page.evaluate((k) => window.localStorage.getItem(k), key);
const keysOf = (page: Page, id: string) =>
  page.evaluate((project) => Object.keys(window.localStorage).filter((k) => k.includes(project)), id);
const everythingKept = (page: Page) =>
  page.evaluate(() => JSON.stringify([{ ...window.localStorage }, { ...window.sessionStorage }]));

// Nothing the browser keeps says an earlier answer, a choice's own words
// included.
async function expectNothingEarlierKept(page: Page) {
  const all = await everythingKept(page);
  for (const words of [...PRIVATE, SOFT, BRANDING, "Outdoors"]) expect(all, words).not.toContain(words);
}

// Puts entries in the site's storage before a form opens: from robots.txt,
// the lightest page of its origin.
async function seed(page: Page, entries: Record<string, unknown>) {
  await page.goto("/robots.txt");
  await page.evaluate((all) => {
    for (const [key, value] of Object.entries(all)) window.localStorage.setItem(key, JSON.stringify(value));
  }, entries);
}

test.describe("signed in", () => {
  test("the client opens it from the portal, sees what they sent, and a send changes only what they changed", async ({
    adminRequest,
    portalPage,
  }) => {
    test.slow();
    const p = await sentBefore(adminRequest, "signed in", { answers: { eventDate: "2027-06-14" } });
    const page = await portalPage(p.email);
    await page.goto(`/portal/projects/${p.id}`);
    // Their answers are folded on the project's page, with the link under them.
    await page.locator("summary").filter({ hasText: "Planning questionnaire" }).click();
    await page.getByRole("link", { name: "Change your answers →" }).click();
    await expect(page.getByText("Here's what you sent on June 3. Change anything that's different.", { exact: true })).toBeVisible();

    // The project's own word on a detail, with theirs under it.
    const date = dateBox(page, "Date of your event / session");
    await goTo(page, date);
    await expect(page.getByText("Here's what you sent", { exact: false })).toHaveCount(0);
    await expect(date).toHaveValue("06/20/2027");
    await expect(date).toHaveAccessibleDescription(/^You wrote June 14, 2027\./);

    await goTo(page, box(page, BRANDING));
    await expect(box(page, BRANDING)).toBeChecked();
    await expect(other(page)).toHaveValue(PURPOSE);
    await goTo(page, radio(page, SOFT));
    await expect(radio(page, SOFT)).toBeChecked();
    await goTo(page, ideas(page));
    await expect(ideas(page)).toHaveValue(IDEAS);
    await ideas(page).fill("The old library steps");
    await goTo(page, last(page));
    await expect(last(page)).toHaveValue(LAST);
    // Files sent before show by name, with no link to where they're stored.
    for (const { name } of p.photos) await expect(page.getByRole("listitem").filter({ hasText: name })).toBeVisible();
    await expect(page.locator('a[href*="blob.vercel-storage.com"]')).toHaveCount(0);
    await expect.poll(() => kept(page, p.changes)).toContain("library");
    await expectNothingEarlierKept(page);

    const { status, posted } = await send(page);
    expect(status).toBe(200);
    expect(posted.changed).toEqual(["locationIdeas"]);
    expect(posted.opened?.ids).toEqual(expect.arrayContaining(["vibe", "locationIdeas", "inspirationFiles"]));
    expect(posted.opened?.seen).toBeTruthy();
    await expect(page.getByRole("heading", { name: "Thank you." })).toBeVisible();
    expect(await answersOf(p.id)).toMatchObject({ ...p.stored, locationIdeas: "The old library steps" });
    // Sent, nothing of it stays in the browser.
    expect(await keysOf(page, p.id)).toEqual([]);
  });

  test("with no day kept for the answers, the line says before", async ({ adminRequest, portalPage }) => {
    const p = await sentBefore(adminRequest, "no day", { at: null });
    const page = await portalPage(p.email);
    await open(page, p.open);
    await expect(page.getByText("Here's what you sent before. Change anything that's different.", { exact: true })).toBeVisible();
  });

  test("an answer can be cleared, a follow-up hidden and a file removed, and each leaves the project", async ({
    adminRequest,
    portalPage,
  }) => {
    test.slow();
    const p = await sentBefore(adminRequest, "cleared");
    const page = await portalPage(p.email);
    await open(page, p.open);
    // Hidden and shown again before it's sent, a follow-up still has its
    // answer.
    await goTo(page, box(page, "Other"));
    await box(page, "Other").uncheck();
    await expect(other(page)).toHaveCount(0);
    await box(page, "Other").check();
    await expect(other(page)).toHaveValue(PURPOSE);
    await box(page, "Other").uncheck();
    await goTo(page, ideas(page));
    await ideas(page).fill("");
    await goTo(page, last(page));
    const one = page.getByRole("listitem").filter({ hasText: "mood-one.jpg" });
    await one.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(one).toHaveCount(0);
    await expect.poll(() => kept(page, p.changes)).toContain("inspirationFiles");
    await expectNothingEarlierKept(page);

    // A reload brings each of them back as it was left.
    await open(page, p.open);
    await goTo(page, box(page, "Other"));
    await expect(box(page, "Other")).not.toBeChecked();
    await expect(box(page, BRANDING)).toBeChecked();
    await goTo(page, ideas(page));
    await expect(ideas(page)).toHaveValue("");
    await goTo(page, last(page));
    await expect(page.getByRole("listitem").filter({ hasText: "mood-two.jpg" })).toBeVisible();
    await expect(one).toHaveCount(0);

    const { status, posted } = await send(page);
    expect(status).toBe(200);
    expect(posted.changed?.toSorted()).toEqual(["inspirationFiles", "locationIdeas", "purpose"]);
    await expect(page.getByRole("heading", { name: "Thank you." })).toBeVisible();
    const now = await answersOf(p.id);
    expect(now).toMatchObject({ vibe: SOFT, purpose: [BRANDING], anythingElse: LAST });
    expect(now).not.toHaveProperty("locationIdeas");
    expect(now).not.toHaveProperty("purposeOther");
    expect(parseFiles(now.inspirationFiles).map((f) => f.name)).toEqual(["mood-two.jpg"]);
  });

  test("the partner sees the same answers", async ({ adminRequest, portalPage }) => {
    const partner = stampedAddress("earlier partner");
    const p = await sentBefore(adminRequest, "partner", { partner: { email: partner, name: "Sam Lane" } });
    const page = await portalPage(partner);
    await open(page, p.open);
    await expect(page.getByText("Here's what you sent on June 3.", { exact: false })).toBeVisible();
    await goTo(page, ideas(page));
    await expect(ideas(page)).toHaveValue(IDEAS);
  });

  test("a surprise's partner sees none, and without the link's key not that there are any", async ({
    adminRequest,
    portalPage,
  }) => {
    const partner = stampedAddress("earlier surprised");
    const p = await newProject(adminRequest, "Earlier surprise", {
      serviceType: "engagements-couples",
      eventDate: shiftDay(studioToday(), { days: 60 }),
      partner: { email: partner, name: "Sam Lane" },
    });
    // The partner signs in through a project of their own.
    await newProject(adminRequest, "Earlier surprised own", { serviceType: "family-portraits", email: partner });
    const notes = getQuestionnaire("engagements-couples")!
      .sections.flatMap((s) => s.fields)
      .find((f) => f.type === "textarea" && !f.showIf)!.id;
    const { answers } = completeQuestionnaire("engagements-couples", p.id, { fullName: p.name, email: p.email, [notes]: IDEAS });
    await patchProject(p.id, {
      package: "Surprise Proposal",
      questionnaire_snapshot: JSON.stringify(answers),
      questionnaire_at: JUNE_3,
    });
    const page = await portalPage(partner);
    const address = `/questionnaire/engagements-couples?project=${p.id}`;
    expect(await open(page, address)).not.toContain("Millpond");
    await expect(page.getByText(/what you sent|already sent your answers/i)).toHaveCount(0);
    await expect(page.getByLabel("Your full name")).toHaveValue("");
    // With the key, not whether there are any.
    expect(await open(page, `${address}&key=${formKeyFor(p.id)}`)).not.toContain("Millpond");
    const line = page.getByText("Already sent your answers?", { exact: false });
    await expect(line).toHaveText("Already sent your answers? Sign in to see them.");
    await expect(page.getByText("You've already sent your answers.", { exact: false })).toHaveCount(0);
    await expect(page.getByText("Here's what you sent", { exact: false })).toHaveCount(0);
    expect(await everythingKept(page)).not.toContain("Millpond");
  });

  test("a choice the form no longer offers is asked again, here and on the emailed link", async ({ adminRequest, portalPage }) => {
    const p = await sentBefore(adminRequest, "reworded", { answers: { vibe: "E2E a vibe no longer offered" } });
    const page = await portalPage(p.email);
    for (const address of [p.open, p.link]) {
      if (address === p.link) await page.context().clearCookies();
      await open(page, address);
      await goTo(page, vibe(page));
      await expect(picked(page)).toHaveCount(0);
      await expect(vibe(page)).toHaveAttribute("aria-required", "true");
      await expect(vibe(page)).not.toHaveAccessibleDescription(/Already answered/);
      await next(page).click();
      await expect(page.getByRole("alert").filter({ hasText: `Please answer: ${VIBE}` })).toBeVisible();
    }
  });

  test("a single choice can be taken back, and the focus stays with its choices, on the emailed link and here", async ({
    adminRequest,
    page,
    portalPage,
  }) => {
    test.slow();
    const p = await sentBefore(adminRequest, "taken back");
    const clear = page.getByRole("button", { name: `Clear: ${VIBE}`, exact: true });
    // On the link a pick replaces their answer, and taking it back keeps it,
    // so the line that says so stays under the question throughout.
    await open(page, p.link);
    await goTo(page, vibe(page));
    await expect(clear).toHaveCount(0);
    await radio(page, URBAN).check();
    await expect(vibe(page)).toHaveAccessibleDescription("Already answered. Leave it blank to keep it.");
    await clear.focus();
    await page.keyboard.press("Enter");
    await expect(picked(page)).toHaveCount(0);
    await expect(clear).toHaveCount(0);
    await expect(vibe(page).getByRole("radio").first()).toBeFocused();
    await expect(vibe(page)).toHaveAccessibleDescription("Already answered. Leave it blank to keep it.");
    const { status, posted } = await send(page);
    expect(status).toBe(200);
    expect(posted.answers).not.toHaveProperty("vibe");
    expect(posted.changed).toEqual([]);
    await expect(page.getByRole("heading", { name: "Thank you." })).toBeVisible();
    expect(await answersOf(p.id)).toMatchObject({ vibe: SOFT });

    // Signed in, it takes their own answer away, and one that's needed is
    // asked again.
    await portalPage(p.email);
    await open(page, p.open);
    await goTo(page, vibe(page));
    await expect(radio(page, SOFT)).toBeChecked();
    await clear.click();
    await expect(picked(page)).toHaveCount(0);
    await expect(vibe(page).getByRole("radio").first()).toBeFocused();
    await next(page).click();
    await expect(page.getByRole("alert").filter({ hasText: `Please answer: ${VIBE}` })).toBeVisible();
  });

  test("an answer put back after a send that may have arrived still goes as changed, and after a refused one it doesn't", async ({
    adminRequest,
    portalPage,
  }) => {
    const p = await sentBefore(adminRequest, "put back");
    const page = await portalPage(p.email);
    const posts: { answers: Answers; changed: string[]; opened: { ids: string[] } }[] = [];
    let status = 0;
    await page.route("**/api/questionnaire", (route) => {
      posts.push(route.request().postDataJSON() as (typeof posts)[number]);
      return status === 200
        ? route.fulfill({ json: { ok: true, attachedToProject: true } })
        : route.fulfill({ status, json: { error: "E2E not this time." } });
    });
    await open(page, p.open);
    const submit = page.getByRole("button", { name: "Submit questionnaire" });
    await goTo(page, submit);
    const sends = async (words: string, answered: number) => {
      await last(page).fill(words);
      status = answered;
      const sent = posts.length;
      await submit.click();
      await expect.poll(() => posts.length).toBe(sent + 1);
      const done =
        answered === 200
          ? page.getByRole("heading", { name: "Thank you." })
          : page.getByRole("alert").filter({ hasText: "E2E not this time." });
      await expect(done).toBeVisible();
      return posts[sent];
    };
    expect((await sends("E2E other words", 409)).changed).toEqual(["anythingElse"]);
    expect((await sends(LAST, 500)).changed).toEqual([]);
    expect((await sends("E2E other words", 500)).changed).toEqual(["anythingElse"]);
    const back = await sends(LAST, 200);
    expect(back.changed).toEqual(["anythingElse"]);
    expect(back.answers.anythingElse).toBe(LAST);
    expect(back.opened.ids).toContain("anythingElse");
  });

  test("a send after the sign-in ended says so and keeps every change, and signed in again they're back", async ({
    adminRequest,
    portalPage,
  }) => {
    test.slow();
    const p = await sentBefore(adminRequest, "signed out");
    const page = await portalPage(p.email);
    await open(page, p.open);
    await goTo(page, ideas(page));
    await ideas(page).fill("The old library steps");
    await goTo(page, last(page));
    await last(page).fill("");
    await expect.poll(() => kept(page, p.changes)).toContain("anythingElse");
    await page.context().clearCookies();
    expect((await send(page)).status).toBe(409);
    await expect(
      page.getByRole("alert").filter({
        hasText: "You've been signed out, so nothing was sent. Sign in again and reload this page. What you typed is kept.",
      }),
    ).toBeVisible();
    await expect(last(page)).toHaveValue("");
    expect(await answersOf(p.id)).toEqual(p.stored);
    await expectNothingEarlierKept(page);

    // Reloaded before signing in, the form is empty and leaves them alone.
    await open(page, p.open);
    await expect(page.getByLabel("Email address")).toHaveValue("");
    expect(await kept(page, p.changes)).toContain("library");

    await portalPage(p.email);
    await open(page, p.open);
    await goTo(page, ideas(page));
    await expect(ideas(page)).toHaveValue("The old library steps");
    await goTo(page, last(page));
    await expect(last(page)).toHaveValue("");
    const { status, posted } = await send(page);
    expect(status).toBe(200);
    expect(posted.changed?.toSorted()).toEqual(["anythingElse", "locationIdeas"]);
    await expect(page.getByRole("heading", { name: "Thank you." })).toBeVisible();
    const now = await answersOf(p.id);
    expect(now).toMatchObject({ vibe: SOFT, locationIdeas: "The old library steps" });
    expect(now).not.toHaveProperty("anythingElse");
  });

  test("a send refused because the answers changed keeps what was typed, and a reload shows the newest with it on top", async ({
    adminRequest,
    portalPage,
  }) => {
    test.slow();
    const p = await sentBefore(adminRequest, "refused");
    const page = await portalPage(p.email);
    await open(page, p.open);
    await goTo(page, radio(page, URBAN));
    await radio(page, URBAN).check();
    await goTo(page, ideas(page));
    await ideas(page).fill("The old library steps");
    await expect.poll(() => kept(page, p.changes)).toContain("library");

    // Someone else's answers arrive meanwhile, one of them to a question
    // changed here.
    await patchProject(p.id, {
      questionnaire_snapshot: JSON.stringify({ ...p.stored, vibe: MOODY, anythingElse: "E2E sent meanwhile" }),
      questionnaire_at: new Date().toISOString(),
    });
    expect((await send(page)).status).toBe(409);
    await expect(
      page.getByRole("alert").filter({
        hasText:
          "These answers changed while you had this open. Reload to see the latest. What you typed is kept, except where the same answer changed; the newer one shows there.",
      }),
    ).toBeVisible();
    await expectNothingEarlierKept(page);

    await open(page, p.open);
    await goTo(page, radio(page, MOODY));
    await expect(radio(page, MOODY)).toBeChecked();
    await goTo(page, ideas(page));
    await expect(ideas(page)).toHaveValue("The old library steps");
    await goTo(page, last(page));
    await expect(last(page)).toHaveValue("E2E sent meanwhile");
    const { status, posted } = await send(page);
    expect(status).toBe(200);
    expect(posted.changed).toEqual(["locationIdeas"]);
    await expect(page.getByRole("heading", { name: "Thank you." })).toBeVisible();
    expect(await answersOf(p.id)).toMatchObject({
      vibe: MOODY,
      locationIdeas: "The old library steps",
      anythingElse: "E2E sent meanwhile",
    });
  });

  test("the same answers sent again after no reply say the same changes, under the same send, through a reload too", async ({
    adminRequest,
    portalPage,
  }) => {
    const p = await sentBefore(adminRequest, "sent again");
    const page = await portalPage(p.email);
    const posts: { sendId: string; changed: string[] }[] = [];
    let up = false;
    await page.route("**/api/questionnaire", (route) => {
      posts.push(route.request().postDataJSON() as (typeof posts)[number]);
      return up ? route.fulfill({ json: { ok: true, attachedToProject: true } }) : route.abort();
    });
    await open(page, p.open);
    await goTo(page, ideas(page));
    await ideas(page).fill("The old library steps");
    const submit = page.getByRole("button", { name: "Submit questionnaire" });
    await goTo(page, submit);
    await submit.click();
    await expect.poll(() => posts.length).toBe(1);
    await expectNothingEarlierKept(page);

    // It had arrived after all: the form opens on what it sent, with nothing
    // changed.
    await patchProject(p.id, {
      questionnaire_snapshot: JSON.stringify({ ...p.stored, locationIdeas: "The old library steps" }),
      questionnaire_at: new Date().toISOString(),
    });
    await open(page, p.open);
    up = true;
    await goTo(page, submit);
    await submit.click();
    await expect(page.getByRole("heading", { name: "Thank you." })).toBeVisible();
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatchObject({ sendId: posts[0].sendId, changed: ["locationIdeas"] });
  });
});

test.describe("from the emailed link", () => {
  test("none of the earlier answers are in the page or the browser, and a send adds to them", async ({ adminRequest, page }) => {
    test.slow();
    const p = await sentBefore(adminRequest, "link");
    const source = await open(page, p.link);
    for (const words of PRIVATE) expect(source, words).not.toContain(words);
    const line = page.getByText("You've already sent your answers.", { exact: false });
    await expect(line).toHaveText(
      "You've already sent your answers. Sign in to see them, or fill in only what's changed. Everything else stays as you sent it.",
    );
    await expect(line.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", `/portal/projects/${p.id}`);

    // Required and answered: left blank, it stops nothing, and says so.
    const status = page.getByRole("radiogroup", { name: "Are you already booked, or still exploring?" });
    await goTo(page, status);
    await expect(status.getByRole("radio", { checked: true })).toHaveCount(0);
    await expect(status).toHaveAccessibleDescription("Already answered. Leave it blank to keep it.");
    await expect(status).not.toHaveAttribute("aria-required");
    await expect(page.getByText("Are you already booked, or still exploring? *")).toHaveCount(0);

    const purpose = page.getByRole("group", { name: "What are these photos for?" });
    await goTo(page, purpose);
    await expect(purpose.getByRole("checkbox", { checked: true })).toHaveCount(0);
    // The follow-up their answer opens is there, blank.
    await expect(other(page)).toHaveValue("");
    await box(page, PRINT).check();
    await expect(purpose).toHaveAccessibleDescription("Added to what you already sent.");
    await goTo(page, radio(page, URBAN));
    await radio(page, URBAN).check();
    await goTo(page, ideas(page));
    await expect(ideas(page)).toHaveValue("");
    await goTo(page, last(page));
    await expect(page.getByText(/mood-(one|two)/)).toHaveCount(0);
    await expect.poll(() => kept(page, p.draft)).toContain(PRINT);
    await expectNothingEarlierKept(page);

    const { status: code, posted } = await send(page);
    expect(code).toBe(200);
    expect(posted.changed?.toSorted()).toEqual(["purpose", "vibe"]);
    expect(posted.opened).toBeUndefined();
    await expect(page.getByRole("heading", { name: "Thank you." })).toBeVisible();
    for (const words of PRIVATE) await expect(page.getByText(words, { exact: false })).toHaveCount(0);
    expect(await answersOf(p.id)).toMatchObject({ ...p.stored, vibe: URBAN, purpose: [BRANDING, "Other", PRINT] });
    expect(await keysOf(page, p.id)).toEqual([]);
  });

  test("a draft from before the answers, or with no time, isn't used and goes; one changed since is", async ({ adminRequest, page }) => {
    const p = await sentBefore(adminRequest, "stale");
    const old = { fullName: p.name, email: p.email, instagram: "@e2e-old" };
    const handle = page.getByLabel(/Instagram handle/);
    for (const at of ["2026-06-03T14:00:00.000Z", undefined]) {
      await seed(page, { [p.draft]: old, ...(at ? { [p.saved]: at } : {}) });
      await open(page, p.link);
      await expect(handle).toHaveValue("");
      await expect.poll(() => kept(page, p.draft)).toContain(p.email);
      expect(await everythingKept(page)).not.toContain("@e2e-old");
      await page.evaluate(() => window.localStorage.clear());
    }
    await seed(page, { [p.draft]: old, [p.saved]: "2026-06-03T16:00:00.000Z" });
    await open(page, p.link);
    await expect(handle).toHaveValue("@e2e-old");
  });

  test("a draft started there joins the earlier answers once its visitor signs in, and signed out again nothing of theirs is left", async ({
    adminRequest,
    page,
    portalPage,
  }) => {
    test.slow();
    const p = await sentBefore(adminRequest, "carried");
    await open(page, p.link);
    await goTo(page, box(page, PRINT));
    await box(page, PRINT).check();
    await goTo(page, ideas(page));
    await ideas(page).fill("The old library steps");
    await expect.poll(() => kept(page, p.draft)).toContain("library");

    await portalPage(p.email);
    await open(page, p.open);
    await expect.poll(() => kept(page, p.changes)).toContain("library");
    expect(await kept(page, p.draft)).toBeNull();
    await goTo(page, box(page, PRINT));
    for (const ticked of [BRANDING, "Other", PRINT]) await expect(box(page, ticked)).toBeChecked();
    await goTo(page, ideas(page));
    await expect(ideas(page)).toHaveValue("The old library steps");
    await goTo(page, last(page));
    await expect(last(page)).toHaveValue(LAST);
    await expectNothingEarlierKept(page);

    // Signed out, the emailed link shows nothing from the signed-in form.
    await page.context().clearCookies();
    const source = await open(page, p.link);
    for (const words of [...PRIVATE, "library"]) expect(source, words).not.toContain(words);
    await goTo(page, box(page, PRINT));
    await expect(box(page, PRINT)).not.toBeChecked();
    await goTo(page, ideas(page));
    await expect(ideas(page)).toHaveValue("");
    await expect.poll(() => kept(page, p.draft)).toContain(p.email);
    await expectNothingEarlierKept(page);
    expect(await kept(page, p.draft)).not.toContain("library");
  });

  test("an email the project doesn't have, with answers left out, is refused in its own words and keeps what was typed", async ({
    adminRequest,
    page,
  }) => {
    test.slow();
    const p = await sentBefore(adminRequest, "other email");
    const typed = stampedAddress("earlier other");
    const email = page.getByLabel("Email address");
    await open(page, p.link);
    await email.fill(typed);
    await goTo(page, ideas(page));
    await ideas(page).fill("The old library steps");
    expect((await send(page)).status).toBe(400);
    await expect(
      page.getByRole("alert").filter({
        hasText: "That email isn't the one on this project. Use the email you had there, or answer every question.",
      }),
    ).toBeVisible();
    expect(await answersOf(p.id)).toEqual(p.stored);

    await open(page, p.link);
    await expect(email).toHaveValue(typed);
    await email.fill(p.email);
    await goTo(page, ideas(page));
    await expect(ideas(page)).toHaveValue("The old library steps");
    expect((await send(page)).status).toBe(200);
    await expect(page.getByRole("heading", { name: "Thank you." })).toBeVisible();
    expect(await answersOf(p.id)).toMatchObject({ ...p.stored, locationIdeas: "The old library steps" });
  });

  test("when the link's project can't be read, what the draft was prefilled with doesn't go as changed", async ({ page }) => {
    // The key is good for its id whether or not a project has it, so an id no
    // project has opens as one that couldn't be read.
    const id = randomUUID();
    const gave = {
      fullName: "E2E Unread",
      email: stampedAddress("earlier unread"),
      phone: "(703) 555-0177",
      package: "Signature",
      eventDate: "2027-06-20",
    };
    const own = {
      bookingStatus: "I'm already booked, let's plan",
      vibe: SOFT,
      wardrobeHelp: "No",
      locationPreference: "Outdoors",
    };
    await page.route("**/api/questionnaire", (route) => route.fulfill({ json: { ok: true, attachedToProject: true } }));
    await seed(page, {
      [`questionnaire-draft-portraiture:${id}`]: { ...gave, ...own },
      [`questionnaire-prefilled-portraiture:${id}`]: gave,
    });
    await open(page, `/questionnaire/portraiture?project=${id}&key=${formKeyFor(id)}`);
    await expect(page.getByLabel("Email address")).toHaveValue(gave.email);
    const { posted } = await send(page);
    expect(posted.answers).toEqual({ ...gave, ...own });
    expect(posted.changed).toEqual(Object.keys(own));
  });

  test("without the key, and signed out, nothing says there are answers", async ({ adminRequest, page }) => {
    const p = await sentBefore(adminRequest, "no key");
    const source = await open(page, p.open);
    for (const words of PRIVATE) expect(source, words).not.toContain(words);
    await expect(page.getByText(/what you sent|already sent your answers/)).toHaveCount(0);
    await expect(page.getByLabel("Email address")).toHaveValue("");
  });
});

test.describe("the plan", () => {
  // A wedding with every required question answered.
  async function wedding(adminRequest: APIRequestContext, tag: string) {
    const p = await newProject(adminRequest, `Earlier ${tag}`, { eventDate: "2027-06-12" });
    const { answers } = completeQuestionnaire("weddings", p.id, {
      fullName: p.name,
      email: p.email,
      package: "Premium",
      eventDate: "2027-06-12",
      sunsetPortraits: "Yes, please",
    });
    await patchProject(p.id, { questionnaire_snapshot: JSON.stringify(answers), questionnaire_at: JUNE_3 });
    const open = `/questionnaire/weddings?project=${p.id}`;
    return { ...p, open, link: `${open}&key=${formKeyFor(p.id)}` };
  }
  const style = getQuestionnaire("weddings")!.sections.flatMap((s) => s.fields).find((f) => f.id === "stylePreference")!;
  const another = (page: Page) =>
    page.getByRole(style.type === "checkbox" ? "checkbox" : "radio", { name: style.options![1], exact: true });
  const preview = (page: Page) => page.getByRole("button", { name: "Preview my plan (PDF)" });
  const download = (page: Page) => page.getByRole("button", { name: "Download Wedding Day Plan (PDF)" });

  test("from the emailed link there's no preview or download, and the updated plan is in the email", async ({ adminRequest, page }) => {
    test.slow();
    const p = await wedding(adminRequest, "plan link");
    await open(page, p.link);
    await goTo(page, another(page));
    await another(page).check();
    await goTo(page, page.getByRole("button", { name: "Submit questionnaire" }));
    await expect(preview(page)).toHaveCount(0);
    expect((await send(page)).status).toBe(200);
    await expect(page.getByText("Your updated plan is in your email.", { exact: true })).toBeVisible();
    await expect(download(page)).toHaveCount(0);
  });

  test("signed in, both are there, and no sunset time fills in by itself", async ({ adminRequest, portalPage }) => {
    test.slow();
    const p = await wedding(adminRequest, "plan signed in");
    const page = await portalPage(p.email);
    let asked = 0;
    await page.route("**/api/sun", (route) => {
      asked += 1;
      return route.fulfill({ json: { sessionTime: "19:50" } });
    });
    await open(page, p.open);
    await goTo(page, another(page));
    await another(page).check();
    await goTo(page, page.getByRole("button", { name: "Submit questionnaire" }));
    await expect(preview(page)).toBeVisible();
    const { status, posted } = await send(page);
    expect(status).toBe(200);
    expect(asked).toBe(0);
    expect(posted.answers).not.toHaveProperty("sunsetTime");
    await expect(download(page)).toBeVisible();
    await expect(page.getByText("Your updated plan is in your email.")).toHaveCount(0);
  });

  test("signed in, the preview and the download leave out a file from another form, and the answers keep it", async ({
    adminRequest,
    portalPage,
  }) => {
    test.slow();
    const p = await wedding(adminRequest, "plan files");
    const [theirs, own] = ["portraiture", "weddings"].map((form) => ({
      url: uniqueFile(`questionnaires/${form}/`, `${form}.jpg`),
      name: `${form}.jpg`,
      size: 1,
    }));
    await patchProject(p.id, {
      questionnaire_snapshot: JSON.stringify({
        ...(await answersOf(p.id)),
        inspirationFiles: JSON.stringify([theirs, own]),
      }),
    });
    const page = await portalPage(p.email);
    const drawn: { answers: Answers }[] = [];
    await page.route(`**${PLAN_PDF_ROUTE}`, (route) => {
      drawn.push(route.request().postDataJSON() as (typeof drawn)[number]);
      return route.fulfill({ status: 200, contentType: "application/pdf", body: "%PDF-1.4" });
    });
    await page.route("**/api/questionnaire", (route) => route.fulfill({ json: { ok: true, attachedToProject: true } }));
    await open(page, p.open);
    await goTo(page, page.getByRole("button", { name: "Submit questionnaire" }));
    await preview(page).click();
    await expect(page.getByRole("status").filter({ hasText: "Your preview is ready." })).toBeVisible();
    const { posted } = await send(page);
    expect(parseFiles(posted.answers.inspirationFiles)).toEqual([theirs, own]);
    await download(page).click();
    await expect.poll(() => drawn.length).toBe(2);
    for (const { answers } of drawn) expect(parseFiles(answers.inspirationFiles)).toEqual([own]);
  });

  test("the portal and the Overview show the newest plan alone, and an earlier one's link still opens", async ({
    adminRequest,
    adminPage,
    portalPage,
    fakes,
  }) => {
    const p = await wedding(adminRequest, "plans");
    const [older, newer] = await Promise.all([storePlan(fakes), storePlan(fakes)]);
    const entry = (id: string, url: string, uploadedAt: string) => ({
      id,
      url,
      uploadedAt,
      type: "questionnaire-pdf",
      label: "Wedding Day Plan",
      uploadedBy: "julian",
    });
    await patchProject(p.id, {
      documents: [entry("older", older, "2026-06-01T12:00:00.000Z"), entry("newer", newer, JUNE_3)],
    });
    const link = (page: Page, url: string) => page.locator(`a[href="${fileHref(p.id, url)}"]`);

    await adminPage.goto(`/admin/projects/${p.id}`);
    await expect(link(adminPage, newer).first()).toBeVisible();
    await expect(link(adminPage, older)).toHaveCount(0);
    await adminPage.goto(`/admin/projects/${p.id}?tab=links`);
    for (const url of [older, newer]) await expect(link(adminPage, url).first()).toBeVisible();

    // As the client alone: the owner's sign-in would open the file too.
    await adminPage.context().clearCookies();
    const page = await portalPage(p.email);
    await page.goto(`/portal/projects/${p.id}`);
    await expect(link(page, newer).first()).toBeVisible();
    await expect(link(page, older)).toHaveCount(0);
    expect((await page.request.get(fileHref(p.id, older), { maxRedirects: 0 })).status()).toBe(200);
  });
});

async function storePlan(fakes: Fakes) {
  const url = uniqueFile("client-plans/", "wedding-day-plan.pdf");
  await fakes.seedBlob({ url, body: Buffer.from("%PDF-1.4 e2e").toString("base64"), contentType: "application/pdf" });
  return url;
}

test("both openings pass an accessibility scan and fit a phone", async ({ adminRequest, page, portalPage }) => {
  test.slow();
  const p = await sentBefore(adminRequest, "phone", { answers: { eventDate: "2027-06-14" } });
  await page.setViewportSize(PHONE);
  const check = async (where: string) => {
    const scan = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).disableRules(["color-contrast"]).analyze();
    expect(scan.violations, where).toEqual([]);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(wide, where).toBeLessThanOrEqual(0);
  };
  for (const address of [p.link, p.open]) {
    if (address === p.open) await portalPage(p.email);
    await open(page, address);
    await check(`${address}, its first section`);
    await goTo(page, dateBox(page, "Date of your event / session"));
    await check(`${address}, its details`);
    await goTo(page, box(page, PRINT));
    await box(page, PRINT).check();
    await check(`${address}, ticked boxes`);
    await goTo(page, last(page));
    await check(`${address}, its files`);
  }
  expect((await send(page)).status).toBe(200);
  await expectThankYouInView(page);
});
