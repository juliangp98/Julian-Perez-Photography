import type { Page } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { bookingMoney, engagementAndWedding } from "./support/bookings";
import { newProject, patchProject, stampedAddress } from "./support/test-store";
import { expectFitsPhone } from "./support/page-width";
import { PHONE } from "./support/phone";

// The portal's and the hub's frame around a real project: the line each portal
// page ends with, and what's left of a page on paper. The header itself, the
// sign-in pages and the missing pages are in public/area-frame.spec.ts.

test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

const WRITE = "Questions? Write here, or reply to any of my emails. Both reach me.";
const REPLY = /^Questions\? Reply to any of my emails, or write to \S+@\S+\.$/;
// The page the header marks as the one someone is on.
const marked = (page: Page) => page.getByRole("banner").locator("[aria-current]");
const closing = (page: Page) => page.getByRole("main").getByText(/^Questions\?/);

test("each portal page ends with how to reach Julian: the box, where it has one, and else his address", async ({
  adminRequest,
  portalPage,
}) => {
  const booking = await engagementAndWedding(adminRequest, "closing");
  const own = await newProject(adminRequest, "closing single");
  const second = stampedAddress("closing second");
  const grant = await adminRequest.post("/api/admin/collaborators", {
    data: { action: "add", projectId: own.id, email: second, sendInvite: false },
  });
  expect(grant.status()).toBe(200);

  let page = await portalPage(booking.wedding.email);
  await page.goto(`/portal/bookings/${booking.id}`);
  await expect(closing(page)).toHaveText(WRITE);
  await expect(marked(page)).toHaveText("Your projects");
  await expectFitsPhone(page);
  await page.goto("/portal/dashboard");
  await expect(closing(page)).toHaveText(REPLY);

  page = await portalPage(own.email);
  await page.goto(`/portal/projects/${own.id}`);
  await expect(closing(page)).toHaveText(WRITE);
  await expect(marked(page)).toHaveText("Your projects");
  await expect(page.getByRole("textbox", { name: "Write to Julian" })).toBeVisible();
  // Another's booking reads like an address that was never one.
  expect((await page.goto(`/portal/bookings/${booking.id}`))?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("That page isn’t on your account.");
  await expect(closing(page)).toHaveText(REPLY);

  // A second photographer has nothing to write in.
  page = await portalPage(second);
  await page.goto(`/portal/projects/${own.id}`);
  await expect(page.getByRole("heading", { name: "Call sheet" })).toBeVisible();
  await expect(closing(page)).toHaveText(REPLY);
  await expect(closing(page).getByRole("link")).toHaveAttribute("href", /^mailto:/);
});

// What a page has on paper that only a screen can use.
const pressable = (page: Page) => page.locator("header button, main button, main form, main textarea, main [contenteditable]").filter({ visible: true });

test("on paper the call sheet and a booking's payments stand without the header, the buttons, the boxes and the forms", async ({
  adminRequest,
  portalPage,
}) => {
  const booking = await engagementAndWedding(adminRequest, "paper", {
    engagement: { status: "booked" },
    wedding: { status: "booked", locations: [{ label: "Stone Barn", address: "1 Farm Rd" }] },
  });
  await bookingMoney(booking.id, {
    contract_url: "https://links.example.com/contract",
    total_cents: 450_000,
    payments: [
      {
        id: "r",
        kind: "retainer",
        label: "Retainer",
        amountCents: 100_000,
        url: "https://links.example.com/retainer",
        addedAt: new Date().toISOString(),
      },
    ],
  });
  const shared = await newProject(adminRequest, "paper single", { serviceType: "family" });
  await patchProject(shared.id, { status: "booked", locations: [{ label: "River House", address: "2 Mill Ln" }] });
  const second = stampedAddress("paper second");
  await adminRequest.post("/api/admin/collaborators", {
    data: { action: "add", projectId: shared.id, email: second, sendInvite: false },
  });

  let page = await portalPage(booking.wedding.email);
  await page.goto(`/portal/bookings/${booking.id}`);
  const payments = page.getByRole("region", { name: "Contract and payments", exact: true });
  await expect(page.getByRole("textbox", { name: "Write to Julian" })).toBeVisible();
  expect(await pressable(page).count()).toBeGreaterThan(3);
  await page.emulateMedia({ media: "print" });
  await expect(pressable(page)).toHaveCount(0);
  await expect(page.locator("header")).toBeHidden();
  await expect(page.getByRole("link", { name: "Your projects", exact: true })).toHaveCount(0);
  await expect(page.getByText("Your next step").first()).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(booking.label);
  for (const words of ["$4,500", "Your contract", "Retainer"]) await expect(payments.getByText(words).first(), words).toBeVisible();
  await expect(closing(page)).toBeHidden();
  await page.emulateMedia({ media: "screen" });

  page = await portalPage(second);
  await page.goto(`/portal/projects/${shared.id}`);
  await page.emulateMedia({ media: "print" });
  const sheet = page.getByRole("region", { name: "Call sheet", exact: true });
  await expect(sheet.getByText("River House")).toBeVisible();
  await expect(sheet.getByText("Day-of contact")).toBeVisible();
  await expect(pressable(page)).toHaveCount(0);
  await expect(page.locator("header")).toBeHidden();
});

test("on paper a project's details and a booking's payments keep their boxes, which say what's known, and lose the ones to add with", async ({
  adminRequest,
  adminPage: page,
}) => {
  const booking = await engagementAndWedding(adminRequest, "hub paper", {
    wedding: { status: "booked", locations: [{ label: "Stone Barn", address: "1 Farm Rd" }] },
  });
  await bookingMoney(booking.id, { plan: "total", total_cents: 450_000, package_name: "Silver" });
  await page.goto(`/admin/projects/${booking.wedding.id}?tab=details`);
  await expect(marked(page)).toHaveText("Projects");
  await page.emulateMedia({ media: "print" });
  await expect(page.locator("main button").filter({ visible: true })).toHaveCount(0);
  await expect(page.locator("header")).toBeHidden();
  // The tabs lead to other pages. The sessions beside them say where each stands.
  await expect(page.locator('nav[aria-label="Project"]')).toBeHidden();
  await expect(page.locator("#a-name")).toBeVisible();
  await expect(page.getByText("Balance: $4,500.", { exact: true })).toBeVisible();
  for (const adds of ["Danger zone", "Add a second photographer"]) await expect(page.getByText(adds, { exact: true }), adds).toBeHidden();
});

test("a writing box and a file's kind are 16px on a phone, in the portal and in Compose", async ({ adminRequest, adminPage, browser, portalPage, baseURL }) => {
  const p = await newProject(adminRequest, "phone boxes");
  await portalPage(p.email);
  // A finger and no mouse, which the sizes go by.
  const phone = await browser.newContext({ baseURL, viewport: PHONE, hasTouch: true, isMobile: true, storageState: await adminPage.context().storageState() });
  try {
    const page = await phone.newPage();
    for (const [path, box] of [
      [`/portal/projects/${p.id}`, "Write to Julian"],
      [`/admin/projects/${p.id}?compose=inquiry-reply`, "Email body"],
    ]) {
      await page.goto(path);
      const writing = page.getByRole("textbox", { name: box }).first();
      await expect(writing).toHaveAttribute("contenteditable", "true");
      const all = page.locator("main :is(input, select, textarea, [contenteditable=true]):visible");
      const small = await all.evaluateAll((boxes) =>
        boxes
          .filter((el) => !["checkbox", "radio", "file"].includes((el as HTMLInputElement).type) && parseFloat(getComputedStyle(el).fontSize) < 16)
          .map((el) => el.id || el.outerHTML.slice(0, 80)),
      );
      expect(small, path).toEqual([]);
    }
  } finally {
    await phone.close();
  }
});
