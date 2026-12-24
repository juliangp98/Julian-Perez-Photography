import { test as pure, type Page } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { formKeyFor } from "./support/auth-secret";
import { advanceToLastSection, satisfyVisible } from "./support/questionnaire";
import { newProject, patchProject } from "./support/test-store";
import { PHONE, expectThankYouInView } from "./support/thank-you";
import { offeredAnswers, openingAnswers, type Answers } from "../../src/components/forms/questionnaire/saved-answers";
import { BOOKING_FORM_OMITS } from "../../src/lib/booking-fields";
import { getQuestionnaire } from "../../src/lib/questionnaires";

// Questionnaire drafts in the browser (QuestionnaireForm): a form opened for
// a project keeps its draft under questionnaire-draft-<service>:<project>, a
// form with none under questionnaire-draft-<service>. A project's form with no
// draft of its own takes the service's draft from before, once, when its
// email answer is the address the form opened with, and removes it; with
// another email it's left alone, and the form with no project still opens
// with it. Beside each draft the form keeps the values it was prefilled with
// (questionnaire-prefilled-<the same>), so a return keeps the answers the
// client corrected and follows the project where it changed since
// (openingAnswers). Beside them it keeps the last send's id and answers
// (questionnaire-send-<the same>), so sending the same answers again is the
// same send to the route. Sending the form clears all three.

const SERVICE_DRAFT = "questionnaire-draft-portraiture";
const SERVICE_PREFILLED = "questionnaire-prefilled-portraiture";
const projectDraft = (id: string) => `${SERVICE_DRAFT}:${id}`;
const projectPrefilled = (id: string) => `${SERVICE_PREFILLED}:${id}`;

// A draft as the form saves it: the answers by field id.
const draft = (email: string) => JSON.stringify({ email, instagram: "@e2e-draft" });

// Puts a draft in the site's local storage before any form opens: from the
// site's robots.txt, the lightest page of its origin.
async function seedDraft(page: Page, key: string, value: string) {
  await page.goto("/robots.txt");
  await page.evaluate(([k, v]) => window.localStorage.setItem(k, v), [key, value]);
}

const stored = (page: Page, key: string) => page.evaluate((k) => window.localStorage.getItem(k), key);

// Opens the portraiture form and waits for it to read its draft.
async function openForm(page: Page, query: string) {
  await page.goto(`/questionnaire/portraiture${query}`);
  await expect(page.getByText("Your answers autosave in this browser.")).toBeVisible();
}

test.describe("drafts per project", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  test("questionnaire: a project's form takes the service's old draft once when its email is the project's, and removes it", async ({
    page,
    adminRequest,
  }) => {
    const p = await newProject(adminRequest, "Drafts adopted", { serviceType: "portraiture" });
    // The same address, as typed in another case.
    await seedDraft(page, SERVICE_PREFILLED, JSON.stringify({ email: p.email }));
    await seedDraft(page, SERVICE_DRAFT, draft(p.email.toUpperCase()));

    await openForm(page, `?project=${p.id}&key=${formKeyFor(p.id)}`);
    await expect(page.getByLabel("Email address")).toHaveValue(p.email);
    await expect(page.getByLabel(/Instagram handle/)).toHaveValue("@e2e-draft");
    // Saved under the project's own key, the old one gone.
    await expect.poll(() => stored(page, projectDraft(p.id))).toContain("@e2e-draft");
    expect(await stored(page, SERVICE_DRAFT)).toBeNull();
    expect(await stored(page, SERVICE_PREFILLED)).toBeNull();

    // Opened again, it's the project's own draft that comes back.
    await openForm(page, `?project=${p.id}&key=${formKeyFor(p.id)}`);
    await expect(page.getByLabel(/Instagram handle/)).toHaveValue("@e2e-draft");
  });

  test("questionnaire: with another email in the old draft, a project's form leaves it, and the form with no project still opens with it", async ({
    page,
    adminRequest,
  }) => {
    const p = await newProject(adminRequest, "Drafts left", { serviceType: "portraiture" });
    const old = draft(`e2e-someone-else-${Date.now()}@example.com`);
    await seedDraft(page, SERVICE_DRAFT, old);

    await openForm(page, `?project=${p.id}&key=${formKeyFor(p.id)}`);
    await expect(page.getByLabel("Email address")).toHaveValue(p.email);
    await expect(page.getByLabel(/Instagram handle/)).toHaveValue("");
    // Its own draft is saved, without the old one's answers, and the old one
    // stays.
    await expect.poll(() => stored(page, projectDraft(p.id))).toContain(p.email);
    expect(await stored(page, projectDraft(p.id))).not.toContain("@e2e-draft");
    expect(await stored(page, SERVICE_DRAFT)).toBe(old);

    await openForm(page, "");
    await expect(page.getByLabel(/Instagram handle/)).toHaveValue("@e2e-draft");
  });

  test("questionnaire: a corrected or cleared answer stays on every return, with or without the link's key, until the project itself changes", async ({
    page,
    adminRequest,
  }) => {
    test.slow();
    const p = await newProject(adminRequest, "Drafts corrected", { serviceType: "portraiture" });
    await patchProject(p.id, { phone: "(703) 555-0142" });
    const keyed = `?project=${p.id}&key=${formKeyFor(p.id)}`;
    const name = page.getByLabel("Your full name");
    const phone = page.getByLabel("Phone number");
    const email = page.getByLabel("Email address");

    await openForm(page, keyed);
    await expect(name).toHaveValue(p.name);
    await expect(phone).toHaveValue("(703) 555-0142");
    await name.fill("E2E Corrected Name");
    await phone.fill("");
    await expect.poll(() => stored(page, projectDraft(p.id))).toContain('"phone":""');
    expect(await stored(page, projectDraft(p.id))).toContain("E2E Corrected Name");
    // The project's own values are kept apart from the answers.
    expect(await stored(page, projectPrefilled(p.id))).toContain(p.name);

    // Twice with the key, once without it (nothing is prefilled then, and
    // nothing goes blank), and with it again. Each visit types something, so
    // the next one opens on what it saved.
    for (const [i, query] of [keyed, keyed, `?project=${p.id}`, keyed].entries()) {
      await openForm(page, query);
      await expect(name).toHaveValue("E2E Corrected Name");
      await expect(phone).toHaveValue("");
      await expect(email).toHaveValue(p.email);
      await page.getByLabel(/Instagram handle/).fill(`@e2e-visit-${i}`);
      await expect.poll(() => stored(page, projectDraft(p.id))).toContain(`@e2e-visit-${i}`);
    }

    // The name changed on the project: it wins over the correction, and the
    // cleared phone, unchanged there, stays cleared.
    await patchProject(p.id, { client_name: "E2E Renamed Client" });
    await openForm(page, keyed);
    await expect(name).toHaveValue("E2E Renamed Client");
    await expect(phone).toHaveValue("");
  });

  test("questionnaire: over a draft saved with no record of what was prefilled, the project wins once, and corrections stay from then on", async ({
    page,
    adminRequest,
  }) => {
    const p = await newProject(adminRequest, "Drafts older", { serviceType: "portraiture" });
    const keyed = `?project=${p.id}&key=${formKeyFor(p.id)}`;
    const name = page.getByLabel("Your full name");
    await seedDraft(page, projectDraft(p.id), JSON.stringify({ fullName: "E2E Older Name", email: p.email, instagram: "@e2e-draft" }));

    await openForm(page, keyed);
    await expect(name).toHaveValue(p.name);
    await expect(page.getByLabel(/Instagram handle/)).toHaveValue("@e2e-draft");
    await name.fill("E2E Corrected Name");
    await expect.poll(() => stored(page, projectDraft(p.id))).toContain("E2E Corrected Name");

    await openForm(page, keyed);
    await expect(name).toHaveValue("E2E Corrected Name");
  });
});

test("questionnaire: sending the form clears its draft and what it was prefilled with, and the thank-you is in view with the focus at phone size", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  // The answers aren't the point here, so the send is answered in the browser.
  await page.route("**/api/questionnaire", (route) => route.fulfill({ json: { ok: true, attachedToProject: false } }));
  const params = new URLSearchParams({
    fullName: "E2E Drafts Sent",
    email: "e2e-drafts-sent@example.com",
    phone: "(703) 555-0177",
    bookingStatus: "I'm already booked, let's plan",
  });
  await openForm(page, `?${params.toString()}`);
  await expect.poll(() => stored(page, SERVICE_PREFILLED)).toContain("E2E Drafts Sent");
  await advanceToLastSection(page);
  await satisfyVisible(page);
  await page.getByRole("button", { name: "Submit questionnaire" }).click();
  await expectThankYouInView(page);
  await expect.poll(() => stored(page, SERVICE_DRAFT)).toBeNull();
  expect(await stored(page, SERVICE_PREFILLED)).toBeNull();
});

// A send that doesn't go through, and what stops one. The route's answers are
// made up in the browser.
test.describe("the questionnaire's sends", () => {
  const SERVICE_SEND = "questionnaire-send-portraiture";
  const DETAILS = new URLSearchParams({
    fullName: "E2E Sends",
    email: "e2e-sends@example.com",
    phone: "(703) 555-0177",
    bookingStatus: "I'm already booked, let's plan",
  });
  const alertOf = (page: Page, words: string) => page.getByRole("alert").filter({ hasText: words });
  const next = (page: Page) => page.getByRole("button", { name: /Next →/ });

  test("questionnaire: a send that gets no answer says so with the focus and keeps the draft; the same answers go again under the same id, through a reload too, and changed ones under a new id", async ({
    page,
  }) => {
    test.slow();
    const NO_ANSWER =
      "I couldn't tell whether that went through. Check your connection and send it again. It won't reach me twice. Your answers are still here.";
    const posts: { sendId?: string; answers: Record<string, unknown> }[] = [];
    // The draft and the send as they were kept when each post went out.
    const atPost: { draft: Record<string, unknown>; prefilled: Record<string, unknown>; send: { id?: string } }[] = [];
    const parsed = async (key: string) => JSON.parse((await stored(page, key)) ?? "{}");
    let up = false;
    await page.route("**/api/questionnaire", async (route) => {
      posts.push(route.request().postDataJSON());
      atPost.push({
        draft: await parsed(SERVICE_DRAFT),
        prefilled: await parsed(SERVICE_PREFILLED),
        send: await parsed(SERVICE_SEND),
      });
      return up ? route.fulfill({ json: { ok: true, attachedToProject: false } }) : route.abort();
    });
    const submit = page.getByRole("button", { name: "Submit questionnaire" });

    await openForm(page, `?${DETAILS}`);
    await advanceToLastSection(page);
    await satisfyVisible(page);
    await submit.click();
    await expect(alertOf(page, NO_ANSWER)).toBeFocused();
    await expect(page.getByText(/Failed to fetch|NetworkError|Load failed/)).toHaveCount(0);
    // The last section's answers, typed just before the send, are in the
    // draft too, kept before the post went out.
    expect(posts[0].answers.anythingElse).toBeTruthy();
    expect(atPost[0].draft).toMatchObject(posts[0].answers);
    expect(atPost[0].prefilled).toMatchObject({ fullName: "E2E Sends" });
    expect(atPost[0].send.id).toBe(posts[0].sendId);
    await expect.poll(async () => (await parsed(SERVICE_DRAFT)).anythingElse).toBe(posts[0].answers.anythingElse);

    // Opened again, on the kept answers.
    await openForm(page, `?${DETAILS}`);
    await advanceToLastSection(page);
    await submit.click();
    await expect(alertOf(page, NO_ANSWER)).toBeFocused();

    await page.getByRole("textbox", { name: "Anything else?" }).fill("E2E: and one more thing.");
    up = true;
    await submit.click();
    await expect(page.getByRole("heading", { name: "Thank you." })).toBeVisible();
    expect(posts).toHaveLength(3);
    expect(posts[1].answers).toEqual(posts[0].answers);
    expect(posts[0].sendId).toMatch(/^[0-9a-f-]{36}$/);
    expect(posts[1].sendId).toBe(posts[0].sendId);
    expect(posts[2].sendId).not.toBe(posts[0].sendId);
    expect(await stored(page, SERVICE_SEND)).toBeNull();
    expect(await stored(page, SERVICE_DRAFT)).toBeNull();
  });

  test("questionnaire: the sunset time fills in by itself on a draft with none, never over an entry, a cleared one included, nor while a send is kept", async ({
    page,
  }) => {
    const DRAFT = "questionnaire-draft-weddings";
    const PREFILLED = "questionnaire-prefilled-weddings";
    const SEND = "questionnaire-send-weddings";
    const answers = { eventDate: "2027-06-12", venueName: "The Example Barn", sunsetPortraits: "Yes, please" };
    let asked = 0;
    await page.route("**/api/sun", (route) => {
      asked += 1;
      return route.fulfill({ json: { sessionTime: "19:50" } });
    });
    await page.clock.install();
    // Opens the form on a draft, lets its pauses pass (the save's and the
    // lookup's), and answers the draft it kept then.
    const openedOn = async (kept: Record<string, unknown>) => {
      await page.goto("/robots.txt");
      await page.evaluate((all) => {
        window.localStorage.clear();
        for (const [key, value] of Object.entries(all)) window.localStorage.setItem(key, JSON.stringify(value));
      }, kept);
      asked = 0;
      await page.goto("/questionnaire/weddings");
      await expect(page.getByText("Your answers autosave in this browser.")).toBeVisible();
      // Saved once the form has read its draft: the lookup would be under way.
      await expect
        .poll(async () => {
          await page.clock.runFor(1_000);
          return stored(page, PREFILLED);
        })
        .not.toBeNull();
      await page.clock.runFor(2_000);
      return JSON.parse((await stored(page, DRAFT)) ?? "{}");
    };

    await openedOn({ [DRAFT]: answers });
    await expect
      .poll(async () => {
        await page.clock.runFor(1_000);
        return JSON.parse((await stored(page, DRAFT)) ?? "{}").sunsetTime;
      })
      .toBe("19:50");
    expect(asked).toBe(1);

    expect(await openedOn({ [DRAFT]: { ...answers, sunsetTime: "" } })).toMatchObject({ ...answers, sunsetTime: "" });
    expect(asked, "a cleared time").toBe(0);
    const sent = await openedOn({ [DRAFT]: answers, [SEND]: { id: crypto.randomUUID(), of: "{}" } });
    expect(sent).toMatchObject(answers);
    expect(sent.sunsetTime).toBeUndefined();
    expect(asked, "a send kept").toBe(0);
  });

  test("questionnaire: a date half typed stops Next and Previous on its box, before what else the section asks", async ({ page }) => {
    await openForm(page, `?${DETAILS}`);
    await next(page).click();
    const date = page.getByLabel("Date of your event / session");
    // The package, asked here too, isn't answered.
    await date.fill("06/07");
    for (const step of [next(page), page.getByRole("button", { name: "← Previous" })]) {
      await step.click();
      await expect(date).toBeFocused();
      await expect(date).toHaveAccessibleDescription("Enter the full date, like 06/07/2027, or leave it blank.");
      await expect(page.getByText(/^Please answer/)).toHaveCount(0);
    }
    await date.fill("6/7/2027");
    await next(page).click();
    await expect(alertOf(page, "Please answer")).toBeVisible();
    await expect(date).toHaveValue("06/07/2027");
    await expect.poll(() => stored(page, SERVICE_DRAFT)).toContain('"eventDate":"2027-06-07"');
  });

  test("questionnaire: an answer over the limit is named at its own section, and goes no further until it's shorter", async ({ page }) => {
    await openForm(page, `?${DETAILS}`);
    const ideas = page.getByRole("textbox", { name: "Specific locations you have in mind" });
    for (let i = 0; i < 6 && !(await ideas.isVisible()); i++) {
      await satisfyVisible(page);
      await next(page).click();
    }
    await satisfyVisible(page);
    await ideas.fill("x".repeat(5_001));
    await next(page).click();
    await expect(
      alertOf(page, "Your answer to “Specific locations you have in mind” is too long. Keep it under 5,000 characters."),
    ).toBeVisible();
    await expect(ideas).toBeVisible();
    await ideas.fill("x".repeat(5_000));
    await next(page).click();
    await expect(ideas).toHaveCount(0);
  });
});

// The rules of a return (openingAnswers), without a browser: what was saved,
// what the form was prefilled with then, and what it's prefilled with this
// time.
pure.describe("a return's answers", () => {
  const JUNE_12 = "2027-06-12";
  const JUNE_14 = "2027-06-14";
  const JULY_10 = "2027-07-10";

  // One visit after another on the same browser, each opening on what the
  // last one left: what it's prefilled with, then what the client types.
  function visits(...each: { prefill: Answers; types?: Answers; leaveOut?: readonly string[] }[]): Answers {
    let saved: Answers | null = null;
    let prefilled: Answers | null = null;
    for (const { prefill, types, leaveOut } of each) {
      const opened: { answers: Answers; prefilled: Answers } = saved
        ? openingAnswers({ saved, prefilled, prefill, leaveOut })
        : { answers: { ...prefill }, prefilled: prefill };
      // Saved and read back as JSON, as the browser keeps them.
      saved = JSON.parse(JSON.stringify({ ...opened.answers, ...types })) as Answers;
      prefilled = JSON.parse(JSON.stringify(opened.prefilled)) as Answers;
    }
    return saved ?? {};
  }

  pure("the client changed an answer and the project didn't: theirs stays, on a second return too", () => {
    const again = { prefill: { eventDate: JUNE_12 } };
    expect(visits({ ...again, types: { eventDate: JUNE_14 } }, again)).toEqual({ eventDate: JUNE_14 });
    expect(visits({ ...again, types: { eventDate: JUNE_14 } }, again, again, again)).toEqual({ eventDate: JUNE_14 });
    // Set back to what it was, it's theirs as well.
    expect(visits({ ...again, types: { eventDate: JUNE_14 } }, { ...again, types: { eventDate: JUNE_12 } }, again)).toEqual({
      eventDate: JUNE_12,
    });
  });

  pure("a cleared answer is a change: text, a list and an answer no longer saved", () => {
    const prefill = { partnerFullName: "Sam Lane", purpose: ["Print / wall art", "Other"] };
    expect(visits({ prefill, types: { partnerFullName: "", purpose: [] } }, { prefill }, { prefill })).toEqual({
      partnerFullName: "",
      purpose: [],
    });
    expect(openingAnswers({ saved: {}, prefilled: prefill, prefill }).answers).toEqual({});
  });

  pure("the client didn't touch an answer: it follows the project", () => {
    expect(visits({ prefill: { eventDate: JUNE_12, vibe: "" }, types: { vibe: "Soft" } }, { prefill: { eventDate: JULY_10 } })).toEqual({
      eventDate: JULY_10,
      vibe: "Soft",
    });
    // The project had none before.
    expect(visits({ prefill: {}, types: { vibe: "Soft" } }, { prefill: { eventDate: JULY_10 } })).toEqual({
      eventDate: JULY_10,
      vibe: "Soft",
    });
  });

  pure("both changed: the project wins, and a correction made after that stays", () => {
    const before = { prefill: { eventDate: JUNE_12 }, types: { eventDate: JUNE_14 } };
    const after = { prefill: { eventDate: JULY_10 } };
    expect(visits(before, after)).toEqual({ eventDate: JULY_10 });
    expect(visits(before, { ...after, types: { eventDate: JUNE_14 } }, after)).toEqual({ eventDate: JUNE_14 });
    // Cleared by the client, then changed on the project.
    expect(visits({ ...before, types: { eventDate: "" } }, after)).toEqual({ eventDate: JULY_10 });
  });

  pure("a visit with no value for a field blanks nothing, and the one after it still keeps the client's answer", () => {
    const first = { prefill: { eventDate: JUNE_12, guestCount: "80" }, types: { eventDate: JUNE_14 } };
    const kept = { eventDate: JUNE_14, guestCount: "80" };
    // No key on the link or a failed read, then a value that's blank.
    for (const none of [{}, { eventDate: "", guestCount: " " }, { eventDate: [""] }] as Answers[]) {
      expect(visits(first, { prefill: none })).toEqual(kept);
      expect(visits(first, { prefill: none }, { prefill: first.prefill })).toEqual(kept);
      // The project's change since is followed once it's read again.
      expect(visits(first, { prefill: none }, { prefill: { eventDate: JULY_10, guestCount: "80" } })).toEqual({
        eventDate: JULY_10,
        guestCount: "80",
      });
    }
  });

  pure("with no record of what was prefilled (the service's draft, or an older one), the project wins and the rest stays", () => {
    const opened = openingAnswers({
      saved: { eventDate: JUNE_14, partnerFullName: "", vibe: "Soft" },
      prefilled: null,
      prefill: { eventDate: JUNE_12, partnerFullName: "Sam Lane" },
    });
    expect(opened.answers).toEqual({ eventDate: JUNE_12, partnerFullName: "Sam Lane", vibe: "Soft" });
    expect(opened.prefilled).toEqual({ eventDate: JUNE_12, partnerFullName: "Sam Lane" });
  });

  pure("a booking's session's package never comes from the saved answers, whatever they were prefilled with", () => {
    const saved = { package: "Mini", bundleInterest: ["Newborn"], vibe: "Soft" };
    const open = (prefill: Answers, prefilled: Answers | null) =>
      openingAnswers({ saved, prefilled, prefill, leaveOut: BOOKING_FORM_OMITS }).answers;
    expect(open({}, null)).toEqual({ vibe: "Soft" });
    expect(open({ package: "Full Day" }, null)).toEqual({ package: "Full Day", vibe: "Soft" });
    expect(open({ package: "Full Day" }, { package: "Full Day" })).toEqual({ package: "Full Day", vibe: "Soft" });
    // Off a booking the client's pick stays.
    expect(openingAnswers({ saved, prefilled: null, prefill: {} }).answers).toEqual(saved);
  });

  pure("one choice reads the same as text and as a list of one", () => {
    const opened = openingAnswers({
      saved: { purpose: [] },
      prefilled: { purpose: "Other" },
      prefill: { purpose: ["Other"] },
    });
    expect(opened.answers).toEqual({ purpose: [] });
  });

  pure("opening twice in a row changes nothing the second time", () => {
    const prefill = { eventDate: JULY_10, partnerFullName: "Sam Lane" };
    const once = openingAnswers({
      saved: { eventDate: JUNE_14, partnerFullName: "" },
      prefilled: { eventDate: JUNE_12, partnerFullName: "Sam Lane" },
      prefill,
    });
    expect(once.answers).toEqual({ eventDate: JULY_10, partnerFullName: "" });
    expect(openingAnswers({ saved: once.answers, prefilled: once.prefilled, prefill })).toEqual(once);
  });

  pure("a saved choice the form no longer offers is asked again, and what followed from it is kept", () => {
    const headshots = getQuestionnaire("corporate-headshots")!;
    const field = headshots.sections.flatMap((s) => s.fields).find((f) => f.id === "sessionType")!;
    const team = field.options!.find((o) => o.startsWith("Team Bundle"))!;
    const saved: Answers = { fullName: "Sam Lane", sessionType: `${team}, reworded since`, teamSize: "8" };
    expect(offeredAnswers(saved, headshots)).toEqual({ fullName: "Sam Lane", teamSize: "8" });
    // One still offered stays, and so do a blank and an answer to no field.
    const kept: Answers = { sessionType: team, locationType: "", somethingElse: "Yes" };
    expect(offeredAnswers(kept, headshots)).toEqual(kept);
  });

  pure("a reworded entry leaves a list of ticked boxes, and the rest stay", () => {
    const weddings = getQuestionnaire("weddings")!;
    const field = weddings.sections.flatMap((s) => s.fields).find((f) => f.id === "firstLook")!;
    expect(field.type).toBe("checkbox");
    const [first] = field.options!;
    expect(offeredAnswers({ firstLook: [`${first}, reworded since`, first] }, weddings)).toEqual({ firstLook: [first] });
    expect(offeredAnswers({ firstLook: [`${first}, reworded since`] }, weddings)).toEqual({});
    expect(offeredAnswers({ firstLook: [first] }, weddings)).toEqual({ firstLook: [first] });
  });

  test("a sibling form's own words never answer this form's choice, or replace the one picked here", async ({ page }) => {
    const sections = getQuestionnaire("engagements-couples")!.sections;
    const at = sections.findIndex((s) => s.fields.some((f) => f.id === "vibe"));
    const vibe = sections[at].fields.find((f) => f.id === "vibe")!;
    expect(vibe.type).toBe("radio");
    const draft = "questionnaire-draft-engagements-couples";
    // The wedding form asks for three words under the same field.
    const link = "/questionnaire/engagements-couples?fullName=Sam+Lane&vibe=warm%2C+joyful";
    await page.goto(link);
    await expect.poll(() => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? "{}").fullName, draft)).toBe("Sam Lane");
    expect(await page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? "{}").vibe, draft)).toBeUndefined();
    await page.evaluate(([k, pick]) => localStorage.setItem(k, JSON.stringify({ fullName: "Sam Lane", vibe: pick })), [draft, vibe.options![0]]);
    await page.goto(link);
    await expect.poll(() => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? "{}").vibe, draft)).toBe(vibe.options![0]);
  });
});
