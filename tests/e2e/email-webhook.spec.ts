import type { APIRequestContext } from "@playwright/test";
import {
  test,
  expect,
  gmailSend,
  gmailSentEvent,
  hasTestStore,
  type FakeCall,
  type Fakes,
  type GmailMail,
} from "./support/fixtures";
import { refusing } from "./support/asked";
import { signedWebhook } from "./support/webhook-sign";
import {
  addMessage,
  clearOwnerResendId,
  newProject,
  patchMessage,
  patchProject,
  readMessage,
  readMessageByKey,
  readMessages,
  readProject,
  seedPeople,
} from "./support/test-store";
import {
  ADMIN,
  ALERTS,
  ccOf,
  ccTo,
  deliveryEvent,
  expectFooter,
  FAILED,
  FOOTER,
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
  stampedAddress,
  startThread,
  takeKey,
  threadUrlOf,
  toOf,
  VERIFIED,
  WEBHOOK,
  type Incoming,
  type SeededEmail,
  type Thread,
} from "./support/inbound";
import { portraitureForm } from "./support/questionnaire";
import { mailHash } from "../../src/lib/email/inbound";
import { gmailKey } from "../../src/lib/email/gmail-match";
import { projectDisplayName, threadLabel } from "../../src/lib/project-name";
import {
  act,
  alertsTo,
  ANY_RELEASE,
  attachmentsOf,
  b64,
  bouncedEvent,
  countsAsJulian,
  deliveredEvent,
  deliveryAlerts,
  FIRST_BUILD,
  htmlOf,
  keyed,
  keyOf,
  lastAlert,
  lastContact,
  NO_MAILBOX,
  opened,
  openComposeBar,
  openingRow,
  openRow,
  openThread,
  PDF,
  postOnPortal,
  rowOn,
  sendRow,
  SEND_WAIT,
  SUPPRESSED_DETAIL,
  suppressedEvent,
  textOf,
  thread,
  threadStatus,
  VENUE,
} from "./support/thread";
import { editor, richText, writeRich } from "./support/rich-text";

// The thread end to end: a send from the admin, Resend's delivery events (one
// per recipient, naming that recipient alone in `to`), mail arriving at the
// project's reply address (Julian's own replies from Gmail, the client's, the
// partner's, a Cc person's, a second photographer's, a stranger's), the
// alerts to the owner (their text, and their HTML with "Open the thread"
// named and each of the client's links showing its host) and their place in
// his Gmail conversation, the links in Julian's answers named as they reach
// the couple, files carried on relays and alerts, the held messages he
// releases or confirms, his answers with no text part checked by their
// links,
// filing from Gmail through log+, Julian's mail from Gmail as julian@ (one
// Resend email per recipient) meeting the thread's own paths, and the portal
// side of the same thread, and Julian's answers from Gmail to the form alerts,
// which reply to the project's reply address. The people rule on the thread
// (the partner's and the Cc list's mail, Julian's answers relayed to the
// people they didn't reach, Release, delivery events on a send with several
// recipients) is in thread-people.spec.ts, a file of its own so CI's shards,
// which split the suite by file, run the two side by side; the helpers both
// use are in tests/e2e/support/thread.ts. Provider calls go to the
// fakes; the store is the run's own. Every received email names Resend's
// verdict on its sender and arrives as Resend sends it: a bare `from`, the
// whole From line in headers.from, the raw header block behind
// raw.download_url. Partners and Cc addresses are stamped per run
// (stampedAddress) and written onto a project with seedPeople, so no notice
// goes to the client while a test sets up.

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

// The address the suite's server answers at, which an alert's links open.
const ORIGIN = "http://localhost:3100";

// A text as a regular expression matches it, character for character.
const esc = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A link in an email's HTML part: its address and the words it shows.
const linkIn = (href: string, words: string) => new RegExp(`<a[^>]*href="${esc(href)}"[^>]*>${esc(words)}</a>`);

// An alert's link to a project's thread, as its HTML part names it.
const openThreadLink = (projectId: string) => linkIn(threadUrlOf(ORIGIN, projectId), "Open the thread");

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
  keyless,
  adminRequest,
}) => {
  const body = { action: "confirm", projectId: crypto.randomUUID(), messageId: crypto.randomUUID() };
  // The first request to the route; under the dev server it compiles first.
  expect((await keyless.post("/api/admin/messages", { data: body, timeout: 110_000 })).status()).toBe(401);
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
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("a send shows on the thread and moves to Delivered", async ({ adminRequest, adminPage, fakes }) => {
    const p = await startThread(adminRequest, fakes);
    await postWebhook(adminRequest, deliveryEvent("email.delivered", p.resendId));
    await openThread(adminPage, p);
    await expect(opened(openingRow(adminPage)).getByText("Opening note", { exact: true })).toBeVisible();
    await expect(thread(adminPage).getByText("Delivered")).toBeVisible();
  });

  // The page re-renders from the server after the send (router.refresh); the
  // new message has to appear on the thread without a reload. The thread has
  // a subject ("Opening note"), so a subject of its own needs New subject on.
  test("a send from Compose shows on the thread without a reload", async ({ adminRequest, adminPage, fakes }) => {
    const p = await startThread(adminRequest, fakes);
    await openThread(adminPage, p);
    await openComposeBar(adminPage);
    const body = await editor(adminPage, "Email body");
    // Picking a template fills the body once the page is interactive; a pick
    // made before then is lost, so it's made again until the fill shows.
    const template = adminPage.getByRole("combobox", { name: "Email template" });
    await expect(async () => {
      await template.selectOption({ label: "Inquiry reply" });
      await expect.poll(() => richText(body), { timeout: 1_000 }).not.toBe("");
    }).toPass({ timeout: 60_000 });
    await expect(adminPage.getByRole("textbox", { name: "Subject" })).toHaveValue("Re: Opening note");
    // On the page's grey while it can't be typed over.
    const grey = await adminPage.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await expect(adminPage.getByRole("textbox", { name: "Subject" })).toHaveCSS("background-color", grey);
    await adminPage.getByRole("checkbox", { name: /New subject/ }).check();
    await adminPage.getByRole("textbox", { name: "Subject" }).fill("Second note");
    await writeRich(body, "Following up from Compose.");
    await adminPage.getByRole("button", { name: "Send to client" }).click();
    await expect(adminPage.getByRole("status").filter({ hasText: "Sent to the client." })).toBeVisible(SEND_WAIT);
    await expect(
      (await openRow(rowOn(adminPage, "Following up from Compose."))).getByText("Following up from Compose."),
    ).toBeVisible();
    const sent = sentTo(await fakes.calls("resend"), p.email).at(-1);
    expect(sent?.body?.text).toBe("Following up from Compose.");
    expect(sent?.body?.subject).toBe("Second note");
  });

  // Resend names the recipient an event is about alone in its `to`.
  test("a bounce marks the message and tells the owner", async ({ adminRequest, adminPage, fakes }) => {
    const p = await startThread(adminRequest, fakes);
    await postWebhook(adminRequest, bouncedEvent(p.resendId, p.email));
    const [alert] = sentTo(await fakes.calls("resend"), OWNER).slice(-1);
    expect(alert.body?.subject).toMatch(/bounced/);
    expect(alert.body?.subject).toBe(`An email to ${p.email} bounced`);
    expect(textOf(alert)).toContain(`/admin/projects/${p.id}?tab=messages`);
    expect(await sendRow(p.resendId)).toEqual({ status: "bounced", status_detail: NO_MAILBOX });
    await openThread(adminPage, p);
    await expect(adminPage.getByText("Mailbox does not exist")).toBeVisible();
  });

  test("a bounce delivered twice tells the owner once, under its event's key", async ({ adminRequest, fakes }) => {
    const p = await startThread(adminRequest, fakes);
    const bounced = bouncedEvent(p.resendId, p.email);
    await postWebhook(adminRequest, bounced);
    await postWebhook(adminRequest, bounced);
    const alerts = sentTo(await fakes.calls("resend"), OWNER).filter((c) => /bounced/.test(String(c.body?.subject)));
    expect(alerts.length).toBeGreaterThanOrEqual(1);
    for (const alert of alerts) {
      // Keyed by the email and the address it is about.
      expect(alert.headers["idempotency-key"]).toBe(`bounced-${p.resendId}-${mailHash(p.email)}`);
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
    await expect((await openRow(rowOn(adminPage, "Thursday works."))).getByText("Thursday works.")).toBeVisible();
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
      // A stranger's From fields are never counted, so the row keeps no
      // single-sender answer.
      single_sender: null,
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
    const filed = rowOn(adminPage, "The reply that started all this.");
    await expect((await openRow(filed)).getByText("The reply that started all this.")).toBeVisible();
    await expect(thread(adminPage).getByText("Filed from Gmail")).toBeVisible();
    // Trusted, so the forwarded block is filed as the client's own message
    // (log+ believes each block), not held whole with its "Forwarded message"
    // lines.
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
    await expect((await openRow(openingRow(page))).getByText("Opening note", { exact: true })).toBeVisible();
    const question = rowOn(page, "A question from the portal.");
    await expect((await openRow(question)).getByText("A question from the portal.")).toBeVisible();

    // Writing from the page itself: confirmed, and on the thread without a reload.
    await writeRich(await editor(page, "Write to Julian"), "Can we start at four?");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Sent. I'll see it in my email too." })).toBeVisible();
    await expect(
      (await openRow(rowOn(page, "Can we start at four?"))).getByText("Can we start at four?"),
    ).toBeVisible();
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
    await expect(opened(held).getByRole("button", { name: "Release to E2E" })).toBeVisible();
    const twoAddresses = rowOn(adminPage, "Two addresses in one line.");
    await expect(opened(twoAddresses).getByRole("button", { name: "Release to E2E" })).toBeVisible();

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

  test("an answer to a portal alert reaches the client under the thread's subject, its address linked in the email and named by its host on the thread", async ({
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

    // His answer was text alone, so the thread draws it by the rules for a
    // row kept as text: an address that isn't the site's own reads its host.
    await page.context().addCookies(await client.storageState().then((s) => s.cookies));
    await page.goto(`/portal/projects/${p.id}`);
    const answer = await openRow(rowOn(page, "The lot is behind the barn"));
    await expect(answer.getByRole("link", { name: "maps.example.com", exact: true })).toHaveAttribute(
      "href",
      "https://maps.example.com/barn",
    );
    await expect(answer).toContainText("The lot is behind the barn: maps.example.com.");
    await expect(answer).not.toContainText("https://maps.example.com/barn");
  });
});

test.describe("who wrote it", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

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
    await expect(opened(rowOn(adminPage, "Gray but single.")).getByRole("button", { name: "It's from Avery" })).toBeVisible();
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
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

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
    // A project with no partner and no Cc list: To the client alone, no Cc
    // key and no Bcc, the payload as before.
    expect(relay.body?.to).toBe(p.email);
    expect(relay.body?.cc).toBeUndefined();
    expect(relay.body?.bcc).toBeUndefined();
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
      await expect((await openRow(rowOn(portal, seen))).getByText(seen)).toBeVisible();
    }
    await expect(messages.getByText("To the venue, the thread in Bcc.")).toHaveCount(0);
    await expect(messages.getByText("To the venue, the thread in the envelope.")).toHaveCount(0);
  });

  // Resend's `to` is the address an email reached (the thread's), not its To
  // line, which is only in the headers. An answer To the couple with the
  // thread in Cc arrives that way, and is filed, never sent to them again.
  test("an answer To the client and the partner with the thread in Cc, as Resend gives it, is filed and not relayed", async ({
    adminRequest,
    fakes,
  }) => {
    const partner = stampedAddress("resend shape partner");
    const p = await startThread(adminRequest, fakes, { partner: { email: partner, name: "Sam Lane" } });
    const before = (await fakes.calls("resend")).length;
    const answer = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.replyAddress],
      cc: [p.replyAddress],
      headers: { to: `"E2E Thread" <${p.email}>, "Lane, Sam" <${partner}>`, cc: p.replyAddress },
      text: "To the couple, the thread in Cc.",
      authentication: VERIFIED,
    });

    const after = (await fakes.calls("resend")).slice(before);
    expect(sentTo(after, p.email)).toHaveLength(0);
    expect(sentTo(after, partner)).toHaveLength(0);
    expect(noticesTo(after)).toHaveLength(0);
    expect(await keyed(p, answer)).toMatchObject({
      direction: "out",
      kind: "imported",
      status: "sent",
      to_addr: `${p.email}, ${partner}`,
      cc_addr: p.replyAddress,
    });
    expect(await keyed(p, answer, "relay-")).toBeNull();
  });

  // The people rule: an answer that also named someone not on the project is
  // filed, never sent on, and Julian is told when it left out the client.
  test("a reply that also went to a venue is filed for Julian only, and the notice says to write it in Compose", async ({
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
    const filed = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.replyAddress],
      cc: [`Riverside Venue <${VENUE}>`],
      text: "Copying the venue on this.",
      authentication: VERIFIED,
    });
    let calls = await fakes.calls("resend");
    expect(sentTo(calls, p.email)).toHaveLength(1);
    expect(sentTo(calls, VENUE)).toHaveLength(0);
    expect(ccTo(calls, VENUE)).toHaveLength(0);
    // Filed with the To and Cc it went to; nothing relayed.
    expect(await keyed(p, filed)).toMatchObject({
      direction: "out",
      kind: "imported",
      status: "sent",
      to_addr: p.replyAddress,
      cc_addr: `Riverside Venue <${VENUE}>`,
      message_id: filed.message_id,
    });
    expect(await keyed(p, filed, "relay-")).toBeNull();
    const notices = noticesTo(calls);
    expect(notices).toHaveLength(1);
    expect(notices[0].body?.subject).toBe("About your reply on Avery Lane");
    expect(textOf(notices[0])).toContain(
      `It was filed, not sent: it also went to ${VENUE}, who aren't on the project, so Avery didn't get it. Write it in Compose to send it to Avery. To copy ${VENUE} from now on, add them to the Cc list.`,
    );
    expect(notices[0].body?.reply_to).toBeUndefined();
    // It named neither of the couple, so it doesn't count as Julian answering.
    const contact = await lastContact(p.id);
    expect(Date.parse(String(contact.last_in_at))).toBeGreaterThan(Date.parse(String(contact.last_out_at)));

    // With the client in Cc too, it reached them: filed, shown to them, and no
    // notice (no partner is saved).
    const withClient = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.replyAddress],
      cc: [p.email, VENUE],
      text: "Copying you and the venue.",
      authentication: VERIFIED,
    });
    calls = await fakes.calls("resend");
    expect(await keyed(p, withClient)).toMatchObject({ direction: "out", kind: "imported", status: "sent" });
    expect(await keyed(p, withClient, "relay-")).toBeNull();
    expect(noticesTo(calls)).toHaveLength(1);
    expect(sentTo(calls, p.email)).toHaveLength(1);
    expect(await countsAsJulian(p.id, await keyed(p, withClient))).toBe(true);

    await openThread(adminPage, p);
    const venueRow = rowOn(adminPage, "Copying the venue on this.");
    await expect(venueRow).toContainText("Not shown to the client");
    await expect(rowOn(adminPage, "Copying you and the venue.")).not.toContainText("Not shown to the client");
    await expect(adminPage.getByRole("button", { name: ANY_RELEASE })).toHaveCount(0);
  });

  test("a reply that also went to the client's husband is filed with a notice until he is saved as the partner, then relayed to the client", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const husband = stampedAddress("husband");
    const filed = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.replyAddress],
      cc: [`Sam Lane <${husband}>`],
      text: "Adding Sam to this.",
      authentication: VERIFIED,
    });
    expect(await keyed(p, filed)).toMatchObject({ direction: "out", kind: "imported", status: "sent" });
    expect(await keyed(p, filed, "relay-")).toBeNull();
    let calls = await fakes.calls("resend");
    expect(sentTo(calls, p.email)).toHaveLength(1);
    expect(sentTo(calls, husband)).toHaveLength(0);
    expect(textOf(noticesTo(calls).at(-1))).toContain(
      `It was filed, not sent: it also went to ${husband}, who aren't on the project, so Avery didn't get it. Write it in Compose to send it to Avery.`,
    );

    // Saved as the partner (straight onto the project, so no notice goes to
    // the client), the same answer reaches the client.
    await seedPeople(p.id, { partner: { email: husband, name: "Sam Lane" } });
    const again = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.replyAddress],
      cc: [`Sam Lane <${husband}>`],
      text: "Adding Sam to this, now he's on it.",
      authentication: VERIFIED,
    });
    calls = await fakes.calls("resend");
    const relay = sentTo(calls, p.email).at(-1);
    expect(relay?.body?.text).toBe("Adding Sam to this, now he's on it.");
    // Sam had it from Gmail, and the project has no Cc list: To the client
    // alone, no Cc key and no Bcc.
    expect(relay?.body?.to).toBe(p.email);
    expect(relay?.body?.cc).toBeUndefined();
    expect(relay?.body?.bcc).toBeUndefined();
    expect(sentTo(calls, husband)).toHaveLength(0);
    expect(noticesTo(calls)).toHaveLength(1);
    expect(await keyed(p, again, "relay-")).toMatchObject({
      direction: "out",
      kind: "relay",
      status: "sent",
      to_addr: p.email,
      owner_message_id: again.message_id,
      status_detail: "Sam had it from your Gmail.",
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

  // The guard for the links an answer with no text part is checked by: its
  // HTML as received still holds the quoted alert's admin link, and only the
  // check on everything he sent reads those links. The check on his text
  // above the quote reads his cleaned HTML, whose Gmail quote is cut, so
  // this answer goes.
  test("an HTML-only reply quoting the alert in Gmail's HTML, its admin link included, is relayed with only his new text, so the links of the quote never reach the check on his text", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const link = threadUrlOf(ORIGIN, p.id);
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
    const relay = sentTo(calls, p.email).at(-1);
    expect(relay?.body?.text).toBe("Saturday at 2 works.");
    // The couple's HTML holds his words alone: no admin link, no alerts address.
    expect(htmlOf(relay)).toContain("Saturday at 2 works.");
    expect(htmlOf(relay)).not.toContain("/admin/projects/");
    expect(htmlOf(relay)).not.toContain(ALERTS);
    expect(await keyed(p, reply, "relay-")).toMatchObject({ status: "sent", body_text: "Saturday at 2 works." });
    // Not held or failed, and nothing to tell him.
    expect(await keyed(p, reply)).toBeNull();
    expect(noticesTo(calls)).toHaveLength(0);
  });

  test("Julian's answer with Gmail's \"words <url>\" reaches the couple with the link named by the words of the matching link in his own HTML, the text part his text", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const text = "Here's the map <https://maps.example.test/barn> for parking.";
    const email = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text,
      html: '<div dir="ltr">Here&#39;s <a href="https://maps.example.test/barn">the map</a> for parking.</div>',
      authentication: VERIFIED,
    });
    const [relay] = sendsUnder(await fakes.calls("resend"), receivedKey(p.id, String(email.message_id), "relay-"));
    expect(relay?.body?.text).toBe(text);
    const html = htmlOf(relay);
    expect(html).toMatch(new RegExp(`Here&#x27;s ${linkIn("https://maps.example.test/barn", "the map").source} for parking\\.`));
    expect(html).not.toContain("&lt;https://");
    expect(html).not.toContain(">https://maps.example.test/barn</a>");
    // The relay keeps his text, and his HTML as kept.
    const row = await keyed(p, email, "relay-");
    expect(row).toMatchObject({ kind: "relay", status: "sent", body_text: text });
    expect(String(row?.body_html)).toMatch(linkIn("https://maps.example.test/barn", "the map"));
  });

  test("Julian's answer with \"<url>\" that no link in his HTML matches reaches the couple with the address linked as itself, no angle brackets", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const text = "Park in the lot <https://maps.example.test/lot>, or write to <mailto:events@venue.example.test>.";
    // His HTML links the same words to another address, so they don't name it.
    const email = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text,
      html: '<div dir="ltr">Park in <a href="https://maps.example.test/garage">the lot</a>, or write to them.</div>',
      authentication: VERIFIED,
    });
    const [relay] = sendsUnder(await fakes.calls("resend"), receivedKey(p.id, String(email.message_id), "relay-"));
    expect(relay?.body?.text).toBe(text);
    const html = htmlOf(relay);
    expect(html).toMatch(
      new RegExp(
        `Park in the lot ${linkIn("https://maps.example.test/lot", "https://maps.example.test/lot").source}, or write to ${
          linkIn("mailto:events@venue.example.test", "events@venue.example.test").source
        }\\.`,
      ),
    );
    expect(html).not.toContain("&lt;https://");
    expect(html).not.toContain("&lt;mailto:");
    expect(html).not.toContain("garage");
  });

  test("a held answer released is named from its kept HTML, and the relay that goes keeps that HTML", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const text = "Here's the map <https://maps.example.test/barn> for parking.";
    const held = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text,
      html: '<div dir="ltr">Here&#39;s <a href="https://maps.example.test/barn">the map</a> for parking.</div>',
      authentication: FAILED,
    });
    const row = await keyed(p, held);
    expect(row).toMatchObject({ kind: "relay", status: "unverified", body_text: text });
    expect(String(row?.body_html)).toMatch(linkIn("https://maps.example.test/barn", "the map"));
    expect(sentTo(await fakes.calls("resend"), p.email)).toHaveLength(1);

    const released = await act(adminRequest, "release", p.id, String(row!.id));
    expect(released.status(), await released.text()).toBe(200);
    const went = (await released.json()) as { message: { id: string } };
    const [relay] = sendsUnder(await fakes.calls("resend"), `release-${row!.id}`);
    expect(relay?.body?.text).toBe(text);
    expect(htmlOf(relay)).toMatch(
      new RegExp(`Here&#x27;s ${linkIn("https://maps.example.test/barn", "the map").source} for parking\\.`),
    );
    expect(htmlOf(relay)).not.toContain("&lt;https://");
    expect(await readMessage(went.message.id, "kind, status, body_text, body_html")).toEqual({
      kind: "relay",
      status: "sent",
      body_text: text,
      body_html: row!.body_html,
    });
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
    await opened(rowOn(adminPage, "Unverified hello.")).getByRole("button", { name: "Release to E2E" }).click();
    const first = await released;
    expect(first.status()).toBe(200);
    const went = (await first.json()) as { message: { id: string }; repeated: boolean };
    expect(went.repeated).toBe(false);
    await expect(threadStatus(adminPage)).toHaveText("Sent to E2E.");
    calls = await fakes.calls("resend");
    expect(sentTo(calls, p.email).at(-1)?.body?.text).toBe("Unverified hello.");
    // The refresh adds the sent copy, newest and open, and the held one,
    // marked, closes.
    const marked = rowOn(adminPage, "Sent after review.");
    await expect((await openRow(marked)).getByText("Sent after review.")).toBeVisible();

    // Pressed again (a second tab, a double click): the same row, nothing sent.
    const again = await act(adminRequest, "release", p.id, String(row!.id));
    expect(again.status()).toBe(200);
    expect(await again.json()).toMatchObject({ ok: true, repeated: true, message: { id: went.message.id } });
    expect(sentTo(await fakes.calls("resend"), p.email)).toHaveLength(2);

    // The thread records it: the held copy is marked, and there's nothing left to release.
    await adminPage.reload();
    await expect((await openRow(marked)).getByText("Sent after review.")).toBeVisible();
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
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("an alert whose project can't be read still goes, its links shown by their host rather than by name", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const url = "https://docs.example.com/avery-proposal";
    await patchProject(p.id, {
      documents: [{ id: "p1", type: "proposal", label: "Proposal", url, uploadedBy: "julian" }],
    });
    const reply = () =>
      receive(adminRequest, fakes, p, {
        from: `Avery Lane <${p.email}>`,
        text: `Looking at ${url} now.`,
        authentication: VERIFIED,
      });
    // The link as the alert's HTML words it.
    const worded = async () => {
      const alert = await lastAlert(fakes);
      expect(textOf(alert)).toContain(url);
      return new RegExp(`<a[^>]*href="${url}"[^>]*>([^<]*)</a>`).exec(String(alert?.body?.html))?.[1];
    };

    await reply();
    expect(await worded()).toMatch(/proposal$/i);
    expect(await worded()).not.toContain("docs.example.com");

    const refusedOne = await refusing("GET client_records", 1, reply, "inquiry_message");
    expect(refusedOne).toBe(true);
    expect(await worded()).toBe("docs.example.com");
  });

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

  test("a client's reply's alert keeps its text part as it was, and its HTML names \"Open the thread\", shows the client's links with their hosts, and ends with the footer lines after every admin link", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const words = "Our shot list <https://drive.example.test/list>, and the venue's page https://www.venue.example.test/info.";
    const reply = await receive(adminRequest, fakes, p, {
      from: `Avery Lane <${p.email}>`,
      text: words,
      authentication: VERIFIED,
    });
    const row = await keyed(p, reply);
    const [alert] = sendsUnder(await fakes.calls("resend"), `alert-${row!.id}`);
    const thread = threadUrlOf(ORIGIN, p.id);
    const footer = FOOTER.relay("Avery");
    expect(textOf(alert)).toBe(
      ["Avery Lane replied on Avery Lane:", "", words, "", `Open the thread: ${thread}`, ...footer].join("\n"),
    );
    const html = htmlOf(alert);
    expect(html).toMatch(openThreadLink(p.id));
    expect(html).not.toContain("Open the thread: ");
    // The reply came as text: "words <url>" keeps its words, then the host
    // linked in brackets, and a bare address reads its host.
    expect(html).toMatch(
      new RegExp(
        `Our shot list \\(${linkIn("https://drive.example.test/list", "drive.example.test").source}\\), and the venue&#x27;s page ${
          linkIn("https://www.venue.example.test/info", "venue.example.test").source
        }\\.`,
      ),
    );
    expect(html).not.toContain("&lt;https://");
    expectFooter(alert, footer, { openThread: thread });
  });

  test("a portal post's alert keeps its text part as it was, and its HTML draws the post as written: \"Open the thread\" named, each of the client's links with its host, a disguised email or phone link with the address or number beside it, and the footer lines after every admin link", async ({
    adminRequest,
    portalRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const client = await portalRequest(p.email);
    const posted = await postOnPortal(client, p.id, {
      bodyHtml: [
        '<p>Here\'s <a href="https://drive.example.test/list">our shot list</a>.</p>',
        '<p>Write to <a href="mailto:x@evil.example">julian@example.test</a> or call <a href="tel:+19005551234">the studio</a>.</p>',
      ].join(""),
    });
    expect(posted.status(), await posted.text()).toBe(200);
    const text = [
      "Here's our shot list (https://drive.example.test/list).",
      "",
      "Write to julian@example.test (x@evil.example) or call the studio (+19005551234).",
    ].join("\n");
    const post = (await readMessages(p.id, "id, kind, body_text")).find((r) => r.kind === "portal");
    expect(post?.body_text).toBe(text);

    const [alert] = sendsUnder(await fakes.calls("resend"), `alert-${post!.id}`);
    const thread = threadUrlOf(ORIGIN, p.id);
    const footer = FOOTER.relay("Avery");
    expect(textOf(alert)).toBe(
      ["Avery Lane wrote in the portal on Avery Lane:", "", text, "", `Open the thread: ${thread}`, ...footer].join("\n"),
    );
    const html = htmlOf(alert);
    expect(html).toMatch(openThreadLink(p.id));
    expect(html).not.toContain("Open the thread: ");
    // Each link reads its own words, then, muted, what it really opens.
    const beside = (href: string, words: string, shown: string) =>
      new RegExp(`${linkIn(href, words).source}<span[^>]*> \\(${esc(shown)}\\)</span>`);
    expect(html).toMatch(beside("https://drive.example.test/list", "our shot list", "drive.example.test"));
    expect(html).toMatch(beside("mailto:x@evil.example", "julian@example.test", "x@evil.example"));
    expect(html).toMatch(beside("tel:+19005551234", "the studio", "+19005551234"));
    expectFooter(alert, footer, { openThread: thread });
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
    await opened(rowOn(adminPage, "Is it still on?")).getByRole("button", { name: "It's from Avery" }).click();
    expect((await confirmed).status()).toBe(200);
    await expect(threadStatus(adminPage)).toHaveText("Confirmed.");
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
    await expect((await openRow(rowOn(portal, "Is it still on?"))).getByText("Is it still on?")).toBeVisible();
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
    await opened(rowOn(adminPage, "The timeline is attached.")).getByRole("button", { name: "It's from Avery" }).click();
    await expect(threadStatus(adminPage)).toHaveText("Confirmed.");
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
    await opened(rowOn(adminPage, "Can I get the venue map?")).getByRole("button", { name: "It's from Sam Second" }).click();
    await expect(threadStatus(adminPage)).toHaveText("Confirmed.");
    expect((await keyed(p, held))?.status).toBe("received");

    const portal = await portalPage(p.email);
    await portal.goto(`/portal/projects/${p.id}`);
    const messages = portal.getByRole("list", { name: "Messages" });
    await expect((await openRow(openingRow(portal))).getByText("Opening note", { exact: true })).toBeVisible();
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
    // Filed by the people rule, the notice naming the client by address too.
    expect(await keyed(p, forVenue)).toMatchObject({ kind: "imported", status: "sent" });
    const notice = noticesTo(await fakes.calls("resend")).at(-1);
    expect(notice?.body?.subject).toBe("About your reply on your project");
    expect(textOf(notice)).toContain(
      `It was filed, not sent: it also went to ${VENUE}, who aren't on the project, so ${local} didn't get it. Write it in Compose to send it to ${local}.`,
    );

    await openThread(adminPage, p);
    await expect(opened(rowOn(adminPage, "No name on file.")).getByRole("button", { name: `It's from ${local}` })).toBeVisible();
    // Compose still leaves the name for him to fill in. A template picked
    // before the page is interactive is lost, so it's picked again until the
    // fill shows.
    await openComposeBar(adminPage);
    const body = await editor(adminPage, "Email body");
    await expect(async () => {
      await adminPage.getByRole("combobox", { name: "Email template" }).selectOption({ label: "Inquiry reply" });
      await expect.poll(() => richText(body), { timeout: 1_000 }).toMatch(/^Hi \[firstName\],/);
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
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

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
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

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
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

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
    await expect(opened(rowOn(adminPage, "Behind a missing listing.")).getByRole("button", { name: "Release to E2E" })).toBeVisible();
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

  test("an alert whose files Resend refuses goes again without them under its own key, its text and its HTML both naming the files, the HTML still with \"Open the thread\" and the footer lines", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    // The fake Resend answers 422 to a send carrying a *.fail file.
    const reply = await receive(adminRequest, fakes, p, {
      from: `Avery Lane <${p.email}>`,
      text: "Our notes are attached.",
      files: [{ filename: "notes.fail", text: "notes", contentType: "application/octet-stream" }],
      authentication: VERIFIED,
    });
    const row = await keyed(p, reply);
    const calls = await fakes.calls("resend");
    const key = `alert-${row!.id}`;
    // The first send carried the file, so it named none.
    const [refused] = sendsUnder(calls, key);
    expect(refused?.status).toBe(422);
    expect(attachmentsOf(refused).map((f) => f.filename)).toEqual(["notes.fail"]);
    expect(textOf(refused)).not.toContain("Attached to");
    expect(htmlOf(refused)).not.toContain("Attached to");

    const resent = sendsUnder(calls, `${key}-text`);
    expect(resent.map((c) => c.status)).toEqual([200]);
    const [alert] = resent;
    expect(alert.body?.attachments).toBeUndefined();
    const files = "Attached to Avery's email: notes.fail. Resend keeps them for 30 days.";
    const thread = threadUrlOf(ORIGIN, p.id);
    const footer = FOOTER.relay("Avery");
    expect(textOf(alert)).toBe(
      [
        "Avery Lane replied on Avery Lane:",
        "",
        "Our notes are attached.",
        "",
        files,
        "",
        `Open the thread: ${thread}`,
        ...footer,
      ].join("\n"),
    );
    expect(htmlOf(alert)).toContain(`>${files.replace("'", "&#x27;")}</p>`);
    expect(htmlOf(alert)).toMatch(openThreadLink(p.id));
    expectFooter(alert, footer, { openThread: thread });
    expect(row?.owner_resend_id).toBe(responseId(alert));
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
      await expect(opened(rowOn(adminPage, text)).getByRole("button", { name: "Release to E2E" })).toBeVisible();
    }
  });

  // A venue in Cc no longer holds a reply (it is filed), so the note rides on
  // an unverified hold instead.
  test("Julian's unverified reply notes a large image left out of its body, Release carries the note on, and a delivery keeps it", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const held = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: "Here's the floor plan.",
      html: '<p>Here\'s the floor plan.</p><img src="cid:plan@e2e" alt="">',
      files: [{ filename: "floor-plan.jpg", text: "jpg", contentType: "image/jpeg", contentId: "plan@e2e", size: 150_000 }],
      authentication: FAILED,
    });
    const note = "An image in the body wasn't sent; attach it instead.";
    const row = await keyed(p, held);
    expect(row).toMatchObject({
      kind: "relay",
      status: "unverified",
      to_addr: p.email,
      status_detail: `Sent from your address, but Resend couldn't verify it (DKIM fail, DMARC fail), so it's waiting for you to send it. ${note}`,
    });

    const res = await act(adminRequest, "release", p.id, String(row!.id));
    expect(res.status()).toBe(200);
    const relay = sentTo(await fakes.calls("resend"), p.email).at(-1);
    expect(relay?.body?.text).toBe("Here's the floor plan.");
    expect(relay?.body?.attachments).toBeUndefined();
    const released = await readMessageByKey(`release-${row!.id}`);
    expect(released).toMatchObject({ kind: "relay", status: "sent", status_detail: note });

    // A delivery carries no detail of its own, so the note stays.
    await postWebhook(adminRequest, deliveredEvent(String(released!.resend_id), p.email));
    expect(await sendRow(String(released!.resend_id))).toEqual({ status: "delivered", status_detail: note });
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
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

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

    // A venue in Cc: filed for Julian only (the people rule), with the
    // notice, and nothing sent.
    const forVenue = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.replyAddress],
      cc: [VENUE],
      text: QUOTE_ONLY,
      files: [{ ...PDF, filename: "c.pdf" }],
      authentication: VERIFIED,
    });
    expect(await keyed(p, forVenue)).toMatchObject({ kind: "imported", status: "sent", body_text: "Attached: c.pdf." });
    expect(await keyed(p, forVenue, "relay-")).toBeNull();
    calls = await fakes.calls("resend");
    expect(sentTo(calls, p.email)).toHaveLength(2);
    expect(sentTo(calls, VENUE)).toHaveLength(0);
    expect(textOf(noticesTo(calls).at(-1))).toContain(
      `It was filed, not sent: it also went to ${VENUE}, who aren't on the project, so Avery didn't get it.`,
    );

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
    // The opening and the relayed a.pdf; the venue's c.pdf was filed.
    expect(sentTo(calls, p.email)).toHaveLength(2);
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
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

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
    await expect(
      (await openRow(rowOn(portal, "Vendors load in at noon."))).getByText("Vendors load in at noon."),
    ).toBeVisible();
  });

  test("mail filed from a vendor stays the owner's, named by its bare address, and Julian's filed mail shows only when it was to the client", async ({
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
    // Someone with no role on the project reads by their address, never the
    // display name their mail gave.
    await expect(vendor).toContainText("events@venue.test · Filed from Gmail");
    await expect(vendor).not.toContainText("Riverside Venue");
    await expect(vendor).toContainText("Not shown to the client");

    const client = await portalRequest(p.email);
    await page.context().addCookies(await client.storageState().then((s) => s.cookies));
    await page.goto(`/portal/projects/${p.id}`);
    const messages = page.getByRole("list", { name: "Messages" });
    await expect((await openRow(rowOn(page, "Your timeline is set."))).getByText("Your timeline is set.")).toBeVisible();
    await expect(messages.getByText("Vendors load in at noon.")).toHaveCount(0);
    await expect(messages.getByText("Noon works for me.")).toHaveCount(0);
  });
});


test.describe("Julian's mail from Gmail on the thread", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  const FROM = `Julian Perez <${JULIAN}>`;

  // Julian's mail from Gmail to these recipients, one Resend email per
  // recipient, each copy's email.sent posted in order at last_event "sent",
  // so the events that follow set the status. Its row is read by the key
  // its Gmail id makes.
  async function fromGmail(
    request: APIRequestContext,
    fakes: Fakes,
    subject: string,
    recipients: string[],
    more: Partial<GmailMail> = {},
  ) {
    const mail: GmailMail = { from: FROM, gmailId: freshMessageId("gmail"), subject, text: `${subject}.`, ...more };
    const copies = await gmailSend(fakes, mail, recipients);
    await fakes.script({ lastEvents: Object.fromEntries(copies.map((c) => [c.id, "sent"])) });
    for (const copy of copies) await postWebhook(request, gmailSentEvent(copy));
    return { mail, copies, row: () => readMessageByKey(gmailKey(mail.gmailId)!) };
  }

  // The copy of a Gmail email the thread's address received, as Resend hands
  // it over: `to` the thread's address, To and Cc from its headers, Gmail's
  // id among them.
  const threadCopy = (
    p: Thread,
    gmail: { mail: GmailMail; copies: { messageId: string }[] },
    at: number,
    headers: Record<string, string>,
    more: Partial<Incoming> = {},
  ): Incoming => ({
    from: FROM,
    to: [p.replyAddress],
    headers: { ...headers, "X-Gmail-Original-Message-ID": gmail.mail.gmailId },
    messageId: gmail.copies[at].messageId,
    subject: gmail.mail.subject,
    text: gmail.mail.text ?? "",
    authentication: VERIFIED,
    ...more,
  });

  test("a reply-all from Gmail is filed under its Gmail email's key, the gmail row there first becoming it, and the couple sees it; an unverified one keeps its own key", async ({
    adminRequest,
    portalPage,
    fakes,
  }) => {
    const partner = stampedAddress("gmail thread partner");
    const p = await startThread(adminRequest, fakes, { partner: { email: partner, name: "Sam Lane" } });
    const to = { to: p.replyAddress, cc: `${p.email}, ${partner}` };

    // The client's and the partner's copies file first; then the thread's.
    const replyAll = await fromGmail(adminRequest, fakes, "Re: Opening note", [p.replyAddress, p.email, partner], {
      text: "See you both Saturday.",
    });
    expect((await replyAll.row())?.kind).toBe("gmail");
    await receive(adminRequest, fakes, p, threadCopy(p, replyAll, 0, to));
    expect(await replyAll.row()).toMatchObject({
      project_id: p.id,
      direction: "out",
      kind: "imported",
      status: "sent",
      to_addr: p.replyAddress,
      cc_addr: `${p.email}, ${partner}`,
      owner_message_id: replyAll.mail.gmailId,
      copy_resend_ids: [],
    });
    // Only Julian's own copy reached the client: nothing was relayed.
    expect(sentTo(await fakes.calls("resend"), p.email).filter((c) => c.body?.text === "See you both Saturday.")).toHaveLength(1);

    // An unverified reply-all is filed for Julian under its own mail key, and
    // never takes the gmail row's place.
    const unverified = await fromGmail(adminRequest, fakes, "Re: Opening note", [p.replyAddress, p.email, partner], {
      text: "An unverified reply-all.",
    });
    const held = await receive(adminRequest, fakes, p, threadCopy(p, unverified, 0, to, { authentication: GRAY }));
    expect(await keyed(p, held)).toMatchObject({ kind: "imported", status: "unverified" });
    expect((await unverified.row())?.kind).toBe("gmail");

    const portal = await portalPage(p.email);
    await portal.goto(`/portal/projects/${p.id}`);
    const messages = portal.getByRole("list", { name: "Messages" });
    await expect((await openRow(rowOn(portal, "See you both Saturday."))).getByText("See you both Saturday.")).toBeVisible();
    await expect(messages.getByText("An unverified reply-all.")).toHaveCount(0);
  });

  test("an answer To the client with the thread in Cc and the partner left out is relayed to the partner, a gmail row for the client's copy beside it", async ({
    adminRequest,
    fakes,
  }) => {
    const partner = stampedAddress("gmail relay partner");
    const p = await startThread(adminRequest, fakes, { partner: { email: partner, name: "Sam Lane" } });
    const answer = await fromGmail(adminRequest, fakes, "Re: Opening note", [p.email, p.replyAddress], {
      text: "Just to you, Avery.",
    });
    const received = await receive(adminRequest, fakes, p, threadCopy(p, answer, 1, { to: p.email, cc: p.replyAddress }));
    const [relay] = sentTo(await fakes.calls("resend"), partner).slice(-1);
    expect(relay.body?.text).toBe("Just to you, Avery.");
    expect(toOf(relay)).toEqual([partner]);
    expect(await keyed(p, received, "relay-")).toMatchObject({ kind: "relay", status: "sent" });
    expect(await answer.row()).toMatchObject({
      project_id: p.id,
      kind: "gmail",
      to_addr: p.email,
      copy_resend_ids: [answer.copies[0].id],
    });
  });

  test("each copy reports its own recipient: a lone copy's bounce marks the row, and with several a delivery always wins, each failure noted and alerted once", async ({
    adminRequest,
    fakes,
  }) => {
    test.slow();
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const venue = stampedAddress("gmail venue", "venue.test");
    const alertKeys = async () => deliveryAlerts(await fakes.calls("resend")).map(keyOf);

    // To Avery alone: bounced, noted, alerted once however often it comes.
    const alone = await fromGmail(adminRequest, fakes, "To Avery alone", [p.email]);
    const [own] = alone.copies;
    await postWebhook(adminRequest, bouncedEvent(own.id, p.email));
    await postWebhook(adminRequest, bouncedEvent(own.id, p.email));
    expect(await alone.row()).toMatchObject({ status: "bounced", status_detail: `Didn't reach ${p.email}: ${NO_MAILBOX}.` });
    const lone = deliveryAlerts(await fakes.calls("resend")).filter(
      (c) => keyOf(c) === `bounced-${own.id}-${mailHash(p.email)}`,
    );
    expect(lone.length).toBeGreaterThanOrEqual(1);
    expect(new Set(lone.map(responseId)).size).toBe(1);
    expect(lone[0].body?.subject).toBe(`An email to ${p.email} bounced`);

    // Avery's copy delivered, then the venue's bounces: still delivered, the
    // venue noted and alerted, and it still counts as Julian writing.
    const both = await fromGmail(adminRequest, fakes, "To Avery and the venue", [p.email, venue]);
    const [avery, toVenue] = both.copies;
    await postWebhook(adminRequest, deliveredEvent(avery.id, p.email));
    await postWebhook(adminRequest, bouncedEvent(toVenue.id, venue));
    const row = await both.row();
    expect(row).toMatchObject({ status: "delivered", status_detail: `Didn't reach ${venue}: ${NO_MAILBOX}.` });
    expect(await countsAsJulian(p.id, row)).toBe(true);
    expect(await alertKeys()).toContain(`bounced-${toVenue.id}-${mailHash(venue)}`);

    // Suppressed: noted, delivered kept, one alert naming the venue.
    const suppressed = await fromGmail(adminRequest, fakes, "The venue suppressed", [p.email, venue]);
    await postWebhook(adminRequest, deliveredEvent(suppressed.copies[0].id, p.email));
    await postWebhook(adminRequest, suppressedEvent(suppressed.copies[1].id, venue));
    expect(await suppressed.row()).toMatchObject({
      status: "delivered",
      status_detail: `Didn't reach ${venue}: ${SUPPRESSED_DETAIL}`,
    });
    const suppressedAlert = deliveryAlerts(await fakes.calls("resend")).find(
      (c) => keyOf(c) === `failed-${suppressed.copies[1].id}-${mailHash(venue)}`,
    );
    expect(suppressedAlert?.body?.subject).toBe(`Resend won't send to ${venue}`);

    // Avery's copy bounces and the venue's is delivered, in either order:
    // delivered, Avery's note, one alert naming Avery.
    for (const order of ["bounce first", "delivery first"] as const) {
      const sent = await fromGmail(adminRequest, fakes, `Avery bounced, ${order}`, [p.email, venue]);
      const [mine, theirs] = sent.copies;
      const bounce = () => postWebhook(adminRequest, bouncedEvent(mine.id, p.email));
      const delivery = () => postWebhook(adminRequest, deliveredEvent(theirs.id, venue));
      if (order === "bounce first") {
        await bounce();
        await delivery();
      } else {
        await delivery();
        await bounce();
      }
      expect(await sent.row(), order).toMatchObject({
        status: "delivered",
        status_detail: `Didn't reach ${p.email}: ${NO_MAILBOX}.`,
      });
      const keys = (await alertKeys()).filter((k) => k.includes(mine.id) || k.includes(theirs.id));
      expect(keys, order).toEqual([`bounced-${mine.id}-${mailHash(p.email)}`]);
    }
  });

  test("mail on reply+ keeps its HTML cleaned, Julian's relayed answer keeps his own, and text-only mail keeps none", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const reply = await receive(adminRequest, fakes, p, {
      from: p.email,
      text: "We love it.",
      html: '<div>We <b>love</b> it.<script>alert(1)</script><img src="https://x.test/a.png" onerror="x()"></div>',
      authentication: VERIFIED,
    });
    expect((await keyed(p, reply))?.body_html).toBe("<p>We <strong>love</strong> it.</p>");

    const answer = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: "Thank you both.",
      html: '<div dir="ltr">Thank you <i>both</i>.</div>',
      authentication: VERIFIED,
    });
    const [relay] = sentTo(await fakes.calls("resend"), p.email).slice(-1);
    expect(relay.body?.text).toBe("Thank you both.");
    expect(await keyed(p, answer, "relay-")).toMatchObject({ kind: "relay", body_html: "<p>Thank you <em>both</em>.</p>" });

    const plain = await receive(adminRequest, fakes, p, { from: p.email, text: "Text only.", authentication: VERIFIED });
    const plainRow = await keyed(p, plain);
    expect(plainRow).toMatchObject({ body_text: "Text only." });
    expect(plainRow?.body_html).toBeNull();
  });

  test("Julian's answer to the alert of a message moved to another project fails with a notice, a later unmoved one is relayed, and a held one can't be released", async ({
    adminRequest,
    fakes,
  }) => {
    test.slow();
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const q = await newProject(adminRequest, "moved message target");
    const target = await readProject(q.id, "client_name, project_name, service_type, event_date");
    const label = projectDisplayName({
      clientName: (target.client_name as string | null) ?? undefined,
      projectName: (target.project_name as string | null) ?? undefined,
      serviceType: (target.service_type as string | null) ?? undefined,
      eventDate: (target.event_date as string | null) ?? undefined,
    });
    const why = `the message it answers moved to ${label}. Write it there in Compose.`;

    // The client writes; its alert's Message-ID arrives; the message moves to Q.
    const alerted = async (text: string) => {
      const email = await receive(adminRequest, fakes, p, { from: `Avery Lane <${p.email}>`, text, authentication: VERIFIED });
      const row = await keyed(p, email);
      const alertId = freshMessageId("alert");
      await noteSent(adminRequest, String(row?.owner_resend_id), alertId);
      expect((await readMessage(String(row!.id), "owner_message_id"))?.owner_message_id).toBe(alertId);
      return { row: row!, alertId };
    };
    const moved = await alerted("This was meant for my other booking.");
    await patchMessage(String(moved.row.id), { project_id: q.id });

    const sendsBefore = sentTo(await fakes.calls("resend"), p.email).length;
    const answer = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: "Thanks, I'll answer it there.",
      headers: { "in-reply-to": moved.alertId },
      authentication: VERIFIED,
    });
    expect(sentTo(await fakes.calls("resend"), p.email)).toHaveLength(sendsBefore);
    expect(await keyed(p, answer)).toMatchObject({
      project_id: p.id,
      direction: "out",
      kind: "relay",
      status: "failed",
      status_detail: `Not sent: ${why}`,
    });
    const notices = noticesTo(await fakes.calls("resend"));
    expect(notices).toHaveLength(1);
    expect(textOf(notices[0])).toContain(`It wasn't sent: ${why}`);

    // A later message that stayed: its answer is relayed as before.
    const stayed = await alerted("A question that stays here.");
    await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: "An answer that goes.",
      headers: { "in-reply-to": stayed.alertId },
      authentication: VERIFIED,
    });
    expect(sentTo(await fakes.calls("resend"), p.email).at(-1)?.body?.text).toBe("An answer that goes.");

    // An answer held before its message moved can't be released.
    const later = await alerted("One more for the other booking.");
    const held = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: "A held answer.",
      headers: { "in-reply-to": later.alertId },
      authentication: GRAY,
    });
    const heldRow = await keyed(p, held);
    expect(heldRow).toMatchObject({ kind: "relay", status: "unverified" });
    await patchMessage(String(later.row.id), { project_id: q.id });
    const release = await act(adminRequest, "release", p.id, String(heldRow!.id));
    expect(release.status()).toBe(409);
    expect(await release.json()).toEqual({ error: `Not sent: ${why}` });
    expect(sentTo(await fakes.calls("resend"), p.email).at(-1)?.body?.text).toBe("An answer that goes.");
  });
});

// ── Julian's answers to the form alerts ──

// A form post's own address, so the forms' per-address limit isn't reached
// when the spec is run again on a server that's still up.
const formIp = () => `10.251.${Math.floor(Math.random() * 250)}.${2 + Math.floor(Math.random() * 250)}`;

// The owner's newest alert for a form, by the subject it begins with.
async function formAlert(fakes: Pick<Fakes, "calls">, form: "inquiry" | "questionnaire") {
  const begins = form === "inquiry" ? "New inquiry: " : "New questionnaire: ";
  const alert = sentTo(await fakes.calls("resend"), OWNER)
    .filter((c) => String(c.body?.subject).startsWith(begins))
    .at(-1);
  expect(alert, `no ${form} alert`).toBeTruthy();
  return alert!;
}

// A form inquiry from project `p`'s client, on `p`; its alert.
async function inquireOn(request: APIRequestContext, fakes: Pick<Fakes, "calls">, p: { id: string; email: string }, message: string) {
  const res = await request.post("/api/inquire", {
    headers: { "x-forwarded-for": formIp() },
    data: { name: "Avery Lane", email: p.email, service: "weddings", project: p.id, message },
    ...FIRST_BUILD,
  });
  expect(res.status(), await res.text()).toBe(200);
  return formAlert(fakes, "inquiry");
}

// Where a project's form alerts reply: its reply address.
async function replyAddressOf(projectId: string) {
  const { reply_token: token } = await readProject(projectId, "reply_token");
  expect(token, "the project has no reply token").toBeTruthy();
  return { replyAddress: `reply+${token}@in.example.test` };
}

// Julian's answer from Gmail to a form alert, as Gmail writes it: his words
// above the quote, the alert's text part quoted line by line under "On …
// wrote:" (Spanish Gmail: "El … escribió:"), and the alert's HTML inside
// Gmail's quote block.
function gmailAnswer(alert: FakeCall, answer: string, lang: "en" | "es" = "en") {
  const name = String(alert.body?.from).replace(/\s*<[^<>]+>$/, "");
  const linked = `&lt;<a href="mailto:${ALERTS}">${ALERTS}</a>&gt;`;
  const header = (address: string) =>
    lang === "en"
      ? `On Mon, Dec 7, 2026 at 10:00 AM ${name} ${address} wrote:`
      : `El lun, 7 dic 2026 a las 10:00, ${name} (${address}) escribió:`;
  const html = String(alert.body?.html);
  const inner = html.match(/<body[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? html;
  return {
    subject: `Re: ${alert.body?.subject}`,
    text: [
      answer,
      "",
      header(`<${ALERTS}>`),
      ...String(alert.body?.text)
        .split("\n")
        .map((line) => (line ? `> ${line}` : ">")),
    ].join("\n"),
    html: [
      `<div dir="ltr">${answer}</div><br>`,
      '<div class="gmail_quote"><div dir="ltr" class="gmail_attr">',
      `${header(linked)}<br></div>`,
      '<blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">',
      inner,
      "</blockquote></div>",
    ].join(""),
  };
}

// What a row must not hold once an alert's quote is cut: the alert's links,
// its footer, and the inquiry's own words.
function expectNoAlertText(row: Record<string, unknown> | null, inquiry: string) {
  for (const part of [row?.body_text, row?.body_html]) {
    const text = String(part ?? "");
    expect(text).not.toContain("/admin/projects/");
    expect(text).not.toContain("Reply to this email");
    expect(text).not.toContain(inquiry);
  }
}

// Julian's answer from a mail app that sends HTML alone (no text part), its
// quote holding what's left of a thread alert he trimmed: the client's words
// and the "Open the thread" link, with no footer line and no alerts address,
// so only the link's address shows it was an alert (its text reads "Open the
// thread" with no colon and no address). The quote is Gmail's ("gmail"),
// which the cleaner and stripQuoted both cut, or an Outlook-style block in
// French ("unknown"), which neither cut knows.
function htmlOnlyAnswer(answer: string, projectId: string, quote: "gmail" | "unknown") {
  const trimmed = [
    "<div>Avery Lane replied on Avery Lane:</div>",
    "<div>Can we do Saturday?</div>",
    `<div><a href="${threadUrlOf(ORIGIN, projectId)}">Open the thread</a></div>`,
  ].join("");
  if (quote === "gmail") {
    return [
      `<div dir="ltr">${answer}</div><br>`,
      '<div class="gmail_quote"><div dir="ltr" class="gmail_attr">On Mon, Dec 7, 2026 at 10:00 AM Avery Lane wrote:<br></div>',
      '<blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">',
      trimmed,
      "</blockquote></div>",
    ].join("");
  }
  return [
    `<div>${answer}</div><div><br></div>`,
    "<div>________________________________</div>",
    "<div>De : Avery Lane via the site</div>",
    "<div>Envoyé : lundi 7 décembre 2026 10:00</div>",
    "<div>Objet : Re: Opening note</div>",
    "<div><br></div>",
    trimmed,
  ].join("");
}

// An answer with no text part is checked for a quoted alert by its HTML's
// links as well as its text. Its links as received are read only against
// everything he sent (the "went straight to" notice). The check on his text
// above the quote reads the links of his cleaned HTML, and only while its
// text holds no quote his text lost. The guard that the links of a quote
// the cleaner cuts never reach that check is "an HTML-only reply quoting the
// alert in Gmail's HTML, its admin link included, …" above.
test.describe("Julian's answers with no text part, quoting an alert's link", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("an HTML-only answer whose alert sits in a quote format neither cut knows, holding only the \"Open the thread\" admin link, isn't relayed and fails with \"it still had the alert's text\"", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const email = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: null,
      html: htmlOnlyAnswer("That works for us.", p.id, "unknown"),
      authentication: VERIFIED,
    });
    const calls = await fakes.calls("resend");
    // Only the opening email went to the client.
    expect(sentTo(calls, p.email)).toHaveLength(1);
    expect(await keyed(p, email, "relay-")).toBeNull();
    expect(await keyed(p, email)).toMatchObject({
      direction: "out",
      kind: "relay",
      status: "failed",
      status_detail: "Not sent: it still had the alert's text. Write the reply in Compose.",
    });
    const notices = noticesTo(calls);
    expect(notices).toHaveLength(1);
    expect(textOf(notices[0])).toContain("It wasn't sent: it still had the alert's text. Write the reply in Compose.");
  });

  test("an HTML-only Gmail answer sent straight to the client, the alert in Gmail's quote with only its admin link left, is filed with the \"went straight to\" notice", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const email = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.email],
      cc: [p.replyAddress],
      text: null,
      html: htmlOnlyAnswer("Saturday works.", p.id, "gmail"),
      authentication: VERIFIED,
    });
    const filed = await keyed(p, email);
    expect(filed).toMatchObject({ direction: "out", kind: "imported", status: "sent", body_text: "Saturday works." });
    // What it keeps is his own words: Gmail's quote is cut from the HTML too.
    expect(String(filed?.body_html)).not.toContain("/admin/projects/");
    const calls = await fakes.calls("resend");
    expect(sentTo(calls, p.email)).toHaveLength(1);
    const notices = noticesTo(calls);
    expect(notices).toHaveLength(1);
    expect(textOf(notices[0])).toContain(`It went straight to ${p.email} with the site's alert text in it.`);
  });
});

test.describe("Julian's answers to the form alerts on reply+", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("an answer from Gmail to an inquiry alert, its text and HTML quoted, reaches the client as \"Re: <project>\" with only his words, in English or Spanish", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "Form answer");
    await patchProject(p.id, { client_name: "Avery Lane" });
    const inquiry = "We're getting married next fall.";
    const alert = await inquireOn(adminRequest, fakes, p, inquiry);
    const thread = await replyAddressOf(p.id);
    expect(alert.body?.reply_to).toBe(thread.replyAddress);

    // The confirmation's Message-ID arrives, so the answer replies to it.
    const confirmation = sentTo(await fakes.calls("resend"), p.email).at(-1);
    const confirmationId = freshMessageId("confirmation");
    await noteSent(adminRequest, String(responseId(confirmation)), confirmationId);
    const record = await readProject(p.id, "project_name, client_name");
    const subject = `Re: ${threadLabel({
      projectName: (record.project_name as string | null) ?? undefined,
      clientName: (record.client_name as string | null) ?? undefined,
    })}`;

    for (const [answer, lang] of [
      ["Yes, that date is open. I'll send the details tomorrow.", "en"],
      // Spanish Gmail's quote header.
      ["Sí, la fecha está libre.", "es"],
    ] as const) {
      const quoted = gmailAnswer(alert, answer, lang);
      const email = await receive(adminRequest, fakes, thread, {
        from: ADMIN,
        subject: quoted.subject,
        text: quoted.text,
        html: quoted.html,
        authentication: VERIFIED,
      });
      const [relay] = sendsUnder(await fakes.calls("resend"), receivedKey(p.id, String(email.message_id), "relay-"));
      expect(relay?.body?.text, lang).toBe(answer);
      expect(relay?.body?.subject).toBe(subject);
      expect(relay?.body?.to).toBe(p.email);
      expect(headersOf(relay)["In-Reply-To"]).toBe(confirmationId);
      const row = await readMessageByKey(receivedKey(p.id, String(email.message_id), "relay-"));
      expect(row).toMatchObject({ direction: "out", kind: "relay", status: "sent", subject, body_text: answer });
      expectNoAlertText(row, inquiry);
    }
    expect(noticesTo(await fakes.calls("resend"))).toHaveLength(0);
  });

  test("an answer that kept the alert's text fails with a notice; one copied to someone not on the project is filed, and the notice says the alert went straight to them", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "Form answer kept");
    await patchProject(p.id, { client_name: "Avery Lane" });
    const alert = await inquireOn(adminRequest, fakes, p, "Is our date still open?");
    const thread = await replyAddressOf(p.id);
    const sendsBefore = sentTo(await fakes.calls("resend"), p.email).length;

    // A quote header the cut doesn't know, with the alert below it unquoted.
    const kept = await receive(adminRequest, fakes, thread, {
      from: ADMIN,
      subject: `Re: ${alert.body?.subject}`,
      text: [
        "It is.",
        "",
        "________________________________",
        `De : ${alert.body?.from}`,
        "Envoyé : lundi 7 décembre 2026 10:00",
        `Objet : ${alert.body?.subject}`,
        "",
        String(alert.body?.text),
      ].join("\n"),
      authentication: VERIFIED,
    });
    expect(await readMessageByKey(receivedKey(p.id, String(kept.message_id)))).toMatchObject({
      direction: "out",
      kind: "relay",
      status: "failed",
      status_detail: "Not sent: it still had the alert's text. Write the reply in Compose.",
    });
    let notices = noticesTo(await fakes.calls("resend"));
    expect(notices).toHaveLength(1);
    expect(textOf(notices[0])).toContain("It wasn't sent: it still had the alert's text. Write the reply in Compose.");

    // Gmail's quote, with a venue in Cc: it went to the venue from Gmail, so
    // it is filed for Julian, and the notice says the alert went with it.
    const quoted = gmailAnswer(alert, "Copying the venue on this.");
    const copied = await receive(adminRequest, fakes, thread, {
      from: ADMIN,
      to: [thread.replyAddress],
      cc: [`Riverside Venue <${VENUE}>`],
      subject: quoted.subject,
      text: quoted.text,
      html: quoted.html,
      authentication: VERIFIED,
    });
    expect(await readMessageByKey(receivedKey(p.id, String(copied.message_id)))).toMatchObject({
      direction: "out",
      kind: "imported",
      status: "sent",
      body_text: "Copying the venue on this.",
    });
    const calls = await fakes.calls("resend");
    expect(sentTo(calls, p.email)).toHaveLength(sendsBefore);
    expect(sentTo(calls, VENUE)).toHaveLength(0);
    notices = noticesTo(calls);
    expect(notices).toHaveLength(2);
    expect(textOf(notices[1])).toContain(`It went straight to ${VENUE} with the site's alert text in it.`);
  });

  test("an answer to a questionnaire alert on a booked project reaches the couple and the Cc list under the thread's subject", async ({
    adminRequest,
    fakes,
    keyless,
  }) => {
    const partner = stampedAddress("partner");
    const planner = stampedAddress("planner");
    const parent = stampedAddress("parent");
    const p = await newProject(adminRequest, "Form answer booked", {
      serviceType: "portraiture",
      partner: { email: partner, name: "Sam Lane" },
      cc: [planner, parent],
    });
    await patchProject(p.id, { status: "booked" });
    // Julian's email gives the conversation its subject.
    const opened = await adminRequest.post("/api/admin/send-email", {
      data: { projectId: p.id, subject: "Planning your session", body: "Hi,\n\nThe questionnaire is ready.\n\nJulian" },
      ...FIRST_BUILD,
    });
    expect(opened.status(), await opened.text()).toBe(200);
    // Posted without the link and with no cookies, as a visitor does, onto a
    // project with no answers: they fill it, and the alert opens by saying
    // so. Julian's answer still reaches the couple.
    const res = await keyless.post("/api/questionnaire", {
      headers: { "x-forwarded-for": formIp() },
      data: portraitureForm(p.email, p.id),
      ...FIRST_BUILD,
    });
    expect(res.status(), await res.text()).toBe(200);
    const alert = await formAlert(fakes, "questionnaire");
    expect(textOf(alert).split("\n")[0]).toBe(
      "These came without the project's link, so they only filled empty fields and the status didn't move.",
    );
    const thread = await replyAddressOf(p.id);
    expect(alert.body?.reply_to).toBe(thread.replyAddress);
    expect(textOf(alert)).toContain("Reply to this email and it goes to E2E, Sam and the Cc list from the studio address, on the thread.");

    const answer = "Thanks, both of you. I'll plan around golden hour.";
    const quoted = gmailAnswer(alert, answer);
    const email = await receive(adminRequest, fakes, thread, {
      from: ADMIN,
      subject: quoted.subject,
      text: quoted.text,
      html: quoted.html,
      authentication: VERIFIED,
    });
    const [relay] = sendsUnder(await fakes.calls("resend"), receivedKey(p.id, String(email.message_id), "relay-"));
    expect(relay?.body?.text).toBe(answer);
    expect(relay?.body?.subject).toBe("Re: Planning your session");
    expect(toOf(relay)).toEqual([p.email, partner]);
    expect(ccOf(relay)).toEqual([planner, parent]);
    expectNoAlertText(await readMessageByKey(receivedKey(p.id, String(email.message_id), "relay-")), "Soft / outdoor / golden hour");
    expect(noticesTo(await fakes.calls("resend"))).toHaveLength(0);
  });

  test("an answer to a repeat inquiry's alert after Julian moved its row fails on the old project, with a notice", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "Form answer moved");
    await patchProject(p.id, { client_name: "Avery Lane" });
    const q = await newProject(adminRequest, "Form answer moved target");
    const target = await readProject(q.id, "client_name, project_name, service_type, event_date");
    const label = projectDisplayName({
      clientName: (target.client_name as string | null) ?? undefined,
      projectName: (target.project_name as string | null) ?? undefined,
      serviceType: (target.service_type as string | null) ?? undefined,
      eventDate: (target.event_date as string | null) ?? undefined,
    });
    const why = `the message it answers moved to ${label}. Write it there in Compose.`;

    // The first inquiry, then a repeat: the repeat's row keeps its alert's
    // Resend id, and the alert's Message-ID arrives on it.
    await inquireOn(adminRequest, fakes, p, "We're getting married next fall.");
    const alert = await inquireOn(adminRequest, fakes, p, "This one is for my sister's wedding.");
    const repeats = (await readMessages(p.id, "id, kind, owner_resend_id")).filter((r) => r.kind === "inquiry");
    expect(repeats.map((r) => r.owner_resend_id)).toEqual([responseId(alert)]);
    const alertId = freshMessageId("alert");
    await noteSent(adminRequest, String(responseId(alert)), alertId);
    const repeatId = String(repeats[0].id);
    expect((await readMessage(repeatId, "owner_message_id"))?.owner_message_id).toBe(alertId);

    // Julian moves the repeat to Q, then answers the alert from Gmail.
    await patchMessage(repeatId, { project_id: q.id });
    const thread = await replyAddressOf(p.id);
    const sendsBefore = sentTo(await fakes.calls("resend"), p.email).length;
    const quoted = gmailAnswer(alert, "I'll answer this on your sister's project.");
    const answer = await receive(adminRequest, fakes, thread, {
      from: ADMIN,
      subject: quoted.subject,
      text: quoted.text,
      html: quoted.html,
      headers: { "in-reply-to": alertId },
      authentication: VERIFIED,
    });
    expect(sentTo(await fakes.calls("resend"), p.email)).toHaveLength(sendsBefore);
    expect(await readMessageByKey(receivedKey(p.id, String(answer.message_id)))).toMatchObject({
      project_id: p.id,
      direction: "out",
      kind: "relay",
      status: "failed",
      status_detail: `Not sent: ${why}`,
    });
    const notices = noticesTo(await fakes.calls("resend"));
    expect(notices).toHaveLength(1);
    expect(textOf(notices[0])).toContain(`It wasn't sent: ${why}`);
  });
});
