import { randomUUID } from "node:crypto";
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
import { formKeyFor } from "./support/auth-secret";
import { newBooking, readBooking, seedBundle, takeOut } from "./support/bookings";
import {
  ADMIN,
  ALERTS,
  ccOf,
  ccTo,
  expectFooter,
  FAILED,
  FOOTER,
  freshMessageId,
  GRAY,
  headersOf,
  JULIAN,
  noteSent,
  postWebhook,
  receive,
  receivedKey,
  sendsUnder,
  stampedAddress,
  startThread,
  threadUrlOf,
  toOf,
  VERIFIED,
  type Incoming,
  type SeededEmail,
  type Thread,
} from "./support/inbound";
import { MAIL_FILING_SECRET } from "./support/mail-filing-secret";
import { cloudflareAuth, rawEmail } from "./support/mime";
import { addMessage, patchProject, readMessage, readMessageByKey, readMessages } from "./support/test-store";
import { act, attachmentsOf, FIRST_BUILD, htmlOf, keyed, PDF, rowOn, textOf } from "./support/thread";
import { gmailKey } from "../../src/lib/email/gmail-match";
import { shiftDay, studioToday } from "../../src/lib/field-format";
import { projectDisplayName, sessionName } from "../../src/lib/project-name";

// One conversation across a booking, in the mail it sends and takes in: a
// send from Compose, Julian's answers from Gmail relayed to the couple, the
// alerts to him, and Release each go under the booking's subject with the
// ids of every session's messages, while the reply address, the people, the
// Cc list and the row stay the session's own. Also which session a reply
// files on, an answer to a people notice sent on another session, a message
// moved between sessions, a send's form links, and the sessions a read
// leaves out: a group no booking names, one whose people were changed by
// hand, and one taken out. The pure rules are in thread-mail.spec.ts, and
// where mail with no ids files is in email-direct.spec.ts and
// gmail-filing.spec.ts.
//
// Each test makes its own couple on its own stamped addresses, books them
// through the owner's route (support/bookings.ts), and finds a send by its
// idempotency key or the row it's about, never by its place among the calls.
// What went before is written straight on the store with a time of its own;
// the send, the answer or the alert a test is about goes through the site.

const LABEL = "Wedding + Engagement";

// The address the suite's server answers at, which an alert's links open.
const ORIGIN = "http://localhost:3100";

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

// A text as a regular expression matches it, character for character.
const esc = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

type Person = { email: string; name: string };

// A project with a thread address of its own and nothing on its thread, as a
// booking's session: its name inside the booking (`session`), and as its own
// project (`label`).
type Session = Thread & { session: string; label: string };

async function newSession(
  request: APIRequestContext,
  fakes: Fakes,
  opts: { serviceType: string; months: number; client?: Person; partner?: Person; cc?: string[] },
): Promise<Session> {
  const { serviceType, client, partner, cc } = opts;
  const eventDate = shiftDay(studioToday(), { months: opts.months });
  const p = await startThread(request, fakes, {
    opening: null,
    clientName: client?.name ?? "Avery Lane",
    ...(client ? { email: client.email } : {}),
    serviceType,
    eventDate,
    partner,
    cc,
  });
  return {
    ...p,
    session: sessionName({ serviceType, eventDate }),
    label: projectDisplayName({ clientName: p.name, serviceType, eventDate }),
  };
}

// Avery and Sam's wedding, seven months out, and their engagement session,
// two months out, so the engagement comes first in session order. Each has
// the Cc list given for it. Not yet a booking.
async function couple(request: APIRequestContext, fakes: Fakes, cc: { wedding?: string[]; engagement?: string[] } = {}) {
  const partner = { email: stampedAddress("booking partner"), name: "Sam Lane" };
  const wedding = await newSession(request, fakes, { serviceType: "weddings", months: 7, partner, cc: cc.wedding });
  const client = { email: wedding.email, name: wedding.name };
  const engagement = await newSession(request, fakes, {
    serviceType: "engagements-couples",
    months: 2,
    client,
    partner,
    cc: cc.engagement,
  });
  return { wedding, engagement, client, partner };
}

// A Compose email of Julian's that already went to the couple, at a time of
// its own; answers its Message-ID. The order these are written in is the
// order the thread's subject is read in.
async function julianWrote(p: Session, subject: string, at: string): Promise<string> {
  const messageId = freshMessageId("julian");
  await addMessage(p.id, {
    direction: "out",
    kind: "compose",
    status: "delivered",
    subject,
    fromAddr: `Julian Perez <${JULIAN}>`,
    toAddr: [p.email, p.partner?.email].filter(Boolean).join(", "),
    messageId,
    sentAt: at,
    body: `${subject}, from Julian.`,
  });
  return messageId;
}

// An email from Compose on a session, sent: the call the fake Resend took,
// the row it left and what the route answered.
async function compose(request: APIRequestContext, fakes: Fakes, p: Session, data: Record<string, unknown>) {
  const idempotencyKey = randomUUID();
  const res = await request.post("/api/admin/send-email", {
    data: { projectId: p.id, idempotencyKey, ...data },
    ...FIRST_BUILD,
  });
  expect(res.status(), await res.text()).toBe(200);
  const sends = sendsUnder(await fakes.calls("resend"), idempotencyKey);
  expect(sends).toHaveLength(1);
  return {
    call: sends[0],
    row: await readMessageByKey(idempotencyKey),
    answer: (await res.json()) as { id: string; unkeyed: boolean },
  };
}

// The alert to Julian about a row.
async function alertAbout(fakes: Fakes, row: Record<string, unknown> | null): Promise<FakeCall> {
  const [alert] = sendsUnder(await fakes.calls("resend"), `alert-${row?.id}`);
  expect(alert, "no alert about the message").toBeTruthy();
  return alert;
}

// Someone's email arriving at a session's reply address (the client's,
// verified, unless `more` says otherwise), the alert Julian got about it, and
// the Message-ID that alert has in his Gmail.
async function wrote(request: APIRequestContext, fakes: Fakes, p: Session, text: string, more: Partial<Incoming> = {}) {
  const email = await receive(request, fakes, p, {
    from: `${p.name} <${p.email}>`,
    text,
    authentication: VERIFIED,
    ...more,
  });
  const row = await keyed(p, email);
  expect(row, "the email wasn't filed on the session it was sent to").toMatchObject({ project_id: p.id, direction: "in" });
  const alert = await alertAbout(fakes, row);
  const alertId = freshMessageId("alert");
  await noteSent(request, String(row!.owner_resend_id), alertId);
  expect((await readMessage(String(row!.id), "owner_message_id"))?.owner_message_id).toBe(alertId);
  return { id: String(email.message_id), rowId: String(row!.id), row, alert, alertId };
}

// Julian's answer from Gmail to an alert, on a session's reply address.
const answers = (
  request: APIRequestContext,
  fakes: Fakes,
  p: Session,
  alertId: string,
  more: Partial<Incoming> & { text: string },
) =>
  receive(request, fakes, p, {
    from: ADMIN,
    headers: { "in-reply-to": alertId },
    authentication: VERIFIED,
    ...more,
  });

// What became of an answer of Julian's: the relays it sent the couple, and
// the notices it sent him.
async function outcomeOf(fakes: Fakes, p: Session, answer: SeededEmail) {
  const calls = await fakes.calls("resend");
  const under = (prefix: "relay-" | "notice-") =>
    sendsUnder(calls, receivedKey(p.id, String(answer.message_id), prefix));
  return { relays: under("relay-"), notices: under("notice-") };
}

// Why an answer to a message on another project now doesn't go.
const movedTo = (target: Session) => `the message it answers moved to ${target.label}. Write it there in Compose.`;

// An answer that failed because its message is on another project now: a
// failed row on the session, a notice to Julian, and nothing to the couple.
async function expectNotRelayed(fakes: Fakes, p: Session, answer: SeededEmail, target: Session) {
  expect(await keyed(p, answer)).toMatchObject({
    project_id: p.id,
    direction: "out",
    kind: "relay",
    status: "failed",
    status_detail: `Not sent: ${movedTo(target)}`,
  });
  const { relays, notices } = await outcomeOf(fakes, p, answer);
  expect(relays).toEqual([]);
  expect(notices).toHaveLength(1);
  expect(textOf(notices[0])).toContain(`It wasn't sent: ${movedTo(target)}`);
}

// Moves a message to another project, as Move on the thread does.
async function move(request: APIRequestContext, from: Session, messageId: string, to: Session) {
  const res = await request.post("/api/admin/messages/move", {
    data: { projectId: from.id, messageId, to: to.id },
    ...FIRST_BUILD,
  });
  expect(res.status(), await res.text()).toBe(200);
  expect((await readMessage(messageId, "project_id"))?.project_id).toBe(to.id);
}

// The line an alert on a session of the booking opens with.
const sessionLine = (p: Session) => `Session: ${p.session}, in ${LABEL}.`;

const linesOf = (call: FakeCall | undefined) => textOf(call).trimEnd().split("\n");

test.describe("one conversation across a booking", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  // Edge row: Compose on the wedding after the client wrote on the engagement.
  test("Compose on the wedding answers what the client wrote on the engagement, under the booking's subject, from the wedding's address and with its own Cc list", async ({
    adminRequest,
    fakes,
  }) => {
    const planner = stampedAddress("booking planner");
    const florist = stampedAddress("booking florist");
    const { wedding, engagement, client, partner } = await couple(adminRequest, fakes, {
      wedding: [planner],
      engagement: [florist],
    });
    const opening = await julianWrote(engagement, "Your engagement photos", hoursAgo(3));
    await newBooking(adminRequest, [wedding, engagement], LABEL);
    const asked = await wrote(adminRequest, fakes, engagement, "Can we add a few at sunset?", {
      subject: "Re: Your engagement photos",
    });

    // The wedding has no message of its own, so no subject is typed and none
    // is needed. To the couple alone, it answers the client's own email.
    const alone = await compose(adminRequest, fakes, wedding, { body: "Yes, at the vineyard.", cc: [] });
    expect(alone.call.body).toMatchObject({ subject: "Re: Your engagement photos", reply_to: wedding.replyAddress });
    expect(toOf(alone.call)).toEqual([client.email, partner.email]);
    expect(alone.call.body).not.toHaveProperty("cc");
    expect(headersOf(alone.call)).toMatchObject({
      "In-Reply-To": asked.id,
      References: `${opening} ${asked.alertId} ${asked.id}`,
    });
    expect(alone.row).toMatchObject({
      project_id: wedding.id,
      kind: "compose",
      status: "sent",
      subject: "Re: Your engagement photos",
      in_reply_to: asked.id,
    });

    // With the wedding's saved list in Cc, the ids are the site's and
    // Julian's across both sessions, never the client's own.
    const aloneId = freshMessageId("julian");
    await noteSent(adminRequest, alone.answer.id, aloneId);
    const copied = await compose(adminRequest, fakes, wedding, { body: "Copying our planner on the plan." });
    expect(copied.call.body).toMatchObject({ subject: "Re: Your engagement photos", reply_to: wedding.replyAddress });
    expect(toOf(copied.call)).toEqual([client.email, partner.email]);
    expect(ccOf(copied.call)).toEqual([planner]);
    expect(headersOf(copied.call)).toMatchObject({
      "In-Reply-To": aloneId,
      References: `${opening} ${asked.alertId} ${aloneId}`,
    });
    expect(copied.row).toMatchObject({
      project_id: wedding.id,
      to_addr: `${client.email}, ${partner.email}`,
      cc_addr: planner,
    });

    // The engagement's list got neither, and its thread gained no row.
    expect(ccTo(await fakes.calls("resend"), florist)).toEqual([]);
    expect((await readMessages(engagement.id, "kind")).map((r) => r.kind)).toEqual(["compose", "reply"]);
  });

  // Edge row: Julian's Gmail answer relayed on the wedding.
  test("Julian's Gmail answer on the wedding is relayed under the booking's subject, to the wedding's people and Cc list", async ({
    adminRequest,
    fakes,
  }) => {
    const planner = stampedAddress("booking planner");
    const florist = stampedAddress("booking florist");
    const { wedding, engagement, client, partner } = await couple(adminRequest, fakes, {
      wedding: [planner],
      engagement: [florist],
    });
    const opening = await julianWrote(engagement, "Your engagement photos", hoursAgo(3));
    await newBooking(adminRequest, [wedding, engagement], LABEL);
    const asked = await wrote(adminRequest, fakes, wedding, "What time should the flowers come?", {
      subject: "Wedding timeline",
    });
    expect(asked.alert.body?.subject).toBe("Re: Your engagement photos");

    const answer = await answers(adminRequest, fakes, wedding, asked.alertId, {
      subject: "Re: Wedding timeline",
      text: "Nine is perfect.",
    });
    const { relays, notices } = await outcomeOf(fakes, wedding, answer);
    expect(relays).toHaveLength(1);
    expect(notices).toEqual([]);
    const [relay] = relays;
    expect(relay.body).toMatchObject({
      subject: "Re: Your engagement photos",
      text: "Nine is perfect.",
      reply_to: wedding.replyAddress,
    });
    expect(toOf(relay)).toEqual([client.email, partner.email]);
    expect(ccOf(relay)).toEqual([planner]);
    // It carries a Cc, so the client's own id stays out: the newest id left
    // that she holds is Julian's email on the engagement.
    expect(headersOf(relay)).toMatchObject({ "In-Reply-To": opening, References: `${asked.alertId} ${opening}` });
    expect(await keyed(wedding, answer, "relay-")).toMatchObject({
      project_id: wedding.id,
      direction: "out",
      kind: "relay",
      status: "sent",
      subject: "Re: Your engagement photos",
      to_addr: `${client.email}, ${partner.email}`,
      cc_addr: planner,
    });
    expect(ccTo(await fakes.calls("resend"), florist)).toEqual([]);
    expect((await readMessages(engagement.id, "kind")).map((r) => r.kind)).toEqual(["compose"]);
  });

  // Edge row: the client's reply to the engagement's address.
  test("the client's reply to the engagement's address files there, and its alert joins the booking's conversation, naming the session on a line of its own above the first", async ({
    adminRequest,
    fakes,
  }) => {
    const florist = stampedAddress("booking florist");
    const { wedding, engagement } = await couple(adminRequest, fakes, { engagement: [florist] });
    const first = await julianWrote(wedding, "Your wedding day", hoursAgo(4));
    const second = await julianWrote(engagement, "Re: Your wedding day", hoursAgo(3));
    const third = await julianWrote(wedding, "Re: Your wedding day", hoursAgo(2));
    await newBooking(adminRequest, [wedding, engagement], LABEL);

    const reply = await wrote(adminRequest, fakes, engagement, "The meadow at six works.", {
      subject: "Re: sunset portraits",
      headers: { "in-reply-to": second },
    });
    expect(reply.row).toMatchObject({ project_id: engagement.id, kind: "reply", status: "received" });
    expect(reply.alert.body).toMatchObject({
      subject: "Re: Your wedding day",
      from: `"Avery Lane via the site" <${ALERTS}>`,
      reply_to: engagement.replyAddress,
    });
    // Julian's ids across both sessions: the newest is his on the wedding.
    expect(headersOf(reply.alert)).toMatchObject({
      "In-Reply-To": third,
      References: `${first} ${second} ${reply.id} ${third}`,
    });
    expect(linesOf(reply.alert).slice(0, 2)).toEqual([sessionLine(engagement), "Avery Lane replied on Avery Lane:"]);
    expect(textOf(reply.alert)).toContain("The meadow at six works.");
    const html = htmlOf(reply.alert);
    const above = html.indexOf(`>${sessionLine(engagement)}</p>`);
    expect(above, "the session's line in the HTML").toBeGreaterThan(-1);
    expect(html.indexOf(">Avery Lane replied on Avery Lane:</p>")).toBeGreaterThan(above);
    expectFooter(reply.alert, FOOTER.relay("Avery, Sam and the Cc list"), {
      openThread: threadUrlOf(ORIGIN, engagement.id),
    });

    // A held reply names the session too, and so does the email that brings
    // its files once it's confirmed, above the line that opens that one.
    const held = await wrote(adminRequest, fakes, engagement, "The permit, signed.", {
      files: [PDF],
      authentication: GRAY,
    });
    expect(held.row).toMatchObject({ project_id: engagement.id, status: "unverified" });
    expect(linesOf(held.alert)[0]).toBe(sessionLine(engagement));
    expect(linesOf(held.alert)[1]).toMatch(/^\[Unverified\] Avery Lane's address sent this/);
    const confirmed = await act(adminRequest, "confirm", engagement.id, held.rowId);
    expect(confirmed.status(), await confirmed.text()).toBe(200);
    const files = sendsUnder(await fakes.calls("resend"), `alert-files-${held.rowId}`);
    expect(files).toHaveLength(1);
    expect(files[0].body).toMatchObject({ subject: "Re: Your wedding day", reply_to: engagement.replyAddress });
    expect(linesOf(files[0]).slice(0, 2)).toEqual([
      sessionLine(engagement),
      "You confirmed Avery Lane's email on Avery Lane, so its files are attached.",
    ]);
    expect(attachmentsOf(files[0]).map((a) => a.filename)).toEqual([PDF.filename]);
  });

  test("an alert on a booking of one session names no session", async ({ adminRequest, fakes }) => {
    const alone = await newSession(adminRequest, fakes, { serviceType: "weddings", months: 7 });
    await newBooking(adminRequest, [alone], "Our wedding");
    const reply = await wrote(adminRequest, fakes, alone, "Is the date set?", { subject: "Our date" });
    expect(linesOf(reply.alert)[0]).toBe("Avery Lane replied on Avery Lane:");
    expect(textOf(reply.alert)).not.toContain("Session:");
    expect(htmlOf(reply.alert)).not.toContain("Session:");
  });

  // Edge row: a second photographer's alert on a booking session.
  test("a second photographer's alert threads under their own earlier alerts on that session alone, and names the session", async ({
    adminRequest,
    fakes,
  }) => {
    const { wedding, engagement } = await couple(adminRequest, fakes);
    const julians = await julianWrote(wedding, "Your wedding day", hoursAgo(3));
    await newBooking(adminRequest, [wedding, engagement], LABEL);
    // On both sessions, so an alert on one could be taken for the other's.
    const second = stampedAddress("booking second");
    for (const p of [wedding, engagement]) {
      const added = await adminRequest.post("/api/admin/collaborators", {
        data: { action: "add", projectId: p.id, email: second, name: "Robin Second", sendInvite: false },
      });
      expect(added.status(), await added.text()).toBe(200);
    }
    const robin = { from: `Robin Second <${second}>`, subject: "Shot list" };
    const secondLine = "Robin Second (second photographer) wrote on Avery Lane. Replying goes to them, not the client.";

    const onEngagement = await wrote(adminRequest, fakes, engagement, "The meadow list.", robin);
    expect(onEngagement.alert.body).toMatchObject({
      subject: "Robin Second (second photographer) on Avery Lane: Shot list",
      reply_to: second,
    });
    expect(linesOf(onEngagement.alert).slice(0, 2)).toEqual([sessionLine(engagement), secondLine]);
    expect(headersOf(onEngagement.alert)).toMatchObject({ "In-Reply-To": onEngagement.id, References: onEngagement.id });

    // Their first on the wedding starts a thread of its own there.
    const onWedding = await wrote(adminRequest, fakes, wedding, "The ceremony list.", robin);
    expect(linesOf(onWedding.alert).slice(0, 2)).toEqual([sessionLine(wedding), secondLine]);
    expect(headersOf(onWedding.alert)).toMatchObject({ "In-Reply-To": onWedding.id, References: onWedding.id });

    // The next answers it, with neither the engagement's alert nor any id of
    // the couple's conversation.
    const again = await wrote(adminRequest, fakes, wedding, "One more for the toasts.", robin);
    expect(headersOf(again.alert)).toMatchObject({
      "In-Reply-To": onWedding.alertId,
      References: `${onWedding.alertId} ${again.id}`,
    });
    for (const { alert } of [onEngagement, onWedding, again]) {
      expect(JSON.stringify(headersOf(alert))).not.toContain(julians);
    }
  });

  // Edge row: the client answers on one session a people notice sent on
  // another.
  test("the client's answer on the engagement to a notice sent on the wedding is flagged as one, and the partner's portal leaves it out", async ({
    adminRequest,
    portalPage,
    fakes,
  }) => {
    const { wedding, engagement, client, partner } = await couple(adminRequest, fakes);
    const notice = freshMessageId("notice");
    await addMessage(wedding.id, {
      direction: "out",
      kind: "update",
      status: "delivered",
      subject: `I added ${partner.email} to your wedding`,
      fromAddr: `Julian Perez <${JULIAN}>`,
      toAddr: client.email,
      messageId: notice,
      sentAt: hoursAgo(3),
      body: `Hi Avery, I added ${partner.email} to your wedding as your partner.`,
    });
    await addMessage(engagement.id, { direction: "in", sentAt: hoursAgo(2), body: "PLAIN-NOTE the meadow at six works." });
    const bookingId = await newBooking(adminRequest, [wedding, engagement], LABEL);

    // Under a subject of its own, so only the notice's id says what it
    // answers.
    const answer = await wrote(adminRequest, fakes, engagement, "NOTICE-ANSWER who is that? Please take them off.", {
      subject: "A question",
      headers: { "in-reply-to": notice },
    });
    expect(answer.row).toMatchObject({ project_id: engagement.id, kind: "reply", status: "received" });
    expect(linesOf(answer.alert).slice(0, 2)).toEqual([
      sessionLine(engagement),
      `Avery answered the note about ${partner.email}:`,
    ]);
    expectFooter(answer.alert, FOOTER.relay("Avery and Sam", partner.email), {
      openThread: threadUrlOf(ORIGIN, engagement.id),
    });

    // On the client's page of the booking, never on the partner's.
    const portal = await portalPage(client.email);
    await portal.goto(`/portal/bookings/${bookingId}`);
    await expect(rowOn(portal, "PLAIN-NOTE")).toBeVisible();
    await expect(rowOn(portal, "NOTICE-ANSWER")).toBeVisible();
    await portalPage(partner.email);
    await portal.goto(`/portal/bookings/${bookingId}`);
    await expect(rowOn(portal, "PLAIN-NOTE")).toBeVisible();
    await expect(rowOn(portal, "NOTICE-ANSWER")).toHaveCount(0);
  });

  // Edge row: swapped roles, the person answers a notice on the session where
  // they're the partner.
  test("with roles swapped, an answer to a notice from the session where its writer is the partner stays out of the other person's portal", async ({
    adminRequest,
    portalPage,
    fakes,
  }) => {
    const sam = { email: stampedAddress("booking swapped"), name: "Sam Lane" };
    const wedding = await newSession(adminRequest, fakes, { serviceType: "weddings", months: 7, partner: sam });
    const avery = { email: wedding.email, name: "Avery Lane" };
    // The same two people, the other way round.
    const engagement = await newSession(adminRequest, fakes, {
      serviceType: "engagements-couples",
      months: 2,
      client: sam,
      partner: avery,
    });
    // The wedding's notice went to its client, Avery.
    const notice = freshMessageId("notice");
    await addMessage(wedding.id, {
      direction: "out",
      kind: "update",
      status: "delivered",
      subject: `I added ${sam.email} to your wedding`,
      fromAddr: `Julian Perez <${JULIAN}>`,
      toAddr: avery.email,
      messageId: notice,
      sentAt: hoursAgo(3),
      body: `Hi Avery, I added ${sam.email} to your wedding as your partner.`,
    });
    await addMessage(engagement.id, {
      direction: "in",
      fromAddr: avery.email,
      sentAt: hoursAgo(2),
      body: "PLAIN-NOTE the meadow at six works.",
    });
    const bookingId = await newBooking(adminRequest, [wedding, engagement], LABEL);
    const answer = await wrote(adminRequest, fakes, engagement, "NOTICE-ANSWER please take them off.", {
      from: `Avery Lane <${avery.email}>`,
      subject: "A question",
      headers: { "in-reply-to": notice },
    });
    expect(answer.row).toMatchObject({ project_id: engagement.id, kind: "reply", status: "received" });

    // Sam is the engagement's client, and still doesn't read it.
    const portal = await portalPage(sam.email);
    await portal.goto(`/portal/bookings/${bookingId}`);
    await expect(rowOn(portal, "PLAIN-NOTE")).toBeVisible();
    await expect(rowOn(portal, "NOTICE-ANSWER")).toHaveCount(0);
    // Avery reads their own answer.
    await portalPage(avery.email);
    await portal.goto(`/portal/bookings/${bookingId}`);
    await expect(rowOn(portal, "PLAIN-NOTE")).toBeVisible();
    await expect(rowOn(portal, "NOTICE-ANSWER")).toBeVisible();
  });

  // Edge row: a reply whose In-Reply-To is on one session and whose newest
  // Reference is on another.
  test("a reply files on the session its In-Reply-To is on, not the one its newest Reference is on: the client's mail to julian@ and Julian's from Gmail", async ({
    adminRequest,
    fakes,
  }) => {
    const { wedding, engagement, client } = await couple(adminRequest, fakes);
    const onWedding = await julianWrote(wedding, "Your wedding day", hoursAgo(3));
    // Newer, and on the booking's current session.
    const onEngagement = await julianWrote(engagement, "Re: Your wedding day", hoursAgo(1));
    await newBooking(adminRequest, [wedding, engagement], LABEL);
    const references = `${onWedding} ${onEngagement}`;

    const toJulian = async (mail: { inReplyTo?: string; text: string }) => {
      const res = await adminRequest.post("/api/email/direct", {
        headers: {
          "content-type": "message/rfc822",
          authorization: `Bearer ${MAIL_FILING_SECRET}`,
          "x-auth-results": cloudflareAuth("example.com"),
          "x-envelope-to": JULIAN,
        },
        data: rawEmail({
          from: `Avery Lane <${client.email}>`,
          to: JULIAN,
          subject: "Re: Your wedding day",
          references,
          ...mail,
        }),
        ...FIRST_BUILD,
      });
      expect(res.status(), await res.text()).toBe(200);
      return (await res.json()) as unknown;
    };
    expect(await toJulian({ inReplyTo: onWedding, text: "Two o'clock is fine." })).toMatchObject({
      filed: true,
      reason: "filed",
      projectId: wedding.id,
    });
    // With no In-Reply-To, the newest of its References decides.
    expect(await toJulian({ text: "And the meadow too." })).toMatchObject({
      filed: true,
      reason: "filed",
      projectId: engagement.id,
    });

    const sent: GmailMail = {
      from: `Julian Perez <${JULIAN}>`,
      gmailId: freshMessageId("gmail"),
      subject: "Re: Your wedding day",
      text: "Two o'clock it is.",
      headers: { "In-Reply-To": onWedding, References: references },
    };
    const [copy] = await gmailSend(fakes, sent, [client.email]);
    await postWebhook(adminRequest, gmailSentEvent(copy));
    expect(await readMessageByKey(gmailKey(sent.gmailId)!, "project_id, kind")).toEqual({
      project_id: wedding.id,
      kind: "gmail",
    });
  });

  // The couple's booking of two, and a third session of theirs in another
  // booking, where a message of theirs can be moved.
  async function twoBookings(request: APIRequestContext, fakes: Fakes) {
    const c = await couple(request, fakes);
    await julianWrote(c.wedding, "Your wedding day", hoursAgo(3));
    await newBooking(request, [c.wedding, c.engagement], LABEL);
    const elsewhere = await newSession(request, fakes, {
      serviceType: "family-portraits",
      months: 12,
      client: c.client,
      partner: c.partner,
    });
    await newBooking(request, [elsewhere], "Family photos");
    return { ...c, elsewhere };
  }

  // Edge row: Julian answers an alert whose row moved to another session of
  // the booking; to another booking.
  test("Julian's answer to the alert of a message moved to another session of the booking is relayed; of one moved to another booking, it fails with a notice", async ({
    adminRequest,
    fakes,
  }) => {
    test.slow();
    const { wedding, engagement, elsewhere, client, partner } = await twoBookings(adminRequest, fakes);

    const within = await wrote(adminRequest, fakes, wedding, "Which shoes for the meadow?");
    await move(adminRequest, wedding, within.rowId, engagement);
    const relayed = await answers(adminRequest, fakes, wedding, within.alertId, { text: "Flat ones." });
    const { relays, notices } = await outcomeOf(fakes, wedding, relayed);
    expect(relays).toHaveLength(1);
    expect(notices).toEqual([]);
    expect(relays[0].body).toMatchObject({
      subject: "Re: Your wedding day",
      text: "Flat ones.",
      reply_to: wedding.replyAddress,
    });
    expect(toOf(relays[0])).toEqual([client.email, partner.email]);
    // It answers the client's message where it is now.
    expect(headersOf(relays[0])["In-Reply-To"]).toBe(within.id);
    expect(await keyed(wedding, relayed, "relay-")).toMatchObject({
      project_id: wedding.id,
      kind: "relay",
      status: "sent",
    });

    // The same couple, but another booking: another conversation.
    const away = await wrote(adminRequest, fakes, wedding, "And for the family photos?");
    await move(adminRequest, wedding, away.rowId, elsewhere);
    const failed = await answers(adminRequest, fakes, wedding, away.alertId, { text: "Blue and cream." });
    await expectNotRelayed(fakes, wedding, failed, elsewhere);
  });

  // Edge row: Release of a held reply whose alert's row moved within the
  // booking; to another booking.
  test("Release of a held answer goes when the message it answers moved within the booking, and is refused with 409 when it moved to another booking", async ({
    adminRequest,
    fakes,
  }) => {
    test.slow();
    const { wedding, engagement, elsewhere, client, partner } = await twoBookings(adminRequest, fakes);
    // An answer held because Resend couldn't verify it's his.
    const heldAnswer = async (alertId: string, text: string) => {
      const row = await keyed(
        wedding,
        await answers(adminRequest, fakes, wedding, alertId, { text, authentication: FAILED }),
      );
      expect(row).toMatchObject({ project_id: wedding.id, kind: "relay", status: "unverified" });
      return String(row!.id);
    };
    const releases = async (rowId: string) => sendsUnder(await fakes.calls("resend"), `release-${rowId}`);

    const within = await wrote(adminRequest, fakes, wedding, "Which shoes for the meadow?");
    const goes = await heldAnswer(within.alertId, "Flat ones.");
    await move(adminRequest, wedding, within.rowId, engagement);
    const released = await act(adminRequest, "release", wedding.id, goes);
    expect(released.status(), await released.text()).toBe(200);
    const sends = await releases(goes);
    expect(sends).toHaveLength(1);
    expect(sends[0].body).toMatchObject({
      subject: "Re: Your wedding day",
      text: "Flat ones.",
      reply_to: wedding.replyAddress,
    });
    expect(toOf(sends[0])).toEqual([client.email, partner.email]);
    expect(await readMessageByKey(`release-${goes}`)).toMatchObject({
      project_id: wedding.id,
      kind: "relay",
      status: "sent",
    });
    expect((await readMessage(goes, "status"))?.status).toBe("dropped");

    const away = await wrote(adminRequest, fakes, wedding, "And for the family photos?");
    const stays = await heldAnswer(away.alertId, "Blue and cream.");
    await move(adminRequest, wedding, away.rowId, elsewhere);
    const refused = await act(adminRequest, "release", wedding.id, stays);
    expect(refused.status()).toBe(409);
    expect(await refused.json()).toEqual({ error: `Not sent: ${movedTo(elsewhere)}` });
    expect(await releases(stays)).toEqual([]);
    expect((await readMessage(stays, "status"))?.status).toBe("unverified");
  });

  // Edge row: a group with no booking row (mixed pair).
  test("a group no booking names is never read together: each project keeps its own subject, ids and alerts", async ({
    adminRequest,
    fakes,
  }) => {
    test.slow();
    // The partner is on one of the two only, as a group older code made can
    // be, and no backfill makes a booking of it.
    const partner = { email: stampedAddress("group partner"), name: "Sam Lane" };
    const wedding = await newSession(adminRequest, fakes, { serviceType: "weddings", months: 7, partner });
    const client = { email: wedding.email, name: wedding.name };
    const engagement = await newSession(adminRequest, fakes, { serviceType: "engagements-couples", months: 2, client });
    const onWedding = await julianWrote(wedding, "Your wedding day", hoursAgo(3));
    const bundleId = await seedBundle([wedding, engagement], randomUUID(), LABEL);
    expect(await readBooking(bundleId)).toBeNull();

    // The engagement has no conversation yet, so Compose asks for a subject
    // rather than take the wedding's.
    const sendKey = randomUUID();
    const refused = await adminRequest.post("/api/admin/send-email", {
      data: { projectId: engagement.id, body: "Any thoughts on a place?", idempotencyKey: sendKey },
      ...FIRST_BUILD,
    });
    expect(refused.status()).toBe(422);
    expect(await refused.json()).toMatchObject({ error: "Write a subject first." });
    expect(sendsUnder(await fakes.calls("resend"), sendKey)).toEqual([]);

    const { call } = await compose(adminRequest, fakes, engagement, {
      subject: "Engagement ideas",
      body: "Any thoughts on a place?",
    });
    expect(call.body?.subject).toBe("Engagement ideas");
    expect(toOf(call)).toEqual([client.email]);
    expect(headersOf(call)["In-Reply-To"]).toBeUndefined();
    expect(headersOf(call).References).toBeUndefined();

    // The client's reply joins the engagement's conversation alone, and its
    // alert names no session.
    const reply = await wrote(adminRequest, fakes, engagement, "The meadow, please.", { subject: "Re: Engagement ideas" });
    expect(reply.alert.body?.subject).toBe("Re: Engagement ideas");
    expect(linesOf(reply.alert)[0]).toBe("Avery Lane replied on Avery Lane:");
    expect(headersOf(reply.alert)).toMatchObject({ "In-Reply-To": reply.id, References: reply.id });
    expect(JSON.stringify(reply.alert.body)).not.toContain(onWedding);

    // Moved to the other one, it is on another project, as anywhere else.
    await move(adminRequest, engagement, reply.rowId, wedding);
    const failed = await answers(adminRequest, fakes, engagement, reply.alertId, { text: "The meadow it is." });
    await expectNotRelayed(fakes, engagement, failed, wedding);
  });

  // Edge row: a booking session whose partner was changed by hand so its pair
  // differs.
  test("a session whose partner was changed by hand is left out of the other sessions' reads, and they out of its", async ({
    adminRequest,
    fakes,
  }) => {
    test.slow();
    const { wedding, engagement, client, partner } = await couple(adminRequest, fakes);
    const family = await newSession(adminRequest, fakes, {
      serviceType: "family-portraits",
      months: 12,
      client,
      partner,
    });
    const onWedding = await julianWrote(wedding, "Your wedding day", hoursAgo(4));
    // The newest subject and the newest id of the three.
    const onFamily = await julianWrote(family, "Family ideas", hoursAgo(2));
    await newBooking(adminRequest, [wedding, engagement, family], LABEL);
    const changed = stampedAddress("changed partner");
    await patchProject(family.id, { partner_email: changed });

    // The engagement reads the wedding's rows and none of the family's.
    const onEngagement = await compose(adminRequest, fakes, engagement, { body: "The meadow is free." });
    expect(onEngagement.call.body?.subject).toBe("Re: Your wedding day");
    expect(toOf(onEngagement.call)).toEqual([client.email, partner.email]);
    expect(headersOf(onEngagement.call)).toMatchObject({ "In-Reply-To": onWedding, References: onWedding });
    // The family session reads its own alone.
    const own = await compose(adminRequest, fakes, family, { body: "The park is free." });
    expect(own.call.body?.subject).toBe("Re: Family ideas");
    expect(toOf(own.call)).toEqual([client.email, changed]);
    expect(headersOf(own.call)).toMatchObject({ "In-Reply-To": onFamily, References: onFamily });

    // The alerts read the same rows.
    const reply = await wrote(adminRequest, fakes, engagement, "The meadow it is.");
    expect(reply.alert.body?.subject).toBe("Re: Your wedding day");
    expect(headersOf(reply.alert)).toMatchObject({ "In-Reply-To": onWedding, References: `${reply.id} ${onWedding}` });
    const familyReply = await wrote(adminRequest, fakes, family, "The park, please.");
    expect(familyReply.alert.body?.subject).toBe("Re: Family ideas");
    expect(headersOf(familyReply.alert)).toMatchObject({
      "In-Reply-To": onFamily,
      References: `${familyReply.id} ${onFamily}`,
    });

    // A message moved there has left this couple's conversation, so Julian's
    // answer to its alert doesn't go to them.
    await move(adminRequest, engagement, reply.rowId, family);
    const failed = await answers(adminRequest, fakes, engagement, reply.alertId, { text: "See you there." });
    await expectNotRelayed(fakes, engagement, failed, family);
  });

  // Edge row: a session taken out.
  test("a session taken out sends its next email under its own rows' subject, with its own ids", async ({
    adminRequest,
    fakes,
  }) => {
    const { wedding, engagement } = await couple(adminRequest, fakes);
    const onEngagement = await julianWrote(engagement, "Engagement ideas", hoursAgo(4));
    // Written after it under another subject, so it is the booking's.
    const onWedding = await julianWrote(wedding, "Your wedding day", hoursAgo(3));
    const bookingId = await newBooking(adminRequest, [wedding, engagement], LABEL);
    const reply = await wrote(adminRequest, fakes, engagement, "The meadow, please.");
    expect(reply.alert.body?.subject).toBe("Re: Your wedding day");
    expect(headersOf(reply.alert)["In-Reply-To"]).toBe(onWedding);

    // Of two sessions, taking one out ends the booking.
    expect(await takeOut(adminRequest, engagement)).toBe(true);
    expect(await readBooking(bookingId)).toBeNull();

    const next = await compose(adminRequest, fakes, engagement, { body: "The meadow it is." });
    expect(next.call.body).toMatchObject({ subject: "Re: Engagement ideas", reply_to: engagement.replyAddress });
    expect(headersOf(next.call)).toMatchObject({
      "In-Reply-To": reply.id,
      References: `${onEngagement} ${reply.alertId} ${reply.id}`,
    });
    // The one left behind goes on under its own too.
    const left = await compose(adminRequest, fakes, wedding, { body: "Two o'clock is set." });
    expect(left.call.body?.subject).toBe("Re: Your wedding day");
    expect(headersOf(left.call)).toMatchObject({ "In-Reply-To": onWedding, References: onWedding });
  });

  // Edge row: a Compose send with a Cc on one session whose body holds
  // another session's keyed questionnaire link.
  test("with a Cc, a send or a relay on the wedding carries neither session's form key, in the HTML, the text or the row", async ({
    adminRequest,
    fakes,
  }) => {
    const planner = stampedAddress("booking planner");
    const { wedding, engagement } = await couple(adminRequest, fakes, { wedding: [planner] });
    await newBooking(adminRequest, [wedding, engagement], LABEL);
    const keys = [formKeyFor(engagement.id), formKeyFor(wedding.id)];
    const [engagementKey, weddingKey] = keys;
    const engagementForm = `${ORIGIN}/questionnaire/engagements-couples?project=${engagement.id}`;
    const weddingForm = `${ORIGIN}/questionnaire/weddings?project=${wedding.id}`;
    const bodyHtml = [
      `<p>First, <a href="${engagementForm}&amp;key=${engagementKey}">the engagement questionnaire</a></p>`,
      `<p>Here it is again: ${engagementForm}&amp;key=${engagementKey}</p>`,
      `<p>Then the wedding's: ${weddingForm}&amp;key=${weddingKey}</p>`,
    ].join("");

    const copied = await compose(adminRequest, fakes, wedding, { subject: "Two questionnaires", bodyHtml });
    expect(ccOf(copied.call)).toEqual([planner]);
    expect(copied.answer.unkeyed).toBe(true);
    const parts = [textOf(copied.call), htmlOf(copied.call), String(copied.row?.body_text), String(copied.row?.body_html)];
    for (const part of parts) {
      for (const key of keys) expect(part).not.toContain(key);
      expect(part).not.toMatch(/[?&;]key=/);
      expect(part).toContain(engagementForm);
      expect(part).toContain(weddingForm);
    }
    expect(htmlOf(copied.call)).toMatch(new RegExp(`<a href="${esc(engagementForm)}"[^>]*>the engagement questionnaire</a>`));

    // To the couple alone, each link keeps its own key.
    const alone = await compose(adminRequest, fakes, wedding, { bodyHtml, cc: [] });
    expect(alone.call.body).not.toHaveProperty("cc");
    expect(alone.answer.unkeyed).toBe(false);
    expect(textOf(alone.call)).toContain(`Here it is again: ${engagementForm}&key=${engagementKey}`);
    expect(textOf(alone.call)).toContain(`Then the wedding's: ${weddingForm}&key=${weddingKey}`);

    // Julian's answer from Gmail on the wedding, relayed with its list in Cc.
    const answer = await receive(adminRequest, fakes, wedding, {
      from: ADMIN,
      text: `The engagement form: ${engagementForm}&key=${engagementKey}`,
      html: `<div>The <a href="${engagementForm}&amp;key=${engagementKey}">engagement form</a></div>`,
      authentication: VERIFIED,
    });
    const { relays } = await outcomeOf(fakes, wedding, answer);
    expect(relays).toHaveLength(1);
    expect(ccOf(relays[0])).toEqual([planner]);
    expect(relays[0].body?.text).toBe(`The engagement form: ${engagementForm}`);
    expect(JSON.stringify(relays[0].body)).not.toContain(engagementKey);
    const row = await keyed(wedding, answer, "relay-");
    expect(row).toMatchObject({ project_id: wedding.id, body_text: `The engagement form: ${engagementForm}` });
    expect(String(row?.body_html)).toContain(`<a href="${engagementForm}">engagement form</a>`);
    expect(String(row?.body_html)).not.toContain(engagementKey);
  });
});
