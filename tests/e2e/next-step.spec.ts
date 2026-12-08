import type { Page } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { addMessage, newProject, patchProject, readProject, stampedAddress } from "./support/test-store";
import { heldFromClient } from "../../src/lib/message-visibility";
import type { ClientMessage } from "../../src/lib/messages";
import { ownerNextStep, type NextStepProject } from "../../src/lib/next-step";
import { todayRows, type TodayProject } from "../../src/lib/today";
import { dayAgo, studioDayOf, studioToday } from "../../src/lib/field-format";

// The project page's next step for an email from the client's or the
// partner's address that couldn't be verified (src/lib/next-step.ts). The
// page finds the newest such email in its own rows (heldFromClient, the twin
// of client_last_contact.last_held_at, which the Today list reads), and the
// step shares its rule and its key with Today's held-reply row, so marking
// either one handled settles both. Both name the client by their first name,
// whoever of the couple wrote; the step's detail names whoever sent it.
// Confirming the email makes the step answering it; an answer clears it. The
// rules are checked directly; the page and the board against the test store.

const CLIENT = "avery@example.com";
type Held = Pick<ClientMessage, "direction" | "status" | "kind" | "fromAddr">;
const message = (over: Partial<Held> = {}): Held => ({
  direction: "in",
  status: "unverified",
  kind: "reply",
  fromAddr: CLIENT,
  ...over,
});

test("a held email is the client's only when it came in, is held, is a reply or mail to julian@, and is from their address", () => {
  for (const [why, m] of [
    ["a reply", message()],
    ["mail to julian@", message({ kind: "direct" })],
    ["a name and the address in capitals", message({ fromAddr: "Avery <AVERY@Example.com>" })],
    ["spaces around the address", message({ fromAddr: " avery@example.com " })],
  ] as const) {
    expect(heldFromClient(m, { client: { email: CLIENT } }), why).toBe(true);
  }
  for (const [why, m] of [
    ["received", message({ status: "received" })],
    ["not forwarded", message({ status: "dropped" })],
    ["the owner's own held reply", message({ direction: "out", kind: "relay" })],
    ["a portal post", message({ kind: "portal" })],
    ["filed from Gmail", message({ kind: "imported" })],
    ["a second photographer", message({ fromAddr: "Second <second@shooters.test>" })],
    ["an address ending in the client's", message({ fromAddr: "xavery@example.com" })],
    ["no sender", message({ fromAddr: undefined })],
  ] as const) {
    expect(heldFromClient(m, { client: { email: CLIENT } }), why).toBe(false);
  }
  // A project with no address has no held email of the client's.
  expect(heldFromClient(message(), { client: { email: "" } })).toBe(false);
});

test("a held email from the partner's address is the couple's; one from the Cc list isn't", () => {
  const partner = stampedAddress("partner");
  const planner = stampedAddress("planner");
  const people = { client: { email: CLIENT }, partner: { email: partner, name: "Sam Lane" }, cc: [planner] };
  for (const [why, m] of [
    ["the partner's reply", message({ fromAddr: partner })],
    ["the partner's mail to julian@", message({ kind: "direct", fromAddr: partner })],
    ["the partner's name and address in capitals", message({ fromAddr: `Sam Lane <${partner.toUpperCase()}>` })],
    ["the client's, beside a partner", message()],
  ] as const) {
    expect(heldFromClient(m, people), why).toBe(true);
  }
  for (const [why, m] of [
    ["someone on the Cc list", message({ fromAddr: planner })],
    ["the partner's received reply", message({ status: "received", fromAddr: partner })],
    ["the partner's portal post", message({ kind: "portal", fromAddr: partner })],
  ] as const) {
    expect(heldFromClient(m, people), why).toBe(false);
  }
  // Taken off the project, the partner's address is nobody's.
  expect(heldFromClient(message({ fromAddr: partner }), { client: { email: CLIENT } })).toBe(false);
});

test("the held step and Today's held-reply row show together, under one key, and settle together", () => {
  const TODAY = "2026-11-25";
  const held = "2026-11-24T15:00:00Z";
  const base = {
    id: "p",
    name: "Test project",
    email: CLIENT,
    clientName: "Avery Example",
    status: "proposal-sent",
    lastHeldAt: held,
  };
  const closed = (changedAt: string) => ({ status: "lost", statusHistory: [{ status: "lost", changedAt }] });
  const states: [string, Partial<TodayProject & NextStepProject>, boolean][] = [
    ["nothing since", {}, true],
    ["older messages from each side", { lastInAt: "2026-11-20T15:00:00Z", lastOutAt: "2026-11-22T15:00:00Z" }, true],
    ["an unanswered message of theirs from before", { lastInAt: "2026-11-23T15:00:00Z" }, true],
    ["answered", { lastOutAt: "2026-11-24T16:00:00Z" }, false],
    ["answered at the same moment", { lastOutAt: held }, false],
    ["the client wrote since", { lastInAt: "2026-11-25T09:00:00Z" }, false],
    ["marked handled", { todayDismissed: { [`held:${held}`]: "handled" } }, false],
    ["snoozed", { todayDismissed: { [`held:${held}`]: "2026-11-28" } }, false],
    ["snoozed until today", { todayDismissed: { [`held:${held}`]: TODAY } }, true],
    ["an older held email marked handled", { todayDismissed: { "held:2026-11-20T15:00:00Z": "handled" } }, true],
    ["a lost lead closed before it", closed("2026-11-23T15:00:00Z"), true],
    ["a lost lead closed after it", closed("2026-11-24T18:00:00Z"), false],
  ];
  for (const [name, over, waiting] of states) {
    const p = { ...base, ...over };
    const row = todayRows([p], TODAY, () => ({ questionnaire: true })).find((r) => r.rule === "held-reply");
    const step = ownerNextStep(p, { today: TODAY, sent: new Map([["proposal", "2026-11-01"]]), questionnaire: true });
    expect(!!row, name).toBe(waiting);
    expect(step.title === "Check Avery's held reply", name).toBe(waiting);
    if (waiting) expect(step.handled, name).toBe(row?.key);
  }

  // Confirmed as theirs, it's them writing: the step is answering it, under
  // the same key as Today's "wrote" row.
  const confirmed = { ...base, lastInAt: held, lastHeldAt: undefined };
  const answer = ownerNextStep(confirmed, { today: TODAY, sent: new Map([["proposal", "2026-11-01"]]), questionnaire: true });
  expect(answer).toMatchObject({ title: "Answer Avery", handled: `reply:${held}` });
  expect(todayRows([confirmed], TODAY, () => ({ questionnaire: true }))).toMatchObject([
    { rule: "reply", key: `reply:${held}` },
  ]);
  // Answered after that: neither the step nor a row.
  const answered = { ...confirmed, lastOutAt: "2026-11-25T09:00:00Z" };
  expect(
    ownerNextStep(answered, { today: TODAY, sent: new Map([["proposal", "2026-11-01"]]), questionnaire: true }).title,
  ).toBe("Waiting on Avery's answer");
  expect(todayRows([answered], TODAY, () => ({ questionnaire: true }))).toEqual([]);

  // Sent by the partner: the detail names them, while the title and the key
  // stay the client's, as Today's row.
  const partners = { ...base, heldFrom: "Sam" };
  const partnersRow = todayRows([partners], TODAY, () => ({ questionnaire: true })).find((r) => r.rule === "held-reply");
  expect(
    ownerNextStep(partners, { today: TODAY, sent: new Map([["proposal", "2026-11-01"]]), questionnaire: true }),
  ).toMatchObject({
    title: "Check Avery's held reply",
    detail: "It came from Sam's address yesterday, but it couldn't be verified. Check on the thread that it's theirs.",
    handled: partnersRow?.key,
  });
  expect(partnersRow?.key).toBe(`held:${held}`);
});

const nextStep = (page: Page) => page.getByRole("region", { name: "Next step" });

test("the page and the board find the same held email, and marking it handled on either settles both", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const stamp = Date.now();
  const p = await newProject(adminRequest, `Next held-${stamp}`);
  await patchProject(p.id, { status: "proposal-sent" });
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const projectPage = `/admin/projects/${p.id}`;
  const boardRow = page
    .getByRole("region", { name: "Today" })
    .getByRole("listitem")
    .filter({ hasText: `E2E Next held-${stamp}` });
  // Pressed again until the page is live, so the press reaches it.
  const markHandled = async (where: "board" | "page") => {
    const held = (where === "board" ? boardRow : nextStep(page)).filter({
      hasText: where === "board" ? "reply is held" : "held reply",
    });
    await expect(async () => {
      if (await held.count()) await held.getByRole("button", { name: "Mark handled" }).click({ timeout: 2_000 });
      await expect(held).toHaveCount(0, { timeout: 3_000 });
    }).toPass();
  };

  await addMessage(p.id, { direction: "out", subject: "Your proposal", sentAt: ago(40) });
  // Mail to julian@ from the client's address (in capitals) that Cloudflare
  // couldn't vouch for, filed before the sender columns existed.
  const directAt = ago(30);
  await addMessage(p.id, {
    direction: "in",
    kind: "direct",
    status: "unverified",
    statusDetail: "The sender couldn't be verified, so it's only shown to you.",
    fromAddr: `E2E Next <${p.email.toUpperCase()}>`,
    body: "HELD-DIRECT Could we start at four?",
    sentAt: directAt,
  });
  // Newer held mail that isn't the client's, and the owner's own held reply:
  // neither the page nor the board takes them for it.
  await addMessage(p.id, {
    direction: "in",
    status: "unverified",
    singleSender: true,
    fromAddr: "Second <second@shooters.test>",
    sentAt: ago(25),
  });
  await addMessage(p.id, { direction: "out", kind: "relay", status: "unverified", sentAt: ago(23) });

  await page.goto(projectPage);
  await expect(nextStep(page)).toContainText("Check E2E's held reply");
  await expect(nextStep(page)).toContainText(
    `It came from E2E's address ${dayAgo(studioDayOf(directAt), studioToday())}, but it couldn't be verified.`,
  );
  await page.goto("/admin/projects");
  await expect(boardRow).toContainText(
    `E2E's reply is held, check it's theirs (${dayAgo(studioDayOf(directAt), studioToday())})`,
  );

  // Marked handled on the board: the page reads the same key, so its step
  // is settled too.
  await markHandled("board");
  const afterBoard = (await readProject(p.id, "today_dismissed")).today_dismissed as Record<string, string>;
  expect(Object.keys(afterBoard).filter((k) => k.startsWith("held:"))).toHaveLength(1);
  await page.goto(projectPage);
  await expect(nextStep(page)).toBeVisible();
  await expect(nextStep(page)).not.toContainText("held reply");
  await expect(nextStep(page)).not.toContainText("Answer E2E");

  // A newer held reply is a new step; marked handled on the page, the board
  // has no row for it either.
  const replyAt = ago(10);
  const reply = await addMessage(p.id, {
    direction: "in",
    status: "unverified",
    singleSender: true,
    subject: "Re: Your proposal",
    body: "HELD-REPLY And can we bring the dog?",
    sentAt: replyAt,
  });
  await page.goto(projectPage);
  await expect(nextStep(page)).toContainText("Check E2E's held reply");
  await markHandled("page");
  const afterPage = (await readProject(p.id, "today_dismissed")).today_dismissed as Record<string, string>;
  expect(Object.entries(afterPage).filter(([k]) => k.startsWith("held:")).map(([, v]) => v)).toEqual([
    "handled",
    "handled",
  ]);
  await page.goto("/admin/projects");
  await expect(page.getByRole("region", { name: "Today" })).toBeVisible();
  await expect(boardRow).toHaveCount(0);

  // Confirmed as theirs: the step is answering them, on the page and the board.
  const confirmed = await adminRequest.post("/api/admin/messages", {
    data: { action: "confirm", projectId: p.id, messageId: reply },
    timeout: 60_000,
  });
  expect(confirmed.status(), await confirmed.text()).toBe(200);
  await page.goto(projectPage);
  await expect(nextStep(page)).toContainText("Answer E2E");
  await expect(nextStep(page)).toContainText(`E2E wrote ${dayAgo(studioDayOf(replyAt), studioToday())}.`);
  await page.goto("/admin/projects");
  await expect(boardRow).toContainText(`E2E wrote ${dayAgo(studioDayOf(replyAt), studioToday())}, not answered yet`);

  // Answered: neither shows.
  await addMessage(p.id, { direction: "out", subject: "Re: Your proposal", sentAt: new Date(Date.now() + 1000).toISOString() });
  await page.goto(projectPage);
  await expect(nextStep(page)).toBeVisible();
  await expect(nextStep(page)).not.toContainText("held reply");
  await expect(nextStep(page)).not.toContainText("Answer E2E");
  await page.goto("/admin/projects");
  await expect(page.getByRole("region", { name: "Today" })).toBeVisible();
  await expect(boardRow).toHaveCount(0);
});

test("the partner's held email is the couple's: the step's title and the board name the client, its detail the partner, and confirming it is the couple writing", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const stamp = Date.now();
  const partner = stampedAddress("partner");
  const planner = stampedAddress("planner");
  const p = await newProject(adminRequest, `Next partner-${stamp}`, {
    partner: { email: partner, name: "Sam Lane" },
    cc: [planner],
  });
  await patchProject(p.id, { status: "proposal-sent" });
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const day = (iso: string) => dayAgo(studioDayOf(iso), studioToday());
  const projectPage = `/admin/projects/${p.id}`;
  const boardRow = page
    .getByRole("region", { name: "Today" })
    .getByRole("listitem")
    .filter({ hasText: `E2E Next partner-${stamp}` });

  await addMessage(p.id, { direction: "out", subject: "Your proposal", sentAt: ago(40) });
  // From the partner's address (their name, in capitals), but it couldn't be
  // verified.
  const heldAt = ago(20);
  const held = await addMessage(p.id, {
    direction: "in",
    status: "unverified",
    singleSender: true,
    fromAddr: `Sam Lane <${partner.toUpperCase()}>`,
    subject: "Re: Your proposal",
    body: "HELD-PARTNER Could we add an hour?",
    sentAt: heldAt,
  });
  // Newer mail from someone on the Cc list, with the client copied or held,
  // isn't the couple's: neither the page nor the board takes it for theirs,
  // or for an answer to the held email.
  await addMessage(p.id, { direction: "in", fromAddr: planner, ccAddr: p.email, sentAt: ago(18) });
  await addMessage(p.id, { direction: "in", status: "unverified", singleSender: true, fromAddr: planner, sentAt: ago(15) });

  // The step's title and the row name the client, as for the client's own
  // held email; the step's detail names the partner, whose address it came
  // from.
  await page.goto(projectPage);
  await expect(nextStep(page)).toContainText("Check E2E's held reply");
  await expect(nextStep(page)).toContainText(`It came from Sam's address ${day(heldAt)}, but it couldn't be verified.`);
  await expect(nextStep(page)).not.toContainText("E2E's address");
  await page.goto("/admin/projects");
  await expect(boardRow).toContainText(`E2E's reply is held, check it's theirs (${day(heldAt)})`);
  await expect(boardRow).not.toContainText("Sam");

  // Confirmed as the partner's: the couple writing, so the step is answering
  // them, still under the client's name, on the page and the board.
  const confirmed = await adminRequest.post("/api/admin/messages", {
    data: { action: "confirm", projectId: p.id, messageId: held },
    timeout: 60_000,
  });
  expect(confirmed.status(), await confirmed.text()).toBe(200);
  await page.goto(projectPage);
  await expect(nextStep(page)).toContainText("Answer E2E");
  await expect(nextStep(page)).toContainText(`E2E wrote ${day(heldAt)}.`);
  await expect(nextStep(page)).not.toContainText("held reply");
  await page.goto("/admin/projects");
  await expect(boardRow).toContainText(`E2E wrote ${day(heldAt)}, not answered yet`);
  await expect(boardRow).not.toContainText("reply is held");
});
