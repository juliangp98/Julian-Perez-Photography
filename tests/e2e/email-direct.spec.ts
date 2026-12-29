import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { assessAnother, untilProjectRead } from "./support/after-answer";
import {
  addMessage,
  newProject,
  patchMessage,
  patchProject,
  readMessage,
  stampedAddress,
  testStore,
} from "./support/test-store";
import { newBooking } from "./support/bookings";
import { cloudflareAuth, rawEmail } from "./support/mime";
import { MAIL_FILING_SECRET } from "./support/mail-filing-secret";
import { freshMessageId, seedEmailInquiry } from "./support/inbound";
import { opened, openRow, rowOn, threadStatus } from "./support/thread";
import { SITE_URL } from "../../src/lib/site-settings-data";
import { mailHash, mailKey } from "../../src/lib/email/inbound";
import { LEFT_OUT_DETAIL } from "../../src/lib/message-visibility";
import { shiftDay, studioToday } from "../../src/lib/field-format";

// Mail to julian@ (/api/email/direct): the Cloudflare Email Worker hands each
// message over, raw, once it has gone on to Gmail. A client's email is filed
// on their thread (theirs to see only when Cloudflare vouches for the sender),
// and the partner's on the couple's thread as theirs; someone on a project's
// Cc list is filed on that project for Julian alone; a reply that names a
// thread message files there for Julian alone, a stranger's photography
// question starts a new inquiry, and mail that isn't anyone writing is left
// alone. Nothing is ever sent in answer.

const JULIAN = "julian@julianperezphotography.com";
const URL = "/api/email/direct";
let seq = 0;
// Every address a test writes from, so its email-born projects are cleared
// after it (they count toward the day's cap in the shared store).
const made: string[] = [];
const stranger = (tag: string) => {
  const address = `e2e-direct-${tag}-${Date.now()}-${++seq}@example.com`;
  made.push(address);
  return address;
};
// A partner or a Cc address, stamped per run, and cleared like a stranger's
// should a regression make an inquiry of it.
const person = (tag: string) => {
  const address = stampedAddress(`direct ${tag}`);
  made.push(address);
  return address;
};
// Reads like a photography inquiry, so only the filing rules keep it from
// starting one.
const ASKING = "Are you available for a family photo session in May? We'd love to see pricing.";

// Hands the email over as the Email Worker does. The day's email-inquiry cap
// counts every project in the store. An email the cap turned away is handed
// over again for up to 30 seconds, so only a cap that stays full fails a test
// here; none expects the cap's answer.
async function deliver(
  request: APIRequestContext,
  raw: string,
  o: { auth?: string | null; secret?: string | null; truncated?: boolean; envelopeTo?: string } = {},
) {
  const headers: Record<string, string> = { "content-type": "message/rfc822" };
  if (o.secret !== null) headers.authorization = `Bearer ${o.secret ?? MAIL_FILING_SECRET}`;
  if (o.auth !== null) headers["x-auth-results"] = o.auth ?? cloudflareAuth("example.com");
  headers["x-envelope-to"] = o.envelopeTo ?? JULIAN;
  if (o.truncated) headers["x-mail-truncated"] = "1";
  const until = Date.now() + 30_000;
  for (;;) {
    const res = await request.post(URL, { headers, data: raw });
    const answer = res.ok() ? ((await res.json().catch(() => null)) as { reason?: string } | null) : null;
    if (answer?.reason !== "inquiry-cap" || Date.now() > until) return res;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

const directRows = async (projectId: string) => {
  const { data } = await testStore()!
    .from("client_messages")
    .select("id, kind, status, status_detail, from_addr, to_addr, cc_addr, single_sender, body_text, attachments, sent_at")
    .eq("project_id", projectId)
    .eq("kind", "direct")
    .order("sent_at", { ascending: true });
  return (data ?? []) as {
    id: string;
    kind: string;
    status: string;
    status_detail: string | null;
    from_addr: string;
    to_addr: string | null;
    cc_addr: string | null;
    single_sender: boolean | null;
    body_text: string;
    attachments: { filename: string }[];
    sent_at: string;
  }[];
};

// A project's founding row and any other mail filed on it, with the columns
// a filed email keeps.
const filedRows = async (projectId: string) => {
  const { data } = await testStore()!
    .from("client_messages")
    .select(
      "id, kind, direction, status, status_detail, from_addr, to_addr, subject, body_text, body_html, message_id, idempotency_key, attachments, sent_at",
    )
    .eq("project_id", projectId)
    .order("sent_at", { ascending: true });
  return (data ?? []) as {
    id: string;
    kind: string;
    direction: string;
    status: string;
    status_detail: string | null;
    from_addr: string;
    to_addr: string | null;
    subject: string | null;
    body_text: string;
    body_html: string | null;
    message_id: string | null;
    idempotency_key: string | null;
    attachments: { filename: string }[];
    sent_at: string;
  }[];
};

// A project's block in the board's Today list: its name, then each of its
// rows.
const todayOf = (page: Page, projectId: string) =>
  page
    .getByRole("region", { name: "Today" })
    .getByRole("listitem")
    .filter({ has: page.locator(`a[href="/admin/projects/${projectId}"]`) })
    .first();

const projectsFor = async (email: string) => {
  const { data } = await testStore()!
    .from("client_records")
    .select("id, source, service_type, client_name, inquiry_message, status, ai_results")
    .eq("email", email.toLowerCase());
  return (data ?? []) as {
    id: string;
    source: string;
    service_type: string | null;
    client_name: string | null;
    inquiry_message: string;
    status: string;
    ai_results: { triage?: { result?: { summary?: string } } } | null;
  }[];
};

// How many projects mail started in the last day, every project's: the cap
// counts them.
const emailInquiriesToday = async () => {
  const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const { count, error } = await testStore()!
    .from("client_records")
    .select("id", { count: "exact", head: true })
    .eq("source", "email")
    .gte("created_at", since);
  if (error) throw new Error(error.message);
  return count ?? 0;
};

test("refuses a missing or wrong secret, an empty body and one too large", async ({ request }) => {
  const raw = rawEmail({ from: "a@example.com", to: JULIAN, text: "Hello there." });
  expect((await deliver(request, raw, { secret: null })).status()).toBe(401);
  expect((await deliver(request, raw, { secret: "wrong-secret-of-a-decent-length-0000000" })).status()).toBe(401);
  expect((await deliver(request, "")).status()).toBe(400);
  expect((await deliver(request, "x".repeat(4_600_000))).status()).toBe(413);
});

test.describe("with the test store", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  // Email-born projects count toward the day's cap in the shared store: this
  // run's own are cleared, never another's.
  test.afterEach(async () => {
    const mine = made.splice(0);
    if (mine.length) await testStore()!.from("client_records").delete().eq("source", "email").in("email", mine);
  });

  const lastIn = async (projectId: string) => {
    const { data } = await testStore()!
      .from("client_last_contact")
      .select("last_in_at")
      .eq("project_id", projectId)
      .maybeSingle();
    return (data?.last_in_at as string | null | undefined) ?? null;
  };

  test("a verified client's email lands on their thread and in their portal, and counts as them writing", async ({
    request,
    adminRequest,
    adminPage,
    portalPage,
  }) => {
    const p = await newProject(adminRequest, "Direct client");
    const venue = stranger("client-cc");
    const raw = rawEmail({
      from: `Avery <${p.email}>`,
      to: JULIAN,
      cc: [venue],
      subject: "Timeline question",
      text: "Can we push the start to 4pm?\n\nOn Mon, Nov 23, 2026 at 3:04 PM Julian wrote:\n> The day starts at 2.",
      // A date in the future is the sender's to write; arrival time is kept.
      date: new Date("2030-01-01T00:00:00Z").toUTCString(),
    });
    const res = await deliver(request, raw);
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, filed: true, reason: "filed", projectId: p.id });

    const [row] = await directRows(p.id);
    expect(row).toMatchObject({ kind: "direct", status: "received", body_text: "Can we push the start to 4pm?" });
    // Who else it went to is kept for the owner, and the sender was one.
    expect(row).toMatchObject({ to_addr: JULIAN, cc_addr: venue, single_sender: true });
    expect(Date.parse(row.sent_at)).toBeLessThan(Date.now() + 60_000);
    const { data: contact } = await testStore()!
      .from("client_last_contact")
      .select("last_in_at")
      .eq("project_id", p.id)
      .maybeSingle();
    expect(contact?.last_in_at).toBeTruthy();

    await adminPage.goto(`/admin/projects/${p.id}?tab=messages`);
    const item = adminPage.getByRole("listitem").filter({ hasText: "Can we push the start to 4pm?" });
    await expect(item).toContainText("Email to julian@");
    await expect(item).toContainText(`Cc: ${venue}`);
    const portal = await portalPage(p.email);
    await portal.goto(`/portal/projects/${p.id}`);
    await expect(
      (await openRow(rowOn(portal, "Can we push the start to 4pm?"))).getByText("Can we push the start to 4pm?"),
    ).toBeVisible();
  });

  test("an unverified client email is held for Julian, out of their portal, and doesn't count", async ({
    request,
    adminRequest,
    portalPage,
  }) => {
    const p = await newProject(adminRequest, "Direct unverified");
    const failed = cloudflareAuth("example.com", { dmarc: "fail", dkim: "fail", spf: "fail" });
    await deliver(request, rawEmail({ from: p.email, to: JULIAN, text: "First, failing the check." }), { auth: failed });
    // A header in the message itself claiming Cloudflare's pass is the sender's to write.
    await deliver(
      request,
      rawEmail({
        from: p.email,
        to: JULIAN,
        text: "Second, claiming a pass.",
        headers: { "Authentication-Results": "mx.cloudflare.net; dmarc=pass header.from=example.com" },
      }),
      { auth: null },
    );
    const rows = await directRows(p.id);
    expect(rows.map((r) => [r.status, r.status_detail])).toEqual([
      ["unverified", "The sender couldn't be verified, so it's only shown to you."],
      ["unverified", "The sender couldn't be verified, so it's only shown to you."],
    ]);
    const { data: contact } = await testStore()!
      .from("client_last_contact")
      .select("last_in_at")
      .eq("project_id", p.id)
      .maybeSingle();
    expect(contact?.last_in_at ?? null).toBeNull();
    const portal = await portalPage(p.email);
    await portal.goto(`/portal/projects/${p.id}`);
    await expect(portal.getByText("First, failing the check.")).toHaveCount(0);
  });

  // "It's from <first>" on a held email to julian@: it becomes the client's
  // writing (their portal, last_in_at) and nothing is sent to anyone. Rows
  // the Worker filed before the sender column existed (single_sender null)
  // can be confirmed too, since it never files a From line naming more than
  // one sender; a held row from anyone else can't.
  test("a held email to julian@ from the client can be confirmed as theirs, once", async ({
    request,
    adminRequest,
    adminPage,
    portalPage,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "Direct confirm");
    const failed = cloudflareAuth("example.com", { dmarc: "fail", dkim: "fail", spf: "fail" });
    await deliver(request, rawEmail({ from: `Avery <${p.email}>`, to: JULIAN, text: "Held, then confirmed." }), {
      auth: failed,
    });
    const [held] = await directRows(p.id);
    expect(held).toMatchObject({ status: "unverified", single_sender: true });
    const UNVERIFIED = "The sender couldn't be verified, so it's only shown to you.";
    const vendor = await addMessage(p.id, {
      direction: "in",
      kind: "direct",
      status: "unverified",
      statusDetail: UNVERIFIED,
      fromAddr: "Riverside Venue <events@venue.test>",
      body: "From the venue, held.",
    });
    const older = await addMessage(p.id, {
      direction: "in",
      kind: "direct",
      status: "unverified",
      statusDetail: UNVERIFIED,
      body: "Filed before the sender check.",
    });
    expect((await readMessage(older, "single_sender"))?.single_sender).toBeNull();
    const confirm = (messageId: string) =>
      adminRequest.post("/api/admin/messages", {
        data: { action: "confirm", projectId: p.id, messageId },
        // The first answer can wait on the route being built in development.
        timeout: 60_000,
      });

    // Someone else's held mail isn't the client's to confirm.
    const refused = await confirm(vendor);
    expect(refused.status()).toBe(404);
    expect((await refused.json()).error).toBe("There's no held message with that id.");

    const sendsBefore = (await fakes.calls("resend")).filter((c) => c.path === "/emails").length;
    const res = await confirm(held.id);
    expect(res.status(), await res.text()).toBe(200);
    expect((await res.json()).message).toMatchObject({ id: held.id, status: "received", statusDetail: "Confirmed by you." });
    expect(await readMessage(held.id, "status, status_detail")).toEqual({
      status: "received",
      status_detail: "Confirmed by you.",
    });
    expect(await lastIn(p.id)).toBeTruthy();
    // Only once, and nothing went to the client or anyone else.
    expect((await confirm(held.id)).status()).toBe(404);
    expect((await fakes.calls("resend")).filter((c) => c.path === "/emails")).toHaveLength(sendsBefore);

    // On the thread: the older held row has the button, the venue's doesn't.
    await adminPage.goto(`/admin/projects/${p.id}?tab=messages`);
    const rowOf = (text: string) =>
      adminPage.getByRole("list", { name: "Messages" }).getByRole("listitem").filter({ hasText: text });
    await expect(rowOf("Held, then confirmed.")).toContainText("Confirmed by you.");
    await expect((await openRow(rowOf("Held, then confirmed."))).getByRole("button", { name: /^It's from/ })).toHaveCount(0);
    await expect((await openRow(rowOf("From the venue, held."))).getByRole("button", { name: /^It's from/ })).toHaveCount(0);
    const button = opened(rowOf("Filed before the sender check.")).getByRole("button", { name: "It's from E2E" });
    await expect(button).toBeVisible();
    // Pressed again until the page is live, so the press reaches it.
    await expect(async () => {
      if (await button.isVisible()) await button.click({ timeout: 2_000 });
      await expect(threadStatus(adminPage)).toHaveText("Confirmed.", { timeout: 5_000 });
    }).toPass({ timeout: 60_000 });
    await expect(rowOf("Filed before the sender check.")).toContainText("Confirmed by you.");
    expect(await readMessage(older, "status, status_detail")).toEqual({
      status: "received",
      status_detail: "Confirmed by you.",
    });

    // The client sees both of theirs now; never the venue's.
    const portal = await portalPage(p.email);
    await portal.goto(`/portal/projects/${p.id}`);
    for (const text of ["Held, then confirmed.", "Filed before the sender check."]) {
      await expect((await openRow(rowOn(portal, text))).getByText(text)).toBeVisible();
    }
    await expect(portal.getByText("From the venue, held.")).toHaveCount(0);
  });

  test("a client's open project takes the email over a lost one, and a closed project still files it", async ({
    request,
    adminRequest,
  }) => {
    const email = stranger("two");
    const create = async (serviceType: string) =>
      (await (
        await adminRequest.post("/api/admin/create-project", {
          data: { email, clientName: "E2E Direct two", serviceType, force: true },
        })
      ).json()).id as string;
    const lost = await create("weddings");
    const open = await create("newborn");
    await patchProject(lost, { status: "lost", updated_at: new Date(Date.now() + 60_000).toISOString() });
    const res = await deliver(request, rawEmail({ from: email, to: JULIAN, text: "About the session." }));
    expect((await res.json()).projectId).toBe(open);

  });

  test("a closed project's client is filed; a complete or lost one shows on Today, an archived one stays quiet", async ({
    request,
    adminRequest,
    adminPage,
  }) => {
    const stamp = Date.now();
    const made = async (status: string) => {
      const p = await newProject(adminRequest, `Direct ${status} ${stamp}`);
      await patchProject(p.id, { status });
      const res = await (await deliver(request, rawEmail({ from: p.email, to: JULIAN, text: "Thank you again!" }))).json();
      expect(res, status).toMatchObject({ filed: true, projectId: p.id });
      expect(await lastIn(p.id), status).toBeTruthy();
      return p;
    };
    await made("complete");
    await made("lost");
    await made("archived");
    await adminPage.goto("/admin/projects");
    const today = adminPage.getByRole("region", { name: "Today" });
    const row = (status: string) => today.getByRole("listitem").filter({ hasText: `E2E Direct ${status} ${stamp}` });
    await expect(row("complete")).toContainText("wrote today, not answered yet");
    await expect(row("lost")).toContainText("wrote today, not answered yet");
    await expect(row("archived")).toHaveCount(0);
  });

  test("a client whose name is their address is still filed as themselves", async ({ request, adminRequest }) => {
    const p = await newProject(adminRequest, "Direct bare name");
    const res = await (
      await deliver(request, rawEmail({ from: `"${p.email}" <${p.email}>`, to: JULIAN, text: "No name set on my mail." }))
    ).json();
    expect(res).toMatchObject({ filed: true, projectId: p.id });
    const [row] = await directRows(p.id);
    expect(row).toMatchObject({ status: "received", from_addr: p.email });
    expect(await lastIn(p.id)).toBeTruthy();
  });

  test("a stranger can't borrow a client's address through an encoded display name", async ({ request, adminRequest }) => {
    const p = await newProject(adminRequest, "Direct borrowed name");
    // "Avery <client address>" as an encoded word: one "@" in the raw line.
    const encoded = `=?utf-8?B?${Buffer.from(`Avery <${p.email}>`).toString("base64")}?=`;
    const res = await (
      await deliver(request, rawEmail({ from: `${encoded} <${stranger("borrow")}>`, to: JULIAN, cc: [p.email], text: "Copying Avery in." }))
    ).json();
    // A name that decodes to an address isn't a sender any reader agrees on.
    expect(res).toEqual({ ok: true, filed: false, reason: "no-sender" });
    expect(await directRows(p.id)).toEqual([]);
    expect(await lastIn(p.id)).toBeNull();
  });

  test("a log+ address in Cc files on that project; a reply+ copy is left to its own path", async ({
    request,
    adminRequest,
  }) => {
    const p = await newProject(adminRequest, "Direct tokens");
    const token = `e2edirect${Date.now()}`;
    await patchProject(p.id, { reply_token: token });
    const vendor = stranger("vendor");
    const logged = await (
      await deliver(
        request,
        rawEmail({ from: `Venue <${vendor}>`, to: JULIAN, cc: [`log+${token}@in.example.test`], text: "Load-in is at noon." }),
      )
    ).json();
    expect(logged).toMatchObject({ filed: true, projectId: p.id });
    const replied = await (
      await deliver(request, rawEmail({ from: p.email, to: [JULIAN, `reply+${token}@in.example.test`], text: "Both copies." }))
    ).json();
    expect(replied).toMatchObject({ filed: false, reason: "thread-address" });
    expect((await directRows(p.id)).map((r) => r.body_text)).toEqual(["Load-in is at noon."]);
  });

  test("a reply naming a message on the thread files there for Julian alone, as does one with the client copied", async ({
    request,
    adminRequest,
    adminPage,
    portalPage,
  }) => {
    const p = await newProject(adminRequest, "Direct thread");
    const stamp = Date.now();
    await addMessage(p.id, { direction: "out", messageId: `<thread-${stamp}@resend.example>` });
    await addMessage(p.id, { direction: "out", messageId: `plain-${stamp}@resend.example` });
    const planner = stranger("planner");
    for (const [inReplyTo, text] of [
      [`<thread-${stamp}@resend.example>`, "The planner answering, bracketed."],
      [`<plain-${stamp}@resend.example>`, "The planner answering, plain."],
    ]) {
      const res = await (await deliver(request, rawEmail({ from: `Planner <${planner}>`, to: JULIAN, inReplyTo, text }))).json();
      expect(res).toMatchObject({ filed: true, projectId: p.id });
    }
    // A stranger writing fresh with the client copied in, by their bare
    // address and the way Outlook writes someone with no name.
    for (const [cc, text] of [
      [p.email, "Copying the couple in."],
      [`'${p.email}' <${p.email}>`, "Copying them in from Outlook."],
    ]) {
      const copied = await (await deliver(request, rawEmail({ from: stranger("venue"), to: JULIAN, cc: [cc], text }))).json();
      expect(copied, text).toMatchObject({ filed: true, projectId: p.id });
    }

    // None of it counts as the client writing.
    expect(await lastIn(p.id)).toBeNull();
    await adminPage.goto(`/admin/projects/${p.id}?tab=messages`);
    for (const text of ["The planner answering, bracketed.", "Copying the couple in."]) {
      await expect(adminPage.getByRole("listitem").filter({ hasText: text })).toContainText("Not shown to the client");
    }
    const portal = await portalPage(p.email);
    await portal.goto(`/portal/projects/${p.id}`);
    await expect(portal.getByText("The planner answering, plain.")).toHaveCount(0);
    await expect(portal.getByText("Copying the couple in.")).toHaveCount(0);
  });

  // Julian's mail from Gmail is one row for all its copies (Resend makes one
  // per recipient, each with its own Message-ID; the row's own is the first
  // copy's, and every copy's is in copy_message_ids). A reply to julian@
  // naming any copy files where that row is: ahead of the sender's other open
  // project, and for someone on no project at all.
  test("a reply naming any copy of Julian's mail from Gmail files on that email's project", async ({
    request,
    adminRequest,
  }) => {
    const older = await newProject(adminRequest, "Direct gmail older");
    const newer = await newProject(adminRequest, "Direct gmail newer", { email: older.email, serviceType: "portraiture" });
    await patchProject(newer.id, { updated_at: new Date(Date.now() + 60_000).toISOString() });
    // Naming nothing, the client's mail goes to their open project updated last.
    const fresh = await (await deliver(request, rawEmail({ from: older.email, to: JULIAN, text: "A fresh note." }))).json();
    expect(fresh).toMatchObject({ filed: true, projectId: newer.id });

    const stamp = Date.now();
    const florist = stranger("florist");
    // The venue's copy went first; the florist's id is kept bare, the others
    // bracketed, as either may be stored.
    const copies = {
      venue: `<e2e-venue-copy-${stamp}@email.amazonses.example>`,
      client: `<e2e-client-copy-${stamp}@email.amazonses.example>`,
      florist: `e2e-florist-copy-${stamp}@email.amazonses.example`,
    };
    const gmailRow = await addMessage(older.id, {
      direction: "out",
      kind: "gmail",
      status: "delivered",
      fromAddr: `Julian Perez <${JULIAN}>`,
      toAddr: `events@venue.test, ${older.email}, ${florist}`,
      subject: "The flowers for the 14th",
      body: "Peonies or garden roses for the arch?",
      messageId: copies.venue,
      ownerMessageId: `e2e-gmail-${stamp}@mail.gmail.example`,
      idempotencyKey: `gmail-e2e-direct-${stamp}`,
    });
    await patchMessage(gmailRow, {
      copy_resend_ids: [`e2e-venue-${stamp}`, `e2e-client-${stamp}`, `e2e-florist-${stamp}`],
      copy_message_ids: [copies.venue, copies.client, copies.florist],
    });

    // The client's answer names their own copy, which only the copies list
    // holds: the older project, not the one updated last.
    const answer = await (
      await deliver(
        request,
        rawEmail({
          from: older.email,
          to: JULIAN,
          subject: "Re: The flowers for the 14th",
          inReplyTo: copies.client,
          text: "Peonies, please.",
        }),
      )
    ).json();
    expect(answer).toMatchObject({ filed: true, reason: "filed", projectId: older.id });

    // The florist, on no project, answers naming their copy in References
    // alone: filed there too, never a new inquiry.
    const fromFlorist = await (
      await deliver(
        request,
        rawEmail({
          from: `Florist <${florist}>`,
          to: JULIAN,
          subject: "Re: The flowers for the 14th",
          references: `<e2e-earlier-${stamp}@mail.example.test> <${copies.florist}>`,
          text: "We can do peonies.",
        }),
      )
    ).json();
    expect(fromFlorist).toMatchObject({ filed: true, reason: "filed", projectId: older.id });

    expect((await directRows(older.id)).map((r) => r.body_text)).toEqual(["Peonies, please.", "We can do peonies."]);
    expect((await directRows(newer.id)).map((r) => r.body_text)).toEqual(["A fresh note."]);
    expect(await projectsFor(florist)).toEqual([]);
  });

  // Mail filed here keeps its own Message-ID, but only ids the client
  // already holds (their own mail, the site's, Julian's) ever travel in an
  // email to them: the next email answers the client's newest, and a venue's
  // id is in none of its headers, even when the venue wrote last.
  test("a venue's email filed on the thread is in no header of the next email to the client", async ({
    request,
    adminRequest,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "Direct headers");
    const stamp = Date.now();
    const opening = `<opening-${stamp}@resend.example>`;
    await addMessage(p.id, {
      direction: "out",
      subject: "Your wedding inquiry",
      messageId: opening,
      sentAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const fromClient = `<client-${stamp}@mail.example.test>`;
    const fromVenue = `<venue-${stamp}@mail.example.test>`;
    const client = await (
      await deliver(
        request,
        rawEmail({ from: p.email, to: JULIAN, subject: "Re: Your wedding inquiry", messageId: fromClient, inReplyTo: opening, text: "June works." }),
      )
    ).json();
    expect(client).toMatchObject({ filed: true, projectId: p.id });
    const venue = await (
      await deliver(
        request,
        rawEmail({
          from: `Venue <${stranger("venue-id")}>`,
          to: JULIAN,
          messageId: fromVenue,
          inReplyTo: fromClient,
          references: `${opening} ${fromClient}`,
          text: "Load-in is at noon.",
        }),
      )
    ).json();
    expect(venue).toMatchObject({ filed: true, projectId: p.id });
    expect((await directRows(p.id)).map((r) => [r.body_text, r.status])).toEqual([
      ["June works.", "received"],
      ["Load-in is at noon.", "received"],
    ]);

    const sent = await adminRequest.post("/api/admin/send-email", {
      data: { projectId: p.id, body: "See you in June." },
      timeout: 60_000,
    });
    expect(sent.status(), await sent.text()).toBe(200);
    const [call] = (await fakes.calls("resend")).filter(
      (c) => c.path === "/emails" && [c.body?.to].flat().includes(p.email),
    );
    const headers = (call?.body?.headers ?? {}) as Record<string, string>;
    expect(headers["In-Reply-To"]).toBe(fromClient);
    expect(headers.References).toBe(`${opening} ${fromClient}`);
    for (const value of Object.values(headers)) expect(value).not.toContain(`venue-${stamp}`);
  });

  // Julian answered the inquiry alert straight from Gmail (its Reply-To is
  // the client), so the client's answer comes to julian@ under the alert's
  // subject. It's theirs, filed on the thread, but an answer to an alert is
  // never the conversation's subject: Compose still asks for one.
  test("a client's answer to julian@ under the inquiry alert's subject doesn't become the thread's subject", async ({
    request,
    adminRequest,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "Direct subject");
    const res = await (
      await deliver(
        request,
        rawEmail({
          from: p.email,
          to: JULIAN,
          subject: `Re: New inquiry: Weddings, ${p.name}`,
          text: "June 6 still works for us.",
        }),
      )
    ).json();
    expect(res).toMatchObject({ filed: true, projectId: p.id });
    expect((await directRows(p.id)).map((r) => r.status)).toEqual(["received"]);

    const send = (data: Record<string, unknown>) =>
      adminRequest.post("/api/admin/send-email", { data: { projectId: p.id, ...data }, timeout: 60_000 });
    const asked = await send({ body: "Wonderful, June 6 it is." });
    expect(asked.status()).toBe(422);
    expect((await asked.json()).error).toBe("Write a subject first.");
    const sent = await send({ subject: "Your June 6 wedding", body: "Wonderful, June 6 it is." });
    expect(sent.status(), await sent.text()).toBe(200);
    expect((await sent.json()).subject).toBe("Your June 6 wedding");
    const [call] = (await fakes.calls("resend")).filter(
      (c) => c.path === "/emails" && [c.body?.to].flat().includes(p.email),
    );
    expect(call?.body?.subject).toBe("Your June 6 wedding");
  });

  test("a second photographer writing fresh isn't filed", async ({ request, adminRequest }) => {
    const p = await newProject(adminRequest, "Direct collaborator");
    const second = stranger("second");
    await patchProject(p.id, { collaborator_emails: [second] });
    const res = await (await deliver(request, rawEmail({ from: second, to: JULIAN, text: "Shot list question." }))).json();
    expect(res).toEqual({ ok: true, filed: false, reason: "collaborator" });
  });

  test("the same email twice, or at once, is filed once, with or without a Message-ID", async ({ request, adminRequest }) => {
    const p = await newProject(adminRequest, "Direct twice");
    const raw = rawEmail({ from: p.email, to: JULIAN, text: "Only once, please." });
    expect((await (await deliver(request, raw)).json()).reason).toBe("filed");
    expect((await (await deliver(request, raw)).json()).reason).toBe("duplicate");
    const together = rawEmail({ from: p.email, to: JULIAN, text: "Two at once." });
    const reasons = await Promise.all([deliver(request, together), deliver(request, together)]).then((rs) =>
      Promise.all(rs.map(async (r) => (await r.json()).reason as string)),
    );
    expect(reasons.sort()).toEqual(["duplicate", "filed"]);
    const bare = rawEmail({ from: p.email, to: JULIAN, text: "No Message-ID here.", messageId: null });
    await deliver(request, bare);
    await deliver(request, bare);
    expect((await directRows(p.id)).map((r) => r.body_text).sort()).toEqual(
      ["No Message-ID here.", "Only once, please.", "Two at once."].sort(),
    );
  });

  test("HTML-only text is kept, an inline logo isn't listed, and a message over 4 MB says so", async ({
    request,
    adminRequest,
  }) => {
    const p = await newProject(adminRequest, "Direct parts");
    await deliver(
      request,
      rawEmail({ from: p.email, to: JULIAN, html: "<p>The <b>venue</b> confirmed.</p><p>See you soon!</p>" }),
    );
    // A signature logo: an image the HTML shows by its Content-ID.
    await deliver(
      request,
      rawEmail({
        from: p.email,
        to: JULIAN,
        html: '<p>Our timeline is attached.</p><img src="cid:logo@e2e">',
        attachments: [
          { filename: "timeline.pdf", contentType: "application/pdf", content: "%PDF-1.4 e2e" },
          { filename: "logo.png", contentType: "image/png", content: "png", inline: true },
        ],
      }),
    );
    await deliver(request, rawEmail({ from: p.email, to: JULIAN, text: "A big one, with photos." }), { truncated: true });
    // An image marked inline with a Content-ID that no HTML shows is a file
    // like any other, as a phone's photo is.
    await deliver(
      request,
      rawEmail({
        from: p.email,
        to: JULIAN,
        html: "<p>A photo from the walk-through.</p>",
        attachments: [{ filename: "walkthrough.png", contentType: "image/png", content: "png", inline: true }],
      }),
    );
    const rows = await directRows(p.id);
    expect(rows[0].body_text).toContain("The venue confirmed.");
    expect(rows[1].body_text).toBe("Our timeline is attached.");
    expect(rows[1].attachments.map((a) => a.filename)).toEqual(["timeline.pdf"]);
    expect(rows[2]).toMatchObject({ body_text: "A big one, with photos.", attachments: [] });
    expect(rows[2].status_detail).toContain("Over 4 MB, so only its text is kept here.");
    expect(rows[3].body_text).toBe("A photo from the walk-through.");
    expect(rows[3].attachments.map((a) => a.filename)).toEqual(["walkthrough.png"]);
  });

  // The HTML of mail written in a mail client is kept beside its text,
  // cleaned (cleanMailHtml): the formatting and web links stay; scripts,
  // images, styles, event handlers, unsafe links, Gmail's quoted history and
  // a sign-in link's token go. Mail with no HTML, and a message cut off at the
  // Worker's limit, keep their text alone.
  test("an HTML email keeps its cleaned HTML beside its text; text-only or cut-off mail keeps none", async ({
    request,
    adminRequest,
  }) => {
    const p = await newProject(adminRequest, "Direct html");
    const html = [
      '<div dir="ltr">',
      "<div>Hi Julian,</div>",
      '<div>The <b>venue</b> moved the <i>first look</i> to <a href="https://venue.example/map" onclick="steal()" style="color:red">the garden</a>.</div>',
      `<div>The portal link you sent: <a href="${SITE_URL}/portal/verify?token=HTMLTOKENSENTINEL">sign in</a></div>`,
      '<img src="https://tracker.example/pixel.gif">',
      "<script>SCRIPTSENTINEL()</script>",
      '<a href="javascript:alert(1)">this one</a>',
      "</div>",
      '<div class="gmail_quote gmail_quote_container">',
      '<div dir="ltr" class="gmail_attr">On Mon, Dec 7, 2026 at 3:04 PM Julian Perez &lt;julian@example.com&gt; wrote:<br></div>',
      '<blockquote class="gmail_quote">QUOTEDSENTINEL, the first look is at 3.</blockquote>',
      "</div>",
    ].join("");
    await deliver(request, rawEmail({ from: p.email, to: JULIAN, subject: "First look", html }));
    await deliver(request, rawEmail({ from: p.email, to: JULIAN, text: "Plain text only." }));
    await deliver(request, rawEmail({ from: p.email, to: JULIAN, html: "<p>A <b>big</b> one, with photos.</p>" }), {
      truncated: true,
    });

    const { data } = await testStore()!
      .from("client_messages")
      .select("body_text, body_html")
      .eq("project_id", p.id)
      .eq("kind", "direct")
      .order("sent_at", { ascending: true });
    const rows = (data ?? []) as { body_text: string; body_html: string | null }[];
    expect(rows).toHaveLength(3);

    const [formatted, plain, cut] = rows;
    // The text, read from the HTML, without the quote.
    expect(formatted.body_text).toContain("The venue moved the first look to the garden");
    expect(formatted.body_text).not.toContain("QUOTEDSENTINEL");
    // The HTML: what a person formatted, and nothing else.
    const kept = formatted.body_html ?? "";
    expect(kept).toContain("<strong>venue</strong>");
    expect(kept).toContain("<em>first look</em>");
    expect(kept).toContain('<a href="https://venue.example/map">the garden</a>');
    expect(kept).toContain(`<a href="${SITE_URL}/portal/verify?token=removed">sign in</a>`);
    expect(kept).toContain("<a>this one</a>");
    for (const gone of [
      "HTMLTOKENSENTINEL",
      "SCRIPTSENTINEL",
      "QUOTEDSENTINEL",
      "gmail_quote",
      "<div",
      "<b>",
      "<i>",
      "<img",
      "<script",
      "onclick",
      "style=",
      "dir=",
      "javascript:",
      "tracker.example",
    ]) {
      expect(kept, gone).not.toContain(gone);
    }

    expect(plain).toMatchObject({ body_text: "Plain text only.", body_html: null });
    expect(cut).toMatchObject({ body_text: "A big one, with photos.", body_html: null });
  });

  // Cleaning runs only on mail that's filed, so the slow-to-read shapes are
  // sent from a client: each is filed at once, and none leaves any HTML.
  test("a client's HTML built to be slow to clean is filed quickly, with no HTML kept", async ({
    request,
    adminRequest,
  }) => {
    const p = await newProject(adminRequest, "Direct slow html");
    for (const html of [
      `</body>${"<style ".repeat(25_000)}`,
      `</body>${"<".repeat(150_000)}`,
      `</body>${"<script></script>".repeat(11_000)}`,
    ]) {
      const started = Date.now();
      const res = await deliver(request, rawEmail({ from: p.email, to: JULIAN, html }));
      expect(res.status()).toBe(200);
      expect(await res.json()).toMatchObject({ filed: true, projectId: p.id });
      expect(Date.now() - started).toBeLessThan(5_000);
    }
    const { data } = await testStore()!
      .from("client_messages")
      .select("body_html")
      .eq("project_id", p.id)
      .eq("kind", "direct");
    expect(data).toEqual([{ body_html: null }, { body_html: null }, { body_html: null }]);
  });

  test("mail that isn't someone writing is left alone", async ({ request, adminRequest }) => {
    const p = await newProject(adminRequest, "Direct ignored");
    const cases: [string, string][] = [
      [rawEmail({ from: p.email, to: JULIAN, text: "A site copy.", headers: { "X-JPP-Sent-By": "site" } }), "site-mail"],
      [rawEmail({ from: "admin@example.com", to: JULIAN, text: "From the owner." }), "owner"],
      [rawEmail({ from: "events@julianperezphotography.com", to: JULIAN, text: "Our own domain." }), "own-domain"],
      [rawEmail({ from: p.email, to: JULIAN, text: "Away.", headers: { "Auto-Submitted": "auto-replied" } }), "automated"],
      [rawEmail({ from: p.email, to: JULIAN, text: "Our newsletter.", headers: { "List-Unsubscribe": "<mailto:u@x.test>" } }), "list"],
      [rawEmail({ from: "noreply@example.com", to: JULIAN, text: "A receipt." }), "machine-sender"],
      [rawEmail({ to: JULIAN, text: "No sender at all." }), "no-sender"],
      [rawEmail({ from: `${p.email}, x@evil.test`, to: JULIAN, text: "Two senders." }), "no-sender"],
      // Lines one reader takes as the client and another as evil.test.
      [rawEmail({ from: `${p.email}, <evil.test>`, to: JULIAN, text: "A bare domain after it." }), "no-sender"],
      [rawEmail({ from: `<${p.email}> < evil.test>`, to: JULIAN, text: "A second bracket." }), "no-sender"],
      // Lines other mail readers take differently: escapes, comments, brackets in the name.
      [rawEmail({ from: `\\"<x@evil.test>" <${p.email}>`, to: JULIAN, text: "An escape." }), "no-sender"],
      [rawEmail({ from: `(x@evil.test) <${p.email}>`, to: JULIAN, text: "A comment." }), "no-sender"],
      [rawEmail({ from: `"<x@evil.test>" <${p.email}>`, to: JULIAN, text: "Brackets in the name." }), "no-sender"],
      // Another address as the name, quoted or as an encoded word: the line
      // names two senders, whichever one a reader shows.
      [rawEmail({ from: `"x@evil.test" <${p.email}>`, to: JULIAN, text: "An address as the name." }), "no-sender"],
      [rawEmail({ from: `=?utf-8?Q?x=40evil.test?= <${p.email}>`, to: JULIAN, text: "An encoded address." }), "no-sender"],
      [rawEmail({ from: `<${"a".repeat(300)}@example.com>`, to: JULIAN, text: "Too long to be an address." }), "no-sender"],
    ];
    // Signed for evil.test, the domain a careless reader would check.
    const evil = "mx.cloudflare.net; spf=pass smtp.mailfrom=bounce@evil.test; dkim=pass header.d=evil.test; dmarc=pass header.from=evil.test";
    for (const [raw, reason] of cases) {
      expect(await (await deliver(request, raw, { auth: evil })).json(), reason).toEqual({ ok: true, filed: false, reason });
    }
    expect(await directRows(p.id)).toEqual([]);
  });

  // The email that starts the project is on its thread as the client's own
  // (its founding row), though it's the inquiry, not the client writing:
  // Today and the next step read a new inquiry, never "wrote".
  test("a stranger's photography question starts a new inquiry with the email on its thread, assessed after the answer; again, it's one project", async ({
    request,
    fakes,
    adminRequest,
    adminPage,
  }) => {
    const sentBefore = (await fakes.calls("resend")).length + (await fakes.calls("twilio")).length;
    const email = stranger("lead");
    const triage = {
      summary: "A June wedding in Leesburg.",
      fit: "good",
      fitReason: "Weddings are the core service.",
      urgency: "medium",
      urgencyReason: "Seven months out.",
      keyDetails: ["June 6, 2027"],
    };
    await fakes.script({ replies: [JSON.stringify(triage)] });
    const text = "Hi Julian, are you available June 6, 2027 for our wedding in Leesburg? We'd love to see pricing.";
    const messageId = freshMessageId("lead");
    const raw = rawEmail({ from: `"Riley Stone" <${email}>`, to: JULIAN, subject: "Wedding photography", text, messageId });
    const res = await (await deliver(request, raw)).json();
    expect(res).toMatchObject({ filed: true, reason: "new-inquiry" });
    const [project] = await projectsFor(email);
    expect(project).toMatchObject({
      id: res.projectId,
      source: "email",
      service_type: null,
      client_name: "Riley Stone",
      inquiry_message: text,
      status: "new-inquiry",
    });
    // One row: the email itself, as a filed email to julian@ keeps it.
    const rows = await filedRows(project.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "direct",
      direction: "in",
      status: "received",
      status_detail: null,
      from_addr: `Riley Stone <${email}>`,
      to_addr: JULIAN,
      subject: "Wedding photography",
      body_text: text,
      message_id: messageId,
      idempotency_key: mailKey(project.id, mailHash(messageId)!),
      attachments: [],
    });
    // It isn't the client writing: nothing to answer but the inquiry.
    expect(await lastIn(project.id)).toBeNull();
    // On Today as a new inquiry, like one from the form.
    await adminPage.goto("/admin/projects");
    await expect(todayOf(adminPage, project.id)).toContainText("New inquiry today, not answered yet");
    await expect(todayOf(adminPage, project.id)).not.toContainText("wrote");
    await adminPage.goto(`/admin/projects/${project.id}`);
    await expect(adminPage.getByRole("region", { name: "Next step" })).toContainText("Reply to the inquiry");
    await expect
      .poll(async () => (await projectsFor(email))[0]?.ai_results?.triage?.result?.summary, { timeout: 15_000 })
      .toBe("A June wedding in Leesburg.");

    // Handed over again: nothing more, on the project or off it.
    expect((await (await deliver(request, raw)).json()).reason).toBe("duplicate");
    expect(await projectsFor(email)).toHaveLength(1);
    expect(await filedRows(project.id)).toHaveLength(1);
    // Nothing is sent in answer: no email, no text.
    expect((await fakes.calls("resend")).length + (await fakes.calls("twilio")).length).toBe(sentBefore);

    // The same inquiry handed over twice at once is still one project, with
    // one row and its assessment, whichever delivery writes the row.
    await fakes.script({ replies: [JSON.stringify(triage)] });
    const raceAsked = (await fakes.calls("ai")).length;
    const raceEmail = stranger("race");
    const race = rawEmail({ from: raceEmail, to: JULIAN, text: "Are you available for a family session in April?" });
    const reasons = await Promise.all([deliver(request, race), deliver(request, race)]).then((rs) =>
      Promise.all(rs.map(async (r) => (await r.json()).reason as string)),
    );
    expect(reasons.sort()).toEqual(["duplicate", "new-inquiry"]);
    const raced = await projectsFor(raceEmail);
    expect(raced).toHaveLength(1);
    expect((await filedRows(raced[0].id)).map((r) => [r.kind, r.body_text])).toEqual([
      ["direct", "Are you available for a family session in April?"],
    ]);
    await expect
      .poll(async () => (await projectsFor(raceEmail))[0]?.ai_results?.triage?.result?.summary, { timeout: 15_000 })
      .toBe("A June wedding in Leesburg.");
    // Assessed once: only the delivery that wrote the row asks the model. A
    // second question would have been asked beside the one just saved.
    const after = await assessAnother(adminRequest);
    expect((await fakes.calls("ai")).length).toBe(raceAsked + 1 + after);
  });

  test("an emailed inquiry's row keeps its cleaned HTML and its files; one over 4 MB keeps its text and says so; one whose body never came starts nothing", async ({
    request,
  }) => {
    const html = '<p>Are you free <b>June 6, 2027</b> for our wedding? We\'d love to see pricing.</p><script>steal()</script>';
    const withFiles = stranger("html");
    const res = await (
      await deliver(
        request,
        rawEmail({
          from: withFiles,
          to: JULIAN,
          subject: "Our wedding",
          html,
          attachments: [{ filename: "venue.pdf", contentType: "application/pdf", content: "%PDF-1.4 e2e" }],
        }),
      )
    ).json();
    expect(res).toMatchObject({ filed: true, reason: "new-inquiry" });
    const [row] = await filedRows(res.projectId);
    expect(row).toMatchObject({ kind: "direct", status: "received", subject: "Our wedding" });
    expect(row.body_text).toContain("June 6, 2027");
    expect(row.body_html).toContain("<strong>June 6, 2027</strong>");
    expect(row.body_html).not.toContain("script");
    expect(row.attachments.map((a) => a.filename)).toEqual(["venue.pdf"]);

    // Cut off at the Worker's limit: its text, the detail, no files.
    const big = stranger("big");
    const cut = await (
      await deliver(
        request,
        rawEmail({
          from: big,
          to: JULIAN,
          text: ASKING,
          attachments: [{ filename: "photos.zip", contentType: "application/zip", content: "zip" }],
        }),
        { truncated: true },
      )
    ).json();
    expect(cut).toMatchObject({ filed: true, reason: "new-inquiry" });
    const [kept] = await filedRows(cut.projectId);
    expect(kept).toMatchObject({ status: "received", body_text: ASKING, attachments: [] });
    expect(kept.status_detail).toContain("Over 4 MB, so only its text is kept here.");

    // Cut off before its body: nothing to read, so nothing starts.
    const headersOnly = stranger("no-body");
    const whole = rawEmail({ from: headersOnly, to: JULIAN, text: ASKING });
    const none = await deliver(request, whole.slice(0, whole.indexOf("\r\n\r\n") + 4), { truncated: true });
    expect(await none.json()).toEqual({ ok: true, filed: false, reason: "not-an-inquiry:no-text" });
    expect(await projectsFor(headersOnly)).toEqual([]);
  });

  // The Worker's second try after a write that failed: the project its email
  // made has no row yet, so the row is written and assessed, unless an
  // assessment is saved. Either way the answer is "duplicate".
  test("a project its email made with no row yet gets the row from the same email, assessed unless it was already", async ({
    request,
    fakes,
    adminRequest,
  }) => {
    // A project as create_email_inquiry makes one from an email, with no row.
    const madeFrom = async (email: string, messageId: string) => {
      const { data, error } = await testStore()!.rpc("create_email_inquiry", {
        p_email: email,
        p_name: "Sky Rivers",
        p_message: ASKING,
        p_source_mail_id: mailHash(messageId),
        p_cap: 1000,
      });
      expect(error).toBeNull();
      return String(data);
    };
    const summary = "A family session in May.";
    await fakes.script({
      replies: [JSON.stringify({ summary, fit: "good", fitReason: "Families.", urgency: "low", urgencyReason: "Spring.", keyDetails: [] })],
    });

    const email = stranger("heal");
    const messageId = freshMessageId("heal");
    const id = await madeFrom(email, messageId);
    const raw = rawEmail({ from: `Sky Rivers <${email}>`, to: JULIAN, subject: "Family photos", text: ASKING, messageId });
    expect(await (await deliver(request, raw)).json()).toEqual({ ok: true, filed: false, reason: "duplicate", projectId: id });
    const rows = await filedRows(id);
    expect(rows.map((r) => [r.kind, r.status, r.body_text, r.idempotency_key])).toEqual([
      ["direct", "received", ASKING, mailKey(id, mailHash(messageId)!)],
    ]);
    await expect
      .poll(async () => (await projectsFor(email))[0]?.ai_results?.triage?.result?.summary, { timeout: 15_000 })
      .toBe(summary);
    // A third time: the row is there, so nothing more.
    expect((await (await deliver(request, raw)).json()).reason).toBe("duplicate");
    expect(await filedRows(id)).toHaveLength(1);

    // Assessed already: its own assessment stays, and the model isn't asked.
    const assessed = stranger("heal-assessed");
    const assessedId = freshMessageId("heal-assessed");
    const other = await madeFrom(assessed, assessedId);
    const own = { result: { summary: "Assessed when it came in." }, at: new Date().toISOString() };
    await patchProject(other, { ai_results: { triage: own } });
    const asked = (await fakes.calls("ai")).length;
    const again = rawEmail({ from: assessed, to: JULIAN, subject: "Family photos", text: ASKING, messageId: assessedId });
    // The check that skips the assessment runs after the answer.
    await untilProjectRead(other, async () => {
      expect((await (await deliver(request, again)).json()).reason).toBe("duplicate");
    });
    expect(await filedRows(other)).toHaveLength(1);
    const after = await assessAnother(adminRequest);
    expect((await fakes.calls("ai")).length).toBe(asked + after);
    expect((await projectsFor(assessed))[0]?.ai_results?.triage?.result?.summary).toBe("Assessed when it came in.");
  });

  test("the email that made one project, handed over again while the sender has another open project first, is left alone", async ({
    request,
    adminRequest,
  }) => {
    const email = stranger("two-projects");
    const raw = rawEmail({ from: email, to: JULIAN, text: ASKING, messageId: freshMessageId("two-projects") });
    const first = await (await deliver(request, raw)).json();
    expect(first.reason).toBe("new-inquiry");
    // The first project closed as lost: the newer open one comes first.
    await patchProject(first.projectId, { status: "lost" });
    const b = await newProject(adminRequest, "Direct second project", { email });
    const again = await (await deliver(request, raw)).json();
    expect(again).toEqual({ ok: true, filed: false, reason: "duplicate", projectId: b.id });
    expect(await filedRows(b.id)).toEqual([]);
    expect(await filedRows(first.projectId)).toHaveLength(1);
  });

  test("an email that started a project from another project's thread, handed over again, isn't filed twice", async ({
    request,
    adminRequest,
  }) => {
    const p = await newProject(adminRequest, "Direct new from");
    const email = stranger("moved");
    const messageId = freshMessageId("moved");
    const row = await addMessage(p.id, {
      direction: "in",
      kind: "direct",
      fromAddr: email,
      toAddr: JULIAN,
      subject: "Our own wedding",
      messageId,
      idempotencyKey: mailKey(p.id, mailHash(messageId)!),
      singleSender: true,
      body: ASKING,
    });
    const started = await adminRequest.post("/api/admin/messages/move", {
      data: { projectId: p.id, messageId: row, to: "new" },
    });
    expect(started.status(), await started.text()).toBe(200);
    const { projectId } = (await started.json()) as { projectId: string };

    // The Worker hands the same email over: it lands on the new project,
    // which already holds it, under the key it was filed with.
    const raw = rawEmail({ from: email, to: JULIAN, subject: "Our own wedding", text: ASKING, messageId });
    expect(await (await deliver(request, raw)).json()).toEqual({ ok: true, filed: false, reason: "duplicate", projectId });
    expect((await filedRows(projectId)).map((r) => r.id)).toEqual([row]);
    expect(await filedRows(p.id)).toEqual([]);
  });

  // New project from a message is Julian's own start, so the day's cap never
  // holds it back. It's tested here rather than with the rest of New project
  // (message-move.spec.ts) because filling the cap turns away every new
  // inquiry in the store until the test clears it, and in this file the
  // tests that expect one run before or after it.
  test("with five email inquiries made today, New project still makes one", async ({ adminRequest }) => {
    for (let i = 0; i < 5; i++) {
      const lead = await newProject(adminRequest, `Direct cap ${i}`, { email: stranger(`cap-${i}`) });
      await patchProject(lead.id, { source: "email" });
    }
    expect(await emailInquiriesToday()).toBeGreaterThanOrEqual(5);
    const email = stranger("over-the-cap");
    const p = await newProject(adminRequest, "Direct over the cap");
    const row = await addMessage(p.id, {
      direction: "in",
      kind: "direct",
      fromAddr: email,
      toAddr: JULIAN,
      messageId: freshMessageId("cap"),
      body: "CAP Do you shoot elopements?",
    });

    const res = await adminRequest.post("/api/admin/messages/move", { data: { projectId: p.id, messageId: row, to: "new" } });
    expect(res.status(), await res.text()).toBe(200);
    const [project] = await projectsFor(email);
    expect(project).toMatchObject({ id: (await res.json()).projectId, source: "email", status: "new-inquiry" });
  });

  test("the inquirer's next email, fresh or answering Julian's from Gmail, is them writing", async ({ request, adminPage }) => {
    const email = stranger("second");
    const first = await (
      await deliver(request, rawEmail({ from: `Riley Stone <${email}>`, to: JULIAN, subject: "Wedding photography", text: ASKING }))
    ).json();
    expect(first.reason).toBe("new-inquiry");
    expect(await lastIn(first.projectId)).toBeNull();

    const fresh = await (
      await deliver(request, rawEmail({ from: `Riley Stone <${email}>`, to: JULIAN, subject: "One more thing", text: "We also have a dog." }))
    ).json();
    expect(fresh).toMatchObject({ filed: true, reason: "filed", projectId: first.projectId });
    const [, second] = await filedRows(first.projectId);
    expect(Date.parse(String(await lastIn(first.projectId)))).toBe(Date.parse(second.sent_at));
    await adminPage.goto("/admin/projects");
    await expect(todayOf(adminPage, first.projectId)).toContainText("Riley wrote today, not answered yet");

    // Julian answers from Gmail as julian@; their answer to it is them writing.
    const gmailId = freshMessageId("gmail");
    await addMessage(first.projectId, {
      direction: "out",
      kind: "gmail",
      status: "delivered",
      fromAddr: `Julian Perez <${JULIAN}>`,
      toAddr: email,
      subject: "Re: Wedding photography",
      ownerMessageId: gmailId,
      body: "June 6 is open.",
      sentAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const answer = await (
      await deliver(
        request,
        rawEmail({
          from: `Riley Stone <${email}>`,
          to: JULIAN,
          subject: "Re: Wedding photography",
          text: "Wonderful, what are the next steps?",
          inReplyTo: gmailId,
        }),
      )
    ).json();
    expect(answer).toMatchObject({ filed: true, reason: "filed", projectId: first.projectId });
    const newest = (await filedRows(first.projectId)).filter((r) => r.kind === "direct").at(-1)!;
    expect(newest.body_text).toBe("Wonderful, what are the next steps?");
    expect(Date.parse(String(await lastIn(first.projectId)))).toBe(Date.parse(newest.sent_at));
    await adminPage.goto("/admin/projects");
    await expect(todayOf(adminPage, first.projectId)).toContainText("Riley wrote today, not answered yet");
  });

  // What the board's Today list reads (the client_last_contact view): an
  // emailed inquiry's own email is left out of last_in_at, by the project's
  // own key for the email it came from, and nothing else is.
  test("the view leaves out only the founding row: a later email counts, as does a row with no key or a project with no source email", async ({
    adminRequest,
  }) => {
    const x = await seedEmailInquiry(adminRequest, "Direct view founding", { sentAt: new Date(Date.now() - 120_000).toISOString() });
    expect(await lastIn(x.id)).toBeNull();
    const later = new Date(Date.now() - 60_000).toISOString();
    await addMessage(x.id, { direction: "in", kind: "direct", toAddr: JULIAN, body: "A later email.", sentAt: later });
    expect(Date.parse(String(await lastIn(x.id)))).toBe(Date.parse(later));

    // A received email from the client with no key counts.
    const y = await seedEmailInquiry(adminRequest, "Direct view no key", { sentAt: later });
    await patchMessage(y.rowId, { idempotency_key: null });
    expect(Date.parse(String(await lastIn(y.id)))).toBe(Date.parse(later));

    // With no source email, a row under that same key counts.
    const z = await seedEmailInquiry(adminRequest, "Direct view no source", { sentAt: later });
    await patchProject(z.id, { source_mail_id: null });
    expect(Date.parse(String(await lastIn(z.id)))).toBe(Date.parse(later));
  });

  test("a stranger's HTML built to be slow to read is read quickly", async ({ request }) => {
    // Unclosed openers, a run of "<", and many closed blocks of one kind, all
    // inside what's read.
    for (const html of [
      `</body>${"<style ".repeat(25_000)}`,
      `</body>${"<".repeat(150_000)}`,
      `</body>${"<script></script>".repeat(11_000)}`,
    ]) {
      const started = Date.now();
      const res = await deliver(request, rawEmail({ from: stranger("slow"), to: JULIAN, html }));
      expect(res.status()).toBe(200);
      expect((await res.json()).filed).toBe(false);
      expect(Date.now() - started).toBeLessThan(5_000);
    }
  });

  test("a pitch, or an unverified stranger, starts nothing", async ({ request }) => {
    const pitch = stranger("pitch");
    const res = await deliver(
      request,
      rawEmail({ from: pitch, to: JULIAN, text: "We offer SEO services to photographers like you. Book a quick call?" }),
    );
    expect(await res.json()).toEqual({ ok: true, filed: false, reason: "not-an-inquiry:pitch" });
    const unverified = stranger("unverified");
    const failed = cloudflareAuth("example.com", { dmarc: "fail", dkim: "fail", spf: "fail" });
    const res2 = await deliver(
      request,
      rawEmail({ from: unverified, to: JULIAN, text: "Are you available for a family photo session in May?" }),
      { auth: failed },
    );
    expect(await res2.json()).toEqual({ ok: true, filed: false, reason: "not-an-inquiry:unverified" });
    expect(await projectsFor(pitch)).toEqual([]);
    expect(await projectsFor(unverified)).toEqual([]);
  });

  // A "~" passes every From-line check but isn't in an address plainAddress
  // accepts, so no lookup by address would ever find the sender again: a
  // project made for it would take none of their later mail.
  test("a verified stranger whose address isn't a plain one starts nothing", async ({ request }) => {
    const odd = `e2e-direct~odd-${Date.now()}-${++seq}@evil.test`;
    made.push(odd);
    const res = await deliver(request, rawEmail({ from: odd, to: JULIAN, text: ASKING }), {
      auth: cloudflareAuth("evil.test"),
    });
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ ok: true, filed: false, reason: "no-sender" });
    expect(await projectsFor(odd)).toEqual([]);
  });

  test("a lead who emails first and then sends the questionnaire keeps one project", async ({ request }) => {
    const email = stranger("questionnaire");
    const first = await (
      await deliver(request, rawEmail({ from: email, to: JULIAN, text: "Could we book a portrait session for my headshots?" }))
    ).json();
    expect(first.reason).toBe("new-inquiry");
    const res = await request.post("/api/questionnaire", {
      headers: { "x-forwarded-for": `10.252.${Math.floor(Math.random() * 250)}.${++seq % 250}` },
      data: {
        service: "portraiture",
        hp_company: "",
        answers: {
          fullName: "E2E Direct questionnaire",
          email,
          phone: "(703) 555-0100",
          bookingStatus: "I'm strongly considering and want an accurate quote",
          package: "Still deciding",
          eventDate: "2027-04-10",
          vibe: "Soft / outdoor / golden hour",
          wardrobeHelp: "No",
          locationPreference: "Outdoor only",
        },
      },
    });
    expect(res.status()).toBe(200);
    const projects = await projectsFor(email);
    expect(projects.map((p) => [p.id, p.service_type])).toEqual([[first.projectId, "portraiture"]]);
  });

  // The form came without the project's link, so its message waits on the
  // project's thread, held for the owner.
  test("a lead who emails first and then fills in the inquiry form keeps one project", async ({ request }) => {
    const email = stranger("form");
    const first = await (
      await deliver(request, rawEmail({ from: email, to: JULIAN, text: "Are you available for a newborn session in March?" }))
    ).json();
    expect(first.reason).toBe("new-inquiry");
    const form = await request.post("/api/inquire", {
      data: { name: "E2E Direct form", email, service: "newborn", message: "Following up on my email: March 10 works best." },
      headers: { "x-forwarded-for": `10.254.${Math.floor(Math.random() * 250)}.${++seq % 250}` },
    });
    expect(form.status()).toBe(200);
    const projects = await projectsFor(email);
    expect(projects.map((p) => [p.id, p.service_type])).toEqual([[first.projectId, "newborn"]]);
    const { data } = await testStore()!
      .from("client_messages")
      .select("kind, body_text, status")
      .eq("project_id", first.projectId)
      .eq("kind", "inquiry");
    expect(data).toEqual([
      { kind: "inquiry", body_text: "Following up on my email: March 10 works best.", status: "unverified" },
    ]);
  });

  // The people beside the client. The partner writes as the client does: their
  // mail files on the couple's project, theirs to see, and counts as the
  // couple writing, though an open project of their own comes first. Someone
  // on a project's Cc list is filed on that project (its one open project, or
  // with none open its one lost one), for Julian alone unless the couple was
  // on the mail, and is never a new inquiry, even about a session of their
  // own. On several open lists, or only on lost or closed ones, it isn't
  // filed and stays in Julian's Gmail.
  test.describe("people on a project", () => {
    const rowOf = (page: Page, text: string) =>
      page.getByRole("list", { name: "Messages" }).getByRole("listitem").filter({ hasText: text });
    const later = (ms: number) => new Date(Date.now() + ms).toISOString();

    test("the partner's verified email files on the couple's project as theirs, and counts as the couple writing", async ({
      request,
      adminRequest,
      adminPage,
      portalPage,
    }) => {
      const partner = person("partner");
      const p = await newProject(adminRequest, "Direct partner", { partner: { email: partner, name: "Sam Lane" } });
      const text = "Could we add a second shooter for the ceremony?";
      const res = await deliver(request, rawEmail({ from: `Sam Lane <${partner}>`, to: JULIAN, subject: "Ceremony", text }));
      expect(res.status()).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true, filed: true, reason: "filed", projectId: p.id });
      const [row] = await directRows(p.id);
      expect(row).toMatchObject({
        status: "received",
        from_addr: `Sam Lane <${partner}>`,
        to_addr: JULIAN,
        single_sender: true,
        body_text: text,
      });
      expect(await lastIn(p.id)).toBeTruthy();

      // Named as the partner on Julian's thread, and shown to the client.
      await adminPage.goto(`/admin/projects/${p.id}?tab=messages`);
      await expect(rowOf(adminPage, text)).toContainText("Sam (partner)");
      await expect(rowOf(adminPage, text)).not.toContainText("Not shown to the client");
      const portal = await portalPage(p.email);
      await portal.goto(`/portal/projects/${p.id}`);
      await expect(rowOf(portal, text)).toBeVisible();
      await expect(rowOf(portal, text)).toContainText("Sam");
    });

    test("the partner's email goes to an open project of their own first, and to the couple's over a lost one of their own", async ({
      request,
      adminRequest,
    }) => {
      const partner = person("partner own");
      const couple = await newProject(adminRequest, "Direct partner couple", { partner: { email: partner, name: "Sam Lane" } });
      const own = await newProject(adminRequest, "Direct partner own", { email: partner, serviceType: "portraiture" });
      // The couple's project is the newer one, so only the ranking puts their own first.
      await patchProject(couple.id, { updated_at: later(60_000) });
      const first = await (await deliver(request, rawEmail({ from: partner, to: JULIAN, text: "About my headshots." }))).json();
      expect(first).toMatchObject({ filed: true, reason: "filed", projectId: own.id });
      expect(await directRows(couple.id)).toEqual([]);

      // Their own lost lead comes after the couple's open project.
      await patchProject(own.id, { status: "lost", updated_at: later(120_000) });
      const second = await (await deliver(request, rawEmail({ from: partner, to: JULIAN, text: "About the wedding day." }))).json();
      expect(second).toMatchObject({ filed: true, reason: "filed", projectId: couple.id });
      expect((await directRows(own.id)).map((r) => r.body_text)).toEqual(["About my headshots."]);
    });

    test("the partner of a surprise, writing to julian@, is filed for him alone, and nothing goes out", async ({
      request,
      adminRequest,
      portalPage,
      fakes,
    }) => {
      const partner = person("partner surprise");
      const p = await newProject(adminRequest, "Direct surprise", {
        serviceType: "engagements-couples",
        partner: { email: partner, name: "Sam Lane" },
      });
      await patchProject(p.id, {
        package: "Surprise Proposal",
        event_date: shiftDay(studioToday(), { days: 60 }),
      });
      const before = (await fakes.calls("resend")).length;
      const text = "What are we doing on Saturday?";
      const res = await deliver(request, rawEmail({ from: partner, to: JULIAN, subject: "Saturday", text }));
      expect(await res.json()).toMatchObject({ ok: true, filed: true, reason: "filed", projectId: p.id });
      const [row] = await directRows(p.id);
      expect(row).toMatchObject({ status: "unverified", status_detail: LEFT_OUT_DETAIL, body_text: text });
      expect((await fakes.calls("resend")).length).toBe(before);

      // The client, signed in, sees nothing of it.
      const portal = await portalPage(p.email);
      await portal.goto(`/portal/projects/${p.id}`);
      await expect(portal.getByRole("region", { name: "Your next step" })).toBeVisible();
      expect(await portal.content()).not.toContain(text);
    });

    // The portal invite's answer can quote its sign-in link with nothing
    // written above it, so the whole email is kept: the link's token never is.
    test("the partner's email quoting the portal invite with nothing above it is filed with the sign-in token removed", async ({
      request,
      adminRequest,
    }) => {
      const partner = person("partner invite");
      const p = await newProject(adminRequest, "Direct partner invite", { partner: { email: partner, name: "Sam Lane" } });
      const token = `e2e${Date.now()}.c2lnbmVkLWxpbms-${++seq}`;
      const text = [
        "On Mon, Dec 7, 2026 at 3:04 PM Julian Perez Photography <noreply@julianperezphotography.com> wrote:",
        "> Hi,",
        "> I've added you to my client portal for your wedding, along with E2E.",
        "> Once you sign in, you'll see the plans, our messages, invoices and the questionnaire. The button below signs you straight in.",
        `> Open the project → http://localhost:3000/portal/verify?token=${token}`,
        "> This sign-in link expires in 20 minutes. For a fresh one, sign in at http://localhost:3000/portal with this address.",
      ].join("\n");
      const res = await (
        await deliver(request, rawEmail({ from: partner, to: JULIAN, subject: "Re: Your client portal for your wedding", text }))
      ).json();
      expect(res).toMatchObject({ filed: true, reason: "filed", projectId: p.id });
      const [row] = await directRows(p.id);
      expect(row.status).toBe("received");
      expect(row.body_text).toContain("http://localhost:3000/portal/verify?token=removed");
      expect(row.body_text).toContain("sign in at http://localhost:3000/portal with this address.");
      expect(row.body_text).not.toContain(token);
    });

    test("someone on one open project's Cc list writing fresh is filed there for Julian alone, never as a new inquiry", async ({
      request,
      adminRequest,
      adminPage,
      portalPage,
    }) => {
      const planner = person("planner");
      const p = await newProject(adminRequest, "Direct cc one", { cc: [planner] });
      // About a session of their own, which still isn't a new lead.
      const res = await (await deliver(request, rawEmail({ from: `Priya Shah <${planner}>`, to: JULIAN, text: ASKING }))).json();
      expect(res).toMatchObject({ filed: true, reason: "filed", projectId: p.id });
      expect(await projectsFor(planner)).toEqual([]);
      const [row] = await directRows(p.id);
      expect(row).toMatchObject({ status: "received", body_text: ASKING, to_addr: JULIAN, cc_addr: null });
      // It never counts as the couple writing, so Today has nothing new from it.
      expect(await lastIn(p.id)).toBeNull();

      await adminPage.goto(`/admin/projects/${p.id}?tab=messages`);
      await expect(rowOf(adminPage, ASKING)).toContainText(`${planner} (Cc)`);
      await expect(rowOf(adminPage, ASKING)).toContainText("Not shown to the client");
      const portal = await portalPage(p.email);
      await portal.goto(`/portal/projects/${p.id}`);
      await expect(portal.getByText(ASKING)).toHaveCount(0);
    });

    test("someone on two open projects' Cc lists isn't filed, and isn't a new inquiry", async ({ request, adminRequest }) => {
      const planner = person("planner two");
      const a = await newProject(adminRequest, "Direct cc two a", { cc: [planner] });
      const b = await newProject(adminRequest, "Direct cc two b", { cc: [planner] });
      const res = await deliver(request, rawEmail({ from: planner, to: JULIAN, text: ASKING }));
      expect(res.status()).toBe(200);
      expect(await res.json()).toEqual({ ok: true, filed: false, reason: "cc-list" });
      expect(await projectsFor(planner)).toEqual([]);
      expect(await directRows(a.id)).toEqual([]);
      expect(await directRows(b.id)).toEqual([]);
    });

    test("a past client on an open project's Cc list is filed there, not on their own complete project", async ({
      request,
      adminRequest,
      adminPage,
    }) => {
      const past = person("past client");
      const own = await newProject(adminRequest, "Direct past own", { email: past });
      await patchProject(own.id, { status: "complete", updated_at: later(60_000) });
      const couple = await newProject(adminRequest, "Direct past couple", { cc: [past] });
      const text = "So glad you're photographing my sister's day. A quick note on the timeline.";
      const res = await (await deliver(request, rawEmail({ from: past, to: JULIAN, text }))).json();
      expect(res).toMatchObject({ filed: true, reason: "filed", projectId: couple.id });
      expect(await directRows(own.id)).toEqual([]);
      expect(await lastIn(own.id)).toBeNull();
      expect(await lastIn(couple.id)).toBeNull();
      await adminPage.goto(`/admin/projects/${couple.id}?tab=messages`);
      await expect(rowOf(adminPage, text)).toContainText("Not shown to the client");
    });

    test("someone only on a complete project's Cc list isn't filed, and isn't a new inquiry", async ({
      request,
      adminRequest,
    }) => {
      const planner = person("planner closed");
      const p = await newProject(adminRequest, "Direct cc closed", { cc: [planner] });
      await patchProject(p.id, { status: "complete" });
      const res = await deliver(request, rawEmail({ from: planner, to: JULIAN, text: ASKING }));
      expect(await res.json()).toEqual({ ok: true, filed: false, reason: "cc-list" });
      expect(await projectsFor(planner)).toEqual([]);
      expect(await directRows(p.id)).toEqual([]);
    });

    test("Cc lists on an open and a lost project file on the open one; on one lost one alone, there; on two lost ones, nowhere", async ({
      request,
      adminRequest,
    }) => {
      // An active project's list and a lost one's: the active one, though the lost one is newer.
      const a = person("planner active");
      const active = await newProject(adminRequest, "Direct cc active", { cc: [a] });
      const lostToo = await newProject(adminRequest, "Direct cc lost too", { cc: [a] });
      await patchProject(lostToo.id, { status: "lost", updated_at: later(60_000) });
      expect(await (await deliver(request, rawEmail({ from: a, to: JULIAN, text: ASKING }))).json()).toMatchObject({
        filed: true,
        reason: "filed",
        projectId: active.id,
      });
      expect(await directRows(lostToo.id)).toEqual([]);

      // One lost project's list and no open one: that project.
      const b = person("planner lost");
      const lost = await newProject(adminRequest, "Direct cc lost", { cc: [b] });
      await patchProject(lost.id, { status: "lost" });
      expect(await (await deliver(request, rawEmail({ from: b, to: JULIAN, text: ASKING }))).json()).toMatchObject({
        filed: true,
        reason: "filed",
        projectId: lost.id,
      });

      // Two lost projects' lists: neither, and still no new inquiry.
      const c = person("planner two lost");
      const one = await newProject(adminRequest, "Direct cc lost one", { cc: [c] });
      const two = await newProject(adminRequest, "Direct cc lost two", { cc: [c] });
      await patchProject(one.id, { status: "lost" });
      await patchProject(two.id, { status: "lost" });
      expect(await (await deliver(request, rawEmail({ from: c, to: JULIAN, text: ASKING }))).json()).toEqual({
        ok: true,
        filed: false,
        reason: "cc-list",
      });
      expect(await directRows(one.id)).toEqual([]);
      expect(await directRows(two.id)).toEqual([]);
      for (const address of [a, b, c]) expect(await projectsFor(address), address).toEqual([]);
    });

    test("a past client with no open project, writing with a current client copied, is filed on the current client's project for Julian alone", async ({
      request,
      adminRequest,
      adminPage,
    }) => {
      const past = person("past copy");
      const own = await newProject(adminRequest, "Direct past copy own", { email: past });
      await patchProject(own.id, { status: "complete", updated_at: later(60_000) });
      const current = await newProject(adminRequest, "Direct past copy current");
      const text = "Introducing you to my friends, who loved our photos.";
      const res = await (await deliver(request, rawEmail({ from: past, to: JULIAN, cc: [current.email], text }))).json();
      expect(res).toMatchObject({ filed: true, reason: "filed", projectId: current.id });
      expect(await directRows(own.id)).toEqual([]);
      const [row] = await directRows(current.id);
      expect(row).toMatchObject({ status: "received", body_text: text, to_addr: JULIAN, cc_addr: current.email });
      expect(await lastIn(current.id)).toBeNull();
      await adminPage.goto(`/admin/projects/${current.id}?tab=messages`);
      await expect(rowOf(adminPage, text)).toContainText("Not shown to the client");
    });

    test("a client copied in comes before the sender's own place on a Cc list", async ({ request, adminRequest }) => {
      const planner = person("planner copying");
      const listed = await newProject(adminRequest, "Direct cc listed", { cc: [planner] });
      const copied = await newProject(adminRequest, "Direct cc copied");
      const res = await (
        await deliver(request, rawEmail({ from: planner, to: JULIAN, cc: [copied.email], text: "Copying you on the venue's floor plan." }))
      ).json();
      expect(res).toMatchObject({ filed: true, reason: "filed", projectId: copied.id });
      expect(await directRows(listed.id)).toEqual([]);
    });

    test("a past client copying themselves is never filed on their own complete project", async ({
      request,
      adminRequest,
      adminPage,
    }) => {
      const past = person("past self copy");
      const own = await newProject(adminRequest, "Direct past self own", { email: past });
      await patchProject(own.id, { status: "complete", updated_at: later(60_000) });
      const listed = await newProject(adminRequest, "Direct past self listed", { cc: [past] });
      const current = await newProject(adminRequest, "Direct past self current");

      // A current client copied in after the sender's own address: the
      // client's project, for Julian alone.
      const copying = "Introducing my friends, and copying myself for my records.";
      const first = await (
        await deliver(request, rawEmail({ from: past, to: JULIAN, cc: [past, current.email], text: copying }))
      ).json();
      expect(first).toMatchObject({ filed: true, reason: "filed", projectId: current.id });
      const [row] = await directRows(current.id);
      expect(row).toMatchObject({
        status: "received",
        body_text: copying,
        to_addr: JULIAN,
        cc_addr: `${past}, ${current.email}`,
      });
      expect(await lastIn(current.id)).toBeNull();

      // Only their own address copied in: the project whose Cc list holds them.
      const alone = "A note on my sister's timeline, copied to myself.";
      const second = await (await deliver(request, rawEmail({ from: past, to: JULIAN, cc: [past], text: alone }))).json();
      expect(second).toMatchObject({ filed: true, reason: "filed", projectId: listed.id });
      expect((await directRows(listed.id)).map((r) => r.body_text)).toEqual([alone]);
      expect(await lastIn(listed.id)).toBeNull();

      expect(await directRows(own.id)).toEqual([]);
      expect(await lastIn(own.id)).toBeNull();
      await adminPage.goto(`/admin/projects/${current.id}?tab=messages`);
      await expect(rowOf(adminPage, copying)).toContainText("Not shown to the client");
      await adminPage.goto(`/admin/projects/${listed.id}?tab=messages`);
      await expect(rowOf(adminPage, alone)).toContainText("Not shown to the client");
    });

    test("someone on a Cc list copying a client with two open projects is filed on the one whose list holds them, where the client sees it", async ({
      request,
      adminRequest,
      adminPage,
      portalPage,
    }) => {
      const planner = person("planner two of theirs");
      const listed = await newProject(adminRequest, "Direct cc older", { cc: [planner] });
      const newer = await newProject(adminRequest, "Direct cc newer", { email: listed.email, serviceType: "portraiture" });
      // The client's other project is the more recently updated one, so only
      // the Cc list puts this one first.
      await patchProject(newer.id, { updated_at: later(60_000) });
      const text = "Sharing the ceremony run sheet with you both.";
      const res = await (
        await deliver(request, rawEmail({ from: `Priya Shah <${planner}>`, to: JULIAN, cc: [listed.email], text }))
      ).json();
      expect(res).toMatchObject({ filed: true, reason: "filed", projectId: listed.id });
      expect(await directRows(newer.id)).toEqual([]);
      const [row] = await directRows(listed.id);
      expect(row).toMatchObject({ status: "received", body_text: text, to_addr: JULIAN, cc_addr: listed.email });
      // It never counts as the couple writing.
      expect(await lastIn(listed.id)).toBeNull();

      await adminPage.goto(`/admin/projects/${listed.id}?tab=messages`);
      await expect(rowOf(adminPage, text)).toContainText(`${planner} (Cc)`);
      await expect(rowOf(adminPage, text)).not.toContainText("Not shown to the client");
      const portal = await portalPage(listed.email);
      await portal.goto(`/portal/projects/${listed.id}`);
      await expect(rowOf(portal, text)).toBeVisible();
      await expect(rowOf(portal, text)).toContainText(planner);
    });

    test("someone on the Cc list writing with the client copied is shown to the client; a vendor not on it isn't, with the client or the partner copied", async ({
      request,
      adminRequest,
      adminPage,
      portalPage,
    }) => {
      const partner = person("shown partner");
      const planner = person("shown planner");
      const p = await newProject(adminRequest, "Direct cc shown", {
        partner: { email: partner, name: "Sam Lane" },
        cc: [planner],
      });
      const shared = "Sharing the updated timeline with you both.";
      const florist = "The florist here, copying the couple on the delivery time.";
      const caterer = "The caterer here, copying the partner on the tasting.";
      for (const [from, cc, text] of [
        [`Priya Shah <${planner}>`, p.email, shared],
        [`Florist <${stranger("florist")}>`, p.email, florist],
        // The partner copied in finds the couple's project as the client does.
        [`Caterer <${stranger("caterer")}>`, partner, caterer],
      ]) {
        const res = await (await deliver(request, rawEmail({ from, to: JULIAN, cc: [cc], text }))).json();
        expect(res, text).toMatchObject({ filed: true, reason: "filed", projectId: p.id });
      }
      // Who else each went to is kept on the row.
      expect((await directRows(p.id)).map((r) => [r.body_text, r.status, r.to_addr, r.cc_addr])).toEqual([
        [shared, "received", JULIAN, p.email],
        [florist, "received", JULIAN, p.email],
        [caterer, "received", JULIAN, partner],
      ]);
      // None of it is the couple writing.
      expect(await lastIn(p.id)).toBeNull();

      await adminPage.goto(`/admin/projects/${p.id}?tab=messages`);
      await expect(rowOf(adminPage, shared)).toContainText(`${planner} (Cc)`);
      await expect(rowOf(adminPage, shared)).not.toContainText("Not shown to the client");
      for (const text of [florist, caterer]) {
        await expect(rowOf(adminPage, text)).toContainText("Not shown to the client");
      }
      const portal = await portalPage(p.email);
      await portal.goto(`/portal/projects/${p.id}`);
      await expect(rowOf(portal, shared)).toBeVisible();
      await expect(rowOf(portal, shared)).toContainText(planner);
      await expect(portal.getByText(florist)).toHaveCount(0);
      await expect(portal.getByText(caterer)).toHaveCount(0);
    });

    // A booking of one client: `delivered` and `planning` with the planner on
    // their Cc lists, and `current`, earliest in session order and still in
    // planning, so the booking's current session, with the planner on no list
    // of it. The delivered one is updated last.
    const listedBooking = async (request: APIRequestContext, tag: string, planner: string) => {
      const delivered = await newProject(request, `${tag} delivered`, { eventDate: "2027-02-06", cc: [planner] });
      const { email } = delivered;
      const planning = await newProject(request, `${tag} planning`, { email, eventDate: "2027-06-05", cc: [planner] });
      const current = await newProject(request, `${tag} current`, { email, eventDate: "2027-01-09" });
      await newBooking(request, [delivered, planning, current], `E2E ${tag}`);
      await patchProject(planning.id, { status: "planning" });
      await patchProject(current.id, { status: "planning" });
      await patchProject(delivered.id, { status: "delivered", updated_at: later(60_000) });
      return { delivered, planning, current };
    };

    // Edge row: the client's mail to julian@ with no ids.
    test("a booking client's email with no ids files on the current session, not the one updated last", async ({
      request,
      adminRequest,
    }) => {
      const current = await newProject(adminRequest, "Direct booking current", { eventDate: "2027-03-06" });
      const after = await newProject(adminRequest, "Direct booking later", { email: current.email, eventDate: "2027-09-04" });
      await newBooking(adminRequest, [current, after], "E2E Direct booking");
      await patchProject(after.id, { updated_at: later(60_000) });
      const res = await (
        await deliver(request, rawEmail({ from: current.email, to: JULIAN, text: "Can we move the start to two o'clock?" }))
      ).json();
      expect(res).toMatchObject({ filed: true, reason: "filed", projectId: current.id });
      expect(await directRows(after.id)).toEqual([]);
    });

    // Edge rows: a planner on A's and B's Cc lists, mail to julian@; the same
    // planner when the booking's current session C isn't on their lists.
    test("a planner on two sessions' Cc lists files on the current one of those two, not dropped and never on an unlisted session", async ({
      request,
      adminRequest,
    }) => {
      const planner = person("booking planner");
      const { delivered, planning, current } = await listedBooking(adminRequest, "Direct cc booking", planner);
      const res = await (await deliver(request, rawEmail({ from: planner, to: JULIAN, text: "The floor plan is ready." }))).json();
      expect(res).toMatchObject({ filed: true, reason: "filed", projectId: planning.id });
      expect(await directRows(current.id)).toEqual([]);
      expect(await directRows(delivered.id)).toEqual([]);
    });

    // Edge row: a planner writing to julian@ with the client copied in.
    test("a planner copying the booking's client files on the current one of the sessions whose Cc list holds them", async ({
      request,
      adminRequest,
    }) => {
      const planner = person("booking planner copying");
      const { delivered, planning, current } = await listedBooking(adminRequest, "Direct cc copy booking", planner);
      const res = await (
        await deliver(request, rawEmail({ from: planner, to: JULIAN, cc: [planning.email], text: "Copying you on the run sheet." }))
      ).json();
      expect(res).toMatchObject({ filed: true, reason: "filed", projectId: planning.id });
      expect(await directRows(current.id)).toEqual([]);
      expect(await directRows(delivered.id)).toEqual([]);
    });

    // A quoted local part can carry a filter's or an array's syntax, which a
    // lookup by address must never read as its own. A From line with a
    // parenthesis isn't a plain From line, so that sender is refused
    // (no-sender) before any lookup. The other crafted senders pass every
    // From-line check, so each lookup receives them and skips an address that
    // isn't a plain one; with nothing found, the sender is refused (no-sender)
    // before the second-photographer check and the inquiry. Crafted addresses
    // copied in are skipped the same way, so the plain sender beside them goes
    // on to the inquiry check. Nothing is filed on anyone's project and
    // nothing fails.
    test("a sender or a copied address built to break a lookup files nowhere, and never fails", async ({
      request,
      adminRequest,
    }) => {
      const p = await newProject(adminRequest, "Direct crafted", {
        partner: { email: person("crafted partner") },
        cc: [person("crafted planner")],
      });
      const startedAt = new Date(Date.now() - 60_000).toISOString();
      const filter = `"x),id.not.is.null,email.eq.(y"@evil.test`;
      // The same filter with no parentheses, which a plain From line allows.
      const plainFilter = `"x,id.not.is.null,email.eq.y"@evil.test`;
      const array = `"a,b}"@evil.test`;
      // Signed for evil.test, so a sender there reads as verified: only the
      // address checks keep it from being filed or starting an inquiry.
      const evil =
        "mx.cloudflare.net; spf=pass smtp.mailfrom=bounce@evil.test; dkim=pass header.d=evil.test; dmarc=pass header.from=evil.test";
      const stamp = `${Date.now()}-${++seq}`;
      const cases: { from: string; cc?: string[]; text: string; reason?: string }[] = [
        { from: filter, text: `A filter in the sender ${stamp}.`, reason: "no-sender" },
        { from: plainFilter, text: `A filter in a plain From line ${stamp}.`, reason: "no-sender" },
        { from: array, text: `An array in the sender ${stamp}.`, reason: "no-sender" },
        { from: `Someone <${array}>`, text: `An array in a named sender ${stamp}.`, reason: "no-sender" },
        // A plain sender at example.com, which the evil.test signature doesn't
        // vouch for.
        {
          from: stranger("crafted-copy"),
          cc: [filter, array],
          text: `Forwarding this along ${stamp}.`,
          reason: "not-an-inquiry:unverified",
        },
      ];
      for (const c of cases) {
        const res = await deliver(request, rawEmail({ from: c.from, to: JULIAN, cc: c.cc, text: c.text }), { auth: evil });
        expect(res.status(), c.text).toBe(200);
        expect(await res.json(), c.text).toMatchObject({ ok: true, filed: false, ...(c.reason ? { reason: c.reason } : {}) });
        // Not on this project, nor on anyone else's.
        const { data, error } = await testStore()!
          .from("client_messages")
          .select("id, project_id")
          .eq("kind", "direct")
          .gte("sent_at", startedAt)
          .eq("body_text", c.text);
        expect(error, c.text).toBeNull();
        expect(data, c.text).toEqual([]);
      }
      expect(await directRows(p.id)).toEqual([]);
    });
  });
});
