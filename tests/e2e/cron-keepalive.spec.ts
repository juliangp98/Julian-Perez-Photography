import type { APIRequestContext } from "@playwright/test";
import { test, expect, hasTestStore, type FakeCall, type Fakes } from "./support/fixtures";
import {
  addMessage,
  clearSetting,
  newProject,
  patchMessage,
  patchProject,
  putSetting,
  readMessage,
  readMessageByKey,
  readMessages,
  readSetting,
  stampedAddress,
  testStore,
  type PeopleSeed,
} from "./support/test-store";
import { receive, receivedKey, recipientsOf, responseId, sentTo, startThread, VERIFIED } from "./support/inbound";
import { formatHumanDate, shiftDay, studioToday } from "../../src/lib/field-format";
import { SITE_URL } from "../../src/lib/site-settings-data";

// The daily cron (/api/cron/keepalive): one query against the client store so
// the Supabase free tier never pauses, a delivery check for thread messages,
// the Message-IDs of alerts whose delivery event never came, the morning
// email (the board's Today rows, once a studio day), and a fresh pick of AI
// models from the provider's catalogue. Guarded by CRON_SECRET, which Vercel
// sends as a bearer. The model checks run against the fake catalogue and need
// the test store, where the choice is kept, as does the morning email, whose
// day is claimed there, and the alerts' ids, which are kept on the thread.

const SECRET = "e2e-cron-secret";
const OWNER = "owner@example.com"; // INQUIRY_TO in playwright.config.ts

const runCron = async (request: APIRequestContext) => {
  const res = await request.get("/api/cron/keepalive", {
    headers: { authorization: `Bearer ${SECRET}` },
  });
  expect(res.status()).toBe(200);
  return res.json();
};

const ownerNotices = (calls: FakeCall[], subject: RegExp) =>
  calls.filter(
    (c) => c.path === "/emails" && [c.body?.to].flat().includes(OWNER) && subject.test(String(c.body?.subject)),
  );

test("keepalive: rejects a request without the cron secret", async ({ request }) => {
  const res = await request.get("/api/cron/keepalive");
  expect(res.status()).toBe(401);
});

test("keepalive: rejects a request with the wrong cron secret", async ({ request }) => {
  const res = await request.get("/api/cron/keepalive", {
    headers: { authorization: "Bearer not-the-secret" },
  });
  expect(res.status()).toBe(401);
});

test("keepalive: without a store there's nothing to keep alive", async ({ request }) => {
  test.skip(hasTestStore, "the test store is configured");
  const json = await runCron(request);
  expect(json).toMatchObject({ ok: true, skipped: "store-unconfigured" });
});

// A request that reaches the AI provider: a journal post draft. Its reply is
// queued after the cron runs, since the cron's own test calls take queued
// replies (only a call that succeeds uses one).
const JOURNAL_DRAFT = JSON.stringify({ title: "A test post", excerpt: "A teaser.", body: "One.\n\nTwo.", tags: ["test"] });
const draftPost = (adminRequest: APIRequestContext) =>
  adminRequest.post("/api/admin/draft-copy", { data: { kind: "journal", topic: "A test topic" } });

test.describe("the daily run against the test store", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  test("pings the store and picks the preferred served model", async ({ request }) => {
    const json = await runCron(request);
    expect(json.ok).toBe(true);
    expect(typeof json.count).toBe("number");
    expect(typeof json.settled).toBe("number");
    expect(["sent", "nothing-to-do", "already-sent"]).toContain(json.morning);
    expect(json.models).toBe("openai/gpt-oss-120b");
  });

  test("when the main model's family is retired, another family takes over and the owner hears once", async ({
    request,
    fakes,
  }) => {
    await runCron(request); // start from the default catalogue's choice
    await fakes.script({
      models: [
        { id: "qwen/qwen3-32b", context_window: 131072, active: true },
        { id: "llama-3.1-8b-instant", context_window: 131072, active: true },
        { id: "qwen/qwen3.6-27b", context_window: 131072, active: true },
      ],
    });
    expect((await runCron(request)).models).toBe("qwen/qwen3-32b");
    await runCron(request);

    const notices = ownerNotices(await fakes.calls("resend"), /^AI models: now qwen\/qwen3-32b$/);
    expect(notices).toHaveLength(1);
    expect(String(notices[0].body?.text)).toContain("Fallback: llama-3.1-8b-instant");
  });

  test("a request whose model was just retired is answered by the fallback", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    await runCron(request); // main openai/gpt-oss-120b, fallback qwen/qwen3-32b
    const probes = (await fakes.calls("ai")).length; // the cron's test calls
    await fakes.script({ retired: ["openai/gpt-oss-120b"], replies: [JOURNAL_DRAFT] });
    const res = await draftPost(adminRequest);
    expect(res.status()).toBe(200);
    expect((await res.json()).post?.title).toBe("A test post");

    const tried = (await fakes.calls("ai"))
      .slice(probes)
      .filter((c) => c.path === "/chat/completions")
      .map((c) => c.body?.model);
    expect(tried).toEqual(["openai/gpt-oss-120b", "qwen/qwen3-32b"]);
  });

  test("a request the main model keeps rate-limiting is answered by the fallback, models unchanged", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    await runCron(request); // main openai/gpt-oss-120b, fallback qwen/qwen3-32b
    const probes = (await fakes.calls("ai")).length;
    await fakes.script({ rateLimited: ["openai/gpt-oss-120b"], replies: [JOURNAL_DRAFT] });
    const res = await draftPost(adminRequest);
    expect(res.status()).toBe(200);
    expect((await res.json()).post?.title).toBe("A test post");

    // Three tries on the main model (the call and two retries), then the fallback.
    const tried = (await fakes.calls("ai"))
      .slice(probes)
      .filter((c) => c.path === "/chat/completions")
      .map((c) => c.body?.model);
    expect(tried).toEqual(["openai/gpt-oss-120b", "openai/gpt-oss-120b", "openai/gpt-oss-120b", "qwen/qwen3-32b"]);
    // A busy model is no reason to re-choose: the catalogue wasn't asked again.
    expect((await fakes.calls("ai")).slice(probes).filter((c) => c.path === "/models")).toEqual([]);
  });

  test("an answer the main model runs out of room for is answered by the fallback", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    await runCron(request); // main openai/gpt-oss-120b, fallback qwen/qwen3-32b
    const probes = (await fakes.calls("ai")).length;
    await fakes.script({ cutOff: ["openai/gpt-oss-120b"], replies: [JOURNAL_DRAFT] });
    const res = await draftPost(adminRequest);
    expect(res.status()).toBe(200);
    expect((await res.json()).post?.title).toBe("A test post");

    // Tried once (not retried), then the fallback. A draft that didn't ask
    // for room to reason keeps its own limit on both.
    const tried = (await fakes.calls("ai")).slice(probes).filter((c) => c.path === "/chat/completions");
    expect(tried.map((c) => [c.body?.model, c.body?.max_tokens])).toEqual([
      ["openai/gpt-oss-120b", 2000],
      ["qwen/qwen3-32b", 2000],
    ]);
    // Having no room isn't a reason to re-choose: the catalogue wasn't asked again.
    expect((await fakes.calls("ai")).slice(probes).filter((c) => c.path === "/models")).toEqual([]);
  });

  test("a request too large for the main model's per-minute limit goes to the fallback", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    await runCron(request);
    const probes = (await fakes.calls("ai")).length;
    await fakes.script({ tooLarge: ["openai/gpt-oss-120b"], replies: [JOURNAL_DRAFT] });
    const res = await draftPost(adminRequest);
    expect(res.status()).toBe(200);
    expect((await res.json()).post?.title).toBe("A test post");
    const tried = (await fakes.calls("ai"))
      .slice(probes)
      .filter((c) => c.path === "/chat/completions")
      .map((c) => c.body?.model);
    expect(tried).toEqual(["openai/gpt-oss-120b", "qwen/qwen3-32b"]);
  });

  test("when every model is rate-limited the request says so rather than re-choosing", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    await runCron(request);
    await fakes.script({ rateLimited: ["openai/gpt-oss-120b", "qwen/qwen3-32b"] });
    const res = await draftPost(adminRequest);
    expect(res.status()).toBe(502);
  });
});

// An alert about a client's reply joins the conversation in the owner's
// Gmail, and later mail threads under it by its Message-ID. Resend names that
// id on the alert's delivery event; when no event brought it, the daily check
// asks Resend for each such alert from the last 30 days (owner_resend_id
// without owner_message_id) and fills it in, once. An alert Resend can't
// find, or has no id for yet, is asked about again the next day.
test.describe("the alerts' Message-IDs", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  test("an alert's Message-ID that no event brought is filled in by the daily check, once", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const reply = await receive(adminRequest, fakes, p, {
      from: `Avery Lane <${p.email}>`,
      text: "Thursday works.",
      authentication: VERIFIED,
    });
    const key = receivedKey(p.id, String(reply.message_id));
    const alert = sentTo(await fakes.calls("resend"), OWNER).find((c) =>
      String(c.headers["idempotency-key"] ?? "").startsWith("alert-"),
    );
    const alertId = String(responseId(alert) ?? "");
    expect(alertId).toBeTruthy();
    expect(await readMessageByKey(key, "owner_resend_id, owner_message_id")).toEqual({
      owner_resend_id: alertId,
      owner_message_id: null,
    });
    // An alert Resend has no record of: it answers 404 for it.
    const goneId = `fake-email-gone-${Date.now()}`;
    const gone = await addMessage(p.id, { direction: "in", body: "An older reply.", ownerResendId: goneId });
    const asked = async (id: string) =>
      (await fakes.calls("resend")).filter((c) => c.method === "GET" && c.path === `/emails/${id}`).map((c) => c.status);
    const ownerId = async () => (await readMessageByKey(key, "owner_message_id"))?.owner_message_id;

    // Resend has no Message-ID for it yet: nothing filled, asked again later.
    const first = await runCron(request);
    expect(first.ownerIds).toBe(0);
    expect(await ownerId()).toBeNull();

    await fakes.script({ messageIds: true });
    const second = await runCron(request);
    expect(second.ownerIds).toBe(1);
    expect(await ownerId()).toBe(`<${alertId}@fake-resend.test>`);

    // The next run leaves it as it is and doesn't ask again.
    const third = await runCron(request);
    expect(third.ownerIds).toBe(0);
    expect(await ownerId()).toBe(`<${alertId}@fake-resend.test>`);
    expect(await asked(alertId)).toEqual([200, 200]);

    // The alert Resend can't find stays empty, asked about on every run, and
    // the runs still answered in full.
    expect(await readMessage(gone, "owner_resend_id, owner_message_id")).toEqual({
      owner_resend_id: goneId,
      owner_message_id: null,
    });
    expect(await asked(goneId)).toEqual([404, 404, 404]);
    for (const run of [first, second, third]) {
      expect(run.ok).toBe(true);
      expect(typeof run.settled).toBe("number");
    }
  });
});

// The delivery check: a site send still at "sent" after two days (and within
// the 30 days Resend keeps it) is settled from Resend's last_event, which the
// fake answers per email id (script.lastEvents, "delivered" otherwise). On a
// send with several recipients, or a Compose send (the owner's Bcc copy makes
// two), last_event stands for the whole email, so it never sets a bounce or a
// suppression: those leave the row at sent, which counts as gone, with a note
// added once. A send to one recipient takes the event as its status, as
// before, and no event the check reads clears a note the row already has.
// Each row is moved just past the check's line (48 hours and 5 minutes ago)
// so it is among the newest the check reads in the shared store, and each is
// asserted on, never the run's `settled` count.
test.describe("the daily delivery check", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  const pastTheLine = () => new Date(Date.now() - (48 * 60 + 5) * 60_000).toISOString();

  // A request's own address, so a test that sends many times stays under the
  // routes' limits when it's run again on a server that's still up.
  const freshIp = () => `10.252.${Math.floor(Math.random() * 250)}.${2 + Math.floor(Math.random() * 250)}`;

  type Row = { id: string; resend_id: string; kind: string; status: string; to_addr: unknown; cc_addr: unknown };
  const SENT_ROW = "id, resend_id, kind, status, to_addr, cc_addr";

  // A Compose send on a fresh project, To the client (and the partner, Cc the
  // list, when given), and its row on the thread.
  async function composed(adminRequest: APIRequestContext, tag: string, people: PeopleSeed = {}) {
    const p = await newProject(adminRequest, `Daily ${tag}`, people);
    const res = await adminRequest.post("/api/admin/send-email", {
      headers: { "x-forwarded-for": freshIp() },
      data: { projectId: p.id, subject: "Your wedding", body: "Hi,\n\nA quick note.\n\nJulian" },
    });
    expect(res.status(), await res.text()).toBe(200);
    const resendId = String((await res.json()).id);
    const row = (await readMessages(p.id, SENT_ROW)).find((r) => r.resend_id === resendId) as Row | undefined;
    expect(row, `no row for ${resendId}`).toBeTruthy();
    return { p, resendId, row: row! };
  }

  // An inquiry's confirmation on a fresh project: a site send to the client
  // alone that isn't a Compose send, and its row on the thread.
  async function confirmed(adminRequest: APIRequestContext, request: APIRequestContext, tag: string) {
    const p = await newProject(adminRequest, `Daily ${tag}`);
    const res = await request.post("/api/inquire", {
      headers: { "x-forwarded-for": freshIp() },
      data: { name: p.name, email: p.email, service: "weddings", project: p.id, message: "Is our date still open?" },
    });
    expect(res.status()).toBe(200);
    const row = (await readMessages(p.id, SENT_ROW)).find((r) => r.kind === "confirmation") as Row | undefined;
    expect(row, "no confirmation row").toBeTruthy();
    expect(row!.resend_id).toBeTruthy();
    return { p, resendId: String(row!.resend_id), row: row! };
  }

  const settledAs = (id: string) => readMessage(id, "status, status_detail");
  const asked = async (fakes: Pick<Fakes, "calls">, id: string) =>
    (await fakes.calls("resend")).filter((c) => c.method === "GET" && c.path === `/emails/${id}`).map((c) => c.status);

  // When the owner last wrote on a project, as the board reads it.
  async function lastOutAt(projectId: string): Promise<string | null> {
    const db = testStore();
    if (!db) throw new Error("The test store isn't configured (.env.test).");
    const { data, error } = await db
      .from("client_last_contact")
      .select("last_out_at")
      .eq("project_id", projectId)
      .maybeSingle();
    if (error) throw new Error(`Reading the last contact failed: ${error.message}`);
    return (data?.last_out_at as string | null | undefined) ?? null;
  }

  test("a send to the client and the partner, with a Cc, that Resend reads as bounced stays sent with one note and still counts as Julian writing", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const planner = stampedAddress("planner");
    const { p, resendId, row } = await composed(adminRequest, "bounced", {
      partner: { email: partner, name: "Sam Lane" },
      cc: [planner],
    });
    expect(recipientsOf(row.to_addr)).toEqual([p.email, partner]);
    expect(recipientsOf(row.cc_addr)).toEqual([planner]);
    const sentAt = pastTheLine();
    await patchMessage(row.id, { sent_at: sentAt });
    await fakes.script({ lastEvents: { [resendId]: "bounced" } });

    await runCron(request);
    expect(await asked(fakes, resendId)).toEqual([200]);
    expect(await settledAs(row.id)).toEqual({ status: "sent", status_detail: "Didn't reach one of its recipients." });
    // The next run asks again and adds nothing.
    await runCron(request);
    expect(await asked(fakes, resendId)).toEqual([200, 200]);
    expect(await settledAs(row.id)).toEqual({ status: "sent", status_detail: "Didn't reach one of its recipients." });
    // Left at sent, it still went: the board counts it as Julian writing.
    const last = await lastOutAt(p.id);
    expect(last).toBeTruthy();
    expect(Date.parse(String(last))).toBe(Date.parse(sentAt));
  });

  test("on a send with several recipients or a Compose send, Resend's last event settles the row but never as a bounce or a suppression", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const several = (tag: string) =>
      composed(adminRequest, tag, {
        partner: { email: stampedAddress(`${tag} partner`), name: "Sam Lane" },
        cc: [stampedAddress(`${tag} planner`)],
      });
    const cases = [
      { event: "complained", send: await several("complained"), status: "delivered", detail: "One of its recipients marked it as spam." },
      { event: "delivered", send: await several("delivered"), status: "delivered", detail: null },
      { event: "opened", send: await several("opened"), status: "delivered", detail: null },
      { event: "failed", send: await several("failed"), status: "failed", detail: null },
      { event: "suppressed", send: await several("suppressed"), status: "sent", detail: "Didn't reach one of its recipients." },
      { event: "delivery_delayed", send: await several("delayed"), status: "delayed", detail: null },
      // To the client alone: the owner's Bcc copy makes two recipients.
      { event: "bounced", send: await composed(adminRequest, "compose alone"), status: "sent", detail: "Didn't reach one of its recipients." },
    ];
    for (const c of cases) await patchMessage(c.send.row.id, { sent_at: pastTheLine() });
    await fakes.script({ lastEvents: Object.fromEntries(cases.map((c) => [c.send.resendId, c.event])) });

    await runCron(request);
    for (const c of cases) {
      expect(await asked(fakes, c.send.resendId), c.event).toEqual([200]);
      expect(await settledAs(c.send.row.id), c.event).toEqual({ status: c.status, status_detail: c.detail });
    }
  });

  test("a send to one recipient that isn't a Compose send still takes Resend's last event as its status, and keeps its note", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const bounced = await confirmed(adminRequest, request, "one bounced");
    const delivered = await confirmed(adminRequest, request, "one delivered");
    for (const c of [bounced, delivered]) {
      expect(recipientsOf(c.row.to_addr)).toEqual([c.p.email]);
      expect(recipientsOf(c.row.cc_addr)).toEqual([]);
    }
    const note = "Resend reported a delay earlier.";
    await patchMessage(bounced.row.id, { sent_at: pastTheLine() });
    await patchMessage(delivered.row.id, { sent_at: pastTheLine(), status_detail: note });
    await fakes.script({ lastEvents: { [bounced.resendId]: "bounced", [delivered.resendId]: "delivered" } });

    await runCron(request);
    expect(await settledAs(bounced.row.id)).toEqual({ status: "bounced", status_detail: null });
    expect(await settledAs(delivered.row.id)).toEqual({ status: "delivered", status_detail: note });
  });

  test("on a send with several recipients, a note the row already has stays when the check settles it", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const people = (tag: string) => ({
      partner: { email: stampedAddress(`${tag} partner`), name: "Sam Lane" },
      cc: [stampedAddress(`${tag} planner`)],
    });
    const delivered = await composed(adminRequest, "kept delivered", people("kept delivered"));
    const bounced = await composed(adminRequest, "kept bounced", people("kept bounced"));
    // A note from an earlier delivery event, naming the Cc address.
    const noteFor = (send: typeof delivered) => `Didn't reach ${recipientsOf(send.row.cc_addr)[0]}: Mailbox full.`;
    for (const send of [delivered, bounced]) {
      await patchMessage(send.row.id, { sent_at: pastTheLine(), status_detail: noteFor(send) });
    }
    await fakes.script({ lastEvents: { [delivered.resendId]: "delivered", [bounced.resendId]: "bounced" } });

    await runCron(request);
    expect(await settledAs(delivered.row.id)).toEqual({ status: "delivered", status_detail: noteFor(delivered) });
    expect(await settledAs(bounced.row.id)).toEqual({
      status: "sent",
      status_detail: `${noteFor(bounced)} Didn't reach one of its recipients.`,
    });
  });

  test("a send older than the 30 days Resend keeps it isn't asked about, and stays as it is", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const old = await composed(adminRequest, "past the window");
    const recent = await composed(adminRequest, "within the window");
    await patchMessage(old.row.id, { sent_at: new Date(Date.now() - 31 * 86_400_000).toISOString() });
    await patchMessage(recent.row.id, { sent_at: pastTheLine() });
    await fakes.script({ lastEvents: { [old.resendId]: "delivered", [recent.resendId]: "delivered" } });

    await runCron(request);
    expect(await asked(fakes, old.resendId)).toEqual([]);
    expect((await settledAs(old.row.id))?.status).toBe("sent");
    // The one inside the window is asked about and settled on the same run.
    expect(await asked(fakes, recent.resendId)).toEqual([200]);
    expect((await settledAs(recent.row.id))?.status).toBe("delivered");
  });
});

// The morning email: the Today list's rows, to the owner, once a studio day.
// The shared store holds other specs' projects too, so each test checks its
// own projects' rows, and the email's own consistency, rather than totals.
test.describe("the morning email", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  const claim = () => `morning-email:${studioToday()}`;
  const mornings = (calls: FakeCall[]) => ownerNotices(calls, /^Today, [A-Z][a-z]+ \d+: (1 thing needs|\d+ things need) you$/);
  const parts = (call: FakeCall) => call.body as { subject: string; text: string; html: string };

  test.beforeEach(async () => {
    await clearSetting(claim());
  });

  test("emails the owner the Today rows once, on the site's address", async ({ adminRequest, request, fakes }) => {
    const today = studioToday();
    const stamp = Date.now();
    const due = await newProject(adminRequest, `Morning due-${stamp}`);
    await patchProject(due.id, { follow_up_at: today, follow_up_note: `Call back about the album ${stamp}` });
    // Proposals whose date holds ended: one marked handled, one snoozed past
    // today. Neither is a new inquiry, so neither has a row of its own.
    const ended = shiftDay(today, { days: -2 });
    const handled = await newProject(adminRequest, `Morning handled-${stamp}`);
    await patchProject(handled.id, {
      status: "proposal-sent",
      hold_until: ended,
      today_dismissed: { [`hold:${ended}`]: "handled" },
    });
    const snoozed = await newProject(adminRequest, `Morning snoozed-${stamp}`);
    await patchProject(snoozed.id, {
      status: "proposal-sent",
      hold_until: ended,
      today_dismissed: { [`hold:${ended}`]: shiftDay(today, { days: 3 }) },
    });
    await putSetting("morning-email:2000-01-01", true);

    expect((await runCron(request)).morning).toBe("sent");
    const sent = mornings(await fakes.calls("resend"));
    expect(sent).toHaveLength(1);
    const { subject, text, html } = parts(sent[0]);
    expect(subject.startsWith(`Today, ${formatHumanDate(today, { withYear: false })}: `)).toBe(true);

    // Both of the due project's rows, each with its link on the site's address.
    expect(text).toContain(`\nCall back about the album ${stamp} (due today)\nOpen: ${SITE_URL}/admin/projects/${due.id}\n`);
    expect(text).toContain(`\nDraft a reply: ${SITE_URL}/admin/projects/${due.id}?compose=inquiry-reply#compose\n`);
    expect(text).toContain(`E2E Morning due-${stamp}`);
    expect(html).toContain(`href="${SITE_URL}/admin/projects/${due.id}"`);
    expect(html).toContain(`E2E Morning due-${stamp}`);
    expect(html).toContain(`Call back about the album ${stamp}`);
    // Nothing of the handled or snoozed rows, and no client's address.
    for (const gone of [handled.id, snoozed.id, `Morning handled-${stamp}`, `Morning snoozed-${stamp}`]) {
      expect(text, gone).not.toContain(gone);
      expect(html, gone).not.toContain(gone);
    }
    for (const address of [due.email, handled.email, snoozed.email]) {
      expect(text, address).not.toContain(address);
      expect(html, address).not.toContain(address);
    }
    // One link per row the subject counts (the board's link and the footer's
    // have no project path).
    const count = Number(subject.match(/: (\d+) things? needs? you$/)?.[1]);
    expect(html.split(`href="${SITE_URL}/admin/projects/`).length - 1).toBe(count);
    expect(text).toContain(`Open the board: ${SITE_URL}/admin/projects`);

    expect(sent[0].headers?.["idempotency-key"]).toBe(`morning-email/${today}`);
    expect(await readSetting(claim())).toBe(true);
    expect(await readSetting("morning-email:2000-01-01")).toBeNull();

    // A second run the same day sends nothing more.
    expect((await runCron(request)).morning).toBe("already-sent");
    expect(mornings(await fakes.calls("resend"))).toHaveLength(1);
  });

  test("a failed send is reported, the job carries on, and a later run sends", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const stamp = Date.now();
    const p = await newProject(adminRequest, `Morning retry-${stamp}`);
    await patchProject(p.id, { follow_up_at: studioToday(), follow_up_note: `Send the timeline ${stamp}` });
    // Every try of the send fails: the first and two retries.
    await fakes.script({ emailFailures: 3 });
    expect(await runCron(request)).toMatchObject({ ok: true, morning: "failed" });
    expect(mornings(await fakes.calls("resend"))).toHaveLength(3);
    // The day was given back.
    expect(await readSetting(claim())).toBeNull();

    expect((await runCron(request)).morning).toBe("sent");
    const sent = mornings(await fakes.calls("resend"));
    expect(sent).toHaveLength(4);
    expect(parts(sent[3]).text).toContain(`Send the timeline ${stamp}`);
  });

  test("two runs at once send one email", async ({ adminRequest, request, fakes }) => {
    const p = await newProject(adminRequest, `Morning twice-${Date.now()}`);
    await patchProject(p.id, { follow_up_at: studioToday(), follow_up_note: "Confirm the venue" });
    const runs = await Promise.all([runCron(request), runCron(request)]);
    expect(runs.map((r) => r.morning).sort()).toEqual(["already-sent", "sent"]);
    expect(mornings(await fakes.calls("resend"))).toHaveLength(1);
  });
});
