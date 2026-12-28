import type { APIRequestContext, Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { test, expect, hasTestStore } from "./support/fixtures";
import { newProject, patchProject, stampedAddress } from "./support/test-store";
import { bookingMoney, newBooking } from "./support/bookings";
import { editor } from "./support/rich-text";
import { shiftDay, studioToday } from "../../src/lib/field-format";

// Accessibility scans of the signed-in screens: the four that write in the
// rich-text field (Compose, the portal's message box, the plan summary and the
// journal draft), each scanned with its editor mounted, and a booking: its page
// in the portal, its sessions and panel on the owner's project page, and the
// form that starts a bundle's there. The public pages are scanned in
// public/scans.spec.ts, with Studio on; Home and About draw something else
// with it off, so those two are scanned here as well.
//
// `color-contrast` is on for every public page and still off for the signed-in
// screens. Small text
// needs 4.5 to 1. The gold accent #8a6e4b has it on white (4.76) and on the
// page's background (4.55), but falls short on the border's grey (3.75), as the
// muted text does (4.20), and nobody has gone through these screens for either.
//
// A page that repeats its pieces (a booking's page, one section per session)
// is also scanned with two best-practice rules the WCAG tags leave out:
// `landmark-unique` (no two landmarks share a name) and `heading-order` (no
// heading skips a level).

async function runAxe(page: Page, also: string[] = []) {
  return new AxeBuilder({ page })
    .options({
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] },
      rules: Object.fromEntries([["color-contrast", { enabled: false }], ...also.map((rule) => [rule, { enabled: true }])]),
    })
    .analyze();
}

// Each screen that writes, scanned once its editor has mounted, its box a
// textbox named as the screen names it, and described by its help where it has
// some. Each test makes its own project.
test.describe("with the writing field's editor mounted", () => {
  test("a11y: the journal draft has no violations, and its Body is a named textbox described by its help", async ({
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

  test.describe("with the test store", () => {
    test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

    test("a11y: Compose open has no violations, and its Email body is a named textbox", async ({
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

    test("a11y: the portal's message box has no violations, and it is a named textbox", async ({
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

    test("a11y: the plan summary on the Details tab has no violations, and it is a textbox named by its label", async ({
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

    test("a11y: Start a bundle open on the Details tab has no violations, and each date is named for its session", async ({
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
    async function bookedCouple(adminRequest: APIRequestContext, tag: string) {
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

    test("a11y: a booking's page in the portal has no violations, unique landmarks and heading order included", async ({
      adminRequest,
      portalPage,
    }) => {
      const b = await bookedCouple(adminRequest, "booking page");
      const page = await portalPage(b.wedding.email);
      await page.goto(`/portal/bookings/${b.id}`);
      await editor(page.getByRole("region", { name: "Messages", exact: true }), "Write to Julian");
      const results = await runAxe(page, ["landmark-unique", "heading-order"]);
      expect(results.violations).toEqual([]);
    });

    test("a11y: a booking's page with its own contract and payments at the top has no violations, unique landmarks and heading order included", async ({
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
      const results = await runAxe(page, ["landmark-unique", "heading-order"]);
      expect(results.violations).toEqual([]);
    });

    test("a11y: a booking session's header and its booking panel on the Details tab have no violations", async ({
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

test.describe("with Studio off", () => {
  for (const path of ["/", "/about"]) {
    test(`a11y: ${path} has no violations, color contrast and heading order included`, async ({ page }) => {
      expect((await page.goto(path))?.status()).toBe(200);
      const results = await runAxe(page, ["color-contrast", "heading-order"]);
      expect(results.violations).toEqual([]);
    });
  }
});
