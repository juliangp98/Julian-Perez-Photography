import type { APIRequestContext } from "@playwright/test";
import { test, expect, hasTestStore, type FakeCall, type Fakes } from "./support/fixtures";
import { formKeyFor } from "./support/auth-secret";
import {
  addMessage,
  patchProject,
  readMessage,
  readMessages,
  readProject,
  seedPeople,
  testStore,
} from "./support/test-store";
import {
  ADMIN,
  ALERTS,
  bccOf,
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
  noteSent,
  noticesTo,
  OWNER,
  postWebhook,
  receive,
  receivedEvent,
  responseId,
  seedInbound,
  sendsUnder,
  sentTo,
  stampedAddress,
  startThread,
  threadUrlOf,
  toOf,
  VERIFIED,
  type SeededEmail,
  type Thread,
} from "./support/inbound";
import { mailHash } from "../../src/lib/email/inbound";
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
  keyed,
  keyOf,
  lastAlert,
  lastContact,
  NO_MAILBOX,
  opened,
  openingRow,
  openRow,
  openThread,
  PDF,
  postOnPortal,
  rowOn,
  sendRow,
  SUPPRESSED_DETAIL,
  suppressedEvent,
  textOf,
  threadStatus,
  VENUE,
} from "./support/thread";

// The people rule on a project's thread: the partner's and the Cc list's mail
// on reply+, Julian's answers from Gmail relayed to the people they didn't
// reach (the client and the partner in To, the Cc list in Cc) or filed when
// they also went to someone not on the project, Release of a held answer to
// who is on the project now, and Resend's delivery events on a send with
// several recipients (one per recipient, naming that recipient alone in
// `to`). The rest of the thread is in email-webhook.spec.ts, kept apart so
// CI's shards, which split the suite by file, run the two side by side; the
// helpers both use are in tests/e2e/support/thread.ts. Provider calls go to
// the fakes; the store is the run's own. Partners and Cc addresses are
// stamped per run (stampedAddress) and written onto a project with
// seedPeople, so no notice goes to the client while a test sets up.

// Another email from Compose on a project's thread; its Resend id.
async function compose(request: APIRequestContext, p: Thread, body: string, extra: Record<string, unknown> = {}) {
  const res = await request.post("/api/admin/send-email", { data: { projectId: p.id, body, ...extra }, ...FIRST_BUILD });
  expect(res.status(), await res.text()).toBe(200);
  return String((await res.json()).id);
}

// Whether a row of the couple's is the newest message the Today list counts
// as them writing.
async function countsAsCouple(projectId: string, row: Record<string, unknown> | null) {
  const latest = (await lastContact(projectId)).last_in_at;
  return !!latest && !!row && Date.parse(String(latest)) === Date.parse(String(row.sent_at));
}

// A second photographer on a project, added as the owner does it, with a
// stamped address.
async function addPhotographer(request: APIRequestContext, projectId: string, name = "Sam Second") {
  const email = stampedAddress("second");
  const added = await request.post("/api/admin/collaborators", {
    data: { action: "add", projectId, email, name, sendInvite: false },
  });
  expect(added.status(), await added.text()).toBe(200);
  return email;
}

// The notes on a project's activity log, oldest first.
async function activityNotes(projectId: string): Promise<string[]> {
  const { status_history } = await readProject(projectId, "status_history");
  return ((status_history ?? []) as { note?: string }[]).map((h) => h.note ?? "").filter(Boolean);
}

// The place in a project's activity log of the last entry with this note (-1
// when there is none), counting every entry, as a suppression alert's key
// counts them.
async function noteAt(projectId: string, note: string): Promise<number> {
  const { status_history } = await readProject(projectId, "status_history");
  return ((status_history ?? []) as { note?: string }[]).map((h) => h.note).lastIndexOf(note);
}

// An activity note written as the site writes one (add_activity), standing in
// for a save on the Details card, which would also email the client.
async function noteOnProject(projectId: string, note: string) {
  const { status } = await readProject(projectId, "status");
  const { error } = await testStore()!.rpc("add_activity", {
    p_id: projectId,
    p_entry: { kind: "note", status, note, changedAt: new Date().toISOString() },
  });
  if (error) throw new Error(error.message);
}

const complainedEvent = (id: string, to: string | string[]) => deliveryEvent("email.complained", id, {}, to);

// The send the fake took under a Resend id (a later GET of the same email
// answers that id too).
const sendCall = (calls: FakeCall[], id: string) =>
  calls.find((c) => c.method === "POST" && c.path === "/emails" && responseId(c) === id);

// The detail on a message held because its sender isn't on the project.
const STRANGER_DETAIL = "From an address that isn't on this project, so it's only shown to you.";

// A photo pasted in an email's body: an inline part its HTML shows.
const bodyPhoto = (name: string, size: number) => ({
  filename: name,
  text: `jpg ${name}`,
  contentType: "image/jpeg",
  contentId: `${name}@e2e`,
  size,
});

const localOf = (address: string) => address.split("@")[0];

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The line under a Release button for an address no longer on the project.
const notToLine = (address: string) =>
  new RegExp(`Not to ${escaped(address)}: it isn.t on the project now\\. Write to them in Compose\\.`);

test.describe("the partner's and the Cc list's mail on reply+", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("the partner's verified reply is theirs: received, shown to the couple, counted, and alerted in the couple's conversation with its files", async ({
    adminRequest,
    adminPage,
    portalPage,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await startThread(adminRequest, fakes, {
      clientName: "Avery Lane",
      partner: { email: partner, name: "Sam Lane" },
    });
    const juliansId = freshMessageId("julian");
    await noteSent(adminRequest, p.resendId, juliansId);
    const reply = await receive(adminRequest, fakes, p, {
      from: `Sam Lane <${partner}>`,
      text: "We'd love a sunset portrait.",
      files: [PDF],
      authentication: VERIFIED,
    });
    const row = await keyed(p, reply);
    expect(row).toMatchObject({
      direction: "in",
      kind: "reply",
      status: "received",
      single_sender: true,
      from_addr: `Sam Lane <${partner}>`,
    });
    expect(await countsAsCouple(p.id, row)).toBe(true);

    const alert = await lastAlert(fakes);
    expect(alert?.body).toMatchObject({
      subject: "Re: Opening note",
      from: `"Sam Lane via the site" <${ALERTS}>`,
      reply_to: p.replyAddress,
    });
    expect(headersOf(alert)["In-Reply-To"]).toBe(juliansId);
    expect(textOf(alert).split("\n")[0]).toBe("Sam Lane replied on Avery Lane:");
    expect(textOf(alert)).toContain("We'd love a sunset portrait.");
    expect(textOf(alert).trimEnd().split("\n").at(-1)).toBe(
      "Reply to this email and it goes to Avery and Sam from the studio address, on the thread.",
    );
    expect(attachmentsOf(alert)).toEqual([{ filename: "a.pdf", content: b64(PDF.text), content_type: "application/pdf" }]);
    expect(row?.owner_resend_id).toBe(responseId(alert));

    await openThread(adminPage, p);
    const onThread = rowOn(adminPage, "We'd love a sunset portrait.");
    await expect(onThread).toContainText("Sam (partner)");
    await expect(onThread).not.toContainText("Not shown to the client");

    const portal = await portalPage(p.email);
    await portal.goto(`/portal/projects/${p.id}`);
    await expect(
      (await openRow(rowOn(portal, "We'd love a sunset portrait."))).getByText("We'd love a sunset portrait."),
    ).toBeVisible();
  });

  test("the partner's unverified reply is held and named as theirs, and \"It's from Sam\" confirms it and sends its file on", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await startThread(adminRequest, fakes, {
      clientName: "Avery Lane",
      partner: { email: partner, name: "Sam Lane" },
    });
    const held = await receive(adminRequest, fakes, p, {
      from: `Sam Lane <${partner}>`,
      text: "Is the date still on?",
      files: [PDF],
      authentication: GRAY,
    });
    const row = await keyed(p, held);
    expect(row).toMatchObject({
      direction: "in",
      kind: "reply",
      status: "unverified",
      single_sender: true,
      status_detail:
        "From Sam's address, but Resend couldn't verify it (DKIM gray, DMARC gray), so it's only shown to you. If it's theirs, confirm it.",
    });
    const alert = await lastAlert(fakes);
    expect(alert?.body).toMatchObject({
      subject: "Re: Opening note",
      from: `"Sam Lane (unverified) via the site" <${ALERTS}>`,
      reply_to: p.replyAddress,
    });
    expect(textOf(alert).split("\n")[0]).toBe(
      "[Unverified] Sam Lane's address sent this, but Resend couldn't verify it. Replying still goes to Avery and Sam at their saved address.",
    );
    expect(alert?.body?.attachments).toBeUndefined();
    expect(textOf(alert)).toContain(
      `Attached to the email: a.pdf. Press "It's from Sam" on the thread and they'll be sent to you. Resend keeps them for 30 days.`,
    );
    expect(row?.owner_resend_id).toBe(responseId(alert));
    // Held, it is what Today points at, and not yet the couple writing.
    const before = await lastContact(p.id);
    expect(Date.parse(String(before.last_held_at))).toBe(Date.parse(String(row!.sent_at)));
    expect(before.last_in_at ?? null).toBeNull();

    await openThread(adminPage, p);
    const confirmed = adminPage.waitForResponse((r) => r.url().endsWith("/api/admin/messages"), { timeout: 60_000 });
    await opened(rowOn(adminPage, "Is the date still on?")).getByRole("button", { name: "It's from Sam", exact: true }).click();
    expect((await confirmed).status()).toBe(200);
    await expect(threadStatus(adminPage)).toHaveText("Confirmed.");
    expect(await readMessage(String(row!.id), "status, status_detail")).toMatchObject({
      status: "received",
      status_detail: "Confirmed by you.",
    });
    expect(await countsAsCouple(p.id, row)).toBe(true);

    const followUp = sendsUnder(await fakes.calls("resend"), `alert-files-${row!.id}`);
    expect(followUp).toHaveLength(1);
    expect(sentTo(followUp, OWNER)).toHaveLength(1);
    expect(followUp[0].body).toMatchObject({
      from: `"Sam Lane via the site" <${ALERTS}>`,
      subject: "Re: Opening note",
      reply_to: p.replyAddress,
    });
    expect(textOf(followUp[0]).split("\n")[0]).toBe("You confirmed Sam Lane's email on Avery Lane, so its files are attached.");
    expect(attachmentsOf(followUp[0])).toEqual([
      expect.objectContaining({ filename: "a.pdf", content: b64(PDF.text), content_type: "application/pdf" }),
    ]);
  });

  test("a Cc person's reply with the client copied is shown to the couple and alerted in their conversation; to reply+ alone it stays Julian's; neither counts as the couple writing", async ({
    adminRequest,
    adminPage,
    portalPage,
    fakes,
  }) => {
    const planner = stampedAddress("planner");
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane", cc: [planner] });
    const copied = await receive(adminRequest, fakes, p, {
      from: `Bloom Planning <${planner}>`,
      to: [p.replyAddress],
      cc: [p.email],
      text: "The florist arrives at noon.",
      authentication: VERIFIED,
    });
    const row = await keyed(p, copied);
    expect(row).toMatchObject({ direction: "in", kind: "reply", status: "received", single_sender: true });
    const alert = await lastAlert(fakes);
    // Named by the address before "@", never the display name the email gave.
    expect(alert?.body).toMatchObject({
      subject: "Re: Opening note",
      from: `"${localOf(planner)} via the site" <${ALERTS}>`,
      reply_to: p.replyAddress,
    });
    expect(textOf(alert).split("\n")[0]).toBe(`${planner} (on the Cc list) wrote on Avery Lane:`);
    expect(textOf(alert).trimEnd().split("\n").at(-1)).toBe(
      "Reply to this email and it goes to Avery and the Cc list from the studio address, on the thread.",
    );
    expect(row?.owner_resend_id).toBe(responseId(alert));
    expect((await lastContact(p.id)).last_in_at ?? null).toBeNull();

    const alone = await receive(adminRequest, fakes, p, {
      from: planner,
      text: "Just for you, Julian.",
      authentication: VERIFIED,
    });
    expect(await keyed(p, alone)).toMatchObject({ direction: "in", kind: "reply", status: "received" });
    expect((await lastContact(p.id)).last_in_at ?? null).toBeNull();

    await openThread(adminPage, p);
    const shown = rowOn(adminPage, "The florist arrives at noon.");
    await expect(shown).toContainText(`${planner} (Cc)`);
    await expect(shown).not.toContainText("Not shown to the client");
    await expect(rowOn(adminPage, "Just for you, Julian.")).toContainText("Not shown to the client");

    const portal = await portalPage(p.email);
    await portal.goto(`/portal/projects/${p.id}`);
    const messages = portal.getByRole("list", { name: "Messages" });
    await expect(
      (await openRow(rowOn(portal, "The florist arrives at noon."))).getByText("The florist arrives at noon."),
    ).toBeVisible();
    await expect(messages.getByText("Just for you, Julian.")).toHaveCount(0);
  });

  test("a Cc person's unverified reply is held for Julian, and \"It's from\" confirms it and sends its file on in the couple's conversation", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const planner = stampedAddress("planner");
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane", cc: [planner] });
    const juliansId = freshMessageId("julian");
    await noteSent(adminRequest, p.resendId, juliansId);
    const held = await receive(adminRequest, fakes, p, {
      from: planner,
      text: "Our timeline, attached.",
      files: [PDF],
      authentication: GRAY,
    });
    const row = await keyed(p, held);
    expect(row).toMatchObject({
      direction: "in",
      kind: "reply",
      status: "unverified",
      single_sender: true,
      status_detail: `From ${planner}, but Resend couldn't verify it (DKIM gray, DMARC gray), so it's only shown to you. If it's theirs, confirm it.`,
    });
    const alert = await lastAlert(fakes);
    expect(alert?.body).toMatchObject({
      subject: "Re: Opening note",
      from: `"${localOf(planner)} (unverified) via the site" <${ALERTS}>`,
      reply_to: p.replyAddress,
    });
    expect(textOf(alert).split("\n")[0]).toBe(`[Unverified] ${planner} sent this, but Resend couldn't verify it.`);
    expect(textOf(alert)).toContain(
      `Attached to the email: a.pdf. Press "It's from ${planner}" on the thread and they'll be sent to you. Resend keeps them for 30 days.`,
    );
    expect(row?.owner_resend_id).toBe(responseId(alert));

    await openThread(adminPage, p);
    const heldRow = rowOn(adminPage, "Our timeline, attached.");
    await expect(heldRow).toContainText("Not shown to the client");
    const confirmed = adminPage.waitForResponse((r) => r.url().endsWith("/api/admin/messages"), { timeout: 60_000 });
    await opened(heldRow).getByRole("button", { name: `It's from ${planner}`, exact: true }).click();
    expect((await confirmed).status()).toBe(200);
    await expect(threadStatus(adminPage)).toHaveText("Confirmed.");
    expect((await keyed(p, held))?.status).toBe("received");

    const followUp = sendsUnder(await fakes.calls("resend"), `alert-files-${row!.id}`);
    expect(followUp).toHaveLength(1);
    expect(followUp[0].body).toMatchObject({
      to: OWNER,
      from: `"${localOf(planner)} via the site" <${ALERTS}>`,
      subject: "Re: Opening note",
      reply_to: p.replyAddress,
    });
    expect(textOf(followUp[0]).split("\n")[0]).toBe(
      `You confirmed ${planner}'s email on Avery Lane, so its files are attached.`,
    );
    // It joins Julian's conversation under his own email's Message-ID, and
    // ends as the held alert did, naming who an answer reaches.
    expect(headersOf(followUp[0])["In-Reply-To"]).toBe(juliansId);
    expect(headersOf(followUp[0]).References).toContain(juliansId);
    const lastLine = textOf(followUp[0]).trimEnd().split("\n").at(-1);
    expect(lastLine).toBe(
      "Reply to this email and it goes to Avery and the Cc list from the studio address, on the thread.",
    );
    expect(lastLine).toBe(textOf(alert).trimEnd().split("\n").at(-1));
    expect(attachmentsOf(followUp[0])).toEqual([
      expect.objectContaining({ filename: "a.pdf", content: b64(PDF.text), content_type: "application/pdf" }),
    ]);
    // Confirmed, it is still not the couple writing.
    expect((await lastContact(p.id)).last_in_at ?? null).toBeNull();
  });

  test("a Cc person's alert that fails on the first delivery goes once on the next, and its id is saved", async ({
    adminRequest,
    fakes,
  }) => {
    const planner = stampedAddress("planner");
    const p = await startThread(adminRequest, fakes, { cc: [planner] });
    await fakes.script({ emailFailures: 3 });
    const email = await seedInbound(fakes, p, {
      from: planner,
      cc: [p.email],
      text: "Behind a busy Resend, from the planner.",
      authentication: VERIFIED,
    });
    await postWebhook(adminRequest, receivedEvent(email), 500);
    const row = await keyed(p, email);
    expect(row).toMatchObject({ status: "received", owner_resend_id: null });
    await postWebhook(adminRequest, receivedEvent(email));
    const went = sendsUnder(await fakes.calls("resend"), `alert-${row!.id}`).filter((c) => c.status === 200);
    expect(went).toHaveLength(1);
    expect(textOf(went[0]).split("\n")[0]).toBe(`${planner} (on the Cc list) wrote on E2E Thread:`);
    expect((await readMessage(String(row!.id), "owner_resend_id"))?.owner_resend_id).toBe(responseId(went[0]));
  });

  test("a stranger's held mail can't be confirmed once that address is saved as the partner, whatever its row says", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const stranger = stampedAddress("stranger");
    // As the code before the people rule wrote a stranger's row: a
    // single-sender answer its From fields were never counted for.
    const seeded = await addMessage(p.id, {
      direction: "in",
      kind: "reply",
      status: "unverified",
      statusDetail: STRANGER_DETAIL,
      singleSender: true,
      fromAddr: `Sam Lane <${stranger}>`,
      subject: "Re: Opening note",
      body: "Written before the people rule.",
    });
    const fresh = await receive(adminRequest, fakes, p, {
      from: `Sam Lane <${stranger}>`,
      text: "Written by a stranger now.",
      authentication: VERIFIED,
    });
    const freshRow = await keyed(p, fresh);
    expect(freshRow).toMatchObject({ status: "unverified", status_detail: STRANGER_DETAIL, single_sender: null });

    await seedPeople(p.id, { partner: { email: stranger, name: "Sam Lane" } });
    for (const id of [seeded, String(freshRow!.id)]) {
      const res = await act(adminRequest, "confirm", p.id, id);
      expect(res.status()).toBe(404);
      expect((await res.json()).error).toBe("There's no held message with that id.");
    }
    await openThread(adminPage, p);
    for (const text of ["Written before the people rule.", "Written by a stranger now."]) {
      await expect(rowOn(adminPage, text)).toBeVisible();
      await expect(rowOn(adminPage, text).getByRole("button", { name: /It's from/ })).toHaveCount(0);
    }
  });

  test("the partner's portal post is filed under their address and its alert names them", async ({
    adminRequest,
    portalRequest,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await startThread(adminRequest, fakes, {
      clientName: "Avery Lane",
      partner: { email: partner, name: "Sam Lane" },
    });
    const sam = await portalRequest(partner);
    expect((await postOnPortal(sam, p.id, "Sam here: can we add a family photo?")).status()).toBe(200);
    const alert = await lastAlert(fakes);
    expect(alert?.body).toMatchObject({
      subject: "Re: Opening note",
      from: `"Sam Lane via the site" <${ALERTS}>`,
      reply_to: p.replyAddress,
    });
    expect(textOf(alert).split("\n")[0]).toBe("Sam Lane wrote in the portal on Avery Lane:");
    expect(textOf(alert)).toContain("Sam here: can we add a family photo?");
    const post = (await readMessages(p.id, "kind, from_addr, owner_resend_id")).find((r) => r.kind === "portal");
    expect(post).toMatchObject({ from_addr: partner, owner_resend_id: responseId(alert) });
  });

  test("the client's answer to the partner notice is theirs, kept from the partner's portal, and its alert says to take the partner off first, after the thread's link and above who an answer reaches, in its text and its HTML", async ({
    adminRequest,
    portalPage,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await startThread(adminRequest, fakes, {
      clientName: "Avery Lane",
      partner: { email: partner, name: "Sam Lane" },
    });
    // The notice the client got when the partner was saved (a people notice
    // is an `update` row on the thread).
    const noticeId = freshMessageId("notice");
    const subject = `I added ${partner} to your wedding`;
    await addMessage(p.id, {
      direction: "out",
      kind: "update",
      status: "delivered",
      subject,
      fromAddr: `Julian Perez <${JULIAN}>`,
      toAddr: p.email,
      messageId: noticeId,
      body: `Hi Avery, I added ${partner} to your wedding as your partner.`,
    });
    const answer = await receive(adminRequest, fakes, p, {
      from: `Avery Lane <${p.email}>`,
      subject: `Re: ${subject}`,
      text: "Who is that? Please take them off.",
      headers: { "in-reply-to": noticeId },
      authentication: VERIFIED,
    });
    const row = await keyed(p, answer);
    expect(row).toMatchObject({ direction: "in", kind: "reply", status: "received" });
    expect(await countsAsCouple(p.id, row)).toBe(true);

    const alert = await lastAlert(fakes);
    const lines = textOf(alert).trimEnd().split("\n");
    expect(lines[0]).toBe(`Avery answered the note about ${partner}:`);
    expect(lines.at(-2)).toBe(`Take ${partner} off first if they shouldn't get your answer.`);
    expect(lines.at(-1)).toBe("Reply to this email and it goes to Avery and Sam from the studio address, on the thread.");
    expect(textOf(alert)).toContain("Who is that? Please take them off.");
    // The line about the partner stands right after the thread's link and
    // before who an answer reaches, in the text and in the HTML alike.
    expectFooter(alert, FOOTER.relay("Avery and Sam", partner), {
      openThread: threadUrlOf("http://localhost:3100", p.id),
    });

    // In the client's portal, never in the partner's.
    const portal = await portalPage(p.email);
    await portal.goto(`/portal/projects/${p.id}`);
    const asked = rowOn(portal, "Who is that? Please take them off.");
    await expect((await openRow(asked)).getByText("Who is that? Please take them off.")).toBeVisible();
    await portalPage(partner);
    await portal.goto(`/portal/projects/${p.id}`);
    const theirs = portal.getByRole("list", { name: "Messages" });
    await expect((await openRow(openingRow(portal))).getByText("Opening note", { exact: true })).toBeVisible();
    await expect(theirs.getByText("Who is that? Please take them off.")).toHaveCount(0);

    // Julian takes the partner off, then answers from Gmail: the client alone.
    await patchProject(p.id, { partner_email: null });
    await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: "Done, they're off the project.",
      authentication: VERIFIED,
    });
    const calls = await fakes.calls("resend");
    const relay = sentTo(calls, p.email).at(-1);
    expect(relay?.body?.text).toBe("Done, they're off the project.");
    expect(relay?.body?.to).toBe(p.email);
    expect(relay?.body?.cc).toBeUndefined();
    expect(sentTo(calls, partner).some((c) => c.body?.text === "Done, they're off the project.")).toBe(false);
  });

  test("the partner's answer to the portal invite is theirs, and a sign-in link it quotes is stored, shown and alerted without its token", async ({
    adminRequest,
    portalPage,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await startThread(adminRequest, fakes, {
      clientName: "Avery Lane",
      partner: { email: partner, name: "Sam Lane" },
    });
    const invited = await adminRequest.post("/api/admin/people", {
      data: { projectId: p.id, action: "invite-partner", email: partner, key: crypto.randomUUID() },
      ...FIRST_BUILD,
    });
    expect(invited.status(), await invited.text()).toBe(200);
    const invite = sentTo(await fakes.calls("resend"), partner).at(-1);
    expect(invite?.body?.reply_to).toBe(p.replyAddress);
    const subject = String(invite?.body?.subject);
    expect(subject.startsWith("Your client portal for ")).toBe(true);
    const link = textOf(invite).match(/https?:\/\/\S+\/portal\/verify\?token=\S+/)?.[0];
    expect(link, "the invite carried no sign-in link").toBeTruthy();
    const token = link!.split("token=")[1];
    expect(token.length).toBeGreaterThan(10);
    // Gmail's quote of the invite, and the same link as a Safe Links-style
    // wrapper rewrites it.
    const wrapped = `https://safelinks.example.test/?url=${encodeURIComponent(link!)}&data=05`;
    const quote = [
      `On Mon, Dec 7, 2026 at 10:00 AM Julian Perez Photography <${ALERTS}> wrote:`,
      ...textOf(invite)
        .split("\n")
        .map((line) => `> ${line}`),
      `> ${wrapped}`,
    ].join("\n");

    // Written above the quote: the partner's own reply, received.
    const answer = await receive(adminRequest, fakes, p, {
      from: `Sam Lane <${partner}>`,
      subject: `Re: ${subject}`,
      text: `Thanks, I'm in.\n\n${quote}`,
      authentication: VERIFIED,
    });
    expect(await keyed(p, answer)).toMatchObject({
      direction: "in",
      kind: "reply",
      status: "received",
      from_addr: `Sam Lane <${partner}>`,
      body_text: "Thanks, I'm in.",
    });

    // Only a photo above the quote: the whole quote is stored, token removed.
    const photoOnly = await receive(adminRequest, fakes, p, {
      from: `Sam Lane <${partner}>`,
      subject: `Re: ${subject}`,
      text: quote,
      html: `<div><img src="cid:selfie@e2e"></div><blockquote>The invite.</blockquote>`,
      files: [bodyPhoto("selfie", 2_000_000)],
      authentication: VERIFIED,
    });
    const row = await keyed(p, photoOnly);
    expect(row).toMatchObject({ direction: "in", kind: "reply", status: "received" });
    const stored = String(row?.body_text);
    expect(stored).toContain("/portal/verify?token=removed");
    expect(stored).toContain("%2Fportal%2Fverify%3Ftoken%3Dremoved");
    expect(stored).not.toContain(token);
    const alert = await lastAlert(fakes);
    expect(textOf(alert)).toContain("/portal/verify?token=removed");
    expect(attachmentsOf(alert).map((a) => a.filename)).toEqual(["selfie"]);
    // No row and no alert keeps a working token.
    for (const r of await readMessages(p.id, "body_text")) expect(String(r.body_text ?? "")).not.toContain(token);
    for (const a of alertsTo(await fakes.calls("resend"))) expect(JSON.stringify(a.body)).not.toContain(token);

    // The client's portal shows the partner's answer, without the token. The
    // quote is drawn from its text, each address a link reading its host, so
    // the sign-in link's address shows in its href, token removed.
    const portal = await portalPage(p.email);
    await portal.goto(`/portal/projects/${p.id}`);
    const messages = portal.getByRole("list", { name: "Messages" });
    await expect((await openRow(rowOn(portal, "Thanks, I'm in."))).getByText("Thanks, I'm in.")).toBeVisible();
    await expect(messages.locator('a[href$="/portal/verify?token=removed"]')).not.toHaveCount(0);
    await expect(messages).not.toContainText(token);
    expect(await messages.innerHTML()).not.toContain(token);
  });

  test("the partner's answer to the invite never sets the thread's subject, nor does Julian's relay under it, so Compose still asks for one", async ({
    adminRequest,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await startThread(adminRequest, fakes, {
      clientName: "Avery Lane",
      partner: { email: partner, name: "Sam Lane" },
      opening: null,
    });
    const invited = await adminRequest.post("/api/admin/people", {
      data: { projectId: p.id, action: "invite-partner", email: partner, key: crypto.randomUUID() },
      ...FIRST_BUILD,
    });
    expect(invited.status(), await invited.text()).toBe(200);
    const invite = sentTo(await fakes.calls("resend"), partner).at(-1);
    expect(invite?.body?.reply_to).toBe(p.replyAddress);
    const subject = String(invite?.body?.subject);

    const answer = await receive(adminRequest, fakes, p, {
      from: `Sam Lane <${partner}>`,
      subject: `Re: ${subject}`,
      text: "Thanks, I'm in.",
      authentication: VERIFIED,
    });
    expect(await keyed(p, answer)).toMatchObject({ direction: "in", kind: "reply", status: "received" });

    await receive(adminRequest, fakes, p, {
      from: ADMIN,
      subject: `Re: ${subject}`,
      text: "Glad you're in.",
      authentication: VERIFIED,
    });
    const relay = sentTo(await fakes.calls("resend"), p.email).at(-1);
    expect(relay?.body?.text).toBe("Glad you're in.");
    expect(toOf(relay)).toEqual([p.email, partner]);

    const res = await adminRequest.post("/api/admin/send-email", { data: { projectId: p.id, body: "Next steps." } });
    expect(res.status()).toBe(422);
    expect((await res.json()).error).toBe("Write a subject first.");
  });

  test("someone copied from Compose for one email only is a stranger when they answer: held, never confirmed", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const oneOff = stampedAddress("florist");
    const sentId = await compose(adminRequest, p, "Copying the florist on this one.", { cc: [oneOff] });
    const sent = sendCall(await fakes.calls("resend"), sentId);
    expect(ccOf(sent)).toEqual([oneOff]);
    expect(bccOf(sent)).toEqual([OWNER]);
    // Not kept: the project's Cc list is still empty.
    expect((await readProject(p.id, "cc_emails")).cc_emails).toEqual([]);

    const answer = await receive(adminRequest, fakes, p, {
      from: `Bloom Florist <${oneOff}>`,
      text: "Happy to help with the flowers.",
      authentication: VERIFIED,
    });
    const row = await keyed(p, answer);
    expect(row).toMatchObject({
      direction: "in",
      status: "unverified",
      status_detail: STRANGER_DETAIL,
      single_sender: null,
      owner_resend_id: null,
    });
    const alert = await lastAlert(fakes);
    expect(alert?.body?.subject).toMatch(/^\[Held for review\]/);
    expect(alert?.body?.reply_to).toBeUndefined();
    expect((await act(adminRequest, "confirm", p.id, String(row!.id))).status()).toBe(404);
  });

  test("a second photographer copied on Julian's answer gets no relay copy, and one copied from Compose answers as a photographer, for Julian only", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const planner = stampedAddress("planner");
    const p = await startThread(adminRequest, fakes, {
      clientName: "Avery Lane",
      partner: { email: partner, name: "Sam Lane" },
      cc: [planner],
    });
    const second = await addPhotographer(adminRequest, p.id);
    const answer = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.replyAddress],
      cc: [`Sam Second <${second}>`],
      text: "Copying our second shooter.",
      authentication: VERIFIED,
    });
    let calls = await fakes.calls("resend");
    const relay = sentTo(calls, p.email).at(-1);
    expect(relay?.body?.text).toBe("Copying our second shooter.");
    expect(toOf(relay)).toEqual([p.email, partner]);
    expect(ccOf(relay)).toEqual([planner]);
    expect(sentTo(calls, second)).toHaveLength(0);
    expect(ccTo(calls, second)).toHaveLength(0);
    expect(noticesTo(calls)).toHaveLength(0);
    expect(await keyed(p, answer)).toBeNull();

    // Copied from Compose for this email alone (a second photographer is
    // never kept), they answer as a second photographer.
    const sentId = await compose(adminRequest, p, "Second shooter, the plan is below.", { cc: [second] });
    calls = await fakes.calls("resend");
    const copied = sendCall(calls, sentId);
    expect(toOf(copied)).toEqual([p.email, partner]);
    expect(ccOf(copied)).toEqual([second]);
    const reply = await receive(adminRequest, fakes, p, {
      from: `Sam Second <${second}>`,
      text: "Got the plan.",
      authentication: VERIFIED,
    });
    expect(await keyed(p, reply)).toMatchObject({ direction: "in", kind: "reply", status: "received" });
    const alert = await lastAlert(fakes);
    expect(alert?.body).toMatchObject({
      subject: "Sam Second (second photographer) on Avery Lane: Opening note",
      reply_to: second,
    });
    expect((await lastContact(p.id)).last_in_at ?? null).toBeNull();
    await openThread(adminPage, p);
    await expect(rowOn(adminPage, "Got the plan.")).toContainText("Not shown to the client");
  });
});

test.describe("Julian's answers by the people rule", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("an answer goes to the people it didn't reach: the client and the partner in To, the Cc list in Cc; one that reached both is filed", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const planner = stampedAddress("planner");
    const p = await startThread(adminRequest, fakes, {
      clientName: "Avery Lane",
      partner: { email: partner, name: "Sam Lane" },
      cc: [planner],
    });

    // To reply+ alone: To the client and the partner, Cc the list.
    const alone = await receive(adminRequest, fakes, p, { from: ADMIN, text: "See you Saturday.", authentication: VERIFIED });
    let relay = sentTo(await fakes.calls("resend"), p.email).at(-1);
    expect(relay?.body?.text).toBe("See you Saturday.");
    expect(toOf(relay)).toEqual([p.email, partner]);
    expect(ccOf(relay)).toEqual([planner]);
    expect(bccOf(relay)).toEqual([]);
    expect(await keyed(p, alone, "relay-")).toMatchObject({
      direction: "out",
      kind: "relay",
      status: "sent",
      to_addr: `${p.email}, ${partner}`,
      cc_addr: planner,
    });

    // The partner in Cc had it: To the client, Cc the list.
    const ccPartner = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.replyAddress],
      cc: [`Sam Lane <${partner}>`],
      text: "Sam, this one is for you too.",
      authentication: VERIFIED,
    });
    relay = sentTo(await fakes.calls("resend"), p.email).at(-1);
    expect(relay?.body?.text).toBe("Sam, this one is for you too.");
    expect(relay?.body?.to).toBe(p.email);
    expect(ccOf(relay)).toEqual([planner]);
    expect(await keyed(p, ccPartner, "relay-")).toMatchObject({
      to_addr: p.email,
      cc_addr: planner,
      status_detail: "Sam had it from your Gmail.",
    });

    // The client had it: To the partner, Cc the list.
    const toClient = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.email],
      cc: [p.replyAddress],
      text: "Avery, the timeline is set.",
      authentication: VERIFIED,
    });
    relay = sentTo(await fakes.calls("resend"), partner).at(-1);
    expect(relay?.body?.text).toBe("Avery, the timeline is set.");
    expect(relay?.body?.to).toBe(partner);
    expect(ccOf(relay)).toEqual([planner]);
    expect(await keyed(p, toClient, "relay-")).toMatchObject({
      to_addr: partner,
      cc_addr: planner,
      status_detail: "Avery had it from your Gmail.",
    });

    // Both of the couple had it: filed, and nobody on the Cc list gets a copy
    // addressed only to them.
    const copiesBefore = ccTo(await fakes.calls("resend"), planner).length;
    const both = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.email, partner],
      cc: [p.replyAddress],
      text: "To you both.",
      authentication: VERIFIED,
    });
    const calls = await fakes.calls("resend");
    expect(ccTo(calls, planner)).toHaveLength(copiesBefore);
    expect(await keyed(p, both)).toMatchObject({
      direction: "out",
      kind: "imported",
      status: "sent",
      to_addr: `${p.email}, ${partner}`,
      cc_addr: p.replyAddress,
    });
    expect(await keyed(p, both, "relay-")).toBeNull();
    expect(noticesTo(calls)).toHaveLength(0);
    expect(await countsAsJulian(p.id, await keyed(p, both))).toBe(true);

    // Shown to the couple; its line shows who it went to, with no Cc.
    await openThread(adminPage, p);
    const filed = rowOn(adminPage, "To you both.");
    await expect(filed).toContainText("To: Avery, Sam");
    await expect(filed).not.toContainText("Cc:");
    await expect(filed).not.toContainText("Not shown to the client");
  });

  test("an answer that also went to someone not on the project is filed, and the notice names whichever of the couple it missed", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await startThread(adminRequest, fakes, {
      clientName: "Avery Lane",
      partner: { email: partner, name: "Sam Lane" },
    });
    const lastNotice = async () => textOf(noticesTo(await fakes.calls("resend")).at(-1));
    const filedFor = (missed: string) =>
      `It was filed, not sent: it also went to ${VENUE}, who aren't on the project, so ${missed} didn't get it. Write it in Compose to send it to Avery and Sam. To copy ${VENUE} from now on, add them to the Cc list.`;

    // To reply+ and the venue: neither of the couple had it.
    const venueOnly = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.replyAddress],
      cc: [`Riverside Venue <${VENUE}>`],
      text: "Looping in the venue.",
      authentication: VERIFIED,
    });
    expect(await keyed(p, venueOnly)).toMatchObject({ direction: "out", kind: "imported", status: "sent" });
    expect(await countsAsJulian(p.id, await keyed(p, venueOnly))).toBe(false);
    expect(await lastNotice()).toContain(filedFor("Avery and Sam"));

    // The client and the venue: the partner missed it.
    const withClient = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.replyAddress],
      cc: [p.email, VENUE],
      text: "Avery and the venue have this.",
      authentication: VERIFIED,
    });
    expect(await keyed(p, withClient)).toMatchObject({ direction: "out", kind: "imported", status: "sent" });
    expect(await countsAsJulian(p.id, await keyed(p, withClient))).toBe(true);
    expect(await lastNotice()).toContain(filedFor("Sam"));

    // The partner and the venue: the client missed it.
    const withPartner = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.replyAddress],
      cc: [partner, VENUE],
      text: "Sam and the venue have this.",
      authentication: VERIFIED,
    });
    expect(await keyed(p, withPartner)).toMatchObject({ direction: "out", kind: "imported", status: "sent" });
    expect(await countsAsJulian(p.id, await keyed(p, withPartner))).toBe(true);
    expect(await lastNotice()).toContain(filedFor("Avery"));

    const calls = await fakes.calls("resend");
    expect(noticesTo(calls)).toHaveLength(3);
    for (const email of [venueOnly, withClient, withPartner]) expect(await keyed(p, email, "relay-")).toBeNull();
    expect(sentTo(calls, p.email)).toHaveLength(1);
    expect(sentTo(calls, partner)).toHaveLength(1);
    expect(sentTo(calls, VENUE)).toHaveLength(0);

    await openThread(adminPage, p);
    await expect(rowOn(adminPage, "Looping in the venue.")).toContainText("Not shown to the client");
    for (const text of ["Avery and the venue have this.", "Sam and the venue have this."]) {
      await expect(rowOn(adminPage, text)).toBeVisible();
      await expect(rowOn(adminPage, text)).not.toContainText("Not shown to the client");
    }
    await expect(adminPage.getByRole("button", { name: ANY_RELEASE })).toHaveCount(0);
  });

  test("an answer to someone not on the project with nothing above the quote records nothing, and the notice says what didn't go", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const quoteHeader = `On Mon, Nov 17, 2026 at 3:04 PM Avery Lane via the site <${ALERTS}> wrote:`;
    const notSent = `It wasn't sent: it also went to ${VENUE}, who aren't on the project, so Avery didn't get it. Write it in Compose to send it to Avery. To copy ${VENUE} from now on, add them to the Cc list.`;
    const notices = async () => noticesTo(await fakes.calls("resend")).map(textOf);
    const nothingRecorded = async (email: SeededEmail) => {
      expect(await keyed(p, email)).toBeNull();
      expect(await keyed(p, email, "relay-")).toBeNull();
    };

    // Written inside the quote of an alert, with no lead-in and no file.
    const inQuote = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.replyAddress],
      cc: [VENUE],
      text: `${quoteHeader}\n\n> Can we do Saturday?\n\nYes, Saturday works.`,
      authentication: VERIFIED,
    });
    await nothingRecorded(inQuote);
    let sent = await notices();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(notSent);
    expect(sent[0]).toContain(`It went straight to ${VENUE} with the site's alert text in it.`);

    // Only a 2 MB image pasted in the body, the quote trimmed.
    const image = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.replyAddress],
      cc: [VENUE],
      text: "[image: shot.png]",
      html: '<div><img src="cid:shot@e2e"></div>',
      files: [bodyPhoto("shot", 2_000_000)],
      authentication: VERIFIED,
    });
    await nothingRecorded(image);
    sent = await notices();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain(notSent);
    expect(sent[1]).not.toContain("alert text");

    // A lead-in above inline answers: the lead-in is filed, for Julian only.
    const leadIn = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.replyAddress],
      cc: [VENUE],
      text: `Answers below.\n\n${quoteHeader}\n\n> How many hours?\n\nEight.`,
      authentication: VERIFIED,
    });
    expect(await keyed(p, leadIn)).toMatchObject({
      direction: "out",
      kind: "imported",
      status: "sent",
      body_text: "Answers below.",
    });
    expect(await keyed(p, leadIn, "relay-")).toBeNull();
    sent = await notices();
    expect(sent).toHaveLength(3);
    expect(sent[2]).toContain(
      `It was filed, not sent: it also went to ${VENUE}, who aren't on the project, so Avery didn't get it.`,
    );

    // To the client, Cc reply+ and the venue, answered inside the quote: the
    // client had it, so nothing says it wasn't sent.
    const clientHadIt = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.email],
      cc: [p.replyAddress, VENUE],
      text: `${quoteHeader}\n\n> Saturday?\n\nYes.`,
      authentication: VERIFIED,
    });
    await nothingRecorded(clientHadIt);
    const last = (await notices()).at(-1);
    expect(last).not.toContain("It wasn't sent");
    expect(last).not.toContain("It was filed, not sent");
    expect(last).not.toContain("didn't get it");

    const calls = await fakes.calls("resend");
    expect(sentTo(calls, p.email)).toHaveLength(1);
    expect(sentTo(calls, VENUE)).toHaveLength(0);
    await openThread(adminPage, p);
    await expect(rowOn(adminPage, "Answers below.")).toContainText("Not shown to the client");
  });

  test("relays reach the couple and the Cc list: a Bcc to the partner isn't seen, files alone go as \"Attached: …\", and a keyed form link loses its key", async ({
    adminRequest,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const planner = stampedAddress("planner");
    const p = await startThread(adminRequest, fakes, {
      clientName: "Avery Lane",
      partner: { email: partner, name: "Sam Lane" },
      cc: [planner],
    });

    // The partner in Bcc: the site sees To reply+ only, so both get it.
    const bcc = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      bcc: [partner],
      text: "Sam, you're in Bcc on this.",
      authentication: VERIFIED,
    });
    let relay = sentTo(await fakes.calls("resend"), p.email).at(-1);
    expect(relay?.body?.text).toBe("Sam, you're in Bcc on this.");
    expect(toOf(relay)).toEqual([p.email, partner]);
    expect(ccOf(relay)).toEqual([planner]);
    expect(await keyed(p, bcc, "relay-")).toMatchObject({ status: "sent", to_addr: `${p.email}, ${partner}` });

    // Only a PDF under the quote: "Attached: …" to both.
    const quoteOnly = `On Mon, Nov 17, 2026 at 3:04 PM Avery Lane via the site <${ALERTS}> wrote:\n\n> Can you send the contract?`;
    await receive(adminRequest, fakes, p, { from: ADMIN, text: quoteOnly, files: [PDF], authentication: VERIFIED });
    relay = sentTo(await fakes.calls("resend"), p.email).at(-1);
    expect(relay?.body?.text).toBe("Attached: a.pdf.");
    expect(toOf(relay)).toEqual([p.email, partner]);
    expect(attachmentsOf(relay)).toEqual([{ filename: "a.pdf", content: b64(PDF.text), content_type: "application/pdf" }]);

    // The project's keyed questionnaire link: with a Cc on the relay, it goes
    // without its key, in the email and on the row, its HTML too.
    const key = formKeyFor(p.id);
    const form = `http://localhost:3100/questionnaire/weddings?project=${p.id}`;
    const linked = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: `The questionnaire: ${form}&key=${key}`,
      html: `<div>The <a href="${form}&amp;key=${key}">questionnaire</a></div>`,
      authentication: VERIFIED,
    });
    relay = sentTo(await fakes.calls("resend"), p.email).at(-1);
    expect(relay?.body?.text).toBe(`The questionnaire: ${form}`);
    expect(ccOf(relay)).toEqual([planner]);
    expect(JSON.stringify(relay?.body)).not.toContain(key);
    const linkedRow = await keyed(p, linked, "relay-");
    expect(linkedRow).toMatchObject({
      status: "sent",
      body_text: `The questionnaire: ${form}`,
      body_html: `<p>The <a href="${form}">questionnaire</a></p>`,
    });
    expect(String(linkedRow?.body_html)).not.toContain(key);
    expect(noticesTo(await fakes.calls("resend"))).toHaveLength(0);
  });
});

test.describe("Release, to who is on the project now", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  const NOBODY_LEFT = "Nobody it was held for is on the project at that address now. Write it in Compose.";
  // Every send the fake took that went to someone other than Julian (his
  // alerts and notices to OWNER, the sign-in links the fixtures send to
  // ADMIN).
  const toPeople = (calls: FakeCall[]) =>
    calls.filter(
      (c) => c.method === "POST" && c.path === "/emails" && !toOf(c).some((a) => a === OWNER || a === ADMIN),
    );

  test("a held answer goes to the couple; once the partner is taken off, only to the client, with a line naming the partner", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await startThread(adminRequest, fakes, {
      clientName: "Avery Lane",
      partner: { email: partner, name: "Sam Lane" },
    });
    const first = await receive(adminRequest, fakes, p, { from: ADMIN, text: "Held for you both.", authentication: FAILED });
    const second = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: "Held, then Sam was taken off.",
      authentication: FAILED,
    });
    const firstRow = await keyed(p, first);
    expect(firstRow).toMatchObject({
      direction: "out",
      kind: "relay",
      status: "unverified",
      to_addr: `${p.email}, ${partner}`,
      status_detail:
        "Sent from your address, but Resend couldn't verify it (DKIM fail, DMARC fail), so it's waiting for you to send it.",
    });
    expect(toPeople(await fakes.calls("resend"))).toHaveLength(1);

    await openThread(adminPage, p);
    await expect(
      opened(rowOn(adminPage, "Held for you both.")).getByRole("button", { name: "Release to Avery and Sam", exact: true }),
    ).toBeVisible();
    expect((await act(adminRequest, "release", p.id, String(firstRow!.id))).status()).toBe(200);
    let sent = sentTo(await fakes.calls("resend"), p.email).at(-1);
    expect(sent?.body?.text).toBe("Held for you both.");
    expect(toOf(sent)).toEqual([p.email, partner]);
    expect(sent?.body?.cc).toBeUndefined();

    await patchProject(p.id, { partner_email: null });
    await adminPage.reload();
    const secondRow = rowOn(adminPage, "Held, then Sam was taken off.");
    await expect(opened(secondRow).getByRole("button", { name: "Release to Avery", exact: true })).toBeVisible();
    await expect(opened(secondRow).getByText(notToLine(partner))).toBeVisible();
    const toPartner = sentTo(await fakes.calls("resend"), partner).length;
    expect((await act(adminRequest, "release", p.id, String((await keyed(p, second))!.id))).status()).toBe(200);
    const calls = await fakes.calls("resend");
    sent = sentTo(calls, p.email).at(-1);
    expect(sent?.body?.text).toBe("Held, then Sam was taken off.");
    expect(sent?.body?.to).toBe(p.email);
    expect(sentTo(calls, partner)).toHaveLength(toPartner);
  });

  test("a held answer for the partner and the Cc list can't go once the partner is taken off, nor one whose people are all gone", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const planner = stampedAddress("planner");
    const p = await startThread(adminRequest, fakes, {
      clientName: "Avery Lane",
      partner: { email: partner, name: "Sam Lane" },
      cc: [planner],
    });
    // The client had it from Gmail, so the relay it waits for is To the
    // partner, Cc the list.
    const forPartner = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      to: [p.email],
      cc: [p.replyAddress],
      text: "Avery has this; Sam and the planner don't yet.",
      authentication: FAILED,
    });
    const forAll = await receive(adminRequest, fakes, p, { from: ADMIN, text: "Held for everyone.", authentication: FAILED });
    const partnerRow = await keyed(p, forPartner);
    expect(partnerRow).toMatchObject({ kind: "relay", status: "unverified", to_addr: partner, cc_addr: planner });
    const allRow = await keyed(p, forAll);
    expect(allRow).toMatchObject({
      kind: "relay",
      status: "unverified",
      to_addr: `${p.email}, ${partner}`,
      cc_addr: planner,
    });

    // The partner taken off: nobody in its To is left, so the planner in its
    // Cc gets no copy addressed only to them.
    await patchProject(p.id, { partner_email: null });
    let res = await act(adminRequest, "release", p.id, String(partnerRow!.id));
    expect(res.status()).toBe(409);
    expect((await res.json()).error).toBe(NOBODY_LEFT);
    let calls = await fakes.calls("resend");
    expect(toPeople(calls)).toHaveLength(1);
    expect(ccTo(calls, planner)).toHaveLength(1);

    // The client's address changed and the Cc list emptied too: nobody it
    // was held for is on the project.
    await patchProject(p.id, { email: stampedAddress("client-new"), cc_emails: [] });
    res = await act(adminRequest, "release", p.id, String(allRow!.id));
    expect(res.status()).toBe(409);
    expect((await res.json()).error).toBe(NOBODY_LEFT);
    calls = await fakes.calls("resend");
    expect(toPeople(calls)).toHaveLength(1);

    await openThread(adminPage, p);
    for (const text of ["Avery has this; Sam and the planner don't yet.", "Held for everyone."]) {
      await expect(rowOn(adminPage, text)).toBeVisible();
      await expect(rowOn(adminPage, text).getByRole("button", { name: ANY_RELEASE })).toHaveCount(0);
    }
  });

  test("a held answer for the couple whose client address changed since goes to the partner alone, with a line naming the old address", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await startThread(adminRequest, fakes, {
      clientName: "Avery Lane",
      partner: { email: partner, name: "Sam Lane" },
    });
    const held = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: "Held, then Avery's address changed.",
      authentication: FAILED,
    });
    const row = await keyed(p, held);
    expect(row).toMatchObject({ kind: "relay", status: "unverified", to_addr: `${p.email}, ${partner}` });
    const newAddress = stampedAddress("client-new");
    await patchProject(p.id, { email: newAddress });

    await openThread(adminPage, p);
    const heldRow = rowOn(adminPage, "Held, then Avery's address changed.");
    await expect(opened(heldRow).getByRole("button", { name: "Release to Sam", exact: true })).toBeVisible();
    await expect(opened(heldRow).getByText(notToLine(p.email))).toBeVisible();
    expect((await act(adminRequest, "release", p.id, String(row!.id))).status()).toBe(200);
    const calls = await fakes.calls("resend");
    const sent = sentTo(calls, partner).at(-1);
    expect(sent?.body?.text).toBe("Held, then Avery's address changed.");
    expect(sent?.body?.to).toBe(partner);
    expect(sentTo(calls, newAddress)).toHaveLength(0);
    expect(sentTo(calls, p.email)).toHaveLength(1);
  });

  test("an old hold for others goes to the client's address now and never the venue; one with no To goes to the client; one whose only To changed address can't go", async ({
    adminRequest,
    adminPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes);
    const unverified =
      "Sent from your address, but Resend couldn't verify it (DKIM fail, DMARC fail), so it's waiting for you to send it.";
    // Held rows as the code before the people rule wrote them.
    const held = (body: string, row: { toAddr?: string; ccAddr?: string; statusDetail: string }) =>
      addMessage(p.id, {
        direction: "out",
        kind: "relay",
        status: "unverified",
        subject: "Re: Opening note",
        fromAddr: ADMIN,
        messageId: freshMessageId("held"),
        body,
        ...row,
      });
    const forOthers = {
      toAddr: p.email,
      ccAddr: `Riverside Venue <${VENUE}>`,
      statusDetail: `It also went to ${VENUE}, so it wasn't sent to E2E. Release sends it to E2E only.`,
    };
    const before = await held("Held for the venue, released before the address changed.", forOthers);
    const after = await held("Held for the venue, released after the address changed.", forOthers);
    const toOld = await held("A hold to the client's old address.", { toAddr: p.email, statusDetail: unverified });
    const noTo = await held("A hold with no To recorded.", { statusDetail: unverified });
    const heldNow = await receive(adminRequest, fakes, p, {
      from: ADMIN,
      text: "Held, then the address changed.",
      authentication: FAILED,
    });
    const heldRow = await keyed(p, heldNow);
    expect(heldRow).toMatchObject({ kind: "relay", status: "unverified", to_addr: p.email });

    // As its detail promised: to the client alone, never the venue.
    expect((await act(adminRequest, "release", p.id, before)).status()).toBe(200);
    let calls = await fakes.calls("resend");
    let sent = sentTo(calls, p.email).at(-1);
    expect(sent?.body?.text).toBe("Held for the venue, released before the address changed.");
    expect(sent?.body?.to).toBe(p.email);
    expect(sent?.body?.cc).toBeUndefined();
    expect(sentTo(calls, VENUE)).toHaveLength(0);
    expect(ccTo(calls, VENUE)).toHaveLength(0);

    // The client's address corrected since.
    const newAddress = stampedAddress("client-new");
    await patchProject(p.id, { email: newAddress });
    await openThread(adminPage, p);
    for (const text of ["Held for the venue, released after the address changed.", "A hold with no To recorded."]) {
      await expect(opened(rowOn(adminPage, text)).getByRole("button", { name: "Release to E2E", exact: true })).toBeVisible();
    }
    for (const text of ["A hold to the client's old address.", "Held, then the address changed."]) {
      await expect(rowOn(adminPage, text)).toBeVisible();
      await expect(rowOn(adminPage, text).getByRole("button", { name: ANY_RELEASE })).toHaveCount(0);
    }

    // The old hold for others: to the new address only.
    expect((await act(adminRequest, "release", p.id, after)).status()).toBe(200);
    calls = await fakes.calls("resend");
    sent = sentTo(calls, newAddress).at(-1);
    expect(sent?.body?.text).toBe("Held for the venue, released after the address changed.");
    expect(sent?.body?.to).toBe(newAddress);
    expect(sent?.body?.cc).toBeUndefined();
    expect(sentTo(calls, p.email)).toHaveLength(2);
    expect(sentTo(calls, VENUE)).toHaveLength(0);
    expect(ccTo(calls, VENUE)).toHaveLength(0);

    // A hold whose only To is the old address: nothing goes, to either.
    for (const id of [toOld, String(heldRow!.id)]) {
      const res = await act(adminRequest, "release", p.id, id);
      expect(res.status()).toBe(409);
      expect((await res.json()).error).toBe(NOBODY_LEFT);
    }
    calls = await fakes.calls("resend");
    expect(sentTo(calls, p.email)).toHaveLength(2);
    expect(sentTo(calls, newAddress)).toHaveLength(1);

    // A hold with no To recorded: to the client.
    expect((await act(adminRequest, "release", p.id, noTo)).status()).toBe(200);
    calls = await fakes.calls("resend");
    expect(sentTo(calls, newAddress).at(-1)?.body?.text).toBe("A hold with no To recorded.");
    expect(sentTo(calls, newAddress)).toHaveLength(2);
    expect(sentTo(calls, VENUE)).toHaveLength(0);
  });
});

test.describe("delivery events on a send with several recipients", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  // A project whose sends go To the client and the partner, Cc the planner.
  const couple = async (request: APIRequestContext, fakes: Pick<Fakes, "calls">) => {
    const partner = stampedAddress("partner");
    const planner = stampedAddress("planner");
    const p = await startThread(request, fakes, {
      clientName: "Avery Lane",
      partner: { email: partner, name: "Sam Lane" },
      cc: [planner],
    });
    return { p, partner, planner };
  };

  test("a send reads Delivered once anyone has it, whichever event comes first, and notes and alerts the Cc address it didn't reach", async ({
    adminRequest,
    fakes,
  }) => {
    const { p, partner, planner } = await couple(adminRequest, fakes);
    const [opening] = sentTo(await fakes.calls("resend"), p.email);
    expect(toOf(opening)).toEqual([p.email, partner]);
    expect(ccOf(opening)).toEqual([planner]);
    expect(bccOf(opening)).toEqual([OWNER]);
    const second = await compose(adminRequest, p, "One more thing.");
    const note = `Didn't reach ${planner}: ${NO_MAILBOX}.`;

    // The Cc address bounces, then the client's copy is delivered.
    await postWebhook(adminRequest, bouncedEvent(p.resendId, planner));
    expect(await sendRow(p.resendId)).toEqual({ status: "bounced", status_detail: note });
    await postWebhook(adminRequest, deliveredEvent(p.resendId, p.email));
    expect(await sendRow(p.resendId)).toEqual({ status: "delivered", status_detail: note });

    // Delivered first, then the Cc address bounces.
    await postWebhook(adminRequest, deliveredEvent(second, p.email));
    await postWebhook(adminRequest, bouncedEvent(second, planner));
    expect(await sendRow(second)).toEqual({ status: "delivered", status_detail: note });

    const alerts = deliveryAlerts(await fakes.calls("resend"));
    expect(alerts.map(keyOf)).toEqual([
      `bounced-${p.resendId}-${mailHash(planner)}`,
      `bounced-${second}-${mailHash(planner)}`,
    ]);
    for (const alert of alerts) {
      expect(alert.status).toBe(200);
      expect(alert.body?.subject).toBe(`An email to ${planner} bounced`);
      expect(textOf(alert)).toContain("They're on the Cc list for Avery Lane. Take them off if the address is wrong.");
    }
  });

  test("a failure sets the status only while the send is still at sent, and each address is noted and alerted once", async ({
    adminRequest,
    fakes,
  }) => {
    const { p, partner, planner } = await couple(adminRequest, fakes);
    const second = await compose(adminRequest, p, "Two addresses bounce.");
    const third = await compose(adminRequest, p, "One address bounces twice.");
    const clientNote = `Didn't reach ${p.email}: ${NO_MAILBOX}.`;

    // The client's bounce while it is still at sent, then the partner's
    // delivery: delivered, the note kept.
    await postWebhook(adminRequest, bouncedEvent(p.resendId, p.email));
    expect(await sendRow(p.resendId)).toEqual({ status: "bounced", status_detail: clientNote });
    await postWebhook(adminRequest, deliveredEvent(p.resendId, partner));
    expect(await sendRow(p.resendId)).toEqual({ status: "delivered", status_detail: clientNote });

    // Two addresses bounce: two notes.
    await postWebhook(adminRequest, bouncedEvent(second, p.email));
    await postWebhook(adminRequest, bouncedEvent(second, planner, "Mailbox is full"));
    expect(await sendRow(second)).toEqual({
      status: "bounced",
      status_detail: `${clientNote} Didn't reach ${planner}: Mailbox is full.`,
    });

    // One address bounces twice with different messages: one note.
    await postWebhook(adminRequest, bouncedEvent(third, planner));
    await postWebhook(adminRequest, bouncedEvent(third, planner, "User unknown"));
    expect(await sendRow(third)).toEqual({ status: "bounced", status_detail: `Didn't reach ${planner}: ${NO_MAILBOX}.` });

    const alerts = deliveryAlerts(await fakes.calls("resend"));
    const under = (id: string, address: string) => alerts.filter((c) => keyOf(c) === `bounced-${id}-${mailHash(address)}`);
    expect(under(p.resendId, p.email).map((c) => c.status)).toEqual([200]);
    expect(under(p.resendId, p.email)[0].body?.subject).toBe(`An email to ${p.email} bounced`);
    expect(textOf(under(p.resendId, p.email)[0])).not.toContain("Cc list");
    expect(under(second, p.email).map((c) => c.status)).toEqual([200]);
    expect(under(second, planner).map((c) => c.status)).toEqual([200]);
    // The second bounce for one address keys the same alert with another
    // body: Resend answers 409, read as sent, and the webhook still answers 200.
    expect(under(third, planner).map((c) => c.status)).toEqual([200, 409]);
    expect(alerts).toHaveLength(5);
  });

  test("a bounce for the Cc address on a send To the client names that address and never the client", async ({
    adminRequest,
    fakes,
  }) => {
    const planner = stampedAddress("planner");
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane", cc: [planner] });
    const [opening] = sentTo(await fakes.calls("resend"), p.email);
    expect(opening.body?.to).toBe(p.email);
    expect(ccOf(opening)).toEqual([planner]);

    await postWebhook(adminRequest, bouncedEvent(p.resendId, planner));
    const row = await sendRow(p.resendId);
    expect(row).toEqual({ status: "bounced", status_detail: `Didn't reach ${planner}: ${NO_MAILBOX}.` });
    expect(row?.status_detail).not.toContain(p.email);
    const alerts = deliveryAlerts(await fakes.calls("resend"));
    expect(alerts.map(keyOf)).toEqual([`bounced-${p.resendId}-${mailHash(planner)}`]);
    expect(alerts[0].body?.subject).toBe(`An email to ${planner} bounced`);
    expect(`${alerts[0].body?.subject}\n${textOf(alerts[0])}`).not.toContain(p.email);
  });

  test("an address holding another inside it is never taken for it: a bounce names the longer one, and two complaints are two notes", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    // An address that holds the client's whole address inside it.
    const joann = `jo${p.email}`;
    const first = await compose(adminRequest, p, "Copying your planner.", { cc: [joann] });
    const call = sendCall(await fakes.calls("resend"), first);
    expect(toOf(call)).toEqual([p.email]);
    expect(ccOf(call)).toEqual([joann]);

    // Its `to` names no recipient of the send; its message names the longer
    // address whole.
    await postWebhook(
      adminRequest,
      bouncedEvent(first, stampedAddress("forwarder"), `550 5.1.1 <${joann}> does not exist`),
    );
    expect(await sendRow(first)).toEqual({
      status: "bounced",
      status_detail: `Didn't reach ${joann}: 550 5.1.1 <${joann}> does not exist.`,
    });

    // The longer address complains, then the client.
    const second = await compose(adminRequest, p, "Copying your planner again.", { cc: [joann] });
    await postWebhook(adminRequest, deliveredEvent(second, p.email));
    await postWebhook(adminRequest, complainedEvent(second, joann));
    await postWebhook(adminRequest, complainedEvent(second, p.email));
    expect(await sendRow(second)).toEqual({
      status: "delivered",
      status_detail: `${joann} marked it as spam. ${p.email} marked it as spam.`,
    });

    const alerts = deliveryAlerts(await fakes.calls("resend"));
    expect(alerts.map(keyOf)).toEqual([
      `bounced-${first}-${mailHash(joann)}`,
      `complained-${second}-${mailHash(joann)}`,
      `complained-${second}-${mailHash(p.email)}`,
    ]);
    expect(alerts.map((c) => c.body?.subject)).toEqual([
      `An email to ${joann} bounced`,
      `${joann} marked your email as spam`,
      `${p.email} marked your email as spam`,
    ]);
    expect(alerts.every((c) => c.status === 200)).toBe(true);
  });

  test("failures that name no recipient say \"one of its recipients\", once per reason; a complaint or a whole-send failure never undoes Delivered", async ({
    adminRequest,
    fakes,
  }) => {
    const { p, partner } = await couple(adminRequest, fakes);
    const forwarder = stampedAddress("forwarder");
    // Sent while the opening still counts as gone: once it reads Bounced,
    // the thread has no subject for Compose to answer under.
    const second = await compose(adminRequest, p, "A second email.");
    const third = await compose(adminRequest, p, "A third email.");

    // Two bounces whose `to` and message name nobody on the send.
    await postWebhook(adminRequest, bouncedEvent(p.resendId, forwarder, "Mailbox unavailable"));
    await postWebhook(adminRequest, bouncedEvent(p.resendId, forwarder, "Over quota"));
    const row = await sendRow(p.resendId);
    expect(row).toEqual({
      status: "bounced",
      status_detail:
        "Didn't reach one of its recipients (Mailbox unavailable). Didn't reach one of its recipients (Over quota).",
    });
    expect(row?.status_detail).not.toContain(p.email);
    let alerts = deliveryAlerts(await fakes.calls("resend"));
    expect(alerts).toHaveLength(2);
    expect(new Set(alerts.map(keyOf)).size).toBe(2);
    for (const alert of alerts) {
      expect(keyOf(alert).startsWith(`bounced-${p.resendId}-any-`)).toBe(true);
      expect(alert.body?.subject).toBe("An email on Avery Lane didn't reach one of its recipients");
      expect(`${alert.body?.subject}\n${textOf(alert)}`).not.toContain(p.email);
    }

    // A complaint whose address can't be told, after a delivery.
    await postWebhook(adminRequest, deliveredEvent(second, p.email));
    await postWebhook(adminRequest, complainedEvent(second, []));
    expect(await sendRow(second)).toEqual({
      status: "delivered",
      status_detail: "One of its recipients marked it as spam.",
    });
    alerts = deliveryAlerts(await fakes.calls("resend")).filter((c) => keyOf(c).includes(second));
    expect(alerts).toHaveLength(1);
    expect(keyOf(alerts[0]).startsWith(`complained-${second}-any-`)).toBe(true);
    expect(alerts[0].body?.subject).toBe("Someone on Avery Lane marked your email as spam");

    // The whole send failing after a delivery: still delivered, the reason
    // noted, and no alert.
    await postWebhook(adminRequest, deliveredEvent(third, partner));
    await postWebhook(adminRequest, deliveryEvent("email.failed", third, { failed: { reason: "Daily sending quota reached" } }));
    expect(await sendRow(third)).toEqual({
      status: "delivered",
      status_detail: "Resend couldn't send it: Daily sending quota reached.",
    });
    expect(deliveryAlerts(await fakes.calls("resend")).filter((c) => keyOf(c).includes(third))).toHaveLength(0);
  });

  test("two bounces naming no recipient whose messages match up to \": \" are two notes and two alerts; one address bouncing twice so is still one note", async ({
    adminRequest,
    fakes,
  }) => {
    const { p, planner } = await couple(adminRequest, fakes);
    const forwarder = stampedAddress("forwarder");
    // Sent while the opening still counts as gone: once it reads Bounced,
    // the thread has no subject for Compose to answer under.
    const second = await compose(adminRequest, p, "A second email.");

    // Two bounces whose `to` and message name nobody on the send, their
    // messages the same up to the first ": ". Each note is compared whole.
    await postWebhook(adminRequest, bouncedEvent(p.resendId, forwarder, "Recipient rejected: mailbox unavailable"));
    await postWebhook(adminRequest, bouncedEvent(p.resendId, forwarder, "Recipient rejected: over quota"));
    expect(await sendRow(p.resendId)).toEqual({
      status: "bounced",
      status_detail:
        "Didn't reach one of its recipients (Recipient rejected: mailbox unavailable). Didn't reach one of its recipients (Recipient rejected: over quota).",
    });
    let alerts = deliveryAlerts(await fakes.calls("resend"));
    expect(alerts).toHaveLength(2);
    expect(new Set(alerts.map(keyOf)).size).toBe(2);
    for (const alert of alerts) {
      expect(keyOf(alert).startsWith(`bounced-${p.resendId}-any-`)).toBe(true);
      expect(alert.status).toBe(200);
      expect(alert.body?.subject).toBe("An email on Avery Lane didn't reach one of its recipients");
    }
    expect(alerts.map((c) => textOf(c).split("\n")[0])).toEqual([
      "Your email on Avery Lane didn't reach one of its recipients: Recipient rejected: mailbox unavailable.",
      "Your email on Avery Lane didn't reach one of its recipients: Recipient rejected: over quota.",
    ]);

    // The Cc address bounces twice, each message holding ": " and differing
    // after it: one note for the address, the first one's.
    const unknown = `550 5.1.1 <${planner}>: Recipient address rejected: unknown`;
    await postWebhook(adminRequest, bouncedEvent(second, planner, unknown));
    await postWebhook(adminRequest, bouncedEvent(second, planner, `550 5.2.2 <${planner}>: mailbox full`));
    expect(await sendRow(second)).toEqual({ status: "bounced", status_detail: `Didn't reach ${planner}: ${unknown}.` });
    // The second keys the same alert with another body: Resend answers 409,
    // read as sent.
    alerts = deliveryAlerts(await fakes.calls("resend")).filter(
      (c) => keyOf(c) === `bounced-${second}-${mailHash(planner)}`,
    );
    expect(alerts.map((c) => c.status)).toEqual([200, 409]);
    expect(alerts[0].body?.subject).toBe(`An email to ${planner} bounced`);
  });

  test("Resend suppressing a Cc address is noted without undoing Delivered, and alerted once per project and address, a day later included", async ({
    adminRequest,
    fakes,
  }) => {
    const planner = stampedAddress("planner");
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane", cc: [planner] });
    const second = await compose(adminRequest, p, "A second email.");
    const told = `Resend won't send to ${planner}.`;

    await postWebhook(adminRequest, deliveredEvent(p.resendId, p.email));
    await postWebhook(adminRequest, suppressedEvent(p.resendId, planner));
    expect(await sendRow(p.resendId)).toEqual({
      status: "delivered",
      status_detail: `Didn't reach ${planner}: ${SUPPRESSED_DETAIL}`,
    });
    const alerts = deliveryAlerts(await fakes.calls("resend"));
    expect(alerts.map(keyOf)).toEqual([`suppressed-${p.id}-${mailHash(planner)}`]);
    expect(textOf(alerts[0])).toContain(
      `Resend won't send to ${planner} (it bounced or complained before), so they aren't getting your emails on Avery Lane. Take them off the Cc list or fix the address.`,
    );
    expect((await activityNotes(p.id)).filter((n) => n === told)).toHaveLength(1);

    // A day later Resend's keys are gone; the project's activity still says
    // Julian was told.
    await fakes.reset();
    await postWebhook(adminRequest, suppressedEvent(second, planner));
    expect(await sendRow(second)).toMatchObject({ status_detail: `Didn't reach ${planner}: ${SUPPRESSED_DETAIL}` });
    expect(deliveryAlerts(await fakes.calls("resend"))).toHaveLength(0);
    expect((await activityNotes(p.id)).filter((n) => n === told)).toHaveLength(1);
  });

  test("a Cc address taken off and added again is alerted again when Resend suppresses it", async ({
    adminRequest,
    fakes,
  }) => {
    const planner = stampedAddress("planner");
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane", cc: [planner] });
    const second = await compose(adminRequest, p, "A second email.");
    const key = `suppressed-${p.id}-${mailHash(planner)}`;

    await postWebhook(adminRequest, suppressedEvent(p.resendId, planner));
    expect(deliveryAlerts(await fakes.calls("resend")).map(keyOf)).toEqual([key]);

    // A day later; meanwhile the address was taken off and added back, with
    // the activity notes the Details card writes.
    await fakes.reset();
    await seedPeople(p.id, { cc: [] });
    await noteOnProject(p.id, `Cc removed: ${planner}.`);
    await seedPeople(p.id, { cc: [planner] });
    await noteOnProject(p.id, `Cc added: ${planner}.`);
    await postWebhook(adminRequest, suppressedEvent(second, planner));
    const again = deliveryAlerts(await fakes.calls("resend"));
    // Keyed by the note that added the address back, too.
    expect(again.map(keyOf)).toEqual([`${key}-${await noteAt(p.id, `Cc added: ${planner}.`)}`]);
    expect(again[0].status).toBe(200);
    expect((await activityNotes(p.id)).filter((n) => n === `Resend won't send to ${planner}.`)).toHaveLength(2);
  });

  test("a Cc address taken off, added back and suppressed again the same day is alerted again under a new key", async ({
    adminRequest,
    fakes,
  }) => {
    const planner = stampedAddress("planner");
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane", cc: [planner] });
    const second = await compose(adminRequest, p, "A second email.");
    const key = `suppressed-${p.id}-${mailHash(planner)}`;
    const told = `Resend won't send to ${planner}.`;

    await postWebhook(adminRequest, suppressedEvent(p.resendId, planner));

    // The same day, while Resend still holds the first alert's key: the
    // address taken off and added back, with the activity notes the Details
    // card writes, then suppressed again.
    await seedPeople(p.id, { cc: [] });
    await noteOnProject(p.id, `Cc removed: ${planner}.`);
    await seedPeople(p.id, { cc: [planner] });
    await noteOnProject(p.id, `Cc added: ${planner}.`);
    await postWebhook(adminRequest, suppressedEvent(second, planner));

    const alerts = deliveryAlerts(await fakes.calls("resend"));
    expect(alerts.map(keyOf)).toEqual([key, `${key}-${await noteAt(p.id, `Cc added: ${planner}.`)}`]);
    expect(alerts.map((c) => c.status)).toEqual([200, 200]);
    // Both went: Resend answers a key it already holds with the first id.
    expect(new Set(alerts.map(responseId)).size).toBe(2);
    expect(alerts.map((c) => c.body?.subject)).toEqual([`Resend won't send to ${planner}`, `Resend won't send to ${planner}`]);
    expect((await activityNotes(p.id)).filter((n) => n === told)).toHaveLength(2);
  });

  test("a note about a longer address never stands for a shorter one: the shorter is alerted and noted, and the longer added back doesn't alert it again", async ({
    adminRequest,
    fakes,
  }) => {
    // Two Cc addresses, the second the first with ".au" after it.
    const planner = stampedAddress("planner");
    const longer = `${planner}.au`;
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane", cc: [longer, planner] });
    const second = await compose(adminRequest, p, "A second email.");
    const toldNotes = async () => (await activityNotes(p.id)).filter((n) => n.startsWith("Resend won't send to "));

    // The longer address suppressed first, then the shorter.
    await postWebhook(adminRequest, suppressedEvent(p.resendId, longer));
    await postWebhook(adminRequest, suppressedEvent(p.resendId, planner));
    expect(await sendRow(p.resendId)).toMatchObject({
      status_detail: `Didn't reach ${longer}: ${SUPPRESSED_DETAIL} Didn't reach ${planner}: ${SUPPRESSED_DETAIL}`,
    });
    const alerts = deliveryAlerts(await fakes.calls("resend"));
    expect(alerts.map(keyOf)).toEqual([`suppressed-${p.id}-${mailHash(longer)}`, `suppressed-${p.id}-${mailHash(planner)}`]);
    expect(alerts.map((c) => c.status)).toEqual([200, 200]);
    expect(alerts.map((c) => c.body?.subject)).toEqual([`Resend won't send to ${longer}`, `Resend won't send to ${planner}`]);
    expect(await toldNotes()).toEqual([`Resend won't send to ${longer}.`, `Resend won't send to ${planner}.`]);

    // A day later, the longer address taken off and added back: that note
    // puts only the longer one on the project, so the shorter one, suppressed
    // again, isn't alerted again.
    await fakes.reset();
    await seedPeople(p.id, { cc: [planner] });
    await noteOnProject(p.id, `Cc removed: ${longer}.`);
    await seedPeople(p.id, { cc: [longer, planner] });
    await noteOnProject(p.id, `Cc added: ${longer}.`);
    await postWebhook(adminRequest, suppressedEvent(second, planner));
    expect(await sendRow(second)).toMatchObject({ status_detail: `Didn't reach ${planner}: ${SUPPRESSED_DETAIL}` });
    expect(deliveryAlerts(await fakes.calls("resend"))).toHaveLength(0);
    expect(await toldNotes()).toEqual([`Resend won't send to ${longer}.`, `Resend won't send to ${planner}.`]);
  });

  test("Resend suppressing the partner or the client is noted without undoing Delivered, and each is alerted once, by who they are", async ({
    adminRequest,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await startThread(adminRequest, fakes, {
      clientName: "Avery Lane",
      partner: { email: partner, name: "Sam Lane" },
    });
    const second = await compose(adminRequest, p, "A second email.");
    const third = await compose(adminRequest, p, "A third email.");

    // The partner suppressed, then the client's delivery.
    await postWebhook(adminRequest, suppressedEvent(p.resendId, partner));
    await postWebhook(adminRequest, deliveredEvent(p.resendId, p.email));
    expect(await sendRow(p.resendId)).toEqual({
      status: "delivered",
      status_detail: `Didn't reach ${partner}: ${SUPPRESSED_DETAIL}`,
    });
    // The partner suppressed again on another send: noted, not alerted.
    await postWebhook(adminRequest, suppressedEvent(second, partner));
    expect(await sendRow(second)).toMatchObject({ status_detail: `Didn't reach ${partner}: ${SUPPRESSED_DETAIL}` });

    // The client suppressed, then the partner's delivery.
    await postWebhook(adminRequest, suppressedEvent(third, p.email));
    await postWebhook(adminRequest, deliveredEvent(third, partner));
    expect(await sendRow(third)).toEqual({
      status: "delivered",
      status_detail: `Didn't reach ${p.email}: ${SUPPRESSED_DETAIL}`,
    });

    const alerts = deliveryAlerts(await fakes.calls("resend"));
    expect(alerts.map(keyOf)).toEqual([
      `suppressed-${p.id}-${mailHash(partner)}`,
      `suppressed-${p.id}-${mailHash(p.email)}`,
    ]);
    expect(textOf(alerts[0])).toContain(
      `Resend won't send to ${partner} (it bounced or complained before), so Sam isn't getting your emails on Avery Lane. Change or remove the partner's address in Details, or remove it from Resend's suppression list if it's right.`,
    );
    expect(textOf(alerts[1])).toContain(
      `Resend won't send to ${p.email} (it bounced or complained before), so Avery isn't getting your emails on Avery Lane. If the address is wrong, fix it in Details. If it's right, reach Avery another way and remove it from Resend's suppression list.`,
    );
  });

  test("a lone client's send that Resend suppresses fails and is alerted once; a one-off Cc suppressed is alerted per email, with no note on the project", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    // Someone copied from Compose for one email, not kept. Sent while the
    // opening still counts as gone: once it reads Failed, the thread has no
    // subject for Compose to answer under.
    const oneOff = stampedAddress("florist");
    const copied = await compose(adminRequest, p, "Copying the florist.", { cc: [oneOff] });

    await postWebhook(adminRequest, suppressedEvent(p.resendId, p.email));
    expect((await sendRow(p.resendId))?.status).toBe("failed");
    let alerts = deliveryAlerts(await fakes.calls("resend"));
    expect(alerts.map(keyOf)).toEqual([`suppressed-${p.id}-${mailHash(p.email)}`]);
    expect(textOf(alerts[0])).toContain(
      `Resend won't send to ${p.email} (it bounced or complained before), so Avery isn't getting your emails on Avery Lane.`,
    );

    // The one-off Cc suppressed on its email, then the client's delivery.
    await postWebhook(adminRequest, suppressedEvent(copied, oneOff));
    await postWebhook(adminRequest, deliveredEvent(copied, p.email));
    expect(await sendRow(copied)).toEqual({
      status: "delivered",
      status_detail: `Didn't reach ${oneOff}: ${SUPPRESSED_DETAIL}`,
    });
    alerts = deliveryAlerts(await fakes.calls("resend")).filter((c) => keyOf(c).includes(copied));
    expect(alerts.map(keyOf)).toEqual([`failed-${copied}-${mailHash(oneOff)}`]);
    expect(alerts[0].body?.subject).toBe(`Resend won't send to ${oneOff}`);
    expect(textOf(alerts[0])).toContain(
      `Resend didn't send your email on Avery Lane to ${oneOff}, because it's on its suppression list (it bounced or complained before).`,
    );
    const notes = await activityNotes(p.id);
    expect(notes.filter((n) => n.startsWith("Resend won't send to "))).toEqual([`Resend won't send to ${p.email}.`]);
  });

  test("a suppression naming both the client and the partner is noted and alerted once, as one of its recipients", async ({
    adminRequest,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const p = await startThread(adminRequest, fakes, {
      clientName: "Avery Lane",
      partner: { email: partner, name: "Sam Lane" },
    });
    const note = "Resend suppressed one of its recipients (they bounced or complained before).";
    await postWebhook(adminRequest, suppressedEvent(p.resendId, [p.email, partner]));
    expect(await sendRow(p.resendId)).toMatchObject({ status_detail: note });
    await postWebhook(adminRequest, suppressedEvent(p.resendId, [p.email, partner]));
    expect(await sendRow(p.resendId)).toMatchObject({ status_detail: note });

    const alerts = deliveryAlerts(await fakes.calls("resend"));
    expect(alerts.length).toBeGreaterThanOrEqual(1);
    for (const alert of alerts) {
      expect(keyOf(alert)).toBe(`suppressed-${p.resendId}-any`);
      expect(alert.status).toBe(200);
    }
    // Resend answers a repeat of the same key and body with the first id.
    expect(new Set(alerts.map(responseId)).size).toBe(1);
    expect(textOf(alerts[0])).toContain(
      "Resend didn't send your email on Avery Lane to one of its recipients, because they're on its suppression list (they bounced or complained before).",
    );
    expect((await activityNotes(p.id)).filter((n) => n.startsWith("Resend won't send to "))).toHaveLength(0);
  });

  test("Julian's Bcc copy changes nothing: its bounce neither marks nor alerts, and its delivery never stands for the client's", async ({
    adminRequest,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });

    // His copy bounces, then the client's is delivered.
    await postWebhook(adminRequest, bouncedEvent(p.resendId, OWNER));
    expect(await sendRow(p.resendId)).toEqual({ status: "sent", status_detail: null });
    await postWebhook(adminRequest, deliveredEvent(p.resendId, p.email));
    expect(await sendRow(p.resendId)).toEqual({ status: "delivered", status_detail: null });
    expect(deliveryAlerts(await fakes.calls("resend"))).toHaveLength(0);

    // The client's bounces, then his copy is delivered: still bounced.
    const second = await compose(adminRequest, p, "A second email.");
    await postWebhook(adminRequest, bouncedEvent(second, p.email));
    await postWebhook(adminRequest, deliveredEvent(second, OWNER));
    expect(await sendRow(second)).toEqual({ status: "bounced", status_detail: NO_MAILBOX });

    // One recipient, delivered then bounced: the bounce, its message the
    // detail.
    const third = await compose(adminRequest, p, "A third email.");
    await postWebhook(adminRequest, deliveredEvent(third, p.email));
    await postWebhook(adminRequest, bouncedEvent(third, p.email, "Mailbox full"));
    expect(await sendRow(third)).toEqual({ status: "bounced", status_detail: "Mailbox full" });

    const alerts = deliveryAlerts(await fakes.calls("resend"));
    expect(alerts.map(keyOf)).toEqual([
      `bounced-${second}-${mailHash(p.email)}`,
      `bounced-${third}-${mailHash(p.email)}`,
    ]);
    expect(alerts[0].body?.subject).toBe(`An email to ${p.email} bounced`);
  });

  test("with the partner and the Cc list, both To addresses bouncing keeps the send bounced when Julian's copy is delivered, and an alert's own events still record its Message-ID", async ({
    adminRequest,
    fakes,
  }) => {
    const { p, partner } = await couple(adminRequest, fakes);
    await postWebhook(adminRequest, bouncedEvent(p.resendId, p.email));
    await postWebhook(adminRequest, bouncedEvent(p.resendId, partner, "Mailbox is full"));
    await postWebhook(adminRequest, deliveredEvent(p.resendId, OWNER));
    expect(await sendRow(p.resendId)).toEqual({
      status: "bounced",
      status_detail: `Didn't reach ${p.email}: ${NO_MAILBOX}. Didn't reach ${partner}: Mailbox is full.`,
    });
    expect(deliveryAlerts(await fakes.calls("resend")).map(keyOf)).toEqual([
      `bounced-${p.resendId}-${mailHash(p.email)}`,
      `bounced-${p.resendId}-${mailHash(partner)}`,
    ]);

    // An alert's events name Julian's address: its Message-ID is still kept.
    const reply = await receive(adminRequest, fakes, p, {
      from: `Avery Lane <${p.email}>`,
      text: "Got it, thanks.",
      authentication: VERIFIED,
    });
    const row = await keyed(p, reply);
    const alertId = String(row?.owner_resend_id);
    const kept = freshMessageId("alert");
    await noteSent(adminRequest, alertId, kept, OWNER);
    expect((await readMessage(String(row!.id), "owner_message_id"))?.owner_message_id).toBe(kept);
    await postWebhook(
      adminRequest,
      deliveryEvent("email.delivered", alertId, { message_id: freshMessageId("alert") }, OWNER),
    );
    expect((await readMessage(String(row!.id), "owner_message_id"))?.owner_message_id).toBe(kept);

    // Another alert whose delivery to Julian's address is the first event to
    // carry its Message-ID: that event records it, and a later email.sent
    // doesn't replace it.
    const again = await receive(adminRequest, fakes, p, {
      from: `Avery Lane <${p.email}>`,
      text: "One more question about the timeline.",
      authentication: VERIFIED,
    });
    const next = await keyed(p, again);
    expect(next?.owner_resend_id).toBeTruthy();
    expect(next?.owner_message_id ?? null).toBeNull();
    const nextAlertId = String(next!.owner_resend_id);
    const delivered = freshMessageId("alert");
    await postWebhook(adminRequest, deliveryEvent("email.delivered", nextAlertId, { message_id: delivered }, OWNER));
    expect((await readMessage(String(next!.id), "owner_message_id"))?.owner_message_id).toBe(delivered);
    await noteSent(adminRequest, nextAlertId, freshMessageId("alert"), OWNER);
    expect((await readMessage(String(next!.id), "owner_message_id"))?.owner_message_id).toBe(delivered);
    expect((await readMessage(String(row!.id), "owner_message_id"))?.owner_message_id).toBe(kept);
  });
});
