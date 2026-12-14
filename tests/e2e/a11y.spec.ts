import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { test as signedIn, hasTestStore } from "./support/fixtures";
import { newProject } from "./support/test-store";
import { editor } from "./support/rich-text";

// Automated a11y smoke test covering the highest-stakes public surfaces, and,
// signed in, the four screens that write in the rich-text field (Compose, the
// portal's message box, the plan summary and the journal draft), each scanned
// with its editor mounted. Anything in the `disableRules` array is a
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

const DISABLE_RULES = ["color-contrast", "region"];

async function runAxe(
  page: import("@playwright/test").Page,
  exclude?: string,
) {
  let builder = new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa"])
    .disableRules(DISABLE_RULES);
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
  });
});
