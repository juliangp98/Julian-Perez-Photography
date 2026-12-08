import { test, expect, hasTestStore, type FakeCall } from "./support/fixtures";
import { newProject, readMessages, readProject } from "./support/test-store";
import {
  ALERTS,
  bccOf,
  ccOf,
  ccTo,
  JULIAN,
  recipientsOf,
  responseId,
  sendsUnder,
  stampedAddress,
  toOf,
} from "./support/inbound";
import { mailHash } from "../../src/lib/email/inbound";

// Every email the site sends goes through sendEmail(); these follow real sends
// into the fake Resend and check what actually left: recipients, reply-to, a
// one-line subject, a plain-text part, retries on transient failures, and an
// honest answer when a send fails. The fake records the API payload, which
// uses Resend's snake_case keys (reply_to). The client's confirmation joins
// the project's conversation, under its subject once it has one; the owner's
// alert keeps its own subject, with Reply-To the client.
//
// Who a send names: one recipient goes as a string with no Cc at all; mail to
// the couple goes To the client and the partner as a list, Cc the project's
// list, and the row records both. A form's confirmation goes to whoever
// submitted it, and the client's notice about someone kept on the project to
// the client, each alone. A Cc address Resend refuses stops the whole send.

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

// A form post's own address, so the forms' per-address limit isn't reached
// when the spec is run again on a server that's still up.
const freshIp = () => `10.254.${Math.floor(Math.random() * 250)}.${2 + Math.floor(Math.random() * 250)}`;

// A complete portraiture questionnaire (the shortest one) for this project.
const portraiture = (email: string, project: string) => ({
  service: "portraiture",
  project,
  hp_company: "",
  answers: {
    fullName: "E2E Questionnaire",
    email,
    phone: "(703) 555-0177",
    bookingStatus: "I'm strongly considering and want an accurate quote",
    package: "Still deciding",
    eventDate: "2027-05-02",
    vibe: "Soft / outdoor / golden hour",
    wardrobeHelp: "No",
    locationPreference: "Outdoor only",
  },
});

test.describe("who a send names", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  test("one recipient goes as a string with no Cc; the couple go To as a list with the Cc list, and the rows record them", async ({
    adminRequest,
    fakes,
  }) => {
    const alone = await newProject(adminRequest, "Send alone");
    const partner = stampedAddress("partner");
    const planner = stampedAddress("planner");
    const parent = stampedAddress("parent");
    const couple = await newProject(adminRequest, "Send couple", {
      partner: { email: partner, name: "Sam Lane" },
      cc: [planner, parent],
    });

    const ids: Record<string, string> = {};
    for (const p of [alone, couple]) {
      const res = await adminRequest.post("/api/admin/send-email", {
        data: { projectId: p.id, subject: "Hello", body: "Hello." },
      });
      expect(res.status()).toBe(200);
      ids[p.id] = (await res.json()).id;
    }
    const calls = await fakes.calls("resend");
    const sent = (id: string) => calls.find((c) => c.method === "POST" && c.path === "/emails" && responseId(c) === id);

    const one = sent(ids[alone.id]);
    expect(one?.body?.to).toBe(alone.email);
    expect(one?.body).not.toHaveProperty("cc");
    expect(one?.body?.bcc).toBe(OWNER);

    const both = sent(ids[couple.id]);
    expect(both?.body?.to).toEqual([couple.email, partner]);
    expect(both?.body?.cc).toEqual([planner, parent]);
    expect(both?.body?.bcc).toBe(OWNER);

    const [aloneRow] = await readMessages(alone.id, "to_addr, cc_addr");
    expect(aloneRow).toEqual({ to_addr: alone.email, cc_addr: null });
    const [coupleRow] = await readMessages(couple.id, "to_addr, cc_addr");
    expect(recipientsOf(coupleRow.to_addr)).toEqual([couple.email, partner]);
    expect(recipientsOf(coupleRow.cc_addr)).toEqual([planner, parent]);
  });

  test("a Cc address Resend refuses stops the whole send, which is reported with Resend's reason and recorded as failed", async ({
    adminRequest,
    fakes,
  }) => {
    const refused = stampedAddress("planner", "fail.test");
    const p = await newProject(adminRequest, "Send refused cc", { cc: [refused] });
    const res = await adminRequest.post("/api/admin/send-email", {
      data: { projectId: p.id, subject: "Hi", body: "Hello." },
    });
    expect(res.status()).toBe(502);
    expect((await res.json()).error).toMatch(/Not sent: Resend refused it/);

    // Asked once, refused (not retried), with the client in To.
    const tried = ccTo(await fakes.calls("resend"), refused);
    expect(tried.map((c) => c.status)).toEqual([422]);
    expect(toOf(tried[0])).toEqual([p.email]);
    const rows = await readMessages(p.id, "direction, kind, status, to_addr, cc_addr");
    expect(rows).toEqual([
      { direction: "out", kind: "compose", status: "failed", to_addr: p.email, cc_addr: refused },
    ]);
  });

  test("a form's confirmation goes to whoever submitted it, alone, with a partner and a Cc list saved", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const planner = stampedAddress("planner");
    const p = await newProject(adminRequest, "Confirm alone", {
      partner: { email: partner, name: "Sam Lane" },
      cc: [planner],
    });
    for (const [name, email] of [
      [p.name, p.email],
      ["Sam Lane", partner],
    ]) {
      const res = await request.post("/api/inquire", {
        headers: { "x-forwarded-for": freshIp() },
        data: inquiry({ name, email, project: p.id, message: "Could we add an engagement session?" }),
      });
      expect(res.status(), email).toBe(200);
    }

    const calls = await fakes.calls("resend");
    for (const email of [p.email, partner]) {
      const confirmations = sentTo(calls, email);
      expect(confirmations, email).toHaveLength(1);
      expect(toOf(confirmations[0])).toEqual([email]);
      expect(ccOf(confirmations[0])).toEqual([]);
      expect(bccOf(confirmations[0])).toEqual([]);
    }
    // Nobody on the Cc list hears about it.
    expect(sentTo(calls, planner)).toEqual([]);
    expect(ccTo(calls, planner)).toEqual([]);
  });

  test("a questionnaire's confirmation goes to the submitter alone, with a partner and a Cc list saved", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const planner = stampedAddress("planner");
    const p = await newProject(adminRequest, "Questionnaire alone", {
      serviceType: "portraiture",
      partner: { email: partner, name: "Sam Lane" },
      cc: [planner],
    });
    const res = await request.post("/api/questionnaire", {
      headers: { "x-forwarded-for": freshIp() },
      data: portraiture(p.email, p.id),
    });
    expect(res.status()).toBe(200);
    expect((await res.json()).attachedToProject).toBe(true);

    const calls = await fakes.calls("resend");
    const confirmations = sentTo(calls, p.email);
    expect(confirmations).toHaveLength(1);
    expect(confirmations[0].body?.to).toBe(p.email);
    expect(confirmations[0].body).not.toHaveProperty("cc");
    expect(bccOf(confirmations[0])).toEqual([]);
    for (const other of [partner, planner]) {
      expect(sentTo(calls, other), other).toEqual([]);
      expect(ccTo(calls, other), other).toEqual([]);
    }
  });

  test("the client's notice about an address kept from Compose goes To the client alone, from Julian on the thread", async ({
    adminRequest,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const planner = stampedAddress("planner");
    const kept = stampedAddress("photo booth");
    const p = await newProject(adminRequest, "Notice alone", {
      partner: { email: partner, name: "Sam Lane" },
      cc: [planner],
    });
    const key = crypto.randomUUID();
    const res = await adminRequest.post("/api/admin/send-email", {
      data: { projectId: p.id, subject: "Hello", body: "Hello.", cc: [planner, kept], keep: [kept], idempotencyKey: key },
    });
    expect(res.status()).toBe(200);

    const calls = await fakes.calls("resend");
    const [send] = sendsUnder(calls, key);
    expect(toOf(send)).toEqual([p.email, partner]);
    expect(ccOf(send)).toEqual([planner, kept]);
    const notices = sendsUnder(calls, `people-${key}-${mailHash(kept) ?? kept}`);
    expect(notices).toHaveLength(1);
    const [notice] = notices;
    expect(notice.body?.to).toBe(p.email);
    expect(notice.body).not.toHaveProperty("cc");
    expect(notice.body).not.toHaveProperty("bcc");
    expect(notice.body?.from).toBe(`Julian Perez <${JULIAN}>`);
    expect(notice.body?.reply_to).toBe(send.body?.reply_to);
    // The partner and the Cc list get the email itself and nothing more.
    expect(sentTo(calls, partner)).toEqual([send]);
    for (const other of [planner, kept]) {
      expect(sentTo(calls, other), other).toEqual([]);
      expect(ccTo(calls, other), other).toEqual([send]);
    }

    const rows = (await readMessages(p.id, "kind, status, to_addr, cc_addr")).filter((r) => r.kind === "update");
    expect(rows).toEqual([{ kind: "update", status: "sent", to_addr: p.email, cc_addr: null }]);
  });
});
