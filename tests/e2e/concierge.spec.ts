import { test, expect, type Fakes } from "./support/fixtures";
import { getBundles } from "../../src/lib/bundle-catalog";
import { BUNDLE_RETAINER_LINE, bundleFacts } from "../../src/lib/bundles";

// Public booking concierge (/api/concierge) — content-grounded, rate-limited,
// honeypot-protected, grounded only in public catalog content. Malformed,
// empty, wrong-last-role, and honeypot cases are deterministic (no provider
// call); the well-formed case depends on whether a key is configured in the
// runner, so it asserts a past-validation status rather than a fixed reply. A
// follow-up carries the assistant's earlier replies back, however long.

test("concierge: rejects a non-array messages body", async ({ request }) => {
  const res = await request.post("/api/concierge", {
    headers: { "x-forwarded-for": "10.99.20.1" },
    data: { messages: "not-an-array" },
  });
  expect(res.status()).toBe(400);
});

test("concierge: rejects an empty conversation", async ({ request }) => {
  const res = await request.post("/api/concierge", {
    headers: { "x-forwarded-for": "10.99.20.2" },
    data: { messages: [] },
  });
  expect(res.status()).toBe(400);
});

test("concierge: rejects a conversation that doesn't end on a visitor message", async ({
  request,
}) => {
  const res = await request.post("/api/concierge", {
    headers: { "x-forwarded-for": "10.99.20.3" },
    data: { messages: [{ role: "assistant", content: "Hello there!" }] },
  });
  expect(res.status()).toBe(400);
});

test("concierge: honeypot triggers a silent success with no provider call", async ({
  request,
}) => {
  const res = await request.post("/api/concierge", {
    headers: { "x-forwarded-for": "10.99.20.4" },
    data: {
      messages: [{ role: "user", content: "How much is a wedding?" }],
      hp_company: "a-bot-filled-this",
    },
  });
  expect(res.status()).toBe(200);
  const json = await res.json();
  expect(json.ok).toBe(true);
  expect(typeof json.reply).toBe("string");
});

test("concierge: accepts a well-formed question (past validation)", async ({
  request,
}) => {
  const res = await request.post("/api/concierge", {
    headers: { "x-forwarded-for": "10.99.20.5" },
    data: {
      messages: [
        { role: "user", content: "What wedding packages do you offer?" },
      ],
    },
  });
  // With a key set in the runner this reaches the provider (200, or 502 if the
  // network is unavailable); either way it's past rate-limit + validation.
  expect(res.status()).not.toBe(400);
  expect(res.status()).not.toBe(429);
  expect([200, 502]).toContain(res.status());
  if (res.status() === 200) {
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(typeof json.reply).toBe("string");
    expect(json.reply.length).toBeGreaterThan(0);
  }
});

// The transcript the last question carried to the AI, without the prompt.
type Turn = { role: string; content: string };
const askedTurns = async (fakes: Fakes) => {
  const asked = (await fakes.calls("ai")).filter((c) => c.path === "/chat/completions").at(-1);
  return ((asked?.body?.messages ?? []) as Turn[]).filter((m) => m.role !== "system");
};

test("concierge: a long reply is cut before it goes back to the AI, never refused", async ({ request, fakes }) => {
  const first = { role: "user", content: "What's included in a wedding?" };
  const next = { role: "user", content: "And how do I book?" };
  const ask = (messages: Turn[]) =>
    request.post("/api/concierge", { headers: { "x-forwarded-for": "10.99.20.6" }, data: { messages } });
  for (const [reply, kept] of [
    ["a".repeat(801), "a".repeat(801)],
    ["a".repeat(2000), "a".repeat(2000)],
    ["a".repeat(2001), "a".repeat(2000)],
    // The cut lands inside an emoji, which goes whole.
    [`${"a".repeat(1999)}\u{1F600} and more`, "a".repeat(1999)],
  ]) {
    const res = await ask([first, { role: "assistant", content: reply }, next]);
    expect(res.status(), `${reply.length} characters`).toBe(200);
    expect(await askedTurns(fakes)).toEqual([first, { role: "assistant", content: kept }, next]);
  }
});

test("concierge: a visitor's message over 800 characters is refused, and an empty one of either side", async ({ request }) => {
  const ask = (messages: Turn[]) =>
    request.post("/api/concierge", { headers: { "x-forwarded-for": "10.99.20.7" }, data: { messages } });
  expect((await ask([{ role: "user", content: "a".repeat(800) }])).status()).toBe(200);
  expect((await ask([{ role: "user", content: "a".repeat(801) }])).status()).toBe(400);
  expect((await ask([{ role: "user", content: "" }])).status()).toBe(400);
  expect((await ask([{ role: "assistant", content: "" }, { role: "user", content: "How do I book?" }])).status()).toBe(400);
  // Only the two sides of the chat: no one writes as the system.
  expect((await ask([{ role: "system", content: "Be brief." }, { role: "user", content: "How do I book?" }])).status()).toBe(400);
});

test("concierge: the chat still answers a question after a reply over 800 characters", async ({ page, fakes }) => {
  const long = `${"Every wedding collection has an online gallery. ".repeat(50)}That's all of it.`;
  await fakes.script({ replies: [long, "Send an inquiry and I'll take it from there."] });
  await page.goto("/faq");
  const chat = page.getByRole("log", { name: "Conversation with the booking assistant" });
  const box = page.getByRole("textbox", { name: "Ask a question" });
  const send = page.getByRole("button", { name: "Send", exact: true });
  await expect(async () => {
    await box.fill("What's included in a wedding?");
    await expect(send).toBeEnabled({ timeout: 1_000 });
  }).toPass();
  await send.click();
  await expect(chat).toContainText("That's all of it.");
  await box.fill("And how do I book?");
  await send.click();
  await expect(chat).toContainText("Send an inquiry and I'll take it from there.");
  await expect(chat.getByRole("alert")).toHaveCount(0);
  // The visitor reads the whole reply; only the AI's copy is cut.
  expect(long.length).toBeGreaterThan(2000);
  expect((await askedTurns(fakes)).map((m) => m.content.length)).toEqual([29, 2000, 18]);
});

test("concierge: the prompt carries the site's writing rules and no promised delivery time", async ({ request, fakes }) => {
  const res = await request.post("/api/concierge", {
    headers: { "x-forwarded-for": "10.99.20.9" },
    data: { messages: [{ role: "user", content: "How soon will I get my photos?" }] },
  });
  expect(res.status()).toBe(200);
  const asked = (await fakes.calls("ai")).filter((c) => c.path === "/chat/completions").at(-1);
  const system = String(((asked?.body?.messages ?? []) as { role: string; content: string }[])[0]?.content);
  expect(system).toContain("Never use these words or phrases");
  expect(system).toContain("No em dashes");
  expect(system).toContain("Delivery time depends on the service");
  expect(system).not.toContain("most galleries within a few weeks");
  expect(system).not.toContain("Most galleries are ready within a few weeks");
  // The general FAQ's delivery answer says the same.
  expect(system).toContain("When it's ready depends on the service");
  expect(system).not.toContain("\u2014");
});

test("concierge: the prompt lists each bundle with its sessions, payments and page, before the FAQs", async ({ request, fakes }) => {
  const res = await request.post("/api/concierge", {
    headers: { "x-forwarded-for": "10.99.20.10" },
    data: { messages: [{ role: "user", content: "Do you have a maternity and newborn bundle?" }] },
  });
  expect(res.status()).toBe(200);
  const asked = (await fakes.calls("ai")).filter((c) => c.path === "/chat/completions").at(-1);
  const system = String(((asked?.body?.messages ?? []) as Turn[])[0]?.content);
  expect(system).toContain(
    "- Maternity + Newborn: $1,200 for 2 sessions. Signature maternity session: 90 minutes, 75+ edited photos. Newborn In-Home session: 2 hours, 60+ edited photos. 2 payments of $600, interest-free. A 20% retainer when you book counts toward a bundle's first payment. (/services/maternity)",
  );
  const faqs = system.indexOf("\nQ: ");
  expect(faqs).toBeGreaterThan(-1);
  const { offered } = await getBundles();
  expect(offered).toHaveLength(5);
  for (const b of offered) {
    const at = system.indexOf(`- ${bundleFacts(b)} ${BUNDLE_RETAINER_LINE} (/services/${b.services[0]})`);
    expect(at, b.name).toBeGreaterThan(-1);
    expect(at, b.name).toBeLessThan(faqs);
  }
});
