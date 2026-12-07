import { test, expect, hasTestStore, type FakeCall } from "./support/fixtures";
import { newProject, readMessages, readProject } from "./support/test-store";
import { ALERTS, JULIAN, sendsUnder } from "./support/inbound";

// Every email the site sends goes through sendEmail(); these follow real sends
// into the fake Resend and check what actually left: recipients, reply-to, a
// one-line subject, a plain-text part, retries on transient failures, and an
// honest answer when a send fails. The fake records the API payload, which
// uses Resend's snake_case keys (reply_to). The client's confirmation joins
// the project's conversation, under its subject once it has one; the owner's
// alert keeps its own subject, with Reply-To the client.

const OWNER = "owner@example.com"; // INQUIRY_TO in playwright.config.ts

const sentTo = (calls: FakeCall[], to: string) =>
  calls.filter((c) => c.path === "/emails" && [c.body?.to].flat().includes(to));

const inquiry = (over: Record<string, string> = {}) => ({
  name: "Avery Example",
  email: "avery@example.com",
  service: "weddings",
  message: "We're getting married next fall.",
  ...over,
});

test("inquiry: emails the owner and the client, each with a text part", async ({
  request,
  fakes,
}) => {
  const res = await request.post("/api/inquire", {
    data: inquiry({ eventDate: "2027-08-15" }),
  });
  expect(res.status()).toBe(200);

  const calls = await fakes.calls("resend");
  const [owner] = sentTo(calls, OWNER);
  expect(owner.body?.reply_to).toBe("avery@example.com");
  expect(owner.body?.subject).toContain("Avery Example");
  expect(owner.body?.subject).toContain("Aug 15, 2027");
  expect(owner.body?.subject).not.toMatch(/[\r\n]/);
  expect(String(owner.body?.text)).toContain("We're getting married next fall.");

  const [client] = sentTo(calls, "avery@example.com");
  expect(client.body?.text).toBeTruthy();
  expect(client.body?.reply_to).toBeTruthy();

  // The client hears from Julian on the project's thread (the test store
  // makes one; with none there's no thread, and the confirmation comes from
  // the site). The owner's alert comes from the site, with the date written
  // out. Both carry the site's marker.
  expect(client.body?.from).toBe(
    hasTestStore
      ? "Julian Perez <julian@julianperezphotography.com>"
      : "Julian Perez Photography <noreply@julianperezphotography.com>",
  );
  expect(owner.body?.from).toBe("Julian Perez Photography <noreply@julianperezphotography.com>");
  expect(String(owner.body?.text)).toContain("Date:      August 15, 2027");
  for (const c of [owner, client]) {
    expect((c.body?.headers as Record<string, string>)["X-JPP-Sent-By"]).toBe("site");
  }
  expect(String(client.body?.text)).toContain("within 48 hours");
});

test("inquiry: a project id from a completion link is accepted", async ({ request }) => {
  const res = await request.post("/api/inquire", {
    data: inquiry({ project: "00000000-0000-0000-0000-000000000000" }),
  });
  expect(res.status()).toBe(200);
});

test("inquiry: a transient Resend failure is retried and the send goes through", async ({
  request,
  fakes,
}) => {
  await fakes.script({ emailFailures: 1 });
  const res = await request.post("/api/inquire", { data: inquiry() });
  expect(res.status()).toBe(200);
  // One 503, then the retry that landed.
  expect(sentTo(await fakes.calls("resend"), OWNER)).toHaveLength(2);
});

test("inquiry: when the owner email can't go out, the visitor is told", async ({
  request,
  fakes,
}) => {
  await fakes.script({ emailFailures: 10 });
  const res = await request.post("/api/inquire", { data: inquiry() });
  expect(res.status()).toBe(500);
  expect((await res.json()).error).toMatch(/email .* directly/i);
});

test("inquiry: a refused client confirmation doesn't fail the submission", async ({
  request,
  fakes,
}) => {
  const res = await request.post("/api/inquire", {
    data: inquiry({ email: "nobody@fail.test" }),
  });
  expect(res.status()).toBe(200);
  expect(sentTo(await fakes.calls("resend"), OWNER)).toHaveLength(1);
});

test("inquiry: texts the client a confirmation at a normalized number", async ({
  request,
  fakes,
}) => {
  const res = await request.post("/api/inquire", {
    data: inquiry({ phone: "(703) 555-1234" }),
  });
  expect(res.status()).toBe(200);
  const [sms] = (await fakes.calls("twilio")).filter((c) => c.body?.To === "+17035551234");
  expect(sms, "no text to the client's normalized number").toBeTruthy();
  expect(String(sms.body?.Body).length).toBeLessThanOrEqual(320);
  // In Julian's own voice.
  expect(sms.body?.Body).toBe(
    "Thanks, Avery. Your wedding inquiry is in my inbox, and I'll reply within 48 hours. Julian, Julian Perez Photography",
  );
});

test("inquiry: a refused text doesn't fail the submission", async ({ request, fakes }) => {
  // The fake Twilio rejects numbers ending in 0000.
  const res = await request.post("/api/inquire", {
    data: inquiry({ phone: "(703) 555-0000" }),
  });
  expect(res.status()).toBe(200);
  const toClient = (await fakes.calls("twilio")).filter((c) => c.body?.To === "+17035550000");
  expect(toClient).toHaveLength(1);
});

test("send-email: an unknown project is a 404, not a silent success", async ({
  adminRequest,
}) => {
  const res = await adminRequest.post("/api/admin/send-email", {
    data: { projectId: "no-such-project", subject: "Hello", body: "Hi there." },
  });
  expect(res.status()).toBe(404);
});

test.describe("send-email against the test store", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  test("sends to the record's email and returns Resend's id", async ({
    adminRequest,
    fakes,
  }) => {
    const { id: projectId, email } = await newProject(adminRequest, "Send record");
    const res = await adminRequest.post("/api/admin/send-email", {
      data: { projectId, subject: "Line one\r\nBcc: someone@evil.test", body: "Hello." },
    });
    expect(res.status()).toBe(200);
    const json = await res.json();
    expect(json.sent).toBe(true);
    expect(json.id).toMatch(/^fake-email-/);

    const [sent] = sentTo(await fakes.calls("resend"), email);
    expect(sent.body?.subject).toBe("Line one Bcc: someone@evil.test");
    expect(sent.body?.text).toBe("Hello.");
  });

  test("the same idempotency key sends once", async ({ adminRequest, fakes }) => {
    const { id: projectId } = await newProject(adminRequest, "Send idempotent");
    const data = {
      projectId,
      subject: "Once",
      body: "Only once.",
      idempotencyKey: crypto.randomUUID(),
    };
    const firstRes = await adminRequest.post("/api/admin/send-email", { data });
    const secondRes = await adminRequest.post("/api/admin/send-email", { data });
    expect([firstRes.status(), secondRes.status()]).toEqual([200, 200]);
    const first = await firstRes.json();
    const second = await secondRes.json();
    expect(second).toMatchObject({ sent: true, id: first.id, subject: "Once" });
    // One email left, and the thread holds it once, with no failed row.
    expect(sendsUnder(await fakes.calls("resend"), data.idempotencyKey)).toHaveLength(1);
    const rows = await readMessages(projectId, "status, idempotency_key");
    expect(rows.map((r) => [r.status, r.idempotency_key])).toEqual([["sent", data.idempotencyKey]]);
  });

  test("a refused send is reported with Resend's reason", async ({ adminRequest }) => {
    const { id: projectId } = await newProject(adminRequest, "Send refused", { email: `e2e-${Date.now()}@fail.test` });
    const res = await adminRequest.post("/api/admin/send-email", {
      data: { projectId, subject: "Hi", body: "Hello." },
    });
    expect(res.status()).toBe(502);
    expect((await res.json()).error).toMatch(/Not sent: Resend refused it/);
  });

  test("an inquiry's confirmation keeps its own subject until the conversation has one, then goes under it", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "Confirm subject");
    const ask = async (message: string) => {
      const res = await request.post("/api/inquire", {
        data: inquiry({ name: "Robin Example", email: p.email, project: p.id, message }),
      });
      expect(res.status()).toBe(200);
      const calls = await fakes.calls("resend");
      const alerts = sentTo(calls, OWNER).filter((c) => c.body?.reply_to === p.email);
      return { confirmation: sentTo(calls, p.email).at(-1), alert: alerts.at(-1), alerts: alerts.length };
    };

    // The project's first: its own subject, on the project's thread (whose
    // reply address the first send made).
    const first = await ask("We're getting married next fall.");
    const { reply_token: token } = await readProject(p.id, "reply_token");
    const replyAddress = `reply+${token}@in.example.test`;
    expect(first.confirmation?.body?.subject).toBe("Thanks for your inquiry | Julian Perez Photography");
    expect(first.confirmation?.body?.reply_to).toBe(replyAddress);
    // On the thread, it comes from Julian; the alert from the site.
    expect(first.confirmation?.body?.from).toBe(`Julian Perez <${JULIAN}>`);
    expect(first.alert?.body?.from).toBe(`Julian Perez Photography <${ALERTS}>`);
    expect(String(first.alert?.body?.subject)).toMatch(/^New inquiry: .*Robin Example/);

    // Julian writes, and the conversation has a subject.
    const sent = await adminRequest.post("/api/admin/send-email", {
      data: { projectId: p.id, subject: "Your wedding date", body: "Hi,\n\nIs June 12 the date?\n\nJulian" },
    });
    expect(sent.status()).toBe(200);

    // A second inquiry: its confirmation goes under the conversation's
    // subject; the alert keeps its own, with Reply-To the client.
    const second = await ask("Could we add an engagement session?");
    expect(second.confirmation?.body?.subject).toBe("Re: Your wedding date");
    expect(second.confirmation?.body?.reply_to).toBe(replyAddress);
    expect(second.confirmation?.body?.from).toBe(`Julian Perez <${JULIAN}>`);
    expect([first.alerts, second.alerts]).toEqual([1, 2]);
    expect(String(second.alert?.body?.subject)).toMatch(/^New inquiry: .*Robin Example/);
    expect(second.alert?.body?.reply_to).toBe(p.email);

    const rows = await readMessages(p.id, "direction, kind, subject");
    expect(rows.filter((r) => r.direction === "out").map((r) => [r.kind, r.subject])).toEqual([
      ["confirmation", "Thanks for your inquiry | Julian Perez Photography"],
      ["compose", "Your wedding date"],
      ["confirmation", "Re: Your wedding date"],
    ]);
  });
});
