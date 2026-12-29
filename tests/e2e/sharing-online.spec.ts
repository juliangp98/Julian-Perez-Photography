import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { newBooking } from "./support/bookings";
import type { Columns } from "./support/missing-columns";
import { runScript } from "./support/run-script";
import { PHONE } from "./support/phone";
import { newProject, patchProject, readProject, stampedAddress } from "./support/test-store";
import { NOT_ASKED, SHARING_REFUSAL, type OnlineSharing } from "../../src/lib/sharing";

// "Sharing online" in the private part of a project's Details: whether they're
// OK with a journal post, beside what they wrote about sharing on a form. The
// route's checks, then, with the test store: the form saves it, an older page
// never writes over a newer answer, their no waits for his tick, another
// session's no shows, and none of it reaches the client, a second photographer
// or an AI prompt. The rules alone: sharing-words.spec.ts.

const NO = "No, please keep all our photos private";
const PARTIAL = "Partial (I'll specify below)";
const ASK = "Are they OK with a journal post about this?";
const TICK = "They wrote this. I’ve checked with them.";
const PRIVATE_LINE = "On the questionnaire they asked to keep their photos private.";
const ELSEWHERE = "Something here changed since you opened the page.";
const MOVED = "A name on this project changed since you noted this, so ask them again.";

const answers = (values: Record<string, unknown>) => JSON.stringify(values);

const posted = (over: Record<string, unknown> = {}) => ({ ...NOT_ASKED, answer: "yes", checked: false, at: "", seen: "x", ...over });

test("a store without the column says so, and finds it once the SQL has run", async () => {
  const { sharing } = await runScript<Columns>("missing-columns");
  expect(sharing).toEqual({ saved: "sql-missing", present: false, after: true });
});

test("admin update: an answer about sharing needs a session, a value it knows, and a project", async ({
  adminRequest,
  keyless,
}) => {
  expect((await keyless.post("/api/admin/update", { data: { id: "p1", sharing: posted() } })).status()).toBe(401);
  for (const bad of [{ answer: "maybe" }, { kids: "some" }, { client: "yes" }, { note: "x".repeat(2001) }]) {
    expect((await adminRequest.post("/api/admin/update", { data: { id: "p1", sharing: posted(bad) } })).status()).toBe(400);
  }
  expect((await adminRequest.post("/api/admin/update", { data: { id: "p1", sharing: posted() } })).status()).toBe(404);
});

test.describe("on a project", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  const details = async (page: Page, id: string) => {
    await page.goto(`/admin/projects/${id}?tab=details`);
    return page.getByRole("group", { name: "Sharing online", exact: true });
  };
  const save = async (page: Page) => {
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  };
  // Holds the page's next refresh, as it was answered, until released.
  const holdRefresh = async (page: Page, id: string) => {
    let release = () => {};
    const gate = new Promise<void>((go) => (release = go));
    let held = false;
    await page.route(
      (url) => url.pathname === `/admin/projects/${id}`,
      async (route) => {
        const headers = route.request().headers();
        const refresh = headers.rsc && !headers["next-router-prefetch"] && route.request().url().includes("tab=details");
        if (held || !refresh) return route.continue();
        held = true;
        const response = await route.fetch();
        await gate;
        await route.fulfill({ response });
      },
    );
    return { release, reached: () => held };
  };
  const stored = async (id: string) => (await readProject(id, "online_sharing")).online_sharing as OnlineSharing | null;

  test("he notes the answer, the names, the kids and a note, and they're there on a new load", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const p = await newProject(adminRequest, "Sharing saves", { partner: { email: stampedAddress("sharing partner"), name: "Sam Lane" } });
    let sharing = await details(page, p.id);
    await expect(sharing.getByLabel(ASK)).toHaveValue("");
    await expect(sharing.getByText("Wait until both of them have said yes.")).toBeVisible();
    await expect(sharing.getByLabel(TICK)).toHaveCount(0);
    // A save of something else stores nothing here.
    await page.getByLabel("Guest count").fill("80");
    await save(page);
    expect(await stored(p.id)).toBeNull();

    await sharing.getByLabel(ASK).selectOption("Yes with limits");
    await sharing.getByLabel("Client", { exact: true }).check();
    await sharing.getByLabel("Kids in the photos?").selectOption("Yes, but keep them out");
    await sharing.getByLabel("Anything to keep in mind?").fill("  Ask again after the shower  ");
    await save(page);
    const first = await stored(p.id);
    expect(first).toMatchObject({ answer: "limits", client: true, partner: false, kids: "hide", note: "Ask again after the shower" });
    expect(first?.saw).toEqual({});

    // A second save from the same page, without a reload.
    await sharing.getByLabel("Partner", { exact: true }).check();
    await save(page);
    await expect.poll(async () => (await stored(p.id))?.partner).toBe(true);

    sharing = await details(page, p.id);
    await expect(sharing.getByLabel(ASK)).toHaveValue("limits");
    await expect(sharing.getByLabel("Client", { exact: true })).toBeChecked();
    await expect(sharing.getByLabel("Partner", { exact: true })).toBeChecked();
    await expect(sharing.getByLabel("Kids in the photos?")).toHaveValue("hide");
    await expect(sharing.getByLabel("Anything to keep in mind?")).toHaveValue("Ask again after the shower");
  });

  test("a project with no partner asks for the client's name alone", async ({ adminRequest, adminPage: page }) => {
    const p = await newProject(adminRequest, "Sharing alone", { serviceType: "newborn" });
    const sharing = await details(page, p.id);
    await expect(sharing.getByLabel("Client", { exact: true })).toBeVisible();
    await expect(sharing.getByLabel("Partner", { exact: true })).toHaveCount(0);
    await expect(sharing.getByText("Wait until both of them have said yes.")).toHaveCount(0);
  });

  test("their no shows in their words, a yes over it waits for the tick, and new words ask again", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const p = await newProject(adminRequest, "Sharing no");
    await patchProject(p.id, { questionnaire_snapshot: answers({ sharingConsent: NO }) });
    const sharing = await details(page, p.id);
    await expect(sharing.getByText(PRIVATE_LINE)).toBeVisible();
    await expect(sharing.getByText(NO)).toBeVisible();
    await expect(sharing.getByLabel(TICK)).toHaveCount(0);

    // Saved without the tick: noted, and still waiting.
    await sharing.getByLabel(ASK).selectOption("Yes");
    await expect(sharing.getByLabel(TICK)).not.toBeChecked();
    await save(page);
    const held = await stored(p.id);
    expect(held?.answer).toBe("yes");
    expect(held?.saw).toEqual({});
    await sharing.getByLabel(TICK).check();
    await save(page);
    await expect(sharing.getByText("You’ve checked this with them.")).toBeVisible();
    await expect(sharing.getByLabel(TICK)).toHaveCount(0);
    expect(Object.keys((await stored(p.id))!.saw)).toEqual([p.id]);

    await patchProject(p.id, { questionnaire_snapshot: answers({ sharingConsent: PARTIAL, sharingNotes: "Only the rings" }) });
    await details(page, p.id);
    await expect(sharing.getByText("Only the rings")).toBeVisible();
    await expect(sharing.getByLabel(TICK)).not.toBeChecked();
  });

  test("a tick made while the last save is still refreshing the page isn't lost", async ({ adminRequest, adminPage: page }) => {
    const p = await newProject(adminRequest, "Sharing slow");
    await patchProject(p.id, { questionnaire_snapshot: answers({ sharingConsent: NO }) });
    const sharing = await details(page, p.id);
    const refresh = await holdRefresh(page, p.id);
    await page.getByLabel("Project name").fill("E2E Slow refresh");
    await sharing.getByLabel(ASK).selectOption("Yes");
    await save(page);
    await expect.poll(refresh.reached).toBe(true);
    await sharing.getByLabel(TICK).check();
    refresh.release();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("E2E Slow refresh");
    await expect(sharing.getByLabel(TICK)).toBeChecked();
    await save(page);
    await expect(sharing.getByText("You\u2019ve checked this with them.")).toBeVisible();
  });

  test("two quick saves: the first one's late refresh doesn't bring its answer back", async ({ adminRequest, adminPage: page }) => {
    const p = await newProject(adminRequest, "Sharing quick");
    const sharing = await details(page, p.id);
    const refresh = await holdRefresh(page, p.id);
    await page.getByLabel("Project name").fill("E2E Quick saves");
    await sharing.getByLabel(ASK).selectOption("Yes");
    await save(page);
    await expect.poll(refresh.reached).toBe(true);
    await sharing.getByLabel(ASK).selectOption("No");
    await save(page);
    await expect.poll(async () => (await stored(p.id))?.answer).toBe("no");
    await sharing.getByLabel("Anything to keep in mind?").fill("Family only");
    refresh.release();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("E2E Quick saves");
    await expect(sharing.getByLabel(ASK)).toHaveValue("no");
    await expect(sharing.getByLabel("Anything to keep in mind?")).toHaveValue("Family only");
    await expect(sharing.getByText(ELSEWHERE)).toHaveCount(0);
    await save(page);
    await expect.poll(async () => (await stored(p.id))?.note).toBe("Family only");
    expect(await stored(p.id)).toMatchObject({ answer: "no" });
  });

  test("when only this answer couldn't be saved, it says so and reads the page again", async ({ adminRequest, adminPage: page }) => {
    const p = await newProject(adminRequest, "Sharing fails");
    const sharing = await details(page, p.id);
    await page.route("**/api/admin/update", (route) => route.fulfill({ status: 503, json: { error: SHARING_REFUSAL.failed } }));
    await sharing.getByLabel(ASK).selectOption("Yes");
    const refresh = page.waitForRequest((r) => !!r.headers().rsc && new URL(r.url()).pathname === `/admin/projects/${p.id}`);
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText(SHARING_REFUSAL.failed)).toBeVisible();
    await refresh;
    await expect(sharing.getByLabel(ASK)).toHaveValue("yes");
  });

  test("another partner's name asks again, and a long link in their words stays on a phone's screen", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const p = await newProject(adminRequest, "Sharing names", { partner: { email: stampedAddress("sharing names"), name: "Sam Lane" } });
    await patchProject(p.id, {
      questionnaire_snapshot: answers({ sharingConsent: PARTIAL, sharingNotes: `https://example.com/${"a".repeat(180)}` }),
    });
    await page.setViewportSize(PHONE);
    const sharing = await details(page, p.id);
    await expect(sharing.getByText("https://example.com/")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await sharing.getByLabel(ASK).selectOption("Yes");
    await sharing.getByLabel("Partner", { exact: true }).check();
    await save(page);
    // A note typed in the same save doesn't make the yes the new partner's.
    await page.getByLabel("Partner name").fill("Alex Reed");
    await sharing.getByLabel("Anything to keep in mind?").fill("After June");
    await save(page);
    await expect(sharing.getByText(MOVED)).toBeVisible();
    await expect(sharing.getByLabel(ASK)).toHaveValue("");
    await expect(sharing.getByLabel("Partner", { exact: true })).not.toBeChecked();
    await sharing.getByLabel(ASK).selectOption("Yes");
    await save(page);
    await expect(sharing.getByText(MOVED)).toHaveCount(0);
    await expect(sharing.getByLabel(ASK)).toHaveValue("yes");
  });

  test("an old yes never lands over a newer no: nothing from that save is kept, and the no shows", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const p = await newProject(adminRequest, "Sharing two tabs");
    const sharing = await details(page, p.id);
    const other = await page.context().newPage();
    const there = await details(other, p.id);
    await there.getByLabel(ASK).selectOption("No");
    await save(other);

    await sharing.getByLabel(ASK).selectOption("Yes");
    await page.getByLabel("Guest count").fill("120");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText(SHARING_REFUSAL.changed)).toBeVisible();
    await expect(sharing.getByLabel(ASK)).toHaveValue("no");
    await expect(sharing.getByText(ELSEWHERE)).toBeVisible();
    // What he typed elsewhere is still there to save.
    await expect(page.getByLabel("Guest count")).toHaveValue("120");
    expect((await readProject(p.id, "guest_count")).guest_count).toBeNull();
    expect(await stored(p.id)).toMatchObject({ answer: "no" });
    await save(page);
    await expect(sharing.getByText(ELSEWHERE)).toHaveCount(0);
    expect((await readProject(p.id, "guest_count")).guest_count).toBe(120);
    expect(await stored(p.id)).toMatchObject({ answer: "no" });
  });

  test("a save whose answer was lost goes through when it's pressed again, with nothing else changed meanwhile", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const p = await newProject(adminRequest, "Sharing lost answer");
    await patchProject(p.id, { questionnaire_snapshot: answers({ sharingConsent: NO }) });
    const sharing = await details(page, p.id);
    await sharing.getByLabel(ASK).selectOption("Yes");
    await sharing.getByLabel(TICK).check();
    // The first save lands, and its answer never comes back.
    await page.route(
      "**/api/admin/update",
      async (route) => {
        await route.fetch();
        await route.abort();
      },
      { times: 1 },
    );
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect.poll(async () => (await stored(p.id))?.answer).toBe("yes");
    const first = await stored(p.id);
    await save(page);
    await expect(page.getByText(SHARING_REFUSAL.changed)).toHaveCount(0);
    expect(await stored(p.id)).toEqual(first);
  });

  test("their no arriving while his form is open refuses the save, shows it, and keeps what he picked", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const p = await newProject(adminRequest, "Sharing meanwhile");
    const sharing = await details(page, p.id);
    await sharing.getByLabel(ASK).selectOption("Yes");
    await patchProject(p.id, { questionnaire_snapshot: answers({ sharingConsent: NO }) });
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText(SHARING_REFUSAL.changed)).toBeVisible();
    await expect(sharing.getByText(NO)).toBeVisible();
    await expect(sharing.getByLabel(ASK)).toHaveValue("yes");
    await expect(sharing.getByLabel(TICK)).not.toBeChecked();
    expect(await stored(p.id)).toBeNull();
  });

  test("a no on another session of the booking, and on another project that day, shows with its name", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const email = stampedAddress("sharing near");
    const day = "2028-06-10";
    const wedding = await newProject(adminRequest, "Sharing near", { email, eventDate: day });
    const engagement = await newProject(adminRequest, "Sharing near", { email, serviceType: "engagements-couples", eventDate: "2028-03-04" });
    const film = await newProject(adminRequest, "Sharing near", { email, serviceType: "wedding-films", eventDate: day });
    const later = await newProject(adminRequest, "Sharing near", { email, serviceType: "newborn", eventDate: "2029-01-05" });
    await newBooking(adminRequest, [wedding, engagement], "E2E Sharing near booking");
    for (const p of [engagement, film, later]) {
      await patchProject(p.id, { questionnaire_snapshot: answers({ sharingConsent: PARTIAL, sharingNotes: `Limit ${p.id}` }) });
    }
    await patchProject(engagement.id, {
      questionnaire_pending: answers({ sharingConsent: NO }),
      questionnaire_pending_service: "engagements-couples",
      questionnaire_pending_at: new Date().toISOString(),
    });
    const sharing = await details(page, wedding.id);
    await expect(sharing.getByText(`Limit ${engagement.id}`)).toBeVisible();
    await expect(sharing.getByText(`Limit ${film.id}`)).toBeVisible();
    // Another day, outside the booking: a yes or a no there is its own.
    await expect(sharing.getByText(`Limit ${later.id}`)).toHaveCount(0);
    await expect(sharing.getByText("From Engagement on 3/4/2028")).toBeVisible();
    await expect(sharing.getByText("Read the answers waiting on Engagement on 3/4/2028 first.")).toBeVisible();

    await sharing.getByLabel(ASK).selectOption("Yes");
    await sharing.getByLabel(TICK).check();
    await save(page);
    expect(Object.keys((await stored(wedding.id))!.saw).sort()).toEqual([engagement.id, film.id].sort());
    // A yes never carries over.
    expect(await stored(engagement.id)).toBeNull();
  });

  test("a date in words, written the same on both, is the same day", async ({ adminRequest, adminPage: page }) => {
    const email = stampedAddress("sharing words");
    const wedding = await newProject(adminRequest, "Sharing words", { email, eventDate: "Nov 20-21, 2028" });
    const film = await newProject(adminRequest, "Sharing words", { email, serviceType: "wedding-films", eventDate: "nov 20-21,  2028" });
    const later = await newProject(adminRequest, "Sharing words", { email, serviceType: "newborn", eventDate: "Spring 2029" });
    for (const p of [film, later]) await patchProject(p.id, { questionnaire_snapshot: answers({ offLimits: `Limit ${p.id}` }) });
    let sharing = await details(page, wedding.id);
    await expect(sharing.getByText(`Limit ${film.id}`)).toBeVisible();
    await expect(sharing.getByText(`Limit ${later.id}`)).toHaveCount(0);
    // A season isn't a day.
    await patchProject(wedding.id, { event_date: "Spring 2029" });
    sharing = await details(page, wedding.id);
    await expect(sharing.getByLabel(ASK)).toBeVisible();
    await expect(sharing.getByText(`Limit ${later.id}`)).toHaveCount(0);
  });

  test("a11y: with everything showing there are no violations", async ({ adminRequest, adminPage: page }) => {
    const p = await newProject(adminRequest, "Sharing a11y", { partner: { email: stampedAddress("sharing a11y"), name: "Sam Lane" } });
    await patchProject(p.id, {
      questionnaire_snapshot: answers({ sharingConsent: PARTIAL, sharingNotes: "Only the rings" }),
      questionnaire_pending: answers({ sharingConsent: NO }),
      questionnaire_pending_service: "weddings",
      questionnaire_pending_at: new Date().toISOString(),
    });
    const sharing = await details(page, p.id);
    await expect(sharing.getByText("Read the answers waiting on this project first.")).toBeVisible();
    await sharing.getByLabel(ASK).selectOption("Yes");
    await expect(sharing.getByLabel(TICK)).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Plan summary" })).toBeVisible();
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(results.violations).toEqual([]);
  });

  test("the client, a second photographer, View as client and the AI never get it", async ({
    adminRequest,
    adminPage,
    portalPage,
    fakes,
  }) => {
    const MARK = "Marzipan lighthouse";
    const second = stampedAddress("sharing second");
    const p = await newProject(adminRequest, "Sharing private", { eventDate: "2028-09-09" });
    await patchProject(p.id, {
      status: "booked",
      inquiry_message: "We'd love outdoor photos.",
      questionnaire_snapshot: answers({ mood: "Relaxed" }),
      online_sharing: { ...NOT_ASKED, answer: "yes", note: MARK, at: new Date().toISOString(), saw: {} },
      // A journal post drafted from it, as its note in the activity log keeps it.
      status_history: [
        { status: "booked", changedAt: new Date().toISOString() },
        { kind: "note", status: "booked", changedAt: new Date().toISOString(), note: 'Drafted a journal post: "Marzipan harbor"', journal: "Marzipan harbor" },
      ],
    });
    await adminRequest.post("/api/admin/collaborators", { data: { action: "add", projectId: p.id, email: second, sendInvite: false } });
    // It's there for him.
    const sharing = await details(adminPage, p.id);
    await expect(sharing.getByLabel("Anything to keep in mind?")).toHaveValue(MARK);

    for (const kind of ["triage", "shoot-brief", "plan-summary", "thread-summary"]) {
      await adminRequest.post("/api/admin/ai", { data: { projectId: p.id, kind } });
    }
    await adminRequest.post("/api/admin/draft-email", { data: { projectId: p.id, templateId: "inquiry-reply" } });
    const prompts = await fakes.calls("ai");
    expect(prompts.length).toBeGreaterThan(2);
    expect(JSON.stringify(prompts)).not.toContain("Marzipan");

    await adminPage.goto(`/admin/projects/${p.id}/client`);
    await expect(adminPage.getByRole("heading", { level: 1 }).first()).toBeVisible();
    expect(await adminPage.content()).not.toMatch(/Marzipan|Sharing online|onlineSharing/);
    for (const email of [p.email, second]) {
      const page = await portalPage(email);
      for (const path of ["/portal", `/portal/projects/${p.id}`]) {
        const res = await page.goto(path);
        expect(res?.status(), `${email} ${path}`).toBe(200);
        expect(await page.content()).not.toMatch(/Marzipan|Sharing online|onlineSharing/);
      }
    }
  });
});
