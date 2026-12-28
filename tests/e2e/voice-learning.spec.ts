import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import type { APIRequestContext } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { addMessage, clearSetting, newProject, patchMessage, readMessage, readSetting, testStore } from "./support/test-store";
import { VOICE_KINDS } from "../../src/lib/ai/voice-kinds";
import { PASTED_MAX } from "../../src/lib/ai/voice-samples";

// What the email drafter learns from, on the Content page's Emails tab and
// its route (/api/admin/voice): what each action refuses, that an email he
// pastes is only ever saved with its names and details out, that taking one
// out sticks, and the switch. What a draft then sees is in
// draft-email.spec.ts, and the rules themselves in voice-samples.spec.ts.

const URL = "/api/admin/voice";
const post = (request: APIRequestContext, data: unknown) => request.post(URL, { data });

// A pasted email whose marker word finds it again. Everything in it that
// names someone has to go.
const pasted = (marker: string) =>
  [
    "Hi Avery,",
    "",
    `It was great to meet you both at Example Hill on Saturday, June 14, and the ${marker} idea is a good one. I'll bring the long lens so we can stay back and let you two walk.`,
    "",
    "Call me at (703) 555-1234 if the weather turns, and we can move it.",
    "",
    "Thanks,",
    "Julian",
  ].join("\n");
const DETAILS = /Avery|Example|June|555-1234/;
const marked = () => `lantern${randomUUID().replace(/[^a-z]/g, "")}`;

const added = async (marker: string) => {
  const { data, error } = await testStore()!.from("voice_examples").select("id, kind, body").ilike("body", `%${marker}%`);
  if (error) throw new Error(error.message);
  return (data ?? []) as { id: string; kind: string; body: string }[];
};

test("signed out, every action answers 401", async ({ request }) => {
  for (const data of [
    { action: "preview", text: pasted("lantern") },
    { action: "add", kind: "reply", text: pasted("lantern") },
    { action: "remove", source: "added", id: randomUUID() },
    { action: "learning", on: false },
  ]) {
    expect((await post(request, data)).status(), data.action).toBe(401);
  }
});

test("a bad body answers 400, and an email with too little in it 422", async ({ adminRequest: request }) => {
  for (const data of [
    {},
    { action: "forget" },
    { action: "preview" },
    { action: "preview", text: "   " },
    { action: "preview", text: "a".repeat(PASTED_MAX + 1) },
    { action: "add", text: pasted("lantern") },
    { action: "add", kind: "weddings", text: pasted("lantern") },
    { action: "remove", source: "added", id: "p1" },
    { action: "remove", source: "template", id: randomUUID() },
    { action: "learning", on: "yes" },
  ]) {
    expect((await post(request, data)).status(), JSON.stringify(data).slice(0, 80)).toBe(400);
  }
  const spanish = "Muchas gracias por la reunión de hoy, me encantó conocer los planes que tienen para la boda y las fotos. ".repeat(2);
  for (const text of ["Thanks, see you then.", spanish]) {
    for (const action of ["preview", "add"]) {
      const res = await post(request, { action, kind: "reply", text });
      expect(res.status()).toBe(422);
      expect((await res.json()).error).toContain("too little to learn from");
    }
  }
});

test("a preview shows the email with its names and details out", async ({ adminRequest: request }) => {
  const res = await post(request, { action: "preview", text: pasted("lantern") });
  expect(res.status()).toBe(200);
  const { example } = (await res.json()) as { example: string };
  expect(example).toContain("Hi [name],");
  expect(example).toContain("the lantern idea is a good one");
  expect(example).not.toMatch(DETAILS);
});

test.describe("with the test store", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("an email is added from the page as the draft will see it, listed under its kind, and removed for good", async ({
    adminPage: page,
  }) => {
    const marker = marked();
    await page.goto("/admin/content?tab=emails");
    const voice = page.getByRole("region", { name: "What drafts learn from" });
    await voice.getByText("Add one of your emails").click();
    await voice.getByLabel("An email you sent a client").fill(pasted(marker));
    await voice.getByRole("button", { name: "Check it" }).click();
    const seen = voice.locator("p", { hasText: marker });
    await expect(seen).toContainText("Hi [name],");
    expect(await seen.textContent()).not.toMatch(DETAILS);
    // Checking saves nothing, and it can't be added before it has a kind.
    expect(await added(marker)).toEqual([]);
    const add = voice.getByRole("button", { name: "Add it" });
    await expect(add).toBeDisabled();
    await voice.getByLabel("What kind of email it is").selectOption("planning");
    await add.click();
    await expect(voice.getByRole("status").filter({ hasText: "Added." })).toBeVisible();

    try {
      const [row] = await added(marker);
      expect(row.kind).toBe("planning");
      expect(row.body).not.toMatch(DETAILS);

      await page.reload();
      const label = VOICE_KINDS.find((k) => k.key === "planning")!.label;
      const group = voice.locator("details").filter({ has: page.locator("summary", { hasText: label }) });
      await group.locator("summary").click();
      const item = group.getByRole("listitem").filter({ hasText: marker });
      await expect(item).toContainText("Added ");

      await page.evaluate(() => document.querySelectorAll("details").forEach((d) => (d.open = true)));
      const { violations } = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa"])
        .disableRules(["color-contrast"])
        .analyze();
      expect(violations).toEqual([]);

      page.once("dialog", (d) => void d.accept());
      await item.getByRole("button", { name: /^Remove/ }).click();
      await expect(item).toHaveCount(0);
      await expect.poll(() => added(marker)).toEqual([]);
    } finally {
      await testStore()!.from("voice_examples").delete().ilike("body", `%${marker}%`);
    }
  });

  test("a sent email he takes out stays on its thread and leaves the list, the client never sees what it taught, and one that's gone answers 404", async ({
    adminRequest: request,
    adminPage: page,
    portalRequest,
  }) => {
    const p = await newProject(request, "Voice sent");
    const marker = marked();
    const id = await addMessage(p.id, { direction: "out", toAddr: p.email, body: pasted(marker) });
    // Ahead of whatever other specs have sent: the list holds the newest.
    await patchMessage(id, { sent_at: new Date(Date.now() + 3_600_000).toISOString() });
    try {
      await page.goto("/admin/content?tab=emails");
      const voice = page.getByRole("region", { name: "What drafts learn from" });
      // Its kind's list is closed until it's opened.
      const item = voice.locator("li").filter({ hasText: marker });
      await expect(item).toHaveCount(1);
      // The date it went is on the row too, so only the example is read.
      expect(await item.locator("p").filter({ hasText: marker }).textContent()).not.toMatch(DETAILS);

      const portal = await (await portalRequest(p.email)).get(`/portal/projects/${p.id}`);
      expect(portal.status()).toBe(200);
      const seen = await portal.text();
      expect(seen).toContain(marker);
      expect(seen).not.toMatch(/own_?text|kept_?share|voice_?skip/i);

      expect((await post(request, { action: "remove", source: "sent", id })).status()).toBe(200);
      expect(await readMessage(id, "voice_skip, body_text")).toEqual({ voice_skip: true, body_text: pasted(marker) });
      await page.reload();
      await expect(voice.getByRole("button", { name: "Learn from my emails" })).toBeVisible();
      await expect(item).toHaveCount(0);

      for (const source of ["sent", "added"]) {
        expect((await post(request, { action: "remove", source, id: randomUUID() })).status(), source).toBe(404);
      }
    } finally {
      await testStore()!.from("client_messages").delete().eq("id", id);
    }
  });

  test("the switch turns learning off and on, and stays as it was left", async ({ adminPage: page }) => {
    await clearSetting("voice-learning");
    try {
      await page.goto("/admin/content?tab=emails");
      const toggle = page.getByRole("button", { name: "Learn from my emails" });
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      await toggle.click();
      await expect(page.getByText("New drafts won't use your emails.")).toBeVisible();
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
      expect(await readSetting("voice-learning")).toBe(false);
      await page.reload();
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      expect(await readSetting("voice-learning")).toBe(true);
    } finally {
      await clearSetting("voice-learning");
    }
  });

  test("each kind says how much of his latest drafts he kept", async ({ adminRequest: request, adminPage: page }) => {
    const p = await newProject(request, "Voice kept");
    // Ahead of the hour that other specs' newest rows are given.
    const ahead = (n: number) => new Date(Date.now() + 7_200_000 + n * 1000).toISOString();
    const ids: string[] = [];
    // Six newest at 40%, and an older one at 100% that no longer counts.
    for (const [n, share] of [100, 40, 40, 40, 40, 40, 40].entries()) {
      const id = await addMessage(p.id, { direction: "out", toAddr: p.email, body: "Short." });
      await patchMessage(id, { kept_share: share, own_text: "", sent_at: ahead(n) });
      ids.push(id);
    }
    try {
      await page.goto("/admin/content?tab=emails");
      await expect(page.getByText("You kept about 40% of the last 6 drafts.")).toBeVisible();
    } finally {
      await testStore()!.from("client_messages").delete().in("id", ids);
    }
  });
});
