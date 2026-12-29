import type { Page } from "@playwright/test";
import { test, expect, type Fakes } from "./support/fixtures";
import { chatOn, openChat } from "./support/chat";
import { expectOnTop } from "./support/looks";
import { belowMenu, menuList, openPhoneMenu, phoneMenu, pointAtList } from "./support/menu";
import { PHONE } from "./support/phone";
import { getBundles } from "../../src/lib/bundle-catalog";
import { siteSettingsFallback } from "../../src/lib/site-settings-data";
import { BUNDLE_RETAINER_LINE, bundleFacts } from "../../src/lib/bundles";

// Public booking concierge (/api/concierge) — content-grounded, rate-limited,
// honeypot-protected, grounded only in public catalog content. Malformed,
// empty, wrong-last-role, and honeypot cases are deterministic (no provider
// call); the well-formed case depends on whether a key is configured in the
// runner, so it asserts a past-validation status rather than a fixed reply. A
// follow-up carries the assistant's earlier replies back, however long. Then
// the chat itself, in the corner and on /faq: one conversation for the tab,
// whatever the visitor does with the page. What it keeps, and every way a
// question can fail, is in concierge-store.spec.ts.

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
  const { log: chat, box } = chatOn(page);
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
  await expect(chat.getByRole("button", { name: "Try again" })).toHaveCount(0);
  // The visitor reads the whole reply; only the AI's copy is cut.
  expect(long.length).toBeGreaterThan(2000);
  expect((await askedTurns(fakes)).map((m) => m.content.length)).toEqual([29, 2000, 18]);
});

test("concierge: a call's page at Square is shown under the call's name, never as its address", async ({ request, fakes }) => {
  const { discoveryCall, venueWalkthrough } = siteSettingsFallback.calls;
  await fakes.script({
    replies: [
      `Pick a time at ${discoveryCall.url}. Or [walk the venue with me](${venueWalkthrough.url}), or <${discoveryCall.url}>.\n- [${discoveryCall.url}](${discoveryCall.url})\n- ${discoveryCall.url}/more`,
    ],
  });
  const res = await request.post("/api/concierge", {
    headers: { "x-forwarded-for": "10.99.20.12" },
    data: { messages: [{ role: "user", content: "Can we talk first?" }] },
  });
  const named = `[Discovery call](${discoveryCall.url})`;
  expect((await res.json()).reply).toBe(
    // An address that isn't a call's is left as it was written.
    `Pick a time at ${named}. Or [walk the venue with me](${venueWalkthrough.url}), or ${named}.\n- ${named}\n- ${discoveryCall.url}/more`,
  );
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

// ── The chat, for the visitor ──

const DESKTOP = { width: 1280, height: 720 };
const Q = "How do I book?";
const A = "Send an inquiry and I'll take it from there.";

// Answers the chat's questions in the route's place, each once the test says
// so (null for no connection), and keeps what each one asked.
async function holdAnswers(page: Page) {
  const asked: string[][] = [];
  const held: ((reply: string | null) => void)[] = [];
  await page.route("**/api/concierge", async (route) => {
    asked.push((route.request().postDataJSON().messages as Turn[]).map((m) => m.content));
    const reply = await new Promise<string | null>((resolve) => held.push(resolve));
    // A page that has reloaded since isn't waiting any more.
    await (reply === null ? route.abort() : route.fulfill({ json: { ok: true, reply } })).catch(() => {});
  });
  return {
    asked,
    answer: async (n: number, reply: string | null) => {
      await expect.poll(() => held.length).toBeGreaterThanOrEqual(n);
      held[n - 1](reply);
    },
  };
}

// The site's name in the header, on every page and never under the panel.
const homeLink = (page: Page) => page.getByRole("banner").locator('a[href="/"]').first();
// 30s: under next dev the first visit to a page waits on its compile.
const arrivesAt = (page: Page, path: string | RegExp) => expect(page).toHaveURL(path, { timeout: 30_000 });
const scrolled = (page: Page) => page.evaluate(() => window.scrollY);

test("concierge: minimized by its button or Escape, the chat comes back as it was, with the focus in its box, and then on the corner's button", async ({
  page,
}) => {
  const { corner, panel, minimize, box } = chatOn(page);
  await page.goto("/portfolio");
  await expect(panel).toHaveCount(0);
  await openChat(page);
  await expect(box).toBeFocused();
  await expect(corner).toHaveCount(0);
  await expect(panel).toContainText("An AI assistant, so it can be wrong. Ask me directly");
  await expect(panel.getByRole("link", { name: "Ask me directly", exact: true })).toHaveAttribute("href", "/inquire");
  await box.fill("And do you tra");

  await box.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(corner).toBeFocused();

  await corner.press("Enter");
  await expect(box).toBeFocused();
  await expect(box).toHaveValue("And do you tra");
  await minimize.click();
  await expect(panel).toHaveCount(0);
  await expect(corner).toBeFocused();
});

for (const [size, viewport] of [
  ["a desktop", DESKTOP],
  ["a phone", PHONE],
] as const) {
  test(`concierge: on ${size}, a page change and a reload leave the open chat as it was, and the page behind it stays the visitor's`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const { corner, panel, minimize, log, box } = chatOn(page);
    const { asked, answer } = await holdAnswers(page);
    await page.goto("/portfolio");
    await openChat(page);
    await box.fill(Q);
    await box.press("Enter");
    await answer(1, A);
    await expect(log).toContainText(A);
    await box.fill("And do you tra");

    // Text on the page can be selected, and the page scrolls.
    await page.getByRole("heading", { level: 1 }).click({ clickCount: 3 });
    expect(await page.evaluate(() => window.getSelection()?.toString())).toContain("Portfolio");
    await page.mouse.move(100, 200);
    await page.mouse.wheel(0, 500);
    await expect.poll(() => scrolled(page)).toBeGreaterThan(0);

    const asItWas = async () => {
      await expect(panel).toBeVisible();
      await expect(log).toContainText(Q);
      await expect(log).toContainText(A);
      await expect(box).toHaveValue("And do you tra");
      await expect(panel.locator(":focus")).toHaveCount(0);
    };
    await homeLink(page).click();
    await arrivesAt(page, "/");
    await asItWas();
    await page.reload();
    await asItWas();
    expect(await scrolled(page)).toBe(0);

    // Minimized, it stays that way too.
    await minimize.click();
    await page.goto("/portfolio");
    await expect(corner).toBeVisible();
    await expect(panel).toHaveCount(0);
    await openChat(page);
    await minimize.click();
    await homeLink(page).click();
    await arrivesAt(page, "/");
    await expect(corner).toBeVisible();
    await expect(panel).toHaveCount(0);
    expect(asked).toEqual([[Q]]);
  });
}

test("concierge: a reply's bold words and its links are drawn as such, one inside the other too, with no asterisk left", async ({ page }) => {
  const { log, box } = chatOn(page);
  const { answer } = await holdAnswers(page);
  await page.goto("/portfolio");
  await openChat(page);
  await box.fill(Q);
  await box.press("Enter");
  await answer(
    1,
    "From **$900**. Send the form at **/inquire**, or **see /services/weddings first**.\n- **[Common questions](/faq)**\n- [**About me**](/about)\n- **https://example.com/a**",
  );
  await expect(log).toContainText("From $900. Send the form at /inquire, or see /services/weddings first.");
  await expect(log).not.toContainText("*");
  const links = await log.getByRole("link").evaluateAll((all) => all.map((a) => [a.textContent, a.getAttribute("href"), !!a.closest("strong")]));
  expect(links).toEqual([
    ["/inquire", "/inquire", true],
    ["/services/weddings", "/services/weddings", true],
    ["Common questions", "/faq", true],
    ["About me", "/about", false],
    ["https://example.com/a", "https://example.com/a", true],
  ]);
  await expect(log.locator("strong").first()).toHaveText("$900");
});

test("concierge: an email address in a reply is a link, broken only at its dots and its @ on a phone, and a link is read out by its words", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const { log, box, told } = chatOn(page);
  const { answer } = await holdAnswers(page);
  await page.goto("/portfolio");
  await openChat(page);
  await box.fill(Q);
  await box.press("Enter");
  const ADDRESS = "julian@julianperezphotography.com";
  await answer(1, `Write to ${ADDRESS}. Or pick a time: [Discovery call](https://book.example.com/a/very/long/address).`);
  const link = log.getByRole("link", { name: ADDRESS });
  await expect(link).toHaveAttribute("href", `mailto:${ADDRESS}`);
  await expect(link).toHaveText(ADDRESS);
  // What each line of each link holds.
  const linesOf = (links: Element[]) =>
    links.map((a) => {
      const range = document.createRange();
      const found = new Map<number, string>();
      const walk = document.createTreeWalker(a, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const text = walk.currentNode as Text;
        for (let i = 0; i < text.length; i++) {
          range.setStart(text, i);
          range.setEnd(text, i + 1);
          const top = Math.round(range.getBoundingClientRect().top);
          found.set(top, (found.get(top) ?? "") + text.data[i]);
        }
      }
      return [...found.values()];
    });
  const [lines] = await link.evaluateAll(linesOf);
  expect(lines.length).toBeGreaterThan(1);
  for (const line of lines.slice(1)) expect(line).toMatch(/^[@.]/);
  await expect(log).toContainText(`Write to ${ADDRESS}. Or pick a time: Discovery call.`);
  await expect(told).toHaveText(`Write to ${ADDRESS}. Or pick a time: Discovery call.`);

  // A call's name is kept in whole words wherever a line ends, and a bare
  // address fills its line and breaks anywhere.
  const CALL = "Wedding timeline call";
  const PLACE = `https://book.example.com/${"a".repeat(80)}`;
  await box.fill(Q);
  await box.press("Enter");
  await answer(2, Array.from({ length: 24 }, (_, n) => `- ${"m".repeat(n + 1)} [${CALL}](${PLACE})`).join("\n") + `\n- At ${PLACE}`);
  const calls = log.getByRole("link", { name: CALL });
  await expect(calls).toHaveCount(24);
  const broken = (await calls.evaluateAll(linesOf)).filter((held) => held.length > 1);
  expect(broken.length).toBeGreaterThan(0);
  for (const held of broken) for (const line of held) expect(CALL.split(" ")).toEqual(expect.arrayContaining(line.trim().split(" ")));
  // It starts beside "At" and goes on at the start of the next line.
  const [first, second] = await log
    .getByRole("link", { name: PLACE })
    .evaluate((a) => [...a.getClientRects()].map((line) => line.left));
  expect(first).toBeGreaterThan(second);
});

test("concierge: on a phone the chat is a little over half the screen, and its text is large enough that an iPhone doesn't zoom", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  const { panel, box } = chatOn(page);
  await page.goto("/portfolio");
  await openChat(page);
  const area = (await panel.boundingBox())!;
  expect(area.height / PHONE.height).toBeGreaterThan(0.5);
  expect(area.height / PHONE.height).toBeLessThan(0.6);
  expect(area.y).toBeGreaterThan(PHONE.height * 0.3);
  const textSize = () => box.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(await textSize()).toBeGreaterThanOrEqual(16);
  await page.goto("/faq");
  await expect(box).toBeVisible();
  expect(await textSize()).toBeGreaterThanOrEqual(16);
});

test("concierge: on a small phone the chat takes more of the screen for its conversation, short of the header", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 664 });
  const { panel } = chatOn(page);
  await page.goto("/portfolio");
  await openChat(page);
  // Over half the screen is the taller from 582 tall on. Under 466 more would
  // leave a field no room under the header.
  for (const [height, tall] of [
    [664, 664 * 0.55],
    [553, 320],
    [520, 320],
    [420, 274],
  ]) {
    await page.setViewportSize({ width: 375, height });
    await expect.poll(async () => Math.abs((await panel.boundingBox())!.height - tall), { message: `${height}px tall` }).toBeLessThan(1);
    expect(await belowMenu(page, panel), `${height}px tall`).toBeGreaterThan(0);
  }
});

test("concierge: in a wide, low window the open chat stops short of the menu", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 640 });
  await page.goto("/portfolio");
  await openChat(page);
  expect(await belowMenu(page, chatOn(page).panel)).toBeGreaterThan(0);
});

test("concierge: a reply that lands while it's minimized, on another page, shows on the corner's button until the chat is opened", async ({
  page,
}) => {
  const { quiet, newReply, minimize, log, box, told, toldInCorner } = chatOn(page);
  const { answer } = await holdAnswers(page);
  await page.goto("/portfolio");
  await openChat(page);
  await box.fill(Q);
  await box.press("Enter");
  await expect(told).toHaveText("Thinking…");
  await minimize.click();
  await expect(quiet).toBeVisible();
  await homeLink(page).click();
  await arrivesAt(page, "/");

  const focused = await page.evaluateHandle(() => document.activeElement);
  await answer(1, A);
  await expect(newReply).toBeVisible();
  await expect(toldInCorner).toHaveText("A reply to your question is in.");
  expect(await page.evaluate((before) => before === document.activeElement, focused)).toBe(true);
  await expect(log).toHaveCount(0);

  // Told as it landed, and not again by each page that loads with the dot.
  await page.reload();
  await expect(newReply).toBeVisible();
  await expect(toldInCorner).toHaveText("");
  await openChat(page);
  await expect(log).toContainText(A);
  await minimize.click();
  await expect(quiet).toBeVisible();
});

test("concierge: a question that gets no answer while the chat is minimized says so on the corner's button, and Try again clears it", async ({
  page,
}) => {
  const { noAnswer, quiet, minimize, box, log, tryAgain, toldInCorner } = chatOn(page);
  const { answer } = await holdAnswers(page);
  await page.goto("/portfolio");
  await openChat(page);
  await box.fill(Q);
  await box.press("Enter");
  await minimize.click();
  await expect(quiet).toBeVisible();
  await answer(1, null);
  await expect(noAnswer).toBeVisible();
  await expect(toldInCorner).toHaveText("Your question didn't get an answer.");
  await openChat(page);
  await tryAgain.click();
  await answer(2, A);
  await expect(log).toContainText(A);
  await minimize.click();
  await expect(quiet).toBeVisible();
  await expect(toldInCorner).toHaveText("");
});

for (const [width, height] of [
  [390, 664],
  [375, 553],
  [320, 480],
]) {
  test(`concierge: with the chat open on a phone, a form's first error stops above it, at ${width} by ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const { panel } = chatOn(page);
    await page.goto("/inquire");
    await openChat(page);
    await page.locator("#inq-name").fill("Avery Lane");
    const email = page.getByLabel(/^Email/);
    await page.getByRole("button", { name: "Send to Julian" }).press("Enter");
    await expect(email).toBeFocused();
    await expect(async () => {
      const [field, over] = [(await email.boundingBox())!, (await panel.boundingBox())!];
      expect(await belowMenu(page, email)).toBeGreaterThan(0);
      expect(field.y + field.height).toBeLessThan(over.y);
    }).toPass({ timeout: 5_000 });
  });
}

test("concierge: words typed on /faq before the page is ready stay when a conversation was kept", async ({ page }) => {
  const { log, box } = chatOn(page);
  const { answer } = await holdAnswers(page);
  await page.goto("/faq");
  await expect(async () => {
    await box.fill(Q);
    await box.press("Enter");
    await expect(log).toContainText(Q, { timeout: 1_000 });
  }).toPass();
  await answer(1, A);
  await expect(log).toContainText(A);

  let scripts!: () => void;
  const ready = new Promise<void>((resolve) => (scripts = resolve));
  await page.route("**/_next/static/**/*.js*", async (route) => {
    await ready;
    await route.continue();
  });
  await page.goto("/faq", { waitUntil: "commit" });
  await box.fill("And do you tra");
  await expect(log).not.toContainText(A);
  scripts();
  await expect(log).toContainText(A);
  await expect(box).toHaveValue("And do you tra");
});

test("concierge: /faq shows the same conversation and unsent text, and what's done there is in the corner chat after", async ({
  page,
}) => {
  const { corner, panel, log, box } = chatOn(page);
  const { asked, answer } = await holdAnswers(page);
  await page.goto("/portfolio");
  await openChat(page);
  await box.fill(Q);
  await box.press("Enter");
  await box.fill("And do you tra");

  // By the footer's link, with the reply still on its way.
  await page.getByRole("contentinfo").getByRole("link", { name: "Common questions", exact: true }).click();
  await arrivesAt(page, "/faq");
  await expect(corner).toHaveCount(0);
  await expect(panel).toHaveCount(0);
  await expect(log).toContainText(Q);
  await expect(box).toHaveValue("And do you tra");
  await answer(1, A);
  await expect(log).toContainText(A);
  expect(await scrolled(page)).toBeLessThan(50);

  await box.fill("And do you travel?");
  await homeLink(page).click();
  await arrivesAt(page, "/");
  await expect(panel).toBeVisible();
  await expect(log).toContainText(A);
  await expect(box).toHaveValue("And do you travel?");
  expect(asked).toEqual([[Q]]);
});

test("concierge: on a computer a list in the menu opens over the chat's panel, and leaves it open", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { panel } = chatOn(page);
  await page.goto("/about");
  await openChat(page);
  await pointAtList(page, "Services");
  // Down the right side, where the panel is.
  const links = menuList(page, "Services").part.getByRole("link");
  const over = (await panel.boundingBox())!;
  let across = 0;
  for (const link of await links.all()) {
    const box = (await link.boundingBox())!;
    if (box.x + box.width < over.x || box.y < over.y) continue;
    across++;
    await expectOnTop(link);
  }
  expect(across).toBeGreaterThan(3);
  await page.mouse.move(5, 600);
  await expect(links).toHaveCount(1);
  await expect(panel).toBeVisible();
});

test("concierge: on a phone the menu stands over the open chat, which is as it was once the menu shuts", async ({ page }) => {
  await page.setViewportSize(PHONE);
  const { panel, box } = chatOn(page);
  await page.goto("/about");
  await openChat(page);
  await box.fill(Q);
  await openPhoneMenu(page);
  const { menu, close } = phoneMenu(page);
  await expectOnTop(menu.getByRole("link", { name: "Inquire", exact: true }));
  await expectOnTop(menu.getByRole("link", { name: /^Client portal/ }));
  await close.click();
  await expect(menu).toHaveCount(0);
  await expect(panel).toBeVisible();
  await expect(box).toHaveValue(Q);
});

test("concierge: on a phone, /faq clears a new reply once its chat is on screen", async ({ page }) => {
  await page.setViewportSize(PHONE);
  const { newReply, quiet, minimize, log, box } = chatOn(page);
  const { answer } = await holdAnswers(page);
  await page.goto("/inquire");
  await openChat(page);
  await box.fill(Q);
  await box.press("Enter");
  await minimize.click();
  await answer(1, A);
  await expect(newReply).toBeVisible();

  // By the menu, which stands over the page: a link further down would bring the
  // chat into view on the way to it.
  const go = async (name: string) => {
    await openPhoneMenu(page);
    await phoneMenu(page).menu.getByRole("link", { name, exact: true }).click();
  };
  const toFaq = async () => {
    await go("Common questions");
    await arrivesAt(page, "/faq");
    await expect(log).toContainText(A);
  };
  await toFaq();
  // Below the questions, so not seen yet.
  await expect(log).not.toBeInViewport();
  await go("Inquire");
  await arrivesAt(page, "/inquire");
  await expect(newReply).toBeVisible();

  await toFaq();
  await log.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await expect
    .poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem("concierge-chat") ?? "{}").unread))
    .toBe(false);
  await homeLink(page).click();
  await arrivesAt(page, "/");
  await expect(quiet).toBeVisible();
});

test("concierge: a reload before the answer leaves the question with Try again, which asks once and never by itself", async ({
  page,
}) => {
  const { panel, log, box, tryAgain } = chatOn(page);
  const { asked, answer } = await holdAnswers(page);
  await page.goto("/portfolio");
  await openChat(page);
  await box.fill(Q);
  await box.press("Enter");
  // A second press while it's out does nothing, and keeps what's typed.
  await box.fill("And do you travel?");
  await box.press("Enter");
  await expect(box).toHaveValue("And do you travel?");
  await expect.poll(() => asked.length).toBe(1);

  await page.reload();
  await expect(panel).toBeVisible();
  await expect(log).toContainText(Q);
  await expect(log).toContainText("Something went wrong.");
  await expect(box).toHaveValue("And do you travel?");
  await expect(tryAgain).toBeVisible();
  expect(asked).toEqual([[Q]]);

  // With no connection it says so, and the question is still there.
  await tryAgain.click();
  await expect(tryAgain).toHaveCount(0);
  await expect(log).toBeFocused();
  await answer(2, null);
  await expect(log).toContainText("Couldn't reach the site. Check your connection and try again.");
  await tryAgain.click();
  await answer(3, A);
  await expect(log).toContainText(A);
  await expect(tryAgain).toHaveCount(0);
  await expect(box).toHaveValue("And do you travel?");
  expect(asked).toEqual([[Q], [Q], [Q]]);
});

test("concierge: a keyed link opened before the reply reloads the page, and the question is there with Try again", async ({
  page,
}) => {
  const { panel, log, box, tryAgain } = chatOn(page);
  const { asked, answer } = await holdAnswers(page);
  // A page GA4 counts, so the way into one it doesn't is a full load
  // (SiteAnalytics). The link is one the assistant wrote, which never names a
  // project, so the form opens blank.
  await page.goto("/portfolio");
  await openChat(page);
  await box.fill("Where's the form?");
  await box.press("Enter");
  await answer(1, "It's [your questionnaire](/questionnaire/weddings?project=none&key=none).");
  const keyed = log.getByRole("link", { name: "your questionnaire" });
  await expect(keyed).toBeVisible();
  await box.fill(Q);
  await box.press("Enter");
  await expect.poll(() => asked.length).toBe(2);
  await box.fill("And do you tra");

  // The reload's load event; the soft navigation before it may wait on the
  // page's compile under next dev.
  const reloaded = page.waitForEvent("load", { timeout: 60_000 });
  await keyed.click();
  await reloaded;
  await arrivesAt(page, /\/questionnaire\/weddings\?project=none&key=none$/);
  expect(
    await page.evaluate(() => (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming).type),
  ).toBe("reload");

  await expect(panel).toBeVisible();
  await expect(log).toContainText("It's your questionnaire.");
  await expect(log).toContainText(Q);
  await expect(box).toHaveValue("And do you tra");
  await expect(tryAgain).toBeVisible();
  expect(asked).toHaveLength(2);
  await tryAgain.click();
  await answer(3, A);
  await expect(log).toContainText(A);
  expect(asked[2]).toEqual(asked[1]);
});

test("concierge: Start over clears the conversation, the unsent text and a reply still on its way", async ({ page }) => {
  const { panel, log, box, startOver } = chatOn(page);
  const { asked, answer } = await holdAnswers(page);
  await page.goto("/portfolio");
  await openChat(page);
  await expect(startOver).toHaveCount(0);
  // A suggested question goes out as it is, and leaves the box alone.
  await box.fill("And do you tra");
  await log.getByRole("button", { name: Q }).click();
  await expect(log).toBeFocused();
  await expect(box).toHaveValue("And do you tra");
  await expect.poll(() => asked.length).toBe(1);

  const cleared = async () => {
    await expect(panel).toBeVisible();
    await expect(log.getByRole("button", { name: Q })).toBeVisible();
    await expect(log).not.toContainText(A);
    await expect(box).toHaveValue("");
    await expect(startOver).toHaveCount(0);
  };
  await startOver.click();
  await cleared();
  await expect(log).toBeFocused();
  const late = page.waitForResponse("**/api/concierge");
  await answer(1, A);
  await late;
  await cleared();
  await page.reload();
  await cleared();
});

test("concierge: a kept conversation opens at its latest turn without moving the page or being read out, and a new reply is read out once", async ({
  page,
}) => {
  const { log, box, told } = chatOn(page);
  const { answer } = await holdAnswers(page);
  const long = `${"Every wedding collection has an online gallery. ".repeat(40)}That's all of it.`;
  await page.goto("/portfolio");
  await openChat(page);
  await expect(log).toHaveAttribute("aria-live", "off");
  await box.fill(Q);
  await box.press("Enter");
  await expect(told).toHaveText("Thinking…");
  await answer(1, `**Yes.** ${long}`);
  await expect(told).toHaveText(`Yes. ${long}`);

  // In the corner, then on /faq, each on a full load.
  for (const path of ["/portfolio", "/faq"]) {
    await page.goto(path);
    await expect(log).toContainText("That's all of it.");
    await expect
      .poll(() => log.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
      .toBeLessThan(2);
    expect(await log.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    expect(await scrolled(page)).toBeLessThan(50);
    await expect(told).toHaveText("");
  }
});

test("concierge: the server renders the chat closed, and a page that opens with it kept open hydrates cleanly", async ({
  page,
  request,
}) => {
  const html = await (await request.get("/")).text();
  expect(html).toContain("data-chat-corner");
  expect(html).not.toContain("data-chat-panel");

  const { panel, box } = chatOn(page);
  await page.goto("/");
  await openChat(page);
  await box.fill("And do you tra");
  const wrong: string[] = [];
  // React's words in development, and its numbers in a production build.
  const mismatch = /hydrat|did not match|Minified React error #(418|423|425)/i;
  page.on("console", (m) => m.type() === "error" && mismatch.test(m.text()) && wrong.push(m.text()));
  page.on("pageerror", (e) => mismatch.test(e.message) && wrong.push(e.message));
  for (const path of ["/", "/faq"]) {
    await page.goto(path);
    await expect(box).toHaveValue("And do you tra");
  }
  await page.goto("/");
  await expect(panel).toBeVisible();
  expect(wrong).toEqual([]);
});

test.describe("with the browser's storage blocked", () => {
  // The fixtures' own script reads sessionStorage on every page.
  test.use({ summaryAutoRun: true });

  test("concierge: the chat still answers, and a page change keeps it", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, "sessionStorage", {
        get() {
          throw new DOMException("Access is denied for this document.", "SecurityError");
        },
      });
    });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const { corner, panel, log, box } = chatOn(page);
    const { answer } = await holdAnswers(page);
    await page.goto("/portfolio");
    await openChat(page);
    await box.fill(Q);
    await box.press("Enter");
    await answer(1, A);
    await expect(log).toContainText(A);
    await box.fill("And do you tra");
    await homeLink(page).click();
    await arrivesAt(page, "/");
    await expect(log).toContainText(A);
    await expect(box).toHaveValue("And do you tra");
    // Nothing could be kept, so a reload starts it afresh.
    await page.reload();
    await expect(corner).toBeVisible();
    await expect(panel).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
