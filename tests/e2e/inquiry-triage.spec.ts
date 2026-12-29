import type { APIRequestContext } from "@playwright/test";
import { test, expect, hasTestStore, magicLinkFor, type FakeCall, type Fakes } from "./support/fixtures";
import { assessAnother, untilProjectRead } from "./support/after-answer";
import { patchProject, readProject, stampedAddress } from "./support/test-store";

// Every new inquiry is assessed by AI before the owner email goes out: the email
// opens with the verdict and summary, links to the project's Compose panel to
// draft the reply (triage writes none itself), and the owner gets a text for a
// lead worth an interruption. The assessment is saved on the project, so its
// page shows it without asking the AI again, and the draft link carries no
// client detail. The fake provider is scripted with the model's answer; an
// unusable answer leaves the inquiry unaffected. The email waits 8 seconds for
// the assessment at most: one that comes later is saved on the project with
// nothing sent, never over one made meanwhile.

const OWNER = "owner@example.com"; // INQUIRY_TO in playwright.config.ts
const OWNER_PHONE = "+15555550199"; // INQUIRY_SMS_TO in playwright.config.ts

const ownerEmail = async (fakes: { calls: (p: "resend") => Promise<FakeCall[]> }) =>
  (await fakes.calls("resend")).filter((c) => c.path === "/emails" && [c.body?.to].flat().includes(OWNER)).at(-1);
const ownerTexts = async (fakes: { calls: (p: "twilio") => Promise<FakeCall[]> }) =>
  (await fakes.calls("twilio")).filter((c) => c.body?.To === OWNER_PHONE);

const assessment = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    summary: "A fall wedding at a Leesburg vineyard for about 120 guests.",
    fit: "good",
    fitReason: "Weddings are the core service and the budget fits.",
    urgency: "high",
    urgencyReason: "The date is eight months out and they want to book soon.",
    keyDetails: ["Date: 2027-10-09", "About 120 guests"],
    ...over,
  });

const inquiry = (email: string) => ({
  name: "Riley Example",
  email,
  service: "weddings",
  eventDate: "2027-10-09",
  message: "We're planning a vineyard wedding in Leesburg and would love to book you.",
});

test("the owner email opens with the assessment and drafts no reply", async ({ request, fakes }) => {
  await fakes.script({ replies: [assessment()] });
  const res = await request.post("/api/inquire", { data: inquiry(`e2e-triage-${Date.now()}@example.com`) });
  expect(res.status()).toBe(200);

  const email = await ownerEmail(fakes);
  const text = String(email?.body?.text);
  expect(text).toContain("AI assessment: Good fit, high urgency");
  expect(text).toContain("A fall wedding at a Leesburg vineyard");
  expect(String(email?.body?.html)).toContain("AI assessment");
  expect(text).not.toMatch(/suggested reply/i);
});

test("the owner email links to Compose on the filed project, with no client detail in the link", async ({
  request,
  fakes,
  adminPage,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  await fakes.script({ replies: [assessment()] });
  // A forged Origin header must not change where the link points.
  const res = await request.post("/api/inquire", {
    headers: { origin: "https://evil.example" },
    data: inquiry(`e2e-triage-link-${Date.now()}@example.com`),
  });
  expect(res.status()).toBe(200);

  const text = String((await ownerEmail(fakes))?.body?.text);
  const link = text.match(/Draft a reply: (\S+)/)?.[1] ?? "";
  const url = new URL(link);
  expect(url.origin).toBe("http://localhost:3100");
  expect(url.pathname).toMatch(/^\/admin\/projects\/[0-9a-f-]{36}$/);
  expect([...url.searchParams.keys()]).toEqual(["compose"]);
  expect(url.searchParams.get("compose")).toBe("inquiry-reply");
  expect(url.hash).toBe("#compose");
  // It opens the project too, and the owner's text links to it.
  expect(text).toContain(`Open the project: ${url.origin}${url.pathname}\n`);
  const sms = (await fakes.calls("twilio")).filter((c) => c.body?.To === OWNER_PHONE).at(-1);
  expect(String(sms?.body?.Body)).toContain(`${url.origin}${url.pathname}`);

  // The project page shows the saved assessment, and opening the link steers
  // the reply from it, without another call to the AI.
  const before = (await fakes.calls("ai")).length;
  await adminPage.goto(url.pathname + url.search + url.hash);
  await expect(adminPage.getByText("Good fit", { exact: true })).toBeVisible();
  await expect(adminPage.getByText("A fall wedding at a Leesburg vineyard for about 120 guests.")).toBeVisible();
  // The steer is the assessment's summary alone: its key details can carry
  // the budget, and the draft reads the inquiry itself.
  await expect(adminPage.getByLabel("Extra instructions for the AI draft")).toHaveValue(
    "A fall wedding at a Leesburg vineyard for about 120 guests.",
  );
  expect((await fakes.calls("ai")).length).toBe(before);
});

test("a repeat inquiry keeps the project's first message and its assessment", async ({
  request,
  fakes,
  adminPage,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const email = `e2e-triage-repeat-${Date.now()}@example.com`;
  await fakes.script({ replies: [assessment()] });
  await request.post("/api/inquire", { data: inquiry(email) });
  const link = String((await ownerEmail(fakes))?.body?.text).match(/Draft a reply: (\S+)/)?.[1] ?? "";

  // Same person, same service, a different message, without the project's
  // link: it's held for the owner, and the owner email says so and still
  // assesses it, but the project keeps the first message and the first
  // assessment.
  await fakes.script({ replies: [assessment({ summary: "A question about adding an engagement session." })] });
  await request.post("/api/inquire", {
    data: { ...inquiry(email), message: "Could we add an engagement session too?" },
  });
  const repeat = String((await ownerEmail(fakes))?.body?.text);
  expect(repeat).toMatch(/^This inquiry came without the project's link, so it's held for you only\./);
  expect(repeat).toContain("A question about adding an engagement session.");

  await adminPage.goto(new URL(link).pathname);
  await expect(adminPage.getByText("A fall wedding at a Leesburg vineyard for about 120 guests.")).toBeVisible();
  await expect(adminPage.getByText("A question about adding an engagement session.")).toHaveCount(0);
});

// What the last question to the AI said of the inquiry.
const lastFacts = async (fakes: { calls: (p: "ai") => Promise<FakeCall[]> }) => {
  const asked = (await fakes.calls("ai")).filter((c) => c.path === "/chat/completions").at(-1);
  const turns = (asked?.body?.messages ?? []) as { role: string; content: string }[];
  return String(turns.find((m) => m.role === "user")?.content);
};
const PAIR = "Maternity + Newborn (Signature maternity session, Newborn In-Home session)";

test("the assessment is told the bundle asked about, with its sessions, and nothing of one when there's none", async ({
  request,
  fakes,
}) => {
  const about = { service: "maternity", message: "We're due in the spring and would love both sessions." };
  await fakes.script({ replies: [assessment()] });
  await request.post("/api/inquire", {
    data: { ...inquiry(`e2e-triage-bundle-${Date.now()}@example.com`), ...about, bundle: "maternity-newborn" },
  });
  expect(await lastFacts(fakes)).toContain(`\n- Bundle asked about: ${PAIR}\n`);

  await fakes.script({ replies: [assessment()] });
  await request.post("/api/inquire", {
    data: { ...inquiry(`e2e-triage-no-bundle-${Date.now()}@example.com`), ...about },
  });
  expect(await lastFacts(fakes)).not.toContain("Bundle");
});

test("run again from the project, the assessment is told the bundle on the project", async ({
  request,
  adminRequest,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  await fakes.script({ replies: [assessment()] });
  await request.post("/api/inquire", {
    data: {
      ...inquiry(`e2e-triage-again-${Date.now()}@example.com`),
      service: "maternity",
      message: "We're due in the spring and would love both sessions.",
      bundle: "maternity-newborn",
    },
  });
  const link = String((await ownerEmail(fakes))?.body?.text).match(/Draft a reply: (\S+)/)?.[1] ?? "";
  const projectId = new URL(link).pathname.split("/").at(-1);
  await fakes.script({ replies: [assessment({ summary: "Both sessions, due in the spring." })] });
  const again = await adminRequest.post("/api/admin/ai", { data: { projectId, kind: "triage" } });
  expect(again.status()).toBe(200);
  const facts = await lastFacts(fakes);
  expect(facts).toContain(`\n- Bundle on the project: ${PAIR}\n`);
  expect(facts).not.toContain("Bundle asked about");
});

test("a good lead texts the owner; a poor, unhurried one doesn't", async ({ request, fakes }) => {
  await fakes.script({ replies: [assessment()] });
  await request.post("/api/inquire", { data: inquiry(`e2e-triage-good-${Date.now()}@example.com`) });
  const [text] = await ownerTexts(fakes);
  expect(String(text?.body?.Body)).toContain("New inquiry: Riley Example");
  expect(String(text?.body?.Body)).toContain("(Good fit, high urgency)");
  expect(String(text?.body?.Body).length).toBeLessThanOrEqual(320);

  await fakes.script({ replies: [assessment({ fit: "poor", urgency: "low" })] });
  await request.post("/api/inquire", { data: inquiry(`e2e-triage-poor-${Date.now()}@example.com`) });
  expect(await ownerTexts(fakes)).toHaveLength(1);
});

test("an unusable assessment leaves the inquiry as it was, and still texts the owner", async ({
  request,
  fakes,
}) => {
  // The fake's default reply isn't triage JSON.
  const res = await request.post("/api/inquire", { data: inquiry(`e2e-triage-bad-${Date.now()}@example.com`) });
  expect(res.status()).toBe(200);
  const text = String((await ownerEmail(fakes))?.body?.text);
  expect(text).toContain("We're planning a vineyard wedding");
  expect(text).not.toContain("AI assessment");
  // With no assessment nothing rules the lead out.
  expect(await ownerTexts(fakes)).toHaveLength(1);
});

test("the alert lists the details its rows, summary and reasons don't show, and nothing when they show them all", async ({
  request,
  fakes,
}) => {
  await fakes.script({
    replies: [assessment({ keyDetails: ["Date: 2027-10-09", "About 120 guests", "Ceremony at 4 PM", "A dog in the photos"] })],
  });
  await request.post("/api/inquire", { data: inquiry(stampedAddress("triage details")) });
  const listed = await ownerEmail(fakes);
  const lines = String(listed?.body?.text).split("\n");
  const at = lines.indexOf("Also mentioned:");
  expect(at).toBeGreaterThan(lines.findIndex((line) => line.startsWith("AI assessment: ")));
  // The date is a row, and the guests are in the summary.
  expect(lines.slice(at + 1, at + 4)).toEqual(["- Ceremony at 4 PM", "- A dog in the photos", ""]);
  const html = String(listed?.body?.html);
  expect(html).toContain("Also mentioned:");
  expect(html).toContain("Ceremony at 4 PM");

  await fakes.script({ replies: [assessment()] });
  await request.post("/api/inquire", { data: inquiry(stampedAddress("triage no details")) });
  const none = await ownerEmail(fakes);
  expect(String(none?.body?.text)).toContain("AI assessment: ");
  expect(String(none?.body?.text)).not.toContain("Also mentioned:");
  expect(String(none?.body?.html)).not.toContain("Also mentioned:");
});

test.describe("an assessment that comes after the alert went", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  const LATE = "A fall wedding at a Leesburg vineyard for about 120 guests.";
  const summaryOn = async (id: string) =>
    ((await readProject(id, "ai_results")).ai_results as { triage?: { result?: { summary?: string } } } | null)?.triage
      ?.result?.summary;
  const asked = async (fakes: Fakes) => (await fakes.calls("ai")).filter((c) => c.path === "/chat/completions");

  // Sends an inquiry whose assessment is held past the alert's wait, and
  // answers the project it's filed on, with the assessment still to come.
  async function sendAhead(request: APIRequestContext, fakes: Fakes, tag: string) {
    await fakes.script({ replies: [assessment()], aiHold: true });
    const res = await request.post("/api/inquire", { data: { ...inquiry(stampedAddress(tag)), phone: "(703) 555-0177" } });
    expect(res.status()).toBe(200);
    const text = String((await ownerEmail(fakes))?.body?.text);
    expect(text).toContain("We're planning a vineyard wedding");
    expect(text).not.toContain("AI assessment");
    const id = text.match(/\/admin\/projects\/([0-9a-f-]{36})/)?.[1] ?? "";
    expect(await summaryOn(id)).toBeUndefined();
    return id;
  }
  // Lets the held answer go, and waits for the site to read the project it
  // would save it on, and for anything it writes after that.
  async function releaseAndSettle(fakes: Fakes, adminRequest: APIRequestContext, id: string) {
    await untilProjectRead(id, () => fakes.release());
    await assessAnother(adminRequest);
  }

  test("is saved on the project, with no second email, text or question to the AI", async ({ request, fakes }) => {
    test.slow();
    const id = await sendAhead(request, fakes, "triage late");
    const emails = (await fakes.calls("resend")).length;
    const texts = (await fakes.calls("twilio")).length;
    await fakes.release();
    await expect.poll(() => summaryOn(id), { timeout: 30_000 }).toBe(LATE);
    expect(await asked(fakes)).toHaveLength(1);
    expect(await fakes.calls("resend")).toHaveLength(emails);
    expect(await fakes.calls("twilio")).toHaveLength(texts);
  });

  test("never replaces one Julian asked for meanwhile", async ({ request, adminRequest, fakes }) => {
    test.slow();
    const id = await sendAhead(request, fakes, "triage late own");
    const own = "Julian's own look at it.";
    await fakes.script({ replies: [assessment({ summary: own })], aiHold: false });
    expect((await adminRequest.post("/api/admin/ai", { data: { projectId: id, kind: "triage" } })).status()).toBe(200);
    expect(await summaryOn(id)).toBe(own);
    await releaseAndSettle(fakes, adminRequest, id);
    expect(await summaryOn(id)).toBe(own);
  });

  test("isn't saved once the project holds another message", async ({ request, adminRequest, fakes }) => {
    test.slow();
    const id = await sendAhead(request, fakes, "triage late changed");
    await patchProject(id, { inquiry_message: "We've changed our plans to a spring wedding." });
    await fakes.script({ aiHold: false });
    await releaseAndSettle(fakes, adminRequest, id);
    expect(await summaryOn(id)).toBeUndefined();
  });
});

test("a sign-in link ignores a forged Origin header", async ({ adminRequest, request }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const email = `e2e-origin-${Date.now()}@example.com`;
  await adminRequest.post("/api/admin/create-project", {
    data: { email, clientName: "E2E Origin", serviceType: "weddings", force: true },
  });
  const res = await request.post("/api/portal/request-link", {
    headers: { origin: "https://evil.example" },
    data: { email, hp_company: "" },
  });
  expect(res.status()).toBe(200);
  expect(new URL(await magicLinkFor(email)).origin).toBe("http://localhost:3100");
});
