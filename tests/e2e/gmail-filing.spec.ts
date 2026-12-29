import type { APIRequestContext } from "@playwright/test";
import {
  test,
  expect,
  gmailSend,
  gmailSentEvent,
  hasTestStore,
  type FakeCall,
  type GmailCopy,
  type GmailMail,
} from "./support/fixtures";
import {
  addMessage,
  newProject,
  patchMessage,
  patchProject,
  readMessageByKey,
  readMessages,
  stampedAddress,
  testStore,
} from "./support/test-store";
import {
  ALERTS,
  ADMIN,
  deliveryEvent,
  freshMessageId,
  headersOf,
  JULIAN,
  noteSent,
  noticesTo,
  OWNER,
  postWebhook,
  receive,
  receivedEvent,
  receivedKey,
  recipientsOf,
  seedEmailInquiry,
  sentTo,
  startThread,
  VERIFIED,
} from "./support/inbound";
import { newBooking } from "./support/bookings";
import { GMAIL_AUTOMATIC_DETAIL, gmailKey } from "../../src/lib/email/gmail-match";
import { mailHash, mailKey } from "../../src/lib/email/inbound";
import { visibleToClient } from "../../src/lib/message-visibility";

// Julian's mail from Gmail as julian@, which Resend's SMTP makes one email per
// recipient (a "copy"), filed from each copy's email.sent event as one gmail
// row (src/lib/email/gmail-filing.ts). Each Gmail email is seeded as its
// copies: one POST to the fake's /emails per recipient (From julian@, no
// tags, the same X-Gmail-Original-Message-ID), so the get answers each, then
// a signed email.sent per copy in the order a test names. A copy to a reply+
// or log+ address is received there too, as Resend hands it over. The row is
// read by the key its Gmail id makes. Partners, Cc lists and other people are
// stamped per run.

const FROM = `Julian Perez <${JULIAN}>`;

// The text and HTML of a Gmail answer above its quote, a sign-in link in
// the quote.
const SIGN_IN = "https://julianperezphotography.com/portal/verify?token=abc123def456";
const QUOTED_TEXT = `See you Saturday.\n\nJulian\n\nOn Tue, Avery wrote:\n> Sign in here: ${SIGN_IN}\n`;
const QUOTED_HTML = `<div dir="ltr">See you <b>Saturday</b>.<div><br></div><div>Julian</div></div><br><div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">On Tue, Avery wrote:<br></div><blockquote class="gmail_quote">Sign in here: <a href="${SIGN_IN}">link</a></blockquote></div>`;

// A Gmail email of Julian's with a fresh Gmail id.
const mail = (subject: string, more: Partial<GmailMail> = {}): GmailMail => ({
  from: FROM,
  gmailId: freshMessageId("gmail"),
  subject,
  text: `${subject}, from Gmail.`,
  ...more,
});

// The row a Gmail email's copies file as, by its Gmail id.
const rowOf = (gmailId: string, columns = "*") => readMessageByKey(gmailKey(gmailId)!, columns);

// Posts a copy's email.sent, as Resend sends it.
const fileCopy = (request: APIRequestContext, copy: GmailCopy, status = 200) =>
  postWebhook(request, gmailSentEvent(copy), status);

// The gets the fake Resend answered for these copies.
const getsFor = (calls: FakeCall[], copies: GmailCopy[]) =>
  calls.filter((c) => c.method === "GET" && copies.some((copy) => c.path === `/emails/${copy.id}`));

// A copy's bounce, as Resend sends it: From julian@, its one recipient.
const bouncedCopy = (copy: GmailCopy, message = "Mailbox does not exist") =>
  deliveryEvent(
    "email.bounced",
    copy.id,
    { from: copy.from, subject: copy.subject, message_id: copy.messageId, bounce: { message, type: "Permanent", subType: "General" } },
    copy.to,
  );

// The alerts a delivery event sent the owner, by key.
const deliveryAlerts = (calls: FakeCall[]) =>
  sentTo(calls, OWNER).filter((c) => /^(bounced|complained|failed|suppressed)-/.test(String(c.headers["idempotency-key"])));

// A forwarded block as Gmail writes it: the minute it was sent, by the clock of
// Julian's Gmail.
const forwardedBlock = (m: { from: string; subject: string; sentAt: string; body: string; to: string }) => {
  const at = (options: Intl.DateTimeFormatOptions) =>
    new Date(m.sentAt).toLocaleString("en-US", { timeZone: "America/New_York", ...options });
  const day = at({ weekday: "short", month: "short", day: "numeric", year: "numeric" });
  const time = at({ hour: "numeric", minute: "2-digit" });
  return `---------- Forwarded message ---------\nFrom: ${m.from}\nDate: ${day} at ${time}\nSubject: ${m.subject}\nTo: ${m.to}\n\n${m.body}\n`;
};

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

test.describe("Julian's mail from Gmail", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("a send To the client is one gmail row, only his, with its text and cleaned HTML and no quote", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "gmail one copy");
    const sent = mail("Your timeline", { text: QUOTED_TEXT, html: QUOTED_HTML });
    const [copy] = await gmailSend(fakes, sent, [`E2E Gmail One Copy <${p.email}>`]);
    await fakes.script({ lastEvents: { [copy.id]: "sent" } });
    await fileCopy(adminRequest, copy);

    const row = await rowOf(sent.gmailId);
    expect(row).toMatchObject({
      project_id: p.id,
      direction: "out",
      channel: "email",
      kind: "gmail",
      status: "sent",
      resend_id: null,
      message_id: copy.messageId,
      owner_message_id: sent.gmailId,
      from_addr: FROM,
      to_addr: p.email,
      cc_addr: null,
      subject: "Your timeline",
      copy_resend_ids: [copy.id],
      copy_message_ids: [copy.messageId],
      body_text: "See you Saturday.\n\nJulian",
    });
    const html = String(row?.body_html);
    expect(html).toContain("See you <strong>Saturday</strong>.");
    expect(html).not.toContain("gmail_quote");
    expect(html).not.toContain("On Tue");
    expect(html).not.toContain("abc123def456");
    expect(getsFor(await fakes.calls("resend"), [copy])).toHaveLength(1);
  });

  test("To, Cc and Bcc on one project are one row with every copy, whatever their order, and a copy after the row is never read", async ({
    adminRequest,
    fakes,
  }) => {
    test.slow();
    const partner = stampedAddress("gmail cc partner");
    const planner = stampedAddress("gmail cc planner");
    const p = await newProject(adminRequest, "gmail three copies", { partner: { email: partner }, cc: [planner] });

    // The partner's copy first, then the client's and the planner's at once.
    const first = mail("Three of you");
    const copies = await gmailSend(fakes, first, [p.email, partner, planner]);
    await fileCopy(adminRequest, copies[1]);
    await Promise.all([fileCopy(adminRequest, copies[0]), fileCopy(adminRequest, copies[2])]);
    const row = await rowOf(first.gmailId);
    expect(row?.kind).toBe("gmail");
    expect(row?.project_id).toBe(p.id);
    expect([...(row?.copy_resend_ids as string[])].sort()).toEqual(copies.map((c) => c.id).sort());
    expect([...(row?.copy_message_ids as string[])].sort()).toEqual(copies.map((c) => c.messageId).sort());
    expect(recipientsOf(row?.to_addr).sort()).toEqual([p.email, partner, planner].sort());
    // Only the copy that filed the row was read.
    expect(getsFor(await fakes.calls("resend"), copies).map((c) => c.path)).toEqual([`/emails/${copies[1].id}`]);

    // Three copies at once, before any row: still one row with all three.
    const second = mail("All at once");
    const together = await gmailSend(fakes, second, [p.email, partner, planner]);
    await Promise.all(together.map((copy) => fileCopy(adminRequest, copy)));
    const one = await rowOf(second.gmailId);
    expect([...(one?.copy_resend_ids as string[])].sort()).toEqual(together.map((c) => c.id).sort());
    expect(recipientsOf(one?.to_addr).sort()).toEqual([p.email, partner, planner].sort());
    const rows = (await readMessages(p.id, "owner_message_id")).filter((r) => r.owner_message_id === second.gmailId);
    expect(rows).toHaveLength(1);
  });

  test("a copy's event again changes nothing, and Julian's own copy is added with no address, its events changing nothing", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "gmail own copy");
    const sent = mail("A copy to myself");
    const [client, own] = await gmailSend(fakes, sent, [p.email, OWNER]);
    await fakes.script({ lastEvents: { [client.id]: "sent", [own.id]: "sent" } });
    await fileCopy(adminRequest, client);
    await fileCopy(adminRequest, own);
    await fileCopy(adminRequest, client);
    await fileCopy(adminRequest, own);

    const row = await rowOf(sent.gmailId);
    expect(row).toMatchObject({ to_addr: p.email, status: "sent", copy_resend_ids: [client.id, own.id] });
    expect(getsFor(await fakes.calls("resend"), [client, own])).toHaveLength(1);

    // Julian's own copy delivered: the row still waits on the client's.
    await postWebhook(adminRequest, deliveryEvent("email.delivered", own.id, { from: FROM }, own.to));
    expect((await rowOf(sent.gmailId, "status"))?.status).toBe("sent");
    await postWebhook(adminRequest, deliveryEvent("email.delivered", client.id, { from: FROM }, client.to));
    expect((await rowOf(sent.gmailId, "status"))?.status).toBe("delivered");
  });

  test("a tagged send, the email check's, and an untagged send with no Gmail id are never read or filed", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "gmail not gmail");
    const site = mail("A Compose send");
    const check = mail("The email check");
    const [siteCopy] = await gmailSend(fakes, site, [p.email]);
    const [checkCopy] = await gmailSend(fakes, check, [p.email]);
    const tagged = (copy: GmailCopy, value: string) => {
      const event = gmailSentEvent(copy);
      return { ...event, data: { ...event.data, tags: { sent_by: value } } };
    };
    await postWebhook(adminRequest, tagged(siteCopy, "site"));
    await postWebhook(adminRequest, tagged(checkCopy, "check"));

    // An API send from before the tag: no Gmail id in its headers.
    const untaggedId = await fakes.sent({ from: FROM, to: [p.email], subject: "Before the tag", text: "Old." });
    const untagged: GmailCopy = {
      id: untaggedId,
      to: p.email,
      from: FROM,
      subject: "Before the tag",
      messageId: `<${untaggedId}@email.amazonses.com>`,
      headers: {},
    };
    await fileCopy(adminRequest, untagged);

    expect(getsFor(await fakes.calls("resend"), [siteCopy, checkCopy, untagged])).toHaveLength(0);
    expect(await rowOf(site.gmailId)).toBeNull();
    expect(await rowOf(check.gmailId)).toBeNull();
    expect((await readMessages(p.id, "kind")).filter((r) => r.kind === "gmail")).toHaveLength(0);
  });

  test("to a venue and the client, the venue's copy first: it writes nothing, and the client's files the row", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "gmail venue first");
    const venue = stampedAddress("gmail venue", "venue.test");
    const sent = mail("Load-in times");
    const [toVenue, toClient] = await gmailSend(fakes, sent, [venue, p.email]);
    await fileCopy(adminRequest, toVenue);
    expect(await rowOf(sent.gmailId)).toBeNull();
    await fileCopy(adminRequest, toClient);
    expect(await rowOf(sent.gmailId)).toMatchObject({ project_id: p.id, to_addr: p.email, copy_resend_ids: [toClient.id] });
    expect(getsFor(await fakes.calls("resend"), [toVenue, toClient]).map((c) => c.path)).toEqual([`/emails/${toClient.id}`]);
  });

  test("automatic mail from Julian's Gmail is one dropped row that takes no copies, and stays dropped after its events", async ({
    adminRequest,
    fakes,
  }) => {
    const partner = stampedAddress("gmail auto partner");
    const p = await newProject(adminRequest, "gmail automatic", { partner: { email: partner } });
    const sent = mail("Out of office", { headers: { "Auto-Submitted": "auto-replied" } });
    const [client, other] = await gmailSend(fakes, sent, [p.email, partner]);
    await fileCopy(adminRequest, client);
    await fileCopy(adminRequest, other);
    const row = await rowOf(sent.gmailId);
    expect(row).toMatchObject({
      project_id: p.id,
      kind: "gmail",
      status: "dropped",
      status_detail: GMAIL_AUTOMATIC_DETAIL,
      copy_resend_ids: [],
      copy_message_ids: [],
    });

    await postWebhook(adminRequest, deliveryEvent("email.delivered", client.id, { from: FROM }, client.to));
    await postWebhook(adminRequest, bouncedCopy(other));
    expect((await rowOf(sent.gmailId, "status"))?.status).toBe("dropped");
    expect(deliveryAlerts(await fakes.calls("resend"))).toHaveLength(0);
  });

  test("mail from anyone else, or to nobody on a project, is never read or filed", async ({ adminRequest, fakes }) => {
    const p = await newProject(adminRequest, "gmail nobody");
    const photographer = stampedAddress("gmail second");
    const added = await adminRequest.post("/api/admin/collaborators", {
      data: { action: "add", projectId: p.id, email: photographer, name: "Sam Second", sendInvite: false },
    });
    expect(added.status(), await added.text()).toBe(200);

    const sends: [GmailMail, string][] = [
      [mail("From the alerts address", { from: `Julian Perez Photography <${ALERTS}>` }), p.email],
      [mail("From someone else", { from: "Someone <someone@example.org>" }), p.email],
      [mail("To a vendor"), stampedAddress("gmail vendor", "vendor.test")],
      [mail("To my own address"), ADMIN],
      [mail("To the second photographer"), photographer],
      [mail("The vacation responder"), "srs0=AbCd=XY=gmail.com=avery@julianperezphotography.com"],
    ];
    const copies: GmailCopy[] = [];
    for (const [sent, to] of sends) {
      const [copy] = await gmailSend(fakes, sent, [to]);
      copies.push(copy);
      await fileCopy(adminRequest, copy);
      expect(await rowOf(sent.gmailId)).toBeNull();
    }
    expect(getsFor(await fakes.calls("resend"), copies)).toHaveLength(0);
  });

  test("Resend's get is asked again while busy; failing every time answers 500 so Resend retries; a 404 is let go", async ({
    adminRequest,
    fakes,
  }) => {
    test.slow();
    const p = await newProject(adminRequest, "gmail get");

    // 500 twice, then the email.
    const twice = mail("Busy twice");
    const [a] = await gmailSend(fakes, twice, [p.email]);
    await fakes.script({ emailGetFailures: 2 });
    await fileCopy(adminRequest, a);
    expect((await rowOf(twice.gmailId))?.kind).toBe("gmail");
    expect(getsFor(await fakes.calls("resend"), [a])).toHaveLength(3);

    // 500 every time: nothing written, and Resend's retry files it.
    const always = mail("Busy every time");
    const [b] = await gmailSend(fakes, always, [p.email]);
    await fakes.script({ emailGetFailures: 3 });
    await fileCopy(adminRequest, b, 500);
    expect(await rowOf(always.gmailId)).toBeNull();
    await fileCopy(adminRequest, b);
    expect((await rowOf(always.gmailId))?.kind).toBe("gmail");

    // 429, then the email.
    const limited = mail("Rate limited");
    const [c] = await gmailSend(fakes, limited, [p.email]);
    await fakes.script({ emailGetStatus: { status: 429, name: "rate_limit_exceeded" } });
    await fileCopy(adminRequest, c);
    expect((await rowOf(limited.gmailId))?.kind).toBe("gmail");
    expect(getsFor(await fakes.calls("resend"), [c])).toHaveLength(2);

    // 404: answered, nothing written.
    const gone = mail("Gone from Resend");
    const [d] = await gmailSend(fakes, gone, [p.email]);
    await fakes.script({ emailGetStatus: { status: 404, name: "not_found" } });
    await fileCopy(adminRequest, d);
    expect(await rowOf(gone.gmailId)).toBeNull();
    expect(getsFor(await fakes.calls("resend"), [d])).toHaveLength(1);
  });

  test("a reply-all from Gmail to the thread, the client and the partner is one filed row, whichever path comes first", async ({
    adminRequest,
    fakes,
  }) => {
    test.slow();
    const partner = stampedAddress("gmail reply-all partner");
    const p = await startThread(adminRequest, fakes, { partner: { email: partner, name: "Sam Lane" } });
    const before = sentTo(await fakes.calls("resend"), p.email).length;

    // The thread's copy as Resend receives it: `to` the reply address, To
    // and Cc from the headers, Gmail's id among them.
    const replyAll = async (order: "thread" | "gmail" | "together", text: string) => {
      const sent = mail("Re: Opening note", { text });
      const copies = await gmailSend(fakes, sent, [p.replyAddress, p.email, partner]);
      const received = () =>
        receive(adminRequest, fakes, p, {
          from: FROM,
          to: [p.replyAddress],
          headers: { to: p.replyAddress, cc: `${p.email}, ${partner}`, "X-Gmail-Original-Message-ID": sent.gmailId },
          messageId: copies[0].messageId,
          text,
          authentication: VERIFIED,
        });
      const events = () => Promise.all(copies.map((copy) => fileCopy(adminRequest, copy)));
      if (order === "thread") {
        await received();
        for (const copy of copies) await fileCopy(adminRequest, copy);
      } else if (order === "gmail") {
        for (const copy of copies) await fileCopy(adminRequest, copy);
        expect((await rowOf(sent.gmailId))?.kind).toBe("gmail");
        await received();
      } else {
        await Promise.all([received(), events()]);
      }
      return { sent, copies };
    };

    for (const order of ["thread", "gmail", "together"] as const) {
      const { sent, copies } = await replyAll(order, `Reply-all, ${order} first.`);
      const rows = (await readMessages(p.id, "*")).filter((r) => r.owner_message_id === sent.gmailId);
      expect(rows, order).toHaveLength(1);
      expect(rows[0], order).toMatchObject({
        direction: "out",
        kind: "imported",
        status: "sent",
        to_addr: p.replyAddress,
        cc_addr: `${p.email}, ${partner}`,
        resend_id: null,
        copy_resend_ids: [],
        body_text: `Reply-all, ${order} first.`,
      });
      // The thread's copy is never read from the sent side.
      expect(getsFor(await fakes.calls("resend"), [copies[0]]), order).toHaveLength(0);
      if (order === "thread") expect(getsFor(await fakes.calls("resend"), copies), order).toHaveLength(0);
      if (order === "gmail") {
        expect(rows[0].copy_message_ids, order).toEqual([copies[1].messageId, copies[2].messageId]);
      }
    }
    // Nothing went to the client from the site: every send to them was one of
    // Julian's own copies.
    const fromSite = sentTo(await fakes.calls("resend"), p.email).filter(
      (c) => !headersOf(c)["X-Gmail-Original-Message-ID"],
    );
    expect(fromSite).toHaveLength(before);
  });

  test("To the client with log+ in Bcc is one filed row, log+ first or the client's copy first", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const filed = async (order: "log" | "gmail") => {
      const sent = mail(`Filed, ${order} first`);
      const [toClient, toLog] = await gmailSend(fakes, sent, [p.email, p.logAddress]);
      const received = () =>
        receive(adminRequest, fakes, p, {
          from: FROM,
          to: [p.logAddress],
          headers: { to: p.email, "X-Gmail-Original-Message-ID": sent.gmailId },
          messageId: toLog.messageId,
          subject: sent.subject,
          text: `Filed, ${order} first.`,
          authentication: VERIFIED,
        });
      if (order === "log") {
        await received();
        await fileCopy(adminRequest, toClient);
        await fileCopy(adminRequest, toLog);
      } else {
        await fileCopy(adminRequest, toClient);
        await fileCopy(adminRequest, toLog);
        await received();
      }
      const rows = (await readMessages(p.id, "*")).filter((r) => r.owner_message_id === sent.gmailId);
      expect(rows, order).toHaveLength(1);
      expect(rows[0], order).toMatchObject({ kind: "imported", status: "sent", to_addr: p.email, copy_resend_ids: [] });
    };
    await filed("log");
    await filed("gmail");
  });

  test("a log+ copy whose To names only the thread takes the gmail row's place without its recipients or Message-ID", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const outsider = stampedAddress("gmail log outsider", "vendor.test");
    const sent = mail("Bcc'd from the filing address");
    const [toClient, toOutsider, toLog] = await gmailSend(fakes, sent, [p.email, outsider, p.logAddress]);

    // The copies to the client and the outsider (both Bcc'd) file the gmail
    // row first, with both as its recipients.
    await fileCopy(adminRequest, toClient);
    await fileCopy(adminRequest, toOutsider);
    const gmail = await rowOf(sent.gmailId);
    expect(gmail?.kind).toBe("gmail");
    expect(recipientsOf(gmail?.to_addr)).toEqual([p.email, outsider]);

    // The log+ copy's headers name only the filing address.
    await receive(adminRequest, fakes, p, {
      from: FROM,
      to: [p.logAddress],
      headers: { to: p.logAddress, "X-Gmail-Original-Message-ID": sent.gmailId },
      messageId: toLog.messageId,
      subject: sent.subject,
      text: "Bcc'd from the filing address.",
      authentication: VERIFIED,
    });
    await fileCopy(adminRequest, toLog);

    const rows = (await readMessages(p.id, "*")).filter((r) => r.owner_message_id === sent.gmailId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "imported",
      to_addr: null,
      cc_addr: null,
      message_id: null,
      resend_id: null,
      copy_resend_ids: [],
      copy_message_ids: [toClient.messageId, toOutsider.messageId],
    });
    // So the couple never sees it: it reached neither of them as far as the
    // received headers say.
    const stored = rows[0] as Record<string, string | null>;
    const asShown = {
      direction: stored.direction,
      channel: stored.channel,
      kind: stored.kind,
      status: stored.status,
      fromAddr: stored.from_addr ?? undefined,
      toAddr: stored.to_addr ?? undefined,
      ccAddr: stored.cc_addr ?? undefined,
    } as Parameters<typeof visibleToClient>[0];
    expect(visibleToClient(asShown, { client: { email: p.email } })).toBe(false);
  });

  test("a reply's own ids name its project first: a Compose send, an alert, an earlier Gmail email's copy, mail to julian@", async ({
    adminRequest,
    fakes,
  }) => {
    test.slow();
    const p = await startThread(adminRequest, fakes);
    // The same client on a project made later, which their copy finds with no ids.
    const later = await newProject(adminRequest, "gmail ids later", { email: p.email });
    // Someone who is only the client of another project.
    const other = await newProject(adminRequest, "gmail ids other");

    const compose = freshMessageId("compose");
    await noteSent(adminRequest, p.resendId, compose);
    const alert = freshMessageId("alert");
    await addMessage(p.id, { direction: "in", kind: "reply", ownerMessageId: alert, body: "Seeded reply." });
    const direct = freshMessageId("direct");
    await addMessage(p.id, { direction: "in", kind: "direct", messageId: direct, body: "Seeded mail to julian@." });

    const placed = async (headers: Record<string, string>, to: string) => {
      const sent = mail("Re: Our plans", { headers });
      const [copy] = await gmailSend(fakes, sent, [to]);
      await fileCopy(adminRequest, copy);
      return { row: await rowOf(sent.gmailId), copy };
    };

    // No ids: the client's project updated last.
    expect((await placed({}, p.email)).row?.project_id).toBe(later.id);
    // In-Reply-To a Compose send on P.
    const first = await placed({ "In-Reply-To": compose }, p.email);
    expect(first.row?.project_id).toBe(p.id);
    // References naming an alert's id, newest last.
    expect((await placed({ References: `${freshMessageId("old")} ${alert}` }, p.email)).row?.project_id).toBe(p.id);
    // References naming a copy of an earlier Gmail email on P.
    expect((await placed({ References: first.copy.messageId }, p.email)).row?.project_id).toBe(p.id);
    // In-Reply-To mail to julian@ on P.
    expect((await placed({ "In-Reply-To": direct }, p.email)).row?.project_id).toBe(p.id);
    // In-Reply-To names P, the recipient the client of another project only.
    expect((await placed({ "In-Reply-To": compose }, other.email)).row?.project_id).toBe(p.id);
  });

  test("a gmail row's Gmail id is in a later Compose's References, and Julian's Gmail answer to it finds its project", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const opening = freshMessageId("compose");
    await noteSent(adminRequest, p.resendId, opening);
    // The same client on a project made later, which a copy with no ids finds.
    await newProject(adminRequest, "gmail own id later", { email: p.email });

    // Filed on P by its In-Reply-To naming the opening send.
    const first = mail("Re: Opening note", { headers: { "In-Reply-To": opening } });
    const [copy] = await gmailSend(fakes, first, [p.email]);
    await fileCopy(adminRequest, copy);
    expect((await rowOf(first.gmailId))?.project_id).toBe(p.id);

    const next = await adminRequest.post("/api/admin/send-email", { data: { projectId: p.id, body: "And one more." } });
    expect(next.status(), await next.text()).toBe(200);
    const [compose] = sentTo(await fakes.calls("resend"), p.email)
      .filter((c) => !headersOf(c)["X-Gmail-Original-Message-ID"])
      .slice(-1);
    expect(String(headersOf(compose).References).split(" ")).toContain(first.gmailId);

    // His Gmail answer to his own Gmail email, the client's later project aside.
    const answer = mail("Re: Opening note", { headers: { "In-Reply-To": first.gmailId } });
    const [again] = await gmailSend(fakes, answer, [p.email]);
    await fileCopy(adminRequest, again);
    expect((await rowOf(answer.gmailId))?.project_id).toBe(p.id);
  });

  // An emailed inquiry's own email is on its thread, so Julian's answer to
  // it from Gmail finds the inquiry by its Message-ID, whichever of the
  // sender's projects a copy with no ids would pick, and answers it.
  test("his Gmail answer to an emailed inquiry's email files on the inquiry over the client's later project, and the inquiry is answered", async ({
    adminRequest,
    fakes,
  }) => {
    const x = await seedEmailInquiry(adminRequest, "gmail emailed inquiry", { sentAt: daysAgo(1) });
    // The same client on a project made later, which a copy with no ids finds.
    const later = await newProject(adminRequest, "gmail emailed inquiry later", { email: x.email });
    const contact = async (id: string) =>
      (await testStore()!.from("client_last_contact").select("last_in_at, last_out_at").eq("project_id", id).maybeSingle())
        .data as { last_in_at: string | null; last_out_at: string | null } | null;
    expect(await contact(x.id)).toMatchObject({ last_in_at: null, last_out_at: null });

    // Under a subject that is no project's thread subject, so only the
    // Message-ID can put it on the inquiry.
    const answer = mail("Re: Our June date", { headers: { "In-Reply-To": x.messageId } });
    const [copy] = await gmailSend(fakes, answer, [x.email]);
    await fileCopy(adminRequest, copy);
    expect(await rowOf(answer.gmailId, "project_id, kind, to_addr")).toEqual({ project_id: x.id, kind: "gmail", to_addr: x.email });
    // It went to the client: the inquiry no longer waits on Today.
    expect((await contact(x.id))?.last_out_at).toBeTruthy();
    expect((await contact(later.id))?.last_out_at ?? null).toBeNull();
  });

  test("with no ids, the client's projects go by the thread subject, else the one updated last", async ({
    adminRequest,
    fakes,
  }) => {
    const older = await newProject(adminRequest, "gmail subject older");
    const newer = await newProject(adminRequest, "gmail subject newer", { email: older.email });
    await patchProject(older.id, { updated_at: daysAgo(3) });
    await addMessage(older.id, { direction: "out", kind: "compose", subject: "Engagement shoot", sentAt: daysAgo(3) });
    await addMessage(newer.id, { direction: "out", kind: "compose", subject: "Wedding day plans", sentAt: daysAgo(1) });

    const matching = mail("Re: Engagement shoot");
    const [a] = await gmailSend(fakes, matching, [older.email]);
    await fileCopy(adminRequest, a);
    expect((await rowOf(matching.gmailId))?.project_id).toBe(older.id);

    const neither = mail("Something else");
    const [b] = await gmailSend(fakes, neither, [older.email]);
    await fileCopy(adminRequest, b);
    expect((await rowOf(neither.gmailId))?.project_id).toBe(newer.id);
  });

  test("a past client, the Cc lists and the partner: where a copy to each files", async ({ adminRequest, fakes }) => {
    test.slow();
    const fileTo = async (to: string, subject = "A note from Gmail") => {
      const sent = mail(subject);
      const [copy] = await gmailSend(fakes, sent, [to]);
      await fileCopy(adminRequest, copy);
      return rowOf(sent.gmailId);
    };

    // Avery's only project is complete, and she is on no list: filed there.
    const past = await newProject(adminRequest, "gmail past client");
    await patchProject(past.id, { status: "complete" });
    expect((await fileTo(past.email))?.project_id).toBe(past.id);

    // Avery's complete project, and Avery on another's open Cc list: the list's.
    const sam = stampedAddress("gmail past partner");
    const p0 = await newProject(adminRequest, "gmail past with list", { partner: { email: sam } });
    await patchProject(p0.id, { status: "complete" });
    const p5 = await newProject(adminRequest, "gmail open list", { cc: [p0.email] });
    expect((await fileTo(p0.email))?.project_id).toBe(p5.id);
    // On two open lists with no subject matching: not filed, and P0 gains nothing.
    await newProject(adminRequest, "gmail open list two", { cc: [p0.email] });
    expect(await fileTo(p0.email, "Unrelated")).toBeNull();
    expect((await readMessages(p0.id, "kind")).filter((r) => r.kind === "gmail")).toHaveLength(0);

    // The partner alone.
    const partner = stampedAddress("gmail partner alone");
    const withPartner = await newProject(adminRequest, "gmail partner alone", { partner: { email: partner } });
    expect((await fileTo(partner))?.project_id).toBe(withPartner.id);

    // A planner on one open list; then on two, by subject; then neither.
    const planner = stampedAddress("gmail planner");
    const pa = await newProject(adminRequest, "gmail planner a", { cc: [planner] });
    expect((await fileTo(planner))?.project_id).toBe(pa.id);
    const pb = await newProject(adminRequest, "gmail planner b", { cc: [planner] });
    await addMessage(pb.id, { direction: "out", kind: "compose", subject: "Venue walkthrough" });
    expect((await fileTo(planner, "Re: Venue walkthrough"))?.project_id).toBe(pb.id);
    expect(await fileTo(planner, "Hello")).toBeNull();
  });

  // Edge row: Julian's Gmail send to the client with no thread ids.
  test("on a booking, a send to the client with no thread ids files on the current session, not the one updated last", async ({
    adminRequest,
    fakes,
  }) => {
    const a = await newProject(adminRequest, "gmail booking current", { eventDate: "2027-03-06" });
    const b = await newProject(adminRequest, "gmail booking later", { email: a.email, eventDate: "2027-09-04" });
    await newBooking(adminRequest, [a, b], "E2E Gmail booking");
    await patchProject(b.id, { updated_at: new Date(Date.now() + 60_000).toISOString() });
    // The later session's own subject doesn't pull it there: the booking's
    // sessions are one candidate.
    await addMessage(b.id, { direction: "out", kind: "compose", subject: "Wedding day plans" });

    const sent = mail("Re: Wedding day plans");
    const [copy] = await gmailSend(fakes, sent, [a.email]);
    await fileCopy(adminRequest, copy);
    expect((await rowOf(sent.gmailId))?.project_id).toBe(a.id);
  });

  // Edge row: the same planner through Gmail filing (Julian's send to them).
  test("a send to a planner on two sessions' Cc lists files on the current one of those two, never the booking's current session", async ({
    adminRequest,
    fakes,
  }) => {
    const planner = stampedAddress("gmail booking planner");
    const a = await newProject(adminRequest, "gmail list delivered", { eventDate: "2027-02-06", cc: [planner] });
    const b = await newProject(adminRequest, "gmail list planning", { email: a.email, eventDate: "2027-06-05", cc: [planner] });
    // The booking's current session, with the planner on no list of it.
    const c = await newProject(adminRequest, "gmail list unlisted", { email: a.email, eventDate: "2027-01-09" });
    await newBooking(adminRequest, [a, b, c], "E2E Gmail list booking");
    await patchProject(a.id, { status: "delivered", updated_at: new Date(Date.now() + 60_000).toISOString() });
    await patchProject(b.id, { status: "planning" });
    await patchProject(c.id, { status: "planning" });

    // No subject matches: two one-offs' lists would be anyone's guess.
    const sent = mail("The floor plan");
    const [copy] = await gmailSend(fakes, sent, [planner]);
    await fileCopy(adminRequest, copy);
    expect((await rowOf(sent.gmailId))?.project_id).toBe(b.id);
  });

  test("a planner on one list and another project's client: the first copy that matches places the row, the other added", async ({
    adminRequest,
    fakes,
  }) => {
    const planner = stampedAddress("gmail first match planner");
    const p = await newProject(adminRequest, "gmail first match list", { cc: [planner] });
    const q = await newProject(adminRequest, "gmail first match client");

    const plannerFirst = mail("Planner first");
    const [toPlanner, toJordan] = await gmailSend(fakes, plannerFirst, [planner, q.email]);
    await fileCopy(adminRequest, toPlanner);
    await fileCopy(adminRequest, toJordan);
    const onP = await rowOf(plannerFirst.gmailId);
    expect(onP?.project_id).toBe(p.id);
    expect(recipientsOf(onP?.to_addr)).toEqual([planner, q.email]);

    const jordanFirst = mail("Jordan first");
    const [jordan, plannerAfter] = await gmailSend(fakes, jordanFirst, [q.email, planner]);
    await fileCopy(adminRequest, jordan);
    await fileCopy(adminRequest, plannerAfter);
    const onQ = await rowOf(jordanFirst.gmailId);
    expect(onQ?.project_id).toBe(q.id);
    expect(recipientsOf(onQ?.to_addr)).toEqual([q.email, planner]);
  });

  test("a copy's bounce before any row holds it files or adds it, then applies once, and its email.sent after writes nothing", async ({
    adminRequest,
    fakes,
  }) => {
    const planner = stampedAddress("gmail bounce planner");
    const p = await newProject(adminRequest, "gmail bounce first", { cc: [planner] });

    // The only copy bounces before its email.sent: the bounce files the row.
    const alone = mail("Bounced before filing");
    const [copy] = await gmailSend(fakes, alone, [p.email]);
    await fakes.script({ lastEvents: { [copy.id]: "bounced" } });
    await postWebhook(adminRequest, bouncedCopy(copy));
    await fileCopy(adminRequest, copy);
    expect(await rowOf(alone.gmailId)).toMatchObject({
      project_id: p.id,
      status: "bounced",
      status_detail: `Didn't reach ${p.email}: Mailbox does not exist.`,
      copy_resend_ids: [copy.id],
    });

    // The planner's copy bounces before its email.sent, on a row already
    // delivered to the client: added, noted, and the row stays delivered.
    const two = mail("The planner bounced");
    const [client, toPlanner] = await gmailSend(fakes, two, [p.email, planner]);
    await fileCopy(adminRequest, client);
    await postWebhook(adminRequest, bouncedCopy(toPlanner));
    await fileCopy(adminRequest, toPlanner);
    expect(await rowOf(two.gmailId)).toMatchObject({
      status: "delivered",
      status_detail: `Didn't reach ${planner}: Mailbox does not exist.`,
      copy_resend_ids: [client.id, toPlanner.id],
    });
    expect(recipientsOf((await rowOf(two.gmailId))?.to_addr)).toEqual([p.email, planner]);

    const alerts = deliveryAlerts(await fakes.calls("resend"));
    expect(alerts.map((c) => c.headers["idempotency-key"])).toEqual([
      `bounced-${copy.id}-${mailHash(p.email)}`,
      `bounced-${toPlanner.id}-${mailHash(planner)}`,
    ]);
    expect(alerts.map((c) => c.body?.subject)).toEqual([`An email to ${p.email} bounced`, `An email to ${planner} bounced`]);
  });

  test("a copy's bounce while its own email.sent writes the row is still noted once and alerted once", async ({
    adminRequest,
    fakes,
  }) => {
    test.slow();
    const p = await newProject(adminRequest, "gmail bounce race");
    const sent = mail("Bounced meanwhile");
    const [copy] = await gmailSend(fakes, sent, [p.email]);

    // The bounce carries the copy's headers, as its email.sent does, so its
    // get comes after it found no row. The fake holds that get while the row
    // the copy's email.sent writes goes in, so the bounce's own insert meets
    // a row that holds the copy already.
    await fakes.script({ emailGetDelayMs: 4000, lastEvents: { [copy.id]: "sent" } });
    const bounce = bouncedCopy(copy);
    const posted = postWebhook(adminRequest, {
      ...bounce,
      data: { ...bounce.data, headers: gmailSentEvent(copy).data.headers },
    });
    await expect
      .poll(async () => getsFor(await fakes.calls("resend"), [copy]).length, { intervals: [50] })
      .toBe(1);
    await addMessage(p.id, {
      direction: "out",
      kind: "gmail",
      fromAddr: FROM,
      toAddr: p.email,
      subject: sent.subject,
      messageId: copy.messageId,
      ownerMessageId: sent.gmailId,
      idempotencyKey: gmailKey(sent.gmailId)!,
      copyResendIds: [copy.id],
      copyMessageIds: [copy.messageId],
    });
    await posted;
    await fakes.script({ emailGetDelayMs: 0 });

    expect(await rowOf(sent.gmailId)).toMatchObject({
      status: "bounced",
      status_detail: `Didn't reach ${p.email}: Mailbox does not exist.`,
      copy_resend_ids: [copy.id],
    });
    expect(deliveryAlerts(await fakes.calls("resend")).map((c) => c.headers["idempotency-key"])).toEqual([
      `bounced-${copy.id}-${mailHash(p.email)}`,
    ]);

    // Its email.sent after it writes nothing and reads nothing.
    await fileCopy(adminRequest, copy);
    expect(getsFor(await fakes.calls("resend"), [copy])).toHaveLength(1);
    const rows = (await readMessages(p.id, "owner_message_id")).filter((r) => r.owner_message_id === sent.gmailId);
    expect(rows).toHaveLength(1);
  });

  test("a delivery that came before the row: the row starts delivered from Resend's last_event", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "gmail delivered first");
    const sent = mail("Delivered first");
    const [copy] = await gmailSend(fakes, sent, [p.email]);
    await postWebhook(adminRequest, deliveryEvent("email.delivered", copy.id, { from: FROM }, copy.to));
    expect(await rowOf(sent.gmailId)).toBeNull();
    await fileCopy(adminRequest, copy);
    expect((await rowOf(sent.gmailId, "status"))?.status).toBe("delivered");
  });

  // ── One email to two projects' threads ──

  // A thread address's copy of one of Julian's Gmail emails, as Resend hands
  // it over: `to` the one address it reached, every recipient only in its
  // headers.
  const received = (
    request: APIRequestContext,
    fakes: Parameters<typeof receive>[1],
    sent: GmailMail,
    copy: GmailCopy,
    headers: Record<string, string>,
    more: Partial<Parameters<typeof receive>[3]> = {},
  ) =>
    receive(request, fakes, { replyAddress: copy.to }, {
      from: FROM,
      headers: { ...headers, "X-Gmail-Original-Message-ID": sent.gmailId },
      messageId: copy.messageId,
      subject: sent.subject,
      text: sent.text,
      authentication: VERIFIED,
      ...more,
    });

  // A project's own row for a Gmail email another project's row stands for.
  const ownRow = (projectId: string, gmailId: string) => readMessageByKey(mailKey(projectId, mailHash(gmailId)!));

  // What the site sent these addresses, Julian's own copies left out.
  const siteSends = async (fakes: { calls: (p: "resend") => Promise<FakeCall[]> }, addresses: string[]) =>
    (await fakes.calls("resend")).filter(
      (c) =>
        c.method === "POST" &&
        !headersOf(c)["X-Gmail-Original-Message-ID"] &&
        recipientsOf([c.body?.to, c.body?.cc].flat()).some((a) => addresses.includes(a)),
    );

  test("an email to two projects' threads is a row on each, relayed by neither, and an answer to it goes to the project it names", async ({
    adminRequest,
    portalPage,
    fakes,
  }) => {
    test.slow();
    const a = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const b = await startThread(adminRequest, fakes, { clientName: "Robin Cole" });
    const before = (await siteSends(fakes, [a.email, b.email])).length;
    const sent = mail("The same note", { text: "The same note to both." });
    const [toA, toB] = await gmailSend(fakes, sent, [a.replyAddress, b.replyAddress]);
    const headers = { to: a.replyAddress, cc: b.replyAddress };
    const first = await received(adminRequest, fakes, sent, toA, headers, { createdAt: daysAgo(1) });
    await received(adminRequest, fakes, sent, toB, headers);

    expect(await rowOf(sent.gmailId)).toMatchObject({ project_id: a.id, kind: "imported", status: "sent" });
    expect(await ownRow(b.id, sent.gmailId)).toMatchObject({
      project_id: b.id,
      direction: "out",
      kind: "imported",
      status: "sent",
      body_text: "The same note to both.",
      owner_message_id: null,
    });
    // Nobody was sent it: each project's notice says to write it there.
    expect(await siteSends(fakes, [a.email, b.email])).toHaveLength(before);
    const notices = noticesTo(await fakes.calls("resend")).map((c) => String(c.body?.text));
    expect(notices).toHaveLength(2);
    for (const [i, name] of [[0, "Avery"], [1, "Robin"]] as const) {
      expect(notices[i]).toContain(
        `It was filed, not sent: it also went to another project's thread, so ${name} didn't get it. Write it in Compose to send it to ${name}.`,
      );
      expect(notices[i]).not.toContain("Cc list");
    }
    // Neither couple sees it, nor the other's thread.
    for (const p of [a, b]) {
      const portal = await portalPage(p.email);
      await portal.goto(`/portal/projects/${p.id}`);
      await expect(portal.getByRole("list", { name: "Messages" })).toBeVisible();
      await expect(portal.getByText("The same note to both.")).toHaveCount(0);
    }

    // Both deliveries again, and log+ copies beside them, add nothing.
    const count = async () => [(await readMessages(a.id, "id")).length, (await readMessages(b.id, "id")).length];
    const rows = await count();
    await postWebhook(adminRequest, receivedEvent(first));
    const [, logB] = await gmailSend(fakes, sent, [a.logAddress, b.logAddress]);
    await received(adminRequest, fakes, sent, logB, headers);
    expect(await count()).toEqual(rows);

    // His answer to that email on the second project's thread goes to its
    // client: the message isn't on another project, it's on this one too. The
    // sign-ins above were emails to them as well.
    const sofar = (await siteSends(fakes, [a.email, b.email])).length;
    await receive(adminRequest, fakes, b, {
      from: FROM,
      headers: { to: b.replyAddress, "in-reply-to": sent.gmailId },
      text: "And one more thing, Robin.",
      authentication: VERIFIED,
    });
    expect((await siteSends(fakes, [b.email])).at(-1)?.body?.text).toBe("And one more thing, Robin.");
    expect(await siteSends(fakes, [a.email, b.email])).toHaveLength(sofar + 1);
  });

  test("a row filed on a project and moved off it isn't filed there again when its delivery comes twice", async ({
    adminRequest,
    fakes,
  }) => {
    const a = await startThread(adminRequest, fakes);
    const b = await newProject(adminRequest, "gmail moved row");
    const sent = mail("Filed, then moved");
    const [toA, toLog] = await gmailSend(fakes, sent, [a.replyAddress, a.logAddress]);
    const filed = await received(adminRequest, fakes, sent, toA, { to: `${a.replyAddress}, someone@elsewhere.example.com` });
    const row = await rowOf(sent.gmailId, "id");
    await patchMessage(String(row?.id), { project_id: b.id });
    await postWebhook(adminRequest, receivedEvent(filed));
    expect(await ownRow(a.id, sent.gmailId)).toBeNull();

    // From log+ the row keeps no Message-ID, so when it arrived tells it.
    const direct = mail("Written to log+, then moved");
    const kept = await received(adminRequest, fakes, direct, toLog, { to: a.logAddress });
    const logRow = await rowOf(direct.gmailId, "id, message_id");
    expect(logRow?.message_id).toBeNull();
    await patchMessage(String(logRow?.id), { project_id: b.id });
    await postWebhook(adminRequest, receivedEvent(kept));
    expect(await ownRow(a.id, direct.gmailId)).toBeNull();
  });

  test("one delivery that names two projects' addresses is dealt with on both when it's Julian's, and on the first alone when it's a client's", async ({
    adminRequest,
    fakes,
  }) => {
    const a = await startThread(adminRequest, fakes, { opening: null });
    const b = await startThread(adminRequest, fakes, { opening: null });
    const block = [
      "---------- Forwarded message ---------",
      "From: Riverside Venue <events@venue.example.com>",
      "Date: Mon, Nov 17, 2025 at 3:04 PM",
      "Subject: Load-in",
      "",
      "Load-in is at nine.",
    ].join("\n");
    await receive(adminRequest, fakes, a, { from: ADMIN, to: [a.logAddress, b.logAddress], text: block, authentication: VERIFIED });
    for (const p of [a, b]) {
      expect(await readMessages(p.id, "kind, subject, body_text")).toEqual([
        { kind: "imported", subject: "Load-in", body_text: "Load-in is at nine." },
      ]);
    }
    const answer = await receive(adminRequest, fakes, a, {
      from: ADMIN,
      to: [a.replyAddress],
      bcc: [b.replyAddress],
      headers: { to: a.replyAddress },
      text: "To the first, the second in Bcc.",
      authentication: VERIFIED,
    });
    expect(await readMessageByKey(receivedKey(a.id, answer.message_id!, "relay-"))).toMatchObject({ kind: "relay", to_addr: a.email });
    expect(await readMessageByKey(receivedKey(b.id, answer.message_id!))).toMatchObject({ kind: "imported", status: "sent" });
    expect(await siteSends(fakes, [b.email])).toHaveLength(0);

    const theirs = await receive(adminRequest, fakes, a, {
      from: `Avery <${a.email}>`,
      to: [a.replyAddress, b.replyAddress],
      text: "From the first project's client.",
      authentication: VERIFIED,
    });
    expect(await readMessageByKey(receivedKey(a.id, theirs.message_id!))).toMatchObject({ kind: "reply", status: "received" });
    expect(await readMessageByKey(receivedKey(b.id, theirs.message_id!))).toBeNull();
  });

  // ── Forwarded to log+ ──

  test("a forwarded email the project has a row for already isn't filed twice, his own from Gmail then shows to the couple, and a held one is filed", async ({
    adminRequest,
    portalPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const block = (from: string, subject: string, sentAt: string, body: string, to = p.email) =>
      forwardedBlock({ from, subject, sentAt, body, to });
    // To the client, a planner in Bcc; and one to a venue, the client in Bcc.
    const planner = stampedAddress("gmail forwarded planner");
    const sent = mail("Your timeline", { text: "Here's the timeline.", html: "<p>Here&#39;s the <b>timeline</b>.</p>" });
    const hidden = mail("Load-in", { text: "Load-in is at nine." });
    for (const copy of await gmailSend(fakes, sent, [p.email, planner])) await fileCopy(adminRequest, copy);
    for (const copy of await gmailSend(fakes, hidden, [p.email])) await fileCopy(adminRequest, copy);
    const row = await rowOf(sent.gmailId, "id, sent_at, status");
    const other = await rowOf(hidden.gmailId);
    const portal = await portalPage(p.email);
    const shows = async (text: string) => {
      await portal.goto(`/portal/projects/${p.id}`);
      await expect(portal.getByRole("list", { name: "Messages" })).toBeVisible();
      return (await portal.content()).includes(text);
    };
    expect(await shows("Your timeline")).toBe(false);
    const at = "2025-11-17T20:04:20.000Z";
    await addMessage(p.id, { direction: "in", kind: "reply", fromAddr: `Avery <${p.email}>`, subject: "Re: Our day", sentAt: at, body: "Thursday works." });
    await addMessage(p.id, {
      direction: "in",
      kind: "reply",
      status: "unverified",
      fromAddr: p.email,
      subject: "Held",
      sentAt: at,
      body: "Held for review.",
    });
    const forward = [
      block(FROM, "Your timeline", String(row?.sent_at), "Here's the timeline."),
      block(FROM, "Load-in", String(other?.sent_at), "Load-in is at nine.", "events@venue.example.com"),
      block(`Avery <${p.email}>`, "Re: Our day", at, "Thursday works."),
      block(`Avery <${p.email}>`, "Re: Our day", at, "Actually, wait."),
      block(`Avery <${p.email}>`, "Re: Our day", "2025-11-17T20:06:00.000Z", "Or Friday."),
      block(`Avery <${p.email}>`, "Held", at, "Held for review."),
    ].join("\n");
    const imported = async () =>
      (await readMessages(p.id, "kind, body_text, sent_at"))
        .filter((r) => r.kind === "imported" && r.body_text !== "Here's the timeline.")
        .map((r) => [r.body_text, new Date(String(r.sent_at)).toISOString()]);
    await receive(adminRequest, fakes, p, { from: ADMIN, to: [p.logAddress], text: forward, authentication: VERIFIED });
    const filed = [
      ["Actually, wait.", "2025-11-17T20:04:00.000Z"],
      ["Held for review.", "2025-11-17T20:04:00.000Z"],
      ["Or Friday.", "2025-11-17T20:06:00.000Z"],
    ];
    const turned = async () => {
      // His row to the client is the filed one now, on its own key: the To the
      // forward names, never the Bcc, with its own HTML, time and status.
      const now = await rowOf(sent.gmailId);
      expect(now).toMatchObject({
        id: row?.id,
        project_id: p.id,
        kind: "imported",
        direction: "out",
        status: row?.status,
        sent_at: row?.sent_at,
        to_addr: p.email,
        cc_addr: null,
        message_id: null,
        owner_message_id: sent.gmailId,
      });
      expect(String(now?.body_html)).toContain("timeline");
      expect((await readMessages(p.id, "subject")).filter((r) => r.subject === "Your timeline")).toHaveLength(1);
      // The one that names nobody of theirs stays his alone, as it was.
      expect(await rowOf(hidden.gmailId)).toEqual(other);
      expect((await imported()).sort()).toEqual(filed);
    };
    await turned();
    const list = portal.getByRole("list", { name: "Messages" });
    await portal.goto(`/portal/projects/${p.id}`);
    await expect(list.getByText("Here's the timeline.").first()).toBeAttached();
    await expect(list.getByText("Load-in is at nine.")).toHaveCount(0);
    expect(await portal.content()).not.toContain(planner);
    // The same forward again, as a new email, finds them all there.
    await receive(adminRequest, fakes, p, { from: ADMIN, to: [p.logAddress], text: forward, authentication: VERIFIED });
    await turned();
  });

  test("a forward never shows the couple his private email of the same minute, and one the site sent isn't filed twice", async ({
    adminRequest,
    portalPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const planner = stampedAddress("gmail private planner");
    const quote = `On Mon, Nov 17, 2025 at 9:00 AM Avery <${p.email}> wrote:\n> Is it at noon?`;
    const start = "The timeline is done and the venue has it. ".repeat(6).trim();
    const words = "Your list is in. Look it over by Friday.";
    const row = (subject: string, second: string, toAddr: string, body: string, kind = "gmail") =>
      addMessage(p.id, {
        direction: "out",
        kind,
        fromAddr: FROM,
        toAddr,
        subject,
        body,
        ...(body === quote ? {} : { bodyHtml: `<p>${body}</p>` }),
        sentAt: `2025-11-17T20:04:${second}.000Z`,
        idempotencyKey: gmailKey(freshMessageId("private")),
      });
    // To the planner, then to the client in the same minute: one written under
    // the quote, and one with the same start as the planner's.
    await row("Re: Our day", "05", planner, "Between us, they keep changing the plan.");
    await row("Re: Our day", "40", p.email, quote);
    await row("Timeline", "06", planner, `${start} Between us, they never read it.`);
    await row("Timeline", "41", p.email, start);
    await row("Re: Your list", "10", p.email, words, "compose");
    const before = await readMessages(p.id);
    const block = (subject: string, body: string) =>
      forwardedBlock({ from: FROM, subject, sentAt: "2025-11-17T20:04:00.000Z", body, to: p.email });
    const forward = [
      block("Re: Our day", quote),
      block("Timeline", start),
      block("Re: Your list", `Your list\n\nJulian Perez Photography\n\n${words}\n\nBased in NOVA · Serving the DMV`),
    ].join("\n");
    const portal = await portalPage(p.email);
    // Once, and again as a new email.
    for (let i = 0; i < 2; i++) {
      await receive(adminRequest, fakes, p, { from: ADMIN, to: [p.logAddress], text: forward, authentication: VERIFIED });
      const after = await readMessages(p.id);
      const kept = (r: Record<string, unknown>) => r.subject !== "Timeline" || r.to_addr !== p.email;
      expect(after.filter(kept)).toEqual(before.filter(kept));
      expect(after.filter((r) => !kept(r))).toEqual([expect.objectContaining({ kind: "imported", body_text: start })]);
      await portal.goto(`/portal/projects/${p.id}`);
      const list = portal.getByRole("list", { name: "Messages" });
      await expect(list.getByText(start).first()).toBeAttached();
      expect(await portal.content()).not.toMatch(/Between us/);
      expect(await portal.content()).not.toContain(planner);
    }
  });

  // ── Someone in Bcc ──

  test("an answer on the thread with the partner in Bcc is relayed to the client alone once the partner's own copy is on his gmail row, and to both while that's in doubt", async ({
    adminRequest,
    fakes,
  }) => {
    test.slow();
    const partner = stampedAddress("gmail bcc partner");
    const p = await startThread(adminRequest, fakes, { partner: { email: partner, name: "Sam Lane" } });
    const relayed = async () => {
      const relay = (await siteSends(fakes, [p.email, partner])).at(-1);
      return { to: recipientsOf(relay?.body?.to), text: relay?.body?.text };
    };
    const answer = async (text: string, bcc: string[], between: (copies: GmailCopy[]) => Promise<unknown>) => {
      const sent = mail("Re: Opening note", { text });
      const [toThread, ...others] = await gmailSend(fakes, sent, [p.replyAddress, ...bcc]);
      await between(others);
      const email = await received(adminRequest, fakes, sent, toThread, { to: p.replyAddress });
      return { sent, email };
    };
    const file = async (copies: GmailCopy[]) => {
      for (const copy of copies) await fileCopy(adminRequest, copy);
    };

    // The partner's copy is on the row: the client alone is sent the relay.
    const proven = await answer("Sam has this already.", [partner], file);
    expect(await relayed()).toEqual({ to: [p.email], text: "Sam has this already." });
    expect(await readMessageByKey(receivedKey(p.id, proven.email.message_id!, "relay-"))).toMatchObject({
      to_addr: p.email,
      status_detail: "Sam had it from your Gmail.",
    });
    expect(await rowOf(proven.sent.gmailId)).toMatchObject({ kind: "gmail", to_addr: partner });

    // No row yet, or a row that says a copy bounced: both are sent it.
    await answer("Filed too late.", [partner], async () => undefined);
    expect(await relayed()).toEqual({ to: [p.email, partner], text: "Filed too late." });
    await answer("Sam's copy bounced.", [partner], async ([copy]) => {
      await fileCopy(adminRequest, copy);
      await postWebhook(adminRequest, bouncedCopy(copy));
    });
    expect(await relayed()).toEqual({ to: [p.email, partner], text: "Sam's copy bounced." });

    // Both in Bcc, both copies on the row: nothing is sent again, and that
    // row, which says who it reached, is the record.
    const before = (await siteSends(fakes, [p.email, partner])).length;
    const both = await answer("You both have this.", [p.email, partner], file);
    expect(await siteSends(fakes, [p.email, partner])).toHaveLength(before);
    expect(await rowOf(both.sent.gmailId)).toMatchObject({ kind: "gmail", to_addr: `${p.email}, ${partner}` });
    expect(await readMessageByKey(receivedKey(p.id, both.email.message_id!, "relay-"))).toBeNull();
  });
});
