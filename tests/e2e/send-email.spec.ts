import { randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { test, expect, hasTestStore, type FakeCall } from "./support/fixtures";
import {
  addMessage,
  newProject as createProject,
  patchMessage,
  patchProject,
  readMessage,
  readMessageByKey,
  readMessages,
  readProject,
} from "./support/test-store";
import {
  freshMessageId,
  headersOf,
  JULIAN,
  noteSent,
  OWNER,
  receive,
  receivedKey,
  sendsUnder,
  sentTo,
  startThread,
  takeKey,
  VERIFIED,
} from "./support/inbound";
import { uniqueFile } from "./support/blob";
import { formatHumanDate, shiftDay, studioToday } from "../../src/lib/field-format";
import { fileKey } from "../../src/lib/uploads";

// Owner-composed pipeline emails (/api/admin/send-email). The owner picks a
// stage template on a project, it prefills, they edit, then send. The recipient
// is resolved server-side from the project id (never trusted from the body).
// Once it has gone, the template moves the project on: its status, its next
// follow-up and the date hold (the rules themselves are in send-effects.spec.ts).
// A stored file's token is its file route link, never its Blob address.
//
// One conversation per project: once the thread has a subject, Compose goes
// as "Re: <thread subject>" unless New subject is on, threads under the
// newest message the client holds (asking Resend once for a Message-ID that
// hasn't arrived), names the owner's ids too in References, keeps a send
// repeated under its key to one, and copies the owner where his alerts go.
//
// Real sends, retries and failures are in email-send.spec.ts.

test("send-email: rejects an unauthenticated request", async ({ request }) => {
  const res = await request.post("/api/admin/send-email", {
    headers: { "x-forwarded-for": "10.99.8.1" },
    data: { projectId: "p1", subject: "Hello", body: "Hi there." },
  });
  expect(res.status()).toBe(401);
});

test("send-email: rejects a malformed body when authenticated", async ({ adminRequest: request }) => {
  // Missing the body: a schema violation (400), proving the session was
  // accepted (otherwise this would be 401).
  const res = await request.post("/api/admin/send-email", {
    data: { projectId: "p1" },
  });
  expect(res.status()).toBe(400);
});

test("send-email: rejects a template it doesn't know", async ({ adminRequest: request }) => {
  const res = await request.post("/api/admin/send-email", {
    data: { projectId: "p1", templateId: "hold-the-date", subject: "Hello", body: "Hi there." },
  });
  expect(res.status()).toBe(400);
});

// A fresh wedding project for one test.
const newProject = (request: APIRequestContext, tag: string) =>
  createProject(request, `Send ${tag}`, { eventDate: "2027-06-12" });

const send = (request: APIRequestContext, projectId: string, templateId: string) =>
  request.post("/api/admin/send-email", {
    data: { projectId, templateId, subject: "About your wedding", body: "Hi,\n\nA note.\n\nJulian" },
  });

test("send-email: an inquiry reply moves the project on and sets a follow-up", async ({
  adminRequest: request,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const p = await newProject(request, "reply");
  const res = await send(request, p.id, "inquiry-reply");
  expect(res.status()).toBe(200);
  const json = await res.json();
  const followUp = shiftDay(studioToday(), { days: 3 });
  expect(json).toMatchObject({
    sent: true,
    moved: { status: "responded", followUpAt: followUp, followUpNote: "Follow up on the inquiry reply" },
  });

  // Sending it again changes nothing that already moved; a recap after the
  // call moves the project to Proposal sent.
  expect((await (await send(request, p.id, "inquiry-reply")).json()).moved.status).toBeUndefined();
  const recap = await (await send(request, p.id, "discovery-recap")).json();
  expect(recap.moved.status).toBe("proposal-sent");
  // The built-in services carry no hold days, so no hold starts.
  expect(recap.moved.holdUntil).toBeUndefined();

  await page.goto(`/admin/projects/${p.id}`);
  await expect(page.locator("#project-status")).toHaveValue("proposal-sent");
  await expect(page.getByText(`${formatHumanDate(shiftDay(studioToday(), { days: 6 }))}: Follow up on the proposal`)).toBeVisible();
});

test("send-email: a 'not available' email archives the project and clears its follow-up and hold", async ({
  adminRequest: request,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const p = await newProject(request, "close");
  await send(request, p.id, "inquiry-reply");
  await patchProject(p.id, { hold_until: shiftDay(studioToday(), { days: 5 }) });

  const json = await (await send(request, p.id, "not-available")).json();
  expect(json.moved).toEqual({ status: "archived" });

  await page.goto(`/admin/projects/${p.id}`);
  await expect(page.locator("#project-status")).toHaveValue("archived");
  await expect(page.getByText("None set.")).toBeVisible();
  await expect(page.getByText("No hold running")).toBeVisible();
  // Cleared in the store, not only hidden while closed.
  expect(await readProject(p.id, "hold_until, follow_up_at")).toEqual({ hold_until: null, follow_up_at: null });
});

test("send-email: the contract and retainer tell the client their date is being reserved", async ({
  adminRequest: request,
  portalPage,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const p = await newProject(request, "reserve");
  await patchProject(p.id, { status: "proposal-sent", hold_until: shiftDay(studioToday(), { days: 4 }) });
  expect((await (await send(request, p.id, "contract-deposit")).json()).moved.status).toBe("booked");

  const client = await portalPage(p.email);
  await client.goto(`/portal/projects/${p.id}`);
  await expect(client.getByText("Reserving your date", { exact: true })).toBeVisible();
  const next = client.getByRole("region", { name: "Your next step" });
  // Before the Square links are on the project, the client is told they're coming.
  await expect(next).toContainText("Your contract is on its way");
  await patchProject(p.id, {
    documents: [
      { id: "c", type: "contract", label: "Contract", url: "https://links.example.com/contract", uploadedBy: "julian" },
      { id: "i", type: "invoice", label: "Retainer", url: "https://links.example.com/retainer", uploadedBy: "julian" },
    ],
  });
  await client.reload();
  await expect(next).toContainText("Sign your contract and pay the retainer");
  await expect(next.getByRole("link", { name: "Pay the retainer" })).toHaveAttribute(
    "href",
    "https://links.example.com/retainer",
  );
  // The hold has done its job once the date is being reserved.
  await expect(client.getByText("Date held until")).toHaveCount(0);
});

test("compose: a stored contract's link is its file route link, and a Square invoice stays as it is", async ({
  adminRequest: request,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const p = await newProject(request, "stored");
  const contract = uniqueFile("portal/", "contract.pdf");
  for (const addDocument of [
    { type: "contract", label: "Contract", url: contract },
    { type: "invoice", label: "Retainer", url: "https://square.link/u/abc123" },
  ]) {
    const res = await request.post("/api/admin/update", { data: { id: p.id, addDocument } });
    expect(res.status()).toBe(200);
  }

  await page.goto(`/admin/projects/${p.id}?compose=contract-deposit#compose`);
  const body = page.getByLabel("Email body");
  await expect(body).toHaveValue(new RegExp(`Sign the agreement: https?://[^\\s/]+/files/${p.id}/${fileKey(contract)}\\n`));
  await expect(body).toHaveValue(/retainer: https:\/\/square\.link\/u\/abc123\n/);
  expect(await body.inputValue()).not.toContain("blob.vercel-storage.com");
});

test("status: closing a project by hand clears its follow-up and hold", async ({
  adminRequest: request,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const p = await newProject(request, "lost");
  await send(request, p.id, "inquiry-reply");
  await patchProject(p.id, { hold_until: shiftDay(studioToday(), { days: 4 }) });
  const res = await request.post("/api/admin/update", {
    data: { id: p.id, fields: { status: "lost" } },
  });
  expect(res.status()).toBe(200);

  await page.goto(`/admin/projects/${p.id}`);
  await expect(page.locator("#project-status")).toHaveValue("lost");
  await expect(page.getByText("None set.")).toBeVisible();
  await expect(page.getByText("No hold running")).toBeVisible();
  // Cleared in the store, not only hidden while closed.
  expect(await readProject(p.id, "hold_until, follow_up_at")).toEqual({ hold_until: null, follow_up_at: null });
});

test("compose: a proposal shows what sending does, names the running hold, and confirms what moved", async ({
  adminRequest: request,
  adminPage: page,
  portalPage,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const p = await newProject(request, "compose");
  const hold = shiftDay(studioToday(), { days: 9 });
  await patchProject(p.id, { status: "in-conversation", hold_until: hold, package: "Silver" });
  await request.post("/api/admin/update", {
    data: { id: p.id, addDocument: { type: "proposal", label: "Proposal", url: "https://links.example.com/proposal" } },
  });

  await page.goto(`/admin/projects/${p.id}?compose=discovery-recap#compose`);
  const body = page.getByLabel("Email body");
  await expect(body).toHaveValue(/Here's the full proposal: https:\/\/links\.example\.com\/proposal/);
  await expect(body).toHaveValue(new RegExp(`holding it for you until ${formatHumanDate(hold)}`));
  // The package the project is on, with what it includes, from the service.
  await expect(body).toHaveValue(/I'd recommend Silver \(\$[\d,]+\):\n- /);
  // What sending does to this project: the hold is already running, so none starts.
  await expect(
    page.getByText(
      `Sending this moves the project to Proposal sent and sets a follow-up for ${formatHumanDate(shiftDay(studioToday(), { days: 6 }))}.`,
    ),
  ).toBeVisible();

  // Nothing goes while anything is left in brackets: the template's prompts
  // (and any token the project has no value for) are named.
  await page.getByRole("button", { name: "Send to client" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Fill these in first: " })).toContainText(
    "[One line calling back to something they said on the call.]",
  );
  const filled = (await body.inputValue()).replace(/\[[^\[\]\n]{1,200}\]/g, "filled in");
  await body.fill(filled);
  const subject = page.getByRole("textbox", { name: "Subject" });
  await subject.fill((await subject.inputValue()).replace(/\[[^\[\]\n]{1,200}\]/g, "filled in"));
  await page.getByRole("button", { name: "Send to client" }).click();
  const confirmation = page.getByRole("status").filter({ hasText: "Sent to the client." });
  await expect(confirmation).toContainText("Now Proposal sent.");
  await expect(confirmation).toContainText(
    `Follow-up on ${formatHumanDate(shiftDay(studioToday(), { days: 6 }))}: Follow up on the proposal.`,
  );
  // The running hold is kept, and the client sees it.
  await expect(confirmation).not.toContainText("Date held until");
  const client = await portalPage(p.email);
  await client.goto(`/portal/projects/${p.id}`);
  await expect(client.getByText("Date held until")).toBeVisible();
  await expect(client.getByText(formatHumanDate(hold), { exact: true })).toBeVisible();
});

// The site never mails its own reply addresses: a project whose email on file
// is one would send the email straight back in, and round again.
test("send-email: a project whose email is one of the site's own reply addresses isn't mailed", async ({
  adminRequest: request,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const own = `reply+e2e${Date.now()}@in.example.test`;
  const created = await request.post("/api/admin/create-project", {
    data: { email: own, clientName: "E2E Own Address", serviceType: "weddings", force: true },
  });
  const { id } = await created.json();
  const res = await request.post("/api/admin/send-email", {
    data: { projectId: id, subject: "Hello", body: "A note." },
  });
  expect(res.status()).toBe(502);
  expect((await res.json()).error).toBe("Not sent: it was addressed to one of the site's own reply addresses.");
  expect((await fakes.calls("resend")).filter((c) => c.path === "/emails" && [c.body?.to].flat().includes(own))).toEqual([]);
});

// ── One conversation ──

const NOTE = "Hi,\n\nA quick note.\n\nJulian";

// A Compose send on a project, as the panel posts it: a body, and whatever
// else the test names (a subject, New subject, a template, a key).
const compose = (request: APIRequestContext, projectId: string, data: Record<string, unknown> = {}) =>
  request.post("/api/admin/send-email", { data: { projectId, body: NOTE, ...data } });

// Each time Resend was asked for a sent email (GET /emails/<id>), as a send
// asks for the Message-ID of the thread's newest send when it hasn't arrived.
const emailReads = (calls: FakeCall[]) => calls.filter((c) => c.method === "GET" && /^\/emails\/[^/]+$/.test(c.path));

// The thread row a send was recorded under, by its Resend id.
async function rowSentAs(projectId: string, resendId: string) {
  const row = (await readMessages(projectId, "id, resend_id, message_id")).find((r) => r.resend_id === resendId);
  expect(row, `no row for ${resendId}`).toBeTruthy();
  return row as { id: string; resend_id: string; message_id: string | null };
}

test.describe("one conversation per project", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  test("the first subject written is the conversation's, later emails go as Re: it, and New subject starts another", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "subject");
    // No subject yet: one has to be written.
    for (const data of [{}, { subject: "   " }]) {
      const res = await compose(request, p.id, data);
      expect(res.status()).toBe(422);
      expect((await res.json()).error).toBe("Write a subject first.");
    }
    // The first one written becomes the conversation's.
    let res = await compose(request, p.id, { subject: "Your wedding inquiry" });
    expect(await res.json()).toMatchObject({ sent: true, subject: "Your wedding inquiry" });
    // After it, a template goes under it, and a subject typed with the switch
    // off is ignored.
    res = await compose(request, p.id, { templateId: "discovery-invite", subject: "Let's find a time" });
    expect(await res.json()).toMatchObject({ sent: true, subject: "Re: Your wedding inquiry" });
    res = await compose(request, p.id);
    expect(await res.json()).toMatchObject({ sent: true, subject: "Re: Your wedding inquiry" });
    // With New subject on, a subject has to be written, and it's checked as
    // before.
    res = await compose(request, p.id, { newSubject: true });
    expect(res.status()).toBe(422);
    expect((await res.json()).error).toBe("Write a subject first.");
    res = await compose(request, p.id, { newSubject: true, subject: "Your [package] gallery" });
    expect(res.status()).toBe(422);
    expect((await res.json()).error).toBe("Fill these in first: [package].");
    res = await compose(request, p.id, { newSubject: true, subject: "Your gallery is ready" });
    expect(await res.json()).toMatchObject({ sent: true, subject: "Your gallery is ready" });
    // The client answers it, and the next email goes on under it.
    await addMessage(p.id, { direction: "in", subject: "Re: Your gallery is ready", body: "We love them!" });
    res = await compose(request, p.id, { subject: "Something else" });
    expect(await res.json()).toMatchObject({ sent: true, subject: "Re: Your gallery is ready" });

    // What went: each one copied to the owner where his alerts go.
    const sent = sentTo(await fakes.calls("resend"), p.email);
    expect(sent.map((c) => c.body?.subject)).toEqual([
      "Your wedding inquiry",
      "Re: Your wedding inquiry",
      "Re: Your wedding inquiry",
      "Your gallery is ready",
      "Re: Your gallery is ready",
    ]);
    for (const c of sent) expect([c.body?.bcc].flat()).toEqual([OWNER]);
    // What the thread keeps: the subject that went, and the template either way.
    const rows = (await readMessages(p.id, "direction, subject, template, status")).filter((r) => r.direction === "out");
    expect(rows.map((r) => [r.subject, r.template, r.status])).toEqual([
      ["Your wedding inquiry", null, "sent"],
      ["Re: Your wedding inquiry", "discovery-invite", "sent"],
      ["Re: Your wedding inquiry", null, "sent"],
      ["Your gallery is ready", null, "sent"],
      ["Re: Your gallery is ready", null, "sent"],
    ]);
  });

  test("References name the client's ids and the owner's from both columns, and In-Reply-To is the client's newest", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "references");
    const at = (n: number) => new Date(Date.now() - (10 - n) * 60_000).toISOString();
    const id = {
      opening: freshMessageId("opening"),
      reply: freshMessageId("reply"),
      alert: freshMessageId("alert"),
      relay: freshMessageId("relay"),
      original: freshMessageId("original"),
      lastReply: freshMessageId("reply"),
      lastAlert: freshMessageId("alert"),
      venue: freshMessageId("venue"),
    };
    // Julian's opening; his Bcc copy holds the same id.
    await addMessage(p.id, { direction: "out", subject: "Your wedding inquiry", messageId: id.opening, sentAt: at(1) });
    // The client's reply, and the site's alert about it in Julian's Gmail.
    await addMessage(p.id, {
      direction: "in",
      subject: "Re: Your wedding inquiry",
      messageId: id.reply,
      ownerMessageId: id.alert,
      singleSender: true,
      sentAt: at(2),
    });
    // Julian's answer from Gmail, relayed: the relay's own id, and his original's.
    await addMessage(p.id, {
      direction: "out",
      kind: "relay",
      subject: "Re: Your wedding inquiry",
      messageId: id.relay,
      ownerMessageId: id.original,
      sentAt: at(3),
    });
    // A note of his from Compose whose Message-ID hasn't arrived; the client
    // writes after it.
    await addMessage(p.id, {
      direction: "out",
      subject: "Re: Your wedding inquiry",
      resendId: `fake-email-late-${Date.now().toString(36)}`,
      sentAt: at(3.5),
    });
    await addMessage(p.id, {
      direction: "in",
      subject: "Re: Your wedding inquiry",
      messageId: id.lastReply,
      ownerMessageId: id.lastAlert,
      singleSender: true,
      sentAt: at(4),
    });
    // Newest of all, a venue's mail filed on the thread: the client never had it.
    await addMessage(p.id, {
      direction: "in",
      fromAddr: "Riverside Venue <events@venue.example.com>",
      subject: "Load-in",
      messageId: id.venue,
      sentAt: at(5),
    });

    const before = (await fakes.calls("resend")).length;
    const res = await compose(request, p.id, { subject: "Ignored" });
    expect(await res.json()).toMatchObject({ sent: true, subject: "Re: Your wedding inquiry" });
    const calls = (await fakes.calls("resend")).slice(before);
    // The newest message the client holds is theirs, so Resend isn't asked,
    // though the note before it has no Message-ID yet.
    expect(emailReads(calls)).toEqual([]);
    const headers = headersOf(sentTo(calls, p.email).at(-1));
    // The relay's and the alerts' ids ride in References; In-Reply-To is the
    // client's newest.
    expect(headers["In-Reply-To"]).toBe(id.lastReply);
    expect(headers.References).toBe(
      [id.opening, id.reply, id.alert, id.relay, id.original, id.lastAlert, id.lastReply].join(" "),
    );
    expect(JSON.stringify(headers)).not.toContain(id.venue.slice(1, -1));
    const [sent] = (await readMessages(p.id, "direction, kind, status, in_reply_to")).filter(
      (r) => r.direction === "out" && r.kind === "compose" && r.status === "sent" && r.in_reply_to,
    );
    expect(sent.in_reply_to).toBe(id.lastReply);
  });

  test("after a relay whose Message-ID hasn't arrived, Resend is asked once, and the id is used and saved", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await startThread(request, fakes);
    const opening = freshMessageId("opening");
    await noteSent(request, p.resendId, opening);
    // Julian answers from his own address, and it's relayed to the client.
    const original = freshMessageId("julian");
    await receive(request, fakes, p, {
      from: `Julian Perez <${JULIAN}>`,
      authentication: VERIFIED,
      subject: "Re: Opening note",
      text: "Saturday works for us.",
      messageId: original,
    });
    const relay = await readMessageByKey(
      receivedKey(p.id, original, "relay-"),
      "id, kind, status, resend_id, message_id, owner_message_id",
    );
    expect(relay).toMatchObject({ kind: "relay", status: "sent", message_id: null, owner_message_id: original });
    const relayResendId = String(relay!.resend_id);
    const late = `<late-${relayResendId}@resend.example.com>`;
    await fakes.script({ messageIds: { [relayResendId]: late } });

    const before = (await fakes.calls("resend")).length;
    const res = await compose(request, p.id);
    expect(await res.json()).toMatchObject({ sent: true, subject: "Re: Opening note" });
    const calls = (await fakes.calls("resend")).slice(before);
    expect(emailReads(calls).map((c) => c.path)).toEqual([`/emails/${relayResendId}`]);
    const sent = sentTo(calls, p.email).at(-1);
    expect(sent?.body?.reply_to).toBe(p.replyAddress);
    // Under the relay the client holds; Julian's original rides in
    // References, never in In-Reply-To.
    expect(headersOf(sent)["In-Reply-To"]).toBe(late);
    expect(headersOf(sent).References).toBe([opening, original, late].join(" "));
    // The id is saved on the relay.
    expect((await readMessage(String(relay!.id), "message_id"))?.message_id).toBe(late);
  });

  test("a late id Resend has none for, doesn't know, or is slow to give falls back to the older id, keeping reply+", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "late fallback");
    const opening = freshMessageId("opening");
    const first = await (await compose(request, p.id, { subject: "Opening note" })).json();
    await noteSent(request, first.id, opening);
    const { reply_token: token } = await readProject(p.id, "reply_token");
    const replyAddress = `reply+${token}@in.example.test`;

    // Sends once more, the newest send before it still waiting for its
    // Message-ID: Resend is asked for that one (`asked`) once, and the email
    // goes under the opening's id, with reply+ kept. Returns the new send's id.
    const sendAfter = async (asked: string) => {
      const before = (await fakes.calls("resend")).length;
      const res = await compose(request, p.id);
      expect(res.status()).toBe(200);
      const json = await res.json();
      expect(json.subject).toBe("Re: Opening note");
      const calls = (await fakes.calls("resend")).slice(before);
      expect(emailReads(calls).map((c) => c.path)).toEqual([`/emails/${asked}`]);
      const sent = sentTo(calls, p.email).at(-1);
      expect(sent?.body?.reply_to).toBe(replyAddress);
      expect(headersOf(sent)["In-Reply-To"]).toBe(opening);
      expect(headersOf(sent).References).toBe(opening);
      return json.id as string;
    };

    // The opening's id is known, so the second send asks for nothing.
    const second = (await (await compose(request, p.id)).json()).id as string;
    // Resend has no Message-ID for the second yet.
    const third = await sendAfter(second);
    expect((await rowSentAs(p.id, second)).message_id).toBeNull();
    // Resend doesn't know the third (its row names an email Resend never had).
    const unknown = `fake-email-unknown-${Date.now().toString(36)}`;
    await patchMessage((await rowSentAs(p.id, third)).id, { resend_id: unknown });
    const fourth = await sendAfter(unknown);
    // Resend takes longer than two seconds over the fourth, though it has an id.
    await fakes.script({ messageIds: true, emailGetDelayMs: 2500 });
    await sendAfter(fourth);
    await fakes.script({ emailGetDelayMs: 0 });
    expect((await rowSentAs(p.id, fourth)).message_id).toBeNull();
  });

  test("a send repeated under its key goes once, on a fresh thread and after its late id was filled", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "repeat");
    const key = randomUUID();
    const once = { subject: "Once", body: "Only once.", idempotencyKey: key };
    const first = await compose(request, p.id, once);
    expect(first.status()).toBe(200);
    const went = await first.json();
    expect(went).toMatchObject({ sent: true, subject: "Once" });
    const reads = async () => emailReads(await fakes.calls("resend")).length;

    // Pressed again: the thread has a subject now and the first send's id is
    // late, so the same email would come out different, but nothing is sent
    // or asked of Resend.
    await fakes.script({ messageIds: true });
    const readsBefore = await reads();
    const again = await compose(request, p.id, once);
    expect(again.status()).toBe(200);
    expect(await again.json()).toMatchObject({ sent: true, id: went.id, subject: "Once" });
    expect(await reads()).toBe(readsBefore);
    // Another email fills in the first one's late id...
    expect((await compose(request, p.id, { body: "Another note." })).status()).toBe(200);
    expect(await reads()).toBe(readsBefore + 1);
    expect((await readMessageByKey(key, "message_id"))?.message_id).toBe(`<${went.id}@fake-resend.test>`);
    // ...and the first, sent again after that, still goes once.
    const late = await compose(request, p.id, once);
    expect(late.status()).toBe(200);
    expect(await late.json()).toMatchObject({ sent: true, id: went.id, subject: "Once" });

    expect(sendsUnder(await fakes.calls("resend"), key)).toHaveLength(1);
    const rows = await readMessages(p.id, "status, idempotency_key");
    expect(rows.filter((r) => r.status === "failed")).toEqual([]);
    expect(rows.filter((r) => r.idempotency_key === key)).toHaveLength(1);
  });

  test("a key Resend took for another email, with no row holding it, may have gone already, and nothing is recorded", async ({
    adminRequest: request,
    fakes,
  }) => {
    const p = await newProject(request, "taken");
    const key = randomUUID();
    await takeKey(key);
    const res = await compose(request, p.id, { subject: "Hello", idempotencyKey: key });
    expect(res.status()).toBe(409);
    expect((await res.json()).error).toBe("This email may have gone already: check the thread.");
    // Resend was asked once and answered 409; no row was written, failed or
    // otherwise.
    const tried = sendsUnder(await fakes.calls("resend"), key).filter((c) => [c.body?.to].flat().includes(p.email));
    expect(tried.map((c) => c.status)).toEqual([409]);
    expect(await readMessages(p.id, "id")).toEqual([]);
  });

  test("a thread subject holding brackets, or over 300 characters, goes out with New subject off", async ({
    adminRequest: request,
    fakes,
  }) => {
    const bracketed = await newProject(request, "external");
    await addMessage(bracketed.id, { direction: "in", subject: "RE: [EXTERNAL] Timeline", body: "When do you arrive?" });
    let res = await compose(request, bracketed.id);
    expect(res.status()).toBe(200);
    expect((await res.json()).subject).toBe("Re: [EXTERNAL] Timeline");

    const long = `Our timeline ${"and the family shot list ".repeat(14)}`.trim();
    expect(long.length).toBeGreaterThan(300);
    const lengthy = await newProject(request, "long subject");
    await addMessage(lengthy.id, { direction: "in", subject: `Re: ${long}`, body: "Here's everything." });
    res = await compose(request, lengthy.id);
    expect(res.status()).toBe(200);
    expect((await res.json()).subject).toBe(`Re: ${long}`);

    const calls = await fakes.calls("resend");
    expect(sentTo(calls, bracketed.email).at(-1)?.body?.subject).toBe("Re: [EXTERNAL] Timeline");
    expect(sentTo(calls, lengthy.email).at(-1)?.body?.subject).toBe(`Re: ${long}`);
  });
});

test("compose: a conversation subject that appeared after the page was drawn wins, and Compose says what it went as", async ({
  adminRequest: request,
  adminPage: page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");
  const p = await newProject(request, "drawn");
  await page.goto(`/admin/projects/${p.id}?tab=messages`);
  const panel = page.locator("#compose");
  const subject = panel.getByRole("textbox", { name: "Subject", exact: true });
  const send = panel.getByRole("button", { name: "Send to client" });
  // No conversation yet: the subject is typed, with no switch beside it.
  // Typing before the page has woken up is lost, so it's typed until it takes.
  await expect(async () => {
    await subject.fill("Hello there");
    await panel.getByLabel("Email body").fill("Hi,\n\nA quick note about Saturday.\n\nJulian");
    await expect(send).toBeEnabled({ timeout: 1_000 });
  }).toPass();
  await expect(panel.getByRole("checkbox", { name: /New subject/ })).toHaveCount(0);

  // Meanwhile the client writes, under a subject of their own.
  await addMessage(p.id, { direction: "in", subject: "Our date", body: "Is June 12 still open?" });
  await send.click();
  await expect(panel.getByText('Sent as "Re: Our date", on the conversation.')).toBeVisible();
  expect(sentTo(await fakes.calls("resend"), p.email).map((c) => c.body?.subject)).toEqual(["Re: Our date"]);
  // From now on Compose shows the conversation's subject, read-only, with
  // New subject off.
  await expect(subject).toHaveValue("Re: Our date");
  await expect(subject).toHaveAttribute("readonly", "");
  await expect(panel.getByRole("checkbox", { name: /New subject/ })).not.toBeChecked();
});
