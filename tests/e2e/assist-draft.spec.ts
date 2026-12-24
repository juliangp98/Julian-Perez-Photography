import { test, expect } from "./support/fixtures";

// Guard-path coverage for /api/assist/draft — the public client-side writing
// assistant. Written key-agnostic like the concierge spec: the provider may or
// may not be configured in the runner, so the well-formed case asserts a clean
// accepted response (draft is null when unconfigured, a string when it ran)
// rather than a specific draft. The honeypot path short-circuits before the
// provider, so its draft:null is deterministic. Nothing is persisted, so these
// have no side effects in any store.

test("assist-draft: rejects a malformed body with 400", async ({ request }) => {
  // Missing the required `kind` and `question`.
  const res = await request.post("/api/assist/draft", {
    headers: { "x-forwarded-for": "10.99.25.1" },
    data: { notes: "rough notes only" },
  });
  expect(res.status()).toBe(400);
});

test("assist-draft: rejects an unknown kind with 400", async ({ request }) => {
  const res = await request.post("/api/assist/draft", {
    headers: { "x-forwarded-for": "10.99.25.2" },
    data: { kind: "not-a-kind", question: "What's your vision?" },
  });
  expect(res.status()).toBe(400);
});

test("assist-draft: honeypot triggered → silent success, no draft", async ({
  request,
}) => {
  const res = await request.post("/api/assist/draft", {
    headers: { "x-forwarded-for": "10.99.25.3" },
    data: {
      kind: "inquiry",
      question: "Tell me about your vision",
      notes: "bot",
      hp_company: "bot-filled",
    },
  });
  expect(res.status()).toBe(200);
  const json = await res.json();
  expect(json.ok).toBe(true);
  // Honeypot short-circuits before the provider, so this is always null.
  expect(json.draft ?? null).toBeNull();
});

test("assist-draft: a well-formed request with context is accepted", async ({
  request,
}) => {
  const res = await request.post("/api/assist/draft", {
    headers: { "x-forwarded-for": "10.99.25.4" },
    data: {
      kind: "questionnaire",
      question: "What's the vibe you're going for?",
      service: "weddings",
      notes: "relaxed, candid, golden hour",
      context: {
        clientName: "Sam",
        details: [
          { label: "Event date", value: "2027-09-04" },
          { label: "Venue", value: "The Manor" },
        ],
      },
    },
  });
  expect(res.status()).toBe(200);
  const json = await res.json();
  expect(json.ok).toBe(true);
  // draft is null when the provider is unconfigured, a string when it ran —
  // either passes; what matters is the request was accepted and shaped.
  expect(json.draft === null || typeof json.draft === "string").toBeTruthy();
});

test("assist-draft: rejects oversized context (too many detail rows)", async ({
  request,
}) => {
  // The schema caps details at 20 rows; the client bounds it too, so a payload
  // over the cap is malformed — rejected, never silently truncated.
  const details = Array.from({ length: 30 }, (_, i) => ({
    label: `Field ${i}`,
    value: `Value ${i}`,
  }));
  const res = await request.post("/api/assist/draft", {
    headers: { "x-forwarded-for": "10.99.25.5" },
    data: {
      kind: "questionnaire",
      question: "Anything else?",
      context: { details },
    },
  });
  expect(res.status()).toBe(400);
});

test("assist-draft: the prompt carries the site's writing rules", async ({ request, fakes }) => {
  const res = await request.post("/api/assist/draft", {
    headers: { "x-forwarded-for": "10.99.25.9" },
    data: { kind: "inquiry", question: "Tell me about your day", notes: "small garden wedding" },
  });
  expect(res.status()).toBe(200);
  const asked = (await fakes.calls("ai")).filter((c) => c.path === "/chat/completions").at(-1);
  const system = String(((asked?.body?.messages ?? []) as { role: string; content: string }[])[0]?.content);
  expect(system).toContain("Never use these words or phrases");
  expect(system).toContain("No em dashes");
});

// On the inquiry form: a try that brings nothing says so, and the notes and a
// draft already there, with what was changed in it, stay.
test("assist: a draft that doesn't come says why, and the notes and an edited draft stay", async ({ page }) => {
  // null: no answer at all.
  let answer: { status?: number; json: unknown } | null = { json: { ok: true, draft: null } };
  await page.route("**/api/assist/draft", (route) => (answer ? route.fulfill(answer) : route.abort()));
  await page.goto("/inquire");
  await page.getByLabel("Tell me about your vision").fill("spring wedding, barn");
  await page.getByRole("button", { name: "Help me write this" }).click();
  const draftThis = page.getByRole("button", { name: "Draft this" });
  const line = page.getByRole("button", { name: "Cancel, keep mine" }).locator("xpath=..").getByRole("alert");
  await draftThis.click();
  await expect(line).toHaveText("Nothing came back. Try again.");
  await expect(page.getByLabel("Your rough notes")).toHaveValue("spring wedding, barn");

  answer = { json: { ok: true, draft: "We'd love a spring wedding at the barn." } };
  await draftThis.click();
  const draft = page.getByLabel(/^Suggested draft/);
  await expect(draft).toHaveValue("We'd love a spring wedding at the barn.");
  await expect(line).toHaveCount(0);
  await draft.fill("We'd love a small spring wedding at the barn.");
  const again = page.getByRole("button", { name: "Try again" });
  for (const [given, words] of [
    [{ status: 429, json: { error: "Too many requests. Wait a moment and try again." } }, "Too many requests. Wait a moment and try again."],
    [null, "Couldn't reach the site. Check your connection and try again."],
  ] as const) {
    answer = given;
    await again.click();
    await expect(line).toHaveText(words);
    await expect(draft).toHaveValue("We'd love a small spring wedding at the barn.");
  }
});

test("assist: the answer to a try that was cancelled never replaces a newer draft", async ({ page }) => {
  const held: ((draft: string) => Promise<void>)[] = [];
  await page.route("**/api/assist/draft", (route) => {
    held.push((draft) => route.fulfill({ json: { ok: true, draft } }));
  });
  await page.goto("/inquire");
  await page.getByLabel("Tell me about your vision").fill("spring wedding, barn");
  const help = page.getByRole("button", { name: "Help me write this" });
  const draftThis = page.getByRole("button", { name: "Draft this" });
  await help.click();
  await draftThis.click();
  await expect.poll(() => held.length).toBe(1);
  await page.getByRole("button", { name: "Cancel, keep mine" }).click();
  await help.click();
  await draftThis.click();
  await expect.poll(() => held.length).toBe(2);
  await held[1]("The second draft.");
  const draft = page.getByLabel(/^Suggested draft/);
  await expect(draft).toHaveValue("The second draft.");
  await draft.fill("The second draft, in my words.");
  const late = page.waitForResponse("**/api/assist/draft");
  await held[0]("The first draft.");
  await late;
  await page.evaluate(() => new Promise((done) => setTimeout(done, 200)));
  await expect(draft).toHaveValue("The second draft, in my words.");
});
