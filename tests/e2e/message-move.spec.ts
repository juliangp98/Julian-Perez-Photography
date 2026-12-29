import AxeBuilder from "@axe-core/playwright";
import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { assessAnother, untilProjectRead } from "./support/after-answer";
import {
  addMessage,
  newProject,
  patchMessage,
  patchProject,
  readMessage,
  readMessages,
  readProject,
  stampedAddress,
  testStore,
} from "./support/test-store";
import {
  freshMessageId,
  INBOUND_DOMAIN,
  JULIAN,
  receive,
  seedEmailInquiry,
  sentTo,
  startThread,
  VERIFIED,
} from "./support/inbound";
import { cloudflareAuth, rawEmail } from "./support/mime";
import { opened, openRow, threadStatus } from "./support/thread";
import { MAIL_FILING_SECRET } from "./support/mail-filing-secret";
import { projectDisplayName } from "../../src/lib/project-name";
import { STRANGER_DETAIL } from "../../src/lib/message-visibility";
import { mailHash, mailKey } from "../../src/lib/email/inbound";

// Moving a message to another project, and starting a new project from one
// (POST /api/admin/messages/move, and the Move control on the owner's view
// of the thread). Mail moves to any project; a portal post or a repeat
// inquiry only to a project its writer is on; the site's sends and Julian's
// own portal posts stay. The status stays, a note on each project names the
// other, and nothing is sent. New project makes one project per email, for
// its sender, moves the message there and assesses it. Every partner, Cc and
// sender address is stamped per run, and the email-born projects a test
// makes are cleared after it (they count toward the day's cap in the shared
// store).

const ROUTE = "/api/admin/messages/move";

// Stamped into the names a Move list shows, so no other project in the store
// reads the same.
const RUN = Date.now().toString(36);

const move = (request: APIRequestContext, data: unknown) => request.post(ROUTE, { data });

// What the route answers, as JSON with its status.
async function answer(request: APIRequestContext, data: unknown) {
  const res = await move(request, data);
  return { status: res.status(), body: (await res.json()) as Record<string, unknown> };
}

// A project's label as the route, the notes and the Move list name it: a
// test project is a wedding with no date.
const labelOf = (p: { name: string }) => projectDisplayName({ clientName: p.name, serviceType: "weddings" });

// Minutes ago, in the order given: minute(1) is older than minute(2).
const minute = (n: number) => new Date(Date.now() - (30 - n) * 60_000).toISOString();

// The notes on a project's activity log, oldest first.
async function notesOn(id: string): Promise<string[]> {
  const history = ((await readProject(id, "status_history")).status_history ?? []) as { note?: string }[];
  return history.map((e) => e.note ?? "").filter(Boolean);
}

// When each side last wrote on a project, and the couple's newest held
// email, as the client_last_contact view (what the board's Today list reads)
// has them.
async function contactOf(id: string) {
  const { data, error } = await testStore()!
    .from("client_last_contact")
    .select("last_in_at, last_out_at, last_held_at")
    .eq("project_id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data ?? {}) as { last_in_at?: string | null; last_out_at?: string | null; last_held_at?: string | null };
}

const sameTime = (a: unknown, b: string) => expect(Date.parse(String(a))).toBe(Date.parse(b));

// The projects an address is the client on, as the store has them.
async function projectsFor(email: string) {
  const { data, error } = await testStore()!
    .from("client_records")
    .select("id, email, client_name, status, source, service_type, inquiry_message, source_mail_id, ai_results")
    .eq("email", email.toLowerCase());
  if (error) throw new Error(error.message);
  return (data ?? []) as {
    id: string;
    email: string;
    client_name: string | null;
    status: string;
    source: string | null;
    service_type: string | null;
    inquiry_message: string | null;
    source_mail_id: string | null;
    ai_results: { triage?: { result?: { summary?: string } } } | null;
  }[];
}

// The projects that took a message beginning with `mark` as their inquiry.
// A check that nothing started reads this rather than a count of the day's
// email inquiries, which other specs change.
async function inquiriesMarked(mark: string): Promise<string[]> {
  const { data, error } = await testStore()!.from("client_records").select("id").like("inquiry_message", `${mark}%`);
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => String(r.id));
}

// Everything the site sent anyone: emails and texts.
const sends = async (fakes: { calls(p: "resend" | "twilio"): Promise<unknown[]> }) =>
  (await fakes.calls("resend")).length + (await fakes.calls("twilio")).length;

// A thread address, as the To of mail that came in on it holds it.
const threadAddress = () => `reply+e2e${Date.now().toString(36)}@${INBOUND_DOMAIN}`;

const REFUSED = {
  same: "It's already on this project.",
  targetGone: "That project isn't there any more.",
  noMessage: "There's no message with that id.",
  elsewhere: "It's on another project now. Reload the page.",
  stays: "Only mail filed here can move. Messages the site or you sent from here stay on their project.",
  notTheirs: "A portal message or an inquiry moves only to a project its writer is on.",
  startedHere: "This email already started this project.",
  notMailIn: "Only an email someone sent here can start a project.",
  notPlain: "The sender's address isn't one plain address, so it can't start a project.",
  studio: "That's one of the studio's own addresses.",
};

// An assessment the fake model gives a new project.
const TRIAGE = {
  summary: "Their own wedding next fall.",
  fit: "good",
  fitReason: "Weddings are the core service.",
  urgency: "medium",
  urgencyReason: "Ten months out.",
  keyDetails: [],
};

test("signed out, the route answers 401", async ({ request }) => {
  const body = { projectId: crypto.randomUUID(), messageId: crypto.randomUUID(), to: "new" };
  const res = await move(request, body);
  expect(res.status()).toBe(401);
});

test("a body that isn't a project, a message and a target answers 400", async ({ adminRequest: request }) => {
  const id = () => crypto.randomUUID();
  for (const body of [
    { projectId: "not-a-project", messageId: id(), to: id() },
    { projectId: id(), messageId: "not-a-message", to: id() },
    { projectId: id(), messageId: id(), to: "elsewhere" },
    { projectId: id(), messageId: id() },
  ]) {
    expect((await move(request, body)).status(), JSON.stringify(body)).toBe(400);
  }
  const raw = await request.post(ROUTE, { headers: { "content-type": "application/json" }, data: "not json" });
  expect(raw.status()).toBe(400);
});

test.describe("with the test store", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  // Every address a New project may start a project for, cleared after the
  // test like the email-born projects of email-direct.spec.ts.
  const made: string[] = [];
  const sender = (tag: string, domain?: string) => {
    const address = stampedAddress(tag, domain);
    made.push(address);
    return address;
  };
  test.afterEach(async () => {
    const mine = made.splice(0);
    if (mine.length) await testStore()!.from("client_records").delete().eq("source", "email").in("email", mine);
  });

  // ── Move ──

  test("mail to julian@ moves to another client's project with its status and detail, a note on each naming the other; pressed twice, the second is repeated and notes nothing", async ({
    adminRequest: request,
  }) => {
    const p = await newProject(request, "Move from");
    const q = await newProject(request, "Move to");
    const detail = "The sender couldn't be verified, so it's only shown to you.";
    const row = await addMessage(p.id, {
      direction: "in",
      kind: "direct",
      fromAddr: `E2E Move from <${p.email}>`,
      toAddr: JULIAN,
      subject: "Our timeline",
      status: "unverified",
      statusDetail: detail,
      singleSender: true,
      body: "MOVE-DIRECT The timeline for the day.",
    });

    expect(await answer(request, { projectId: p.id, messageId: row, to: q.id })).toEqual({
      status: 200,
      body: { ok: true, projectId: q.id, label: labelOf(q) },
    });
    expect(await readMessage(row, "project_id, status, status_detail, kind")).toEqual({
      project_id: q.id,
      status: "unverified",
      status_detail: detail,
      kind: "direct",
    });
    expect((await readMessages(p.id, "id")).map((r) => r.id)).not.toContain(row);
    const away = `Email moved to ${labelOf(q)}: "Our timeline".`;
    const here = `Email moved here from ${labelOf(p)}: "Our timeline".`;
    expect((await notesOn(p.id)).filter((n) => n === away)).toHaveLength(1);
    expect((await notesOn(q.id)).filter((n) => n === here)).toHaveLength(1);

    // Pressed again from the page that still shows it.
    expect(await answer(request, { projectId: p.id, messageId: row, to: q.id })).toEqual({
      status: 200,
      body: { ok: true, projectId: q.id, label: labelOf(q), repeated: true },
    });
    expect((await notesOn(p.id)).filter((n) => n === away)).toHaveLength(1);
    expect((await notesOn(q.id)).filter((n) => n === here)).toHaveLength(1);
  });

  test("Julian's mail filed or sent from Gmail moves; the site's sends and his own portal posts stay", async ({
    adminRequest: request,
  }) => {
    const p = await newProject(request, "Kinds from");
    const q = await newProject(request, "Kinds to");
    const gmail = await addMessage(p.id, {
      direction: "out",
      kind: "gmail",
      status: "delivered",
      fromAddr: JULIAN,
      toAddr: p.email,
      subject: "From Gmail",
    });
    const imported = await addMessage(p.id, { direction: "out", kind: "imported", toAddr: p.email, subject: "Filed" });
    for (const row of [gmail, imported]) {
      expect((await move(request, { projectId: p.id, messageId: row, to: q.id })).status()).toBe(200);
      expect((await readMessage(row, "project_id"))?.project_id).toBe(q.id);
    }

    const staying = [
      await addMessage(p.id, { direction: "out", kind: "compose", subject: "Compose" }),
      await addMessage(p.id, { direction: "out", kind: "relay", subject: "Relay" }),
      await addMessage(p.id, { direction: "out", kind: "confirmation", subject: "Confirmation" }),
      await addMessage(p.id, { direction: "out", kind: "update", subject: "Update" }),
      await addMessage(p.id, { direction: "out", channel: "portal", kind: "portal", body: "Julian's own portal post." }),
    ];
    for (const row of staying) {
      expect(await answer(request, { projectId: p.id, messageId: row, to: q.id })).toEqual({
        status: 422,
        body: { error: REFUSED.stays },
      });
      expect((await readMessage(row, "project_id"))?.project_id).toBe(p.id);
    }
  });

  test("a portal post or an inquiry moves only to a project its writer is the client or the partner on, shows in that portal and counts there as the couple writing", async ({
    adminRequest: request,
    adminPage: page,
  }) => {
    const client = stampedAddress("posts client");
    const partner = stampedAddress("posts partner");
    const home = await newProject(request, "Posts home", { email: client, partner: { email: partner, name: "Sam Lane" } });
    const own = await newProject(request, "Posts own", { email: client });
    const asPartner = await newProject(request, "Posts as partner", { partner: { email: client } });
    const partnersOwn = await newProject(request, "Posts partners own", { email: partner });
    const nobodys = await newProject(request, "Posts nobody");
    const postAt = minute(1);
    const post = await addMessage(home.id, {
      direction: "in",
      channel: "portal",
      kind: "portal",
      fromAddr: client,
      body: "CLIENT-POST The playlist is in.",
      sentAt: postAt,
    });
    const inquiryAt = minute(2);
    const inquiry = await addMessage(home.id, {
      direction: "in",
      kind: "inquiry",
      fromAddr: partner,
      body: "PARTNER-INQUIRY An engagement session too?",
      sentAt: inquiryAt,
    });
    const partnerPost = await addMessage(home.id, {
      direction: "in",
      channel: "portal",
      kind: "portal",
      fromAddr: partner,
      body: "PARTNER-POST Adding the shot list.",
      sentAt: minute(3),
    });

    // The partner's post to a project only the client is on, and one to a
    // project neither is on.
    expect(await answer(request, { projectId: home.id, messageId: partnerPost, to: own.id })).toEqual({
      status: 422,
      body: { error: REFUSED.notTheirs },
    });
    expect(await answer(request, { projectId: home.id, messageId: post, to: nobodys.id })).toEqual({
      status: 422,
      body: { error: REFUSED.notTheirs },
    });

    // The client's post to her other project, then to one she's the partner on.
    expect((await move(request, { projectId: home.id, messageId: post, to: own.id })).status()).toBe(200);
    sameTime((await contactOf(own.id)).last_in_at, postAt);
    expect((await move(request, { projectId: own.id, messageId: post, to: asPartner.id })).status()).toBe(200);
    sameTime((await contactOf(asPartner.id)).last_in_at, postAt);
    // The partner's inquiry to the partner's own project.
    expect((await move(request, { projectId: home.id, messageId: inquiry, to: partnersOwn.id })).status()).toBe(200);
    sameTime((await contactOf(partnersOwn.id)).last_in_at, inquiryAt);

    const portalRow = (text: string) =>
      page.getByRole("list", { name: "Messages" }).getByRole("listitem").filter({ hasText: text });
    await page.goto(`/admin/projects/${asPartner.id}/client`);
    await expect(portalRow("CLIENT-POST")).toBeVisible();
    await page.goto(`/admin/projects/${partnersOwn.id}/client`);
    await expect(portalRow("PARTNER-INQUIRY")).toBeVisible();
  });

  test("moved meanwhile to a third project answers 409, to its own project 422, to one that's gone 404, and a message that isn't there 404", async ({
    adminRequest: request,
  }) => {
    const p = await newProject(request, "Stale from");
    const q = await newProject(request, "Stale to");
    const r = await newProject(request, "Stale third");
    const row = await addMessage(p.id, { direction: "in", kind: "direct", toAddr: JULIAN, subject: "Hello" });
    expect((await move(request, { projectId: p.id, messageId: row, to: r.id })).status()).toBe(200);

    expect(await answer(request, { projectId: p.id, messageId: row, to: q.id })).toEqual({
      status: 409,
      body: { error: REFUSED.elsewhere },
    });
    expect(await answer(request, { projectId: r.id, messageId: row, to: r.id })).toEqual({
      status: 422,
      body: { error: REFUSED.same },
    });
    expect(await answer(request, { projectId: r.id, messageId: row, to: crypto.randomUUID() })).toEqual({
      status: 404,
      body: { error: REFUSED.targetGone },
    });
    expect(await answer(request, { projectId: r.id, messageId: crypto.randomUUID(), to: q.id })).toEqual({
      status: 404,
      body: { error: REFUSED.noMessage },
    });
    expect((await readMessage(row, "project_id"))?.project_id).toBe(r.id);
  });

  test("after mail to julian@ moves, the client's answer to it by email follows it, and mail to the old project's reply address stays there", async ({
    request,
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const q = await newProject(adminRequest, "Replies follow");
    const first = freshMessageId("direct");
    const row = await addMessage(p.id, {
      direction: "in",
      kind: "direct",
      fromAddr: `E2E Thread <${p.email}>`,
      toAddr: JULIAN,
      subject: "A question",
      messageId: first,
      body: "FIRST-DIRECT Can we add an hour?",
    });
    expect((await move(adminRequest, { projectId: p.id, messageId: row, to: q.id })).status()).toBe(200);

    const raw = rawEmail({
      from: `E2E Thread <${p.email}>`,
      to: JULIAN,
      subject: "Re: A question",
      inReplyTo: first,
      references: first,
      text: "SECOND-DIRECT And maybe a second shooter.",
    });
    const res = await request.post("/api/email/direct", {
      headers: {
        "content-type": "message/rfc822",
        authorization: `Bearer ${MAIL_FILING_SECRET}`,
        "x-auth-results": cloudflareAuth("example.com"),
        "x-envelope-to": JULIAN,
      },
      data: raw,
    });
    expect(await res.json()).toMatchObject({ filed: true, projectId: q.id });
    const onQ = await readMessages(q.id, "body_text");
    expect(onQ.some((m) => String(m.body_text).includes("SECOND-DIRECT"))).toBe(true);

    await receive(request, fakes, p, {
      from: `E2E Thread <${p.email}>`,
      authentication: VERIFIED,
      text: "THIRD-REPLY Sent to the thread's own address.",
    });
    const onP = await readMessages(p.id, "body_text");
    expect(onP.some((m) => String(m.body_text).includes("THIRD-REPLY"))).toBe(true);
    expect((await readMessages(q.id, "body_text")).some((m) => String(m.body_text).includes("THIRD-REPLY"))).toBe(false);
  });

  test("Julian's answer held before the message it answers moved is refused on Release, naming where it went, and nothing is sent", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "Held answer");
    const q = await newProject(request, "Held answer moved");
    const alert = freshMessageId("alert");
    const asked = await addMessage(p.id, {
      direction: "in",
      kind: "reply",
      toAddr: threadAddress(),
      subject: "Can we move the date?",
      ownerMessageId: alert,
      body: "ASKED Can we move the date?",
      sentAt: minute(1),
    });
    const held = await addMessage(p.id, {
      direction: "out",
      kind: "relay",
      status: "unverified",
      toAddr: p.email,
      subject: "Re: Can we move the date?",
      statusDetail: "Held for review.",
      body: "HELD-ANSWER Yes, the 12th works.",
      sentAt: minute(2),
    });
    await patchMessage(held, { in_reply_to: alert });
    expect((await move(request, { projectId: p.id, messageId: asked, to: q.id })).status()).toBe(200);

    const res = await request.post("/api/admin/messages", { data: { action: "release", projectId: p.id, messageId: held } });
    expect(res.status()).toBe(409);
    expect((await res.json()).error).toBe(
      `Not sent: the message it answers moved to ${labelOf(q)}. Write it there in Compose.`,
    );
    expect(sentTo(await fakes.calls("resend"), p.email)).toEqual([]);
  });

  // ── New project from this message ──

  test("a Cc person's reply starts a project for them: their address and name, a new inquiry from email with the message, the row moved, assessed, notes on both, nothing sent; pressed twice, one project", async ({
    adminRequest: request,
    adminPage: page,
    fakes,
  }) => {
    const planner = sender("new cc");
    const p = await newProject(request, "New from cc", { cc: [planner] });
    const messageId = freshMessageId("cc");
    const hash = mailHash(messageId)!;
    const text = "We're engaged ourselves now. Are you free next October?";
    const sentAt = minute(1);
    const row = await addMessage(p.id, {
      direction: "in",
      kind: "reply",
      fromAddr: `E2E Planner <${planner}>`,
      toAddr: threadAddress(),
      subject: "Our own wedding",
      messageId,
      idempotencyKey: mailKey(p.id, hash),
      singleSender: true,
      body: text,
      sentAt,
    });
    await fakes.script({ replies: [JSON.stringify(TRIAGE)] });
    const before = await sends(fakes);

    const first = await answer(request, { projectId: p.id, messageId: row, to: "new" });
    expect(first.status).toBe(200);
    const [project] = await projectsFor(planner);
    expect(first.body).toEqual({ ok: true, projectId: project.id, label: "E2E Planner's Project" });
    expect(project).toMatchObject({
      email: planner,
      client_name: "E2E Planner",
      status: "new-inquiry",
      source: "email",
      service_type: null,
      inquiry_message: text,
      source_mail_id: hash,
    });
    expect(await readMessage(row, "project_id, status")).toEqual({ project_id: project.id, status: "received" });
    await expect
      .poll(async () => (await projectsFor(planner))[0]?.ai_results?.triage?.result?.summary, { timeout: 15_000 })
      .toBe(TRIAGE.summary);
    expect(await notesOn(p.id)).toContain(`Email moved to a new project for ${planner}: "Our own wedding".`);
    expect((await notesOn(project.id))[0]).toBe(`Started from an email on ${labelOf(p)}.`);
    // On Today as their message waiting for an answer.
    sameTime((await contactOf(project.id)).last_in_at, sentAt);
    await page.goto(`/admin/projects/${project.id}`);
    const step = page.getByRole("region", { name: "Next step" });
    await expect(step).toContainText("Answer E2E");
    await expect(step.getByRole("link", { name: "Draft a reply" })).toBeVisible();

    expect(await answer(request, { projectId: p.id, messageId: row, to: "new" })).toEqual({
      status: 200,
      body: { ok: true, projectId: project.id, label: "E2E Planner's Project", repeated: true },
    });
    expect(await projectsFor(planner)).toHaveLength(1);
    expect(await sends(fakes)).toBe(before);
  });

  test("retried after a move that failed, New project uses the project its email made and assesses it, unless it was assessed already", async ({
    adminRequest: request,
    fakes,
  }) => {
    const stranger = sender("new retry");
    const p = await newProject(request, "Retry from");
    const messageId = freshMessageId("retry");
    const row = await addMessage(p.id, {
      direction: "in",
      kind: "reply",
      fromAddr: stranger,
      toAddr: threadAddress(),
      subject: "Hello",
      messageId,
      body: "RETRY Is the spring open?",
    });
    // The first press made the project, then its move failed.
    const earlier = await newProject(request, "Retry made", { email: stranger });
    await patchProject(earlier.id, { source: "email", source_mail_id: mailHash(messageId) });
    await fakes.script({ replies: [JSON.stringify(TRIAGE)] });

    const res = await answer(request, { projectId: p.id, messageId: row, to: "new" });
    expect(res).toEqual({ status: 200, body: { ok: true, projectId: earlier.id, label: labelOf(earlier) } });
    expect((await readMessage(row, "project_id"))?.project_id).toBe(earlier.id);
    expect(await projectsFor(stranger)).toHaveLength(1);
    await expect
      .poll(async () => (await projectsFor(stranger))[0]?.ai_results?.triage?.result?.summary, { timeout: 15_000 })
      .toBe(TRIAGE.summary);

    // A project its email made and assessed already (as the Email Worker
    // does) keeps its own assessment.
    const assessedSender = sender("new retry assessed");
    const assessedId = freshMessageId("retry-assessed");
    const assessedRow = await addMessage(p.id, {
      direction: "in",
      kind: "reply",
      fromAddr: assessedSender,
      toAddr: threadAddress(),
      subject: "Hello again",
      messageId: assessedId,
      body: "RETRY Is the fall open?",
    });
    const assessed = await newProject(request, "Retry assessed", { email: assessedSender });
    const own = { result: { ...TRIAGE, summary: "Assessed when it came in." }, at: minute(1) };
    await patchProject(assessed.id, { source: "email", source_mail_id: mailHash(assessedId), ai_results: { triage: own } });
    const asked = (await fakes.calls("ai")).length;
    await fakes.script({ replies: [JSON.stringify(TRIAGE)] });

    // The check that skips the assessment runs after the answer.
    let again!: Awaited<ReturnType<typeof answer>>;
    await untilProjectRead(assessed.id, async () => {
      again = await answer(request, { projectId: p.id, messageId: assessedRow, to: "new" });
    });
    expect(again).toEqual({ status: 200, body: { ok: true, projectId: assessed.id, label: labelOf(assessed) } });
    expect((await readMessage(assessedRow, "project_id"))?.project_id).toBe(assessed.id);
    const after = await assessAnother(request);
    expect((await fakes.calls("ai")).length).toBe(asked + after);
    expect((await projectsFor(assessedSender))[0]?.ai_results?.triage?.result?.summary).toBe("Assessed when it came in.");
  });

  test("on a stale page, after the message moved away, New project answers 409 and makes no project", async ({
    adminRequest: request,
  }) => {
    const stranger = sender("new stale");
    const p = await newProject(request, "Stale new from");
    const q = await newProject(request, "Stale new to");
    const row = await addMessage(p.id, {
      direction: "in",
      kind: "direct",
      fromAddr: stranger,
      toAddr: JULIAN,
      messageId: freshMessageId("stale"),
      body: `STALE-${RUN} Hello there.`,
    });
    expect((await move(request, { projectId: p.id, messageId: row, to: q.id })).status()).toBe(200);

    expect(await answer(request, { projectId: p.id, messageId: row, to: "new" })).toEqual({
      status: 409,
      body: { error: REFUSED.elsewhere },
    });
    expect(await projectsFor(stranger)).toEqual([]);
    expect(await inquiriesMarked(`STALE-${RUN}`)).toEqual([]);
  });

  test("the email that started a project can't start it again", async ({ adminRequest: request }) => {
    const stranger = sender("new founding");
    const x = await newProject(request, "Founding", { email: stranger });
    const messageId = freshMessageId("founding");
    const hash = mailHash(messageId)!;
    await patchProject(x.id, { source: "email", source_mail_id: hash });
    const row = await addMessage(x.id, {
      direction: "in",
      kind: "direct",
      fromAddr: stranger,
      toAddr: JULIAN,
      messageId,
      idempotencyKey: mailKey(x.id, hash),
      body: "FOUNDING Are you free in May?",
    });
    const notes = await notesOn(x.id);

    expect(await answer(request, { projectId: x.id, messageId: row, to: "new" })).toEqual({
      status: 422,
      body: { error: REFUSED.startedHere },
    });
    expect((await readMessage(row, "project_id"))?.project_id).toBe(x.id);
    expect(await projectsFor(stranger)).toHaveLength(1);
    expect(await notesOn(x.id)).toEqual(notes);
  });

  // A project New project made is keyed by the email it came from, but the
  // moved row keeps the key of the project it was filed on: it's never that
  // project's founding row, so it counts as the sender writing.
  test("mail to julian@ that starts a project counts there as its sender writing, as a reply does", async ({
    adminRequest: request,
    adminPage: page,
  }) => {
    const stranger = sender("new direct");
    const p = await newProject(request, "New from direct");
    const messageId = freshMessageId("direct");
    const sentAt = minute(1);
    const row = await addMessage(p.id, {
      direction: "in",
      kind: "direct",
      fromAddr: `E2E Sender <${stranger}>`,
      toAddr: JULIAN,
      subject: "Our own wedding",
      messageId,
      idempotencyKey: mailKey(p.id, mailHash(messageId)!),
      singleSender: true,
      body: "NEW-DIRECT Are you free next October?",
      sentAt,
    });

    const res = await answer(request, { projectId: p.id, messageId: row, to: "new" });
    expect(res.status).toBe(200);
    const [project] = await projectsFor(stranger);
    expect(project).toMatchObject({ id: res.body.projectId, source_mail_id: mailHash(messageId) });
    sameTime((await contactOf(project.id)).last_in_at, sentAt);
    await page.goto(`/admin/projects/${project.id}`);
    await expect(page.getByRole("region", { name: "Next step" })).toContainText("Answer E2E");
  });

  // Moved off its project, an emailed inquiry's own email is mail like any
  // other: the client writing on the project it went to, while the project
  // it started reads as the new inquiry it is.
  test("an emailed inquiry's own email moved to the client's other project counts there, and the inquiry still waits", async ({
    adminRequest: request,
    adminPage: page,
  }) => {
    const sentAt = minute(1);
    const x = await seedEmailInquiry(request, "Founding moved", { sentAt });
    const y = await newProject(request, "Founding moved to", { email: x.email });
    expect((await contactOf(x.id)).last_in_at ?? null).toBeNull();

    expect(await answer(request, { projectId: x.id, messageId: x.rowId, to: y.id })).toEqual({
      status: 200,
      body: { ok: true, projectId: y.id, label: labelOf(y) },
    });
    expect(await readMessage(x.rowId, "project_id, idempotency_key")).toEqual({ project_id: y.id, idempotency_key: x.key });
    sameTime((await contactOf(y.id)).last_in_at, sentAt);
    expect((await contactOf(x.id)).last_in_at ?? null).toBeNull();
    await page.goto(`/admin/projects/${y.id}`);
    await expect(page.getByRole("region", { name: "Next step" })).toContainText("Answer E2E");
    await page.goto(`/admin/projects/${x.id}`);
    await expect(page.getByRole("region", { name: "Next step" })).toContainText("Reply to the inquiry");
  });

  test("New project is refused for the studio's own address, a sender that isn't one plain address, and anything but mail someone sent here", async ({
    adminRequest: request,
  }) => {
    const p = await newProject(request, "New refused");
    const stranger = sender("new refused");
    const reply = { direction: "in", kind: "reply", toAddr: threadAddress() } as const;
    // Every case carries this mark, so a project started from any of them,
    // whoever it named as its client, would hold it as its inquiry.
    const body = `NEW-REFUSED-${RUN} Is the fall open?`;
    const cases: [string, string][] = [
      [
        await addMessage(p.id, { ...reply, fromAddr: `Julian Perez <${JULIAN}>`, messageId: freshMessageId("own"), body }),
        REFUSED.studio,
      ],
      [
        await addMessage(p.id, { ...reply, fromAddr: "undisclosed-recipients:;", messageId: freshMessageId("plain"), body }),
        REFUSED.notPlain,
      ],
      [await addMessage(p.id, { direction: "out", kind: "gmail", fromAddr: JULIAN, toAddr: stranger, body }), REFUSED.notMailIn],
      [await addMessage(p.id, { direction: "out", kind: "imported", toAddr: stranger, body }), REFUSED.notMailIn],
      [
        await addMessage(p.id, { direction: "in", channel: "portal", kind: "portal", fromAddr: stranger, body }),
        REFUSED.notMailIn,
      ],
      [
        await addMessage(p.id, { ...reply, fromAddr: stranger, status: "dropped", messageId: freshMessageId("dropped"), body }),
        REFUSED.notMailIn,
      ],
    ];
    for (const [row, error] of cases) {
      expect(await answer(request, { projectId: p.id, messageId: row, to: "new" }), error).toEqual({
        status: 422,
        body: { error },
      });
      expect((await readMessage(row, "project_id"))?.project_id).toBe(p.id);
    }
    expect(await projectsFor(stranger)).toEqual([]);
    expect(await inquiriesMarked(`NEW-REFUSED-${RUN}`)).toEqual([]);
  });

  test("a stranger's held reply starts a project and stays held there, shown as their held reply with no way to confirm it", async ({
    adminRequest: request,
    adminPage: page,
  }) => {
    const stranger = sender("new held");
    const p = await newProject(request, "Held stranger");
    const sentAt = minute(1);
    const row = await addMessage(p.id, {
      direction: "in",
      kind: "reply",
      status: "unverified",
      statusDetail: STRANGER_DETAIL,
      singleSender: true,
      fromAddr: `E2E Stranger <${stranger}>`,
      toAddr: threadAddress(),
      messageId: freshMessageId("held"),
      body: "HELD-STRANGER Is October 3 open?",
      sentAt,
    });

    const res = await answer(request, { projectId: p.id, messageId: row, to: "new" });
    expect(res.status).toBe(200);
    const id = String(res.body.projectId);
    expect(await readMessage(row, "project_id, status, status_detail")).toEqual({
      project_id: id,
      status: "unverified",
      status_detail: STRANGER_DETAIL,
    });
    sameTime((await contactOf(id)).last_held_at, sentAt);

    await page.goto(`/admin/projects/${id}?tab=messages`);
    const held = page.getByRole("list", { name: "Messages" }).getByRole("listitem").filter({ hasText: "HELD-STRANGER" });
    await expect(held).toContainText("Held for review");
    await expect((await openRow(held)).getByRole("button", { name: /^It's from / })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Next step" })).toContainText("Check E2E's held reply");
  });

  // ── The control ──

  // A row of the owner's thread, by a text it holds. Its buttons are read in
  // its opened part (opened), the row opened first when it starts closed.
  const rowIn = (page: Page, text: string) =>
    page.getByRole("list", { name: "Messages" }).getByRole("listitem").filter({ hasText: text });
  const moveTo = (row: Locator) => opened(row).getByRole("combobox", { name: "Move to" });

  // Opens a row's Move list, once the page answers clicks.
  async function openMove(row: Locator) {
    const toggle = (await openRow(row)).getByRole("button", { name: "Move", exact: true, expanded: false });
    await expect(async () => {
      if (await toggle.count()) await toggle.click({ timeout: 2_000 });
      await expect(moveTo(row)).toBeVisible({ timeout: 2_000 });
    }).toPass();
  }

  // Answers the next confirm and gives its question.
  function answerConfirm(page: Page, accept: boolean): Promise<string> {
    return new Promise((resolve) => {
      page.once("dialog", (dialog) => {
        resolve(dialog.message());
        void (accept ? dialog.accept() : dialog.dismiss());
      });
    });
  }

  test("Move shows on the rows that can move, on Julian's view only; a portal post's list holds only its writer's projects; no axe violations with it open", async ({
    adminRequest: request,
    adminPage: page,
  }) => {
    const client = stampedAddress("control client");
    const venue = stampedAddress("control venue");
    const p = await newProject(request, `Control ${RUN}`, { email: client });
    const theirs = await newProject(request, `Control theirs ${RUN}`, { email: client });
    const elsewhere = await newProject(request, `Control elsewhere ${RUN}`);
    await addMessage(p.id, { direction: "out", kind: "compose", subject: "Hello", body: "SITE-SEND From the site.", sentAt: minute(1) });
    await addMessage(p.id, {
      direction: "out",
      channel: "portal",
      kind: "portal",
      body: "OWN-POST Julian in the portal.",
      sentAt: minute(2),
    });
    await addMessage(p.id, {
      direction: "in",
      kind: "direct",
      fromAddr: `Riverside Venue <${venue}>`,
      toAddr: JULIAN,
      body: "VENUE-MAIL Load-in is at noon.",
      sentAt: minute(3),
    });
    await addMessage(p.id, {
      direction: "in",
      channel: "portal",
      kind: "portal",
      fromAddr: client,
      body: "CLIENT-POST The playlist is in.",
      sentAt: minute(4),
    });
    await addMessage(p.id, {
      direction: "out",
      kind: "gmail",
      status: "delivered",
      fromAddr: JULIAN,
      toAddr: client,
      subject: "From Gmail",
      body: "GMAIL-SEND Sent from Gmail.",
      sentAt: minute(5),
    });
    // A repeat inquiry from someone on no other project.
    const loner = stampedAddress("control loner");
    await addMessage(p.id, {
      direction: "in",
      kind: "inquiry",
      fromAddr: loner,
      body: "LONE-INQUIRY Is there a payment plan?",
      sentAt: minute(6),
    });

    await page.goto(`/admin/projects/${p.id}?tab=messages`);
    // Every row open, so a button missing from one is missing, not hidden.
    const texts = ["SITE-SEND", "OWN-POST", "VENUE-MAIL", "CLIENT-POST", "GMAIL-SEND", "LONE-INQUIRY"];
    for (const text of texts) await openRow(rowIn(page, text));
    const moveButton = (text: string) => opened(rowIn(page, text)).getByRole("button", { name: "Move", exact: true });
    const newButton = (text: string) =>
      opened(rowIn(page, text)).getByRole("button", { name: "New project from this message" });
    for (const text of ["SITE-SEND", "OWN-POST"]) await expect(moveButton(text)).toHaveCount(0);
    for (const text of ["VENUE-MAIL", "CLIENT-POST", "GMAIL-SEND"]) await expect(moveButton(text)).toBeVisible();
    await expect(newButton("VENUE-MAIL")).toBeVisible();
    for (const text of ["CLIENT-POST", "GMAIL-SEND", "SITE-SEND"]) await expect(newButton(text)).toHaveCount(0);

    // The client's post goes only to the client's other project.
    await openMove(rowIn(page, "CLIENT-POST"));
    await expect(moveTo(rowIn(page, "CLIENT-POST")).locator("option")).toHaveText(["Choose a project", labelOf(theirs)]);
    // Mail goes anywhere, the client's own projects first.
    await openMove(rowIn(page, "VENUE-MAIL"));
    const options = await moveTo(rowIn(page, "VENUE-MAIL")).locator("option").allTextContents();
    expect(options[1]).toBe(labelOf(theirs));
    expect(options).toContain(labelOf(elsewhere));
    expect(options).not.toContain(labelOf(p));
    // An inquiry whose writer is on no other project has nowhere to go.
    const lone = rowIn(page, "LONE-INQUIRY");
    await opened(lone).getByRole("button", { name: "Move", exact: true, expanded: false }).click();
    await expect(opened(lone).getByText(`There's no other project for ${loner}.`, { exact: true })).toBeVisible();
    await expect(moveTo(lone)).toHaveCount(0);

    const scan = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).disableRules(["color-contrast"]).analyze();
    expect(scan.violations).toEqual([]);

    // Never for the client.
    await page.goto(`/admin/projects/${p.id}/client`);
    await openRow(rowIn(page, "CLIENT-POST"));
    await expect(page.getByRole("button", { name: "Move", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "New project from this message" })).toHaveCount(0);
  });

  test("once a message has moved, the row's other buttons go too and the line above stays", async ({
    adminRequest: request,
    adminPage: page,
  }) => {
    const p = await newProject(request, `Row buttons ${RUN}`);
    const q = await newProject(request, `Row buttons target ${RUN}`);
    const message = (body: string, at: number, status: string) =>
      addMessage(p.id, {
        direction: "in",
        kind: "reply",
        status,
        singleSender: true,
        fromAddr: p.email,
        toAddr: threadAddress(),
        subject: "A question",
        messageId: freshMessageId("row"),
        body,
        sentAt: minute(at),
      });
    // A held one can be confirmed, and one that came through answered.
    for (const [body, at, status, button] of [
      ["HELD-ROW Is this you?", 1, "unverified", /^It's from /],
      ["OPEN-ROW Can we start early?", 2, "received", "Reply"],
    ] as const) {
      await message(body, at, status);
      await page.goto(`/admin/projects/${p.id}?tab=messages`);
      const row = rowIn(page, body.split(" ")[0]);
      await openMove(row);
      const acts = opened(row).getByRole("button", { name: button, exact: true });
      await expect(acts).toBeVisible();
      await moveTo(row).selectOption(q.id);
      const asked = answerConfirm(page, true);
      await opened(row).getByRole("button", { name: "Move", exact: true }).click();
      await asked;
      await expect(threadStatus(page)).toContainText(`Moved to ${labelOf(q)}. Write from there.`);
      await expect(acts).toHaveCount(0);
      await expect(opened(row).getByRole("button")).toHaveCount(0);
      await expect(opened(row).getByText(body)).toBeVisible();
    }
  });

  test("Move and New project ask first: dismissed nothing moves; accepted, the line says where it went with a link and the row's buttons hide; a refusal shows the reason", async ({
    adminRequest: request,
    adminPage: page,
  }) => {
    const p = await newProject(request, `Control acts ${RUN}`);
    const q = await newProject(request, `Control acts target ${RUN}`);
    const first = sender("acts first");
    const second = sender("acts second");
    const third = sender("acts third");
    const reply = await addMessage(p.id, {
      direction: "in",
      kind: "reply",
      fromAddr: first,
      toAddr: threadAddress(),
      subject: "A question",
      messageId: freshMessageId("acts"),
      body: "REPLY-ONE Do you travel?",
      sentAt: minute(1),
    });
    await addMessage(p.id, {
      direction: "in",
      kind: "direct",
      fromAddr: second,
      toAddr: JULIAN,
      subject: "Our wedding",
      messageId: freshMessageId("acts"),
      body: "DIRECT-TWO Are you free in June?",
      sentAt: minute(2),
    });
    const stale = await addMessage(p.id, {
      direction: "in",
      kind: "reply",
      fromAddr: third,
      toAddr: threadAddress(),
      messageId: freshMessageId("acts"),
      body: "STALE-THREE Hello again.",
      sentAt: minute(3),
    });
    const alertLine = (where: string) => ` If you answer its alert in Gmail, your answer won't be sent. Write from ${where}.`;

    await page.goto(`/admin/projects/${p.id}?tab=messages`);
    // How many presses reached the route.
    let posted = 0;
    page.on("request", (r) => {
      if (r.method() === "POST" && new URL(r.url()).pathname === ROUTE) posted++;
    });
    const one = rowIn(page, "REPLY-ONE");
    await openMove(one);
    await moveTo(one).selectOption(q.id);
    const submit = opened(one).getByRole("button", { name: "Move", exact: true });
    // The line above the thread where the result shows.
    const line = threadStatus(page);

    let asked = answerConfirm(page, false);
    await submit.click();
    expect(await asked).toBe(`Move this email to ${labelOf(q)}?${alertLine(labelOf(q))}`);
    await expect(line).toBeEmpty();
    expect((await readMessage(reply, "project_id"))?.project_id).toBe(p.id);

    asked = answerConfirm(page, true);
    await submit.click();
    await asked;
    await expect(line).toContainText(`Moved to ${labelOf(q)}. Write from there.`);
    // Only the accepted press reached the route: a dismissed one sent nothing
    // (any request it made would have gone before this one's answer came).
    expect(posted).toBe(1);
    // The button that had focus is gone: focus is on the line.
    await expect(line).toBeFocused();
    await expect(line.getByRole("link", { name: "Open it" })).toHaveAttribute("href", `/admin/projects/${q.id}?tab=messages`);
    // The row stays open, its buttons gone and no line of its own.
    await expect(one.locator("details")).toHaveJSProperty("open", true);
    for (const name of ["Move", "Cancel", "New project from this message"]) {
      await expect(opened(one).getByRole("button", { name, exact: true })).toHaveCount(0);
    }
    await expect(opened(one).getByRole("status")).toHaveCount(0);
    expect((await readMessage(reply, "project_id"))?.project_id).toBe(q.id);

    const two = rowIn(page, "DIRECT-TWO");
    asked = answerConfirm(page, true);
    await (await openRow(two)).getByRole("button", { name: "New project from this message" }).click();
    expect(await asked).toBe(`Start a new project for ${second} with this email? It moves there and nothing is sent.`);
    await expect(line).toContainText(`Started a project for ${second}. Write from there.`);
    await expect(line).toBeFocused();
    const [project] = await projectsFor(second);
    await expect(line.getByRole("link", { name: "Open it" })).toHaveAttribute("href", `/admin/projects/${project.id}?tab=messages`);
    await expect(opened(two).getByRole("button", { name: "New project from this message" })).toHaveCount(0);

    // Moved away since the page was drawn: the server's reason, and the
    // buttons stay.
    expect((await move(request, { projectId: p.id, messageId: stale, to: q.id })).status()).toBe(200);
    const three = rowIn(page, "STALE-THREE");
    asked = answerConfirm(page, true);
    await (await openRow(three)).getByRole("button", { name: "New project from this message" }).click();
    expect(await asked).toBe(
      `Start a new project for ${third} with this email? It moves there and nothing is sent.${alertLine("the new project")}`,
    );
    await expect(opened(three).getByRole("alert")).toHaveText(REFUSED.elsewhere);
    await expect(opened(three).getByRole("button", { name: "New project from this message" })).toBeVisible();
    expect(await projectsFor(third)).toEqual([]);
  });
});
