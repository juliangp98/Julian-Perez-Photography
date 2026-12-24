import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect, hasTestStore, type FakeCall, type Fakes } from "./support/fixtures";
import { toOf } from "./support/inbound";
import { structured } from "./support/structured-data";
import { stampedAddress, testStore } from "./support/test-store";

// The bundles from the visitor's side: the cards on the four service pages
// that have them (and none on another), the link that takes a bundle to the
// inquiry form, the line the form shows and what it sends, and what
// /api/inquire makes of a bundle's id. The definitions, the prices and the
// card's own text are checked as pure functions in bundles.spec.ts. The
// suite has no Studio, so every price here is the code's. What a repeat
// inquiry does with a bundle is in inquire.spec.ts.

const OWNER = "owner@example.com"; // INQUIRY_TO in playwright.config.ts
const RETAINER_LINE = "A 20% retainer when you book counts toward a bundle's first payment.";
const ASKING = "You're asking about Maternity + Newborn ($1,200 for 2 sessions).";
const LINK = "/inquire?service=maternity&bundle=maternity-newborn";

// A card, by its name: the heading's nearest box with the whole card in it.
const card = (page: Page, name: string) =>
  page
    .locator("main div.rounded-lg")
    .filter({ has: page.getByRole("heading", { name, level: 3, exact: true }) });

test.describe("the cards on a service page", () => {
  for (const [slug, names] of [
    ["maternity", ["Maternity + Newborn", "Maternity + First Year"]],
    ["newborn", ["Maternity + Newborn", "Maternity + First Year"]],
    ["engagements-couples", ["Proposal + Engagement"]],
    ["family-portraits", ["Family Twice a Year"]],
  ] as const) {
    test(`/services/${slug} has its bundles under the packages, each linking to the form`, async ({ page }) => {
      await page.goto(`/services/${slug}`);
      await expect(page.getByRole("heading", { name: "Bundles", level: 2, exact: true })).toBeVisible();
      await expect(page.getByText(RETAINER_LINE, { exact: true })).toBeVisible();
      for (const name of names) {
        await expect(card(page, name)).toHaveCount(1);
        await expect(
          card(page, name).getByRole("link", { name: `Ask about this bundle: ${name}`, exact: true }),
        ).toHaveAttribute("href", new RegExp(`^/inquire\\?service=${slug}&bundle=[a-z-]+$`));
      }
      // First Year is one of newborn's packages, so its link is there too.
      await expect(page.getByRole("link", { name: /^Ask about this bundle: / })).toHaveCount(
        names.length + (slug === "newborn" ? 1 : 0),
      );
    });
  }

  test("a card gives the price, what it saves, the payments, and a line for each session", async ({ page }) => {
    await page.goto("/services/maternity");
    const pair = card(page, "Maternity + Newborn");
    for (const text of [
      "$1,200",
      "$1,300 separately. 2 payments of $600, interest-free.",
      "2 sessions",
      "Signature maternity session: 90 minutes, 75+ edited photos, $600 alone",
      "Newborn In-Home session: 2 hours, 60+ edited photos, $700 alone",
    ]) {
      await expect(pair.getByText(text, { exact: true })).toBeVisible();
    }
    await expect(pair.getByRole("link")).toHaveAttribute("href", LINK);
    await expect(
      card(page, "Maternity + First Year").getByText("10 5×7 prints, $100 alone", { exact: true }),
    ).toBeVisible();

    await page.goto("/services/family-portraits");
    const family = card(page, "Family Twice a Year");
    await expect(family.getByText("2 sessions within 18 months", { exact: true })).toBeVisible();
    await expect(
      family.getByText("2 Signature family sessions, each 60 minutes, 50+ edited photos, $500 alone", { exact: true }),
    ).toBeVisible();
  });

  test("the First Year Bundle stays among newborn's packages, now with its price line and link", async ({ page }) => {
    await page.goto("/services/newborn");
    const first = card(page, "First Year Bundle");
    await expect(first).toHaveCount(1);
    await expect(first.getByText("Most popular")).toBeVisible();
    await expect(
      first.getByText("$1,600 separately. 3 payments: $500, $450 and $450, interest-free.", { exact: true }),
    ).toBeVisible();
    await expect(first.getByRole("link", { name: "Ask about this bundle: First Year Bundle", exact: true })).toHaveAttribute(
      "href",
      "/inquire?service=newborn&bundle=first-year",
    );
    // An ordinary package has no link.
    await expect(card(page, "Newborn In-Home").getByRole("link")).toHaveCount(0);
  });

  test("a page with no bundle has no heading, line or link", async ({ page }) => {
    await page.goto("/services/weddings");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Bundles", exact: true })).toHaveCount(0);
    await expect(page.getByText(RETAINER_LINE)).toHaveCount(0);
    await expect(page.getByRole("link", { name: /^Ask about this bundle/ })).toHaveCount(0);
  });

  test("the note above the packages no longer names a bundle's price", async ({ page }) => {
    // The note's box, by the words it opens with.
    for (const [slug, opening, prices] of [
      ["maternity", "Planning ahead?", ["$1,200", "$1,800"]],
      ["newborn", "Expecting?", ["$1,200", "$1,800"]],
      ["engagements-couples", "Booking a wedding?", ["$700", "$800"]],
      ["family-portraits", "Throwing a birthday, reunion, or milestone party instead?", ["$900", "$1,000"]],
    ] as const) {
      await page.goto(`/services/${slug}`);
      const note = page.locator("main div.border-l-2").filter({ hasText: opening });
      await expect(note, slug).toBeVisible();
      for (const price of prices) await expect(note, slug).not.toContainText(price);
    }
  });

  test("the page's offers for search engines include the bundles", async ({ request }) => {
    const { Service = [] } = structured(await (await request.get("/services/maternity")).text());
    expect(Service).toHaveLength(1);
    const { itemListElement: offers } = Service[0].hasOfferCatalog as {
      itemListElement: { name: string; price?: string; description?: string }[];
    };
    expect(offers.map((o) => o.name)).toEqual([
      "Premium",
      "Signature",
      "Essentials",
      "Maternity + Newborn",
      "Maternity + First Year",
    ]);
    expect(offers[3]).toMatchObject({
      price: "1200",
      description: "One session before the baby arrives and one at home after.",
    });
    expect(offers[4].price).toBe("1800");
  });
});

test.describe("the inquiry form", () => {
  const line = (page: Page) => page.getByText(/^You're asking about /);
  const service = (page: Page) => page.getByLabel("Service");
  const remove = (page: Page) => page.getByRole("button", { name: "Remove Maternity + Newborn", exact: true });
  // Stands in for /api/inquire and keeps what the form sent.
  async function watchPosts(page: Page) {
    const posted: Record<string, unknown>[] = [];
    await page.route("**/api/inquire", (route) => {
      posted.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true } });
    });
    return posted;
  }
  async function send(page: Page) {
    await page.getByLabel("Name").fill("Avery Lane");
    await page.getByLabel("Email").fill("avery.lane@example.com");
    await page.getByLabel("Tell me about your vision").fill("E2E: before and after the baby.");
    await page.getByRole("button", { name: /Send inquiry/i }).click();
    await expect(page.getByRole("heading", { name: "Thank you." })).toBeVisible({ timeout: 30_000 });
  }

  test("a card's link opens it with the bundle under Service, and it sends the bundle's id and no price", async ({ page }) => {
    const posted = await watchPosts(page);
    await page.goto("/services/maternity");
    await page.getByRole("link", { name: "Ask about this bundle: Maternity + Newborn", exact: true }).click();
    await expect(page).toHaveURL(LINK);
    await expect(service(page)).toHaveValue("maternity");
    await expect(page.getByText(ASKING)).toBeVisible();
    await send(page);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ service: "maternity", bundle: "maternity-newborn" });
    expect(JSON.stringify(posted[0])).not.toContain("$");
    expect(JSON.stringify(posted[0])).not.toMatch(/1,?200/);
  });

  test("a service the bundle doesn't include takes the line away, and one it does brings it back", async ({ page }) => {
    const posted = await watchPosts(page);
    await page.goto(LINK);
    await expect(page.getByText(ASKING)).toBeVisible();
    await service(page).selectOption("weddings");
    await expect(line(page)).toHaveCount(0);
    await expect(remove(page)).toHaveCount(0);
    // The bundle's other service, then its first again.
    await service(page).selectOption("newborn");
    await expect(page.getByText(ASKING)).toBeVisible();
    await service(page).selectOption("weddings");
    await send(page);
    expect(posted).toEqual([expect.objectContaining({ service: "weddings" })]);
    expect(posted[0]).not.toHaveProperty("bundle");
  });

  test("Remove takes it off for the visit, with the focus back on Service", async ({ page }) => {
    const posted = await watchPosts(page);
    await page.goto(LINK);
    await remove(page).click();
    await expect(line(page)).toHaveCount(0);
    await expect(service(page)).toBeFocused();
    for (const slug of ["newborn", "maternity"]) {
      await service(page).selectOption(slug);
      await expect(line(page), slug).toHaveCount(0);
    }
    await send(page);
    expect(posted).toEqual([expect.objectContaining({ service: "maternity" })]);
    expect(posted[0]).not.toHaveProperty("bundle");
  });

  test("a link with no bundle, an unknown one or another service's shows no line", async ({ page }) => {
    for (const address of [
      "/inquire?service=maternity",
      "/inquire?service=maternity&bundle=not-a-bundle",
      `/inquire?service=maternity&bundle=${"a".repeat(300)}`,
      "/inquire?service=maternity&bundle=constructor",
      "/inquire?service=maternity&bundle=proposal-engagement",
      "/inquire?service=weddings&bundle=maternity-newborn",
    ]) {
      await page.goto(address);
      await expect(page.getByRole("button", { name: /Send inquiry/i }), address).toBeVisible();
      await expect(line(page), address).toHaveCount(0);
    }
  });

  test("the writing help is given the bundle's name after the service, and no price", async ({ page, fakes }) => {
    await fakes.script({ replies: [JSON.stringify({ draft: "We'd love photos before and after the baby." })] });
    await page.goto(LINK);
    await page.getByLabel("Tell me about your vision").fill("before and after the baby");
    await page.getByRole("button", { name: "Help me write this" }).click();
    await page.getByRole("button", { name: "Draft this" }).click();
    await expect(page.getByRole("button", { name: "Use this" })).toBeVisible();
    const asked = (await fakes.calls("ai")).filter((c) => c.path === "/chat/completions").at(-1);
    const turns = (asked?.body?.messages ?? []) as { role: string; content: string }[];
    const prompt = String(turns.find((m) => m.role === "user")?.content);
    expect(prompt).toMatch(/\n- Service: [^\n]+\n- Bundle: Maternity \+ Newborn\n/);
    expect(prompt).not.toContain("$");
  });
});

test.describe("/api/inquire with a bundle", () => {
  let sent = 0;
  const inquire = (request: APIRequestContext, data: Record<string, unknown>) =>
    request.post("/api/inquire", {
      headers: { "x-forwarded-for": `10.249.${Math.floor(Math.random() * 250)}.${1 + (++sent % 250)}` },
      data: { name: "Avery Lane", service: "maternity", message: "E2E: before and after the baby.", ...data },
    });
  const emails = async (fakes: Fakes) => (await fakes.calls("resend")).filter((c: FakeCall) => c.path === "/emails");
  const alertTo = async (fakes: Fakes) => (await emails(fakes)).filter((c) => toOf(c).includes(OWNER)).at(-1);
  // What an email's HTML says, without its tags.
  const wordsOf = (email: FakeCall | undefined) => String(email?.body?.html).replace(/<[^>]+>/g, " ");
  // The projects stored for an address, when there is a store to look in.
  const stored = async (email: string) => {
    const { data, error } = await testStore()!
      .from("client_records")
      .select("service_type, package, inquiry_message")
      .eq("email", email);
    if (error) throw new Error(error.message);
    return data ?? [];
  };

  test("without a message it's refused, and nothing is sent", async ({ keyless, fakes }) => {
    const email = stampedAddress("bundle refused");
    const res = await inquire(keyless, { email, message: "", bundle: "maternity-newborn" });
    expect(res.status()).toBe(400);
    expect(await emails(fakes)).toEqual([]);
    if (hasTestStore) expect(await stored(email)).toEqual([]);
  });

  test("the alert names the bundle after Service, in its text and its HTML, and its subject doesn't", async ({ keyless, fakes }) => {
    const email = stampedAddress("bundle alert");
    expect((await inquire(keyless, { email, bundle: "maternity-newborn" })).status()).toBe(200);
    const alert = await alertTo(fakes);
    expect(String(alert?.body?.text)).toMatch(/\nService: {3}[^\n]+\nBundle: {4}Maternity \+ Newborn\nDate: /);
    const words = wordsOf(alert);
    expect(words).toMatch(/Service\s*:\s*Maternity\s*Bundle\s*:\s*Maternity \+ Newborn/);
    expect(words).not.toContain("maternity-newborn");
    expect(String(alert?.body?.subject)).not.toContain("Newborn");
    const text = (await fakes.calls("twilio")).at(-1);
    expect(String(text?.body?.Body)).not.toContain("Newborn");

    // With none asked about, neither has the row.
    const plain = stampedAddress("bundle none");
    expect((await inquire(keyless, { email: plain })).status()).toBe(200);
    const other = await alertTo(fakes);
    expect(String(other?.body?.text)).not.toContain("Bundle:");
    expect(wordsOf(other)).not.toMatch(/Bundle\s*:/);
  });

  test("a filled honeypot gets a silent success: nothing stored, nothing sent", async ({ keyless, fakes }) => {
    const email = stampedAddress("bundle honeypot");
    const res = await inquire(keyless, { email, bundle: "maternity-newborn", hp_company: "bot-filled" });
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await emails(fakes)).toEqual([]);
    expect(await fakes.calls("ai")).toEqual([]);
    expect(await fakes.calls("twilio")).toEqual([]);
    if (hasTestStore) expect(await stored(email)).toEqual([]);
  });

  test.describe("in the store", () => {
    test.skip(!hasTestStore, "needs the test Supabase project in .env.test");

    test("a new project's package is the bundle's name", async ({ keyless }) => {
      const email = stampedAddress("bundle stored");
      expect((await inquire(keyless, { email, bundle: "maternity-newborn" })).status()).toBe(200);
      expect(await stored(email)).toEqual([
        {
          service_type: "maternity",
          package: "Maternity + Newborn",
          inquiry_message: "E2E: before and after the baby.",
        },
      ]);
    });

    test("one that's unknown, too long, not text or another service's is dropped, and the inquiry goes through", async ({
      keyless,
      fakes,
    }) => {
      test.slow();
      for (const [tag, bundle] of [
        ["unknown", "not-a-bundle"],
        ["long", "a".repeat(5_000)],
        ["inherited", "constructor"],
        ["number", 12],
        ["list", ["maternity-newborn"]],
        ["other service", "proposal-engagement"],
      ] as const) {
        const email = stampedAddress(`bundle ${tag}`);
        const res = await inquire(keyless, { email, bundle });
        expect(res.status(), tag).toBe(200);
        expect(await stored(email), tag).toEqual([expect.objectContaining({ service_type: "maternity", package: null })]);
        expect(String((await alertTo(fakes))?.body?.text), tag).not.toContain("Bundle:");
      }
    });
  });
});
