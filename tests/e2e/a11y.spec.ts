import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { test as signedIn, hasTestStore } from "./support/fixtures";
import { newProject, patchProject, stampedAddress } from "./support/test-store";
import { bookingMoney, newBooking } from "./support/bookings";
import { chatOn, openChat } from "./support/chat";
import { editor } from "./support/rich-text";
import { PHONE } from "./support/thank-you";
import { shiftDay, studioToday } from "../../src/lib/field-format";

// Automated a11y smoke test covering the highest-stakes public surfaces, and,
// signed in, the four screens that write in the rich-text field (Compose, the
// portal's message box, the plan summary and the journal draft), each scanned
// with its editor mounted, and a booking: its page in the portal, its
// sessions and panel on the owner's project page, and the form that starts a
// bundle's there. Anything in the
// `disableRules` array is a
// deliberate, documented exception. Revisit each time the brand or layout
// evolves.
//
// Excluded rules:
// - `color-contrast`: the gold brand accent #8a6e4b on white runs
//   ~4.3:1 — passes WCAG AA for large text (18pt/14pt bold) but fails
//   for small text. Brand color, keep as-is for now. Audit any new
//   placements manually.
// - `region`: the carousel/marquee sections on the home page aren't
//   wrapped in a landmark. Low-priority cleanup, not a blocker.
//
// A page that repeats its pieces (a booking's page, one section per session)
// is also scanned with two best-practice rules the WCAG tags leave out:
// `landmark-unique` (no two landmarks share a name) and `heading-order` (no
// heading skips a level).

const DISABLE_RULES = ["color-contrast", "region"];

async function runAxe(
  page: import("@playwright/test").Page,
  exclude?: string,
  also: string[] = [],
) {
  let builder = new AxeBuilder({ page }).options({
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] },
    rules: Object.fromEntries([
      ...DISABLE_RULES.map((rule) => [rule, { enabled: false }]),
      ...also.map((rule) => [rule, { enabled: true }]),
    ]),
  });
  // Skip a selector's subtree — used to drop a cross-origin third-party embed
  // we don't own from the scan.
  if (exclude) builder = builder.exclude(exclude);
  return builder.analyze();
}

test("a11y: home page has no violations (excluding documented rules)", async ({
  page,
}) => {
  await page.goto("/");
  const results = await runAxe(page);
  expect(results.violations).toEqual([]);
});

test("a11y: /about (bio + press line) has no violations", async ({ page }) => {
  await page.goto("/about");
  const results = await runAxe(page);
  expect(results.violations).toEqual([]);
});

test("a11y: /inquire has no violations", async ({ page }) => {
  await page.goto("/inquire");
  const results = await runAxe(page);
  expect(results.violations).toEqual([]);
});

test("a11y: /faq directory + docked concierge has no violations", async ({
  page,
}) => {
  await page.goto("/faq");
  const results = await runAxe(page);
  expect(results.violations).toEqual([]);
});

for (const [size, viewport] of [
  ["a desktop", { width: 1280, height: 720 }],
  ["a phone", PHONE],
] as const) {
  test(`a11y: the open chat on ${size} has no violations, empty, answered and unanswered, nor does /faq with the same conversation`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    // The first question gets a reply long enough to scroll, the next none.
    let asked = 0;
    await page.route("**/api/concierge", (route) =>
      asked++ ? route.abort() : route.fulfill({ json: { ok: true, reply: "Every wedding has an online gallery.\n".repeat(30) } }),
    );
    const { log, box, tryAgain } = chatOn(page);
    await page.goto("/portfolio");
    await openChat(page);
    expect((await runAxe(page)).violations).toEqual([]);

    await box.fill("What's included in a wedding?");
    await box.press("Enter");
    await expect(log).toContainText("Every wedding has an online gallery.");
    expect((await runAxe(page)).violations).toEqual([]);

    await box.fill("How do I book?");
    await box.press("Enter");
    await expect(tryAgain).toBeVisible();
    expect((await runAxe(page)).violations).toEqual([]);

    await page.goto("/faq");
    await expect(tryAgain).toBeVisible();
    expect((await runAxe(page)).violations).toEqual([]);
  });
}

test("a11y: /portfolio index (with section sub-nav) has no violations", async ({
  page,
}) => {
  await page.goto("/portfolio");
  const results = await runAxe(page);
  expect(results.violations).toEqual([]);
});

test("a11y: /questionnaire/weddings first section has no violations", async ({
  page,
}) => {
  await page.goto("/questionnaire/weddings");
  const results = await runAxe(page);
  expect(results.violations).toEqual([]);
});

test("a11y: /services/weddings has no violations", async ({ page }) => {
  await page.goto("/services/weddings");
  const results = await runAxe(page);
  expect(results.violations).toEqual([]);
});

test("a11y: /services/maternity, with its bundles, has no violations", async ({ page }) => {
  await page.goto("/services/maternity");
  await expect(page.getByRole("heading", { name: "Bundles", level: 2, exact: true })).toBeVisible();
  const results = await runAxe(page);
  expect(results.violations).toEqual([]);
});

test("a11y: /services/wedding-films has no violations", async ({ page }) => {
  await page.goto("/services/wedding-films");
  const results = await runAxe(page);
  expect(results.violations).toEqual([]);
});

test("a11y: /portfolio/wedding-films has no violations", async ({ page }) => {
  await page.goto("/portfolio/wedding-films");
  const results = await runAxe(page);
  expect(results.violations).toEqual([]);
});

test("a11y: /questionnaire/wedding-films first section has no violations", async ({
  page,
}) => {
  await page.goto("/questionnaire/wedding-films");
  const results = await runAxe(page);
  expect(results.violations).toEqual([]);
});

test("a11y: /portal login page has no violations", async ({ page }) => {
  await page.goto("/portal");
  const results = await runAxe(page);
  expect(results.violations).toEqual([]);
});

test("a11y: /client galleries page has no violations", async ({ page }) => {
  // The Pic-Time embed is a cross-origin third-party app we don't control (and
  // axe descends into same-document iframes), so exclude it — the scan covers
  // only our own markup around the embed.
  await page.goto("/client");
  const results = await runAxe(page, "iframe");
  expect(results.violations).toEqual([]);
});

test("a11y: /admin login page has no violations", async ({ page }) => {
  await page.goto("/admin");
  const results = await runAxe(page);
  expect(results.violations).toEqual([]);
});

// Signed in: each screen that writes, scanned once its editor has mounted,
// its box a textbox named as the screen names it, and described by its help
// where it has some. Each test makes its own project.
signedIn.describe("signed in, with the writing field's editor mounted", () => {
  signedIn("a11y: the journal draft has no violations, and its Body is a named textbox described by its help", async ({
    adminPage: page,
    fakes,
  }) => {
    await page.goto("/admin/content?tab=copy");
    await page.getByLabel("What to draft").selectOption("journal");
    await page.getByLabel("Topic or brief").fill("Why I shoot weddings documentary-style");
    await fakes.script({
      replies: [JSON.stringify({ title: "Documentary weddings", excerpt: "A teaser.", body: "One.\n\nTwo.", tags: [] })],
    });
    await page.getByRole("button", { name: "Draft post" }).click();
    const body = await editor(page, "Body");
    await expect(body).toHaveAccessibleName("Body");
    await expect(body).toHaveAccessibleDescription(/^AI draft\. Review and edit it, then create a new post in Studio/);
    const results = await runAxe(page);
    expect(results.violations).toEqual([]);
  });

  signedIn.describe("with the test store", () => {
    signedIn.skip(!hasTestStore, "needs the test Supabase project in .env.test");

    signedIn("a11y: Compose open has no violations, and its Email body is a named textbox", async ({
      adminRequest,
      adminPage: page,
    }) => {
      const p = await newProject(adminRequest, "A11y compose");
      await page.goto(`/admin/projects/${p.id}?compose=inquiry-reply`);
      const body = await editor(page.locator("#compose"), "Email body");
      await expect(body).toHaveAccessibleName("Email body");
      const results = await runAxe(page);
      expect(results.violations).toEqual([]);
    });

    signedIn("a11y: the portal's message box has no violations, and it is a named textbox", async ({
      adminRequest,
      portalPage,
    }) => {
      const p = await newProject(adminRequest, "A11y portal box");
      const page = await portalPage(p.email);
      await page.goto(`/portal/projects/${p.id}`);
      const box = await editor(page.getByRole("region", { name: "Messages", exact: true }), "Write to Julian");
      await expect(box).toHaveAccessibleName("Write to Julian");
      const results = await runAxe(page);
      expect(results.violations).toEqual([]);
    });

    signedIn("a11y: the plan summary on the Details tab has no violations, and it is a textbox named by its label", async ({
      adminRequest,
      adminPage: page,
    }) => {
      const p = await newProject(adminRequest, "A11y plan");
      await page.goto(`/admin/projects/${p.id}?tab=details`);
      const plan = await editor(page, "Plan summary");
      await expect(plan).toHaveAccessibleName("Plan summary");
      const results = await runAxe(page);
      expect(results.violations).toEqual([]);
    });

    signedIn("a11y: Start a bundle open on the Details tab has no violations, and each date is named for its session", async ({
      adminRequest,
      adminPage: page,
    }) => {
      const p = await newProject(adminRequest, "A11y bundle", { serviceType: "family-portraits" });
      await page.goto(`/admin/projects/${p.id}?tab=details`);
      const form = page.getByRole("form", { name: "Start a bundle", exact: true });
      await form.getByLabel("Bundle", { exact: true }).selectOption({ label: "Family Twice a Year" });
      for (const n of [1, 2]) {
        await expect(form.getByRole("textbox", { name: `Date (optional) for Signature family session (${n})`, exact: true })).toBeVisible();
      }
      await editor(page, "Plan summary");
      const results = await runAxe(page);
      expect(results.violations).toEqual([]);
    });

    // A couple's wedding and engagement session as one booking, each with a
    // link of Julian's, so every piece of a session's section is drawn.
    async function bookedCouple(adminRequest: import("@playwright/test").APIRequestContext, tag: string) {
      const partner = { email: stampedAddress(`a11y ${tag} partner`), name: "Sam Lane" };
      const wedding = await newProject(adminRequest, `A11y ${tag} wedding`, {
        eventDate: shiftDay(studioToday(), { months: 7 }),
        partner,
      });
      const engagement = await newProject(adminRequest, `A11y ${tag} engagement`, {
        email: wedding.email,
        serviceType: "engagements-couples",
        partner,
      });
      for (const p of [wedding, engagement]) {
        await patchProject(p.id, {
          documents: [
            { id: "p", type: "proposal", label: "Proposal", url: "https://links.example.com/proposal", uploadedBy: "julian" },
          ],
        });
      }
      const label = "Wedding + Engagement";
      const id = await newBooking(adminRequest, [wedding, engagement], label);
      return { id, label, wedding, engagement };
    }

    signedIn("a11y: a booking's page in the portal has no violations, unique landmarks and heading order included", async ({
      adminRequest,
      portalPage,
    }) => {
      const b = await bookedCouple(adminRequest, "booking page");
      const page = await portalPage(b.wedding.email);
      await page.goto(`/portal/bookings/${b.id}`);
      await editor(page.getByRole("region", { name: "Messages", exact: true }), "Write to Julian");
      const results = await runAxe(page, undefined, ["landmark-unique", "heading-order"]);
      expect(results.violations).toEqual([]);
    });

    signedIn("a11y: a booking's page with its own contract and payments at the top has no violations, unique landmarks and heading order included", async ({
      adminRequest,
      portalPage,
    }) => {
      const b = await bookedCouple(adminRequest, "booking money");
      for (const p of [b.wedding, b.engagement]) await patchProject(p.id, { status: "booked", payment_method: "zelle" });
      const addedAt = new Date().toISOString();
      await bookingMoney(b.id, {
        contract_url: "https://links.example.com/contract",
        payments: [
          { id: "r", kind: "retainer", label: "Retainer", amountCents: 84_000, url: "https://links.example.com/retainer", addedAt },
          { id: "s", kind: "payment", label: "Second payment", amountCents: 98_000, dueAt: shiftDay(studioToday(), { months: 3 }), addedAt },
        ],
        plan: "per-session",
        package_name: "Silver",
        total_cents: 280_000,
        credit_cents: 30_000,
      });
      const page = await portalPage(b.wedding.email);
      await page.goto(`/portal/bookings/${b.id}`);
      await expect(page.getByRole("region", { name: "Next step for contract and payments", exact: true })).toBeVisible();
      await editor(page.getByRole("region", { name: "Messages", exact: true }), "Write to Julian");
      const results = await runAxe(page, undefined, ["landmark-unique", "heading-order"]);
      expect(results.violations).toEqual([]);
    });

    signedIn("a11y: a booking session's header and its booking panel on the Details tab have no violations", async ({
      adminRequest,
      adminPage: page,
    }) => {
      const b = await bookedCouple(adminRequest, "booking panel");
      await page.goto(`/admin/projects/${b.wedding.id}?tab=details`);
      await expect(page.getByRole("navigation", { name: `Sessions in ${b.label}` })).toBeVisible();
      await expect(page.locator("#booking").getByLabel("Booking name")).toHaveValue(b.label);
      await editor(page, "Plan summary");
      const results = await runAxe(page);
      expect(results.violations).toEqual([]);
    });
  });
});
