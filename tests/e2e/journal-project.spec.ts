import AxeBuilder from "@axe-core/playwright";
import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect, hasTestStore, type FakeCall } from "./support/fixtures";
import { newBooking } from "./support/bookings";
import { formKeyFor } from "./support/auth-secret";
import { expectFitsPhone } from "./support/page-width";
import { completeQuestionnaire } from "./support/questionnaire";
import { appendRich, editor, richText } from "./support/rich-text";
import { addMessage, newProject, patchMessage, patchProject, readProject, stampedAddress, type NewProjectOptions } from "./support/test-store";
import { lastAlert, textOf } from "./support/thread";
import { shiftDay, studioToday } from "../../src/lib/field-format";
import { POST_REFUSAL } from "../../src/lib/journal-words";
import { NOT_ASKED, type SharingFields } from "../../src/lib/sharing";

// A journal post started from a finished project: the link on it, the Content
// page's drafter with what the post can mention, and the draft's route, on a
// real store. What reaches the AI is read from the stand-in's calls. The rules
// alone, with a word planted in every private place: journal-offer.spec.ts.

const POST = { title: "A day by the river", excerpt: "A teaser.", body: "One.\n\nTwo.", tags: ["weddings"] };
const chats = (calls: FakeCall[]) => calls.filter((c) => c.path === "/chat/completions");
const NO = "No, please keep all our photos private";
const NO_ONE = "00000000-0000-4000-8000-00000000dead";
const HOW = "How did it go?";
const DRAFT = "Draft post";
const PICKER = "Start from a project";
// A draft of one session with nothing ticked, as the page would post it.
const bare = (id: string) => ({ kind: "project", project: id, sessions: [{ id, facts: [], more: [] }], lines: "It went well." });

test("draft-copy: a post from a project needs a session, a project's id, and a post type it knows", async ({ adminRequest, keyless }) => {
  const from = (over: Record<string, unknown> = {}) => ({ ...bare(NO_ONE), ...over });
  const session = (over: Record<string, unknown>) => ({ sessions: [{ id: NO_ONE, facts: [], more: [], ...over }] });
  expect((await keyless.post("/api/admin/draft-copy", { data: from() })).status()).toBe(401);
  for (const bad of [
    { project: "not-an-id" },
    { project: undefined },
    { postType: "Something else" },
    { lines: "x".repeat(2001) },
    { sessions: undefined },
    { sessions: [] },
    session({ id: "not-an-id" }),
    session({ town: "x".repeat(81) }),
    session({ facts: ["kind"] }),
    session({ more: [{ key: "plan" }] }),
  ]) {
    expect((await adminRequest.post("/api/admin/draft-copy", { data: from(bad) })).status(), JSON.stringify(bad)).toBe(400);
  }
  const gone = await adminRequest.post("/api/admin/draft-copy", { data: from() });
  expect(gone.status()).toBe(404);
  expect((await gone.json()).error).toBe("That project isn't here anymore.");
});

test("the drafter works by topic when the address names a project that's gone, or no project at all", async ({ adminPage: page, fakes }) => {
  for (const [query, note] of [[`&project=${NO_ONE}`, 1], ["&project=nonsense", 1], ["", 0]] as const) {
    await page.goto(`/admin/content?tab=copy${query}`);
    await expect(page.getByText("That project isn't here anymore.")).toHaveCount(note);
    await expect(page.getByLabel("What to draft")).toHaveValue("");
  }
  await page.goto(`/admin/content?tab=copy&project=${NO_ONE}`);
  await page.getByLabel("What to draft").selectOption("journal");
  await page.getByLabel("Topic or brief").fill("Rain plans");
  await fakes.script({ replies: [JSON.stringify(POST)] });
  await page.getByRole("button", { name: DRAFT }).click();
  await expect(page.getByText(POST.title, { exact: true })).toBeVisible();
});

test.describe("from a project", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  const sharing = (over: Partial<SharingFields> = {}, names = { client: "avery", partner: "" }) => ({
    ...NOT_ASKED, answer: "yes", kids: "none", ...over, at: "2026-11-01T15:00:00.000Z", saw: {}, names,
  });
  // A wedding that's been delivered, with Avery's yes noted on it.
  const finished = async (request: APIRequestContext, tag: string, columns: Record<string, unknown> = {}, opts: NewProjectOptions = {}) => {
    const p = await newProject(request, tag, opts);
    await patchProject(p.id, {
      client_name: "Avery Lane",
      status: "delivered",
      event_date: "2026-06-06",
      online_sharing: sharing(),
      ...columns,
    });
    return p;
  };
  const open = async (page: Page, id: string) => {
    await page.goto(`/admin/content?tab=copy&project=${id}`);
    await expect(page.getByLabel("What to draft")).toHaveValue("journal");
  };
  const more = (page: Page) => page.locator("details").filter({ hasText: "More you can include" });
  const openMore = (page: Page) => more(page).locator("summary").click();
  const fact = (page: Page, name: string | RegExp) => page.getByRole("group", { name: "What the post can mention" }).getByRole("checkbox", { name });
  const draft = async (page: Page, fakes: { script: (s: { replies: string[] }) => Promise<void> }, post: Record<string, unknown> = POST) => {
    await fakes.script({ replies: [JSON.stringify(post)] });
    await page.getByRole("button", { name: DRAFT }).click();
    await expect(page.getByText(String(post.title), { exact: true })).toBeVisible();
  };
  // The button just pressed fades back first: halfway, its words are faint.
  const expectReadable = async (page: Page) => {
    await page.mouse.move(0, 0);
    await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished)));
    const scan = await new AxeBuilder({ page }).options({ runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] } }).include("#journal-post").analyze();
    expect(scan.violations.map((v) => `${v.id}: ${v.nodes[0].target}`)).toEqual([]);
  };
  const lastPrompt = async (fakes: { calls: (p: "ai") => Promise<FakeCall[]> }) => JSON.stringify(chats(await fakes.calls("ai")).at(-1)?.body ?? "");
  const logOf = async (id: string) =>
    ((await readProject(id, "status_history")).status_history as { note?: string; journal?: string }[]).filter((h) => h.journal);

  test("the link on a shot project opens the drafter, which sends the ticked facts and his lines, and notes the draft", async ({
    adminRequest,
    adminPage: page,
    fakes,
  }) => {
    const p = await finished(adminRequest, "Journal link", {
      locations: [{ label: "The Stone Barn", address: "12 Farm Lane, Leesburg, VA 20175" }],
      budget: "9,999",
      plan_summary: "Sparklers at ten",
      online_sharing: sharing({ client: true, answer: "limits", note: "Not the rings" }),
    });
    await page.goto(`/admin/projects/${p.id}`);
    await page.getByRole("link", { name: "Write a journal post" }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/content\\?tab=copy&project=${p.id}`));
    await expect(page.getByLabel("What to draft")).toHaveValue("journal");
    await expect(page.getByLabel("Topic or brief")).toHaveCount(0);

    // What's ticked at first, and what isn't.
    for (const name of ["Kind of session: Wedding", "Season and year: Summer 2026", "What you made: Photos"]) await expect(fact(page, name)).toBeChecked();
    for (const name of ["The place: The Stone Barn", "First name: Avery"]) await expect(fact(page, name)).not.toBeChecked();
    await expect(page.getByText("Not the rings")).toHaveCount(1);
    await expect(page.getByText(/Farm Lane|9,999/)).toHaveCount(0);

    // His lines are asked for before a draft can be made.
    await expect(page.getByRole("button", { name: DRAFT })).toBeDisabled();
    await page.getByLabel(HOW).fill("We laughed all through the portraits.");
    await fact(page, /Season and year/).uncheck();
    await page.getByLabel("Town").fill("Leesburg");
    await draft(page, fakes, { ...POST, body: "Avery laughed.\n\nIt was June 6." });
    const sent = await lastPrompt(fakes);
    for (const said of ["Kind of session: Wedding", "What you made: Photos", "Town or area: Leesburg", "We laughed all through the portraits."]) expect(sent).toContain(said);
    for (const kept of ["Summer 2026", "Stone Barn", "Farm Lane", "Avery", "Lane", "9,999", "Sparklers", "Not the rings", p.email, "June"]) expect(sent, kept).not.toContain(kept);

    // The check points at what wasn't ticked, and the limits show again.
    await expect(page.getByText("Check this before you post: it uses a name.")).toBeVisible();
    await expect(page.getByText("Check this before you post: it gives the day.")).toBeVisible();
    await expect(page.getByText("Add a cover photo in Studio.")).toBeVisible();
    await expect(page.getByText("Not the rings")).toHaveCount(2);
    await expect.poll(async () => richText(await editor(page, "Body"))).toBe("Avery laughed.\n\nIt was June 6.");

    expect(await logOf(p.id)).toMatchObject([{ note: `Drafted a journal post: "${POST.title}"`, journal: POST.title }]);
    await page.goto(`/admin/projects/${p.id}?tab=details`);
    await expect(page.getByRole("list", { name: "Activity" }).getByText(`Drafted a journal post: "${POST.title}"`)).toBeVisible();
    // Neither the client's page nor its answer holds any of it.
    await page.goto(`/admin/projects/${p.id}/client`);
    await expect(page.locator("main")).not.toContainText(/journal/i);
    expect(await page.content()).not.toContain(POST.title);
  });

  test("one thing ticked under More goes to the AI and the rest doesn't, and it stands in for his lines", async ({ adminRequest, adminPage: page, fakes }) => {
    const p = await finished(adminRequest, "Journal more", {
      plan_summary: "Portraits by the old mill",
      inquiry_message: "Call me on 202-555-0142, we met on a train",
      calls: { discovery: { notes: "Camera shy at first" } },
      questionnaire_snapshot: JSON.stringify({ vibe: "Loud and warm", anythingElse: "Our parents don't speak", plannerInfo: "Rosa, rosa@example.com" }),
    });
    await open(page, p.id);
    const list = more(page);
    await expect(list.getByText("Nothing ticked")).toBeVisible();
    await expect(list.getByText("Portraits by the old mill")).toBeHidden();
    await openMore(page);
    for (const box of await list.getByRole("checkbox").all()) await expect(box).not.toBeChecked();
    await expect(list.getByRole("heading", { level: 3 })).toHaveText(["The day", "Your notes", "Their answers", "What they wrote", "Think twice about these"]);
    await expect(list.getByText("Your form told them nothing here gets shared. Check with them first.")).toBeVisible();
    await expect(page.getByRole("button", { name: /tick all|select all/i })).toHaveCount(0);

    // A fact of the day says nothing of how it went.
    await list.getByRole("checkbox", { name: "The exact date" }).check();
    await expect(page.getByRole("button", { name: DRAFT })).toBeDisabled();
    await list.getByRole("checkbox", { name: "The exact date" }).uncheck();
    await list.getByRole("checkbox", { name: "The inquiry, from Avery" }).check();
    await expect(list.getByText("1 ticked")).toBeVisible();
    await draft(page, fakes);
    const sent = await lastPrompt(fakes);
    expect(sent).toContain("Call me on [phone], we met on a train");
    for (const kept of ["old mill", "Camera shy", "Loud and warm", "parents", "Rosa", "555-0142", "June 6"]) expect(sent, kept).not.toContain(kept);

    // Nothing is remembered for the next one.
    await open(page, p.id);
    await expect(more(page).getByText("Nothing ticked")).toBeVisible();
  });

  test("ticked words that changed while the page was open are refused, and the new ones show, unticked", async ({ adminRequest, adminPage: page, fakes }) => {
    const p = await finished(adminRequest, "Journal changed", { plan_summary: "Portraits by the old mill" });
    const moved = await finished(adminRequest, "Journal moved");
    const said = await addMessage(p.id, { direction: "in", body: "The lanterns were our favorite part" });
    await open(page, p.id);
    await openMore(page);
    await page.getByLabel(HOW).fill("It went well.");
    await more(page).getByRole("checkbox", { name: "The plan" }).check();
    await patchProject(p.id, { plan_summary: "Portraits at the new bridge" });
    await page.getByRole("button", { name: DRAFT }).click();
    await expect(page.getByText(POST_REFUSAL.changed)).toBeVisible();
    await expect(more(page).getByText("Portraits at the new bridge")).toBeVisible();
    await expect(more(page).getByRole("checkbox", { name: "The plan" })).not.toBeChecked();
    await expect(page.getByLabel(HOW)).toHaveValue("It went well.");
    expect(chats(await fakes.calls("ai"))).toEqual([]);

    // A message he has moved to another project since isn't this one's to use.
    await more(page).getByRole("checkbox", { name: /^From Avery/ }).check();
    await patchMessage(said, { project_id: moved.id });
    await page.getByRole("button", { name: DRAFT }).click();
    await expect(more(page).getByText("The lanterns were our favorite part")).toHaveCount(0);
    expect(chats(await fakes.calls("ai"))).toEqual([]);
    await draft(page, fakes);
    expect(await lastPrompt(fakes)).not.toMatch(/lanterns|new bridge/);
  });

  test("a no while the page is open: the draft is refused, the one on screen goes, and his lines stay", async ({ adminRequest, adminPage: page, fakes }) => {
    const p = await finished(adminRequest, "Journal no", { plan_summary: "Portraits by the old mill" });
    await open(page, p.id);
    await page.getByLabel(HOW).fill("It went well.");
    await draft(page, fakes);
    const asked = chats(await fakes.calls("ai")).length;
    await patchProject(p.id, { online_sharing: sharing({ answer: "no" }) });
    await page.getByRole("button", { name: DRAFT }).click();
    await expect(page.getByText("They asked to keep this one private.").first()).toBeVisible();
    await expect(page.getByRole("button", { name: DRAFT })).toHaveCount(0);
    await expect(page.getByText(POST.title, { exact: true })).toHaveCount(0);
    await expect(more(page)).toHaveCount(0);
    await expect(page.getByLabel(HOW)).toHaveValue("It went well.");
    expect(chats(await fakes.calls("ai"))).toHaveLength(asked);
    await expect(page.locator("#journal-post")).not.toContainText("old mill");
    await open(page, p.id);
    expect(await page.content()).not.toContain("old mill");
    // The page's own check isn't what holds it.
    const res = await adminRequest.post("/api/admin/draft-copy", { data: bare(p.id) });
    expect(res.status()).toBe(409);
  });

  test("each thing that stops a draft says why, and leads to where it's put right", async ({ adminRequest, adminPage: page }) => {
    const p = await finished(adminRequest, "Journal states", { plan_summary: "Portraits by the old mill" });
    const states: [Record<string, unknown>, string, string | undefined][] = [
      [{ online_sharing: null }, "You haven't noted whether they're OK with sharing. Add it on the project first.", "Open Sharing online"],
      [{ online_sharing: sharing(), event_date: shiftDay(studioToday(), { days: 3 }) }, "This one hasn't happened yet.", undefined],
      [{ event_date: "2026-06-06", status: "scheduled" }, "Move this one to Shot first.", "Open the project"],
      [{ status: "delivered", service_type: "newborn", online_sharing: sharing({ kids: "hide" }) }, "They asked to keep the kids out, and this session is about them.", "Open Sharing online"],
      [{ service_type: "weddings", questionnaire_snapshot: JSON.stringify({ sharingConsent: NO }) }, "There's a no or a limit on sharing to check with them. Tick it on the project once you have.", "Open Sharing online"],
    ];
    for (const [columns, line, fix] of states) {
      await patchProject(p.id, columns);
      await open(page, p.id);
      await expect(page.getByText(line)).toBeVisible();
      if (fix) await expect(page.getByRole("link", { name: fix })).toHaveAttribute("target", "_blank");
      await expect(page.getByRole("button", { name: DRAFT })).toHaveCount(0);
      expect(await page.content(), line).not.toContain("old mill");
    }
    await expect(page.getByText(NO)).toBeVisible();
    await page.goto(await page.getByRole("link", { name: "Open Sharing online" }).getAttribute("href").then((href) => href!));
    await expect(page.getByRole("group", { name: "Sharing online", exact: true })).toBeInViewport();

    // Lost or never booked, and the project offers no post.
    await patchProject(p.id, { status: "lost" });
    await page.goto(`/admin/projects/${p.id}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name: "Write a journal post" })).toHaveCount(0);
  });

  test("a project that can't be read leaves today's drafter", async ({ adminRequest, adminPage: page }) => {
    // An answer about sharing no save could store, which only this and the
    // project's Details read.
    const p = await finished(adminRequest, "Journal unread", { online_sharing: { ...sharing(), note: null } });
    await page.goto(`/admin/content?tab=copy&project=${p.id}`);
    await expect(page.getByText("Couldn't read that project.")).toBeVisible();
    await page.getByLabel("What to draft").selectOption("journal");
    await expect(page.getByLabel("Topic or brief")).toBeVisible();
    const res = await adminRequest.post("/api/admin/draft-copy", { data: bare(p.id) });
    expect(res.status()).toBe(503);
  });

  test("a session of a booking lists its own messages alone, and waits for the booking's proposal", async ({ adminRequest, adminPage: page }) => {
    const email = stampedAddress("journal booking");
    const wedding = await finished(adminRequest, "Journal booking", {}, { email });
    const other = await finished(adminRequest, "Journal booking", { service_type: "engagements-couples", event_date: "2026-03-07" }, { email });
    await newBooking(adminRequest, [wedding, other], "Avery's secret booking name");
    await addMessage(wedding.id, { direction: "in", body: "About the wedding itself" });
    await addMessage(other.id, { direction: "in", body: "About the engagement alone" });
    await open(page, wedding.id);
    await openMore(page);
    await expect(more(page).getByText("About the wedding itself")).toBeVisible();
    expect(await page.content()).not.toMatch(/About the engagement alone|secret booking name/);

    await patchProject(other.id, { package: "Surprise Proposal", event_date: shiftDay(studioToday(), { days: 3 }), status: "scheduled" });
    await open(page, wedding.id);
    await expect(page.getByText("The proposal hasn't happened yet.")).toBeVisible();
    await patchProject(other.id, { event_date: "2026-03-07" });
    await open(page, wedding.id);
    await expect(page.getByText("Move the proposal to Shot first.")).toBeVisible();
  });

  test("what stopped a draft is put right beside the page, and Check again reads it afresh with his lines still there", async ({ adminRequest, adminPage: page, fakes }) => {
    const p = await finished(adminRequest, "Journal beside");
    await open(page, p.id);
    await page.getByLabel(HOW).fill("It poured, and they ran out into it.");
    await patchProject(p.id, { questionnaire_snapshot: JSON.stringify({ sharingConsent: NO }) });
    await page.getByRole("button", { name: DRAFT }).click();
    await expect(page.getByText(/^There's a no or a limit on sharing/)).toBeVisible();
    const [beside] = await Promise.all([page.context().waitForEvent("page"), page.getByRole("link", { name: "Open Sharing online" }).click()]);
    await expect(page.getByLabel(HOW)).toHaveValue("It poured, and they ran out into it.");
    // Read again with nothing put right, it says so, and another reason is read out.
    await page.getByRole("button", { name: "Check again" }).click();
    await expect(page.getByText("Nothing has changed yet.")).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: /^There's a no or a limit on sharing/ })).toBeVisible();
    // He says he has checked with them, in the tab that opened.
    await beside.getByLabel("They wrote this. I\u2019ve checked with them.").check();
    await beside.getByRole("button", { name: "Save changes" }).click();
    await expect(beside.getByText("You\u2019ve checked this with them.")).toBeVisible();
    await beside.close();
    await page.getByRole("button", { name: "Check again" }).focus();
    await page.keyboard.press("Enter");
    // The button is gone once it's ready, so the focus goes to what's there now.
    await expect(page.getByRole("heading", { name: "What the post can mention" })).toBeFocused();
    await expect(page.getByRole("button", { name: DRAFT })).toBeEnabled();
    await expect(page.getByLabel(HOW)).toHaveValue("It poured, and they ran out into it.");
    await draft(page, fakes);
  });

  test("a post starts from a finished project picked here, by keyboard too, and a change asks first once something is typed", async ({ adminRequest, adminPage: page }) => {
    const stamp = Date.now();
    const name = (what: string) => `E2E ${what} ${stamp}`;
    const [first, second, coming, lost] = await Promise.all([
      finished(adminRequest, "Journal pick", { project_name: name("First"), event_date: "2026-04-04" }),
      finished(adminRequest, "Journal pick", { project_name: name("Second"), event_date: "2026-05-05", online_sharing: null }),
      finished(adminRequest, "Journal pick", { project_name: name("Coming"), event_date: shiftDay(studioToday(), { days: 5 }) }),
      finished(adminRequest, "Journal pick", { project_name: name("Lost"), status: "lost" }),
    ]);
    void [coming, lost];
    await page.goto("/admin/content?tab=copy");
    await expect(page.getByLabel(PICKER)).toHaveCount(0);
    await page.getByLabel("What to draft").selectOption("journal");
    const picker = page.getByLabel(PICKER);
    await expect(picker).toHaveValue("");
    const mine = (await picker.locator("option").allTextContents()).filter((o) => o.includes(String(stamp)));
    // The newest shoot first, whether or not they're OK with a post yet.
    expect(mine).toEqual([name("Second"), name("First")]);

    await picker.selectOption(name("First"));
    await expect(page).toHaveURL(new RegExp(`project=${first.id}$`));
    await expect(page.getByLabel(HOW)).toBeVisible();
    await expect(picker).toHaveValue(first.id);
    await expect(picker).toBeFocused();

    // With something typed, another one asks, and staying keeps it.
    await page.getByLabel(HOW).fill("It went well.");
    page.once("dialog", (d) => d.dismiss());
    await picker.selectOption(name("Second"));
    await expect(picker).toHaveValue(first.id);
    await expect(page.getByLabel(HOW)).toHaveValue("It went well.");
    // What's being drafted can change and come back with what he typed.
    await page.getByLabel("What to draft").selectOption("service:weddings");
    await expect(page.getByLabel(HOW)).toHaveCount(0);
    await page.getByLabel("What to draft").selectOption("journal");
    await expect(page.getByLabel(HOW)).toHaveValue("It went well.");
    page.once("dialog", (d) => d.accept());
    await picker.selectOption(name("Second"));
    await expect(page.getByText(/^You haven't noted whether they're OK/)).toBeVisible();
    expect(new URL(page.url()).searchParams.get("project")).toBe(second.id);
    // Back to a topic, with nothing typed to ask about: a post is still what's
    // being drafted, and the list has the focus.
    await picker.selectOption("None, from a topic");
    await expect(page).toHaveURL(/\/admin\/content\?tab=copy$/);
    await expect(page.getByLabel("What to draft")).toHaveValue("journal");
    await expect(page.getByLabel("Topic or brief")).toBeVisible();
    await expect(picker).toHaveValue("");
    await expect(picker).toBeFocused();
  });

  test("two clients' sessions of one name are told apart in the list and once picked", async ({ adminRequest, adminPage: page }) => {
    const tag = Date.now();
    const cake = (who: string) => finished(adminRequest, "Journal cake", { project_name: "1-year cake smash", client_name: `${who} E2E${tag}`, service_type: "cultural-milestones", online_sharing: sharing({ kids: "show" }) });
    const [dana] = await Promise.all([cake("Dana"), cake("Marcus")]);
    await page.goto("/admin/content?tab=copy");
    await page.getByLabel("What to draft").selectOption("journal");
    const mine = (await page.getByLabel(PICKER).locator("option").allTextContents()).filter((o) => o.includes(`E2E${tag}`));
    expect(mine.sort()).toEqual(["Dana", "Marcus"].map((who) => `1-year cake smash \u00b7 ${who} E2E${tag}`));
    await page.getByLabel(PICKER).selectOption(mine[0]);
    await expect(page.getByRole("link", { name: mine[0] })).toHaveAttribute("href", `/admin/projects/${dana.id}`);
  });

  test("his edits to a draft are never lost without asking", async ({ adminRequest, adminPage: page, fakes }) => {
    const email = stampedAddress("journal edits");
    const wedding = await finished(adminRequest, "Journal edits", { plan_summary: "Ines, Mia, Rose, Leo, Dana, Marcus, Noah and Theo" }, { email });
    const engagement = await finished(adminRequest, "Journal edits", { service_type: "engagements-couples", event_date: "2026-03-07", online_sharing: null }, { email });
    await newBooking(adminRequest, [wedding, engagement], "Their booking");
    await open(page, wedding.id);
    await page.getByLabel(HOW).fill("It poured.");
    await openMore(page);
    await more(page).getByRole("checkbox", { name: "The plan" }).check();
    const names = ["Ines", "Mia", "Rose", "Leo", "Dana", "Marcus", "Noah", "Theo"];
    await draft(page, fakes, { ...POST, body: `With ${names.join(", with ")}.` });
    // Every name the check found, however many.
    await expect(page.getByText(` Look for: ${names.join("; ")}`)).toBeVisible();
    const body = await editor(page, "Body");
    const MINE = "My own ending.";
    await appendRich(body, MINE);
    await expect.poll(() => richText(body)).toContain(MINE);

    const asks: string[] = [];
    let answer = false;
    page.on("dialog", (d) => {
      asks.push(d.type() === "beforeunload" ? "leaving" : d.message());
      return answer ? d.accept() : d.dismiss();
    });
    // The whole booking isn't ready, so nothing of this draft shows there, and it's
    // here again on the way back, with nothing to ask.
    const scope = page.getByRole("group", { name: "How much of the booking" });
    await scope.getByRole("button", { name: "All 2 sessions" }).click();
    await expect(page.getByText(/You haven't noted whether they're OK with sharing/)).toBeVisible();
    await expect(page.getByText(POST.title, { exact: true })).toHaveCount(0);
    await expect(page.getByText("Your draft about this session is kept for when you switch back.")).toBeVisible();
    await scope.getByRole("button", { name: "This session" }).click();
    await expect.poll(async () => richText(await editor(page, "Body"))).toContain(MINE);
    // Ready, it still isn't shown as if it were about them both.
    await patchProject(engagement.id, { online_sharing: sharing() });
    await scope.getByRole("button", { name: "All 2 sessions" }).click();
    await expect(page.getByText(/Say which session each was at\./)).toBeVisible();
    await expect(page.getByText(POST.title, { exact: true })).toHaveCount(0);
    await scope.getByRole("button", { name: "This session" }).click();
    // Another part of the hub, and back.
    await page.getByRole("link", { name: "Projects", exact: true }).first().click();
    await expect(page).toHaveURL(/\/admin\/projects/);
    await page.goBack();
    await expect.poll(async () => richText(await editor(page, "Body"))).toContain(MINE);
    expect(asks).toEqual([]);

    // A new draft, another project and a reload each ask, and staying keeps it.
    await page.getByLabel(HOW).fill("It poured again.");
    await page.getByRole("button", { name: DRAFT }).click();
    await expect.poll(() => asks).toEqual(["Draft it again? Your edits to this one go."]);
    await page.getByLabel(PICKER).selectOption("None, from a topic");
    await expect.poll(() => asks.length).toBe(2);
    await page.evaluate(() => void setTimeout(() => location.reload()));
    await expect.poll(() => asks.at(-1)).toBe("leaving");
    expect(await richText(await editor(page, "Body"))).toContain(MINE);
    // Once he has copied it, there's nothing to lose by closing the tab.
    const holds = () => page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
    expect(await holds()).toBe(true);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByRole("button", { name: "Copy Body", exact: true }).click();
    await expect(page.getByRole("button", { name: "Copied Body", exact: true })).toBeVisible();
    expect(await holds()).toBe(false);
    // Said yes to, the new one takes its place.
    answer = true;
    await draft(page, fakes, { ...POST, title: "The second go" });
    await expect.poll(async () => richText(await editor(page, "Body"))).toBe("One.\n\nTwo.");
    // Unedited, it's replaced without a word.
    const before = asks.length;
    await draft(page, fakes, { ...POST, title: "The third go" });
    expect(asks).toHaveLength(before);
  });

  test("a whole booking: every session passes or the one that doesn't is named, and the draft is noted on each", async ({ adminRequest, adminPage: page, fakes }) => {
    const email = stampedAddress("journal whole");
    const wedding = await finished(adminRequest, "Journal whole", { plan_summary: "Sparklers at ten" }, { email });
    const engagement = await finished(adminRequest, "Journal whole", { service_type: "engagements-couples", event_date: "2026-03-07", plan_summary: "Cherry trees", online_sharing: null }, { email });
    const film = await finished(adminRequest, "Journal whole", { service_type: "wedding-films", package: "Cinematic" }, { email });
    await newBooking(adminRequest, [wedding, engagement, film], "Avery's secret booking name");
    await addMessage(engagement.id, { direction: "in", body: "The blossoms were everything", sentAt: "2026-03-09T15:00:00Z" });
    await open(page, wedding.id);
    const scope = page.getByRole("group", { name: "How much of the booking" });
    await expect(scope.getByRole("button", { name: "This session" })).toHaveAttribute("aria-pressed", "true");
    // About one session, the others are nowhere on the page.
    expect(await page.content()).not.toMatch(/Cherry trees|blossoms|secret booking name/);
    await page.getByLabel(HOW).fill("Three good days.");
    await scope.getByRole("button", { name: "All 3 sessions" }).click();
    await expect(page.getByText("Engagement on 3/7/2026: You haven't noted whether they're OK with sharing. Add it on the project first.")).toBeVisible();
    await expect(page.getByRole("button", { name: DRAFT })).toHaveCount(0);
    await expect(page.locator("#journal-post")).not.toContainText(/Cherry trees|Sparklers/);
    await expect(page.getByLabel(HOW)).toHaveValue("Three good days.");

    await patchProject(engagement.id, { online_sharing: sharing() });
    await page.getByRole("button", { name: "Check again" }).click();
    const first = page.getByRole("group", { name: "Engagement on 3/7/2026" });
    await expect(first.getByRole("checkbox", { name: "Kind of session: Engagement" })).toBeChecked();
    await expect(page.getByRole("group", { name: "Wedding Film on 6/6/2026" }).getByRole("checkbox", { name: "What you made: Wedding film" })).toBeChecked();
    await first.getByText("More you can include").click();
    await first.getByRole("checkbox", { name: /^From Avery/ }).check();
    await first.getByLabel("Town").fill("Washington");
    await draft(page, fakes);
    const sent = await lastPrompt(fakes);
    for (const said of ["about 3 sessions you did", "SESSION 1, the facts:", "Kind of session: Engagement", "Town or area: Washington", "The blossoms were everything", "SESSION 3, the facts:", "Three good days."]) expect(sent).toContain(said);
    expect(sent).not.toMatch(/Cherry trees|Sparklers|secret booking name|Avery/);
    for (const p of [wedding, engagement, film]) expect(await logOf(p.id), p.id).toMatchObject([{ journal: POST.title }]);

    // With every session open, on a phone and with the text at twice its size.
    await expectReadable(page);
    await expectFitsPhone(page);
    const twice = await page.addStyleTag({ content: "html { font-size: 200% !important }" });
    await expectFitsPhone(page);
    await twice.evaluate((style) => (style as HTMLElement).remove());

    // This session again keeps what's typed, and signing in keeps the choice.
    await expect(page).toHaveURL(/sessions=all/);
    await scope.getByRole("button", { name: "This session" }).click();
    await expect(page.getByRole("group", { name: "What the post can mention" })).toBeVisible();
    await expect(page.getByLabel(HOW)).toHaveValue("Three good days.");
    // One that hasn't happened yet stops them all.
    await patchProject(film.id, { event_date: shiftDay(studioToday(), { days: 9 }) });
    await scope.getByRole("button", { name: "All 3 sessions" }).click();
    await expect(page.getByText(/^Wedding Film on .*: This one hasn't happened yet\.$/)).toBeVisible();
    const res = await adminRequest.post("/api/admin/draft-copy", {
      data: { ...bare(wedding.id), all: true, sessions: [wedding, engagement, film].map(({ id }) => ({ id, facts: [], more: [] })) },
    });
    expect(res.status()).toBe(409);
    expect((await res.json()).error).toMatch(/^Wedding Film on .*: This one hasn't happened yet\.$/);
  });

  test("a no lists the drafts made from the project, as he picks it, on the project and in the alert that brought it", async ({
    adminRequest,
    adminPage: page,
    keyless,
    fakes,
  }) => {
    const p = await finished(adminRequest, "Journal take down");
    await fakes.script({ replies: [JSON.stringify(POST)] });
    const made = await adminRequest.post("/api/admin/draft-copy", { data: bare(p.id) });
    expect(await made.json()).toMatchObject({ ok: true, drafted: true, noted: true, flags: [] });

    const down = "If one of these is posted, take it down in Studio within 14 days.";
    await page.goto(`/admin/projects/${p.id}?tab=details`);
    const part = page.getByRole("group", { name: "Sharing online", exact: true });
    await expect(part.getByText(down)).toHaveCount(0);
    await part.getByLabel("Are they OK with a journal post about this?").selectOption("No");
    await expect(part.getByText(`"${POST.title}", drafted `)).toBeVisible();
    await expect(part.getByText(down)).toBeVisible();

    // Their own no, on their form.
    const form = completeQuestionnaire("weddings", p.id, { fullName: "Avery Lane", email: p.email, partnerFullName: "Sam Reed", sharingConsent: NO }, formKeyFor(p.id));
    const sent = await keyless.post("/api/questionnaire", { data: form });
    expect(sent.status(), await sent.text()).toBe(200);
    const alert = textOf(await lastAlert(fakes));
    expect(alert).toContain(`Journal posts drafted from this project: "${POST.title}", drafted `);
    expect(alert).toContain(down);
    await page.goto(`/admin/projects/${p.id}?tab=details`);
    await expect(part.getByLabel("Are they OK with a journal post about this?")).toHaveValue("yes");
    await expect(part.getByText(down)).toBeVisible();
    // A no that's waiting for review lists them too, on the project and in its
    // alert.
    await patchProject(p.id, { questionnaire_snapshot: null, online_sharing: sharing() });
    await page.goto(`/admin/projects/${p.id}?tab=details`);
    await expect(part.getByText(down)).toHaveCount(0);
    await patchProject(p.id, { questionnaire_snapshot: JSON.stringify({ vibe: "Loud" }) });
    const keylessSend = await keyless.post("/api/questionnaire", { data: { ...form, key: undefined } });
    expect(keylessSend.status(), await keylessSend.text()).toBe(200);
    const held = await lastAlert(fakes);
    expect(String(held?.body?.subject)).toContain("[Held for review]");
    expect(textOf(held)).toContain(down);
    await page.goto(`/admin/projects/${p.id}?tab=details`);
    await expect(part.getByText("Read the answers waiting on this project first.")).toBeVisible();
    await expect(part.getByText(down)).toBeVisible();
    // Never in what the client is sent.
    const others = (await fakes.calls("resend")).filter((c) => [c.body?.to].flat().includes(p.email));
    expect(JSON.stringify(others)).not.toContain(POST.title);
  });

  test("on a phone, with the text at twice its size, and by keyboard, with nothing for a scan to find", async ({ adminRequest, adminPage: page, fakes }) => {
    const p = await finished(adminRequest, "Journal phone", {
      locations: [{ label: `The ${"Stone".repeat(12)} Barn` }],
      plan_summary: `Lanterns ${"along-the-river-".repeat(8)} and dancing`,
      questionnaire_snapshot: JSON.stringify({ vibe: "Loud", anythingElse: "Quiet corners" }),
      online_sharing: sharing({ answer: "limits", note: "Only the evening" }),
    });
    await open(page, p.id);
    await more(page).locator("summary").focus();
    await page.keyboard.press("Enter");
    const plan = more(page).getByRole("checkbox", { name: "The plan" });
    await plan.focus();
    await page.keyboard.press("Space");
    await expect(plan).toBeChecked();
    await expect(plan).toHaveAccessibleDescription(/^Lanterns/);
    await draft(page, fakes, { ...POST, body: "Avery laughed." });
    await editor(page, "Body");
    await expectFitsPhone(page);
    // What's pressed is 44px at the least.
    for (const row of [fact(page, /Kind of session/), plan]) {
      const box = await row.locator("xpath=ancestor::label").boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
    }
    await expectReadable(page);
    await page.addStyleTag({ content: "html { font-size: 200% !important }" });
    await expectFitsPhone(page);
  });
});
