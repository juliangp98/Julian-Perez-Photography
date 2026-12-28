import type { Page } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { addMessage, newProject, patchProject, readProject, stampedAddress } from "./support/test-store";
import { addSession } from "./support/bookings";
import { bookingContact, contactOn, type ContactSession } from "../../src/lib/bookings";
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

// After the shoot, Today's thank-you row and the page's step send the same
// email, whether or not the status moved past the shoot.
test("Today's thank-you opens the same email as the page's step, and shows before a welcome the page still asks for", () => {
  const today = "2026-11-25";
  const rowOf = (p: TodayProject) => todayRows([p], today, () => ({ questionnaire: false }));
  const base = { id: "p1", name: "Avery's Wedding", clientName: "Avery Example", email: CLIENT, eventDate: "2026-11-21" };
  const welcomed = new Map([["booking-welcome", "2026-06-01"]]);
  for (const status of ["contract-signed", "planning", "scheduled", "shot"]) {
    const p = { ...base, status };
    const step = ownerNextStep(p, { today, sent: welcomed, questionnaire: false });
    expect(step, status).toMatchObject({ title: "Send the thank-you", once: "post-shoot-thank-you" });
    expect(rowOf(p), status).toMatchObject([{ rule: "thank-you", action: step.action }]);
  }
  // Sent, the project is in Editing: neither asks again.
  const edited = { ...base, status: "editing" };
  expect(ownerNextStep(edited, { today, sent: welcomed, questionnaire: false }).title).not.toBe("Send the thank-you");
  expect(rowOf(edited)).toEqual([]);
  // Never reserved: the page asks for the contract and retainer first. Today
  // doesn't read which emails went out, and the shoot is over.
  const unreserved = {
    ...base,
    status: "planning",
    documents: [
      { id: "c", type: "contract", uploadedBy: "julian" },
      { id: "i", type: "invoice", uploadedBy: "julian" },
    ],
  };
  expect(ownerNextStep(unreserved, { today, sent: new Map(), questionnaire: false }).title).toBe("Send the contract and retainer");
  expect(rowOf(unreserved).map((r) => r.rule)).toEqual(["thank-you"]);
});

const nextStep = (page: Page) => page.getByRole("region", { name: "Next step" });

test("the page and the board find the same held email, and marking it handled on either settles both", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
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
      if (await held.count()) await held.getByRole("button", { name: /^(Mark handled|Handled)$/ }).click({ timeout: 2_000 });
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
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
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

// A booking's sessions are one conversation: the last contact is the
// booking's (bookingContact, given its sessions in session order), and the
// Answer step and Today's reply row read it.
const TODAY = "2026-11-25";
const IN = "2026-11-23T15:00:00Z";
const EARLIER = "2026-11-20T15:00:00Z";
const HOLDER = "Engagement on 5/2/2027";
const session = (id: string, over: Partial<ContactSession> = {}): ContactSession => ({ id, status: "planning", ...over });

test("a booking's last contact: the newest either way, the session that holds the answer, and the marks on any", () => {
  expect(bookingContact([], TODAY)).toBeUndefined();
  expect(
    bookingContact([session("a", { lastInAt: EARLIER, lastOutAt: IN }), session("b", { lastInAt: IN })], TODAY),
  ).toEqual({ lastInAt: IN, lastOutAt: IN, holderId: "b", replyHidden: false });

  // [why, the sessions in order, the holder]
  const holders: [string, ContactSession[], string][] = [
    ["the newest in", [session("a", { lastInAt: EARLIER }), session("b", { lastInAt: IN })], "b"],
    ["the same moment: the earlier in order", [session("a", { lastInAt: IN }), session("b", { lastInAt: IN })], "a"],
    ["nothing in: the current session", [session("a", { status: "complete" }), session("b")], "b"],
    ["a Complete session they wrote on keeps it", [session("a", { status: "complete", lastInAt: IN }), session("b")], "a"],
    ...(["archived", "lost", "declined"] as const).map(
      (status): [string, ContactSession[], string] => [
        `the writer's session is ${status}: the current session`,
        [session("a", { status, lastInAt: IN }), session("b", { status: "delivered" }), session("c")],
        "c",
      ],
    ),
    // With no session live to fall back to, a lost lead writing back keeps the
    // row; a declined or archived one has nothing more to do.
    ...(["declined", "archived"] as const).map(
      (status): [string, ContactSession[], string] => [
        `the writer's session is lost and the other ${status}: the lost one`,
        [session("a", { status: "lost", lastInAt: IN }), session("b", { status })],
        "a",
      ],
    ),
    // A session whose pair was broken by hand is given alone, so it holds its
    // own.
    ["a session alone", [session("b", { lastInAt: EARLIER })], "b"],
  ];
  for (const [why, sessions, holder] of holders) expect(bookingContact(sessions, TODAY)?.holderId, why).toBe(holder);

  // [why, the other session's marks, hidden]
  const marks: [string, Record<string, string>, boolean][] = [
    ["handled", { [`reply:${IN}`]: "handled" }, true],
    ["snoozed past today", { [`reply:${IN}`]: "2026-11-28" }, true],
    ["snoozed until today", { [`reply:${IN}`]: TODAY }, false],
    ["an older message's mark", { [`reply:${EARLIER}`]: "handled" }, false],
  ];
  for (const [why, todayDismissed, hidden] of marks) {
    const sessions = [session("a", { todayDismissed }), session("b", { lastInAt: IN })];
    expect(bookingContact(sessions, TODAY)?.replyHidden, why).toBe(hidden);
  }
  // Marked handled, then the holder is archived: the mark still hides it, and
  // it's told from a snooze, which only puts the answer off.
  const archived = session("a", { status: "archived", lastInAt: IN, todayDismissed: { [`reply:${IN}`]: "handled" } });
  expect(bookingContact([archived, session("b")], TODAY)).toMatchObject({ holderId: "b", replyHidden: true, replyHandled: true });
  const snoozed = session("a", { lastInAt: IN, todayDismissed: { [`reply:${IN}`]: "2026-11-28" } });
  expect(bookingContact([snoozed, session("b")], TODAY)).not.toHaveProperty("replyHandled");

  // No reply row shows on a holder that's archived or declined, nor on a lost
  // one for a message from before its close.
  const closed = (status: string, changedAt?: string) =>
    bookingContact([session("a", { status, lastInAt: IN, statusHistory: [{ status, changedAt }] })], TODAY);
  for (const status of ["archived", "declined"]) expect(closed(status), status).toMatchObject({ noReplyRow: true });
  expect(closed("lost", "2026-11-24T15:00:00Z")).toMatchObject({ noReplyRow: true });
  expect(closed("lost", EARLIER)).not.toHaveProperty("noReplyRow");
  // As one session reads it.
  const contact = bookingContact([archived, session("b")], TODAY)!;
  expect(contactOn("b", contact, HOLDER)).toMatchObject({ holder: true, replyHandled: true });
});

// A booking's two sessions as the board and the page give them to the rules.
function booked(a: Partial<ContactSession>, b: Partial<ContactSession>) {
  const sessions = [session("a", a), session("b", b)];
  const contact = bookingContact(sessions, TODAY);
  return sessions.map((s): TodayProject & NextStepProject => ({
    ...s,
    name: `Session ${s.id}`,
    email: CLIENT,
    clientName: "Avery Example",
    booking: contact && contactOn(s.id, contact, contact.holderId === "a" ? HOLDER : "Wedding"),
  }));
}
const stepOf = (p: NextStepProject) => ownerNextStep(p, { today: TODAY, sent: new Map(), questionnaire: true });
const replyRows = (projects: TodayProject[]) =>
  todayRows(projects, TODAY, () => ({ questionnaire: true })).filter((r) => r.rule === "reply");
const ANSWER = "Answer Avery";

// Edge row: "The Answer step on a session that isn't the holder".
test("the Answer step on a session that isn't the holder names it, opens its thread and marks it handled there", () => {
  const [holder, elsewhere] = booked({ lastInAt: IN }, {});
  const here = stepOf(holder);
  expect(here).toMatchObject({
    title: ANSWER,
    detail: "Avery wrote 2 days ago.",
    action: { label: "Write a reply", href: "/admin/projects/a?tab=messages#compose" },
    handled: `reply:${IN}`,
  });
  expect(here.handledOn).toBeUndefined();
  expect(stepOf(elsewhere)).toMatchObject({
    title: ANSWER,
    detail: `Avery wrote 2 days ago. Session: ${HOLDER}.`,
    action: { label: "Write a reply", href: "/admin/projects/a?tab=messages#compose" },
    handled: `reply:${IN}`,
    handledOn: "a",
  });
  // A new inquiry that isn't the holder gets the plain reply, from the holder.
  const lead = { ...elsewhere, status: "new-inquiry" };
  expect(stepOf(lead).action?.href).toBe("/admin/projects/a?tab=messages#compose");
});

// Edge row: "The Answer step on a Complete session".
test("the Answer step shows on a Complete session with the booking's values, and a closed one stays closed", () => {
  const oneOff = { id: "p", name: "One", email: CLIENT, clientName: "Avery Example", status: "complete", lastInAt: IN };
  expect(stepOf(oneOff)).toMatchObject({ title: ANSWER, handled: `reply:${IN}` });
  // The Complete session they wrote on holds the answer for the other too.
  const [complete, planning] = booked({ status: "complete", lastInAt: IN }, {});
  expect(stepOf(complete)).toMatchObject({ title: ANSWER, detail: "Avery wrote 2 days ago." });
  expect(stepOf(planning)).toMatchObject({ title: ANSWER, handledOn: "a" });
  // And a Complete session that isn't the holder reads the booking's.
  const [, other] = booked({ lastInAt: IN }, { status: "complete" });
  expect(stepOf(other)).toMatchObject({ title: ANSWER, detail: `Avery wrote 2 days ago. Session: ${HOLDER}.` });

  for (const status of ["archived", "declined"]) {
    const [closed] = booked({ status, lastInAt: IN }, {});
    expect(stepOf(closed).title, status).toBe("Closed");
  }
  // A lost session: only for what came after its close.
  const [lost] = booked({ status: "lost" }, { lastInAt: IN });
  const closedOn = (changedAt: string) => ({ ...lost, statusHistory: [{ status: "lost", changedAt }] });
  expect(stepOf(closedOn(EARLIER))).toMatchObject({ title: ANSWER, handledOn: "b" });
  expect(stepOf(closedOn("2026-11-24T15:00:00Z")).title).toBe("Closed as lost");
});

// Edge row: "The page and the board on both sessions".
test("the step and Today's rows agree on both sessions: one row, on the holder, and the same marks", () => {
  const later = "2026-11-24T15:00:00Z";
  // [why, session a, session b, the holder, or null when nothing waits]
  const states: [string, Partial<ContactSession>, Partial<ContactSession>, "a" | "b" | null][] = [
    ["they wrote on one", { lastInAt: IN }, {}, "a"],
    ["answered on the other", { lastInAt: IN }, { lastOutAt: later }, null],
    ["they wrote again there", { lastInAt: IN, lastOutAt: EARLIER }, { lastInAt: later }, "b"],
    ["marked handled on the other", { lastInAt: IN }, { todayDismissed: { [`reply:${IN}`]: "handled" } }, null],
    ["snoozed on the holder", { lastInAt: IN, todayDismissed: { [`reply:${IN}`]: "2026-11-28" } }, {}, null],
  ];
  for (const [why, a, b, holder] of states) {
    const projects = booked(a, b);
    const rows = replyRows(projects);
    expect(rows.map((r) => r.projectId), why).toEqual(holder ? [holder] : []);
    for (const p of projects) {
      const step = stepOf(p);
      expect(step.title === ANSWER, why).toBe(!!holder);
      if (!holder) continue;
      expect(step.handled, why).toBe(rows[0].key);
      expect(step.handledOn ?? p.id, why).toBe(holder);
    }
  }
});

// Edge row: "The page and the board on both sessions".
test("the page and the board read one conversation on both sessions of a booking, and settle it together", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const tag = `Next booking-${Date.now()}`;
  const wedding = await newProject(adminRequest, tag, { eventDate: "2027-06-12" });
  await patchProject(wedding.id, { status: "responded" });
  const engagement = await addSession(adminRequest, wedding, {
    serviceType: "engagements-couples",
    status: "responded",
    eventDate: "2027-03-01",
    label: tag,
  });
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const when = (iso: string) => dayAgo(studioDayOf(iso), studioToday());
  const thread = (id: string) => `/admin/projects/${id}?tab=messages#compose`;
  const today = page.getByRole("region", { name: "Today" });
  // A project's rows, not the block that groups them.
  const rowsOn = (id: string) =>
    today
      .getByRole("listitem")
      .filter({ has: page.locator(`a[href^="/admin/projects/${id}"]`), hasNot: page.getByRole("listitem") });
  const openBoard = async () => {
    await page.goto("/admin/projects");
    await expect(today).toBeVisible();
  };
  const openSession = async (id: string) => {
    await page.goto(`/admin/projects/${id}`);
    await expect(nextStep(page)).toBeVisible();
  };

  // They write on the engagement: it holds the answer, on both pages and the
  // board.
  const first = ago(40);
  await addMessage(engagement.id, { direction: "in", fromAddr: wedding.email, sentAt: first });
  await openSession(engagement.id);
  await expect(nextStep(page)).toContainText(`E2E wrote ${when(first)}.`);
  await expect(nextStep(page)).not.toContainText("Session:");
  await openBoard();
  await expect(rowsOn(engagement.id)).toContainText(`E2E wrote ${when(first)}, not answered yet`);
  await expect(rowsOn(wedding.id)).toHaveCount(0);
  await openSession(wedding.id);
  await expect(nextStep(page)).toContainText(`E2E wrote ${when(first)}. Session: ${engagement.name}.`);
  await expect(nextStep(page).getByRole("link", { name: "Write a reply" })).toHaveAttribute("href", thread(engagement.id));

  // Marked handled from the wedding: it settles on the engagement, for both
  // pages and the board. Pressed again until the page is live.
  const handled = nextStep(page).filter({ hasText: "Answer E2E" });
  await expect(async () => {
    if (await handled.count()) await handled.getByRole("button", { name: "Mark handled" }).click({ timeout: 2_000 });
    await expect(handled).toHaveCount(0, { timeout: 3_000 });
  }).toPass();
  const marks = async (id: string) =>
    Object.keys(((await readProject(id, "today_dismissed")).today_dismissed ?? {}) as Record<string, string>);
  await expect.poll(async () => (await marks(engagement.id)).filter((k) => k.startsWith("reply:")).length).toBe(1);
  expect((await marks(wedding.id)).filter((k) => k.startsWith("reply:"))).toEqual([]);
  await openSession(engagement.id);
  await expect(nextStep(page)).not.toContainText("Answer E2E");
  await openBoard();
  await expect(rowsOn(engagement.id)).toHaveCount(0);
  await expect(rowsOn(wedding.id)).toHaveCount(0);

  // They write on the wedding: the answer moves there.
  await addMessage(wedding.id, { direction: "in", sentAt: ago(30) });
  await openSession(engagement.id);
  await expect(nextStep(page).getByRole("link", { name: "Write a reply" })).toHaveAttribute("href", thread(wedding.id));
  await openBoard();
  await expect(rowsOn(wedding.id)).toContainText("not answered yet");
  await expect(rowsOn(engagement.id)).toHaveCount(0);

  // Answered from the engagement: nothing waits on either.
  await addMessage(engagement.id, { direction: "out", subject: "Re: Hello", sentAt: ago(20) });
  for (const id of [wedding.id, engagement.id]) {
    await openSession(id);
    await expect(nextStep(page)).not.toContainText("Answer E2E");
  }
  await openBoard();
  await expect(rowsOn(wedding.id)).toHaveCount(0);
  await expect(rowsOn(engagement.id)).toHaveCount(0);

  // A held email is its own session's: the wedding's step and row alone.
  await addMessage(wedding.id, { direction: "in", status: "unverified", singleSender: true, sentAt: ago(10) });
  await openSession(wedding.id);
  await expect(nextStep(page)).toContainText("Check E2E's held reply");
  await openSession(engagement.id);
  await expect(nextStep(page)).not.toContainText("held reply");
  await openBoard();
  await expect(rowsOn(wedding.id)).toContainText("E2E's reply is held");
  await expect(rowsOn(engagement.id)).toHaveCount(0);
});
