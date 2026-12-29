import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { engagementAndWedding } from "./support/bookings";
import { expectFitsScreen } from "./support/page-width";
import { PHONE } from "./support/phone";
import { goldEdged } from "./support/portal";
import { addMessage, freeDay, newProject, patchProject, seedPlan } from "./support/test-store";
import { boardLine, boardLists, matchesSearch, type BoardRecord } from "../../src/lib/board";
import { formatEventDate, formatHumanDate, shiftDay, studioToday } from "../../src/lib/field-format";
import type { TodayRow } from "../../src/lib/today";

// The hub's projects page under Today, and the top of a project with its
// Overview: which list a project stands in, what its line says, what a search
// finds, and how the parts are laid out. Today's own rules are in today.spec.ts,
// and what the rest of a project's tabs do in project-page.spec.ts.

// ── Which list, and where ──

const TODAY = "2026-12-28";
const record = (id: string, over: Omit<Partial<BoardRecord>, "status"> & { status?: string } = {}): BoardRecord =>
  ({ id, clientName: id, serviceType: "weddings", status: "new-inquiry", ...over }) as BoardRecord;
const idsIn = (records: BoardRecord[]) =>
  Object.fromEntries(boardLists(records, TODAY).map((l) => [l.title, l.records.map((r) => r.id)]));

test("each project stands in one list: booked and in production by day, a lead with a day ahead first, and what's finished apart", () => {
  // Given newest activity first, as the store gives them.
  expect(
    idsIn([
      record("later lead", { eventDate: "2027-10-02" }),
      record("undated lead", { status: "responded" }),
      record("lead whose day passed", { status: "proposal-sent", eventDate: "2026-11-01" }),
      record("sooner lead", { eventDate: "2027-06-02", status: "in-conversation" }),
      record("undated booked", { status: "booked", eventDate: "Fall 2027" }),
      record("may", { status: "planning", eventDate: "May 21, 2027" }),
      record("january", { status: "scheduled", eventDate: "2027-01-09" }),
      record("passed", { status: "contract-signed", eventDate: "2026-12-01" }),
      record("edited", { status: "editing", eventDate: "2026-11-28" }),
      record("shot", { status: "shot", eventDate: "2026-10-28" }),
      record("delivered", { status: "delivered" }),
      record("done", { status: "complete" }),
      record("lost", { status: "lost" }),
      record("from another day", { status: "on-hold" }),
      record("with no status", { status: undefined }),
    ]),
  ).toEqual({
    Booked: ["passed", "january", "may", "undated booked"],
    "In production": ["shot", "edited"],
    Leads: ["sooner lead", "later lead", "undated lead", "lead whose day passed"],
    Delivered: ["delivered"],
    Finished: ["done", "lost"],
    Other: ["from another day", "with no status"],
  });
  expect(boardLists([], TODAY)).toEqual([]);
});

// ── What a line says ──

const todays = (projectId: string, rule: TodayRow["rule"], reason: string): TodayRow => ({
  projectId,
  projectName: projectId,
  rule,
  key: rule,
  reason,
  due: TODAY,
  action: { label: "Open", href: "/" },
});

test("what's next is why it's in Today, else its follow-up, else the date hold, and never a guess", () => {
  const held = { status: "proposal-sent", holdUntil: "2027-01-15" };
  const followUp = { followUpAt: "2027-01-04", followUpNote: "Check the questionnaire" };
  const next = (r: BoardRecord, rows: TodayRow[] = []) => {
    const line = boardLine(r, rows, TODAY);
    return [line.next, !!line.onToday];
  };
  expect(next(record("a", { ...held, ...followUp }), [todays("b", "hold", "Not this one"), todays("a", "invoice", "Balance due today"), todays("a", "hold", "Later in the list")])).toEqual([
    "Balance due today",
    true,
  ]);
  expect(next(record("a", { ...held, ...followUp }))).toEqual(["Follow up Jan 4, 2027: Check the questionnaire", false]);
  expect(next(record("a", held))).toEqual(["Date held until Jan 15, 2027", false]);
  expect(next(record("a", { ...held, holdUntil: "2026-12-01" }))).toEqual([undefined, false]);
  expect(next(record("a", { status: "booked", eventDate: "2027-05-21" }))).toEqual([undefined, false]);
});

test("a line has the day, what it is, its booking, and who wrote last unless what's next says so", () => {
  const wrote = { lastInAt: "2026-12-27T15:00:00Z", lastOutAt: "2026-12-20T15:00:00Z" };
  const r = record("Avery", { status: "contract-signed", eventDate: "2027-05-21", ...wrote });
  expect(boardLine(r, [], TODAY)).toEqual({
    id: "Avery",
    date: "May 21, 2027",
    name: "Avery's Wedding on 5/21/2027",
    booking: undefined,
    kind: "Wedding, Contract signed",
    contact: "Client wrote yesterday, you 8 days ago",
  });
  expect(boardLine(r, [todays("Avery", "reply", "Avery wrote yesterday, not answered yet")], TODAY).contact).toBeUndefined();
  for (const rule of ["invoice", "inquiry"] as const) {
    expect(boardLine(r, [todays("Avery", rule, "Balance due today")], TODAY).contact, rule).toBe("Client wrote yesterday, you 8 days ago");
  }
  expect(boardLine(record("x", { eventDate: undefined, serviceType: undefined, status: "responded" }), [], TODAY)).toMatchObject({
    date: "No date",
    kind: "Responded",
  });
  // A group older code made has its name too, and one alone has none.
  expect(boardLine(record("x", { rawGroup: true, bundleLabel: "The Lanes" }), [], TODAY).booking).toBe("The Lanes");
  expect(boardLine(record("x", { bundleLabel: "The Lanes" }), [], TODAY).booking).toBeUndefined();
});

test("a search finds every word, in any order, in the people, the names, the kind, the booking and the places", () => {
  const r = record("a", {
    clientName: "Avery Lane",
    email: "avery@example.com",
    partnerName: "Sam Rivera",
    partnerEmail: "sam@example.com",
    ccEmails: ["planner@venue.test"],
    projectName: "The big day",
    serviceType: "engagements-couples",
    locations: [{ label: "Stone Barn", address: "1 Farm Rd, Leesburg" }, { address: "Riverside Park" }],
    rawGroup: true,
    bundleLabel: "Wedding + Engagement",
  });
  for (const words of ["avery", "LANE avery", "sam@example.com", "rivera big", "planner@venue", "stone barn", "leesburg engagement", "riverside", "couples", "wedding", "  "]) {
    expect(matchesSearch(r, words), words).toBe(true);
  }
  for (const words of ["avery maternity", "barnstone", "quinn"]) expect(matchesSearch(r, words), words).toBe(false);
});

// ── The pages ──

test.describe("with the test store", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  const lineOf = (page: Page, id: string) => page.locator(`li > a[href="/admin/projects/${id}"]`);
  // The page itself is a section around these.
  const listed = (page: Page, title: string) => page.locator("section section").filter({ has: page.getByRole("heading", { name: new RegExp(`^${title} \\d+$`) }) });
  const at = async (el: Locator) => (await el.boundingBox())!;

  test("each session of a booking has its own line on its own day, and a search finds a place, with Today left whole", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const stamp = `Mill${Date.now()}`;
    const b = await engagementAndWedding(adminRequest, `hub ${stamp}`, {
      label: `The ${stamp} booking`,
      engagement: { status: "booked", locations: [{ label: `${stamp} Park` }] },
      wedding: { status: "planning", follow_up_at: shiftDay(studioToday(), { days: 9 }), follow_up_note: "Check in" },
    });
    await page.goto(`/admin/projects?q=${stamp.toLowerCase()}+booking`);
    await expect(page.getByText(/^2 of \d+ projects$/)).toBeVisible();
    const booked = listed(page, "Booked");
    await expect(booked.getByRole("link")).toHaveCount(2);
    // The engagement is the sooner.
    expect(await booked.getByRole("link").evaluateAll((all) => all.map((a) => a.getAttribute("href")))).toEqual([
      `/admin/projects/${b.engagement.id}`,
      `/admin/projects/${b.wedding.id}`,
    ]);
    const wedding = lineOf(page, b.wedding.id);
    await expect(wedding).toContainText(`The ${stamp} booking`);
    await expect(wedding).toContainText("Wedding, Planning");
    await expect(wedding).toContainText(formatEventDate(b.wedding.day, { month: "short" }));
    await expect(wedding).toContainText(`Follow up ${formatHumanDate(shiftDay(studioToday(), { days: 9 }), { month: "short" })}: Check in`);
    await expect(page.getByRole("region", { name: "Today" })).toBeVisible();
    expect(await goldEdged(page)).toEqual([expect.stringMatching(/^Today /)]);

    await page.goto(`/admin/projects?q=${stamp}+park`);
    await expect(page.getByRole("main").locator('li > a[href^="/admin/projects/"]').filter({ hasText: stamp })).toHaveCount(1);
    await page.goto(`/admin/projects?q=nothing-is-called-this`);
    await expect(page.getByText("No projects match your search.")).toBeVisible();
    await page.getByRole("link", { name: "Clear it" }).click();
    await expect(page.getByLabel("Search projects")).toHaveValue("");
  });

  test("Ask answers in the same lines as the lists", async ({ adminRequest, adminPage: page, fakes }) => {
    const stamp = Date.now();
    const p = await newProject(adminRequest, `Hub ask ${stamp}`, { eventDate: freeDay() });
    await patchProject(p.id, { status: "contract-signed" });
    await fakes.script({ replies: [JSON.stringify({ text: `ask ${stamp}`, summary: "Projects by that name" })] });
    await page.goto("/admin/projects");
    const ask = page.getByRole("button", { name: "Ask", exact: true });
    await expect(async () => {
      await page.getByLabel("Search projects").fill(`the one called ${stamp}`);
      await expect(ask).toBeEnabled({ timeout: 1_000 });
    }).toPass();
    await ask.click();
    await expect(page.getByRole("status").filter({ hasText: "1 project · Projects by that name" })).toBeVisible();
    // Once in Ask's answer, and once in its list.
    const lines = lineOf(page, p.id);
    await expect(lines).toHaveCount(2);
    expect(await lines.first().innerText()).toBe(await lines.last().innerText());
  });

  test("the status and the follow-up are one line on every tab but the Overview, and Change opens both controls there", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const p = await newProject(adminRequest, "Hub standing", { eventDate: freeDay() });
    const late = shiftDay(studioToday(), { days: -2 });
    await patchProject(p.id, { status: "booked", follow_up_at: late, follow_up_note: "Check the questionnaire." });
    const line = page.getByText(/^Status: /);
    await page.goto(`/admin/projects/${p.id}`);
    await expect(page.getByRole("heading", { name: "Status and follow-up" })).toBeVisible();
    await expect(line).toHaveCount(0);

    for (const tab of ["call", "messages", "links", "details"]) {
      await page.goto(`/admin/projects/${p.id}?tab=${tab}`);
      await expect(line, tab).toHaveText(`Status: Booked. Follow-up ${formatHumanDate(late)}: Check the questionnaire. Overdue.`);
      await expect(page.getByLabel("Status", { exact: true }), tab).toBeHidden();
    }
    // Red is for what's late alone.
    const red = await page.getByText("Overdue.", { exact: true }).evaluate((el) => getComputedStyle(el).color);
    expect(red).not.toBe(await line.evaluate((el) => getComputedStyle(el).color));

    const change = page.getByRole("button", { name: "Change status and follow-up" });
    await expect(async () => {
      if (await change.count()) await change.click({ timeout: 1_000 });
      await expect(page.getByLabel("Status", { exact: true })).toBeVisible({ timeout: 1_000 });
    }).toPass();
    await page.getByLabel("Status", { exact: true }).selectOption("planning");
    // A pick that isn't saved, and a note half written, are there on the
    // Overview too, and back here.
    await page.getByRole("button", { name: "Change", exact: true }).click();
    await page.getByLabel("What for (optional)").fill("Ask about the barn");
    const tabs = page.getByRole("navigation", { name: "Project" });
    await tabs.getByRole("link", { name: "Overview" }).click();
    await expect(page.getByRole("heading", { name: "Status and follow-up" })).toBeVisible();
    await expect(page.getByLabel("Status", { exact: true })).toHaveValue("planning");
    await expect(page.getByLabel("What for (optional)")).toHaveValue("Ask about the barn");
    await tabs.getByRole("link", { name: "Details" }).click();
    await change.click();
    await expect(page.getByLabel("What for (optional)")).toHaveValue("Ask about the barn");
    await page.getByRole("button", { name: "Cancel", exact: true }).last().click();
    await page.getByRole("button", { name: "Save status" }).click();
    await expect(line).toContainText("Status: Planning.");
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    await expect(line).toHaveText("Status: Planning. No follow-up.");
  });

  test("the Overview has the latest message, cut short, beside the status, and the plan under it", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const p = await newProject(adminRequest, "Hub overview", { eventDate: freeDay() });
    await patchProject(p.id, { status: "contract-signed", inquiry_message: "We'd love photos of our day." });
    await page.goto(`/admin/projects/${p.id}`);
    await expect(page.getByRole("heading", { name: "Latest message" })).toHaveCount(0);
    await expect(page.getByText("No plan yet.")).toBeVisible();

    await seedPlan(p.id, { html: "<p>First look at <strong>two</strong>.</p>" });
    await addMessage(p.id, { direction: "out", body: "An older one.", sentAt: new Date(Date.now() - 86_400_000).toISOString() });
    await addMessage(p.id, { direction: "in", body: `Could we start earlier? ${"There is a lot to say about it. ".repeat(40)}` });
    // Neither a held email nor an automatic one is the latest.
    await addMessage(p.id, { direction: "in", status: "unverified", body: "HELD-SENTINEL" });
    await addMessage(p.id, { direction: "out", kind: "confirmation", body: "AUTOMATIC-SENTINEL" });
    await page.reload();
    const latest = page.locator("section section").filter({ has: page.getByRole("heading", { name: "Latest message" }) });
    await expect(latest).toContainText(`${p.name}`);
    await expect(latest).toContainText("Could we start earlier?");
    await expect(page.getByRole("main")).not.toContainText("SENTINEL");
    const words = latest.locator("p").filter({ hasText: "Could we start earlier?" });
    const [height, lineHeight] = await words.evaluate((el) => [el.clientHeight, parseFloat(getComputedStyle(el).lineHeight)]);
    expect(Math.round(height / lineHeight)).toBe(4);
    await expect(latest.getByRole("link", { name: "All messages" })).toHaveAttribute("href", `/admin/projects/${p.id}?tab=messages`);
    await expect(latest.getByRole("link", { name: "Reply" })).toHaveAttribute("href", `/admin/projects/${p.id}?tab=messages#compose`);
    await expect(page.locator("strong", { hasText: "two" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Edit the plan" })).toHaveAttribute("href", `/admin/projects/${p.id}?tab=details#plan-summary`);

    // Beside each other on a computer. On a phone the status comes right after
    // the message, and the plan after the checklist.
    const heading = (name: string) => page.getByRole("heading", { name, exact: true });
    const [message, status, plan] = [await at(heading("Latest message")), await at(heading("Status and follow-up")), await at(heading("The plan"))];
    expect(status.x).toBeGreaterThan(message.x + message.width);
    expect(Math.abs(status.y - message.y)).toBeLessThanOrEqual(1);
    expect(plan.x).toBe(message.x);
    expect(await goldEdged(page)).toEqual([expect.stringMatching(/^Next step /)]);
    await page.setViewportSize(PHONE);
    const order = ["Latest message", "Status and follow-up", "Toward the shoot", "The plan"];
    const tops = await Promise.all(order.map(async (name) => (await at(heading(name))).y));
    expect([...tops].sort((a, b) => a - b)).toEqual(tops);
    // The five tabs stand on one row.
    const tabs = await page.getByRole("navigation", { name: "Project" }).getByRole("link").all();
    expect(tabs).toHaveLength(5);
    expect(new Set(await Promise.all(tabs.map(async (t) => Math.round((await at(t)).y)))).size).toBe(1);
    // Edit opens the form at the plan, under the header.
    await page.getByRole("link", { name: "Edit the plan" }).click();
    await expect(page.locator("#a-plan-label")).toBeInViewport();
  });

  test("the Overview never says answers haven't come back while some wait for review, and its columns start level with nothing at the left's top", async ({
    adminRequest,
    adminPage: page,
  }) => {
    const p = await newProject(adminRequest, "Hub held answers", { eventDate: freeDay() });
    await patchProject(p.id, { status: "booked" });
    const none = page.getByText("The questionnaire hasn’t come back yet.");
    await page.goto(`/admin/projects/${p.id}`);
    await expect(none).toBeVisible();
    const top = async (name: string) => (await at(page.getByRole("heading", { name, exact: true }))).y;
    expect(Math.abs((await top("The plan")) - (await top("Status and follow-up")))).toBeLessThanOrEqual(1);

    await patchProject(p.id, {
      questionnaire_pending: JSON.stringify({ guestCount: "90" }),
      questionnaire_pending_at: new Date().toISOString(),
      questionnaire_pending_service: "weddings",
    });
    await page.reload();
    await expect(page.getByRole("heading", { name: "Answers held for review" })).toBeVisible();
    await expect(none).toHaveCount(0);
  });

  test("the projects page and a project fit a phone, a small one and large text, and pass the scan with their colors", async ({
    adminRequest,
    adminPage: page,
  }) => {
    test.slow();
    const b = await engagementAndWedding(adminRequest, "hub fits with a rather long name for a couple", {
      wedding: { status: "booked", locations: [{ label: "The Old Stone Barn at Riverside Farm" }], follow_up_at: studioToday(), follow_up_note: "Send_the_timeline_with_the_tent_moved_to_the_other_side" },
    });
    await addMessage(b.wedding.id, { direction: "in", body: "https://example.com/a-link-with-nowhere-to-break-in-it-at-all-however-long-it-is" });
    for (const path of [`/admin/projects?q=${encodeURIComponent(b.wedding.email)}`, `/admin/projects/${b.wedding.id}`]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const scan = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
      expect(scan.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`), path).toEqual([]);
      for (const width of [PHONE.width, 320]) {
        await page.setViewportSize({ width, height: PHONE.height });
        await expectFitsScreen(page);
      }
      await page.setViewportSize(PHONE);
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await expectFitsScreen(page);
      await page.setViewportSize({ width: 1280, height: 720 });
    }
  });
});
