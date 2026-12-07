import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect, hasTestStore, type FakeCall } from "./support/fixtures";
import { signedWebhook } from "./support/webhook-sign";
import {
  addMessage,
  clearOwnerResendId,
  patchMessage,
  patchProject,
  readMessage,
  readMessageByKey,
  readMessages,
  testStore,
} from "./support/test-store";
import {
  ADMIN,
  ALERTS,
  deliveryEvent,
  FAILED,
  freshMessageId,
  GRAY,
  headersOf,
  JULIAN,
  listedIds,
  listingCalls,
  noteSent,
  noticesTo,
  OWNER,
  postWebhook,
  receive,
  receivedEvent,
  receivedKey,
  responseId,
  seedInbound,
  sendsUnder,
  sentTo,
  startThread,
  takeKey,
  VERIFIED,
  WEBHOOK,
  type Incoming,
  type SeededEmail,
  type Thread,
} from "./support/inbound";

// The thread end to end: a send from the admin, Resend's delivery events, mail
// arriving at the project's reply address (Julian's own replies from Gmail,
// the client's, a second photographer's, a stranger's), the alerts to the
// owner and their place in his Gmail conversation, files carried on relays
// and alerts, the held messages he releases or confirms, filing from Gmail
// through log+, and the portal side of the same thread. Provider calls go to
// the fakes; the store is the test project. Every received email names
// Resend's verdict on its sender and arrives as Resend sends it: a bare
// `from`, the whole From line in headers.from, the raw header block behind
// raw.download_url.

const VENUE = "events@venue.test";
const PDF = { filename: "a.pdf", text: "%PDF-1.4 e2e a", contentType: "application/pdf" };
const b64 = (text: string) => Buffer.from(text).toString("base64");

// The webhook's alerts to the owner (everything sent to him but the notices
// about his own replies).
const alertsTo = (calls: FakeCall[]) =>
  sentTo(calls, OWNER).filter((c) => !String(c.body?.subject).startsWith("About your reply on"));
const lastAlert = async (fakes: { calls: (p?: "resend") => Promise<FakeCall[]> }) =>
  alertsTo(await fakes.calls("resend")).at(-1);
const textOf = (call: FakeCall | undefined) => String(call?.body?.text ?? "");
const attachmentsOf = (call: FakeCall | undefined) =>
  (call?.body?.attachments ?? []) as { filename?: string; content?: string; content_type?: string; path?: string }[];

// The row a received email made on a project (its mail key), or its relay's.
const keyed = (p: Thread, email: SeededEmail, prefix: "" | "relay-" = "") =>
  readMessageByKey(receivedKey(p.id, String(email.message_id), prefix));

const thread = (page: Page) => page.getByRole("list", { name: "Messages" });
const rowOn = (page: Page, text: string) => thread(page).getByRole("listitem").filter({ hasText: text });
const openThread = (page: Page, p: Thread) => page.goto(`/admin/projects/${p.id}?tab=messages`);
// A Release button, whoever it names ("Release to <first>").
const ANY_RELEASE = /^Release to /;

// Routes that relay or alert can take a while to answer the first time the
// dev server builds them (and again after it restarts), so their calls wait
// longer than the default 30 seconds.
const FIRST_BUILD = { timeout: 60_000 };

const act = (request: APIRequestContext, action: "release" | "confirm", projectId: string, messageId: string) =>
  request.post("/api/admin/messages", { data: { action, projectId, messageId }, ...FIRST_BUILD });

// A portal post by the signed-in client.
const postOnPortal = (client: APIRequestContext, projectId: string, body: string) =>
  client.post("/api/portal/messages", { data: { projectId, body }, ...FIRST_BUILD });

// What the Today list and the next step read: the client's newest message,
// Julian's newest, and the newest held one.
async function lastContact(projectId: string) {
  const { data, error } = await testStore()!
    .from("client_last_contact")
    .select("last_in_at, last_out_at, last_held_at")
    .eq("project_id", projectId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data ?? {}) as { last_in_at?: string | null; last_out_at?: string | null; last_held_at?: string | null };
}

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

test("webhook: an unsigned request is refused", async ({ request }) => {
  const res = await request.post(WEBHOOK, {
    data: { type: "email.delivered", data: { email_id: "x" } },
  });
  expect(res.status()).toBe(401);
});

test("webhook: a tampered body is refused", async ({ request }) => {
  const signed = signedWebhook({ type: "email.delivered", created_at: "", data: { email_id: "x" } });
  const res = await request.post(WEBHOOK, {
    headers: signed.headers,
    data: signed.data.replace('"x"', '"y"'),
  });
  expect(res.status()).toBe(401);
});

test("webhook: a signed event for an email that isn't on a thread is accepted and ignored", async ({ request }) => {
  await postWebhook(request, deliveryEvent("email.delivered", "not-ours"));
});

test("webhook: mail to an address with no project token is ignored", async ({ request, fakes }) => {
  const at = new Date().toISOString();
  await postWebhook(
    request,
    receivedEvent({ id: "in-none", from: "x@example.com", to: ["hello@in.example.test"], created_at: at }),
  );
  expect(sentTo(await fakes.calls("resend"), OWNER)).toHaveLength(0);
});

// The release and confirm route: owner-only, and only for a well-formed body.
// What it does with one is in the tests below.
test("held messages: release and confirm refuse a request without a session, or with a bad body", async ({
  playwright,
  baseURL,
  adminRequest,
}) => {
  const body = { action: "confirm", projectId: crypto.randomUUID(), messageId: crypto.randomUUID() };
  const anonymous = await playwright.request.newContext({ baseURL });
  // The first request to the route; under the dev server it compiles first.
  expect((await anonymous.post("/api/admin/messages", { data: body, timeout: 110_000 })).status()).toBe(401);
  await anonymous.dispose();
  for (const bad of [
    { ...body, action: "delete" },
    { ...body, messageId: "not-a-uuid" },
    { action: "release", messageId: body.messageId },
  ]) {
    expect((await adminRequest.post("/api/admin/messages", { data: bad })).status()).toBe(400);
  }
  // Well formed, but nothing held under that id.
  expect((await adminRequest.post("/api/admin/messages", { data: body })).status()).toBe(404);
});

test.describe("the thread against the test store", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  test("a send shows on the thread and moves to Delivered", async ({ adminRequest, adminPage, fakes }) => {
    const p = await startThread(adminRequest, fakes);
    await postWebhook(adminRequest, deliveryEvent("email.delivered", p.resendId));
    await openThread(adminPage, p);
    await expect(thread(adminPage).getByText("Opening note", { exact: true })).toBeVisible();
    await expect(thread(adminPage).getByText("Delivered")).toBeVisible();
  });

  // The page re-renders from the server after the send (router.refresh); the
  // new message has to appear on the thread without a reload. The thread has
  // a subject ("Opening note"), so a subject of its own needs New subject on.
  test("a send from Compose shows on the thread without a reload", async ({ adminRequest, adminPage, fakes }) => {
    const p = await startThread(adminRequest, fakes);
    await openThread(adminPage, p);
    // Picking a template fills the body once the page is interactive; a pick
    // made before then is lost, so it's made again until the fill shows.
    const template = adminPage.getByRole("combobox", { name: "Email template" });
    await expect(async () => {
      await template.selectOption({ label: "Inquiry reply" });
      await expect(adminPage.getByRole("textbox", { name: "Email body" })).not.toHaveValue("", { timeout: 1_000 });
    }).toPass({ timeout: 60_000 });
    await expect(adminPage.getByRole("textbox", { name: "Subject" })).toHaveValue("Re: Opening note");
    await adminPage.getByRole("checkbox", { name: /New subject/ }).check();
    await adminPage.getByRole("textbox", { name: "Subject" }).fill("Second note");
    await adminPage.getByRole("textbox", { name: "Email body" }).fill("Following up from Compose.");
    await adminPage.getByRole("button", { name: "Send to client" }).click();
    await expect(adminPage.getByRole("status").filter({ hasText: "Sent to the client." })).toBeVisible();
    await expect(thread(adminPage).getByText("Following up from Compose.")).toBeVisible();
    const sent = sentTo(await fakes.calls("resend"), p.email).at(-1);
    expect(sent?.body?.text).toBe("Following up from Compose.");
    expect(sent?.body?.subject).toBe("Second note");
  });

  test("a bounce marks the message and tells the owner", async ({ adminRequest, adminPage, fakes }) => {
    const p = await startThread(adminRequest, fakes);
    await postWebhook(
      adminRequest,
      deliveryEvent("email.bounced", p.resendId, {
        bounce: { message: "Mailbox does not exist", type: "Permanent", subType: "General" },
      }),
    );
    const [alert] = sentTo(await fakes.calls("resend"), OWNER).slice(-1);
    expect(alert.body?.subject).toMatch(/bounced/);
    expect(textOf(alert)).toContain(`/admin/projects/${p.id}?tab=messages`);
    await openThread(adminPage, p);
    await expect(adminPage.getByText("Mailbox does not exist")).toBeVisible();
  });

  test("a bounce delivered twice tells the owner once, under its event's key", async ({ adminRequest, fakes }) => {
    const p = await startThread(adminRequest, fakes);
    const bounced = deliveryEvent("email.bounced", p.resendId, {
      bounce: { message: "Mailbox does not exist", type: "Permanent", subType: "General" },
    });
    await postWebhook(adminRequest, bounced);
    await postWebhook(adminRequest, bounced);
    const alerts = sentTo(await fakes.calls("resend"), OWNER).filter((c) => /bounced/.test(String(c.body?.subject)));
    expect(alerts.length).toBeGreaterThanOrEqual(1);
    for (const alert of alerts) {
      expect(alert.headers["idempotency-key"]).toBe(`bounced-${p.resendId}`);
      expect(alert.status).toBe(200);
    }
    // Resend answers a repeat of the same key and body with the first send's id.
    expect(new Set(alerts.map(responseId)).size).toBe(1);
  });

  test("a client reply lands on the thread and is forwarded with the reply address", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    await receive(adminRequest, fakes, p, {
      from: p.email,
      text: "Thursday works.\n\nOn Mon Julian wrote:\n> hi",
      authentication: VERIFIED,
    });

    const forward = await lastAlert(fakes);
    expect(forward?.body?.reply_to).toBe(p.replyAddress);
    expect(textOf(forward)).toContain("Thursday works.");
    expect(textOf(forward)).not.toContain("> hi");
    // The alert opens the project's thread, on its Messages tab.
    expect(textOf(forward)).toContain(`/admin/projects/${p.id}?tab=messages`);

    await openThread(adminPage, p);
    await expect(thread(adminPage).getByText("Thursday works.")).toBeVisible();
  });

  test("the same event twice files one message and forwards once", async ({ adminRequest, fakes }) => {
    const p = await startThread(adminRequest, fakes);
    const email = await seedInbound(fakes, p, { from: p.email, text: "Only once.", authentication: VERIFIED });
    await postWebhook(adminRequest, receivedEvent(email));
    await postWebhook(adminRequest, receivedEvent(email));
    const forwards = alertsTo(await fakes.calls("resend")).filter((c) => textOf(c).includes("Only once."));
    expect(forwards).toHaveLength(1);
    const rows = (await readMessages(p.id, "body_text")).filter((r) => r.body_text === "Only once.");
    expect(rows).toHaveLength(1);
  });

  test("an unknown sender is held for review and never relayed, its files only named", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const email = await receive(adminRequest, fakes, p, {
      from: "Stranger <stranger@example.test>",
      text: "Hello?",
      files: [PDF],
      authentication: VERIFIED,
    });
    const calls = await fakes.calls("resend");
    const forward = alertsTo(calls).at(-1);
    expect(forward?.body?.subject).toBe("[Held for review] Re: Opening note");
    expect(forward?.body?.reply_to).toBeUndefined();
    expect(textOf(forward)).toContain("Attached to the email: a.pdf.");
    expect(forward?.body?.attachments).toBeUndefined();
    expect(listingCalls(calls, email.id)).toHaveLength(0);
    expect(sentTo(calls, p.email)).toHaveLength(1); // only the opening send
    expect(await keyed(p, email)).toMatchObject({
      direction: "in",
      status: "unverified",
      status_detail: "From an address that isn't on this project, so it's only shown to you.",
      owner_resend_id: null,
    });
  });

  test("an automatic reply is filed but not forwarded", async ({ adminRequest, fakes }) => {
    const p = await startThread(adminRequest, fakes);
    await receive(adminRequest, fakes, p, {
      from: p.email,
      text: "I'm out of the office.",
      headers: { "Auto-Submitted": "auto-replied" },
      authentication: VERIFIED,
    });
    expect(sentTo(await fakes.calls("resend"), OWNER)).toHaveLength(0);
  });

  test("an old Gmail thread forwarded to the filing address is imported, not sent", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const forwarded = [
      "---------- Forwarded message ---------",
      `From: Avery <${p.email}>`,
      "Date: Mon, Nov 17, 2026 at 3:04 PM",
      "Subject: Re: Our wedding",
      "",
      "The reply that started all this.",
    ].join("\n");
    await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.logAddress],
      text: forwarded,
      authentication: VERIFIED,
    });
    expect(sentTo(await fakes.calls("resend"), p.email)).toHaveLength(1);
    await openThread(adminPage, p);
    await expect(thread(adminPage).getByText("The reply that started all this.")).toBeVisible();
    await expect(thread(adminPage).getByText("Filed from Gmail")).toBeVisible();
    // Trusted, so the forwarded block is filed as the client's own message
    // (log+ believes each block), not held whole with its "Forwarded message"
    // lines.
    const filed = rowOn(adminPage, "The reply that started all this.");
    await expect(filed).not.toContainText("Forwarded message");
  });

  test("the client sees the thread in the portal and can write on it, and the alert joins the conversation", async ({
    adminRequest,
    portalRequest,
    page,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const client = await portalRequest(p.email);
    const res = await postOnPortal(client, p.id, "A question from the portal.");
    expect(res.status()).toBe(200);
    const forward = await lastAlert(fakes);
    expect(textOf(forward)).toContain("A question from the portal.");
    expect(forward?.body?.subject).toBe("Re: Opening note");
    expect(forward?.body?.reply_to).toBe(p.replyAddress);
    const post = (await readMessages(p.id, "kind, owner_resend_id")).find((r) => r.kind === "portal");
    expect(post?.owner_resend_id).toBe(responseId(forward));

    await page.context().addCookies(await client.storageState().then((s) => s.cookies));
    await page.goto(`/portal/projects/${p.id}`);
    const messages = page.getByRole("list", { name: "Messages" });
    await expect(messages.getByText("Opening note", { exact: true })).toBeVisible();
    await expect(messages.getByText("A question from the portal.")).toBeVisible();

    // Writing from the page itself: confirmed, and on the thread without a reload.
    await page.getByPlaceholder("Write to Julian…").fill("Can we start at four?");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Sent. I'll see it in my email too." })).toBeVisible();
    await expect(messages.getByText("Can we start at four?")).toBeVisible();
  });

  test("mail from julian@ is the owner's: relayed when verified, held when not, filed from log+, and the site's own is dropped", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const julian = `Julian Perez <${JULIAN}>`;
    // julian@ is also the site's own sender (RESEND_FROM is unset here), and
    // still the owner's.
    await receive(adminRequest, fakes, p, { from: julian, text: "From the studio address.", authentication: VERIFIED });
    let toClient = sentTo(await fakes.calls("resend"), p.email);
    expect(toClient.at(-1)?.body?.text).toBe("From the studio address.");
    // So is the address alerts go to (INQUIRY_TO).
    await receive(adminRequest, fakes, p, {
      from: `Julian <${OWNER}>`,
      text: "From the alerts inbox.",
      authentication: VERIFIED,
    });
    toClient = sentTo(await fakes.calls("resend"), p.email);
    expect(toClient.at(-1)?.body?.text).toBe("From the alerts inbox.");

    // The site's own mail looping back: the marker header, or the alerts sender.
    await receive(adminRequest, fakes, p, {
      from: julian,
      text: "A copy of a site email.",
      headers: { "X-JPP-Sent-By": "site" },
      authentication: VERIFIED,
    });
    await receive(adminRequest, fakes, p, {
      from: `Julian Perez Photography <${ALERTS}>`,
      text: "An alert answered by a rule.",
      authentication: VERIFIED,
    });
    toClient = sentTo(await fakes.calls("resend"), p.email);
    expect(toClient.map((c) => c.body?.text)).not.toContain("A copy of a site email.");
    expect(toClient.map((c) => c.body?.text)).not.toContain("An alert answered by a rule.");
    expect(sentTo(await fakes.calls("resend"), OWNER)).toHaveLength(0);

    // Sent as julian@ through Gmail's own servers (signed by gmail.com, so
    // Resend's DKIM result is gray): held for a click.
    await receive(adminRequest, fakes, p, {
      from: julian,
      text: "Through Gmail.",
      authentication: { spf: "pass", dkim: "gray", dmarc: "fail" },
    });
    // A header the sender wrote claiming a pass is never believed.
    await receive(adminRequest, fakes, p, {
      from: julian,
      text: "A forged pass.",
      headers: { "Authentication-Results": "mx.resend.com; dkim=pass header.d=julianperezphotography.com" },
      authentication: { spf: "fail", dkim: "gray", dmarc: "fail" },
    });
    // And a look-alike signing domain doesn't reach the client either.
    await receive(adminRequest, fakes, p, {
      from: julian,
      text: "A look-alike domain.",
      headers: { "Authentication-Results": "mx; dkim=pass header.d=julianperezphotography.com.evil.test" },
      authentication: null,
    });
    // Julian's address in the display name, on mail its own domain signs: not his.
    await receive(adminRequest, fakes, p, {
      from: `"<${JULIAN}>" <x@evil.test>`,
      text: "A borrowed name.",
      authentication: VERIFIED,
    });
    // Julian's address, but a second one in the line: held for him, not sent.
    await receive(adminRequest, fakes, p, {
      from: `"x@evil.test" <${JULIAN}>`,
      text: "Two addresses in one line.",
      authentication: VERIFIED,
    });
    const sent = sentTo(await fakes.calls("resend"), p.email).map((c) => c.body?.text);
    for (const held of [
      "Through Gmail.",
      "A forged pass.",
      "A look-alike domain.",
      "A borrowed name.",
      "Two addresses in one line.",
    ]) {
      expect(sent).not.toContain(held);
    }
    await openThread(adminPage, p);
    const held = rowOn(adminPage, "Through Gmail.");
    await expect(held.getByRole("button", { name: "Release to E2E" })).toBeVisible();
    const twoAddresses = rowOn(adminPage, "Two addresses in one line.");
    await expect(twoAddresses.getByRole("button", { name: "Release to E2E" })).toBeVisible();

    // Forwarded from julian@ to the filing address: filed, nothing sent.
    const sends = sentTo(await fakes.calls("resend"), p.email).length;
    await receive(adminRequest, fakes, p, {
      from: julian,
      to: [p.logAddress],
      text: "Filed from the studio address.",
      authentication: VERIFIED,
    });
    expect(sentTo(await fakes.calls("resend"), p.email)).toHaveLength(sends);
    await adminPage.reload();
    await expect(rowOn(adminPage, "Filed from the studio address.")).toContainText("Filed from Gmail");

    // A forward to the filing address that fails the check is held whole:
    // its blocks aren't read as anyone's messages.
    await receive(adminRequest, fakes, p, {
      from: julian,
      to: [p.logAddress],
      text: [
        "---------- Forwarded message ---------",
        `From: Avery <${p.email}>`,
        "Date: Mon, Nov 17, 2026 at 3:04 PM",
        "Subject: Re: Our wedding",
        "",
        "An unproven forward.",
      ].join("\n"),
      authentication: { spf: "pass", dkim: "gray", dmarc: "fail" },
    });
    expect(sentTo(await fakes.calls("resend"), p.email)).toHaveLength(sends);
    await adminPage.reload();
    const whole = rowOn(adminPage, "An unproven forward.");
    await expect(whole).toHaveCount(1);
    await expect(whole).toContainText("Forwarded message");
  });

  test("a client's reply-all to julian@ and the filing address is left to the julian@ copy", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    // The Email Worker files the julian@ copy as theirs (email-direct.spec.ts),
    // so the log+ copy isn't filed a second time.
    const p = await startThread(adminRequest, fakes);
    await receive(adminRequest, fakes, p, {
      from: p.email,
      to: [`Julian Perez <${JULIAN}>`, p.logAddress],
      text: "Reply-all from the client.",
      authentication: VERIFIED,
    });
    await openThread(adminPage, p);
    await expect(thread(adminPage)).toBeVisible();
    await expect(adminPage.getByText("Reply-all from the client.")).toHaveCount(0);
  });

  test("every send carries the site's marker, and comes from Julian", async ({ adminRequest, fakes }) => {
    const p = await startThread(adminRequest, fakes);
    const [send] = sentTo(await fakes.calls("resend"), p.email);
    expect(send.body?.from).toBe(`Julian Perez <${JULIAN}>`);
    expect(headersOf(send)["X-JPP-Sent-By"]).toBe("site");
  });

  test("a send's Message-ID is recorded from its events, and the next send replies to it", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    await noteSent(adminRequest, p.resendId, "<first@resend.example>");
    // A later event can't replace it.
    await postWebhook(
      adminRequest,
      deliveryEvent("email.delivered", p.resendId, { message_id: "<other@resend.example>" }),
    );
    const again = await adminRequest.post("/api/admin/send-email", {
      data: { projectId: p.id, body: "One more thing." },
    });
    expect(again.status()).toBe(200);
    const [second] = sentTo(await fakes.calls("resend"), p.email).slice(-1);
    expect(second.body?.subject).toBe("Re: Opening note");
    expect(headersOf(second)["In-Reply-To"]).toBe("<first@resend.example>");
    expect(headersOf(second).References).toBe("<first@resend.example>");
  });

  test("an answer to a portal alert reaches the client under the thread's subject, and its link is a link", async ({
    adminRequest,
    portalRequest,
    page,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const client = await portalRequest(p.email);
    expect((await postOnPortal(client, p.id, "Where do we park?")).status()).toBe(200);
    await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: "The lot is behind the barn: https://maps.example.com/barn.",
      authentication: VERIFIED,
      subject: "Re: New message on E2E Thread",
    });
    const [relay] = sentTo(await fakes.calls("resend"), p.email).slice(-1);
    expect(relay.body?.subject).toBe("Re: Opening note");
    // The branded email links the address without the full stop.
    expect(String(relay.body?.html)).toContain('href="https://maps.example.com/barn"');

    await page.context().addCookies(await client.storageState().then((s) => s.cookies));
    await page.goto(`/portal/projects/${p.id}`);
    await expect(page.getByRole("link", { name: "https://maps.example.com/barn", exact: true })).toHaveAttribute(
      "href",
      "https://maps.example.com/barn",
    );
  });
});

test.describe("who wrote it", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  test("a From line naming one sender is kept with its name; two senders, a padded line or two From fields are held with no confirm", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const one = await receive(adminRequest, fakes, p, {
      from: `Avery <${p.email}>`,
      text: "One sender.",
      authentication: VERIFIED,
    });
    expect(await keyed(p, one)).toMatchObject({
      status: "received",
      from_addr: `Avery <${p.email}>`,
      single_sender: true,
    });

    const two = await receive(adminRequest, fakes, p, {
      from: `"A" <e@evil.test>, Avery <${p.email}>`,
      envelopeFrom: p.email,
      text: "Two senders.",
      authentication: VERIFIED,
    });
    // A line whose first mailbox, the client's, ends at character 320, with
    // another after it.
    const first = `"${"A".repeat(320 - `"" <${p.email}>`.length)}" <${p.email}>`;
    expect(first).toHaveLength(320);
    const padded = await receive(adminRequest, fakes, p, {
      from: `${first}, Mallory <m@evil.test>`,
      envelopeFrom: p.email,
      text: "A padded line.",
      authentication: VERIFIED,
    });
    // headers.from names one of two From fields the raw message carries.
    const fields = await receive(adminRequest, fakes, p, {
      from: `Avery <${p.email}>`,
      rawText: [
        `From: Avery <${p.email}>`,
        "From: Mallory <m@evil.test>",
        `To: ${p.replyAddress}`,
        "Subject: Re: Opening note",
        "",
        "Two From fields.",
      ].join("\r\n"),
      text: "Two From fields.",
      authentication: VERIFIED,
    });
    for (const held of [two, padded, fields]) {
      const row = await keyed(p, held);
      expect(row).toMatchObject({
        direction: "in",
        status: "unverified",
        from_addr: p.email,
        single_sender: false,
        status_detail: "Its From line names more than one address, so it's only shown to you.",
      });
      const res = await act(adminRequest, "confirm", p.id, String(row!.id));
      expect(res.status()).toBe(404);
      expect((await res.json()).error).toBe("There's no held message with that id.");
    }
    expect(sentTo(await fakes.calls("resend"), p.email)).toHaveLength(1);

    // A single sender Resend couldn't verify can be confirmed; the others can't.
    await receive(adminRequest, fakes, p, { from: `Avery <${p.email}>`, text: "Gray but single.", authentication: GRAY });
    await openThread(adminPage, p);
    await expect(rowOn(adminPage, "One sender.")).toContainText("Avery");
    await expect(rowOn(adminPage, "Gray but single.").getByRole("button", { name: "It's from Avery" })).toBeVisible();
    for (const text of ["Two senders.", "A padded line.", "Two From fields."]) {
      await expect(rowOn(adminPage, text)).toContainText("Held for review");
      await expect(rowOn(adminPage, text).getByRole("button", { name: /It's from/ })).toHaveCount(0);
    }
  });

  test("two From fields hold Julian's and a second photographer's mail too, and nothing is relayed", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const second = `e2e-second-${Date.now()}@example.com`;
    const added = await adminRequest.post("/api/admin/collaborators", {
      data: { action: "add", projectId: p.id, email: second, name: "Sam Second", sendInvite: false },
    });
    expect(added.status()).toBe(200);
    const twoFields = (from: string, text: string) =>
      [`From: ${from}`, "From: Mallory <m@evil.test>", `To: ${p.replyAddress}`, "Subject: Re: Opening note", "", text].join(
        "\r\n",
      );

    const owner = await receive(adminRequest, fakes, p, {
      from: `Julian <${ADMIN}>`,
      rawText: twoFields(`Julian <${ADMIN}>`, "Julian's, twice over."),
      text: "Julian's, twice over.",
      authentication: VERIFIED,
    });
    expect(await keyed(p, owner)).toMatchObject({
      direction: "out",
      kind: "relay",
      status: "unverified",
      single_sender: false,
      status_detail:
        "Sent from your address, but its From line names more than one address, so it's waiting for you to send it.",
    });
    expect(await keyed(p, owner, "relay-")).toBeNull();
    expect(sentTo(await fakes.calls("resend"), p.email)).toHaveLength(1);

    const photographer = await receive(adminRequest, fakes, p, {
      from: `Sam Second <${second}>`,
      rawText: twoFields(`Sam Second <${second}>`, "The photographer's, twice over."),
      text: "The photographer's, twice over.",
      authentication: VERIFIED,
    });
    const row = await keyed(p, photographer);
    expect(row).toMatchObject({ direction: "in", status: "unverified", single_sender: false });
    expect((await act(adminRequest, "confirm", p.id, String(row!.id))).status()).toBe(404);

    await openThread(adminPage, p);
    await expect(rowOn(adminPage, "The photographer's, twice over.").getByRole("button", { name: /It's from/ })).toHaveCount(0);
  });

  test("a client's From line naming two addresses is held though it passed DKIM, and its alert says why and only names its files", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const held = await receive(adminRequest, fakes, p, {
      from: `"A" <e@evil.test>, Avery Lane <${p.email}>`,
      envelopeFrom: p.email,
      text: "The timeline, from two addresses.",
      files: [PDF],
      authentication: VERIFIED,
    });
    expect(await keyed(p, held)).toMatchObject({ status: "unverified", single_sender: false });
    const calls = await fakes.calls("resend");
    const alert = alertsTo(calls).at(-1);
    expect(alert?.body?.from).toBe(`"Avery Lane (unverified) via the site" <${ALERTS}>`);
    expect(textOf(alert).split("\n")[0]).toBe(
      "[Unverified] Avery Lane's address sent this, but its From line names more than one address. Replying still goes to Avery at their saved address.",
    );
    // Nothing to confirm, so no "It's from Avery" to press.
    expect(textOf(alert)).toContain("Attached to the email: a.pdf. Resend keeps them for 30 days.");
    expect(textOf(alert)).not.toContain("It's from");
    expect(alert?.body?.attachments).toBeUndefined();
    expect(listingCalls(calls, held.id)).toHaveLength(0);
  });

  test("the raw copy: a 503 is retried; none, or a 404, counts as not one sender", async ({ adminRequest, fakes }) => {
    const p = await startThread(adminRequest, fakes);
    const busy = await seedInbound(fakes, p, {
      from: `Avery <${p.email}>`,
      text: "Behind a busy raw copy.",
      rawStatus: 503,
      authentication: VERIFIED,
    });
    await postWebhook(adminRequest, receivedEvent(busy), 500);
    expect(await keyed(p, busy)).toBeNull();
    // Resend's retry finds the raw copy back.
    await fakes.inbound({ ...busy, rawStatus: undefined });
    await postWebhook(adminRequest, receivedEvent(busy));
    expect(await keyed(p, busy)).toMatchObject({ status: "received", single_sender: true });
    expect(alertsTo(await fakes.calls("resend")).filter((c) => textOf(c).includes("Behind a busy raw copy."))).toHaveLength(
      1,
    );

    for (const m of [
      { text: "With no raw copy.", raw: null },
      { text: "With a raw copy that's gone.", rawStatus: 404 },
    ] satisfies Partial<Incoming>[]) {
      const email = await receive(adminRequest, fakes, p, { from: `Avery <${p.email}>`, authentication: VERIFIED, ...m });
      expect(await keyed(p, email)).toMatchObject({ status: "unverified", single_sender: false, from_addr: p.email });
    }
  });

  test("a site email re-sent to another project's thread is dropped, by its Message-ID or its marker", async ({
    adminRequest,
    fakes,
  }) => {
    const a = await startThread(adminRequest, fakes);
    const b = await startThread(adminRequest, fakes, { opening: null });
    const subject = "Thanks for your inquiry | Julian Perez Photography";
    const sentIds = [freshMessageId("conf"), freshMessageId("conf")];
    for (const messageId of sentIds) {
      await addMessage(a.id, {
        direction: "out",
        kind: "confirmation",
        status: "delivered",
        subject,
        fromAddr: `Julian Perez <${JULIAN}>`,
        toAddr: a.email,
        messageId,
      });
    }
    const resent: Incoming = {
      from: `Julian Perez <${JULIAN}>`,
      to: ["someone@example.test"],
      subject,
      text: "Thanks for reaching out.",
      authentication: VERIFIED,
    };
    // The marker removed, the thread address only in Bcc, or only in the envelope.
    await receive(adminRequest, fakes, b, { ...resent, bcc: [b.replyAddress], messageId: sentIds[0] });
    await receive(adminRequest, fakes, b, { ...resent, receivedFor: [b.replyAddress], messageId: sentIds[1] });
    // The marker kept beside a second one of another value, which Resend
    // passes on as JSON text, or only another value.
    await receive(adminRequest, fakes, b, {
      ...resent,
      bcc: [b.replyAddress],
      headers: { "X-JPP-Sent-By": '["site","x"]' },
      rawText: [
        `From: Julian Perez <${JULIAN}>`,
        "To: someone@example.test",
        "X-JPP-Sent-By: site",
        "X-JPP-Sent-By: x",
        `Subject: ${subject}`,
        "",
        "Thanks for reaching out.",
      ].join("\r\n"),
    });
    await receive(adminRequest, fakes, b, { ...resent, to: [b.replyAddress], headers: { "x-jpp-sent-by": "x" } });

    const rows = await readMessages(b.id, "direction, kind, status, status_detail");
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      expect(row).toMatchObject({
        direction: "in",
        kind: "reply",
        status: "dropped",
        status_detail: "Sent by the site itself, so it wasn't forwarded.",
      });
    }
    // Nothing counts as Julian writing on b, and nothing went anywhere.
    expect((await lastContact(b.id)).last_out_at ?? null).toBeNull();
    const calls = await fakes.calls("resend");
    expect(sentTo(calls, b.email)).toHaveLength(0);
    expect(sentTo(calls, OWNER)).toHaveLength(0);
  });
});

test.describe("Julian's replies on reply+", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  test("a verified reply is relayed under the thread's subject, with his message as its owner id, HTML-only mail included", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const reply = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      subject: "Re: Something else entirely",
      text: "See you then.\n\nOn Tue Avery wrote:\n> Thursday works.",
      // Header values Resend passes on as JSON text.
      headers: {
        "in-reply-to": '["<b@mail.example.com>"]',
        references: '["<a@mail.example.com>", "<b@mail.example.com>"]',
      },
      authentication: VERIFIED,
    });
    const [relay] = sentTo(await fakes.calls("resend"), p.email).slice(-1);
    expect(relay.body?.text).toBe("See you then.");
    expect(relay.body?.reply_to).toBe(p.replyAddress);
    expect(relay.body?.subject).toBe("Re: Opening note");
    for (const value of Object.values(headersOf(relay))) expect(value).not.toContain("[");
    expect(await keyed(p, reply, "relay-")).toMatchObject({
      direction: "out",
      kind: "relay",
      status: "sent",
      subject: "Re: Opening note",
      owner_message_id: reply.message_id,
      resend_id: responseId(relay),
    });
    expect(noticesTo(await fakes.calls("resend"))).toHaveLength(0);

    // Written in HTML only: relayed with the HTML's text.
    await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: null,
      html: '<div dir="ltr">See you Saturday.</div>',
      authentication: VERIFIED,
    });
    const [html] = sentTo(await fakes.calls("resend"), p.email).slice(-1);
    expect(html.body?.text).toBe("See you Saturday.");
  });

  test("a reply that reached the client already, or only Bcc'd the thread, is filed and not relayed", async ({
    adminRequest,
    adminPage,
    portalPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const replyAll = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.replyAddress],
      cc: [p.email],
      text: "A reply-all answer.",
      authentication: VERIFIED,
    });
    const straight = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.email],
      cc: [p.replyAddress],
      text: "Straight to the client.",
      authentication: VERIFIED,
    });
    const withVenue = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.email],
      cc: [VENUE, p.replyAddress],
      text: "To the client and the venue.",
      authentication: VERIFIED,
    });
    const bccd = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [VENUE],
      bcc: [p.replyAddress],
      text: "To the venue, the thread in Bcc.",
      authentication: VERIFIED,
    });
    const envelope = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [VENUE],
      receivedFor: [p.replyAddress],
      text: "To the venue, the thread in the envelope.",
      authentication: VERIFIED,
    });

    const calls = await fakes.calls("resend");
    expect(sentTo(calls, p.email)).toHaveLength(1);
    expect(noticesTo(calls)).toHaveLength(0);
    expect(await keyed(p, replyAll)).toMatchObject({
      direction: "out",
      kind: "imported",
      status: "sent",
      to_addr: p.replyAddress,
      cc_addr: p.email,
      message_id: replyAll.message_id,
      resend_id: null,
    });
    expect(await keyed(p, straight)).toMatchObject({ kind: "imported", status: "sent", to_addr: p.email });
    expect(await keyed(p, withVenue)).toMatchObject({ kind: "imported", status: "sent", cc_addr: `${VENUE}, ${p.replyAddress}` });
    for (const hidden of [bccd, envelope]) {
      expect(await keyed(p, hidden)).toMatchObject({ direction: "out", kind: "imported", status: "sent", to_addr: VENUE });
      expect(await keyed(p, hidden, "relay-")).toBeNull();
    }

    await openThread(adminPage, p);
    await expect(rowOn(adminPage, "To the venue, the thread in Bcc.")).toContainText("Not shown to the client");
    await expect(rowOn(adminPage, "A reply-all answer.")).not.toContainText("Not shown to the client");

    const portal = await portalPage(p.email);
    await portal.goto(`/portal/projects/${p.id}`);
    const messages = portal.getByRole("list", { name: "Messages" });
    for (const seen of ["A reply-all answer.", "Straight to the client.", "To the client and the venue."]) {
      await expect(messages.getByText(seen)).toBeVisible();
    }
    await expect(messages.getByText("To the venue, the thread in Bcc.")).toHaveCount(0);
    await expect(messages.getByText("To the venue, the thread in the envelope.")).toHaveCount(0);
  });

  test("a reply that also went to a venue is held for Release, which sends it to the client only", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    await receive(adminRequest, fakes, p, {
      from: `Avery Lane <${p.email}>`,
      text: "Can the venue send the timeline?",
      authentication: VERIFIED,
    });
    const held = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.replyAddress],
      cc: [`Riverside Venue <${VENUE}>`],
      text: "Copying the venue on this.",
      authentication: VERIFIED,
    });
    let calls = await fakes.calls("resend");
    expect(sentTo(calls, p.email)).toHaveLength(1);
    const row = await keyed(p, held);
    expect(row).toMatchObject({
      direction: "out",
      kind: "relay",
      status: "unverified",
      to_addr: p.email,
      cc_addr: `Riverside Venue <${VENUE}>`,
      message_id: held.message_id,
      status_detail: `It also went to ${VENUE}, so it wasn't sent to Avery. Release sends it to Avery only.`,
    });
    const notices = noticesTo(calls);
    expect(notices).toHaveLength(1);
    expect(notices[0].body?.subject).toBe("About your reply on Avery Lane");
    expect(textOf(notices[0])).toContain(
      `It wasn't sent to Avery, because it also went to ${VENUE}. Release it on the thread to send it to Avery, or write to Avery in Compose.`,
    );
    expect(notices[0].body?.reply_to).toBeUndefined();
    // Held, it doesn't count as Julian answering.
    const contact = await lastContact(p.id);
    expect(Date.parse(String(contact.last_in_at))).toBeGreaterThan(Date.parse(String(contact.last_out_at)));

    await openThread(adminPage, p);
    const heldRow = rowOn(adminPage, "Copying the venue on this.");
    await expect(heldRow).toContainText(`It also went to ${VENUE}`);
    const released = adminPage.waitForResponse((r) => r.url().endsWith("/api/admin/messages"), { timeout: 60_000 });
    await heldRow.getByRole("button", { name: "Release to Avery" }).click();
    expect((await released).status()).toBe(200);
    await expect(adminPage.getByRole("status").filter({ hasText: "Sent to Avery." })).toBeVisible();

    calls = await fakes.calls("resend");
    const relay = sentTo(calls, p.email).at(-1);
    expect(relay?.body).toMatchObject({ text: "Copying the venue on this.", subject: "Re: Opening note" });
    expect(relay?.body?.cc).toBeUndefined();
    expect(relay?.body?.bcc).toBeUndefined();
    expect(sentTo(calls, VENUE)).toHaveLength(0);
    expect(await readMessage(String(row!.id), "status, status_detail")).toMatchObject({
      status: "dropped",
      status_detail: "Sent after review.",
    });
  });

  test("a reply that also went to the client's husband is held, and Release relays it to the client", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const husband = `sam-lane-${Date.now()}@example.com`;
    const held = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.replyAddress],
      cc: [`Sam Lane <${husband}>`],
      text: "Adding Sam to this.",
      authentication: VERIFIED,
    });
    const row = await keyed(p, held);
    expect(row).toMatchObject({
      status: "unverified",
      kind: "relay",
      status_detail: `It also went to ${husband}, so it wasn't sent to Avery. Release sends it to Avery only.`,
    });
    expect(sentTo(await fakes.calls("resend"), p.email)).toHaveLength(1);

    const res = await act(adminRequest, "release", p.id, String(row!.id));
    expect(res.status()).toBe(200);
    const calls = await fakes.calls("resend");
    expect(sentTo(calls, p.email).at(-1)?.body?.text).toBe("Adding Sam to this.");
    expect(sentTo(calls, husband)).toHaveLength(0);
    expect(await readMessageByKey(`release-${row!.id}`)).toMatchObject({
      direction: "out",
      kind: "relay",
      status: "sent",
      owner_message_id: held.message_id,
    });
  });

  test("quote headers in Spanish, Portuguese, French and Outlook's De: are cut before the relay, signature and all", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const via = `Avery Lane via the site <${ALERTS}>`;
    const signature = ["", "-- ", "Julian Perez", "Julian Perez Photography"];
    const cases: [string, string[]][] = [
      // Spanish Gmail, on one line, nothing below the quote.
      [
        "Claro, a las cuatro.",
        [`El lun, 7 dic 2026 a las 10:00, Avery Lane (<${p.email}>) escribió:`, "> ¿Podemos empezar a las cuatro?"],
      ],
      // Spanish Gmail wrapped over two lines, a signature below.
      [
        "Perfecto.",
        ["El lun, 7 dic 2026 a las 10:00, Avery Lane <", `${p.email}> escribió:`, "> ¿Y el parque?", ...signature],
      ],
      // The iPhone's Spanish header, naming the alert, a signature below.
      [
        "Nos vemos el sábado.",
        [
          `El 7 dic 2026, a las 10:00, ${via} escribió:`,
          "",
          "> Avery Lane replied on Avery Lane:",
          `> Open the thread: http://localhost:3100/admin/projects/${p.id}?tab=messages`,
          ...signature,
        ],
      ],
      // Portuguese Gmail.
      ["Combinado.", [`Em seg., 7 de dez. de 2026 às 10:00, Avery Lane <${p.email}> escreveu:`, "> Obrigada!"]],
      // Outlook's Spanish block, the alert below it unquoted.
      [
        "De acuerdo.",
        [
          `De: ${via}`,
          "Enviado: lunes, 7 de diciembre de 2026 10:00",
          `Para: Julian Perez <${JULIAN}>`,
          "Asunto: Re: Opening note",
          "",
          "[Unverified] Avery Lane's address sent this, but Resend couldn't verify it.",
          ...signature,
        ],
      ],
      // Desktop Outlook's Spanish block, "Enviado el:" below the "De:".
      [
        "Me parece bien.",
        [
          `De: ${via}`,
          "Enviado el: lunes, 7 de diciembre de 2026 10:00",
          `Para: Julian Perez <${JULIAN}>`,
          "Asunto: Re: Opening note",
          "",
          "Avery Lane replied on Avery Lane:",
          `Open the thread: http://localhost:3100/admin/projects/${p.id}?tab=messages`,
          ...signature,
        ],
      ],
      // French Gmail, the header naming the alert wrapped at the space before "<".
      [
        "Parfait, merci.",
        [
          "Le lun. 7 déc. 2026 à 10:00, Avery Lane via the site",
          `<${ALERTS}> a écrit :`,
          "",
          "> Avery Lane replied on Avery Lane:",
          `> Open the thread: http://localhost:3100/admin/projects/${p.id}?tab=messages`,
          ...signature,
        ],
      ],
    ];
    for (const [answer, quote] of cases) {
      await receive(adminRequest, fakes, p, {
        from: ADMIN,
        text: [answer, "", ...quote].join("\n"),
        authentication: VERIFIED,
      });
      const [relay] = sentTo(await fakes.calls("resend"), p.email).slice(-1);
      expect(relay.body?.text).toBe(answer);
    }
    expect(noticesTo(await fakes.calls("resend"))).toHaveLength(0);
  });

  test("an HTML-only reply quoting the alert in Gmail's HTML is relayed with only his new text", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const link = `http://localhost:3100/admin/projects/${p.id}?tab=messages`;
    const html = [
      '<div dir="ltr">Saturday at 2 works.<br></div><br>',
      '<div class="gmail_quote"><div dir="ltr" class="gmail_attr">',
      `On Mon, Dec 7, 2026 at 10:00 AM Avery Lane via the site &lt;<a href="mailto:${ALERTS}">${ALERTS}</a>&gt; wrote:<br></div>`,
      '<blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">',
      "<div>Avery Lane replied on Avery Lane:</div>",
      "<div>Can we do Saturday?</div>",
      `<div>Open the thread: <a href="${link}">${link}</a></div>`,
      "<div>Reply to this email and it goes to Avery from the studio address, on the thread.</div>",
      "</blockquote></div>",
    ].join("");
    const reply = await receive(adminRequest, fakes, p, { from: ADMIN, text: null, html, authentication: VERIFIED });
    const calls = await fakes.calls("resend");
    expect(sentTo(calls, p.email).at(-1)?.body?.text).toBe("Saturday at 2 works.");
    expect(await keyed(p, reply, "relay-")).toMatchObject({ status: "sent", body_text: "Saturday at 2 works." });
    // Not held or failed, and nothing to tell him.
    expect(await keyed(p, reply)).toBeNull();
    expect(noticesTo(calls)).toHaveLength(0);
  });

  test("alert text that survives the cut fails the reply, with a notice and no Release", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const pasted = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: `Here's the page: http://localhost:3100/admin/projects/${p.id}?tab=messages`,
      authentication: VERIFIED,
    });
    // A quote format the cut doesn't know, with the alert below it unquoted.
    const unknown = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: [
        "D'accord.",
        "",
        "________________________________",
        "De : Avery Lane (unverified) via the site",
        "Envoyé : lundi 7 décembre 2026 10:00",
        "Objet : Re: Opening note",
        "",
        "[Unverified] Avery Lane's address sent this, but Resend couldn't verify it. Replying still goes to Avery at their saved address.",
      ].join("\n"),
      authentication: VERIFIED,
    });
    const calls = await fakes.calls("resend");
    expect(sentTo(calls, p.email)).toHaveLength(1);
    for (const email of [pasted, unknown]) {
      expect(await keyed(p, email)).toMatchObject({
        direction: "out",
        kind: "relay",
        status: "failed",
        status_detail: "Not sent: it still had the alert's text. Write the reply in Compose.",
      });
    }
    const notices = noticesTo(calls);
    expect(notices).toHaveLength(2);
    for (const n of notices) {
      expect(textOf(n)).toContain("It wasn't sent: it still had the alert's text. Write the reply in Compose.");
    }
    await openThread(adminPage, p);
    await expect(rowOn(adminPage, "Here's the page")).toContainText("Not sent");
    await expect(rowOn(adminPage, "Here's the page").getByRole("button", { name: ANY_RELEASE })).toHaveCount(0);
    await expect(rowOn(adminPage, "D'accord.").getByRole("button", { name: ANY_RELEASE })).toHaveCount(0);
  });

  test("the owner's unverified reply is held until released, and Release pressed twice sends once", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const held = await receive(adminRequest, fakes, p, { from: ADMIN, text: "Unverified hello.", authentication: FAILED });
    let calls = await fakes.calls("resend");
    expect(sentTo(calls, p.email)).toHaveLength(1);
    const row = await keyed(p, held);
    expect(row).toMatchObject({
      direction: "out",
      kind: "relay",
      status: "unverified",
      message_id: held.message_id,
      status_detail:
        "Sent from your address, but Resend couldn't verify it (DKIM fail, DMARC fail), so it's waiting for you to send it.",
    });
    const notices = noticesTo(calls);
    expect(notices).toHaveLength(1);
    expect(textOf(notices[0])).toContain(
      "It's waiting for you: Resend couldn't verify it came from you (DKIM fail, DMARC fail).",
    );
    expect(textOf(notices[0])).toContain(`/admin/projects/${p.id}?tab=messages`);

    await openThread(adminPage, p);
    const released = adminPage.waitForResponse((r) => r.url().endsWith("/api/admin/messages"), { timeout: 60_000 });
    await adminPage.getByRole("button", { name: "Release to E2E" }).click();
    const first = await released;
    expect(first.status()).toBe(200);
    const went = (await first.json()) as { message: { id: string }; repeated: boolean };
    expect(went.repeated).toBe(false);
    await expect(adminPage.getByRole("status").filter({ hasText: "Sent to E2E." })).toBeVisible();
    calls = await fakes.calls("resend");
    expect(sentTo(calls, p.email).at(-1)?.body?.text).toBe("Unverified hello.");
    await expect(adminPage.getByText("Sent after review.")).toBeVisible();

    // Pressed again (a second tab, a double click): the same row, nothing sent.
    const again = await act(adminRequest, "release", p.id, String(row!.id));
    expect(again.status()).toBe(200);
    expect(await again.json()).toMatchObject({ ok: true, repeated: true, message: { id: went.message.id } });
    expect(sentTo(await fakes.calls("resend"), p.email)).toHaveLength(2);

    // The thread records it: the held copy is marked, and there's nothing left to release.
    await adminPage.reload();
    await expect(adminPage.getByText("Sent after review.")).toBeVisible();
    await expect(adminPage.getByRole("button", { name: ANY_RELEASE })).toHaveCount(0);
  });

  test("Release pressed again after a send whose held copy wasn't marked answers as sent and marks it", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const held = await receive(adminRequest, fakes, p, { from: ADMIN, text: "Marked on the second press.", authentication: FAILED });
    const row = await keyed(p, held);
    const detail = String(row!.status_detail);
    const first = await act(adminRequest, "release", p.id, String(row!.id));
    expect(first.status()).toBe(200);
    const went = (await first.json()) as { message: { id: string } };
    // The send went and its row holds release-<id>, but the held copy was
    // never marked: it still reads as held.
    await patchMessage(String(row!.id), { status: "unverified", status_detail: detail });
    const sends = sentTo(await fakes.calls("resend"), p.email).length;

    const again = await act(adminRequest, "release", p.id, String(row!.id));
    expect(again.status()).toBe(200);
    expect(await again.json()).toMatchObject({ ok: true, repeated: true, message: { id: went.message.id } });
    expect(sentTo(await fakes.calls("resend"), p.email)).toHaveLength(sends);
    expect(await readMessage(String(row!.id), "status, status_detail")).toMatchObject({
      status: "dropped",
      status_detail: "Sent after review.",
    });
  });

  test("an unverified reply that reached the client directly is filed for him only, with no Release", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const filed = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.email],
      cc: [p.replyAddress],
      text: "Straight to you, unverified.",
      authentication: FAILED,
    });
    const row = await keyed(p, filed);
    expect(row).toMatchObject({
      direction: "out",
      kind: "imported",
      status: "unverified",
      status_detail:
        "Sent from your address, but Resend couldn't verify it (DKIM fail, DMARC fail), so it was filed for you only.",
    });
    expect((await act(adminRequest, "release", p.id, String(row!.id))).status()).toBe(404);
    const calls = await fakes.calls("resend");
    expect(sentTo(calls, p.email)).toHaveLength(1);
    const notices = noticesTo(calls);
    expect(notices).toHaveLength(1);
    expect(textOf(notices[0])).toContain(
      "Resend couldn't verify it came from you (DKIM fail, DMARC fail), so it was filed for you only.",
    );
    await openThread(adminPage, p);
    await expect(rowOn(adminPage, "Straight to you, unverified.")).toContainText("Held for review");
    await expect(
      rowOn(adminPage, "Straight to you, unverified.").getByRole("button", { name: ANY_RELEASE }),
    ).toHaveCount(0);
  });

  test("a reply sent straight to the client that still quotes the alert is filed, with a notice", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const filed = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.email],
      cc: [p.replyAddress],
      text: [
        "Saturday works.",
        "",
        `On Mon, Dec 7, 2026 at 10:00 AM Avery Lane via the site <${ALERTS}> wrote:`,
        "> Avery Lane replied on Avery Lane:",
        ">",
        "> Can we do Saturday?",
        ">",
        `> Open the thread: http://localhost:3100/admin/projects/${p.id}?tab=messages`,
      ].join("\n"),
      authentication: VERIFIED,
    });
    expect(await keyed(p, filed)).toMatchObject({
      direction: "out",
      kind: "imported",
      status: "sent",
      body_text: "Saturday works.",
    });
    const calls = await fakes.calls("resend");
    expect(sentTo(calls, p.email)).toHaveLength(1);
    const notices = noticesTo(calls);
    expect(notices).toHaveLength(1);
    expect(textOf(notices[0])).toContain(`It went straight to ${p.email} with the site's alert text in it.`);
  });

  test("one message to reply+ and log+, or two Resend copies of it, is filed and relayed once", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const messageId = freshMessageId();
    const both: Incoming = {
      from: ADMIN,
      to: [p.replyAddress, p.logAddress],
      text: "One message, two addresses.",
      messageId,
      authentication: VERIFIED,
    };
    await receive(adminRequest, fakes, p, both);
    // Resend's second copy of the same message: its own id, the same Message-ID.
    await receive(adminRequest, fakes, p, both);
    const relays = sentTo(await fakes.calls("resend"), p.email).filter((c) => c.body?.text === "One message, two addresses.");
    expect(relays).toHaveLength(1);
    const rows = (await readMessages(p.id, "kind, body_text")).filter((r) => r.body_text === "One message, two addresses.");
    expect(rows).toEqual([{ kind: "relay", body_text: "One message, two addresses." }]);
  });

  test("a relayed reply seen again (a retry, a replay a day later, Resend's second copy) does nothing", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const reply: Incoming = {
      from: ADMIN,
      text: "With the plan attached.",
      files: [{ filename: "plan.pdf", text: "%PDF-1.4 plan", contentType: "application/pdf" }],
      authentication: VERIFIED,
    };
    const email = await receive(adminRequest, fakes, p, reply);
    let calls = await fakes.calls("resend");
    const [relay] = sentTo(calls, p.email).slice(-1);
    expect(relay.body?.text).toBe("With the plan attached.");
    const sends = calls.filter((c) => c.method === "POST" && c.path === "/emails").length;
    const listings = listingCalls(calls).length;
    const rows = (await readMessages(p.id, "id")).length;

    const nothingMore = async (event: unknown) => {
      await postWebhook(adminRequest, event);
      calls = await fakes.calls("resend");
      expect(calls.filter((c) => c.method === "POST" && c.path === "/emails")).toHaveLength(sends);
      expect(listingCalls(calls)).toHaveLength(listings);
      expect((await readMessages(p.id, "id")).length).toBe(rows);
    };
    await nothingMore(receivedEvent(email));
    // Once the relay's Message-ID is in.
    await noteSent(adminRequest, String(responseId(relay)), freshMessageId("relay"));
    expect((await keyed(p, email, "relay-"))?.message_id).toBeTruthy();
    await nothingMore(receivedEvent(email));
    await nothingMore(receivedEvent(email, { createdAt: new Date(Date.now() + 25 * 3_600_000).toISOString() }));
    const copy = await seedInbound(fakes, p, { ...reply, messageId: email.message_id });
    await nothingMore(receivedEvent(copy));
    expect(noticesTo(calls)).toHaveLength(0);
  });

  test("a relay whose key Resend already took with another body is recorded as sent", async ({ adminRequest, fakes }) => {
    const p = await startThread(adminRequest, fakes);
    const messageId = freshMessageId();
    const key = receivedKey(p.id, messageId, "relay-");
    await takeKey(key);
    const email = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: "Sent before, under another body.",
      messageId,
      authentication: VERIFIED,
    });
    const calls = await fakes.calls("resend");
    expect(sendsUnder(calls, key).map((c) => c.status)).toEqual([200, 409]);
    expect(await keyed(p, email, "relay-")).toMatchObject({
      direction: "out",
      kind: "relay",
      status: "sent",
      resend_id: null,
      body_text: "Sent before, under another body.",
    });
    // Not held, not failed, and nothing to tell Julian.
    expect(await keyed(p, email)).toBeNull();
    expect((await readMessages(p.id, "status")).filter((r) => r.status === "failed")).toHaveLength(0);
    expect(noticesTo(calls)).toHaveLength(0);
  });
});

test.describe("the client's, a second photographer's and a stranger's mail", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  test("a verified client's reply joins Julian's conversation, and its alert's Message-ID is kept once", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const juliansFirst = freshMessageId("julian");
    await noteSent(adminRequest, p.resendId, juliansFirst);
    const more = await adminRequest.post("/api/admin/send-email", { data: { projectId: p.id, body: "One more thing." } });
    expect(more.status()).toBe(200);
    const juliansSecond = freshMessageId("julian");
    await noteSent(adminRequest, (await more.json()).id, juliansSecond);

    const reply = await receive(adminRequest, fakes, p, {
      from: `Avery Lane <${p.email}>`,
      text: "Thursday works.",
      headers: {
        "in-reply-to": `["${juliansSecond}"]`,
        references: `["${juliansFirst}", "${juliansSecond}"]`,
      },
      authentication: VERIFIED,
    });
    const row = await keyed(p, reply);
    expect(row).toMatchObject({
      direction: "in",
      kind: "reply",
      status: "received",
      single_sender: true,
      in_reply_to: juliansSecond,
    });

    const alert = await lastAlert(fakes);
    expect(alert?.body).toMatchObject({
      subject: "Re: Opening note",
      from: `"Avery Lane via the site" <${ALERTS}>`,
      reply_to: p.replyAddress,
    });
    const headers = headersOf(alert);
    expect(headers["In-Reply-To"]).toBe(juliansSecond);
    expect(headers.References).toBe(`${juliansFirst} ${reply.message_id} ${juliansSecond}`);
    for (const value of Object.values(headers)) expect(value).not.toContain("[");
    expect(textOf(alert).split("\n")[0]).toBe("Avery Lane replied on Avery Lane:");
    expect(textOf(alert)).toContain("Thursday works.");
    expect(textOf(alert).trimEnd().split("\n").at(-1)).toBe(
      "Reply to this email and it goes to Avery from the studio address, on the thread.",
    );
    expect(row?.owner_resend_id).toBe(responseId(alert));

    // The alert's Message-ID arrives on its first event and is kept.
    const alertId = freshMessageId("alert");
    await noteSent(adminRequest, String(responseId(alert)), alertId);
    expect((await readMessage(String(row!.id), "owner_message_id"))?.owner_message_id).toBe(alertId);
    await postWebhook(
      adminRequest,
      deliveryEvent("email.delivered", String(responseId(alert)), { message_id: freshMessageId("alert") }),
    );
    expect((await readMessage(String(row!.id), "owner_message_id"))?.owner_message_id).toBe(alertId);
  });

  test("a client's gray reply is held and its alert marked; confirming it shows it to the client", async ({
    adminRequest,
    adminPage,
    portalPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const held = await receive(adminRequest, fakes, p, {
      from: `Avery Lane <${p.email}>`,
      text: "Is it still on?",
      authentication: GRAY,
    });
    const row = await keyed(p, held);
    expect(row).toMatchObject({
      direction: "in",
      status: "unverified",
      single_sender: true,
      status_detail:
        "From Avery's address, but Resend couldn't verify it (DKIM gray, DMARC gray), so it's only shown to you. If it's theirs, confirm it.",
    });
    const alert = await lastAlert(fakes);
    expect(alert?.body).toMatchObject({
      subject: "Re: Opening note",
      from: `"Avery Lane (unverified) via the site" <${ALERTS}>`,
      reply_to: p.replyAddress,
    });
    expect(textOf(alert).split("\n")[0]).toBe(
      "[Unverified] Avery Lane's address sent this, but Resend couldn't verify it. Replying still goes to Avery at their saved address.",
    );
    expect(textOf(alert)).toContain("Is it still on?");
    expect(row?.owner_resend_id).toBe(responseId(alert));
    const before = await lastContact(p.id);
    expect(before.last_held_at).toBeTruthy();
    expect(before.last_in_at ?? null).toBeNull();

    await openThread(adminPage, p);
    const confirmed = adminPage.waitForResponse((r) => r.url().endsWith("/api/admin/messages"), { timeout: 60_000 });
    await rowOn(adminPage, "Is it still on?").getByRole("button", { name: "It's from Avery" }).click();
    expect((await confirmed).status()).toBe(200);
    await expect(adminPage.getByRole("status").filter({ hasText: "Confirmed." })).toBeVisible();
    expect(await readMessage(String(row!.id), "status, status_detail")).toMatchObject({
      status: "received",
      status_detail: "Confirmed by you.",
    });
    expect((await lastContact(p.id)).last_in_at).toBeTruthy();
    expect(sentTo(await fakes.calls("resend"), p.email)).toHaveLength(1);
    const again = await act(adminRequest, "confirm", p.id, String(row!.id));
    expect(again.status()).toBe(404);

    const portal = await portalPage(p.email);
    await portal.goto(`/portal/projects/${p.id}`);
    await expect(portal.getByRole("list", { name: "Messages" }).getByText("Is it still on?")).toBeVisible();
  });

  test("a held client's file is named, and once confirmed it follows to Julian; past 30 days it can't", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const held = await receive(adminRequest, fakes, p, {
      from: `Avery Lane <${p.email}>`,
      text: "The timeline is attached.",
      files: [PDF],
      authentication: GRAY,
    });
    let calls = await fakes.calls("resend");
    const alert = alertsTo(calls).at(-1);
    expect(alert?.body?.attachments).toBeUndefined();
    expect(textOf(alert)).toContain(
      `Attached to the email: a.pdf. Press "It's from Avery" on the thread and they'll be sent to you. Resend keeps them for 30 days.`,
    );
    expect(listingCalls(calls, held.id)).toHaveLength(0);
    const row = await keyed(p, held);
    expect(row?.attachments).toEqual([expect.objectContaining({ filename: "a.pdf" })]);

    await openThread(adminPage, p);
    await rowOn(adminPage, "The timeline is attached.").getByRole("button", { name: "It's from Avery" }).click();
    await expect(adminPage.getByRole("status").filter({ hasText: /^Confirmed\.$/ })).toBeVisible();
    calls = await fakes.calls("resend");
    const followUp = sendsUnder(calls, `alert-files-${row!.id}`);
    expect(followUp).toHaveLength(1);
    expect(sentTo(followUp, OWNER)).toHaveLength(1);
    expect(followUp[0].body?.subject).toBe("Re: Opening note");
    expect(attachmentsOf(followUp[0])).toEqual([
      expect.objectContaining({ filename: "a.pdf", content: b64(PDF.text), content_type: "application/pdf" }),
    ]);
    expect(sentTo(calls, p.email)).toHaveLength(1);

    // Past the 30 days Resend keeps files: confirmed, and the answer names what didn't go.
    const old = await receive(adminRequest, fakes, p, {
      from: `Avery Lane <${p.email}>`,
      text: "An older file.",
      files: [{ ...PDF, filename: "b.pdf" }],
      authentication: GRAY,
    });
    const oldRow = await keyed(p, old);
    await patchMessage(String(oldRow!.id), { sent_at: daysAgo(31) });
    const res = await act(adminRequest, "confirm", p.id, String(oldRow!.id));
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, notSent: ["b.pdf"], message: { status: "received" } });
    expect(sendsUnder(await fakes.calls("resend"), `alert-files-${oldRow!.id}`)).toHaveLength(0);
  });

  test("confirm is refused on a stranger's row, a two-sender From, an out row and another project's message", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const other = await startThread(adminRequest, fakes);
    const stranger = await receive(adminRequest, fakes, p, {
      from: "Stranger <stranger@example.test>",
      text: "Who is this?",
      authentication: GRAY,
    });
    const twoSenders = await receive(adminRequest, fakes, p, {
      from: `"A" <e@evil.test>, Avery <${p.email}>`,
      envelopeFrom: p.email,
      text: "Two senders here.",
      authentication: GRAY,
    });
    const elsewhere = await receive(adminRequest, fakes, other, {
      from: other.email,
      text: "Held on the other project.",
      authentication: GRAY,
    });
    const opening = (await readMessages(p.id, "id, direction")).find((r) => r.direction === "out");
    const ids = [
      (await keyed(p, stranger))!.id,
      (await keyed(p, twoSenders))!.id,
      opening!.id,
      (await keyed(other, elsewhere))!.id,
    ];
    for (const id of ids) {
      const res = await act(adminRequest, "confirm", p.id, String(id));
      expect(res.status()).toBe(404);
    }
    // On its own project, the other one confirms.
    expect((await act(adminRequest, "confirm", other.id, String(ids[3]))).status()).toBe(200);

    await openThread(adminPage, p);
    await expect(rowOn(adminPage, "Two senders here.")).toBeVisible();
    for (const text of ["Who is this?", "Two senders here."]) {
      await expect(rowOn(adminPage, text).getByRole("button", { name: /It's from/ })).toHaveCount(0);
    }
  });

  test("a second photographer's mail gets its own conversation, verified or held, and stays the owner's", async ({
    adminRequest,
    adminPage,
    portalPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const juliansId = freshMessageId("julian");
    await noteSent(adminRequest, p.resendId, juliansId);
    const second = `e2e-second-${Date.now()}@example.com`;
    const added = await adminRequest.post("/api/admin/collaborators", {
      data: { action: "add", projectId: p.id, email: second, name: "Sam Second", sendInvite: false },
    });
    expect(added.status()).toBe(200);

    const verified = await receive(adminRequest, fakes, p, {
      from: `Sam Second <${second}>`,
      text: "Shot list looks good.",
      authentication: VERIFIED,
    });
    const first = await lastAlert(fakes);
    expect(first?.body).toMatchObject({
      subject: "Sam Second (second photographer) on Avery Lane: Opening note",
      from: `"Sam Second via the site" <${ALERTS}>`,
      reply_to: second,
    });
    expect(headersOf(first)).toMatchObject({ "In-Reply-To": verified.message_id, References: verified.message_id });
    expect(textOf(first).split("\n")[0]).toBe(
      "Sam Second (second photographer) wrote on Avery Lane. Replying goes to them, not the client.",
    );
    expect(textOf(first).trimEnd().split("\n").at(-1)).toBe("Reply to this email and it goes to Sam Second only.");
    const firstRow = await keyed(p, verified);
    expect(firstRow).toMatchObject({ status: "received", owner_resend_id: responseId(first) });
    const photographersAlert = freshMessageId("alert");
    await postWebhook(
      adminRequest,
      deliveryEvent("email.delivered", String(responseId(first)), { message_id: photographersAlert }),
    );

    const held = await receive(adminRequest, fakes, p, {
      from: `Sam Second <${second}>`,
      subject: "Venue map",
      text: "Can I get the venue map?",
      authentication: GRAY,
    });
    const next = await lastAlert(fakes);
    expect(next?.body).toMatchObject({
      subject: "Sam Second (second photographer) on Avery Lane: Venue map",
      from: `"Sam Second (unverified) via the site" <${ALERTS}>`,
      reply_to: second,
    });
    expect(headersOf(next)).toMatchObject({
      "In-Reply-To": photographersAlert,
      References: `${photographersAlert} ${held.message_id}`,
    });
    for (const call of [first, next]) expect(JSON.stringify(headersOf(call))).not.toContain(juliansId);

    // The client's next alert never threads under the photographer's.
    await receive(adminRequest, fakes, p, { from: `Avery Lane <${p.email}>`, text: "Thanks, both.", authentication: VERIFIED });
    const clients = await lastAlert(fakes);
    expect(headersOf(clients)["In-Reply-To"]).toBe(juliansId);
    expect(JSON.stringify(headersOf(clients))).not.toContain(photographersAlert);

    await openThread(adminPage, p);
    const shotList = rowOn(adminPage, "Shot list looks good.");
    await expect(shotList).toContainText("Sam Second");
    await expect(shotList).toContainText("Not shown to the client");
    await rowOn(adminPage, "Can I get the venue map?").getByRole("button", { name: "It's from Sam Second" }).click();
    await expect(adminPage.getByRole("status").filter({ hasText: "Confirmed." })).toBeVisible();
    expect((await keyed(p, held))?.status).toBe("received");

    const portal = await portalPage(p.email);
    await portal.goto(`/portal/projects/${p.id}`);
    const messages = portal.getByRole("list", { name: "Messages" });
    await expect(messages.getByText("Opening note", { exact: true })).toBeVisible();
    await expect(messages.getByText("Shot list looks good.")).toHaveCount(0);
    await expect(messages.getByText("Can I get the venue map?")).toHaveCount(0);
  });

  test("with no client name on the project, the client is named by their address", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    await patchProject(p.id, { client_name: null });
    const local = p.email.split("@")[0];
    const held = await receive(adminRequest, fakes, p, { from: p.email, text: "No name on file.", authentication: GRAY });
    expect(await keyed(p, held)).toMatchObject({
      status_detail: `From ${local}'s address, but Resend couldn't verify it (DKIM gray, DMARC gray), so it's only shown to you. If it's theirs, confirm it.`,
    });
    const alert = await lastAlert(fakes);
    expect(alert?.body?.from).toBe(`"${local} (unverified) via the site" <${ALERTS}>`);
    expect(textOf(alert).split("\n")[0]).toBe(
      `[Unverified] ${local}'s address sent this, but Resend couldn't verify it. Replying still goes to ${local} at their saved address.`,
    );

    const forVenue = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.replyAddress],
      cc: [VENUE],
      text: "Looping in the venue.",
      authentication: VERIFIED,
    });
    expect(await keyed(p, forVenue)).toMatchObject({
      status: "unverified",
      status_detail: `It also went to ${VENUE}, so it wasn't sent to ${local}. Release sends it to ${local} only.`,
    });
    const notice = noticesTo(await fakes.calls("resend")).at(-1);
    expect(notice?.body?.subject).toBe("About your reply on your project");
    expect(textOf(notice)).toContain(`It wasn't sent to ${local}, because it also went to ${VENUE}.`);

    await openThread(adminPage, p);
    await expect(rowOn(adminPage, "No name on file.").getByRole("button", { name: `It's from ${local}` })).toBeVisible();
    // Compose still leaves the name for him to fill in. A template picked
    // before the page is interactive is lost, so it's picked again until the
    // fill shows.
    await expect(async () => {
      await adminPage.getByRole("combobox", { name: "Email template" }).selectOption({ label: "Inquiry reply" });
      await expect(adminPage.getByRole("textbox", { name: "Email body" })).toHaveValue(/^Hi \[firstName\],/, {
        timeout: 1_000,
      });
    }).toPass({ timeout: 60_000 });
  });

  test("a New subject email starts a conversation the client's answer and Julian's relay follow", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const gallery = await adminRequest.post("/api/admin/send-email", {
      data: { projectId: p.id, subject: "Your gallery is ready", newSubject: true, body: "Your gallery is up." },
    });
    expect(gallery.status()).toBe(200);
    const galleryId = freshMessageId("julian");
    await noteSent(adminRequest, (await gallery.json()).id, galleryId);

    await receive(adminRequest, fakes, p, {
      from: p.email,
      subject: "Re: Your gallery is ready",
      text: "We love them!",
      authentication: VERIFIED,
    });
    const alert = await lastAlert(fakes);
    expect(alert?.body?.subject).toBe("Re: Your gallery is ready");
    expect(headersOf(alert).References).toContain(galleryId);

    await receive(adminRequest, fakes, p, {
      from: ADMIN,
      subject: "Re: Your gallery is ready",
      text: "So glad.",
      authentication: VERIFIED,
    });
    const relay = sentTo(await fakes.calls("resend"), p.email).at(-1);
    expect(relay?.body).toMatchObject({ text: "So glad.", subject: "Re: Your gallery is ready" });
  });

  test("with no thread subject yet, an answer to the confirmation keeps its subject, and Compose still asks for one", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { opening: null });
    const subject = "Thanks for your inquiry | Julian Perez Photography";
    await addMessage(p.id, {
      direction: "out",
      kind: "confirmation",
      status: "delivered",
      subject,
      fromAddr: `Julian Perez <${JULIAN}>`,
      toAddr: p.email,
      messageId: freshMessageId("conf"),
      sentAt: new Date(Date.now() - 60_000).toISOString(),
    });
    await receive(adminRequest, fakes, p, {
      from: p.email,
      subject: `Re: ${subject}`,
      text: "A few more details.",
      authentication: VERIFIED,
    });
    expect((await lastAlert(fakes))?.body?.subject).toBe(`Re: ${subject}`);

    await receive(adminRequest, fakes, p, { from: ADMIN, subject: `Re: ${subject}`, text: "Thanks, noted.", authentication: VERIFIED });
    const relay = sentTo(await fakes.calls("resend"), p.email).at(-1);
    expect(relay?.body).toMatchObject({ text: "Thanks, noted.", subject: `Re: ${subject}` });

    const compose = await adminRequest.post("/api/admin/send-email", { data: { projectId: p.id, body: "Next steps." } });
    expect(compose.status()).toBe(422);
    expect((await compose.json()).error).toBe("Write a subject first.");
  });

  test("a portal post with no thread subject, Julian's answer from Gmail and the next post share one conversation", async ({
    adminRequest,
    portalRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { opening: null });
    const client = await portalRequest(p.email);
    expect((await postOnPortal(client, p.id, "Where do we park?")).status()).toBe(200);
    const first = await lastAlert(fakes);
    expect(first?.body).toMatchObject({ subject: "Re: E2E Thread", reply_to: p.replyAddress });
    const firstAlertId = freshMessageId("alert");
    await postWebhook(
      adminRequest,
      deliveryEvent("email.delivered", String(responseId(first)), { message_id: firstAlertId }),
    );

    const answer = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      subject: "Re: E2E Thread",
      text: "Behind the barn.",
      headers: { "in-reply-to": firstAlertId },
      authentication: VERIFIED,
    });
    const relay = sentTo(await fakes.calls("resend"), p.email).at(-1);
    expect(relay?.body).toMatchObject({ text: "Behind the barn.", subject: "Re: E2E Thread" });

    expect((await postOnPortal(client, p.id, "And the ceremony?")).status()).toBe(200);
    const next = await lastAlert(fakes);
    expect(next?.body?.subject).toBe("Re: E2E Thread");
    expect(textOf(next)).toContain("And the ceremony?");
    expect(headersOf(next)["In-Reply-To"]).toBe(firstAlertId);
    expect(headersOf(next).References).toContain(firstAlertId);
    expect(headersOf(next).References).toContain(String(answer.message_id));
  });
});

test.describe("alerts that don't go the first time", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  for (const [failures, tries] of [
    [3, 1],
    [6, 2],
  ] as const) {
    test(`an alert that fails ${tries === 1 ? "on the first delivery" : "on the first delivery and the first retry"} goes once on the next, and its id is saved`, async ({
      adminRequest,
      fakes,
    }) => {
      const p = await startThread(adminRequest, fakes);
      await fakes.script({ emailFailures: failures });
      const email = await seedInbound(fakes, p, { from: p.email, text: "Behind a busy Resend.", authentication: VERIFIED });
      for (let i = 0; i < tries; i++) await postWebhook(adminRequest, receivedEvent(email), 500);
      const row = await keyed(p, email);
      expect(row).toMatchObject({ status: "received", owner_resend_id: null });
      await postWebhook(adminRequest, receivedEvent(email));
      const went = sendsUnder(await fakes.calls("resend"), `alert-${row!.id}`).filter((c) => c.status === 200);
      expect(went).toHaveLength(1);
      expect((await readMessage(String(row!.id), "owner_resend_id"))?.owner_resend_id).toBe(responseId(went[0]));
    });
  }

  test("an alert that went but whose id wasn't saved goes again under the same key, and Resend keeps it to one", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const email = await receive(adminRequest, fakes, p, { from: p.email, text: "Saved once.", authentication: VERIFIED });
    const row = await keyed(p, email);
    const key = `alert-${row!.id}`;
    const [first] = sendsUnder(await fakes.calls("resend"), key);
    expect(row?.owner_resend_id).toBe(responseId(first));

    await clearOwnerResendId(String(row!.id));
    await postWebhook(adminRequest, receivedEvent(email));
    const both = sendsUnder(await fakes.calls("resend"), key);
    expect(both).toHaveLength(2);
    expect(both.map((c) => c.status)).toEqual([200, 200]);
    expect(responseId(both[1])).toBe(responseId(first));
    expect((await readMessage(String(row!.id), "owner_resend_id"))?.owner_resend_id).toBe(responseId(first));
  });

  test("an alert retried with a changed body that Resend answers 409 isn't sent again", async ({ adminRequest, fakes }) => {
    const p = await startThread(adminRequest, fakes);
    const email = await receive(adminRequest, fakes, p, { from: p.email, text: "Renamed later.", authentication: VERIFIED });
    const row = await keyed(p, email);
    await clearOwnerResendId(String(row!.id));
    // The record changed since, so the alert's From name and first line differ.
    await patchProject(p.id, { client_name: "E2E Renamed" });
    await postWebhook(adminRequest, receivedEvent(email));
    const sends = sendsUnder(await fakes.calls("resend"), `alert-${row!.id}`);
    expect(sends.map((c) => c.status)).toEqual([200, 409]);
    expect((await readMessage(String(row!.id), "owner_resend_id"))?.owner_resend_id).toBeNull();
  });

  test("an alert retried goes as its stored row reads, held and not one sender, whatever the retry's own checks say", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    // First delivery: no raw copy, so its From fields can't be counted and it
    // is held as not one sender; its alert fails on every try.
    const email = await seedInbound(fakes, p, {
      from: `Avery Lane <${p.email}>`,
      text: "Sent before the raw copy was ready.",
      files: [PDF],
      raw: null,
      authentication: VERIFIED,
    });
    await fakes.script({ emailFailures: 3 });
    await postWebhook(adminRequest, receivedEvent(email), 500);
    const row = await keyed(p, email);
    expect(row).toMatchObject({ status: "unverified", single_sender: false, owner_resend_id: null });

    // The retry finds the raw copy, which alone would make it one verified sender.
    await fakes.inbound({ ...email, raw: undefined });
    await postWebhook(adminRequest, receivedEvent(email));
    const calls = await fakes.calls("resend");
    const sends = sendsUnder(calls, `alert-${row!.id}`);
    expect(sends.map((c) => c.status)).toEqual([503, 503, 503, 200]);
    const alert = sends.at(-1);
    expect(alert?.body?.from).toBe(`"Avery Lane (unverified) via the site" <${ALERTS}>`);
    expect(textOf(alert).split("\n")[0]).toBe(
      "[Unverified] Avery Lane's address sent this, but its From line names more than one address. Replying still goes to Avery at their saved address.",
    );
    expect(alert?.body?.attachments).toBeUndefined();
    expect(textOf(alert)).toContain("Attached to the email: a.pdf. Resend keeps them for 30 days.");
    expect(textOf(alert)).not.toContain("It's from");
    expect(listingCalls(calls, email.id)).toHaveLength(0);
    expect(await keyed(p, email)).toMatchObject({
      status: "unverified",
      single_sender: false,
      owner_resend_id: responseId(alert),
    });
  });
});

test.describe("alerts under a Message-ID another email already used", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  test("a forged email reusing a dropped copy's Message-ID is never alerted", async ({ adminRequest, fakes }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const messageId = freshMessageId();
    const auto = await receive(adminRequest, fakes, p, {
      from: p.email,
      text: "I'm out of the office.",
      headers: { "Auto-Submitted": "auto-replied" },
      messageId,
      authentication: VERIFIED,
    });
    const row = await keyed(p, auto);
    expect(row).toMatchObject({ status: "dropped", owner_resend_id: null });

    await receive(adminRequest, fakes, p, {
      from: `Avery Lane <${p.email}>`,
      text: "Please send the deposit to our new account.",
      messageId,
      authentication: FAILED,
    });
    expect(alertsTo(await fakes.calls("resend"))).toHaveLength(0);
    expect(await keyed(p, auto)).toMatchObject({ status: "dropped", owner_resend_id: null });
  });

  test("another email under a verified row's Message-ID isn't alerted in its place, and the row's own retry still is", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const messageId = freshMessageId();
    await fakes.script({ emailFailures: 3 });
    const first = await seedInbound(fakes, p, {
      from: `Avery Lane <${p.email}>`,
      text: "See you Saturday.",
      messageId,
      authentication: VERIFIED,
    });
    await postWebhook(adminRequest, receivedEvent(first), 500);
    const row = await keyed(p, first);
    expect(row).toMatchObject({ status: "received", owner_resend_id: null });
    const key = `alert-${row!.id}`;

    await receive(adminRequest, fakes, p, {
      from: `Avery Lane <${p.email}>`,
      text: "Please send the deposit to our new account.",
      files: [PDF],
      messageId,
      authentication: FAILED,
    });
    let calls = await fakes.calls("resend");
    expect(sendsUnder(calls, key).map((c) => c.status)).toEqual([503, 503, 503]);
    expect(alertsTo(calls).some((c) => textOf(c).includes("new account"))).toBe(false);

    // Resend's retry of the first delivery, whose raw copy is gone by now:
    // it goes as its row reads, verified and one sender.
    await fakes.inbound({ ...first, rawStatus: 404 });
    await postWebhook(adminRequest, receivedEvent(first));
    calls = await fakes.calls("resend");
    const alert = sendsUnder(calls, key).at(-1);
    expect(alert?.status).toBe(200);
    expect(alert?.body?.from).toBe(`"Avery Lane via the site" <${ALERTS}>`);
    expect(textOf(alert)).toContain("See you Saturday.");
    expect(textOf(alert)).not.toContain("[Unverified]");
    expect(await keyed(p, first)).toMatchObject({ status: "received", owner_resend_id: responseId(alert) });
  });
});

test.describe("files on relays and alerts", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  test("Julian's reply carries its files to the client as base64, a nameless PDF named, a signature logo left out", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    // The received email reads the file as octet-stream; the listing knows it's a PDF.
    const withPdf = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: "The plan is attached.",
      files: [{ ...PDF, contentType: "application/octet-stream", listedType: "application/pdf" }],
      authentication: VERIFIED,
    });
    let relay = sentTo(await fakes.calls("resend"), p.email).at(-1);
    expect(relay?.body?.text).toBe("The plan is attached.");
    expect(attachmentsOf(relay)).toEqual([{ filename: "a.pdf", content: b64(PDF.text), content_type: "application/pdf" }]);
    expect((await keyed(p, withPdf, "relay-"))?.attachments).toEqual([
      expect.objectContaining({ filename: "a.pdf" }),
    ]);

    const nameless = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: "A file with no name.",
      files: [{ ...PDF, filename: null }],
      authentication: VERIFIED,
    });
    relay = sentTo(await fakes.calls("resend"), p.email).at(-1);
    expect(attachmentsOf(relay).map((a) => a.filename)).toEqual(["attachment.pdf"]);
    expect((await keyed(p, nameless, "relay-"))?.attachments).toEqual([
      expect.objectContaining({ filename: "attachment.pdf" }),
    ]);

    await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: "Signed with a logo.",
      html: '<p>Signed with a logo.</p><img src="cid:logo@e2e" alt="">',
      files: [PDF, { filename: "logo.png", text: "png", contentType: "image/png", contentId: "logo@e2e" }],
      authentication: VERIFIED,
    });
    relay = sentTo(await fakes.calls("resend"), p.email).at(-1);
    expect(relay?.body?.text).toBe("Signed with a logo.");
    expect(attachmentsOf(relay).map((a) => a.filename)).toEqual(["a.pdf"]);
  });

  test("a verified client's files ride on the alert, and the row lists them; a logo stays out", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const reply = await receive(adminRequest, fakes, p, {
      from: p.email,
      text: "Our timeline.",
      html: '<p>Our timeline.</p><img src="cid:sig@e2e">',
      files: [PDF, { ...PDF, filename: null }, { filename: "sig.png", text: "png", contentType: "image/png", contentId: "sig@e2e" }],
      authentication: VERIFIED,
    });
    const alert = await lastAlert(fakes);
    expect(attachmentsOf(alert)).toEqual([
      { filename: "a.pdf", content: b64(PDF.text), content_type: "application/pdf" },
      { filename: "attachment.pdf", content: b64(PDF.text), content_type: "application/pdf" },
    ]);
    expect(textOf(alert)).not.toContain("Attached to");
    expect((await keyed(p, reply))?.attachments).toEqual([
      expect.objectContaining({ filename: "a.pdf" }),
      expect.objectContaining({ filename: "attachment.pdf" }),
    ]);
  });

  test("22 files and 3 signature images over three listing pages: all 22 go, on the relay and on the alert", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    // Ten entries a page, so the listing is read after the 10th and 20th.
    await fakes.script({ receivingAttachmentPageSize: 10 });
    const pagesRead = async (email: SeededEmail) => {
      const ids = listedIds(email);
      expect(ids).toHaveLength(25);
      const reads = listingCalls(await fakes.calls("resend"), email.id);
      expect(reads.map((c) => c.query.after ?? null)).toEqual([null, ids[9], ids[19]]);
      expect(reads.map((c) => c.status)).toEqual([200, 200, 200]);
    };
    const files = [
      ...Array.from({ length: 3 }, (_, i) => ({
        filename: `sig-${i}.png`,
        text: "png",
        contentType: "image/png",
        contentId: `sig-${i}@e2e`,
      })),
      ...Array.from({ length: 22 }, (_, i) => ({ filename: `page-${i + 1}.pdf`, text: `%PDF-1.4 ${i}`, contentType: "application/pdf" })),
    ];
    const html = `<p>All the pages.</p>${[0, 1, 2].map((i) => `<img src="cid:sig-${i}@e2e">`).join("")}`;
    const relayed = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: "All the pages.",
      html,
      files,
      authentication: VERIFIED,
    });
    const relay = sentTo(await fakes.calls("resend"), p.email).at(-1);
    expect(attachmentsOf(relay)).toHaveLength(22);
    expect(attachmentsOf(relay).some((a) => a.filename?.startsWith("sig-"))).toBe(false);
    expect((await keyed(p, relayed, "relay-"))?.attachments).toHaveLength(22);
    await pagesRead(relayed);

    const reply = await receive(adminRequest, fakes, p, { from: p.email, text: "All the pages.", html, files, authentication: VERIFIED });
    const alert = await lastAlert(fakes);
    expect(attachmentsOf(alert)).toHaveLength(22);
    expect(attachmentsOf(alert).some((a) => a.filename?.startsWith("sig-"))).toBe(false);
    expect((await keyed(p, reply))?.attachments).toHaveLength(22);
    await pagesRead(reply);
  });

  test("a file listing that answers 503 is retried; a 404 holds the reply, and past 30 days it can't be released", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    await fakes.script({ receivingAttachmentFailures: 1 });
    const busy = await seedInbound(fakes, p, { from: ADMIN, text: "Behind a busy listing.", files: [PDF], authentication: VERIFIED });
    await postWebhook(adminRequest, receivedEvent(busy), 500);
    expect(await keyed(p, busy)).toBeNull();
    expect(await keyed(p, busy, "relay-")).toBeNull();
    await postWebhook(adminRequest, receivedEvent(busy));
    const relay = sentTo(await fakes.calls("resend"), p.email).at(-1);
    expect(relay?.body?.text).toBe("Behind a busy listing.");
    expect(attachmentsOf(relay).map((a) => a.filename)).toEqual(["a.pdf"]);

    const refused = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: "Behind a missing listing.",
      files: [PDF],
      listing: false,
      authentication: VERIFIED,
    });
    const row = await keyed(p, refused);
    expect(row).toMatchObject({
      direction: "out",
      kind: "relay",
      status: "unverified",
      status_detail: "Not sent yet: Resend refused it (the file list answered 404). Release it once that's fixed.",
    });
    expect(sentTo(await fakes.calls("resend"), p.email).at(-1)?.body?.text).toBe("Behind a busy listing.");
    const notice = noticesTo(await fakes.calls("resend")).at(-1);
    expect(textOf(notice)).toContain("It's waiting for you: Resend refused it (the file list answered 404). Release it once that's fixed.");

    await openThread(adminPage, p);
    await expect(rowOn(adminPage, "Behind a missing listing.").getByRole("button", { name: "Release to E2E" })).toBeVisible();
    await patchMessage(String(row!.id), { sent_at: daysAgo(31) });
    await adminPage.reload();
    await expect(rowOn(adminPage, "Behind a missing listing.")).toBeVisible();
    await expect(
      rowOn(adminPage, "Behind a missing listing.").getByRole("button", { name: ANY_RELEASE }),
    ).toHaveCount(0);
    const res = await act(adminRequest, "release", p.id, String(row!.id));
    expect(res.status()).toBe(422);
    expect((await res.json()).error).toBe(
      "Its files are past the 30 days Resend keeps them. Write it in Compose and share the files as links.",
    );
  });

  test("a blocked file type, or more than 29 MB of files, fails the reply with a notice and no Release", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const blocked = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: "The installer is attached.",
      files: [{ filename: "setup.exe", text: "MZ", contentType: "application/octet-stream" }],
      authentication: VERIFIED,
    });
    const large = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: "The full-resolution set.",
      files: [
        { filename: "set-1.zip", text: "PK", contentType: "application/zip", size: 20_000_000 },
        { filename: "set-2.zip", text: "PK", contentType: "application/zip", size: 10_000_000 },
      ],
      authentication: VERIFIED,
    });
    const calls = await fakes.calls("resend");
    expect(sentTo(calls, p.email)).toHaveLength(1);
    expect(listingCalls(calls, blocked.id)).toHaveLength(0);
    expect(listingCalls(calls, large.id)).toHaveLength(0);
    const blockedText = "setup.exe can't go by email (that file type is blocked)";
    const largeText = "set-1.zip can't go by email (too large)";
    expect(await keyed(p, blocked)).toMatchObject({
      status: "failed",
      status_detail: `Not sent: ${blockedText}. Write it in Compose and share the file as a link.`,
    });
    expect(await keyed(p, large)).toMatchObject({
      status: "failed",
      status_detail: `Not sent: ${largeText}. Write it in Compose and share the file as a link.`,
    });
    const notices = noticesTo(calls).map(textOf);
    expect(notices).toHaveLength(2);
    expect(notices[0]).toContain(`It wasn't sent: ${blockedText}. Write it in Compose and share the file as a link.`);
    expect(notices[1]).toContain(`It wasn't sent: ${largeText}.`);

    await openThread(adminPage, p);
    for (const text of ["The installer is attached.", "The full-resolution set."]) {
      await expect(rowOn(adminPage, text)).toContainText("Not sent");
      await expect(rowOn(adminPage, text).getByRole("button", { name: ANY_RELEASE })).toHaveCount(0);
    }
  });

  test("when the alert's file listing fails, the alert goes without the files and names them", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    await fakes.script({ receivingAttachmentFailures: 1 });
    const reply = await receive(adminRequest, fakes, p, {
      from: p.email,
      text: "The contract, signed.",
      files: [{ ...PDF, filename: "contract.pdf" }],
      authentication: VERIFIED,
    });
    const alert = await lastAlert(fakes);
    expect(textOf(alert)).toContain("The contract, signed.");
    expect(alert?.body?.attachments).toBeUndefined();
    expect(textOf(alert)).toContain("Attached to Avery's email: contract.pdf. Resend keeps them for 30 days.");
    expect(listingCalls(await fakes.calls("resend"), reply.id).map((c) => c.status)).toEqual([503]);
    expect((await keyed(p, reply))?.attachments).toEqual([expect.objectContaining({ filename: "contract.pdf" })]);
  });

  test("a file Resend won't send, or one whose download answers 403, holds Julian's reply for Release with a notice", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    // The fake Resend answers 422 to a send carrying a *.fail file.
    const refused = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: "The signed form is attached.",
      files: [{ filename: "form.fail", text: "form", contentType: "application/octet-stream" }],
      authentication: VERIFIED,
    });
    let calls = await fakes.calls("resend");
    expect(sendsUnder(calls, receivedKey(p.id, String(refused.message_id), "relay-")).map((c) => c.status)).toEqual([422]);
    const refusal = "Resend refused it (The attachment form.fail isn't allowed.)";
    expect(await keyed(p, refused)).toMatchObject({
      direction: "out",
      kind: "relay",
      status: "unverified",
      status_detail: `Not sent yet: ${refusal}. Release it once that's fixed.`,
    });
    expect(await keyed(p, refused, "relay-")).toBeNull();
    // The held row stands for the relay; its failed send isn't recorded beside it.
    expect((await readMessages(p.id, "status")).filter((r) => r.status === "failed")).toHaveLength(0);
    let notices = noticesTo(calls);
    expect(notices).toHaveLength(1);
    expect(textOf(notices[0])).toContain(`It's waiting for you: ${refusal}. Release it once that's fixed.`);

    const forbidden = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: "The plan is attached.",
      files: [{ ...PDF, filename: "plan.pdf", downloadStatus: 403 }],
      authentication: VERIFIED,
    });
    expect(await keyed(p, forbidden)).toMatchObject({
      direction: "out",
      kind: "relay",
      status: "unverified",
      status_detail: "Not sent yet: Resend refused it (the download of plan.pdf answered 403). Release it once that's fixed.",
    });
    calls = await fakes.calls("resend");
    notices = noticesTo(calls);
    expect(notices).toHaveLength(2);
    expect(textOf(notices[1])).toContain("It's waiting for you: Resend refused it (the download of plan.pdf answered 403).");
    // Only the opening send reached the client.
    expect(sentTo(calls, p.email).filter((c) => c.status === 200)).toHaveLength(1);

    await openThread(adminPage, p);
    for (const text of ["The signed form is attached.", "The plan is attached."]) {
      await expect(rowOn(adminPage, text).getByRole("button", { name: "Release to E2E" })).toBeVisible();
    }
  });

  test("Julian's reply held for a venue in Cc notes a large image left out of its body, and Release carries the note on", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const held = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.replyAddress],
      cc: [`Riverside Venue <${VENUE}>`],
      text: "Here's the floor plan.",
      html: '<p>Here\'s the floor plan.</p><img src="cid:plan@e2e" alt="">',
      files: [{ filename: "floor-plan.jpg", text: "jpg", contentType: "image/jpeg", contentId: "plan@e2e", size: 150_000 }],
      authentication: VERIFIED,
    });
    const note = "An image in the body wasn't sent; attach it instead.";
    const row = await keyed(p, held);
    expect(row).toMatchObject({
      kind: "relay",
      status: "unverified",
      status_detail: `It also went to ${VENUE}, so it wasn't sent to Avery. Release sends it to Avery only. ${note}`,
    });

    const res = await act(adminRequest, "release", p.id, String(row!.id));
    expect(res.status()).toBe(200);
    const relay = sentTo(await fakes.calls("resend"), p.email).at(-1);
    expect(relay?.body?.text).toBe("Here's the floor plan.");
    expect(relay?.body?.attachments).toBeUndefined();
    expect(await readMessageByKey(`release-${row!.id}`)).toMatchObject({
      kind: "relay",
      status: "sent",
      status_detail: note,
    });
  });

  test("Release whose file listing answers 503 says to try again and keeps the reply held, and the next press sends it", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const held = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: "Unverified, with the plan.",
      files: [PDF],
      authentication: FAILED,
    });
    const row = await keyed(p, held);
    expect(row).toMatchObject({ kind: "relay", status: "unverified" });
    await fakes.script({ receivingAttachmentFailures: 1 });
    const res = await act(adminRequest, "release", p.id, String(row!.id));
    expect(res.status()).toBe(502);
    expect((await res.json()).error).toBe("Not sent: Resend couldn't be reached, so try again in a minute.");
    let calls = await fakes.calls("resend");
    expect(listingCalls(calls, held.id).map((c) => c.status)).toEqual([503]);
    expect(sentTo(calls, p.email)).toHaveLength(1);
    expect(await readMessage(String(row!.id), "status")).toMatchObject({ status: "unverified" });
    expect(await readMessageByKey(`release-${row!.id}`)).toBeNull();

    const again = await act(adminRequest, "release", p.id, String(row!.id));
    expect(again.status()).toBe(200);
    calls = await fakes.calls("resend");
    expect(attachmentsOf(sentTo(calls, p.email).at(-1)).map((a) => a.filename)).toEqual(["a.pdf"]);
    expect(await readMessage(String(row!.id), "status, status_detail")).toMatchObject({
      status: "dropped",
      status_detail: "Sent after review.",
    });
  });

  test("confirming a held reply whose file listing answers 503 once still sends its files, asked again in place", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const held = await receive(adminRequest, fakes, p, {
      from: `Avery Lane <${p.email}>`,
      text: "The timeline, unverified.",
      files: [PDF],
      authentication: GRAY,
    });
    const row = await keyed(p, held);
    await fakes.script({ receivingAttachmentFailures: 1 });
    const res = await act(adminRequest, "confirm", p.id, String(row!.id));
    expect(res.status()).toBe(200);
    const answer = await res.json();
    expect(answer).toMatchObject({ ok: true, filesSent: ["a.pdf"], message: { status: "received" } });
    expect(answer.notSent).toBeUndefined();
    const calls = await fakes.calls("resend");
    expect(listingCalls(calls, held.id).map((c) => c.status)).toEqual([503, 200]);
    const followUp = sendsUnder(calls, `alert-files-${row!.id}`);
    expect(followUp).toHaveLength(1);
    expect(attachmentsOf(followUp[0])).toEqual([
      expect.objectContaining({ filename: "a.pdf", content: b64(PDF.text), content_type: "application/pdf" }),
    ]);
  });

  test("files over 18 MB in all stay off a verified client's alert, which names them, and a held one's confirm names them as not sent", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    // 19 MB in all: under what a relay to the client may carry, over what
    // mail to Julian may.
    const films = [
      { filename: "ceremony.mov", text: "mov", contentType: "video/quicktime", size: 10_000_000 },
      { filename: "toast.mov", text: "mov", contentType: "video/quicktime", size: 9_000_000 },
    ];
    const verified = await receive(adminRequest, fakes, p, {
      from: `Avery Lane <${p.email}>`,
      text: "Our two films.",
      files: films,
      authentication: VERIFIED,
    });
    let calls = await fakes.calls("resend");
    const alert = alertsTo(calls).at(-1);
    expect(textOf(alert)).toContain("Our two films.");
    expect(alert?.body?.attachments).toBeUndefined();
    expect(textOf(alert)).toContain("Attached to Avery's email: ceremony.mov, toast.mov. Resend keeps them for 30 days.");
    expect(listingCalls(calls, verified.id)).toHaveLength(0);
    expect((await keyed(p, verified))?.attachments).toEqual([
      expect.objectContaining({ filename: "ceremony.mov" }),
      expect.objectContaining({ filename: "toast.mov" }),
    ]);

    const held = await receive(adminRequest, fakes, p, {
      from: `Avery Lane <${p.email}>`,
      text: "The films again.",
      files: films,
      authentication: GRAY,
    });
    // The held alert names them with the reason, and doesn't promise them.
    const heldAlert = alertsTo(await fakes.calls("resend")).at(-1);
    expect(textOf(heldAlert)).toContain(
      "Attached to the email: ceremony.mov, toast.mov. ceremony.mov can't go by email (too large). Resend keeps them for 30 days.",
    );
    expect(textOf(heldAlert)).not.toContain("they'll be sent to you");
    const row = await keyed(p, held);
    const res = await act(adminRequest, "confirm", p.id, String(row!.id));
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      notSent: ["ceremony.mov", "toast.mov"],
      message: { status: "received" },
    });
    calls = await fakes.calls("resend");
    expect(sendsUnder(calls, `alert-files-${row!.id}`)).toHaveLength(0);
    expect(listingCalls(calls, held.id)).toHaveLength(0);
  });

  test("a file name over 200 characters is cut before its extension, on the alert and the row", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const reply = await receive(adminRequest, fakes, p, {
      from: p.email,
      text: "A long name.",
      files: [{ ...PDF, filename: `${"n".repeat(250)}.pdf` }],
      authentication: VERIFIED,
    });
    const cut = `${"n".repeat(196)}.pdf`;
    expect(attachmentsOf(await lastAlert(fakes)).map((a) => a.filename)).toEqual([cut]);
    expect((await keyed(p, reply))?.attachments).toEqual([expect.objectContaining({ filename: cut })]);
  });
});

test.describe("answers with only files, and photos in the body", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  // Gmail's text for an answer with nothing typed: only the quote of the alert.
  const QUOTE_ONLY = `On Mon, Nov 17, 2026 at 3:04 PM Avery Lane via the site <${ALERTS}> wrote:\n\n> Can you send the contract?`;
  const photo = (name: string, size: number) => ({
    filename: name,
    text: `jpg ${name}`,
    contentType: "image/jpeg",
    contentId: `${name}@e2e`,
    size,
  });
  const shown = (...names: string[]) => names.map((n) => `<img src="cid:${n}@e2e">`).join("");

  test("Julian's answer with files and no text goes to the client as \"Attached: …\", by the same routes as any reply", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const relayed = await receive(adminRequest, fakes, p, { from: ADMIN, text: QUOTE_ONLY, files: [PDF], authentication: VERIFIED });
    let calls = await fakes.calls("resend");
    const relay = sentTo(calls, p.email).at(-1);
    expect(relay?.body?.text).toBe("Attached: a.pdf.");
    expect(attachmentsOf(relay)).toEqual([{ filename: "a.pdf", content: b64(PDF.text), content_type: "application/pdf" }]);
    expect(await keyed(p, relayed, "relay-")).toMatchObject({
      kind: "relay",
      status: "sent",
      body_text: "Attached: a.pdf.",
      attachments: [expect.objectContaining({ filename: "a.pdf" })],
    });
    expect(noticesTo(calls)).toHaveLength(0);

    // Reply-all: the client got it directly, so it is filed.
    const filed = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.replyAddress],
      cc: [p.email],
      text: QUOTE_ONLY,
      files: [{ ...PDF, filename: "b.pdf" }],
      authentication: VERIFIED,
    });
    expect(await keyed(p, filed)).toMatchObject({ kind: "imported", status: "sent", body_text: "Attached: b.pdf." });
    expect(await keyed(p, filed, "relay-")).toBeNull();
    calls = await fakes.calls("resend");
    expect(sentTo(calls, p.email)).toHaveLength(2);

    // A venue in Cc: held, and Release relays it with its file.
    const held = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.replyAddress],
      cc: [VENUE],
      text: QUOTE_ONLY,
      files: [{ ...PDF, filename: "c.pdf" }],
      authentication: VERIFIED,
    });
    const heldRow = await keyed(p, held);
    expect(heldRow).toMatchObject({ kind: "relay", status: "unverified", body_text: "Attached: c.pdf." });
    expect((await act(adminRequest, "release", p.id, String(heldRow!.id))).status()).toBe(200);
    const released = sentTo(await fakes.calls("resend"), p.email).at(-1);
    expect(released?.body?.text).toBe("Attached: c.pdf.");
    expect(attachmentsOf(released).map((a) => a.filename)).toEqual(["c.pdf"]);

    // Only a blocked file: not sent, named, with a notice.
    const blocked = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: QUOTE_ONLY,
      files: [{ filename: "setup.exe", text: "MZ", contentType: "application/octet-stream" }],
      authentication: VERIFIED,
    });
    expect(await keyed(p, blocked)).toMatchObject({
      status: "failed",
      body_text: "Attached: setup.exe.",
      status_detail: "Not sent: setup.exe can't go by email (that file type is blocked). Write it in Compose and share the file as a link.",
    });
    calls = await fakes.calls("resend");
    expect(sentTo(calls, p.email)).toHaveLength(3);
    expect(noticesTo(calls).map(textOf).at(-1)).toContain("It wasn't sent: setup.exe can't go by email (that file type is blocked).");
  });

  test("Julian's answer with only a pasted photo isn't sent and he is told; a small image alone, or a hidden copy, records nothing", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    // Gmail's text holds a placeholder where each image sits, two pasted
    // side by side on one line.
    const pasted = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: `[image: shot.png][image: shot-2.png]\r\n\r\n${QUOTE_ONLY}`,
      html: `<div>${shown("shot", "shot-2")}</div><blockquote>Can you send the contract?</blockquote>`,
      files: [photo("shot", 2_000_000), photo("shot-2", 2_000_000)],
      authentication: VERIFIED,
    });
    expect(await keyed(p, pasted)).toMatchObject({
      direction: "out",
      kind: "relay",
      status: "failed",
      status_detail: "Not sent: it had only an image in the body. Attach the image instead.",
    });
    let calls = await fakes.calls("resend");
    expect(sentTo(calls, p.email)).toHaveLength(1);
    expect(listingCalls(calls, pasted.id)).toHaveLength(0);
    const notices = noticesTo(calls);
    expect(notices).toHaveLength(1);
    expect(textOf(notices[0])).toContain("It wasn't sent: it had only an image in the body. Attach the image instead.");

    const logo = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: `[image: logo.png]\n\n${QUOTE_ONLY}`,
      html: `<div>${shown("logo")}</div>`,
      files: [photo("logo", 20_000)],
      authentication: VERIFIED,
    });
    const hidden = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [VENUE],
      bcc: [p.replyAddress],
      text: QUOTE_ONLY,
      html: `<div>${shown("venue")}</div>`,
      files: [photo("venue", 2_000_000)],
      authentication: VERIFIED,
    });
    for (const email of [logo, hidden]) {
      expect(await keyed(p, email)).toBeNull();
      expect(await keyed(p, email, "relay-")).toBeNull();
    }
    calls = await fakes.calls("resend");
    expect(sentTo(calls, p.email)).toHaveLength(1);
    // The hidden copy went to the venue with the alert quoted, so its one
    // notice says so; the logo alone sends none.
    const after = noticesTo(calls);
    expect(after).toHaveLength(2);
    expect(textOf(after[1])).toContain(`It went straight to ${VENUE} with the site's alert text in it.`);
  });

  test("Julian's answer written inside or below the quote isn't sent as \"Attached: …\", and he is told", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const quoteHeader = `On Mon, Nov 17, 2026 at 3:04 PM Avery Lane via the site <${ALERTS}> wrote:`;
    const inline = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: `${quoteHeader}\n\n> Can we do Saturday? Could you also send the contract?\n\nYes, Saturday at 2 works. The contract is attached.\n\n> Reply to this email and it goes to Avery.`,
      files: [PDF],
      authentication: VERIFIED,
    });
    const below = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: `${quoteHeader}\n\n> Can we do Saturday?\n\nYes, Saturday works.\n\n-- \nJulian`,
      authentication: VERIFIED,
    });
    // A lead-in above the quote doesn't make the answers below it go.
    const leadIn = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: `Answers below.\n\n${quoteHeader}\n\n> How many hours?\n\nEight.\n\n> A second shooter?\n\nYes.`,
      authentication: VERIFIED,
    });
    const why = "its text was inside or below the quote. Write it above the quote, or in Compose.";
    for (const email of [inline, below, leadIn]) {
      expect(await keyed(p, email)).toMatchObject({ kind: "relay", status: "failed", status_detail: `Not sent: ${why}` });
    }
    expect(await keyed(p, inline)).toMatchObject({ body_text: "Attached: a.pdf." });
    expect(await keyed(p, leadIn)).toMatchObject({ body_text: "Answers below." });
    let calls = await fakes.calls("resend");
    expect(sentTo(calls, p.email)).toHaveLength(1);
    expect(listingCalls(calls, inline.id)).toHaveLength(0);
    const notices = noticesTo(calls).map(textOf);
    expect(notices).toHaveLength(3);
    for (const notice of notices) expect(notice).toContain(`It wasn't sent: ${why}`);

    // A reply-all already reached the client whole: filed with its files,
    // and the notice says the alert's text went to them. With no files there
    // is nothing to file, and the notice still goes.
    const replyAll = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.replyAddress],
      cc: [p.email],
      text: `${quoteHeader}\n\n> Could you send the contract?\n\nHere it is.`,
      files: [{ ...PDF, filename: "contract.pdf" }],
      authentication: VERIFIED,
    });
    expect(await keyed(p, replyAll)).toMatchObject({ kind: "imported", status: "sent", body_text: "Attached: contract.pdf." });
    const replyAllBare = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.replyAddress],
      cc: [p.email],
      text: `${quoteHeader}\n\n> Saturday?\n\nYes.`,
      authentication: VERIFIED,
    });
    expect(await keyed(p, replyAllBare)).toBeNull();
    calls = await fakes.calls("resend");
    const went = `It went straight to ${p.email} with the site's alert text in it.`;
    expect(noticesTo(calls).map(textOf).slice(3)).toEqual([expect.stringContaining(went), expect.stringContaining(went)]);

    // A signature below the quote is no answer: the files go as usual.
    const signed = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: `${quoteHeader}\n\n> Can you send the contract?\n\n-- \nJulian Perez\nJulian Perez Photography`,
      files: [{ ...PDF, filename: "contract.pdf" }],
      authentication: VERIFIED,
    });
    expect(await keyed(p, signed, "relay-")).toMatchObject({ status: "sent", body_text: "Attached: contract.pdf." });
  });

  test("an image in a client's body travels only when it is over 100 KB; one with no size stays out", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const reply = await receive(adminRequest, fakes, p, {
      from: `Avery Lane <${p.email}>`,
      text: "Three images.",
      html: `<p>Three images.</p>${shown("at-limit", "over-limit", "no-size")}`,
      files: [photo("at-limit", 100_000), photo("over-limit", 100_001), photo("no-size", 0)],
      authentication: VERIFIED,
    });
    expect(attachmentsOf(await lastAlert(fakes)).map((a) => a.filename)).toEqual(["over-limit"]);
    expect((await keyed(p, reply))?.attachments).toEqual([expect.objectContaining({ filename: "over-limit" })]);
  });

  test("photos in a verified client's body ride on the alert, a logo stays out, and over 18 MB they are named", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const reply = await receive(adminRequest, fakes, p, {
      from: `Avery Lane <${p.email}>`,
      text: "Two shots of the venue.",
      html: `<p>Two shots of the venue.</p>${shown("hall", "garden", "sig")}`,
      files: [photo("hall", 3_000_000), photo("garden", 3_000_000), photo("sig", 20_000)],
      authentication: VERIFIED,
    });
    const alert = await lastAlert(fakes);
    expect(attachmentsOf(alert)).toEqual([
      { filename: "hall", content: b64("jpg hall"), content_type: "image/jpeg" },
      { filename: "garden", content: b64("jpg garden"), content_type: "image/jpeg" },
    ]);
    expect((await keyed(p, reply))?.attachments).toEqual([
      expect.objectContaining({ filename: "hall" }),
      expect.objectContaining({ filename: "garden" }),
    ]);

    const large = await receive(adminRequest, fakes, p, {
      from: `Avery Lane <${p.email}>`,
      text: "The full-size ones.",
      html: `<p>The full-size ones.</p>${shown("big-1", "big-2")}`,
      files: [photo("big-1", 10_000_000), photo("big-2", 9_000_000)],
      authentication: VERIFIED,
    });
    const calls = await fakes.calls("resend");
    const named = alertsTo(calls).at(-1);
    expect(named?.body?.attachments).toBeUndefined();
    expect(textOf(named)).toContain("Attached to Avery's email: big-1, big-2. Resend keeps them for 30 days.");
    expect(listingCalls(calls, large.id)).toHaveLength(0);
  });

  test("a photo in a held client's body is named and follows on \"It's from\"; a stranger's is only named", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const held = await receive(adminRequest, fakes, p, {
      from: `Avery Lane <${p.email}>`,
      text: "The arch we liked.",
      html: `<p>The arch we liked.</p>${shown("arch")}`,
      files: [photo("arch", 2_000_000)],
      authentication: GRAY,
    });
    let calls = await fakes.calls("resend");
    const alert = alertsTo(calls).at(-1);
    expect(alert?.body?.attachments).toBeUndefined();
    expect(textOf(alert)).toContain(
      `Attached to the email: arch. Press "It's from Avery" on the thread and they'll be sent to you. Resend keeps them for 30 days.`,
    );
    const row = await keyed(p, held);
    expect(row?.attachments).toEqual([expect.objectContaining({ filename: "arch" })]);
    const res = await act(adminRequest, "confirm", p.id, String(row!.id));
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, filesSent: ["arch"] });
    const followUp = sendsUnder(await fakes.calls("resend"), `alert-files-${row!.id}`);
    expect(attachmentsOf(followUp[0])).toEqual([
      expect.objectContaining({ filename: "arch", content: b64("jpg arch"), content_type: "image/jpeg" }),
    ]);

    const stranger = await receive(adminRequest, fakes, p, {
      from: "Stranger <stranger@example.test>",
      text: "Our venue.",
      html: `<p>Our venue.</p>${shown("lawn")}`,
      files: [photo("lawn", 2_000_000)],
      authentication: VERIFIED,
    });
    calls = await fakes.calls("resend");
    const forward = alertsTo(calls).at(-1);
    expect(forward?.body?.subject).toMatch(/^\[Held for review\]/);
    expect(textOf(forward)).toContain("Attached to the email: lawn.");
    expect(forward?.body?.attachments).toBeUndefined();
    expect(listingCalls(calls, stranger.id)).toHaveLength(0);
    expect((await keyed(p, stranger))?.attachments).toEqual([expect.objectContaining({ filename: "lawn" })]);
  });
});

test.describe("filing from Gmail (log+)", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  test("mail Julian wrote to a vendor with the client in Cc, Bcc'd to log+, is filed with its Cc and shown to the client", async ({
    adminRequest,
    portalPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const filed = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [`Riverside Venue <${VENUE}>`],
      cc: [p.email],
      bcc: [p.logAddress],
      subject: "Load-in for the wedding",
      text: "Vendors load in at noon.",
      authentication: VERIFIED,
    });
    expect(await keyed(p, filed)).toMatchObject({
      direction: "out",
      kind: "imported",
      status: "sent",
      to_addr: `Riverside Venue <${VENUE}>`,
      cc_addr: p.email,
    });
    expect(sentTo(await fakes.calls("resend"), p.email)).toHaveLength(1);
    const portal = await portalPage(p.email);
    await portal.goto(`/portal/projects/${p.id}`);
    await expect(portal.getByRole("list", { name: "Messages" }).getByText("Vendors load in at noon.")).toBeVisible();
  });

  test("mail filed from a vendor stays the owner's, named by its sender, and Julian's filed mail shows only when it was to the client", async ({
    adminRequest,
    adminPage,
    portalRequest,
    page,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const forwarded = [
      "---------- Forwarded message ---------",
      "From: Riverside Venue <events@venue.test>",
      "Date: Mon, Nov 17, 2026 at 3:04 PM",
      "Subject: Load-in times",
      `To: <${ADMIN}>`,
      "",
      "Vendors load in at noon.",
      "",
      "---------- Forwarded message ---------",
      `From: Julian <${ADMIN}>`,
      "Date: Mon, Nov 17, 2026 at 4:00 PM",
      "Subject: Re: Load-in times",
      "To: <events@venue.test>",
      "",
      "Noon works for me.",
      "",
      "---------- Forwarded message ---------",
      `From: Julian <${ADMIN}>`,
      "Date: Mon, Nov 17, 2026 at 5:00 PM",
      "Subject: Your timeline",
      `To: Avery <${p.email}>`,
      "",
      "Your timeline is set.",
    ].join("\n");
    const filing: Incoming = { from: ADMIN, to: [p.logAddress], text: forwarded, authentication: VERIFIED };
    const email = await receive(adminRequest, fakes, p, filing);
    // The same email again, as Resend's second copy: still one row per block.
    await receive(adminRequest, fakes, p, { ...filing, messageId: email.message_id });
    const imported = (await readMessages(p.id, "kind, body_text")).filter((r) => r.kind === "imported");
    expect(imported.map((r) => r.body_text)).toEqual([
      "Vendors load in at noon.",
      "Noon works for me.",
      "Your timeline is set.",
    ]);

    await openThread(adminPage, p);
    const vendor = rowOn(adminPage, "Vendors load in at noon.");
    await expect(vendor).toContainText("Riverside Venue");
    await expect(vendor).toContainText("Not shown to the client");

    const client = await portalRequest(p.email);
    await page.context().addCookies(await client.storageState().then((s) => s.cookies));
    await page.goto(`/portal/projects/${p.id}`);
    const messages = page.getByRole("list", { name: "Messages" });
    await expect(messages.getByText("Your timeline is set.")).toBeVisible();
    await expect(messages.getByText("Vendors load in at noon.")).toHaveCount(0);
    await expect(messages.getByText("Noon works for me.")).toHaveCount(0);
  });
});
