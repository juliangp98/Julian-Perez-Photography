import AxeBuilder from "@axe-core/playwright";
import type { APIRequestContext, Locator, Page, Request, Response } from "@playwright/test";
import { test, expect, hasTestStore, type FakeCall, type Fakes } from "./support/fixtures";
import {
  addSession,
  bookingSummary,
  engagementAndWedding,
  linkProjects,
  readBooking,
  seedBookingSummary,
  takeOut,
} from "./support/bookings";
import { expectLook } from "./support/looks";
import { PHONE } from "./support/phone";
import {
  addMessage,
  newProject,
  patchMessage,
  patchProject,
  readMessage,
  readMessageByKey,
  readProject,
  seedSummary,
  stampedAddress,
  type NewProjectOptions,
} from "./support/test-store";
import { JULIAN, seedEmailInquiry } from "./support/inbound";
import { act, FIRST_BUILD, opened, openComposeBar, openRow, rowOn, thread, threadStatus } from "./support/thread";
import { appendRich, editor, holdEditor, preMountBox, richHtml, richText, writeRich } from "./support/rich-text";
import { formatEventDate, shiftDay, studioToday } from "../../src/lib/field-format";
import { LINK_WORDS } from "../../src/lib/labels";
import { projectDisplayName } from "../../src/lib/project-name";
import { RELEASED_DETAIL, SNIPPET_CHARS, snippetOf, STRANGER_DETAIL } from "../../src/lib/message-visibility";
import { parseRich, textOf } from "../../src/lib/rich-text";
import { shouldAutoRun, type SavedThreadSummary, type ThreadSummaryResult } from "../../src/lib/ai/thread-summary";

// The owner's Messages tab on a project page: the thread newest first, each
// message a row that opens (the newest, the Reply row and any row with an
// action waiting start open), a status that needs the owner drawn as a
// Badge, the project's events among the messages, one status line above the
// thread for what Confirm, Release and Move did, Reply on the message a reply
// answers, the `?show=` filters, Compose behind its "Write email" bar, and
// the rail with the AI thread summary and the filing address. The portal and
// View as client read the same rows and events in the couple's words. On a
// booking's session the tab is the booking's one conversation: every
// session's rows and events, each naming its session and acted on there, with
// Reply on the session that holds the answer and one summary for them all.
// The pure rules behind a row's closed line and the summary's first run are
// checked directly at the end.
//
// Each test makes its own projects and reads only their rows, and its own
// shard's fake AI calls. Every page reads as if the summary had already made
// itself in this browser tab (fixtures.ts), so only the tests about the
// automatic first run turn that off, and each of them waits for its POST
// /api/admin/ai answer before it ends. Body text is read in a row's opened
// part, since its closed line repeats the body's start. Compose's Email body
// is rich text: it is read as the text the server stores (richText) or its
// canonical HTML (richHtml), and written by typing (writeRich, appendRich).

// The models aren't named here: the cron spec moves the run's
// choice for a while, so a 413 is scripted for every model ("*"), and the
// summary's largest request on both models is checked in
// cron-keepalive.spec.ts, after its own daily run.
// The most one summary request may carry, every message's content included.
const REQUEST_LIMIT = 17_800;
const AI_ROUTE = "/api/admin/ai";
const HELD_ANSWERS_ROUTE = "/api/admin/questionnaire/held";
const MOVE_ROUTE = "/api/admin/messages/move";
const BAD_ANSWER = "Couldn't read the AI's answer. Try again.";
// What the drafter tells the model when it answers the partner's message.
const PARTNER_RULE =
  "This email goes to the client and the partner both; answer the partner's points as theirs, not the client's.";

// What the fake AI is told to do next.
type Script = Parameters<Fakes["script"]>[0];

const pageOf = (id: string) => `/admin/projects/${id}`;
const tabOf = (id: string, query = "") => `/admin/projects/${id}?tab=messages${query}`;
const portalOf = (id: string) => `/portal/projects/${id}`;

// Minutes ago, in the order given: at(1) is older than at(2).
const at = (n: number) => new Date(Date.now() - (300 - n) * 60_000).toISOString();

// Noon in the studio's zone (17:00 UTC) some days ago, and that day.
function daysAgo(n: number): string {
  const d = new Date();
  d.setUTCHours(17, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString();
}
const dayOf = (n: number) => daysAgo(n).slice(0, 10);

// ── A row's parts ──

const details = (row: Locator) => row.locator("details");
// The closed face: line one is the header, line two who it went to and how
// the body starts (shown only while the row is closed).
const lineOne = (row: Locator) => row.locator("summary > span > span").first();
const lineTwo = (row: Locator) => row.locator("summary > span > span").nth(1);
const badge = (row: Locator) => row.locator("summary [data-badge]");
const replyButton = (row: Locator) => opened(row).getByRole("button", { name: "Reply", exact: true });
// The same Reply on a booking's session whose answer goes from another one.
const replyLink = (row: Locator) => opened(row).getByRole("link", { name: "Reply", exact: true });
const openStates = (page: Page) =>
  page.locator("#thread-messages > li > details").evaluateAll((ds) => ds.map((d) => (d as HTMLDetailsElement).open));

// The thread as drawn, top to bottom: a message row by the first of `tags`
// its closed face holds, an event row by its text.
async function drawn(page: Page, tags: readonly string[]): Promise<string[]> {
  const rows = await page.locator("#thread-messages > li").evaluateAll((items) =>
    items.map((li) => ({
      message: li.querySelector(":scope > details > summary")?.textContent ?? null,
      event: li.querySelector(":scope > span")?.textContent ?? "",
    })),
  );
  return rows.map(({ message, event }) => {
    if (message === null) return event;
    return tags.find((t) => message.includes(t)) ?? "(another message)";
  });
}

// The session each row names after its time, top to bottom, among a booking's
// session names ("" for a row that names none of them).
const sessionsDrawn = (page: Page, sessions: readonly string[]) =>
  page.locator("#thread-messages > li").evaluateAll(
    (items, names) =>
      items.map((li) => {
        const face = (li.querySelector(":scope > details > summary") ?? li).textContent ?? "";
        return names.filter((name) => face.includes(` · ${name}`)).join(" and ");
      }),
    [...sessions],
  );

// Opens a row's Move list, pressed again until the page answers, and gives
// the list.
async function openMove(row: Locator): Promise<Locator> {
  const toggle = opened(row).getByRole("button", { name: "Move", exact: true, expanded: false });
  const list = opened(row).getByRole("combobox", { name: "Move to" });
  await expect(async () => {
    if (await toggle.count()) await toggle.click({ timeout: 2_000 });
    await expect(list).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  return list;
}

// Picks a project in a row's open Move list and presses Move, answers the
// question it asks (`yes` or not), and gives the question.
async function askMove(page: Page, row: Locator, to: string, yes: boolean): Promise<string> {
  await opened(row).getByRole("combobox", { name: "Move to" }).selectOption(to);
  const asked = new Promise<string>((resolve) => {
    page.once("dialog", (dialog) => {
      resolve(dialog.message());
      void (yes ? dialog.accept() : dialog.dismiss());
    });
  });
  await opened(row).getByRole("button", { name: "Move", exact: true }).click();
  return asked;
}

// A project's rows on the board's Today list, found by its page's address.
const todayRowsOf = (page: Page, id: string) =>
  page
    .getByRole("region", { name: "Today" })
    .getByRole("listitem")
    .filter({ has: page.locator(`a[href="${pageOf(id)}"]`) })
    .getByRole("listitem");

// Waits until the page runs scripts: "Expand all" shows only then, on a
// thread of two message rows or more.
const hydrated = (page: Page) =>
  expect(page.getByRole("button", { name: /^(Expand|Collapse) all$/ })).toBeVisible({ timeout: 60_000 });

// Adds `count` rows, ten at a time, and returns their ids in order.
async function addMany(
  projectId: string,
  count: number,
  row: (i: number) => Parameters<typeof addMessage>[1],
): Promise<string[]> {
  const ids: string[] = [];
  for (let start = 0; start < count; start += 10) {
    const batch = Array.from({ length: Math.min(10, count - start) }, (_, k) => addMessage(projectId, row(start + k)));
    ids.push(...(await Promise.all(batch)));
  }
  return ids;
}

// ── Compose ──

const composeToggle = (page: Page) => page.getByRole("button", { name: "Write email", exact: true });
const headerWriteEmail = (page: Page) => page.getByRole("link", { name: "Write email", exact: true });
// The Email body: the editor's text box, which carries the id Reply focuses.
const emailBody = (page: Page) => page.locator("#compose-body");
// The same box once its editor has mounted (the bar open).
const mountedBody = (page: Page) => editor(page, "Email body");
const bodyText = (page: Page) => richText(emailBody(page));
const templatePicker = (page: Page) => page.getByRole("combobox", { name: "Email template" });
const nextStep = (page: Page) => page.getByRole("region", { name: "Next step" });
const projectTabs = (page: Page) => page.getByRole("navigation", { name: "Project" });
const filters = (page: Page) => page.getByRole("navigation", { name: "Message filters" });

// Closes the Compose bar, clicked again until the page answers.
async function closeComposeBar(page: Page) {
  const toggle = composeToggle(page);
  await expect(async () => {
    if ((await toggle.getAttribute("aria-expanded")) !== "false") await toggle.click({ timeout: 2_000 });
    await expect(toggle).toHaveAttribute("aria-expanded", "false", { timeout: 1_000 });
  }).toPass({ timeout: 60_000 });
}

// Picks a template, again until the panel has woken up and fills it.
async function pickTemplate(page: Page, id: string, fills: string) {
  await expect(async () => {
    await templatePicker(page).selectOption("");
    await templatePicker(page).selectOption(id);
    await expect.poll(() => bodyText(page), { timeout: 1_000 }).toContain(fills);
  }).toPass();
}

// Answers every send Compose posts from now on as the route does when Resend
// can't be reached, so nothing goes and the panel knows it, and keeps the
// send key each one carried.
const NOT_SENT = "Not sent: Resend couldn't be reached, so try again in a minute.";
async function lostSends(page: Page): Promise<string[]> {
  const keys: string[] = [];
  await page.route("**/api/admin/send-email", async (route) => {
    keys.push((route.request().postDataJSON() as { idempotencyKey: string }).idempotencyKey);
    await route.fulfill({ status: 502, json: { error: NOT_SENT } });
  });
  return keys;
}

// Presses Send and waits until its post went and the panel says it didn't go.
async function sendLost(page: Page, keys: string[]) {
  const panel = page.locator("#compose");
  const before = keys.length;
  await panel.getByRole("button", { name: "Send to client" }).click();
  await expect.poll(() => keys.length).toBe(before + 1);
  await expect(panel.getByRole("alert").filter({ hasText: NOT_SENT })).toBeVisible();
}

// Away to the Overview tab and back to Messages, so the panel mounts again.
async function awayAndBack(page: Page) {
  await projectTabs(page).getByRole("link", { name: "Overview", exact: true }).click();
  await expect(page.getByText("No inquiry message on this project.")).toBeVisible();
  await projectTabs(page).getByRole("link", { name: "Messages", exact: true }).click();
}

// Presses Reply on a row while the bar is closed, again until the page
// answers and the bar opens.
async function pressReply(page: Page, row: Locator) {
  const toggle = composeToggle(page);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(async () => {
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await replyButton(row).click({ timeout: 2_000 });
    await expect(toggle).toHaveAttribute("aria-expanded", "true", { timeout: 1_000 });
  }).toPass({ timeout: 60_000 });
}

// ── The summary ──

// The two parts beside the thread, each the grid cell that holds its heading.
const summaryCard = (page: Page) =>
  page.locator("div.min-w-0").filter({ has: page.getByRole("heading", { name: "Thread summary", exact: true }) });
const filingCard = (page: Page) =>
  page.locator("div.min-w-0").filter({ has: page.getByRole("heading", { name: "Filing address", exact: true }) });
// What the summary covers: "Through Dec 3, 4:12 PM, 12 messages." and how
// the thread has moved on since.
const coveredLine = (page: Page) => summaryCard(page).locator("p[role=status]");

function isSummaryPost(r: Request): boolean {
  if (r.method() !== "POST" || new URL(r.url()).pathname !== AI_ROUTE) return false;
  try {
    return (r.postDataJSON() as { kind?: string } | null)?.kind === "thread-summary";
  } catch {
    return false;
  }
}

// Every summary request the page sends from now on.
function summaryPosts(page: Page): Request[] {
  const seen: Request[] = [];
  page.on("request", (r) => {
    if (isSummaryPost(r)) seen.push(r);
  });
  return seen;
}

const summaryAnswered = (page: Page) =>
  page.waitForResponse((r) => isSummaryPost(r.request()), { timeout: 60_000 });

// Presses Update, again until the page sends the request (a press before the
// page runs scripts is lost), and gives the answer.
async function pressUpdate(page: Page): Promise<Response> {
  const update = summaryCard(page).getByRole("button", { name: "Update", exact: true });
  const seen: { request?: Request } = {};
  const onRequest = (r: Request) => {
    if (!seen.request && isSummaryPost(r)) seen.request = r;
  };
  page.on("request", onRequest);
  try {
    await expect(async () => {
      if (!seen.request) await update.click({ timeout: 2_000 });
      await expect.poll(() => !!seen.request, { timeout: 2_000 }).toBe(true);
    }).toPass({ timeout: 60_000 });
  } finally {
    page.off("request", onRequest);
  }
  const res = await seen.request!.response();
  if (!res) throw new Error("The summary request got no answer.");
  return res;
}

// The AI's answer for a summary, as JSON.
const summaryAnswer = (standing: string, more: Partial<ThreadSummaryResult> = {}) =>
  JSON.stringify({ standing, decided: [], openQuestions: [], waitingOnJulian: [], keyFacts: [], ...more });

async function savedSummary(id: string): Promise<SavedThreadSummary | undefined> {
  const row = await readProject(id, "ai_results");
  return (row.ai_results as Record<string, SavedThreadSummary> | null)?.["thread-summary"];
}

// The chat requests the fake AI took since `since` calls.
const chatsSince = async (fakes: Fakes, since: number): Promise<FakeCall[]> =>
  (await fakes.calls("ai")).slice(since).filter((c) => c.path === "/chat/completions");
const contentsOf = (call: FakeCall) => (call.body?.messages ?? []) as { role: string; content: string }[];
const promptOf = (call: FakeCall | undefined) =>
  call ? (contentsOf(call).find((m) => m.role === "user")?.content ?? "") : "";

// Asks the AI route for a project's thread summary, as Update does, with
// `standing` as the model's answer, and gives what the model was sent.
async function summaryPromptFor(
  request: APIRequestContext,
  fakes: Fakes,
  id: string,
  standing: string,
): Promise<string> {
  const since = (await fakes.calls("ai")).length;
  await fakes.script({ replies: [summaryAnswer(standing)] });
  const res = await request.post(AI_ROUTE, { data: { projectId: id, kind: "thread-summary" }, ...FIRST_BUILD });
  expect(res.status(), await res.text()).toBe(200);
  return promptOf((await chatsSince(fakes, since))[0]);
}

async function axe(page: Page, include?: string) {
  let builder = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).disableRules(["color-contrast"]);
  if (include) builder = builder.include(include);
  return (await builder.analyze()).violations;
}

test.describe("with the test store", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  // ── Rows ──

  test.describe("Rows", () => {
    test("a thread of five messages reads newest first, only the newest open, each closed face its header, then who it went to and how it starts", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await newProject(request, "Five rows");
      const rows = [
        { tag: "ROW-ONE", body: "ROW-ONE Is June 12 still open for us?", incoming: true },
        { tag: "ROW-TWO", body: "ROW-TWO It is, and I would love to hold it for you.", incoming: false },
        { tag: "ROW-THREE", body: "ROW-THREE Wonderful. What does the retainer look like?", incoming: true },
        { tag: "ROW-FOUR", body: "ROW-FOUR A third of the total, due when you sign.", incoming: false },
        { tag: "ROW-FIVE", body: "ROW-FIVE Perfect, we will sign this week.", incoming: true },
      ];
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        await addMessage(
          p.id,
          r.incoming
            ? { direction: "in", toAddr: JULIAN, subject: "Our date", body: r.body, sentAt: at(i + 1) }
            : { direction: "out", toAddr: p.email, subject: "Re: Our date", body: r.body, sentAt: at(i + 1) },
        );
      }
      const tags = rows.map((r) => r.tag);

      await page.goto(tabOf(p.id));
      await expect.poll(() => drawn(page, tags)).toEqual([...tags].reverse());
      for (const r of rows) {
        const row = rowOn(page, r.tag);
        const newest = r.tag === "ROW-FIVE";
        await expect(details(row), r.tag).toHaveJSProperty("open", newest);
        // Line one is the header as before: who, the kind, the time, the status.
        await expect(lineOne(row)).toContainText(r.incoming ? `${p.name} · Reply` : "You · Email");
        await expect(lineOne(row)).toContainText(r.incoming ? "Received" : "Sent");
        await expect(lineOne(row)).toBeVisible();
        // Line two: who it went to, then the body's start, while closed.
        await expect(lineTwo(row)).toHaveText(`${r.incoming ? "To: You" : "To: E2E"} · ${r.body}`);
        if (newest) await expect(lineTwo(row)).toBeHidden();
        else await expect(lineTwo(row)).toBeVisible();
      }
      const newest = opened(rowOn(page, "ROW-FIVE"));
      await expect(newest.getByText("Our date", { exact: true })).toBeVisible();
      await expect(newest.getByText(rows[4].body, { exact: true })).toBeVisible();
    });

    test("a gmail row and a Cc person's mail the couple wasn't on say Not shown to the client on their closed faces", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const planner = stampedAddress("planner");
      const venue = stampedAddress("venue");
      const p = await newProject(request, "Not shown", { cc: [planner] });
      await addMessage(p.id, {
        direction: "out",
        kind: "gmail",
        status: "delivered",
        fromAddr: `Julian Perez <${JULIAN}>`,
        toAddr: venue,
        subject: "Load-in",
        body: "SHOWN-GMAIL Load-in is at two.",
        sentAt: at(1),
      });
      await addMessage(p.id, {
        direction: "in",
        fromAddr: planner,
        toAddr: JULIAN,
        subject: "Timeline",
        body: "SHOWN-PLANNER The timeline draft is ready.",
        sentAt: at(2),
      });
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "SHOWN-NEWEST See you soon.", sentAt: at(3) });

      await page.goto(tabOf(p.id));
      const gmail = rowOn(page, "SHOWN-GMAIL");
      const fromPlanner = rowOn(page, "SHOWN-PLANNER");
      for (const row of [gmail, fromPlanner]) {
        await expect(details(row)).toHaveJSProperty("open", false);
        await expect(lineOne(row)).toBeVisible();
      }
      await expect(lineOne(gmail)).toContainText("You · Sent from Gmail · Not shown to the client");
      await expect(lineOne(fromPlanner)).toContainText(`${planner} (Cc) · Reply · Not shown to the client`);
      await expect(lineOne(rowOn(page, "SHOWN-NEWEST"))).not.toContainText("Not shown to the client");
    });

    test("a held client reply and a held reply of Julian's start open, Held for review drawn as a Badge, with Confirm and Release", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await newProject(request, "Held rows");
      await addMessage(p.id, {
        direction: "in",
        status: "unverified",
        singleSender: true,
        toAddr: JULIAN,
        subject: "Start time",
        body: "HELD-REPLY Can we move the start to two?",
        sentAt: at(1),
      });
      await addMessage(p.id, {
        direction: "out",
        kind: "relay",
        status: "unverified",
        toAddr: p.email,
        subject: "Re: Start time",
        body: "HELD-RELAY Two works for me.",
        sentAt: at(2),
      });
      await addMessage(p.id, { direction: "out", toAddr: p.email, body: "HELD-NEWEST A note from the site.", sentAt: at(3) });

      await page.goto(tabOf(p.id));
      const reply = rowOn(page, "HELD-REPLY");
      const relay = rowOn(page, "HELD-RELAY");
      for (const row of [reply, relay]) {
        await expect(details(row)).toHaveJSProperty("open", true);
        await expect(badge(row)).toHaveText("Held for review");
      }
      await expect(opened(reply).getByRole("button", { name: "It's from E2E" })).toBeVisible();
      await expect(opened(relay).getByRole("button", { name: "Release to E2E" })).toBeVisible();
      // A row that needs nothing has no Badge.
      await expect(badge(rowOn(page, "HELD-NEWEST"))).toHaveCount(0);
    });

    test("a stranger's held mail stays closed unless newest, says Held for review in muted text, and isn't under Needs attention", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const stranger = stampedAddress("stranger", "elsewhere.test");
      const p = await newProject(request, "Stranger held");
      const strangerMail = {
        direction: "in",
        status: "unverified",
        statusDetail: STRANGER_DETAIL,
        singleSender: true,
        fromAddr: stranger,
        toAddr: JULIAN,
      } as const;
      await addMessage(p.id, { ...strangerMail, body: "STRANGER-HELD Do you shoot elopements?", sentAt: at(1) });
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "STRANGER-CLIENT Thanks again.", sentAt: at(2) });

      await page.goto(tabOf(p.id));
      const held = rowOn(page, "STRANGER-HELD");
      await expect(details(held)).toHaveJSProperty("open", false);
      await expect(badge(held)).toHaveCount(0);
      await expect(lineOne(held).getByText("Held for review", { exact: true })).toHaveClass(/\btext-muted\b/);
      await expect(opened(held).getByRole("button", { name: /^It's from / })).toHaveCount(0);

      await page.goto(tabOf(p.id, "&show=attention"));
      await expect(filters(page).getByRole("link", { name: "Needs attention (0)", exact: true })).toBeVisible();
      await expect(page.getByText("Nothing under Needs attention.")).toBeVisible();

      // The newest message opens, held or not, and still has no Badge.
      await addMessage(p.id, { ...strangerMail, body: "STRANGER-LATEST One more question.", sentAt: at(3) });
      await page.goto(tabOf(p.id));
      const latest = rowOn(page, "STRANGER-LATEST");
      await expect(details(latest)).toHaveJSProperty("open", true);
      await expect(badge(latest)).toHaveCount(0);
      await expect(lineOne(latest).getByText("Held for review", { exact: true })).toHaveClass(/\btext-muted\b/);
    });

    test("a bounced send and one marked as spam each draw their status as a Badge and show under Needs attention", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await newProject(request, "Trouble rows");
      await addMessage(p.id, { direction: "out", status: "bounced", toAddr: p.email, body: "TROUBLE-BOUNCED The timeline.", sentAt: at(1) });
      await addMessage(p.id, { direction: "out", status: "complained", toAddr: p.email, body: "TROUBLE-SPAM A reminder.", sentAt: at(2) });
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "TROUBLE-NEWEST Did you send it?", sentAt: at(3) });
      const tags = ["TROUBLE-BOUNCED", "TROUBLE-SPAM", "TROUBLE-NEWEST"];

      await page.goto(tabOf(p.id));
      await expect(badge(rowOn(page, "TROUBLE-BOUNCED"))).toHaveText("Bounced");
      await expect(badge(rowOn(page, "TROUBLE-SPAM"))).toHaveText("Marked as spam");
      // Each status shows once: as the Badge, not also as text.
      await expect(lineOne(rowOn(page, "TROUBLE-BOUNCED")).getByText("Bounced", { exact: true })).toHaveCount(1);

      await page.goto(tabOf(p.id, "&show=attention"));
      await expect(filters(page).getByRole("link", { name: "Needs attention (2)", exact: true })).toBeVisible();
      await expect.poll(() => drawn(page, tags)).toEqual(["TROUBLE-SPAM", "TROUBLE-BOUNCED"]);
    });

    test("a message with files has a paperclip on its closed face and names the files when open", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await newProject(request, "Files row");
      await addMessage(p.id, {
        direction: "in",
        toAddr: JULIAN,
        body: "FILES-ROW The venue map is attached.",
        attachments: [{ filename: "venue-map.pdf", contentType: "application/pdf", size: 2048 }],
        sentAt: at(1),
      });
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "FILES-NONE No files on this one.", sentAt: at(2) });
      const clip = (row: Locator) => row.locator("summary").getByRole("img", { name: "Has attachments" });

      await page.goto(tabOf(p.id));
      const withFiles = rowOn(page, "FILES-ROW");
      await expect(details(withFiles)).toHaveJSProperty("open", false);
      await expect(clip(withFiles)).toBeVisible();
      await expect(clip(rowOn(page, "FILES-NONE"))).toHaveCount(0);
      const part = await openRow(withFiles);
      await expect(part.getByText("Attachments: venue-map.pdf", { exact: true })).toBeVisible();
    });

    test("a long body's closed line is cut to its limit, with its links and quoted reply flattened", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await newProject(request, "Long snippet");
      const body = [
        "LONG-SNIPPET Hi Julian, here are the details for Saturday.",
        "",
        "The venue's page is https://www.venue.example.com/weddings/terrace?ref=mail and the planner's",
        "form <https://forms.example.test/q/abc123>. We would love portraits on the terrace at golden hour,",
        "then the ballroom for the first dance, if the light allows it.",
        "",
        "On Mon, Nov 2, 2026 at 3:04 PM Julian <julian@example.com> wrote:",
        "> Could you send the venue details?",
      ].join("\n");
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, body, sentAt: at(1) });
      await addMessage(p.id, { direction: "out", toAddr: p.email, body: "LONG-SNIPPET-NEWER Thanks, noted.", sentAt: at(2) });

      await page.goto(tabOf(p.id));
      const row = rowOn(page, "LONG-SNIPPET Hi Julian");
      await expect(details(row)).toHaveJSProperty("open", false);
      const snippet = snippetOf(body);
      expect(snippet.length).toBeLessThanOrEqual(SNIPPET_CHARS);
      expect(snippet.endsWith("…")).toBe(true);
      expect(snippet).not.toMatch(/https?:|<|>|\n|wrote:|abc123|Could you send/);
      await expect(lineTwo(row)).toHaveText(`To: You · ${snippet}`);
    });

    test("an HTML row's closed line reads its words, with no host and no address", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await newProject(request, "HTML snippet");
      const html =
        '<p>HTML-SNIPPET Here\'s <a href="https://links.example.com/proposal">your proposal</a>, with <strong>every</strong> detail.</p><ul><li>First look at two</li></ul>';
      // A Compose send as the site keeps it: the HTML, and the text derived
      // from it, which holds the address.
      await addMessage(p.id, { direction: "out", toAddr: p.email, bodyHtml: html, sentAt: at(1) });
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "HTML-SNIPPET-NEWER Thanks!", sentAt: at(2) });

      await page.goto(tabOf(p.id));
      const row = rowOn(page, "HTML-SNIPPET Here");
      await expect(details(row)).toHaveJSProperty("open", false);
      const snippet = snippetOf(textOf(parseRich(html), "words"));
      expect(snippet).toContain("HTML-SNIPPET Here's your proposal, with every detail.");
      expect(snippet).not.toMatch(/links\.example\.com|https?:|\(/);
      await expect(lineTwo(row)).toHaveText(`To: E2E · ${snippet}`);
    });

    test("Expand all opens every row, then Collapse all closes them", async ({ adminRequest: request, adminPage: page }) => {
      const p = await newProject(request, "Expand all");
      for (let i = 1; i <= 3; i++) {
        await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: `EXPAND-${i} A message.`, sentAt: at(i) });
      }

      await page.goto(tabOf(p.id));
      const expandAll = page.getByRole("button", { name: "Expand all" });
      await expect(expandAll).toBeVisible({ timeout: 60_000 });
      await expect(expandAll).toHaveAttribute("aria-controls", "thread-messages");
      await expect.poll(() => openStates(page)).toEqual([true, false, false]);
      await expandAll.click();
      await expect.poll(() => openStates(page)).toEqual([true, true, true]);
      const collapseAll = page.getByRole("button", { name: "Collapse all" });
      await expect(collapseAll).toBeVisible();
      await collapseAll.click();
      await expect.poll(() => openStates(page)).toEqual([false, false, false]);
      await expect(expandAll).toBeVisible();
    });
  });

  // ── Actions and the status line ──

  test.describe("Actions and the status line", () => {
    test("Confirm on a held row says Confirmed. on the status line above the thread, focused, and after the refresh the row closes", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await newProject(request, "Confirm line");
      await addMessage(p.id, {
        direction: "in",
        status: "unverified",
        singleSender: true,
        toAddr: JULIAN,
        body: "CONFIRM-HELD Is the deposit refundable?",
        sentAt: at(1),
      });
      await addMessage(p.id, { direction: "out", toAddr: p.email, body: "CONFIRM-NEWEST A note from the site.", sentAt: at(2) });

      await page.goto(tabOf(p.id));
      const row = rowOn(page, "CONFIRM-HELD");
      await expect(details(row)).toHaveJSProperty("open", true);
      await expect(threadStatus(page)).toBeEmpty();
      const confirm = opened(row).getByRole("button", { name: "It's from E2E" });
      await expect(async () => {
        if (await confirm.count()) await confirm.click({ timeout: 2_000 });
        await expect(threadStatus(page)).toHaveText("Confirmed.", { timeout: 5_000 });
      }).toPass({ timeout: 60_000 });
      await expect(threadStatus(page)).toBeFocused();
      // The refresh: the row is received now, with nothing waiting, so it closes.
      await expect(lineOne(row)).toContainText("Received");
      await expect(details(row)).toHaveJSProperty("open", false);
      await expect(threadStatus(page)).toHaveText("Confirmed.");
    });

    test("Release on a held reply of Julian's puts its sent line on the status line, focused", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await newProject(request, "Release line");
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, subject: "Our date", body: "RELEASE-ASK Is June open?", sentAt: at(1) });
      await addMessage(p.id, {
        direction: "out",
        kind: "relay",
        status: "unverified",
        toAddr: p.email,
        subject: "Re: Our date",
        body: "RELEASE-HELD June is open.",
        sentAt: at(2),
      });

      await page.goto(tabOf(p.id));
      const release = opened(rowOn(page, "RELEASE-HELD")).getByRole("button", { name: "Release to E2E" });
      await expect(async () => {
        if (await release.count()) await release.click({ timeout: 2_000 });
        await expect(threadStatus(page)).toHaveText("Sent to E2E.", { timeout: 5_000 });
      }).toPass({ timeout: 60_000 });
      await expect(threadStatus(page)).toBeFocused();
    });

    test("Move puts where the row went and Open it on the status line, focused, and the row's buttons go", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const client = stampedAddress("move client");
      const p = await newProject(request, "Move line", { email: client });
      const q = await newProject(request, "Move line target", { email: client });
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, subject: "A question", body: "MOVE-ROW Do you travel?", sentAt: at(1) });

      await page.goto(tabOf(p.id));
      const row = rowOn(page, "MOVE-ROW");
      await openMove(row);
      await askMove(page, row, q.id, true);

      const line = threadStatus(page);
      const label = projectDisplayName({ clientName: q.name, serviceType: "weddings" });
      await expect(line).toContainText(`Moved to ${label}. Write from there.`);
      await expect(line).toBeFocused();
      await expect(line.getByRole("link", { name: "Open it" })).toHaveAttribute("href", `/admin/projects/${q.id}?tab=messages`);
      // Still open, so the buttons' absence is read where they were.
      await expect(row.locator("details")).toHaveJSProperty("open", true);
      for (const name of ["Move", "Cancel", "New project from this message"]) {
        await expect(opened(row).getByRole("button", { name, exact: true })).toHaveCount(0);
      }
    });

    test("a Confirm the route refuses shows the error beside the button and leaves the status line as it was", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await newProject(request, "Confirm refused");
      const held = await addMessage(p.id, {
        direction: "in",
        status: "unverified",
        singleSender: true,
        toAddr: JULIAN,
        body: "REFUSED-HELD Are you free in May?",
        sentAt: at(1),
      });
      await addMessage(p.id, { direction: "out", toAddr: p.email, body: "REFUSED-NEWEST A note from the site.", sentAt: at(2) });

      await page.goto(tabOf(p.id));
      const row = rowOn(page, "REFUSED-HELD");
      const confirm = opened(row).getByRole("button", { name: "It's from E2E" });
      await expect(confirm).toBeVisible();
      // No longer held since the page was drawn, so the route has nothing to confirm.
      await patchMessage(held, { status: "received" });
      await expect(async () => {
        await confirm.click({ timeout: 2_000 });
        await expect(opened(row).getByRole("alert")).toHaveText("There's no held message with that id.", { timeout: 5_000 });
      }).toPass({ timeout: 60_000 });
      await expect(confirm).toBeVisible();
      await expect(threadStatus(page)).toBeEmpty();
    });
  });

  // ── Reply ──

  test.describe("Reply", () => {
    // The client wrote last; the site's confirmation after it is the newest
    // row but no part of the conversation.
    async function clientWroteLast(request: APIRequestContext, tag: string, opts: NewProjectOptions = {}) {
      const p = await newProject(request, tag, opts);
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, subject: "Our date", body: "REPLY-FIRST Is June 12 open?", sentAt: at(1) });
      await addMessage(p.id, { direction: "out", toAddr: p.email, subject: "Re: Our date", body: "REPLY-ANSWER It is.", sentAt: at(2) });
      await addMessage(p.id, {
        direction: "in",
        toAddr: JULIAN,
        subject: "Re: Our date",
        body: "REPLY-LAST Then please hold it.",
        sentAt: at(3),
      });
      await addMessage(p.id, {
        direction: "out",
        kind: "confirmation",
        toAddr: p.email,
        body: "REPLY-CONFIRMATION We got your note.",
        sentAt: at(4),
      });
      return p;
    }

    test("the client wrote last: Reply shows on that row, which is open", async ({ adminRequest: request, adminPage: page }) => {
      const p = await clientWroteLast(request, "Reply row");
      await page.goto(tabOf(p.id));
      const last = rowOn(page, "REPLY-LAST");
      await expect(details(last)).toHaveJSProperty("open", true);
      await expect(replyButton(last)).toBeVisible();
      await expect(thread(page).getByRole("button", { name: "Reply", exact: true })).toHaveCount(1);
      await expect(details(rowOn(page, "REPLY-FIRST"))).toHaveJSProperty("open", false);
    });

    test("Reply opens the bar with no template and the Email body box focused, and leaves the address as it was", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await clientWroteLast(request, "Reply press");
      await page.goto(tabOf(p.id));
      const url = page.url();
      await pressReply(page, rowOn(page, "REPLY-LAST"));
      await mountedBody(page);
      await expect(emailBody(page)).toBeFocused();
      await expect(templatePicker(page)).toHaveValue("");
      await expect(page.getByRole("heading", { name: "Compose email" })).toBeVisible();
      expect(page.url()).toBe(url);
    });

    test("Reply before the editor mounts, its code held back longer than any fixed wait, puts the focus in #compose-body once it mounts", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await clientWroteLast(request, "Reply before mount");
      const release = await holdEditor(page);
      await page.goto(tabOf(p.id));
      await pressReply(page, rowOn(page, "REPLY-LAST"));
      // The editor's code was asked for and is held: the field shows its box
      // from before the editor mounts, which has nothing to focus.
      await expect.poll(() => release.seen(), { timeout: 60_000 }).toBeGreaterThan(0);
      await expect(preMountBox(page.locator("#compose"))).toBeVisible();
      await expect(emailBody(page)).toHaveCount(0);
      // Longer than any fixed wait the page might use in place of a request.
      await page.waitForTimeout(3_000);
      await expect(emailBody(page)).toHaveCount(0);

      release();
      await expect(emailBody(page)).toBeFocused({ timeout: 60_000 });
      await expect(emailBody(page)).toHaveAttribute("contenteditable", "true");
      await expect(preMountBox(page.locator("#compose"))).toHaveCount(0);
    });

    test("Reply with an email kept on a template keeps it as typed and focuses its text", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await clientWroteLast(request, "Reply kept");
      const typed = "Hi,\n\nKEPT-REPLY The proposal, in my words.\n\nJulian";
      await page.goto(`${pageOf(p.id)}?compose=proposal`);
      await writeRich(await mountedBody(page), typed);
      // Kept while the page stays loaded: another tab, then Messages again.
      await awayAndBack(page);
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "true");
      await mountedBody(page);
      await expect.poll(() => bodyText(page)).toBe(typed);
      await closeComposeBar(page);

      const url = page.url();
      await pressReply(page, rowOn(page, "REPLY-LAST"));
      await expect(emailBody(page)).toBeFocused();
      await expect.poll(() => bodyText(page)).toBe(typed);
      await expect(templatePicker(page)).toHaveValue("proposal");
      expect(page.url()).toBe(url);
    });

    test("Reply under a filter, or during a hand-off, keeps the filter and the hand-off", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await clientWroteLast(request, "Reply keeps address");
      await page.goto(tabOf(p.id, "&show=client"));
      const filtered = page.url();
      await pressReply(page, rowOn(page, "REPLY-LAST"));
      await mountedBody(page);
      await expect(emailBody(page)).toBeFocused();
      expect(page.url()).toBe(filtered);
      await expect(filters(page).getByRole("link", { name: /^From the client/ })).toHaveAttribute("aria-current", "page");

      await page.goto(`${pageOf(p.id)}?compose=inquiry-reply`);
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "true");
      await expect(templatePicker(page)).toHaveValue("inquiry-reply");
      await closeComposeBar(page);
      const handoff = page.url();
      await pressReply(page, rowOn(page, "REPLY-LAST"));
      await expect(emailBody(page)).toBeFocused();
      await expect(templatePicker(page)).toHaveValue("inquiry-reply");
      expect(page.url()).toBe(handoff);
    });

    test("Julian wrote after the client: no Reply", async ({ adminRequest: request, adminPage: page }) => {
      const p = await newProject(request, "Reply answered");
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "ANSWERED-ASK Is June open?", sentAt: at(1) });
      await addMessage(p.id, { direction: "out", toAddr: p.email, body: "ANSWERED-REPLY It is.", sentAt: at(2) });
      await page.goto(tabOf(p.id));
      await expect(rowOn(page, "ANSWERED-REPLY")).toBeVisible();
      await expect(page.getByRole("button", { name: "Reply", exact: true })).toHaveCount(0);
    });

    test("the couple's newest message is held: no Reply, and its Confirm shows", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await newProject(request, "Reply held");
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "HELDLAST-EARLIER Is June open?", sentAt: at(1) });
      await addMessage(p.id, {
        direction: "in",
        status: "unverified",
        singleSender: true,
        toAddr: JULIAN,
        body: "HELDLAST-HELD One more thing.",
        sentAt: at(2),
      });
      await page.goto(tabOf(p.id));
      await expect(opened(rowOn(page, "HELDLAST-HELD")).getByRole("button", { name: "It's from E2E" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Reply", exact: true })).toHaveCount(0);
    });

    test("the partner wrote last: Reply shows on the partner's row, and the drafter answers that row", async ({
      adminRequest: request,
      adminPage: page,
      fakes,
    }) => {
      const partner = stampedAddress("partner");
      const p = await newProject(request, "Reply partner", { partner: { email: partner, name: "Sam Lane" } });
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, subject: "Our date", body: "PARTNER-CLIENT Is June open?", sentAt: at(1) });
      await addMessage(p.id, {
        direction: "out",
        toAddr: `${p.email}, ${partner}`,
        subject: "Re: Our date",
        body: "PARTNER-ANSWER It is.",
        sentAt: at(2),
      });
      await addMessage(p.id, {
        direction: "in",
        fromAddr: `Sam Lane <${partner}>`,
        toAddr: JULIAN,
        subject: "Re: Our date",
        body: "PARTNER-LAST Could we add an hour?",
        sentAt: at(3),
      });

      await page.goto(tabOf(p.id));
      const last = rowOn(page, "PARTNER-LAST");
      await expect(lineOne(last)).toContainText("Sam (partner) · Reply");
      await expect(replyButton(last)).toBeVisible();
      await expect(thread(page).getByRole("button", { name: "Reply", exact: true })).toHaveCount(1);

      // "Draft with AI" posts the same request: a reply with no template.
      const since = (await fakes.calls("ai")).length;
      await fakes.script({ replies: ["Subject: Re: Our date\n\nHi Sam,\n\nAn hour more is fine.\n\nJulian"] });
      const drafted = await request.post("/api/admin/draft-email", { data: { projectId: p.id } });
      expect(drafted.status(), await drafted.text()).toBe(200);
      const sent = JSON.stringify((await chatsSince(fakes, since)).map((c) => c.body));
      expect(sent).toContain(PARTNER_RULE);
      expect(sent).toContain("PARTNER-LAST Could we add an hour?");
    });
  });

  // ── Events ──

  test.describe("Events", () => {
    // A proposal shared, the client's upload, a paid invoice, answers in, a
    // move to Booked and a note, around four messages, a day apart.
    async function eventsProject(request: APIRequestContext) {
      const p = await newProject(request, "Events");
      await patchProject(p.id, {
        status: "booked",
        documents: [
          {
            id: "proposal",
            type: "proposal",
            label: "Proposal",
            url: "https://links.example.com/proposal",
            uploadedBy: "julian",
            uploadedAt: daysAgo(8),
          },
          {
            id: "venue-map",
            type: "other",
            label: "Venue map",
            url: "https://links.example.com/venue-map",
            uploadedBy: "client",
            uploadedAs: "client",
            uploadedAt: daysAgo(6),
          },
          {
            id: "retainer",
            type: "invoice",
            label: "Retainer invoice",
            url: "https://pay.example.com/retainer",
            uploadedBy: "julian",
            paidAt: dayOf(5),
          },
        ],
        questionnaire_at: daysAgo(4),
        status_history: [
          { status: "new-inquiry", changedAt: daysAgo(10) },
          { status: "new-inquiry", note: "NOTE-PRIVATE Called the venue.", kind: "note", changedAt: daysAgo(7) },
          { status: "booked", changedAt: daysAgo(3) },
        ],
      });
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "EVT-FIRST We would love to book you.", sentAt: daysAgo(9) });
      await addMessage(p.id, { direction: "out", toAddr: p.email, body: "EVT-SECOND The proposal is in your portal.", sentAt: daysAgo(7) });
      await addMessage(p.id, { direction: "out", toAddr: p.email, body: "EVT-THIRD The retainer invoice is ready.", sentAt: daysAgo(5) });
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "EVT-LAST We are so excited.", sentAt: daysAgo(2) });
      return p;
    }
    const EVENT_TAGS = ["EVT-FIRST", "EVT-SECOND", "EVT-THIRD", "EVT-LAST"];

    test("the owner reads five events among the messages by time: shared, uploaded, paid, answers in, moved to Booked", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await eventsProject(request);
      await page.goto(tabOf(p.id));
      await expect.poll(() => drawn(page, EVENT_TAGS)).toEqual([
        "EVT-LAST",
        "Moved to Booked",
        "Questionnaire answers came in",
        // A paid invoice sits at its day's end, after that day's mail.
        "Invoice paid: Retainer invoice",
        "EVT-THIRD",
        "E2E uploaded Venue map",
        "EVT-SECOND",
        "Shared: Proposal",
        "EVT-FIRST",
      ]);
      // An event is one line that doesn't open; a paid invoice shows its day alone.
      const paid = thread(page).getByRole("listitem").filter({ hasText: "Invoice paid: Retainer invoice" });
      await expect(paid.locator("details")).toHaveCount(0);
      await expect(paid.locator("span").nth(1)).toHaveText(/^[A-Z][a-z]{2} \d{1,2}, \d{4}$/);
      await expect(thread(page)).not.toContainText("NOTE-PRIVATE");
    });

    test("the portal and View as client read four of them in the client's words, with no stage move and no notes", async ({
      adminRequest: request,
      adminPage: page,
      portalPage,
    }) => {
      const p = await eventsProject(request);
      const clientReads = [
        "EVT-LAST",
        "Your questionnaire answers came in",
        "Invoice paid: Retainer invoice",
        "EVT-THIRD",
        "You uploaded Venue map",
        "EVT-SECOND",
        "I shared Proposal",
        "EVT-FIRST",
      ];

      await page.goto(`${pageOf(p.id)}/client`);
      await expect.poll(() => drawn(page, EVENT_TAGS)).toEqual(clientReads);
      await expect(thread(page)).not.toContainText("Moved to");
      expect(await page.content()).not.toContain("NOTE-PRIVATE");

      const portal = await portalPage(p.email);
      await portal.goto(portalOf(p.id));
      await expect.poll(() => drawn(portal, EVENT_TAGS)).toEqual(clientReads);
      await expect(thread(portal)).not.toContainText("Moved to");
      expect(await portal.content()).not.toContain("NOTE-PRIVATE");
    });

    test("the partner's upload reads as theirs to the owner, You uploaded to the partner, and by name to the client", async ({
      adminRequest: request,
      adminPage: page,
      portalPage,
    }) => {
      const partner = stampedAddress("partner");
      const p = await newProject(request, "Partner upload", { partner: { email: partner, name: "Sam Lane" } });
      await patchProject(p.id, {
        documents: [
          {
            id: "shot-list",
            type: "other",
            label: "Shot list",
            url: "https://links.example.com/shot-list",
            uploadedBy: "client",
            uploadedAs: "partner",
            uploadedAt: daysAgo(3),
          },
        ],
      });
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "UPLOAD-NOTE The shot list is up.", sentAt: daysAgo(2) });

      await page.goto(tabOf(p.id));
      await expect(thread(page).getByText("Sam (partner) uploaded Shot list", { exact: true })).toBeVisible();

      const asPartner = await portalPage(partner);
      await asPartner.goto(portalOf(p.id));
      await expect(thread(asPartner).getByText("You uploaded Shot list", { exact: true })).toBeVisible();

      const asClient = await portalPage(p.email);
      await asClient.goto(portalOf(p.id));
      await expect(thread(asClient).getByText("Sam uploaded Shot list", { exact: true })).toBeVisible();
    });

    test("answers held one day and accepted later show when they came in, among the messages by that time, and the move to Planning when accepted", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await newProject(request, "Answers accepted");
      await patchProject(p.id, {
        status: "booked",
        status_history: [
          { status: "new-inquiry", changedAt: daysAgo(10) },
          { status: "booked", changedAt: daysAgo(6) },
        ],
        questionnaire_pending: JSON.stringify({ fullName: p.name, email: p.email, gettingReady: "Yes" }),
        questionnaire_pending_service: "weddings",
        questionnaire_pending_at: daysAgo(3),
        questionnaire_pending_pdf: null,
      });
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "ANSWERS-BEFORE Sending our answers soon.", sentAt: daysAgo(4) });
      await addMessage(p.id, { direction: "out", toAddr: p.email, body: "ANSWERS-AFTER Thanks for the answers.", sentAt: daysAgo(2) });
      const held = (await readProject(p.id, "questionnaire_pending_at")).questionnaire_pending_at;
      const accepted = await request.post(HELD_ANSWERS_ROUTE, { data: { id: p.id, action: "accept", at: held } });
      expect(accepted.status(), await accepted.text()).toBe(200);

      await page.goto(tabOf(p.id));
      await expect.poll(() => drawn(page, ["ANSWERS-BEFORE", "ANSWERS-AFTER"])).toEqual([
        "Moved to Planning",
        "ANSWERS-AFTER",
        "Questionnaire answers came in",
        "ANSWERS-BEFORE",
        "Moved to Booked",
      ]);
    });
  });

  // ── Filters ──

  test.describe("Filters", () => {
    test("each filter shows only its rows with the counts, events only under All, and a row can count under two; an unknown filter reads as All", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const planner = stampedAddress("planner");
      const p = await newProject(request, "Filters", { cc: [planner] });
      const add = (tag: string, n: number, m: Omit<Parameters<typeof addMessage>[1], "body" | "sentAt">) =>
        addMessage(p.id, { ...m, body: `${tag} A message on the thread.`, sentAt: at(n) });
      await add("FLT-CLIENT", 1, { direction: "in", toAddr: JULIAN });
      await add("FLT-JULIAN", 2, { direction: "out", toAddr: p.email });
      await add("FLT-OTHERS", 3, { direction: "in", fromAddr: planner, toAddr: JULIAN });
      await add("FLT-AUTO", 4, { direction: "out", kind: "confirmation", toAddr: p.email });
      await add("FLT-HELD", 5, { direction: "in", status: "unverified", singleSender: true, toAddr: JULIAN });
      await add("FLT-RELEASED", 6, {
        direction: "out",
        kind: "relay",
        status: "dropped",
        statusDetail: RELEASED_DETAIL,
        toAddr: p.email,
      });
      await add("FLT-DROPPED", 7, { direction: "in", status: "dropped", toAddr: JULIAN });
      await add("FLT-BOUNCED", 8, { direction: "out", status: "bounced", toAddr: p.email });
      await patchProject(p.id, { questionnaire_at: at(3.5) });
      const tags = [
        "FLT-CLIENT",
        "FLT-JULIAN",
        "FLT-OTHERS",
        "FLT-AUTO",
        "FLT-HELD",
        "FLT-RELEASED",
        "FLT-DROPPED",
        "FLT-BOUNCED",
      ];
      const answers = "Questionnaire answers came in";
      const all = ["FLT-BOUNCED", "FLT-DROPPED", "FLT-RELEASED", "FLT-HELD", "FLT-AUTO", answers, "FLT-OTHERS", "FLT-JULIAN", "FLT-CLIENT"];
      const shows: { key: string; link: string; rows: string[] }[] = [
        { key: "", link: "All", rows: all },
        { key: "client", link: "From the client (2)", rows: ["FLT-HELD", "FLT-CLIENT"] },
        { key: "julian", link: "From Julian (3)", rows: ["FLT-BOUNCED", "FLT-RELEASED", "FLT-JULIAN"] },
        { key: "others", link: "Others (1)", rows: ["FLT-OTHERS"] },
        { key: "automatic", link: "Automatic (2)", rows: ["FLT-DROPPED", "FLT-AUTO"] },
        // The held reply is the client's and needs attention; the bounce is Julian's and does too.
        { key: "attention", link: "Needs attention (2)", rows: ["FLT-BOUNCED", "FLT-HELD"] },
      ];

      for (const show of shows) {
        await page.goto(tabOf(p.id, show.key ? `&show=${show.key}` : ""));
        await expect(filters(page).getByRole("link")).toHaveText(shows.map((s) => s.link));
        await expect(filters(page).getByRole("link", { name: show.link, exact: true })).toHaveAttribute("aria-current", "page");
        await expect.poll(() => drawn(page, tags), show.key || "all").toEqual(show.rows);
      }
      // They're plain words, and the one showing has a line under it.
      for (const [name, lined] of [["Needs attention (2)", true], ["All", false]] as const) {
        const filter = filters(page).getByRole("link", { name, exact: true });
        await expectLook(filter, "words");
        await expect.poll(() => filter.evaluate((el) => getComputedStyle(el).borderBottomColor !== "rgba(0, 0, 0, 0)"), name).toBe(lined);
      }
      // Each link keeps the tab and sets the filter; All drops it.
      await expect(filters(page).getByRole("link", { name: "From the client (2)", exact: true })).toHaveAttribute(
        "href",
        `/admin/projects/${p.id}?tab=messages&show=client`,
      );
      await expect(filters(page).getByRole("link", { name: "All", exact: true })).toHaveAttribute(
        "href",
        `/admin/projects/${p.id}?tab=messages`,
      );

      await page.goto(tabOf(p.id, "&show=bogus"));
      await expect(filters(page).getByRole("link", { name: "All", exact: true })).toHaveAttribute("aria-current", "page");
      await expect.poll(() => drawn(page, tags)).toEqual(all);
    });

    test("a filter with nothing under it says so, with a link back to everything", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await newProject(request, "Empty filter");
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "EMPTY-ONE Is June open?", sentAt: at(1) });

      await page.goto(tabOf(p.id, "&show=attention"));
      await expect(page.getByText("Nothing under Needs attention.")).toBeVisible();
      await expect(thread(page)).toHaveCount(0);
      const showAll = page.getByRole("link", { name: "Show all", exact: true });
      await expect(showAll).toHaveAttribute("href", `/admin/projects/${p.id}?tab=messages`);
      await showAll.click();
      await expect(rowOn(page, "EMPTY-ONE")).toBeVisible();
      await expect(page.getByText("No messages yet.")).toHaveCount(0);
    });

    test("a filter clicked during an untouched inquiry-reply hand-off keeps Compose as it was, open, and the list where it was", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await newProject(request, "Filter hand-off");
      await patchProject(p.id, { inquiry_message: "HANDOFF-INQUIRY We are planning a fall wedding." });
      const tags = [...Array.from({ length: 10 }, (_, i) => `HANDOFF-C${i}`), "HANDOFF-JULIAN"];
      await addMany(p.id, 10, (i) => ({ direction: "in", toAddr: JULIAN, body: `HANDOFF-C${i} A question.`, sentAt: at(i + 1) }));
      await addMessage(p.id, { direction: "out", toAddr: p.email, body: "HANDOFF-JULIAN An answer.", sentAt: at(20) });
      await page.setViewportSize({ width: 1280, height: 600 });

      await page.goto(`${pageOf(p.id)}?compose=inquiry-reply`);
      const panel = page.locator("#compose");
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "true");
      await expect(panel.getByRole("heading", { name: "Their inquiry" })).toBeVisible();
      await expect(templatePicker(page)).toHaveValue("inquiry-reply");
      await hydrated(page);
      await mountedBody(page);
      await expect.poll(() => bodyText(page)).toContain("The easiest next step is a quick 15-20 minute call");
      const prefill = await bodyText(page);
      // A mark on the text box, which a remounted panel wouldn't have.
      await emailBody(page).evaluate((el) => el.setAttribute("data-e2e-mounted", "before"));
      const nav = filters(page);
      // Mid-screen, clear of the site's sticky header, so the click needs no
      // scroll of its own.
      await nav.evaluate((el) => el.scrollIntoView({ block: "center" }));
      const top = (await nav.boundingBox())!.y;

      await nav.getByRole("link", { name: /^From the client/ }).click();
      await expect(page).toHaveURL(new RegExp(`/admin/projects/${p.id}\\?compose=inquiry-reply&show=client$`));
      await expect(nav.getByRole("link", { name: /^From the client/ })).toHaveAttribute("aria-current", "page");
      await expect.poll(() => drawn(page, tags)).not.toContain("HANDOFF-JULIAN");
      await expect(emailBody(page)).toHaveAttribute("data-e2e-mounted", "before");
      expect(await bodyText(page)).toBe(prefill);
      await expect(templatePicker(page)).toHaveValue("inquiry-reply");
      await expect(panel.getByRole("heading", { name: "Their inquiry" })).toBeVisible();
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "true");
      expect(Math.abs((await nav.boundingBox())!.y - top)).toBeLessThanOrEqual(2);
    });

    test("Confirm under Needs attention: after the refresh the row leaves the list, and Confirmed. stays on the status line, focused", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await newProject(request, "Confirm filtered");
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "ATTN-EARLIER Is June open?", sentAt: at(1) });
      await addMessage(p.id, {
        direction: "in",
        status: "unverified",
        singleSender: true,
        toAddr: JULIAN,
        body: "ATTN-HELD One more thing.",
        sentAt: at(2),
      });

      await page.goto(tabOf(p.id, "&show=attention"));
      const confirm = opened(rowOn(page, "ATTN-HELD")).getByRole("button", { name: "It's from E2E" });
      await expect(async () => {
        if (await confirm.count()) await confirm.click({ timeout: 2_000 });
        await expect(threadStatus(page)).toHaveText("Confirmed.", { timeout: 5_000 });
      }).toPass({ timeout: 60_000 });
      await expect(page.getByText("Nothing under Needs attention.")).toBeVisible();
      await expect(rowOn(page, "ATTN-HELD")).toHaveCount(0);
      await expect(threadStatus(page)).toHaveText("Confirmed.");
      await expect(threadStatus(page)).toBeFocused();
    });
  });

  // ── Compose ──

  test.describe("Compose", () => {
    test("the tab alone starts the bar closed, behind Write email", async ({ adminRequest: request, adminPage: page }) => {
      const p = await newProject(request, "Bar closed");
      await page.goto(tabOf(p.id));
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "false");
      await expect(page.locator("#compose-panel")).toBeHidden();
      await expect(page.getByRole("heading", { name: "Compose email" })).toBeHidden();
    });

    test("a hand-off, a #compose link from another tab, and a kept email each open the bar with Compose in it", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await newProject(request, "Bar opens");

      await page.goto(`${pageOf(p.id)}?compose=proposal`);
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "true");
      await expect(templatePicker(page)).toHaveValue("proposal");

      await page.goto(pageOf(p.id));
      await headerWriteEmail(page).click();
      await expect(page).toHaveURL(/\?tab=messages#compose$/);
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "true");
      await expect(page.getByRole("heading", { name: "Compose email" })).toBeVisible();

      const typed = "Hi,\n\nKEPT-BAR A proposal in my words.\n\nJulian";
      await page.goto(`${pageOf(p.id)}?compose=proposal`);
      await writeRich(await mountedBody(page), typed);
      await awayAndBack(page);
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "true");
      await mountedBody(page);
      await expect.poll(() => bodyText(page)).toBe(typed);
    });

    test("on the tab with nothing kept, the header's Write email opens the bar in view and the address ends #compose", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await newProject(request, "Bar from header");
      await page.goto(tabOf(p.id));
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "false");
      // Once the page answers clicks (the bar opens, then closes again), so
      // the header link is heard by ComposeLink, not only as a bare #compose.
      await expect(async () => {
        await composeToggle(page).click({ timeout: 2_000 });
        await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "true", { timeout: 1_000 });
      }).toPass({ timeout: 60_000 });
      await closeComposeBar(page);
      await headerWriteEmail(page).click();
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "true");
      await expect(page).toHaveURL(/\?tab=messages#compose$/);
      await expect(page.getByRole("heading", { name: "Compose email" })).toBeInViewport();
    });

    test("closed with #compose already in the address, the bar opens again from Write email and from the next step's Write a reply", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await newProject(request, "Bar again");
      await patchProject(p.id, { status: "in-conversation" });
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "AGAIN-ASK Did you get our note?", sentAt: at(1) });

      await page.goto(`${tabOf(p.id)}#compose`);
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "true");
      await closeComposeBar(page);
      await headerWriteEmail(page).click();
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "true");

      await closeComposeBar(page);
      await nextStep(page).getByRole("link", { name: "Write a reply" }).click();
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "true");
      await expect(page).toHaveURL(/\?tab=messages#compose$/);
    });

    test("on the tab, the next step's hand-off opens the bar on its template", async ({ adminRequest: request, adminPage: page }) => {
      const p = await newProject(request, "Bar hand-off");
      await page.goto(tabOf(p.id));
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "false");
      await nextStep(page).getByRole("link", { name: "Draft a reply" }).click();
      await expect(page).toHaveURL(/\?compose=inquiry-reply#compose$/);
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "true");
      await expect(templatePicker(page)).toHaveValue("inquiry-reply");
    });

    test("the bar closed, then opened: the editor kept its content, never mounted again", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await newProject(request, "Bar keeps text");
      await page.goto(tabOf(p.id));
      await openComposeBar(page);
      const body = await mountedBody(page);
      const typed = "Hi,\n\nBAR-KEPT Still writing this one.\n\nJulian";
      await writeRich(body, typed);
      // A mark on the text box, which a remounted editor wouldn't have.
      await body.evaluate((el) => el.setAttribute("data-e2e-mounted", "before"));
      await closeComposeBar(page);
      await expect(body).toBeHidden();
      await openComposeBar(page);
      await expect(body).toBeVisible();
      await expect(body).toHaveAttribute("data-e2e-mounted", "before");
      await expect.poll(() => richText(body)).toBe(typed);
    });

    test("text filled by the code fires no change: a fresh template pick leaves Compose untouched under a new send key, and the AI fill and a chip change mark it touched under a new send key", async ({
      adminRequest: request,
      adminPage: page,
      fakes,
    }) => {
      const p = await newProject(request, "Filled by code");
      const planner = stampedAddress("planner");
      const panel = page.locator("#compose");
      const keys = await lostSends(page);
      await page.goto(tabOf(p.id));
      await openComposeBar(page);
      await mountedBody(page);

      // A template picked fresh, then picked fresh again: a new key each time,
      // and nothing kept, so the bar starts closed on coming back and Compose
      // opens afresh.
      await pickTemplate(page, "discovery-invite", "A quick 15-20 minute call");
      await sendLost(page, keys);
      await pickTemplate(page, "discovery-invite", "A quick 15-20 minute call");
      await sendLost(page, keys);
      expect(keys[1]).not.toBe(keys[0]);
      await awayAndBack(page);
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "false");
      await openComposeBar(page);
      await expect(templatePicker(page)).toHaveValue("");

      // A chip added: a new key, and the email is kept, chip and all.
      await mountedBody(page);
      await pickTemplate(page, "discovery-invite", "A quick 15-20 minute call");
      await sendLost(page, keys);
      await panel.getByRole("textbox", { name: "Cc", exact: true }).fill(planner);
      await panel.getByRole("button", { name: "Add", exact: true }).click();
      await expect(panel.getByRole("button", { name: `Remove ${planner}` })).toBeVisible();
      await sendLost(page, keys);
      expect(keys[3]).not.toBe(keys[2]);
      await awayAndBack(page);
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "true");
      await expect(templatePicker(page)).toHaveValue("discovery-invite");
      await expect(panel.getByRole("button", { name: `Remove ${planner}` })).toBeVisible();

      // Another template, picked fresh, then the AI's draft put in: a new key,
      // and the draft is what's kept.
      await mountedBody(page);
      await pickTemplate(page, "planning-kickoff", "time to plan");
      await sendLost(page, keys);
      await fakes.script({
        replies: ["Subject: Planning your wedding\n\nHi E2E,\n\nAI-FILLED Shall we plan the day this week?\n\nJulian"],
      });
      await panel.getByRole("button", { name: "Draft with AI" }).click();
      await expect.poll(() => bodyText(page), { timeout: 60_000 }).toContain("AI-FILLED Shall we plan the day this week?");
      await sendLost(page, keys);
      expect(keys[5]).not.toBe(keys[4]);
      await awayAndBack(page);
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "true");
      await expect(templatePicker(page)).toHaveValue("planning-kickoff");
      await mountedBody(page);
      await expect.poll(() => bodyText(page)).toContain("AI-FILLED Shall we plan the day this week?");
      expect(new Set(keys).size).toBe(keys.length);
    });

    test("a kept email after a remount comes back as the same HTML under the same send key, and a change makes a new one", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await newProject(request, "Kept remount");
      const keys = await lostSends(page);
      await page.goto(`${pageOf(p.id)}?compose=discovery-invite`);
      const body = await mountedBody(page);
      await expect.poll(() => richText(body)).toContain("A quick 15-20 minute call");
      // A line of Julian's, a word of it bold, beside the template's named links.
      await appendRich(body, "\n\nKEPT-REMOUNT See you ");
      await page.keyboard.press("ControlOrMeta+B");
      await page.keyboard.type("Saturday");
      await page.keyboard.press("ControlOrMeta+B");
      await page.keyboard.type(".");
      await expect.poll(() => richHtml(body)).toContain("<p>KEPT-REMOUNT See you <strong>Saturday</strong>.</p>");
      const html = await richHtml(body);
      await sendLost(page, keys);

      await awayAndBack(page);
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "true");
      const again = await mountedBody(page);
      await expect.poll(() => richHtml(again)).toBe(html);
      await sendLost(page, keys);
      expect(keys[1]).toBe(keys[0]);

      // Changed: a new email under a new key.
      await appendRich(again, " Thanks!");
      await expect.poll(() => richText(again)).toContain("KEPT-REMOUNT See you Saturday. Thanks!");
      await sendLost(page, keys);
      expect(keys[2]).not.toBe(keys[0]);
    });

    test("a kept template reopened through the picker, the chips unchanged, its body holding a list, comes back as the kept HTML under the same send key", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await newProject(request, "Kept list");
      const keys = await lostSends(page);
      await page.goto(tabOf(p.id));
      await openComposeBar(page);
      const body = await mountedBody(page);
      await pickTemplate(page, "planning-kickoff", "time to plan");
      await writeRich(body, "Hi,\n\nFor Saturday:\n- First look at two\n- Portraits at four\n\nJulian");
      await expect.poll(() => richHtml(body)).toContain("<ul><li>First look at two</li><li>Portraits at four</li></ul>");
      const html = await richHtml(body);
      await sendLost(page, keys);

      // Another template looked at, then this one picked again.
      await pickTemplate(page, "questionnaire-reminder", "finishing the form");
      expect(await richText(body)).not.toContain("First look at two");
      await templatePicker(page).selectOption("planning-kickoff");
      await expect.poll(() => richHtml(body)).toBe(html);
      await sendLost(page, keys);
      expect(keys[1]).toBe(keys[0]);
    });
  });

  // ── The rail and the summary ──

  test.describe("The rail and the summary", () => {
    test("the rail sits beside the thread on a wide screen; on a narrow one the summary, the bar, the thread and the filing address follow in that order, and so does the keyboard", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const p = await newProject(request, "Rail");
      // Julian's own sends: nothing to press inside the rows.
      await addMessage(p.id, { direction: "out", toAddr: p.email, body: "RAIL-ONE A first note.", sentAt: at(1) });
      await addMessage(p.id, { direction: "out", toAddr: p.email, body: "RAIL-TWO A second note.", sentAt: at(2) });
      const box = async (l: Locator) => (await l.boundingBox())!;

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(tabOf(p.id));
      await hydrated(page);
      const wide = {
        summary: await box(summaryCard(page)),
        list: await box(thread(page)),
        filing: await box(filingCard(page)),
      };
      expect(wide.summary.x).toBeGreaterThanOrEqual(wide.list.x + wide.list.width);
      expect(Math.abs(wide.filing.x - wide.summary.x)).toBeLessThanOrEqual(1);
      expect(wide.filing.y).toBeGreaterThanOrEqual(wide.summary.y + wide.summary.height);

      await page.setViewportSize(PHONE);
      const narrow = [
        await box(summaryCard(page)),
        await box(composeToggle(page)),
        await box(thread(page)),
        await box(filingCard(page)),
      ];
      for (let i = 1; i < narrow.length; i++) {
        expect(narrow[i].y, `part ${i}`).toBeGreaterThanOrEqual(narrow[i - 1].y + narrow[i - 1].height);
      }
      // The keyboard follows: from the summary's Update to the bar, and from
      // the thread's last row to the filing address.
      await summaryCard(page).getByRole("button", { name: "Update", exact: true }).focus();
      await page.keyboard.press("Tab");
      await expect(composeToggle(page)).toBeFocused();
      await page.locator("#thread-messages > li").last().locator("summary").focus();
      await page.keyboard.press("Tab");
      expect(await filingCard(page).evaluate((el) => el.contains(document.activeElement))).toBe(true);
    });

    test("the summary: a newer message reads as 1 newer, and Update covers it", async ({
      adminRequest: request,
      adminPage: page,
      fakes,
    }) => {
      const p = await newProject(request, "Summary newer");
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "NEWER-ONE Is June open?", sentAt: at(1) });
      await addMessage(p.id, { direction: "out", toAddr: p.email, body: "NEWER-TWO It is.", sentAt: at(2) });
      await seedSummary(p.id);
      const added = await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "NEWER-THREE One more question.", sentAt: at(3) });

      await page.goto(tabOf(p.id));
      await expect(coveredLine(page)).toHaveText(/^Through .+, 2 messages\. 1 newer\.$/);
      const since = (await fakes.calls("ai")).length;
      await fakes.script({ replies: [summaryAnswer("NEWER-STANDING They asked one more question.")] });
      expect((await pressUpdate(page)).status()).toBe(200);
      await expect(summaryCard(page)).toContainText("NEWER-STANDING They asked one more question.");
      await expect(coveredLine(page)).toHaveText(/^Through .+, 3 messages\.$/);
      expect((await savedSummary(p.id))?.through.ids).toContain(added);
      const calls = await chatsSince(fakes, since);
      expect(calls).toHaveLength(1);
      expect(promptOf(calls[0])).toContain("NEWER-THREE One more question.");
    });

    test("the summary: a held reply confirmed after it and a row moved in with an older time each count as newer", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const client = stampedAddress("counted client");
      const p = await newProject(request, "Summary counted", { email: client });
      const q = await newProject(request, "Summary counted source", { email: client });
      const seen = await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "COUNT-SEEN Is June open?", sentAt: at(2) });
      const held = await addMessage(p.id, {
        direction: "in",
        status: "unverified",
        singleSender: true,
        toAddr: JULIAN,
        body: "COUNT-HELD One more thing.",
        sentAt: at(3),
      });
      const elsewhere = await addMessage(q.id, { direction: "in", toAddr: JULIAN, body: "COUNT-MOVED Filed on the other one.", sentAt: at(1) });
      await seedSummary(p.id, { ids: [seen] });

      expect((await act(request, "confirm", p.id, held)).status()).toBe(200);
      const moved = await request.post(MOVE_ROUTE, { data: { projectId: q.id, messageId: elsewhere, to: p.id } });
      expect(moved.status(), await moved.text()).toBe(200);

      await page.goto(tabOf(p.id));
      await expect(coveredLine(page)).toHaveText(/^Through .+, 1 message\. 2 newer\.$/);
    });

    test("the summary: a covered row moved out marks it changed, and Update reads the thread afresh without the last summary", async ({
      adminRequest: request,
      adminPage: page,
      fakes,
    }) => {
      test.slow();
      const client = stampedAddress("changed client");
      const p = await newProject(request, "Summary changed", { email: client });
      const q = await newProject(request, "Summary changed target", { email: client });
      // Past forty rows, so an Update would bring the last summary up to
      // date if nothing had changed: only "changed" makes it read afresh.
      await addMany(p.id, 41, (i) => ({
        direction: i % 2 ? "out" : "in",
        toAddr: i % 2 ? p.email : JULIAN,
        body: `CHANGED-EARLIER-${String(i).padStart(2, "0")} An earlier message.`,
        sentAt: at(i + 1),
      }));
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "CHANGED-KEEP Is June open?", sentAt: at(50) });
      const leaving = await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "CHANGED-LEAVES This one is theirs.", sentAt: at(51) });
      await seedSummary(p.id, { result: { standing: "CHANGED-LAST-SUMMARY Where it stood." } });
      const moved = await request.post(MOVE_ROUTE, { data: { projectId: p.id, messageId: leaving, to: q.id } });
      expect(moved.status(), await moved.text()).toBe(200);

      await page.goto(tabOf(p.id));
      await expect(coveredLine(page)).toContainText("Changed since this summary.");
      await expect(coveredLine(page)).not.toContainText("newer");
      const since = (await fakes.calls("ai")).length;
      await fakes.script({ replies: [summaryAnswer("CHANGED-STANDING Read afresh.")] });
      expect((await pressUpdate(page)).status()).toBe(200);
      const prompt = promptOf((await chatsSince(fakes, since))[0]);
      expect(prompt).toContain("The messages on the thread, oldest first:");
      expect(prompt).toContain("CHANGED-EARLIER-00 An earlier message.");
      expect(prompt).toContain("CHANGED-KEEP Is June open?");
      expect(prompt).not.toContain("CHANGED-LEAVES");
      expect(prompt).not.toContain("CHANGED-LAST-SUMMARY");
      expect(prompt).not.toContain("The last summary");
      await expect(coveredLine(page)).not.toContainText("Changed since this summary.");
    });

    test("the summary: past forty rows, Update reads the last summary and only the rows it doesn't cover", async ({
      adminRequest: request,
      adminPage: page,
      fakes,
    }) => {
      test.slow();
      const p = await newProject(request, "Summary long update");
      const covered = await addMany(p.id, 41, (i) => ({
        direction: i % 2 ? "out" : "in",
        toAddr: i % 2 ? p.email : JULIAN,
        body: `EARLIER-${String(i).padStart(2, "0")} An earlier message.`,
        sentAt: at(i + 1),
      }));
      await seedSummary(p.id, { ids: covered, result: { standing: "LONG-LAST-SUMMARY Where it stood." } });
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "LATER-A A new question.", sentAt: at(50) });
      await addMessage(p.id, { direction: "out", toAddr: p.email, body: "LATER-B A new answer.", sentAt: at(51) });

      await page.goto(tabOf(p.id));
      await expect(coveredLine(page)).toHaveText(/^Through .+, 41 messages\. 2 newer\.$/);
      const since = (await fakes.calls("ai")).length;
      await fakes.script({ replies: [summaryAnswer("LONG-STANDING Brought up to date.")] });
      expect((await pressUpdate(page)).status()).toBe(200);
      const prompt = promptOf((await chatsSince(fakes, since))[0]);
      expect(prompt).toContain("The last summary, written from the earlier messages:");
      expect(prompt).toContain("LONG-LAST-SUMMARY Where it stood.");
      expect(prompt).toContain("The messages since the last summary, oldest first:");
      expect(prompt).toContain("LATER-A A new question.");
      expect(prompt).toContain("LATER-B A new answer.");
      expect(prompt).not.toContain("EARLIER-");
    });

    test("the summary: held, dropped, bounced and founding rows and a confirmation are never in the prompt or counted as newer", async ({
      adminRequest: request,
      adminPage: page,
      fakes,
    }) => {
      const p = await seedEmailInquiry(request, "Summary skips", {
        text: "FOUNDING-ROW Are you free June 6, 2027?",
        sentAt: at(1),
      });
      await patchProject(p.id, { inquiry_message: "INQUIRY-WORDS We would love to talk about our wedding." });
      const read = [
        await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "READ-CLIENT What time does it start?", sentAt: at(2) }),
        await addMessage(p.id, { direction: "out", toAddr: p.email, body: "READ-JULIAN It starts at four.", sentAt: at(3) }),
      ];
      await addMessage(p.id, {
        direction: "in",
        status: "unverified",
        singleSender: true,
        toAddr: JULIAN,
        body: "SKIP-HELD Unverified.",
        sentAt: at(4),
      });
      await addMessage(p.id, { direction: "in", status: "dropped", toAddr: JULIAN, body: "SKIP-DROPPED Out of the office.", sentAt: at(5) });
      await addMessage(p.id, { direction: "out", status: "bounced", toAddr: p.email, body: "SKIP-BOUNCED The timeline.", sentAt: at(6) });
      await addMessage(p.id, {
        direction: "out",
        kind: "confirmation",
        toAddr: p.email,
        body: "SKIP-CONFIRMATION We got your answers.",
        sentAt: at(7),
      });
      await seedSummary(p.id, { ids: read });

      await page.goto(tabOf(p.id));
      await expect(coveredLine(page)).toHaveText(/^Through .+, 2 messages\.$/);
      const since = (await fakes.calls("ai")).length;
      await fakes.script({ replies: [summaryAnswer("SKIPS-STANDING It starts at four.")] });
      expect((await pressUpdate(page)).status()).toBe(200);
      const prompt = promptOf((await chatsSince(fakes, since))[0]);
      expect(prompt).toContain("READ-CLIENT What time does it start?");
      expect(prompt).toContain("READ-JULIAN It starts at four.");
      expect(prompt).toContain("INQUIRY-WORDS");
      expect(prompt).not.toContain("FOUNDING-ROW");
      expect(prompt).not.toContain("SKIP-");
      expect([...((await savedSummary(p.id))?.through.ids ?? [])].sort()).toEqual([...read].sort());
    });

    test("the summary: a bad answer or a 413 on Update is a 502, and the summary saved before stays", async ({
      adminRequest: request,
      adminPage: page,
      fakes,
    }) => {
      const p = await newProject(request, "Summary update fails");
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "FAILS-ONE Is June open?", sentAt: at(1) });
      await addMessage(p.id, { direction: "out", toAddr: p.email, body: "FAILS-TWO It is.", sentAt: at(2) });
      await seedSummary(p.id, { result: { standing: "OLD-STANDING Where it stood." } });

      await page.goto(tabOf(p.id));
      await expect(summaryCard(page)).toContainText("OLD-STANDING Where it stood.");
      const failures: [string, Script][] = [
        ["a bad answer", { replies: ["This is not a summary at all."] }],
        ["a 413 on both models", { tooLarge: ["*"] }],
      ];
      for (const [why, script] of failures) {
        await fakes.script(script);
        expect((await pressUpdate(page)).status(), why).toBe(502);
        await expect(summaryCard(page).getByRole("alert")).toHaveText(BAD_ANSWER);
        await expect(summaryCard(page)).toContainText("OLD-STANDING Where it stood.");
        expect((await savedSummary(p.id))?.result.standing, why).toBe("OLD-STANDING Where it stood.");
      }
    });

    test("the summary never reaches the portal, View as client or a draft's prompt", async ({
      adminRequest: request,
      adminPage: page,
      portalPage,
      fakes,
    }) => {
      const mark = "SUMMARY-FOR-JULIAN";
      const p = await newProject(request, "Summary private");
      await addMessage(p.id, { direction: "in", toAddr: JULIAN, subject: "Timeline", body: "PRIVATE-ASK Could you send the timeline?", sentAt: at(1) });
      await seedSummary(p.id, {
        result: {
          standing: `${mark} They want the timeline.`,
          decided: [`${mark} decided.`],
          waitingOnJulian: [`${mark} the timeline.`],
          keyFacts: [{ fact: `${mark} fact.`, date: "Dec 1" }],
        },
      });

      await page.goto(tabOf(p.id));
      await expect(summaryCard(page)).toContainText(`${mark} They want the timeline.`);

      await page.goto(`${pageOf(p.id)}/client`);
      await expect(rowOn(page, "PRIVATE-ASK")).toBeVisible();
      expect(await page.content()).not.toContain(mark);

      const portal = await portalPage(p.email);
      await portal.goto(portalOf(p.id));
      await expect(rowOn(portal, "PRIVATE-ASK")).toBeVisible();
      expect(await portal.content()).not.toContain(mark);

      // The drafter's request, voice samples and all.
      const since = (await fakes.calls("ai")).length;
      await fakes.script({ replies: ["Subject: Re: Timeline\n\nHi,\n\nHere it is.\n\nJulian"] });
      const drafted = await request.post("/api/admin/draft-email", { data: { projectId: p.id } });
      expect(drafted.status(), await drafted.text()).toBe(200);
      const asked = await chatsSince(fakes, since);
      expect(asked.length).toBeGreaterThan(0);
      expect(JSON.stringify(asked.map((c) => c.body))).not.toContain(mark);
    });

    // The tab makes the first summary itself in these, once per browser tab.
    test.describe("the first summary, made by the tab", () => {
      test.use({ summaryAutoRun: true });

      test("the summary: opened on mail with none saved, the tab makes one after the page draws, saves the rows it covers and says what it covers", async ({
        adminRequest: request,
        adminPage: page,
        fakes,
      }) => {
        const p = await newProject(request, "Summary first");
        const ids = [
          await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "FIRST-ASK Are you free on June 12?", sentAt: at(1) }),
          await addMessage(p.id, { direction: "out", toAddr: p.email, body: "FIRST-ANSWER I am, and I would love to.", sentAt: at(2) }),
          await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "FIRST-YES Please hold it for us.", sentAt: at(3) }),
        ];
        // Held, so the summary doesn't read it.
        await addMessage(p.id, {
          direction: "in",
          status: "unverified",
          singleSender: true,
          toAddr: JULIAN,
          body: "FIRST-HELD Unverified.",
          sentAt: at(4),
        });
        const since = (await fakes.calls("ai")).length;
        await fakes.script({
          replies: [
            summaryAnswer("FIRST-STANDING They want June 12 held.", {
              decided: ["June 12 is held."],
              keyFacts: [{ fact: "The wedding is on June 12.", date: "Dec 1" }],
            }),
          ],
        });
        const posts = summaryPosts(page);
        const answered = summaryAnswered(page);

        await page.goto(tabOf(p.id));
        expect((await answered).status()).toBe(200);
        await expect(summaryCard(page)).toContainText("FIRST-STANDING They want June 12 held.");
        await expect(summaryCard(page).getByRole("heading", { name: "Decided" })).toBeVisible();
        await expect(summaryCard(page).getByRole("heading", { name: "Key facts" })).toBeVisible();
        await expect(coveredLine(page)).toHaveText(/^Through .+, 3 messages\.$/);
        expect(posts).toHaveLength(1);
        expect(await chatsSince(fakes, since)).toHaveLength(1);
        const saved = await savedSummary(p.id);
        expect([...(saved?.through.ids ?? [])].sort()).toEqual([...ids].sort());
        expect(saved?.through).toMatchObject({ count: 3, left: 0, messageId: ids[2] });
        expect(saved?.result.standing).toBe("FIRST-STANDING They want June 12 held.");
      });

      test("the summary: the tab switched while the first one runs, then back, makes one call", async ({
        adminRequest: request,
        adminPage: page,
        fakes,
      }) => {
        const p = await newProject(request, "Summary switch");
        await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "SWITCH-ONE Is June open?", sentAt: at(1) });
        await addMessage(p.id, { direction: "out", toAddr: p.email, body: "SWITCH-TWO It is.", sentAt: at(2) });
        const since = (await fakes.calls("ai")).length;
        await fakes.script({ replies: [summaryAnswer("SWITCH-STANDING June is open.")] });
        const posts = summaryPosts(page);
        // The first run is held on its way until the tab has been left and
        // opened again.
        let release = () => {};
        const gate = new Promise<void>((resolve) => (release = resolve));
        await page.route(`**${AI_ROUTE}`, async (route) => {
          await gate;
          await route.continue();
        });
        const answered = summaryAnswered(page);
        try {
          await page.goto(tabOf(p.id));
          await expect.poll(() => posts.length, { timeout: 60_000 }).toBe(1);
          // The card isn't left bare while the first one is written.
          await expect(page.getByText("No summary yet.")).toBeVisible();
          await projectTabs(page).getByRole("link", { name: "Overview", exact: true }).click();
          await expect(page.getByText("No inquiry message on this project.")).toBeVisible();
          await projectTabs(page).getByRole("link", { name: "Messages", exact: true }).click();
          await hydrated(page);
        } finally {
          release();
        }
        expect((await answered).status()).toBe(200);
        await expect(summaryCard(page)).toContainText("SWITCH-STANDING June is open.");
        expect(posts).toHaveLength(1);
        expect(await chatsSince(fakes, since)).toHaveLength(1);
        await page.unroute(`**${AI_ROUTE}`);
      });

      test("the summary: a failed first run, a bad answer or a 413, shows its error and Update, and doesn't run again in that browser tab", async ({
        adminRequest: request,
        adminPage: page,
        fakes,
      }) => {
        const posts = summaryPosts(page);
        const failures: [string, Script][] = [
          ["Bad answer", { replies: ["This is not a summary at all."] }],
          ["Too large", { tooLarge: ["*"] }],
        ];
        for (const [why, script] of failures) {
          const p = await newProject(request, `Summary first fails ${why}`);
          await addMessage(p.id, { direction: "in", toAddr: JULIAN, body: "FAILED-ONE Is June open?", sentAt: at(1) });
          await addMessage(p.id, { direction: "out", toAddr: p.email, body: "FAILED-TWO It is.", sentAt: at(2) });
          await fakes.script(script);
          const before = posts.length;
          const answered = summaryAnswered(page);

          await page.goto(tabOf(p.id));
          expect((await answered).status(), why).toBe(502);
          await expect(summaryCard(page).getByRole("alert")).toHaveText(BAD_ANSWER);
          await expect(summaryCard(page).getByRole("button", { name: "Update", exact: true })).toBeVisible();
          expect(await savedSummary(p.id), why).toBeUndefined();

          // The same browser tab again: a reload, then another tab of the page and back.
          await page.reload();
          await hydrated(page);
          await projectTabs(page).getByRole("link", { name: "Overview", exact: true }).click();
          await expect(page.getByText("No inquiry message on this project.")).toBeVisible();
          await projectTabs(page).getByRole("link", { name: "Messages", exact: true }).click();
          await hydrated(page);
          await expect(summaryCard(page).getByText("No summary yet.")).toBeVisible();
          expect(posts.length - before, why).toBe(1);
        }
      });

      test("the summary: a first one on sixty long rows keeps the whole request within the limit, and leaves the oldest out, saying how many", async ({
        adminRequest: request,
        adminPage: page,
        fakes,
      }) => {
        test.slow();
        const p = await newProject(request, "Summary sixty");
        const tags = Array.from({ length: 60 }, (_, i) => `LONG-${String(i).padStart(2, "0")}`);
        const long = (tag: string) => `${tag} ${"plain words about the wedding day ".repeat(60)}`.slice(0, 1_600);
        await addMany(p.id, 60, (i) => ({
          direction: i % 2 ? "out" : "in",
          toAddr: i % 2 ? p.email : JULIAN,
          body: long(tags[i]),
          sentAt: at(i + 1),
        }));
        const since = (await fakes.calls("ai")).length;
        await fakes.script({ replies: [summaryAnswer("SIXTY-STANDING A long thread.")] });
        const answered = summaryAnswered(page);

        await page.goto(tabOf(p.id));
        expect((await answered).status()).toBe(200);
        const calls = await chatsSince(fakes, since);
        expect(calls).toHaveLength(1);
        for (const call of calls) {
          const size = contentsOf(call).reduce((n, m) => n + m.content.length, 0);
          expect(size, String(call.body?.model)).toBeLessThanOrEqual(REQUEST_LIMIT);
        }
        const prompt = promptOf(calls[0]);
        const left = Number(prompt.match(/\((\d+) earlier messages? left out for length\.\)/)?.[1] ?? 0);
        expect(left).toBeGreaterThan(0);
        // The oldest are the ones left out.
        expect(tags.filter((tag) => prompt.includes(`${tag} `))).toEqual(tags.slice(left));
        await expect(coveredLine(page)).toContainText(
          left === 1 ? "The oldest one was left out for length." : `The oldest ${left} were left out for length.`,
        );
        await expect(coveredLine(page)).toContainText("60 messages.");
        const saved = await savedSummary(p.id);
        expect(saved?.through).toMatchObject({ count: 60, left });
        expect(saved?.through.ids).toHaveLength(60);
      });

      test("the summary: a thread whose rows are all held or dropped makes no call", async ({
        adminRequest: request,
        adminPage: page,
        fakes,
      }) => {
        const p = await newProject(request, "Summary none to read");
        await addMessage(p.id, {
          direction: "in",
          status: "unverified",
          singleSender: true,
          toAddr: JULIAN,
          body: "NONE-HELD Unverified.",
          sentAt: at(1),
        });
        await addMessage(p.id, { direction: "in", status: "dropped", toAddr: JULIAN, body: "NONE-DROPPED Out of the office.", sentAt: at(2) });
        const since = (await fakes.calls("ai")).length;
        const posts = summaryPosts(page);

        await page.goto(tabOf(p.id));
        await hydrated(page);
        await expect(summaryCard(page).getByText("No summary yet.")).toBeVisible();
        await page.reload();
        await hydrated(page);
        await expect(summaryCard(page).getByText("No summary yet.")).toBeVisible();
        expect(posts).toHaveLength(0);
        expect(await chatsSince(fakes, since)).toHaveLength(0);
      });
    });
  });

  // ── A booking's sessions ──

  // A booking's sessions share one conversation: every session's tab holds
  // every session's rows and events, each on its own session for what its
  // buttons do, and the summary is the booking's.
  test.describe("A booking's sessions", () => {
    // Edge row: a booking session's tab.
    test("either session's tab holds every session's messages and events by time, each naming its session and each drawn once, and the filters run across them", async ({
      adminRequest: request,
      adminPage: page,
      baseURL,
    }) => {
      const b = await engagementAndWedding(request, "Booking tab", {
        engagement: { status: "planning" },
        wedding: { status: "planning" },
      });
      const { engagement, wedding } = b;
      const portal = `${new URL(baseURL!).origin}${portalOf(engagement.id)}`;
      // The same two events on both sessions, under the same ids.
      const shared = (n: number) => ({
        id: "proposal",
        type: "proposal",
        label: "Proposal",
        url: "https://links.example.com/proposal",
        uploadedBy: "julian",
        uploadedAt: at(n),
      });
      await patchProject(engagement.id, { questionnaire_at: at(2), documents: [shared(4)] });
      await patchProject(wedding.id, { questionnaire_at: at(6), documents: [shared(8)] });
      const add = (id: string, tag: string, n: number, incoming: boolean, more = "") =>
        addMessage(id, {
          direction: incoming ? "in" : "out",
          toAddr: incoming ? JULIAN : wedding.email,
          body: `${tag} A message on the booking.${more}`,
          sentAt: at(n),
        });
      await add(engagement.id, "TAB-ENG-ASK", 1, true, ` Our page is ${portal}`);
      await add(wedding.id, "TAB-WED-ASK", 3, true);
      await add(engagement.id, "TAB-ENG-ANSWER", 5, false);
      await add(wedding.id, "TAB-WED-ANSWER", 7, false);

      const tags = ["TAB-ENG-ASK", "TAB-WED-ASK", "TAB-ENG-ANSWER", "TAB-WED-ANSWER"];
      const answers = "Questionnaire answers came in";
      const E = engagement.session;
      const W = wedding.session;
      const rows: [string, string][] = [
        ["Shared: Proposal", W],
        ["TAB-WED-ANSWER", W],
        [answers, W],
        ["TAB-ENG-ANSWER", E],
        ["Shared: Proposal", E],
        ["TAB-WED-ASK", W],
        [answers, E],
        ["TAB-ENG-ASK", E],
      ];
      // React says so in the console (in development) when two rows share a
      // key, and may then draw one twice or leave one behind.
      const keyWarnings: string[] = [];
      page.on("console", (m) => {
        if (/same key/i.test(m.text())) keyWarnings.push(m.text());
      });

      for (const on of [wedding, engagement]) {
        await page.goto(tabOf(on.id));
        await expect.poll(() => drawn(page, tags), on.session).toEqual(rows.map(([text]) => text));
        expect(await sessionsDrawn(page, [E, W]), on.session).toEqual(rows.map(([, session]) => session));
        // The name follows the row's time, before its status.
        await expect(lineOne(rowOn(page, "TAB-ENG-ASK"))).toContainText(`M · ${E} · Received`);
        // A row's links read by its own session's words, on either tab.
        await openRow(rowOn(page, "TAB-ENG-ASK"));
        await expect(
          opened(rowOn(page, "TAB-ENG-ASK")).getByRole("link", { name: LINK_WORDS.portal, exact: true }),
        ).toHaveAttribute("href", portal);

        await filters(page).getByRole("link", { name: "From the client (2)", exact: true }).click();
        await expect.poll(() => drawn(page, tags), on.session).toEqual(["TAB-WED-ASK", "TAB-ENG-ASK"]);
        await expect(filters(page).getByRole("link", { name: "From Julian (2)", exact: true })).toBeVisible();
        await filters(page).getByRole("link", { name: "All", exact: true }).click();
        await expect.poll(() => drawn(page, tags), on.session).toEqual(rows.map(([text]) => text));
      }
      expect(keyWarnings).toEqual([]);
    });

    // Edge row: swapped roles.
    test("with the two people's roles swapped between the sessions, each carries one name on every row, as the page's session has them", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const avery = stampedAddress("roles avery");
      const sam = stampedAddress("roles sam");
      const { engagement, wedding } = await engagementAndWedding(request, "Booking roles", {
        wedding: { status: "planning", email: avery, client_name: "Avery Lane", partner_email: sam, partner_name: "Sam Reed" },
        engagement: { status: "planning", email: sam, client_name: "Sam Reed", partner_email: avery, partner_name: "Avery Lane" },
      });
      await addMessage(engagement.id, {
        direction: "out",
        toAddr: `${sam}, ${avery}`,
        body: "ROLES-JULIAN The gallery is on its way.",
        sentAt: at(1),
      });
      const wrote = (id: string, from: string, tag: string, n: number) =>
        addMessage(id, { direction: "in", fromAddr: from, toAddr: JULIAN, body: `${tag} A question.`, sentAt: at(n) });
      await wrote(wedding.id, `Avery Lane <${avery}>`, "ROLES-AVERY-WED", 2);
      await wrote(engagement.id, `Avery Lane <${avery}>`, "ROLES-AVERY-ENG", 3);
      await wrote(engagement.id, `Sam Reed <${sam}>`, "ROLES-SAM-ENG", 4);
      await wrote(wedding.id, `Sam Reed <${sam}>`, "ROLES-SAM-WED", 5);

      const reads: { on: string; averyAs: string; samAs: string }[] = [
        { on: wedding.id, averyAs: "Avery Lane · Reply", samAs: "Sam (partner) · Reply" },
        { on: engagement.id, averyAs: "Avery (partner) · Reply", samAs: "Sam Reed · Reply" },
      ];
      for (const { on, averyAs, samAs } of reads) {
        await page.goto(tabOf(on));
        for (const tag of ["ROLES-AVERY-WED", "ROLES-AVERY-ENG"]) await expect(lineOne(rowOn(page, tag)), tag).toContainText(averyAs);
        for (const tag of ["ROLES-SAM-WED", "ROLES-SAM-ENG"]) await expect(lineOne(rowOn(page, tag)), tag).toContainText(samAs);
        await expect(lineTwo(rowOn(page, "ROLES-JULIAN"))).toContainText("To: Sam, Avery · ROLES-JULIAN");
      }
    });

    // Edge row: Confirm or Release on another session's row.
    test("Confirm and Release on another session's rows act on the session each is on", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const { engagement, wedding } = await engagementAndWedding(request, "Booking held rows", {
        engagement: { status: "planning" },
        wedding: { status: "planning" },
      });
      const held = await addMessage(engagement.id, {
        direction: "in",
        status: "unverified",
        singleSender: true,
        toAddr: JULIAN,
        subject: "Start time",
        body: "ACROSS-HELD Can we start at two?",
        sentAt: at(1),
      });
      const relay = await addMessage(engagement.id, {
        direction: "out",
        kind: "relay",
        status: "unverified",
        toAddr: engagement.email,
        subject: "Re: Start time",
        body: "ACROSS-RELAY Two works for me.",
        sentAt: at(2),
      });
      await addMessage(wedding.id, { direction: "out", toAddr: wedding.email, body: "ACROSS-NEWEST A note.", sentAt: at(3) });
      const acted: { action: string; projectId: string; messageId: string }[] = [];
      page.on("request", (r) => {
        if (r.method() === "POST" && new URL(r.url()).pathname === "/api/admin/messages") acted.push(r.postDataJSON());
      });

      await page.goto(tabOf(wedding.id));
      const confirm = opened(rowOn(page, "ACROSS-HELD")).getByRole("button", { name: "It's from E2E" });
      await expect(confirm).toBeVisible();
      await expect(async () => {
        if (await confirm.count()) await confirm.click({ timeout: 2_000 });
        await expect(threadStatus(page)).toHaveText("Confirmed.", { timeout: 5_000 });
      }).toPass({ timeout: 60_000 });
      await expect(lineOne(rowOn(page, "ACROSS-HELD"))).toContainText("Received");
      expect(await readMessage(held, "project_id, status")).toEqual({ project_id: engagement.id, status: "received" });

      const release = opened(rowOn(page, "ACROSS-RELAY")).getByRole("button", { name: "Release to E2E" });
      await expect(async () => {
        if (await release.count()) await release.click({ timeout: 2_000 });
        await expect(threadStatus(page)).toHaveText("Sent to E2E.", { timeout: 5_000 });
      }).toPass({ timeout: 60_000 });
      // What went is recorded on the engagement, from the held copy there.
      expect(await readMessageByKey(`release-${relay}`, "project_id, status")).toEqual({
        project_id: engagement.id,
        status: "sent",
      });

      expect(acted).toContainEqual({ action: "confirm", projectId: engagement.id, messageId: held });
      expect(acted).toContainEqual({ action: "release", projectId: engagement.id, messageId: relay });
      expect(acted.filter((a) => a.projectId !== engagement.id)).toEqual([]);
    });

    // Edge rows: Move on another session's row; Move between two sessions of
    // a booking.
    test("Move leaves out the row's own session and offers the page's, and warns about an answer from Gmail only when the message leaves the booking", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const b = await engagementAndWedding(request, "Booking move", {
        engagement: { status: "planning" },
        wedding: { status: "planning" },
      });
      const { engagement, wedding } = b;
      const titled = (p: { name: string }) => projectDisplayName({ clientName: p.name, serviceType: "weddings" });
      const outside = await newProject(request, "Booking move outside", { email: wedding.email });
      // A session whose partner was changed by hand: another couple's now, so
      // an answer wouldn't follow the message there either.
      const apart = await newProject(request, "Booking move apart", { email: wedding.email });
      await linkProjects(request, b.id, [apart]);
      await patchProject(apart.id, { partner_email: stampedAddress("booking move apart") });
      const row = await addMessage(engagement.id, {
        direction: "in",
        toAddr: JULIAN,
        subject: "A question",
        body: "SHIFT-ENG Do you travel?",
        sentAt: at(1),
      });
      await addMessage(wedding.id, { direction: "in", toAddr: JULIAN, body: "SHIFT-WED What time is sunset?", sentAt: at(2) });

      await page.goto(tabOf(wedding.id));
      const offered = async (tag: string) => {
        await openRow(rowOn(page, tag));
        const list = await openMove(rowOn(page, tag));
        return list.locator("option").evaluateAll((options) => options.map((o) => (o as HTMLOptionElement).value));
      };
      const onWedding = await offered("SHIFT-WED");
      expect(onWedding).toContain(engagement.id);
      expect(onWedding).not.toContain(wedding.id);
      const onEngagement = await offered("SHIFT-ENG");
      expect(onEngagement).toContain(wedding.id);
      expect(onEngagement).not.toContain(engagement.id);

      const warned = (title: string) =>
        `Move this email to ${title}? If you answer its alert in Gmail, your answer won't be sent. Write from ${title}.`;
      const moving = rowOn(page, "SHIFT-ENG");
      expect(await askMove(page, moving, outside.id, false)).toBe(warned(titled(outside)));
      expect(await askMove(page, moving, apart.id, false)).toBe(warned(titled(apart)));
      expect(await askMove(page, moving, wedding.id, true)).toBe(`Move this email to ${wedding.title}?`);
      await expect(threadStatus(page)).toContainText(`Moved to ${wedding.title}. Write from there.`);
      expect((await readMessage(row, "project_id"))?.project_id).toBe(wedding.id);
    });

    // Edge row: Reply when the client's newest message is on another session.
    test("Reply on another session's row goes to that session with its Compose open", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const { engagement, wedding } = await engagementAndWedding(request, "Booking reply", {
        engagement: { status: "planning" },
        wedding: { status: "planning" },
      });
      await addMessage(wedding.id, { direction: "in", toAddr: JULIAN, body: "HOLDER-WED-ASK Is June open?", sentAt: at(1) });
      await addMessage(wedding.id, { direction: "out", toAddr: wedding.email, body: "HOLDER-WED-ANSWER It is.", sentAt: at(2) });
      await addMessage(engagement.id, { direction: "in", toAddr: JULIAN, body: "HOLDER-ENG-ASK Where do we meet?", sentAt: at(3) });

      await page.goto(tabOf(wedding.id));
      const reply = replyLink(rowOn(page, "HOLDER-ENG-ASK"));
      await expect(reply).toHaveAttribute("href", `${tabOf(engagement.id)}#compose`);
      await expect(thread(page).getByRole("link", { name: "Reply", exact: true })).toHaveCount(1);
      await expect(thread(page).getByRole("button", { name: "Reply", exact: true })).toHaveCount(0);
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "false");
      await reply.click();
      await expect(page).toHaveURL(new RegExp(`/admin/projects/${engagement.id}\\?tab=messages#compose$`));
      await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "true");
      await mountedBody(page);
      // There, the answer goes from this page.
      await expect(replyButton(rowOn(page, "HOLDER-ENG-ASK"))).toBeVisible();
    });

    // Edge row: the client writes on a Complete engagement while the wedding
    // is in Planning.
    test("a client writing on a Complete engagement: the wedding's Answer step, Today's row and Reply all open the engagement", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const { engagement, wedding } = await engagementAndWedding(request, "Booking complete", {
        engagement: { status: "complete" },
        wedding: { status: "planning" },
      });
      await addMessage(wedding.id, { direction: "in", toAddr: JULIAN, body: "PRINTS-WED-ASK Is June open?", sentAt: at(1) });
      await addMessage(wedding.id, { direction: "out", toAddr: wedding.email, body: "PRINTS-WED-ANSWER It is.", sentAt: at(2) });
      await addMessage(engagement.id, { direction: "in", toAddr: JULIAN, body: "PRINTS-ENG-ASK Could we order prints?", sentAt: at(3) });
      const answering = `${tabOf(engagement.id)}#compose`;

      await page.goto(tabOf(wedding.id));
      await expect(nextStep(page)).toContainText("Answer E2E");
      await expect(nextStep(page)).toContainText(`Session: ${engagement.session}.`);
      await expect(nextStep(page).getByRole("link", { name: "Write a reply" })).toHaveAttribute("href", answering);
      await expect(replyLink(rowOn(page, "PRINTS-ENG-ASK"))).toHaveAttribute("href", answering);

      await page.goto("/admin/projects");
      const row = todayRowsOf(page, engagement.id);
      await expect(row).toHaveText([/^E2E wrote (today|yesterday), not answered yet/]);
      await expect(row.getByRole("link", { name: "Reply", exact: true })).toHaveAttribute("href", answering);
      await expect(todayRowsOf(page, wedding.id)).toHaveCount(0);

      await page.goto(tabOf(engagement.id));
      await expect(nextStep(page)).toContainText("Answer E2E");
      await expect(nextStep(page)).not.toContainText("Session:");
      await expect(replyButton(rowOn(page, "PRINTS-ENG-ASK"))).toBeVisible();
    });

    // Edge row: a held email on A, before and after Julian writes on B (the
    // drafter's side is in draft-email.spec.ts).
    test("a held email stays its own session's: its check step and Today row stand while the other session is answered, and the other never shows it as its step", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const { engagement, wedding } = await engagementAndWedding(request, "Booking held step", {
        engagement: { status: "planning" },
        wedding: { status: "planning" },
      });
      await addMessage(engagement.id, { direction: "out", toAddr: engagement.email, body: "ASIDE-ENG-NOTE A first note.", sentAt: at(1) });
      await addMessage(wedding.id, { direction: "in", toAddr: JULIAN, body: "ASIDE-WED-ASK Is June open?", sentAt: at(2) });
      await addMessage(engagement.id, {
        direction: "in",
        status: "unverified",
        singleSender: true,
        toAddr: JULIAN,
        body: "ASIDE-ENG-HELD One more thing.",
        sentAt: at(3),
      });
      const anyReply = (role: "link" | "button") => thread(page).getByRole(role, { name: "Reply", exact: true });

      // The held step on the engagement, with no Reply, and its row on Today.
      const engagementHeld = async (when: string) => {
        await page.goto(tabOf(engagement.id));
        await expect(nextStep(page), when).toContainText("Check E2E's held reply");
        await expect(opened(rowOn(page, "ASIDE-ENG-HELD")).getByRole("button", { name: "It's from E2E" }), when).toBeVisible();
        await expect(anyReply("link"), when).toHaveCount(0);
        await expect(anyReply("button"), when).toHaveCount(0);
        await page.goto("/admin/projects");
        await expect(todayRowsOf(page, engagement.id), when).toHaveText([/^E2E's reply is held, check it's theirs/]);
      };

      await engagementHeld("before Julian writes on the wedding");
      await expect(todayRowsOf(page, wedding.id)).toHaveText([/^E2E wrote (today|yesterday), not answered yet/]);
      await page.goto(tabOf(wedding.id));
      await expect(nextStep(page)).toContainText("Answer E2E");
      await expect(nextStep(page)).not.toContainText("held reply");
      await expect(replyButton(rowOn(page, "ASIDE-WED-ASK"))).toBeVisible();

      await addMessage(wedding.id, { direction: "out", toAddr: wedding.email, body: "ASIDE-WED-ANSWER It is.", sentAt: at(4) });
      await engagementHeld("after Julian writes on the wedding");
      await expect(todayRowsOf(page, wedding.id)).toHaveCount(0);
      await page.goto(tabOf(wedding.id));
      await expect(rowOn(page, "ASIDE-WED-ANSWER")).toBeVisible();
      await expect(nextStep(page)).not.toContainText("Answer E2E");
      await expect(nextStep(page)).not.toContainText("held reply");
      await expect(anyReply("link")).toHaveCount(0);
      await expect(anyReply("button")).toHaveCount(0);
    });

    // Edge row: a template sent on another session.
    test("a template sent on one session counts for its next step and checklist alone", async ({
      adminRequest: request,
      adminPage: page,
    }) => {
      const documents = [
        { id: "contract", type: "contract", label: "Contract", url: "https://sign.example.com/contract", uploadedBy: "julian" },
        { id: "retainer", type: "invoice", label: "Retainer invoice", url: "https://pay.example.com/retainer", uploadedBy: "julian" },
      ];
      const { engagement, wedding } = await engagementAndWedding(request, "Booking templates", {
        engagement: { status: "booked", documents },
        wedding: { status: "booked", documents },
      });
      for (const templateId of ["contract-deposit", "timeline-details"]) {
        const res = await request.post("/api/admin/send-email", {
          data: { projectId: wedding.id, templateId, subject: "Your wedding", body: "Hi,\n\nA note.\n\nJulian" },
          ...FIRST_BUILD,
        });
        expect(res.status(), await res.text()).toBe(200);
      }
      const timeline = (state: "done" | "not yet") =>
        page.getByRole("listitem").filter({ hasText: `Timeline details sent: ${state}` });

      await page.goto(pageOf(wedding.id));
      await expect(nextStep(page)).toContainText("Waiting on the signed contract and retainer");
      await expect(timeline("done")).toBeVisible();

      await page.goto(pageOf(engagement.id));
      await expect(nextStep(page)).toContainText("Send the contract and retainer");
      // Nor is a timeline asked of a session that has none.
      await expect(timeline("not yet").or(timeline("done"))).toHaveCount(0);
      // Its own tab shows the wedding's sends all the same.
      await page.goto(tabOf(engagement.id));
      const sends = page.locator("#thread-messages > li").filter({ has: page.locator("details") });
      await expect(sends).toHaveCount(2);
      await expect(sends.filter({ hasText: ` · ${wedding.session}` })).toHaveCount(2);
    });

    // Edge row: a booking whose earliest-dated session was added later.
    test("the summary: a session added later with an earlier date doesn't replace the first-made session's inquiry and call, and the facts are the current session's", async ({
      adminRequest: request,
      fakes,
    }) => {
      const callOf = (background: string) => ({
        discovery: { summary: { background, event: "", priorities: "", logistics: "", actions: "" } },
      });
      const wedding = await newProject(request, "Booking first made", { eventDate: shiftDay(studioToday(), { days: 200 }) });
      await patchProject(wedding.id, {
        status: "planning",
        inquiry_message: "FIRST-INQUIRY We are planning a fall wedding.",
        calls: callOf("FIRST-CALL They met in college."),
      });
      // Complete, so the wedding is the current session.
      const engagement = await addSession(request, wedding, {
        serviceType: "engagements-couples",
        status: "complete",
        eventDate: shiftDay(studioToday(), { days: 100 }),
        label: "E2E first made booking",
      });
      await patchProject(engagement.id, {
        inquiry_message: "LATER-INQUIRY We would like an engagement session.",
        calls: callOf("LATER-CALL They want the waterfront."),
      });
      await addMessage(engagement.id, { direction: "in", toAddr: JULIAN, body: "LATER-ROW Where do we meet?", sentAt: at(1) });

      let prompt = await summaryPromptFor(request, fakes, engagement.id, "FIRST-MADE-STANDING They want to meet.");
      expect(prompt).toContain("LATER-ROW Where do we meet?");
      expect(prompt).toContain("FIRST-INQUIRY We are planning a fall wedding.");
      expect(prompt).toContain("FIRST-CALL They met in college.");
      expect(prompt).not.toContain("LATER-INQUIRY");
      expect(prompt).not.toContain("LATER-CALL");
      expect(prompt).toContain("- Service: wedding\n");

      // Each is the first that has one: with no call on the wedding, the
      // engagement's is read beside the wedding's inquiry.
      await patchProject(wedding.id, { calls: {} });
      prompt = await summaryPromptFor(request, fakes, wedding.id, "FIRST-MADE-STANDING They want to meet.");
      expect(prompt).toContain("FIRST-INQUIRY We are planning a fall wedding.");
      expect(prompt).toContain("LATER-CALL They want the waterfront.");
      expect(prompt).not.toContain("LATER-INQUIRY");
    });

    test("the summary with the two people's roles swapped between the sessions: the client in its facts is the client on every line, whichever tab asked", async ({
      adminRequest: request,
      fakes,
    }) => {
      const avery = stampedAddress("summary avery");
      const sam = stampedAddress("summary sam");
      // The engagement comes first, so it is the current session: the facts
      // are its, with Sam the client.
      const { engagement, wedding } = await engagementAndWedding(request, "Booking summary roles", {
        wedding: { status: "planning", email: avery, client_name: "Avery Lane", partner_email: sam, partner_name: "Sam Reed" },
        engagement: { status: "planning", email: sam, client_name: "Sam Reed", partner_email: avery, partner_name: "Avery Lane" },
      });
      await addMessage(wedding.id, { direction: "in", fromAddr: avery, toAddr: JULIAN, body: "SUM-AVERY A question.", sentAt: at(1) });
      await addMessage(engagement.id, { direction: "in", fromAddr: sam, toAddr: JULIAN, body: "SUM-SAM Another.", sentAt: at(2) });

      for (const on of [wedding, engagement]) {
        const prompt = await summaryPromptFor(request, fakes, on.id, "ROLES-STANDING They have questions.");
        expect(prompt, on.session).toContain("Client: Sam Reed");
        const head = (tag: string) => prompt.slice(0, prompt.indexOf(tag)).split("\n").slice(-4).join("\n");
        expect(head("SUM-SAM"), on.session).toContain("Client");
        expect(head("SUM-AVERY"), on.session).toContain("Partner (Avery)");
      }
    });

    test("a session whose pair was changed by hand neither shows nor replaces the booking's summary", async ({
      adminRequest: request,
      fakes,
    }) => {
      const { id, engagement, wedding } = await engagementAndWedding(request, "Booking summary apart", {
        engagement: { status: "planning" },
        wedding: { status: "planning" },
      });
      for (const [on, tag] of [[engagement, "APART-ENG"], [wedding, "APART-WED"]] as const) {
        await addMessage(on.id, { direction: "in", toAddr: JULIAN, body: `${tag} A question.`, sentAt: at(1) });
      }
      await summaryPromptFor(request, fakes, engagement.id, "APART-BOTH They have two questions.");
      const saved = await bookingSummary(id);
      expect(JSON.stringify(saved)).toContain("APART-BOTH");

      await patchProject(wedding.id, { partner_email: stampedAddress("summary someone else") });
      const prompt = await summaryPromptFor(request, fakes, wedding.id, "APART-ALONE One question.");
      expect(prompt).toContain("APART-WED");
      expect(prompt).not.toContain("APART-ENG");
      expect(prompt).not.toContain("APART-BOTH");
      expect(await bookingSummary(id)).toEqual(saved);
      expect(JSON.stringify((await readProject(wedding.id, "ai_results")).ai_results)).toContain("APART-ALONE");
    });

    // Edge row: a session linked into a summarized booking of more than 40 rows.
    test("the summary: past forty rows a booking's is brought up to date, and once a session is linked in the next one reads afresh", async ({
      adminRequest: request,
      adminPage: page,
      fakes,
    }) => {
      test.slow();
      const b = await engagementAndWedding(request, "Booking joined", {
        engagement: { status: "planning" },
        wedding: { status: "planning" },
      });
      const { engagement, wedding } = b;
      await addMany(wedding.id, 40, (i) => ({
        direction: i % 2 ? "out" : "in",
        ...(i % 2 ? { toAddr: wedding.email } : { fromAddr: wedding.email, toAddr: JULIAN }),
        body: `JOINED-EARLIER-${String(i).padStart(2, "0")} An earlier message.`,
        sentAt: at(i + 10),
      }));
      await addMessage(engagement.id, { direction: "in", toAddr: JULIAN, body: "JOINED-EARLIER-ENG An earlier question.", sentAt: at(55) });
      await seedBookingSummary(b.id, [wedding, engagement], { result: { standing: "JOINED-LAST-SUMMARY Where it stood." } });

      // The same sessions as the last one read: only the new row is read.
      await addMessage(engagement.id, { direction: "in", toAddr: JULIAN, body: "JOINED-NEW A new question.", sentAt: at(60) });
      const update = await summaryPromptFor(request, fakes, engagement.id, "JOINED-UPDATED Brought up to date.");
      expect(update).toContain("The last summary, written from the earlier messages:");
      expect(update).toContain("JOINED-LAST-SUMMARY Where it stood.");
      expect(update).toContain("JOINED-NEW A new question.");
      expect(update).not.toContain("JOINED-EARLIER-");
      expect((await bookingSummary(b.id))?.result.standing).toBe("JOINED-UPDATED Brought up to date.");

      const late = await newProject(request, "Booking joined family", { email: wedding.email, serviceType: "family-portraits" });
      await addMessage(late.id, { direction: "in", toAddr: JULIAN, body: "JOINED-HISTORY From before it joined.", sentAt: at(1) });
      await linkProjects(request, b.id, [late]);

      await page.goto(tabOf(wedding.id));
      await expect(summaryCard(page)).toContainText("JOINED-UPDATED Brought up to date.");
      await expect(coveredLine(page)).toContainText("Changed since this summary.");
      const since = (await fakes.calls("ai")).length;
      await fakes.script({ replies: [summaryAnswer("JOINED-AFRESH Read afresh.")] });
      expect((await pressUpdate(page)).status()).toBe(200);
      const afresh = promptOf((await chatsSince(fakes, since))[0]);
      expect(afresh).toContain("The messages on the thread, oldest first:");
      expect(afresh).toContain("JOINED-HISTORY From before it joined.");
      expect(afresh).toContain("JOINED-EARLIER-00 An earlier message.");
      expect(afresh).toContain("JOINED-NEW A new question.");
      expect(afresh).not.toContain("The last summary");
      expect(afresh).not.toContain("JOINED-UPDATED");
      await expect(summaryCard(page)).toContainText("JOINED-AFRESH Read afresh.");
      await expect(coveredLine(page)).not.toContainText("Changed since this summary.");
      const { through } = (await bookingSummary(b.id))!;
      expect([...(through.sessions ?? [])].sort()).toEqual([wedding.id, engagement.id, late.id].sort());
    });

    // Edge row: a session taken out, or left by a dissolve.
    test("the summary: a session's own from before its booking never shows, in the booking or after it, and the next one reads its thread afresh", async ({
      adminRequest: request,
      adminPage: page,
      fakes,
    }) => {
      test.slow();
      const { id, engagement, wedding } = await engagementAndWedding(request, "Booking left", {
        engagement: { status: "planning" },
        wedding: { status: "planning" },
      });
      const both = [
        { p: engagement, tag: "ENG" },
        { p: wedding, tag: "WED" },
      ];
      // Past forty rows on each, so a summary kept from before would be
      // brought up to date rather than read afresh.
      for (const { p, tag } of both) {
        await addMany(p.id, 41, (i) => ({
          direction: i % 2 ? "out" : "in",
          ...(i % 2 ? { toAddr: p.email } : { fromAddr: p.email, toAddr: JULIAN }),
          body: `LEFT-${tag}-${String(i).padStart(2, "0")} An earlier message.`,
          sentAt: at(i + 1),
        }));
        await seedSummary(p.id, { result: { standing: `LEFT-BEFORE-${tag} Where it stood.` } });
      }
      for (const { p } of both) {
        await page.goto(tabOf(p.id));
        await expect(summaryCard(page).getByText("No summary yet.")).toBeVisible();
        await expect(summaryCard(page)).not.toContainText("LEFT-BEFORE-");
      }

      // Taking the engagement out leaves the wedding alone, which ends the
      // booking: one session taken out, one left by the dissolve.
      expect(await takeOut(request, engagement)).toBe(true);
      expect(await readBooking(id)).toBeNull();
      for (const { p, tag } of both) {
        expect(await savedSummary(p.id), tag).toBeUndefined();
        await page.goto(tabOf(p.id));
        await expect(summaryCard(page).getByText("No summary yet.")).toBeVisible();
        const since = (await fakes.calls("ai")).length;
        await fakes.script({ replies: [summaryAnswer(`LEFT-AFRESH-${tag} Read afresh.`)] });
        expect((await pressUpdate(page)).status(), tag).toBe(200);
        const prompt = promptOf((await chatsSince(fakes, since))[0]);
        expect(prompt, tag).toContain("The messages on the thread, oldest first:");
        expect(prompt, tag).toContain(`LEFT-${tag}-00 An earlier message.`);
        expect(prompt, tag).not.toContain(`LEFT-${tag === "ENG" ? "WED" : "ENG"}-`);
        expect(prompt, tag).not.toContain("The last summary");
        expect(prompt, tag).not.toContain("LEFT-BEFORE-");
        await expect(summaryCard(page)).toContainText(`LEFT-AFRESH-${tag} Read afresh.`);
        expect((await savedSummary(p.id))?.result.standing, tag).toBe(`LEFT-AFRESH-${tag} Read afresh.`);
      }
    });

    test.describe("the first summary, made by the tab", () => {
      test.use({ summaryAutoRun: true });

      // Edge row: the summary on either session.
      test("the summary: made on one session's tab from every session's messages and events, it's saved on the booking and shows on the other's", async ({
        adminRequest: request,
        adminPage: page,
        fakes,
      }) => {
        const b = await engagementAndWedding(request, "Booking summary", {
          engagement: { status: "delivered", questionnaire_at: at(2) },
          wedding: { status: "planning" },
        });
        const { engagement, wedding } = b;
        const ids = [
          await addMessage(engagement.id, { direction: "in", toAddr: JULIAN, body: "SHARED-ENG Where do we meet?", sentAt: at(1) }),
          await addMessage(wedding.id, { direction: "out", toAddr: wedding.email, body: "SHARED-WED It starts at four.", sentAt: at(3) }),
          await addMessage(wedding.id, { direction: "in", toAddr: JULIAN, body: "SHARED-LAST Four is perfect.", sentAt: at(4) }),
        ];
        const since = (await fakes.calls("ai")).length;
        await fakes.script({ replies: [summaryAnswer("SHARED-STANDING The wedding starts at four.")] });
        const posts = summaryPosts(page);
        const answered = summaryAnswered(page);

        await page.goto(tabOf(wedding.id));
        expect((await answered).status()).toBe(200);
        await expect(summaryCard(page)).toContainText("SHARED-STANDING The wedding starts at four.");
        await expect(coveredLine(page)).toHaveText(/^Through .+, 3 messages\.$/);
        const covered = (await coveredLine(page).textContent()) ?? "";
        const calls = await chatsSince(fakes, since);
        expect(calls).toHaveLength(1);
        const prompt = promptOf(calls[0]);
        for (const body of ["SHARED-ENG Where do we meet?", "SHARED-WED It starts at four.", "SHARED-LAST Four is perfect."]) {
          expect(prompt).toContain(body);
        }
        // Each session by its name, its date and Julian's own status title,
        // and its events under its name.
        expect(prompt).toContain(
          `- Sessions in ${b.label}: ${engagement.session}, ${formatEventDate(engagement.day)}, Delivered; ` +
            `${wedding.session}, ${formatEventDate(wedding.day)}, Planning\n`,
        );
        expect(prompt).toContain(`: ${engagement.session}: Questionnaire answers came in`);

        const saved = await bookingSummary(b.id);
        expect(saved?.result.standing).toBe("SHARED-STANDING The wedding starts at four.");
        expect([...(saved?.through.ids ?? [])].sort()).toEqual([...ids].sort());
        expect([...(saved?.through.sessions ?? [])].sort()).toEqual([engagement.id, wedding.id].sort());
        for (const p of [engagement, wedding]) expect(await savedSummary(p.id), p.session).toBeUndefined();

        await page.goto(tabOf(engagement.id));
        await hydrated(page);
        await expect(summaryCard(page)).toContainText("SHARED-STANDING The wedding starts at four.");
        await expect(coveredLine(page)).toHaveText(covered);
        expect(posts).toHaveLength(1);
        expect(await chatsSince(fakes, since)).toHaveLength(1);
      });

      // Edge row: the summary on either session (one auto-run for the booking).
      test("the summary: a first run that failed on one session's tab isn't made again on the other's in that browser tab", async ({
        adminRequest: request,
        adminPage: page,
        fakes,
      }) => {
        const { id, engagement, wedding } = await engagementAndWedding(request, "Booking summary fails", {
          engagement: { status: "planning" },
          wedding: { status: "planning" },
        });
        await addMessage(engagement.id, { direction: "in", toAddr: JULIAN, body: "ONCE-ENG Where do we meet?", sentAt: at(1) });
        await addMessage(wedding.id, { direction: "out", toAddr: wedding.email, body: "ONCE-WED It starts at four.", sentAt: at(2) });
        const since = (await fakes.calls("ai")).length;
        await fakes.script({ replies: ["This is not a summary at all."] });
        const posts = summaryPosts(page);
        const answered = summaryAnswered(page);

        await page.goto(tabOf(wedding.id));
        expect((await answered).status()).toBe(502);
        await expect(summaryCard(page).getByRole("alert")).toHaveText(BAD_ANSWER);
        expect(await bookingSummary(id)).toBeUndefined();

        await page.goto(tabOf(engagement.id));
        await hydrated(page);
        await expect(summaryCard(page).getByText("No summary yet.")).toBeVisible();
        // A reload gives a second run every chance to start.
        await page.reload();
        await hydrated(page);
        await expect(summaryCard(page).getByText("No summary yet.")).toBeVisible();
        expect(posts).toHaveLength(1);
        expect(await chatsSince(fakes, since)).toHaveLength(1);
      });
    });
  });

  // ── Accessibility ──

  test.describe("Accessibility", () => {
    test("the tab with rows closed and opened, and the portal's thread, have no axe violations; every row's line is reachable by keyboard and holds no control; the status line is announced", async ({
      adminRequest: request,
      adminPage: page,
      portalPage,
    }) => {
      const p = await newProject(request, "A11y thread");
      await patchProject(p.id, { questionnaire_at: at(2.5) });
      await addMessage(p.id, {
        direction: "in",
        toAddr: JULIAN,
        body: "A11Y-ASK The venue map is attached.",
        attachments: [{ filename: "venue-map.pdf", contentType: "application/pdf", size: 2048 }],
        sentAt: at(1),
      });
      await addMessage(p.id, { direction: "out", status: "bounced", toAddr: p.email, body: "A11Y-BOUNCED The timeline.", sentAt: at(2) });
      await addMessage(p.id, {
        direction: "in",
        status: "unverified",
        singleSender: true,
        toAddr: JULIAN,
        body: "A11Y-HELD One more thing.",
        sentAt: at(3),
      });
      await addMessage(p.id, { direction: "out", toAddr: p.email, body: "A11Y-NEWEST A note from the site.", sentAt: at(4) });

      await page.goto(tabOf(p.id));
      await hydrated(page);
      expect(await axe(page)).toEqual([]);

      const summaries = page.locator("#thread-messages summary");
      await expect(summaries).toHaveCount(4);
      await expect(summaries.locator("a, button, input, select, textarea, [tabindex]")).toHaveCount(0);
      expect(await summaries.evaluateAll((els) => els.map((e) => (e as HTMLElement).tabIndex))).toEqual([0, 0, 0, 0]);
      // From Expand all, Tab reaches the first row's line, and Enter closes and opens it.
      const expandAll = page.getByRole("button", { name: "Expand all" });
      await expandAll.focus();
      await page.keyboard.press("Tab");
      await expect(summaries.first()).toBeFocused();
      const first = page.locator("#thread-messages > li > details").first();
      await expect(first).toHaveJSProperty("open", true);
      await page.keyboard.press("Enter");
      await expect(first).toHaveJSProperty("open", false);
      await page.keyboard.press("Enter");
      await expect(first).toHaveJSProperty("open", true);
      // The status line is a live region from the start, so results are read out.
      await expect(threadStatus(page)).toHaveAttribute("role", "status");

      await expandAll.click();
      await expect.poll(() => openStates(page)).toEqual([true, true, true, true]);
      expect(await axe(page)).toEqual([]);

      const portal = await portalPage(p.email);
      await portal.goto(portalOf(p.id));
      await expect(thread(portal)).toBeVisible();
      await expect(portal.locator("#thread-status")).toHaveCount(0);
      // With the box's editor mounted: a named textbox.
      await editor(portal, "Write to Julian");
      expect(await axe(portal, 'section[aria-labelledby="messages-heading"]')).toEqual([]);
    });
  });
});

// ── The rules, checked directly ──

test.describe("pure rules", () => {
  test("the first summary runs itself only with AI set up, none saved, and a row it reads", () => {
    const saved: SavedThreadSummary = {
      result: { standing: "Where it stands.", decided: [], openQuestions: [], waitingOnJulian: [], keyFacts: [] },
      at: "2026-12-01T12:00:00.000Z",
      basis: "0123456789abcdef",
      through: { ids: ["a"], messageId: "a", sentAt: "2026-12-01T12:00:00.000Z", count: 1, left: 0 },
    };
    // AI not set up: no run, whatever the thread holds.
    expect(shouldAutoRun({ aiEnabled: false, readable: 3 })).toBe(false);
    expect(shouldAutoRun({ aiEnabled: false, readable: 0 })).toBe(false);
    expect(shouldAutoRun({ aiEnabled: true, readable: 3 })).toBe(true);
    expect(shouldAutoRun({ aiEnabled: true, readable: 0 })).toBe(false);
    expect(shouldAutoRun({ aiEnabled: true, saved, readable: 3 })).toBe(false);
  });
});
