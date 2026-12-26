import type { APIRequestContext } from "@playwright/test";
import {
  test,
  expect,
  FAKE_PROVIDERS_URL,
  gmailSend,
  gmailSentEvent,
  hasTestStore,
  type FakeCall,
  type Fakes,
  type GmailMail,
} from "./support/fixtures";
import {
  addMessage,
  clearSetting,
  newProject,
  patchMessage,
  patchProject,
  putSetting,
  readMessage,
  readMessageByKey,
  readMessages,
  readSetting,
  stampedAddress,
  testStore,
  type PeopleSeed,
} from "./support/test-store";
import { suffixedFile } from "./support/blob";
import { bookingMoney, newBooking } from "./support/bookings";
import {
  ALERTS,
  freshMessageId,
  JULIAN,
  postWebhook,
  receive,
  receivedKey,
  recipientsOf,
  responseId,
  sentTo,
  startThread,
  VERIFIED,
} from "./support/inbound";
import { formatHumanDate, shiftDay, studioToday } from "../../src/lib/field-format";
import { SWEEP_CLAIM, SWEEP_KEYS } from "../../src/lib/file-sweep";
import { SITE_URL } from "../../src/lib/site-settings-data";
import { GMAIL_AUTOMATIC_DETAIL, gmailKey } from "../../src/lib/email/gmail-match";
import { mailHash } from "../../src/lib/email/inbound";

// The daily cron (/api/cron/keepalive): one query against the client store so
// the Supabase free tier never pauses, a delivery check for thread messages
// (Julian's mail from Gmail copy by copy), the daily Gmail check, which files
// his mail from Gmail that no webhook filed from a walk of Resend's list of
// sent emails, the Message-IDs of site sends and alerts whose delivery event
// never came (from the same list), the morning email (the board's Today rows,
// once a studio day), a fresh pick of AI models from the provider's
// catalogue, and the cleanup of stored files no project uses, whose rules are
// file-sweep.spec.ts's. Guarded by CRON_SECRET, which Vercel sends as a bearer. The
// model checks run against the fake catalogue and need the test store, where
// the choice is kept, as does the morning email, whose day is claimed there,
// the alerts' ids, which are kept on the thread, the Gmail check, whose
// marker is kept there, and the file cleanup, whose mode and notes are. How
// Sentry watches the job is cron-monitor.spec.ts's, and what the models'
// notice says and when it goes is ai-models.spec.ts's. The fake Resend and the
// fake Blob store are cleared before every test, so their lists hold only the
// test's own emails and files.

const SECRET = "e2e-cron-secret";
const OWNER = "owner@example.com"; // INQUIRY_TO in playwright.config.ts

// The job makes many reads, so on a slow store a run takes longer than the
// usual 30 seconds. One given up on would carry on, and its emails would land
// among the next try's.
const runCron = async (request: APIRequestContext) => {
  const res = await request.get("/api/cron/keepalive", {
    headers: { authorization: `Bearer ${SECRET}` },
    timeout: 100_000,
  });
  expect(res.status()).toBe(200);
  return res.json();
};

const ownerNotices = (calls: FakeCall[], subject: RegExp) =>
  calls.filter(
    (c) => c.path === "/emails" && [c.body?.to].flat().includes(OWNER) && subject.test(String(c.body?.subject)),
  );

// Julian's mail from Gmail as julian@, with a fresh Gmail id, seeded as its
// copies with gmailSend (one Resend email per recipient).
const GMAIL_FROM = `Julian Perez <${JULIAN}>`;
const gmail = (subject: string, more: Partial<GmailMail> = {}): GmailMail => ({
  from: GMAIL_FROM,
  gmailId: freshMessageId("gmail"),
  subject,
  text: `${subject}, from Gmail.`,
  ...more,
});

// The row a Gmail email files as, by the key its Gmail id makes.
const gmailRow = (gmailId: string, columns = "*") => readMessageByKey(gmailKey(gmailId)!, columns);

// The gets the fake Resend answered for these email ids, in order.
const readsOf = (calls: FakeCall[], ids: readonly string[]) =>
  calls.filter((c) => c.method === "GET" && ids.some((id) => c.path === `/emails/${id}`));

// The bounce, complaint and suppression alerts the owner got, by key.
const deliveryAlerts = (calls: FakeCall[]) =>
  sentTo(calls, OWNER).filter((c) => /^(bounced|complained|failed|suppressed)-/.test(String(c.headers["idempotency-key"])));

test("keepalive: rejects a request without the cron secret", async ({ request }) => {
  const res = await request.get("/api/cron/keepalive");
  expect(res.status()).toBe(401);
});

test("keepalive: rejects a request with the wrong cron secret", async ({ request }) => {
  const res = await request.get("/api/cron/keepalive", {
    headers: { authorization: "Bearer not-the-secret" },
  });
  expect(res.status()).toBe(401);
});

test("keepalive: without a store there's nothing to keep alive", async ({ request }) => {
  test.skip(hasTestStore, "the test store is configured");
  const json = await runCron(request);
  expect(json).toMatchObject({ ok: true, skipped: "store-unconfigured" });
});

// A request that reaches the AI provider: a journal post draft. Its reply is
// queued after the cron runs, since the cron's own test calls take queued
// replies (only a call that succeeds uses one).
const JOURNAL_DRAFT = JSON.stringify({ title: "A test post", excerpt: "A teaser.", body: "One.\n\nTwo.", tags: ["test"] });
const draftPost = (adminRequest: APIRequestContext) =>
  adminRequest.post("/api/admin/draft-copy", { data: { kind: "journal", topic: "A test topic" } });

// The provider's catalogue once the main model's family is gone, and the
// notices the owner gets of it.
const WITHOUT_GPT_OSS = ["qwen/qwen3-32b", "llama-3.1-8b-instant", "qwen/qwen3.6-27b"].map((id) => ({
  id,
  context_window: 131072,
  active: true,
}));
const modelNotices = (calls: FakeCall[]) => ownerNotices(calls, /^AI models: now qwen\/qwen3-32b$/);

test.describe("the daily run against the test store", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  test("pings the store and picks the preferred served model", async ({ request }) => {
    const json = await runCron(request);
    expect(json.ok).toBe(true);
    expect(typeof json.count).toBe("number");
    expect(typeof json.settled).toBe("number");
    expect(["sent", "nothing-to-do", "already-sent"]).toContain(json.morning);
    expect(json.models).toEqual({
      primary: "openai/gpt-oss-120b",
      fallback: "qwen/qwen3-32b",
      vision: "qwen/qwen3.6-27b",
    });
  });

  test("when the main model's family is retired, another family takes over and the owner hears once", async ({
    request,
    fakes,
  }) => {
    await runCron(request); // start from the default catalogue's choice
    await fakes.script({ models: WITHOUT_GPT_OSS });
    expect((await runCron(request)).models).toEqual({
      primary: "qwen/qwen3-32b",
      fallback: "llama-3.1-8b-instant",
      vision: "qwen/qwen3.6-27b",
    });
    await runCron(request);

    // Each model that changed, with what it was, and the one that didn't.
    const notices = modelNotices(await fakes.calls("resend"));
    expect(notices).toHaveLength(1);
    expect(String(notices[0].body?.text).split("\n")).toEqual(
      expect.arrayContaining([
        "Main: qwen/qwen3-32b (was openai/gpt-oss-120b)",
        "Fallback: llama-3.1-8b-instant (was qwen/qwen3-32b)",
        "Images: qwen/qwen3.6-27b",
      ]),
    );
  });

  test("a models notice that can't be sent goes with the next run, and no run after sends another", async ({
    request,
    fakes,
  }) => {
    await runCron(request); // start from the default catalogue's choice
    // The morning email goes first and would take the failures meant for the
    // notice, so its day is taken.
    const morning = `morning-email:${studioToday()}`;
    await putSetting(morning, true);
    try {
      // Every try of the send fails: the first and two retries.
      await fakes.script({ models: WITHOUT_GPT_OSS, emailFailures: 3 });
      expect(await runCron(request)).toMatchObject({ ok: true, models: { primary: "qwen/qwen3-32b" } });
      expect(modelNotices(await fakes.calls("resend"))).toHaveLength(3);

      await runCron(request);
      const notices = modelNotices(await fakes.calls("resend"));
      expect(notices).toHaveLength(4);
      expect(String(notices[3].body?.text)).toContain("Main: qwen/qwen3-32b (was openai/gpt-oss-120b)");
      expect(await readSetting("notice:ai-models")).toMatchObject({
        summary: "qwen/qwen3-32b / llama-3.1-8b-instant / qwen/qwen3.6-27b",
      });

      await runCron(request);
      expect(modelNotices(await fakes.calls("resend"))).toHaveLength(4);
    } finally {
      await clearSetting(morning);
    }
  });

  test("a request whose model was just retired is answered by the fallback", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    await runCron(request); // main openai/gpt-oss-120b, fallback qwen/qwen3-32b
    const probes = (await fakes.calls("ai")).length; // the cron's test calls
    await fakes.script({ retired: ["openai/gpt-oss-120b"], replies: [JOURNAL_DRAFT] });
    const res = await draftPost(adminRequest);
    expect(res.status()).toBe(200);
    expect((await res.json()).post?.title).toBe("A test post");

    const tried = (await fakes.calls("ai"))
      .slice(probes)
      .filter((c) => c.path === "/chat/completions")
      .map((c) => c.body?.model);
    expect(tried).toEqual(["openai/gpt-oss-120b", "qwen/qwen3-32b"]);
  });

  test("a request the main model keeps rate-limiting is answered by the fallback, models unchanged", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    await runCron(request); // main openai/gpt-oss-120b, fallback qwen/qwen3-32b
    const probes = (await fakes.calls("ai")).length;
    await fakes.script({ rateLimited: ["openai/gpt-oss-120b"], replies: [JOURNAL_DRAFT] });
    const res = await draftPost(adminRequest);
    expect(res.status()).toBe(200);
    expect((await res.json()).post?.title).toBe("A test post");

    // Three tries on the main model (the call and two retries), then the fallback.
    const tried = (await fakes.calls("ai"))
      .slice(probes)
      .filter((c) => c.path === "/chat/completions")
      .map((c) => c.body?.model);
    expect(tried).toEqual(["openai/gpt-oss-120b", "openai/gpt-oss-120b", "openai/gpt-oss-120b", "qwen/qwen3-32b"]);
    // A busy model is no reason to re-choose: the catalogue wasn't asked again.
    expect((await fakes.calls("ai")).slice(probes).filter((c) => c.path === "/models")).toEqual([]);
  });

  test("an answer the main model runs out of room for is answered by the fallback", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    await runCron(request); // main openai/gpt-oss-120b, fallback qwen/qwen3-32b
    const probes = (await fakes.calls("ai")).length;
    await fakes.script({ cutOff: ["openai/gpt-oss-120b"], replies: [JOURNAL_DRAFT] });
    const res = await draftPost(adminRequest);
    expect(res.status()).toBe(200);
    expect((await res.json()).post?.title).toBe("A test post");

    // Tried once (not retried), then the fallback. A draft that didn't ask
    // for room to reason keeps its own limit on both.
    const tried = (await fakes.calls("ai")).slice(probes).filter((c) => c.path === "/chat/completions");
    expect(tried.map((c) => [c.body?.model, c.body?.max_tokens])).toEqual([
      ["openai/gpt-oss-120b", 2000],
      ["qwen/qwen3-32b", 2000],
    ]);
    // Having no room isn't a reason to re-choose: the catalogue wasn't asked again.
    expect((await fakes.calls("ai")).slice(probes).filter((c) => c.path === "/models")).toEqual([]);
  });

  test("a request too large for the main model's per-minute limit goes to the fallback", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    await runCron(request);
    const probes = (await fakes.calls("ai")).length;
    await fakes.script({ tooLarge: ["openai/gpt-oss-120b"], replies: [JOURNAL_DRAFT] });
    const res = await draftPost(adminRequest);
    expect(res.status()).toBe(200);
    expect((await res.json()).post?.title).toBe("A test post");
    const tried = (await fakes.calls("ai"))
      .slice(probes)
      .filter((c) => c.path === "/chat/completions")
      .map((c) => c.body?.model);
    expect(tried).toEqual(["openai/gpt-oss-120b", "qwen/qwen3-32b"]);
  });

  // As many add-ons as a project holds, each as long as one can be.
  const longestAddOns = Array.from({ length: 20 }, (_, i) => ({
    id: `add-on-${i}`,
    name: `Add-on ${i} `.padEnd(120, "x"),
    price: `$${i} `.padEnd(60, "y"),
  }));

  // The email drafter's largest request (/api/admin/draft-email). It's tested
  // here rather than with the drafter (draft-email.spec.ts) because it needs
  // the daily run's choice of models, and the daily run moves state every
  // project shares (the morning email's day, the Gmail check's marker, the
  // models' notice) that this file's other tests assert on. Kept to this
  // file, no run of it in another CI shard lands in the middle of theirs.
  test("the email drafter's worst-case project, the link-N cap full, fits the provider's per-minute limit on both models, with no address raw and no message HTML in its prompt", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    test.slow();
    await runCron(request); // main openai/gpt-oss-120b, fallback qwen/qwen3-32b
    const p = await newProject(adminRequest, "Draft worst case");
    const long = (tag: string, n: number) => `${tag} ${"a long line of text ".repeat(Math.ceil(n / 20))}`.slice(0, n);
    // Addresses Julian wrote, each offered as link-1, link-2… with its host
    // (cut to 60 characters) as its words: the steer's eight fill the cap,
    // two of them with hosts past 60, and the plan's two after the cap read
    // "[link]". None reaches the prompt as an address.
    const longHost = (tag: string) => `https://${tag}-${"h".repeat(56)}.example/a`;
    const steerLinks = [...Array.from({ length: 6 }, (_, i) => `https://s${i + 1}.example/a`), longHost("l7"), longHost("l8")];
    const planLinks = [longHost("l9"), "https://s10.example/a"];
    const steer = `${steerLinks.join(" ")} ${"x".repeat(600)}`.slice(0, 600);
    // A body_html no prompt may hold: the drafter reads every message's text.
    const htmlSentinel = `BODYHTMLSENTINEL${Date.now()}`;
    await patchProject(p.id, {
      status: "in-conversation",
      package: "Platinum",
      plan_summary: `PLAN ${planLinks.join(" ")} ${long("PLAN", 10_000)}`.slice(0, 10_000),
      inquiry_message: long("INQUIRY", 6000),
      calls: {
        discovery: {
          summary: {
            background: long("BG", 4000),
            event: long("EV", 4000),
            priorities: long("PR", 4000),
            logistics: long("LOG", 4000),
            actions: long("ACT", 4000),
          },
        },
      },
      questionnaire_snapshot: JSON.stringify({ gettingReady: long("Q", 9000), timeline: long("T", 9000) }),
      documents: [
        { id: "inv-w", type: "invoice", label: "Retainer", url: "https://pay.example.com/w", uploadedBy: "julian" },
        // A link over 300 characters is offered as a marker, its address
        // never entering the prompt.
        { id: "prop-w", type: "proposal", label: "Proposal", url: `https://docs.example.com/${"p".repeat(1000)}`, uploadedBy: "julian" },
      ],
      payment_method: "zelle",
      add_ons: longestAddOns,
    });
    for (let i = 0; i < 9; i++) {
      await addMessage(p.id, {
        direction: i % 2 ? "out" : "in",
        body: long(`M${i}`, 3000),
        bodyHtml: `<p>${htmlSentinel}</p>`,
        sentAt: new Date(Date.now() - (10 - i) * 60_000).toISOString(),
      });
    }
    // Another client's sent mail over 900 characters, for the voice samples.
    const other = await newProject(adminRequest, "Draft voice source");
    for (let i = 0; i < 3; i++) await addMessage(other.id, { direction: "out", toAddr: other.email, body: long(`voice${i}`, 2000) });

    const probes = (await fakes.calls("ai")).length;
    await fakes.script({ tooLarge: ["openai/gpt-oss-120b"], replies: ["Subject: A note\n\nHi,\n\nThanks for the details.\n\nJulian"] });
    // The recap is the longest template, and reads every part of the call.
    const res = await adminRequest.post("/api/admin/draft-email", {
      data: { projectId: p.id, templateId: "discovery-recap", instructions: steer },
    });
    expect((await res.json()).drafted).toBe(true);

    const tried = (await fakes.calls("ai")).slice(probes).filter((c) => c.path === "/chat/completions");
    expect(tried.map((c) => [c.body?.model, c.body?.max_tokens])).toEqual([
      ["openai/gpt-oss-120b", 2300],
      ["qwen/qwen3-32b", 800],
    ]);
    // The whole request, the system prompt included.
    for (const call of tried) {
      const messages = (call.body?.messages ?? []) as { content: string }[];
      const size = messages.reduce((n, m) => n + m.content.length, 0);
      expect(size).toBeLessThanOrEqual(17_800);
      const sent = messages.map((m) => m.content).join("\n");
      // The link-N cap is full, and nothing past it is offered.
      expect(sent).toContain("[[link-8]]");
      expect(sent).not.toContain("[[link-9]]");
      for (const address of [...steerLinks, ...planLinks]) expect(sent, address).not.toContain(address);
      // The long proposal link is there as its marker.
      expect(sent).toContain("[[proposal]]");
      expect(sent).not.toContain("docs.example.com");
      expect(sent).not.toContain(htmlSentinel);
      // The add-ons as whole lines, the rest counted in brackets that hold
      // the send, and in the guide alone.
      expect(sent).toMatch(/With these added:\n(- Add-on \d+ x+, \$\d+ y+\n)+- \[\d+ more add-ons\]\n/);
      expect(sent).not.toContain("- Add-ons:");
    }

    // The same project in a booking of three sessions with every payment it
    // can hold, each with a name as long as one can be: its contract email
    // lists them, whole lines as far as they fit and the rest counted in
    // brackets, a detail to fill in that holds the send.
    const more = [];
    for (const serviceType of ["engagements-couples", "maternity"]) {
      more.push(await newProject(adminRequest, `Draft worst case ${serviceType}`, { email: p.email, serviceType }));
    }
    const booking = await newBooking(adminRequest, [p, ...more], `E2E worst case booking ${Date.now()}`);
    const addedAt = new Date().toISOString();
    await bookingMoney(booking, {
      contract_url: "https://square.example.com/contract",
      payments: Array.from({ length: 24 }, (_, i) => ({
        id: `worst-${i}`,
        kind: i ? ("payment" as const) : ("retainer" as const),
        label: `Payment ${i} `.padEnd(80, "x"),
        amountCents: 99_999_999,
        dueAt: "2099-09-25",
        url: `https://square.example.com/${i}`,
        addedAt,
      })),
      plan: "total",
      package_name: "Platinum",
      total_cents: 99_999_999,
      credit_cents: 99_999_999,
      credit_note: "n".repeat(500),
    });
    const before = (await fakes.calls("ai")).length;
    await fakes.script({ tooLarge: ["openai/gpt-oss-120b"], replies: ["Subject: A note\n\nHi,\n\nThanks for the details.\n\nJulian"] });
    const booked = await adminRequest.post("/api/admin/draft-email", {
      data: { projectId: p.id, templateId: "contract-deposit", instructions: steer },
    });
    expect((await booked.json()).drafted).toBe(true);
    const asked = (await fakes.calls("ai")).slice(before).filter((c) => c.path === "/chat/completions");
    expect(asked).toHaveLength(2);
    for (const call of asked) {
      const messages = (call.body?.messages ?? []) as { content: string }[];
      expect(messages.reduce((n, m) => n + m.content.length, 0)).toBeLessThanOrEqual(17_800);
      const sent = messages.map((m) => m.content).join("\n");
      expect(sent).toMatch(/After the retainer, that leaves:\n(- Payment \d+ x+: \$999,999\.99, due September 25, 2099\n)+- \[\d+ more payments\]\n/);
      expect(sent).not.toContain("square.example.com");
      expect(sent).toContain("- Booking total: $999,999.99");
      // However full, it keeps some of one example, and the conversation.
      expect(sent).toContain("<example 1>");
      expect(sent).toMatch(/M7 a long line of text/);
      // This template lists none, so they're a fact, whole ones and a count.
      expect(sent).toMatch(/- Add-ons: (Add-on \d+ x+ \(\$\d+ y+\); )+and \d+ more\n/);
      expect(sent).not.toContain("nnnnn");
    }

    // The booking's recap, the longest of all: every session's add-ons, each
    // naming its session, still whole lines and a count.
    for (const other of more) await patchProject(other.id, { add_ons: longestAddOns });
    const beforeRecap = (await fakes.calls("ai")).length;
    await fakes.script({ tooLarge: ["openai/gpt-oss-120b"], replies: ["Subject: A note\n\nHi,\n\nThanks for the details.\n\nJulian"] });
    const recap = await adminRequest.post("/api/admin/draft-email", {
      data: { projectId: p.id, templateId: "discovery-recap", instructions: steer },
    });
    expect((await recap.json()).drafted).toBe(true);
    const recapped = (await fakes.calls("ai")).slice(beforeRecap).filter((c) => c.path === "/chat/completions");
    expect(recapped).toHaveLength(2);
    for (const call of recapped) {
      const messages = (call.body?.messages ?? []) as { content: string }[];
      expect(messages.reduce((n, m) => n + m.content.length, 0)).toBeLessThanOrEqual(17_800);
      expect(messages.map((m) => m.content).join("\n")).toMatch(
        /With these added:\n(- Add-on \d+ x+, \$\d+ y+ \([^)\n]+\)\n)+- \[\d+ more add-ons\]\n/,
      );
    }
  });

  // The thread summary's largest first request (/api/admin/ai), here for the
  // same reason as the drafter's above: it needs the daily run's models.
  test("the thread summary's worst-case first request fits the provider's per-minute limit on both models, with no message HTML in it", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    test.slow();
    await runCron(request); // main openai/gpt-oss-120b, fallback qwen/qwen3-32b
    const p = await newProject(adminRequest, "Summary worst case");
    const long = (tag: string, n: number) => `${tag} ${"a long line of text ".repeat(Math.ceil(n / 20))}`.slice(0, n);
    const day = (n: number) => new Date(Date.now() - (200 - n) * 60 * 60_000).toISOString();
    // A body_html no prompt may hold: the summary reads every message's text.
    const htmlSentinel = `BODYHTMLSENTINEL${Date.now()}`;
    await patchProject(p.id, {
      inquiry_message: long("INQUIRY", 6000),
      calls: {
        discovery: {
          summary: {
            background: long("BG", 4000),
            event: long("EV", 4000),
            priorities: long("PR", 4000),
            logistics: long("LOG", 4000),
            actions: long("ACT", 4000),
          },
        },
      },
      add_ons: longestAddOns,
      // Many shared files, each an event the prompt lists.
      documents: Array.from({ length: 30 }, (_, i) => ({
        id: `doc-${i}`,
        type: "other",
        label: long(`FILE${i}`, 120),
        url: `https://files.example.com/${i}`,
        uploadedBy: "julian",
        uploadedAt: day(i),
      })),
    });
    for (let start = 0; start < 60; start += 10) {
      await Promise.all(
        Array.from({ length: 10 }, (_, k) => {
          const i = start + k;
          return addMessage(p.id, {
            direction: i % 2 ? "out" : "in",
            body: long(`ROW${i}`, 3000),
            bodyHtml: `<p>${htmlSentinel}</p>`,
            sentAt: day(100 + i),
          });
        }),
      );
    }

    const probes = (await fakes.calls("ai")).length;
    const answer = JSON.stringify({ standing: "A long thread.", decided: [], openQuestions: [], waitingOnJulian: [], keyFacts: [] });
    await fakes.script({ tooLarge: ["openai/gpt-oss-120b"], replies: [answer] });
    const res = await adminRequest.post("/api/admin/ai", { data: { projectId: p.id, kind: "thread-summary" } });
    expect(res.status(), await res.text()).toBe(200);

    const tried = (await fakes.calls("ai")).slice(probes).filter((c) => c.path === "/chat/completions");
    expect(tried.map((c) => c.body?.model)).toEqual(["openai/gpt-oss-120b", "qwen/qwen3-32b"]);
    // The whole request, the system prompt included, and never a row's HTML.
    for (const call of tried) {
      const messages = (call.body?.messages ?? []) as { content: string }[];
      const size = messages.reduce((n, m) => n + m.content.length, 0);
      expect(size).toBeLessThanOrEqual(17_800);
      expect(messages.map((m) => m.content).join("\n")).not.toContain(htmlSentinel);
    }
    // Rows were left out to fit, and the saved summary says how many.
    const saved = (await res.json()).saved as { through: { count: number; left: number } };
    expect(saved.through.count).toBe(60);
    expect(saved.through.left).toBeGreaterThan(0);
  });

  test("when every model is rate-limited the request says so rather than re-choosing", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    await runCron(request);
    await fakes.script({ rateLimited: ["openai/gpt-oss-120b", "qwen/qwen3-32b"] });
    const res = await draftPost(adminRequest);
    expect(res.status()).toBe(502);
  });
});

// An alert about a client's reply joins the conversation in the owner's
// Gmail, and later mail threads under it by its Message-ID; a site send's
// own Message-ID does the same in the couple's mailboxes. Resend names those
// ids on the delivery events, and its get never does; when no event brought
// one, the daily check's walk of Resend's list, whose rows carry them, fills
// it in, once: on a site send from Julian's address still without one, and
// on the message an alert from the last 30 days was about. An id the list
// doesn't name yet waits for the next day.
test.describe("the Message-IDs no event brought", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  test("an alert's and a site send's Message-ID are filled in from Resend's list, once, and Resend's get is never asked for them", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const reply = await receive(adminRequest, fakes, p, {
      from: `Avery Lane <${p.email}>`,
      text: "Thursday works.",
      authentication: VERIFIED,
    });
    const key = receivedKey(p.id, String(reply.message_id));
    const alert = sentTo(await fakes.calls("resend"), OWNER).find((c) =>
      String(c.headers["idempotency-key"] ?? "").startsWith("alert-"),
    );
    const alertId = String(responseId(alert) ?? "");
    expect(alertId).toBeTruthy();
    expect(await readMessageByKey(key, "owner_resend_id, owner_message_id")).toEqual({
      owner_resend_id: alertId,
      owner_message_id: null,
    });
    // The opening send, whose email.sent never came.
    const opening = (await readMessages(p.id, "id, resend_id, message_id")).find((r) => r.resend_id === p.resendId);
    expect(opening?.message_id).toBeNull();
    const openingId = async () => (await readMessage(String(opening!.id), "message_id"))?.message_id;
    // An alert Resend has no record of: its list never names it.
    const goneId = `fake-email-gone-${Date.now()}`;
    const gone = await addMessage(p.id, { direction: "in", body: "An older reply.", ownerResendId: goneId });
    const ownerId = async () => (await readMessageByKey(key, "owner_message_id"))?.owner_message_id;

    // The list names no Message-ID for them yet: nothing filled.
    const first = await runCron(request);
    expect(first.ownerIds).toBe(0);
    expect(await ownerId()).toBeNull();
    expect(await openingId()).toBeNull();

    await fakes.script({ messageIds: true });
    const second = await runCron(request);
    expect(second.ownerIds).toBe(1);
    expect(await ownerId()).toBe(`<${alertId}@fake-resend.test>`);
    expect(await openingId()).toBe(`<${p.resendId}@fake-resend.test>`);

    // The next run leaves them as they are.
    const third = await runCron(request);
    expect(third.ownerIds).toBe(0);
    expect(await ownerId()).toBe(`<${alertId}@fake-resend.test>`);
    expect(await openingId()).toBe(`<${p.resendId}@fake-resend.test>`);

    // The alert Resend can't find stays empty, and none of them was ever read
    // with Resend's get; the runs still answered in full.
    expect(await readMessage(gone, "owner_resend_id, owner_message_id")).toEqual({
      owner_resend_id: goneId,
      owner_message_id: null,
    });
    expect(readsOf(await fakes.calls("resend"), [alertId, p.resendId, goneId])).toEqual([]);
    for (const run of [first, second, third]) {
      expect(run.ok).toBe(true);
      expect(typeof run.settled).toBe("number");
      expect(run.gmail).toBe(0);
    }
  });
});

// The delivery check: a site send still at "sent" after two days (and within
// the 30 days Resend keeps it) is settled from Resend's last_event, which the
// fake answers per email id (script.lastEvents, "delivered" otherwise). On a
// send with several recipients, or a Compose send (the owner's Bcc copy makes
// two), last_event stands for the whole email, so it never sets a bounce or a
// suppression: those leave the row at sent, which counts as gone, with a note
// added once. A send to one recipient takes the event as its status, as
// before, and no event the check reads clears a note the row already has.
// Each row is moved just past the check's line (48 hours and 5 minutes ago)
// so it is among the newest the check reads in the shared store, and each is
// asserted on, never the run's `settled` count.
test.describe("the daily delivery check", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  const pastTheLine = () => new Date(Date.now() - (48 * 60 + 5) * 60_000).toISOString();

  // A request's own address, so a test that sends many times stays under the
  // routes' limits when it's run again on a server that's still up.
  const freshIp = () => `10.252.${Math.floor(Math.random() * 250)}.${2 + Math.floor(Math.random() * 250)}`;

  type Row = { id: string; resend_id: string; kind: string; status: string; to_addr: unknown; cc_addr: unknown };
  const SENT_ROW = "id, resend_id, kind, status, to_addr, cc_addr";

  // A Compose send on a fresh project, To the client (and the partner, Cc the
  // list, when given), and its row on the thread.
  async function composed(adminRequest: APIRequestContext, tag: string, people: PeopleSeed = {}) {
    const p = await newProject(adminRequest, `Daily ${tag}`, people);
    const res = await adminRequest.post("/api/admin/send-email", {
      headers: { "x-forwarded-for": freshIp() },
      data: { projectId: p.id, subject: "Your wedding", body: "Hi,\n\nA quick note.\n\nJulian" },
    });
    expect(res.status(), await res.text()).toBe(200);
    const resendId = String((await res.json()).id);
    const row = (await readMessages(p.id, SENT_ROW)).find((r) => r.resend_id === resendId) as Row | undefined;
    expect(row, `no row for ${resendId}`).toBeTruthy();
    return { p, resendId, row: row! };
  }

  // An inquiry's confirmation on a fresh project: a site send to the client
  // alone that isn't a Compose send, and its row on the thread.
  async function confirmed(adminRequest: APIRequestContext, request: APIRequestContext, tag: string) {
    const p = await newProject(adminRequest, `Daily ${tag}`);
    const res = await request.post("/api/inquire", {
      headers: { "x-forwarded-for": freshIp() },
      data: { name: p.name, email: p.email, service: "weddings", project: p.id, message: "Is our date still open?" },
    });
    expect(res.status()).toBe(200);
    const row = (await readMessages(p.id, SENT_ROW)).find((r) => r.kind === "confirmation") as Row | undefined;
    expect(row, "no confirmation row").toBeTruthy();
    expect(row!.resend_id).toBeTruthy();
    return { p, resendId: String(row!.resend_id), row: row! };
  }

  const settledAs = (id: string) => readMessage(id, "status, status_detail");
  const asked = async (fakes: Pick<Fakes, "calls">, id: string) =>
    (await fakes.calls("resend")).filter((c) => c.method === "GET" && c.path === `/emails/${id}`).map((c) => c.status);

  // When the owner last wrote on a project, as the board reads it.
  async function lastOutAt(projectId: string): Promise<string | null> {
    const db = testStore();
    if (!db) throw new Error("The test store isn't configured (.env.test).");
    const { data, error } = await db
      .from("client_last_contact")
      .select("last_out_at")
      .eq("project_id", projectId)
      .maybeSingle();
    if (error) throw new Error(`Reading the last contact failed: ${error.message}`);
    return (data?.last_out_at as string | null | undefined) ?? null;
  }

  test("a send to the client and the partner, with a Cc, that Resend reads as bounced stays sent with one note and still counts as Julian writing", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const partner = stampedAddress("partner");
    const planner = stampedAddress("planner");
    const { p, resendId, row } = await composed(adminRequest, "bounced", {
      partner: { email: partner, name: "Sam Lane" },
      cc: [planner],
    });
    expect(recipientsOf(row.to_addr)).toEqual([p.email, partner]);
    expect(recipientsOf(row.cc_addr)).toEqual([planner]);
    const sentAt = pastTheLine();
    await patchMessage(row.id, { sent_at: sentAt });
    await fakes.script({ lastEvents: { [resendId]: "bounced" } });

    await runCron(request);
    expect(await asked(fakes, resendId)).toEqual([200]);
    expect(await settledAs(row.id)).toEqual({ status: "sent", status_detail: "Didn't reach one of its recipients." });
    // The next run asks again and adds nothing.
    await runCron(request);
    expect(await asked(fakes, resendId)).toEqual([200, 200]);
    expect(await settledAs(row.id)).toEqual({ status: "sent", status_detail: "Didn't reach one of its recipients." });
    // Left at sent, it still went: the board counts it as Julian writing.
    const last = await lastOutAt(p.id);
    expect(last).toBeTruthy();
    expect(Date.parse(String(last))).toBe(Date.parse(sentAt));
  });

  test("on a send with several recipients or a Compose send, Resend's last event settles the row but never as a bounce or a suppression", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const several = (tag: string) =>
      composed(adminRequest, tag, {
        partner: { email: stampedAddress(`${tag} partner`), name: "Sam Lane" },
        cc: [stampedAddress(`${tag} planner`)],
      });
    const cases = [
      { event: "complained", send: await several("complained"), status: "delivered", detail: "One of its recipients marked it as spam." },
      { event: "delivered", send: await several("delivered"), status: "delivered", detail: null },
      { event: "opened", send: await several("opened"), status: "delivered", detail: null },
      { event: "failed", send: await several("failed"), status: "failed", detail: null },
      { event: "suppressed", send: await several("suppressed"), status: "sent", detail: "Didn't reach one of its recipients." },
      { event: "delivery_delayed", send: await several("delayed"), status: "delayed", detail: null },
      // To the client alone: the owner's Bcc copy makes two recipients.
      { event: "bounced", send: await composed(adminRequest, "compose alone"), status: "sent", detail: "Didn't reach one of its recipients." },
    ];
    for (const c of cases) await patchMessage(c.send.row.id, { sent_at: pastTheLine() });
    await fakes.script({ lastEvents: Object.fromEntries(cases.map((c) => [c.send.resendId, c.event])) });

    await runCron(request);
    for (const c of cases) {
      expect(await asked(fakes, c.send.resendId), c.event).toEqual([200]);
      expect(await settledAs(c.send.row.id), c.event).toEqual({ status: c.status, status_detail: c.detail });
    }
  });

  test("a send to one recipient that isn't a Compose send still takes Resend's last event as its status, and keeps its note", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const bounced = await confirmed(adminRequest, request, "one bounced");
    const delivered = await confirmed(adminRequest, request, "one delivered");
    for (const c of [bounced, delivered]) {
      expect(recipientsOf(c.row.to_addr)).toEqual([c.p.email]);
      expect(recipientsOf(c.row.cc_addr)).toEqual([]);
    }
    const note = "Resend reported a delay earlier.";
    await patchMessage(bounced.row.id, { sent_at: pastTheLine() });
    await patchMessage(delivered.row.id, { sent_at: pastTheLine(), status_detail: note });
    await fakes.script({ lastEvents: { [bounced.resendId]: "bounced", [delivered.resendId]: "delivered" } });

    await runCron(request);
    expect(await settledAs(bounced.row.id)).toEqual({ status: "bounced", status_detail: null });
    expect(await settledAs(delivered.row.id)).toEqual({ status: "delivered", status_detail: note });
  });

  test("on a send with several recipients, a note the row already has stays when the check settles it", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const people = (tag: string) => ({
      partner: { email: stampedAddress(`${tag} partner`), name: "Sam Lane" },
      cc: [stampedAddress(`${tag} planner`)],
    });
    const delivered = await composed(adminRequest, "kept delivered", people("kept delivered"));
    const bounced = await composed(adminRequest, "kept bounced", people("kept bounced"));
    // A note from an earlier delivery event, naming the Cc address.
    const noteFor = (send: typeof delivered) => `Didn't reach ${recipientsOf(send.row.cc_addr)[0]}: Mailbox full.`;
    for (const send of [delivered, bounced]) {
      await patchMessage(send.row.id, { sent_at: pastTheLine(), status_detail: noteFor(send) });
    }
    await fakes.script({ lastEvents: { [delivered.resendId]: "delivered", [bounced.resendId]: "bounced" } });

    await runCron(request);
    expect(await settledAs(delivered.row.id)).toEqual({ status: "delivered", status_detail: noteFor(delivered) });
    expect(await settledAs(bounced.row.id)).toEqual({
      status: "sent",
      status_detail: `${noteFor(bounced)} Didn't reach one of its recipients.`,
    });
  });

  test("a send older than the 30 days Resend keeps it isn't asked about, and stays as it is", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const old = await composed(adminRequest, "past the window");
    const recent = await composed(adminRequest, "within the window");
    await patchMessage(old.row.id, { sent_at: new Date(Date.now() - 31 * 86_400_000).toISOString() });
    await patchMessage(recent.row.id, { sent_at: pastTheLine() });
    await fakes.script({ lastEvents: { [old.resendId]: "delivered", [recent.resendId]: "delivered" } });

    await runCron(request);
    expect(await asked(fakes, old.resendId)).toEqual([]);
    expect((await settledAs(old.row.id))?.status).toBe("sent");
    // The one inside the window is asked about and settled on the same run.
    expect(await asked(fakes, recent.resendId)).toEqual([200]);
    expect((await settledAs(recent.row.id))?.status).toBe("delivered");
  });

  test("a gmail row still at sent is settled copy by copy: one delivered copy settles it, a copy that didn't arrive adds the note once, and Julian's own copy changes nothing", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "daily gmail settle");
    const venue = stampedAddress("daily settle venue", "venue.test");
    // A gmail row as the webhook files one (its copies' ids, its recipients
    // without Julian's own address), whose events never came, sent just
    // past the check's line.
    const filed = async (subject: string, recipients: string[]) => {
      const sent = gmail(subject);
      const copies = await gmailSend(fakes, sent, recipients);
      const id = await addMessage(p.id, {
        direction: "out",
        kind: "gmail",
        status: "sent",
        fromAddr: GMAIL_FROM,
        toAddr: recipients.filter((r) => r !== JULIAN).join(", "),
        subject,
        sentAt: pastTheLine(),
        idempotencyKey: gmailKey(sent.gmailId),
        ownerMessageId: sent.gmailId,
        messageId: copies[0].messageId,
      });
      await patchMessage(id, { copy_resend_ids: copies.map((c) => c.id), copy_message_ids: copies.map((c) => c.messageId) });
      return { id, copies: copies.map((c) => c.id) };
    };
    const mixed = await filed("Delivered and bounced", [p.email, venue]);
    const late = await filed("Delivered late", [p.email]);
    const own = await filed("Bounced, with Julian's copy delivered", [p.email, JULIAN]);
    await fakes.script({
      lastEvents: {
        [mixed.copies[0]]: "delivered",
        [mixed.copies[1]]: "bounced",
        [late.copies[0]]: "delivered",
        [own.copies[0]]: "bounced",
        [own.copies[1]]: "delivered",
      },
    });

    await runCron(request);
    expect(await settledAs(mixed.id)).toEqual({ status: "delivered", status_detail: "Didn't reach one of its recipients." });
    expect(await settledAs(late.id)).toEqual({ status: "delivered", status_detail: null });
    expect(await settledAs(own.id)).toEqual({ status: "sent", status_detail: "Didn't reach one of its recipients." });
    // Each copy was asked about once, and no alert went: the delivery check
    // only settles.
    const calls = await fakes.calls("resend");
    for (const id of [...mixed.copies, ...late.copies, ...own.copies]) expect(await asked(fakes, id), id).toEqual([200]);
    expect(deliveryAlerts(calls)).toEqual([]);

    // The next run asks about the one still at sent again, and adds nothing.
    await runCron(request);
    expect(await settledAs(own.id)).toEqual({ status: "sent", status_detail: "Didn't reach one of its recipients." });
    expect(await asked(fakes, mixed.copies[0])).toEqual([200]);
  });
});

// The daily Gmail check: Julian's mail from Gmail as julian@ that no webhook
// filed. Resend's list is walked newest first back to an hour before the last
// complete pass (at least two days, at most 30), Julian's rows grouped into
// their Gmail emails and the store read for the ones a row holds; a copy is
// read (its get) only when its email isn't all held, didn't go to a reply+
// or log+ address, and went to someone on a project. What it files or adds
// has each copy's last_event applied as its event would be. Each test writes
// the marker (app_settings "gmail-filing") first: one from an hour ago, so
// the run looks back two days, unless the test says otherwise. Emails are
// backdated with script.createdAt. The run's JSON counts the rows filed
// (`gmail`).
test.describe("the daily Gmail check", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  const MARKER = "gmail-filing";
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

  test.beforeEach(async () => {
    await putSetting(MARKER, { passStartedAt: ago(HOUR) });
  });

  // Steers what Fakes.script doesn't name: script.failingGets (emails whose
  // every get answers 500) and script.emailListFailures (lists that do).
  async function scriptFake(script: { failingGets?: string[]; emailListFailures?: number }) {
    const res = await fetch(`${FAKE_PROVIDERS_URL}/__script`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(script),
    });
    expect(res.ok).toBe(true);
  }

  // The fake Resend's calls from `from` on (a count taken before a run).
  const callsSince = async (fakes: Pick<Fakes, "calls">, from: number) => (await fakes.calls("resend")).slice(from);
  const lists = (calls: FakeCall[]) => calls.filter((c) => c.method === "GET" && c.path === "/emails");
  const marker = async () => (await readSetting(MARKER)) as { passStartedAt?: string } | null;

  test("a Gmail send to the client and a venue from yesterday whose webhooks never came is one row with both copies", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "daily gmail missed");
    const venue = stampedAddress("daily gmail venue", "venue.test");
    const sent = gmail("Your timeline");
    const copies = await gmailSend(fakes, sent, [p.email, venue]);
    const at = ago(DAY);
    await fakes.script({ messageIds: true, createdAt: Object.fromEntries(copies.map((c) => [c.id, at])) });

    const before = (await fakes.calls("resend")).length;
    expect((await runCron(request)).gmail).toBe(1);
    const row = await gmailRow(sent.gmailId);
    expect(row).toMatchObject({
      project_id: p.id,
      direction: "out",
      kind: "gmail",
      status: "delivered",
      resend_id: null,
      owner_message_id: sent.gmailId,
      from_addr: GMAIL_FROM,
      subject: "Your timeline",
      body_text: "Your timeline, from Gmail.",
    });
    expect(Date.parse(String(row?.sent_at))).toBe(Date.parse(at));
    expect(recipientsOf(row?.to_addr).sort()).toEqual([p.email, venue].sort());
    expect([...(row?.copy_resend_ids as string[])].sort()).toEqual(copies.map((c) => c.id).sort());
    expect([...(row?.copy_message_ids as string[])].sort()).toEqual(copies.map((c) => `<${c.id}@fake-resend.test>`).sort());
    expect(copies.map((c) => `<${c.id}@fake-resend.test>`)).toContain(row?.message_id);
    // Each copy was read once, and a second run reads and files nothing.
    expect(readsOf(await callsSince(fakes, before), copies.map((c) => c.id))).toHaveLength(2);
    const again = (await fakes.calls("resend")).length;
    expect((await runCron(request)).gmail).toBe(0);
    expect(readsOf(await callsSince(fakes, again), copies.map((c) => c.id))).toEqual([]);
  });

  test("a copy to a venue that its webhook didn't file, beside the client's that it did, is added to the row", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "daily gmail venue added");
    const venue = stampedAddress("daily venue added", "venue.test");
    const sent = gmail("Load-in times");
    const [toVenue, toClient] = await gmailSend(fakes, sent, [venue, p.email]);
    await postWebhook(adminRequest, gmailSentEvent(toVenue));
    await postWebhook(adminRequest, gmailSentEvent(toClient));
    expect(await gmailRow(sent.gmailId)).toMatchObject({ to_addr: p.email, copy_resend_ids: [toClient.id] });
    await fakes.script({ messageIds: true });

    const before = (await fakes.calls("resend")).length;
    expect((await runCron(request)).gmail).toBe(0);
    const row = await gmailRow(sent.gmailId);
    expect(recipientsOf(row?.to_addr)).toEqual([p.email, venue]);
    expect(row?.copy_resend_ids).toEqual([toClient.id, toVenue.id]);
    expect(row?.copy_message_ids).toEqual([toClient.messageId, `<${toVenue.id}@fake-resend.test>`]);
    // Only the venue's copy was read: the client's is held.
    expect(readsOf(await callsSince(fakes, before), [toVenue.id, toClient.id]).map((c) => c.path)).toEqual([
      `/emails/${toVenue.id}`,
    ]);
  });

  test("a copy on the second page is found, and the walk stops at the first email older than its window", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    test.slow();
    // A marker from yesterday: the window is the last two days.
    await putSetting(MARKER, { passStartedAt: ago(DAY) });
    const p = await newProject(adminRequest, "daily gmail second page");
    const found = gmail("Found on the second page");
    const [candidate] = await gmailSend(fakes, found, [p.email]);
    // 120 newer emails from the alerts sender put it on the second page.
    const notice = (subject: string) => fakes.sent({ from: `Studio <${ALERTS}>`, to: [OWNER], subject, text: "A notice." });
    await Promise.all(Array.from({ length: 120 }, (_, i) => notice(`Newer notice ${i}`)));
    // 100 emails from three days ago behind it, a Gmail copy to the client
    // among them.
    const old = gmail("Too old to read");
    const [oldCopy] = await gmailSend(fakes, old, [p.email]);
    const older = await Promise.all(Array.from({ length: 99 }, (_, i) => notice(`Older notice ${i}`)));
    await fakes.script({ createdAt: Object.fromEntries([oldCopy.id, ...older].map((id) => [id, ago(3 * DAY)])) });

    const before = (await fakes.calls("resend")).length;
    expect((await runCron(request)).gmail).toBe(1);
    expect(await gmailRow(found.gmailId, "project_id, copy_resend_ids")).toEqual({
      project_id: p.id,
      copy_resend_ids: [candidate.id],
    });
    expect(await gmailRow(old.gmailId)).toBeNull();
    const calls = await callsSince(fakes, before);
    // Two pages: the second, after the first's last email, has more behind
    // it, but the walk stopped at the first older email on it.
    const pages = lists(calls);
    expect(pages.map((c) => c.query.limit)).toEqual(["100", "100"]);
    const first = pages[0].response as { data: { id: string }[]; has_more: boolean };
    expect(first.has_more).toBe(true);
    expect(pages[1].query.after).toBe(first.data.at(-1)?.id);
    expect((pages[1].response as { has_more: boolean }).has_more).toBe(true);
    expect(readsOf(calls, [candidate.id, oldCopy.id]).map((c) => c.path)).toEqual([`/emails/${candidate.id}`]);
    // A complete pass moves the marker.
    expect(Date.parse(String((await marker())?.passStartedAt))).toBeGreaterThan(Date.now() - 10 * MINUTE);
  });

  test("a full page of julian@ copies none of which is filed is read in one pass, and only the ones to someone on a project are read and filed", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    test.slow();
    const partner = stampedAddress("daily full page partner");
    const planner = stampedAddress("daily full page planner");
    const client = await newProject(adminRequest, "daily full page client");
    const partnered = await newProject(adminRequest, "daily full page partnered", { partner: { email: partner } });
    const listed = await newProject(adminRequest, "daily full page listed", { cc: [planner] });
    const strangers = [
      stampedAddress("daily florist", "florist.test"),
      stampedAddress("daily caterer", "caterer.test"),
      stampedAddress("daily friend", "friend.test"),
    ];
    // 97 Gmail emails to people on no project, each its own subject, then
    // three to the client, a partner and someone on a Cc list.
    const toStrangers = (
      await Promise.all(Array.from({ length: 97 }, (_, i) => gmailSend(fakes, gmail(`Vendor note ${i}`), [strangers[i % 3]])))
    ).flat();
    const matched = [
      { sent: gmail("For the client"), to: client.email, project: client.id },
      { sent: gmail("For the partner"), to: partner, project: partnered.id },
      { sent: gmail("For the planner"), to: planner, project: listed.id },
    ];
    const matchedCopies = [];
    for (const m of matched) matchedCopies.push(...(await gmailSend(fakes, m.sent, [m.to])));

    const before = (await fakes.calls("resend")).length;
    expect((await runCron(request)).gmail).toBe(3);
    for (const m of matched) expect((await gmailRow(m.sent.gmailId, "project_id"))?.project_id, m.to).toBe(m.project);
    const calls = await callsSince(fakes, before);
    expect(readsOf(calls, toStrangers.map((c) => c.id))).toEqual([]);
    expect(readsOf(calls, matchedCopies.map((c) => c.id))).toHaveLength(3);
  });

  test("a tagged site send whose row never saved is read and not filed; a reply-all filed through reply+ is never read or filed again", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const partner = stampedAddress("daily reply-all partner");
    const p = await startThread(adminRequest, fakes, { partner: { email: partner } });
    // A Compose send whose row failed to save: tagged, no Gmail id.
    const lost = await fakes.sent({
      from: GMAIL_FROM,
      to: [p.email],
      subject: "Your gallery",
      text: "A site send.",
      tags: [{ name: "sent_by", value: "site" }],
    });
    // A reply-all from Gmail to reply+, the client and the partner, filed
    // through reply+ before the daily check ran.
    const replyAll = gmail("Re: Opening note");
    const copies = await gmailSend(fakes, replyAll, [p.replyAddress, p.email, partner]);
    await addMessage(p.id, {
      direction: "out",
      kind: "imported",
      status: "sent",
      fromAddr: GMAIL_FROM,
      toAddr: p.replyAddress,
      ccAddr: `${p.email}, ${partner}`,
      subject: replyAll.subject,
      idempotencyKey: receivedKey(p.id, freshMessageId("filed")),
    });
    const rowsBefore = await readMessages(p.id, "id");

    const before = (await fakes.calls("resend")).length;
    expect((await runCron(request)).gmail).toBe(0);
    const calls = await callsSince(fakes, before);
    expect(readsOf(calls, [lost])).toHaveLength(1);
    expect(readsOf(calls, copies.map((c) => c.id))).toEqual([]);
    expect(await gmailRow(replyAll.gmailId)).toBeNull();
    expect(await readMessages(p.id, "id")).toHaveLength(rowsBefore.length);
  });

  test("a copy to the client alone that Resend reads as bounced is filed bounced, with one alert, and a second run sends none", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "daily gmail bounced");
    const sent = gmail("Did this reach you?");
    const [copy] = await gmailSend(fakes, sent, [p.email]);
    await fakes.script({ lastEvents: { [copy.id]: "bounced" } });

    expect((await runCron(request)).gmail).toBe(1);
    expect(await gmailRow(sent.gmailId, "project_id, status, status_detail, copy_resend_ids")).toEqual({
      project_id: p.id,
      status: "bounced",
      status_detail: `Didn't reach ${p.email}: it bounced.`,
      copy_resend_ids: [copy.id],
    });
    const alerts = deliveryAlerts(await fakes.calls("resend"));
    expect(alerts.map((c) => c.headers["idempotency-key"])).toEqual([`bounced-${copy.id}-${mailHash(p.email)}`]);
    expect(alerts.map((c) => c.body?.subject)).toEqual([`An email to ${p.email} bounced`]);

    expect((await runCron(request)).gmail).toBe(0);
    expect(deliveryAlerts(await fakes.calls("resend"))).toHaveLength(1);
  });

  test("Julian's own copy listed first never sets the row's status or Message-ID: the client's copy does", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "daily gmail own first");
    const sent = gmail("Did this reach you too?");
    const [toClient, toOwn] = await gmailSend(fakes, sent, [p.email, OWNER]);
    // Julian's own copy is the newer, so the list names it first. It was
    // delivered; the client's bounced.
    await fakes.script({
      messageIds: true,
      createdAt: { [toClient.id]: ago(DAY), [toOwn.id]: ago(DAY - MINUTE) },
      lastEvents: { [toClient.id]: "bounced", [toOwn.id]: "delivered" },
    });

    expect((await runCron(request)).gmail).toBe(1);
    expect(await gmailRow(sent.gmailId, "status, status_detail, message_id, to_addr, copy_resend_ids")).toEqual({
      status: "bounced",
      status_detail: `Didn't reach ${p.email}: it bounced.`,
      message_id: `<${toClient.id}@fake-resend.test>`,
      to_addr: p.email,
      copy_resend_ids: [toClient.id, toOwn.id],
    });
    expect(deliveryAlerts(await fakes.calls("resend")).map((c) => c.headers["idempotency-key"])).toEqual([
      `bounced-${toClient.id}-${mailHash(p.email)}`,
    ]);
  });

  test("automatic mail whose webhook never came is one dropped row from its get's headers, and a later run files nothing", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "daily gmail automatic");
    const sent = gmail("Out of office", { headers: { "Auto-Submitted": "auto-replied" } });
    const [copy] = await gmailSend(fakes, sent, [p.email]);
    // Another, filed by its webhook already.
    const filed = gmail("Away until Monday", { headers: { "Auto-Submitted": "auto-replied" } });
    const [filedCopy] = await gmailSend(fakes, filed, [p.email]);
    await postWebhook(adminRequest, gmailSentEvent(filedCopy));
    const dropped = { project_id: p.id, kind: "gmail", status: "dropped", status_detail: GMAIL_AUTOMATIC_DETAIL, copy_resend_ids: [] };
    const columns = "project_id, kind, status, status_detail, copy_resend_ids";
    expect(await gmailRow(filed.gmailId, columns)).toEqual(dropped);

    expect((await runCron(request)).gmail).toBe(1);
    expect(await gmailRow(sent.gmailId, columns)).toEqual(dropped);
    expect(await gmailRow(filed.gmailId, columns)).toEqual(dropped);
    expect(readsOf(await fakes.calls("resend"), [copy.id])).toHaveLength(1);

    expect((await runCron(request)).gmail).toBe(0);
    expect(await gmailRow(sent.gmailId, columns)).toEqual(dropped);
    expect(deliveryAlerts(await fakes.calls("resend"))).toEqual([]);
  });

  // How far back a run looks, by the marker: with none, the 30 days Resend
  // keeps; from yesterday, two days; 10 days old, 10 days and an hour. An
  // email just inside the window is filed, one just outside isn't, and the
  // complete pass moves the marker to when it began.
  for (const c of [
    { name: "with no marker", startedAgo: null, inside: 29 * DAY, outside: 31 * DAY },
    { name: "with a marker from yesterday", startedAgo: DAY, inside: 47 * HOUR, outside: 49 * HOUR },
    { name: "with a marker 10 days old", startedAgo: 10 * DAY, inside: 10 * DAY + 30 * MINUTE, outside: 10 * DAY + 2 * HOUR },
  ]) {
    test(`${c.name}, a run looks back as far as the marker says, and moves it`, async ({ adminRequest, request, fakes }) => {
      if (c.startedAgo === null) await clearSetting(MARKER);
      else await putSetting(MARKER, { passStartedAt: ago(c.startedAgo) });
      const p = await newProject(adminRequest, `daily gmail window ${c.name}`);
      const inside = gmail("Just inside the window");
      const outside = gmail("Just outside the window");
      const [inCopy] = await gmailSend(fakes, inside, [p.email]);
      const [outCopy] = await gmailSend(fakes, outside, [p.email]);
      await fakes.script({ createdAt: { [inCopy.id]: ago(c.inside), [outCopy.id]: ago(c.outside) } });

      const started = Date.now();
      expect((await runCron(request)).gmail).toBe(1);
      expect((await gmailRow(inside.gmailId, "project_id"))?.project_id).toBe(p.id);
      expect(await gmailRow(outside.gmailId)).toBeNull();
      expect(readsOf(await fakes.calls("resend"), [outCopy.id])).toEqual([]);
      const moved = Date.parse(String((await marker())?.passStartedAt));
      expect(moved).toBeGreaterThanOrEqual(started - 1000);
      expect(moved).toBeLessThanOrEqual(Date.now());
    });
  }

  test("when the list fails, the other stages still run and the marker stays; the next run files what it missed", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "daily gmail list down");
    const sent = gmail("While the list was down");
    await gmailSend(fakes, sent, [p.email]);
    const kept = await marker();
    // The list answers 500 to the first try and both retries.
    await scriptFake({ emailListFailures: 3 });

    const before = (await fakes.calls("resend")).length;
    const json = await runCron(request);
    expect(json).toMatchObject({ ok: true, gmail: 0, ownerIds: 0 });
    expect(typeof json.settled).toBe("number");
    expect(typeof json.morning).toBe("string");
    expect(lists(await callsSince(fakes, before)).map((c) => c.status)).toEqual([500, 500, 500]);
    expect(await gmailRow(sent.gmailId)).toBeNull();
    expect(await marker()).toEqual(kept);

    expect((await runCron(request)).gmail).toBe(1);
    expect((await gmailRow(sent.gmailId, "project_id"))?.project_id).toBe(p.id);
  });

  test("an email whose get keeps failing is skipped and holds the marker, the rest are filed, and a later run files it", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "daily gmail get down");
    const failing = gmail("The one that can't be read");
    const filing = gmail("The one that files");
    const [failingCopy] = await gmailSend(fakes, failing, [p.email]);
    await gmailSend(fakes, filing, [p.email]);
    await scriptFake({ failingGets: [failingCopy.id] });
    const kept = await marker();

    const before = (await fakes.calls("resend")).length;
    expect((await runCron(request)).gmail).toBe(1);
    expect((await gmailRow(filing.gmailId, "project_id"))?.project_id).toBe(p.id);
    expect(await gmailRow(failing.gmailId)).toBeNull();
    // Its get was tried, and tried again twice.
    expect(readsOf(await callsSince(fakes, before), [failingCopy.id]).map((c) => c.status)).toEqual([500, 500, 500]);
    expect(await marker()).toEqual(kept);

    await scriptFake({ failingGets: [] });
    expect((await runCron(request)).gmail).toBe(1);
    expect((await gmailRow(failing.gmailId, "project_id"))?.project_id).toBe(p.id);
    expect(await marker()).not.toEqual(kept);
  });

  test("a copy whose alert fails on every try still leaves the email's other copies applied, and holds the marker", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const partner = stampedAddress("daily gmail alert partner");
    const p = await newProject(adminRequest, "daily gmail alert down", { partner: { email: partner } });
    const sent = gmail("Did this reach you both?");
    // The partner's copy is the newer, so it is listed, and applied, first.
    const [toClient, toPartner] = await gmailSend(fakes, sent, [p.email, partner]);
    await fakes.script({
      lastEvents: { [toClient.id]: "bounced", [toPartner.id]: "bounced" },
      createdAt: { [toClient.id]: ago(DAY), [toPartner.id]: ago(DAY - MINUTE) },
    });
    const kept = await marker();

    // The first alert's send fails on all three tries.
    await fakes.script({ emailFailures: 3 });
    expect((await runCron(request)).gmail).toBe(1);
    const detail = String((await gmailRow(sent.gmailId, "status_detail"))?.status_detail);
    expect(detail).toContain(`Didn't reach ${partner}: it bounced.`);
    expect(detail).toContain(`Didn't reach ${p.email}: it bounced.`);
    const alerts = deliveryAlerts(await fakes.calls("resend"));
    expect(alerts.filter((c) => c.status === 200).map((c) => c.headers["idempotency-key"])).toEqual([
      `bounced-${toClient.id}-${mailHash(p.email)}`,
    ]);
    expect(alerts.filter((c) => c.status !== 200).map((c) => c.headers["idempotency-key"])).toEqual(
      Array(3).fill(`bounced-${toPartner.id}-${mailHash(partner)}`),
    );
    expect(await marker()).toEqual(kept);
  });
});

// The morning email: the Today list's rows, to the owner, once a studio day.
// The shared store holds other specs' projects too, so each test checks its
// own projects' rows, and the email's own consistency, rather than totals.
test.describe("the morning email", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  const claim = () => `morning-email:${studioToday()}`;
  const mornings = (calls: FakeCall[]) => ownerNotices(calls, /^Today, [A-Z][a-z]+ \d+: (1 thing needs|\d+ things need) you$/);
  const parts = (call: FakeCall) => call.body as { subject: string; text: string; html: string };

  test.beforeEach(async () => {
    await clearSetting(claim());
  });

  test("emails the owner the Today rows once, on the site's address, each link in its text part as a 'Label: url' line as before", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const today = studioToday();
    const stamp = Date.now();
    const due = await newProject(adminRequest, `Morning due-${stamp}`);
    await patchProject(due.id, { follow_up_at: today, follow_up_note: `Call back about the album ${stamp}` });
    // Proposals whose date holds ended: one marked handled, one snoozed past
    // today. Neither is a new inquiry, so neither has a row of its own.
    const ended = shiftDay(today, { days: -2 });
    const handled = await newProject(adminRequest, `Morning handled-${stamp}`);
    await patchProject(handled.id, {
      status: "proposal-sent",
      hold_until: ended,
      today_dismissed: { [`hold:${ended}`]: "handled" },
    });
    const snoozed = await newProject(adminRequest, `Morning snoozed-${stamp}`);
    await patchProject(snoozed.id, {
      status: "proposal-sent",
      hold_until: ended,
      today_dismissed: { [`hold:${ended}`]: shiftDay(today, { days: 3 }) },
    });
    await putSetting("morning-email:2000-01-01", true);

    expect((await runCron(request)).morning).toBe("sent");
    const sent = mornings(await fakes.calls("resend"));
    expect(sent).toHaveLength(1);
    const { subject, text, html } = parts(sent[0]);
    expect(subject.startsWith(`Today, ${formatHumanDate(today, { withYear: false })}: `)).toBe(true);

    // Both of the due project's rows, each with its link on the site's address.
    expect(text).toContain(`\nCall back about the album ${stamp} (due today)\nOpen: ${SITE_URL}/admin/projects/${due.id}\n`);
    expect(text).toContain(`\nDraft a reply: ${SITE_URL}/admin/projects/${due.id}?compose=inquiry-reply#compose\n`);
    expect(text).toContain(`E2E Morning due-${stamp}`);
    expect(html).toContain(`href="${SITE_URL}/admin/projects/${due.id}"`);
    expect(html).toContain(`E2E Morning due-${stamp}`);
    expect(html).toContain(`Call back about the album ${stamp}`);
    // Nothing of the handled or snoozed rows, and no client's address.
    for (const gone of [handled.id, snoozed.id, `Morning handled-${stamp}`, `Morning snoozed-${stamp}`]) {
      expect(text, gone).not.toContain(gone);
      expect(html, gone).not.toContain(gone);
    }
    for (const address of [due.email, handled.email, snoozed.email]) {
      expect(text, address).not.toContain(address);
      expect(html, address).not.toContain(address);
    }
    // One link per row the subject counts (the board's link and the footer's
    // have no project path).
    const count = Number(subject.match(/: (\d+) things? needs? you$/)?.[1]);
    expect(html.split(`href="${SITE_URL}/admin/projects/`).length - 1).toBe(count);
    expect(text).toContain(`Open the board: ${SITE_URL}/admin/projects`);

    expect(sent[0].headers?.["idempotency-key"]).toBe(`morning-email/${today}`);
    expect(await readSetting(claim())).toBe(true);
    expect(await readSetting("morning-email:2000-01-01")).toBeNull();

    // A second run the same day sends nothing more.
    expect((await runCron(request)).morning).toBe("already-sent");
    expect(mornings(await fakes.calls("resend"))).toHaveLength(1);
  });

  test("a failed send is reported, the job carries on, and a later run sends", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const stamp = Date.now();
    const p = await newProject(adminRequest, `Morning retry-${stamp}`);
    await patchProject(p.id, { follow_up_at: studioToday(), follow_up_note: `Send the timeline ${stamp}` });
    // Every try of the send fails: the first and two retries.
    await fakes.script({ emailFailures: 3 });
    expect(await runCron(request)).toMatchObject({ ok: true, morning: "failed" });
    expect(mornings(await fakes.calls("resend"))).toHaveLength(3);
    // The day was given back.
    expect(await readSetting(claim())).toBeNull();

    expect((await runCron(request)).morning).toBe("sent");
    const sent = mornings(await fakes.calls("resend"));
    expect(sent).toHaveLength(4);
    expect(parts(sent[3]).text).toContain(`Send the timeline ${stamp}`);
  });

  test("two runs at once send one email", async ({ adminRequest, request, fakes }) => {
    const p = await newProject(adminRequest, `Morning twice-${Date.now()}`);
    await patchProject(p.id, { follow_up_at: studioToday(), follow_up_note: "Confirm the venue" });
    const runs = await Promise.all([runCron(request), runCron(request)]);
    expect(runs.map((r) => r.morning).sort()).toEqual(["already-sent", "sent"]);
    expect(mornings(await fakes.calls("resend"))).toHaveLength(1);
  });
});

// A run with a file stored reads every project and booking in the test store,
// so these take longer than the job does with nothing stored.
test.describe("the cleanup of stored files no project uses", () => {
  test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

  let today = studioToday();
  const daysAgo = (days: number) => shiftDay(today, { days: -days });
  const pathOf = (url: string) => new URL(url).pathname.slice(1);
  const portalFile = (projectId: string, name = "floor-plan.pdf") => suffixedFile(`portal/${projectId}/`, name);
  const answerFile = () => suffixedFile("questionnaires/weddings/1700000000000-", "mood.png");
  // The notes yesterday's run would have left, with the day each file was
  // first found unlinked.
  const noted = (since: Record<string, string>) =>
    putSetting(SWEEP_KEYS.seen, {
      day: daysAgo(1),
      files: Object.fromEntries(Object.entries(since).map(([url, day]) => [pathOf(url), day])),
    });
  const seen = async () => (await readSetting(SWEEP_KEYS.seen)) as { day: string; files: Record<string, string> };
  const reports = (calls: FakeCall[]) => ownerNotices(calls, /stored files? (isn't|aren't) linked to a project$/);
  const stored = async (fakes: Fakes) => (await fakes.blobs()).map((f) => f.url).sort();
  const link = (url: string) => ({
    documents: [{ id: "d1", type: "other", label: "Floor plan", url, uploadedBy: "client" }],
  });
  const clear = async () => {
    for (const key of [...Object.values(SWEEP_KEYS), `${SWEEP_CLAIM}:${today}`]) await clearSetting(key);
  };

  test.beforeEach(async () => {
    test.setTimeout(300_000);
    today = studioToday();
    await clear();
  });
  test.afterEach(clear);

  test("it reports unless its setting says off or on: unset, report, a value it doesn't know, off, on", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "Sweep modes");
    const [loose, used] = [portalFile(p.id), portalFile(p.id)];
    for (const url of [loose, used]) await fakes.seedBlob({ url });
    await patchProject(p.id, link(used));
    const both = [loose, used].sort();
    const counts = { stored: 2, linked: 1, unlinked: 1, due: 1, failed: 0, kept: 0 };

    for (const mode of [undefined, "report", "sometimes"]) {
      await clear();
      if (mode) await putSetting(SWEEP_KEYS.mode, mode);
      await noted({ [loose]: daysAgo(7) });
      expect((await runCron(request)).files, String(mode)).toEqual({ mode: "report", deleted: 0, ...counts });
      expect(await readSetting(SWEEP_KEYS.reported), String(mode)).toBe(today);
      expect(await stored(fakes)).toEqual(both);
    }

    await clear();
    await putSetting(SWEEP_KEYS.mode, "off");
    expect((await runCron(request)).files).toBe("off");
    expect(await readSetting(SWEEP_KEYS.last)).toEqual({ day: today, result: "off" });
    expect(await readSetting(SWEEP_KEYS.seen)).toBeNull();
    expect(await stored(fakes)).toEqual(both);

    await clear();
    await putSetting(SWEEP_KEYS.mode, "on");
    await noted({ [loose]: daysAgo(7) });
    expect((await runCron(request)).files).toEqual({ mode: "on", deleted: 1, ...counts });
    expect(await stored(fakes)).toEqual([used]);
  });

  test("a portal file and a questionnaire file unlinked for a week: one email names both with their days, nothing is deleted, and no later run sends another", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "Sweep report");
    const [plan, photo] = [portalFile(p.id), answerFile()];
    const uploadedAt = `${daysAgo(9)}T17:00:00.000Z`;
    for (const url of [plan, photo]) await fakes.seedBlob({ url, uploadedAt });
    await noted({ [plan]: daysAgo(7), [photo]: daysAgo(7) });

    expect((await runCron(request)).files).toMatchObject({ mode: "report", stored: 2, unlinked: 2, due: 1, deleted: 0 });
    const sent = reports(await fakes.calls("resend"));
    expect(sent).toHaveLength(1);
    const { subject, text } = sent[0].body as { subject: string; text: string };
    expect(subject).toBe("2 stored files aren't linked to a project");
    const uploaded = `uploaded ${formatHumanDate(daysAgo(9))}`;
    expect(text).toContain(
      [
        `${pathOf(photo)}, ${uploaded}, would go ${formatHumanDate(shiftDay(today, { days: 53 }))}`,
        `${pathOf(plan)}, ${uploaded}, would go ${formatHumanDate(today)}`,
      ].join("\n"),
    );
    expect(text).toContain("Nothing has been deleted.");
    expect(await readSetting(SWEEP_KEYS.reported)).toBe(today);

    // As the next day's run finds it: the notes a day old, and the report sent.
    await noted({ [plan]: daysAgo(8), [photo]: daysAgo(8) });
    expect((await runCron(request)).files).toMatchObject({ mode: "report", unlinked: 2 });
    expect(reports(await fakes.calls("resend"))).toHaveLength(1);

    // With the note that it went lost, it's sent again under the same key, in
    // that day's words. Resend refuses it, and the first one counts.
    await clearSetting(SWEEP_KEYS.reported);
    await noted({ [plan]: daysAgo(8), [photo]: daysAgo(8) });
    expect((await runCron(request)).files).toMatchObject({ mode: "report", unlinked: 2 });
    const tries = reports(await fakes.calls("resend"));
    expect(tries.map((c) => c.status)).toEqual([200, 409]);
    expect(tries.map((c) => c.headers["idempotency-key"])).toEqual(["file-sweep-report", "file-sweep-report"]);
    expect(await readSetting(SWEEP_KEYS.reported)).toBe(today);

    expect(await stored(fakes)).toEqual([plan, photo].sort());
    expect((await fakes.calls("blob")).filter((c) => c.path === "/blob/delete")).toEqual([]);
  });

  test("a report that can't be sent isn't marked as sent, the job carries on, and the next run sends it", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "Sweep retry");
    const loose = portalFile(p.id);
    await fakes.seedBlob({ url: loose });
    await noted({ [loose]: daysAgo(7) });
    // The morning email goes first and would take the failures meant for the
    // report, so its day is taken.
    const morning = `morning-email:${today}`;
    await putSetting(morning, true);
    try {
      // Every try of the send fails: the first and two retries.
      await fakes.script({ emailFailures: 3 });
      expect(await runCron(request)).toMatchObject({ ok: true, files: { mode: "report", unlinked: 1 } });
      expect(reports(await fakes.calls("resend"))).toHaveLength(3);
      expect(await readSetting(SWEEP_KEYS.reported)).toBeNull();

      await runCron(request);
      expect(reports(await fakes.calls("resend"))).toHaveLength(4);
      expect(await readSetting(SWEEP_KEYS.reported)).toBe(today);
    } finally {
      await clearSetting(morning);
    }
  });

  test("on: the file that is due goes and is recorded, one linked since the last run and one too new stay, and a second run that day deletes nothing", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "Sweep on");
    const [due, relinked, tooNew] = [portalFile(p.id), portalFile(p.id), portalFile(p.id)];
    for (const url of [due, relinked, tooNew]) await fakes.seedBlob({ url });
    await patchProject(p.id, link(relinked));
    await putSetting(SWEEP_KEYS.mode, "on");
    await noted({ [due]: daysAgo(7), [relinked]: daysAgo(20), [tooNew]: daysAgo(6) });

    const result = { mode: "on", stored: 3, linked: 1, unlinked: 2, due: 1, deleted: 1, failed: 0, kept: 0 };
    expect((await runCron(request)).files).toEqual(result);
    expect(await stored(fakes)).toEqual([relinked, tooNew].sort());
    expect(await readSetting(SWEEP_KEYS.gone)).toEqual([{ path: pathOf(due), day: today }]);
    expect(await readSetting(SWEEP_KEYS.last)).toEqual({ day: today, result });
    expect((await seen()).files[pathOf(tooNew)]).toBe(daysAgo(6));
    expect((await seen()).files[pathOf(relinked)]).toBeUndefined();

    // Another file due, on the same day.
    await noted({ [tooNew]: daysAgo(7) });
    expect((await runCron(request)).files).toMatchObject({ mode: "on", stored: 2, due: 1, deleted: 0 });
    expect(await stored(fakes)).toEqual([relinked, tooNew].sort());
    expect(reports(await fakes.calls("resend"))).toEqual([]);
  });

  test("a list that fails on its second page deletes nothing and leaves the notes, and the job is ok", async ({
    adminRequest,
    request,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "Sweep list");
    const files = [portalFile(p.id), portalFile(p.id), portalFile(p.id)];
    for (const url of files) await fakes.seedBlob({ url });
    await putSetting(SWEEP_KEYS.mode, "on");
    await noted(Object.fromEntries(files.map((url) => [url, daysAgo(7)])));
    const before = await seen();

    await fakes.script({ blobListPageSize: 2, blobListFailPage: 2 });
    expect(await runCron(request)).toMatchObject({ ok: true, files: "failed" });
    expect(await stored(fakes)).toEqual([...files].sort());
    expect(await seen()).toEqual(before);
    expect(await readSetting(SWEEP_KEYS.last)).toEqual({ day: today, result: "failed" });

    // With the second page answering, all three are listed and go.
    await fakes.script({ blobListFailPage: 0 });
    expect((await runCron(request)).files).toMatchObject({ stored: 3, due: 3, deleted: 3 });
    expect(await stored(fakes)).toEqual([]);
  });
});
