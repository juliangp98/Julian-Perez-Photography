import { test, expect, hasTestStore, type FakeCall } from "./support/fixtures";
import { formKeyFor } from "./support/auth-secret";
import { newProject, patchProject, readMessages, readProject, seedPeople } from "./support/test-store";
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
import { completeQuestionnaire, portraitureForm } from "./support/questionnaire";
import { mailHash } from "../../src/lib/email/inbound";
import { getQuestionnaire } from "../../src/lib/questionnaires";

// Every email the site sends goes through sendEmail(); these follow real sends
// into the fake Resend and check what actually left: recipients, reply-to, a
// one-line subject, a plain-text part, retries on transient failures, and an
// honest answer when a send fails. The fake records the API payload, which
// uses Resend's snake_case keys (reply_to). The client's confirmation joins
// the project's conversation, under its subject once it has one; the owner's
// alert keeps its own subject. A form's alert replies to the project's reply
// address when a project holds the submission, and straight to the client
// otherwise, and its footer (HTML and text) says where an answer goes.
//
// Who a send names: one recipient goes as a string with no Cc at all; mail to
// the couple goes To the client and the partner as a list, Cc the project's
// list, and the row records both. A form's confirmation goes to whoever
// submitted it, and the client's notice about someone kept on the project to
// the client, each alone. A Cc address Resend refuses stops the whole send.

// Answers without a questionnaire's link onto a project that has answers are
// held for review: the alert says so before its subject and in its first
// line, its reply+ footer adds that whoever sent them may not be who a reply
// reaches, and the confirmation goes without the plan PDF and off the thread.

const OWNER = "owner@example.com"; // INQUIRY_TO in playwright.config.ts

const sentTo = (calls: FakeCall[], to: string) =>
  calls.filter((c) => c.path === "/emails" && [c.body?.to].flat().includes(to));

// A form post's own address, so the forms' per-address limit isn't reached
// when the spec is run again on a server that's still up.
const freshIp = () => `10.254.${Math.floor(Math.random() * 250)}.${2 + Math.floor(Math.random() * 250)}`;

// The owner's alerts for a form, by the subject each begins with.
const formAlerts = (calls: FakeCall[], form: "inquiry" | "questionnaire") =>
  sentTo(calls, OWNER).filter((c) =>
    String(c.body?.subject).startsWith(form === "inquiry" ? "New inquiry: " : "New questionnaire: "),
  );

// A project's reply address, made by its first send.
const replyAddressOf = async (projectId: string) =>
  `reply+${(await readProject(projectId, "reply_token")).reply_token}@in.example.test`;

// The footer lines a form's alert ends with, word for word.
const FOOTER = {
  replyPlus: (everyone: string) => [
    `Reply to this email and it goes to ${everyone} from the studio address, on the thread.`,
    "To copy someone in, add them under Who gets the emails on the project first, then reply without Cc or Bcc. Gmail's Cc or Bcc would send them this whole email.",
  ],
  inquiryAlone: (name: string, assessment: boolean) => [
    `This inquiry isn't on a project, so replying goes straight to ${name} with this email quoted.`,
    ...(assessment ? ["Take the assessment out of the quote first."] : []),
  ],
  answersAlone: (name: string) => [`These answers aren't on a project, so replying goes straight to ${name}.`],
  // Added to the reply+ footer of answers held for review, and of a repeat
  // inquiry held for the owner.
  held: "They came without the link, so whoever sent them may not be who a reply reaches.",
  inquiryHeld: "It came without the link, so whoever sent it may not be who a reply reaches.",
};

// What a questionnaire's alert opens with for answers without the link.
const HELD_LINE =
  "These answers came without the project's link, so they're held. Accept or Discard them on the project. Its current answers are unchanged.";
const FILLED_LINE =
  "These came without the project's link, so they only filled empty fields and the status didn't move.";

// A weddings questionnaire (it has a plan PDF) from the client, complete
// (completeQuestionnaire), its link naming `project`.
const WEDDINGS = getQuestionnaire("weddings")!;
const weddingsForm = (project: string, who: { fullName: string; email: string }) =>
  completeQuestionnaire("weddings", project, { ...who, partnerFullName: "Sam Lane" });

// Whether an alert ends with these footer lines: the text part's last lines
// (after a blank line), and the HTML's paragraphs in order, with the
// apostrophes React escapes.
function expectFooter(alert: FakeCall | undefined, lines: string[]) {
  expect(String(alert?.body?.text).endsWith(`\n\n${lines.join("\n")}`), String(alert?.body?.text)).toBe(true);
  const html = String(alert?.body?.html);
  const paragraphs = lines.map((line) => `>${line.replaceAll("'", "&#x27;")}</p>`);
  let from = 0;
  for (const p of paragraphs) {
    const at = html.indexOf(p, from);
    expect(at, `${p} in the HTML`).toBeGreaterThan(-1);
    from = at + p.length;
  }
  // The footer ends the alert's own content: every admin link and the
  // assessment come before it (the branded layout's sign-off follows).
  const footerAt = html.indexOf(paragraphs[0]);
  expect(html.lastIndexOf("/admin/projects/"), "an admin link after the footer").toBeLessThan(footerAt);
  expect(html.lastIndexOf("AI assessment"), "the assessment after the footer").toBeLessThan(footerAt);
  // The old line about Gmail replies is gone.
  expect(html).not.toContain("A reply from Gmail");
}

// An AI assessment the fake AI answers the inquiry route's request with.
const ASSESSMENT = JSON.stringify({
  summary: "A garden wedding for about 90 guests.",
  fit: "good",
  fitReason: "Weddings are the core service.",
  urgency: "medium",
  urgencyReason: "The date is a year out.",
  keyDetails: ["About 90 guests"],
});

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
  // With the store the inquiry is on a project, and the alert replies to its
  // reply address; without one it replies to the client and says so.
  if (hasTestStore) {
    expect(owner.body?.reply_to).toMatch(/^reply\+[a-z0-9]+@in\.example\.test$/);
    expect(String(owner.body?.text)).toContain("Reply to this email and it goes to Avery");
  } else {
    expect(owner.body?.reply_to).toBe("avery@example.com");
    expectFooter(owner, FOOTER.inquiryAlone("Avery", false));
  }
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
        // With the project's link, so a repeat is the couple's own and its
        // confirmation joins the thread.
        data: { ...inquiry({ name: "Robin Example", email: p.email, project: p.id, message }), key: formKeyFor(p.id) },
      });
      expect(res.status()).toBe(200);
      const calls = await fakes.calls("resend");
      const alerts = formAlerts(calls, "inquiry");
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
    expect(first.alert?.body?.reply_to).toBe(replyAddress);
    expect(String(first.alert?.body?.subject)).toMatch(/^New inquiry: .*Robin Example/);

    // Julian writes, and the conversation has a subject.
    const sent = await adminRequest.post("/api/admin/send-email", {
      data: { projectId: p.id, subject: "Your wedding date", body: "Hi,\n\nIs June 12 the date?\n\nJulian" },
    });
    expect(sent.status()).toBe(200);

    // A second inquiry: its confirmation goes under the conversation's
    // subject; the alert keeps its own, with Reply-To the project's reply
    // address.
    const second = await ask("Could we add an engagement session?");
    expect(second.confirmation?.body?.subject).toBe("Re: Your wedding date");
    expect(second.confirmation?.body?.reply_to).toBe(replyAddress);
    expect(second.confirmation?.body?.from).toBe(`Julian Perez <${JULIAN}>`);
    expect([first.alerts, second.alerts]).toEqual([1, 2]);
    expect(String(second.alert?.body?.subject)).toMatch(/^New inquiry: .*Robin Example/);
    expect(second.alert?.body?.reply_to).toBe(replyAddress);

    const rows = await readMessages(p.id, "direction, kind, subject");
    expect(rows.filter((r) => r.direction === "out").map((r) => [r.kind, r.subject])).toEqual([
      ["confirmation", "Thanks for your inquiry | Julian Perez Photography"],
      ["compose", "Your wedding date"],
      ["confirmation", "Re: Your wedding date"],
    ]);
  });

  test("an inquiry's alert replies on the project's thread, its footer naming who an answer reaches, and a repeat's row keeps the alert's id", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "Alert footer");
    await patchProject(p.id, { client_name: "Avery Lane" });
    const ask = async (message: string) => {
      const res = await request.post("/api/inquire", {
        headers: { "x-forwarded-for": freshIp() },
        data: inquiry({ name: "Avery Lane", email: p.email, project: p.id, message }),
      });
      expect(res.status()).toBe(200);
      return formAlerts(await fakes.calls("resend"), "inquiry").at(-1);
    };

    // The first, assessed: on the thread, so the footer asks nothing taken out.
    await fakes.script({ replies: [ASSESSMENT] });
    const first = await ask("We're getting married next fall.");
    const replyAddress = await replyAddressOf(p.id);
    expect(first?.body?.reply_to).toBe(replyAddress);
    expect(String(first?.body?.text)).toContain("AI assessment: ");
    expectFooter(first, FOOTER.replyPlus("Avery"));

    // A repeat, once a partner and two Cc addresses are saved, unassessed,
    // and without the link (the studio's sign-in isn't the couple's), so
    // it's held: the footer names the couple and the Cc list, as a relay
    // alert does, and adds that a reply may not reach whoever sent it.
    const partner = stampedAddress("partner");
    await seedPeople(p.id, {
      partner: { email: partner, name: "Sam Lane" },
      cc: [stampedAddress("planner"), stampedAddress("parent")],
    });
    const second = await ask("Could we add an engagement session?");
    expect(second?.body?.reply_to).toBe(replyAddress);
    expect(String(second?.body?.text)).not.toContain("AI assessment");
    expectFooter(second, [...FOOTER.replyPlus("Avery, Sam and the Cc list"), FOOTER.inquiryHeld]);
    // Nobody but Julian gets the alert.
    expect(toOf(second)).toEqual([OWNER]);
    expect(ccOf(second)).toEqual([]);

    // The repeat's row holds the alert's Resend id, so the alert's
    // Message-ID finds it once its email.sent event arrives.
    const repeats = (await readMessages(p.id, "kind, owner_resend_id")).filter((r) => r.kind === "inquiry");
    expect(repeats).toEqual([{ kind: "inquiry", owner_resend_id: responseId(second) }]);
  });
});

test("inquiry: with no project holding it, the alert replies to the client, says so, and links no project", async ({
  request,
  fakes,
}) => {
  // A NUL in the message makes the store refuse the record (without the store
  // there is none either).
  const ask = async (email: string) => {
    const res = await request.post("/api/inquire", {
      headers: { "x-forwarded-for": freshIp() },
      data: inquiry({ name: "Avery Lane", email, message: "We're getting married\u0000 next fall." }),
    });
    expect(res.status()).toBe(200);
    return formAlerts(await fakes.calls("resend"), "inquiry").at(-1);
  };

  await fakes.script({ replies: [ASSESSMENT] });
  const assessedTo = `e2e-unstored-${Date.now()}@example.com`;
  const assessed = await ask(assessedTo);
  expect(assessed?.body?.reply_to).toBe(assessedTo);
  expect(String(assessed?.body?.text)).toContain("AI assessment: ");
  expectFooter(assessed, FOOTER.inquiryAlone("Avery", true));

  // Unassessed: no line about the assessment.
  const plainTo = `e2e-unstored-plain-${Date.now()}@example.com`;
  const plain = await ask(plainTo);
  expect(plain?.body?.reply_to).toBe(plainTo);
  expectFooter(plain, FOOTER.inquiryAlone("Avery", false));
  for (const alert of [assessed, plain]) {
    expect(String(alert?.body?.text)).not.toContain("/admin/projects/");
    expect(String(alert?.body?.html)).not.toContain("/admin/projects/");
  }
});

test("questionnaire: with no project holding the answers, the alert replies to the client and says so", async ({
  request,
  fakes,
}) => {
  // A NUL in the name makes the store refuse the record (without the store
  // there is none either).
  const email = `e2e-unstored-answers-${Date.now()}@example.com`;
  const form = portraitureForm(email, "");
  const res = await request.post("/api/questionnaire", {
    headers: { "x-forwarded-for": freshIp() },
    data: { ...form, answers: { ...form.answers, fullName: "Avery Lane\u0000" } },
  });
  expect(res.status()).toBe(200);
  expect((await res.json()).attachedToProject).toBe(false);

  const [alert] = formAlerts(await fakes.calls("resend"), "questionnaire");
  expect(alert?.body?.reply_to).toBe(email);
  expectFooter(alert, FOOTER.answersAlone("Avery"));
  expect(String(alert?.body?.text)).not.toContain("/admin/projects/");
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
      data: { ...portraitureForm(p.email, p.id), key: formKeyFor(p.id) },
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
    // The alert replies on the project's thread, and its footer names everyone
    // an answer reaches, as a relay alert does.
    const [alert] = formAlerts(calls, "questionnaire");
    expect(alert?.body?.reply_to).toBe(await replyAddressOf(p.id));
    expectFooter(alert, FOOTER.replyPlus("E2E, Sam and the Cc list"));
  });

  test("a questionnaire whose link named another project replies on the thread of the project that holds the answers", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "Questionnaire holder", { serviceType: "portraiture" });
    const other = await newProject(adminRequest, "Questionnaire named");
    const res = await keyless.post("/api/questionnaire", {
      headers: { "x-forwarded-for": freshIp() },
      data: portraitureForm(p.email, other.id),
    });
    expect(res.status()).toBe(200);
    expect((await res.json()).attachedToProject).toBe(false);

    // Without the link, the answers only filled the project, which had none.
    const [alert] = formAlerts(await fakes.calls("resend"), "questionnaire");
    expect(String(alert?.body?.text).split("\n")[0]).toBe(FILLED_LINE);
    expect(String(alert?.body?.text)).toContain("Its link named another project, so the answers were saved on this one.");
    expect(String(alert?.body?.text)).toContain(`/admin/projects/${p.id}`);
    expect(alert?.body?.reply_to).toBe(await replyAddressOf(p.id));
    expect((await readProject(other.id, "reply_token")).reply_token).toBeNull();
    expectFooter(alert, FOOTER.replyPlus("E2E"));
  });

  test("answers held for review: the alert says so before its subject and first, its footer adds who a reply may not reach, and the confirmation goes without the PDF, off the thread", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    test.slow();
    const partner = stampedAddress("partner");
    const planner = stampedAddress("planner");
    const p = await newProject(adminRequest, "Questionnaire held", {
      partner: { email: partner, name: "Sam Lane" },
      cc: [planner],
    });
    await patchProject(p.id, { questionnaire_snapshot: JSON.stringify({ fullName: p.name, vibe: "E2E earlier" }) });
    // Julian's email gives the conversation its subject.
    const opened = await adminRequest.post("/api/admin/send-email", {
      data: { projectId: p.id, subject: "Planning your wedding day", body: "Hi,\n\nThe questionnaire is ready.\n\nJulian" },
    });
    expect(opened.status()).toBe(200);
    const sendsBefore = (await fakes.calls("resend")).length;

    const res = await keyless.post("/api/questionnaire", {
      headers: { "x-forwarded-for": freshIp() },
      data: weddingsForm(p.id, { fullName: p.name, email: p.email }),
    });
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ ok: true, attachedToProject: false, applied: false });

    const calls = (await fakes.calls("resend")).slice(sendsBefore);
    const alerts = sentTo(calls, OWNER);
    expect(alerts).toHaveLength(1);
    const [alert] = alerts;
    expect(String(alert.body?.subject)).toMatch(new RegExp(`^\\[Held for review\\] New questionnaire: [^\\n]*${p.name}`));
    expect(String(alert.body?.text).split("\n")[0]).toBe(HELD_LINE);
    expect(String(alert.body?.html)).toContain(HELD_LINE.replaceAll("'", "&#x27;"));
    expect(alert.body?.reply_to).toBe(await replyAddressOf(p.id));
    expectFooter(alert, [...FOOTER.replyPlus("E2E, Sam and the Cc list"), FOOTER.held]);
    // Julian's copy still carries the plan.
    expect(((alert.body?.attachments ?? []) as { filename?: string }[]).map((a) => a.filename)).toEqual([
      "Wedding-Day-Plan.pdf",
    ]);

    // The confirmation: to the address on the form alone, under its own
    // subject, with no plan attached or offered, and no row on the thread.
    const confirmations = sentTo(calls, p.email);
    expect(confirmations).toHaveLength(1);
    const [confirmation] = confirmations;
    expect(confirmation.body?.to).toBe(p.email);
    expect(confirmation.body).not.toHaveProperty("cc");
    expect(bccOf(confirmation)).toEqual([]);
    expect(confirmation.body?.subject).toBe(
      `Thanks for your ${WEDDINGS.title.toLowerCase()} | Julian Perez Photography`,
    );
    expect(confirmation.body?.attachments ?? []).toEqual([]);
    for (const part of [confirmation.body?.text, confirmation.body?.html]) {
      expect(String(part)).not.toContain("PDF");
    }
    for (const other of [partner, planner]) {
      expect(sentTo(calls, other), other).toEqual([]);
      expect(ccTo(calls, other), other).toEqual([]);
    }
    expect((await readMessages(p.id, "kind")).map((r) => r.kind)).not.toContain("confirmation");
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
